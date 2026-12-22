// Чистая функция расчёта себестоимости по FIFO. Не знает про БД и UI — поэтому её легко тестировать.
//
// receipts: [{id, product_id, date, qty, unit_cost}]
// sales:    [{id, product_id, date, qty}]
// returns:  [{sale_id, qty}] — возвращённые единицы уменьшают проданное количество продажи
//           (товар возвращается на склад по той же себестоимости, по которой был списан).
//
// Возвращает { allocations: [{sale_id, receipt_id, qty, unit_cost}], shortages: [{sale_id, product_id, missing}] }.
// Порядок строго детерминирован: по дате, затем по id. Поэтому пересчёт после изменения
// данных задним числом всегда даёт один и тот же результат.

const byDateThenId = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id);

export function allocateFifo(receipts, sales, returns = []) {
  const returned = new Map();
  for (const r of returns) returned.set(r.sale_id, (returned.get(r.sale_id) || 0) + r.qty);

  const lotsByProduct = new Map();
  for (const r of [...receipts].sort(byDateThenId)) {
    if (!lotsByProduct.has(r.product_id)) lotsByProduct.set(r.product_id, []);
    lotsByProduct.get(r.product_id).push({ id: r.id, date: r.date, left: r.qty, unit_cost: r.unit_cost });
  }

  const allocations = [];
  const shortages = [];

  for (const s of [...sales].sort(byDateThenId)) {
    let need = s.qty - (returned.get(s.id) || 0);
    if (need <= 0) continue;
    // В лот можно списать только товар, который поступил не позже даты продажи.
    const lots = (lotsByProduct.get(s.product_id) || []).filter((l) => l.date <= s.date);
    for (const lot of lots) {
      if (need === 0) break;
      if (lot.left === 0) continue;
      const take = Math.min(lot.left, need);
      lot.left -= take;
      need -= take;
      allocations.push({ sale_id: s.id, receipt_id: lot.id, qty: take, unit_cost: lot.unit_cost });
    }
    if (need > 0) shortages.push({ sale_id: s.id, product_id: s.product_id, missing: need });
  }

  return { allocations, shortages };
}
