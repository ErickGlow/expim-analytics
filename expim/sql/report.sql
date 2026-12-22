-- P&L по товарам и маркетплейсам за период.
-- Параметры: $from, $to — даты 'YYYY-MM-DD'; $mp — id маркетплейса или 0 (все).
-- Выручка и себестоимость берутся по продажам периода, себестоимость — из FIFO-списаний,
-- расходы — по дате расхода. Суммы в копейках.
WITH
rev AS (
  SELECT product_id, marketplace_id,
         SUM(qty)              AS qty,
         SUM(qty * unit_price) AS revenue
  FROM sales
  WHERE date BETWEEN $from AND $to AND ($mp = 0 OR marketplace_id = $mp)
  GROUP BY product_id, marketplace_id
),
cogs AS (
  SELECT s.product_id, s.marketplace_id,
         SUM(a.qty * a.unit_cost) AS cogs
  FROM sales s
  JOIN fifo_allocations a ON a.sale_id = s.id
  WHERE s.date BETWEEN $from AND $to AND ($mp = 0 OR s.marketplace_id = $mp)
  GROUP BY s.product_id, s.marketplace_id
),
exp AS (
  SELECT product_id, marketplace_id,
         SUM(amount)                                            AS expenses,
         SUM(CASE WHEN type = 'commission' THEN amount ELSE 0 END) AS commission,
         SUM(CASE WHEN type = 'logistics'  THEN amount ELSE 0 END) AS logistics,
         SUM(CASE WHEN type = 'ads'        THEN amount ELSE 0 END) AS ads,
         SUM(CASE WHEN type = 'other'      THEN amount ELSE 0 END) AS other
  FROM expenses
  WHERE date BETWEEN $from AND $to AND ($mp = 0 OR marketplace_id = $mp)
    AND product_id IS NOT NULL AND marketplace_id IS NOT NULL
  GROUP BY product_id, marketplace_id
),
keys AS (
  SELECT product_id, marketplace_id FROM rev
  UNION
  SELECT product_id, marketplace_id FROM exp
)
SELECT
  p.id   AS product_id,  p.name AS product,
  m.id   AS marketplace_id, m.name AS marketplace,
  COALESCE(r.qty, 0)        AS qty,
  COALESCE(r.revenue, 0)    AS revenue,
  COALESCE(c.cogs, 0)       AS cogs,
  COALESCE(e.commission, 0) AS commission,
  COALESCE(e.logistics, 0)  AS logistics,
  COALESCE(e.ads, 0)        AS ads,
  COALESCE(e.other, 0)      AS other,
  COALESCE(e.expenses, 0)   AS expenses,
  COALESCE(r.revenue, 0) - COALESCE(c.cogs, 0) - COALESCE(e.expenses, 0) AS profit
FROM keys k
JOIN products     p ON p.id = k.product_id
JOIN marketplaces m ON m.id = k.marketplace_id
LEFT JOIN rev  r ON r.product_id = k.product_id AND r.marketplace_id = k.marketplace_id
LEFT JOIN cogs c ON c.product_id = k.product_id AND c.marketplace_id = k.marketplace_id
LEFT JOIN exp  e ON e.product_id = k.product_id AND e.marketplace_id = k.marketplace_id
ORDER BY profit DESC;
