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
import fs from 'node:fs';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = await import(pathToFileURL(path.join(ROOT, 'platform/cloudflare/src/excel-module-catalog.mjs')).href);
const workerMod = await import(pathToFileURL(path.join(ROOT, 'platform/cloudflare/src/worker.js')).href);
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

test('Worker bidirectional AMC sync: auto-push on edit, auto-pull on open & status?fresh=1, upload import diff, and error surfacing', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(path.join(ROOT, 'platform/schema.sql'), 'utf8'));
  const d1Stmt = (sql, params) => {
    const text = String(sql);
    const verb = text.trim().split(/\s+/)[0].toUpperCase();
    const returnsRows = verb === 'SELECT' || verb === 'WITH' || verb === 'PRAGMA' ||
      verb === 'EXPLAIN' || /\bRETURNING\b/i.test(text);
    if (returnsRows) {
      return {
        run: async () => ({ success: true, meta: { changes: sqlite.prepare(sql).all(...params).length, last_row_id: 0 } }),
        first: async () => sqlite.prepare(sql).get(...params) ?? null,
        all: async () => ({ results: sqlite.prepare(sql).all(...params) })
      };
    }
    return {
      run: async () => {
        const info = sqlite.prepare(sql).run(...params);
        return { success: true, meta: { changes: Number(info.changes || 0), last_row_id: Number(info.lastInsertRowid || 0) } };
      },
      first: async () => null,
      all: async () => ({ results: [] })
    };
  };
  const db = {
    prepare: (sql) => ({ bind: (...p) => d1Stmt(sql, p), ...d1Stmt(sql, []) }),
    batch: async (stmts) => Promise.all(stmts.map((s) => s.run())),
    exec: async (sql) => { sqlite.exec(sql); return { success: true }; }
  };
  const now = new Date().toISOString();
  const tok = 'tok_amc_e2e_owner';
  await db.prepare(
    `INSERT INTO users (id, email, name, password_hash, role, role_custom, is_admin, full_access, phone, profile_done, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'owner', NULL, 1, 1, '', 1, ?, ?)`
  ).bind('usr_owner', 'owner@example.test', 'Owner User', 'scrypt$0000$0000', now, now).run();
  await db.prepare(
    `INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`
  ).bind(tok, 'usr_owner', new Date(Date.now() + 86400000).toISOString(), now).run();

  const kp = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const saJson = JSON.stringify({
    client_email: 'amc-e2e@ktm-test.iam.gserviceaccount.com',
    private_key: kp.privateKey.export({ type: 'pkcs8', format: 'pem' })
  });

  // Start Drive workbook from seeded sites (built right after initial seed)
  let driveBytes = catalog.buildAmcWorkbookBytes({ sites: [], members: [], tasks: [], workEntries: [], auditLogs: [] });
  let driveModified = '2026-11-29T10:00:00.000Z';
  let forceDriveUploadError = false;
  const driveMd5 = () => createHash('md5').update(driveBytes).digest('hex');

  const mockFetch = async (urlStr, init = {}) => {
    const u = String(urlStr);
    if (u.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'tok-drive', expires_in: 3600 }), { status: 200 });
    }
    if (u.includes('/upload/drive/v3/files/')) {
      if (forceDriveUploadError) return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 });
      driveBytes = new Uint8Array(init.body instanceof Uint8Array ? init.body : await new Response(init.body).arrayBuffer());
      driveModified = new Date(Date.parse(driveModified) + 5000).toISOString();
      return new Response(JSON.stringify({
        id: catalog.DEFAULT_AMC_DRIVE_FILE_ID,
        name: 'KTM-AMC-Sites-backend-system.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        modifiedTime: driveModified,
        md5Checksum: driveMd5()
      }), { status: 200 });
    }
    if (u.includes('/drive/v3/files/') && u.includes('alt=media')) {
      return new Response(driveBytes, { status: 200 });
    }
    if (u.includes('/drive/v3/files/')) {
      return new Response(JSON.stringify({
        id: catalog.DEFAULT_AMC_DRIVE_FILE_ID,
        name: 'KTM-AMC-Sites-backend-system.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        modifiedTime: driveModified,
        md5Checksum: driveMd5(),
        size: driveBytes.byteLength
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const env = {
    DB: db,
    APP_URL: 'https://studio.test',
    GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: saJson,
    AMC_SYNC_FETCH: mockFetch
  };
  const runWaitUntil = [];
  const makeCtx = () => ({ waitUntil: (p) => { runWaitUntil.push(p); } });
  const callApi = async (method, urlPath, body) => {
    const headers = { 'X-QS-Session': tok };
    let payload = body;
    if (body && !(body instanceof Uint8Array)) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await workerMod.default.fetch(
      new Request('https://studio.test' + urlPath, { method, headers, body: payload }),
      env,
      makeCtx()
    );
    return res;
  };

  // Seed DB first, then align mock Drive workbook with seeded baseline and perform initial two-way sync
  const initRes = await (await callApi('GET', '/api/amc?skipSync=1')).json();
  assert.equal(initRes.sites.length, 81);
  assert.ok(initRes.excelSync.driveEditUrl.includes('https://docs.google.com/spreadsheets/d/'), 'driveEditUrl should open Google Sheets viewer/editor');
  driveBytes = catalog.buildAmcWorkbookBytes({
    sites: initRes.sites, members: [], tasks: initRes.tasks, workEntries: initRes.workEntries, auditLogs: initRes.auditLogs
  });
  const firstSync = await (await callApi('POST', '/api/amc/excel/sync', { mode: 'two_way' })).json();
  assert.equal(firstSync.ok, true);
  assert.equal(firstSync.pushed, true);

  // 1. Dashboard edit -> auto-push updates Drive workbook bytes via waitUntil
  const targetS021 = initRes.sites.find((s) => s.siteCode === 'S-021');
  assert.ok(targetS021);
  const putRes = await callApi('PUT', '/api/amc/' + targetS021.id, {
    location: 'Wakad, Pune',
    capacityKw: '40',
    amcStatus: 'Active'
  });
  assert.equal(putRes.status, 200);
  await Promise.all(runWaitUntil.splice(0));
  const driveAfterDash = catalog.parseAmcWorkbook(driveBytes);
  const driveS021 = driveAfterDash.sites.find((s) => s.siteCode === 'S-021');
  assert.equal(driveS021.location, 'Wakad, Pune', 'Dashboard edit must auto-push into Drive Excel');
  assert.equal(driveS021.capacityKw, '40');

  // 2. Drive failure on auto-push persists lastError instead of failing silently
  forceDriveUploadError = true;
  await callApi('PUT', '/api/amc/' + targetS021.id, { remarks: 'Unsynced remark' });
  await Promise.all(runWaitUntil.splice(0));
  const stErr = await (await callApi('GET', '/api/amc/excel/status')).json();
  assert.ok(stErr.excelSync.lastError, 'Failed background Drive push must persist lastError');
  forceDriveUploadError = false;
  await (await callApi('POST', '/api/amc/excel/sync', { mode: 'push' })).json();

  // 3. External Drive Excel edit -> GET /api/amc/excel/status?fresh=1 auto-pulls immediately
  const driveParsedNow = catalog.parseAmcWorkbook(driveBytes);
  const modSites = driveParsedNow.sites.map((s) => (
    s.siteCode === 'S-015'
      ? Object.assign({}, s, { location: 'Hinjewadi Phase 2', capacityKw: '55', amcStatus: 'Expired' })
      : s
  ));
  driveBytes = catalog.buildAmcWorkbookBytes({
    sites: modSites, members: [], tasks: driveParsedNow.tasks, workEntries: [], auditLogs: []
  });
  driveModified = new Date(Date.parse(driveModified) + 10000).toISOString();
  const freshSt = await (await callApi('GET', '/api/amc/excel/status?fresh=1')).json();
  assert.equal(freshSt.autoPulled, true, 'fresh status check must auto-pull Drive changes');
  const afterPullList = await (await callApi('GET', '/api/amc?skipSync=1')).json();
  const s015 = afterPullList.sites.find((s) => s.siteCode === 'S-015');
  assert.equal(s015.location, 'Hinjewadi Phase 2', 'Auto-pull must update site location in DB');
  assert.equal(s015.capacityKw, '55');
  assert.equal(s015.amcStatus, 'Expired');

  // 4. External Drive edit with elapsed cooldown -> GET /api/amc auto-pulls directly for any device opening Dashboard
  const driveParsed2 = catalog.parseAmcWorkbook(driveBytes);
  driveBytes = catalog.buildAmcWorkbookBytes({
    sites: driveParsed2.sites.map((s) => s.siteCode === 'S-016' ? Object.assign({}, s, { location: 'Kharadi Hub' }) : s),
    members: [], tasks: driveParsed2.tasks, workEntries: [], auditLogs: []
  });
  driveModified = new Date(Date.parse(driveModified) + 15000).toISOString();
  const cfgRow = await db.prepare("SELECT value FROM app_settings WHERE key = 'amc_excel_config'").first();
  const cfgObj = JSON.parse(cfgRow.value);
  cfgObj.lastCheckedAt = '2026-01-01T00:00:00.000Z';
  await db.prepare("UPDATE app_settings SET value = ? WHERE key = 'amc_excel_config'").bind(JSON.stringify(cfgObj)).run();
  const autoOnLoad = await (await callApi('GET', '/api/amc')).json();
  assert.equal(autoOnLoad.sites.find((s) => s.siteCode === 'S-016').location, 'Kharadi Hub', 'GET /api/amc must auto-pull external Drive edits');

  // 5. Export -> edit exported .xlsx -> upload import -> updates D1 + pushes to Drive
  const exportRes = await callApi('GET', '/api/amc/excel/export');
  assert.equal(exportRes.status, 200);
  const exportedBytes = new Uint8Array(await exportRes.arrayBuffer());
  const wbExp = XLSX.read(exportedBytes, { type: 'buffer' });
  const aoaExp = XLSX.utils.sheet_to_json(wbExp.Sheets['Sites Master'], { header: 1, defval: '' });
  const hdrExp = aoaExp[0].map((x) => String(x || '').trim());
  const rowIdx21 = aoaExp.findIndex((r, idx) => idx > 0 && String(r[hdrExp.indexOf('Site Code')] || '').trim() === 'S-021');
  assert.ok(rowIdx21 > 0);
  aoaExp[rowIdx21][hdrExp.indexOf('Location')] = 'Aundh IT Park';
  aoaExp[rowIdx21][hdrExp.indexOf('Capacity (kWp)')] = 60;
  wbExp.Sheets['Sites Master'] = XLSX.utils.aoa_to_sheet(aoaExp);
  const modifiedUploadBytes = new Uint8Array(XLSX.write(wbExp, { type: 'buffer', bookType: 'xlsx' }));
  const impRes = await (await callApi('POST', '/api/amc/excel/import', {
    fileName: 'edited-backup.xlsx',
    base64: Buffer.from(modifiedUploadBytes).toString('base64')
  })).json();
  assert.equal(impRes.ok, true);
  assert.ok(impRes.updated >= 1, 'Upload import must update edited non-empty cells');
  assert.equal(impRes.sites.find((s) => s.siteCode === 'S-021').location, 'Aundh IT Park');
  await Promise.all(runWaitUntil.splice(0));
  const driveAfterImport = catalog.parseAmcWorkbook(driveBytes);
  assert.equal(driveAfterImport.sites.find((s) => s.siteCode === 'S-021').location, 'Aundh IT Park', 'Uploaded workbook edit must auto-push to Drive');
});

