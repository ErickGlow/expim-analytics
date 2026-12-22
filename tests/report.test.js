import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core.js';
import { seededDb, json, SQL_REPORT, SQL_STOCK, ALL } from './helpers.js';

const k = (rub) => rub * 100; // копейки

test('Отчёт SQL на данных задания: выручка 6 900, себестоимость 4 000, расходы 1 290, прибыль 1 610', async () => {
  const db = await seededDb();
  const t = core.totals(core.report(db, SQL_REPORT, ALL), core.stock(db, SQL_STOCK, ALL));
  assert.equal(t.revenue, k(6900));
  assert.equal(t.cogs, k(4000));
  assert.equal(t.expenses, k(1290));
  assert.equal(t.profit, k(1610));
  assert.equal(t.stockValue, k(2800)); // А: 1 × 1 000, Б: 3 × 600
  assert.equal(Math.round(t.margin * 1000) / 10, 23.3);
});

test('Повторная загрузка тех же операций из API не создаёт дублей', async () => {
  const db = await seededDb();
  const again = core.importOzon(db, json('data/mock_api/ozon_postings.json'));
  assert.deepEqual({ inserted: again.inserted, updated: again.updated }, { inserted: 0, updated: 2 });
  const t = core.totals(core.report(db, SQL_REPORT, ALL), core.stock(db, SQL_STOCK, ALL));
  assert.equal(t.revenue, k(6900));
});

test('Новая продажа пересчитывает показатели, а продажа сверх остатка отклоняется целиком', async () => {
  const db = await seededDb();
  const [a] = core.listProducts(db).filter((p) => p.name === 'Товар А');
  core.addSale(db, { date: '2026-12-08', marketplace_id: 2, product_id: a.id, qty: 1, unit_price_rub: 1600, commission_rub: 160 });
  let t = core.totals(core.report(db, SQL_REPORT, ALL), core.stock(db, SQL_STOCK, ALL));
  assert.equal(t.revenue, k(8500));
  assert.equal(t.profit, k(1610 + 1600 - 1000 - 160));
  assert.throws(() => core.addSale(db, { date: '2026-12-09', marketplace_id: 1, product_id: a.id, qty: 5, unit_price_rub: 1500 }),
    /Недостаточно остатка/);
  t = core.totals(core.report(db, SQL_REPORT, ALL), core.stock(db, SQL_STOCK, ALL));
  assert.equal(t.revenue, k(8500)); // откат: ничего не изменилось
});
