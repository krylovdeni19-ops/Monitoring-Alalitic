const SCHEDULE_KEY = 'pfc-warehouse-schedule';
const SCHEDULE_RESULT_KEY = 'pfc-warehouse-schedule-result';
const SCHEDULE_ALARM = 'pfc-warehouse-scan';
const MSK_OFFSET = 3 * 3600000;
const DAY_MS = 24 * 3600000;

function nextWarehouseSlot(now) {
  const midnight = Math.floor((now + MSK_OFFSET) / DAY_MS) * DAY_MS - MSK_OFFSET;
  return [midnight + 7 * 3600000, midnight + 22 * 3600000, midnight + DAY_MS + 7 * 3600000]
    .find(time => time > now);
}

let scheduleQueue = Promise.resolve();
function queueSchedule(action) {
  const run = scheduleQueue.then(action);
  scheduleQueue = run.catch(error => console.error('Автообход:', error));
  return run;
}

async function readSchedule() {
  return (await chrome.storage.local.get(SCHEDULE_KEY))[SCHEDULE_KEY] ?? {enabled: false};
}

async function writeSchedule(config) {
  await chrome.storage.local.set({[SCHEDULE_KEY]: config});
  if (config.enabled) await chrome.alarms.create(SCHEDULE_ALARM, {when: config.next});
  else await chrome.alarms.clear(SCHEDULE_ALARM);
}

async function scheduleStatus(config) {
  const {[JOB_KEY]: job, [SCHEDULE_RESULT_KEY]: result} = await chrome.storage.local.get([JOB_KEY, SCHEDULE_RESULT_KEY]);
  const last = config.last;
  let status = last?.status;
  if (last && job?.scheduleSlot === last.slot) {
    if (job.phase === 'done') status = `Проверено ${job.checked} из ${job.total} · проблемных: ${job.failed.length}`;
    else if (job.phase === 'error') status = job.error;
    else status = running ? `Выполняется · ${job.checked} из ${job.total}` : 'Обход прерван. Доступно продолжение на сайте.';
  } else if (last && result?.slot === last.slot) {
    status = result.status;
  } else if (status === 'Запуск…' && !running) {
    status = 'Запуск не завершён.';
  }
  return {enabled: config.enabled, next: config.next, last: last && {...last, status}};
}

async function warehouseScheduleSettings(message, sender) {
  assertSite(sender);
  return queueSchedule(async () => {
    const config = await readSchedule();
    if (typeof message.enabled === 'boolean') {
      if (message.enabled) {
        const reader = writerUrl(message.reader);
        const writer = writerUrl(message.writer);
        if (reader === writer) throw new Error('Укажите разные ссылки для чтения и записи.');
        Object.assign(config, {enabled: true, reader, writer, parallel: message.parallel === true,
          next: nextWarehouseSlot(Date.now())});
      } else {
        config.enabled = false;
        delete config.next;
      }
      await writeSchedule(config);
    }
    return scheduleStatus(config);
  });
}

function fetchScheduleCatalog() {
  return new Promise(resolve => {
    google.script.run.withSuccessHandler(result => resolve({result}))
      .withFailureHandler(error => resolve({error: error.message})).activeLocationsForSchedule();
  });
}

async function scheduledWarehouseTab() {
  const tabs = await chrome.tabs.query({url: 'https://my-pfc.wb.ru/search*'});
  const existing = tabs.find(tab => tab.url && new URL(tab.url).pathname === '/search');
  const tab = existing ?? await chrome.tabs.create({url: 'https://my-pfc.wb.ru/search', active: false});
  if (!(await waitForWarehouseSearch(tab.id))) {
    throw new Error('WB не открыл поиск по МХ. Проверьте вход в «Мой ПФЦ».');
  }
  return tab.id;
}

async function tickWarehouseSchedule() {
  const config = await readSchedule();
  if (!config.enabled) return;
  const now = Date.now();
  const slot = config.next;
  if (slot > now) {
    if (!(await chrome.alarms.get(SCHEDULE_ALARM))) await writeSchedule(config);
    return;
  }
  config.next = nextWarehouseSlot(now);
  const missed = now - slot > 5 * 60000;
  config.last = {slot, status: missed ? 'Пропущен. Chrome не запустил проверку вовремя.' : 'Запуск…'};
  await writeSchedule(config);
  if (missed) return;
  try {
    if (running) throw new Error('Пропущен. Другой обход уже идёт.');
    const catalog = await callWarehouseWriter(config.writer, fetchScheduleCatalog, []);
    await startWarehouseJob({...config, zone: 'warehouse', catalog}, null, slot);
  } catch (error) {
    config.last.status = error.message;
    await chrome.storage.local.set({[SCHEDULE_KEY]: config});
  }
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === SCHEDULE_ALARM) queueSchedule(tickWarehouseSchedule);
});
chrome.runtime.onStartup.addListener(() => queueSchedule(tickWarehouseSchedule));
chrome.runtime.onInstalled.addListener(() => queueSchedule(tickWarehouseSchedule));
