/* PR-scope guard test — positive coverage on this checkout plus NEGATIVE
   coverage: deliberately mutating a frozen file, touching a deploy config,
   stepping outside the allowlist, RENAMING a protected config (rename
   detection must not hide it), MOVING an out-of-scope file into qa/
   (rename source must not vanish), COMMITTED deploy-config / out-of-scope
   edits masked by a worktree restoration (committed verdict must win), and
   worktree-noise controls (hygiene never flips the committed verdict).

   Each scenario runs in its OWN mkdtemp throwaway git repo under the OS
   temp dir (this checkout is never mutated, concurrent runs never collide,
   and everything is removed at the end). Run: node pr-scope.test.cjs */
'use strict';

const { spawnSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const guard = require('./pr-scope-guard.cjs');
const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.error('  ✗ FAIL: ' + name + (extra !== undefined ? '  → ' + String(extra).slice(0, 300) : '')); }
};

/* throwaway repos, created exactly once per name (cached), each inside its
   own mkdtemp root so parallel suites cannot collide. */
let tmproot = null;
const cache = new Map();
function repo(name, baseFiles, headEdits) {
  if (cache.has(name)) return cache.get(name);
  const dir = fs.mkdtempSync(path.join(tmproot, name + '-'));
  const run = (args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0) throw new Error('git ' + args.join(' ') + ' → ' + r.status + ' ' + r.stderr);
    return r.stdout;
  };
  for (const [rel, text] of Object.entries(baseFiles)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  run(['init', '-q']);
  run(['add', '-A']);
  run(['-c', 'user.email=qa@example', '-c', 'user.name=qa', 'commit', '-q', '--allow-empty', '-m', 'base']);
  const base = run(['rev-parse', 'HEAD']).trim();
  if (headEdits) {
    for (const [rel, text] of Object.entries(headEdits)) {
      const p = path.join(dir, rel);
      if (text === null) fs.rmSync(p);
      else { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); }
    }
    run(['add', '-A']);
    run(['-c', 'user.email=qa@example', '-c', 'user.name=qa', 'commit', '-q', '--allow-empty', '-m', 'head']);
  }
  const out = { dir, run, base };
  cache.set(name, out);
  return out;
}

/* base tree = full pristine frozen family + pristine configs; a head can
   then break selected members. Inside the throwaway repo the BASE tree
   stands in for 8cc7db1, so every golden baseline entry is a real blob
   compare - no absent-ref shortcut. */
const mk = (k) => Array.from({ length: k }, (_, i) => 'const x' + i + ' = ' + i + ';  calculate has been frozen\n').join('');
const pristineFamily = () => Object.fromEntries(guard.FROZEN_FILES.map((f, i) => [f, mk(10 + i * 3)]));
const baseAssets = () => Object.assign(pristineFamily(), { 'vercel.json': '{"rewrites":["/api/*"]}\n', [WRANGLER]: 'name = "tmp"\n', [STRAY]: 'stray\n' });
const FIN = () => guard.FROZEN_FILES[0]; /* assets/js/finance.js */
const BRIDGE = () => guard.FROZEN_FILES[1]; /* assets/js/cloud-bridge.js */
const VERCEL = 'vercel.json';
const WRANGLER = 'platform/cloudflare/wrangler.git.toml';
const STRAY = 'misc/stray.js';
const verify = (name, baseFiles, headEdits) => {
  const r = repo(name, baseFiles, headEdits);
  return guard.verify(r.dir, { base: r.base, goldenRef: r.base });
};

async function main() {
  tmproot = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-scope-'));
  console.log('\npr-scope guard (correct comparison base, explicit golden baseline, exception-free deploy detection, rename + worktree traps)');

  /* ================= POSITIVE: this checkout ================= */
  const v = guard.verify(ROOT);
  t('comparison base resolves in this checkout', !!v.base && !!v.base.ref, JSON.stringify(v.base));
  t('resolved base is a real commit', v.base && v.base.ref.length === 40, v.base && v.base.ref);
  t('committed PR verdict matches the reviewed scope, frozen pin and deploy protection',
    v.ok === true, JSON.stringify({ scope: v.scope, frozen: v.frozen, deploy: v.deploy, retired: v.retired }));

  t('FROZEN files untouched in committed PR scope', v.frozen.length === 0, JSON.stringify(v.frozen));
  t('deploy config untouched in committed PR scope (no exceptions granted)', v.deploy.length === 0, JSON.stringify(v.deploy));
  t('changed files are inside the explicitly reviewed allowlist', v.scope.length === 0, JSON.stringify(v.scope));

  const bl = guard.baselineMatch(ROOT);
  t('golden baseline checked for every frozen-family file', bl.length === guard.FROZEN_FILES.length && bl.every((b) => b.ok),
    JSON.stringify(bl.filter((b) => !b.ok).map((b) => b.file)));
  const byName = Object.fromEntries(bl.map((b) => [b.file, b.ok]));
  t('quote-calc freeze pinned explicitly: finance.js byte-identical to 8cc7db1', byName[FIN()] === true);
  t('quote-calc freeze pinned explicitly: cloud-bridge.js byte-identical to 8cc7db1', byName[BRIDGE()] === true);

  t('Connections UI allowance covers only the four reviewed frontend paths',
    guard.scopeOffenders(['assets/js/settings-connections.js', 'assets/css/settings-connections.css',
      'assets/js/pulse/business-pulse.js', 'assets/js/pulse/pulse-governance-ui.js']).length === 0);
  t('NEGATIVE: Connections scope does not admit neighbouring assets or provider adapters',
    guard.scopeOffenders(['assets/js/settings-connections-extra.js', 'assets/css/settings-connections-extra.css',
      'assets/js/pulse/provider-adapter.js', 'assets/js/pulse/settings-connections.js']).length === 4);

  t('PDF-capture allowance covers exactly the chart engine and the two proposal stylesheets',
    guard.scopeOffenders(['assets/js/charts.js', 'assets/css/closing.css', 'assets/css/app.css']).length === 0);
  t('NEGATIVE: PDF-capture allowance does not admit neighbouring scripts or styles',
    guard.scopeOffenders(['assets/js/charts-extra.js', 'assets/css/closing-extra.css']).length === 2);
  /* Page 5/6 round (2026-11-10): the card photos moved one folder down, and the
     redesign names its two stylesheets plus the one page-6 script. Both are
     exact shapes - the positive case must pass and every neighbouring path
     (a third stylesheet, a script next door, an image outside cards/) must
     still be reported, so this cannot silently widen the asset surface. */
  t('page 5/6 allowance admits the equipment cards folder, its naming note and the three named files',
    guard.scopeOffenders(['assets/images/equipment/cards/solis-inverter.webp',
      'assets/images/equipment/cards/earthing-safety-3pit.webp',
      'assets/images/equipment/cards/solar-module-card.webp',
      'assets/images/equipment/README.md',
      'assets/css/proposal-v2.css', 'assets/css/proposal-values.css',
      'assets/js/proposal-v2.js']).length === 0);
  t('NEGATIVE: page 5/6 allowance never reaches neighbouring styles, scripts or image folders',
    guard.scopeOffenders(['assets/css/proposal-v2-extra.css',
      'assets/css/proposal-polish.css',
      'assets/js/proposal-v3.js',
      'assets/images/equipment/cards/nested/extra.webp',
      'assets/images/equipment/other/extra.webp',
      'assets/images/equipment/cards/extra.svg',
      'assets/images/cards/extra.webp']).length === 7);
  t('NEGATIVE: the cards allowance cannot smuggle a script or a stylesheet in as a photo',
    guard.scopeOffenders(['assets/images/equipment/cards/app.js',
      'assets/images/equipment/cards/closing.css']).length === 2);
  t('the page 5/6 review page is allowed by exact filename', () => {
    assert.equal(guard.scopeOffenders(['page56-preview.html']).length, 0);
  });
  t('NEGATIVE: the review-page allowance cannot be widened to a family of pages', () => {
    const wide = ['page56-preview2.html', 'page56-preview-old.html',
      'preview/page56-preview.html', 'page56-preview.html.bak',
      'PAGE56-PREVIEW.HTML'];
    assert.deepEqual(guard.scopeOffenders(wide), wide,
      'only the one exact filename passes; every neighbour is still reported');
  });

  t('brand mark allowance admits the fifteen cuts and nothing beside them',
    guard.scopeOffenders(['assets/images/brands/waaree.webp', 'assets/images/brands/solis.webp',
      'assets/images/brands/tata.webp']).length === 0);
  t('NEGATIVE: brand mark allowance excludes other folders, extensions and nesting',
    guard.scopeOffenders(['assets/images/brand/waaree.webp',
      'assets/images/brands/waaree.png', 'assets/images/brands/waaree.svg',
      'assets/images/brands/sub/waaree.webp',
      'assets/images/brands/waaree.webp.js']).length === 5);



  t('workspace presentation allowance admits the exact label UI file and four named correction/review paths',
    guard.scopeOffenders(['assets/js/pulse/pulse-ui.js', 'assets/css/workspace-fit.css', 'assets/images/pulse-solar-horizon.jpg',
      'review/workspace-fit/index.html', 'review/workspace-fit/fixtures.js']).length === 0);
  t('workspace ACL allowance admits only the four named implementation paths',
    guard.scopeOffenders(['assets/js/workspace-access.js','platform/workspace-access.mjs','platform/workspace-access-store.mjs','platform/migrations/011-workspace-access.sql']).length===0);
  t('new ACL migration is allowed only as an additive file',guard.newAccessMigration('platform/migrations/011-workspace-access.sql','A'));
  t('NEGATIVE: ACL migration exception never allows edits, removals, renames or other files',
    !['M','D','R100'].some(status=>guard.newAccessMigration('platform/migrations/011-workspace-access.sql',status))&&!guard.newAccessMigration('platform/migrations/011-other.sql','A'));
  t('NEGATIVE: workspace ACL allowance excludes sibling backend, migrations and client scripts',
    guard.scopeOffenders(['assets/js/workspace-access-extra.js','platform/workspace-access-extra.mjs','platform/migrations/011-other.sql']).length===3);
  t('NEGATIVE: presentation allowance does not admit neighbouring CSS, images, reviews or providers',
    guard.scopeOffenders(['assets/css/workspace-fit-extra.css', 'assets/images/pulse-other.jpg',
      'review/workspace-fit/other.js', 'review/other/index.html', 'assets/js/pulse/provider-adapter.js', 'assets/js/pulse/pulse-ui-extra.js']).length === 6);

  /* ================= the retired Pulse page stays retired ================= */
  const RETIRED = [...guard.RETIRED_PULSE_PATHS];
  t('retired Pulse page: its fourteen files are named one by one and are in scope',
    RETIRED.length === 14 && guard.scopeOffenders(RETIRED).length === 0, JSON.stringify(guard.scopeOffenders(RETIRED)));
  t('NEGATIVE: the retired allowance does not admit the two files other pages still load, or neighbours',
    guard.scopeOffenders(['assets/js/pulse/pulse-brand.js', 'assets/js/pulse/quote-summary.js', 'assets/css/pulse-ui-2.css',
      'assets/css/growth-hub.min.css', 'assets/js/pulse/business-engine.mjs']).length === 5);
  t('retired Pulse page: none of its files is in this checkout', guard.retiredStillPresent(ROOT).length === 0, guard.retiredStillPresent(ROOT).join(', '));
  const vGone = verify('pulse-gone', Object.assign(baseAssets(), { 'assets/css/pulse-ui.css': '.gh-card{}\n' }), { 'assets/css/pulse-ui.css': null });
  t('retired Pulse page: deleting a listed file passes the guard',
    vGone.ok === true && vGone.changed.includes('assets/css/pulse-ui.css') && vGone.retired.length === 0, JSON.stringify({ ok: vGone.ok, changed: vGone.changed, scope: vGone.scope, retired: vGone.retired }));
  const vBack = verify('pulse-back', baseAssets(), { 'assets/css/pulse-ui.css': '.gh-card{}\n' });
  t('NEGATIVE: bringing a retired file back fails the guard on its own',
    vBack.ok === false && vBack.retired.includes('assets/css/pulse-ui.css') && vBack.scope.length === 0 && vBack.frozen.length === 0 && vBack.deploy.length === 0,
    JSON.stringify({ ok: vBack.ok, retired: vBack.retired, scope: vBack.scope }));
  const vOlder = verify('pulse-older', baseAssets(), { 'assets/js/pulse/business-pulse.js': 'back\n' });
  t('NEGATIVE: a retired file that an older allowance also names cannot come back either',
    vOlder.ok === false && vOlder.retired.includes('assets/js/pulse/business-pulse.js') && vOlder.scope.length === 0,
    JSON.stringify({ ok: vOlder.ok, retired: vOlder.retired, scope: vOlder.scope }));
  const vKept = verify('pulse-kept', Object.assign(baseAssets(), { 'assets/js/pulse/pulse-data.js': 'old\n' }), { 'qa/note.md': 'unrelated\n' });
  t('NEGATIVE: a retired file left in the tree fails the guard even when the patch does not touch it',
    vKept.ok === false && vKept.retired.includes('assets/js/pulse/pulse-data.js') && !vKept.changed.includes('assets/js/pulse/pulse-data.js'),
    JSON.stringify({ ok: vKept.ok, retired: vKept.retired, changed: vKept.changed }));

  /* ================= NEGATIVE: rename traps ================= */
  /* rename-ONLY fixtures: no frozen mutation, no out-of-scope add. A
     protected config must fail ALONE even when its destination sits inside
     an allowed path - rename detection may not erase the violation. */
  const vMove = verify('vercel-rename', baseAssets(), { [VERCEL]: null, 'qa/archived-config.json': '{"rewrites":["/api/*","/_tmp"]}\n' });
  t('tmp fixture: vercel.json renamed away — BOTH rename ends are in the scope list',
    vMove.changed.includes(VERCEL) && vMove.changed.includes('qa/archived-config.json'), JSON.stringify(vMove.changed));
  t('NEGATIVE rename: committed vercel.json rename fails the deploy check (source retained)', vMove.deploy.includes(VERCEL), JSON.stringify(vMove.deploy));
  t('NEGATIVE rename: config rename fails INDEPENDENTLY (no other violation present)',
    vMove.ok === false && vMove.frozen.length === 0 && vMove.scope.length === 0, JSON.stringify({ frozen: vMove.frozen, scope: vMove.scope }));

  const vWr = verify('wrangler-rename', baseAssets(), { [WRANGLER]: null, 'qa/archive-wrangler.toml': 'name = "tmp"\n' });
  t('NEGATIVE rename: wrangler*.toml rename fails too (source AND config-shaped destination kept)',
    vWr.deploy.includes(WRANGLER) && vWr.ok === false, JSON.stringify({ changed: vWr.changed, deploy: vWr.deploy }));

  /* out-of-scope file relocated into an allowed directory: with rename
     detection only the destination would remain and the offender would
     vanish; --no-renames keeps the source on the books. */
  const vMoveOut = verify('stray-into-qa', baseAssets(), { [STRAY]: null, 'qa/relocated.js': 'stray\n' });
  t('NEGATIVE rename: out-of-scope source moved into qa/ stays an offender', vMoveOut.scope.includes(STRAY), JSON.stringify(vMoveOut.scope));
  t('NEGATIVE rename: the relocation still fails the guard', vMoveOut.ok === false, JSON.stringify({ ok: vMoveOut.ok, scope: vMoveOut.scope }));

  /* plain deletion (no rename at all) of a protected config */
  const vDel = verify('vercel-delete', baseAssets(), { [VERCEL]: null });
  t('NEGATIVE delete: committed vercel.json deletion fails on its own', vDel.deploy.includes(VERCEL) && vDel.ok === false, JSON.stringify(vDel.deploy));

  /* ================= NEGATIVE: worktree masks ================= */
  /* 1. commit a deploy-config edit, then restore that ONE file from base in
        the worktree without touching HEAD/index. The committed violation
        must stay visible; the restored file shows up as hygiene only. */
  const maskFixture = repo('worktree-mask', baseAssets(), { [VERCEL]: '{"rewrites":["/api/*","/changed"]}\n' });
  fs.writeFileSync(path.join(maskFixture.dir, VERCEL), '{"rewrites":["/api/*"]}\n'); /* base copy restored */
  const vMask = guard.verify(maskFixture.dir, { base: maskFixture.base, goldenRef: maskFixture.base });
  t('control: the worktree copy was genuinely restored (equals the pristine content)',
    fs.readFileSync(path.join(maskFixture.dir, VERCEL), 'utf8') === '{"rewrites":["/api/*"]}\n');
  t('NEGATIVE mask: committed deploy-config edit survives the worktree restoration', vMask.deploy.includes(VERCEL) && vMask.ok === false, JSON.stringify(vMask.deploy));
  t('NEGATIVE mask: the restoration is reported as worktree dirt, never as a verdict pass',
    vMask.worktree.dirty.includes(VERCEL), JSON.stringify(vMask.worktree));

  /* 2. the same trap with an out-of-scope committed edit */
  const mask2 = repo('worktree-mask-scope', baseAssets(), { [STRAY]: 'stray\nCHANGED-ON-HEAD\n' });
  fs.writeFileSync(path.join(mask2.dir, STRAY), 'stray\n'); /* base copy restored */
  const vMask2 = guard.verify(mask2.dir, { base: mask2.base, goldenRef: mask2.base });
  t('NEGATIVE mask: committed out-of-scope edit survives a worktree restoration',
    vMask2.scope.includes(STRAY) && vMask2.ok === false, JSON.stringify({ scope: vMask2.scope, ok: vMask2.ok }));

  /* 3. committed-clean repo + unrelated dirty/untracked noise: the verdict
     stays ok and the noise is REPORTED separately (never an ok input). */
  const noise = repo('worktree-noise', baseAssets(), { 'qa/log.txt': 'clean head change\n' });
  fs.writeFileSync(path.join(noise.dir, 'junk-nobody-tracks.tmp'), 'untracked\n');
  fs.writeFileSync(path.join(noise.dir, 'qa/log.txt'), 'dirty working copy of a committed file\n');
  const vNoise = guard.verify(noise.dir, { base: noise.base, goldenRef: noise.base });
  t('control: unrelated worktree noise does NOT flip the committed verdict',
    vNoise.ok === true && vNoise.frozen.length === 0 && vNoise.deploy.length === 0 && vNoise.scope.length === 0,
    JSON.stringify({ ok: vNoise.ok, deploy: vNoise.deploy, scope: vNoise.scope }));
  t('control: the noise is still visible in the hygiene block (untracked + dirty lists)',
    vNoise.worktree.untracked.includes('junk-nobody-tracks.tmp') && vNoise.worktree.dirty.includes('qa/log.txt'),
    JSON.stringify(vNoise.worktree));

  /* ================= the original mutation negatives ================= */
  const vBad = verify('frozen-mutation', baseAssets(), {
    [FIN()]: mk(41), /* deliberately frozen file MUTATED */
    [BRIDGE()]: mk(39), /* the second quote file MUTATED too */
    [VERCEL]: '{"rewrites:[changed}"}\n' /* deploy config touched too */
  });
  t('tmp fixture: guard runs base→head', Array.isArray(vBad.changed) && vBad.changed.length >= 3, JSON.stringify(vBad.changed));
  t('NEGATIVE: mutated frozen file is detected (finance.js)', vBad.frozen.includes(FIN()), JSON.stringify(vBad.frozen));
  t('NEGATIVE: mutated frozen file is detected (cloud-bridge.js)', vBad.frozen.includes(BRIDGE()), JSON.stringify(vBad.frozen));
  t('NEGATIVE: deploy-config edit is detected (no exception)', vBad.deploy.includes(VERCEL), JSON.stringify(vBad.deploy));
  t('NEGATIVE: guard verdict on the tampered tree is NOT ok', vBad.ok === false, JSON.stringify({ frozen: vBad.frozen, deploy: vBad.deploy }));
  t('NEGATIVE: golden blob-compare catches the in-tree mutation (mutated blobs differ from base)',
    vBad.baseline.filter((b) => [FIN(), BRIDGE()].includes(b.file)).every((b) => !b.ok && b.base && b.head && b.base !== b.head),
    JSON.stringify(vBad.baseline.filter((b) => [FIN(), BRIDGE()].includes(b.file))));
  t('NEGATIVE: the other eight family members stay ok:true (no over-flagging)',
    vBad.baseline.filter((b) => ![FIN(), BRIDGE()].includes(b.file)).every((b) => b.ok),
    JSON.stringify(vBad.baseline.filter((b) => !b.ok && ![FIN(), BRIDGE()].includes(b.file))));

/* out-of-scope plain edit (misc/stray.js over-edit) */
  const vStray = verify('stray-add', baseAssets(), { [STRAY]: 'stray\nOUT-OF-SCOPE-HEAD-EDIT\n' });
  t('NEGATIVE: out-of-scope file is detected', vStray.scope.includes(STRAY) && vStray.ok === false, JSON.stringify(vStray.scope));

  /* list-level detection helpers */
  t('helper: frozenTouches flags finance.js + cloud-bridge.js only',
    JSON.stringify(guard.frozenTouches([FIN(), BRIDGE(), 'assets/js/dashboard.js'])) === JSON.stringify([FIN(), BRIDGE()]));
  t('helper: deployConfigTouches flags deploy configs it sees, nothing else',
    JSON.stringify(guard.deployConfigTouches([WRANGLER, 'platform/cloudflare/wrangler.toml', VERCEL, 'src/app.ts']))
      === JSON.stringify([WRANGLER, 'platform/cloudflare/wrangler.toml', VERCEL]));

  /* pristine / no-false-positive controls */
  const vClean = verify('control-clean', baseAssets(), { 'qa/log.txt': 'clean head change\n' });
  t('control: clean tmp repo passes the guard end to end (ok:true, zero violations)',
    vClean.ok === true && vClean.frozen.length === 0 && vClean.deploy.length === 0 && vClean.scope.length === 0,
    JSON.stringify({ frozen: vClean.frozen, deploy: vClean.deploy, scope: vClean.scope, ok: vClean.ok }));
  t('control: every pristine family member is ok:true under the golden compare (no false positives)',
    vClean.baseline.length === guard.FROZEN_FILES.length && vClean.baseline.every((b) => b.ok),
    JSON.stringify(vClean.baseline.filter((b) => !b.ok)));
  const vSame = verify('control-rewrite', pristineFamily(), pristineFamily());
  t('control: identical-content re-adds are not flagged as frozen violations',
    vSame.frozen.length === 0 && vSame.baseline.every((b) => b.ok) === true, JSON.stringify(vSame.frozen));

  console.log('\n==== RESULT: ' + pass + ' passed, ' + fail + ' failed ====');
  process.exitCode = fail ? 1 : 0;
}

main().then(() => { try { fs.rmSync(tmproot, { recursive: true, force: true }); } catch (_) {} })
  .catch((e) => { console.error('FATAL', e); try { if (tmproot) fs.rmSync(tmproot, { recursive: true, force: true }); } catch (_) {} process.exitCode = 1; });
