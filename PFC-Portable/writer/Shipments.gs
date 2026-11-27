function syncWbShipmentDays(observed) {
  const id = PropertiesService.getScriptProperties().getProperty('spreadsheetId');
  if (!id) throw new Error('Проект записи не связан с Google Таблицей.');
  const pfc = PropertiesService.getScriptProperties().getProperty('PFC_ID') || '';
  if (!/^[1-9]\d{0,15}$/.test(pfc)) throw new Error('Укажите PFC_ID в свойствах проекта записи.');
  const entries = Object.entries(observed || {});
  const validDate = value => {
    const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
    if (!match) return false;
    const [, day, month, year] = match.map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCDate() === day && date.getUTCMonth() + 1 === month &&
      date.getUTCFullYear() === year && value === [day, month, year].join('.');
  };
  if (entries.length > 366 || entries.some(([day, count]) =>
    !validDate(day) || !Number.isSafeInteger(count) || count < 0)) {
    throw new Error('Некорректные дневные итоги WB.');
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const book = SpreadsheetApp.openById(id);
    const name = 'Подготовка к отгрузке по дням';
    let sheet = book.getSheetByName(name);
    if (!sheet && !entries.length) return {};
    if (!sheet) sheet = book.insertSheet(name);
    const header = ['Дата МСК', 'ID ПФЦ', 'Подготовлено, шт.', 'Обновлено МСК'];
    const existing = sheet.getLastRow() ? sheet.getRange(1, 1, sheet.getLastRow(), 4).getValues() : [header];
    if (existing[0].some((value, index) => value !== header[index])) {
      throw new Error('Проверьте заголовки листа «' + name + '».');
    }
    const rows = new Map();
    existing.slice(1).forEach((row, index) => {
      if (String(row[1]) === pfc && validDate(row[0]) && Number.isSafeInteger(row[2])) {
        rows.set(row[0], {index: index + 1, count: row[2]});
      }
    });
    let changed = false;
    const updated = Utilities.formatDate(new Date(), 'Europe/Moscow', 'dd.MM.yyyy HH:mm:ss');
    for (const [date, count] of entries) {
      const old = rows.get(date);
      if (old && old.count >= count) continue;
      const index = old?.index ?? existing.length;
      existing[index] = [date, pfc, count, updated];
      rows.set(date, {index, count});
      changed = true;
    }
    if (changed) {
      if (existing.length > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), existing.length - sheet.getMaxRows());
      sheet.getRange(1, 1, existing.length, 2).setNumberFormat('@');
      sheet.getRange(1, 4, existing.length, 1).setNumberFormat('@');
      sheet.getRange(1, 1, existing.length, 4).setValues(existing);
      sheet.setFrozenRows(1);
      SpreadsheetApp.flush();
    }
    return Object.fromEntries([...rows].map(([date, entry]) => [date, {prepared: entry.count}]));
  } finally {
    lock.releaseLock();
  }
}
