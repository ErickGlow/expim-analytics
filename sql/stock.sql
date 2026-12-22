-- Остатки по партиям на дату $to: поступило минус списано по FIFO продажами до этой даты.
SELECT
  p.id AS product_id, p.name AS product,
  r.id AS receipt_id, r.date, r.unit_cost, r.qty AS received,
  r.qty - COALESCE((
    SELECT SUM(a.qty)
    FROM fifo_allocations a
    JOIN sales s ON s.id = a.sale_id
    WHERE a.receipt_id = r.id AND s.date <= $to
  ), 0) AS remaining
FROM receipts r
JOIN products p ON p.id = r.product_id
WHERE r.date <= $to
ORDER BY p.name, r.date, r.id;
