(() => {
  const key = '__pfcWbArticles086';
  if (location.origin !== 'https://my-pfc.wb.ru' || location.pathname !== '/search' || window[key]) return;
  const cells = new Map();
  window[key] = cells;

  function warehouseAddress(value) {
    try {
      const url = new URL(value, location.href);
      if (url.protocol !== 'https:' || !(url.hostname === 'wb.ru' || url.hostname.endsWith('.wb.ru')) ||
          !/\/goods\/?$/.test(url.pathname)) return null;
      const mx = url.searchParams.get('cell_code');
      return /^\d{2,3}\.\d{2}\.\d{2,3}$/.test(mx ?? '') ? mx : null;
    } catch {
      return null;
    }
  }

  function collect(mx, payload) {
    if (!Array.isArray(payload?.items)) return;
    let products = cells.get(mx);
    if (!products) {
      products = new Map();
      cells.set(mx, products);
    }
    for (const item of payload.items) {
      const barcode = item?.barcode;
      const raw = item?.nm_id;
      const article = typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : raw;
      if (typeof barcode !== 'string' || !/^[A-Za-z0-9]{1,32}$/.test(barcode) ||
          typeof article !== 'string' || !/^[1-9]\d{0,15}$/.test(article)) continue;
      if (!products.has(barcode)) products.set(barcode, article);
      else if (products.get(barcode) !== article) products.set(barcode, null);
    }
  }

  const fetchOriginal = window.fetch;
  window.fetch = function (...args) {
    const request = args[0];
    const mx = warehouseAddress(request?.url ?? request);
    const pending = Reflect.apply(fetchOriginal, this, args);
    if (mx) pending.then(response => {
      if (response.ok) response.clone().json().then(payload => collect(mx, payload)).catch(() => {});
    }).catch(() => {});
    return pending;
  };

  const openOriginal = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (...args) {
    const result = Reflect.apply(openOriginal, this, args);
    const mx = warehouseAddress(args[1]);
    if (mx) this.addEventListener('load', () => {
      try {
        if (this.status >= 200 && this.status < 300 && warehouseAddress(this.responseURL) === mx) {
          collect(mx, this.responseType === 'json' ? this.response : JSON.parse(this.responseText));
        }
      } catch {
        // The stock scanner uses the existing visible-card parser.
      }
    }, {once: true});
    return result;
  };
})();
