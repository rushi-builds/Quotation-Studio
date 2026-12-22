/* ============================================================================
   Quotation Studio — Excel catalogue workbook reader (shared, no dependencies)
   ----------------------------------------------------------------------------
   One implementation, two places:
     - the browser (owner / elevated admin pressing "Sync"): window.CatalogueReader
     - the back end (Cloudflare Worker + local server): imported by
       platform/cloudflare/src/catalogue.mjs

   Why it lives here: reading the .xlsm (unzip + scan ~7 MB of XML + hashing)
   costs tens of milliseconds of CPU. Cloudflare's Workers Free plan allows
   10 ms per request, so the Worker can relay the file and save the result, but
   it cannot be the one that reads it. The browser can:

     extractCatalogue(bytes)     heavy   runs in the browser (or on a server
                                         without that limit)
     validateCatalogue(payload)  light   runs on the server before anything a
                                         browser sent is saved

   extractCatalogue is exactly what the server-side sync has
   always produced. Column mappings mirror extract_catalogue.ps1; named tables
   expand these legacy baseline row ranges:
     MODULE_DB   tblModule  rows 5..316,   cols 1..22
     INVERTER_DB tblInv     rows 6..145,   cols 1..23 (+ X..AC optimizer pairing)
     CABLE_DB    tblCable   rows 6..113,   cols 1..11
   The optimizer database is a fixed block below tblInv (title, header, rows,
   note). It is read by header detection, never by a hard-coded row number.
   ============================================================================ */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else root.CatalogueReader = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const KIND_SPECS = {
    modules:   { sheet: 'MODULE_DB',   from: 5,   to: 316 },
    inverters: { sheet: 'INVERTER_DB', from: 6,   to: 145 },
    cables:    { sheet: 'CABLE_DB',    from: 6,   to: 113 }
  };

  /* Payload contract of POST /api/catalogue/import. Bump on any shape change. */
  const PAYLOAD_VERSION = 1;
  const MAX_CELL_CHARS = 32767;       // Excel's own cell-text ceiling
  const MAX_ENTRY_BYTES = 64 * 1024 * 1024;

  /* ---------------- selective xlsm (zip) & byte-level XML reader ----------------
     Instead of inflating all ~140 ZIP entries (~8 MB including VBA & 2 MB BOM/
     Protection sheets) and running regexes over 7,000+ shared strings, we:
       1. Index the ZIP central directory without inflating anything (~0.2 ms).
       2. Inflate only workbook.xml, rels, sharedStrings.xml, the 3 sheet _rels/
          linked table XMLs, and the 3 product worksheet XMLs.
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

  function indexZipEntries(buffer, inflateRaw) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    const minOff = Math.max(0, bytes.length - 22 - 65536);
    /* A workbook can carry an orphan end record or junk after a valid one
       (seen in Excel-saved .xlsm files). Accept an end record only when its
       central directory chain parses; otherwise keep looking for an earlier
       valid one. */
    const centralDirectoryAt = (pos) => {
      const count = dv.getUint16(pos + 10, true);
      const cdSize = dv.getUint32(pos + 12, true);
      const start = dv.getUint32(pos + 16, true);
      if (count === 0xffff || cdSize === 0xffffffff || start === 0xffffffff) return false;
      if (count === 0) return cdSize === 0 && start <= pos;
      if (start + 46 > pos) return false;
      if (dv.getUint32(start, true) !== 0x02014b50) return false;
      let p = start;
      for (let n = 0; n < count; n++) {
        if (p + 46 > pos || dv.getUint32(p, true) !== 0x02014b50) return false;
        const nameLen = dv.getUint16(p + 28, true);
        const extraLen = dv.getUint16(p + 30, true);
        const commentLen = dv.getUint16(p + 32, true);
        p += 46 + nameLen + extraLen + commentLen;
        if (p > pos) return false;
      }
      return p <= pos && (cdSize === 0 || p - start === cdSize);
    };
    let sawEocd = false;
    for (let i = bytes.length - 22; i >= minOff; i--) {
      if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
        sawEocd = true;
        if (centralDirectoryAt(i)) { eocd = i; break; }
      }
    }
    if (eocd < 0) throw new Error(sawEocd ? 'Corrupt zip central directory.' : 'Not a zip file (no end-of-central-directory record).');
    const count = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const map = new Map();
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(off, true) !== 0x02014b50) throw new Error('Corrupt zip central directory.');
      const method = dv.getUint16(off + 10, true);
      const compressedSize = dv.getUint32(off + 20, true);
      const size = dv.getUint32(off + 24, true);
      const nameLen = dv.getUint16(off + 28, true);
      const extraLen = dv.getUint16(off + 30, true);
      const commentLen = dv.getUint16(off + 32, true);
      const localOffset = dv.getUint32(off + 42, true);
      const name = asciiOrUtf8(bytes, off + 46, off + 46 + nameLen);
      map.set(name, { method, compressedSize, size, localOffset });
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
      if (e.method === 8) {
        if (e.size > MAX_ENTRY_BYTES) throw new Error('Workbook part is too large to read: ' + name);
        /* Sync (node:zlib) on the server, a Promise (DecompressionStream) in the browser. */
        return inflateRaw(raw);
      }
      throw new Error('Unsupported zip compression method ' + e.method + ' for ' + name);
    }
    async function readText(name) {
      const b = await readBytes(name);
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
  function parseSheetXml(xml, sharedStrings) {
    const u8 = new TextEncoder().encode(String(xml || ''));
    const lookup = typeof sharedStrings === 'function'
      ? sharedStrings
      : (idx) => (sharedStrings && sharedStrings[idx] != null ? sharedStrings[idx] : null);
    return parseSheetBytes(u8, lookup);
  }

  function parseSharedStrings(xml) {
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
  function resolveSheets(entries) {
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

  /* ---------------- environment helpers (browser defaults) ---------------- */

  function hexOf(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return out;
  }

  /* Raw-deflate via the platform's own decompressor (Chrome/Edge 103+,
     Safari 16.4+, Firefox 113+, Node 18+, Workers). */
  async function inflateRawStream(raw) {
    if (typeof DecompressionStream !== 'function') throw new Error('This browser cannot unpack Excel workbooks. Update the browser and retry.');
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function subtleSha256Hex(bytes) {
    const subtle = typeof crypto !== 'undefined' && crypto && crypto.subtle;
    if (!subtle) throw new Error('This page cannot fingerprint the workbook (secure connection required).');
    return hexOf(new Uint8Array(await subtle.digest('SHA-256', bytes)));
  }

  /* RFC 1321. Browsers' WebCrypto has no MD5, and Google Drive's md5Checksum
     is the only proof that the bytes just downloaded are the revision the
     server announced. Not used for anything security-sensitive. */
  const MD5_S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  const MD5_K = new Int32Array(64);
  for (let i = 0; i < 64; i++) MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
  function md5Hex(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const n = bytes.length, rem = n % 64, full = n - rem;
    const tail = new Uint8Array(rem < 56 ? 64 : 128);
    tail.set(bytes.subarray(full));
    tail[rem] = 0x80;
    const tailView = new DataView(tail.buffer);
    tailView.setUint32(tail.length - 8, (n << 3) >>> 0, true);
    tailView.setUint32(tail.length - 4, Math.floor(n / 536870912) >>> 0, true);
    let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
    const m = new Int32Array(16);
    const round = (view, offset) => {
      for (let i = 0; i < 16; i++) m[i] = view.getInt32(offset + i * 4, true);
      let a = a0, b = b0, c = c0, d = d0;
      for (let i = 0; i < 64; i++) {
        let f, g;
        if (i < 16) { f = (b & c) | (~b & d); g = i; }
        else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
        else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
        else { f = c ^ (b | ~d); g = (7 * i) & 15; }
        const x = (a + f + MD5_K[i] + m[g]) | 0, s = MD5_S[i];
        a = d; d = c; c = b;
        b = (b + ((x << s) | (x >>> (32 - s)))) | 0;
      }
      a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
    };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 0; offset < full; offset += 64) round(view, offset);
    for (let offset = 0; offset < tail.length; offset += 64) round(tailView, offset);
    const out = new DataView(new ArrayBuffer(16));
    out.setInt32(0, a0, true); out.setInt32(4, b0, true); out.setInt32(8, c0, true); out.setInt32(12, d0, true);
    return hexOf(new Uint8Array(out.buffer));
  }

  /* ---------------- pipeline ---------------- */

  /* Full pipeline: bytes of the .xlsm -> { modules, inverters, cables, optimizers }.
     deps.inflateRaw / deps.sha256Hex let the server pass node:zlib (synchronous)
     and its own digest; a browser uses the defaults above. */
  async function extractCatalogue(buffer, fileName, deps) {
    const inflateRaw = (deps && deps.inflateRaw) || inflateRawStream;
    const sha256Hex = (deps && deps.sha256Hex) || subtleSha256Hex;
    const zip = indexZipEntries(buffer, inflateRaw);
    const shaPromise = Promise.resolve(sha256Hex(zip.bytes));
    shaPromise.catch(() => {}); // an early structural error must not leave an unhandled rejection
    const wbXml = await zip.readText('xl/workbook.xml');
    const relsXml = await zip.readText('xl/_rels/workbook.xml.rels');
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
    const inspectTable = async (tablePath) => {
      if (checkedTables.has(tablePath)) return;
      checkedTables.add(tablePath);
      const txml = await zip.readText(tablePath);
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
      const rxml = await zip.readText(relPath);
      if (!rxml) continue;
      let rm;
      while ((rm = relRe.exec(rxml))) {
        const a = attrsOf(rm[1]);
        if (a.Target && a.Target.includes('tables/')) {
          let target = a.Target.replace(/^\.\.\//, 'xl/').replace(/^\//, '');
          if (!target.startsWith('xl/')) target = 'xl/' + target;
          await inspectTable(target);
        }
      }
    }
    if (!resolvedBounds.modules || !resolvedBounds.inverters || !resolvedBounds.cables) {
      for (const name of zip.map.keys()) {
        if (/^xl\/tables\/[^/]+\.xml$/.test(name)) await inspectTable(name);
      }
    }
    const modBounds = resolvedBounds.modules || KIND_SPECS.modules;
    const invBounds = resolvedBounds.inverters || KIND_SPECS.inverters;
    const cabBounds = resolvedBounds.cables || KIND_SPECS.cables;
    const getShared = createSharedLookupBytes(await zip.readBytes('xl/sharedStrings.xml'));
    const modRows = parseSheetBytes(await zip.readBytes(paths.modules), getShared, modBounds.from, modBounds.to, 22);
    const invRows = parseSheetBytes(await zip.readBytes(paths.inverters), getShared, invBounds.from, invBounds.to + 105, 29);
    const cabRows = parseSheetBytes(await zip.readBytes(paths.cables), getShared, cabBounds.from, cabBounds.to, 11);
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

  /* ---------------- rows read in a browser, checked on the server ---------------- */

  function invalidPayload(what) {
    const e = new Error('Catalogue data was not accepted: ' + what + '.');
    e.code = 'INVALID_CATALOGUE_PAYLOAD';
    return e;
  }

  /* What a row of each kind looks like is decided by the extractors above and
     nowhere else: the expected keys and their types are read off the extractors
     themselves (one probe row per kind, once per process), so a column added to
     an extractor is accepted here without a second list to keep in step. */
  let rowShapes = null;
  function expectedRowShapes() {
    if (rowShapes) return rowShapes;
    const filled = (cols) => { const cells = new Map(); for (let c = 1; c <= cols; c++) cells.set(c, '7'); return cells; };
    const shapeOf = (row) => Object.keys(row).map((key) => [key, typeof row[key] === 'number']);
    const table = (kind, cols) => shapeOf(extractTable(new Map([[1, filled(cols)]]), kind, { from: 1, to: 1 })[0]);
    const optimizerHeader = new Map([[1, 'MODEL'], [2, 'TYPE']]);
    rowShapes = {
      modules: table('modules', 22), inverters: table('inverters', 29), cables: table('cables', 11),
      optimizers: shapeOf(extractOptimizers(new Map([[1, optimizerHeader], [2, filled(20)]]), 1)[0])
    };
    return rowShapes;
  }

  /* The same "skip this row" rules the extractors apply, as a final gate. */
  const ROW_LIMITS = { modules: 5000, inverters: 5000, cables: 5000, optimizers: 60 };
  function rowIsUsable(kind, row) {
    if (kind === 'modules') return !!row.make && !!row.model && row.wp != null;
    if (kind === 'inverters') return !!row.make && !!row.model;
    if (kind === 'cables') return !!row.make;
    return !!row.model;
  }

  /* Deliberately cheap (no per-cell regex): this runs inside a request that has
     ~10 ms of CPU on Cloudflare's free plan. It accepts exactly the value space
     the extractors can produce - text stays text, a numeric column holds a
     finite number, null, or the cell's own text when Excel had no number there. */
  function validateCatalogue(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw invalidPayload('not an object');
    if (payload.v !== PAYLOAD_VERSION) throw invalidPayload('unsupported version');
    if (typeof payload.sha !== 'string' || !/^[0-9a-f]{64}$/.test(payload.sha)) throw invalidPayload('workbook fingerprint missing');
    const shapes = expectedRowShapes();
    const out = { sha: payload.sha };
    for (const kind of ['modules', 'inverters', 'cables', 'optimizers']) {
      const rows = payload[kind], shape = shapes[kind];
      if (!Array.isArray(rows) || rows.length > ROW_LIMITS[kind]) throw invalidPayload(kind + ' list');
      for (let n = 0; n < rows.length; n++) {
        const row = rows[n];
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw invalidPayload(kind + ' row ' + (n + 1));
        let keys = 0;
        for (const key in row) keys++; // eslint-disable-line no-unused-vars
        if (keys !== shape.length) throw invalidPayload(kind + ' row ' + (n + 1) + ' columns');
        for (let k = 0; k < shape.length; k++) {
          const value = row[shape[k][0]];
          if (typeof value === 'string') { if (value.length > MAX_CELL_CHARS) throw invalidPayload(kind + ' row ' + (n + 1) + ' text'); }
          else if (!shape[k][1] || !(value === null || (typeof value === 'number' && Number.isFinite(value)))) {
            throw invalidPayload(kind + ' row ' + (n + 1) + ' value of ' + shape[k][0]);
          }
        }
        if (!rowIsUsable(kind, row)) throw invalidPayload(kind + ' row ' + (n + 1) + ' is incomplete');
      }
      out[kind] = rows;
    }
    if (!out.modules.length || !out.inverters.length || !out.cables.length) throw invalidPayload('a product list is empty');
    return out;
  }

  return {
    KIND_SPECS, PAYLOAD_VERSION,
    parseSheetXml, parseSharedStrings, resolveSheets,
    extractCatalogue, validateCatalogue, md5Hex, inflateRawStream
  };
});
