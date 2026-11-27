function readLocations_(book) {
  const sheet = book.getSheetByName('Справочник МХ');
  if (!sheet) return null;
  if (sheet.getRange(1, 1, 1, 2).getValues()[0].join('|') !== 'МХ|Активен') {
    throw new Error('Проверьте заголовки справочника МХ.');
  }
  if (sheet.getLastRow() < 2) return [];
  const seen = new Set();
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues().map(([mx, active]) => {
    if (!validLocation_(mx) || typeof active !== 'boolean' || seen.has(mx)) {
      throw new Error('В справочнике МХ есть неверный или повторяющийся адрес.');
    }
    seen.add(mx);
    return [mx, active];
  });
}

function validLocation_(mx) {
  if (typeof mx !== 'string' || !/^\d{2,3}\.\d{2}\.\d{2,3}$/.test(mx)) return false;
  const [rack, shelf, cell] = mx.split('.');
  return Number(rack) > 0 && String(Number(rack)).padStart(2, '0') === rack && Number(shelf) > 0 && Number(cell) > 0 &&
    String(Number(cell)).padStart(2, '0') === cell && (rack !== '01' || shelf === '01');
}

function defaultLocations_() {
  return [];
}

function updateLocations(request) {
  if (!request || !Array.isArray(request.addresses) || !request.addresses.length ||
      request.addresses.length > 3000 || typeof request.active !== 'boolean' ||
      !request.addresses.every(validLocation_)) throw new Error('Некорректный список МХ.');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const id = PropertiesService.getScriptProperties().getProperty('spreadsheetId');
    if (!id) throw new Error('Приложение записи не связано с таблицей.');
    const book = SpreadsheetApp.openById(id);
    const existing = readLocations_(book);
    const catalog = new Map(existing ?? defaultLocations_());
    for (const mx of new Set(request.addresses)) {
      if (request.active || catalog.has(mx)) catalog.set(mx, request.active);
    }
    if ([...catalog.values()].filter(Boolean).length > 3000) throw new Error('Максимум 3000 активных МХ.');
    const sheet = book.getSheetByName('Справочник МХ') || book.insertSheet('Справочник МХ');
    const values = [['МХ', 'Активен'], ...catalog];
    if (values.length > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), values.length - sheet.getMaxRows());
    sheet.getRange(1, 1, values.length, 1).setNumberFormat('@');
    sheet.getRange(1, 1, values.length, 2).setValues(values);
    SpreadsheetApp.flush();
    return [...catalog];
  } finally {
    lock.releaseLock();
  }
}

function activeLocationsForSchedule() {
  const id = PropertiesService.getScriptProperties().getProperty('spreadsheetId');
  if (!id) throw new Error('Приложение записи не связано с таблицей.');
  const catalog = readLocations_(SpreadsheetApp.openById(id)) ?? [];
  return catalog.filter(([, active]) => active).map(([mx]) => mx);
}
