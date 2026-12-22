import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateFifo } from '../src/fifo.js';

const receipts = [
  { id: 1, product_id: 'A', date: '2026-12-01', qty: 1, unit_cost: 800 },
  { id: 2, product_id: 'A', date: '2026-12-03', qty: 3, unit_cost: 1000 },
  { id: 3, product_id: 'B', date: '2026-12-04', qty: 5, unit_cost: 600 },
];
const sales = [
  { id: 10, product_id: 'A', date: '2026-12-05', qty: 2 },
  { id: 11, product_id: 'A', date: '2026-12-06', qty: 1 },
  { id: 12, product_id: 'B', date: '2026-12-07', qty: 2 },
];
const costOf = (allocs, saleId) => allocs.filter((a) => a.sale_id === saleId).reduce((s, a) => s + a.qty * a.unit_cost, 0);

test('FIFO: первая продажа Товара А списывает 1 шт. по 800 и 1 шт. по 1000', () => {
  const { allocations, shortages } = allocateFifo(receipts, sales);
  assert.equal(shortages.length, 0);
  assert.equal(costOf(allocations, 10), 1800);
  assert.equal(costOf(allocations, 11), 1000);
  assert.equal(costOf(allocations, 12), 1200);
});

test('FIFO: поступление задним числом меняет себестоимость уже прошедших продаж', () => {
  // 02.12 пришла ещё 1 шт. Товара А по 700 — она раньше партии по 1000 и должна уйти во вторую единицу продажи 05.12.
  const backdated = [...receipts, { id: 4, product_id: 'A', date: '2026-12-02', qty: 1, unit_cost: 700 }];
  const { allocations } = allocateFifo(backdated, sales);
  assert.equal(costOf(allocations, 10), 800 + 700);
  assert.equal(costOf(allocations, 11), 1000);
});

test('FIFO: нельзя продать больше, чем было на складе на дату продажи', () => {
  const { shortages } = allocateFifo(receipts, [{ id: 20, product_id: 'A', date: '2026-12-02', qty: 2 }]);
  // На 02.12 есть только 1 шт. (партия 03.12 ещё не пришла).
  assert.deepEqual(shortages, [{ sale_id: 20, product_id: 'A', missing: 1 }]);
});
