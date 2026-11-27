function doGet(event) {
  const request = event && event.parameter && event.parameter.stockJson;
  if (request && /^[a-f0-9-]{36}$/.test(request)) {
    let packet;
    try {
      const journal = pfcJournalValues_();
      packet = {type: 'pfc-stock-response', nonce: request,
        rows: pfcStockWithStoreNames_(journal)};
      try { packet.locations = readLocations_(journal.book) ?? defaultLocations_(); }
      catch (error) { packet.locationsError = error.message; }
      try { packet.changes = pfcChanges_(journal); }
      catch (error) { packet.changes = {error: error.message}; }
    } catch (error) {
      packet = {type: 'pfc-stock-response', nonce: request, error: error.message};
    }
    return ContentService.createTextOutput(JSON.stringify(packet))
      .setMimeType(ContentService.MimeType.JSON);
  }
  const mobileNonce = event?.parameter?.mobileBridge;
  if (mobileNonce && /^[a-f0-9-]{36}$/.test(mobileNonce)) {
    const page = HtmlService.createTemplateFromFile('MobileBridge');
    const origin = PropertiesService.getScriptProperties().getProperty('SITE_ORIGIN') || '';
    if (!/^https:\/\/[a-z0-9-]+\.github\.io$/.test(origin)) {
      throw new Error('Укажите SITE_ORIGIN в свойствах проекта чтения.');
    }
    page.nonce = mobileNonce;
    page.target = origin;
    return page.evaluate().setTitle('ПФЦ · Вход и загрузка данных');
  }
  if (event?.parameter?.mobile === '1') {
    return HtmlService.createHtmlOutputFromFile('Mobile')
      .setTitle('ПФЦ · Мобильный склад')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  return HtmlService.createHtmlOutputFromFile('Reader').setTitle('Доступ к остаткам ПФЦ');
}

function loadMobileWarehouse() {
  const journal = pfcJournalValues_();
  return {
    rows: pfcStockWithStoreNames_(journal),
    locations: readLocations_(journal.book) ?? defaultLocations_()
  };
}

function loadMobileDashboard() {
  const journal = pfcJournalValues_();
  const shipments = journal.book.getSheetByName('Подготовка к отгрузке по дням');
  const history = {};
  const warehouseId = PropertiesService.getScriptProperties().getProperty('PFC_ID');
  if (shipments && shipments.getLastRow() > 1) {
    const data = shipments.getRange(2, 1, shipments.getLastRow() - 1, 3).getValues();
    for (const [date, pfc, count] of data) {
      if (/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(date) && String(pfc) === warehouseId &&
          Number.isSafeInteger(count) && count >= 0) history[date] = {prepared: count};
    }
  }
  const result = {
    rows: pfcStockWithStoreNames_(journal),
    locations: readLocations_(journal.book) ?? defaultLocations_(),
    history
  };
  try { result.changes = pfcChanges_(journal); }
  catch (error) { result.changes = {error: error.message}; }
  return result;
}

function loadStock() {
  const journal = pfcJournalValues_();
  return pfcStockWithStoreNames_(journal);
}

function pfcStockWithStoreNames_(journal) {
  const rows = pfcStockRows_(journal.values, journal.displayed).detail;
  const stores = pfcStoresByArticle_(journal.book);
  for (const row of rows) {
    row[6] = row[1] === 'С товаром' ? stores.get(String(row[5]).trim()) || '' : '';
  }
  return rows;
}

function pfcStoresByArticle_(book) {
  const sheet = book.getSheetByName('Продавцы WB');
  const stores = new Map();
  if (!sheet || sheet.getLastRow() < 2) return stores;
  const rows = sheet.getRange(1, 1, sheet.getLastRow(), 6).getDisplayValues();
  const headers = rows[0].map(value => value.trim());
  const storeIndex = headers.indexOf('Магазин WB');
  const articleIndex = headers.findIndex(value => value === 'Артикул WB' || value === 'Артикулы WB');
  if (storeIndex < 0 || articleIndex < 0) return stores;

  const conflicts = new Set();
  for (const row of rows.slice(1)) {
    const store = row[storeIndex].trim();
    if (!store) continue;
    for (const value of row[articleIndex].split(',')) {
      const article = value.trim();
      if (!/^[1-9]\d{0,15}$/.test(article) || conflicts.has(article)) continue;
      if (stores.has(article) && stores.get(article) !== store) {
        stores.delete(article);
        conflicts.add(article);
      } else {
        stores.set(article, store);
      }
    }
  }
  return stores;
}

function pfcJournalValues_() {
  const config = PropertiesService.getScriptProperties();
  const email = Session.getActiveUser().getEmail().trim().toLowerCase();
  const allowed = (config.getProperty('ALLOWED_EMAILS') || '').split(',')
    .map(value => value.trim().toLowerCase()).filter(Boolean);
  if (!email || !allowed.includes(email)) throw new Error('У этого аккаунта нет доступа к ПФЦ.');
  const id = config.getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('Администратор ещё не указал таблицу.');
  const book = SpreadsheetApp.openById(id);
  const sheet = book.getSheetByName('Журнал МХ');
  if (!sheet || sheet.getLastRow() < 2) return {book, values: [], displayed: []};
  const grouped = sheet.getLastColumn() >= 10 && sheet.getRange(1, 10).getValue() === 'ID обхода';
  const scoped = grouped && sheet.getLastColumn() >= 11 && sheet.getRange(1, 11).getValue() === 'План обхода';
  const range = sheet.getRange(2, 1, sheet.getLastRow() - 1, scoped ? 11 : grouped ? 10 : 9);
  return {book, values: range.getValues(), displayed: range.getDisplayValues()};
}

function pfcStockRows_(values, displayed) {
  const locations = new Map();
  const batches = new Map();
  values.forEach((row, index) => {
    const [id, date, , status, , , count] = row;
    const view = displayed[index];
    const mx = view[2].trim();
    if (!id || !/^\d{2,3}\.\d{2}\.\d{2,}$/.test(mx) ||
        (status !== 'С товаром' && status !== 'Ничего не найдено')) return;
    const time = date instanceof Date ? date.getTime()
      : typeof date === 'number' ? (date - 25569) * 86400000 - 10800000
      : Date.parse(date);
    if (!Number.isFinite(time)) throw new Error('Не распознана дата в журнале, строка ' + (index + 2));
    if (status === 'С товаром' && (!/^[A-Za-z0-9]{1,32}$/.test(view[4]) || !Number.isSafeInteger(count) || count < 0)) {
      throw new Error('Проверьте баркод и количество в журнале, строка ' + (index + 2));
    }
    const key = mx + '\n' + id;
    let batch = batches.get(key);
    if (!batch) {
      batch = {mx, time, index, rows: []};
      batches.set(key, batch);
    }
    batch.rows.push([mx, status, view[4], view[5], status === 'С товаром' ? count : '', view[7], view[8], view[1]]);
    const previous = locations.get(mx);
    if (!previous || batch.time > previous.time || (batch.time === previous.time && batch.index > previous.index)) {
      locations.set(mx, batch);
    }
  });

  const detail = [...locations.values()].sort((a, b) =>
    a.mx.localeCompare(b.mx, 'ru', {numeric: true})).flatMap(batch => batch.rows);
  const products = new Map();
  for (const [mx, status, barcode, name, count, article, brand] of detail) {
    if (status !== 'С товаром') continue;
    const product = products.get(barcode) || {name, article, brand, count: 0, locations: new Set()};
    product.count += count;
    product.locations.add(mx);
    if (!product.article) product.article = article;
    if (!product.brand) product.brand = brand;
    products.set(barcode, product);
  }
  const totals = [...products.entries()].sort(([left], [right]) => left.localeCompare(right))
    .map(([barcode, item]) => [barcode, item.name, item.count, [...item.locations].join(', '), item.article, item.brand]);
  return {detail, totals, locations: locations.size};
}


function pfcChanges_({book, values, displayed}) {
  const addressSet = new Set((readLocations_(book) || []).filter(([, active]) => active).map(([mx]) => mx));
  const batches = new Map();
  const records = new Map();
  const groups = new Map();
  const scopes = new Map();
  values.forEach((row, i) => {
    const [id, date, , status, , , quantity] = row;
    const [, stamp, mx, , barcode, name, , article] = displayed[i];
    if (!id || !validLocation_(mx) || !['С товаром', 'Ничего не найдено'].includes(status)) return;
    const time = date instanceof Date ? date.getTime()
      : typeof date === 'number' ? (date - 25569) * 86400000 - 10800000 : Date.parse(date);
    if (!Number.isFinite(time)) return;
    if (!batches.has(id)) batches.set(id, new Map());
    const batch = batches.get(id);
    if (row[9] && !groups.has(id)) groups.set(id, row[9]);
    if (row[9] && row[10] && !scopes.has(row[9])) scopes.set(row[9], String(row[10]).split(',').filter(validLocation_));
    if (!batch.has(mx)) {
      const entry = {time, stamp, index: i, products: new Map(), valid: true, status};
      batch.set(mx, entry);
      if (!records.has(mx)) records.set(mx, []);
      records.get(mx).push(entry);
    }
    const entry = batch.get(mx);
    if (entry.time !== time || entry.status !== status) entry.valid = false;
    if (status === 'С товаром') {
      if (!barcode || !Number.isSafeInteger(quantity) || quantity < 0 || entry.products.has(barcode)) entry.valid = false;
      else entry.products.set(barcode, {name, quantity, article});
    }
  });
  const history = [];
  const runs = new Map();
  for (const [id, batch] of batches) {
    const runId = groups.get(id);
    const key = runId ? 'run:' + runId : 'batch:' + id;
    if (!runs.has(key)) runs.set(key, {palletRun: Boolean(runId && !scopes.has(runId)), scope: scopes.get(runId), cells: new Map()});
    const run = runs.get(key);
    for (const [mx, entry] of batch) {
      if (!entry.valid) continue;
      const previous = run.cells.get(mx);
      if (!previous || entry.time > previous.time ||
          (entry.time === previous.time && entry.index > previous.index)) run.cells.set(mx, entry);
    }
  }
  for (const [id, run] of runs) {
    const entries = [...run.cells];
    if (!entries.length) continue;
    const end = entries.reduce((a, b) => a[1].time >= b[1].time ? a : b)[1];
    const started = entries.reduce((time, [, cell]) => Math.min(time, cell.time), Infinity);
    history.push({id, started, time: end.time, stamp: end.stamp, cells: entries, palletRun: run.palletRun, scope: run.scope});
  }
  history.sort((a, b) => b.time - a.time);
  const snapshots = history.slice(0, 20).map(({id, stamp, cells, palletRun, scope}) => ({
    id, stamp, palletRun, scope, cells: cells.map(([mx, entry]) => [mx, [...entry.products].map(
      ([barcode, item]) => [barcode, item.name, item.quantity])])
  }));
  const stores = pfcStoresByArticle_(book);
  const storeDeclines = pfcStoreDeclines_(history, addressSet, stores);
  const replenishment = pfcReplenishment_(history, addressSet, stores);
  const latest = history.find(scan => pfcCompleteScan_(scan, addressSet));
  if (!latest) return {unavailable: true, snapshots, storeDeclines, replenishment};
  const products = new Map();
  const missing = [];
  let baselineEnd;
  for (const [mx, after] of latest.cells) {
    const before = records.get(mx).filter(entry => entry.valid && entry.time < latest.started)
      .reduce((a, b) => !a || b.time > a.time || (b.time === a.time && b.index > a.index) ? b : a, null);
    if (!before) { missing.push(mx); continue; }
    if (!baselineEnd || before.time > baselineEnd.time) baselineEnd = before;
    for (const barcode of new Set([...before.products.keys(), ...after.products.keys()])) {
      const old = before.products.get(barcode);
      const next = after.products.get(barcode);
      const was = old ? old.quantity : 0;
      const now = next ? next.quantity : 0;
      if (!products.has(barcode)) products.set(barcode, {barcode, name: (next || old).name, was: 0, now: 0, cells: []});
      const product = products.get(barcode);
      product.was += was;
      product.now += now;
      if (was !== now) product.cells.push({mx, was, now});
    }
  }
  return {snapshots, storeDeclines, replenishment, checked: latest.cells.length - missing.length, missing, from: baselineEnd?.stamp || '',
    to: latest.stamp, products: [...products.values()].filter(item => item.cells.length)
      .sort((a, b) => Math.abs(b.now - b.was) - Math.abs(a.now - a.was))};
}

function pfcCompleteScan_(scan, active) {
  if (!active.size || scan.cells.length !== active.size || !scan.cells.every(([mx]) => active.has(mx))) return false;
  if (!scan.scope) return !scan.id.startsWith('run:');
  return scan.scope.length === active.size && new Set(scan.scope).size === active.size && scan.scope.every(mx => active.has(mx));
}

function pfcStoreDeclines_(history, active, stores) {
  const dayMs = 86400000;
  const moscowDay = time => Math.floor((time + 10800000) / dayMs);
  const daily = new Map();
  for (const scan of history) {
    if (daily.has(moscowDay(scan.time)) || !pfcCompleteScan_(scan, active)) continue;
    daily.set(moscowDay(scan.time), scan);
  }

  function totals(scan) {
    const products = new Map();
    for (const [, cell] of scan.cells) {
      for (const [barcode, item] of cell.products) {
        if (!products.has(barcode)) products.set(barcode, {name: item.name, articles: new Set(), quantity: 0});
        const product = products.get(barcode);
        if (item.article) product.articles.add(item.article.trim());
        product.quantity += item.quantity;
      }
    }
    return products;
  }

  const result = [];
  let previous;
  let before;
  for (const [day, scan] of [...daily].slice(0, 31).reverse()) {
    const after = totals(scan);
    if (previous) {
      const items = [];
      for (const [barcode, old] of before) {
        const next = after.get(barcode);
        const now = next?.quantity ?? 0;
        if (now >= old.quantity) continue;
        const articles = new Set([...old.articles, ...(next?.articles ?? [])]);
        if (articles.size !== 1) continue;
        const [article] = articles;
        const store = stores.get(article);
        if (store) items.push([store, barcode, article, next?.name || old.name, old.quantity, now]);
      }
      result.push({day, fromDay: previous.day, from: previous.stamp, to: scan.stamp, items});
    }
    before = after;
    previous = {day, stamp: scan.stamp};
  }
  return result;
}

function pfcReplenishment_(history, active, stores) {
  const period = 14;
  const dayMs = 86400000;
  const evenings = new Map();
  for (const scan of history) {
    const localStart = scan.started + 10800000;
    const day = Math.floor(localStart / dayMs);
    if (localStart - day * dayMs < 22 * 3600000 || evenings.has(day) || !pfcCompleteScan_(scan, active)) continue;
    evenings.set(day, scan);
  }
  if (!evenings.size) return {period, items: []};

  const latestDay = Math.max(...evenings.keys());
  const snapshots = new Map();
  const products = new Map();
  for (let day = latestDay - period; day <= latestDay; day++) {
    const scan = evenings.get(day);
    if (!scan) continue;
    const quantities = new Map();
    const seenArticles = new Map();
    const unmapped = new Set();
    for (const [, cell] of scan.cells) {
      for (const [barcode, item] of cell.products) {
        const article = item.article.trim();
        const store = stores.get(article);
        if (!store) {
          unmapped.add(barcode);
          continue;
        }
        if (!seenArticles.has(barcode)) seenArticles.set(barcode, new Set());
        seenArticles.get(barcode).add(article);
        quantities.set(article, (quantities.get(article) ?? 0) + item.quantity);
        products.set(article, {store, name: item.name || products.get(article)?.name || ''});
      }
    }
    snapshots.set(day, {quantities, seenArticles, unmapped});
  }
  // A known barcode without reliable attribution on one scan cannot imply a zero balance.
  const articlesByBarcode = new Map();
  for (const {seenArticles} of snapshots.values()) {
    for (const [barcode, articles] of seenArticles) {
      if (!articlesByBarcode.has(barcode)) articlesByBarcode.set(barcode, new Set());
      for (const article of articles) articlesByBarcode.get(barcode).add(article);
    }
  }
  for (const snapshot of snapshots.values()) {
    snapshot.uncertain = new Set();
    for (const barcode of new Set([...snapshot.unmapped, ...snapshot.seenArticles.keys()])) {
      const articles = articlesByBarcode.get(barcode);
      if (snapshot.unmapped.has(barcode) || articles?.size > 1) {
        for (const article of articles ?? []) snapshot.uncertain.add(article);
      }
    }
  }

  const latest = snapshots.get(latestDay);
  const items = [];
  for (const [article, product] of products) {
    let used = 0;
    let units = 0;
    for (let day = latestDay - period + 1; day <= latestDay; day++) {
      const before = snapshots.get(day - 1);
      const after = snapshots.get(day);
      if (!before || !after || before.uncertain.has(article) || after.uncertain.has(article)) continue;
      const was = before.quantities.get(article) ?? 0;
      const now = after.quantities.get(article) ?? 0;
      if (now <= 0 || was < now) continue;
      units += was - now;
      used++;
    }
    items.push({article, ...product, used, units,
      quantity: latest.uncertain.has(article) ? null : latest.quantities.get(article) ?? 0});
  }
  return {period, date: new Date(latestDay * dayMs).toISOString().slice(0, 10),
    stamp: evenings.get(latestDay).stamp, items};
}
