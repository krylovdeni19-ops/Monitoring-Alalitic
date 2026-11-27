function readWbSellerLink(article) {
  if (location.pathname !== '/catalog/' + article + '/detail.aspx') return [];
  const stores = new Map();
  for (const link of document.querySelectorAll('a[href]')) {
    const url = new URL(link.href, location.href);
    if (!['https://www.wildberries.ru', 'https://wildberries.ru'].includes(url.origin)) continue;
    const match = url.pathname.match(/^\/seller\/([1-9]\d*)\/?$/);
    if (!match || !link.getClientRects().length) continue;
    const name = link.textContent.trim();
    if (name || !stores.has(match[1])) stores.set(match[1], name);
  }
  return [...stores].map(([id, name]) => ({id, name}));
}

async function findWbSeller(message, sender) {
  if (!sender.tab || sender.frameId !== 0 || !isSite(sender.url)) {
    throw new Error('Откройте сайт ПФЦ.');
  }
  const article = message.article;
  if (typeof article !== 'string' || !/^[1-9]\d{0,15}$/.test(article)) {
    throw new Error('Проверьте артикул WB.');
  }
  const key = 'seller-article:' + article;
  const cached = (await chrome.storage.local.get(key))[key];
  const isFresh = record => record?.expires > Date.now();
  const expires = Date.now() + 24 * 60 * 60 * 1000;
  let store = isFresh(cached) ? cached.store : null;
  if (!store) {
    const tab = await chrome.tabs.create({
      url: 'https://www.wildberries.ru/catalog/' + article + '/detail.aspx',
      active: false
    });
    try {
      const deadline = Date.now() + 13000;
      while (!store && Date.now() < deadline) {
        const [frame] = await chrome.scripting.executeScript({
          target: {tabId: tab.id}, func: readWbSellerLink, args: [article]
        }).catch(() => []);
        const stores = frame?.result || [];
        if (stores.length === 1) store = stores[0];
        else if (stores.length > 1) throw new Error('В карточке найдено несколько витрин. Проверьте продавца на WB.');
        if (!store) await new Promise(resolve => setTimeout(resolve, 500));
      }
    } finally {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
    if (!store) throw new Error('В карточке WB не удалось прочитать ссылку на продавца.');
    await chrome.storage.local.set({[key]: {store, expires}});
  }
  const detailsKey = 'seller-details:' + store.id;
  let details = (await chrome.storage.local.get(detailsKey))[detailsKey];
  if (!isFresh(details)) {
    const url = 'https://static-basket-01.wbbasket.ru/vol0/data/supplier-by-id/' + store.id + '.json';
    const response = await fetch(url, {credentials: 'omit', signal: AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error('WB не загрузил реквизиты продавца (HTTP ' + response.status + ').');
    const data = await response.json();
    if (String(data.supplierId) !== store.id) throw new Error('WB вернул реквизиты другого продавца.');
    details = {
      expires,
      name: typeof data.trademark === 'string' ? data.trademark.trim() : '',
      legalName: (typeof data.supplierFullName === 'string' && data.supplierFullName.trim()) ||
        (typeof data.supplierName === 'string' ? data.supplierName.trim() : ''),
      email: typeof data.email === 'string' ? data.email.trim() : ''
    };
    await chrome.storage.local.set({[detailsKey]: details});
  }
  return {id: store.id, name: details.name || store.name, legalName: details.legalName, email: details.email};
}

function writeSellerToSheet(request) {
  return new Promise(resolve => {
    google.script.run.withSuccessHandler(result => resolve({result}))
      .withFailureHandler(error => resolve({error: error.message})).saveWbSeller(request);
  });
}

async function findAndSaveWbSeller(message, sender) {
  const seller = await findWbSeller(message, sender);
  try {
    const answer = await callWarehouseWriter(writerUrl(message.writer), writeSellerToSheet,
      [{...seller, article: message.article}]);
    if (!answer?.saved || answer.id !== seller.id) throw new Error('Google не подтвердил запись.');
    return {seller, saved: true};
  } catch (error) {
    return {seller, saveError: error.message};
  }
}
