/* ==========================================================================
   search-v2  ·  svfirebase.js
   Firestore + Auth integration for the layout of design brief §17.3.

   NAMED `svfirebase.js`, NOT `firebase.js`, AND IT MUST STAY THAT WAY.
   Windows CMD searches the current directory before PATH, and `.JS` is in the
   default PATHEXT — so with a `firebase.js` sitting here, typing `firebase`
   in this directory ran THIS FILE through Windows Script Host instead of the
   Firebase CLI. Every `firebase deploy` printed nothing at all and published
   nothing, which is a silent failure of the worst kind: the rules look
   deployed and are not. (`firebase-config.js` is safe — CMD only matches the
   exact stem.)

   Loaded on every page but INERT until firebase-config.js holds a real project
   config, so the study still runs (locally logged, downloadable) on a machine
   with no backend at all.

   Collections
     runs/{runId}            parameter set, status, locked flag, frozen specs
     runCodes/{code}         code → runId, so a participant needs no list access
     runCounts/{runId}       sequence counters, transactionally assigned
     roster/{runId}__{code}  one entrant: sequence, claim, status
     participants/{runId}__{code}   the session record of §16.1
     events/{eventId}        append-only event log  ← the Simulation Platform's
                             verification adapter reads THIS collection, matching
                             `event == 'session_end'` on `pid`. Do not rename it.
     audit/{auditId}         admin actions
     messages/{code}         admin → participant nudges

   §17.2 wants the score-bearing actions computed inside Cloud Functions so the
   mapping never reaches the browser. GitHub Pages plus the Spark plan gives us
   no Functions, so this build keeps the equivalent guarantees it can — an
   append-only event log the client may create but never modify, run parameters
   the client may never write, and a roster claim the Rules enforce — and states
   the remaining gap plainly in README.md. Everything else in the brief holds.
   ========================================================================== */
window.SVFirebase = (function () {
  'use strict';
  var cfg = window.FIREBASE_CONFIG || {};
  var PATHS = window.FIREBASE_PATHS || {};
  var C = {
    runs: PATHS.runs || 'runs',
    runPublic: PATHS.runPublic || 'runPublic',
    runCodes: PATHS.runCodes || 'runCodes',
    runCounts: PATHS.runCounts || 'runCounts',
    roster: PATHS.roster || 'roster',
    participants: PATHS.participants || 'participants',
    events: PATHS.events || 'events',
    audit: PATHS.audit || 'audit',
    messages: PATHS.messages || 'messages'
  };
  var VER = window.FIREBASE_SDK_VERSION || '10.12.2';
  var configured = !!(cfg.apiKey && cfg.apiKey.indexOf('PASTE_') !== 0 && cfg.projectId && cfg.projectId.indexOf('PASTE_') !== 0);

  var sdk = null, app = null, auth = null, db = null, fns = null, ready = null, authReady = null, signingIn = null;

  function isConfigured() { return configured; }
  function paths() { return C; }

  function loadSdk() {
    if (sdk) return Promise.resolve(sdk);
    var base = 'https://www.gstatic.com/firebasejs/' + VER + '/';
    return Promise.all([
      import(base + 'firebase-app.js'),
      import(base + 'firebase-auth.js'),
      import(base + 'firebase-firestore.js'),
      import(base + 'firebase-functions.js')
    ]).then(function (m) { sdk = { app: m[0], auth: m[1], fs: m[2], fn: m[3] }; return sdk; });
  }

  function init() {
    if (!configured) return Promise.reject(new Error('firebase not configured'));
    if (ready) return ready;
    ready = loadSdk().then(async function (s) {
      var h = typeof window.simpReadHandoff === 'function' ? window.simpReadHandoff('search-v2') : null;
      var appName;
      if (h && h.profile) {
        var identity = JSON.stringify([h.profile.email, h.profile.studentId, h.session || '']
          .map(function (v) { return String(v || '').trim().toLowerCase(); }));
        var digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
        appName = 'platform-' + Array.from(new Uint8Array(digest), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
      }
      app = appName ? s.app.initializeApp(cfg, appName) : s.app.initializeApp(cfg);
      auth = s.auth.getAuth(app);
      authReady = new Promise(function (resolve) {
        var off = s.auth.onAuthStateChanged(auth, function () { off(); resolve(); });
      });
      db = s.fs.getFirestore(app);
      fns = s.fn.getFunctions(app, window.FIREBASE_REGION || 'us-central1');
      // Emulator hosts, when tools/emulator-test.mjs sets them. Never set in
      // production, so this block is inert on the live site.
      if (window.SV_EMULATORS) {
        try {
          s.fs.connectFirestoreEmulator(db, '127.0.0.1', window.SV_EMULATORS.firestore);
          s.fn.connectFunctionsEmulator(fns, '127.0.0.1', window.SV_EMULATORS.functions);
          s.auth.connectAuthEmulator(auth, 'http://127.0.0.1:' + window.SV_EMULATORS.auth, { disableWarnings: true });
        } catch (e) {}
      }
      return true;
    });
    return ready;
  }

  // Never REPLACE a session: the admin page is signed in with email/password and
  // an unconditional signInAnonymously there would bounce the admin to the login
  // screen. Participants have no session, so they get an anonymous one.
  function ensureAuth() {
    return authReady.then(function () {
      if (auth.currentUser) return auth.currentUser;
      if (!signingIn) signingIn = sdk.auth.signInAnonymously(auth).then(function (r) {
        signingIn = null; return r.user;
      }, function (e) { signingIn = null; throw e; });
      return signingIn;
    });
  }
  function signInAnon() { return init().then(ensureAuth); }
  function uid() { return (auth && auth.currentUser) ? auth.currentUser.uid : null; }
  var platformResume = null;
  function preparePlatformResume(runId, code) {
    var h = typeof window.simpReadHandoff === 'function' ? window.simpReadHandoff('search-v2') : null;
    if (!h) return Promise.resolve();
    if (platformResume) return platformResume;
    platformResume = init().then(async function () {
      await import('/simulation/firebase-config.js');
      var config = window.SIMP_FIREBASE_CONFIG;
      if (!config || config.projectId !== 'simulation-platform-233cf') throw new Error('Reopen Search from the Simulation Platform.');
      var platformApp = sdk.app.getApps().find(function (a) { return a.name === 'simp'; }) || sdk.app.initializeApp(config, 'simp');
      var platformAuth = sdk.auth.getAuth(platformApp);
      await platformAuth.authStateReady();
      if (!platformAuth.currentUser) throw new Error('Sign into the Simulation Platform again, then reopen Search.');
      var token = await platformAuth.currentUser.getIdToken();
      var response = await sdk.fn.httpsCallable(fns, 'resumePlatformParticipant')({platformToken: token, runId: runId, code: String(code).toUpperCase()});
      await sdk.auth.signInWithCustomToken(auth, response.data.customToken);
    }).catch(function (error) { platformResume = null; throw error; });
    return platformResume;
  }

  function withTimeout(p, ms, fallback) {
    return Promise.race([p, new Promise(function (r) { setTimeout(function () { r(fallback); }, ms || 6000); })]);
  }

  // ---- participant: resolve the run ---------------------------------------
  // Point read runCodes/<code> → runs/<id>. No `list` permission needed, so the
  // runs collection stays admin-only enumerable.
  function getRunByCode(code) {
    if (!configured || !code) return Promise.resolve(null);
    var go = init().then(ensureAuth).then(function () {
      return sdk.fs.getDoc(sdk.fs.doc(db, C.runCodes, String(code).toUpperCase()));
    }).then(function (snap) {
      var id = snap.exists() ? (snap.data() || {}).id : null;
      if (!id) return null;
      return sdk.fs.getDoc(sdk.fs.doc(db, C.runs, id))
        .then(function (s) { return s.exists() ? Object.assign({ id: s.id }, s.data()) : null; });
    }).catch(function () { return null; });
    return withTimeout(go, 6000, null);
  }

  // In SERVER mode the run document itself is admin-only (it holds the seeds the
  // whole integrity property rests on), so a participant reads this redacted
  // copy instead: costs, caps, round counts and the operational flags, with no
  // seeds and no specs anywhere in it.
  function getRunPublic(id) {
    if (!configured || !id) return Promise.resolve(null);
    return init().then(ensureAuth)
      .then(function () { return sdk.fs.getDoc(sdk.fs.doc(db, C.runPublic, id)); })
      .then(function (s) { return s.exists() ? Object.assign({ id: s.id }, s.data()) : null; })
      .catch(function () { return null; });
  }
  // In server mode the run document is unreadable to a participant, so the
  // code → id hop has to work off the public copy instead.
  function getRunPublicByCode(code) {
    if (!configured || !code) return Promise.resolve(null);
    return init().then(ensureAuth).then(function () {
      return sdk.fs.getDoc(sdk.fs.doc(db, C.runCodes, String(code).toUpperCase()));
    }).then(function (snap) {
      var id = snap.exists() ? (snap.data() || {}).id : null;
      return id ? getRunPublic(id) : null;
    }).catch(function () { return null; });
  }
  function putRunPublic(id, obj) {
    return init().then(function () { return sdk.fs.setDoc(sdk.fs.doc(db, C.runPublic, id), obj, { merge: true }); });
  }

  // Callable Cloud Functions (§17.2). Rejects with the server's message, which
  // the caller turns into something a participant can act on — it NEVER falls
  // back to computing locally, because that would void the run's integrity.
  function callable(name, data) {
    if (!configured) return Promise.reject(new Error('firebase not configured'));
    return init().then(ensureAuth).then(function () {
      return sdk.fn.httpsCallable(fns, name)(data);
    }).then(function (res) { return res.data; });
  }

  function getRun(id) {
    if (!configured || !id) return Promise.resolve(null);
    return init().then(function () { return sdk.fs.getDoc(sdk.fs.doc(db, C.runs, id)); })
      .then(function (s) { return s.exists() ? Object.assign({ id: s.id }, s.data()) : null; });
  }

  // ---- participant: claim a code (§17.5) ----------------------------------
  // Two roster modes:
  //   'roster' — the code must already exist and be unclaimed. A code that is
  //              not on the roster, or already used by someone else, is refused.
  //   'open'   — an unknown code auto-enrols (this is how a Simulation Platform
  //              student ID becomes a participant), taking the under-filled
  //              sequence from a transactional counter so the split stays exact.
  // Resolves { ok, code, sequence, buttonOrder, resumed, reason }.
  function claimCode(runId, code, mode, override, buttonOrderMode) {
    if (!configured) return Promise.resolve({ ok: false, reason: 'offline' });
    code = String(code || '').trim().toUpperCase();
    if (!runId || !code) return Promise.resolve({ ok: false, reason: 'nocode' });
    var id = runId + '__' + code;
    return preparePlatformResume(runId, code).then(function () { return init(); }).then(ensureAuth).then(function () {
      var me = uid();
      var ref = sdk.fs.doc(db, C.roster, id);
      return sdk.fs.runTransaction(db, function (tx) { return tx.get(ref).then(function (snap) {
        if (snap.exists()) {
          var d = snap.data() || {};
          if (d.claimedByUid && d.claimedByUid !== me) {
            // A known student ID is not proof of ownership. Only the original
            // browser or an explicit instructor release can resume this record.
            return { ok: false, reason: 'claimed' };
          }
          if (!d.claimedByUid) {
            tx.set(ref, { claimedByUid: me, claimedAt: Date.now(), status: 'started' }, { merge: true });
            return { ok: true, code: code, sequence: d.sequence, buttonOrder: d.buttonOrder || null, resumed: false };
          }
          return { ok: true, code: code, sequence: d.sequence, buttonOrder: d.buttonOrder || null, resumed: true };
        }
        if (mode === 'roster') return { ok: false, reason: 'notonroster' };
        var countRef = sdk.fs.doc(db, C.runCounts, runId);
        return tx.get(countRef).then(function (countSnap) {
          var cell = window.SVSpecs.nextCell(countSnap.exists() ? countSnap.data() : { nA: 0, nB: 0 }, override, buttonOrderMode);
          tx.set(countRef, cell.counts, { merge: true });
          tx.set(ref, {
            runId: runId, code: code, sequence: cell.sequence, buttonOrder: cell.buttonOrder,
            status: 'started', claimedByUid: me, claimedAt: Date.now(), autoEnrolled: true
          });
          return { ok: true, code: code, sequence: cell.sequence, buttonOrder: cell.buttonOrder, resumed: false };
        });
      }); });
    }).catch(function (e) { return { ok: false, reason: 'error', detail: String(e && e.message || e) }; });
  }

  // Transactional 50/50 assignment (§11). The admin's "next entrant override"
  // wins when set, and the forced choice is what the counter records, so the
  // export can always reconstruct how the balance was reached.
  function assignCell(runId, override, buttonOrderMode) {
    var ref = sdk.fs.doc(db, C.runCounts, runId);
    return sdk.fs.runTransaction(db, function (tx) {
      return tx.get(ref).then(function (snap) {
        var d = snap.exists() ? (snap.data() || {}) : { nA: 0, nB: 0 };
        // ONE rule, in specs.js, shared with the Cloud Function's claimCode —
        // and it writes nothing but nA/nB, which is all the deployed rules
        // allow on this document (see Specs.nextCell).
        var cell = window.SVSpecs.nextCell(d, override, buttonOrderMode);
        tx.set(ref, cell.counts, { merge: true });
        return { sequence: cell.sequence, buttonOrder: cell.buttonOrder };
      });
    }).catch(function () {
      // The counter is unavailable (rules not published yet, or offline): fall
      // back to a deterministic parity so a participant is never blocked. The
      // app derives the button order from the code in that case.
      return { sequence: (window.SVPool ? (window.SVPool.hashSeed(runId + ':' + Date.now()) % 2 ? 'B' : 'A') : 'A'),
               buttonOrder: null };
    });
  }

  // ---- participant record (§16.1) -----------------------------------------
  function participantRef(runId, code) { return sdk.fs.doc(db, C.participants, runId + '__' + String(code).toUpperCase()); }
  var participantVersions = Object.create(null);
  var participantWrites = Object.create(null);
  function saveParticipant(runId, code, obj) {
    if (!configured) return Promise.resolve(false);
    return init().then(ensureAuth).then(function () {
      // The owner's uid travels ON the record: the Rule that lets a participant
      // read back their own session record is `resource.data.uid == request.auth.uid`,
      // and without this field that read could never succeed.
      var withUid = Object.assign({}, obj, { uid: uid() });
      var platform = typeof window.simpReadHandoff === 'function' && window.simpReadHandoff('search-v2');
      if (platform) {
        var key = runId + '__' + String(code).toUpperCase();
        var operation = (participantWrites[key] || Promise.resolve()).catch(function () {}).then(function () {
        var expected = participantVersions[key] || 0;
        return sdk.fs.runTransaction(db, function (tx) {
          var ref = participantRef(runId, code);
          return tx.get(ref).then(function (snap) {
            var actual = snap.exists() ? (snap.data().platformRevision || 0) : 0;
            if (actual !== expected) throw new Error('Search is open in another tab. Reload to continue from the latest saved progress.');
            tx.set(ref, Object.assign({}, withUid, {platformRevision: actual + 1}), {merge: true});
          });
        }).then(function () { participantVersions[key] = expected + 1; });
        });
        participantWrites[key] = operation;
        return operation;
      }
      return sdk.fs.setDoc(participantRef(runId, code), withUid, { merge: true });
    }).then(function () { return true; }).catch(function () { return false; });
  }
  // The roster document is stamped 'started' when the code is claimed and was
  // never touched again, so a participant who reached the Done screen still read
  // as 'started' in the panel for the rest of the session's life. This closes
  // that loop from the one place that knows the session ended. The claiming uid
  // is what the Rules check on an update, and it is already ours (we claimed the
  // code, or rebound it on a resume), so a merge write of the status is allowed.
  // Entirely best-effort: it decides nothing the participant experiences, and a
  // refusal must never surface on the Done screen.
  function markRosterCompleted(runId, code) {
    if (!configured || !runId || !code) return Promise.resolve(false);
    var id = runId + '__' + String(code).toUpperCase();
    return init().then(ensureAuth).then(function () {
      return sdk.fs.setDoc(sdk.fs.doc(db, C.roster, id),
        { status: 'completed', completedAt: Date.now(), claimedByUid: uid() }, { merge: true });
    }).then(function () { return true; }).catch(function () { return false; });
  }

  function getParticipant(runId, code) {
    if (!configured) return Promise.resolve(null);
    return init().then(ensureAuth)
      .then(function () {
        var platform = typeof window.simpReadHandoff === 'function' && window.simpReadHandoff('search-v2');
        return (platform ? sdk.fs.getDocFromServer : sdk.fs.getDoc)(participantRef(runId, code));
      })
      .then(function (s) {
        var data = s.exists() ? s.data() : null;
        var key = runId + '__' + String(code).toUpperCase();
        if (!(key in participantVersions)) participantVersions[key] = data ? (data.platformRevision || 0) : 0;
        return data;
      })
      .catch(function (error) {
        if (typeof window.simpReadHandoff === 'function' && window.simpReadHandoff('search-v2')) throw error;
        return null;
      });
  }

  // ---- the event log ------------------------------------------------------
  // Append-only: the document id is (participant, seq), so a retry after a
  // dropped connection lands on the same id instead of duplicating a row.
  //
  // The Rules allow `create` and refuse every `update`, so a retry against a row
  // that already landed comes back permission-denied. That is SUCCESS, not
  // failure — the row is in the log — and reporting it as a failure would leave
  // the sync high-water mark stuck, re-attempting the same write on every load
  // for the rest of the session.
  function writeEvent(ev, seq) {
    if (!configured) return Promise.resolve(false);
    // ensureAuth, like every other call in this file. Without it the write went
    // out unauthenticated, the Rules refused it (`allow create: if isSignedIn()`),
    // and the catch below reported that refusal as SUCCESS — so a browser where
    // anonymous auth is unavailable completed the whole study while Firestore
    // received nothing and the sync watermark recorded it all as written.
    return init().then(ensureAuth).then(function () {
      var who = ev.participant_code || ev.session || 'anon';
      var id = 'v2__' + encodeURIComponent(JSON.stringify([ev.run_id || ev.sessionCode || 'standalone', who])) + '__' + String(seq).padStart(6, '0');
      var legacyId = id;
      var platform = typeof window.simpReadHandoff === 'function' && window.simpReadHandoff('search-v2');
      if (platform && ev.event_id) id = 'v3__' + encodeURIComponent(JSON.stringify([ev.run_id || ev.sessionCode || 'standalone', who])) + '__' + encodeURIComponent(ev.event_id);
      var ref = sdk.fs.doc(db, C.events, id);
      var row = Object.assign({}, ev, { ownerUid: uid(), seq: seq });
      return sdk.fs.runTransaction(db, function (tx) { return Promise.all([tx.get(ref),id !== legacyId ? tx.get(sdk.fs.doc(db,C.events,legacyId)) : null]).then(function (snaps) {
        var snap=snaps[0],legacy=snaps[1];
        if (legacy && legacy.exists() && sameEvent(Object.assign({},legacy.data(),{ownerUid:row.ownerUid}),row)) return true;
        if (snap.exists()) {
          var stored = snap.data();
          // A verified platform resume changes only the authenticated device identity.
          var comparable = Object.assign({}, stored, { ownerUid: row.ownerUid });
          if (!sameEvent(comparable, row)) throw new Error('Conflicting event identity or content');
          return true;
        }
        tx.set(ref, row); return true;
      }); }).then(function () { return true; });
    }).catch(function () { return false; });
  }

  function sameEvent(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    var keys = Object.keys(a).sort(), other = Object.keys(b).sort();
    return keys.length === other.length && keys.every(function (k, i) { return k === other[i] && sameEvent(a[k], b[k]); });
  }

  // ---- admin --------------------------------------------------------------
  function adminSignIn(email, pw) { return init().then(function () { return sdk.auth.signInWithEmailAndPassword(auth, email, pw); }); }
  function adminSignOut() { return init().then(function () { return sdk.auth.signOut(auth); }); }
  function onAuth(cb) { init().then(function () { sdk.auth.onAuthStateChanged(auth, cb); }).catch(function () { cb(null); }); }

  function listRuns() {
    return init().then(function () { return sdk.fs.getDocs(sdk.fs.collection(db, C.runs)); })
      .then(function (qs) {
        var out = [];
        qs.forEach(function (d) { out.push(Object.assign({ id: d.id }, d.data())); });
        out.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
        return out;
      });
  }
  function createRun(obj) {
    return init().then(function () { return sdk.fs.addDoc(sdk.fs.collection(db, C.runs), obj); })
      .then(function (ref) {
        if (obj && obj.code) {
          return sdk.fs.setDoc(sdk.fs.doc(db, C.runCodes, String(obj.code).toUpperCase()), { id: ref.id }, { merge: true })
            .then(function () { return ref.id; });
        }
        return ref.id;
      });
  }
  function updateRun(id, obj) {
    return init().then(function () { return sdk.fs.setDoc(sdk.fs.doc(db, C.runs, id), obj, { merge: true }); })
      .then(function () {
        if (obj && obj.code) return sdk.fs.setDoc(sdk.fs.doc(db, C.runCodes, String(obj.code).toUpperCase()), { id: id }, { merge: true });
      });
  }
  function deleteRun(id) {
    return init().then(function () { return sdk.fs.getDoc(sdk.fs.doc(db, C.runs, id)); })
      .then(function (snap) {
        var code = snap.exists() ? (snap.data() || {}).code : null;
        return sdk.fs.deleteDoc(sdk.fs.doc(db, C.runs, id)).then(function () {
          if (code) return sdk.fs.deleteDoc(sdk.fs.doc(db, C.runCodes, String(code).toUpperCase())).catch(function () {});
        });
      });
  }
  function codeExists(code) {
    return init().then(function () { return sdk.fs.getDoc(sdk.fs.doc(db, C.runCodes, String(code).toUpperCase())); })
      .then(function (s) { return s.exists(); }).catch(function () { return false; });
  }

  // ---- roster -------------------------------------------------------------
  function listRoster(runId) {
    return init().then(function () { return sdk.fs.getDocs(sdk.fs.collection(db, C.roster)); })
      .then(function (qs) {
        var out = [];
        qs.forEach(function (d) { var x = d.data() || {}; if (!runId || x.runId === runId) out.push(Object.assign({ id: d.id }, x)); });
        out.sort(function (a, b) { return String(a.code).localeCompare(String(b.code)); });
        return out;
      });
  }
  function putRosterCode(runId, code, sequence, buttonOrder) {
    code = String(code).trim().toUpperCase();
    return init().then(function () {
      return sdk.fs.setDoc(sdk.fs.doc(db, C.roster, runId + '__' + code),
        { runId: runId, code: code, sequence: sequence, buttonOrder: buttonOrder || null,
          status: 'unused', claimedByUid: null }, { merge: true });
    });
  }
  // Instructor-authorized device transfer. Preserve assignment and all data;
  // the next claimant can resume only after this explicit release.
  function releaseParticipantDevice(runId, code) {
    if (!configured || !runId || !code) return Promise.reject(new Error('Choose a participant first.'));
    var id = runId + '__' + String(code).trim().toUpperCase();
    return init().then(function () {
      var ref = sdk.fs.doc(db, C.roster, id);
      return sdk.fs.runTransaction(db, function (tx) {
        return tx.get(ref).then(function (snap) {
          if (!snap.exists()) throw new Error('The participant entry no longer exists.');
          tx.update(ref, { claimedByUid: null, deviceReleasedAt: Date.now() });
        });
      });
    });
  }
  function deleteRosterCode(runId, code) {
    return init().then(function () {
      return sdk.fs.deleteDoc(sdk.fs.doc(db, C.roster, runId + '__' + String(code).toUpperCase()));
    });
  }

  function listParticipants(runId) {
    return init().then(function () { return sdk.fs.getDocs(sdk.fs.collection(db, C.participants)); })
      .then(function (qs) {
        var out = [];
        qs.forEach(function (d) { var x = d.data() || {}; if (!runId || x.run_id === runId) out.push(Object.assign({ id: d.id }, x)); });
        return out;
      });
  }
  // Live monitor (§17b Screen 5): a listener on the participants collection, so
  // the panel updates without polling. Returns an unsubscribe function.
  function watchParticipants(runId, cb) {
    var stop = function () {};
    if (!configured) return stop;
    init().then(function () {
      stop = sdk.fs.onSnapshot(sdk.fs.collection(db, C.participants), function (qs) {
        var out = [];
        qs.forEach(function (d) { var x = d.data() || {}; if (!runId || x.run_id === runId) out.push(Object.assign({ id: d.id }, x)); });
        cb(out);
      }, function () {});
    }).catch(function () {});
    return function () { try { stop(); } catch (e) {} };
  }

  // Unconstrained collection read — the same known-good shape the previous build
  // settled on after query constraints tripped a WebChannel quirk. The collection
  // is filtered and sorted on the client.
  function fetchEvents(runId, max) {
    var cap = max || 200000;
    return init().then(function () { return sdk.fs.getDocs(sdk.fs.collection(db, C.events)); })
      .then(function (qs) {
        var out = [];
        qs.forEach(function (d) { var x = d.data(); if (!runId || x.run_id === runId) out.push(x); });
        out.sort(function (a, b) { return (a.t || 0) - (b.t || 0); });
        return out.length > cap ? out.slice(out.length - cap) : out;
      });
  }
  function deleteParticipantData(runId, code) {
    return init().then(function () { return sdk.fs.getDocs(sdk.fs.collection(db, C.events)); })
      .then(function (qs) {
        var dels = [];
        qs.forEach(function (d) {
          var x = d.data() || {};
          if (x.participant_code === code && (!runId || x.run_id === runId)) dels.push(sdk.fs.deleteDoc(d.ref));
        });
        dels.push(sdk.fs.deleteDoc(participantRef(runId, code)).catch(function () {}));
        return Promise.all(dels).then(function () { return dels.length; });
      });
  }
  function deleteRunData(runId) {
    if (!runId) return Promise.reject(new Error('A session ID is required for deletion.'));
    return init().then(function () {
      var total = 0;
      var q = sdk.fs.query(sdk.fs.collection(db, C.events),
        sdk.fs.where('run_id', '==', runId), sdk.fs.limit(400));
      function removePage() {
        return sdk.fs.getDocs(q).then(function (qs) {
          if (qs.empty) return total;
          var batch = sdk.fs.writeBatch(db);
          qs.forEach(function (d) { batch.delete(d.ref); });
          return batch.commit().then(function () {
            total += qs.size;
            return qs.size < 400 ? total : removePage();
          });
        });
      }
      return removePage();
    });
  }

  // ---- audit (§17b "Access and audit") ------------------------------------
  function audit(runId, action, detail) {
    if (!configured) return Promise.resolve(false);
    return init().then(function () {
      return sdk.fs.addDoc(sdk.fs.collection(db, C.audit), {
        run_id: runId || null, action: String(action),
        detail: detail == null ? null : String(detail).slice(0, 2000),
        by: (auth.currentUser && auth.currentUser.email) || null,
        t: Date.now(), iso: new Date().toISOString()
      });
    }).then(function () { return true; }).catch(function () { return false; });
  }
  function listAudit(runId) {
    return init().then(function () { return sdk.fs.getDocs(sdk.fs.collection(db, C.audit)); })
      .then(function (qs) {
        var out = [];
        qs.forEach(function (d) { var x = d.data() || {}; if (!runId || x.run_id === runId) out.push(x); });
        out.sort(function (a, b) { return (a.t || 0) - (b.t || 0); });
        return out;
      });
  }

  // ---- admin → participant messages ---------------------------------------
  function sendMessage(code, text) {
    return init().then(function () {
      return sdk.fs.setDoc(sdk.fs.doc(db, C.messages, String(code)),
        { code: String(code), text: String(text || ''), id: Date.now(), from: 'admin' }, { merge: true });
    });
  }
  function watchMessages(code, cb) {
    var stop = function () {};
    if (!configured || !code) return stop;
    init().then(ensureAuth).then(function () {
      stop = sdk.fs.onSnapshot(sdk.fs.doc(db, C.messages, String(code)),
        function (snap) { cb(snap.exists() ? snap.data() : null); }, function () {});
    }).catch(function () {});
    return function () { try { stop(); } catch (e) {} };
  }

  return {
    isConfigured: isConfigured, init: init, paths: paths, uid: uid,
    signInAnon: signInAnon,
    getRunByCode: getRunByCode, getRun: getRun,
    getRunPublic: getRunPublic, getRunPublicByCode: getRunPublicByCode,
    putRunPublic: putRunPublic, callable: callable,
    claimCode: claimCode, assignCell: assignCell, preparePlatformResume: preparePlatformResume,
    saveParticipant: saveParticipant, getParticipant: getParticipant,
    markRosterCompleted: markRosterCompleted,
    writeEvent: writeEvent,
    adminSignIn: adminSignIn, adminSignOut: adminSignOut, onAuth: onAuth,
    listRuns: listRuns, createRun: createRun, updateRun: updateRun, deleteRun: deleteRun, codeExists: codeExists,
    listRoster: listRoster, putRosterCode: putRosterCode, releaseParticipantDevice: releaseParticipantDevice, deleteRosterCode: deleteRosterCode,
    listParticipants: listParticipants, watchParticipants: watchParticipants,
    fetchEvents: fetchEvents, deleteParticipantData: deleteParticipantData, deleteRunData: deleteRunData,
    audit: audit, listAudit: listAudit,
    sendMessage: sendMessage, watchMessages: watchMessages,
    adminEmails: window.ADMIN_EMAILS || []
  };
})();
