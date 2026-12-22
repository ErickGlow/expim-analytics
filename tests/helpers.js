import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';
import * as core from '../src/core.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
export const json = (p) => JSON.parse(read(p));
export const SQL_REPORT = read('sql/report.sql');
export const SQL_STOCK = read('sql/stock.sql');

// Собирает БД с тестовыми данными из задания так же, как это делает интерфейс.
export async function seededDb() {
  const SQL = await initSqlJs();
  const db = core.createDb(SQL, read('sql/schema.sql'));
  core.loadCatalog(db, json('data/catalog.json'));
  core.loadReceipts(db, json('data/receipts.json'));
  core.importOzon(db, json('data/mock_api/ozon_postings.json'));
  core.importWb(db, json('data/mock_api/wb_sales.json'));
  return db;
}
export const ALL = { from: '2000-01-01', to: '2099-12-31', mp: 0 };
