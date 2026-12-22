-- EXPIM: основа товарного учёта и управленческой аналитики.
-- Все денежные суммы хранятся в копейках (INTEGER), даты — ISO 'YYYY-MM-DD'.
PRAGMA foreign_keys = ON;

-- Справочники ---------------------------------------------------------------
CREATE TABLE products (
  id    INTEGER PRIMARY KEY,
  sku   TEXT NOT NULL UNIQUE,          -- внутренний артикул компании
  name  TEXT NOT NULL
);

CREATE TABLE marketplaces (
  id    INTEGER PRIMARY KEY,
  code  TEXT NOT NULL UNIQUE,          -- 'ozon', 'wb', далее любые новые площадки
  name  TEXT NOT NULL
);

-- Один товар — разные идентификаторы на разных площадках (offer_id Ozon, nmId WB).
CREATE TABLE marketplace_listings (
  id              INTEGER PRIMARY KEY,
  product_id      INTEGER NOT NULL REFERENCES products(id),
  marketplace_id  INTEGER NOT NULL REFERENCES marketplaces(id),
  external_id     TEXT NOT NULL,
  UNIQUE (marketplace_id, external_id),
  UNIQUE (product_id, marketplace_id)
);

-- Операции ------------------------------------------------------------------
-- Поступление = партия товара. Один товар закупается много раз по разным ценам.
CREATE TABLE receipts (
  id          INTEGER PRIMARY KEY,
  date        TEXT NOT NULL,
  product_id  INTEGER NOT NULL REFERENCES products(id),
  qty         INTEGER NOT NULL CHECK (qty > 0),
  unit_cost   INTEGER NOT NULL CHECK (unit_cost >= 0),
  source      TEXT NOT NULL DEFAULT 'manual',
  created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Продажа. external_id + marketplace_id делают загрузку из API идемпотентной:
-- повторно полученная операция обновляется, а не дублируется.
CREATE TABLE sales (
  id              INTEGER PRIMARY KEY,
  date            TEXT NOT NULL,
  marketplace_id  INTEGER NOT NULL REFERENCES marketplaces(id),
  product_id      INTEGER NOT NULL REFERENCES products(id),
  qty             INTEGER NOT NULL CHECK (qty > 0),
  unit_price      INTEGER NOT NULL CHECK (unit_price >= 0),
  external_id     TEXT,
  source          TEXT NOT NULL DEFAULT 'manual',
  updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (marketplace_id, external_id)
);

-- Возврат привязан к продаже: товар возвращается в остаток по себестоимости этой продажи.
CREATE TABLE returns (
  id           INTEGER PRIMARY KEY,
  date         TEXT NOT NULL,
  sale_id      INTEGER NOT NULL REFERENCES sales(id),
  qty          INTEGER NOT NULL CHECK (qty > 0),
  external_id  TEXT
);

-- Расходы маркетплейса: комиссия, логистика, реклама. sale_id — если расход относится
-- к конкретной продаже; иначе расход привязан к товару и площадке за дату.
CREATE TABLE expenses (
  id              INTEGER PRIMARY KEY,
  date            TEXT NOT NULL,
  marketplace_id  INTEGER REFERENCES marketplaces(id),
  product_id      INTEGER REFERENCES products(id),
  sale_id         INTEGER REFERENCES sales(id) ON DELETE CASCADE,
  type            TEXT NOT NULL CHECK (type IN ('commission','logistics','ads','other')),
  amount          INTEGER NOT NULL CHECK (amount >= 0),
  external_id     TEXT,
  UNIQUE (marketplace_id, external_id)
);

-- Результат расчёта FIFO: из каких партий и по какой цене списана каждая продажа.
-- Это производные данные, их всегда можно пересчитать из receipts + sales.
CREATE TABLE fifo_allocations (
  id          INTEGER PRIMARY KEY,
  sale_id     INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  receipt_id  INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  qty         INTEGER NOT NULL CHECK (qty > 0),
  unit_cost   INTEGER NOT NULL
);

-- Журнал загрузок из API: контроль полноты и повторов.
CREATE TABLE import_log (
  id              INTEGER PRIMARY KEY,
  marketplace_id  INTEGER REFERENCES marketplaces(id),
  fetched_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  period_from     TEXT,
  period_to       TEXT,
  received        INTEGER NOT NULL,
  inserted        INTEGER NOT NULL,
  updated         INTEGER NOT NULL
);

CREATE INDEX idx_sales_date      ON sales (date);
CREATE INDEX idx_sales_prod_mp   ON sales (product_id, marketplace_id);
CREATE INDEX idx_receipts_prod   ON receipts (product_id, date);
CREATE INDEX idx_expenses_date   ON expenses (date);
CREATE INDEX idx_alloc_sale      ON fifo_allocations (sale_id);
CREATE INDEX idx_alloc_receipt   ON fifo_allocations (receipt_id);
