window.addEventListener('pfc:connect', async event => {
  const {url, background} = typeof event.detail === 'string' ? {url: event.detail} : event.detail;
  try {
    const answer = await chrome.runtime.sendMessage({type: 'stock.connect', url, background});
    if (!answer?.ok) throw new Error(answer?.error || 'Не удалось открыть Google.');
  } catch (error) {
    window.dispatchEvent(new CustomEvent('pfc:status', {detail: error.message}));
  }
});
chrome.runtime.onMessage.addListener(message => {
  if (message.type === 'stock.error') {
    window.dispatchEvent(new CustomEvent('pfc:status', {detail: message.error}));
  }
  if (message.type === 'stock.result') {
    window.dispatchEvent(new CustomEvent('pfc:locations', {detail: {rows: message.locations, error: message.locationsError}}));
    window.dispatchEvent(new CustomEvent('pfc:result', {detail: message.rows}));
    window.dispatchEvent(new CustomEvent('pfc:changes', {detail: message.changes}));
  }
});
window.dispatchEvent(new Event('pfc:ready'));
document.documentElement.dataset.pfcExtension = 'ready';

for (const [eventName, type] of [
  ['pfc:scan', 'warehouse.scan'], ['pfc:scan-state', 'warehouse.state'], ['pfc:scan-save', 'warehouse.save']
]) {
  window.addEventListener(eventName, async event => {
    try {
      const answer = await chrome.runtime.sendMessage({...event.detail, type});
      if (!answer?.ok) throw new Error(answer?.error || 'Расширение не ответило.');
      if (type === 'warehouse.state') {
        window.dispatchEvent(new CustomEvent('pfc:scan-progress', {detail: answer.data}));
      }
    } catch (error) {
      if (type !== 'warehouse.state') {
        window.dispatchEvent(new CustomEvent('pfc:scan-error', {detail: error.message}));
      }
    }
  });
}
document.documentElement.dataset.pfcWarehouse = 'ready';

window.addEventListener('pfc:locations-save', async event => {
  try {
    const answer = await chrome.runtime.sendMessage({...event.detail, type: 'warehouse.locations'});
    if (!answer?.ok) throw new Error(answer?.error || 'Расширение не ответило.');
    window.dispatchEvent(new CustomEvent('pfc:locations-saved', {detail: {rows: answer.data}}));
  } catch (error) {
    window.dispatchEvent(new CustomEvent('pfc:locations-saved', {detail: {error: error.message}}));
  }
});
document.documentElement.dataset.pfcLocations = 'ready';

window.addEventListener('pfc:seller-find', async event => {
  const {article, requestId, writer} = event.detail;
  let result;
  try {
    const answer = await chrome.runtime.sendMessage({type: 'seller.find', article, writer});
    if (!answer?.ok) throw new Error(answer?.error || 'Расширение не ответило.');
    result = answer.data;
  } catch (error) {
    result = {error: error.message};
  }
  window.dispatchEvent(new CustomEvent('pfc:seller-result', {detail: {requestId, ...result}}));
});
document.documentElement.dataset.pfcSeller = 'ready';

for (const [eventName, type] of [['pfc:brand-list', 'brand.list'], ['pfc:brand-find', 'brand.find']]) {
  window.addEventListener(eventName, async ({detail: {requestId, article}}) => {
    let result;
    try {
      const answer = await chrome.runtime.sendMessage({type, article});
      if (!answer?.ok) throw new Error(answer?.error || 'Расширение не ответило.');
      result = {data: answer.data};
    } catch (error) {
      result = {error: error.message};
    }
    window.dispatchEvent(new CustomEvent('pfc:brand-result', {detail: {requestId, ...result}}));
  });
}
document.documentElement.dataset.pfcBrands = 'ready';

window.addEventListener('pfc:transactions', async ({detail: request}) => {
  let detail;
  try {
    detail = await chrome.runtime.sendMessage({type: 'pfc.transactions', writer: request?.writer});
  } catch (error) {
    detail = {error: error.message};
  }
  window.dispatchEvent(new CustomEvent('pfc:transactions-result', {detail}));
});
document.documentElement.dataset.pfcTransactions = 'ready';

window.addEventListener('pfc:schedule', async ({detail}) => {
  try {
    const answer = await chrome.runtime.sendMessage({...detail, type: 'warehouse.schedule'});
    if (!answer?.ok) throw new Error(answer?.error || 'Расширение не ответило.');
    window.dispatchEvent(new CustomEvent('pfc:schedule-result', {detail: answer.data}));
  } catch (error) {
    window.dispatchEvent(new CustomEvent('pfc:schedule-result', {detail: {error: error.message}}));
  }
});
document.documentElement.dataset.pfcSchedule = 'ready';
