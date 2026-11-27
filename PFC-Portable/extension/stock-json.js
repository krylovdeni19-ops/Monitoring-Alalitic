try {
  const packet = JSON.parse(document.body.innerText);
  if (packet?.type === 'pfc-stock-response') {
    chrome.runtime.sendMessage({
      type: 'stock.deliver', nonce: packet.nonce, rows: packet.rows, changes: packet.changes, locations: packet.locations, locationsError: packet.locationsError, error: packet.error
    }).then(result => {
      if (result?.ok) return;
      const status = document.createElement('p');
      status.textContent = result?.error || 'Передача не подтверждена. Вернитесь на сайт ПФЦ.';
      document.body.prepend(status);
    }).catch(() => {});
  }
} catch {
  // An authentication page may open before the JSON response.
}
