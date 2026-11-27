const JOB_KEY = 'pfc-warehouse-job';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let running = false;

function assertSite(sender) {
  if (!sender.tab || sender.frameId !== 0 || !isSite(sender.url)) throw new Error('Откройте сайт ПФЦ.');
}

function writerUrl(value) {
  const url = new URL(value);
  if (url.origin !== 'https://script.google.com' || !/^\/macros\/s\/[\w-]+\/exec$/.test(url.pathname) ||
      url.username || url.password) throw new Error('Укажите прежнюю ссылку /exec для записи обходов.');
  return url.origin + url.pathname;
}

async function warehouseStatus(_message, sender) {
  assertSite(sender);
  const job = (await chrome.storage.local.get(JOB_KEY))[JOB_KEY];
  if (!job) return null;
  return {
    ...job, cells: undefined, addresses: undefined, scope: undefined, writer: undefined, reader: undefined,
    resumable: Boolean(job.addresses && job.phase !== 'done'),
    savedCells: (job.committed || 0) + job.cells.length,
    phase: !running && ['scan', 'save'].includes(job.phase) ? 'interrupted' : job.phase
  };
}

async function storeJob(job) {
  const updates = {[JOB_KEY]: job};
  if (job.scheduleSlot && ['done', 'error'].includes(job.phase)) {
    updates[SCHEDULE_RESULT_KEY] = {slot: job.scheduleSlot, status: job.phase === 'error' ? job.error :
      `Проверено ${job.checked} из ${job.total} · проблемных: ${job.failed.length}`};
  }
  await chrome.storage.local.set(updates);
}

function findWriterFrame() {
  return Boolean(document.querySelector('#save') && document.querySelector('#input') &&
    document.querySelector('#load') && globalThis.google?.script?.run);
}

function writeWarehouseBatch(snapshot) {
  return new Promise(resolve => {
    google.script.run.withSuccessHandler(result => resolve({result}))
      .withFailureHandler(error => resolve({error: error.message})).saveSnapshot(snapshot);
  });
}

async function saveWarehouse(job, sender) {
  if (!job.cells.length) throw new Error('Нет подтверждённых результатов для записи.');
  job.phase = 'save';
  await storeJob(job);
  const started = Date.now();
  let answer;
  try {
    answer = await callWarehouseWriter(job.writer, writeWarehouseBatch,
      [{id: job.id, runId: job.runId, scope: job.scope, cells: job.cells}]);
  } finally {
    job.googleMs = (job.googleMs || 0) + (Date.now() - started);
  }
  if (!Number.isInteger(answer?.count)) throw new Error('Google не подтвердил запись.');
  if (job.addresses) {
    job.committed = (job.committed || 0) + job.cells.length;
    job.cells = [];
    job.id = crypto.randomUUID();
    job.phase = 'scan';
    await storeJob(job);
    if (sender && job.checked < job.total) await connect({url: job.reader, background: true}, sender).catch(() => {});
    return;
  }
  await finishWarehouse(job, sender);
}

async function callWarehouseWriter(url, func, args) {
  let tab;
  try {
    tab = await chrome.tabs.create({url: url, active: false});
    const deadline = Date.now() + 25000;
    let frame;
    let frameError;
    while (Date.now() < deadline) {
      const current = await chrome.tabs.get(tab.id);
      if (current.url && readerPath(current.url) === url) {
        const frames = await chrome.scripting.executeScript({
          target: {tabId: tab.id, allFrames: true}, world: 'MAIN', func: findWriterFrame
        }).catch(error => { frameError = error.message; return []; });
        frame = frames.find(item => item.result === true);
        if (frame) break;
      }
      await pause(750);
    }
    if (!frame) {
      const current = await chrome.tabs.get(tab.id);
      if (current.url && new URL(current.url).origin === 'https://accounts.google.com') {
        throw new Error('Google просит войти. Откройте ссылку записи /exec под своим аккаунтом и повторите запись.');
      }
      if (frameError?.includes('showing error page')) {
        throw new Error('Chrome открыл страницу ошибки вместо формы записи. Откройте ссылку записи /exec из настроек в этом профиле Chrome, проверьте ответ Google и нажмите «Продолжить обход».');
      }
      throw new Error(frameError ? 'Chrome не открыл форму записи: ' + frameError
        : 'По ссылке записи не найдена кнопка «Записать в Google Таблицу». Проверьте, что это прежняя ссылка записи.');
    }
    const [answer] = await chrome.scripting.executeScript({
      target: {tabId: tab.id, documentIds: [frame.documentId]}, world: 'MAIN',
      func, args
    });
    if (!answer?.result) throw new Error('Google не вернул ответ.');
    if (answer.result.error) throw new Error(answer.result.error);
    return answer.result.result;
  } finally {
    if (tab) await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

async function finishWarehouse(job, sender) {
  job.phase = 'done';
  await storeJob(job);
  if (!sender || !(job.committed || job.cells.length)) return;
    try {
      await connect({url: job.reader, background: true}, sender);
    } catch {
      job.error = 'Обход записан. Нажмите «Загрузить сохранённые остатки».';
      await storeJob(job);
    }
}

let warehouseScroll = Promise.resolve();

async function readWarehouseCards(tabId, mx, page, sender) {
  if (!page || page.error) return {error: page?.error || 'Нет ответа WB.'};
  const initial = parseResult(page.text, [mx]);
  if (!(initial.expected > 21)) {
    return waitForCards(tabId, mx, page, () => false, false);
  }

  const scroll = warehouseScroll.then(() => readLongWarehouseCards(tabId, mx, page, sender));
  warehouseScroll = scroll.catch(() => {});
  return scroll;
}

async function readLongWarehouseCards(tabId, mx, page, sender) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.active) return waitForCards(tabId, mx, page, () => false, false);
  await chrome.tabs.update(tabId, {active: true});
  try {
    await pause(600);
    const [{result: view}] = await chrome.scripting.executeScript({
      target: {tabId}, func: readCardPage, args: [mx, false]
    });
    if (!view) return {error: 'Поле WB изменилось перед прокруткой.'};
    return await waitForCards(tabId, mx, view, () => false, false);
  } finally {
    const current = await chrome.tabs.get(tabId).catch(() => null);
    const site = sender ? await chrome.tabs.get(sender.tab.id).catch(() => null) : null;
    if (current?.active && site && isSite(site.pendingUrl || site.url)) {
      await chrome.tabs.update(site.id, {active: true}).catch(() => {});
    }
  }
}

async function checkWarehouseAddress(tabId, mx, sender) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.url !== 'https://my-pfc.wb.ru/search' && !/^https:\/\/my-pfc\.wb\.ru\/search[?#]/.test(tab.url || '')) {
    throw new Error('Вкладка поиска WB закрылась или сменила страницу.');
  }
  await chrome.scripting.executeScript({
    target: {tabId}, world: 'MAIN', files: ['wb-articles.js']
  }).catch(() => {});
  const [{result: page}] = await chrome.scripting.executeScript({
    target: {tabId}, func: searchAddress, args: [mx, headingPatterns, false]
  });
  const result = await readWarehouseCards(tabId, mx, page, sender);
  return enrichWarehouseArticles(tabId, mx, result);
}

async function reloadWarehouseSearch(tabId) {
  await chrome.tabs.reload(tabId);
  return waitForWarehouseSearch(tabId);
}

async function waitForWarehouseSearch(tabId) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    await pause(500);
    const tab = await chrome.tabs.get(tabId);
    if (tab.status !== 'complete') continue;
    const [ready] = await chrome.scripting.executeScript({
      target: {tabId},
      func: () => location.origin === 'https://my-pfc.wb.ru' && location.pathname === '/search' &&
        [...document.querySelectorAll('input')].some(input => input.getClientRects().length &&
          !input.disabled && /места хранения/i.test(input.placeholder))
    });
    if (ready?.result) return true;
  }
  return false;
}

async function checkWarehouseWithRetry(tabId, mx, sender) {
  let result = await checkWarehouseAddress(tabId, mx, sender);
  if (result.error) {
    if (result.error === 'WB не подтвердил новый результат. Проверьте этот МХ вручную.') {
      const ready = await reloadWarehouseSearch(tabId);
      if (ready) result = await checkWarehouseAddress(tabId, mx, sender);
      else result = {error: 'После перезагрузки не найден поиск по МХ. Проверьте вкладку WB.'};
    } else {
      await pause(600);
      result = await checkWarehouseAddress(tabId, mx, sender);
    }
  }
  return result;
}

async function runParallelWarehouse(job, addresses, tabId, sender) {
  const second = await chrome.tabs.create({url: 'https://my-pfc.wb.ru/search', active: false});
  try {
    if (!await waitForWarehouseSearch(second.id)) throw new Error('Во второй вкладке WB не найден поиск по МХ.');
    await runWarehouse(job, addresses, tabId, sender, second.id);
  } finally {
    await chrome.tabs.remove(second.id).catch(() => {});
  }
}

async function runWarehouse(job, addresses, tabId, sender, secondTabId) {
  const lanes = secondTabId ? [tabId, secondTabId] : [tabId];
  for (let offset = 0; offset < addresses.length; offset += lanes.length) {
    const batch = addresses.slice(offset, offset + lanes.length);
    job.current = batch.join(', ');
    await storeJob(job);
    const started = Date.now();
    const results = await Promise.allSettled(batch.map((mx, index) =>
      checkWarehouseWithRetry(lanes[index], mx, sender)));
    job.wbMs = (job.wbMs || 0) + (Date.now() - started);
    for (const [index, outcome] of results.entries()) {
      if (outcome.status === 'rejected') {
        if (!secondTabId) throw outcome.reason;
        job.failed.push({mx: batch[index], error: outcome.reason?.message || 'Ошибка вкладки WB.'});
      } else {
        const result = outcome.value;
        const mx = batch[index];
        if (result.error) job.failed.push({mx, error: result.error});
        else job.cells.push({mx, time: new Date().toISOString(), empty: Boolean(result.empty), rows: result.rows || []});
      }
      job.checked++;
    }
    await storeJob(job);
    if (job.addresses && job.cells.length >= 50) await saveWarehouse(job, sender);
  }
  if (!job.addresses && job.cells.length) return saveWarehouse(job, sender);
  if (job.cells.length) await saveWarehouse(job, sender);
  await finishWarehouse(job, sender);
}

function launch(job, action) {
  action.catch(async error => {
    job.phase = 'error';
    job.error = error.message;
    await storeJob(job);
  }).finally(() => { running = false; });
}

async function warehouseTabId() {
  const tabs = await chrome.tabs.query({url: 'https://my-pfc.wb.ru/search*', currentWindow: true});
  const wb = tabs.filter(tab => tab.url && new URL(tab.url).pathname === '/search');
  if (wb.length !== 1) throw new Error('Оставьте одну вкладку «Мой ПФЦ» с поиском по МХ в этом окне.');
  return wb[0].id;
}

function saveLocationChanges(request) {
  return new Promise(resolve => {
    google.script.run.withSuccessHandler(result => resolve({result}))
      .withFailureHandler(error => resolve({error: error.message})).updateLocations(request);
  });
}

async function changeWarehouseLocations(message, sender) {
  assertSite(sender);
  if (running) throw new Error('Дождитесь завершения обхода.');
  return callWarehouseWriter(writerUrl(message.writer), saveLocationChanges, [message.request]);
}

async function beginWarehouseScan(message, sender) {
  assertSite(sender);
  return startWarehouseJob(message, sender);
}

async function startWarehouseJob(message, sender, slot) {
  if (running) throw new Error('Обход уже идёт.');
  running = true;
  try {
    const previous = (await chrome.storage.local.get(JOB_KEY))[JOB_KEY];
    if ((previous?.cells.length || previous?.addresses) && previous.phase !== 'done') {
      throw new Error('Сначала повторите запись предыдущего обхода.');
    }
    let writer;
    let reader;
    try { writer = writerUrl(message.writer); }
    catch { throw new Error('В настройках укажите прежнюю ссылку /exec для записи обходов.'); }
    try { reader = writerUrl(message.reader); }
    catch { throw new Error('В верхнем поле укажите ссылку /exec проекта reader.'); }
    if (reader === writer) throw new Error('Укажите разные ссылки для чтения и записи.');
    const custom = typeof message.addresses === 'string' ? message.addresses.trim() : '';
    if (message.zone === 'custom' && !message.retry && !custom) throw new Error('Введите адреса МХ.');
    const catalogScan = !message.retry && ['warehouse', 'racks', 'pallets'].includes(message.zone) && Array.isArray(message.catalog);
    const addresses = message.retry && previous?.phase === 'done'
      ? previous.failed.map(item => item.mx)
      : catalogScan ? [...new Set(message.catalog)]
      : (message.zone === 'custom' || !message.zone) && custom ? [...new Set(custom.split(/[\s,;]+/u))]
      : [];
    const batched = catalogScan || Boolean(message.retry && previous?.addresses);
    if (addresses.length > (batched ? 3000 : 200) || addresses.some(mx => !/^\d{2,3}\.\d{2}\.\d{2,}$/.test(mx))) {
      throw new Error('Проверьте формат и число МХ. Для ручного списка максимум 200, для зоны — 3000.');
    }
    if (!addresses.length) throw new Error(message.retry ? 'Нет проблемных МХ для повтора.' : 'Добавьте активные МХ в справочник или введите адреса вручную.');
    const tabId = slot ? await scheduledWarehouseTab() : await warehouseTabId();
    const job = {id: crypto.randomUUID(), reader, writer, phase: 'scan',
      total: addresses.length, checked: 0, wbMs: 0, googleMs: 0, failed: [], cells: []};
    if (slot) job.scheduleSlot = slot;
    if (batched) job.addresses = addresses;
    if (catalogScan) job.scope = addresses;
    else if (message.retry && previous?.scope) job.scope = previous.scope;
    if (catalogScan) job.runId = crypto.randomUUID();
    else if (message.retry && previous?.phase === 'done' && previous.runId) job.runId = previous.runId;
    job.parallel = message.parallel === true && (message.zone === 'custom' || (message.zone === 'warehouse' && catalogScan)) && !message.retry && addresses.length > 1;
    await storeJob(job);
    launch(job, job.parallel ? runParallelWarehouse(job, addresses, tabId, sender)
      : runWarehouse(job, addresses, tabId, sender));
  } catch (error) {
    running = false;
    throw error;
  }
}

async function retryWarehouseSave(message, sender) {
  assertSite(sender);
  if (running) throw new Error('Дождитесь текущей операции.');
  running = true;
  try {
    const job = (await chrome.storage.local.get(JOB_KEY))[JOB_KEY];
    if ((!job?.cells.length && !job?.addresses) || job.phase === 'done') throw new Error('Нет обхода для продолжения.');
    let reader;
    let writer;
    try {
      reader = writerUrl(message.reader === undefined ? job.reader : message.reader);
      writer = writerUrl(message.writer === undefined ? job.writer : message.writer);
    } catch {
      throw new Error('Проверьте ссылки /exec для чтения и записи в настройках.');
    }
    if (reader === writer) throw new Error('Укажите разные ссылки для чтения и записи.');
    const tabId = job.addresses && job.checked < job.total ? await warehouseTabId() : null;
    job.reader = reader;
    job.writer = writer;
    job.error = '';
    await storeJob(job);
    launch(job, resumeWarehouse(job, tabId, sender));
  } catch (error) {
    running = false;
    throw error;
  }
}

async function resumeWarehouse(job, tabId, sender) {
  if (!job.addresses) return saveWarehouse(job, sender);
  if (job.cells.length) await saveWarehouse(job, sender);
  job.phase = 'scan';
  await storeJob(job);
  const remaining = job.addresses.slice(job.checked);
  return job.parallel && remaining.length > 1
    ? runParallelWarehouse(job, remaining, tabId, sender)
    : runWarehouse(job, remaining, tabId, sender);
}
