const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const context = globals => vm.createContext(globals);
const load = (file, target) => vm.runInContext(read(file), target, {filename: file});
const extract = (source, start, end) => {
  const first = source.indexOf(start);
  const last = end ? source.indexOf(end, first + start.length) : source.length;
  assert.ok(first >= 0 && last > first);
  return source.slice(first, last);
};

async function main() {
  const html = read('site/index.html');
  const app = read('site/app.js');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, id] of app.matchAll(/\$\('([\w-]+)'\)/g)) assert.ok(ids.includes(id), id);
  const pwa = JSON.parse(read('site/manifest.webmanifest'));
  assert.deepEqual([pwa.start_url, pwa.scope, pwa.display], ['./', './', 'standalone']);
  for (const icon of pwa.icons) assert.ok(fs.existsSync(path.join(root, 'site', icon.src)));
  const manifest = JSON.parse(read('extension/manifest.json'));
  const scripts = [manifest.background.service_worker, ...manifest.content_scripts.flatMap(entry => entry.js)];
  for (const script of scripts) assert.ok(fs.existsSync(path.join(root, 'extension', script)), script);
  for (const [, script] of read('extension/stock-worker.js').matchAll(/'([\w-]+\.js)'/g)) {
    assert.ok(fs.existsSync(path.join(root, 'extension', script)), script);
  }

  const analytics = context({});
  vm.runInContext(extract(app, 'function shipmentPeriodTotals', 'function renderShipmentTotals'), analytics);
  assert.equal(analytics.shipmentPeriodTotals([{value: 0}, {value: null}, {value: 50}]).covered, 2);
  assert.equal(analytics.shipmentPeriodChange(120, 100, new Intl.NumberFormat('ru-RU')).text, '↑ 20%');

  const transaction = context({});
  load('extension/transactions.js', transaction);
  const details = '25 ноября 2026\n20:00\nID 123456\nПодготовка к отгрузке\n136 шт\n20:01\nID 123456\nСтикеровка\n136 шт\n24.11.2026\n20:00\nID 123456\nПодготовка к отгрузке\n196 шт';
  const report = transaction.summarizeTransactions(details, '25 ноября 2026', '123456');
  assert.equal(report.totals.prepared, 136);
  assert.equal(report.history['24.11.2026'].prepared, 196);

  const calls = [];
  const worker = context({
    saveWarehouse: async job => calls.push(['saved', job.cells.length]),
    storeJob: async () => {},
    runParallelWarehouse: async (_, remaining) => calls.push(['parallel', ...remaining]),
    runWarehouse: async (_, remaining) => calls.push(['single', ...remaining])
  });
  vm.runInContext(extract(read('extension/warehouse-job.js'), 'async function resumeWarehouse'), worker);
  await worker.resumeWarehouse({addresses: ['A', 'B', 'C'], checked: 1, cells: [{}], parallel: true}, 1, {});
  assert.deepEqual(calls, [['saved', 1], ['parallel', 'B', 'C']]);

  const reader = context({
    Session: {getActiveUser: () => ({getEmail: () => 'other@example.test'})},
    PropertiesService: {getScriptProperties: () => ({getProperty: () => 'worker@example.test'})}
  });
  load('reader/Code.gs', reader);
  assert.throws(() => reader.loadMobileDashboard(), /нет доступа/);
  reader.pfcJournalValues_ = () => ({book: {getSheetByName: () => null}});
  reader.pfcStockWithStoreNames_ = () => [];
  reader.readLocations_ = () => [];
  reader.pfcChanges_ = () => ({snapshots: []});
  assert.equal(reader.loadMobileDashboard().rows.length, 0);

  const writer = context({Utilities: {formatDate: () => '2026-11-25T12:00:00.000'}});
  load('writer/Code.gs', writer);
  const product = writer.makeRows_({id: '12345678-1234-1234-1234-123456789012',
    time: '2026-11-25T09:00:00Z', mx: '04.01.01', empty: false,
    rows: [{barcode: '0123', name: '=1+1', quantity: 7, article: '123456789'}]})[0];
  assert.equal(product[4], '0123');
  assert.equal(product[5], "'=1+1");
  assert.equal(product[7], '123456789');
  // Feed journal rows in the same layout produced by saveSnapshot.
  const values = [];
  const active = ['04.01.01', '04.01.02'];
  const addBatch = (id, runId, scope, time, mx, quantity) => {
    const rows = writer.makeRows_({id, time, mx, empty: quantity == null,
      rows: quantity == null ? [] : [{barcode: '0123', name: 'Товар', quantity, article: '123456789'}]});
    values.push(...rows.map(row => [...row, runId, scope.join(',')]));
  };
  const snapshotIds = Array.from({length: 7}, (_, i) => '12345678-1234-1234-1234-12345678901' + i);
  writer.Utilities.formatDate = date => new Date(date.getTime() + 10800000).toISOString().slice(0, -1);
  const first = '2026-11-24T19:01:00Z';
  const second = '2026-11-25T19:01:00Z';
  const third = '2026-11-26T19:01:00Z';
  addBatch(snapshotIds[0], snapshotIds[4], active, first, active[0], 10);
  addBatch(snapshotIds[1], snapshotIds[4], active, first, active[1], null);
  addBatch(snapshotIds[2], snapshotIds[5], active, second, active[0], 7);
  addBatch(snapshotIds[3], snapshotIds[5], active, second, active[1], null);
  // The catalogue has changed and this unfinished run covers both current addresses plus a former address.
  addBatch(snapshotIds[4], snapshotIds[6], [...active, '04.01.03'], third, active[0], 2);
  values.push([...writer.makeRows_({id: snapshotIds[4], time: third, mx: active[1], empty: true, rows: []})[0], snapshotIds[6], '']);
  load('reader/Code.gs', reader);
  load('reader/Locations.gs', reader);
  reader.readLocations_ = () => active.map(mx => [mx, true]);
  const book = {getSheetByName: name => name === 'Продавцы WB' ? {
    getLastRow: () => 2,
    getRange: () => ({getDisplayValues: () => [
      ['Магазин WB', 'Артикул WB', '', '', '', ''],
      ['Магазин', '123456789', '', '', '', '']
    ]})
  } : null};
  const displayed = values.map(row => row.map(String));
  const stock = reader.pfcStockRows_(values, displayed);
  assert.equal(stock.detail[0][4], 2, 'Текущий остаток включает свежую запись частичного обхода');
  const reportAfterScan = reader.pfcChanges_({book, values, displayed});
  assert.equal(reportAfterScan.checked, 2);
  assert.equal(reportAfterScan.products[0].was, 10);
  assert.equal(reportAfterScan.products[0].now, 7, 'Отчёт об изменениях берёт последний полный обход');
  assert.equal(reportAfterScan.storeDeclines[0].items[0][5], 7);
  assert.equal(reportAfterScan.replenishment.date, '2026-11-25');
  assert.equal(reportAfterScan.replenishment.items[0].units, 3);
  assert.equal(reportAfterScan.replenishment.items[0].quantity, 7);

  console.log('Пройдены проверки разметки, PWA, ресурсов расширения, аналитики, транзакций, возобновления, доступа, формата журнала и отчётов по полным обходам.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
