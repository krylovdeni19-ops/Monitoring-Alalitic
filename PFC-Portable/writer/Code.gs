const JOURNAL = 'Журнал МХ';
const HEADERS = ['ID', 'Дата и время МСК', 'МХ', 'Результат', 'Баркод', 'Название', 'Количество', 'Артикул WB', 'Бренд'];

function setup() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error('Откройте Apps Script из нужной Google Таблицы.');
  PropertiesService.getScriptProperties().setProperty('spreadsheetId', spreadsheet.getId());
}

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index').setTitle('Остатки ПФЦ')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function saveSnapshot(snapshot) {
  const cells = snapshot && Object.prototype.hasOwnProperty.call(snapshot, 'cells') ? snapshot.cells : [snapshot];
  if (saveQueueInvalid_(cells)) throw new Error('Очередь МХ имеет неверный формат.');
  const runId = snapshot.runId;
  if (runId != null && (typeof runId !== 'string' ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(runId))) {
    throw new Error('Некорректный ID обхода.');
  }
  const rows = cells.flatMap(cell => makeRows_({...cell, id: snapshot.id}));
  const scope = snapshot.scope;
  if (scope != null && (!runId || !Array.isArray(scope) || scope.length > 3000 ||
      !scope.every(validLocation_) || cells.some(cell => !scope.includes(cell.mx)))) {
    throw new Error('Некорректный план обхода.');
  }
  if (runId) rows.forEach((row, index) => {
    row.push(runId);
    if (scope) row.push(index === 0 ? scope.join(',') : '');
  });
  if (rows.length > 20000) throw new Error('Слишком много строк. Сохраните МХ несколькими очередями.');
  const id = PropertiesService.getScriptProperties().getProperty('spreadsheetId');
  if (!id) throw new Error('Сначала запустите setup в редакторе Apps Script.');

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const spreadsheet = SpreadsheetApp.openById(id);
    const sheet = spreadsheet.getSheetByName(JOURNAL) || spreadsheet.insertSheet(JOURNAL);
    const last = sheet.getLastRow();
    prepareJournal_(sheet, last);

    if (runId) {
      const header = sheet.getRange(1, 10);
      if (!header.getValue() && sheet.getLastColumn() < 10) header.setValue('ID обхода');
      if (header.getValue() !== 'ID обхода') throw new Error('Колонка J уже занята. Для ID обхода нужна свободная колонка J.');
    }

    if (scope) {
      const header = sheet.getRange(1, 11);
      if (!header.getValue() && sheet.getLastColumn() < 11) header.setValue('План обхода');
      if (header.getValue() !== 'План обхода') throw new Error('Колонка K журнала должна быть свободна для плана обхода.');
    }

    const matches = last > 1
      ? sheet.getRange(2, 1, last - 1, 1).createTextFinder(snapshot.id).matchEntireCell(true).findAll()
      : [];
    if (matches.length === rows.length) return {duplicate: true, count: rows.length};
    if (matches.length) throw new Error('Найден неполный снимок с этим ID. Проверьте журнал.');

    const start = Math.max(last, 1) + 1;
    const required = start + rows.length - 1;
    if (required > sheet.getMaxRows()) {
      sheet.insertRowsAfter(sheet.getMaxRows(), required - sheet.getMaxRows());
    }
    sheet.getRange(start, 1, rows.length, 6).setNumberFormat('@');
    sheet.getRange(start, 2, rows.length, 1).setNumberFormat('dd.MM.yyyy HH:mm:ss');
    sheet.getRange(start, 8, rows.length, 2).setNumberFormat('@');
    if (runId) sheet.getRange(start, 10, rows.length, 1).setNumberFormat('@');
    sheet.getRange(start, 1, rows.length, rows[0].length).setValues(rows);
    SpreadsheetApp.flush();
    return {duplicate: false, count: rows.length};
  } finally {
    lock.releaseLock();
  }
}

function moscowSerial_(instant) {
  const local = Utilities.formatDate(instant, 'Europe/Moscow', "yyyy-MM-dd'T'HH:mm:ss.SSS");
  return Date.parse(local + 'Z') / 86400000 + 25569;
}

function prepareJournal_(sheet, last) {
  if (last === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    return;
  }
  const [headers] = sheet.getRange(1, 1, 1, HEADERS.length).getValues();
  const legacy = headers[1] === 'Время UTC';
  if (headers.some((value, index) => value !== HEADERS[index] && !(legacy && index === 1))) {
    throw new Error('Заголовки листа «Журнал МХ» отличаются от шаблона.');
  }
  if (!legacy) return;

  if (last > 1) {
    const range = sheet.getRange(2, 2, last - 1, 1);
    const values = range.getValues().map(([value], index) => {
      if (value === '') return [''];
      if (value instanceof Date) {
        // A previous migration may have written and formatted the value before renaming the header.
        const spreadsheetZone = sheet.getParent().getSpreadsheetTimeZone();
        const local = Utilities.formatDate(value, spreadsheetZone, "yyyy-MM-dd'T'HH:mm:ss.SSS");
        return [Date.parse(local + 'Z') / 86400000 + 25569];
      }
      if (typeof value === 'number' && Number.isFinite(value)) return [value];
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) ||
          !Number.isFinite(Date.parse(value))) {
        throw new Error('В строке ' + (index + 2) + ' время UTC не распознано. Проверьте колонку B.');
      }
      return [moscowSerial_(new Date(value))];
    });
    range.setNumberFormat('dd.MM.yyyy HH:mm:ss').setValues(values);
  }
  sheet.getRange(1, 2).setValue(HEADERS[1]);
}

function saveQueueInvalid_(cells) {
  return !Array.isArray(cells) || !cells.length || cells.length > 200 ||
    cells.some(cell => !cell || typeof cell.mx !== 'string') ||
    new Set(cells.map(cell => cell.mx)).size !== cells.length;
}

function makeRows_(data) {
  if (!data || typeof data.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(data.id) ||
      !Number.isFinite(Date.parse(data.time)) || !/^\d{2,3}\.\d{2}\.\d{2,}$/.test(data.mx) ||
      typeof data.empty !== 'boolean' || !Array.isArray(data.rows) || data.rows.length > 1000 ||
      data.empty !== (data.rows.length === 0)) {
    throw new Error('Результат расширения имеет неверный формат.');
  }
  const prefix = [data.id, moscowSerial_(new Date(data.time)), data.mx];
  if (data.empty) return [[...prefix, 'Ничего не найдено', '', '', '', '', '']];
  return data.rows.map(row => {
    if (!row || typeof row.barcode !== 'string' || !/^[A-Za-z0-9]{1,32}$/.test(row.barcode) ||
        typeof row.name !== 'string' || !row.name.trim() || row.name.length > 2000 ||
        !Number.isSafeInteger(row.quantity) || row.quantity < 0) {
      throw new Error('В результате есть товарная строка с неверным форматом.');
    }
    const name = /^[\s]*[=+@-]/.test(row.name) || row.name.startsWith("'") ? "'" + row.name : row.name;
    const article = typeof row.article === 'string' && /^[1-9]\d{0,15}$/.test(row.article) ? row.article : '';
    return [...prefix, 'С товаром', row.barcode, name, row.quantity, article, ''];
  });
}
