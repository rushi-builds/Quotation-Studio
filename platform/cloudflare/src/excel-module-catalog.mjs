function abortAfter(ms) { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; }
/* Read-only importer for the whitelisted quotation-facing product sheets in a
   private Excel workbook. The workbook is never returned to clients; VBA is
   not loaded or executed, and operational/cost/customer sheets are not parsed. */
import * as XLSX from '@e965/xlsx';
import { createHash } from 'node:crypto';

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

/** Parse only the whitelisted MODULE_DB worksheet. Product/bin revisions and
 * conflicting duplicate rows remain separately selectable; no row wins by
 * accident. The workbook's other operational sheets are never exported. */
export function parseModuleCatalogWorkbook(input) {
  const bytes = bytesOf(input);
  if (!bytes.byteLength || bytes.byteLength > MODULE_CATALOG_MAX_BYTES) {
    throw catalogError('EXCEL_WORKBOOK_SIZE_INVALID');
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
  const headerIndex = rows.findIndex(row => {
    const headers = headerMap(row);
    return column(headers, 'MODULE MAKE') >= 0 && column(headers, 'MODEL') >= 0 &&
      column(headers, 'WATT (Wp)', ['WATT Wp', 'WATT']) >= 0;
  });
  if (headerIndex < 0) throw catalogError('EXCEL_MODULE_HEADERS_INVALID');

  const headers = headerMap(rows[headerIndex]);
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
  const startRow = XLSX.utils.decode_range(sheet['!ref'] || 'A1').s.r;
  const records = [];
  let rejectedRows = 0;
  for (let i = headerIndex + 1; i < rows.length; i += 1) {
    const row = rows[i] || [];
    const at = key => fields[key] >= 0 ? row[fields[key]] : '';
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

  // Disambiguate duplicate make/model/bin/revision rows instead of silently
  // selecting one of conflicting worksheet records.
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

function sheetKey(name) { return normalizeKey(name).replace(/[^A-Z0-9]/g, ''); }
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
  const headerIndex = rows.findIndex(row => {
    const headers = headerMap(row);
    return requiredHeaders.every(header => header.optional || column(headers, header.name, header.aliases || []) >= 0);
  });
  if (headerIndex < 0) throw catalogError('EXCEL_' + tag + '_HEADERS_INVALID');
  const headers = headerMap(rows[headerIndex]);
  const fields = Object.fromEntries(requiredHeaders.map(header => [
    header.key, column(headers, header.name, header.aliases || [])
  ]));
  const startRow = XLSX.utils.decode_range(sheet['!ref'] || 'A1').s.r;
  const records = [];
  let rejectedRows = 0;
  for (let i = headerIndex + 1; i < rows.length; i += 1) {
    const row = rows[i] || [];
    if (!row.some(value => textCell(value))) continue;
    const raw = Object.fromEntries(Object.entries(fields).map(([field, index]) => [
      field, index >= 0 ? row[index] : ''
    ]));
    // CABLE_DB has a separate temperature/installation/grouping correction
    // factor table after the cable products. It is not a product catalogue row.
    if (kind === 'cables' && normalizeKey(raw.make) === 'PARAMETER' &&
        normalizeKey(raw.category) === 'VALUE' && normalizeKey(raw.sizeMm2) === 'FACTOR') break;
    const record = cleanRecordForRow(raw, startRow + i + 1);
    if (record) records.push(record);
    else {
      const requiredValues = requiredHeaders.filter(header => !header.optional)
        .map(header => textCell(raw[header.key])).filter(Boolean);
      const isRepeatedHeader = requiredValues.some(value => /^(?:MAKE|MODEL|CATEGORY)$/i.test(value));
      // Single-cell section labels are not product rows; partially populated
      // identities are counted so the sync status can flag them for review.
      if (requiredValues.length >= 2 && !isRepeatedHeader) rejectedRows += 1;
    }
    if (records.length > maxRows) throw catalogError('EXCEL_' + tag + '_ROW_LIMIT');
  }
  if (!records.length) throw catalogError('EXCEL_' + tag + '_CATALOG_EMPTY');
  return { sheet: sheetName, records, rejectedRows };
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

/** Parse the quotation-facing product tabs only. Customer/site, costing,
 * macros, formulas, rules and report sheets are deliberately never returned. */
export function parseProductCatalogWorkbook(input) {
  const bytes = bytesOf(input);
  const moduleData = parseModuleCatalogWorkbook(bytes);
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
  const inverter = productSheetRows(workbook, 'inverters', [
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
  ], INVERTER_CATALOG_MAX_ROWS, cleanInverter);
  const cables = productSheetRows(workbook, 'cables', [
    { key: 'make', name: 'MAKE' }, { key: 'category', name: 'CATEGORY' },
    { key: 'sizeMm2', name: 'CABLE SIZE (sq.mm)', aliases: ['CABLE SIZE SQ MM'] },
    { key: 'material', name: 'MATERIAL' }, { key: 'ampacityA', name: 'AMPACITY (A)', optional: true },
    { key: 'dcResistanceOhmKm', name: 'DC RESISTANCE @20°C (Ω/km)', optional: true },
    { key: 'voltageRating', name: 'VOLTAGE RATING', optional: true }, { key: 'cores', name: 'CORE', optional: true },
    { key: 'insulation', name: 'INSULATION', optional: true }, { key: 'armoured', name: 'ARMOURED', optional: true },
    { key: 'standard', name: 'STANDARD', optional: true }
  ], CABLE_CATALOG_MAX_ROWS, cleanCable);
  const protection = productSheetRows(workbook, 'protection', [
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
  ], PROTECTION_CATALOG_MAX_ROWS, cleanProtection);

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
/* ------------------------------------------------------------- Drive writes
   Google refuses to let a service account create *files* in a personal My
   Drive folder ("Service Accounts do not have storage quota"); empty folders
   are allowed, files are not. So once the office signs in with the company
   mailbox, its refresh token is kept as a secret and every photo, sheet and
   backup is created as that account. The service account stays as the fallback
   (reads, and any real Shared Drive where its own quota is not the limit). */
function oauthDriveConfig(env) {
  const clientId = String((env && env.GOOGLE_OAUTH_CLIENT_ID) || '').trim();
  const clientSecret = String((env && env.GOOGLE_OAUTH_CLIENT_SECRET) || '').trim();
  const refreshToken = String((env && env.GOOGLE_OAUTH_REFRESH_TOKEN) || '').trim();
  if (!clientId || !clientSecret || !refreshToken) return null;
  return { clientId, clientSecret, refreshToken };
}
async function userAccessToken(config, fetchImpl, scope) {
  const cacheKey = 'user::' + config.clientId + '::' + scope;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60000) return cached.accessToken;
  let response;
  try {
    response = await fetchImpl(DRIVE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: config.refreshToken,
        grant_type: 'refresh_token'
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
/* One token for every Drive write: the signed-in company mailbox when its
   refresh token is configured, otherwise the service account. Returns null
   when neither is configured, so callers keep their existing reason codes. */
async function driveAuth(env, fetchImpl, scope = DRIVE_RW_SCOPE) {
  const user = oauthDriveConfig(env);
  if (user) return { token: await userAccessToken(user, fetchImpl, scope), mode: 'user' };
  let sa = null;
  try { sa = JSON.parse(String((env && env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON) || '')); } catch (_) { sa = null; }
  if (!sa || !sa.client_email) return null;
  return { token: await serviceAccountToken(sa, fetchImpl, scope), mode: 'service_account' };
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
  const fileId = String(env.GOOGLE_DRIVE_PRODUCT_CATALOG_FILE_ID || env.GOOGLE_DRIVE_MODULE_CATALOG_FILE_ID || '').trim();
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

function cleanDateCell(v) {
  if (v == null || v === "") return "";
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === "number" && Number.isFinite(v) && v > 20000 && v < 80000) {
    const d = new Date(Math.round((v - 25569) * 86400 * 1000));
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  const iso = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) return dmy[3] + "-" + dmy[2].padStart(2, "0") + "-" + dmy[1].padStart(2, "0");
  return s.slice(0, 40);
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

export function normalizeGoogleAmcSource(rawInput, preferredType) {
  const raw = String(rawInput || "").trim();
  if (!raw) return { fileId: "", sourceType: "none", sourceUrl: "" };
  const sheetMatch = raw.match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{12,200})/);
  if (sheetMatch) {
    return {
      fileId: sheetMatch[1],
      sourceType: "gsheet",
      sourceUrl: "https://docs.google.com/spreadsheets/d/" + sheetMatch[1]
    };
  }
  const driveFileMatch = raw.match(/^https:\/\/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?id=)([A-Za-z0-9_-]{12,200})/);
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

export function computeAmcFingerprint(payload) {
  const sites = (Array.isArray(payload && payload.sites) ? payload.sites : [])
    .map((s) => ({
      code: String(s.siteCode || s.code || "").trim().toUpperCase(),
      name: String(s.siteName || s.name || "").trim(),
      customer: String(s.customerName || s.customer || "").trim(),
      phone: String(s.phone || "").trim(),
      location: String(s.location || "").trim(),
      kw: String(s.capacityKw || s.kw || "").trim(),
      subsidy: normalizeAmcSubsidy(s.subsidy),
      amc: normalizeAmcStatusLabel(s.amcStatus || s.amc),
      start: cleanDateCell(s.startDate || s.amcStart),
      end: cleanDateCell(s.endDate || s.amcEnd),
      scope: normalizeAmcScope(s.serviceScope || s.scope),
      freq: normalizeAmcFreq(s.visitFreq || s.freq),
      remarks: String(s.remarks || s.notes || "").trim()
    }))
    .sort((a, b) => (a.code + "::" + a.name).localeCompare(b.code + "::" + b.name));
  const tasksCount = Array.isArray(payload && payload.tasks) ? payload.tasks.length : 0;
  const tasksDigest = (Array.isArray(payload && payload.tasks) ? payload.tasks : [])
    .map((t) => [t.id, t.siteId, t.type, t.scheduledDate, t.status, t.assignedTo, t.completedAt].join("|"))
    .sort()
    .join(";");
  return createHash("sha256")
    .update(JSON.stringify({ sites, tasksCount, tasksDigest }))
    .digest("hex");
}

function findAmcSiteSheet(workbook) {
  const names = workbook.SheetNames || [];
  const preferred = ["SITES MASTER", "SITES", "AMC SITES", "SITES LIST", "AMC"];
  for (const target of preferred) {
    const hit = names.find((n) => normalizeKey(n) === target);
    if (hit) return hit;
  }
  return names[0] || "";
}

export function parseAmcWorkbook(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : bytesOf(input);
  if (!bytes.byteLength || bytes.byteLength > AMC_SYNC_MAX_BYTES) {
    throw catalogError("EXCEL_WORKBOOK_SIZE_INVALID");
  }
  let workbook;
  try {
    workbook = XLSX.read(bytes, { type: "array", bookVBA: false, cellDates: true });
  } catch (_) {
    throw catalogError("EXCEL_WORKBOOK_INVALID");
  }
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
    /* The office's own sheet marks AMC with two tick columns, not a status cell. */
    onlyVisit: column(h, "AMC ONLY VISIT", ["ONLY VISIT", "AMC ONLY VISITS"]),
    cleaning: column(h, "AMC MODULE CLEANING", ["MODULE CLEANING", "AMC CLEANING"]),
    start: column(h, "AMC START", ["START DATE", "AMC START DATE"]),
    end: column(h, "AMC END", ["END DATE", "AMC END DATE"]),
    scope: column(h, "SERVICE SCOPE", ["SCOPE", "PLAN", "PLAN TYPE"]),
    freq: column(h, "VISIT FREQUENCY", ["FREQUENCY", "FREQ"]),
    nextVisit: column(h, "NEXT VISIT", ["NEXT SERVICE", "NEXT SERVICE DATE"]),
    assignedName: column(h, "ASSIGNED TO", ["ENGINEER", "TECHNICIAN", "ASSIGNED NAME"]),
    remarks: column(h, "REMARKS", ["NOTES", "COMMENT", "OBSERVATIONS"]),
    src: column(h, "SOURCE", ["SRC"]),
    id: column(h, "ID", ["RECORD ID"])
  };
  const sites = [];
  for (let i = headerIdx + 1; i < rows.length && sites.length < 2000; i += 1) {
    const r = rows[i];
    if (!Array.isArray(r) || r.every((c) => textCell(c) === "")) continue;
    const siteName = cols.name >= 0 ? textCell(r[cols.name]) : "";
    const customerName = cols.customer >= 0 ? textCell(r[cols.customer]) : "";
    if (!siteName && !customerName) continue;
    /* "AMC (Only Visit)" / "AMC (Module Cleaning)" are the only AMC evidence the
       office sheet carries, so a tick there decides both status and scope. A
       dedicated AMC Status / Service Scope column, when present, always wins. */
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
      capacityKw: cols.kw >= 0 ? textCell(r[cols.kw]).slice(0, 40) : "",
      /* A blank cell stays blank so an import can never replace a known subsidy with "Non-subsidy". */
      subsidy: cols.subsidy >= 0 && textCell(r[cols.subsidy]) ? normalizeAmcSubsidy(r[cols.subsidy]) : "",
      amcStatus: cols.amc >= 0 && textCell(r[cols.amc]) ? normalizeAmcStatusLabel(r[cols.amc])
        : (amcMark ? "Active" : "No AMC"),
      startDate: cols.start >= 0 ? cleanDateCell(r[cols.start]) : "",
      endDate: cols.end >= 0 ? cleanDateCell(r[cols.end]) : "",
      serviceScope: cols.scope >= 0 && textCell(r[cols.scope]) ? normalizeAmcScope(r[cols.scope])
        : (markCleaning ? "Cleaning + Visit" : markOnlyVisit ? "Only visit – No cleaning" : "Not confirmed"),
      visitFreq: cols.freq >= 0 ? normalizeAmcFreq(r[cols.freq]) : "Not set",
      nextServiceAt: cols.nextVisit >= 0 ? cleanDateCell(r[cols.nextVisit]) : "",
      assignedName: cols.assignedName >= 0 ? textCell(r[cols.assignedName]).slice(0, 120) : "",
      remarks: cols.remarks >= 0 ? textCell(r[cols.remarks]).slice(0, 1000) : "",
      sourceLabel: cols.src >= 0 && textCell(r[cols.src]) ? textCell(r[cols.src]).slice(0, 120) : "Excel import"
    });
  }
  const sheetHash = createHash("sha256").update(bytes).digest("hex");
  return {
    sheetName,
    sites,
    workbookHash: sheetHash,
    sitesFingerprint: computeAmcFingerprint({ sites, tasks: [] })
  };
}

const photoDriveUrl = (p) => (p && p.drive && typeof p.drive.url === "string") ? p.drive.url : "";

export function buildAmcWorkbookRows({ sites = [], tasks = [], workEntries = [], auditLogs = [], users = [] }) {
  /* Every photo the field app uploads lands in the connected Google Drive. The
     workbook only carries the link, so the sheet stays small while the office
     can still open the original from the row. "Last Photo" on Sites Master is
     the newest photo for that site, which is what the AMC team asks for. */
  const lastPhotoBySite = new Map();
  for (const w of workEntries) {
    const photos = Array.isArray(w.photos) ? w.photos : [];
    const link = photos.map(photoDriveUrl).find(Boolean);
    if (!link) continue;
    for (const key of [String(w.siteId || ""), String(w.siteCode || "")]) {
      if (!key) continue;
      const prev = lastPhotoBySite.get(key);
      if (!prev || String(w.at || "") >= String(prev.at || "")) lastPhotoBySite.set(key, { at: w.at || "", link, count: photos.length });
    }
  }
  const siteRows = [
    ["Sr No", "Site Code", "Site Name", "Customer", "Phone", "Location", "Capacity (kWp)", "Subsidy", "AMC Status", "AMC Start", "AMC End", "Service Scope", "Visit Frequency", "Last Visit", "Next Visit", "Visits Count", "Assigned To", "Remarks", "Source", "Updated At", "Updated By", "ID", "Last Photo"]
  ];
  sites.forEach((s, i) => {
    siteRows.push([
      i + 1,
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
      s.id || "",
      (lastPhotoBySite.get(String(s.id || "")) || lastPhotoBySite.get(String(s.siteCode || "")) || {}).link || ""
    ]);
  });
  const taskRows = [
    ["Sr No", "Task ID", "Site Code", "Site Name", "Location", "Customer", "Type", "Scheduled Date", "Assigned Engineer", "Status", "Hold Reason", "Started At", "Completed At", "Updated At", "Updated By", "Notes"]
  ];
  tasks.forEach((t, i) => {
    taskRows.push([
      i + 1,
      t.id || "", t.siteCode || "", t.siteName || "", t.location || "", t.customerName || "",
      t.type || "Cleaning", t.scheduledDate || "", t.assignedName || "", t.status || "Scheduled",
      t.holdReason || "", t.startedAt || "", t.completedAt || "", t.updatedAt || "",
      t.lastByName || "", t.notes || ""
    ]);
  });
  const workRows = [
    ["Sr No", "Entry ID", "Task ID", "Site Code", "Site Name", "Action", "Summary", "Hold Reason", "Module Cleaning", "Inverter & String", "ACDB / DCDB", "Earthing & Structure", "Photos Count", "Recorded By", "Timestamp", "Photo 1", "Photo 2", "Photo 3", "Photo 4", "Photo 5", "Photo 6"]
  ];
  workEntries.forEach((w, i) => {
    const chk = w.checklist && typeof w.checklist === "object" ? w.checklist : {};
    const photos = Array.isArray(w.photos) ? w.photos : [];
    const links = photos.map(photoDriveUrl);
    workRows.push([
      i + 1,
      w.id || "", w.taskId || "", w.siteCode || "", w.siteName || "", w.action || "",
      w.summary || "", w.holdReason || "", chk.modules || "", chk.inverter || "",
      chk.acdb || "", chk.earthing || "", photos.length, w.byName || "", w.at || "",
      links[0] || "", links[1] || "", links[2] || "", links[3] || "", links[4] || "", links[5] || ""
    ]);
  });
  const auditRows = [
    ["Sr No", "Timestamp", "User", "Role", "Entity", "Summary", "Details"]
  ];
  auditLogs.forEach((a, i) => {
    auditRows.push([i + 1, a.at || "", a.byName || "", a.byRole || "", a.entity || "", a.summary || "", a.details || ""]);
  });
  /* Team Members belongs in the same workbook: the office asks "who covers this
     site" while reading the site row. Assignment counts come from the site
     sheet's own Assigned To column, so the two sheets agree. */
  const teamRows = [
    ["Sr No", "Team Member", "Role", "Department", "Email", "Phone", "Status", "Sites Assigned", "Joined On", "Last Seen"]
  ];
  const countBy = new Map();
  for (const s of sites) {
    const key = String(s.assignedName || "").trim().toLowerCase();
    if (key) countBy.set(key, (countBy.get(key) || 0) + 1);
  }
  users.forEach((u, i) => {
    const name = String(u.name || u.email || "").trim();
    const disabled = u.disabled === true || u.disabled === 1 || u.disabled === "1";
    teamRows.push([
      i + 1,
      name,
      String(u.roleCustom || u.role_custom || u.role || "").trim(),
      String(u.department || "").trim(),
      String(u.email || "").trim(),
      String(u.phone || "").trim(),
      disabled ? "Disabled" : "Active",
      countBy.get(name.toLowerCase()) || 0,
      String(u.createdAt || u.created_at || "").slice(0, 10),
      String(u.lastSeen || u.last_seen || "").slice(0, 10)
    ]);
  });
  return { siteRows, taskRows, workRows, auditRows, teamRows };
}

export function buildAmcWorkbookBytes(data) {
  const { siteRows, taskRows, workRows, auditRows, teamRows } = buildAmcWorkbookRows(data || {});
  const wb = XLSX.utils.book_new();
  const makeSheet = (rows, widths) => {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    if (Array.isArray(widths)) ws["!cols"] = widths.map((wch) => ({ wch }));
    return ws;
  };
  XLSX.utils.book_append_sheet(wb, makeSheet(siteRows, [6, 10, 34, 22, 15, 18, 14, 14, 18, 12, 12, 22, 15, 12, 12, 12, 18, 34, 20, 22, 18, 16, 40]), "Sites Master");
  XLSX.utils.book_append_sheet(wb, makeSheet(teamRows, [6, 26, 16, 20, 30, 18, 12, 14, 12, 12]), "Team Members");
  XLSX.utils.book_append_sheet(wb, makeSheet(taskRows, [6, 16, 10, 30, 16, 20, 12, 14, 20, 14, 24, 22, 22, 22, 18, 30]), "Visits & Cleaning");
  XLSX.utils.book_append_sheet(wb, makeSheet(workRows, [6, 16, 16, 10, 28, 12, 34, 22, 18, 18, 18, 20, 12, 18, 22, 40, 40, 40, 40, 40, 40]), "Work & Photo Log");
  XLSX.utils.book_append_sheet(wb, makeSheet(auditRows, [6, 22, 18, 14, 24, 34, 38]), "Audit Trail");
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" });
  return new Uint8Array(out);
}

function isAllowedGoogleDownloadUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    return u.protocol === "https:" && (
      u.hostname === "docs.google.com" ||
      u.hostname === "www.googleapis.com" ||
      u.hostname.endsWith(".googleusercontent.com")
    );
  } catch (_) {
    return false;
  }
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
    const token = await serviceAccountToken(sa, fetchImpl, DRIVE_SCOPE);
    const headers = { Authorization: "Bearer " + token };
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
    if (options.metaOnly) {
      return {
        metaOnly: true,
        fileId,
        fileName: meta.name || "",
        mimeType: meta.mimeType || "",
        modifiedTime: meta.modifiedTime || "",
        remoteChecksum: meta.md5Checksum || meta.modifiedTime || "",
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
      fileName: meta.name || (isGoogleSheet ? "KTM AMC Master (Google Sheet)" : "KTM AMC Master.xlsx"),
      mimeType: meta.mimeType || "",
      modifiedTime: meta.modifiedTime || "",
      remoteChecksum: meta.md5Checksum || sha,
      bytes,
      parsed,
      usedServiceAccount: true
    };
  }
  const exportUrl = "https://docs.google.com/spreadsheets/d/" + encodeURIComponent(fileId) + "/export?format=xlsx";
  let res = await fetchImpl(exportUrl, { signal: abortAfter(15000), redirect: "manual" });
  let hops = 0;
  while (res && res.status >= 300 && res.status < 400 && hops < 4) {
    const loc = res.headers.get("location");
    if (!loc || !isAllowedGoogleDownloadUrl(loc)) throw catalogError("EXCEL_DRIVE_FILE_UNAVAILABLE");
    res = await fetchImpl(loc, { signal: abortAfter(15000), redirect: "manual" });
    hops += 1;
  }
  if (!res || !res.ok) throw catalogError("EXCEL_DRIVE_FILE_UNAVAILABLE");
  const bytes = await boundedArrayBuffer(res, AMC_SYNC_MAX_BYTES);
  const parsed = parseAmcWorkbook(bytes);
  const sha = createHash("sha256").update(bytes).digest("hex");
  return {
    fileId,
    fileName: "KTM AMC Google Sheet",
    mimeType: "application/vnd.google-apps.spreadsheet",
    modifiedTime: res.headers.get("last-modified") || "",
    remoteChecksum: sha,
    bytes,
    parsed,
    usedServiceAccount: false
  };
}

export async function pushAmcWorkbookToGoogle(config, data, env = {}, options = {}) {
  let fileId = String((config && config.fileId) || "").trim();
  let sa = null;
  if (env && env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON) {
    try { sa = JSON.parse(String(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON)); } catch (_) { sa = null; }
  }
  const fetchImpl = options.fetch || fetch;
  let token;
  try {
    const auth = await driveAuth(env, fetchImpl, DRIVE_RW_SCOPE);
    if (!auth) return { pushed: false, reason: sa ? "WRITE_SCOPE_UNAVAILABLE" : "NO_SERVICE_ACCOUNT" };
    token = auth.token;
  } catch (_) {
    return { pushed: false, reason: "WRITE_SCOPE_UNAVAILABLE" };
  }
  /* No file connected yet: when the company shared one folder with the service
     account, the workbook is created inside that folder on the first push, so
     the office never has to make the sheet by hand. */
  let createdFileId = "";
  if (!/^[A-Za-z0-9_-]{12,200}$/.test(fileId)) {
    let ensured = null;
    try { ensured = await ensureAmcWorkbookFile(env, fetchImpl, token); } catch (_) { ensured = null; }
    if (!ensured) return { pushed: false, reason: "NO_FILE_ID" };
    fileId = ensured.id;
    if (ensured.created) createdFileId = ensured.id;
  }
  const headers = { Authorization: "Bearer " + token };
  const metaUrl = new URL("/drive/v3/files/" + encodeURIComponent(fileId), GOOGLE_API_ORIGIN);
  metaUrl.searchParams.set("supportsAllDrives", "true");
  metaUrl.searchParams.set("fields", "id,name,mimeType,modifiedTime,md5Checksum");
  const metaRes = await fetchImpl(metaUrl.toString(), { headers, signal: abortAfter(10000), redirect: "manual" });
  if (!metaRes.ok) return { pushed: false, reason: "DRIVE_META_FAILED" };
  const meta = await metaRes.json();
  if (meta.mimeType === "application/vnd.google-apps.spreadsheet") {
    const { siteRows, taskRows, workRows, auditRows, teamRows } = buildAmcWorkbookRows(data);
    const valueRanges = [
      { range: "Sites Master!A1", values: siteRows },
      { range: "Team Members!A1", values: teamRows },
      { range: "Visits & Cleaning!A1", values: taskRows },
      { range: "Work & Photo Log!A1", values: workRows },
      { range: "Audit Trail!A1", values: auditRows }
    ];
    const sheetInfoRes = await fetchImpl(SHEETS_API_ORIGIN + "/v4/spreadsheets/" + encodeURIComponent(fileId) + "?fields=sheets.properties.title", { headers, signal: abortAfter(10000), redirect: "manual" });
    if (!sheetInfoRes.ok) return { pushed: false, reason: "SHEETS_WRITE_FORBIDDEN" };
    const sheetInfo = await sheetInfoRes.json();
    const existingTitles = new Set((sheetInfo.sheets || []).map((s) => s.properties && s.properties.title));
    const addRequests = ["Sites Master", "Team Members", "Visits & Cleaning", "Work & Photo Log", "Audit Trail"]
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
    const batchRes = await fetchImpl(SHEETS_API_ORIGIN + "/v4/spreadsheets/" + encodeURIComponent(fileId) + "/values:batchUpdate", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ valueInputOption: "USER_ENTERED", data: valueRanges }),
      signal: abortAfter(15000),
      redirect: "manual"
    });
    if (!batchRes.ok) return { pushed: false, reason: "SHEETS_BATCH_WRITE_FAILED" };
    return { pushed: true, mode: "google_sheets_api", fileId, createdFileId, modifiedTime: new Date().toISOString() };
  }
  const bytes = buildAmcWorkbookBytes(data);
  const uploadUrl = GOOGLE_API_ORIGIN + "/upload/drive/v3/files/" + encodeURIComponent(fileId) + "?uploadType=media&supportsAllDrives=true";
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
  return { pushed: true, mode: "drive_media", fileId, createdFileId, modifiedTime: upMeta.modifiedTime || new Date().toISOString(), remoteChecksum: upMeta.md5Checksum || "" };
}

/* -------------------------------------------------------------------------
   Field photos on Google Drive.

   The office keeps everything in the company Drive (ktmenergyexperts@gmail.com),
   not a personal one. One folder is shared with the service account as Editor:
   `GOOGLE_DRIVE_ROOT_FOLDER_ID`, or explicitly `GOOGLE_DRIVE_PHOTO_FOLDER_ID`.
   Inside it the worker keeps a "KTM Field Photos" folder and files every photo
   as `<site code>_<site>_<date>_<time>_<label>.jpg`. Links are written into the
   AMC workbook so the sheet shows which photo belongs to which visit.
   ------------------------------------------------------------------------- */
const PHOTO_FOLDER_NAME = "KTM Field Photos";
const AMC_WORKBOOK_NAME = "KTM AMC Master";
const driveCache = new Map();

function driveId(value) {
  const s = String(value || "").trim();
  return /^[A-Za-z0-9_-]{10,200}$/.test(s) ? s : "";
}
function driveEsc(value) {
  return String(value || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}
async function driveApi(fetchImpl, token, path, init = {}) {
  const res = await fetchImpl(GOOGLE_API_ORIGIN + path, {
    ...init,
    headers: { Authorization: "Bearer " + token, ...(init.headers || {}) },
    signal: init.signal || abortAfter(12000),
    redirect: "manual"
  });
  if (!res.ok) {
    let detail = "";
    try { detail = String((await res.json()).error?.message || "").slice(0, 200); } catch (_) {}
    throw catalogError("DRIVE_" + res.status + (detail ? ": " + detail : ""));
  }
  if (res.status === 204) return {};
  try { return await res.json(); } catch (_) { return {}; }
}
async function driveFind(fetchImpl, token, name, mimeType, parentId) {
  const clauses = ["name = '" + driveEsc(name) + "'", "trashed = false"];
  if (mimeType) clauses.push("mimeType = '" + mimeType + "'");
  if (parentId) clauses.push("'" + parentId + "' in parents");
  const q = new URLSearchParams({
    q: clauses.join(" and "),
    fields: "files(id,name,mimeType,webViewLink)",
    pageSize: "5",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true"
  });
  const out = await driveApi(fetchImpl, token, "/drive/v3/files?" + q.toString());
  const hit = (out.files || [])[0];
  return hit ? { id: hit.id, name: hit.name, mimeType: hit.mimeType, url: hit.webViewLink || "", created: false } : null;
}
async function driveCreate(fetchImpl, token, name, mimeType, parentId) {
  const q = new URLSearchParams({ fields: "id,name,mimeType,webViewLink", supportsAllDrives: "true" });
  const body = { name, mimeType };
  if (parentId) body.parents = [parentId];
  const created = await driveApi(fetchImpl, token, "/drive/v3/files?" + q.toString(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return { id: created.id, name: created.name || name, mimeType: created.mimeType || mimeType, url: created.webViewLink || "", created: true };
}
function amcRootFolderId(env) {
  return driveId(env && env.GOOGLE_DRIVE_ROOT_FOLDER_ID) || driveId(env && env.GOOGLE_DRIVE_AMC_PARENT_FOLDER_ID) || driveId(env && env.GDRIVE_FOLDER_ID);
}
export function isAmcDriveConfigured(env) {
  return Boolean(driveId(env && env.GOOGLE_DRIVE_AMC_FILE_ID) || amcRootFolderId(env));
}
async function ensureAmcWorkbookFile(env, fetchImpl, token) {
  const explicit = driveId(env && env.GOOGLE_DRIVE_AMC_FILE_ID);
  if (explicit) return { id: explicit, created: false };
  const root = amcRootFolderId(env);
  if (!root) return null;
  const cacheKey = "amc-sheet::" + root;
  const cached = driveCache.get(cacheKey);
  if (cached) return cached;
  const existing = await driveFind(fetchImpl, token, AMC_WORKBOOK_NAME, "application/vnd.google-apps.spreadsheet", root);
  const file = existing || await driveCreate(fetchImpl, token, AMC_WORKBOOK_NAME, "application/vnd.google-apps.spreadsheet", root);
  driveCache.set(cacheKey, file);
  return file;
}
async function resolvePhotoFolder(env, fetchImpl, token) {
  const explicit = driveId(env && env.GOOGLE_DRIVE_PHOTO_FOLDER_ID);
  if (explicit) return { id: explicit, name: PHOTO_FOLDER_NAME, created: false };
  const root = amcRootFolderId(env);
  if (!root) return null;
  const cacheKey = "photo-folder::" + root;
  const cached = driveCache.get(cacheKey);
  if (cached) return cached;
  const existing = await driveFind(fetchImpl, token, PHOTO_FOLDER_NAME, "application/vnd.google-apps.folder", root);
  const folder = existing || await driveCreate(fetchImpl, token, PHOTO_FOLDER_NAME, "application/vnd.google-apps.folder", root);
  driveCache.set(cacheKey, folder);
  return folder;
}
function photoFileName(meta = {}) {
  const pad = (n) => String(n).padStart(2, "0");
  const at = meta.takenAt ? new Date(meta.takenAt) : new Date();
  const when = Number.isNaN(at.getTime()) ? new Date() : at;
  const date = when.getUTCFullYear() + "-" + pad(when.getUTCMonth() + 1) + "-" + pad(when.getUTCDate());
  const time = pad(when.getUTCHours()) + "" + pad(when.getUTCMinutes());
  const code = String(meta.siteCode || "SITE").replace(/[^A-Za-z0-9-]+/g, "-").slice(0, 24) || "SITE";
  const site = String(meta.siteName || "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "Site";
  const label = String(meta.label || "Site").replace(/[^A-Za-z]+/g, "") || "Site";
  const n = Number(meta.index) || 1;
  return code + "_" + site + "_" + date + "_" + time + "_" + label + (n > 1 ? "-" + n : "") + ".jpg";
}
function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** Upload one stamped field photo into the company Drive folder.
 *  Returns { uploaded, id, url, thumb } or { uploaded: false, reason }. */
export async function uploadFieldPhotoToDrive(dataUrl, meta = {}, env = {}, options = {}) {
  const m = String(dataUrl || "").match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return { uploaded: false, reason: "BAD_IMAGE" };
  const fetchImpl = options.fetch || fetch;
  let auth = null;
  try { auth = await driveAuth(env, fetchImpl, DRIVE_RW_SCOPE); }
  catch (_) { return { uploaded: false, reason: "WRITE_SCOPE_UNAVAILABLE" }; }
  if (!auth) return { uploaded: false, reason: "NO_SERVICE_ACCOUNT" };
  const token = auth.token;
  let folder = null;
  try { folder = await resolvePhotoFolder(env, fetchImpl, token); } catch (_) { folder = null; }
  if (!folder) return { uploaded: false, reason: "NO_PHOTO_FOLDER" };
  if (String(meta.bytes || "").length > 6000000) return { uploaded: false, reason: "TOO_LARGE" };

  const mime = m[1].toLowerCase() === "image/jpg" ? "image/jpeg" : m[1].toLowerCase();
  const binary = atob(m[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  if (!bytes.length || bytes.length > 6000000) return { uploaded: false, reason: "TOO_LARGE" };

  const name = photoFileName(Object.assign({}, meta, { takenAt: meta.takenAt || new Date().toISOString() }));
  const boundary = "ktmphoto" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  const encoder = new TextEncoder();
  const head = encoder.encode(
    "--" + boundary + "\r\n" +
    "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
    JSON.stringify({ name, parents: [folder.id], mimeType: mime, appProperties: { source: "ktm-field", siteCode: String(meta.siteCode || "").slice(0, 60) } }) + "\r\n" +
    "--" + boundary + "\r\n" +
    "Content-Type: " + mime + "\r\n\r\n"
  );
  const tail = encoder.encode("\r\n--" + boundary + "--\r\n");
  const body = concatBytes([head, bytes, tail]);
  const params = new URLSearchParams({ uploadType: "multipart", supportsAllDrives: "true", fields: "id,name,webViewLink" });
  let up;
  try {
    up = await driveApi(fetchImpl, token, "/upload/drive/v3/files?" + params.toString(), {
      method: "POST",
      headers: { "Content-Type": "multipart/related; boundary=" + boundary },
      body,
      signal: abortAfter(20000)
    });
  } catch (e) {
    return { uploaded: false, reason: String((e && e.message) || "UPLOAD_FAILED").slice(0, 120) };
  }
  if (!up || !up.id) return { uploaded: false, reason: "UPLOAD_FAILED" };

  /* The office opens these links from Excel/Sheets, so they have to work for a
     signed-in viewer without extra sharing. Set GOOGLE_DRIVE_PHOTO_SHARE=private
     to keep the folder's own permissions instead. */
  if (String(env && env.GOOGLE_DRIVE_PHOTO_SHARE || "link").toLowerCase() !== "private") {
    try {
      await driveApi(fetchImpl, token, "/drive/v3/files/" + encodeURIComponent(up.id) + "/permissions?supportsAllDrives=true", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "reader", type: "anyone" })
      });
    } catch (_) { /* link still opens for the shared folder's members */ }
  }
  const driveUrl = up.webViewLink || ("https://drive.google.com/file/d/" + up.id + "/view");
  return {
    uploaded: true,
    id: up.id,
    url: driveUrl,
    thumb: "https://drive.google.com/thumbnail?id=" + encodeURIComponent(up.id) + "&sz=w800",
    folder: folder.name || PHOTO_FOLDER_NAME
  };
}

const QUOTATION_FOLDER_NAME = 'KTM Proposals';
async function resolveQuotationFolder(env, fetchImpl, token) {
  const explicit = driveId(env && env.GOOGLE_DRIVE_QUOTATION_FOLDER_ID);
  if (explicit) return { id: explicit, name: QUOTATION_FOLDER_NAME, created: false };
  const root = amcRootFolderId(env) || driveId(env && env.GDRIVE_FOLDER_ID);
  if (!root) return null;
  const cacheKey = 'quotation-folder::' + root;
  const cached = driveCache.get(cacheKey);
  if (cached) return cached;
  const existing = await driveFind(fetchImpl, token, QUOTATION_FOLDER_NAME, 'application/vnd.google-apps.folder', root);
  const folder = existing || await driveCreate(fetchImpl, token, QUOTATION_FOLDER_NAME, 'application/vnd.google-apps.folder', root);
  driveCache.set(cacheKey, folder);
  return folder;
}
function quotationPdfFileName(meta = {}) {
  const pad = (n) => String(n).padStart(2, '0');
  const at = meta.date ? new Date(meta.date) : new Date();
  const when = Number.isNaN(at.getTime()) ? new Date() : at;
  const date = when.getFullYear() + '-' + pad(when.getMonth() + 1) + '-' + pad(when.getDate());
  const clean = (v) => String(v || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  const customer = clean(meta.customer || meta.customerName) || 'Customer';
  const location = clean(meta.location || meta.custAddress);
  const capacity = clean(meta.capacity || meta.capacityKw);
  const ref = clean(meta.ref || meta.propRef);
  return [customer, location, capacity ? capacity + 'kWp' : '', date, ref].filter(Boolean).join('_') + '.pdf';
}
async function driveFindQuotationUpload(fetchImpl, token, name, ref, folderId) {
  const clauses = [
    'trashed = false',
    "mimeType = 'application/pdf'",
    "'" + folderId + "' in parents"
  ];
  if (ref) clauses.push("appProperties has { key='ref' and value='" + driveEsc(ref) + "' }");
  else clauses.push("name = '" + driveEsc(name) + "'");
  const q = new URLSearchParams({
    q: clauses.join(' and '),
    fields: 'files(id,name,webViewLink)',
    pageSize: '1',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true'
  });
  const out = await driveApi(fetchImpl, token, '/drive/v3/files?' + q.toString());
  const hit = (out.files || [])[0];
  return hit ? { id: hit.id, name: hit.name, url: hit.webViewLink || '' } : null;
}

/** Read-only diagnostics for the quotation Drive folder. Never creates or
 *  uploads anything; reports the auth mode, root folder and whether the
 *  "KTM Proposals" folder already exists so a failure can be explained. */
export async function quotationDriveStatus(env = {}, options = {}) {
  const fetchImpl = options.fetch || fetch;
  const out = {
    ok: false,
    authMode: '',
    oauthConfigured: Boolean(oauthDriveConfig(env)),
    serviceAccountConfigured: false,
    rootFolderId: '',
    folderName: QUOTATION_FOLDER_NAME,
    folderFound: false,
    folderId: '',
    error: ''
  };
  try {
    const sa = JSON.parse(String((env && env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON) || ''));
    out.serviceAccountConfigured = Boolean(sa && sa.client_email);
  } catch (_) {}
  out.rootFolderId = amcRootFolderId(env) || driveId(env && env.GDRIVE_FOLDER_ID) || '';
  if (!out.rootFolderId) { out.error = 'NO_ROOT_FOLDER'; return out; }
  let auth = null;
  try { auth = await driveAuth(env, fetchImpl, DRIVE_RW_SCOPE); }
  catch (e) { out.error = 'AUTH: ' + String((e && e.message) || e).slice(0, 160); return out; }
  if (!auth) { out.error = 'NO_SERVICE_ACCOUNT'; return out; }
  out.authMode = auth.mode;
  try {
    const hit = await driveFind(fetchImpl, auth.token, QUOTATION_FOLDER_NAME, 'application/vnd.google-apps.folder', out.rootFolderId);
    out.folderFound = Boolean(hit);
    out.folderId = hit ? hit.id : '';
    out.ok = true;
  } catch (e) { out.error = String((e && e.message) || e).slice(0, 200); }
  return out;
}

/** Upload one generated quotation PDF into the company Drive folder.
 *  Returns { uploaded, id, url, name, folder } or { uploaded:false, reason }. */
export async function uploadQuotationPdfToDrive(data, meta = {}, env = {}, options = {}) {
  const raw = String(data || '').trim();
  let b64 = raw;
  let mime = 'application/pdf';
  const m = raw.match(/^data:([^;]+);base64,([A-Za-z0-9+/=]+)$/i);
  if (m) { mime = m[1].toLowerCase() === 'application/pdf' ? 'application/pdf' : m[1].toLowerCase(); b64 = m[2]; }
  if (!/^[A-Za-z0-9+/=]+$/.test(b64) || !b64.length) return { uploaded: false, reason: 'BAD_PDF' };
  const fetchImpl = options.fetch || fetch;
  let auth = null;
  try { auth = await driveAuth(env, fetchImpl, DRIVE_RW_SCOPE); }
  catch (_) { return { uploaded: false, reason: 'WRITE_SCOPE_UNAVAILABLE' }; }
  if (!auth) return { uploaded: false, reason: 'NO_SERVICE_ACCOUNT' };
  const token = auth.token;
  let folder = null;
  try { folder = await resolveQuotationFolder(env, fetchImpl, token); } catch (_) { folder = null; }
  if (!folder) return { uploaded: false, reason: 'NO_QUOTATION_FOLDER' };
  let binary;
  try { binary = atob(b64); } catch (_) { return { uploaded: false, reason: 'BAD_PDF' }; }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  if (!bytes.length || bytes.length > 25000000) return { uploaded: false, reason: 'TOO_LARGE' };

  const name = quotationPdfFileName(meta);
  const ref = String(meta.ref || meta.propRef || '').trim().slice(0, 80);
  let existing = null;
  try { existing = await driveFindQuotationUpload(fetchImpl, token, name, ref, folder.id); } catch (_) { existing = null; }
  if (existing) {
    return {
      uploaded: false,
      duplicate: true,
      reason: 'ALREADY_IN_DRIVE',
      id: existing.id,
      url: existing.url || ('https://drive.google.com/file/d/' + existing.id + '/view'),
      name: existing.name || name,
      folder: folder.name || QUOTATION_FOLDER_NAME
    };
  }
  const boundary = 'ktmquote' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  const encoder = new TextEncoder();
  const metaPart = { name, parents: [folder.id], mimeType: mime, appProperties: { source: 'quotation-studio', customer: String(meta.customer || meta.customerName || '').slice(0, 80), ref: String(meta.ref || meta.propRef || '').slice(0, 80) } };
  const head = encoder.encode(
    '--' + boundary + '\r\n' +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metaPart) + '\r\n' +
    '--' + boundary + '\r\n' +
    'Content-Type: ' + mime + '\r\n\r\n'
  );
  const tail = encoder.encode('\r\n--' + boundary + '--\r\n');
  const body = concatBytes([head, bytes, tail]);
  const params = new URLSearchParams({ uploadType: 'multipart', supportsAllDrives: 'true', fields: 'id,name,webViewLink' });
  let up;
  try {
    up = await driveApi(fetchImpl, token, '/upload/drive/v3/files?' + params.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
      body,
      signal: abortAfter(60000)
    });
  } catch (e) {
    return { uploaded: false, reason: String((e && e.message) || 'UPLOAD_FAILED').slice(0, 120) };
  }
  if (!up || !up.id) return { uploaded: false, reason: 'UPLOAD_FAILED' };
  if (String(env && env.GOOGLE_DRIVE_PHOTO_SHARE || 'link').toLowerCase() !== 'private') {
    try {
      await driveApi(fetchImpl, token, '/drive/v3/files/' + encodeURIComponent(up.id) + '/permissions?supportsAllDrives=true', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'reader', type: 'anyone' })
      });
    } catch (_) { /* link still opens for folder members */ }
  }
  const driveUrl = up.webViewLink || ('https://drive.google.com/file/d/' + up.id + '/view');
  return { uploaded: true, id: up.id, url: driveUrl, name: up.name || name, folder: folder.name || QUOTATION_FOLDER_NAME };
}

/* -------------------------------------------------------------------------
   Full data backup into the company Drive.

   The live database stays in D1 — that is what every screen reads, and it is
   the only place that can answer a query. This is the office's own copy of all
   of it, in the same Drive they already open: one folder `KTM Backups`, one
   workbook with a sheet per table, plus the same data as JSON so it can be
   restored or inspected without Excel.

   Sensitive rows (session tokens, password reset codes, TOTP secrets, throttles)
   are never exported; the caller decides which tables and columns travel.
   ------------------------------------------------------------------------- */
const BACKUP_FOLDER_NAME = "KTM Backups";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function resolveBackupFolder(env, fetchImpl, token) {
  const explicit = driveId(env && env.GOOGLE_DRIVE_BACKUP_FOLDER_ID);
  if (explicit) return { id: explicit, name: BACKUP_FOLDER_NAME, created: false };
  const root = amcRootFolderId(env);
  if (!root) return null;
  const cacheKey = "backup-folder::" + root;
  const cached = driveCache.get(cacheKey);
  if (cached) return cached;
  const existing = await driveFind(fetchImpl, token, BACKUP_FOLDER_NAME, "application/vnd.google-apps.folder", root);
  const folder = existing || await driveCreate(fetchImpl, token, BACKUP_FOLDER_NAME, "application/vnd.google-apps.folder", root);
  driveCache.set(cacheKey, folder);
  return folder;
}

function backupStamp(when) {
  const d = when ? new Date(when) : new Date();
  const t = Number.isNaN(d.getTime()) ? new Date() : d;
  const pad = (n) => String(n).padStart(2, "0");
  return t.getUTCFullYear() + "-" + pad(t.getUTCMonth() + 1) + "-" + pad(t.getUTCDate()) +
    "_" + pad(t.getUTCHours()) + pad(t.getUTCMinutes());
}
function backupSheetName(name) {
  return String(name || "table").replace(/[\\/?*\[\]:]/g, "-").slice(0, 31) || "table";
}
function backupCellValue(value) {
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof ArrayBuffer) return "<binary " + value.byteLength + " bytes>";
  if (Array.isArray(value) || ArrayBuffer.isView(value)) return "<binary " + (value.byteLength || value.length) + " bytes>";
  try { return JSON.stringify(value); } catch (_) { return String(value); }
}

/** One workbook, one sheet per table, plus a "_Read me" sheet that lists the
 *  tables and how many rows each one held when the copy was taken. */
export function buildBackupWorkbookBytes(tables, meta = {}) {
  const map = tables && typeof tables === "object" ? tables : {};
  const names = Object.keys(map).sort();
  let totalRows = 0;
  const readme = [
    ["KTM Studio - full data backup"],
    ["Exported (UTC)", String(meta.exportedAt || "")],
    ["Taken by", String(meta.by || "Scheduled job")],
    [""],
    ["Sheet", "Rows"]
  ];
  for (const name of names) {
    totalRows += Array.isArray(map[name] && map[name].rows) ? map[name].rows.length : 0;
  }
  for (const name of names) {
    readme.push([backupSheetName(name), Array.isArray(map[name] && map[name].rows) ? map[name].rows.length : 0]);
  }
  readme.push([""], ["Total rows", totalRows]);
  readme.push([""], ["Passwords, session tokens and one-time codes are never included in this copy."]);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(readme), "_Read me");
  for (const name of names) {
    const t = map[name] || {};
    const rows = Array.isArray(t.rows) ? t.rows : [];
    const columns = (Array.isArray(t.columns) ? t.columns : []).filter((c) => c && c !== "__proto__");
    const header = columns.length ? columns : ["(empty)"];
    const aoa = [header].concat(rows.map((r) => header.map((c) => backupCellValue(r ? r[c] : ""))));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), backupSheetName(name));
  }
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
}

export function buildBackupJsonBytes(tables, meta = {}) {
  const body = {
    app: "quotation-studio",
    exportedAt: String(meta.exportedAt || ""),
    by: String(meta.by || "Scheduled job"),
    note: "Passwords, session tokens and one-time codes are not included.",
    tables: tables && typeof tables === "object" ? tables : {}
  };
  return new TextEncoder().encode(JSON.stringify(body));
}

async function driveUploadBytes(fetchImpl, token, spec = {}) {
  const bytes = spec.bytes instanceof Uint8Array ? spec.bytes : new Uint8Array(spec.bytes || []);
  if (!bytes.length) throw catalogError("EMPTY_UPLOAD");
  const boundary = "ktmbackup" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  const encoder = new TextEncoder();
  const metaPart = {
    name: spec.name,
    mimeType: spec.mimeType,
    appProperties: spec.appProperties || { source: "ktm-backup" }
  };
  if (Array.isArray(spec.parents) && spec.parents.length) metaPart.parents = spec.parents;
  const head = encoder.encode(
    "--" + boundary + "\r\n" +
    "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
    JSON.stringify(metaPart) + "\r\n" +
    "--" + boundary + "\r\n" +
    "Content-Type: " + (spec.mimeType || "application/octet-stream") + "\r\n\r\n"
  );
  const tail = encoder.encode("\r\n--" + boundary + "--\r\n");
  const body = concatBytes([head, bytes, tail]);
  const params = new URLSearchParams({ uploadType: "multipart", supportsAllDrives: "true", fields: "id,name,webViewLink,size" });
  const out = await driveApi(fetchImpl, token, "/upload/drive/v3/files?" + params.toString(), {
    method: "POST",
    headers: { "Content-Type": "multipart/related; boundary=" + boundary },
    body,
    signal: abortAfter(30000)
  });
  if (!out || !out.id) throw catalogError("UPLOAD_FAILED");
  return {
    id: out.id,
    name: out.name || spec.name,
    url: out.webViewLink || ("https://drive.google.com/file/d/" + out.id + "/view"),
    bytes: bytes.length
  };
}

/** Upload the whole database snapshot (workbook + JSON) into `KTM Backups`.
 *  Never throws: the caller reports the reason instead of failing a request. */
export async function backupDatabaseToDrive(snapshot, env = {}, options = {}) {
  const tables = (snapshot && snapshot.tables) || (snapshot && typeof snapshot === "object" ? snapshot : {});
  const meta = options.meta || {};
  let sa = null;
  try { sa = JSON.parse(String((env && env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON) || "")); } catch (_) { sa = null; }
  const fetchImpl = options.fetch || fetch;
  let auth = null;
  try { auth = await driveAuth(env, fetchImpl, DRIVE_RW_SCOPE); }
  catch (_) { return { uploaded: false, reason: "WRITE_SCOPE_UNAVAILABLE" }; }
  if (!auth) return { uploaded: false, reason: "NO_SERVICE_ACCOUNT" };
  const token = auth.token;
  let folder = null;
  try { folder = await resolveBackupFolder(env, fetchImpl, token); } catch (_) { folder = null; }
  if (!folder) return { uploaded: false, reason: "NO_BACKUP_FOLDER" };

  const exportedAt = meta.exportedAt || new Date().toISOString();
  const by = String(meta.by || "Scheduled job").slice(0, 80);
  const stamp = backupStamp(exportedAt);
  const names = Object.keys(tables);
  const rowCount = names.reduce((sum, n) => sum + ((tables[n] && Array.isArray(tables[n].rows)) ? tables[n].rows.length : 0), 0);
  const files = [];
  try {
    files.push(await driveUploadBytes(fetchImpl, token, {
      name: "KTM-Data-Backup_" + stamp + ".xlsx",
      mimeType: XLSX_MIME,
      parents: [folder.id],
      bytes: buildBackupWorkbookBytes(tables, { exportedAt, by }),
      appProperties: { source: "ktm-backup", kind: "workbook", stamp }
    }));
    files.push(await driveUploadBytes(fetchImpl, token, {
      name: "KTM-Data-Backup_" + stamp + ".json",
      mimeType: "application/json",
      parents: [folder.id],
      bytes: buildBackupJsonBytes(tables, { exportedAt, by }),
      appProperties: { source: "ktm-backup", kind: "json", stamp }
    }));
  } catch (e) {
    return {
      uploaded: false,
      reason: String((e && (e.code || e.message)) || "UPLOAD_FAILED").slice(0, 120),
      files,
      folderId: folder.id,
      folderUrl: "https://drive.google.com/drive/folders/" + folder.id
    };
  }
  return {
    uploaded: true,
    folder: folder.name || BACKUP_FOLDER_NAME,
    folderId: folder.id,
    folderUrl: "https://drive.google.com/drive/folders/" + folder.id,
    files,
    exportedAt,
    by,
    tables: names.length,
    rows: rowCount
  };
}
