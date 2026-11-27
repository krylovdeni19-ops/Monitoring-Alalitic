const separatedHeading = /[МM][ХX]\s*(\d{2,3}\.\d{2}\.\d{2,})(?:\s*[•·●∙⋅]\s*|\s+)(\d+)\s*БК/u;
const compactHeading = /[МM][ХX]\s*(\d{2,3}\.\d{2}\.\d{2})([1-9]\d*)\s*БК/u;
const headingPatterns = [separatedHeading.source, compactHeading.source];

function parseResult(text, addresses) {
  if (addresses.length !== 1) {
    return { error: 'Выберите «По МХ», выполните поиск и дождитесь результата.' };
  }

  const [mx] = addresses;
  text = text.replace(/[\u200b-\u200f\u2060\ufeff]/gu, '');
  const compact = new RegExp(compactHeading.source.replace(/\{2\}\)/, '{' + mx.split('.')[2].length + '})'), 'u');
  const heading = text.match(separatedHeading) ?? text.match(compact);
  if (!heading) {
    return text.includes('По вашему запросу ничего не найдено')
      ? { mx, empty: true }
      : { error: 'Результат поиска пока не распознан. Дождитесь загрузки и повторите.' };
  }
  if (heading[1] !== mx) {
    return { error: 'На странице ещё показан результат для другого МХ. Повторите после загрузки.' };
  }

  const resultsText = text.slice(heading.index + heading[0].length);
  const rows = [];
  for (const match of resultsText.matchAll(/БК\s*([A-Za-z0-9]{1,32})\s+(\d+)\s*шт\s+((?:(?!БК\s*[A-Za-z0-9])[\s\S])+?)\s*Посмотреть на сайте/gu)) {
    rows.push({ barcode: match[1], quantity: Number(match[2]), name: match[3].replace(/\s+/gu, ' ').trim() });
  }
  // Some WB cards have a barcode, quantity and title but no storefront link.
  if (rows.length !== Number(heading[2])) {
    const linked = new Map(rows.map(row => [row.barcode, row]));
    const blocks = resultsText.split(/(?=^\s*БК\s*[A-Za-z0-9]{1,32}(?=\s|$))/gmu);
    const recovered = [];
    for (const block of blocks) {
      const card = block.trim().match(/^БК\s*([A-Za-z0-9]{1,32})\s+(\d+)\s*шт\.?[ \t]*(?:\r?\n[ \t]*)*([^\r\n]+)/u);
      if (!card) continue;
      const [, barcode, quantity, title] = card;
      const name = title.trim();
      if (!name || /^(?:Посмотреть на сайте|Подробности|БК\s*[A-Za-z0-9]{1,32}|ШК\s*\d+)$/iu.test(name)) continue;
      recovered.push(linked.get(barcode) ?? {barcode, quantity: Number(quantity), name});
    }
    if (recovered.length > rows.length) rows.splice(0, rows.length, ...recovered);
  }
  const expected = Number(heading[2]);
  if (!rows.length || rows.length !== expected) {
    return { error: 'Прочитано карточек: ' + rows.length + ' из ' + expected + '.', expected, partialRows: rows };
  }
  if (new Set(rows.map(row => row.barcode)).size !== rows.length) {
    return { error: 'WB показал повторяющийся баркод. Проверьте карточки вручную.' };
  }
  return { mx, rows };
}

async function searchAddress(mx, patterns, debug) {
  const separated = new RegExp(patterns[0], 'u');
  const compact = new RegExp(patterns[1].replace(/\{2\}\)/, '{' + mx.split('.')[2].length + '})'), 'u');
  function readHeading(text) {
    const clean = text.replace(/[\u200b-\u200f\u2060\ufeff]/gu, '');
    return clean.match(separated) ?? clean.match(compact);
  }
  function highlight(element, color) {
    if (!element) return;
    const outline = element.style.outline;
    const previousColor = '3px solid ' + color;
    element.style.outline = previousColor;
    setTimeout(() => {
      if (element.style.outline === previousColor) element.style.outline = outline;
    }, 2500);
  }
  function trace(stage, text) {
    if (!debug) return;
    const match = readHeading(text);
    console.info('[ПФЦ] ' + stage, {
      запрос: mx, поле: inputs[0]?.value, заголовок: match?.[0] ?? null,
      прочитанныйМХ: match?.[1] ?? null, ожидаетсяБК: match ? Number(match[2]) : null,
      вариантовПоля: inputs.length
    });
    if (stage === 'Результат' && match) {
      const label = [...document.querySelectorAll('div, span, p, h1, h2, h3')]
        .find(element => element.getClientRects().length &&
          readHeading(element.innerText ?? '')?.[0] === match[0] &&
          (element.innerText ?? '').trim().length <= match[0].length + 5);
      highlight(label, '#16a34a');
    }
  }
  const inputs = [...document.querySelectorAll('input')].filter(input =>
    input.getClientRects().length && !input.disabled &&
    (input.placeholder.toLowerCase().includes('места хранения') ||
      /^\d{2,3}\.\d{2}\.\d{2,}$/.test(input.value.trim()))
  );
  if (inputs.length !== 1) trace('Поле поиска не определено', '');
  if (inputs.length !== 1) return { error: 'Не найдено поле МХ. Выполните один поиск вручную.' };

  const input = inputs[0];
  const emptyText = 'По вашему запросу ничего не найдено';
  const heading = text => readHeading(text)?.[1];
  const current = document.body.innerText;
  if (debug) highlight(input, '#7c3aed');
  trace('Поле поиска', current);
  if (input.value.trim() === mx && heading(current) === mx) {
    trace('Результат', current);
    return { text: current };
  }

  const before = current.includes(emptyText);
  let clearedEmpty = !before;
  let submitted = false;
  const observer = new MutationObserver(() => {
    if (submitted && !document.body.innerText.includes(emptyText)) clearedEmpty = true;
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });

  try {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, mx);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    // Give the page a turn to update its controlled input before submitting.
    await new Promise(resolve => setTimeout(resolve, 100));
    if (input.value.trim() !== mx) return { error: 'WB не принял адрес поиска.' };
    submitted = true;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
    trace('Отправили поиск', document.body.innerText);
    const deadline = Date.now() + 20000;
    let candidate;
    let stableSince;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
      if (!input.isConnected || input.value.trim() !== mx) return { error: 'Поле поиска изменилось во время обхода.' };
      const text = document.body.innerText;
      const resultAddress = heading(text);
      const empty = !resultAddress && text.includes(emptyText);
      const valid = resultAddress === mx || (empty && clearedEmpty);
      // Require a stable result area, without reacting to clock changes elsewhere.
      const signature = valid ? (empty ? emptyText : text.slice(text.indexOf(mx, text.search(/[МM][ХX]\s*\d/u)))) : undefined;
      if (!signature || signature !== candidate) {
        candidate = signature;
        stableSince = Date.now();
      } else if (Date.now() - stableSince >= 700) {
        trace('Результат', text);
        return { text };
      }
    }
    const finalText = document.body.innerText;
    if (input.value.trim() === mx && heading(finalText) === mx) {
      trace('Результат', finalText);
      return { text: finalText };
    }
    trace('Не дождались результата', finalText);
    const shown = heading(finalText);
    return { error: shown ? 'WB показывает результат для ' + shown + '. Проверьте поиск вручную.'
      : 'WB не подтвердил новый результат. Проверьте этот МХ вручную.' };
  } finally {
    observer.disconnect();
  }
}

function readCardPage(mx, scroll) {
  if (location.origin !== 'https://my-pfc.wb.ru' || location.pathname !== '/search') return null;
  const text = document.body.innerText;
  const input = [...document.querySelectorAll('input')].find(el =>
    el.getClientRects().length && el.value.trim() === mx);
  if (!input) return null;
  const labels = [...document.querySelectorAll('span, div, p, strong, b, button')];
  const label = labels.reverse().find(el =>
    el.getClientRects().length && /^БК\s*[A-Za-z0-9]{1,32}$/.test((el.innerText ?? '').trim()));
  let scroller = label?.parentElement;
  while (scroller && scroller !== document.body &&
      (!/auto|scroll/.test(getComputedStyle(scroller).overflowY) ||
       scroller.scrollHeight <= scroller.clientHeight + 2)) {
    scroller = scroller.parentElement;
  }
  if (!scroller || scroller === document.body) scroller = document.scrollingElement;
  if (scroll && scroller) {
    scroller.scrollTop += Math.max(100, Math.floor(scroller.clientHeight * 0.75));
  }
  return {text, top: scroller?.scrollTop, height: scroller?.scrollHeight};
}

async function waitForCards(tabId, mx, page, cancelled, debug) {
  const first = parseResult(page.text, [mx]);
  if (first.expected === undefined) return first;
  if (first.expected <= 21) {
    const deadline = Date.now() + 10000;
    let result = first;
    while (result.expected === first.expected && Date.now() < deadline && !cancelled()) {
      await new Promise(resolve => setTimeout(resolve, 250));
      if (cancelled()) break;
      const [{result: view}] = await chrome.scripting.executeScript({
        target: {tabId}, func: readCardPage, args: [mx, false]
      });
      if (!view) return {error: 'Поле поиска изменилось во время чтения.'};
      result = parseResult(view.text, [mx]);
      if (result.empty || (result.rows?.length ?? result.expected ?? first.expected) !== first.expected) {
        return {error: 'Результат WB изменился во время чтения.'};
      }
    }
    return result;
  }
  const collected = new Map();
  const deadline = Date.now() + 30000;
  let result = first;
  while (Date.now() < deadline && !cancelled()) {
    if (result.expected !== undefined && result.expected !== first.expected) {
      return {error: 'Число БК изменилось во время обхода. Повторите поиск.'};
    }
    const rows = result.partialRows ?? result.rows;
    if (!rows) return {error: 'Результат WB изменился во время прокрутки.'};
    if (new Set(rows.map(row => row.barcode)).size !== rows.length) {
      return {error: 'WB показал повторяющийся баркод.'};
    }
    for (const row of rows) {
      const prior = collected.get(row.barcode);
      if (prior && (prior.quantity !== row.quantity || prior.name !== row.name)) {
        return {error: 'Карточка изменилась во время прокрутки. Повторите поиск.'};
      }
      collected.set(row.barcode, row);
    }
    if (collected.size === first.expected && (!result.rows || result.rows.length === first.expected)) {
      return {mx, rows: [...collected.values()]};
    }
    if (collected.size > first.expected || (result.rows && result.rows.length !== first.expected)) {
      return {error: 'Список карточек изменился во время прокрутки.'};
    }
    const [{result: view}] = await chrome.scripting.executeScript({
      target: {tabId}, func: readCardPage, args: [mx, true]
    });
    if (!view) return {error: 'Поле поиска изменилось во время прокрутки.'};
    if (debug) {
      await chrome.scripting.executeScript({
        target: {tabId}, func: info => console.info('[ПФЦ] Прокрутка', info),
        args: [{запрос: mx, собрано: collected.size, ожидается: first.expected, позиция: view.top, высота: view.height}]
      });
    }
    await new Promise(resolve => setTimeout(resolve, 500));
    if (cancelled()) break;
    const [{result: next}] = await chrome.scripting.executeScript({
      target: {tabId}, func: readCardPage, args: [mx, false]
    });
    if (!next) return {error: 'Поле поиска изменилось во время прокрутки.'};
    result = parseResult(next.text, [mx]);
  }
  return {error: 'Собрано после прокрутки: ' + collected.size + ' из ' + first.expected + '.',
    readCount: collected.size};
}

async function enrichWarehouseArticles(tabId, mx, result) {
  if (!result?.rows?.length) return result;
  try {
    const [{result: articles}] = await chrome.scripting.executeScript({
      target: {tabId}, world: 'MAIN',
      func: async (address, barcodes) => {
        const cache = window.__pfcWbArticles086?.get(address);
        const selected = [...document.querySelectorAll('input')].some(input =>
          input.getClientRects().length && input.value.trim() === address);
        if (!selected) return [];
        const labels = [...document.querySelectorAll('span, div, p, strong, b, button')]
          .filter(element => element.getClientRects().length &&
            /^БК\s*[A-Za-z0-9]{1,32}$/.test((element.innerText ?? '').trim()));
        const byBarcode = new Map();
        for (const label of labels) {
          const barcode = label.innerText.trim().replace(/^БК\s*/, '');
          for (let node = label.parentElement; node && node !== document.body; node = node.parentElement) {
            const text = node.innerText || '';
            const codes = new Set([...text.matchAll(/БК\s*([A-Za-z0-9]{1,32})(?=\s|$)/gu)]
              .map(match => match[1]));
            if (codes.size !== 1 || !codes.has(barcode)) break;
            if (!/\d+\s*шт/u.test(text)) continue;
            const articles = new Set();
            for (const image of node.querySelectorAll('img')) {
              try {
                const url = new URL(image.currentSrc || image.getAttribute('src') || '', location.href);
                const pattern = /^\/vol(\d+)\/part(\d+)\/([1-9]\d{0,15})\/images\//;
                const match = url.pathname.match(pattern);
                if (url.protocol === 'https:' && /^basket-\d+\.wbbasket\.ru$/i.test(url.hostname) &&
                    match && Math.floor(Number(match[3]) / 100000) === Number(match[1]) &&
                    Math.floor(Number(match[3]) / 1000) === Number(match[2])) articles.add(match[3]);
              } catch {
                // Some images do not yet have a URL.
              }
            }
            if (!articles.size) continue;
            const article = articles.size === 1 ? [...articles][0] : null;
            if (!byBarcode.has(barcode)) byBarcode.set(barcode, article);
            else if (byBarcode.get(barcode) !== article) byBarcode.set(barcode, null);
            break;
          }
        }
        return barcodes.map(barcode => {
          const fromResponse = cache?.get(barcode);
          const fromImage = byBarcode.get(barcode);
          if (fromResponse === null || fromImage === null ||
              (fromResponse && fromImage && fromResponse !== fromImage)) return '';
          return fromResponse || fromImage || '';
        });
      },
      args: [mx, result.rows.map(row => row.barcode)]
    });
    if (Array.isArray(articles)) {
      result.rows.forEach((row, index) => {
        if (typeof articles[index] === 'string' && /^[1-9]\d{0,15}$/.test(articles[index])) {
          row.article = articles[index];
        }
      });
    }
  } catch {
    // Missing article data must not prevent inventory updates.
  }
  return result;
}

if (typeof document !== 'undefined') {
  const output = document.querySelector('#output');
  const button = document.querySelector('#read');
  const send = document.querySelector('#send');
  const site = document.querySelector('#site');
  site.value = localStorage.getItem('site') ?? '';
  const copy = document.querySelector('#copy');
  let snapshot = JSON.parse(localStorage.getItem('pfc-batch') ?? 'null');
  const clear = document.querySelector('#clear');
  function refresh() {
    const cells = snapshot?.cells ?? [];
    document.querySelector('#queue').textContent = cells.length
      ? 'МХ в очереди: ' + cells.map(cell => cell.mx).join(', ')
      : 'Очередь пуста.';
    send.disabled = copy.disabled = clear.disabled = !cells.length;
  }
  const addresses = document.querySelector('#addresses');
  const debug = document.querySelector('#debug');
  debug.checked = localStorage.getItem('pfc-debug') === 'true';
  debug.addEventListener('change', () => localStorage.setItem('pfc-debug', String(debug.checked)));
  const scan = document.querySelector('#scan');
  const stop = document.querySelector('#stop');
  let cancel = false;
  const retry = document.querySelector('#retry');
  let failed = JSON.parse(localStorage.getItem('pfc-failed') ?? '[]');
  retry.hidden = !failed.length;
  retry.addEventListener('click', () => {
    addresses.value = failed.map(item => item.mx).join('\n');
  });

  function queueResult(result) {
    const cells = (snapshot?.cells ?? []).filter(cell => cell.mx !== result.mx);
    if (cells.length >= 200) throw new Error('В очереди максимум 200 МХ.');
    cells.push({ mx: result.mx, time: new Date().toISOString(), empty: Boolean(result.empty), rows: result.rows ?? [] });
    const next = { id: crypto.randomUUID(), cells };
    localStorage.setItem('pfc-batch', JSON.stringify(next));
    snapshot = next;
  }

  stop.addEventListener('click', () => { cancel = true; stop.disabled = true; });
  scan.addEventListener('click', async () => {
    const list = [...new Set(addresses.value.trim().split(/[\s,;]+/u))];
    if (list.length > 200 || !list.every(mx => /^\d{2,3}\.\d{2}\.\d{2,}$/.test(mx))) {
      output.textContent = 'Введите до 200 МХ вида 02.01.01.';
      return;
    }
    scan.disabled = all.disabled = addresses.disabled = button.disabled = send.disabled = copy.disabled = clear.disabled = true;
    stop.disabled = false;
    cancel = false;
    let done = 0;
    const issues = new Map(failed.map(item => [item.mx, item]));
    retry.disabled = true;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const url = tab?.url && new URL(tab.url);
      if (url?.origin !== 'https://my-pfc.wb.ru' || url.pathname !== '/search') {
        throw new Error('Откройте поиск «По МХ» в «Мой ПФЦ».');
      }
      for (const mx of list) {
        if (cancel) break;
        output.textContent = 'Проверяем ' + mx + ' · ' + done + ' из ' + list.length;
        const [{result: page}] = await chrome.scripting.executeScript({
          target: {tabId: tab.id}, func: searchAddress, args: [mx, headingPatterns, debug.checked]
        });
        if (cancel) break;
        const result = page && !page.error
          ? await waitForCards(tab.id, mx, page, () => cancel, debug.checked)
          : {error: page?.error ?? 'Нет ответа страницы.'};
        if (cancel) break;
        if (debug.checked) {
          await chrome.scripting.executeScript({
            target: {tabId: tab.id},
            func: info => console.info('[ПФЦ] Разбор карточек', info),
            args: [{запрос: mx, карточек: result.rows?.length ?? result.readCount ?? result.partialRows?.length ?? 0,
              пусто: Boolean(result.empty), ошибка: result.error ?? null}]
          });
        }
        if (result.error) {
          issues.set(mx, {mx, error: result.error});
          continue;
        }
        issues.delete(mx);
        await enrichWarehouseArticles(tab.id, result.mx, result);
        queueResult(result);
        done++;
      }
      output.textContent = (cancel ? 'Обход остановлен. ' : '') + 'Добавлено в очередь: ' + done + ' из ' + list.length + '.';
    } catch (error) {
      output.textContent = error.message + '\nУспешно прочитано в этом запуске: ' + done + '.';
    } finally {
      scan.disabled = all.disabled = addresses.disabled = button.disabled = false;
      stop.disabled = true;
      failed = [...issues.values()];
      localStorage.setItem('pfc-failed', JSON.stringify(failed));
      retry.hidden = !failed.length;
      retry.disabled = false;
      if (failed.length) {
        output.textContent += '\n\nНужно проверить (' + failed.length + '):\n' +
          failed.map(item => item.mx + ' · ' + item.error).join('\n');
      }
      refresh();
    }
  });

  refresh();
  clear.addEventListener('click', () => {
    if (!confirm('Очистить очередь МХ?')) return;
    snapshot = null;
    localStorage.removeItem('pfc-batch');
    output.textContent = '';
    refresh();
  });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(snapshot));
      output.textContent += '\n\nРезультат скопирован.';
    } catch {
      output.textContent += '\n\nChrome не разрешил копирование.';
    }
  });
  send.addEventListener('click', async () => {
    let url;
    try {
      url = new URL(site.value.trim());
      if (url.origin !== 'https://script.google.com' || !/^\/macros\/s\/[\w-]+\/exec$/.test(url.pathname)) {
        throw new Error();
      }
    } catch {
      output.textContent = 'Укажите ссылку на веб-приложение Apps Script, которая заканчивается на /exec.';
      return;
    }
    url.hash = '';
    localStorage.setItem('site', url.href);
    const data = JSON.stringify(snapshot);
    const direct = new URL(url.href);
    direct.hash = new URLSearchParams({ snapshot: data });
    if (direct.href.length <= 12000) {
      await chrome.tabs.create({ url: direct.href });
      return;
    }
    try {
      await navigator.clipboard.writeText(data);
      output.textContent = 'Очередь скопирована. На странице записи раскройте «Вставить скопированный результат», нажмите ⌘V и «Показать результат».';
      const open = document.createElement('a');
      open.href = url.href;
      open.target = '_blank';
      open.rel = 'noopener';
      open.textContent = 'Перейти на страницу записи';
      output.append(document.createTextNode('\n'), open);
    } catch {
      output.textContent = 'Не удалось скопировать очередь. Она сохранена в расширении. Повторите через «Скопировать результат».';
    }
  });
  button.addEventListener('click', async () => {
    button.disabled = true;
    send.disabled = true;
    copy.disabled = true;
    clear.disabled = true;
    output.textContent = 'Читаем результат…';
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const url = tab?.url && new URL(tab.url);
      if (url?.origin !== 'https://my-pfc.wb.ru' || url.pathname !== '/search') {
        output.textContent = 'Откройте страницу «Поиск» в «Мой ПФЦ».';
        return;
      }
      const [{ result: page }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => ({
          text: document.body.innerText,
          addresses: [...document.querySelectorAll('input')]
            .filter(input => input.getClientRects().length)
            .map(input => input.value.trim())
            .filter(value => /^\d{2,3}\.\d{2}\.\d{2,}$/u.test(value))
        })
      });
      const result = parseResult(page.text, page.addresses);
      if (!result.error) {
        await enrichWarehouseArticles(tab.id, result.mx, result);
        queueResult(result);
      }
      if (result.error) {
        output.textContent = result.error;
      } else if (result.empty) {
        output.textContent = result.mx + ' · По запросу ничего не найдено';
      } else {
        const total = result.rows.reduce((sum, row) => sum + row.quantity, 0);
        output.textContent = [
          result.mx + ' · ' + result.rows.length + ' БК · ' + total + ' шт',
          ...result.rows.map(row => row.barcode + ' · ' + row.quantity + ' шт\n' + row.name)
        ].join('\n\n');
      }
    } catch {
      output.textContent = 'Не удалось прочитать страницу. Откройте «Мой ПФЦ» и попробуйте снова.';
    } finally {
      button.disabled = false;
      refresh();
    }
  });
}
