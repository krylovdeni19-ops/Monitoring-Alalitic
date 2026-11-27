function readWbBrand(article) {
  if (location.pathname !== '/catalog/' + article + '/detail.aspx') return '';
  const clean = value => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  const fromProduct = value => {
    if (Array.isArray(value)) return value.map(fromProduct).find(Boolean);
    if (!value || typeof value !== 'object') return '';
    const types = [value['@type']].flat();
    if (types.some(type => type === 'Product' || /^https?:\/\/schema\.org\/Product$/.test(type))) {
      const identity = value.url || value['@id'];
      if (identity) {
        const path = new URL(identity, location.href).pathname;
        if (path !== location.pathname) return '';
      } else if (String(value.sku) !== article && String(value.productID) !== article) {
        return '';
      }
      return clean(typeof value.brand === 'string' ? value.brand : value.brand?.name);
    }
    return fromProduct(value['@graph']);
  };
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const result = fromProduct(JSON.parse(script.textContent));
      if (result) return result;
    } catch {
      // Another structured-data block or the product page may contain the brand.
    }
  }
  const metadata = document.querySelector('meta[property="product:brand"]');
  if (clean(metadata?.content)) return clean(metadata.content);
  const header = document.querySelector('.product-page__header');
  return clean(header?.querySelector('.product-page__header-brand, .product-page__brand')?.textContent);
}

async function getWbBrands(_message, sender) {
  assertSite(sender);
  const {wbProductBrands = {}} = await chrome.storage.local.get('wbProductBrands');
  return wbProductBrands;
}

let brandLookupRunning = false;

async function findWbBrand({article}, sender) {
  assertSite(sender);
  if (typeof article !== 'string' || !/^[1-9]\d{0,15}$/.test(article)) throw new Error('Проверьте артикул WB.');
  if (brandLookupRunning) throw new Error('Поиск бренда уже идёт.');
  brandLookupRunning = true;
  let tab;
  try {
    const brands = await getWbBrands({}, sender);
    if (brands[article]) return brands[article];
    tab = await chrome.tabs.create({url: 'https://www.wildberries.ru/catalog/' + article + '/detail.aspx', active: false});
    const deadline = Date.now() + 11000;
    while (Date.now() < deadline) {
      const [frame] = await chrome.scripting.executeScript({
        target: {tabId: tab.id}, func: readWbBrand, args: [article]
      }).catch(() => []);
      const brand = frame?.result;
      if (typeof brand === 'string' && brand && brand.length <= 250) {
        brands[article] = brand;
        await chrome.storage.local.set({wbProductBrands: brands});
        return brand;
      }
      await pause(500);
    }
    return '';
  } finally {
    if (tab) await chrome.tabs.remove(tab.id).catch(() => {});
    brandLookupRunning = false;
  }
}
