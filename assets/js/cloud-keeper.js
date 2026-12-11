/* ==========================================================================
   Quotation Studio - Cloud keeper
   --------------------------------------------------------------------------
   One promise: a change that the Studio has saved is in the cloud workspace,
   stays there, and the Studio says truthfully where the quotation is saved.

   The Studio always saved to the browser first and sent the cloud copy after
   it, but the second step could quietly stop, and the label kept reading
   "Saved in this browser" either way. A change stayed in one browser when:

     - it was typed while an earlier save was still travelling (nothing sent
       the newer one afterwards);
     - the tab was closed, or the Dashboard opened, within a second or two of
       the last change (the request was cut off);
     - the connection dropped for a moment, or the sign-in had run out;
     - the cloud copy had moved on by itself - a customer opened the link, so
       its status became "viewed" - and every later save was then refused as
       a conflict although nobody else had changed a word.

   Opening the quotation from the Dashboard, on a phone or through the
   customer's link afterwards showed the older wording, and the newer one was
   left behind as a second copy in that one browser.

   This file watches the saves cloud-bridge.js already makes (it does not
   replace them) and finishes the job:

     follow     every local save is followed by a cloud save until the two are
                the same, with retries, and again when the connection, the tab
                or the sign-in comes back;
     rebase     a save refused only because the cloud copy's status moved is
                sent again on top of it; the status is kept;
     conflict   when the wording itself was changed elsewhere, nothing is
                overwritten: the user is told and chooses;
     leave      closing or leaving the tab sends the last change in a request
                the browser completes after the page is gone;
     recover    a change that still did not arrive is sent the next time the
                quotation is opened in this browser, before the cloud copy is
                read - but only while the cloud still holds a state this copy
                itself sent or received.

   Nothing here touches calculations, rendering or the PDF. Switch it off for
   one browser with  localStorage.setItem('qstudio.cloudKeeper', 'off').
   ========================================================================== */
'use strict';

(function (root) {
  const api = root.PlatformAPI;
  const doc = root.document;
  if (!api || !doc || typeof api.updateProposal !== 'function' || typeof api.getProposal !== 'function') return;
  try { if (root.localStorage.getItem('qstudio.cloudKeeper') === 'off') return; } catch (_) {}

  const SYNC_KEY = 'qstudio.cloudSync';   /* local id -> what the cloud last had from this copy */
  const REV_KEY = 'qstudio.cloudRev';     /* cloud id -> revision (cloud-bridge.js reads it on the next visit) */
  const PARTS = ['form', 'content', 'options', 'pageImages', 'projectImages'];
  const EXIT_LIMIT = 60000;               /* bytes: browsers allow about 64 KB for a request that outlives the page */
  const SLOW_MS = 90000;                  /* a save still unanswered after this is reported as not there yet */
  /* Quick at first; after a few minutes only now and then (a save can carry
     megabytes of photographs). Coming back online, to the tab or to a sign-in,
     and any new change, try again at once. */
  const RETRY_MS = [2000, 5000, 15000, 30000, 60000, 60000, 300000];
  const $ = (id) => doc.getElementById(id);
  const bridge = () => root.CloudBridge;
  const store = () => root.Proposals;
  const now = () => Date.now();

  /* ---------- telling two states of a quotation apart ---------- */
  function sortKeys(key, value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const out = {};
    Object.keys(value).sort().forEach((name) => { out[name] = value[name]; });
    return out;
  }
  /* 64 bits and the length: enough to tell two quotations apart, and quick on megabytes of photographs. */
  function digest(text) {
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      a = Math.imul(a ^ ch, 2654435761);
      b = Math.imul(b ^ ch, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (b >>> 0).toString(36) + (a >>> 0).toString(36) + text.length.toString(36);
  }
  function hollow(value) {
    return value == null || (Array.isArray(value) ? !value.length : (typeof value === 'object' && !Object.keys(value).length));
  }
  function partValue(source, name) {
    const value = source ? source[name] : null;
    if (name === 'options') return Array.isArray(value) ? value : [];
    /* "no photographs" is written both as nothing and as an empty list */
    if ((name === 'pageImages' || name === 'projectImages') && hollow(value)) return null;
    return value == null ? null : value;
  }
  /* The wording, numbers and pictures of a quotation: one short mark per part. */
  function contentSig(source) {
    return PARTS.map((name) => digest(JSON.stringify(partValue(source, name), sortKeys))).join('|');
  }
  function stateSig(source) { return contentSig(source) + '#' + ((source && source.status) || 'draft'); }

  /* What cloud-bridge.js would send for the open quotation right now. */
  function live() {
    const P = store(), blob = (P && P.active && P.active()) || {};
    return {
      form: root.StateStore.collectForm(),
      content: root.CONTENT || blob.content || null,
      projectImages: root.PROJECT_IMAGES || blob.projectImages || null,
      pageImages: root.__qsPageImages || blob.pageImages || null,
      options: root.__qsOptions || blob.options || [],
      status: blob.status || 'draft',
      localId: blob.id || (P && P.activeId && P.activeId()) || ''
    };
  }
  function activeId() { const P = store(); return (P && P.activeId && P.activeId()) || ''; }
  function cloudIdOf(localId) { const b = bridge(); return (b && localId && b.cloudIdFor(localId)) || ''; }

  /* ---------- what this browser knows the cloud has (kept across visits) ----------
     Per local copy: c cloud id, r revision, s content mark the cloud confirmed,
     st status then, p marks sent but not yet confirmed, d "still owes the cloud",
     x set aside by the user. */
  function readSync() {
    try {
      const map = JSON.parse(root.localStorage.getItem(SYNC_KEY) || '{}');
      return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
    } catch (_) { return {}; }
  }
  function record(localId, patch) {
    if (!localId) return false;
    const map = readSync();
    map[localId] = Object.assign({}, map[localId], patch, { t: now() });
    try { root.localStorage.setItem(SYNC_KEY, JSON.stringify(map)); return true; }
    catch (_) {
      /* No room to note it: forget the entry, so this copy counts as unknown
         (handled the careful way) rather than as up to date. */
      try { delete map[localId]; root.localStorage.setItem(SYNC_KEY, JSON.stringify(map)); } catch (__) {}
      return false;
    }
  }
  function recordOf(localId) { return readSync()[localId] || null; }
  function markOwed(localId, cloudId) {
    const rec = recordOf(localId);
    if (rec && rec.d === 1 && rec.c === cloudId) return;
    record(localId, { c: cloudId, d: 1 });
  }
  function notePending(localId, cloudId, sig) {
    const rec = recordOf(localId) || {};
    const sent = (rec.p || []).filter((s) => s !== sig).concat(sig).slice(-4);
    record(localId, { c: cloudId, p: sent });
  }
  function confirmed(localId, cloudId, proposal) {
    if (!proposal || proposal.revision == null) return;
    record(localId, { c: cloudId, r: Number(proposal.revision), s: contentSig(proposal), st: proposal.status || 'draft', p: [] });
  }
  /* cloud-bridge.js keeps its own revision for this tab; a save made beside it
     (leaving, recovering, rebasing) is carried into its next request here. */
  const revFix = new Map();
  function learnRevision(cloudId, revision) {
    const n = Math.floor(Number(revision));
    if (!cloudId || !(n > 0)) return;
    revFix.set(cloudId, n);
    try {
      const revs = JSON.parse(root.localStorage.getItem(REV_KEY) || '{}') || {};
      if (!(Number(revs[cloudId]) >= n)) { revs[cloudId] = n; root.localStorage.setItem(REV_KEY, JSON.stringify(revs)); }
    } catch (_) {}
  }
  (function prune() {
    try {
      const map = readSync(), P = store(), ids = Object.keys(map);
      if (!P || !ids.length) return;
      const alive = new Set(P.list().map((p) => p.id));
      let changed = false;
      ids.forEach((id) => { if (!alive.has(id)) { delete map[id]; changed = true; } });
      if (changed) root.localStorage.setItem(SYNC_KEY, JSON.stringify(map));
    } catch (_) {}
  })();

  /* A short record of what happened to the saves in this tab, for the question
     "why is this not in the cloud?" - CloudKeeper.state().trace in the console.
     C create, U update (base>revision, or !status), X sent on leaving, P stored
     copy sent, O quotation loaded (Oc from the cloud), R rebase (ok / cf conflict,
     with the parts that differ: f form, c wording, o options, i/g photographs). */
  const trace = [];
  function note(event) { trace.push(event); if (trace.length > 40) trace.shift(); }
  const PART_LETTERS = ['f', 'c', 'o', 'i', 'g'];
  function partsThatDiffer(a, b) {
    const x = String(a || '').split('|'), y = String(b || '').split('|');
    return PART_LETTERS.filter((letter, i) => x[i] !== y[i]).join('') || '=';
  }

  /* ---------- state of this tab ---------- */
  let ready = false, user = null, canWrite = false;
  let phase = 'idle', detail = '', savedAt = null, failures = 0;
  let running = false, again = false, timer = 0;
  let conflict = null, shelved = null, lastFailure = null, exitHold = null;
  const syncedHere = new Set(); /* local ids this tab has already exchanged with the cloud */
  let askedAt = 0;
  const cleanSig = new Map();   /* local id -> state known to be in the cloud (or as loaded, on a plain reopen) */
  const loadSig = new Map();    /* local id -> content this browser held when the quotation was loaded */
  let markFor = '';
  const loadedAt = now();
  let bootOpen = false, sawOpening = false;
  try {
    bootOpen = !!(new URLSearchParams(root.location.search).get('cloud') || root.sessionStorage.getItem('qs.cloudOpenId'));
  } catch (_) {}

  /* ---------- watching the saves cloud-bridge.js makes ---------- */
  const rawUpdate = api.updateProposal.bind(api);
  const rawCreate = api.createProposal.bind(api);
  const rawGet = api.getProposal.bind(api);
  const studioSave = (payload) => !!(payload && typeof payload === 'object' && payload.form && payload.localId);

  api.updateProposal = async function (id, payload) {
    if (!studioSave(payload)) return rawUpdate(id, payload);
    let body = payload;
    const known = revFix.get(id);
    if (known) {
      if (!(Number(payload.baseRevision) >= known)) body = Object.assign({}, payload, { baseRevision: known });
    } else if (!syncedHere.has(payload.localId)) {
      /* The first save of this copy in this tab. cloud-bridge.js remembers one
         revision per cloud quotation for the whole browser, which a second
         copy of the same quotation may have moved on; this copy's own last
         confirmed revision is the honest base. If the cloud has moved since,
         it answers "conflict" and rebase() decides by the content. */
      const rec = recordOf(payload.localId);
      if (rec && rec.c === id && rec.r > 0 && Number(payload.baseRevision) !== rec.r) {
        body = Object.assign({}, payload, { baseRevision: rec.r });
      }
    }
    const mark = stateSig(body);
    try { notePending(body.localId, id, mark.split('#')[0]); } catch (_) {}
    const sentBase = body.baseRevision == null ? '-' : String(body.baseRevision);
    const basing = String(payload.baseRevision) === sentBase ? sentBase : String(payload.baseRevision) + '~' + sentBase;
    try {
      const res = await rawUpdate(id, body);
      note('U' + basing + '>' + ((res && res.proposal && res.proposal.revision) || '?'));
      revFix.delete(id);
      syncedHere.add(body.localId);
      try {
        confirmed(body.localId, id, res && res.proposal);
        cleanSig.set(body.localId, mark);
        savedAt = new Date();
        kick();
      } catch (_) {}
      return res;
    } catch (err) {
      if (err && err.status === 409) {
        let server = (err.data && err.data.proposal) || null;
        if (!server) {
          try { server = (await rawGet(id)).proposal; } catch (_) { server = null; }
        }
        const rec = recordOf(body.localId) || {};
        const theirs = server ? contentSig(server) : '';
        const known = [rec.s, loadSig.get(body.localId)].concat(rec.p || []).filter(Boolean);
        const mine = mark.split('#')[0];
        if (server && (theirs === mine || known.includes(theirs))) {
          /* Only status or revision moved (e.g. a share link was published or opened):
             keep the cloud workflow status and complete the save transparently. */
          adoptWorkflow(body.localId, server, rec);
          learnRevision(id, server.revision);
          const rebasedBody = Object.assign({}, body, { baseRevision: Number(server.revision) });
          const changedStatusHere = !!rec.st && body.status !== rec.st;
          if (!changedStatusHere && server.status) rebasedBody.status = server.status;
          const rebasedMark = stateSig(rebasedBody);
          const res2 = await rawUpdate(id, rebasedBody);
          note('Rok' + server.revision + '>' + ((res2 && res2.proposal && res2.proposal.revision) || '?'));
          revFix.delete(id);
          syncedHere.add(body.localId);
          try {
            confirmed(body.localId, id, res2 && res2.proposal);
            cleanSig.set(body.localId, rebasedMark);
            savedAt = new Date();
            kick();
          } catch (_) {}
          return res2;
        }
      }
      note('U' + basing + '!' + ((err && (err.status || err.code)) || 'x'));
      lastFailure = { id, status: err && err.status, code: err && err.code, message: err && err.message,
        proposal: (err && err.data && err.data.proposal) || null };
      throw err;
    }
  };
  api.createProposal = async function (payload) {
    if (!studioSave(payload)) return rawCreate(payload);
    const mark = stateSig(payload);
    try {
      const res = await rawCreate(payload);
      try {
        if (res && res.proposal && res.proposal.id) {
          note('C>' + res.proposal.revision);
          syncedHere.add(payload.localId);
          confirmed(payload.localId, res.proposal.id, res.proposal);
          cleanSig.set(payload.localId, mark);
          savedAt = new Date();
          setTimeout(kick, 0);          /* once cloud-bridge.js has linked the two copies */
        }
      } catch (_) {}
      return res;
    } catch (err) {
      lastFailure = { id: '', status: err && err.status, code: err && err.code, message: err && err.message, proposal: null };
      throw err;
    }
  };
  let fetched = null;   /* the cloud copy cloud-bridge.js is opening right now */
  api.getProposal = async function (id) {
    const res = await rawGet(id);
    const b = bridge();
    if (!res || !res.proposal || !b || !b.isOpening || !b.isOpening()) {
      /* Read for another reason (after publishing a link, say). If only the
         revision or status moved, note it, so the next save - and the one sent
         when the tab is left - starts from the right revision. */
      try {
        const localId = activeId(), rec = res && res.proposal && cloudIdOf(localId) === id ? recordOf(localId) : null;
        if (rec && rec.s && rec.r !== Number(res.proposal.revision) && contentSig(res.proposal) === rec.s) {
          /* The status first: a save based on the new revision carries this
             copy's status, and must not put an older one back. */
          adoptWorkflow(localId, res.proposal, rec);
          record(localId, { r: Number(res.proposal.revision), st: res.proposal.status || 'draft' });
        }
      } catch (_) {}
      return res;
    }
    let out = res;
    try {
      const pushed = await recoverBeforeOpen(id, res.proposal);
      if (pushed) out = pushed;
    } catch (_) { out = res; }
    try { fetched = { cloudId: id, proposal: out.proposal, at: now() }; } catch (_) {}
    return out;
  };

  /* ---------- recover: what a stored copy still owes the cloud ----------
     The stored copy is sent only when the cloud holds a state that very copy
     sent or received. If anyone else changed the wording since, the cloud
     differs from all of them and nothing is sent. */
  async function pushStored(localId, cloudId, server) {
    const P = store(), blob = P && P.get(localId), rec = recordOf(localId);
    if (!blob || !rec || rec.c !== cloudId || rec.d !== 1 || rec.x) return null;
    const theirs = contentSig(server), mine = contentSig(blob);
    const local = blob.status || 'draft';
    /* The cloud's revision becomes this copy's base only when their statuses
       agree. If the cloud's status has moved on (a customer opened the link),
       the base is left as it was: the next save from this copy is then refused
       once and rebase() takes the newer status over before saving again -
       instead of an older status being written back. */
    const based = (proposal) => ((proposal.status || 'draft') === local ? { r: Number(proposal.revision), st: local } : {});
    if (theirs === mine) {
      record(localId, Object.assign({ s: theirs, p: [], d: 0 }, based(server)));
      return null;
    }
    if (![rec.s].concat(rec.p || []).includes(theirs)) { note('Pd' + server.revision + ':' + partsThatDiffer(theirs, rec.s)); return { diverged: true, at: blob.updatedAt }; }
    const body = { baseRevision: Number(server.revision), localId };
    const a = mine.split('|'), b = theirs.split('|');
    PARTS.forEach((name, i) => { if (a[i] !== b[i]) body[name] = partValue(blob, name); });
    if (rec.st !== undefined && local !== rec.st) body.status = local;
    const res = await rawUpdate(cloudId, body);
    if (!res || !res.proposal) return null;
    note('P' + server.revision + '>' + res.proposal.revision);
    record(localId, Object.assign({ s: contentSig(res.proposal), p: [], d: 0 }, based(res.proposal)));
    if ((res.proposal.status || 'draft') === local) learnRevision(cloudId, res.proposal.revision);
    return { pushed: res };
  }
  function owing(cloudId, except) {
    const map = readSync(), P = store();
    return Object.keys(map)
      .filter((id) => id !== except && map[id] && map[id].d === 1 && !map[id].x && (!cloudId || map[id].c === cloudId))
      .map((id) => ({ id, cloudId: map[id].c, blob: P && P.get(id) }))
      .filter((item) => item.blob && item.cloudId)
      .sort((x, y) => String(y.blob.updatedAt || '').localeCompare(String(x.blob.updatedAt || '')));
  }
  async function recoverBeforeOpen(cloudId, server) {
    let current = server, replaced = null;
    for (const item of owing(cloudId, '')) {
      let out = null;
      try { out = await pushStored(item.id, cloudId, current); } catch (_) { out = null; }
      if (out && out.pushed) { replaced = out.pushed; current = out.pushed.proposal; }
      else if (out && out.diverged) { shelved = { localId: item.id, cloudId, at: out.at }; record(item.id, { x: 2 }); }
    }
    return replaced;
  }
  /* The same for quotations that are not open: the user moved to another one
     before the last change had been sent. One at a time, never the open one. */
  let draining = false, drainedAt = 0;
  async function drain() {
    if (draining || !user || !canWrite || now() - drainedAt < 45000) return;
    const waiting = owing('', activeId());
    if (!waiting.length) return;
    draining = true; drainedAt = now();
    try {
      const item = waiting[0];
      const got = await rawGet(item.cloudId);
      const out = got && got.proposal ? await pushStored(item.id, item.cloudId, got.proposal) : null;
      if (out && out.diverged) record(item.id, { x: 2 });      /* it needs the user: shown when that copy is opened */
    } catch (_) { /* tried again on the next quiet moment */ }
    finally { draining = false; }
  }

  /* ---------- rebase: the cloud copy moved, but was its wording changed? ---------- */
  function adoptWorkflow(localId, server, rec) {
    const P = store(), blob = P && P.get(localId);
    if (!blob || !server) return;
    const mine = blob.status || 'draft';
    const changedHere = !!rec && rec.st !== undefined && mine !== rec.st;
    let touched = false;
    if (!changedHere && server.status && mine !== server.status) { blob.status = server.status; touched = true; }
    ['sentAt', 'acceptedAt'].forEach((key) => {
      if (server[key] && blob[key] !== server[key]) { blob[key] = server[key]; touched = true; }
    });
    if (touched) P.put(blob);
  }
  async function rebase(localId, cloudId) {
    let server = lastFailure && lastFailure.id === cloudId ? lastFailure.proposal : null;
    if (!server) {
      try { server = (await rawGet(cloudId)).proposal; } catch (_) { return 'retry'; }
    }
    if (!server) return 'retry';
    const rec = recordOf(localId) || {};
    const theirs = contentSig(server);
    const known = [rec.s, loadSig.get(localId)].concat(rec.p || []).filter(Boolean);
    const mine = contentSig(live());
    if (theirs !== mine && !known.includes(theirs)) {
      note('Rcf' + server.revision + ':' + partsThatDiffer(theirs, rec.s) + '/' + partsThatDiffer(theirs, mine));
      conflict = { localId, cloudId, revision: Number(server.revision), status: server.status, at: server.updatedAt, server };
      return 'conflict';
    }
    note('Rok' + server.revision);
    /* Only its status or revision moved (a customer opened the link, a link was
       created, the last request did arrive): keep those and save on top. */
    adoptWorkflow(localId, server, rec);
    learnRevision(cloudId, server.revision);
    record(localId, { c: cloudId, r: Number(server.revision), s: theirs, st: server.status || 'draft' });
    if (theirs === mine) cleanSig.set(localId, stateSig(live()));
    conflict = null;
    return 'ok';
  }

  /* ---------- follow ---------- */
  function needsPush(localId) {
    const b = bridge();
    let unsaved = false;
    try { unsaved = !!(b && b.hasUnsavedChanges()); } catch (_) { return false; }
    if (!unsaved) return false;
    const mark = cleanSig.get(localId);
    return mark === undefined || stateSig(live()) !== mark;
  }
  function classify(result) {
    const f = lastFailure, message = String((result && result.error) || '');
    if ((f && f.status === 409) || (/newer/i.test(message) && /cloud/i.test(message))) return 'conflict';
    if ((f && f.status === 401) || /sign in/i.test(message)) return 'signedout';
    if (/another quotation|finish loading|active quotation changed/i.test(message)) return 'busy';
    if (f && f.status === 403) return 'denied';
    if (f && f.status === 413) return 'refused';
    return 'retry';
  }
  async function whoAmI() {
    try {
      const u = await api.currentUser();
      user = u || null;
      canWrite = !!u && (u.canWrite != null ? !!u.canWrite : u.role !== 'viewer');
      return true;
    } catch (_) { return false; }
  }
  function later(ms) { clearTimeout(timer); timer = setTimeout(run, ms); }
  function kick() { if (ready) later(0); }

  async function run() {
    clearTimeout(timer);
    if (!ready) return;
    if (running) { again = true; return; }
    running = true;
    try {
      let turn = 0;
      for (; turn < 6; turn++) {
        again = false;
        const b = bridge(), localId = activeId();
        if (!b || !localId) { setPhase('idle'); break; }
        /* A quotation asked for from the cloud is still on its way: leave the
           copy shown meanwhile alone until that has settled. */
        if (bootOpen) {
          if (b.isOpening()) { sawOpening = true; later(300); break; }
          if (sawOpening || now() - loadedAt > 15000) bootOpen = false;
          else { later(300); break; }
        }
        if (b.isOpening()) { later(400); break; }
        const cloudId = cloudIdOf(localId);
        if (!cloudId) { setPhase(user && canWrite ? 'local' : 'idle'); drain(); break; }
        if (!user || !canWrite) {
          let asked = true;
          if (now() - askedAt > 15000) { askedAt = now(); asked = await whoAmI(); }
          if (!user) {
            if (needsPush(localId)) { markOwed(localId, cloudId); setPhase(asked ? 'signedout' : 'waiting'); later(asked ? 60000 : 20000); }
            else setPhase('idle');
            break;
          }
          if (!canWrite) { setPhase('idle'); break; }
        }
        if (exitHold) {
          if (now() < exitHold.until && stateSig(live()) === exitHold.sig) { later(700); break; }
          exitHold = null;
        }
        if (!needsPush(localId)) {
          const rec = recordOf(localId);
          if (rec && rec.d === 1) record(localId, { d: 0 });
          failures = 0;
          setPhase('saved');
          drain();
          break;
        }
        markOwed(localId, cloudId);
        if (conflict && conflict.localId === localId) { setPhase('conflict'); break; }
        setPhase('saving');
        lastFailure = null;
        /* A request can hang for minutes on a poor connection. The save itself
           is left to finish, but the label does not keep promising: after
           SLOW_MS it reads "not in cloud yet" until the answer arrives (which
           wakes this loop again). Leaving the tab meanwhile still delivers the
           change, and so does the next visit. */
        let slowTimer = 0;
        const result = await Promise.race([
          b.saveToCloud(true),
          new Promise((resolve) => { slowTimer = setTimeout(() => resolve({ ok: false, slow: true, error: 'the cloud is taking very long to answer' }), SLOW_MS); })
        ]);
        clearTimeout(slowTimer);
        if (activeId() !== localId) continue;          /* the user moved to another quotation meanwhile */
        if (result && result.ok) { failures = 0; savedAt = new Date(); continue; }
        const kind = classify(result);
        if (kind === 'conflict') {
          const outcome = await rebase(localId, cloudId);
          if (outcome === 'ok') continue;
          if (outcome === 'conflict') { setPhase('conflict'); break; }
        } else if (kind === 'signedout') {
          user = null; setPhase('signedout'); later(60000); break;
        } else if (kind === 'busy') {
          later(700); break;
        } else if (kind === 'denied') {
          canWrite = false; setPhase('idle'); break;
        } else if (kind === 'refused') {
          setPhase('refused', (lastFailure && lastFailure.message) || 'the quotation is too large'); break;
        }
        failures += 1;
        setPhase('waiting', (result && result.error) || '');
        later(RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]);
        break;
      }
      /* Six saves in a row and the person is still typing: go round again. */
      if (turn >= 6) again = true;
    } catch (_) {
      failures += 1;
      setPhase('waiting', '');
      later(RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]);
    } finally {
      running = false;
      if (again) later(0);
    }
  }

  /* ---------- leave: the last change, in a request that outlives the page ---------- */
  function byteLength(text) {
    try { return new TextEncoder().encode(text).length; } catch (_) { return text.length * 3; }
  }
  function leaving() {
    try {
      const b = bridge(), localId = activeId();
      if (!ready || !user || !canWrite || !b || !localId || b.isOpening() || bootOpen) return;
      const cloudId = cloudIdOf(localId);
      if (!cloudId || !needsPush(localId)) return;
      markOwed(localId, cloudId);
      if (conflict && conflict.localId === localId) return;
      const state = live(), sig = stateSig(state), content = sig.split('#')[0];
      if (exitHold && exitHold.sig === sig && now() < exitHold.until) return;
      const rec = recordOf(localId);
      const token = typeof api.getStoredToken === 'function' ? api.getStoredToken() : '';
      if (!rec || rec.c !== cloudId || !(rec.r > 0) || !rec.s) { kick(); return; }
      /* Only the parts that differ from what the cloud confirmed: photographs
         that did not change stay where they are. The revision makes it safe -
         the cloud takes this only while it still holds that confirmed state. */
      const body = { baseRevision: Math.max(rec.r, revFix.get(cloudId) || 0), localId };
      const a = content.split('|'), had = rec.s.split('|');
      PARTS.forEach((name, i) => { if (a[i] !== had[i]) body[name] = partValue(state, name); });
      if (rec.st !== undefined && state.status !== rec.st) body.status = state.status;
      const text = JSON.stringify(body);
      if (byteLength(text) > EXIT_LIMIT) { kick(); return; }
      notePending(localId, cloudId, content);
      note('X' + body.baseRevision);
      exitHold = { sig, until: now() + 8000 };
      const headers = { 'Content-Type': 'application/json' };
      if (token) {
        headers.Authorization = 'Bearer ' + token;
        headers['X-QS-Session'] = token;
      }
      root.fetch('/api/proposals/' + encodeURIComponent(cloudId), {
        method: 'PUT', keepalive: true, credentials: 'same-origin', cache: 'no-store',
        headers,
        body: text
      }).then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status))))).then((data) => {
        if (!data || !data.proposal) throw new Error('empty');
        note('Xa' + data.proposal.revision);
        if (activeId() === localId) adoptWorkflow(localId, data.proposal, recordOf(localId));   /* a status the cloud had moved to */
        confirmed(localId, cloudId, data.proposal);
        learnRevision(cloudId, data.proposal.revision);
        syncedHere.add(localId);
        cleanSig.set(localId, sig);
        savedAt = new Date();
        exitHold = null;
        try { if (api.sync && api.sync.emit) api.sync.emit('proposals'); } catch (_) {}
        kick();
      }).catch((err) => { note('Xf' + String((err && err.message) || '').slice(0, 3)); exitHold = null; kick(); });
    } catch (_) { /* leaving must never throw into the page */ }
  }

  /* ---------- hooks the Studio calls ---------- */
  /* Note the state a quotation was loaded in, so that only a change made from
     then on is sent. It is taken while the Studio is still loading it - in the
     same uninterrupted run of script, where no keystroke can come between -
     and never later: a mark taken a moment afterwards could already contain
     the user's first change and would then call that change "saved". */
  function captureMark() {
    if (!markFor) return;
    const localId = markFor;
    if (localId !== activeId()) { markFor = ''; return; }
    try {
      const rec = recordOf(localId);
      if (rec && rec.d === 1) cleanSig.delete(localId);     /* a change from an earlier visit is still owed */
      else cleanSig.set(localId, stateSig(live()));
    } catch (_) {}
  }
  /* A quotation was loaded into the Studio. */
  function opened() {
    try {
      const b = bridge(), P = store(), localId = activeId();
      if (!localId) return;
      const blob = P.get(localId);
      if (blob) loadSig.set(localId, contentSig(blob));
      if (b && b.isOpening && b.isOpening() && fetched && cloudIdOf(localId) === fetched.cloudId && now() - fetched.at < 60000) {
        /* This copy is the cloud copy that was just read. */
        const p = fetched.proposal;
        note('Oc' + p.revision);
        record(localId, { c: fetched.cloudId, r: Number(p.revision), s: contentSig(p), st: p.status || 'draft', p: [], d: 0, x: 0 });
        syncedHere.add(localId);
        revFix.delete(fetched.cloudId);
        if (shelved && shelved.cloudId === fetched.cloudId) tellShelved();
        fetched = null;
        bootOpen = false;
      }
      if (conflict && conflict.localId !== localId) conflict = null;
      /* Now, and once more when the script that is loading the quotation has
         finished (it may still settle a few values); a save made within that
         same run - the one at the end of start-up - takes it too. */
      note('O');
      markFor = localId;
      captureMark();
      Promise.resolve().then(() => { captureMark(); markFor = ''; });
      setTimeout(kick, 0);
    } catch (_) {}
  }
  /* A local save just ran. */
  function changed() {
    try {
      captureMark();
      const localId = activeId(), cloudId = cloudIdOf(localId);
      /* Noted even before the cloud has answered at all (first seconds, no
         connection, signed out): a change made then is still owed, and the
         next visit sends it. */
      if (cloudId && needsPush(localId)) {
        markOwed(localId, cloudId);
        if (ready && phase === 'saved') setPhase('saving');   /* the label must not read "in cloud" for a change still on its way */
      }
      kick();
    } catch (_) {}
  }

  /* ---------- telling the user ---------- */
  const hhmm = (at) => String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0');
  /* What the save label should read. Null leaves the Studio's own wording. */
  function label(localState, time) {
    if (!ready || localState !== 'saved') return null;
    switch (phase) {
      case 'saved':
        return { cloud: 'saved', text: 'Saved in cloud' + (savedAt ? ' \u00b7 ' + hhmm(savedAt) : ''),
          title: 'This quotation is kept in your cloud workspace. Every change made here is saved there by itself, so it opens the same from the Dashboard and on any other device.' };
      case 'saving':
        return { cloud: 'pending', text: 'Saving to cloud\u2026', title: 'The latest change is saved in this browser and is being sent to your cloud workspace.' };
      case 'waiting':
        return { cloud: failures > 2 ? 'problem' : 'pending', text: 'Not in cloud yet \u00b7 retrying',
          title: 'The latest change is saved in this browser. The cloud did not answer' + (detail ? ' (' + detail + ')' : '') + '; it is sent again by itself.' };
      case 'signedout':
        return { cloud: 'problem', text: 'Not in cloud \u00b7 sign in', title: 'You are signed out. Changes stay in this browser until you sign in on the Dashboard; they are then sent by themselves.' };
      case 'conflict':
        return { cloud: 'problem', text: 'Not in cloud \u00b7 changed elsewhere', title: 'This quotation was changed somewhere else. Choose which version to keep in the box below.' };
      case 'refused':
        return { cloud: 'problem', text: 'Not saved to cloud', title: 'The cloud refused this save' + (detail ? ': ' + detail : '') + '. The quotation is saved in this browser.' };
      case 'local':
        return { cloud: 'local', text: 'This browser only \u00b7 ' + time,
          title: 'This quotation exists only in this browser so far. Press Save Quotation to keep it in your cloud workspace; after that every change is saved there by itself.' };
      default:
        return null;
    }
  }
  function fixChip() {
    const chip = $('cloudChip');
    if (!chip) return;
    const set = (state, text) => { if (chip.dataset.state !== state || chip.textContent !== text) { chip.dataset.state = state; chip.textContent = text; } };
    if (phase === 'saved' && chip.dataset.state !== 'on') set('on', 'Saved in cloud');
    else if ((phase === 'saving' || phase === 'waiting' || phase === 'refused') && chip.dataset.state === 'on') set('sync', 'Cloud changes pending');
    else if (phase === 'signedout') set('off', 'Sign in on Dashboard');
    else if (phase === 'conflict') set('err', 'Newer in cloud');
  }
  function button(text, onClick) {
    const b = doc.createElement('button');
    b.type = 'button'; b.className = 'link-btn'; b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }
  function showNote(kind, text, actions) {
    let note = $('cloudKeepNote');
    if (!kind) { if (note) note.remove(); return; }
    const bar = $('studioCloudBar');
    if (!bar) return;
    if (!note) {
      note = doc.createElement('div');
      note.id = 'cloudKeepNote';
      note.className = 'cloud-keep-note';
      note.setAttribute('role', 'alert');
    }
    if (note.dataset.kind === kind && note.dataset.text === text) return;
    note.dataset.kind = kind; note.dataset.text = text;
    note.replaceChildren();
    const p = doc.createElement('p');
    p.textContent = text;
    note.appendChild(p);
    if (actions && actions.length) {
      const row = doc.createElement('div');
      row.className = 'cloud-keep-actions';
      actions.forEach((a) => row.appendChild(a));
      note.appendChild(row);
    }
    if (note.previousElementSibling !== bar) bar.after(note);
  }
  function paintNote() {
    if (phase === 'conflict' && conflict) {
      let when = '';
      try { if (conflict.at) when = ' at ' + hhmm(new Date(conflict.at)); } catch (_) {}
      showNote('conflict',
        'This quotation was changed somewhere else' + when + ' - on another device, or by someone else. Your changes are kept in this browser, but they are not in the cloud.',
        [button('Save my version to cloud', keepMine), button('Open the cloud version', openCloudVersion)]);
    } else if (phase === 'signedout') {
      const link = doc.createElement('a');
      link.className = 'link-btn'; link.href = 'dashboard.html'; link.target = '_blank'; link.rel = 'noopener';
      link.textContent = 'Sign in on Dashboard';
      showNote('signedout', 'You are signed out, so changes are staying in this browser only. Sign in on the Dashboard - they are then sent to the cloud by themselves.', [link]);
    } else if (phase === 'waiting' && failures > 1) {
      showNote('waiting', 'The cloud could not be reached' + (detail ? ' (' + detail + ')' : '') + '. Your changes are kept in this browser and are sent by themselves when it answers.',
        [button('Try now', () => { failures = 0; kick(); })]);
    } else if (phase === 'refused') {
      showNote('refused', 'The cloud refused this save' + (detail ? ': ' + detail : '') + '. Your changes are kept in this browser.',
        [button('Try again', () => { cleanSig.delete(activeId()); kick(); })]);
    } else showNote('');
  }
  function setPhase(next, why) {
    const text = why === undefined ? '' : String(why);
    if (phase === next && detail === text) { paintNote(); return; }
    phase = next; detail = text;
    try { fixChip(); paintNote(); if (typeof root.__qsRepaintSave === 'function') root.__qsRepaintSave(); } catch (_) {}
  }
  function tellShelved() {
    const info = shelved;
    shelved = null;
    if (!info) return;
    let when = '';
    try { when = ' on ' + new Date(info.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); } catch (_) {}
    const text = 'The cloud version is open. This browser also holds changes made' + when + ' that never reached the cloud; they are kept as a second entry under Current proposal.';
    setTimeout(() => {
      const status = $('statusMsg');
      if (status) status.textContent = text;
      if (typeof root.__qsStudioToast === 'function') root.__qsStudioToast('An unsaved copy of this quotation is kept in this browser', 'error');
    }, 600);
  }

  /* ---------- the two ways out of a real conflict ---------- */
  function keepMine() {
    if (!conflict) return;
    const c = conflict;
    conflict = null;
    try { adoptWorkflow(c.localId, c.server, recordOf(c.localId)); } catch (_) {}
    learnRevision(c.cloudId, c.revision);
    record(c.localId, { c: c.cloudId, r: c.revision, st: c.status || 'draft' });
    showNote('');
    kick();
  }
  function openCloudVersion() {
    if (!conflict) return;
    const c = conflict, b = bridge();
    conflict = null;
    try { if (typeof root.__qsSaveNow === 'function') root.__qsSaveNow(); } catch (_) {}
    record(c.localId, { x: 1, d: 0 });      /* set aside: kept in this browser, never sent by itself */
    showNote('');
    setPhase('idle');
    Promise.resolve(b.openFromCloud(c.cloudId)).then(() => {
      const status = $('statusMsg');
      if (status) status.textContent = 'The cloud version is open. Your own version is kept in this browser as a second entry under Current proposal.';
      kick();
    });
  }

  /* ---------- an explicit "save" ---------- */
  function settled() {
    return new Promise((resolve) => {
      const started = now();
      (function look() {
        if ((!running && phase !== 'saving') || now() - started > 20000) resolve(phase);
        else setTimeout(look, 120);
      })();
    });
  }
  let startPromise = null;
  async function ensureReady() {
    if (ready) return true;
    if (startPromise) return startPromise;
    const b = bridge();
    if (!b || !store() || !root.StateStore || !root.__qsBooted) return false;
    startPromise = (async () => {
      let available = false;
      try { available = await api.isAvailable(); } catch (_) { available = false; }
      if (!available) return false;
      await whoAmI();
      ready = true;
      return true;
    })().finally(() => { startPromise = null; });
    return startPromise;
  }

  /* Ctrl+S and "Save now": the strongest save there is. Resolves with where the quotation now is. */
  async function save() {
    if (!ready) await ensureReady();
    const b = bridge();
    if (!ready || !b || !user || !canWrite) return { where: 'local-only' };
    if (!b.isLinked()) {
      const result = await b.saveToCloud();
      if (result && result.ok) {
        savedAt = new Date();
        setPhase('saved');
      }
      kick();
      return result && result.ok ? { where: 'cloud', at: savedAt } : { where: 'browser', error: (result && result.error) || '' };
    }
    await run();
    const end = await settled();
    return end === 'saved' ? { where: 'cloud', at: savedAt || new Date() } : { where: 'browser', error: detail, phase: end };
  }

  /* When Studio is opened directly without ?cloud=, pull newer cloud wording if
     this linked local copy is completely clean (zero unsent local edits). */
  async function refreshCleanDirectOpen() {
    try {
      const b = bridge(), localId = activeId();
      if (!ready || !user || !b || !localId || bootOpen || b.isOpening()) return;
      const cloudId = cloudIdOf(localId), rec = recordOf(localId);
      if (!cloudId || !rec || rec.c !== cloudId || rec.d === 1 || rec.x || !rec.s) return;
      if (needsPush(localId) || contentSig(live()) !== rec.s) return;
      const got = await rawGet(cloudId);
      const server = got && got.proposal;
      if (!server || activeId() !== localId || b.isOpening()) return;
      const latestRec = recordOf(localId);
      if (!latestRec || latestRec.d === 1 || needsPush(localId) || contentSig(live()) !== rec.s) return;
      const theirs = contentSig(server);
      if (theirs !== rec.s && Number(server.revision) > Number(rec.r || 0)) {
        await b.openFromCloud(cloudId);
      } else if (theirs === rec.s && Number(server.revision) !== Number(rec.r || 0)) {
        adoptWorkflow(localId, server, latestRec);
        confirmed(localId, cloudId, server);
        learnRevision(cloudId, server.revision);
      }
    } catch (_) {}
  }

  /* ---------- start ---------- */
  async function start() {
    const b = bridge();
    /* Not before the Studio has loaded its quotation: until then the form holds
       the template's values, and those must never be mistaken for a change. */
    if (!b || !store() || !root.StateStore || !root.__qsBooted) { setTimeout(start, 60); return; }
    const ok = await ensureReady();
    if (!ok) { setTimeout(start, 30000); return; }     /* the offline Studio: look again later */
    kick();
    refreshCleanDirectOpen();
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', () => setTimeout(start, 0));
  else setTimeout(start, 0);

  const wake = () => { if (phase === 'waiting' || phase === 'signedout') { failures = 0; askedAt = 0; } kick(); };
  root.addEventListener('online', wake);
  root.addEventListener('focus', wake);
  doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'visible') wake(); });
  root.addEventListener('storage', (event) => { if (event && event.key === 'qs.sessionToken' && event.newValue) { user = null; askedAt = 0; wake(); } });

  root.CloudKeeper = {
    changed, opened, leaving, label, save,
    canSave: () => !!(ready && user && canWrite),
    /* Is the open quotation one whose changes go to the cloud workspace? */
    inCloud: () => !!(ready && user && canWrite && cloudIdOf(activeId())),
    state: () => ({ ready, phase, detail, failures, signedIn: !!user, canWrite, conflict: !!conflict,
      owed: !!((recordOf(activeId()) || {}).d), record: recordOf(activeId()), trace: trace.join(' ') })
  };
})(typeof self !== 'undefined' ? self : this);
