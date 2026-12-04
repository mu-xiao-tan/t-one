import { promisify, toUSVString } from 'node:util';
import { crc32, inflateRaw } from 'node:zlib';
import { ApiError } from '@nocobase/app-server/router';
import ExcelJS, { type CellValue } from 'exceljs';
import { SaxesParser } from 'saxes';
import { inventory, type InventoryField, type InventoryKind } from '../../shared/inventory.js';
import { inventoryIdPattern, maxRelationIds, userIdPattern, validDate } from './inventory-validation.js';

export const maxWorkbookBytes = 4 * 1024 * 1024;
export const maxWorkbookBase64Length = Math.ceil(maxWorkbookBytes / 3) * 4;
export const maxWorkbookRows = 5_000;
export const workbookMimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const maxExpandedBytes = 16 * 1024 * 1024;
const maxColumns = 64;
const maxCellLength = 32_767;
const mainXml = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const packageXml = 'http://schemas.openxmlformats.org/package/2006';
const worksheetMimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
const workbookPartMimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
const officeRelationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const worksheetPart = /^xl\/worksheets\/sheet[1-9]\d*\.xml$/u;
const ancillaryPart = /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:app|core|custom)\.xml|xl\/(?:workbook|sharedStrings|styles)\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/theme\/theme[1-9]\d*\.xml)$/u;
const directoryPart = /^(?:_rels|docProps|xl(?:\/(?:_rels|theme|worksheets))?)\/$/u;
const allowedRelationships = new Set([
  `${packageXml}/relationships/metadata/core-properties`,
  ...['officeDocument', 'extended-properties', 'custom-properties', 'worksheet', 'sharedStrings', 'styles', 'theme']
    .map((part) => `${officeRelationships}/${part}`),
]);
const forbiddenElements: Readonly<Record<string, true>> = {
  f: true,
  formula: true,
  formula1: true,
  formula2: true,
  definedname: true,
  hyperlink: true,
  mergecell: true,
  externalreference: true,
  externallink: true,
  connection: true,
  querytable: true,
  ddelink: true,
  oleobject: true,
};
const dateText = /^\d{4}-\d{2}-\d{2}$/u;
const decimalText = /^\d+(?:\.\d+)?$/u;
const cellNumber = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;
const inflate = promisify(inflateRaw);

type Position = { row: number; column?: number; field?: string };
type RawCell = { type: string; text: string; invalid?: string };
type InputRow = { row: number; values: Record<string, unknown> };
type ParsedSheet = {
  rows: ReadonlyMap<number, ReadonlyMap<number, RawCell>>;
  shared: readonly string[];
  date1904: boolean;
};

function inputError(message: string, position?: Position): ApiError {
  const location = position
    ? `Row ${position.row}${position.column === undefined ? '' : `, column ${position.column}`}: `
    : '';
  return new ApiError({
    status: 'INVALID_ARGUMENT',
    reason: 'INVALID_WORKBOOK',
    domain: 't-one',
    message: location + message,
    fieldViolations: [{ field: position?.field ?? 'base64', description: location + message }],
    ...(position ? { metadata: position } : {}),
  });
}

function exportError(message: string): ApiError {
  return new ApiError({ status: 'FAILED_PRECONDITION', reason: 'WORKBOOK_EXPORT_LIMIT', domain: 't-one', message });
}

function decode(base64: string): Buffer {
  if (!base64.length || base64.length > maxWorkbookBase64Length || base64.length % 4 !== 0 || /[^A-Za-z0-9+/=]/u.test(base64)) {
    throw inputError('Upload a valid XLSX file of at most 4 MiB.');
  }
  const file = Buffer.from(base64, 'base64');
  if (file.length < 22 || file.length > maxWorkbookBytes || file.toString('base64') !== base64 || file.readUInt32LE() !== 0x04034b50) {
    throw inputError('Upload a valid XLSX file of at most 4 MiB.');
  }
  return file;
}

/** Read only the bounded data of ordinary single-volume OOXML ZIP packages. */
function zipParts(file: Buffer) {
  const invalid = () => inputError('The workbook contains an invalid or unsupported ZIP directory.');
  const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]), file.length - 22);
  if (end < 0 || end + 22 + file.readUInt16LE(end + 20) !== file.length || file.readUInt32LE(end + 4) !== 0) throw invalid();
  const count = file.readUInt16LE(end + 10);
  const central = file.readUInt32LE(end + 16);
  if (count < 1 || count > 48 || file.readUInt16LE(end + 8) !== count || central + file.readUInt32LE(end + 12) !== end) throw invalid();

  const parts = new Map<string, { data: Buffer; size: number; crc: number; method: number }>();
  const ranges: { start: number; end: number }[] = [];
  let offset = central;
  let expanded = 0;
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || file.readUInt32LE(offset) !== 0x02014b50) throw invalid();
    const flags = file.readUInt16LE(offset + 8);
    const method = file.readUInt16LE(offset + 10);
    const crc = file.readUInt32LE(offset + 16);
    const compressed = file.readUInt32LE(offset + 20);
    const size = file.readUInt32LE(offset + 24);
    const nameLength = file.readUInt16LE(offset + 28);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    const next = nameEnd + file.readUInt16LE(offset + 30) + file.readUInt16LE(offset + 32);
    const local = file.readUInt32LE(offset + 42);
    // Accept only the deflate options, data-descriptor bit, and UTF-8 entry names.
    if (next > end || nameLength < 1 || nameLength > 100 || (flags & ~0x080e) !== 0 || file.readUInt16LE(offset + 34) !== 0
      || (method !== 8 && method !== 0) || (method === 0 && compressed !== size)
      || local + 30 + nameLength > central || file.readUInt32LE(local) !== 0x04034b50
      || file.readUInt16LE(local + 6) !== flags || file.readUInt16LE(local + 8) !== method || file.readUInt16LE(local + 26) !== nameLength) throw invalid();
    const nameBuffer = file.subarray(nameStart, nameEnd);
    if (!nameBuffer.equals(file.subarray(local + 30, local + 30 + nameLength))) throw invalid();
    const name = nameBuffer.toString('latin1');
    if (parts.has(name)) throw invalid();
    if (!worksheetPart.test(name) && !ancillaryPart.test(name) && !(size === 0 && directoryPart.test(name))) {
      throw inputError('The workbook contains unsupported or external parts.');
    }
    const dataStart = local + 30 + nameLength + file.readUInt16LE(local + 28);
    const dataEnd = dataStart + compressed;
    if (dataEnd > central) throw invalid();
    if ((flags & 8) === 0 && (file.readUInt32LE(local + 14) !== crc || file.readUInt32LE(local + 18) !== compressed || file.readUInt32LE(local + 22) !== size)) throw invalid();
    expanded += size;
    if (expanded > maxExpandedBytes) throw inputError('The workbook exceeds 16 MiB when expanded.');
    ranges.push({ start: local, end: dataEnd });
    parts.set(name, { data: file.subarray(dataStart, dataEnd), size, crc, method });
    offset = next;
  }
  if (offset !== end) throw invalid();
  ranges.sort((a, b) => a.start - b.start);
  if (ranges.some((range, index) => index > 0 && ranges[index - 1].end > range.start)) throw invalid();
  return parts;
}

function positiveIndex(text: string | undefined, max: number): number {
  if (text === undefined || !/^[1-9]\d{0,6}$/u.test(text)) return 0;
  const value = Number(text);
  return value <= max ? value : 0;
}

function columnIndex(address: string | undefined, row: number): number {
  const match = address && /^([A-Z]{1,3})([1-9]\d{0,6})$/u.exec(address);
  if (!match || Number(match[2]) !== row) return 0;
  let column = 0;
  for (const char of match[1]) column = column * 26 + char.charCodeAt(0) - 64;
  return column <= maxColumns ? column : 0;
}

function decodeExcelText(text: string): string {
  return text.replace(/_x([0-9a-f]{4})_/giu, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function validText(text: string): boolean {
  return text.length <= maxCellLength && toUSVString(text) === text && !text.includes('\0');
}

// Read only literal data. Handing uploaded XML to a second ZIP/worksheet reader
// would require its path, structure, and formula rules to match this boundary.
async function extractSheet(file: Buffer): Promise<ParsedSheet> {
  const parts = zipParts(file);
  const sheets = [...parts.keys()].filter((name) => worksheetPart.test(name));
  if (sheets.length !== 1 || !['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels'].every((name) => parts.has(name))) {
    throw inputError('The workbook must contain one complete visible worksheet.');
  }

  const rows = new Map<number, Map<number, RawCell>>();
  const shared: string[] = [];
  let date1904 = false;
  let elements = 0;
  let sheetReference: string | undefined;
  let foundOfficeDocument = false;
  let worksheetRelationship: string | undefined;
  for (const [name, part] of parts) {
    // An untrusted declared size is not a decompression limit by itself.
    const xml = part.method === 0 ? part.data : await inflate(part.data, { maxOutputLength: Math.max(part.size, 1) });
    if (xml.length !== part.size || crc32(xml) !== part.crc) throw inputError('A workbook part is corrupt or exceeds its declared size.');
    if (name.endsWith('/')) continue;

    const isSheet = name === sheets[0];
    const isWorkbook = name === 'xl/workbook.xml';
    const isShared = name === 'xl/sharedStrings.xml';
    const isTypeIndex = name === '[Content_Types].xml';
    const isRelationships = name.endsWith('.rels');
    let foundSheet = false;
    let foundData = false;
    let foundWorkbookType = false;
    let foundWorksheetType = false;
    let previousRow = 0;
    let previousColumn = 0;
    let rowNumber = 0;
    let column = 0;
    let row: Map<number, RawCell> | undefined;
    let cell: RawCell | undefined;
    let entry: string | undefined;
    let capturingValue = false;
    const stack: string[] = [];
    const fail = (message: string): never => {
      throw inputError(message, rowNumber ? { row: rowNumber, ...(column ? { column } : {}) } : undefined);
    };
    const parser = new SaxesParser({ xmlns: true });
    parser.on('error', () => fail('The workbook XML is invalid.'));
    parser.on('doctype', () => fail('Document type declarations are not allowed.'));
    parser.on('opentag', (tag) => {
      const parent = stack.at(-1);
      const { local, uri } = tag;
      const attr = (key: string) => tag.attributes[key]?.value;
      stack.push(local);
      if (++elements > 650_000 || stack.length > 48 || Object.keys(tag.attributes).length > 64) fail('The workbook XML is too complex.');
      if (isSheet && cell && uri === mainXml && local === 'f' && parent === 'c') {
        cell.invalid = 'Formulas are not allowed.';
        return;
      }
      if (Object.hasOwn(forbiddenElements, local.toLowerCase())) fail('Formulas, merged cells, hyperlinks and external data are not allowed.');
      if (capturingValue) fail('A cell value must not contain XML elements.');
      if (stack.length === 1) {
        const root = isSheet ? 'worksheet' : isWorkbook ? 'workbook' : isShared ? 'sst' : undefined;
        if ((root && (local !== root || uri !== mainXml))
          || (isTypeIndex && (local !== 'Types' || uri !== `${packageXml}/content-types`))
          || (isRelationships && (local !== 'Relationships' || uri !== `${packageXml}/relationships`))) fail('An XLSX part has an invalid root element.');
      }
      if (isTypeIndex && local === 'Override' && uri === `${packageXml}/content-types` && attr('PartName') === '/xl/workbook.xml') {
        if (foundWorkbookType || attr('ContentType') !== workbookPartMimeType) fail('Only standard XLSX workbooks are supported.');
        foundWorkbookType = true;
      }
      if (isTypeIndex && local === 'Override' && uri === `${packageXml}/content-types` && attr('PartName') === `/${sheets[0]}`) {
        if (foundWorksheetType || attr('ContentType') !== worksheetMimeType) fail('The worksheet content type is invalid.');
        foundWorksheetType = true;
      }
      if (isRelationships && local === 'Relationship' && uri === `${packageXml}/relationships`) {
        const type = attr('Type') ?? '';
        const target = attr('Target') ?? '';
        const mode = attr('TargetMode');
        if ((mode && mode !== 'Internal') || !allowedRelationships.has(type) || !/^\/?[a-zA-Z0-9_./-]+$/u.test(target)
          || target.split('/').some((part, index) => (!part && index !== 0) || part === '.' || part === '..')) fail('The workbook contains an unsupported relationship.');
        if (name === '_rels/.rels' && type === `${officeRelationships}/officeDocument`) {
          if (foundOfficeDocument || target.replace(/^\//u, '') !== 'xl/workbook.xml') fail('The workbook relationship is invalid.');
          foundOfficeDocument = true;
        }
        if (name === 'xl/_rels/workbook.xml.rels' && type === `${officeRelationships}/worksheet`) {
          const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
          const id = attr('Id');
          if (worksheetRelationship || !id || path !== sheets[0]) fail('The worksheet relationship is invalid.');
          worksheetRelationship = id;
        }
      }
      if (isWorkbook && uri === mainXml) {
        if (local === 'workbookPr' && parent === 'workbook') date1904 = ['1', 'true'].includes(attr('date1904') ?? '');
        if (local === 'sheet') {
          const state = attr('state');
          const reference = Object.values(tag.attributes).find((attribute) => attribute.uri === officeRelationships && attribute.local === 'id')?.value;
          if (foundSheet || parent !== 'sheets' || (state && state !== 'visible') || !reference) fail('The workbook must contain one visible worksheet.');
          foundSheet = true;
          sheetReference = reference;
        }
      }
      if (isSheet && uri === mainXml) {
        if (local === 'sheetData') {
          if (foundData || parent !== 'worksheet' || stack.length !== 2) fail('The workbook must contain one worksheet data area.');
          foundData = true;
        } else if (local === 'row') {
          const nextRow = positiveIndex(attr('r'), maxWorkbookRows + 1);
          if (parent !== 'sheetData' || stack.length !== 3 || nextRow <= previousRow) fail(`Invalid row order or more than ${maxWorkbookRows} data rows.`);
          rowNumber = previousRow = nextRow;
          previousColumn = 0;
          row = new Map();
        } else if (local === 'c') {
          const nextColumn = columnIndex(attr('r'), rowNumber);
          if (!row || parent !== 'row' || stack.length !== 4 || nextColumn <= previousColumn) fail(`Invalid cell order or more than ${maxColumns} columns.`);
          column = previousColumn = nextColumn;
          const type = attr('t') ?? 'n';
          cell = /^(?:n|b|s|str|inlineStr|d)$/u.test(type)
            ? { type, text: '' }
            : { type, text: '', invalid: 'The cell value type is not supported.' };
        } else if (local === 'v') {
          if (!cell || parent !== 'c' || row?.has(column) || cell.type === 'inlineStr') fail('The cell has an invalid value element.');
          capturingValue = true;
        } else if (local === 'is') {
          if (!cell || parent !== 'c' || row?.has(column) || cell.type !== 'inlineStr') fail('The cell has an invalid text element.');
          entry = '';
        }
      }
      if (isShared && local === 'si' && uri === mainXml && parent === 'sst') entry = '';
      if (entry !== undefined && local === 't' && uri === mainXml && (parent === 'si' || parent === 'is' || parent === 'r') && !stack.includes('rPh')) capturingValue = true;
    });
    parser.on('text', (text) => {
      if (!capturingValue) return;
      if (entry !== undefined) {
        entry += text;
        if (entry.length > maxCellLength * 7) fail('A text cell is too long.');
      } else if (cell) {
        cell.text += text;
        const limit = cell.type === 'str' ? maxCellLength * 7 : 128;
        if (cell.text.length > limit) fail('The cell value is too long.');
      }
    });
    parser.on('cdata', () => fail('CDATA is not supported in workbooks.'));
    parser.on('closetag', ({ local, uri }) => {
      stack.pop();
      if (uri !== mainXml) return;
      if ((local === 't' && entry !== undefined) || local === 'v') capturingValue = false;
      if (isShared && local === 'si' && stack.at(-1) === 'sst') {
        shared.push(decodeExcelText(entry ?? ''));
        entry = undefined;
      }
      if (isSheet) {
        if (local === 'v' && cell) row?.set(column, cell);
        if (local === 'is' && cell) {
          cell.text = entry ?? '';
          row?.set(column, cell);
          entry = undefined;
        }
        if (local === 'c') {
          if (cell?.invalid) row?.set(column, cell);
          cell = undefined;
          column = 0;
        }
        if (local === 'row') {
          if (row?.size) rows.set(rowNumber, row);
          row = undefined;
          rowNumber = 0;
        }
      }
    });

    const decoder = new TextDecoder('utf-8', { fatal: true });
    for (let offset = 0; offset < xml.length; offset += 16_384) {
      parser.write(decoder.decode(xml.subarray(offset, offset + 16_384), { stream: true }));
    }
    parser.write(decoder.decode()).close();
    if ((isSheet && !foundData) || (isWorkbook && !foundSheet) || (isTypeIndex && (!foundWorkbookType || !foundWorksheetType))) {
      throw inputError('The workbook is incomplete.');
    }
  }
  if (!foundOfficeDocument || !sheetReference || sheetReference !== worksheetRelationship) {
    throw inputError('The workbook does not reference its worksheet.');
  }
  return { rows, shared, date1904 };
}

function literal(cell: RawCell, shared: readonly string[], position: Position): string | number | boolean | Date {
  if (cell.invalid) throw inputError(cell.invalid, position);
  const text = cell.text;
  if (cell.type === 'n') {
    const value = Number(text.trim());
    if (cellNumber.test(text.trim()) && Number.isFinite(value)) return value;
  } else if (cell.type === 'b') {
    const token = text.trim();
    if (token === '0' || token === '1') return token === '1';
  } else if (cell.type === 'd') {
    const day = /^\d{4}-\d{2}-\d{2}(?=$|T00:00:00(?:\.0+)?Z?$)/u.exec(text)?.[0];
    const date = day === undefined ? undefined : parseDay(day);
    if (date) return date;
  } else {
    const value = cell.type === 's'
      ? /^\d{1,6}$/u.test(text.trim()) ? shared[Number(text)] : undefined
      : decodeExcelText(text);
    if (value !== undefined && validText(value)) return value;
  }
  throw inputError('The cell contains an invalid value or overlong text.', position);
}

function parseDay(text: string): Date | undefined {
  if (validDate(text)) return new Date(`${text}T00:00:00.000Z`);
}

function normalized(field: InventoryField, value: string | number | boolean | Date, date1904: boolean, position: Position): unknown {
  const fail = (message: string): never => { throw inputError(message, position); };
  switch (field.type) {
    case 'text':
    case 'url':
    case 'multiline':
      return typeof value === 'string' ? value : fail('Use a text cell for this field.');
    case 'relation': {
      const ids = typeof value === 'string' ? value.split(',').map((id) => id.trim()) : [];
      const pattern = field.target === 'users' ? userIdPattern : inventoryIdPattern;
      if (!ids.length || ids.length > maxRelationIds || (!field.multiple && ids.length !== 1) || !ids.every((id) => pattern.test(id))) {
        fail(field.multiple ? `Enter up to ${maxRelationIds} related record IDs as comma-separated text.` : 'Enter one related record ID as text, not its display name.');
      }
      return field.multiple ? ids : ids[0];
    }
    case 'boolean': {
      if (typeof value === 'boolean') return value;
      const token = typeof value === 'string' ? value.trim().toLowerCase() : value;
      if (token === 1 || token === '1' || token === 'true' || token === '是') return true;
      if (token === 0 || token === '0' || token === 'false' || token === '否') return false;
      return fail('Enter TRUE or FALSE.');
    }
    case 'integer':
    case 'number': {
      const token = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
      if (!decimalText.test(token)) return fail('Enter a non-negative number.');
      if (field.key === 'price' && !/^\d{1,13}(?:\.\d{1,2})?$/u.test(token.replace(/^0+(?=\d)/u, ''))) return fail('Enter a price with at most 13 integer digits and two fractional digits.');
      const number = Number(token);
      if (!Number.isFinite(number) || number > Number.MAX_SAFE_INTEGER || (field.type === 'integer' && !Number.isSafeInteger(number))) return fail('Enter a non-negative number within the field range.');
      return number;
    }
    case 'date': {
      let day = value instanceof Date ? value : typeof value === 'string' ? parseDay(value.trim()) : undefined;
      if (typeof value === 'number' && Number.isSafeInteger(value) && (date1904 ? value >= 0 : value > 0 && value !== 60)) {
        // The 1900 calendar reserves serial 60 for a nonexistent February 29.
        const offset = date1904 ? 24_107 : value < 60 ? 25_568 : 25_569;
        day = new Date((value - offset) * 86_400_000);
      }
      if (!day || !Number.isFinite(day.getTime())) return fail('Enter a calendar date in YYYY-MM-DD format, without a time.');
      const result = day.toISOString().slice(0, 10);
      return dateText.test(result) && !result.startsWith('0000') ? result : fail('Enter a calendar date in YYYY-MM-DD format, without a time.');
    }
    case 'ips':
      return typeof value === 'string'
        ? value.split(/[,;、\s]+/u).filter(Boolean)
        : fail('Enter IP addresses as text separated by commas or line breaks.');
  }
}

export async function parseInventoryWorkbook(kind: InventoryKind, base64: string, allowedFields: readonly string[]): Promise<InputRow[]> {
  let worksheet: ParsedSheet;
  try {
    worksheet = await extractSheet(decode(base64));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // Parser and compression exceptions may embed private workbook cell text.
    throw inputError('The workbook could not be read. Save it as an ordinary XLSX file.');
  }
  const { rows, shared, date1904 } = worksheet;
  const allowed = new Set(allowedFields);
  const aliases = new Map<string, InventoryField>();
  for (const field of inventory[kind].fields) {
    if (!allowed.has(field.key)) continue;
    for (const alias of [field.key, ...field.label]) aliases.set(alias, field);
    if (field.type === 'relation') aliases.set(`${field.key}.id`, field);
  }

  const columns = new Map<number, InventoryField>();
  const selected = new Set<string>();
  for (const [column, raw] of rows.get(1) ?? []) {
    const position = { row: 1, column };
    const header = literal(raw, shared, position);
    if (header === '') continue;
    if (typeof header !== 'string') throw inputError('A header must be a field name.', position);
    if (/^(?:id|record[ _-]?id|记录\s*id|内部\s*id|记录编号|主键)$/iu.test(header.trim())) {
      throw inputError('Import inserts new records; their own ID column is not allowed.', { ...position, field: 'id' });
    }
    const field = aliases.get(header.trim());
    if (!field) throw inputError('This column is unknown or cannot be imported.', position);
    if (selected.has(field.key)) throw inputError('This field is already present in another column.', { ...position, field: field.key });
    selected.add(field.key);
    columns.set(column, field);
  }
  if (!columns.size) throw inputError('The first row must contain importable field names.', { row: 1 });

  const records: InputRow[] = [];
  for (const [row, cells] of rows) {
    if (row === 1) continue;
    const values: Record<string, unknown> = {};
    let populated = false;
    for (const [column, raw] of cells) {
      const field = columns.get(column);
      const position = { row, column, ...(field ? { field: field.key } : {}) };
      const value = literal(raw, shared, position);
      if (value === '') continue;
      if (!field) throw inputError('This cell has no recognized column header.', position);
      values[field.key] = normalized(field, value, date1904, position);
      populated = true;
    }
    if (populated) records.push({ row, values });
  }
  if (!records.length) throw inputError('The workbook contains no records to import.');
  return records;
}

function outputCell(field: InventoryField, value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  switch (field.type) {
    case 'date': {
      const text = typeof value === 'string' ? value
        : value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : '';
      const day = parseDay(text);
      if (day) return text < '1900-03-01' ? text : day;
      break;
    }
    case 'relation':
    case 'ips': {
      const parts: readonly unknown[] = Array.isArray(value) ? value : [value];
      if (parts.every((part) => typeof part === 'string')) return parts.join(field.type === 'ips' ? '\n' : ', ');
      break;
    }
    case 'boolean':
      if (typeof value === 'boolean') return value;
      break;
    case 'integer':
    case 'number': {
      const numeric = typeof value === 'string' && decimalText.test(value) ? Number(value) : value;
      if (typeof numeric === 'number' && Number.isFinite(numeric)) return numeric;
      break;
    }
    case 'text':
    case 'url':
    case 'multiline':
      if (typeof value === 'string') return value;
      break;
  }
  throw exportError(`The value of ${field.key} cannot be written to XLSX.`);
}

function encodeExcelText(text: string): string {
  if (!validText(text)) throw exportError('A cell contains invalid or overlong text.');
  // Excel interprets literal _xHHHH_ as an escape; escape its leading underscore.
  // XML normalizes CR and disallows certain control characters, so encode those too.
  return text.replace(/_x[0-9a-f]{4}_|[\p{Cc}\uFFFE\uFFFF]/giu, (value) => {
    if (value.length > 1) return `_x005F_${value.slice(1)}`;
    if (value === '\n' || value === '\t') return value;
    return `_x${value.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`;
  });
}

const recordIdField: InventoryField = { key: 'id', label: ['Record ID', '记录 ID'], type: 'text' };
const assigneeNameField: InventoryField = { key: 'assigneeName', label: ['Assignee display name', '负责人显示名'], type: 'text' };

export async function writeInventoryWorkbook(
  kind: InventoryKind,
  allowedFields: readonly string[],
  records: readonly Record<string, unknown>[] = [],
): Promise<Uint8Array<ArrayBuffer>> {
  if (records.length > maxWorkbookRows) throw exportError(`A workbook can hold at most ${maxWorkbookRows} records; narrow the filters.`);
  const fields = inventory[kind].fields.filter(({ key }) => allowedFields.includes(key));
  if (allowedFields.includes(assigneeNameField.key)) fields.push(assigneeNameField);
  if (allowedFields.includes(recordIdField.key)) fields.push(recordIdField);
  if (!fields.length) throw exportError('There are no fields available for this workbook.');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(kind, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = fields.map((field) => ({
    header: field.type === 'relation' ? `${field.key}.id` : field.key,
    width: field.type === 'multiline' || field.type === 'ips' ? 38 : 23,
    style: {
      ...(field.type === 'date' ? { numFmt: 'yyyy-mm-dd' } : {}),
      ...(['text', 'url', 'multiline', 'relation', 'ips'].includes(field.type) ? { numFmt: '@' } : {}),
      ...(field.type === 'multiline' || field.type === 'ips' ? { alignment: { wrapText: true } } : {}),
    },
  }));
  sheet.getRow(1).font = { bold: true };
  let estimatedXml = 64 * 1024;
  for (const record of records) {
    sheet.addRow(fields.map((field) => {
      const value = outputCell(field, record[field.key]);
      const text = typeof value === 'string' ? encodeExcelText(value) : undefined;
      estimatedXml += text === undefined ? 80 : 120 + Buffer.byteLength(text) + 5 * (text.match(/[<>&'"]/gu)?.length ?? 0);
      if (estimatedXml > maxExpandedBytes) throw exportError('The workbook contains too much data; narrow the filters.');
      return text ?? value;
    }));
  }
  const output: unknown = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  const contents = Buffer.isBuffer(output) && output.buffer instanceof ArrayBuffer
    ? new Uint8Array(output.buffer, output.byteOffset, output.byteLength)
    : output instanceof Uint8Array ? new Uint8Array(output) : undefined;
  if (!contents) throw new TypeError('ExcelJS did not return workbook bytes.');
  if (contents.length > maxWorkbookBytes) throw exportError('The workbook exceeds 4 MiB; narrow the filters.');
  return contents;
}
