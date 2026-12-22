import * as core from './core.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = (kop) => `${(kop / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₽`;
const pct = (x) => `${(x * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%`;
const signed = (kop) => `<span class="${kop < 0 ? 'neg' : ''}">${money(kop)}</span>`;
const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);
const fmtDate = (d) => d ? d.split('-').reverse().join('.') : '';
const EXP = { commission: 'Комиссия', logistics: 'Логистика', ads: 'Реклама', other: 'Прочее' };
const STORE = 'expim-db-v1';

let db, SQL, sqlReport, sqlStock, sqlSchema, data;
const state = { from: '', to: '', mp: 0, tab: 'sales' };

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500);
}

// --- хранение БД в браузере (только для удобства просмотра; источник истины — пересчёт) ---
function save() {
  try {
    const bytes = db.export();
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    localStorage.setItem(STORE, btoa(bin));
  } catch { /* приватный режим или переполнение хранилища — работаем без сохранения */ }
}
function restore() {
  try {
    const b = localStorage.getItem(STORE);
    if (!b) return null;
    return new SQL.Database(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));
  } catch { return null; }
}

function seed() {
  const d = core.createDb(SQL, sqlSchema);
  core.loadCatalog(d, data.catalog);
  core.loadReceipts(d, data.receipts);
  core.importOzon(d, data.ozon);
  core.importWb(d, data.wb);
  return d;
}

async function boot() {
  const get = (p) => fetch(p).then((r) => { if (!r.ok) throw new Error(p); return r; });
  SQL = await window.initSqlJs({ locateFile: (f) => `vendor/${f}` });
  [sqlSchema, sqlReport, sqlStock] = await Promise.all(['sql/schema.sql', 'sql/report.sql', 'sql/stock.sql'].map((p) => get(p).then((r) => r.text())));
  const [catalog, receipts, ozon, wb] = await Promise.all(['data/catalog.json', 'data/receipts.json', 'data/mock_api/ozon_postings.json', 'data/mock_api/wb_sales.json'].map((p) => get(p).then((r) => r.json())));
  data = { catalog, receipts, ozon, wb };
  db = restore() || seed();
  save();
  fillSelects();
  applyPreset('all');
  bind();
  render();
}

function fillSelects() {
  const mps = core.listMarketplaces(db);
  $('#mp').innerHTML = '<option value="0">Все</option>' + mps.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('');
  document.querySelectorAll('select.mps').forEach((s) => (s.innerHTML = mps.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('')));
  document.querySelectorAll('select.products').forEach((s) => (s.innerHTML = core.listProducts(db).map((p) => `<option value="${p.id}">${esc(p.name)} (${esc(p.sku)})</option>`).join('')));
}

function applyPreset(p) {
  const r = core.dateRange(db);
  const max = r.max || new Date().toISOString().slice(0, 10);
  const min = r.min || max;
  if (p === 'all') { state.from = min; state.to = max; }
  if (p === 'month') { state.from = max.slice(0, 8) + '01'; state.to = max; }
  if (p === 'week') { const d = new Date(max); d.setDate(d.getDate() - 6); state.from = d.toISOString().slice(0, 10); state.to = max; }
  $('#preset').value = p; $('#from').value = state.from; $('#to').value = state.to;
}

const q = () => ({ from: state.from, to: state.to, mp: state.mp });

// --- отрисовка -----------------------------------------------------------------
function render() {
  const rep = core.report(db, sqlReport, q());
  const stockRows = core.stock(db, sqlStock, { to: state.to });
  const t = core.totals(rep, stockRows);
  const byP = core.groupBy(rep, 'product_id', 'product');
  const byM = core.groupBy(rep, 'marketplace_id', 'marketplace');
  renderSummary(t, byP, byM);
  renderKpis(t);
  $('#byProduct').innerHTML = groupTable(byP, 'Товар');
  $('#byMp').innerHTML = groupTable(byM, 'Площадка');
  renderExpenses(t, byM);
  renderStock(stockRows, t);
  renderTab();
}

function renderSummary(t, byP, byM) {
  if (!t.revenue && !t.expenses) { $('#summary').innerHTML = '<p>За выбранный период продаж нет.</p>'; return; }
  const best = byP[0], bestMargin = [...byP].sort((a, b) => b.margin - a.margin)[0];
  const worstMp = [...byM].sort((a, b) => a.margin - b.margin)[0];
  const topExp = Object.entries({ commission: t.commission, logistics: t.logistics, ads: t.ads, other: t.other }).sort((a, b) => b[1] - a[1])[0];
  $('#summary').innerHTML = `
    <p><b>${fmtDate(state.from)} — ${fmtDate(state.to)}:</b> чистая прибыль <b class="${t.profit < 0 ? 'neg' : 'pos'}">${money(t.profit)}</b> с выручки ${money(t.revenue)}, маржинальность ${pct(t.margin)}.</p>
    <p>Больше всего прибыли принёс <b>${esc(best.name)}</b> (${money(best.profit)})${bestMargin.id !== best.id ? `, самая высокая маржа у <b>${esc(bestMargin.name)}</b> (${pct(bestMargin.margin)})` : ''}.
    ${byM.length > 1 ? `Самая низкая маржа на площадке <b>${esc(worstMp.name)}</b> (${pct(worstMp.margin)}).` : ''}
    Крупнейшая статья расходов — ${EXP[topExp[0]].toLowerCase()} (${money(topExp[1])}). В товарных остатках ${money(t.stockValue)}.</p>`;
}

function renderKpis(t) {
  const k = [
    ['revenue', 'Выручка', money(t.revenue), `${t.qty} шт. продано`],
    ['cogs', 'Себестоимость (FIFO)', money(t.cogs), t.revenue ? `${pct(t.cogs / t.revenue)} от выручки` : ''],
    ['expenses', 'Расходы площадок', money(t.expenses), t.revenue ? `${pct(t.expenses / t.revenue)} от выручки` : ''],
    ['profit', 'Прибыль', money(t.profit), 'выручка − себест. − расходы', t.profit >= 0 ? 'good' : 'bad'],
    ['margin', 'Маржинальность', pct(t.margin), 'прибыль / выручка', t.margin >= 0 ? 'good' : 'bad'],
    ['stock', 'Товарные остатки', money(t.stockValue), `${t.stockQty} шт. на ${fmtDate(state.to)}`],
  ];
  $('#kpis').innerHTML = k.map(([id, l, v, s, c = '']) => `<button class="kpi ${c}" data-drill="${id}"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s}</div></button>`).join('');
}

function groupTable(groups, label) {
  if (!groups.length) return '<p class="sub">Нет данных за период</p>';
  const max = Math.max(...groups.map((g) => Math.abs(g.profit)), 1);
  const tot = groups.reduce((a, g) => ({ qty: a.qty + g.qty, revenue: a.revenue + g.revenue, cogs: a.cogs + g.cogs, expenses: a.expenses + g.expenses, profit: a.profit + g.profit }), { qty: 0, revenue: 0, cogs: 0, expenses: 0, profit: 0 });
  return `<table><thead><tr><th>${label}</th><th>Шт.</th><th>Выручка</th><th>Себест.</th><th>Расходы</th><th>Прибыль</th><th>Маржа</th><th></th></tr></thead><tbody>
    ${groups.map((g) => `<tr><td>${esc(g.name)}</td><td>${g.qty}</td><td>${money(g.revenue)}</td><td>${money(g.cogs)}</td><td>${money(g.expenses)}</td><td><b>${signed(g.profit)}</b></td><td>${pct(g.margin)}</td>
      <td><div class="bar g"><i style="width:${Math.max(2, (Math.abs(g.profit) / max) * 100)}%"></i></div></td></tr>`).join('')}
    </tbody><tfoot><tr><td>Итого</td><td>${tot.qty}</td><td>${money(tot.revenue)}</td><td>${money(tot.cogs)}</td><td>${money(tot.expenses)}</td><td>${signed(tot.profit)}</td><td>${pct(tot.revenue ? tot.profit / tot.revenue : 0)}</td><td></td></tr></tfoot></table>`;
}

function renderExpenses(t, byM) {
  const types = Object.keys(EXP).filter((k) => t[k] > 0);
  const max = Math.max(...types.map((k) => t[k]), 1);
  let h = '<div class="sub">По статьям</div>' + types.map((k) => `<div class="brow"><span>${EXP[k]}</span><div class="bar o"><i style="width:${(t[k] / max) * 100}%"></i></div><b>${money(t[k])}</b></div>`).join('');
  h += '<div class="sub">По площадкам (доля расходов в выручке)</div>' + byM.map((m) => `<div class="brow"><span>${esc(m.name)}</span><div class="bar o"><i style="width:${m.revenue ? Math.min(100, (m.expenses / m.revenue) * 100 * 3) : 0}%"></i></div><b>${money(m.expenses)} · ${pct(m.revenue ? m.expenses / m.revenue : 0)}</b></div>`).join('');
  $('#expenses').innerHTML = types.length ? h : '<p class="sub">Расходов за период нет</p>';
}

function renderStock(rowsS, t) {
  const byP = new Map();
  for (const r of rowsS) {
    const g = byP.get(r.product_id) || { name: r.product, qty: 0, value: 0, lots: [] };
    g.qty += r.remaining; g.value += r.remaining * r.unit_cost;
    if (r.remaining > 0) g.lots.push(r);
    byP.set(r.product_id, g);
  }
  const list = [...byP.values()];
  $('#stock').innerHTML = `<table><thead><tr><th>Товар</th><th>Остаток</th><th>Стоимость</th><th class="l">Партии FIFO (что осталось)</th></tr></thead><tbody>
    ${list.map((g) => `<tr><td>${esc(g.name)}</td><td>${g.qty} шт.</td><td><b>${money(g.value)}</b></td><td class="l">${g.lots.map((l) => `<span class="tag">${fmtDate(l.date)}: ${l.remaining} × ${money(l.unit_cost)}</span>`).join(' ') || '—'}</td></tr>`).join('')}
    </tbody><tfoot><tr><td>Итого</td><td>${t.stockQty} шт.</td><td>${money(t.stockValue)}</td><td></td></tr></tfoot></table>
    <p class="sub">На ${fmtDate(state.to)}. Стоимость = остаток каждой партии × её цена закупки.</p>`;
}

function renderTab() {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  const body = $('#tabBody');
  if (state.tab === 'sales') {
    const s = core.salesDetail(db, q());
    body.innerHTML = s.length ? `<table><thead><tr><th>Дата</th><th class="l">Площадка</th><th class="l">Товар</th><th>Шт.</th><th>Цена</th><th>Выручка</th><th>Себест. FIFO</th><th>Расходы</th><th>Прибыль</th><th class="l">Источник</th></tr></thead><tbody>
      ${s.map((r) => `<tr class="click" data-sale="${r.id}"><td>${fmtDate(r.date)}</td><td class="l">${esc(r.marketplace)}</td><td class="l">${esc(r.product)}</td><td>${r.qty}</td><td>${money(r.unit_price)}</td><td>${money(r.revenue)}</td><td>${money(r.cogs)}</td><td>${money(r.expenses)}</td><td><b>${signed(r.profit)}</b></td><td class="l">${r.source === 'api' ? `<span class="tag api" title="${esc(r.external_id)}">API</span>` : '<span class="tag">вручную</span>'}</td></tr>`).join('')}
      </tbody></table><p class="sub">Нажмите на продажу, чтобы увидеть, из каких партий списана себестоимость.</p>` : '<p class="sub">Нет продаж за период</p>';
  }
  if (state.tab === 'receipts') {
    const r = core.receiptsList(db, q());
    body.innerHTML = `<table><thead><tr><th>Дата</th><th class="l">Товар</th><th>Кол-во</th><th>Цена закупки</th><th>Сумма</th><th class="l">Источник</th></tr></thead><tbody>
      ${r.map((x) => `<tr><td>${fmtDate(x.date)}</td><td class="l">${esc(x.product)}</td><td>${x.qty}</td><td>${money(x.unit_cost)}</td><td>${money(x.total)}</td><td class="l"><span class="tag">${x.source === 'import' ? 'импорт' : 'вручную'}</span></td></tr>`).join('')}</tbody></table>`;
  }
  if (state.tab === 'exp') body.innerHTML = expensesTable(core.expensesDetail(db, q()));
  if (state.tab === 'imports') {
    const h = core.importHistory(db);
    body.innerHTML = `<table><thead><tr><th class="l">Когда (UTC)</th><th class="l">Площадка</th><th class="l">Период операций</th><th>Получено</th><th>Новых</th><th>Обновлено</th></tr></thead><tbody>
      ${h.map((x) => `<tr><td class="l">${esc(x.fetched_at)}</td><td class="l">${esc(x.marketplace)}</td><td class="l">${fmtDate(x.period_from)} — ${fmtDate(x.period_to)}</td><td>${x.received}</td><td>${x.inserted}</td><td>${x.updated}</td></tr>`).join('')}</tbody></table>
      <p class="sub">Повторная загрузка тех же операций обновляет записи по ключу «площадка + ID операции» и не создаёт дублей.</p>`;
  }
  if (state.tab === 'sql') body.innerHTML = `<p class="sub">Этот запрос строит таблицы «Прибыль по товарам» и «По маркетплейсам» (файл sql/report.sql):</p><pre>${esc(sqlReport)}</pre>`;
}

function expensesTable(e) {
  return e.length ? `<table><thead><tr><th>Дата</th><th class="l">Площадка</th><th class="l">Товар</th><th class="l">Статья</th><th>Сумма</th><th class="l">Привязка</th></tr></thead><tbody>
    ${e.map((x) => `<tr><td>${fmtDate(x.date)}</td><td class="l">${esc(x.marketplace)}</td><td class="l">${esc(x.product)}</td><td class="l">${EXP[x.type]}</td><td>${money(x.amount)}</td><td class="l">${x.sale_id ? `продажа #${x.sale_id}` : '—'}</td></tr>`).join('')}
    </tbody><tfoot><tr><td colspan="4">Итого</td><td>${money(e.reduce((s, x) => s + x.amount, 0))}</td><td></td></tr></tfoot></table>` : '<p class="sub">Нет расходов за период</p>';
}

// --- детализация показателей ------------------------------------------------------
function drill(kind) {
  const rep = core.report(db, sqlReport, q());
  const stockRows = core.stock(db, sqlStock, { to: state.to });
  const t = core.totals(rep, stockRows);
  const sales = core.salesDetail(db, q());
  let title = '', html = '';
  const salesTable = (cols) => `<table><thead><tr><th>Дата</th><th class="l">Площадка</th><th class="l">Товар</th>${cols.map((c) => `<th>${c[0]}</th>`).join('')}</tr></thead><tbody>
    ${sales.map((r) => `<tr><td>${fmtDate(r.date)}</td><td class="l">${esc(r.marketplace)}</td><td class="l">${esc(r.product)}</td>${cols.map((c) => `<td>${c[1](r)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  if (kind === 'revenue') {
    title = `Выручка ${money(t.revenue)}`;
    html = `<div class="formula">Выручка = Σ (количество × цена) по продажам периода</div>` + salesTable([['Шт.', (r) => r.qty], ['Цена', (r) => money(r.unit_price)], ['Сумма', (r) => money(r.revenue)]]);
  }
  if (kind === 'cogs') {
    const c = core.cogsDetail(db, q());
    title = `Себестоимость ${money(t.cogs)}`;
    html = `<div class="formula">Каждая продажа списывает самые ранние партии, которые были на складе на её дату (FIFO).</div>
      <table><thead><tr><th>Продажа</th><th class="l">Площадка</th><th class="l">Товар</th><th class="l">Из партии</th><th>Шт.</th><th>Цена партии</th><th>Себест.</th></tr></thead><tbody>
      ${c.map((x) => `<tr><td>${fmtDate(x.sale_date)}</td><td class="l">${esc(x.marketplace)}</td><td class="l">${esc(x.product)}</td><td class="l">${fmtDate(x.receipt_date)} (#${x.receipt_id})</td><td>${x.qty}</td><td>${money(x.unit_cost)}</td><td>${money(x.cost)}</td></tr>`).join('')}</tbody></table>`;
  }
  if (kind === 'expenses') {
    title = `Расходы площадок ${money(t.expenses)}`;
    html = `<div class="formula">Комиссия ${money(t.commission)} + логистика ${money(t.logistics)} + реклама ${money(t.ads)}${t.other ? ` + прочее ${money(t.other)}` : ''}</div>` + expensesTable(core.expensesDetail(db, q()));
  }
  if (kind === 'profit' || kind === 'margin') {
    title = kind === 'profit' ? `Прибыль ${money(t.profit)}` : `Маржинальность ${pct(t.margin)}`;
    html = `<div class="formula">${kind === 'margin' ? `Маржинальность = прибыль ${money(t.profit)} / выручка ${money(t.revenue)} = ${pct(t.margin)}<br>` : ''}
      Прибыль = выручка ${money(t.revenue)} − себестоимость ${money(t.cogs)} − расходы ${money(t.expenses)} = <b>${money(t.profit)}</b></div>`
      + salesTable([['Выручка', (r) => money(r.revenue)], ['Себест.', (r) => money(r.cogs)], ['Расходы', (r) => money(r.expenses)], ['Прибыль', (r) => `<b>${signed(r.profit)}</b>`], ['Маржа', (r) => pct(r.revenue ? r.profit / r.revenue : 0)]]);
  }
  if (kind === 'stock') {
    title = `Товарные остатки ${money(t.stockValue)}`;
    html = `<div class="formula">Остаток партии = поступило − списано по FIFO продажами до ${fmtDate(state.to)}; стоимость = остаток × цена закупки партии.</div>
      <table><thead><tr><th class="l">Товар</th><th>Партия</th><th>Поступило</th><th>Осталось</th><th>Цена</th><th>Стоимость</th></tr></thead><tbody>
      ${stockRows.map((r) => `<tr><td class="l">${esc(r.product)}</td><td>${fmtDate(r.date)} (#${r.receipt_id})</td><td>${r.received}</td><td>${r.remaining}</td><td>${money(r.unit_cost)}</td><td>${money(r.remaining * r.unit_cost)}</td></tr>`).join('')}</tbody></table>`;
  }
  openDrill(title, html);
}

function saleDrill(id) {
  const s = core.salesDetail(db, { from: '0000-01-01', to: '9999-12-31', mp: 0 }).find((x) => x.id === id);
  const a = core.allocationsForSale(db, id);
  const e = core.expensesDetail(db, { from: s.date, to: s.date, mp: 0 }).filter((x) => x.sale_id === id);
  openDrill(`Продажа ${fmtDate(s.date)} · ${s.marketplace} · ${s.product}`, `
    <div class="formula">${s.qty} шт. × ${money(s.unit_price)} = выручка ${money(s.revenue)}; себестоимость ${money(s.cogs)}; расходы ${money(s.expenses)}; прибыль <b>${signed(s.profit)}</b></div>
    <div class="sub">Списание по FIFO</div>
    <table><thead><tr><th class="l">Партия</th><th>Шт.</th><th>Цена партии</th><th>Себест.</th></tr></thead><tbody>
    ${a.map((x) => `<tr><td class="l">${fmtDate(x.receipt_date)} (#${x.receipt_id}, всего ${x.receipt_qty} шт.)</td><td>${x.qty}</td><td>${money(x.unit_cost)}</td><td>${money(x.cost)}</td></tr>`).join('')}</tbody></table>
    <div class="sub">Расходы по продаже</div>${expensesTable(e)}
    ${s.external_id ? `<p class="sub">ID операции на площадке: ${esc(s.external_id)}</p>` : ''}`);
}

function openDrill(title, html) { $('#drillTitle').textContent = title; $('#drillBody').innerHTML = html; $('#drill').showModal(); }

// --- события ----------------------------------------------------------------------
function bind() {
  $('#preset').onchange = (e) => { if (e.target.value !== 'custom') applyPreset(e.target.value); render(); };
  $('#from').onchange = (e) => { state.from = e.target.value; $('#preset').value = 'custom'; render(); };
  $('#to').onchange = (e) => { state.to = e.target.value; $('#preset').value = 'custom'; render(); };
  $('#mp').onchange = (e) => { state.mp = Number(e.target.value); render(); };
  $('#kpis').onclick = (e) => { const b = e.target.closest('[data-drill]'); if (b) drill(b.dataset.drill); };
  $('#tabs').onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) { state.tab = b.dataset.tab; renderTab(); } };
  $('#tabBody').onclick = (e) => { const r = e.target.closest('[data-sale]'); if (r) saleDrill(Number(r.dataset.sale)); };
  document.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => {
    const dlg = b.dataset.open === 'sale' ? $('#formSale') : $('#formReceipt');
    dlg.querySelector('[name=date]').value = state.to;
    dlg.querySelector('.err').hidden = true;
    dlg.showModal();
  }));
  document.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => b.closest('dialog').close()));
  formHandler('#fReceipt', (v) => core.addReceipt(db, v), 'Поступление добавлено, показатели пересчитаны');
  formHandler('#fSale', (v) => core.addSale(db, v), 'Продажа добавлена, себестоимость FIFO пересчитана');
  $('#reimport').onclick = () => {
    try {
      const o = core.importOzon(db, data.ozon), w = core.importWb(db, data.wb);
      save(); render();
      const n = o.received + w.received;
      toast(`Получено ${n} ${plural(n, 'операция', 'операции', 'операций')}: новых ${o.inserted + w.inserted}, обновлено ${o.updated + w.updated}. Дублей нет.`);
    } catch (e) { toast(e.message); }
  };
  $('#reset').onclick = () => { db = seed(); save(); fillSelects(); applyPreset('all'); render(); toast('Восстановлены тестовые данные задания'); };
}

function formHandler(sel, fn, ok) {
  const f = $(sel);
  f.onsubmit = (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    for (const k of Object.keys(v)) if (k !== 'date') v[k] = Number(v[k]);
    try {
      fn(v);
      save();
      const r = core.dateRange(db);
      if (v.date > state.to || v.date < state.from) { state.from = r.min < state.from ? r.min : state.from; state.to = r.max > state.to ? r.max : state.to; $('#from').value = state.from; $('#to').value = state.to; }
      render(); f.closest('dialog').close(); toast(ok);
    } catch (err) { const p = f.querySelector('.err'); p.textContent = err.message; p.hidden = false; }
  };
}

boot().catch((e) => { document.body.insertAdjacentHTML('afterbegin', `<p style="padding:20px;color:#c2410c">Не удалось запустить: ${esc(e.message)}. Откройте через локальный сервер (см. README).</p>`); });
