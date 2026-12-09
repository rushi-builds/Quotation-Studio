function abortAfter(ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  if (t && typeof t.unref === 'function') t.unref();
  return c.signal;
}
/* ============================================================================
   Quotation Studio — equipment catalogue sync (Google Drive .xlsm -> D1)
   ----------------------------------------------------------------------------
   Explicit data sync: POST /api/catalogue/sync reads the Excel
   workbook from Drive, extracts the three catalogue tables and stores
   them in D1. The app's built-in catalogue-data.js stays as the fallback.

   Column mappings retain extract_catalogue.ps1; named tables expand these
   legacy baseline row ranges:
     MODULE_DB   tblModule  rows 5..316,   cols 1..22
     INVERTER_DB tblInv     rows 6..145,   cols 1..23 (+ X..AC optimizer pairing)
     CABLE_DB    tblCable   rows 6..113,   cols 1..11
   The optimizer database is a fixed block below tblInv (title, header, rows,
   note). It is read by header detection, never by a hard-coded row number.
   ============================================================================ */
'use strict';

import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

export const KIND_SPECS = {
  modules:   { sheet: 'MODULE_DB',   from: 5,   to: 316 },
  inverters: { sheet: 'INVERTER_DB', from: 6,   to: 145 },
  cables:    { sheet: 'CABLE_DB',    from: 6,   to: 113 }
};

/* ---------------- selective xlsm (zip) & byte-level XML reader ----------------
   Cloudflare Workers Free Plan enforces a strict 10 ms CPU budget per request.
   Instead of inflating all ~140 ZIP entries (~8 MB including VBA & 2 MB BOM/
   Protection sheets) and running regexes over 7,000+ shared strings, we:
     1. Index the ZIP central directory without inflating anything (~0.2 ms).
     2. Inflate only workbook.xml, rels, sharedStrings.xml, the 3 sheet _rels/
        linked table XMLs, and the 3 product worksheet XMLs via native zlib.
     3. Index <si> byte offsets once and lazily decode only referenced strings.
     4. Scan worksheet bytes directly up to each table's max row & column. */

const UTF8_DECODER = new TextDecoder('utf-8');

function decodeXml(u8) { return UTF8_DECODER.decode(u8); }

function asciiOrUtf8(u8, start, end) {
  for (let i = start; i < end; i++) {
    if (u8[i] >= 128) return UTF8_DECODER.decode(u8.subarray(start, end));
  }
  let s = '';
  for (let i = start; i < end; i++) s += String.fromCharCode(u8[i]);
  return s;
}

function decodeEntities(s) {
  const str = String(s);
  if (str.indexOf('&') === -1) return str;
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return '?'; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return '?'; } })
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function attrsOf(tag) {
  const out = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(tag))) out[m[1]] = decodeEntities(m[2]);
  return out;
}

function indexZipEntries(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const minOff = Math.max(0, bytes.length - 22 - 65536);
  for (let i = bytes.length - 22; i >= minOff; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip file (no end-of-central-directory record).');
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const map = new Map();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(off, true) !== 0x02014b50) throw new Error('Corrupt zip central directory.');
    const method = dv.getUint16(off + 10, true);
    const compressedSize = dv.getUint32(off + 20, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const localOffset = dv.getUint32(off + 42, true);
    const name = asciiOrUtf8(bytes, off + 46, off + 46 + nameLen);
    map.set(name, { method, compressedSize, localOffset });
    off += 46 + nameLen + extraLen + commentLen;
  }
  function readBytes(name) {
    const e = map.get(name);
    if (!e) return null;
    if (dv.getUint32(e.localOffset, true) !== 0x04034b50) throw new Error('Corrupt zip local header for ' + name);
    const lNameLen = dv.getUint16(e.localOffset + 26, true);
    const lExtraLen = dv.getUint16(e.localOffset + 28, true);
    const dataStart = e.localOffset + 30 + lNameLen + lExtraLen;
    const raw = bytes.subarray(dataStart, dataStart + e.compressedSize);
    if (e.method === 0) return raw;
    if (e.method === 8) return inflateRawSync(raw);
    throw new Error('Unsupported zip compression method ' + e.method + ' for ' + name);
  }
  function readText(name) {
    const b = readBytes(name);
    return b ? decodeXml(b) : null;
  }
  return { bytes, map, readBytes, readText };
}

function extractTBytes(u8, start, end) {
  let text = '';
  for (let i = start; i < end - 3; i++) {
    if (u8[i] === 60 && u8[i + 1] === 116) {
      const ch = u8[i + 2];
      if (ch !== 62 && ch > 32 && ch !== 47) continue;
      let gt = i + 2;
      while (gt < end && u8[gt] !== 62) gt++;
      if (gt >= end) break;
      if (u8[gt - 1] === 47) { i = gt; continue; }
      let close = gt + 1;
      while (close < end - 3) {
        if (u8[close] === 60 && u8[close + 1] === 47 && u8[close + 2] === 116 && u8[close + 3] === 62) break;
        close++;
      }
      if (close >= end - 3 && !(u8[close] === 60 && u8[close + 1] === 47 && u8[close + 2] === 116 && u8[close + 3] === 62)) break;
      text += asciiOrUtf8(u8, gt + 1, close);
      i = close + 3;
    }
  }
  return decodeEntities(text);
}

function createSharedLookupBytes(u8) {
  if (!u8 || !u8.length) return () => null;
  let cap = 16384, arr = new Int32Array(cap), len = 0;
  const end = u8.length - 4;
  for (let i = 0; i < end; i++) {
    if (u8[i] === 60 && u8[i + 1] === 115 && u8[i + 2] === 105) {
      const ch = u8[i + 3];
      if (ch === 62 || ch <= 32 || ch === 47) {
        let j = i + 3;
        while (j < end) {
          if (u8[j] === 60 && u8[j + 1] === 47 && u8[j + 2] === 115 && u8[j + 3] === 105 && u8[j + 4] === 62) break;
          j++;
        }
        if (len + 2 > cap) {
          cap *= 2;
          const next = new Int32Array(cap);
          next.set(arr);
          arr = next;
        }
        arr[len++] = i + 3;
        arr[len++] = j;
        i = j + 4;
      }
    }
  }
  const total = len >> 1;
  const cache = new Array(total);
  return (idx) => {
    if (idx < 0 || idx >= total) return null;
    const hit = cache[idx];
    if (hit !== undefined) return hit;
    const val = extractTBytes(u8, arr[idx * 2], arr[idx * 2 + 1]);
    cache[idx] = val;
    return val;
  };
}

function parseSheetBytes(u8, getShared, minRow = 0, maxRow = 0, maxCol = 0) {
  const rows = new Map();
  if (!u8 || !u8.length) return rows;
  const len = u8.length;
  for (let i = 0; i < len - 5; i++) {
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
            k++;
          }
          rowGt = k;
          continue;
        }
        rowGt++;
      }
      if (rowGt >= len) break;
      if (u8[rowGt - 1] === 47) { i = rowGt; continue; }
      if (maxRow > 0 && rowNum > maxRow) break;
      if (minRow > 0 && rowNum > 0 && rowNum < minRow) {
        let rc = rowGt + 1;
        while (rc < len - 5) {
          if (u8[rc] === 60 && u8[rc + 1] === 47 && u8[rc + 2] === 114 && u8[rc + 3] === 111 && u8[rc + 4] === 119 && u8[rc + 5] === 62) break;
          rc++;
        }
        i = rc + 5;
        continue;
      }
      let rowMap = null;
      let c = rowGt + 1;
      while (c < len - 3) {
        if (u8[c] === 60) {
          if (u8[c + 1] === 47 && u8[c + 2] === 114 && u8[c + 3] === 111 && u8[c + 4] === 119 && u8[c + 5] === 62) {
            i = c + 5;
            break;
          }
          if (u8[c + 1] === 99 && (u8[c + 2] <= 32 || u8[c + 2] === 62 || u8[c + 2] === 47)) {
            let cGt = c + 2, col = 0, cellRow = rowNum, tCode = 0;
            while (cGt < len && u8[cGt] !== 62) {
              if (u8[cGt] <= 32) {
                if (u8[cGt + 1] === 114 && u8[cGt + 2] === 61 && u8[cGt + 3] === 34) {
                  let k = cGt + 4;
                  while (k < len) {
                    const code = u8[k];
                    if (code >= 65 && code <= 90) { col = col * 26 + (code - 64); k++; } else break;
                  }
                  if (!cellRow) {
                    while (k < len && u8[k] !== 34) {
                      const d = u8[k] - 48;
                      if (d >= 0 && d <= 9) cellRow = cellRow * 10 + d;
                      k++;
                    }
                  } else {
                    while (k < len && u8[k] !== 34) k++;
                  }
                  cGt = k;
                  continue;
                }
                if (u8[cGt + 1] === 116 && u8[cGt + 2] === 61 && u8[cGt + 3] === 34) {
                  const tc = u8[cGt + 4];
                  if (tc === 115 && u8[cGt + 5] === 34) tCode = 1; // "s"
                  else if (tc === 105 && u8[cGt + 13] === 34) tCode = 2; // "inlineStr"
                }
              }
              cGt++;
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
                    ve++;
                  }
                  if (vEnd !== -1) { cClose = vEnd + 4; continue; }
                }
              }
              cClose++;
            }
            if (col > 0 && (!maxCol || col <= maxCol) && (!minRow || cellRow >= minRow) && (!maxRow || cellRow <= maxRow)) {
              let value = null;
              if (tCode === 2) {
                value = extractTBytes(u8, cGt + 1, cClose);
              } else if (vStart !== -1 && vEnd !== -1) {
                if (tCode === 1) {
                  let sIdx = 0;
                  for (let j = vStart; j < vEnd; j++) sIdx = sIdx * 10 + (u8[j] - 48);
                  value = getShared(sIdx);
                } else {
                  value = decodeEntities(asciiOrUtf8(u8, vStart, vEnd));
                }
              }
              if (value !== null && value !== '') {
                if (!rowMap) {
                  rowMap = rows.get(cellRow);
                  if (!rowMap) { rowMap = new Map(); rows.set(cellRow, rowMap); }
                }
                rowMap.set(col, value);
              }
            }
            c = cClose + 4;
            continue;
          }
        }
        c++;
      }
    }
  }
  return rows;
}

/* Returns sheets as a Map(rowNumber -> Map(colNumber -> value)). */
export function parseSheetXml(xml, sharedStrings) {
  const u8 = new TextEncoder().encode(String(xml || ''));
  const lookup = typeof sharedStrings === 'function'
    ? sharedStrings
    : (idx) => (sharedStrings && sharedStrings[idx] != null ? sharedStrings[idx] : null);
  return parseSheetBytes(u8, lookup);
}

export function parseSharedStrings(xml) {
  const str = String(xml || '');
  if (!str) return [];
  const out = [];
  let pos = 0;
  while ((pos = str.indexOf('<si', pos)) !== -1) {
    const ch = str.charCodeAt(pos + 3);
    if (ch !== 62 && ch > 32 && ch !== 47) { pos += 3; continue; }
    const close = str.indexOf('</si>', pos + 3);
    if (close === -1) break;
    let text = '', tp = pos + 3;
    while ((tp = str.indexOf('<t', tp)) !== -1 && tp < close) {
      const tch = str.charCodeAt(tp + 2);
      if (tch !== 62 && tch > 32 && tch !== 47) { tp += 2; continue; }
      const gt = str.indexOf('>', tp + 2);
      if (gt === -1 || gt >= close) break;
      if (str.charCodeAt(gt - 1) === 47) { tp = gt + 1; continue; }
      const tClose = str.indexOf('</t>', gt + 1);
      if (tClose === -1 || tClose > close) break;
      text += str.slice(gt + 1, tClose);
      tp = tClose + 4;
    }
    out.push(decodeEntities(text));
    pos = close + 5;
  }
  return out;
}

function parseWorkbookSheetsXml(workbook, rels) {
  const relTargets = new Map();
  let m;
  const relRe = /<Relationship\b([^>]*?)\/?>/g;
  while ((m = relRe.exec(rels))) {
    const a = attrsOf(m[1]);
    if (a.Id && a.Target) relTargets.set(a.Id, a.Target);
  }
  const sheets = new Map();
  const sheetRe = /<sheet\b([^>]*?)\/?>/g;
  while ((m = sheetRe.exec(workbook))) {
    const a = attrsOf(m[1]);
    if (!a.name || !a['r:id']) continue;
    let target = relTargets.get(a['r:id']);
    if (!target) continue;
    target = target.replace(/^\//, '');
    if (!target.startsWith('xl/')) target = 'xl/' + target;
    sheets.set(a.name, target);
  }
  return sheets;
}

/* Maps workbook.xml + rels to { sheetName -> xmlPath }. */
export function resolveSheets(entries) {
  const workbook = decodeXml(entries.get('xl/workbook.xml'));
  const rels = decodeXml(entries.get('xl/_rels/workbook.xml.rels'));
  return parseWorkbookSheetsXml(workbook, rels);
}

/* ---------------- extraction (mirrors extract_catalogue.ps1) ---------------- */

const CLEAN_RE = /[^\x20-\x7E]/g;

function numOf(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (s === '') return null;
  const d = Number(s);
  return Number.isFinite(d) ? d : s;
}
function optNumOf(v) {
  const r = numOf(v);
  if (typeof r === 'string' && /^(n\/a|na|-|--|\u2013|\u2014|\?+)$/i.test(r.trim())) return null;
  return r;
}
function txtOf(v) {
  if (v == null) return '';
  const s = String(v).replace(CLEAN_RE, '?').trim();
  if (/^-?\d+\.\d{8,}$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return String(Math.round(n * 1e6) / 1e6);
  }
  return s;
}

function extractTable(rowsByRow, kind, bounds) {
  const spec = bounds || KIND_SPECS[kind];
  const out = [];
  for (let r = spec.from; r <= spec.to; r++) {
    const row = rowsByRow.get(r);
    if (!row) continue;
    const cell = (c) => (row.get(c) == null ? null : row.get(c));
    if (kind === 'modules') {
      const make = txtOf(cell(1)), model = txtOf(cell(3)), wp = numOf(cell(6));
      if (!make || !model || wp == null) continue;
      out.push({
        make, series: txtOf(cell(2)), model,
        cellType: txtOf(cell(4)), moduleType: txtOf(cell(5)), wp,
        voc: numOf(cell(7)), vmp: numOf(cell(8)), isc: numOf(cell(9)), imp: numOf(cell(10)),
        efficiency: numOf(cell(11)), lengthMm: numOf(cell(12)), widthMm: numOf(cell(13)),
        maxSystemV: numOf(cell(14)), tempCoefVoc: numOf(cell(15)), tempCoefPmax: numOf(cell(16)),
        maxSeriesFuse: numOf(cell(17)), weightKg: numOf(cell(19)), warrantyYr: numOf(cell(20)),
        almm: txtOf(cell(22))
      });
    } else if (kind === 'inverters') {
      const make = txtOf(cell(1)), model = txtOf(cell(2));
      if (!make || !model) continue;
      out.push({
        make, model,
        invType: txtOf(cell(3)), hybrid: txtOf(cell(4)), kw: numOf(cell(5)), phase: numOf(cell(6)),
        mppt: numOf(cell(7)), inputsPerMppt: numOf(cell(8)), totalDcInputs: numOf(cell(9)),
        maxDcKw: numOf(cell(10)), vmaxDc: numOf(cell(11)), startV: numOf(cell(12)),
        mpptMin: numOf(cell(13)), mpptMax: numOf(cell(14)), nominalMppt: numOf(cell(15)),
        maxCurrentA: txtOf(cell(16)), maxIscA: txtOf(cell(17)), acOutputA: numOf(cell(18)),
        efficiency: numOf(cell(19)), ip: txtOf(cell(20)), weightKg: numOf(cell(23)),
        /* X..AC: the optimizer the inverter's own datasheet pairs it with.
           Empty on inverters that do not use optimizers. */
        optModel: txtOf(cell(24)), optMin: numOf(cell(25)), optMax: numOf(cell(26)),
        optMaxKw: numOf(cell(27)), optBusV: numOf(cell(28)), optRatedW: numOf(cell(29))
      });
    } else {
      const make = txtOf(cell(1));
      if (!make) continue;
      const category = txtOf(cell(2));
      const col3 = cell(3);
      if (category === 'Control' && typeof col3 === 'string' && /^\d+\s*C$/i.test(col3.trim()) && numOf(cell(4)) > 0) {
        /* Control rows in the Excel workbook omit ampacity/resistance and place
           core count in col 3 and mm² size in col 4. Map them cleanly. */
        out.push({
          make, category, size: numOf(cell(4)), material: txtOf(cell(5)),
          ampacity: null, resistance: null, voltage: txtOf(cell(6)),
          core: txtOf(col3), insulation: txtOf(cell(7)), armoured: txtOf(cell(8)),
          standard: txtOf(cell(9))
        });
      } else {
        out.push({
          make, category, size: numOf(col3), material: txtOf(cell(4)),
          ampacity: numOf(cell(5)), resistance: numOf(cell(6)), voltage: txtOf(cell(7)),
          core: txtOf(cell(8)), insulation: txtOf(cell(9)), armoured: txtOf(cell(10)),
          standard: txtOf(cell(11))
        });
      }
    }
  }
  return out;
}

/* The optimizer database sits below tblInv and is not an Excel table, so it is
   located by its own header row (MODEL | TYPE) and ends at the first blank
   model cell or the NOTE line. Absent on workbooks without it -> []. */
function extractOptimizers(rowsByRow, afterRow) {
  const lastRow = Math.max(0, ...rowsByRow.keys());
  let header = 0;
  for (let r = afterRow; r <= Math.min(lastRow, afterRow + 40); r++) {
    const row = rowsByRow.get(r);
    if (!row) continue;
    if (String(row.get(1) || '').trim().toUpperCase() === 'MODEL' &&
        String(row.get(2) || '').trim().toUpperCase() === 'TYPE') { header = r; break; }
  }
  if (!header) return [];
  const out = [];
  for (let r = header + 1; r <= Math.min(lastRow, header + 60); r++) {
    const row = rowsByRow.get(r);
    const model = row ? txtOf(row.get(1)) : '';
    if (!model || /^NOTE\b/i.test(model)) break;
    const cell = (c) => (row.get(c) == null ? null : row.get(c));
    out.push({
      model, type: txtOf(cell(2)), ratedW: optNumOf(cell(3)), absVoc: optNumOf(cell(4)),
      mpptRange: txtOf(cell(5)), maxIscA: optNumOf(cell(6)), maxIinA: optNumOf(cell(7)),
      maxIoutA: optNumOf(cell(8)), outV: txtOf(cell(9)), systemV: optNumOf(cell(10)),
      minPo1ph: optNumOf(cell(11)), maxPo1ph: optNumOf(cell(12)),
      minPo3ph: optNumOf(cell(13)), maxPo3ph: optNumOf(cell(14)),
      maxKwStr1ph: optNumOf(cell(15)), maxKwStr3ph: optNumOf(cell(16)),
      compatible: txtOf(cell(17)), ip: txtOf(cell(18)), weightKg: optNumOf(cell(19)),
      source: txtOf(cell(20))
    });
  }
  return out;
}

async function sha256Hex(bytes) {
  try {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Buffer.from(digest).toString('hex');
  } catch (_) {
    return createHash('sha256').update(bytes).digest('hex');
  }
}

async function md5Hex(bytes) {
  try {
    const digest = await crypto.subtle.digest('MD5', bytes);
    return Buffer.from(digest).toString('hex');
  } catch (_) {
    return createHash('md5').update(bytes).digest('hex');
  }
}

/* Full pipeline: bytes of the .xlsm -> { modules, inverters, cables, optimizers }. */
export async function extractCatalogue(buffer, fileName) {
  const zip = indexZipEntries(buffer);
  const shaPromise = sha256Hex(zip.bytes);
  const wbXml = zip.readText('xl/workbook.xml');
  const relsXml = zip.readText('xl/_rels/workbook.xml.rels');
  if (!wbXml || !relsXml) throw new Error('Invalid Excel workbook structure.');
  const sheets = parseWorkbookSheetsXml(wbXml, relsXml);
  const pick = (suffix) => {
    const name = [...sheets.keys()].find((n) => String(n).trim().endsWith(suffix));
    return name ? sheets.get(name) : null;
  };
  const paths = {
    modules: pick(KIND_SPECS.modules.sheet),
    inverters: pick(KIND_SPECS.inverters.sheet),
    cables: pick(KIND_SPECS.cables.sheet)
  };
  for (const kind of ['modules', 'inverters', 'cables']) {
    if (!paths[kind] || !zip.map.has(paths[kind])) {
      throw new Error(KIND_SPECS[kind].sheet + ' sheet not found in ' + (fileName || 'workbook'));
    }
  }
  // Follow expanded Excel tables, not historical row ceilings. Resolve via
  // each product sheet's _rels first so we don't inflate 50+ unrelated tables,
  // falling back to xl/tables/*.xml when a table has no _rels link.
  const tableByName = { tblModule: 'modules', tblInv: 'inverters', tblCable: 'cables' };
  const resolvedBounds = {};
  const checkedTables = new Set();
  const inspectTable = (tablePath) => {
    if (checkedTables.has(tablePath)) return;
    checkedTables.add(tablePath);
    const txml = zip.readText(tablePath);
    if (!txml) return;
    const tag = /<table\b([^>]+)>/.exec(txml);
    if (!tag) return;
    const a = attrsOf(tag[1]);
    const kind = tableByName[a.name] || tableByName[a.displayName];
    if (!kind || resolvedBounds[kind]) return;
    const range = /^\$?[A-Z]+\$?(\d+):\$?[A-Z]+\$?(\d+)$/.exec(a.ref || '');
    if (!range) throw new Error('Invalid catalogue table range.');
    const from = Number(range[1]) + 1, to = Number(range[2]) - Number(a.totalsRowCount || 0);
    if (to < from || to - from + 1 > 5000) throw new Error('Catalogue table must contain 1–5000 product rows.');
    resolvedBounds[kind] = { from, to };
  };
  const relRe = /<Relationship\b([^>]*?)\/?>/g;
  for (const sheetPath of Object.values(paths)) {
    const slash = sheetPath.lastIndexOf('/');
    const relPath = sheetPath.slice(0, slash + 1) + '_rels/' + sheetPath.slice(slash + 1) + '.rels';
    const rxml = zip.readText(relPath);
    if (!rxml) continue;
    let rm;
    while ((rm = relRe.exec(rxml))) {
      const a = attrsOf(rm[1]);
      if (a.Target && a.Target.includes('tables/')) {
        let target = a.Target.replace(/^\.\.\//, 'xl/').replace(/^\//, '');
        if (!target.startsWith('xl/')) target = 'xl/' + target;
        inspectTable(target);
      }
    }
  }
  if (!resolvedBounds.modules || !resolvedBounds.inverters || !resolvedBounds.cables) {
    for (const name of zip.map.keys()) {
      if (/^xl\/tables\/[^/]+\.xml$/.test(name)) inspectTable(name);
    }
  }
  const modBounds = resolvedBounds.modules || KIND_SPECS.modules;
  const invBounds = resolvedBounds.inverters || KIND_SPECS.inverters;
  const cabBounds = resolvedBounds.cables || KIND_SPECS.cables;
  const getShared = createSharedLookupBytes(zip.readBytes('xl/sharedStrings.xml'));
  const modRows = parseSheetBytes(zip.readBytes(paths.modules), getShared, modBounds.from, modBounds.to, 22);
  const invRows = parseSheetBytes(zip.readBytes(paths.inverters), getShared, invBounds.from, invBounds.to + 105, 29);
  const cabRows = parseSheetBytes(zip.readBytes(paths.cables), getShared, cabBounds.from, cabBounds.to, 11);
  const modules = extractTable(modRows, 'modules', modBounds);
  const inverters = extractTable(invRows, 'inverters', invBounds);
  const cables = extractTable(cabRows, 'cables', cabBounds);
  /* Optimizers are optional: an older workbook simply has no block. */
  let optimizers = [];
  try { optimizers = extractOptimizers(invRows, invBounds.to + 1); } catch (_) { optimizers = []; }
  if (!modules.length || !inverters.length || !cables.length) {
    throw new Error('Catalogue extraction came back empty (modules=' + modules.length + ', inverters=' + inverters.length + ', cables=' + cables.length + '). Wrong workbook?');
  }
  const sha = await shaPromise;
  return { modules, inverters, cables, optimizers, sha, fileName: fileName || '' };
}

/* ---------------- Google Drive fetch ---------------- */

function notConfigured(what) {
  const e = new Error('Catalogue sync is not configured: ' + what +
    '. Set the GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON worker secret (full service-account JSON; use GDRIVE_FOLDER_ID or GDRIVE_FILE_ID to point at the workbook), or GDRIVE_MODE=public with GDRIVE_FILE_ID.');
  e.code = 'NOT_CONFIGURED';
  return e;
}

function b64url(s) { return Buffer.from(s).toString('base64url'); }

/* Workers' node:crypto has no createSign; sign the Drive JWT with WebCrypto. */
function pemToDer(pem) {
  const body = String(pem || '').replace(/\\n/g, '\n')
    .replace(/-----BEGIN [^-]+-----|-----END [^-]+-----/g, '')
    .replace(/\s/g, '');
  if (!body) throw new Error('Google Drive service account private key is missing.');
  const binary = atob(body);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/* Isolate-local caches. Cloudflare keeps an isolate warm for minutes, and the
   app re-checks status on focus/visibility, so without these every check paid
   a fresh JWT sign + token mint. Nothing here outlives the isolate. */
const tokenCache = { key: '', token: '', expiresAt: 0 };
const fileIdCache = new Map(); // folderId -> { id, at }

async function serviceAccountToken(email, pem) {
  const cacheKey = email + '|' + createHash('sha256').update(String(pem)).digest('hex').slice(0, 16);
  if (tokenCache.key === cacheKey && tokenCache.token && tokenCache.expiresAt > Date.now()) return tokenCache.token;
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({
    iss: email,
    scope: 'https://www.googleapis.com/auth/drive.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  }));
  const unsigned = header + '.' + claims;
  let key;
  try {
    key = await crypto.subtle.importKey('pkcs8', pemToDer(pem),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  } catch (_) { throw new Error('Google Drive service account private key is unusable.'); }
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const assertion = unsigned + '.' + Buffer.from(new Uint8Array(signature)).toString('base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', signal: abortAfter(10000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error('Google Drive token failed (' + res.status + '): ' + (data.error_description || data.error || 'unknown'));
  const ttl = Math.max(60, Number(data.expires_in || 3600) - 300) * 1000;
  tokenCache.key = cacheKey; tokenCache.token = data.access_token; tokenCache.expiresAt = Date.now() + ttl;
  return data.access_token;
}

async function findInFolder(folderId, token, force = false) {
  const cached = fileIdCache.get(folderId);
  if (!force && cached && Date.now() - cached.at < 5 * 60000) return cached.id;
  const q = "(name contains 'Software Engine' or name contains 'Solar_EPC') and '" + folderId + "' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false";
  const url = 'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(q) +
    '&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,modifiedTime,size)&orderBy=modifiedTime%20desc&pageSize=10';
  const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, signal: abortAfter(10000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('Google Drive search failed (' + res.status + '): ' + (data.error && data.error.message || 'unknown'));
  const hit = (data.files || []).find((f) => /\.xlsm$/i.test(f.name));
  if (!hit) throw new Error('No Software Engine / Solar_EPC *.xlsm workbook found in the Drive folder. Check that the Desktop → Drive sync has run.');
  fileIdCache.set(folderId, { id: hit.id, at: Date.now() });
  return hit.id;
}

const MAX_WORKBOOK_BYTES = 10 * 1024 * 1024;
const ACTIVE_SOFTWARE_ENGINE_FILE_ID = '1BaCB5Lwslopl1P4sHahtkw-8Fltk3pyc';
const RETIRED_CATALOGUE_FILE_IDS = new Map([
  ['17V9Os-1ZV-_0dpoHQwvTcNwLdAdQz_Gh', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1aHEhZILyUyXxH98ywkI1B6V8jjMsODF9', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1zti8X4x6-qNOan4mEM3nB3vKVIZqCf2Y', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1n9FVAjL0PexacwJI9IdwMrXYvUQaAQxy', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1lEFxKmXxX6rvDf2Ob7Tf-husx-fVdFaO', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1T3zl2sCGyiS6P_AV9qL1R4Z_3nORcQUw', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1JoikXXXV6N1wALscXq80BpKaUyVsKmzx', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1ZnNE9lpjYW-W5XcQAPqiJOp2D4mtY-VmybllRHh7hIA', ACTIVE_SOFTWARE_ENGINE_FILE_ID]
]);
const sourceChecks = new Map(); // Isolate-local metadata cache only; no workbook polling/writes.
export function clearCatalogueStatusCache() { sourceChecks.clear(); }

export function normalizeCatalogueFileId(raw) {
  let value = String(raw || '').trim();
  if (!value) return '';
  const pathMatch = /\/d\/([A-Za-z0-9_-]{15,})/.exec(value) || /[?&]id=([A-Za-z0-9_-]{15,})/.exec(value);
  if (pathMatch) value = pathMatch[1];
  return RETIRED_CATALOGUE_FILE_IDS.get(value) || value;
}

function configuredFileId(env) {
  const raw = [env.GOOGLE_DRIVE_PRODUCT_CATALOG_FILE_ID, env.GOOGLE_DRIVE_MODULE_CATALOG_FILE_ID, env.GOOGLE_DRIVE_CATALOGUE_FILE_ID, env.GDRIVE_FILE_ID]
    .map(value => String(value || '').trim()).find(Boolean) || '';
  return normalizeCatalogueFileId(raw);
}

async function resolveSource(env) {
  const mode = String(env.GDRIVE_MODE || 'service').toLowerCase();
  let id = configuredFileId(env);
  const folderId = String(env.GDRIVE_FOLDER_ID || env.GOOGLE_DRIVE_FOLDER_ID || '').trim();
  if (mode === 'public') {
    if (!id) throw notConfigured('catalogue file ID missing');
    return { id, mode, folderId: '', token: '', headers: {} };
  }
  let account;
  try { account = JSON.parse(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || '{}'); }
  catch (_) { throw notConfigured('service account configuration invalid'); }
  if (!account.client_email || !account.private_key) throw notConfigured('service account configuration missing');
  const token = await serviceAccountToken(account.client_email, account.private_key);
  if (!id && folderId) id = await findInFolder(folderId, token);
  if (!id) throw notConfigured('catalogue file ID missing');
  return { id, mode, folderId, token, headers: { Authorization: 'Bearer ' + token } };
}

async function sourceMetadata(source) {
  const { id, mode, headers } = source;
  const base = { fileId: id, workbookUrl: 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/view',
    fileName: 'Connected Excel workbook', revision: '', modifiedAt: '', checkedAt: new Date().toISOString() };
  if (mode === 'public') return { ...base, reason: 'Public-link mode cannot verify workbook changes. Sync manually.' };
  const url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) +
    '?supportsAllDrives=true&fields=id,name,mimeType,modifiedTime,md5Checksum,version,size,trashed';
  const response = await fetch(url, { headers, redirect: 'manual', signal: abortAfter(10000) });
  if (response.status === 404 && source.folderId && source.token && !source.recovered) {
    const nextId = await findInFolder(source.folderId, source.token, true);
    if (nextId && nextId !== id) { source.id = nextId; source.recovered = true; return sourceMetadata(source); }
  }
  if (!response.ok) throw new Error('The connected workbook is unavailable. Check its file-scoped Viewer access.');
  const meta = await response.json();
  if (meta.trashed && source.folderId && source.token && !source.recovered) {
    const nextId = await findInFolder(source.folderId, source.token, true);
    if (nextId && nextId !== id) { source.id = nextId; source.recovered = true; return sourceMetadata(source); }
  }
  if (meta.id !== id || meta.trashed || !/\.xls[mx]$/i.test(meta.name || '') || Number(meta.size) > MAX_WORKBOOK_BYTES) {
    throw new Error('The connected file must be an available Excel workbook of at most 10 MB.');
  }
  return { ...base, fileName: meta.name, modifiedAt: meta.modifiedTime || '', checksum: meta.md5Checksum || '',
    revision: String(meta.md5Checksum || meta.version || meta.modifiedTime || '') };
}

async function boundedBytes(response) {
  const declared = Number(response.headers.get('content-length'));
  if (declared > MAX_WORKBOOK_BYTES) throw new Error('Excel workbook exceeds 10 MB.');
  if (declared > 0 && declared <= MAX_WORKBOOK_BYTES) {
    const buf = await response.arrayBuffer();
    if (buf.byteLength > MAX_WORKBOOK_BYTES) throw new Error('Excel workbook exceeds 10 MB.');
    return new Uint8Array(buf);
  }
  const reader = response.body.getReader(), chunks = []; let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      total += value.byteLength;
      if (total > MAX_WORKBOOK_BYTES) { await reader.cancel(); throw new Error('Excel workbook exceeds 10 MB.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

/* A metadata check never downloads the workbook or mutates the saved catalogue. */
export async function catalogueStatus(env, db, fresh = false) {
  const meta = await readCatalogueMeta(db);
  const cacheKey = JSON.stringify([configuredFileId(env), env.GDRIVE_FOLDER_ID || '', env.GDRIVE_MODE || 'service']);
  let checked = sourceChecks.get(cacheKey);
  if (fresh || !checked || Date.now() - checked.at >= 60000) {
    const source = await resolveSource(env);
    const current = await sourceMetadata(source);
    checked = { at: Date.now(), current };
    if (sourceChecks.size >= 8) sourceChecks.clear();
    sourceChecks.set(cacheKey, checked);
  }
  const current = checked.current;
  const unverified = !current.revision || !meta.fileId || !meta.sourceRevision;
  const status = !meta.syncedAt ? 'not-synced' : unverified ? 'unknown'
    : meta.fileId !== current.fileId || meta.sourceRevision !== current.revision ? 'outdated' : 'up-to-date';
  return { ...current, status, syncedAt: meta.syncedAt || '', sha: meta.sha || '', counts: meta.counts || {},
    reason: current.reason || (meta.syncedAt && unverified ? 'Sync once to verify the existing catalogue against the connected Excel workbook.' : ''), sourceSelection: configuredFileId(env) ? 'file' : 'folder-latest' };
}

/* Returns verified bytes from the same exact file exposed by the metadata route.
   Never mark bytes current if the file changes while being downloaded. */
export async function fetchCatalogueWorkbook(env) {
  const source = await resolveSource(env);
  const before = await sourceMetadata(source);
  const url = source.mode === 'public'
    ? 'https://drive.google.com/uc?export=download&id=' + encodeURIComponent(source.id)
    : 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(source.id) + '?alt=media&supportsAllDrives=true';
  const response = await fetch(url, { headers: source.headers, signal: abortAfter(20000) });
  if (!response.ok) throw new Error('The connected Excel workbook could not be downloaded.');
  const bytes = await boundedBytes(response);
  const [after, digest] = await Promise.all([
    source.mode === 'public' ? Promise.resolve(before) : sourceMetadata(source),
    before.checksum ? md5Hex(bytes) : Promise.resolve('')
  ]);
  if (before.revision !== after.revision || (before.checksum && digest !== before.checksum)) {
    throw new Error('Excel changed during sync. Save the workbook and sync again. The previous catalogue has been kept.');
  }
  return { bytes, name: before.fileName, sourceMeta: before };
}

/* ---------------- D1 storage ---------------- */

export async function storeCatalogue(db, catalogue, meta) {
  const rows = [];
  // Excel can legitimately repeat a model name across rating bins, or even
  // repeat an identical row. Keep every row using a snapshot-local row key;
  // the original make/model/ratings remain untouched in row_json.
  const add = (kind, list) => list.forEach((r, index) => rows.push([kind, String(r.make || r.label || ''), String(index).padStart(5, '0') + '|' + String(r.model || r.make || ''), JSON.stringify(r)]));
  add('modules', catalogue.modules);
  add('inverters', catalogue.inverters);
  add('cables', catalogue.cables);
  // D1 bind() returns a NEW statement: retain every row, not just one per chunk.
  // One batch transaction replaces rows + metadata atomically; failed writes roll back.
  const stmts = [db.prepare('DELETE FROM equipment_catalogue')];
  // 20 rows = 80 bind parameters, safely below D1's 100-parameter bound while
  // keeping a ~500-row catalogue around ~35 statements in one atomic batch.
  for (let i = 0; i < rows.length; i += 20) {
    const chunk = rows.slice(i, i + 20);
    const sql = 'INSERT INTO equipment_catalogue (kind, make, model, row_json) VALUES ' + chunk.map(() => '(?, ?, ?, ?)').join(', ');
    stmts.push(db.prepare(sql).bind(...chunk.flat()));
  }
  /* The optimizer block is small and is not a product table: it is stored as
     one meta document, which needs no schema change. */
  const optimizers = Array.isArray(catalogue.optimizers) ? catalogue.optimizers : [];
  const metaRows = [
    ['sha', String(catalogue.sha || '')],
    ['syncedAt', String(meta.syncedAt || new Date().toISOString())],
    ['source', String(meta.source || catalogue.fileName || '')],
    ['fileId', String(meta.fileId || '')],
    ['sourceRevision', String(meta.revision || '')],
    ['sourceModifiedAt', String(meta.modifiedAt || '')],
    ['optimizers', JSON.stringify(optimizers)],
    ['counts', JSON.stringify({ modules: catalogue.modules.length, inverters: catalogue.inverters.length, cables: catalogue.cables.length, optimizers: optimizers.length })]
  ];
  stmts.push(...metaRows.map(([k, v]) => db.prepare('INSERT OR REPLACE INTO equipment_catalogue_meta (key, value) VALUES (?, ?)').bind(k, v)));
  await db.batch(stmts);
  return { modules: catalogue.modules.length, inverters: catalogue.inverters.length, cables: catalogue.cables.length, optimizers: optimizers.length };
}

export async function readCatalogueMeta(db) {
  const metaRes = await db.prepare("SELECT key, value FROM equipment_catalogue_meta").all();
  const meta = {};
  for (const r of metaRes.results || []) meta[r.key] = r.value;
  try { meta.counts = JSON.parse(meta.counts || '{}'); } catch (_) { meta.counts = {}; }
  return meta;
}

export async function readCatalogue(db) {
  const meta = await readCatalogueMeta(db);
  if (!meta.syncedAt) return null;
  const rowsRes = await db.prepare('SELECT kind, row_json FROM equipment_catalogue ORDER BY kind, make, model').all();
  const out = { modules: [], inverters: [], cables: [], optimizers: [], syncedAt: meta.syncedAt, source: meta.source || '', sha: meta.sha || '', counts: {} };
  try { out.optimizers = JSON.parse(meta.optimizers || '[]'); } catch (_) { out.optimizers = []; }
  if (!Array.isArray(out.optimizers)) out.optimizers = [];
  for (const r of rowsRes.results || []) {
    try {
      if (r.kind === 'modules') out.modules.push(JSON.parse(r.row_json));
      else if (r.kind === 'inverters') out.inverters.push(JSON.parse(r.row_json));
      else if (r.kind === 'cables') out.cables.push(JSON.parse(r.row_json));
    } catch { /* skip corrupt row */ }
  }
  out.counts = meta.counts;
  return out;
}

/* Convenience: full sync pipeline used by the POST route. */
export async function syncCatalogue(env, db) {
  const { bytes, name, sourceMeta } = await fetchCatalogueWorkbook(env);
  const catalogue = await extractCatalogue(bytes, name);
  const syncedAt = new Date().toISOString();
  const counts = await storeCatalogue(db, catalogue, { ...sourceMeta, source: name, syncedAt });
  sourceChecks.clear();
  return {
    syncedAt,
    source: name,
    sha: catalogue.sha,
    counts,
    catalogue: {
      syncedAt,
      source: name,
      sha: catalogue.sha,
      modules: catalogue.modules,
      inverters: catalogue.inverters,
      cables: catalogue.cables,
      optimizers: catalogue.optimizers || []
    }
  };
}
