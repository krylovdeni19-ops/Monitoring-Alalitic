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
