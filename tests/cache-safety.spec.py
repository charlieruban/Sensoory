#!/usr/bin/env python3
"""
Automated Firestore cache & multi-account isolation test suite for Sensoory.

Verifies:
  1. Public website uses memory-only Firestore cache (memoryLocalCache).
  2. Native Capacitor Android uses persistentLocalCache for signed-in sessions.
  3. Pending offline writes created before sign-out are dropped on sign-out and
     never sync under another account.
  4. Sign-out & guest-after-sign-out expose zero personal data from the prior user
     (mood calendar, diary entries, private reviews, private lists, private custom
     experiences, notifications, email).
  5. Account switching (via sign-out or direct auth change) isolates User A and
     User B completely and never merges User A's mood calendar into User B.
  6. Offline restart after sign-out (and crash-interrupted sign-out recovery)
     exposes zero personal data while keeping offline seed content, icons, and
     Stories functional.
  7. Fail-closed fallback to memoryLocalCache if clearIndexedDbPersistence fails.
"""
import json
import os
import subprocess
import sys
import time
from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST_DIR = os.path.join(REPO_ROOT, "dist")
PORT = 8771
BASE = f"http://127.0.0.1:{PORT}"

MOCK_FIREBASE_APP = """
window.__fbLog = window.__fbLog || {
  appsCreated: 0,
  appsDeleted: 0,
  cacheModes: [],
  terminatedCount: 0,
  clearedPersistenceCount: 0,
  waitPendingCalls: 0,
  signOutCount: 0,
  writesCommitted: [],
  pendingWrites: [],
  persistedCacheDocs: {},
  failNextClearPersistence: false
};
export function initializeApp(cfg) {
  window.__fbLog.appsCreated += 1;
  return { cfg, __instanceId: window.__fbLog.appsCreated };
}
export async function deleteApp(app) {
  window.__fbLog.appsDeleted += 1;
}
"""

MOCK_FIREBASE_AUTH = """
window.__mockAuth = window.__mockAuth || {
  currentUser: null,
  listeners: [],
  usersByEmail: {
    'alice@example.com': { uid: 'uid-alice', email: 'alice@example.com', displayName: 'alice', isAnonymous: false },
    'bob@example.com': { uid: 'uid-bob', email: 'bob@example.com', displayName: 'bob', isAnonymous: false }
  }
};

function notifyAuth(user) {
  window.__mockAuth.currentUser = user;
  const cbs = window.__mockAuth.listeners.slice();
  for (const cb of cbs) {
    try { cb(user); } catch (e) {}
  }
}

window.__setMockAuthUser = (emailOrNull) => {
  if (!emailOrNull) {
    notifyAuth(null);
    return;
  }
  const u = window.__mockAuth.usersByEmail[emailOrNull] || { uid: 'anon-guest', isAnonymous: true };
  notifyAuth(u);
};

export const browserLocalPersistence = { type: 'LOCAL' };
export function getAuth() {
  return {
    get currentUser() { return window.__mockAuth.currentUser; },
    authStateReady: async () => {}
  };
}
export async function setPersistence() {}
export async function signInAnonymously() {
  const u = { uid: 'anon-guest-' + Date.now(), isAnonymous: true };
  notifyAuth(u);
  return { user: u };
}
export async function signInWithCustomToken() { return signInAnonymously(); }
export function onAuthStateChanged(_auth, cb) {
  window.__mockAuth.listeners.push(cb);
  setTimeout(() => cb(window.__mockAuth.currentUser), 5);
  return () => {
    const i = window.__mockAuth.listeners.indexOf(cb);
    if (i >= 0) window.__mockAuth.listeners.splice(i, 1);
  };
}
export async function createUserWithEmailAndPassword(_auth, email) {
  const u = window.__mockAuth.usersByEmail[email] || { uid: 'uid-new', email, displayName: 'newuser', isAnonymous: false };
  notifyAuth(u);
  return { user: u };
}
export async function signInWithEmailAndPassword(_auth, email) {
  const u = window.__mockAuth.usersByEmail[email];
  if (!u) throw Object.assign(new Error('Invalid credentials'), { code: 'auth/invalid-credential' });
  notifyAuth(u);
  return { user: u };
}
export async function sendPasswordResetEmail() {}
export async function signOut() {
  window.__fbLog.signOutCount += 1;
  notifyAuth(null);
}
export async function updateProfile() {}
"""

MOCK_FIREBASE_FS = """
window.__mockDbServer = window.__mockDbServer || {
  moodCalendars: {
    'uid-alice': {
      ownerId: 'uid-alice',
      entries: { '2026-12-27': { feeling: 'calm', note: 'Alice private mood note', updatedAt: 1700000001000 } }
    },
    'uid-bob': {
      ownerId: 'uid-bob',
      entries: { '2026-12-27': { feeling: 'happy', note: 'Bob calm day', updatedAt: 1700000002000 } }
    }
  },
  users: {
    'uid-alice': { id: 'uid-alice', username: 'alice', usernameLower: 'alice', email: 'alice@example.com', avatar: 'AL', following: [] },
    'uid-bob': { id: 'uid-bob', username: 'bob', usernameLower: 'bob', email: 'bob@example.com', avatar: 'BO', following: [] }
  },
  diaryEntries: [
    { id: 'd-alice-1', userId: 'uid-alice', username: 'alice', experienceId: 'exp-hand-in-rice', experienceTitle: 'Alice Private Moment', rating: 5, notes: 'Alice secret diary entry', dateExperienced: '2026-12-27', visibility: 'private', createdAt: 1700000001000 },
    { id: 'd-bob-1', userId: 'uid-bob', username: 'bob', experienceId: 'exp-hand-in-rice', experienceTitle: 'Hand in rice', rating: 4, notes: 'Bob diary note', dateExperienced: '2026-12-27', visibility: 'private', createdAt: 1700000002000 }
  ],
  reviews: [
    { id: 'r-alice-1', userId: 'uid-alice', username: 'alice', experienceId: 'exp-hand-in-rice', rating: 5, content: 'Alice private review text', dateExperienced: '2026-12-27', visibility: 'private', createdAt: 1700000001000 }
  ],
  lists: [
    { id: 'list-alice-priv', userId: 'uid-alice', username: 'alice', title: 'Alice Secret List', description: 'Only Alice', visibility: 'private', experienceIds: ['exp-hand-in-rice'], likes: [] }
  ],
  notifications: [
    { id: 'n-alice-1', recipientId: 'uid-alice', actorId: 'uid-bob', message: 'Alice private ping', isRead: false, createdAt: 1700000001000 }
  ]
};

export function memoryLocalCache() { return { __mode: 'memory' }; }
export function persistentLocalCache() { return { __mode: 'persistent' }; }
export function initializeFirestore(app, settings) {
  const mode = (settings && settings.localCache && settings.localCache.__mode) || 'memory';
  window.__fbLog.cacheModes.push(mode);
  return { app, mode, terminated: false };
}
export function getFirestore(app) {
  window.__fbLog.cacheModes.push('default-memory');
  return { app, mode: 'memory', terminated: false };
}
export async function waitForPendingWrites(db) {
  window.__fbLog.waitPendingCalls += 1;
  if (navigator.onLine !== false && window.__fbLog.pendingWrites.length > 0) {
    const activeUid = window.__mockAuth?.currentUser?.uid || null;
    while (window.__fbLog.pendingWrites.length > 0) {
      const w = window.__fbLog.pendingWrites.shift();
      window.__fbLog.writesCommitted.push({ ...w, flushedUnderUid: activeUid });
    }
  }
}
export async function terminate(db) {
  window.__fbLog.terminatedCount += 1;
  if (db) db.terminated = true;
}
export async function clearIndexedDbPersistence(db) {
  if (window.__fbLog.failNextClearPersistence) {
    window.__fbLog.failNextClearPersistence = false;
    throw Object.assign(new Error('IndexedDB locked by another tab'), { code: 'failed-precondition' });
  }
  window.__fbLog.clearedPersistenceCount += 1;
  window.__fbLog.persistedCacheDocs = {};
  window.__fbLog.pendingWrites = [];
}
export function collection(_db, ...segments) {
  return { kind: 'collection', name: segments[segments.length - 1], path: segments.join('/') };
}
export function doc(_db, ...segments) {
  return { kind: 'doc', col: segments[segments.length - 2], id: segments[segments.length - 1], path: segments.join('/') };
}
export async function getDoc(ref) {
  if (ref.col === 'moodCalendars') {
    const data = window.__mockDbServer.moodCalendars[ref.id];
    if (data) window.__fbLog.persistedCacheDocs[ref.path] = data;
    return { exists: () => Boolean(data), data: () => data || {} };
  }
  if (ref.col === 'users') {
    const data = window.__mockDbServer.users[ref.id];
    return { exists: () => Boolean(data), data: () => data || {} };
  }
  return { exists: () => false, data: () => ({}) };
}
export async function setDoc(ref, data) {
  const actorUid = window.__mockAuth?.currentUser?.uid || null;
  if (navigator.onLine === false) {
    window.__fbLog.pendingWrites.push({ path: ref.path, data: JSON.parse(JSON.stringify(data)), queuedUnderUid: actorUid });
    return;
  }
  if (ref.col === 'moodCalendars') {
    window.__mockDbServer.moodCalendars[ref.id] = JSON.parse(JSON.stringify(data));
  }
  window.__fbLog.writesCommitted.push({ path: ref.path, data: JSON.parse(JSON.stringify(data)), flushedUnderUid: actorUid });
}
export async function addDoc(ref, data) {
  return setDoc({ col: ref.name, id: 'auto-' + Date.now(), path: ref.path + '/auto' }, data);
}
export async function updateDoc(ref, data) { return setDoc(ref, data); }
export async function deleteDoc() {}
export async function getDocs(ref) { return { docs: [] }; }
export function onSnapshot(ref, cb) {
  const makeSnap = () => {
    if (ref.kind === 'doc' && ref.col === 'moodCalendars') {
      const data = window.__mockDbServer.moodCalendars[ref.id];
      return { exists: () => Boolean(data), data: () => data || {} };
    }
    const uid = window.__mockAuth?.currentUser?.uid || null;
    if (ref.name === 'diaryEntries') {
      const rows = uid ? window.__mockDbServer.diaryEntries.filter((x) => x.userId === uid) : [];
      return { docs: rows.map((x) => ({ id: x.id, data: () => x })) };
    }
    if (ref.name === 'reviews') {
      const rows = window.__mockDbServer.reviews.filter((x) => x.visibility !== 'private' || x.userId === uid);
      return { docs: rows.map((x) => ({ id: x.id, data: () => x })) };
    }
    if (ref.name === 'lists') {
      const rows = window.__mockDbServer.lists.filter((x) => x.visibility !== 'private' || x.userId === uid);
      return { docs: rows.map((x) => ({ id: x.id, data: () => x })) };
    }
    if (ref.name === 'notifications') {
      const rows = uid ? window.__mockDbServer.notifications.filter((x) => x.recipientId === uid) : [];
      return { docs: rows.map((x) => ({ id: x.id, data: () => x })) };
    }
    if (ref.name === 'users') {
      const rows = Object.values(window.__mockDbServer.users);
      return { docs: rows.map((x) => ({ id: x.id, data: () => x })) };
    }
    return { docs: [] };
  };
  const timer = setTimeout(() => { try { cb(makeSnap()); } catch (e) {} }, 15);
  return () => clearTimeout(timer);
}
"""

MOCK_TAILWIND_JS = "window.tailwind = {};"


def setup_routes(context, allow_firebase=True):
    def handle_route(route):
        url = route.request.url
        if "gstatic.com/firebasejs" in url:
            if not allow_firebase:
                return route.abort("internetdisconnected")
            if "firebase-app.js" in url:
                return route.fulfill(status=200, content_type="application/javascript", body=MOCK_FIREBASE_APP)
            if "firebase-auth.js" in url:
                return route.fulfill(status=200, content_type="application/javascript", body=MOCK_FIREBASE_AUTH)
            if "firebase-firestore.js" in url:
                return route.fulfill(status=200, content_type="application/javascript", body=MOCK_FIREBASE_FS)
        if "cdn.tailwindcss.com" in url:
            return route.fulfill(status=200, content_type="application/javascript", body=MOCK_TAILWIND_JS)
        if "googletagmanager.com" in url:
            return route.fulfill(status=200, content_type="application/javascript", body="/* mock ga */")
        if "fonts.googleapis.com" in url or "fonts.gstatic.com" in url:
            return route.fulfill(status=200, content_type="text/css", body="")
        if url.startswith(BASE):
            return route.continue_()
        return route.abort()
    context.route("**/*", handle_route)


ALICE_SECRETS = [
    "Alice private mood note",
    "Alice secret diary entry",
    "Alice private review text",
    "Alice Secret List",
    "Alice Private Moment",
    "Alice private ping",
    "alice@example.com",
]


def run_suite():
    results = {"passed": [], "errors": []}

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)

        # ------------------------------------------------------------------
        # TEST 1: Public web uses memory-only Firestore cache
        # ------------------------------------------------------------------
        ctx_web = browser.new_context(viewport={"width": 1280, "height": 800})
        setup_routes(ctx_web, allow_firebase=True)
        pw = ctx_web.new_page()
        pw.on("pageerror", lambda err: results["errors"].append(f"web pageerror: {err}"))
        pw.goto(f"{BASE}/", wait_until="networkidle")
        pw.wait_for_selector("header")
        pw.wait_for_timeout(250)
        web_diag = pw.evaluate("window.Sensoory.getRuntimeDiagnostics()")
        web_modes = pw.evaluate("window.__fbLog.cacheModes")
        assert web_diag["firebaseCacheMode"] == "memory", f"Web must use memory cache: {web_diag}"
        assert web_diag["firebasePersistenceEnabled"] is False
        assert web_modes == ["memory"], f"Expected memoryLocalCache on web, got {web_modes}"
        results["passed"].append("1_public_web_memory_only_cache")
        ctx_web.close()

        # ------------------------------------------------------------------
        # TEST 2, 3, 4, 5: Native Capacitor signed-in (Alice) -> pending offline
        # write -> sign-out -> guest check -> sign-in as Bob -> direct switch
        # ------------------------------------------------------------------
        ctx_and = browser.new_context(viewport={"width": 390, "height": 844})
        ctx_and.add_init_script("window.Capacitor = { isNativePlatform: () => true };")
        setup_routes(ctx_and, allow_firebase=True)
        pa = ctx_and.new_page()
        pa.on("pageerror", lambda err: results["errors"].append(f"android pageerror: {err}"))
        pa.goto(f"{BASE}/", wait_until="networkidle")
        pa.wait_for_selector("header")
        pa.wait_for_timeout(250)

        # Verify native Android uses persistentLocalCache
        and_diag = pa.evaluate("window.Sensoory.getRuntimeDiagnostics()")
        assert and_diag["firebaseCacheMode"] == "persistent" and and_diag["firebasePersistenceEnabled"] is True, f"Native should use persistent cache: {and_diag}"
        results["passed"].append("2_native_android_persistent_cache_enabled")

        # Sign in as User A (Alice)
        pa.evaluate("window.__setMockAuthUser('alice@example.com')")
        pa.wait_for_timeout(250)
        alice_cal = pa.evaluate("localStorage.getItem('sensoory_mood_calendar')")
        alice_owner = pa.evaluate("localStorage.getItem('sensoory_mood_calendar_owner')")
        assert "Alice private mood note" in (alice_cal or ""), f"Alice mood calendar should load: {alice_cal}"
        assert alice_owner == "uid-alice", f"Expected owner uid-alice, got {alice_owner}"

        # Simulate User A creating a pending offline write right before signing out while offline
        pa.evaluate("""() => {
          Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
          window.__fbLog.pendingWrites.push({
            path: 'artifacts/sensoory-95265/public/data/diaryEntries/pending-alice-1',
            data: { userId: 'uid-alice', notes: 'Alice unsynced offline note' },
            queuedUnderUid: 'uid-alice'
          });
          localStorage.setItem('sensoory_custom_exp_draft', JSON.stringify({ title: 'Alice Private Moment' }));
        }""")

        # Sign out User A while offline -> must terminate, clear persistence, drop pending writes, clear localStorage & state
        pa.evaluate("window.Sensoory.signOutUser()")
        pa.wait_for_timeout(300)

        post_signout = pa.evaluate("""() => ({
          fbLog: window.__fbLog,
          diag: window.Sensoory.getRuntimeDiagnostics(),
          lsMood: localStorage.getItem('sensoory_mood_calendar'),
          lsMoodOwner: localStorage.getItem('sensoory_mood_calendar_owner'),
          lsDraft: localStorage.getItem('sensoory_custom_exp_draft'),
          lsActiveUid: localStorage.getItem('sensoory_active_uid'),
          lsPendingWipe: localStorage.getItem('sensoory_pending_cache_wipe')
        })""")
        assert post_signout["fbLog"]["terminatedCount"] >= 1, "terminate(db) must be called on sign-out"
        assert post_signout["fbLog"]["clearedPersistenceCount"] >= 1, "clearIndexedDbPersistence(db) must be called on sign-out"
        assert len(post_signout["fbLog"]["pendingWrites"]) == 0, "Offline pending writes from Alice must be dropped on sign-out"
        assert post_signout["fbLog"]["waitPendingCalls"] == 0, "Should not block waiting on pending writes while offline"
        assert post_signout["lsMood"] is None and post_signout["lsMoodOwner"] is None
        assert post_signout["lsDraft"] is None and post_signout["lsActiveUid"] is None and post_signout["lsPendingWipe"] is None
        assert post_signout["diag"]["firestoreWipeCount"] >= 1
        results["passed"].append("3_pending_offline_writes_dropped_and_cache_wiped_on_signout")

        # Guest-after-sign-out check across Home, Calendar, Experiences, Lists
        pa.evaluate("Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });")
        for route in ["home", "calendar", "experiences", "lists"]:
            pa.evaluate(f"window.Sensoory.navigate('{route}')")
            pa.wait_for_timeout(120)
            body_text = pa.text_content("#app") or ""
            for secret in ALICE_SECRETS:
                assert secret not in body_text, f"LEAK! Guest saw Alice data '{secret}' on route '{route}'"
        results["passed"].append("4_guest_after_signout_zero_alice_data")

        # Account switch: Sign in as User B (Bob) on the same Android WebView
        pa.evaluate("window.__setMockAuthUser('bob@example.com')")
        pa.wait_for_timeout(300)
        pa.evaluate("window.Sensoory.navigate('calendar')")
        pa.wait_for_timeout(150)

        bob_check = pa.evaluate("""() => ({
          calText: document.getElementById('app').textContent || '',
          lsMood: localStorage.getItem('sensoory_mood_calendar') || '',
          lsOwner: localStorage.getItem('sensoory_mood_calendar_owner'),
          serverBobMood: JSON.stringify(window.__mockDbServer.moodCalendars['uid-bob'] || {}),
          committedWrites: window.__fbLog.writesCommitted
        })""")
        assert bob_check["lsOwner"] == "uid-bob", f"Expected owner uid-bob, got {bob_check['lsOwner']}"
        assert "Bob calm day" in bob_check["lsMood"], f"Bob should see his own mood note: {bob_check['lsMood']}"
        assert "Alice" not in bob_check["lsMood"], f"Alice mood leaked into Bob localStorage: {bob_check['lsMood']}"
        assert "Alice" not in bob_check["serverBobMood"], f"Alice mood uploaded to Bob Firestore doc: {bob_check['serverBobMood']}"
        for secret in ALICE_SECRETS:
            assert secret not in bob_check["calText"], f"LEAK! Bob saw '{secret}' in UI"
        for w in bob_check["committedWrites"]:
            assert not (w.get("queuedUnderUid") == "uid-alice" and w.get("flushedUnderUid") == "uid-bob"), f"Alice pending write synced under Bob! {w}"
        results["passed"].append("5a_account_switch_alice_to_bob_isolated")

        # Direct account switch (Bob -> Alice -> Bob without clicking signOutUser)
        wipes_before_direct = pa.evaluate("window.__fbLog.clearedPersistenceCount")
        pa.evaluate("window.__setMockAuthUser('alice@example.com')")
        pa.wait_for_timeout(300)
        wipes_after_direct = pa.evaluate("window.__fbLog.clearedPersistenceCount")
        assert wipes_after_direct > wipes_before_direct, "Direct account switch must wipe persistent cache"
        assert pa.evaluate("localStorage.getItem('sensoory_mood_calendar_owner')") == "uid-alice"
        assert "Bob calm day" not in (pa.evaluate("localStorage.getItem('sensoory_mood_calendar')") or "")
        results["passed"].append("5b_direct_account_switch_clears_cache")

        # Fail-closed test: if clearIndexedDbPersistence fails during sign-out, fall back to memory-only cache
        pa.evaluate("window.__fbLog.failNextClearPersistence = true")
        pa.evaluate("window.Sensoory.signOutUser()")
        pa.wait_for_timeout(300)
        fail_closed_diag = pa.evaluate("window.Sensoory.getRuntimeDiagnostics()")
        assert fail_closed_diag["firebaseCacheMode"] == "memory" and fail_closed_diag["firebasePersistenceEnabled"] is False, f"Must fail closed to memory cache: {fail_closed_diag}"
        assert pa.evaluate("localStorage.getItem('sensoory_pending_cache_wipe')") == "1"
        results["passed"].append("7_fail_closed_memory_fallback_on_wipe_error")

        # ------------------------------------------------------------------
        # TEST 6: Offline restart after sign-out & interrupted-wipe crash recovery
        # ------------------------------------------------------------------
        # Simulate stale leftover mood calendar + pending wipe flag from a crash mid-sign-out
        pa.evaluate("""() => {
          localStorage.setItem('sensoory_pending_cache_wipe', '1');
          localStorage.setItem('sensoory_mood_calendar', JSON.stringify({ '2026-12-27': { feeling: 'sad', note: 'Alice private mood note' } }));
          localStorage.setItem('sensoory_mood_calendar_owner', 'uid-alice');
        }""")
        ctx_and.unroute("**/*")
        setup_routes(ctx_and, allow_firebase=False)
        pa.reload(wait_until="networkidle")
        pa.wait_for_selector("header")
        pa.wait_for_timeout(250)

        offline_restart = pa.evaluate("""() => ({
          diag: window.Sensoory.getRuntimeDiagnostics(),
          lsMood: localStorage.getItem('sensoory_mood_calendar'),
          lsOwner: localStorage.getItem('sensoory_mood_calendar_owner'),
          bodyText: document.getElementById('app').textContent || ''
        })""")
        assert offline_restart["diag"]["seedDataLoaded"] is True and offline_restart["diag"]["localIcons"] is True
        assert offline_restart["diag"]["firebaseOfflineMode"] is True
        assert offline_restart["lsMood"] is None and offline_restart["lsOwner"] is None
        pa.evaluate("window.Sensoory.navigate('calendar')")
        pa.wait_for_timeout(120)
        cal_offline_text = pa.text_content("#app") or ""
        for secret in ALICE_SECRETS:
            assert secret not in cal_offline_text, f"LEAK! Offline restart exposed '{secret}'"
        # Verify offline Story + Audio Player still work cleanly
        pa.evaluate("window.Sensoory.navigate('blog-detail', { blogSlug: 'why-does-a-cold-pillow-feel-so-good' })")
        pa.wait_for_selector("#story-audio-player")
        results["passed"].append("6_offline_restart_after_signout_and_crash_recovery")

        ctx_and.close()
        browser.close()

    assert len(results["errors"]) == 0, f"Runtime errors: {results['errors']}"
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    if not os.path.isdir(DIST_DIR):
        print("dist/ directory not found; run `node generate-seo.mjs` first.", file=sys.stderr)
        sys.exit(1)
    srv = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--directory", DIST_DIR, "--bind", "127.0.0.1"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        time.sleep(0.8)
        run_suite()
    finally:
        srv.terminate()
        srv.wait(timeout=5)
