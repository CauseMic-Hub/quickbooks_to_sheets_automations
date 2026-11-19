/**
 * Turns a Sheets API spreadsheets.get response (includeGridData) into the
 * snapshot written by scripts/pull-samples.js and returned by readSnapshot().
 * `values` are unformatted. `formatted` is the display text. Both grids,
 * plus `validation`, are rectangular and aligned to cell A1.
 */

function unformattedCell(cell) {
  if (!cell) return null;
  const source = cell.effectiveValue || cell.userEnteredValue;
  if (!source) return null;
  if (source.numberValue != null) return source.numberValue;
  if (source.stringValue != null) return source.stringValue;
  if (source.boolValue != null) return source.boolValue;
  if (source.formulaValue != null) return source.formulaValue;
  return null;
}

function formattedCell(cell) {
  if (!cell || cell.formattedValue == null || cell.formattedValue === '') return null;
  return String(cell.formattedValue);
}

function validationCell(cell) {
  const rule = cell && cell.dataValidation;
  if (!rule || !rule.condition) return null;
  const values = (rule.condition.values || []).map((entry) => (
    entry && entry.userEnteredValue != null ? entry.userEnteredValue : null
  ));
  return { type: rule.condition.type || '', values };
}

function padSnapshotRow(row, width) {
  const next = row.slice();
  while (next.length < width) next.push(null);
  return next;
}

function normalizeSnapshotSheet(sheet) {
  const properties = (sheet && sheet.properties) || {};
  const grid = properties.gridProperties || {};
  const data = (sheet && sheet.data && sheet.data[0]) || {};
  const startRow = data.startRow || 0;
  const startColumn = data.startColumn || 0;
  const rowData = data.rowData || [];
  const values = [];
  const formatted = [];
  const validation = [];

  for (let index = 0; index < startRow; index += 1) {
    values.push([]);
    formatted.push([]);
    validation.push([]);
  }

  let width = 0;
  for (const row of rowData) {
    const cells = (row && row.values) || [];
    const rowValues = [];
    const rowFormatted = [];
    const rowValidation = [];
    for (let column = 0; column < startColumn; column += 1) {
      rowValues.push(null);
      rowFormatted.push(null);
      rowValidation.push(null);
    }
    for (const cell of cells) {
      rowValues.push(unformattedCell(cell));
      rowFormatted.push(formattedCell(cell));
      rowValidation.push(validationCell(cell));
    }
    width = Math.max(width, rowValues.length);
    values.push(rowValues);
    formatted.push(rowFormatted);
    validation.push(rowValidation);
  }

  return {
    title: properties.title || '',
    sheetId: properties.sheetId == null ? null : properties.sheetId,
    frozenRows: grid.frozenRowCount || 0,
    frozenColumns: grid.frozenColumnCount || 0,
    merges: (sheet && sheet.merges) || [],
    conditionalFormats: ((sheet && sheet.conditionalFormats) || []).map((rule) => ({
      ranges: (rule && rule.ranges) || [],
      booleanRule: (rule && rule.booleanRule) || null,
      gradientRule: (rule && rule.gradientRule) || null,
    })),
    values: values.map((row) => padSnapshotRow(row, width)),
    formatted: formatted.map((row) => padSnapshotRow(row, width)),
    validation: validation.map((row) => padSnapshotRow(row, width)),
  };
}

function normalizeSpreadsheetSnapshot(apiResponse, spreadsheetId) {
  return {
    spreadsheetId: spreadsheetId || (apiResponse && apiResponse.spreadsheetId) || '',
    sheets: ((apiResponse && apiResponse.sheets) || []).map(normalizeSnapshotSheet),
  };
}

if (typeof module !== 'undefined') {
  module.exports = { normalizeSpreadsheetSnapshot };
}
