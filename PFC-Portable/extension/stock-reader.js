async function deliver(data) {
  if (!Array.isArray(data?.rows)) return;
  try {
    return await chrome.runtime.sendMessage({
      type: 'stock.deliver', nonce: data.nonce, rows: data.rows
    });
  } catch (error) {
    return {error: error.message};
  }
}

document.addEventListener('pfc:reader-data', async event => {
  let data;
  try { data = JSON.parse(event.detail); } catch { return; }
  const reply = await deliver(data);
  document.dispatchEvent(new CustomEvent('pfc:reader-reply', {detail: JSON.stringify(reply || {})}));
});

window.addEventListener('message', async event => {
  if (event.source !== window || event.origin !== location.origin ||
      event.data?.type !== 'pfc.reader.result') return;
  const reply = await deliver(event.data);
  window.postMessage({type: 'pfc.reader.status', ok: reply?.ok === true}, location.origin);
});

let sentPayload = '';
function readBridge() {
  const raw = document.getElementById('pfc-stock-bridge')?.textContent || '';
  if (!raw || raw === sentPayload) {
    if (!raw) sentPayload = '';
    return;
  }
  let data;
  try { data = JSON.parse(raw); } catch { return; }
  sentPayload = raw;
  deliver(data).then(reply => {
    if (document.getElementById('pfc-stock-bridge')?.textContent !== raw) return;
    document.dispatchEvent(new CustomEvent('pfc:reader-reply', {detail: JSON.stringify(reply || {})}));
  });
}
new MutationObserver(readBridge).observe(document.documentElement, {childList: true, subtree: true});
readBridge();
