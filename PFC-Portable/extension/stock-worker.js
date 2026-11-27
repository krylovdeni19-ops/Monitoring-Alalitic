importScripts('deployment.js', 'popup.js', 'warehouse-job.js', 'wb-seller.js', 'wb-brand.js', 'transactions.js', 'warehouse-schedule.js');

function isSite(value) {
  try {
    const url = new URL(value);
    const site = new URL(PFC_SITE_URL);
    return url.origin === site.origin &&
      [site.pathname, site.pathname.slice(0, -1), site.pathname + 'index.html'].includes(url.pathname);
  } catch {
    return false;
  }
}

function readerPath(value) {
  const url = new URL(value);
  return url.origin + url.pathname.replace(/^\/macros\/u\/\d+\//, '/macros/');
}

async function connect(message, sender) {
  if (!sender.tab || !isSite(sender.url) || sender.frameId !== 0) throw new Error('Откройте сайт ПФЦ.');
  const url = new URL(message.url);
  if (url.origin !== 'https://script.google.com' || !/^\/macros\/s\/[\w-]+\/exec$/.test(url.pathname) ||
      url.username || url.password) throw new Error('Укажите ссылку /exec для чтения остатков.');
  url.search = '';
  const nonce = crypto.randomUUID();
  url.hash = '';
  url.searchParams.set('stockJson', nonce);
  const reader = await chrome.tabs.create({active: false});
  await chrome.storage.session.set({
    [nonce]: {siteTab: sender.tab.id, readerTab: reader.id, path: readerPath(url.href), background: Boolean(message.background), expires: Date.now() + 600000}
  });
  await chrome.tabs.update(reader.id, {url: url.href, active: !message.background});
}

async function deliver(message, sender) {
  const source = new URL(sender.url);
  if (sender.frameId !== 0 || !/^[a-f0-9-]{36}$/.test(message.nonce) ||
      !(Array.isArray(message.rows) || typeof message.error === 'string')) {
    throw new Error('Некорректный ответ Google.');
  }
  const pending = (await chrome.storage.session.get(message.nonce))[message.nonce];
  if (!pending || pending.expires < Date.now() || pending.readerTab !== sender.tab?.id) {
    throw new Error('Откройте подключение с сайта ПФЦ ещё раз.');
  }
  const echo = source.origin === 'https://script.googleusercontent.com' && source.pathname === '/macros/echo';
  const direct = source.origin === 'https://script.google.com' && readerPath(sender.url) === pending.path &&
    source.searchParams.get('stockJson') === message.nonce;
  if (!echo && !direct) throw new Error('Ответ получен с неожиданного адреса Google.');
  const target = await chrome.tabs.get(pending.siteTab);
  if (!isSite(target.pendingUrl || target.url)) {
    throw new Error('Исходная вкладка недоступна. Проверьте доступ расширения к сайту GitHub Pages и запустите обновление снова.');
  }
  const response = message.error
    ? {type: 'stock.error', error: message.error}
    : {type: 'stock.result', rows: message.rows, changes: message.changes, locations: message.locations, locationsError: message.locationsError};
  await chrome.tabs.sendMessage(target.id, response, {frameId: 0});
  await chrome.storage.session.remove(message.nonce);
  if (!pending.background) await chrome.tabs.update(target.id, {active: true});
  await chrome.tabs.remove(pending.readerTab);
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  let action;
  if (message.type === 'stock.connect') action = connect;
  if (message.type === 'stock.deliver') action = deliver;
  if (message.type === 'warehouse.scan') action = beginWarehouseScan;
  if (message.type === 'warehouse.state') action = warehouseStatus;
  if (message.type === 'warehouse.locations') action = changeWarehouseLocations;
  if (message.type === 'warehouse.save') action = retryWarehouseSave;
  if (message.type === 'seller.find') action = findAndSaveWbSeller;
  if (message.type === 'brand.list') action = getWbBrands;
  if (message.type === 'brand.find') action = findWbBrand;
  if (message.type === 'pfc.transactions') action = refreshShipmentDays;
  if (message.type === 'warehouse.schedule') action = warehouseScheduleSettings;
  if (!action) return;
  action(message, sender).then(data => reply({ok: true, data}), error => reply({error: error.message}));
  return true;
});
