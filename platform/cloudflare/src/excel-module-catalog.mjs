function abortAfter(ms) { const c = new AbortController(); const t = setTimeout(() => c.abort(), ms); if (t && typeof t.unref === 'function') t.unref(); return c.signal; }
/* Read-only importer for the whitelisted quotation-facing product sheets in a
   private Excel workbook. The workbook is never returned to clients; VBA is
   not loaded or executed, and operational/cost/customer sheets are not parsed. */
import * as XLSX from '@e965/xlsx';
import { createHash } from 'node:crypto';
import { inflateRawSync, deflateRawSync } from 'node:zlib';

export const DEFAULT_AMC_DRIVE_FILE_ID = '1Zd1lzpiBqCLzHmOsLlibMVrLXcTLktc4';
export const DEFAULT_AMC_DRIVE_FILE_NAME = 'KTM-AMC-Sites-backend-system.xlsx';
export const DEFAULT_AMC_DRIVE_URL = 'https://docs.google.com/spreadsheets/d/1Zd1lzpiBqCLzHmOsLlibMVrLXcTLktc4/edit';

export const PRODUCT_CATALOG_MAX_BYTES = 10 * 1024 * 1024;
export const MODULE_CATALOG_MAX_BYTES = PRODUCT_CATALOG_MAX_BYTES;
export const MODULE_CATALOG_MAX_ROWS = 1000;
export const INVERTER_CATALOG_MAX_ROWS = 1000;
export const CABLE_CATALOG_MAX_ROWS = 1000;
export const PROTECTION_CATALOG_MAX_ROWS = 5000;
const MODULE_SHEET_KEY = 'MODULEDB';
const PRODUCT_SHEET_KEYS = Object.freeze({
  modules: 'MODULEDB', inverters: 'INVERTERDB', cables: 'CABLEDB', protection: 'PROTECTIONDB'
});
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const DRIVE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_API_ORIGIN = 'https://www.googleapis.com';
const tokenCache = new Map();

function catalogError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}
function bytesOf(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw catalogError('EXCEL_WORKBOOK_INVALID');
}
function normalizeKey(value) {
  return String(value == null ? '' : value).trim().toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
}
function textCell(value) {
  if (value == null) return '';
  if (value instanceof Date) return value.toISOString();
  return String(value).trim();
}
function numberCell(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  const normalized = String(value).trim().replace(/,/g, '');
  if (!normalized) return '';
  const match = normalized.match(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i);
  if (!match) return '';
  const number = Number(normalized);
  return Number.isFinite(number) ? number : '';
}
function displayVoltage(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  const text = String(value).trim();
  if (!text || /^(?:n\/a|na|not specified|not available|-)$/i.test(text)) return '';
  return numberCell(text) === '' ? text.slice(0, 80) : numberCell(text);
}
function headerMap(row) {
  const map = new Map();
  row.forEach((value, index) => {
    const key = normalizeKey(value);
    if (key && !map.has(key)) map.set(key, index);
  });
  return map;
}
function column(map, name, aliases = []) {
  for (const candidate of [name, ...aliases]) {
    const index = map.get(normalizeKey(candidate));
    if (index !== undefined) return index;
  }
  return -1;
}
function stableSlug(value) {
  return String(value || '').normalize('NFKD').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 72) || 'item';
}
function cleanRecord(raw, rowNumber) {
  const make = textCell(raw.make), productName = textCell(raw.model);
  const wp = numberCell(raw.wp);
  if (!make || !productName || !(wp > 0)) return null;
  const revision = textCell(raw.revision).slice(0, 120);
  const baseModel = productName + ' · ' + wp + ' W bin';
  const model = baseModel + (revision ? ' · ' + revision : ' · Excel row ' + rowNumber);
  return {
    id: 'excel-' + stableSlug(make) + '-' + stableSlug(model) + '-' + rowNumber,
    make: make.slice(0, 100),
    model: model.slice(0, 220),
    modelLabel: model.slice(0, 220),
    productName: productName.slice(0, 140),
    series: textCell(raw.series).slice(0, 100),
    tech: textCell(raw.cellType).slice(0, 100),
    cellType: textCell(raw.cellType).slice(0, 100),
    moduleType: textCell(raw.moduleType).slice(0, 100),
    bifaciality: '',
    wp,
    efficiency: numberCell(raw.efficiency),
    lengthMm: numberCell(raw.lengthMm),
    widthMm: numberCell(raw.widthMm),
    thicknessMm: '',
    weightKg: numberCell(raw.weightKg),
    voc: numberCell(raw.voc),
    vmp: numberCell(raw.vmp),
    isc: numberCell(raw.isc),
    imp: numberCell(raw.imp),
    vocBetaPct: numberCell(raw.vocBetaPct),
    vmpBetaPct: '',
    iscAlphaPct: '',
    pmaxBetaPct: numberCell(raw.pmaxBetaPct),
    maxSystemVoltageV: displayVoltage(raw.maxSystemVoltageV),
    maxSeriesFuseA: numberCell(raw.maxSeriesFuseA),
    operatingTemperature: textCell(raw.operatingTemperature).slice(0, 80),
    warrantyYears: numberCell(raw.warrantyYears),
    source: 'excel',
    sourceRow: rowNumber,
    sourceTitle: 'Connected Excel workbook · MODULE_DB',
    sourceRevision: revision,
    sourceUrl: '',
    verified: false
  };
}

import { normalizeCatalogueFileId } from './catalogue.mjs';

const FAST_UTF8 = new TextDecoder('utf-8');

function fastAsciiOrUtf8(u8, start, end) {
  for (let i = start; i < end; i += 1) {
    if (u8[i] >= 128) return FAST_UTF8.decode(u8.subarray(start, end));
  }
  let s = '';
  for (let i = start; i < end; i += 1) s += String.fromCharCode(u8[i]);
  return s;
}

function fastDecodeXmlEntities(s) {
  const str = String(s);
  if (str.indexOf('&') === -1) return str;
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return '?'; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return '?'; } })
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function fastExtractT(u8, start, end) {
  let text = '';
  for (let i = start; i < end - 3; i += 1) {
    if (u8[i] === 60 && u8[i + 1] === 116) {
      const ch = u8[i + 2];
      if (ch !== 62 && ch > 32 && ch !== 47) continue;
      let gt = i + 2;
      while (gt < end && u8[gt] !== 62) gt += 1;
      if (gt >= end) break;
      if (u8[gt - 1] === 47) { i = gt; continue; }
      let close = gt + 1;
      while (close < end - 3) {
        if (u8[close] === 60 && u8[close + 1] === 47 && u8[close + 2] === 116 && u8[close + 3] === 62) break;
        close += 1;
      }
      if (close >= end - 3 && !(u8[close] === 60 && u8[close + 1] === 47 && u8[close + 2] === 116 && u8[close + 3] === 62)) break;
      text += fastAsciiOrUtf8(u8, gt + 1, close);
      i = close + 3;
    }
  }
  return fastDecodeXmlEntities(text);
}

function fastSharedStrings(u8) {
  if (!u8 || !u8.length) return () => '';
  let cap = 16384, arr = new Int32Array(cap), len = 0;
  const end = u8.length - 4;
  for (let i = 0; i < end; i += 1) {
    if (u8[i] === 60 && u8[i + 1] === 115 && u8[i + 2] === 105) {
      const ch = u8[i + 3];
      if (ch === 62 || ch <= 32 || ch === 47) {
        let j = i + 3;
        while (j < end) {
          if (u8[j] === 60 && u8[j + 1] === 47 && u8[j + 2] === 115 && u8[j + 3] === 105 && u8[j + 4] === 62) break;
          j += 1;
        }
        if (len + 2 > cap) {
          cap *= 2;
          const next = new Int32Array(cap);
          next.set(arr);
          arr = next;
        }
        arr[len] = i + 3;
        arr[len + 1] = j;
        len += 2;
        i = j + 4;
      }
    }
  }
  const total = len >> 1;
  const cache = new Array(total);
  return (idx) => {
    if (idx < 0 || idx >= total) return '';
    const hit = cache[idx];
    if (hit !== undefined) return hit;
    const val = fastExtractT(u8, arr[idx * 2], arr[idx * 2 + 1]);
    cache[idx] = val;
    return val;
  };
}

function fastParseSheetRows(u8, getShared, maxCol = 32) {
  const rows = [];
  if (!u8 || !u8.length) return { rows, startRow: 0 };
  const len = u8.length;
  let autoRow = 0;
  for (let i = 0; i < len - 5; i += 1) {
    if (u8[i] === 60 && u8[i + 1] === 114 && u8[i + 2] === 111 && u8[i + 3] === 119) {
      const ch = u8[i + 4];
      if (ch !== 62 && ch > 32 && ch !== 47) continue;
      let rowGt = i + 4, rowNum = 0;
      while (rowGt < len && u8[rowGt] !== 62) {
        if (u8[rowGt] <= 32 && u8[rowGt + 1] === 114 && u8[rowGt + 2] === 61 && u8[rowGt + 3] === 34) {
          let k = rowGt + 4;
          while (k < len && u8[k] !== 34) {
            const d = u8[k] - 48;
            if (d >= 0 && d <= 9) rowNum = rowNum * 10 + d;
            k += 1;
          }
          rowGt = k;
          continue;
        }
        rowGt += 1;
      }
      if (rowGt >= len) break;
      autoRow = rowNum > 0 ? rowNum : (autoRow + 1);
      if (u8[rowGt - 1] === 47) { i = rowGt; continue; }
      let cells = null;
      let c = rowGt + 1;
      while (c < len - 3) {
        if (u8[c] === 60) {
          if (u8[c + 1] === 47 && u8[c + 2] === 114 && u8[c + 3] === 111 && u8[c + 4] === 119 && u8[c + 5] === 62) {
            i = c + 5;
            break;
          }
          if (u8[c + 1] === 99 && (u8[c + 2] <= 32 || u8[c + 2] === 62 || u8[c + 2] === 47)) {
            let cGt = c + 2, col = 0, tCode = 0;
            while (cGt < len && u8[cGt] !== 62) {
              if (u8[cGt] <= 32) {
                if (u8[cGt + 1] === 114 && u8[cGt + 2] === 61 && u8[cGt + 3] === 34) {
                  let k = cGt + 4;
                  while (k < len) {
                    const code = u8[k];
                    if (code >= 65 && code <= 90) { col = col * 26 + (code - 64); k += 1; } else break;
                  }
                  while (k < len && u8[k] !== 34) k += 1;
                  cGt = k;
                  continue;
                }
                if (u8[cGt + 1] === 116 && u8[cGt + 2] === 61 && u8[cGt + 3] === 34) {
                  const tc = u8[cGt + 4];
                  if (tc === 115 && u8[cGt + 5] === 34) tCode = 1; // "s"
                  else if (tc === 105 && u8[cGt + 13] === 34) tCode = 2; // "inlineStr"
                  else if (tc === 115 && u8[cGt + 7] === 34) tCode = 3; // "str"
                  else if (tc === 98 && u8[cGt + 5] === 34) tCode = 4; // "b"
                  else if (tc === 101 && u8[cGt + 5] === 34) tCode = 5; // "e"
                }
              }
              cGt += 1;
            }
            if (cGt >= len) { i = len; break; }
            if (u8[cGt - 1] === 47) { c = cGt + 1; continue; }
            let cClose = cGt + 1, vStart = -1, vEnd = -1;
            while (cClose < len - 3) {
              if (u8[cClose] === 60) {
                if (u8[cClose + 1] === 47 && u8[cClose + 2] === 99 && u8[cClose + 3] === 62) break;
                if (tCode !== 2 && vStart === -1 && u8[cClose + 1] === 118 && u8[cClose + 2] === 62) {
                  vStart = cClose + 3;
                  let ve = vStart;
                  while (ve < len - 3) {
                    if (u8[ve] === 60 && u8[ve + 1] === 47 && u8[ve + 2] === 118 && u8[ve + 3] === 62) { vEnd = ve; break; }
                    ve += 1;
                  }
                  if (vEnd !== -1) { cClose = vEnd + 4; continue; }
                }
              }
              cClose += 1;
            }
            if (col > 0 && col <= maxCol && tCode !== 5) {
              let val = '';
              if (tCode === 2) val = fastExtractT(u8, cGt + 1, cClose);
              else if (vStart !== -1 && vEnd !== -1) {
                if (tCode === 1) {
                  let sIdx = 0;
                  for (let j = vStart; j < vEnd; j += 1) sIdx = sIdx * 10 + (u8[j] - 48);
                  val = getShared(sIdx);
                } else if (tCode === 3) {
                  val = fastDecodeXmlEntities(fastAsciiOrUtf8(u8, vStart, vEnd));
                } else if (tCode === 4) {
                  val = u8[vStart] === 49;
                } else {
                  const rawS = fastAsciiOrUtf8(u8, vStart, vEnd);
                  const num = Number(rawS);
                  val = rawS !== '' && Number.isFinite(num) ? num : fastDecodeXmlEntities(rawS);
                }
              }
              if (val !== '' && val !== null) {
                if (!cells) cells = [];
                while (cells.length < col) cells.push('');
                cells[col - 1] = val;
              }
            }
            c = cClose + 4;
            continue;
          }
        }
        c += 1;
      }
      if (cells) {
        while (rows.length < autoRow - 1) rows.push([]);
        rows[autoRow - 1] = cells;
      }
    }
  }
  return { rows, startRow: 0 };
}

function readZipProductSheets(bytes, wantedKeys) {
  if (bytes.byteLength < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const minOff = Math.max(0, bytes.byteLength - 22 - 65536);
  for (let i = bytes.byteLength - 22; i >= minOff; i -= 1) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) throw catalogError('EXCEL_WORKBOOK_INVALID');
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const entries = new Map();
  for (let n = 0; n < count; n += 1) {
    if (off + 46 > bytes.byteLength || dv.getUint32(off, true) !== 0x02014b50) throw catalogError('EXCEL_WORKBOOK_INVALID');
    const method = dv.getUint16(off + 10, true);
    const compressedSize = dv.getUint32(off + 20, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const localOffset = dv.getUint32(off + 42, true);
    const name = fastAsciiOrUtf8(bytes, off + 46, off + 46 + nameLen);
    entries.set(name, { method, compressedSize, localOffset });
    off += 46 + nameLen + extraLen + commentLen;
  }
  const inflateEntry = (name) => {
    const e = entries.get(name);
    if (!e) return null;
    if (e.localOffset + 30 > bytes.byteLength || dv.getUint32(e.localOffset, true) !== 0x04034b50) {
      throw catalogError('EXCEL_WORKBOOK_INVALID');
    }
    const lNameLen = dv.getUint16(e.localOffset + 26, true);
    const lExtraLen = dv.getUint16(e.localOffset + 28, true);
    const dataStart = e.localOffset + 30 + lNameLen + lExtraLen;
    const raw = bytes.subarray(dataStart, dataStart + e.compressedSize);
    if (e.method === 0) return raw;
    if (e.method === 8) return inflateRawSync(raw);
    throw catalogError('EXCEL_WORKBOOK_INVALID');
  };
  const wbBytes = inflateEntry('xl/workbook.xml');
  const relBytes = inflateEntry('xl/_rels/workbook.xml.rels');
  if (!wbBytes || !relBytes) throw catalogError('EXCEL_WORKBOOK_INVALID');
  const wbXml = FAST_UTF8.decode(wbBytes);
  const relXml = FAST_UTF8.decode(relBytes);
  const relTargets = new Map();
  const attrRe = /([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/g;
  const parseAttrs = (s) => {
    const out = {};
    attrRe.lastIndex = 0;
    let m;
    while ((m = attrRe.exec(s))) out[m[1]] = fastDecodeXmlEntities(m[2]);
    return out;
  };
  let m;
  const relRe = /<Relationship\b([^>]*?)\/?>/g;
  while ((m = relRe.exec(relXml))) {
    const a = parseAttrs(m[1]);
    if (a.Id && a.Target) relTargets.set(a.Id, a.Target);
  }
  const sheetList = [];
  const sheetRe = /<sheet\b([^>]*?)\/?>/g;
  while ((m = sheetRe.exec(wbXml))) {
    const a = parseAttrs(m[1]);
    if (!a.name || !a['r:id']) continue;
    let target = relTargets.get(a['r:id']) || '';
    target = target.replace(/^\//, '');
    if (target && !target.startsWith('xl/')) target = 'xl/' + target;
    sheetList.push({ name: a.name, key: sheetKey(a.name), path: target });
  }
  const wantedSet = new Set(wantedKeys);
  const matched = new Map();
  for (const want of wantedSet) {
    const found = sheetList.find(s => s.key === want);
    if (found) matched.set(want, found);
  }
  let getShared = null;
  const loadSheetRows = (wantKey, invalidCode, maxCol = 32) => {
    const meta = matched.get(wantKey);
    if (!meta || !meta.path || !entries.has(meta.path)) throw catalogError(invalidCode);
    try {
      if (!getShared) getShared = fastSharedStrings(inflateEntry('xl/sharedStrings.xml'));
      const parsed = fastParseSheetRows(inflateEntry(meta.path), getShared, maxCol);
      return { sheetName: meta.name, rows: parsed.rows, startRow: parsed.startRow };
    } catch (_) {
      throw catalogError(invalidCode);
    }
  };
  return { sheetNames: sheetList.map(s => s.name), matched, loadSheetRows };
}

function parseModuleRowsData(sheetName, rows, startRow) {
  const headerIndex = rows.findIndex(row => {
    const headers = headerMap(row || []);
    return column(headers, 'MODULE MAKE') >= 0 && column(headers, 'MODEL') >= 0 &&
      column(headers, 'WATT (Wp)', ['WATT Wp', 'WATT']) >= 0;
  });
  if (headerIndex < 0) throw catalogError('EXCEL_MODULE_HEADERS_INVALID');

  const headers = headerMap(rows[headerIndex] || []);
  const fields = {
    make: column(headers, 'MODULE MAKE'), series: column(headers, 'SERIES'),
    model: column(headers, 'MODEL'), cellType: column(headers, 'CELL TYPE'),
    moduleType: column(headers, 'MODULE TYPE'), wp: column(headers, 'WATT (Wp)', ['WATT Wp', 'WATT']),
    voc: column(headers, 'Voc (V)', ['VOC V']), vmp: column(headers, 'Vmp (V)', ['VMP V']),
    isc: column(headers, 'Isc (A)', ['ISC A']), imp: column(headers, 'Imp (A)', ['IMP A']),
    efficiency: column(headers, 'EFFICIENCY (%)', ['EFFICIENCY']),
    lengthMm: column(headers, 'LENGTH (mm)', ['LENGTH MM']),
    widthMm: column(headers, 'WIDTH (mm)', ['WIDTH MM']),
    maxSystemVoltageV: column(headers, 'MAX SYSTEM VOLTAGE (V)', ['MAX SYSTEM VOLTAGE V']),
    vocBetaPct: column(headers, 'TEMP COEFF VOC (%/°C)', ['TEMP COEFF VOC']),
    pmaxBetaPct: column(headers, 'TEMP COEFF PMAX (%/°C)', ['TEMP COEFF PMAX']),
    maxSeriesFuseA: column(headers, 'MAX SERIES FUSE (A)', ['MAX SERIES FUSE A']),
    operatingTemperature: column(headers, 'OPERATING TEMP (°C)+', ['OPERATING TEMP']),
    weightKg: column(headers, 'WEIGHT (kg)', ['WEIGHT KG']),
    warrantyYears: column(headers, 'WARRANTY (Years)', ['WARRANTY YEARS']),
    revision: column(headers, 'DATASHEET REVISION')
  };
  for (const required of ['make', 'model', 'wp']) {
    if (fields[required] < 0) throw catalogError('EXCEL_MODULE_HEADERS_INVALID');
  }
  const records = [];
  let rejectedRows = 0;
  for (let i = headerIndex + 1; i < rows.length; i += 1) {
    const row = rows[i] || [];
    const at = key => fields[key] >= 0 && row[fields[key]] !== undefined ? row[fields[key]] : '';
    const record = cleanRecord({
      make: at('make'), series: at('series'), model: at('model'),
      cellType: at('cellType'), moduleType: at('moduleType'), wp: at('wp'),
      voc: at('voc'), vmp: at('vmp'), isc: at('isc'), imp: at('imp'),
      efficiency: at('efficiency'), lengthMm: at('lengthMm'), widthMm: at('widthMm'),
      maxSystemVoltageV: at('maxSystemVoltageV'), vocBetaPct: at('vocBetaPct'),
      pmaxBetaPct: at('pmaxBetaPct'), maxSeriesFuseA: at('maxSeriesFuseA'),
      operatingTemperature: at('operatingTemperature'), weightKg: at('weightKg'),
      warrantyYears: at('warrantyYears'), revision: at('revision')
    }, startRow + i + 1);
    if (record) records.push(record);
    else if (textCell(at('make')) || textCell(at('model')) || textCell(at('wp'))) rejectedRows += 1;
    if (records.length > MODULE_CATALOG_MAX_ROWS) throw catalogError('EXCEL_MODULE_ROW_LIMIT');
  }
  if (!records.length) throw catalogError('EXCEL_MODULE_CATALOG_EMPTY');

  const counts = new Map();
  records.forEach(record => {
    const key = [record.make, record.productName, record.wp, record.sourceRevision].join('\u0000').toLowerCase();
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  records.forEach(record => {
    const key = [record.make, record.productName, record.wp, record.sourceRevision].join('\u0000').toLowerCase();
    if (counts.get(key) > 1) {
      record.model = (record.model + ' · Excel row ' + record.sourceRow).slice(0, 220);
      record.modelLabel = record.model;
      record.id += '-duplicate';
    }
  });
  return {
    sheet: sheetName,
    modules: records,
    rowCount: records.length,
    rejectedRows,
    sourceFileName: 'Solar_EPC_Software_FINAL_v0.2.xlsm'
  };
}

/** Parse only the whitelisted MODULE_DB worksheet. Product/bin revisions and
 * conflicting duplicate rows remain separately selectable; no row wins by
 * accident. The workbook's other operational sheets are never exported. */
export function parseModuleCatalogWorkbook(input) {
  const bytes = bytesOf(input);
  if (!bytes.byteLength || bytes.byteLength > MODULE_CATALOG_MAX_BYTES) {
    throw catalogError('EXCEL_WORKBOOK_SIZE_INVALID');
  }
  const fastZip = readZipProductSheets(bytes, [MODULE_SHEET_KEY]);
  if (fastZip) {
    if (!fastZip.matched.has(MODULE_SHEET_KEY)) throw catalogError('EXCEL_MODULE_SHEET_MISSING');
    const loaded = fastZip.loadSheetRows(MODULE_SHEET_KEY, 'EXCEL_MODULE_SHEET_INVALID', 28);
    return parseModuleRowsData(loaded.sheetName, loaded.rows, loaded.startRow);
  }
  let index;
  try {
    index = XLSX.read(bytes, {
      type: 'array', bookSheets: true, bookProps: false, bookVBA: false
    });
  } catch (_) {
    throw catalogError('EXCEL_WORKBOOK_INVALID');
  }
  const sheetName = (index.SheetNames || []).find(name =>
    normalizeKey(name).replace(/\s/g, '') === MODULE_SHEET_KEY
  );
  if (!sheetName) throw catalogError('EXCEL_MODULE_SHEET_MISSING');

  let workbook, sheet;
  try {
    workbook = XLSX.read(bytes, {
      type: 'array', sheets: [sheetName], bookVBA: false,
      cellFormula: false, cellHTML: false, cellStyles: false
    });
    sheet = workbook.Sheets && workbook.Sheets[sheetName];
  } catch (_) {
    throw catalogError('EXCEL_MODULE_SHEET_INVALID');
  }
  if (!sheet) throw catalogError('EXCEL_MODULE_SHEET_INVALID');

  let rows;
  try { rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' }); }
  catch (_) { throw catalogError('EXCEL_MODULE_SHEET_INVALID'); }
  const startRow = XLSX.utils.decode_range(sheet['!ref'] || 'A1').s.r;
  return parseModuleRowsData(sheetName, rows, startRow);
}

function sheetKey(name) { return normalizeKey(name).replace(/[^A-Z0-9]/g, ''); }
function parseProductRowsData(sheetName, rows, startRow, kind, requiredHeaders, maxRows, cleanRecordForRow) {
  const tag = ({ inverters: 'INVERTER', cables: 'CABLE', protection: 'PROTECTION' })[kind] || kind.toUpperCase();
  const headerIndex = rows.findIndex(row => {
    const headers = headerMap(row || []);
    return requiredHeaders.every(header => header.optional || column(headers, header.name, header.aliases || []) >= 0);
  });
  if (headerIndex < 0) throw catalogError('EXCEL_' + tag + '_HEADERS_INVALID');
  const headers = headerMap(rows[headerIndex] || []);
  const fields = Object.fromEntries(requiredHeaders.map(header => [
    header.key, column(headers, header.name, header.aliases || [])
  ]));
  const records = [];
  let rejectedRows = 0;
  for (let i = headerIndex + 1; i < rows.length; i += 1) {
    const row = rows[i] || [];
    if (!row.some(value => textCell(value))) continue;
    const raw = Object.fromEntries(Object.entries(fields).map(([field, index]) => [
      field, index >= 0 && row[index] !== undefined ? row[index] : ''
    ]));
    if (kind === 'cables' && normalizeKey(raw.make) === 'PARAMETER' &&
        normalizeKey(raw.category) === 'VALUE' && normalizeKey(raw.sizeMm2) === 'FACTOR') break;
    const record = cleanRecordForRow(raw, startRow + i + 1);
    if (record) records.push(record);
    else {
      const requiredValues = requiredHeaders.filter(header => !header.optional)
        .map(header => textCell(raw[header.key])).filter(Boolean);
      const isRepeatedHeader = requiredValues.some(value => /^(?:MAKE|MODEL|CATEGORY)$/i.test(value));
      if (requiredValues.length >= 2 && !isRepeatedHeader) rejectedRows += 1;
    }
    if (records.length > maxRows) throw catalogError('EXCEL_' + tag + '_ROW_LIMIT');
  }
  if (!records.length) throw catalogError('EXCEL_' + tag + '_CATALOG_EMPTY');
  return { sheet: sheetName, records, rejectedRows };
}
function productSheetRows(workbook, kind, requiredHeaders, maxRows, cleanRecordForRow) {
  const key = PRODUCT_SHEET_KEYS[kind];
  const sheetName = (workbook.SheetNames || []).find(name => sheetKey(name) === key);
  const tag = ({ inverters: 'INVERTER', cables: 'CABLE', protection: 'PROTECTION' })[kind] || kind.toUpperCase();
  if (!sheetName) throw catalogError('EXCEL_' + tag + '_SHEET_MISSING');
  const sheet = workbook.Sheets && workbook.Sheets[sheetName];
  if (!sheet) throw catalogError('EXCEL_' + tag + '_SHEET_INVALID');
  let rows;
  try { rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' }); }
  catch (_) { throw catalogError('EXCEL_' + tag + '_SHEET_INVALID'); }
  const startRow = XLSX.utils.decode_range(sheet['!ref'] || 'A1').s.r;
  return parseProductRowsData(sheetName, rows, startRow, kind, requiredHeaders, maxRows, cleanRecordForRow);
}
function makeProductId(kind, make, model, rowNumber) {
  return 'excel-' + kind + '-' + stableSlug(make) + '-' + stableSlug(model) + '-' + rowNumber;
}
function cleanInverter(raw, rowNumber) {
  const make = textCell(raw.make), model = textCell(raw.model);
  const acKw = numberCell(raw.acKw);
  if (!make || !model || !(acKw > 0) || make.toUpperCase() === 'MAKE' || model.toUpperCase() === 'MODEL') return null;
  return {
    id: makeProductId('inverter', make, model, rowNumber), make: make.slice(0, 100), model: model.slice(0, 140),
    modelLabel: model.slice(0, 140), type: textCell(raw.type).slice(0, 60),
    hybrid: textCell(raw.hybrid).slice(0, 30), acKw, phase: displayVoltage(raw.phase),
    mpptCount: numberCell(raw.mpptCount), inputsPerMppt: displayVoltage(raw.inputsPerMppt),
    totalDcInputs: numberCell(raw.totalDcInputs), maxDcPowerKwp: numberCell(raw.maxDcPowerKwp),
    maxDcVoltageV: numberCell(raw.maxDcVoltageV), startVoltageV: numberCell(raw.startVoltageV),
    mpptMinV: numberCell(raw.mpptMinV), mpptMaxV: numberCell(raw.mpptMaxV),
    nominalMpptV: numberCell(raw.nominalMpptV),
    maxInputCurrentPerMpptA: displayVoltage(raw.maxInputCurrentPerMpptA),
    maxIscPerMpptA: displayVoltage(raw.maxIscPerMpptA), acOutputCurrentA: displayVoltage(raw.acOutputCurrentA),
    maxEfficiencyPct: numberCell(raw.maxEfficiencyPct), ipRating: textCell(raw.ipRating).slice(0, 40),
    cooling: textCell(raw.cooling).slice(0, 80), communication: textCell(raw.communication).slice(0, 120),
    weightKg: numberCell(raw.weightKg), source: 'excel', sourceRow: rowNumber,
    sourceTitle: 'Connected Excel workbook · INVERTER_DB', sourceRevision: '', sourceUrl: '', verified: false
  };
}
function cleanCable(raw, rowNumber) {
  const make = textCell(raw.make), category = textCell(raw.category);
  const sizeMm2 = displayVoltage(raw.sizeMm2), material = textCell(raw.material);
  if (!make || !category || !sizeMm2 || !material || make.toUpperCase() === 'MAKE') return null;
  const model = [category, sizeMm2 + ' sq.mm', material, textCell(raw.cores)].filter(Boolean).join(' · ');
  return {
    id: makeProductId('cable', make, model, rowNumber), make: make.slice(0, 100), category: category.slice(0, 80),
    sizeMm2, material: material.slice(0, 40), ampacityA: displayVoltage(raw.ampacityA),
    dcResistanceOhmKm: numberCell(raw.dcResistanceOhmKm), voltageRating: textCell(raw.voltageRating).slice(0, 60),
    cores: textCell(raw.cores).slice(0, 40), insulation: textCell(raw.insulation).slice(0, 60),
    armoured: textCell(raw.armoured).slice(0, 30), standard: textCell(raw.standard).slice(0, 80),
    model, modelLabel: make + ' · ' + model, source: 'excel', sourceRow: rowNumber,
    sourceTitle: 'Connected Excel workbook · CABLE_DB', sourceRevision: '', sourceUrl: '', verified: false
  };
}
function cleanProtection(raw, rowNumber) {
  const category = textCell(raw.category), make = textCell(raw.make), model = textCell(raw.model);
  if (!category || !make || !model || category.toUpperCase() === 'CATEGORY' || make.toUpperCase() === 'MAKE' || model.toUpperCase() === 'MODEL') return null;
  const catalogNumber = textCell(raw.catalogNumber);
  const identity = [category, make, model, catalogNumber].filter(Boolean).join(' · ');
  return {
    id: makeProductId('protection', make, identity, rowNumber), category: category.slice(0, 80),
    make: make.slice(0, 100), series: textCell(raw.series).slice(0, 80), model: model.slice(0, 120),
    catalogNumber: catalogNumber.slice(0, 100), ratedCurrentA: displayVoltage(raw.ratedCurrentA),
    ratedVoltageV: displayVoltage(raw.ratedVoltageV), poles: textCell(raw.poles).slice(0, 30),
    breakingCapacityKa: displayVoltage(raw.breakingCapacityKa), tripType: textCell(raw.tripType).slice(0, 40),
    standard: textCell(raw.standard).slice(0, 100),
    source: 'excel', sourceRow: rowNumber,
    sourceTitle: 'Connected Excel workbook · PROTECTION_DB', sourceRevision: '', sourceUrl: '', verified: false
  };
}

const INVERTER_HEADERS = [
  { key: 'make', name: 'MAKE' }, { key: 'model', name: 'MODEL' }, { key: 'type', name: 'TYPE', optional: true },
  { key: 'hybrid', name: 'HYBRID', optional: true }, { key: 'acKw', name: 'AC POWER (kW)', aliases: ['AC POWER KW'] },
  { key: 'phase', name: 'PHASE', optional: true }, { key: 'mpptCount', name: 'MPPT', optional: true },
  { key: 'inputsPerMppt', name: 'INPUTS / MPPT', optional: true }, { key: 'totalDcInputs', name: 'TOTAL DC INPUTS', optional: true },
  { key: 'maxDcPowerKwp', name: 'MAX DC POWER (kWp)', optional: true },
  { key: 'maxDcVoltageV', name: 'MAX DC VOLTAGE (V)', optional: true }, { key: 'startVoltageV', name: 'START VOLTAGE (V)', optional: true },
  { key: 'mpptMinV', name: 'MPPT MIN (V)', optional: true }, { key: 'mpptMaxV', name: 'MPPT MAX (V)', optional: true },
  { key: 'nominalMpptV', name: 'NOMINAL MPPT (V)', optional: true },
  { key: 'maxInputCurrentPerMpptA', name: 'MAX INPUT CURRENT / MPPT (A)', optional: true },
  { key: 'maxIscPerMpptA', name: 'MAX ISC / MPPT (A)', optional: true },
  { key: 'acOutputCurrentA', name: 'AC OUTPUT CURRENT (A)', optional: true },
  { key: 'maxEfficiencyPct', name: 'MAX EFFICIENCY (%)', optional: true }, { key: 'ipRating', name: 'IP RATING', optional: true },
  { key: 'cooling', name: 'COOLING', optional: true }, { key: 'communication', name: 'COMMUNICATION', optional: true },
  { key: 'weightKg', name: 'WEIGHT (kg)', aliases: ['WEIGHT KG'], optional: true }
];
const CABLE_HEADERS = [
  { key: 'make', name: 'MAKE' }, { key: 'category', name: 'CATEGORY' },
  { key: 'sizeMm2', name: 'CABLE SIZE (sq.mm)', aliases: ['CABLE SIZE SQ MM'] },
  { key: 'material', name: 'MATERIAL' }, { key: 'ampacityA', name: 'AMPACITY (A)', optional: true },
  { key: 'dcResistanceOhmKm', name: 'DC RESISTANCE @20°C (Ω/km)', optional: true },
  { key: 'voltageRating', name: 'VOLTAGE RATING', optional: true }, { key: 'cores', name: 'CORE', optional: true },
  { key: 'insulation', name: 'INSULATION', optional: true }, { key: 'armoured', name: 'ARMOURED', optional: true },
  { key: 'standard', name: 'STANDARD', optional: true }
];
const PROTECTION_HEADERS = [
  { key: 'category', name: 'CATEGORY' }, { key: 'make', name: 'MAKE' },
  { key: 'series', name: 'SERIES', optional: true }, { key: 'model', name: 'MODEL' },
  { key: 'catalogNumber', name: 'CATALOG NO.', optional: true },
  { key: 'ratedCurrentA', name: 'RATED CURRENT (A)', optional: true }, { key: 'ratedVoltageV', name: 'RATED VOLTAGE (V)', optional: true },
  { key: 'poles', name: 'POLES', optional: true }, { key: 'breakingCapacityKa', name: 'BREAKING CAPACITY (kA)', optional: true },
  { key: 'tripType', name: 'TRIP TYPE', optional: true }, { key: 'uiV', name: 'UI (V)', optional: true }, { key: 'ueV', name: 'UE (V)', optional: true },
  { key: 'uimpKv', name: 'UIMP (kV)', optional: true }, { key: 'frequencyHz', name: 'FREQUENCY (Hz)', optional: true },
  { key: 'standard', name: 'STANDARD', optional: true }, { key: 'mounting', name: 'MOUNTING', optional: true },
  { key: 'ipRating', name: 'IP RATING', optional: true }, { key: 'weightKg', name: 'WEIGHT (kg)', optional: true }
  // COUNTRY OF ORIGIN and REMARKS are intentionally excluded.
];

/** Parse the quotation-facing product tabs only. Customer/site, costing,
 * macros, formulas, rules and report sheets are deliberately never returned. */
export function parseProductCatalogWorkbook(input) {
  const bytes = bytesOf(input);
  if (!bytes.byteLength || bytes.byteLength > PRODUCT_CATALOG_MAX_BYTES) {
    throw catalogError('EXCEL_WORKBOOK_SIZE_INVALID');
  }
  const fastZip = readZipProductSheets(bytes, Object.values(PRODUCT_SHEET_KEYS));
  let moduleData, inverter, cables, protection;
  if (fastZip) {
    for (const [kind, key] of Object.entries(PRODUCT_SHEET_KEYS)) {
      if (!fastZip.matched.has(key)) {
        const tag = ({ modules: 'MODULE', inverters: 'INVERTER', cables: 'CABLE', protection: 'PROTECTION' })[kind] || 'PRODUCT';
        throw catalogError('EXCEL_' + tag + '_SHEET_MISSING');
      }
    }
    const modLoaded = fastZip.loadSheetRows(PRODUCT_SHEET_KEYS.modules, 'EXCEL_MODULE_SHEET_INVALID', 28);
    moduleData = parseModuleRowsData(modLoaded.sheetName, modLoaded.rows, modLoaded.startRow);
    const invLoaded = fastZip.loadSheetRows(PRODUCT_SHEET_KEYS.inverters, 'EXCEL_INVERTER_SHEET_INVALID', 28);
    inverter = parseProductRowsData(invLoaded.sheetName, invLoaded.rows, invLoaded.startRow, 'inverters', INVERTER_HEADERS, INVERTER_CATALOG_MAX_ROWS, cleanInverter);
    const cabLoaded = fastZip.loadSheetRows(PRODUCT_SHEET_KEYS.cables, 'EXCEL_CABLE_SHEET_INVALID', 16);
    cables = parseProductRowsData(cabLoaded.sheetName, cabLoaded.rows, cabLoaded.startRow, 'cables', CABLE_HEADERS, CABLE_CATALOG_MAX_ROWS, cleanCable);
    const protLoaded = fastZip.loadSheetRows(PRODUCT_SHEET_KEYS.protection, 'EXCEL_PROTECTION_SHEET_INVALID', 24);
    protection = parseProductRowsData(protLoaded.sheetName, protLoaded.rows, protLoaded.startRow, 'protection', PROTECTION_HEADERS, PROTECTION_CATALOG_MAX_ROWS, cleanProtection);
  } else {
    moduleData = parseModuleCatalogWorkbook(bytes);
    let sheetIndex;
    try { sheetIndex = XLSX.read(bytes, { type: 'array', bookSheets: true, bookVBA: false }); }
    catch (_) { throw catalogError('EXCEL_WORKBOOK_INVALID'); }
    const selectedNames = Object.values(PRODUCT_SHEET_KEYS).map(key =>
      (sheetIndex.SheetNames || []).find(name => sheetKey(name) === key)
    );
    if (selectedNames.some(name => !name)) {
      const missingKey = Object.entries(PRODUCT_SHEET_KEYS).find(([_, key]) =>
        !sheetIndex.SheetNames.some(name => sheetKey(name) === key)
      )?.[1] || 'PRODUCT';
      const kind = Object.keys(PRODUCT_SHEET_KEYS).find(name => PRODUCT_SHEET_KEYS[name] === missingKey) || 'product';
      const tag = ({ modules: 'MODULE', inverters: 'INVERTER', cables: 'CABLE', protection: 'PROTECTION' })[kind] || 'PRODUCT';
      throw catalogError('EXCEL_' + tag + '_SHEET_MISSING');
    }
    let workbook;
    try {
      workbook = XLSX.read(bytes, {
        type: 'array', sheets: selectedNames, bookVBA: false,
        cellFormula: false, cellHTML: false, cellStyles: false
      });
    } catch (_) { throw catalogError('EXCEL_PRODUCT_SHEET_INVALID'); }
    inverter = productSheetRows(workbook, 'inverters', INVERTER_HEADERS, INVERTER_CATALOG_MAX_ROWS, cleanInverter);
    cables = productSheetRows(workbook, 'cables', CABLE_HEADERS, CABLE_CATALOG_MAX_ROWS, cleanCable);
    protection = productSheetRows(workbook, 'protection', PROTECTION_HEADERS, PROTECTION_CATALOG_MAX_ROWS, cleanProtection);
  }

  const rowCounts = {
    modules: moduleData.modules.length, inverters: inverter.records.length,
    cables: cables.records.length, protection: protection.records.length
  };
  return {
    sourceFileName: moduleData.sourceFileName,
    sheet: moduleData.sheet,
    modules: moduleData.modules,
    inverters: inverter.records,
    cables: cables.records,
    protection: protection.records,
    rowCount: moduleData.modules.length,
    rowCounts,
    rejectedRows: moduleData.rejectedRows + inverter.rejectedRows + cables.rejectedRows + protection.rejectedRows,
    rejectedRowsBySheet: {
      modules: moduleData.rejectedRows, inverters: inverter.rejectedRows,
      cables: cables.rejectedRows, protection: protection.rejectedRows
    },
    sheets: {
      modules: moduleData.sheet, inverters: inverter.sheet, cables: cables.sheet, protection: protection.sheet
    }
  };
}

function base64url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
function base64urlText(value) { return base64url(new TextEncoder().encode(value)); }
function decodePem(pem) {
  const body = String(pem || '').replace(/\\n/g, '\n').replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----/g, '').replace(/\s/g, '');
  if (!body || body.length > 12000) throw catalogError('EXCEL_DRIVE_CONFIG_INVALID');
  try {
    const binary = atob(body);
    return Uint8Array.from(binary, character => character.charCodeAt(0));
  } catch (_) { throw catalogError('EXCEL_DRIVE_CONFIG_INVALID'); }
}
async function serviceAccountToken(serviceAccount, fetchImpl, scope = DRIVE_SCOPE) {
  const email = String(serviceAccount.client_email || '').trim();
  const privateKeyPem = String(serviceAccount.private_key || '');
  if (!/^[^\s@]+@[^\s@]+\.iam\.gserviceaccount\.com$/.test(email) || !privateKeyPem) {
    throw catalogError('EXCEL_DRIVE_CONFIG_INVALID');
  }
  const cacheKey = email + '::' + scope;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60000) return cached.accessToken;

  const now = Math.floor(Date.now() / 1000);
  const header = base64urlText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64urlText(JSON.stringify({
    iss: email,
    scope,
    aud: DRIVE_TOKEN_URL,
    iat: now,
    exp: now + 3600
  }));
  const unsigned = header + '.' + claims;
  let key;
  try {
    key = await crypto.subtle.importKey('pkcs8', decodePem(privateKeyPem),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  } catch (_) { throw catalogError('EXCEL_DRIVE_CONFIG_INVALID'); }
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  const assertion = unsigned + '.' + base64url(signature);
  let response;
  try {
    response = await fetchImpl(DRIVE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion
      }),
      signal: abortAfter(10000),
      redirect: 'manual'
    });
  } catch (_) { throw catalogError('EXCEL_DRIVE_UNAVAILABLE'); }
  if (!response.ok) throw catalogError('EXCEL_DRIVE_AUTH_FAILED');
  let payload;
  try { payload = await response.json(); } catch (_) { throw catalogError('EXCEL_DRIVE_AUTH_FAILED'); }
  if (typeof payload.access_token !== 'string' || !payload.access_token || payload.access_token.length > 8192) {
    throw catalogError('EXCEL_DRIVE_AUTH_FAILED');
  }
  const expiresAt = Date.now() + Math.max(60, Number(payload.expires_in) || 3600) * 1000;
  tokenCache.set(cacheKey, { accessToken: payload.access_token, expiresAt });
  return payload.access_token;
}
async function boundedArrayBuffer(response, maxBytes) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw catalogError('EXCEL_WORKBOOK_SIZE_INVALID');
  const buffer = await response.arrayBuffer();
  if (!buffer.byteLength || buffer.byteLength > maxBytes) throw catalogError('EXCEL_WORKBOOK_SIZE_INVALID');
  return new Uint8Array(buffer);
}

/** Fetch one configured, read-only Drive file. The service account should be
 * granted Viewer access to this file only; no Drive file is made public. */
export async function syncModuleCatalogFromDrive(env, options = {}) {
  let serviceAccount;
  const rawFileId = String(env.GOOGLE_DRIVE_PRODUCT_CATALOG_FILE_ID || env.GOOGLE_DRIVE_MODULE_CATALOG_FILE_ID || env.GOOGLE_DRIVE_CATALOGUE_FILE_ID || '').trim();
  const fileId = normalizeCatalogueFileId(rawFileId);
  try { serviceAccount = JSON.parse(String(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || '')); }
  catch (_) { throw catalogError('EXCEL_DRIVE_CONFIG_INVALID'); }
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) throw catalogError('EXCEL_DRIVE_CONFIG_INVALID');
  const fetchImpl = options.fetch || fetch;
  const accessToken = await serviceAccountToken(serviceAccount, fetchImpl);
  const headers = { Authorization: 'Bearer ' + accessToken };
  const metaUrl = new URL('/drive/v3/files/' + encodeURIComponent(fileId), GOOGLE_API_ORIGIN);
  metaUrl.searchParams.set('supportsAllDrives', 'true');
  metaUrl.searchParams.set('fields', 'id,name,mimeType,modifiedTime,md5Checksum,size');
  let metaResponse;
  try {
    metaResponse = await fetchImpl(metaUrl.toString(), {
      headers, signal: abortAfter(10000), redirect: 'manual'
    });
  } catch (_) { throw catalogError('EXCEL_DRIVE_UNAVAILABLE'); }
  if (metaResponse.status === 404 || metaResponse.status === 403) throw catalogError('EXCEL_DRIVE_FILE_UNAVAILABLE');
  if (!metaResponse.ok) throw catalogError('EXCEL_DRIVE_UNAVAILABLE');
  let metadata;
  try { metadata = await metaResponse.json(); } catch (_) { throw catalogError('EXCEL_DRIVE_UNAVAILABLE'); }
  if (metadata.id !== fileId || !/\.xlsm$/i.test(String(metadata.name || '')) ||
      Number(metadata.size) > MODULE_CATALOG_MAX_BYTES) throw catalogError('EXCEL_DRIVE_FILE_INVALID');
  const sameRevision = options.previous && options.previous.fileId === fileId &&
    options.previous.fileModifiedAt === metadata.modifiedTime &&
    options.previous.fileChecksum === metadata.md5Checksum;
  const checkedAt = new Date().toISOString();
  if (sameRevision) return {
    unchanged: true, checkedAt, fileId, fileName: metadata.name,
    fileModifiedAt: metadata.modifiedTime || '', fileChecksum: metadata.md5Checksum || ''
  };

  const fileUrl = new URL('/drive/v3/files/' + encodeURIComponent(fileId), GOOGLE_API_ORIGIN);
  fileUrl.searchParams.set('alt', 'media');
  fileUrl.searchParams.set('supportsAllDrives', 'true');
  let fileResponse;
  try {
    fileResponse = await fetchImpl(fileUrl.toString(), {
      headers, signal: abortAfter(20000), redirect: 'manual'
    });
  } catch (_) { throw catalogError('EXCEL_DRIVE_UNAVAILABLE'); }
  if (fileResponse.status === 404 || fileResponse.status === 403) throw catalogError('EXCEL_DRIVE_FILE_UNAVAILABLE');
  if (!fileResponse.ok) throw catalogError('EXCEL_DRIVE_UNAVAILABLE');
  const bytes = await boundedArrayBuffer(fileResponse, MODULE_CATALOG_MAX_BYTES);
  const parsed = parseProductCatalogWorkbook(bytes);
  const checkedChecksum = createHash('sha256').update(bytes).digest('hex');
  return {
    unchanged: false,
    fileId,
    fileName: metadata.name,
    fileModifiedAt: metadata.modifiedTime || '',
    fileChecksum: metadata.md5Checksum || checkedChecksum,
    checkedAt,
    syncedAt: checkedAt,
    ...parsed
  };
}

/* ============================================================================
   KTM AMC & Maintenance — Separate Two-Way Excel / Google Sheet Sync Engine
   ============================================================================ */
export const AMC_SYNC_MAX_BYTES = 10 * 1024 * 1024;
const DRIVE_RW_SCOPE = "https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/spreadsheets";
const SHEETS_API_ORIGIN = "https://sheets.googleapis.com";

export const KTM_SEED_SITES = Object.freeze([
  {"id":"s001","name":"Agarwal Technoplast & Packaging","customer":"","phone":"","location":"Chakan","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 1","code":"S-001"},
  {"id":"s002","name":"Amstead Clothing - 54KWp","customer":"","phone":"","location":"Kondhwa","kw":"54","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 2","code":"S-002"},
  {"id":"s003","name":"Belsare Hospital - 20 KW","customer":"","phone":"","location":"Vishrantwadi","kw":"20","subsidy":"Non-subsidy","amc":"Active","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 3, AMC List row 6","code":"S-003"},
  {"id":"s004","name":"Citypride Multiplex Satara Road","customer":"","phone":"","location":"Satara Road","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 4","code":"S-004"},
  {"id":"s005","name":"Citypride Multiplex Ratnagiri","customer":"","phone":"","location":"Ratnagiri","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 5","code":"S-005"},
  {"id":"s006","name":"Citypride Multiplex Kothrud","customer":"","phone":"","location":"Kothrud","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 6","code":"S-006"},
  {"id":"s007","name":"GRP Ltd","customer":"","phone":"","location":"Solapur","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 7","code":"S-007"},
  {"id":"s008","name":"Jay Research & Biotech India Pvt ltd - 100Kwp","customer":"","phone":"","location":"Rahu","kw":"100","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 8","code":"S-008"},
  {"id":"s009","name":"Kamalraj Dattavihar Society - 82 KW","customer":"","phone":"","location":"Moshi","kw":"82","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 9","code":"S-009"},
  {"id":"s010","name":"Lalwani Hospital - 30 KW","customer":"","phone":"","location":"Satara Road","kw":"30","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 10","code":"S-010"},
  {"id":"s011","name":"P P Bafna - 158 KW","customer":"","phone":"","location":"Rahu","kw":"158","subsidy":"Non-subsidy","amc":"Active","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 11, AMC List row 1","code":"S-011"},
  {"id":"s012","name":"Premier Seals Chinchwad","customer":"","phone":"","location":"Chinchwad","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 12","code":"S-012"},
  {"id":"s013","name":"Premier Seals Mahalunge","customer":"","phone":"","location":"Mahalunge","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 13","code":"S-013"},
  {"id":"s014","name":"Pritam Medical Foundation & Research Centre","customer":"","phone":"","location":"Spine city rd","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 14","code":"S-014"},
  {"id":"s015","name":"Sabarwal Farmhouse - 85 KWp","customer":"","phone":"","location":"Khopoli","kw":"85","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 15","code":"S-015"},
  {"id":"s016","name":"Serum India Pvt ltd - 40 KW","customer":"","phone":"","location":"Pune station","kw":"40","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 16","code":"S-016"},
  {"id":"s017","name":"Serum India Pvt ltd","customer":"","phone":"","location":"Hadapsar","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site online details not available with us","src":"Sites List row 17","code":"S-017"},
  {"id":"s018","name":"Sharp Designer & Engineers Pvt Ltd","customer":"","phone":"","location":"Chakan","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 18","code":"S-018"},
  {"id":"s019","name":"Usha Hospital","customer":"","phone":"","location":"Nashik","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 19","code":"S-019"},
  {"id":"s020","name":"Varsha Forgings pvt ltd","customer":"","phone":"","location":"Alandi Markdal rd","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 20","code":"S-020"},
  {"id":"s021","name":"Woodland Apartment Unit II & III - 20 & 15 KW","customer":"","phone":"","location":"Kothrud","kw":"","subsidy":"Non-subsidy","amc":"Active","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 21, AMC List row 3","code":"S-021"},
  {"id":"s022","name":"Padmohan Bunglow","customer":"","phone":"","location":"Marketyard","kw":"","subsidy":"Non-subsidy","amc":"Active","amcStart":"","amcEnd":"","scope":"Only visit – No cleaning","freq":"Not set","remarks":"","src":"Sites List row 22, AMC List row 10","code":"S-022"},
  {"id":"s023","name":"Sanjay Bafna Bunglow","customer":"","phone":"","location":"Marketyard","kw":"","subsidy":"Non-subsidy","amc":"Active","amcStart":"","amcEnd":"","scope":"Only visit – No cleaning","freq":"Not set","remarks":"","src":"Sites List row 23, AMC List row 11","code":"S-023"},
  {"id":"s024","name":"Sunil Bunglow","customer":"","phone":"","location":"Vimannagar","kw":"","subsidy":"Non-subsidy","amc":"Needs verification","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"AMC List row 9 says Sunil Bunglow, Marketyard (Only visit, No cleaning); Sites List says Vimannagar. Please verify match.","src":"Sites List row 24","code":"S-024"},
  {"id":"s025","name":"Sansui Office","customer":"","phone":"","location":"Marketyard","kw":"","subsidy":"Non-subsidy","amc":"Active","amcStart":"","amcEnd":"","scope":"Only visit – No cleaning","freq":"Not set","remarks":"","src":"Sites List row 25, AMC List row 12","code":"S-025"},
  {"id":"s026","name":"Dastur Bunglow","customer":"","phone":"","location":"Vimannagar","kw":"","subsidy":"Non-subsidy","amc":"Active","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 26, AMC List row 7","code":"S-026"},
  {"id":"s027","name":"Dastur Bunglow","customer":"","phone":"","location":"Awhalwadi","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 27","code":"S-027"},
  {"id":"s028","name":"Brahma Emeral County","customer":"","phone":"","location":"Kondhwa","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 28","code":"S-028"},
  {"id":"s029","name":"Yashwantnagar Plus Society","customer":"","phone":"","location":"Talegaon","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 29","code":"S-029"},
  {"id":"s030","name":"Sun Radiant","customer":"","phone":"","location":"Yewalewadi","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 30","code":"S-030"},
  {"id":"s031","name":"Pius Memorial School","customer":"","phone":"","location":"Waki","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 31","code":"S-031"},
  {"id":"s032","name":"Pushpa Pearl Society","customer":"","phone":"","location":"Kondhwa","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 32","code":"S-032"},
  {"id":"s033","name":"Gerosa Nivas","customer":"","phone":"","location":"Waki","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 33","code":"S-033"},
  {"id":"s034","name":"Pranam Towers","customer":"","phone":"","location":"Charholi","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 34","code":"S-034"},
  {"id":"s035","name":"Sumati Heights","customer":"","phone":"","location":"Bavdhan","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 35","code":"S-035"},
  {"id":"s036","name":"Vijay Lalwani site","customer":"","phone":"","location":"Bibwewadi","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 36","code":"S-036"},
  {"id":"s037","name":"River Residency","customer":"","phone":"","location":"Moshi","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 37","code":"S-037"},
  {"id":"s038","name":"Jethmalani","customer":"","phone":"","location":"Lohegaon","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 38","code":"S-038"},
  {"id":"s039","name":"Waghmode site","customer":"","phone":"","location":"Phursungi","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 39","code":"S-039"},
  {"id":"s040","name":"Paliya Site","customer":"","phone":"","location":"Chakan","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 40","code":"S-040"},
  {"id":"s041","name":"Dexter Machado","customer":"","phone":"","location":"Spine rd","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 41","code":"S-041"},
  {"id":"s042","name":"Deepak Sonawane","customer":"","phone":"","location":"Lohegaon","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 42","code":"S-042"},
  {"id":"s043","name":"Shubham Kolte","customer":"","phone":"","location":"Wagholi","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 43","code":"S-043"},
  {"id":"s044","name":"Ritesh Mahajan","customer":"","phone":"","location":"Dhayari","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 44","code":"S-044"},
  {"id":"s045","name":"Purushottam Adep","customer":"","phone":"","location":"Kondhwa","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 45","code":"S-045"},
  {"id":"s046","name":"RidhiSidhi","customer":"","phone":"","location":"Nalstop","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 46","code":"S-046"},
  {"id":"s047","name":"Sanjay Mansukhani","customer":"","phone":"","location":"Kalyaninagar","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 47","code":"S-047"},
  {"id":"s048","name":"Gupta Bunglow","customer":"","phone":"","location":"Kalyaninagar","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 48","code":"S-048"},
  {"id":"s049","name":"Alhat site","customer":"","phone":"","location":"Shivajinagar","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 49","code":"S-049"},
  {"id":"s050","name":"Jawalkar site","customer":"","phone":"","location":"Alandi Mhatobachi","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 50","code":"S-050"},
  {"id":"s051","name":"Jalaram site","customer":"","phone":"","location":"Chimbali fata,Chakan","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 51","code":"S-051"},
  {"id":"s052","name":"Jalindar & Rajendra Tambe","customer":"","phone":"","location":"Wagholi","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 52","code":"S-052"},
  {"id":"s053","name":"Amod Deo site","customer":"","phone":"","location":"Sun City,Wadgaon","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 53","code":"S-053"},
  {"id":"s054","name":"Anand Gilda","customer":"","phone":"","location":"Sun orbit, Wadgaon","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 54","code":"S-054"},
  {"id":"s055","name":"Jawadekar site","customer":"","phone":"","location":"Sun City,Wadgaon","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 55","code":"S-055"},
  {"id":"s056","name":"Sandeep Sonawane","customer":"","phone":"","location":"Sun City,Wadgaon","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 56","code":"S-056"},
  {"id":"s057","name":"Reach Global India Pvt Ltd","customer":"","phone":"","location":"Shirwal","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 57","code":"S-057"},
  {"id":"s058","name":"Don Bosco","customer":"","phone":"","location":"Waki","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 58","code":"S-058"},
  {"id":"s059","name":"Sun Orbit","customer":"","phone":"","location":"Wadgaon","kw":"","subsidy":"Non-subsidy","amc":"Needs verification","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"AMC List row 4 says Sun Orbit, Anandnagar; Sites List says Wadgaon. Please verify match.","src":"Sites List row 59","code":"S-059"},
  {"id":"s060","name":"Viva hallmark","customer":"","phone":"","location":"Bavdhan","kw":"","subsidy":"Non-subsidy","amc":"Active","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 60, AMC List row 5","code":"S-060"},
  {"id":"s061","name":"Dr Nadkarni site","customer":"","phone":"","location":"Shivajinagar","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 61","code":"S-061"},
  {"id":"s062","name":"A R Phadke site","customer":"","phone":"","location":"Karvenagar","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 62","code":"S-062"},
  {"id":"s063","name":"Demech House","customer":"","phone":"","location":"Shivajinagar","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 63","code":"S-063"},
  {"id":"s064","name":"Pravin Mahajan","customer":"","phone":"","location":"Dhayari","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 64","code":"S-064"},
  {"id":"s065","name":"Jamadar bunglow","customer":"","phone":"","location":"Lonikalbhor","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 65","code":"S-065"},
  {"id":"s066","name":"Torna Rajgad Parisar","customer":"","phone":"","location":"Velhe","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 66","code":"S-066"},
  {"id":"s067","name":"Shaligram farmhouse","customer":"","phone":"","location":"Velhe","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 67","code":"S-067"},
  {"id":"s068","name":"Shri Salpai Mandir","customer":"","phone":"","location":"Tambhad, Nasrapur","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 68","code":"S-068"},
  {"id":"s069","name":"Sunil Gairola","customer":"","phone":"","location":"Hadapsar","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 69","code":"S-069"},
  {"id":"s070","name":"Ghadge site","customer":"","phone":"","location":"Dighi","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 70","code":"S-070"},
  {"id":"s071","name":"Jai Ambay Gujarati Bandhu Samaj","customer":"","phone":"","location":"Pimpri","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 71","code":"S-071"},
  {"id":"s072","name":"Rohit Damare","customer":"","phone":"","location":"Chinchwad","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 72","code":"S-072"},
  {"id":"s073","name":"Hubtown society","customer":"","phone":"","location":"Yewalewadi","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 73","code":"S-073"},
  {"id":"s074","name":"Nilesh Bhokre","customer":"","phone":"","location":"Wakad","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 74","code":"S-074"},
  {"id":"s075","name":"Hemant Vispute","customer":"","phone":"","location":"Bavdhan","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 75","code":"S-075"},
  {"id":"s076","name":"Jaysing Patil","customer":"","phone":"","location":"Dighi","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 76","code":"S-076"},
  {"id":"s077","name":"Sonawane Shankar","customer":"","phone":"","location":"Dighi","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"Site not online","src":"Sites List row 77","code":"S-077"},
  {"id":"s078","name":"Chelton Farm","customer":"","phone":"","location":"Wadgaon Maval","kw":"","subsidy":"Subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 78","code":"S-078"},
  {"id":"s079","name":"Kamalraj Dattavihar A wing","customer":"","phone":"","location":"Moshi","kw":"","subsidy":"Non-subsidy","amc":"No AMC","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"","src":"Sites List row 79","code":"S-079"},
  {"id":"s080","name":"Serum Sarosh Bhavan","customer":"","phone":"","location":"Pune","kw":"","subsidy":"Unknown","amc":"Needs verification","amcStart":"","amcEnd":"","scope":"Not confirmed","freq":"Not set","remarks":"In AMC List (row 2) but not matched to any Sites List entry. Please verify.","src":"AMC List row 2","code":"S-080"},
  {"id":"s081","name":"Bafna bunglow","customer":"","phone":"","location":"Kharadi","kw":"","subsidy":"Unknown","amc":"Needs verification","amcStart":"","amcEnd":"","scope":"Only visit – No cleaning","freq":"Not set","remarks":"Only visit, No cleaning. In AMC List (row 8) but not matched to any Sites List entry. Please verify.","src":"AMC List row 8","code":"S-081"}
]);

const MONTH_ABBR = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12"
};

function cleanDateCell(v, date1904 = false) {
  if (v == null || v === "") return "";
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === "number" && Number.isFinite(v) && v > 20000 && v < 80000) {
    /* Floor serial + tiny epsilon in UTC so integer serials (e.g. 46355 written by
       Google Sheets / desktop Excel) map identically regardless of server TZ. */
    const daySerial = Math.floor(v + 1e-4) + (date1904 ? 1462 : 0);
    const d = new Date(Math.round((daySerial - 25569) * 86400 * 1000));
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  const iso = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (iso) return iso[1] + "-" + iso[2].padStart(2, "0") + "-" + iso[3].padStart(2, "0");
  const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) return dmy[3] + "-" + dmy[2].padStart(2, "0") + "-" + dmy[1].padStart(2, "0");
  const dMonY = s.match(/^(\d{1,2})[\s\-]+([A-Za-z]{3,9})[\s,\-]+(\d{4})$/);
  if (dMonY) {
    const mm = MONTH_ABBR[dMonY[2].slice(0, 3).toLowerCase()];
    if (mm) return dMonY[3] + "-" + mm + "-" + dMonY[1].padStart(2, "0");
  }
  const monDY = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/);
  if (monDY) {
    const mm = MONTH_ABBR[monDY[1].slice(0, 3).toLowerCase()];
    if (mm) return monDY[3] + "-" + mm + "-" + monDY[2].padStart(2, "0");
  }
  return s.slice(0, 40);
}

function normalizeCapacitySnapshot(v) {
  const s = String(v == null ? "" : v).trim();
  if (!s) return "";
  const pure = s.match(/^(\d+(?:\.\d+)?)\s*kwp?$/i);
  if (pure) return String(Number(pure[1]));
  if (/^\d+(?:\.\d+)?$/.test(s)) return String(Number(s));
  return s;
}

function normalizeAssignedSnapshot(v) {
  const s = String(v == null ? "" : v).trim();
  if (!s || s.toLowerCase() === "unassigned") return "";
  return s;
}

export function normalizeAmcStatusLabel(v) {
  const s = String(v || "").trim().toLowerCase();
  if (!s || s === "no amc" || s === "none") return "No AMC";
  if (s === "active" || s === "yes" || s === "amc active") return "Active";
  if (s.includes("verif") || s === "pending_renewal" || s === "pending") return "Needs verification";
  if (s.includes("expir")) return "Expired";
  if (s.includes("paus") || s.includes("hold")) return "Paused";
  return "No AMC";
}

export function normalizeAmcSubsidy(v) {
  const s = String(v || "").trim().toLowerCase();
  if (s === "subsidy" || s === "yes") return "Subsidy";
  if (s === "unknown") return "Unknown";
  return "Non-subsidy";
}

export function normalizeAmcScope(v) {
  const s = String(v || "").trim().toLowerCase();
  if (!s || s === "not confirmed") return "Not confirmed";
  if (s.includes("only visit") || s.includes("no cleaning") || s === "visit only") return "Only visit – No cleaning";
  if (s.includes("clean") || s === "comprehensive" || s === "preventive") return "Cleaning + Visit";
  return "Not confirmed";
}

export function normalizeAmcFreq(v) {
  const s = String(v || "").trim().toLowerCase();
  if (s === "monthly") return "Monthly";
  if (s === "quarterly") return "Quarterly";
  if (s.includes("half")) return "Half-yearly";
  if (s === "yearly" || s === "annual") return "Yearly";
  return "Not set";
}

export function resolveEffectiveAmcExcelConfig(rawCfg, env = {}) {
  const base = {
    fileId: "",
    sourceType: "none",
    sourceUrl: "",
    fileName: "",
    remoteMimeType: "",
    disconnected: false,
    autoConnected: false,
    configured: false,
    lastSyncedAt: "",
    lastExportedAt: "",
    lastCheckedAt: "",
    lastManualSyncStartAt: "",
    lastSyncedFingerprint: "",
    lastRemoteChecksum: "",
    lastRemoteSeenChecksum: "",
    lastRemoteModifiedAt: "",
    lastSyncSummary: "",
    lastError: "",
    lastSyncedSiteSnapshot: null,
    lastSyncedTaskSnapshot: null,
    lastExportedSiteSnapshot: null,
    lastExportedTaskSnapshot: null,
    deletedSiteKeys: [],
    deletedTaskIds: []
  };
  const cfg = Object.assign({}, base, (rawCfg && typeof rawCfg === "object") ? rawCfg : {});
  if (!Array.isArray(cfg.deletedSiteKeys)) cfg.deletedSiteKeys = [];
  if (!Array.isArray(cfg.deletedTaskIds)) cfg.deletedTaskIds = [];
  if (cfg.disconnected === true) {
    return Object.assign(cfg, {
      fileId: "",
      sourceType: "none",
      sourceUrl: "",
      fileName: "",
      autoConnected: false,
      isDefaultDrive: false,
      configured: false
    });
  }
  if (cfg.fileId && /^[A-Za-z0-9_-]{12,200}$/.test(String(cfg.fileId).trim())) {
    const id = String(cfg.fileId).trim();
    const isDefault = id === DEFAULT_AMC_DRIVE_FILE_ID || (env && env.GOOGLE_DRIVE_AMC_FILE_ID && id === String(env.GOOGLE_DRIVE_AMC_FILE_ID).trim());
    return Object.assign(cfg, {
      fileId: id,
      sourceType: cfg.sourceType && cfg.sourceType !== "none" ? cfg.sourceType : "gdrive",
      sourceUrl: cfg.sourceUrl || ("https://docs.google.com/spreadsheets/d/" + id + "/edit"),
      fileName: cfg.fileName || (isDefault ? DEFAULT_AMC_DRIVE_FILE_NAME : "KTM AMC Master"),
      autoConnected: Boolean(isDefault && !cfg.customOverride),
      isDefaultDrive: Boolean(isDefault && !cfg.customOverride),
      configured: true
    });
  }
  const envId = String((env && env.GOOGLE_DRIVE_AMC_FILE_ID) || DEFAULT_AMC_DRIVE_FILE_ID || "").trim();
  if (/^[A-Za-z0-9_-]{12,200}$/.test(envId)) {
    return Object.assign(cfg, {
      fileId: envId,
      sourceType: "gdrive",
      sourceUrl: "https://docs.google.com/spreadsheets/d/" + envId + "/edit",
      fileName: cfg.fileName || (envId === DEFAULT_AMC_DRIVE_FILE_ID ? DEFAULT_AMC_DRIVE_FILE_NAME : "KTM AMC Master.xlsx"),
      autoConnected: true,
      isDefaultDrive: true,
      configured: true
    });
  }
  return cfg;
}

export function normalizeGoogleAmcSource(rawInput, preferredType) {
  const raw = String(rawInput || "").trim();
  if (!raw) return { fileId: "", sourceType: "none", sourceUrl: "" };
  const sheetMatch = raw.match(/^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{12,200})/);
  if (sheetMatch) {
    return {
      fileId: sheetMatch[1],
      sourceType: "gsheet",
      sourceUrl: "https://docs.google.com/spreadsheets/d/" + sheetMatch[1]
    };
  }
  const driveFileMatch = raw.match(/^https:\/\/drive\.google\.com\/(?:u\/\d+\/)?(?:file\/d\/|open\?id=|uc\?(?:[^#]*&)?id=)([A-Za-z0-9_-]{12,200})/);
  if (driveFileMatch) {
    return {
      fileId: driveFileMatch[1],
      sourceType: "gdrive",
      sourceUrl: "https://drive.google.com/file/d/" + driveFileMatch[1]
    };
  }
  if (/^[A-Za-z0-9_-]{12,200}$/.test(raw)) {
    const t = preferredType === "gdrive" ? "gdrive" : "gsheet";
    return {
      fileId: raw,
      sourceType: t,
      sourceUrl: t === "gdrive"
        ? "https://drive.google.com/file/d/" + raw
        : "https://docs.google.com/spreadsheets/d/" + raw
    };
  }
  throw catalogError("AMC_EXCEL_SOURCE_INVALID");
}

function cleanDateTimeCell(v) {
  if (v == null || v === "") return "";
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString();
  if (typeof v === "number" && Number.isFinite(v) && v > 20000 && v < 80000) {
    const d = new Date(Math.round((v - 25569) * 86400 * 1000));
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})/.test(s)) {
    const ms = Date.parse(s.includes("T") ? s : s.replace(" ", "T"));
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  } else if (/[A-Za-z]{3},|\sGMT|\sUTC|\//.test(s)) {
    const ms = Date.parse(s);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return s.slice(0, 64);
}

function normalizeTaskTypeLabel(v) {
  return String(v || "").toLowerCase().includes("visit") ? "Visit" : "Cleaning";
}

function normalizeTaskStatusPair(v) {
  const s = String(v || "").trim().toLowerCase();
  if (s === "done" || s === "completed" || s === "complete") return { code: "done", label: "Done" };
  if (s === "in_progress" || s === "in progress" || s === "working" || s === "started") return { code: "in_progress", label: "In progress" };
  if (s === "hold" || s === "on hold" || s === "paused") return { code: "hold", label: "Hold" };
  if (s === "cancelled" || s === "canceled") return { code: "cancelled", label: "Cancelled" };
  return { code: "scheduled", label: "Scheduled" };
}

export function computeAmcFingerprint(payload) {
  const sites = (Array.isArray(payload && payload.sites) ? payload.sites : [])
    .map((s) => ({
      code: String(s.siteCode || s.code || "").trim().toUpperCase(),
      name: String(s.siteName || s.name || "").trim(),
      customer: String(s.customerName || s.customer || "").trim(),
      phone: String(s.phone || "").trim(),
      location: String(s.location || "").trim(),
      kw: normalizeCapacitySnapshot(s.capacityKw || s.kw),
      subsidy: normalizeAmcSubsidy(s.subsidy),
      amc: normalizeAmcStatusLabel(s.amcStatus || s.amc),
      start: cleanDateCell(s.startDate || s.amcStart),
      end: cleanDateCell(s.endDate || s.amcEnd),
      scope: normalizeAmcScope(s.serviceScope || s.scope),
      freq: normalizeAmcFreq(s.visitFreq || s.freq),
      last: cleanDateCell(s.lastServiceAt || s.lastVisit),
      next: cleanDateCell(s.nextServiceAt || s.nextVisit),
      visits: Number(s.visitCount || 0) || 0,
      assigned: normalizeAssignedSnapshot(s.assignedName),
      remarks: String(s.remarks || s.notes || "").trim()
    }))
    .sort((a, b) => (a.code + "::" + a.name).localeCompare(b.code + "::" + b.name));
  const tasksCount = Array.isArray(payload && payload.tasks) ? payload.tasks.length : 0;
  const tasksDigest = (Array.isArray(payload && payload.tasks) ? payload.tasks : [])
    .map((t) => [
      t.id, t.siteId, t.siteCode || "", t.type || t.taskType || "",
      cleanDateCell(t.scheduledDate || t.plannedDate), t.status || "",
      t.assignedTo || t.assigneeId || "", normalizeAssignedSnapshot(t.assignedName || t.assigneeName),
      t.holdReason || "", t.notes || "", t.completedAt || ""
    ].join("|"))
    .sort()
    .join(";");
  const workCount = Array.isArray(payload && payload.workEntries) ? payload.workEntries.length : 0;
  return createHash("sha256")
    .update(JSON.stringify({ sites, tasksCount, tasksDigest, workCount }))
    .digest("hex");
}

function findAmcSiteSheet(workbook) {
  const names = workbook.SheetNames || [];
  const preferred = ["SITES MASTER", "SITES", "AMC SITES", "SITES LIST", "AMC"];
  for (const target of preferred) {
    const hit = names.find((n) => normalizeKey(n) === target);
    if (hit) return hit;
  }
  const excluded = new Set(["OVERVIEW", "TEAM MEMBERS", "VISITS CLEANING", "WORK PHOTO LOG", "AUDIT TRAIL"]);
  return names.find((n) => !excluded.has(normalizeKey(n))) || names[0] || "";
}

function findNamedSheet(workbook, targets) {
  const names = workbook.SheetNames || [];
  for (const t of targets) {
    const hit = names.find((n) => normalizeKey(n) === t);
    if (hit) return hit;
  }
  return "";
}

export function parseAmcWorkbook(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : bytesOf(input);
  if (!bytes.byteLength || bytes.byteLength > AMC_SYNC_MAX_BYTES) {
    throw catalogError("EXCEL_WORKBOOK_SIZE_INVALID");
  }
  let workbook;
  try {
    workbook = XLSX.read(bytes, { type: "array", bookVBA: false, cellDates: false });
  } catch (_) {
    throw catalogError("EXCEL_WORKBOOK_INVALID");
  }
  const isDate1904 = Boolean(workbook && workbook.Workbook && workbook.Workbook.WBProps && workbook.Workbook.WBProps.date1904);
  const sheetName = findAmcSiteSheet(workbook);
  if (!sheetName || !workbook.Sheets[sheetName]) throw catalogError("EXCEL_WORKBOOK_INVALID");
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: true, defval: "" });
  const headerIdx = rows.findIndex((r) => {
    const h = headerMap(r);
    return column(h, "SITE NAME", ["SITE", "NAME", "CUSTOMER", "CUSTOMER NAME", "PLANT NAME"]) >= 0;
  });
  if (headerIdx < 0) throw catalogError("AMC_EXCEL_HEADERS_INVALID");

  const h = headerMap(rows[headerIdx]);
  const cols = {
    /* "Sr No" is only a row number. Treating it as a site code gave new records codes like "1". */
    code: column(h, "SITE CODE", ["CODE", "SITE ID"]),
    name: column(h, "SITE NAME", ["SITE", "NAME", "PLANT NAME", "PROJECT"]),
    customer: column(h, "CUSTOMER", ["CUSTOMER NAME", "CLIENT", "CLIENT NAME", "CONTACT PERSON"]),
    phone: column(h, "PHONE", ["MOBILE", "CONTACT", "PHONE NO", "MOBILE NO"]),
    location: column(h, "LOCATION", ["CITY", "ADDRESS", "AREA"]),
    kw: column(h, "CAPACITY (KWP)", ["CAPACITY KW", "CAPACITY", "KW", "KWP", "SYSTEM KW"]),
    subsidy: column(h, "SUBSIDY", ["SUBSIDY TYPE", "SUBSIDY NON SUBSIDY", "SUBSIDY/NON SUBSIDY"]),
    amc: column(h, "AMC STATUS", ["AMC", "CONTRACT STATUS", "STATUS"]),
    /* The office's own sheet marks AMC with two tick columns, not a dedicated status cell. */
    onlyVisit: column(h, "AMC ONLY VISIT", ["ONLY VISIT", "AMC ONLY VISITS"]),
    cleaning: column(h, "AMC MODULE CLEANING", ["MODULE CLEANING", "AMC CLEANING"]),
    start: column(h, "AMC START", ["START DATE", "AMC START DATE"]),
    end: column(h, "AMC END", ["END DATE", "AMC END DATE"]),
    scope: column(h, "SERVICE SCOPE", ["SCOPE", "PLAN", "PLAN TYPE"]),
    freq: column(h, "VISIT FREQUENCY", ["FREQUENCY", "FREQ"]),
    lastVisit: column(h, "LAST VISIT", ["LAST SERVICE", "LAST SERVICE DATE"]),
    nextVisit: column(h, "NEXT VISIT", ["NEXT SERVICE", "NEXT SERVICE DATE"]),
    visitsCount: column(h, "VISITS COUNT", ["VISITS", "VISIT COUNT"]),
    assignedName: column(h, "ASSIGNED TO", ["ENGINEER", "TECHNICIAN", "ASSIGNED NAME"]),
    remarks: column(h, "REMARKS", ["NOTES", "COMMENT", "OBSERVATIONS"]),
    src: column(h, "SOURCE", ["SRC"]),
    updatedAt: column(h, "UPDATED AT", ["LAST UPDATED"]),
    updatedBy: column(h, "UPDATED BY", ["MODIFIED BY"]),
    id: column(h, "ID", ["RECORD ID"])
  };
  const sites = [];
  for (let i = headerIdx + 1; i < rows.length && sites.length < 2000; i += 1) {
    const r = rows[i];
    if (!Array.isArray(r) || r.every((c) => textCell(c) === "")) continue;
    const siteName = cols.name >= 0 ? textCell(r[cols.name]) : "";
    const customerName = cols.customer >= 0 ? textCell(r[cols.customer]) : "";
    if (!siteName && !customerName) continue;
    const rawVisits = cols.visitsCount >= 0 ? Number(r[cols.visitsCount]) : NaN;
    const rawKw = cols.kw >= 0 ? r[cols.kw] : "";
    const capKw = typeof rawKw === "number" && Number.isFinite(rawKw)
      ? String(Math.round(rawKw * 1000) / 1000)
      : textCell(rawKw);
    /* "AMC (Only Visit)" / "AMC (Module Cleaning)" ticks provide AMC evidence when
       an explicit AMC Status / Service Scope column is absent or blank. */
    const markOnlyVisit = cols.onlyVisit >= 0 && textCell(r[cols.onlyVisit]) !== "";
    const markCleaning = cols.cleaning >= 0 && textCell(r[cols.cleaning]) !== "";
    const amcMark = markOnlyVisit || markCleaning;
    sites.push({
      id: cols.id >= 0 ? textCell(r[cols.id]) : "",
      siteCode: cols.code >= 0 ? textCell(r[cols.code]).toUpperCase() : "",
      siteName: (siteName || customerName).slice(0, 160),
      customerName: customerName.slice(0, 140),
      phone: cols.phone >= 0 ? textCell(r[cols.phone]).slice(0, 40) : "",
      location: cols.location >= 0 ? textCell(r[cols.location]).slice(0, 120) : "",
      capacityKw: capKw.slice(0, 40),
      /* Keep blank subsidy cells blank so an import never overwrites a known value with "Non-subsidy". */
      subsidy: cols.subsidy >= 0 && textCell(r[cols.subsidy]) ? normalizeAmcSubsidy(r[cols.subsidy]) : "",
      amcStatus: cols.amc >= 0 && textCell(r[cols.amc]) ? normalizeAmcStatusLabel(r[cols.amc])
        : (amcMark ? "Active" : "No AMC"),
      startDate: cols.start >= 0 ? cleanDateCell(r[cols.start], isDate1904) : "",
      endDate: cols.end >= 0 ? cleanDateCell(r[cols.end], isDate1904) : "",
      serviceScope: cols.scope >= 0 && textCell(r[cols.scope]) ? normalizeAmcScope(r[cols.scope])
        : (markCleaning ? "Cleaning + Visit" : markOnlyVisit ? "Only visit – No cleaning" : "Not confirmed"),
      visitFreq: cols.freq >= 0 ? normalizeAmcFreq(r[cols.freq]) : "Not set",
      lastServiceAt: cols.lastVisit >= 0 ? cleanDateCell(r[cols.lastVisit], isDate1904) : "",
      nextServiceAt: cols.nextVisit >= 0 ? cleanDateCell(r[cols.nextVisit], isDate1904) : "",
      visitCount: Number.isFinite(rawVisits) && rawVisits >= 0 ? Math.trunc(rawVisits) : 0,
      assignedName: cols.assignedName >= 0 ? textCell(r[cols.assignedName]).slice(0, 120) : "",
      remarks: cols.remarks >= 0 ? textCell(r[cols.remarks]).slice(0, 1000) : "",
      sourceLabel: cols.src >= 0 && textCell(r[cols.src]) ? textCell(r[cols.src]).slice(0, 120) : "Excel import",
      updatedAt: cols.updatedAt >= 0 ? cleanDateTimeCell(r[cols.updatedAt]) : "",
      updatedBy: cols.updatedBy >= 0 ? textCell(r[cols.updatedBy]).slice(0, 120) : ""
    });
  }

  // Optional Visits & Cleaning sheet
  const tasks = [];
  const taskSheetName = findNamedSheet(workbook, ["VISITS CLEANING", "VISITS AND CLEANING", "AMC TASKS", "TASKS"]);
  if (taskSheetName && workbook.Sheets[taskSheetName]) {
    const tRows = XLSX.utils.sheet_to_json(workbook.Sheets[taskSheetName], { header: 1, raw: true, defval: "" });
    const tHeaderIdx = tRows.findIndex((r) => {
      const th = headerMap(r);
      return column(th, "SITE CODE", ["SITE NAME", "TASK ID", "TYPE"]) >= 0 && column(th, "TYPE", ["SCHEDULED DATE", "TASK TYPE"]) >= 0;
    });
    if (tHeaderIdx >= 0) {
      const th = headerMap(tRows[tHeaderIdx]);
      const tc = {
        id: column(th, "TASK ID", ["ID"]),
        siteCode: column(th, "SITE CODE", ["CODE"]),
        siteName: column(th, "SITE NAME", ["SITE"]),
        location: column(th, "LOCATION", ["CITY"]),
        customerName: column(th, "CUSTOMER", ["CUSTOMER NAME"]),
        type: column(th, "TYPE", ["TASK TYPE"]),
        scheduledDate: column(th, "SCHEDULED DATE", ["PLANNED DATE", "DATE"]),
        assignedName: column(th, "ASSIGNED ENGINEER", ["ASSIGNED TO", "ENGINEER"]),
        status: column(th, "STATUS", ["STATE"]),
        holdReason: column(th, "HOLD REASON", ["HOLD"]),
        startedAt: column(th, "STARTED AT", ["START"]),
        completedAt: column(th, "COMPLETED AT", ["COMPLETE"]),
        updatedAt: column(th, "UPDATED AT", []),
        updatedBy: column(th, "UPDATED BY", []),
        notes: column(th, "NOTES", ["REMARKS"])
      };
      for (let i = tHeaderIdx + 1; i < tRows.length && tasks.length < 4000; i += 1) {
        const r = tRows[i];
        if (!Array.isArray(r) || r.every((c) => textCell(c) === "")) continue;
        const sc = tc.siteCode >= 0 ? textCell(r[tc.siteCode]).toUpperCase() : "";
        const sn = tc.siteName >= 0 ? textCell(r[tc.siteName]) : "";
        const tid = tc.id >= 0 ? textCell(r[tc.id]) : "";
        if (!sc && !sn && !tid) continue;
        const st = normalizeTaskStatusPair(tc.status >= 0 ? r[tc.status] : "");
        tasks.push({
          id: tid,
          siteCode: sc,
          siteName: sn.slice(0, 160),
          location: tc.location >= 0 ? textCell(r[tc.location]).slice(0, 120) : "",
          customerName: tc.customerName >= 0 ? textCell(r[tc.customerName]).slice(0, 140) : "",
          type: normalizeTaskTypeLabel(tc.type >= 0 ? r[tc.type] : ""),
          scheduledDate: tc.scheduledDate >= 0 ? cleanDateCell(r[tc.scheduledDate], isDate1904) : "",
          assignedName: tc.assignedName >= 0 ? textCell(r[tc.assignedName]).slice(0, 120) : "",
          status: st.code,
          statusLabel: st.label,
          holdReason: tc.holdReason >= 0 ? textCell(r[tc.holdReason]).slice(0, 500) : "",
          startedAt: tc.startedAt >= 0 ? cleanDateTimeCell(r[tc.startedAt]) : "",
          completedAt: tc.completedAt >= 0 ? cleanDateTimeCell(r[tc.completedAt]) : "",
          updatedAt: tc.updatedAt >= 0 ? cleanDateTimeCell(r[tc.updatedAt]) : "",
          updatedBy: tc.updatedBy >= 0 ? textCell(r[tc.updatedBy]).slice(0, 120) : "",
          notes: tc.notes >= 0 ? textCell(r[tc.notes]).slice(0, 1000) : ""
        });
      }
    }
  }

  // Optional Team Members sheet
  const members = [];
  const teamSheetName = findNamedSheet(workbook, ["TEAM MEMBERS", "TEAM"]);
  if (teamSheetName && workbook.Sheets[teamSheetName]) {
    const mRows = XLSX.utils.sheet_to_json(workbook.Sheets[teamSheetName], { header: 1, raw: true, defval: "" });
    const mHeaderIdx = mRows.findIndex((r) => {
      const mh = headerMap(r);
      return column(mh, "TEAM MEMBER", ["NAME", "MEMBER"]) >= 0;
    });
    if (mHeaderIdx >= 0) {
      const mh = headerMap(mRows[mHeaderIdx]);
      const mc = {
        name: column(mh, "TEAM MEMBER", ["NAME", "MEMBER"]),
        role: column(mh, "ROLE", []),
        department: column(mh, "DEPARTMENT", ["DEPT"]),
        email: column(mh, "EMAIL", []),
        phone: column(mh, "PHONE", []),
        status: column(mh, "STATUS", [])
      };
      for (let i = mHeaderIdx + 1; i < mRows.length && members.length < 500; i += 1) {
        const r = mRows[i];
        if (!Array.isArray(r) || r.every((c) => textCell(c) === "")) continue;
        const name = mc.name >= 0 ? textCell(r[mc.name]) : "";
        if (!name) continue;
        members.push({
          name: name.slice(0, 120),
          role: mc.role >= 0 ? textCell(r[mc.role]).slice(0, 60) : "",
          department: mc.department >= 0 ? textCell(r[mc.department]).slice(0, 80) : "",
          email: mc.email >= 0 ? textCell(r[mc.email]).slice(0, 160) : "",
          phone: mc.phone >= 0 ? textCell(r[mc.phone]).slice(0, 40) : "",
          status: mc.status >= 0 ? textCell(r[mc.status]).slice(0, 40) : ""
        });
      }
    }
  }

  const presentSiteFields = [
    (cols.name >= 0 || cols.customer >= 0) && "siteName",
    cols.customer >= 0 && "customerName",
    cols.phone >= 0 && "phone",
    cols.location >= 0 && "location",
    cols.kw >= 0 && "capacityKw",
    cols.subsidy >= 0 && "subsidy",
    (cols.amc >= 0 || cols.onlyVisit >= 0 || cols.cleaning >= 0) && "amcStatus",
    cols.start >= 0 && "startDate",
    cols.end >= 0 && "endDate",
    (cols.scope >= 0 || cols.onlyVisit >= 0 || cols.cleaning >= 0) && "serviceScope",
    cols.freq >= 0 && "visitFreq",
    cols.lastVisit >= 0 && "lastServiceAt",
    cols.nextVisit >= 0 && "nextServiceAt",
    cols.visitsCount >= 0 && "visitCount",
    cols.assignedName >= 0 && "assignedName",
    cols.remarks >= 0 && "remarks"
  ].filter(Boolean);

  const sheetHash = createHash("sha256").update(bytes).digest("hex");
  return {
    sheetName,
    sheetNames: workbook.SheetNames || [],
    presentSiteFields,
    sites,
    tasks,
    members,
    workbookHash: sheetHash,
    sitesFingerprint: computeAmcFingerprint({ sites, tasks })
  };
}

function siteSnapshotEntry(s) {
  return {
    siteCode: String(s.siteCode || "").trim().toUpperCase(),
    siteName: String(s.siteName || "").trim(),
    customerName: String(s.customerName || "").trim(),
    phone: String(s.phone || "").trim(),
    location: String(s.location || "").trim(),
    capacityKw: normalizeCapacitySnapshot(s.capacityKw),
    subsidy: normalizeAmcSubsidy(s.subsidy),
    amcStatus: normalizeAmcStatusLabel(s.amcStatus),
    startDate: cleanDateCell(s.startDate),
    endDate: cleanDateCell(s.endDate),
    serviceScope: normalizeAmcScope(s.serviceScope),
    visitFreq: normalizeAmcFreq(s.visitFreq),
    lastServiceAt: cleanDateCell(s.lastServiceAt),
    nextServiceAt: cleanDateCell(s.nextServiceAt),
    visitCount: Number(s.visitCount || 0) || 0,
    assignedName: normalizeAssignedSnapshot(s.assignedName),
    remarks: String(s.remarks || s.notes || "").trim()
  };
}

function taskSnapshotEntry(t) {
  const st = normalizeTaskStatusPair(t.status || t.statusLabel);
  return {
    siteCode: String(t.siteCode || "").trim().toUpperCase(),
    type: normalizeTaskTypeLabel(t.type || t.taskType),
    scheduledDate: cleanDateCell(t.scheduledDate || t.plannedDate),
    assignedName: normalizeAssignedSnapshot(t.assignedName || t.assigneeName),
    status: st.code,
    holdReason: String(t.holdReason || "").trim(),
    notes: String(t.notes || "").trim()
  };
}

export function buildAmcSnapshotMap({ sites = [], tasks = [] }) {
  const siteSnapshot = {};
  for (const s of sites) {
    const key = String(s.siteCode || s.id || "").trim().toUpperCase();
    if (key) siteSnapshot[key] = siteSnapshotEntry(s);
  }
  const taskSnapshot = {};
  for (const t of tasks) {
    if (t.id) taskSnapshot[t.id] = taskSnapshotEntry(t);
  }
  return { siteSnapshot, taskSnapshot };
}

function statusCodeForAmcLabel(label) {
  const norm = normalizeAmcStatusLabel(label);
  if (norm === "Active") return "active";
  if (norm === "Needs verification") return "pending_renewal";
  if (norm === "Expired") return "expired";
  return "paused";
}

export function planAmcTwoWayMerge({
  existingSites = [],
  existingTasks = [],
  remoteParsed = { sites: [], tasks: [] },
  members = [],
  config = {},
  mode = "two_way",
  remoteModifiedTime = "",
  nowIso = new Date().toISOString()
}) {
  const syncMode = String(mode || "two_way").toLowerCase();
  if (syncMode === "push") {
    return { sitesToInsert: [], sitesToUpdate: [], tasksToInsert: [], tasksToUpdate: [], tasksToDelete: [], skippedDeletedSites: 0 };
  }
  const isPullMode = syncMode === "pull";
  const isManualImport = Boolean(config && config.isManualImport);
  const remoteFileTs = cleanDateTimeCell(remoteModifiedTime || (remoteParsed && remoteParsed.modifiedTime) || (isManualImport ? nowIso : ""));
  const presentFieldSet = Array.isArray(remoteParsed && remoteParsed.presentSiteFields) && remoteParsed.presentSiteFields.length
    ? new Set(remoteParsed.presentSiteFields)
    : null;
  const byId = new Map();
  const byCode = new Map();
  const byName = new Map();
  for (const s of existingSites) {
    if (s.id) byId.set(String(s.id), s);
    if (s.siteCode) byCode.set(String(s.siteCode).trim().toUpperCase(), s);
    if (s.siteName) byName.set(String(s.siteName).trim().toLowerCase(), s);
  }
  const memberByName = new Map();
  for (const m of members) {
    const nm = String(m.name || "").trim().toLowerCase();
    if (nm) memberByName.set(nm, m);
  }
  const deletedIdSet = new Set();
  const deletedCodeSet = new Set();
  for (const d of (Array.isArray(config.deletedSiteKeys) ? config.deletedSiteKeys : [])) {
    if (d && d.id) deletedIdSet.add(String(d.id));
    if (d && d.siteCode) deletedCodeSet.add(String(d.siteCode).trim().toUpperCase());
  }
  const prevSiteSnap = (isManualImport && config.lastExportedSiteSnapshot && typeof config.lastExportedSiteSnapshot === "object")
    ? config.lastExportedSiteSnapshot
    : ((config.lastSyncedSiteSnapshot && typeof config.lastSyncedSiteSnapshot === "object")
      ? config.lastSyncedSiteSnapshot
      : null);
  const lastSyncedAt = String(config.lastSyncedAt || "");

  const sitesToInsert = [];
  const sitesToUpdate = [];
  let skippedDeletedSites = 0;

  const remoteSites = Array.isArray(remoteParsed.sites) ? remoteParsed.sites : [];
  for (const r of remoteSites) {
    const rCode = String(r.siteCode || "").trim().toUpperCase();
    const rNameKey = String(r.siteName || "").trim().toLowerCase();
    const match = (r.id && byId.get(r.id))
      || (rCode && byCode.get(rCode))
      || (rNameKey && byName.get(rNameKey));

    if (!match) {
      if ((r.id && deletedIdSet.has(r.id)) || (rCode && deletedCodeSet.has(rCode)) || (!isPullMode && !isManualImport && prevSiteSnap && rCode && prevSiteSnap[rCode])) {
        skippedDeletedSites += 1;
        continue;
      }
      const matchedMember = r.assignedName ? memberByName.get(r.assignedName.trim().toLowerCase()) : null;
      sitesToInsert.push({
        ...r,
        siteCode: rCode,
        assignedTo: matchedMember ? matchedMember.id : null,
        statusCode: statusCodeForAmcLabel(r.amcStatus)
      });
      continue;
    }

    const base = prevSiteSnap ? (prevSiteSnap[String(match.siteCode || "").trim().toUpperCase()] || prevSiteSnap[match.id] || null) : null;
    const localNorm = siteSnapshotEntry(match);
    const remoteNorm = siteSnapshotEntry(r);
    const localUpdatedBy = String(match.updatedBy || "").trim().toLowerCase();
    const isUntouchedSeed = !base && (!lastSyncedAt) && (
      localUpdatedBy === "system" || localUpdatedBy === "seed" || localUpdatedBy === "" ||
      (match.updatedAt && match.createdAt && match.updatedAt === match.createdAt)
    );
    const remoteTs = String(r.updatedAt || "");
    const localTs = String(match.updatedAt || "");
    const effectiveRemoteTs = (remoteTs && (!lastSyncedAt || remoteTs > lastSyncedAt))
      ? remoteTs
      : ((remoteFileTs && (!lastSyncedAt || remoteFileTs > lastSyncedAt)) ? remoteFileTs : remoteTs);
    const remoteNewer = Boolean((effectiveRemoteTs && localTs && effectiveRemoteTs > localTs) || (isManualImport && remoteFileTs && (!localTs || remoteFileTs >= localTs)));

    const fields = [
      "siteName", "customerName", "phone", "location", "capacityKw",
      "subsidy", "amcStatus", "startDate", "endDate", "serviceScope",
      "visitFreq", "lastServiceAt", "nextServiceAt", "visitCount",
      "assignedName", "remarks"
    ];
    const nextVals = {};
    let changed = false;

    for (const f of fields) {
      const lv = localNorm[f];
      const rv = remoteNorm[f];
      if (lv === rv) {
        nextVals[f] = lv;
        continue;
      }
      if (presentFieldSet && !presentFieldSet.has(f)) {
        nextVals[f] = lv;
        continue;
      }
      const blankRemoteSubsidy = f === "subsidy" && !String(r.subsidy || "").trim();
      if (blankRemoteSubsidy) {
        nextVals[f] = lv;
        continue;
      }
      if (base) {
        const bv = base[f];
        const lChanged = lv !== bv;
        const rChanged = rv !== bv;
        if (isPullMode) {
          if (rChanged || rv !== lv) {
            nextVals[f] = rv;
            changed = true;
          } else {
            nextVals[f] = lv;
          }
        } else if (isManualImport && rChanged) {
          nextVals[f] = rv;
          changed = true;
        } else if (!lChanged && rChanged) {
          nextVals[f] = rv;
          changed = true;
        } else if (lChanged && !rChanged) {
          nextVals[f] = lv;
        } else if (remoteNewer) {
          nextVals[f] = rv;
          changed = true;
        } else {
          nextVals[f] = lv;
        }
      } else if (isPullMode) {
        if (rv !== lv) {
          nextVals[f] = rv;
          changed = true;
        } else {
          nextVals[f] = lv;
        }
      } else if (isManualImport) {
        const isDefaultRemote = (f === "amcStatus" && rv === "No AMC") ||
          (f === "serviceScope" && rv === "Not confirmed") ||
          (f === "visitFreq" && rv === "Not set") ||
          (f === "visitCount" && rv === 0) ||
          rv === "";
        if (!isDefaultRemote || remoteNewer || !lv) {
          nextVals[f] = rv;
          changed = true;
        } else {
          nextVals[f] = lv;
        }
      } else if (isUntouchedSeed) {
        // Initial sync against untouched seed: take any populated/changed value from Excel
        const isDefaultRemote = (f === "amcStatus" && rv === "No AMC") ||
          (f === "subsidy" && rv === "Non-subsidy") ||
          (f === "serviceScope" && rv === "Not confirmed") ||
          (f === "visitFreq" && rv === "Not set") ||
          (f === "visitCount" && rv === 0) ||
          rv === "";
        const remoteEditedRow = Boolean(r.updatedBy && r.updatedBy.trim().toLowerCase() !== "system");
        if (!isDefaultRemote || remoteEditedRow || !lv || lv === "No AMC" || lv === "Not confirmed" || lv === "Not set") {
          if (rv !== "" || remoteEditedRow) {
            nextVals[f] = rv;
            changed = true;
          } else {
            nextVals[f] = lv;
          }
        } else {
          nextVals[f] = lv;
        }
      } else {
        // Initial sync where local already has user edits: take remote if remote newer or local empty
        if (remoteNewer || (!lv && rv) || (!blankRemoteSubsidy && ((lv === "Not set" && rv !== "Not set") || (lv === "Not confirmed" && rv !== "Not confirmed") || (lv === "No AMC" && rv !== "No AMC")))) {
          nextVals[f] = rv;
          changed = true;
        } else {
          nextVals[f] = lv;
        }
      }
    }

    if (changed) {
      const matchedMember = nextVals.assignedName
        ? memberByName.get(String(nextVals.assignedName).trim().toLowerCase())
        : null;
      const assignedTo = nextVals.assignedName === localNorm.assignedName
        ? (match.assignedTo || (matchedMember ? matchedMember.id : null))
        : (matchedMember ? matchedMember.id : null);
      sitesToUpdate.push({
        id: match.id,
        siteCode: match.siteCode || rCode,
        ...nextVals,
        assignedTo,
        statusCode: statusCodeForAmcLabel(nextVals.amcStatus),
        sourceLabel: r.sourceLabel || match.sourceLabel || "Excel Sync",
        updatedAt: (remoteTs && remoteTs > nowIso) ? remoteTs : nowIso,
        updatedBy: r.updatedBy || match.updatedBy || "Excel Sync"
      });
    }
  }

  // Build unified lookup for task matching (includes newly queued sites!)
  const siteByIdAll = new Map();
  const siteByCodeAll = new Map();
  const siteByNameAll = new Map();
  for (const s of existingSites) {
    if (s.id) siteByIdAll.set(String(s.id), s);
    if (s.siteCode) siteByCodeAll.set(String(s.siteCode).trim().toUpperCase(), s);
    if (s.siteName) siteByNameAll.set(String(s.siteName).trim().toLowerCase(), s);
  }
  for (const s of sitesToInsert) {
    if (s.siteCode) siteByCodeAll.set(s.siteCode, s);
    if (s.siteName) siteByNameAll.set(s.siteName.toLowerCase(), s);
  }

  const taskById = new Map();
  const taskByNaturalKey = new Map();
  const taskNaturalKeys = (siteKey, t) => {
    const sk = String(siteKey || "").trim().toUpperCase();
    const tp = normalizeTaskTypeLabel(t.type || t.taskType);
    const dt = cleanDateCell(t.scheduledDate || t.plannedDate);
    const asg = normalizeAssignedSnapshot(t.assignedName || t.assigneeName).toLowerCase();
    const nt = String(t.notes || "").trim().toLowerCase();
    if (!sk || !dt) return [];
    const keys = [sk + "|" + tp + "|" + dt + "|" + asg + "|" + nt];
    if (nt) keys.push(sk + "|" + tp + "|" + dt + "|notes:" + nt);
    keys.push(sk + "|" + tp + "|" + dt + "|" + asg);
    return keys;
  };
  for (const t of existingTasks) {
    if (t.id) taskById.set(String(t.id), t);
    const siteRec = (t.siteId && siteByIdAll.get(String(t.siteId)))
      || (t.siteCode && siteByCodeAll.get(String(t.siteCode).trim().toUpperCase()));
    const sKey = (siteRec && siteRec.siteCode) || t.siteCode || t.siteId;
    for (const nk of taskNaturalKeys(sKey, t)) {
      if (!taskByNaturalKey.has(nk)) taskByNaturalKey.set(nk, t);
    }
  }
  const deletedTaskSet = new Set(Array.isArray(config.deletedTaskIds) ? config.deletedTaskIds : []);
  const prevTaskSnap = (isManualImport && config.lastExportedTaskSnapshot && typeof config.lastExportedTaskSnapshot === "object")
    ? config.lastExportedTaskSnapshot
    : ((config.lastSyncedTaskSnapshot && typeof config.lastSyncedTaskSnapshot === "object")
      ? config.lastSyncedTaskSnapshot
      : null);

  const tasksToInsert = [];
  const tasksToUpdate = [];
  let skippedDeletedTasks = 0;

  const remoteTasks = Array.isArray(remoteParsed.tasks) ? remoteParsed.tasks : [];
  for (const rt of remoteTasks) {
    const targetSiteForMatch = (rt.siteCode && siteByCodeAll.get(rt.siteCode))
      || (rt.siteName && siteByNameAll.get(rt.siteName.toLowerCase()));
    const naturalSiteKey = (targetSiteForMatch && (targetSiteForMatch.siteCode || targetSiteForMatch.id)) || rt.siteCode || "";
    let existingTask = rt.id ? taskById.get(rt.id) : null;
    if (!existingTask && !rt.id && naturalSiteKey) {
      for (const nk of taskNaturalKeys(naturalSiteKey, rt)) {
        if (taskByNaturalKey.has(nk)) { existingTask = taskByNaturalKey.get(nk); break; }
      }
    }
    if (!existingTask) {
      const nksForDelete = naturalSiteKey ? taskNaturalKeys(naturalSiteKey, rt) : [];
      const isTombstonedByNk = !isManualImport && nksForDelete.some((nk) => deletedTaskSet.has("nk:" + nk));
      if (isTombstonedByNk || (rt.id && (deletedTaskSet.has(rt.id) || (!isPullMode && !isManualImport && prevTaskSnap && prevTaskSnap[rt.id])))) {
        skippedDeletedTasks += 1;
        continue;
      }
      const targetSite = targetSiteForMatch;
      if (!targetSite) continue;
      // Only create open/scheduled/hold tasks from Excel (completed tasks require immutable work entry)
      const safeStatus = rt.status === "done" ? "scheduled" : rt.status;
      const matchedMember = rt.assignedName ? memberByName.get(rt.assignedName.trim().toLowerCase()) : null;
      const queued = {
        ...rt,
        siteId: targetSite.id || "",
        siteCode: targetSite.siteCode || rt.siteCode || "",
        siteName: targetSite.siteName || rt.siteName || "",
        status: safeStatus,
        assigneeId: matchedMember ? matchedMember.id : null,
        assigneeName: rt.assignedName || (matchedMember ? matchedMember.name : "Unassigned")
      };
      tasksToInsert.push(queued);
      if (!rt.id && naturalSiteKey) {
        for (const nk of taskNaturalKeys(naturalSiteKey, queued)) {
          if (!taskByNaturalKey.has(nk)) taskByNaturalKey.set(nk, queued);
        }
      }
      continue;
    }
    if (!existingTask.id) continue;

    if (String(existingTask.status || "").toLowerCase() === "done") continue;
    const baseT = prevTaskSnap ? (prevTaskSnap[existingTask.id] || null) : null;
    const localT = taskSnapshotEntry(existingTask);
    const remoteT = taskSnapshotEntry(rt);
    const localEdited = Boolean(lastSyncedAt && existingTask.updatedAt && existingTask.updatedAt > lastSyncedAt);
    const remoteTs = String(rt.updatedAt || "");
    const effectiveTaskRemoteTs = (remoteTs && (!lastSyncedAt || remoteTs > lastSyncedAt))
      ? remoteTs
      : ((remoteFileTs && (!lastSyncedAt || remoteFileTs > lastSyncedAt)) ? remoteFileTs : remoteTs);
    const remoteNewer = Boolean(effectiveTaskRemoteTs && existingTask.updatedAt && effectiveTaskRemoteTs > existingTask.updatedAt);

    let nextTask = null;
    if (baseT) {
      const merged = {};
      let tChanged = false;
      for (const f of ["type", "scheduledDate", "assignedName", "status", "holdReason", "notes"]) {
        const lv = localT[f];
        const rv = remoteT[f];
        if (lv === rv) { merged[f] = lv; continue; }
        const bv = baseT[f];
        const lc = lv !== bv;
        const rc = rv !== bv;
        if (isPullMode) {
          merged[f] = (f === "status" && rv === "done") ? lv : rv;
          if (merged[f] !== lv) tChanged = true;
        } else if (!lc && rc) {
          merged[f] = f === "status" && rv === "done" ? lv : rv;
          if (merged[f] !== lv) tChanged = true;
        } else if (lc && !rc) {
          merged[f] = lv;
        } else if (remoteNewer && !(f === "status" && rv === "done")) {
          merged[f] = rv;
          tChanged = true;
        } else {
          merged[f] = lv;
        }
      }
      if (tChanged) nextTask = merged;
    } else if (isPullMode || !localEdited || remoteNewer) {
      const safeStatus = remoteT.status === "done" ? localT.status : remoteT.status;
      if (
        remoteT.type !== localT.type ||
        remoteT.scheduledDate !== localT.scheduledDate ||
        remoteT.assignedName !== localT.assignedName ||
        safeStatus !== localT.status ||
        remoteT.holdReason !== localT.holdReason ||
        remoteT.notes !== localT.notes
      ) {
        nextTask = { ...remoteT, status: safeStatus };
      }
    }
    if (nextTask) {
      const matchedMember = nextTask.assignedName ? memberByName.get(nextTask.assignedName.trim().toLowerCase()) : null;
      tasksToUpdate.push({
        id: existingTask.id,
        taskType: nextTask.type,
        plannedDate: nextTask.scheduledDate || existingTask.plannedDate || nowIso.slice(0, 10),
        assigneeId: nextTask.assignedName === localT.assignedName ? (existingTask.assigneeId || (matchedMember ? matchedMember.id : null)) : (matchedMember ? matchedMember.id : null),
        assigneeName: nextTask.assignedName || "Unassigned",
        status: nextTask.status,
        holdReason: nextTask.holdReason,
        notes: nextTask.notes
      });
    }
  }

  return {
    sitesToInsert,
    sitesToUpdate,
    tasksToInsert,
    tasksToUpdate,
    skippedDeletedSites,
    skippedDeletedTasks,
    added: sitesToInsert.length,
    updated: sitesToUpdate.length,
    tasksAdded: tasksToInsert.length,
    tasksUpdated: tasksToUpdate.length
  };
}

export function buildAmcWorkbookRows({ sites = [], tasks = [], workEntries = [], auditLogs = [], members = [] }) {
  const siteRows = [
    ["Sr No", "Site Code", "Site Name", "Customer", "Phone", "Location", "Capacity (kWp)", "Subsidy", "AMC Status", "AMC Start", "AMC End", "Service Scope", "Visit Frequency", "Last Visit", "Next Visit", "Visits Count", "Assigned To", "Remarks", "Source", "Updated At", "Updated By", "ID"]
  ];
  const assignedCountByName = new Map();
  const assignedCountById = new Map();
  sites.forEach((s, idx) => {
    const an = String(s.assignedName || "").trim().toLowerCase();
    const aid = String(s.assignedTo || "").trim();
    if (an && an !== "unassigned") assignedCountByName.set(an, (assignedCountByName.get(an) || 0) + 1);
    if (aid) assignedCountById.set(aid, (assignedCountById.get(aid) || 0) + 1);
    siteRows.push([
      idx + 1,
      s.siteCode || "",
      s.siteName || "",
      s.customerName || "",
      s.phone || "",
      s.location || "",
      s.capacityKw || "",
      s.subsidy || "Non-subsidy",
      s.amcStatus || "No AMC",
      s.startDate || "",
      s.endDate || "",
      s.serviceScope || "Not confirmed",
      s.visitFreq || "Not set",
      s.lastServiceAt || "",
      s.nextServiceAt || "",
      Number(s.visitCount || 0),
      s.assignedName || "",
      s.remarks || s.notes || "",
      s.sourceLabel || "",
      s.updatedAt || "",
      s.updatedBy || "",
      s.id || ""
    ]);
  });

  const memberRows = [
    ["Sr No", "Team Member", "Role", "Department", "Email", "Phone", "Status", "Sites Assigned", "Joined On", "Last Seen"]
  ];
  members.forEach((m, idx) => {
    const mName = String(m.name || "").trim();
    const cnt = (m.id && assignedCountById.get(String(m.id))) || (mName && assignedCountByName.get(mName.toLowerCase())) || 0;
    memberRows.push([
      idx + 1,
      mName,
      m.role || "",
      m.department || "",
      m.email || "",
      m.phone || "",
      m.status || (m.active === false ? "Inactive" : "Active"),
      cnt,
      cleanDateCell(m.joinedOn || m.createdAt || m.created_at),
      cleanDateCell(m.lastSeen || m.lastSeenAt || m.last_seen_at || "")
    ]);
  });

  const taskRows = [
    ["Sr No", "Task ID", "Site Code", "Site Name", "Location", "Customer", "Type", "Scheduled Date", "Assigned Engineer", "Status", "Hold Reason", "Started At", "Completed At", "Updated At", "Updated By", "Notes"]
  ];
  tasks.forEach((t, idx) => {
    taskRows.push([
      idx + 1,
      t.id || "", t.siteCode || "", t.siteName || "", t.location || "", t.customerName || "",
      t.type || t.taskType || "Cleaning", t.scheduledDate || t.plannedDate || "", t.assignedName || t.assigneeName || "",
      t.status || "Scheduled", t.holdReason || "", t.startedAt || "", t.completedAt || "",
      t.updatedAt || "", t.lastByName || t.updatedBy || "", t.notes || ""
    ]);
  });

  const workRows = [
    ["Sr No", "Entry ID", "Task ID", "Site Code", "Site Name", "Action", "Summary", "Hold Reason", "Module Cleaning", "Inverter & String", "ACDB / DCDB", "Earthing & Structure", "Photos Count", "Recorded By", "Timestamp"]
  ];
  workEntries.forEach((w, idx) => {
    const chk = w.checklist && typeof w.checklist === "object" ? w.checklist : {};
    /* The work list arrives without the photos themselves; it carries their number. */
    const photoCount = Number(w.photoCount) || (Array.isArray(w.photos) ? w.photos.length : 0);
    workRows.push([
      idx + 1,
      w.id || "", w.taskId || "", w.siteCode || "", w.siteName || "", w.action || "",
      w.summary || "", w.holdReason || "", chk.modules || "", chk.inverter || "",
      chk.acdb || "", chk.earthing || "", photoCount, w.byName || "", w.at || ""
    ]);
  });

  const auditRows = [
    ["Sr No", "Timestamp", "User", "Role", "Entity", "Summary", "Details"]
  ];
  auditLogs.forEach((a, idx) => {
    auditRows.push([idx + 1, a.at || "", a.byName || "", a.byRole || "", a.entity || "", a.summary || "", a.details || ""]);
  });

  return { siteRows, memberRows, taskRows, workRows, auditRows };
}

/* --------------------------------------------------------------------------
   Minimal pure-JS ZIP reader/writer + Non-Destructive OOXML Worksheet Patcher
   Preserves Overview formulas, theme, conditional formatting, dataValidations,
   column widths, and styles inside KTM-AMC-Sites-backend-system.xlsx.
   -------------------------------------------------------------------------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32Bytes(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i += 1) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function readU16(b, o) { return b[o] | (b[o + 1] << 8); }
function readU32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
function writeU16(b, o, v) { b[o] = v & 0xff; b[o + 1] = (v >>> 8) & 0xff; }
function writeU32(b, o, v) { b[o] = v & 0xff; b[o + 1] = (v >>> 8) & 0xff; b[o + 2] = (v >>> 16) & 0xff; b[o + 3] = (v >>> 24) & 0xff; }

function parseZipEntries(inputBytes) {
  const b = bytesOf(inputBytes);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65558); i -= 1) {
    if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("INVALID_ZIP_EOCD");
  const cdCount = readU16(b, eocd + 10);
  const cdOffset = readU32(b, eocd + 16);
  const td = new TextDecoder();
  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < cdCount; i += 1) {
    if (readU32(b, pos) !== 0x02014b50) throw new Error("INVALID_ZIP_CD");
    const method = readU16(b, pos + 10);
    const modTime = readU16(b, pos + 12);
    const modDate = readU16(b, pos + 14);
    const compSize = readU32(b, pos + 20);
    const nameLen = readU16(b, pos + 28);
    const extraLen = readU16(b, pos + 30);
    const commentLen = readU16(b, pos + 32);
    const externalAttr = readU32(b, pos + 38);
    const lfhOffset = readU32(b, pos + 42);
    const name = td.decode(b.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;
    if (readU32(b, lfhOffset) !== 0x04034b50) throw new Error("INVALID_ZIP_LFH");
    const lNameLen = readU16(b, lfhOffset + 26);
    const lExtraLen = readU16(b, lfhOffset + 28);
    const dataStart = lfhOffset + 30 + lNameLen + lExtraLen;
    const compSlice = b.subarray(dataStart, dataStart + compSize);
    const rawData = method === 0 ? new Uint8Array(compSlice) : new Uint8Array(inflateRawSync(compSlice));
    entries.push({ name, data: rawData, modTime, modDate, externalAttr });
  }
  return entries;
}

function buildZipEntries(entries) {
  const te = new TextEncoder();
  const parts = [];
  const cdParts = [];
  let offset = 0;
  for (const e of entries) {
    const nameBytes = te.encode(e.name);
    const raw = e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data);
    const crc = crc32Bytes(raw);
    const useDeflate = raw.length > 0;
    const comp = useDeflate ? new Uint8Array(deflateRawSync(raw, { level: 6 })) : raw;
    const method = useDeflate ? 8 : 0;
    const modTime = e.modTime || 0;
    const modDate = e.modDate || 0x5421;
    const extAttr = e.externalAttr || 0;

    const lfh = new Uint8Array(30 + nameBytes.length);
    writeU32(lfh, 0, 0x04034b50);
    writeU16(lfh, 4, 20);
    writeU16(lfh, 6, 0x0800); // UTF-8
    writeU16(lfh, 8, method);
    writeU16(lfh, 10, modTime);
    writeU16(lfh, 12, modDate);
    writeU32(lfh, 14, crc);
    writeU32(lfh, 18, comp.length);
    writeU32(lfh, 22, raw.length);
    writeU16(lfh, 26, nameBytes.length);
    writeU16(lfh, 28, 0);
    lfh.set(nameBytes, 30);

    parts.push(lfh, comp);

    const cd = new Uint8Array(46 + nameBytes.length);
    writeU32(cd, 0, 0x02014b50);
    writeU16(cd, 4, 20);
    writeU16(cd, 6, 20);
    writeU16(cd, 8, 0x0800);
    writeU16(cd, 10, method);
    writeU16(cd, 12, modTime);
    writeU16(cd, 14, modDate);
    writeU32(cd, 16, crc);
    writeU32(cd, 20, comp.length);
    writeU32(cd, 24, raw.length);
    writeU16(cd, 28, nameBytes.length);
    writeU16(cd, 30, 0);
    writeU16(cd, 32, 0);
    writeU16(cd, 34, 0);
    writeU16(cd, 36, 0);
    writeU32(cd, 38, extAttr);
    writeU32(cd, 42, offset);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += lfh.length + comp.length;
  }
  const cdSize = cdParts.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array(22);
  writeU32(eocd, 0, 0x06054b50);
  writeU16(eocd, 4, 0);
  writeU16(eocd, 6, 0);
  writeU16(eocd, 8, entries.length);
  writeU16(eocd, 10, entries.length);
  writeU32(eocd, 12, cdSize);
  writeU32(eocd, 16, offset);
  writeU16(eocd, 20, 0);

  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of parts) { out.set(part, p); p += part.length; }
  for (const part of cdParts) { out.set(part, p); p += part.length; }
  out.set(eocd, p);
  return out;
}

function xmlEscape(v) {
  return String(v == null ? "" : v)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function colIdxToLetter(idx) {
  let n = idx + 1;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function dateStrToExcelSerial(dateStr) {
  const m = String(dateStr || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 86400000) + 25569 + 0.5;
}

function getXmlAttr(tag, attrName) {
  const re = new RegExp(`(?:^|\\s)${attrName}="([^"]*)"`);
  const m = String(tag || "").match(re);
  return m ? m[1] : "";
}

function extractColStylesFromRow(rowXml, colCount) {
  const styles = new Array(colCount).fill("20");
  if (!rowXml) return styles;
  const cells = rowXml.matchAll(/<c\b[^>]*>/g);
  for (const m of cells) {
    const tag = m[0];
    const rAttr = getXmlAttr(tag, "r");
    const sAttr = getXmlAttr(tag, "s");
    const refMatch = rAttr.match(/^([A-Z]+)\d+$/);
    if (!refMatch || !sAttr) continue;
    let idx = 0;
    for (let i = 0; i < refMatch[1].length; i += 1) idx = idx * 26 + (refMatch[1].charCodeAt(i) - 64);
    idx -= 1;
    if (idx >= 0 && idx < colCount) styles[idx] = sAttr;
  }
  return styles;
}

function patchWorksheetXml(xmlStr, rows, colTypes = {}, minVisualRows = 2) {
  let sdOpenMatch = xmlStr.match(/<sheetData(?:\s[^>]*)?>/);
  let sdCloseIdx = xmlStr.indexOf("</sheetData>");
  let sheetDataInner = "";
  let beforeSd = "";
  let afterSd = "";
  if (sdOpenMatch && sdCloseIdx >= 0) {
    const openIdx = sdOpenMatch.index;
    beforeSd = xmlStr.slice(0, openIdx);
    sheetDataInner = xmlStr.slice(openIdx + sdOpenMatch[0].length, sdCloseIdx);
    afterSd = xmlStr.slice(sdCloseIdx + "</sheetData>".length);
  } else {
    const selfClose = xmlStr.match(/<sheetData(?:\s[^>]*)?\/>/);
    if (!selfClose) return xmlStr;
    beforeSd = xmlStr.slice(0, selfClose.index);
    afterSd = xmlStr.slice(selfClose.index + selfClose[0].length);
  }
  const existingRowMatches = sheetDataInner.match(/<row\b[^>]*>[\s\S]*?<\/row>/g) || [];
  const existingHeaderXml = existingRowMatches[0] || "";
  const colCount = rows[0] ? rows[0].length : 1;
  const existingHdrCellCount = existingHeaderXml ? (existingHeaderXml.match(/<c\b/g) || []).length : 0;
  const headerMatchesCols = Boolean(existingHeaderXml && existingHdrCellCount >= colCount);
  const evenStyles = extractColStylesFromRow(existingRowMatches[1], colCount);
  const oddStyles = existingRowMatches[2]
    ? extractColStylesFromRow(existingRowMatches[2], colCount)
    : evenStyles.slice();

  const rowChunks = [];
  if (headerMatchesCols) {
    rowChunks.push(existingHeaderXml);
  } else if (rows[0]) {
    const hdrStyles = extractColStylesFromRow(existingHeaderXml, colCount);
    const fallbackHdrStyle = hdrStyles.find(Boolean) || "0";
    const hdrCells = rows[0].map((v, c) =>
      `<c r="${colIdxToLetter(c)}1" s="${hdrStyles[c] || fallbackHdrStyle}" t="inlineStr"><is><t>${xmlEscape(v)}</t></is></c>`
    ).join("");
    rowChunks.push(`<row r="1" ht="34" customHeight="1" spans="1:${colCount}">${hdrCells}</row>`);
  }

  const totalRows = Math.max(rows.length, minVisualRows);
  for (let rIdx = 1; rIdx < totalRows; rIdx += 1) {
    const excelRow = rIdx + 1;
    const isEven = (excelRow % 2) === 0;
    const baseStyles = isEven ? evenStyles : oddStyles;
    const rowVals = rIdx < rows.length ? rows[rIdx] : null;
    const cells = [];
    for (let c = 0; c < colCount; c += 1) {
      const ref = colIdxToLetter(c) + excelRow;
      let styleId = baseStyles[c] || (isEven ? "20" : "29");
      const val = rowVals ? rowVals[c] : "";
      const cType = colTypes[c] || "text";
      if (val === "" || val == null) {
        cells.push(`<c r="${ref}" s="${styleId}"/>`);
        continue;
      }
      if (cType === "number") {
        const stripped = typeof val === "number" ? String(val) : String(val).replace(/\bkwp?\b/gi, "").trim();
        const isPureNum = typeof val === "number" || /^-?\d+(?:\.\d+)?$/.test(stripped);
        const cleaned = isPureNum ? Number(stripped) : NaN;
        if (isPureNum && Number.isFinite(cleaned)) {
          cells.push(`<c r="${ref}" s="${styleId}"><v>${cleaned}</v></c>`);
          continue;
        }
      } else if (cType === "date") {
        const serial = dateStrToExcelSerial(val);
        if (serial !== null) {
          if (evenStyles[c] === "22" || (colTypes.dateStyle && c in colTypes)) styleId = colTypes.dateStyle || styleId;
          cells.push(`<c r="${ref}" s="${styleId}"><v>${serial}</v></c>`);
          continue;
        }
      }
      cells.push(`<c r="${ref}" s="${styleId}" t="inlineStr"><is><t>${xmlEscape(val)}</t></is></c>`);
    }
    rowChunks.push(`<row r="${excelRow}" ht="18" customHeight="1" spans="1:${colCount}">${cells.join("")}</row>`);
  }

  const lastCol = colIdxToLetter(colCount - 1);
  let out = beforeSd + "<sheetData>" + rowChunks.join("") + "</sheetData>" + afterSd;
  out = out.replace(/<dimension\b[^>]*\bref="[^"]*"[^>]*\/?>/, `<dimension ref="A1:${lastCol}${totalRows}"/>`);
  // Expand conditionalFormatting & dataValidation ranges cleanly if data exceeds template limit
  out = out.replace(/sqref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g, (_, c1, r1, c2, r2) => {
    const newEnd = Math.max(Number(r2) || 100, totalRows + 20);
    return `sqref="${c1}${r1}:${c2}${newEnd}"`;
  });
  return out;
}

function addDaysIso(isoDate, days) {
  const m = String(isoDate || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "";
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + days * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

function patchOverviewCachedValues(xmlStr, data = {}) {
  const sites = Array.isArray(data.sites) ? data.sites : [];
  const members = Array.isArray(data.members) ? data.members : [];
  const todayStr = new Date().toISOString().slice(0, 10);
  const in45Str = addDaysIso(todayStr, 45);
  const totalSites = sites.length;
  let active = 0, verify = 0, expired = 0, paused = 0, noAmc = 0;
  let totalKw = 0, totalVisits = 0;
  let endDue45 = 0, ended = 0, nextDue45 = 0, overdue = 0, unassigned = 0;

  for (const s of sites) {
    const st = normalizeAmcStatusLabel(s.amcStatus);
    if (st === "Active") active += 1;
    else if (st === "Needs verification") verify += 1;
    else if (st === "Expired") expired += 1;
    else if (st === "Paused") paused += 1;
    else noAmc += 1;

    const kwNorm = normalizeCapacitySnapshot(s.capacityKw);
    const kwNum = Number(kwNorm);
    if (kwNorm !== "" && Number.isFinite(kwNum)) totalKw += kwNum;
    totalVisits += Math.max(0, Number(s.visitCount || 0) || 0);

    const endD = cleanDateCell(s.endDate);
    if (endD) {
      if (endD >= todayStr && endD <= in45Str) endDue45 += 1;
      else if (endD < todayStr) ended += 1;
    }
    const nextD = cleanDateCell(s.nextServiceAt);
    if (nextD) {
      if (nextD >= todayStr && nextD <= in45Str) nextDue45 += 1;
      else if (nextD < todayStr) overdue += 1;
    }
    if (!normalizeAssignedSnapshot(s.assignedName)) unassigned += 1;
  }

  const share = (n) => (totalSites > 0 ? Math.round((n / totalSites) * 10000) / 10000 : 0);
  const cachedByRef = {
    B7: totalSites,
    D7: active,
    F7: noAmc,
    H7: verify,
    B10: Math.round(totalKw * 100) / 100,
    D10: totalVisits,
    F10: nextDue45,
    H10: members.filter((m) => String(m.name || "").trim()).length,
    C14: active, D14: share(active),
    C15: verify, D15: share(verify),
    C16: expired, D16: share(expired),
    C17: paused, D17: share(paused),
    C18: noAmc, D18: share(noAmc),
    I14: endDue45,
    I15: ended,
    I16: nextDue45,
    I17: overdue,
    I18: unassigned
  };

  let out = xmlStr;
  for (const [ref, val] of Object.entries(cachedByRef)) {
    const re = new RegExp(`(<c\\b[^>]*\\br="${ref}"[^>]*><f(?:\\s[^>]*)?>[\\s\\S]*?<\\/f>)(?:<v>[\\s\\S]*?<\\/v>)?(<\\/c>)`);
    out = out.replace(re, `$1<v>${val}</v>$2`);
  }
  return out;
}

export function patchAmcWorkbookBytes(templateBytes, data) {
  const entries = parseZipEntries(templateBytes);
  const td = new TextDecoder();
  const te = new TextEncoder();
  const byName = new Map(entries.map((e) => [e.name, e]));
  const wbEntry = byName.get("xl/workbook.xml");
  const relsEntry = byName.get("xl/_rels/workbook.xml.rels");
  if (!wbEntry || !relsEntry) return buildAmcWorkbookBytes(data);

  const wbXml = td.decode(wbEntry.data);
  const relsXml = td.decode(relsEntry.data);
  const relTarget = new Map();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const rid = getXmlAttr(m[0], "Id");
    const tgt = getXmlAttr(m[0], "Target");
    if (rid && tgt) relTarget.set(rid, tgt.replace(/^\/+/, ""));
  }
  const sheetPathByName = new Map();
  for (const m of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const rawName = getXmlAttr(m[0], "name");
    const rid = getXmlAttr(m[0], "r:id");
    if (!rawName || !rid) continue;
    const name = rawName.replace(/&amp;/g, "&");
    const tgt = relTarget.get(rid);
    if (tgt) sheetPathByName.set(normalizeKey(name), tgt.startsWith("xl/") ? tgt : "xl/" + tgt);
  }

  const { siteRows, memberRows, taskRows, workRows, auditRows } = buildAmcWorkbookRows(data || {});

  // Detect date style id from xl/styles.xml (e.g. numFmtId="165" -> s="22")
  let dateStyleId = "22";
  const stylesEntry = byName.get("xl/styles.xml");
  if (stylesEntry) {
    const stylesXml = td.decode(stylesEntry.data);
    const xfsMatch = stylesXml.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/);
    if (xfsMatch) {
      const xfs = xfsMatch[1].match(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g) || [];
      const foundIdx = xfs.findIndex((x) => /numFmtId="(?:14|165)"/.test(x));
      if (foundIdx >= 0) dateStyleId = String(foundIdx);
    }
  }

  const patches = [
    {
      keys: ["SITES MASTER", "SITES", "AMC SITES"],
      rows: siteRows,
      colTypes: { 0: "number", 6: "number", 9: "date", 10: "date", 13: "date", 14: "date", 15: "number", dateStyle: dateStyleId },
      minRows: siteRows.length
    },
    {
      keys: ["TEAM MEMBERS", "TEAM"],
      rows: memberRows,
      colTypes: { 0: "number", 7: "number" },
      minRows: 16
    },
    {
      keys: ["VISITS CLEANING", "VISITS AND CLEANING", "TASKS"],
      rows: taskRows,
      colTypes: { 0: "number" },
      minRows: 30
    },
    {
      keys: ["WORK PHOTO LOG", "WORK LOG"],
      rows: workRows,
      colTypes: { 0: "number", 12: "number" },
      minRows: 30
    },
    {
      keys: ["AUDIT TRAIL", "AUDIT"],
      rows: auditRows,
      colTypes: { 0: "number" },
      minRows: 30
    }
  ];

  for (const p of patches) {
    let targetPath = "";
    for (const k of p.keys) {
      if (sheetPathByName.has(k)) { targetPath = sheetPathByName.get(k); break; }
    }
    if (targetPath && byName.has(targetPath)) {
      const entry = byName.get(targetPath);
      const xml = td.decode(entry.data);
      entry.data = te.encode(patchWorksheetXml(xml, p.rows, p.colTypes, p.minRows));
    }
  }

  const overviewPath = sheetPathByName.get("OVERVIEW");
  if (overviewPath && byName.has(overviewPath)) {
    const ovEntry = byName.get(overviewPath);
    ovEntry.data = te.encode(patchOverviewCachedValues(td.decode(ovEntry.data), data || {}));
  }

  const coreEntry = byName.get("docProps/core.xml");
  if (coreEntry) {
    const nowStamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const coreXml = td.decode(coreEntry.data).replace(
      /(<dcterms:modified\b[^>]*>)[^<]*(<\/dcterms:modified>)/,
      `$1${nowStamp}$2`
    );
    coreEntry.data = te.encode(coreXml);
  }

  // Ensure workbook recalculates Overview KPI formulas on open
  const nextWbXml = wbXml.includes("fullCalcOnLoad")
    ? wbXml
    : wbXml.replace(/<calcPr\b/, '<calcPr fullCalcOnLoad="1"');
  wbEntry.data = te.encode(nextWbXml);

  return buildZipEntries(entries);
}

export function buildAmcWorkbookBytes(data) {
  const { siteRows, memberRows, taskRows, workRows, auditRows } = buildAmcWorkbookRows(data || {});
  const wb = XLSX.utils.book_new();
  const makeSheet = (rows, widths) => {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    if (Array.isArray(widths)) ws["!cols"] = widths.map((wch) => ({ wch }));
    return ws;
  };
  const overviewWs = XLSX.utils.aoa_to_sheet([
    ["KTM Energy Experts — AMC & Solar O&M Master"],
    ["Metric", "Formula Value"],
    ["Total Sites", { f: "COUNTA('Sites Master'!B2:B1000)" }],
    ["Active AMC Sites", { f: "COUNTIF('Sites Master'!I2:I1000,\"Active\")" }],
    ["No AMC Sites", { f: "COUNTIF('Sites Master'!I2:I1000,\"No AMC\")" }],
    ["Needs Verification", { f: "COUNTIF('Sites Master'!I2:I1000,\"Needs verification\")" }],
    ["Total Capacity (kWp)", { f: "ROUND(SUM('Sites Master'!G2:G1000),2)" }],
    ["Total Completed Visits", { f: "SUM('Sites Master'!P2:P1000)" }],
    ["Team Members", { f: "COUNTA('Team Members'!B2:B200)" }]
  ]);
  overviewWs["!cols"] = [{ wch: 28 }, { wch: 18 }];
  XLSX.utils.book_append_sheet(wb, overviewWs, "Overview");
  XLSX.utils.book_append_sheet(wb, makeSheet(siteRows, [7, 11, 34, 22, 16, 18, 13, 14, 15, 13, 13, 22, 14, 13, 13, 12, 18, 34, 14, 20, 16, 16]), "Sites Master");
  XLSX.utils.book_append_sheet(wb, makeSheet(memberRows, [7, 24, 12, 18, 26, 15, 12, 14, 13, 13]), "Team Members");
  XLSX.utils.book_append_sheet(wb, makeSheet(taskRows, [7, 16, 11, 28, 18, 20, 12, 14, 18, 14, 24, 20, 20, 20, 16, 28]), "Visits & Cleaning");
  XLSX.utils.book_append_sheet(wb, makeSheet(workRows, [7, 16, 16, 11, 28, 12, 34, 22, 18, 18, 18, 18, 12, 18, 20]), "Work & Photo Log");
  XLSX.utils.book_append_sheet(wb, makeSheet(auditRows, [7, 22, 18, 14, 24, 36, 40]), "Audit Trail");
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" });
  return new Uint8Array(out);
}

function isAllowedGoogleDownloadUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    return u.protocol === "https:" && (
      u.hostname === "docs.google.com" ||
      u.hostname === "drive.google.com" ||
      u.hostname === "drive.usercontent.google.com" ||
      u.hostname === "www.googleapis.com" ||
      u.hostname.endsWith(".googleusercontent.com")
    );
  } catch (_) {
    return false;
  }
}

async function fetchPublicGoogleAmcBytes(fileId, fetchImpl) {
  const candidates = [
    "https://drive.google.com/uc?export=download&id=" + encodeURIComponent(fileId),
    "https://docs.google.com/spreadsheets/d/" + encodeURIComponent(fileId) + "/export?format=xlsx"
  ];
  const noCacheHeaders = { "Cache-Control": "no-cache", Pragma: "no-cache" };
  let lastRes = null;
  for (const startUrl of candidates) {
    try {
      let res = await fetchImpl(startUrl, { headers: noCacheHeaders, signal: abortAfter(15000), redirect: "manual" });
      let hops = 0;
      while (res && res.status >= 300 && res.status < 400 && hops < 5) {
        const loc = res.headers.get("location");
        if (!loc || !isAllowedGoogleDownloadUrl(loc)) { res = null; break; }
        res = await fetchImpl(loc, { headers: noCacheHeaders, signal: abortAfter(15000), redirect: "manual" });
        hops += 1;
      }
      if (!res || !res.ok) continue;
      const ctype = String(res.headers.get("content-type") || "").toLowerCase();
      if (ctype.includes("text/html")) continue;
      const bytes = await boundedArrayBuffer(res, AMC_SYNC_MAX_BYTES);
      const parsed = parseAmcWorkbook(bytes);
      lastRes = { res, bytes, parsed };
      break;
    } catch (_) {
      // Try next candidate
    }
  }
  return lastRes;
}

export async function fetchAmcRemoteWorkbook(config, env = {}, options = {}) {
  const fileId = String((config && config.fileId) || "").trim();
  if (!/^[A-Za-z0-9_-]{12,200}$/.test(fileId)) throw catalogError("AMC_EXCEL_SOURCE_INVALID");
  const fetchImpl = options.fetch || fetch;
  let sa = null;
  if (env && env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON) {
    try { sa = JSON.parse(String(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON)); } catch (_) { sa = null; }
  }
  if (sa) {
    try {
      const token = await serviceAccountToken(sa, fetchImpl, DRIVE_SCOPE);
      const headers = { Authorization: "Bearer " + token, "Cache-Control": "no-cache", Pragma: "no-cache" };
      const metaUrl = new URL("/drive/v3/files/" + encodeURIComponent(fileId), GOOGLE_API_ORIGIN);
      metaUrl.searchParams.set("supportsAllDrives", "true");
      metaUrl.searchParams.set("fields", "id,name,mimeType,modifiedTime,md5Checksum,size");
      let metaRes;
      try { metaRes = await fetchImpl(metaUrl.toString(), { headers, signal: abortAfter(10000), redirect: "manual" }); }
      catch (_) { throw catalogError("EXCEL_DRIVE_UNAVAILABLE"); }
      if (metaRes.status === 404 || metaRes.status === 403) throw catalogError("EXCEL_DRIVE_FILE_UNAVAILABLE");
      if (!metaRes.ok) throw catalogError("EXCEL_DRIVE_UNAVAILABLE");
      const meta = await metaRes.json();
      const isGoogleSheet = meta.mimeType === "application/vnd.google-apps.spreadsheet";
      const sheetChecksum = meta.md5Checksum || (isGoogleSheet && meta.modifiedTime ? ("gsheet:" + meta.modifiedTime) : "");
      if (options.metaOnly) {
        return {
          metaOnly: true,
          fileId,
          fileName: meta.name || "",
          mimeType: meta.mimeType || "",
          modifiedTime: meta.modifiedTime || "",
          remoteChecksum: sheetChecksum || meta.modifiedTime || "",
          usedServiceAccount: true
        };
      }
      const dlUrl = isGoogleSheet
        ? new URL("/drive/v3/files/" + encodeURIComponent(fileId) + "/export?mimeType=" + encodeURIComponent("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"), GOOGLE_API_ORIGIN)
        : new URL("/drive/v3/files/" + encodeURIComponent(fileId) + "?alt=media&supportsAllDrives=true", GOOGLE_API_ORIGIN);
      const fileRes = await fetchImpl(dlUrl.toString(), { headers, signal: abortAfter(20000), redirect: "manual" });
      if (!fileRes.ok) throw catalogError("EXCEL_DRIVE_FILE_UNAVAILABLE");
      const bytes = await boundedArrayBuffer(fileRes, AMC_SYNC_MAX_BYTES);
      const parsed = parseAmcWorkbook(bytes);
      const sha = createHash("sha256").update(bytes).digest("hex");
      return {
        fileId,
        fileName: meta.name || (isGoogleSheet ? "KTM AMC Master (Google Sheet)" : DEFAULT_AMC_DRIVE_FILE_NAME),
        mimeType: meta.mimeType || "",
        modifiedTime: meta.modifiedTime || "",
        remoteChecksum: sheetChecksum || sha,
        contentSha: sha,
        bytes,
        parsed,
        usedServiceAccount: true
      };
    } catch (err) {
      if (err && err.code === "EXCEL_DRIVE_UNAVAILABLE") throw err;
      if (options.metaOnly) throw err;
      // Fall through to link-shared download fallback when SA is not shared directly on file
      const pub = await fetchPublicGoogleAmcBytes(fileId, fetchImpl);
      if (!pub) throw err;
      const sha = createHash("sha256").update(pub.bytes).digest("hex");
      return {
        fileId,
        fileName: (config && config.fileName) || DEFAULT_AMC_DRIVE_FILE_NAME,
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        modifiedTime: pub.res.headers.get("last-modified") || "",
        remoteChecksum: sha,
        bytes: pub.bytes,
        parsed: pub.parsed,
        usedServiceAccount: false
      };
    }
  }
  if (options.metaOnly) {
    // Public link cannot cheaply check head metadata without downloading; skip full download on background poll
    return {
      metaOnly: true,
      fileId,
      fileName: (config && config.fileName) || DEFAULT_AMC_DRIVE_FILE_NAME,
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      modifiedTime: "",
      remoteChecksum: "",
      usedServiceAccount: false
    };
  }
  const pub = await fetchPublicGoogleAmcBytes(fileId, fetchImpl);
  if (!pub) throw catalogError("EXCEL_DRIVE_FILE_UNAVAILABLE");
  const sha = createHash("sha256").update(pub.bytes).digest("hex");
  return {
    fileId,
    fileName: (config && config.fileName) || DEFAULT_AMC_DRIVE_FILE_NAME,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    modifiedTime: pub.res.headers.get("last-modified") || "",
    remoteChecksum: sha,
    bytes: pub.bytes,
    parsed: pub.parsed,
    usedServiceAccount: false
  };
}

export async function pushAmcWorkbookToGoogle(config, data, env = {}, options = {}) {
  const fileId = String((config && config.fileId) || "").trim();
  if (!/^[A-Za-z0-9_-]{12,200}$/.test(fileId)) return { pushed: false, reason: "NO_FILE_ID" };
  let sa = null;
  if (env && env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON) {
    try { sa = JSON.parse(String(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON)); } catch (_) { sa = null; }
  }
  if (!sa) return { pushed: false, reason: "NO_SERVICE_ACCOUNT" };
  const fetchImpl = options.fetch || fetch;
  let token;
  try {
    token = await serviceAccountToken(sa, fetchImpl, DRIVE_RW_SCOPE);
  } catch (_) {
    return { pushed: false, reason: "WRITE_SCOPE_UNAVAILABLE" };
  }
  const headers = { Authorization: "Bearer " + token };
  const metaUrl = new URL("/drive/v3/files/" + encodeURIComponent(fileId), GOOGLE_API_ORIGIN);
  metaUrl.searchParams.set("supportsAllDrives", "true");
  metaUrl.searchParams.set("fields", "id,name,mimeType,modifiedTime,md5Checksum");
  const metaRes = await fetchImpl(metaUrl.toString(), { headers, signal: abortAfter(10000), redirect: "manual" });
  if (!metaRes.ok) return { pushed: false, reason: "DRIVE_META_FAILED" };
  const meta = await metaRes.json();
  if (meta.mimeType === "application/vnd.google-apps.spreadsheet") {
    const escapeSheetVal = (v) => {
      if (typeof v !== "string") return v == null ? "" : v;
      if (/^[+=@-]/.test(v)) return "'" + v;
      return v;
    };
    const sanitizeRows = (rows) => rows.map((row) => row.map(escapeSheetVal));
    const { siteRows, memberRows, taskRows, workRows, auditRows } = buildAmcWorkbookRows(data);
    const sheetInfoRes = await fetchImpl(SHEETS_API_ORIGIN + "/v4/spreadsheets/" + encodeURIComponent(fileId) + "?fields=sheets.properties.title", { headers, signal: abortAfter(10000), redirect: "manual" });
    if (!sheetInfoRes.ok) return { pushed: false, reason: "SHEETS_WRITE_FORBIDDEN" };
    const sheetInfo = await sheetInfoRes.json();
    const existingTitles = new Set((sheetInfo.sheets || []).map((s) => s.properties && s.properties.title));
    const missingOverview = !existingTitles.has("Overview");
    const addRequests = ["Overview", "Sites Master", "Team Members", "Visits & Cleaning", "Work & Photo Log", "Audit Trail"]
      .filter((t) => !existingTitles.has(t))
      .map((title) => ({ addSheet: { properties: { title } } }));
    if (addRequests.length) {
      await fetchImpl(SHEETS_API_ORIGIN + "/v4/spreadsheets/" + encodeURIComponent(fileId) + ":batchUpdate", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ requests: addRequests }),
        signal: abortAfter(10000),
        redirect: "manual"
      });
    }
    const valueRanges = [
      { range: "Sites Master!A1", values: sanitizeRows(siteRows) },
      { range: "Team Members!A1", values: sanitizeRows(memberRows) },
      { range: "Visits & Cleaning!A1", values: sanitizeRows(taskRows) },
      { range: "Work & Photo Log!A1", values: sanitizeRows(workRows) },
      { range: "Audit Trail!A1", values: sanitizeRows(auditRows) }
    ];
    if (missingOverview) {
      valueRanges.unshift({
        range: "Overview!A1",
        values: [
          ["KTM Energy Experts — AMC & Solar O&M Master", ""],
          ["Metric", "Formula Value"],
          ["Total Sites", "=COUNTA('Sites Master'!B2:B1000)"],
          ["Active AMC Sites", "=COUNTIF('Sites Master'!I2:I1000,\"Active\")"],
          ["No AMC Sites", "=COUNTIF('Sites Master'!I2:I1000,\"No AMC\")"],
          ["Needs Verification", "=COUNTIF('Sites Master'!I2:I1000,\"Needs verification\")"],
          ["Total Capacity (kWp)", "=ROUND(SUM('Sites Master'!G2:G1000),2)"],
          ["Total Completed Visits", "=SUM('Sites Master'!P2:P1000)"],
          ["Team Members", "=COUNTA('Team Members'!B2:B200)"]
        ]
      });
    }
    await fetchImpl(SHEETS_API_ORIGIN + "/v4/spreadsheets/" + encodeURIComponent(fileId) + "/values:batchClear", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        ranges: [
          "Sites Master!A2:Z2500",
          "Team Members!A2:Z500",
          "Visits & Cleaning!A2:Z4000",
          "Work & Photo Log!A2:Z4000",
          "Audit Trail!A2:Z4000"
        ]
      }),
      signal: abortAfter(10000),
      redirect: "manual"
    }).catch(() => null);
    const batchRes = await fetchImpl(SHEETS_API_ORIGIN + "/v4/spreadsheets/" + encodeURIComponent(fileId) + "/values:batchUpdate", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ valueInputOption: "USER_ENTERED", data: valueRanges }),
      signal: abortAfter(15000),
      redirect: "manual"
    });
    if (!batchRes.ok) return { pushed: false, reason: "SHEETS_BATCH_WRITE_FAILED" };
    const postMetaRes = await fetchImpl(metaUrl.toString(), { headers, signal: abortAfter(8000), redirect: "manual" }).catch(() => null);
    const postMeta = postMetaRes && postMetaRes.ok ? await postMetaRes.json().catch(() => ({})) : {};
    const postMod = postMeta.modifiedTime || new Date().toISOString();
    return {
      pushed: true,
      mode: "google_sheets_api",
      mimeType: meta.mimeType,
      modifiedTime: postMod,
      remoteChecksum: postMeta.md5Checksum || ("gsheet:" + postMod)
    };
  }
  let templateBytes = options.templateBytes || null;
  if (!templateBytes) {
    try {
      const dlUrl = new URL("/drive/v3/files/" + encodeURIComponent(fileId) + "?alt=media&supportsAllDrives=true", GOOGLE_API_ORIGIN);
      const tplRes = await fetchImpl(dlUrl.toString(), { headers, signal: abortAfter(15000), redirect: "manual" });
      if (tplRes.ok) templateBytes = await boundedArrayBuffer(tplRes, AMC_SYNC_MAX_BYTES);
    } catch (_) {
      templateBytes = null;
    }
  }
  let bytes;
  if (templateBytes) {
    try { bytes = patchAmcWorkbookBytes(templateBytes, data); }
    catch (_) { bytes = buildAmcWorkbookBytes(data); }
  } else {
    bytes = buildAmcWorkbookBytes(data);
  }
  const uploadUrl = GOOGLE_API_ORIGIN + "/upload/drive/v3/files/" + encodeURIComponent(fileId) +
    "?uploadType=media&supportsAllDrives=true&fields=id,name,mimeType,modifiedTime,md5Checksum";
  const upRes = await fetchImpl(uploadUrl, {
    method: "PATCH",
    headers: {
      ...headers,
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    },
    body: bytes,
    signal: abortAfter(20000),
    redirect: "manual"
  });
  if (!upRes.ok) return { pushed: false, reason: "DRIVE_UPLOAD_FORBIDDEN" };
  const upMeta = await upRes.json().catch(() => ({}));
  return {
    pushed: true,
    mode: "drive_media",
    mimeType: upMeta.mimeType || meta.mimeType || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    modifiedTime: upMeta.modifiedTime || new Date().toISOString(),
    remoteChecksum: upMeta.md5Checksum || ""
  };
}
