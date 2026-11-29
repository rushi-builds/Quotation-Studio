/* Excel ↔ app agreement for the AMC sheet.
 *
 * The dashboard exports an AMC workbook and can import one back. If the
 * exporter ever writes a header the importer does not recognise (or the
 * importer changes a column name), a round trip silently loses data — site
 * codes, AMC status, capacity — and the office only notices weeks later in a
 * report. These checks pin the two ends together.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = await import(pathToFileURL(path.join(ROOT, 'platform/cloudflare/src/excel-module-catalog.mjs')).href);
const XLSX = createRequire(path.join(ROOT, 'platform/cloudflare/package.json'))('@e965/xlsx');

const site = {
  id: 'amc_s1',
  siteCode: 'S-003',
  siteName: 'Belsare Hospital - 20 KW',
  customerName: 'Belsare Trust',
  phone: '+91 98765 43210',
  location: 'Vishrantwadi',
  capacityKw: '20',
  subsidy: 'Subsidy',
  amcStatus: 'Active',
  startDate: '2026-01-01',
  endDate: '2027-01-01',
  serviceScope: 'Cleaning + Visit',
  visitFreq: 'Quarterly',
  lastServiceAt: '2026-06-10',
  nextServiceAt: '2026-09-10',
  visitCount: 3,
  assignedName: 'Ravi Patil',
  remarks: 'Water connection available',
  sourceLabel: 'Manual',
  updatedAt: '2026-11-01T10:00:00.000Z',
  updatedBy: 'Owner'
};

test('export → import keeps every AMC site field', () => {
  const bytes = catalog.buildAmcWorkbookBytes({
    sites: [site],
    tasks: [{
      id: 'amct_1', siteCode: 'S-003', siteName: site.siteName, location: site.location,
      customerName: site.customerName, type: 'Cleaning', scheduledDate: '2026-11-20',
      assignedName: 'Ravi Patil', status: 'Done', holdReason: '', startedAt: '2026-11-20T04:00:00.000Z',
      completedAt: '2026-11-20T06:00:00.000Z', updatedAt: '2026-11-20T06:00:00.000Z',
      lastByName: 'Ravi Patil', notes: 'Filters cleaned'
    }],
    workEntries: [],
    auditLogs: []
  });

  const parsed = catalog.parseAmcWorkbook(bytes);
  assert.equal(parsed.sites.length, 1, 'exactly one site must come back');
  const back = parsed.sites[0];

  assert.equal(back.siteCode, 'S-003');
  assert.equal(back.siteName, 'Belsare Hospital - 20 KW');
  assert.equal(back.customerName, 'Belsare Trust');
  assert.equal(back.phone, '+91 98765 43210');
  assert.equal(back.location, 'Vishrantwadi');
  assert.equal(back.capacityKw, '20', 'Capacity (kWp) must survive the round trip');
  assert.equal(back.amcStatus, 'Active', 'AMC Status must survive the round trip');
  assert.equal(back.subsidy, 'Subsidy');
  assert.equal(back.startDate, '2026-01-01');
  assert.equal(back.endDate, '2027-01-01');
  assert.equal(back.nextServiceAt, '2026-09-10');
  assert.equal(back.assignedName, 'Ravi Patil');
  assert.equal(back.remarks, 'Water connection available');
  assert.equal(back.id, 'amc_s1');
  assert.equal(back.serviceScope, 'Cleaning + Visit');
  assert.equal(back.visitFreq, 'Quarterly');
});

test('the office wording for scope still lands on the app\'s two scopes', () => {
  /* The author sheet says "Comprehensive" / "Preventive" / "Only visit". The app
     only stores two scopes, so the importer has to translate rather than drop. */
  assert.equal(catalog.normalizeAmcScope('Comprehensive'), 'Cleaning + Visit');
  assert.equal(catalog.normalizeAmcScope('Preventive'), 'Cleaning + Visit');
  assert.equal(catalog.normalizeAmcScope('Only visit'), 'Only visit – No cleaning');
  assert.equal(catalog.normalizeAmcScope('Visit only'), 'Only visit – No cleaning');
  assert.equal(catalog.normalizeAmcScope(''), 'Not confirmed');
});

test('the exported sheet is named so the importer prefers it', () => {
  const bytes = catalog.buildAmcWorkbookBytes({ sites: [site] });
  const parsed = catalog.parseAmcWorkbook(bytes);
  assert.equal(parsed.sheetName, 'Sites Master');
});

test('the task sheet is exported but never mistaken for sites', () => {
  const bytes = catalog.buildAmcWorkbookBytes({
    sites: [site],
    tasks: [{ id: 'amct_2', siteName: 'Another site', status: 'Scheduled', type: 'Visit' }]
  });
  const parsed = catalog.parseAmcWorkbook(bytes);
  assert.equal(parsed.sites.length, 1, 'only the Sites Master sheet may produce sites');
  assert.equal(parsed.sites[0].siteCode, 'S-003');
});

test('the office tick columns decide AMC status and scope', () => {
  /* The sheet the office actually keeps has no AMC Status cell: it ticks
     "AMC (Only Visit)" and/or "AMC (Module Cleaning)". Those ticks are the only
     AMC evidence in the file, so they must not be ignored. */
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Sr No', 'Site Name ', 'Location', 'AMC (Only Visit)', 'AMC (Module Cleaning)', 'Subsidy/Non Subsidy'],
    [1, 'Agarwal Technoplast', 'Chakan', '\u2713', '', 'Non Subsidy'],
    [2, 'Amstead Clothing - 54KWp', 'Kondhwa', '', '\u2713', 'Non Subsidy'],
    [3, 'Citypride Multiplex', 'Satara Road', '', '', 'Subsidy']
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Sites List');
  const parsed = catalog.parseAmcWorkbook(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));

  assert.equal(parsed.sites.length, 3);
  assert.equal(parsed.sites[0].amcStatus, 'Active', 'an only-visit tick means the site has AMC');
  assert.equal(parsed.sites[0].serviceScope, 'Only visit – No cleaning');
  assert.equal(parsed.sites[1].amcStatus, 'Active');
  assert.equal(parsed.sites[1].serviceScope, 'Cleaning + Visit');
  assert.equal(parsed.sites[2].amcStatus, 'No AMC');
  assert.equal(parsed.sites[2].serviceScope, 'Not confirmed');
});

test('an explicit AMC Status column still wins over the ticks', () => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Site Name', 'AMC (Only Visit)', 'AMC Status', 'Service Scope'],
    ['Belsare Hospital', '\u2713', 'Expired', 'Only visit – No cleaning']
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Sites List');
  const parsed = catalog.parseAmcWorkbook(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
  assert.equal(parsed.sites[0].amcStatus, 'Expired');
  assert.equal(parsed.sites[0].serviceScope, 'Only visit – No cleaning');
});

test('an office sheet without Site Code / AMC Status / Capacity still imports', () => {
  /* The real sheet the office keeps has no Site Code column and sometimes no
     capacity. Import must not invent codes and must not blank a known value. */
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['SR', 'Site Name', 'Location', 'Subsidy / Non Subsidy'],
    [1, 'KTM Plant One', 'Pune', ''],
    [2, 'KTM Plant Two', 'Nashik', 'Subsidy']
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Sites List');
  const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));

  const parsed = catalog.parseAmcWorkbook(bytes);
  assert.equal(parsed.sites.length, 2);
  assert.equal(parsed.sites[0].siteCode, '', 'a row number is not a site code');
  assert.equal(parsed.sites[0].subsidy, '', 'a blank subsidy cell stays blank');
  assert.equal(parsed.sites[1].subsidy, 'Subsidy');
  assert.equal(parsed.sites[0].capacityKw, '');
  assert.equal(parsed.sites[0].amcStatus, 'No AMC');
  assert.equal(parsed.sites[0].serviceScope, 'Not confirmed');
  assert.equal(parsed.sites[0].visitFreq, 'Not set');
});
