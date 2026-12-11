/* The local server must not undo a save that happened while it was waiting.
   Run: node qa/local-server-stale-write.test.cjs

   The local (development and test) server keeps everything in one file. A
   request loads the file when it starts and writes it back when it has
   something to save. The site lookup - asked for whenever a customer address
   changes - loaded the file, waited seconds for an outside service, and then
   wrote back the copy it had loaded: a quotation saved in the meantime went
   back to its earlier revision. The Studio then, rightly, refused to save over
   a cloud copy it had never seen ("changed elsewhere").

   That is what made the browser suite fail on CI and never on a machine
   without internet (there the lookup fails at once and saves nothing). Here
   the outside answer is canned and slow, so the overlap is certain:

     1. a quotation is created (revision 1);
     2. a site lookup starts and waits;
     3. the quotation is saved (revision 2) while the lookup waits;
     4. the lookup finishes and stores its result;
     5. the quotation must still be at revision 2, with what was saved. */
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
    probe.on('error', reject);
  });
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-stale-write-'));
  const dbPath = path.join(dataDir, 'db.json');
  const base = 'http://127.0.0.1:' + await freePort();
  const preload = path.join(__dirname, 'fixtures', 'slow-site-lookup.cjs');
  const server = spawn(process.execPath, ['--require', preload, path.join(ROOT, 'platform/local-server/server.js')], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, HOST: '127.0.0.1', PORT: base.split(':').pop(), QS_DATA_DIR: dataDir, SLOW_LOOKUP_MS: '1200' }
  });
  try {
    for (let i = 0; i < 130; i++) {
      try { if ((await fetch(base + '/api/health')).ok) break; } catch (_) {}
      await sleep(150);
    }
    const token = 'tok_stale_write_' + crypto.randomBytes(16).toString('hex');
    const stamp = new Date().toISOString();
    const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    db.users = (db.users || []).concat([{ id: 'usr_stale_write_qa', email: 'stale-write-qa@example.test', name: 'Stale Write QA', password_hash: '',
      role: 'owner', role_custom: null, department: 'Management', is_admin: 0, full_access: 1, phone: '', profile_done: 1, photo: '', photo_at: 0,
      theme: '', mail_off: 0, disabled: 0, last_seen: stamp, created_at: stamp, updated_at: stamp }]);
    db.sessions = (db.sessions || []).concat([{ token, user_id: 'usr_stale_write_qa', device: 'QA', ip: '127.0.0.1', last_seen: stamp,
      expires_at: new Date(Date.now() + 86400000).toISOString(), created_at: stamp }]);
    fs.writeFileSync(dbPath, JSON.stringify(db));
    const call = async (method, url, body) => {
      const res = await fetch(base + url, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };

    const created = await call('POST', '/api/proposals', { form: { custName: 'Asha Patil', capacity: '7', propRef: 'KTM/2026/Solar/001' } });
    assert.equal(created.status, 201, 'the quotation is created');
    const id = created.data.proposal.id;
    assert.equal(created.data.proposal.revision, 1);

    const lookup = call('GET', '/api/site/resource?lat=18.559&lng=73.786');     /* starts, and waits on the outside service */
    await sleep(300);
    const saved = await call('PUT', '/api/proposals/' + id, { baseRevision: 1,
      form: { custName: 'Asha Patil', capacity: '7', propRef: 'KTM/2026/Solar/001', custPhone: '9000000001' } });
    assert.equal(saved.status, 200, 'the quotation is saved while the lookup waits');
    assert.equal(saved.data.proposal.revision, 2);

    const looked = await lookup;
    assert.equal(looked.status, 200, 'the lookup then finishes: ' + JSON.stringify(looked.data).slice(0, 200));
    assert.ok(looked.data.ok, 'and has a result to store');

    const after = await call('GET', '/api/proposals/' + id);
    assert.equal(after.data.proposal.revision, 2, 'the save made during the lookup is still there (revision)');
    assert.equal(after.data.proposal.form.custPhone, '9000000001', 'with what was saved');
    const stored = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    assert.ok(Object.keys(stored.site_resource_cache || {}).length === 1, 'and the lookup result was stored too');
    const again = await call('PUT', '/api/proposals/' + id, { baseRevision: 2, form: { custName: 'Asha Patil', capacity: '7', custPhone: '9000000002' } });
    assert.equal(again.status, 200, 'so the next save from the same revision is accepted, not refused as a conflict');
    console.log('PASS: a save made while the local server waits on a site lookup is not undone when the lookup finishes');
  } finally {
    server.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error && error.stack ? error.stack : error); process.exitCode = 1; });
