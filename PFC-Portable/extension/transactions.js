function summarizeTransactions(text, date, pfcId) {
  text = text.replace(/[\u00a0\u202f]/g, ' ').replace(/[\u200b\u200e\u200f]/g, '');
  const totals = {prepared: null, assembled: null, labeled: null};
  const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
    'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const key = (day, month, year) => [Number(day), Number(month), Number(year)].join('.');
  const [dayText, monthText, yearText] = date.split(' ');
  const today = key(dayText, months.indexOf(monthText) + 1, yearText);
  const pattern = new RegExp(
    '(?:^|\\n)[ \\t]*(?:(\\d{1,2})[\\s]+(' + months.join('|') + ')[\\s]+(\\d{4})|' +
    '(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4}))(?=\\s|$)', 'gi');
  const headings = [...text.matchAll(pattern)];
  if (!headings.length) throw new Error('Заголовки дат WB не распознаны.');
  const history = {};
  for (const [index, match] of headings.entries()) {
    const id = match[1] ? key(match[1], months.indexOf(match[2].toLowerCase()) + 1, match[3])
      : key(match[4], match[5], match[6]);
    const start = match.index + match[0].length;
    const end = headings[index + 1]?.index ?? text.length;
    const dayTotals = transactionDayTotals(text.slice(start, end), pfcId);
    if (!history[id]) history[id] = dayTotals;
    else for (const stage of Object.keys(dayTotals)) {
      if (dayTotals[stage] !== null) history[id][stage] = (history[id][stage] ?? 0) + dayTotals[stage];
    }
  }
  return {date, today, totals: history[today] || totals, history};
}

function transactionDayTotals(text, pfcId) {
  const totals = {prepared: null, assembled: null, labeled: null};
  const rows = text.split(/(?:^|\s)\d{2}:\d{2}(?:\s|$)/);
  const stages = [
    ['prepared', /Подготовка к отгрузке/i],
    ['assembled', /Сборка Товара/i],
    ['labeled', /Стикеровка/i]
  ];
  for (const row of rows) {
    if (!new RegExp('\\bID\\s*' + pfcId + '(?!\\d)', 'i').test(row)) continue;
    const stage = stages.find(([, pattern]) => pattern.test(row));
    if (!stage) continue;
    const [key, pattern] = stage;
    const portion = row.slice(row.search(pattern));
    const count = portion.match(/(?:^|\s)(\d+(?:[ \u00a0\u202f]\d{3})*)\s*шт\.?/i);
    if (!count) throw new Error('Не удалось прочитать количество в строке транзакции.');
    totals[key] = (totals[key] ?? 0) + Number(count[1].replace(/\s/g, ''));
  }
  return totals;
}

async function readPfcTransactions(_message, sender) {
  assertSite(sender);
  if (!/^[1-9]\d{0,15}$/.test(PFC_WAREHOUSE_ID)) throw new Error('Укажите ID склада при настройке расширения.');
  const date = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Moscow'
  }).formatToParts(new Date()).filter(part => ['day', 'month', 'year'].includes(part.type))
    .map(part => part.value).join(' ');
  const url = 'https://my-pfc.wb.ru/all-transactions';
  const tab = await chrome.tabs.create({url, active: false, windowId: sender.tab.windowId});
  try {
    const deadline = Date.now() + 18000;
    const activateAt = Date.now() + 3000;
    let activated = false;
    let latest;
    let lastError = 'Страница транзакций не загрузилась вовремя.';
    while (Date.now() < deadline) {
      const current = await chrome.tabs.get(tab.id);
      if (current.status === 'complete' && current.url) {
        const address = new URL(current.url);
        if (address.origin !== 'https://my-pfc.wb.ru' || address.pathname !== '/all-transactions') {
          throw new Error('Войдите в «Мой ПФЦ» в этом профиле Chrome и повторите чтение.');
        }
        try {
          const [page] = await chrome.scripting.executeScript({
            target: {tabId: tab.id},
            func: () => location.pathname === '/all-transactions' ? document.body?.innerText : null
          });
          if (page?.result?.includes('Все транзакции')) {
            const result = summarizeTransactions(page.result, date, PFC_WAREHOUSE_ID);
            latest = result;
            if (result.totals.prepared !== null) return result;
            lastError = 'WB показал операции за ' + date + ', но среди загруженных строк нет подготовки к отгрузке для ПФЦ ' + PFC_WAREHOUSE_ID + '.';
          }
        } catch (error) {
          lastError = error.message;
        }
      }
      if (!activated && Date.now() >= activateAt) {
        const [active] = await chrome.tabs.query({active: true, windowId: sender.tab.windowId});
        if (active?.id === sender.tab.id) {
          await chrome.tabs.update(tab.id, {active: true});
          activated = true;
        }
      }
      await pause(500);
    }
    if (latest && Object.values(latest.history).some(day => day.prepared !== null)) return latest;
    throw new Error(lastError + (activated ? ' Вкладка WB была активирована автоматически.' : ''));
  } finally {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (current?.active) {
      await chrome.tabs.update(sender.tab.id, {active: true}).catch(() => {});
    }
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

function writeShipmentDays(observed) {
  return new Promise(resolve => {
    google.script.run.withSuccessHandler(result => resolve({result}))
      .withFailureHandler(error => resolve({error: error.message})).syncWbShipmentDays(observed);
  });
}

async function refreshShipmentDays(message, sender) {
  assertSite(sender);
  let result;
  let wbError;
  try {
    result = await readPfcTransactions(message, sender);
  } catch (error) {
    wbError = error.message;
  }
  const observed = Object.fromEntries(Object.entries(result?.history || {})
    .filter(([, day]) => Number.isSafeInteger(day.prepared) && day.prepared >= 0)
    .map(([date, day]) => [date, day.prepared]));
  try {
    const saved = await callWarehouseWriter(writerUrl(message.writer), writeShipmentDays, [observed]);
    if (!saved || typeof saved !== 'object') throw new Error('Google не подтвердил чтение таблицы.');
    return {...result, saved, wbError};
  } catch (error) {
    return {...result, wbError, sheetError: error.message};
  }
}
