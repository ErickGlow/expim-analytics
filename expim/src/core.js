// Слой данных: SQLite (sql.js) + импорт из API маркетплейсов + пересчёт FIFO + отчётные запросы.
// Один и тот же модуль работает в браузере и в автотестах (Node).
import { allocateFifo } from './fifo.js';

export const rub = (v) => Math.round(Number(v) * 100); // рубли -> копейки

function rows(db, sql, params = {}) {
  const st = db.prepare(sql);
  st.bind(params);
  const out = [];
  while (st.step()) out.push(st.getAsObject());
  st.free();
  return out;
}
const one = (db, sql, params) => rows(db, sql, params)[0];
const run = (db, sql, params = {}) => db.run(sql, params);

export function createDb(SQL, schemaSql) {
  const db = new SQL.Database();
  db.exec(schemaSql);
  return db;
}

// --- справочники ------------------------------------------------------------
export function loadCatalog(db, catalog) {
  for (const p of catalog.products) run(db, 'INSERT INTO products (sku, name) VALUES ($sku, $name)', { $sku: p.sku, $name: p.name });
  for (const m of catalog.marketplaces) run(db, 'INSERT INTO marketplaces (code, name) VALUES ($c, $n)', { $c: m.code, $n: m.name });
  for (const l of catalog.listings) {
    run(db, `INSERT INTO marketplace_listings (product_id, marketplace_id, external_id)
             VALUES ((SELECT id FROM products WHERE sku=$sku), (SELECT id FROM marketplaces WHERE code=$mp), $ext)`,
      { $sku: l.sku, $mp: l.marketplace, $ext: String(l.external_id) });
  }
}

const mpId = (db, code) => one(db, 'SELECT id FROM marketplaces WHERE code=$c', { $c: code }).id;
function productByListing(db, marketplaceId, externalId) {
  const r = one(db, 'SELECT product_id FROM marketplace_listings WHERE marketplace_id=$m AND external_id=$e',
    { $m: marketplaceId, $e: String(externalId) });
  if (!r) throw new Error(`Неизвестный товар площадки: ${externalId}. Добавьте сопоставление в marketplace_listings.`);
  return r.product_id;
}

export function loadReceipts(db, receipts) {
  for (const r of receipts) {
    run(db, `INSERT INTO receipts (date, product_id, qty, unit_cost, source)
             VALUES ($d, (SELECT id FROM products WHERE sku=$sku), $q, $c, 'import')`,
      { $d: r.date, $sku: r.sku, $q: r.qty, $c: rub(r.unit_cost) });
  }
}

// --- импорт из API (идемпотентный upsert по external_id) -------------------
function upsertSale(db, s) {
  const exists = one(db, 'SELECT id FROM sales WHERE marketplace_id=$m AND external_id=$e', { $m: s.marketplace_id, $e: s.external_id });
  run(db, `INSERT INTO sales (date, marketplace_id, product_id, qty, unit_price, external_id, source)
           VALUES ($d, $m, $p, $q, $price, $e, 'api')
           ON CONFLICT (marketplace_id, external_id) DO UPDATE SET
             date=excluded.date, product_id=excluded.product_id, qty=excluded.qty,
             unit_price=excluded.unit_price, updated_at=CURRENT_TIMESTAMP`,
    { $d: s.date, $m: s.marketplace_id, $p: s.product_id, $q: s.qty, $price: s.unit_price, $e: s.external_id });
  const saleId = one(db, 'SELECT id FROM sales WHERE marketplace_id=$m AND external_id=$e', { $m: s.marketplace_id, $e: s.external_id }).id;
  for (const [type, amount] of Object.entries(s.expenses)) {
    if (amount == null) continue;
    run(db, `INSERT INTO expenses (date, marketplace_id, product_id, sale_id, type, amount, external_id)
             VALUES ($d, $m, $p, $sid, $t, $a, $e)
             ON CONFLICT (marketplace_id, external_id) DO UPDATE SET
               date=excluded.date, amount=excluded.amount, product_id=excluded.product_id, sale_id=excluded.sale_id`,
      { $d: s.date, $m: s.marketplace_id, $p: s.product_id, $sid: saleId, $t: type, $a: amount, $e: `${s.external_id}:${type}` });
  }
  return exists ? 'updated' : 'inserted';
}

function logImport(db, marketplaceId, items, stats) {
  const dates = items.map((i) => i.date).sort();
  run(db, `INSERT INTO import_log (marketplace_id, period_from, period_to, received, inserted, updated)
           VALUES ($m, $f, $t, $r, $i, $u)`,
    { $m: marketplaceId, $f: dates[0] || null, $t: dates[dates.length - 1] || null, $r: items.length, $i: stats.inserted, $u: stats.updated });
}

// Ozon: posting_number + offer_id → одна продажа (в отправлении может быть несколько товаров).
export function importOzon(db, payload) {
  const m = mpId(db, 'ozon');
  const items = [];
  for (const p of payload.result) {
    for (const [i, item] of p.products.entries()) {
      const share = p.products.length === 1 ? 1 : 1 / p.products.length; // упрощение для многотоварных отправлений
      items.push({
        external_id: p.products.length === 1 ? p.posting_number : `${p.posting_number}#${i + 1}`,
        date: p.in_process_at.slice(0, 10), marketplace_id: m,
        product_id: productByListing(db, m, item.offer_id), qty: item.quantity, unit_price: rub(item.price),
        expenses: { commission: rub(p.financial_data.commission * share), logistics: rub(p.financial_data.logistics * share),
                    ads: p.ads != null ? rub(p.ads * share) : null },
      });
    }
  }
  return applyImport(db, m, items);
}

// Wildberries: srid — уникальный идентификатор строки продажи.
export function importWb(db, payload) {
  const m = mpId(db, 'wb');
  const items = payload.sales.map((s) => ({
    external_id: s.srid, date: s.date.slice(0, 10), marketplace_id: m,
    product_id: productByListing(db, m, s.nmId), qty: s.quantity, unit_price: rub(s.priceWithDisc),
    expenses: { commission: rub(s.commission), logistics: rub(s.logistics), ads: s.ads != null ? rub(s.ads) : null },
  }));
  return applyImport(db, m, items);
}

function applyImport(db, marketplaceId, items) {
  const stats = { received: items.length, inserted: 0, updated: 0 };
  db.exec('BEGIN');
  try {
    for (const it of items) stats[upsertSale(db, it)]++;
    logImport(db, marketplaceId, items, stats);
    const fifo = recomputeFifo(db);
    if (fifo.shortages.length) throw new Error(shortageText(db, fifo.shortages));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return stats;
}

// --- FIFO --------------------------------------------------------------------
export function recomputeFifo(db) {
  const receipts = rows(db, 'SELECT id, product_id, date, qty, unit_cost FROM receipts');
  const sales = rows(db, 'SELECT id, product_id, date, qty FROM sales');
  const returns = rows(db, 'SELECT sale_id, qty FROM returns');
  const res = allocateFifo(receipts, sales, returns);
  run(db, 'DELETE FROM fifo_allocations');
  for (const a of res.allocations) {
    run(db, 'INSERT INTO fifo_allocations (sale_id, receipt_id, qty, unit_cost) VALUES ($s, $r, $q, $c)',
      { $s: a.sale_id, $r: a.receipt_id, $q: a.qty, $c: a.unit_cost });
  }
  return res;
}

function shortageText(db, shortages) {
  return shortages.map((s) => {
    const p = one(db, 'SELECT name FROM products WHERE id=$id', { $id: s.product_id });
    const d = one(db, 'SELECT date FROM sales WHERE id=$id', { $id: s.sale_id });
    return `Недостаточно остатка «${p.name}» на ${d.date.split('-').reverse().join('.')}: не хватает ${s.missing} шт.`;
  }).join(' ');
}

// --- ручной ввод (с автоматическим пересчётом и откатом при ошибке) --------
function inTx(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    const fifo = recomputeFifo(db);
    if (fifo.shortages.length) throw new Error(shortageText(db, fifo.shortages));
    db.exec('COMMIT');
    return out;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function addReceipt(db, { date, product_id, qty, unit_cost_rub }) {
  return inTx(db, () => run(db, `INSERT INTO receipts (date, product_id, qty, unit_cost) VALUES ($d, $p, $q, $c)`,
    { $d: date, $p: product_id, $q: qty, $c: rub(unit_cost_rub) }));
}

export function addSale(db, { date, marketplace_id, product_id, qty, unit_price_rub, commission_rub = 0, logistics_rub = 0, ads_rub = 0 }) {
  return inTx(db, () => {
    run(db, `INSERT INTO sales (date, marketplace_id, product_id, qty, unit_price) VALUES ($d, $m, $p, $q, $price)`,
      { $d: date, $m: marketplace_id, $p: product_id, $q: qty, $price: rub(unit_price_rub) });
    const saleId = one(db, 'SELECT last_insert_rowid() AS id').id;
    for (const [type, v] of [['commission', commission_rub], ['logistics', logistics_rub], ['ads', ads_rub]]) {
      if (Number(v) > 0) run(db, `INSERT INTO expenses (date, marketplace_id, product_id, sale_id, type, amount)
                                  VALUES ($d, $m, $p, $s, $t, $a)`,
        { $d: date, $m: marketplace_id, $p: product_id, $s: saleId, $t: type, $a: rub(v) });
    }
    return saleId;
  });
}

// --- отчёты ------------------------------------------------------------------
export function report(db, reportSql, { from, to, mp = 0 }) {
  return rows(db, reportSql, { $from: from, $to: to, $mp: mp });
}

export function stock(db, stockSql, { to }) {
  return rows(db, stockSql, { $to: to });
}

export function totals(reportRows, stockRows) {
  const t = { revenue: 0, cogs: 0, expenses: 0, commission: 0, logistics: 0, ads: 0, other: 0, profit: 0, qty: 0 };
  for (const r of reportRows) for (const k of Object.keys(t)) t[k] += r[k];
  t.margin = t.revenue ? t.profit / t.revenue : 0;
  t.stockValue = stockRows.reduce((s, r) => s + r.remaining * r.unit_cost, 0);
  t.stockQty = stockRows.reduce((s, r) => s + r.remaining, 0);
  return t;
}

export function groupBy(reportRows, key, label) {
  const m = new Map();
  for (const r of reportRows) {
    const g = m.get(r[key]) || { id: r[key], name: r[label], qty: 0, revenue: 0, cogs: 0, expenses: 0, commission: 0, logistics: 0, ads: 0, other: 0, profit: 0 };
    for (const k of ['qty', 'revenue', 'cogs', 'expenses', 'commission', 'logistics', 'ads', 'other', 'profit']) g[k] += r[k];
    m.set(r[key], g);
  }
  return [...m.values()].map((g) => ({ ...g, margin: g.revenue ? g.profit / g.revenue : 0 })).sort((a, b) => b.profit - a.profit);
}

// Детализация: из каких операций сложились показатели.
export function salesDetail(db, { from, to, mp = 0 }) {
  return rows(db, `
    SELECT s.id, s.date, m.name AS marketplace, p.name AS product, s.qty, s.unit_price,
           s.qty * s.unit_price AS revenue, s.source, s.external_id,
           COALESCE((SELECT SUM(a.qty * a.unit_cost) FROM fifo_allocations a WHERE a.sale_id = s.id), 0) AS cogs,
           COALESCE((SELECT SUM(e.amount) FROM expenses e WHERE e.sale_id = s.id), 0) AS expenses
    FROM sales s JOIN products p ON p.id = s.product_id JOIN marketplaces m ON m.id = s.marketplace_id
    WHERE s.date BETWEEN $from AND $to AND ($mp = 0 OR s.marketplace_id = $mp)
    ORDER BY s.date, s.id`, { $from: from, $to: to, $mp: mp })
    .map((r) => ({ ...r, profit: r.revenue - r.cogs - r.expenses }));
}

export function allocationsForSale(db, saleId) {
  return rows(db, `
    SELECT a.qty, a.unit_cost, a.qty * a.unit_cost AS cost, r.id AS receipt_id, r.date AS receipt_date, r.qty AS receipt_qty
    FROM fifo_allocations a JOIN receipts r ON r.id = a.receipt_id
    WHERE a.sale_id = $s ORDER BY r.date, r.id`, { $s: saleId });
}

export function cogsDetail(db, { from, to, mp = 0 }) {
  return rows(db, `
    SELECT s.date AS sale_date, m.name AS marketplace, p.name AS product, a.qty, a.unit_cost,
           a.qty * a.unit_cost AS cost, r.date AS receipt_date, r.id AS receipt_id
    FROM fifo_allocations a
    JOIN sales s ON s.id = a.sale_id JOIN receipts r ON r.id = a.receipt_id
    JOIN products p ON p.id = s.product_id JOIN marketplaces m ON m.id = s.marketplace_id
    WHERE s.date BETWEEN $from AND $to AND ($mp = 0 OR s.marketplace_id = $mp)
    ORDER BY s.date, s.id, r.date`, { $from: from, $to: to, $mp: mp });
}

export function expensesDetail(db, { from, to, mp = 0 }) {
  return rows(db, `
    SELECT e.date, m.name AS marketplace, p.name AS product, e.type, e.amount, e.sale_id, e.external_id
    FROM expenses e LEFT JOIN products p ON p.id = e.product_id LEFT JOIN marketplaces m ON m.id = e.marketplace_id
    WHERE e.date BETWEEN $from AND $to AND ($mp = 0 OR e.marketplace_id = $mp)
    ORDER BY e.date, e.id`, { $from: from, $to: to, $mp: mp });
}

export function receiptsList(db, { from, to }) {
  return rows(db, `
    SELECT r.id, r.date, p.name AS product, r.qty, r.unit_cost, r.qty * r.unit_cost AS total, r.source
    FROM receipts r JOIN products p ON p.id = r.product_id
    WHERE r.date BETWEEN $from AND $to ORDER BY r.date, r.id`, { $from: from, $to: to });
}

export const listProducts = (db) => rows(db, 'SELECT id, sku, name FROM products ORDER BY name');
export const listMarketplaces = (db) => rows(db, 'SELECT id, code, name FROM marketplaces ORDER BY id');
export const importHistory = (db) => rows(db, `
  SELECT l.fetched_at, m.name AS marketplace, l.received, l.inserted, l.updated, l.period_from, l.period_to
  FROM import_log l JOIN marketplaces m ON m.id = l.marketplace_id ORDER BY l.id DESC`);
export const dateRange = (db) => one(db, `
  SELECT MIN(d) AS min, MAX(d) AS max FROM (SELECT date AS d FROM receipts UNION ALL SELECT date FROM sales)`);
