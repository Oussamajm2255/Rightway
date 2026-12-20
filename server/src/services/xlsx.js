const { zipSync, strToU8 } = require('fflate');

/**
 * Minimal .xlsx writer: one sheet with a title, a real Excel table (filters,
 * banded rows) and live totals under it.
 *
 * columns: [{ header, width, type?: 'date' | 'money' }]
 * rows:    arrays of values in column order; dates as 'YYYY-MM-DD'
 * totals:  [{ label, value, match: { column, equals } }] — sums the last column
 *          over the rows whose `column` equals `equals`
 */
const STYLE = { text: 0, title: 1, subtitle: 2, header: 3, date: 4, money: 5, totalLabel: 6, totalMoney: 7, noteLabel: 8, noteMoney: 9 };

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org';
const MAIN = `${NS}/spreadsheetml/2006/main`;
const REL = `${NS}/officeDocument/2006/relationships`;
const PKG_REL = `${NS}/package/2006/relationships`;

function escapeXml(value) {
  return String(value)
    // Control characters are not allowed in XML and would corrupt the file
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function columnLetter(index) {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

// Excel stores a date as the number of days since 30/12/1899
function dateSerial(iso) {
  return Date.parse(`${iso}T00:00:00Z`) / 86400000 + 25569;
}

function textCell(ref, value, style = STYLE.text) {
  if (value === '' || value === null || value === undefined) return `<c r="${ref}" s="${style}"/>`;
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

function dataCell(ref, value, type) {
  if (type === 'date') return `<c r="${ref}" s="${STYLE.date}"><v>${dateSerial(value)}</v></c>`;
  if (type === 'money') return `<c r="${ref}" s="${STYLE.money}"><v>${value}</v></c>`;
  return textCell(ref, value);
}

function buildXlsx({ sheetName, title, subtitle, columns, rows, totals }) {
  const last = columnLetter(columns.length - 1);
  const labelCol = columnLetter(columns.length - 2);
  const headerRow = 4;
  const firstRow = headerRow + 1;
  // A table needs at least one row under its header, even an empty one
  const lastRow = firstRow + Math.max(rows.length, 1) - 1;

  const sheetRows = [
    `<row r="1" ht="24" customHeight="1">${textCell('A1', title, STYLE.title)}</row>`,
    `<row r="2">${textCell('A2', subtitle, STYLE.subtitle)}</row>`,
    `<row r="${headerRow}" ht="20" customHeight="1">${columns.map((c, i) => textCell(`${columnLetter(i)}${headerRow}`, c.header, STYLE.header)).join('')}</row>`,
    ...rows.map((values, r) => {
      const n = firstRow + r;
      return `<row r="${n}">${values.map((v, i) => dataCell(`${columnLetter(i)}${n}`, v, columns[i].type)).join('')}</row>`;
    }),
    ...totals.map(({ label, value, match }, t) => {
      const n = lastRow + 2 + t;
      const col = columnLetter(columns.findIndex((c) => c.header === match.column));
      const formula = `SUMIF(${col}${firstRow}:${col}${lastRow},"${match.equals}",${last}${firstRow}:${last}${lastRow})`;
      const [labelStyle, moneyStyle] = t === 0 ? [STYLE.totalLabel, STYLE.totalMoney] : [STYLE.noteLabel, STYLE.noteMoney];
      return `<row r="${n}">${textCell(`${labelCol}${n}`, label, labelStyle)}<c r="${last}${n}" s="${moneyStyle}"><f>${escapeXml(formula)}</f><v>${value}</v></c></row>`;
    }),
  ];

  const sheet = `${XML}<worksheet xmlns="${MAIN}" xmlns:r="${REL}">`
    + '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'
    + `<sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${firstRow}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    + `<cols>${columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${sheetRows.join('')}</sheetData>`
    + '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'
    + '<pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/>'
    + '<tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>';

  const tableRef = `A${headerRow}:${last}${lastRow}`;
  const table = `${XML}<table xmlns="${MAIN}" id="1" name="Tableau1" displayName="Tableau1" ref="${tableRef}" totalsRowShown="0">`
    + `<autoFilter ref="${tableRef}"/>`
    + `<tableColumns count="${columns.length}">${columns.map((c, i) => `<tableColumn id="${i + 1}" name="${escapeXml(c.header)}"/>`).join('')}</tableColumns>`
    + '<tableStyleInfo name="TableStyleLight1" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>';

  const font = (size, color, bold) => `<font>${bold ? '<b/>' : ''}<sz val="${size}"/><color rgb="FF${color}"/><name val="Calibri"/><family val="2"/></font>`;
  const xf = (fontId, fillId, numFmtId, align) => `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center"${align ? ` horizontal="${align}"` : ''}/></xf>`;
  const styles = `${XML}<styleSheet xmlns="${MAIN}">`
    + '<numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="#,##0.00"/></numFmts>'
    + `<fonts count="5">${font(11, '1F2937')}${font(16, '0B3B2E', true)}${font(10, '6B7280')}${font(11, 'FFFFFF', true)}${font(11, '0B3B2E', true)}</fonts>`
    + '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
    + '<fill><patternFill patternType="solid"><fgColor rgb="FF047857"/></patternFill></fill>'
    + '<fill><patternFill patternType="solid"><fgColor rgb="FFD1FAE5"/></patternFill></fill></fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    // In the order of STYLE
    + `<cellXfs count="10">${[
      xf(0, 0, 0), xf(1, 0, 0), xf(2, 0, 0), xf(3, 2, 0), xf(0, 0, 164, 'left'), xf(0, 0, 165, 'right'),
      xf(4, 3, 0, 'right'), xf(4, 3, 165, 'right'), xf(2, 0, 0, 'right'), xf(2, 0, 165, 'right'),
    ].join('')}</cellXfs>`
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

  const rels = (items) => `${XML}<Relationships xmlns="${PKG_REL}">${items.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
  const override = (part, type) => `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`;

  const files = {
    '[Content_Types].xml': `${XML}<Types xmlns="${NS}/package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + override('/xl/workbook.xml', 'sheet.main') + override('/xl/worksheets/sheet1.xml', 'worksheet')
      + override('/xl/styles.xml', 'styles') + override('/xl/tables/table1.xml', 'table') + '</Types>',
    '_rels/.rels': rels([['officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `${XML}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets>`
      + `<definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'${escapeXml(sheetName)}'!$${headerRow}:$${headerRow}</definedName></definedNames></workbook>`,
    'xl/_rels/workbook.xml.rels': rels([['worksheet', 'worksheets/sheet1.xml'], ['styles', 'styles.xml']]),
    'xl/worksheets/sheet1.xml': sheet,
    'xl/worksheets/_rels/sheet1.xml.rels': rels([['table', '../tables/table1.xml']]),
    'xl/tables/table1.xml': table,
    'xl/styles.xml': styles,
  };
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name, xml]) => [name, strToU8(xml)]))));
}

module.exports = { buildXlsx };
