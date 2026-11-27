function saveWbSeller(request) {
  const idPattern = /^[1-9]\d{0,15}$/;
  if (!request || ![request.id, request.article].every(value =>
    typeof value === 'string' && idPattern.test(value)) ||
    ![request.name, request.legalName, request.email].every(value =>
      typeof value === 'string' && value.length <= 500)) {
    throw new Error('Некорректные сведения о продавце WB.');
  }

  const spreadsheetId = PropertiesService.getScriptProperties().getProperty('spreadsheetId');
  if (!spreadsheetId) throw new Error('Приложение записи не связано с таблицей.');

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const book = SpreadsheetApp.openById(spreadsheetId);
    const sheet = book.getSheetByName('Продавцы WB') || book.insertSheet('Продавцы WB');
    const headers = ['ID продавца WB', 'Магазин WB', 'Продавец (ООО или ИП)', 'Электронная почта',
      'Витрина WB', 'Артикул WB', 'Обновлено МСК'];
    const last = sheet.getLastRow();
    const header = sheet.getRange(1, 1, 1, headers.length);
    const previousHeaders = header.getValues()[0];
    const legacy = last > 0 && previousHeaders[5] === 'Артикулы WB';
    if (last && previousHeaders.some((value, i) => !(i === 5 && legacy) && value !== headers[i])) {
      throw new Error('Проверьте заголовки листа «Продавцы WB».');
    }

    const safeText = value => /^[=+\-@']/.test(value) ? "'" + value : value;
    const values = [request.id, safeText(request.name), safeText(request.legalName), safeText(request.email),
      'https://www.wildberries.ru/seller/' + request.id, request.article,
      Utilities.formatDate(new Date(), 'Europe/Moscow', 'dd.MM.yyyy HH:mm:ss')];

    if (!last || legacy) {
      const byArticle = new Map();
      const oldRows = last > 1 ? sheet.getRange(2, 1, last - 1, headers.length).getDisplayValues() : [];
      for (const row of oldRows) {
        if (row.every(value => value === '')) continue;
        for (const article of row[5].split(',').map(value => value.trim())) {
          if (!idPattern.test(article)) throw new Error('Проверьте список артикулов в листе «Продавцы WB».');
          const previous = byArticle.get(article);
          if (previous && previous[0] !== row[0]) {
            throw new Error('В старом листе артикул ' + article + ' указан у разных продавцов.');
          }
          byArticle.set(article, row.map((value, index) => index === 5 ? article : safeText(value)));
        }
      }
      byArticle.set(request.article, values);
      const migrated = [headers, ...byArticle.values()];
      const required = Math.max(last, migrated.length);
      while (migrated.length < required) migrated.push(Array(headers.length).fill(''));
      if (required > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), required - sheet.getMaxRows());
      sheet.getRange(1, 1, required, headers.length).setNumberFormat('@').setValues(migrated);
      sheet.setFrozenRows(1);
    } else {
      const matches = last > 1
        ? sheet.getRange(2, 6, last - 1, 1).createTextFinder(request.article).matchEntireCell(true).findAll()
        : [];
      if (matches.length > 1) throw new Error('В листе «Продавцы WB» дублируется артикул.');
      const row = matches.length ? matches[0].getRow() : last + 1;
      if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), row - sheet.getMaxRows());
      sheet.getRange(row, 1, 1, headers.length).setNumberFormat('@').setValues([values]);
    }
    SpreadsheetApp.flush();
    return {saved: true, id: request.id};
  } finally {
    lock.releaseLock();
  }
}
