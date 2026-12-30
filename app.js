    import {
      isNativeApp,
      isAndroidNative,
      applyNativeDocumentClasses,
      hideNativeSplash,
      syncNativeSystemBars,
      areHapticsEnabled,
      triggerHaptic,
      shareContent,
      openExternalUrl,
      parseSensooryDeepLink,
      getNativeAppInfo,
      initNativeShellLifecycle
    } from './src/native-bridge.js';
    import {
      getOtaChannel,
      setOtaChannel,
      getCachedOtaState,
      checkForOtaUpdate,
      initOtaLifecycle
    } from './src/ota-updater.js';

    applyNativeDocumentClasses();

    // =========================================================================
    // 1. FIREBASE CONFIGURATION, OFFLINE-SAFE LOADER & STRICT PATH HELPERS
    // =========================================================================
    const FIREBASE_SDK_VERSION = '11.6.1';
    const ACTIVE_UID_KEY = 'sensoory_active_uid';
    const PENDING_WIPE_KEY = 'sensoory_pending_cache_wipe';
    const MOOD_CALENDAR_OWNER_KEY = 'sensoory_mood_calendar_owner';

    let initializeApp = null;
    let deleteApp = null;
    let getAuth = null;
    let setPersistence = null;
    let browserLocalPersistence = null;
    let signInAnonymously = null;
    let signInWithCustomToken = null;
    let onAuthStateChanged = null;
    let createUserWithEmailAndPassword = null;
    let signInWithEmailAndPassword = null;
    let sendPasswordResetEmail = null;
    let signOut = null;
    let updateProfile = null;
    let initializeFirestore = null;
    let memoryLocalCache = null;
    let persistentLocalCache = null;
    let getFirestore = null;
    let terminate = null;
    let clearIndexedDbPersistence = null;
    let waitForPendingWrites = null;
    let doc = null;
    let getDoc = null;
    let setDoc = null;
    let addDoc = null;
    let updateDoc = null;
    let deleteDoc = null;
    let onSnapshot = null;
    let collection = null;
    let getDocs = null;

    const firebaseConfig = {
      apiKey: "AIzaSyCX4su8QHA7qop5Kyrx93nfpldHCh5rEQ8",
      authDomain: "sensoory-95265.firebaseapp.com",
      projectId: "sensoory-95265",
      storageBucket: "sensoory-95265.firebasestorage.app",
      messagingSenderId: "1029741250184",
      appId: "1:1029741250184:web:fbc5dece5c9b12dd08413d",
      measurementId: "G-53KVQR4SPR"
    };

    const appId = 'sensoory-95265';
    // Admin access gate (sole admin email, matches Firestore Security Rules)
    const ADMIN_EMAILS = ['gmtruban@gmail.com'];

    let app = null;
    let auth = null;
    let db = null;
    let firebaseSdkModulesLoaded = false;
    let firebaseReady = false;
    let firebaseOfflineMode = false;
    let firebasePersistenceEnabled = false;
    let firebaseCacheMode = 'offline'; // 'memory' | 'persistent' | 'offline'
    let firebaseForceMemoryFallback = false;
    let firebaseLoadPromise = null;
    let firebaseLifecycleConnected = false;
    let firestoreWipeCount = 0;
    let authStateUnsub = null;
    let lastSignedInUid = null;
    let authTransitionLock = false;

    let firebaseImportAttempt = 0;

    function resolveLocalFirebaseBundleUrl(isRetry = false) {
      let baseUrl = '/vendor/firebase.bundle.js';
      try {
        if (typeof document !== 'undefined') {
          const link = document.querySelector('link[data-sensoory-firebase]');
          if (link) {
            const href = link.getAttribute('href');
            if (href) baseUrl = href;
          }
        }
      } catch (e) {}
      if (isRetry) {
        const sep = baseUrl.includes('?') ? '&' : '?';
        return `${baseUrl}${sep}retry=${firebaseImportAttempt}`;
      }
      return baseUrl;
    }

    function isNativeCapacitorRuntime() {
      try {
        return Boolean(
          typeof window !== 'undefined' &&
          window.Capacitor &&
          typeof window.Capacitor.isNativePlatform === 'function' &&
          window.Capacitor.isNativePlatform()
        );
      } catch (e) {
        return false;
      }
    }

    function createFirestoreDbForApp(firebaseApp, options = {}) {
      const { forceMemory = false } = options;
      // Public web uses memory-only cache so shared browsers never persist personal Firestore data to IndexedDB.
      // Single-tab native Capacitor apps may use persistentLocalCache, wiped cleanly on sign-out or account switch.
      const wantPersistent = isNativeCapacitorRuntime() && !forceMemory && !firebaseForceMemoryFallback;
      if (wantPersistent && typeof initializeFirestore === 'function' && typeof persistentLocalCache === 'function') {
        try {
          const instance = initializeFirestore(firebaseApp, { localCache: persistentLocalCache() });
          firebasePersistenceEnabled = true;
          firebaseCacheMode = 'persistent';
          return instance;
        } catch (persistDbErr) {
          console.warn('Firestore persistent cache unavailable, falling back to memory cache:', persistDbErr && persistDbErr.message ? persistDbErr.message : persistDbErr);
        }
      }
      if (typeof initializeFirestore === 'function' && typeof memoryLocalCache === 'function') {
        try {
          const instance = initializeFirestore(firebaseApp, { localCache: memoryLocalCache() });
          firebasePersistenceEnabled = false;
          firebaseCacheMode = 'memory';
          return instance;
        } catch (memErr) {}
      }
      firebasePersistenceEnabled = false;
      firebaseCacheMode = 'memory';
      return getFirestore(firebaseApp);
    }

    async function wipeFirestorePersistenceIfPending(targetDb) {
      let pendingWipe = false;
      try { pendingWipe = localStorage.getItem(PENDING_WIPE_KEY) === '1'; } catch (e) {}
      if (!pendingWipe || !targetDb) return true;
      try {
        if (typeof terminate === 'function') await terminate(targetDb);
        if (typeof clearIndexedDbPersistence === 'function') await clearIndexedDbPersistence(targetDb);
        try { localStorage.removeItem(PENDING_WIPE_KEY); } catch (e) {}
        firestoreWipeCount += 1;
        return true;
      } catch (wipeErr) {
        // Fail closed: keep memory-only cache if IndexedDB cannot be cleared safely
        firebaseForceMemoryFallback = true;
        console.warn('Firestore cache wipe deferred; using memory-only cache for safety:', wipeErr && wipeErr.message ? wipeErr.message : wipeErr);
        return false;
      }
    }

    async function loadFirebaseSdk() {
      if (firebaseReady) return true;
      if (firebaseLoadPromise) return firebaseLoadPromise;

      firebaseLoadPromise = (async () => {
        if (!firebaseConfig || !firebaseConfig.apiKey) return false;
        try {
          if (!firebaseSdkModulesLoaded) {
            firebaseImportAttempt += 1;
            const fbMod = await import(resolveLocalFirebaseBundleUrl(firebaseImportAttempt > 1));

            initializeApp = fbMod.initializeApp;
            deleteApp = fbMod.deleteApp || null;
            getAuth = fbMod.getAuth;
            setPersistence = fbMod.setPersistence;
            browserLocalPersistence = fbMod.browserLocalPersistence;
            signInAnonymously = fbMod.signInAnonymously;
            signInWithCustomToken = fbMod.signInWithCustomToken;
            onAuthStateChanged = fbMod.onAuthStateChanged;
            createUserWithEmailAndPassword = fbMod.createUserWithEmailAndPassword;
            signInWithEmailAndPassword = fbMod.signInWithEmailAndPassword;
            sendPasswordResetEmail = fbMod.sendPasswordResetEmail;
            signOut = fbMod.signOut;
            updateProfile = fbMod.updateProfile;

            initializeFirestore = fbMod.initializeFirestore;
            memoryLocalCache = fbMod.memoryLocalCache || null;
            persistentLocalCache = fbMod.persistentLocalCache || null;
            getFirestore = fbMod.getFirestore;
            terminate = fbMod.terminate || null;
            clearIndexedDbPersistence = fbMod.clearIndexedDbPersistence || null;
            waitForPendingWrites = fbMod.waitForPendingWrites || null;
            doc = fbMod.doc;
            getDoc = fbMod.getDoc;
            setDoc = fbMod.setDoc;
            addDoc = fbMod.addDoc;
            updateDoc = fbMod.updateDoc;
            deleteDoc = fbMod.deleteDoc;
            onSnapshot = fbMod.onSnapshot;
            collection = fbMod.collection;
            getDocs = fbMod.getDocs;
            firebaseSdkModulesLoaded = true;
          }

          app = initializeApp(firebaseConfig);
          auth = getAuth(app);

          // If a previous sign-out crashed mid-wipe, clear persistent IndexedDB before opening active listeners
          let hadPendingWipe = false;
          try { hadPendingWipe = localStorage.getItem(PENDING_WIPE_KEY) === '1'; } catch (e) {}
          if (hadPendingWipe && isNativeCapacitorRuntime()) {
            const tempDb = createFirestoreDbForApp(app, { forceMemory: false });
            const wiped = await wipeFirestorePersistenceIfPending(tempDb);
            if (typeof deleteApp === 'function') {
              try { await deleteApp(app); } catch (e) {}
              app = initializeApp(firebaseConfig);
              auth = getAuth(app);
            }
            db = createFirestoreDbForApp(app, { forceMemory: !wiped });
          } else {
            if (hadPendingWipe) {
              try { localStorage.removeItem(PENDING_WIPE_KEY); } catch (e) {}
            }
            db = createFirestoreDbForApp(app);
          }

          firebaseReady = true;
          firebaseOfflineMode = false;
          return true;
        } catch (err) {
          firebaseReady = false;
          firebaseOfflineMode = true;
          firebasePersistenceEnabled = false;
          firebaseCacheMode = 'offline';
          console.warn('Sensoory running in offline mode (Firebase unavailable):', err && err.message ? err.message : err);
          return false;
        } finally {
          firebaseLoadPromise = null;
        }
      })();

      return firebaseLoadPromise;
    }

    const pubCol = (colName) => collection(db, 'artifacts', appId, 'public', 'data', colName);
    const pubDoc = (colName, docId) => doc(db, 'artifacts', appId, 'public', 'data', colName, docId);

    // =========================================================================
    // 2. CONSTANTS, TAXONOMY, SHOWDOWNS, BESPOKE ART & CLEAN CANONICAL CATALOGUE
    // =========================================================================
    const CATEGORIES = [
      'Sensory experiences',
      'Food and drink',
      'Travel and exploration',
      'Nature and outdoors',
      'Physical activities',
      'Social experiences',
      'Emotional experiences',
      'Everyday life',
      'Entertainment',
      'Adventure',
      'Personal milestones',
      'Learning and creativity',
      'Unusual experiences'
    ];

    const MOOD_FILTERS = [
      { id: 'all', label: 'Any mood', icon: 'sparkles' },
      { id: 'calm', label: 'I need calm', icon: 'wind' },
      { id: '5min', label: 'I have 5 minutes', icon: 'clock' },
      { id: 'home', label: "I'm at home", icon: 'home' },
      { id: 'free', label: 'No money', icon: 'sparkles' },
      { id: 'friends', label: 'With friends', icon: 'users' },
      { id: 'nostalgia', label: 'I want nostalgia', icon: 'sun' },
      { id: 'weird', label: 'Something weird', icon: 'zap' },
      { id: 'night', label: "I can't sleep", icon: 'moon' },
      { id: 'rain', label: "It's raining", icon: 'cloud-rain' }
    ];

    const SHOWDOWNS = [
      {
        id: 'sd-pillow-vs-sheets',
        question: 'Ultimate Midnight Comfort?',
        leftId: 'exp-turning-over-your-pillow-to-the-cold-side',
        rightId: 'exp-sinking-into-freshly-washed-crisp-bed-sheets',
        status: 'active',
        weekLabel: 'This Week'
      },
      {
        id: 'sd-rain-car-vs-thunder',
        question: 'Best Way to Experience Rain?',
        leftId: 'exp-listening-to-rain-tap-on-a-car-roof',
        rightId: 'exp-thunderstorm-indoors',
        status: 'active',
        weekLabel: 'This Week'
      },
      {
        id: 'sd-coffee-vs-3am-water',
        question: 'Superior Drink Moment?',
        leftId: 'exp-having-your-first-sip-of-morning-coffee-in-silence',
        rightId: 'exp-drinking-ice-cold-water-at-3-am',
        status: 'active',
        weekLabel: 'This Week'
      },
      {
        id: 'sd-rice-vs-grass',
        question: 'Most Grounding Tactile Sensation?',
        leftId: 'exp-hand-in-rice',
        rightId: 'exp-barefoot-grass',
        status: 'archive',
        weekLabel: 'Archive'
      },
      {
        id: 'sd-clouds-vs-stars',
        question: 'Sky View That Stays With You Longer?',
        leftId: 'exp-window-seat-takeoff-above-a-blanket-of-clouds',
        rightId: 'exp-sleeping-under-stars',
        status: 'archive',
        weekLabel: 'Archive'
      },
      {
        id: 'sd-cancel-vs-saturday',
        question: 'Purest Wave of Instant Relief?',
        leftId: 'exp-cancelling-plans-you-secretly-didn-t-want-to-attend',
        rightId: 'exp-waking-up-thinking-it-s-monday-and-realizing-it-s-saturday',
        status: 'archive',
        weekLabel: 'Archive'
      }
    ];

    const ONBOARDING_EXPERIENCE_IDS = [
      'exp-hand-in-rice',
      'exp-thunderstorm-indoors',
      'exp-drinking-ice-cold-water-at-3-am',
      'exp-sinking-into-freshly-washed-crisp-bed-sheets',
      'exp-smelling-rain-on-hot-asphalt-petrichor',
      'exp-barefoot-grass',
      'exp-sea-at-night',
      'exp-cancelling-plans-you-secretly-didn-t-want-to-attend',
      'exp-window-seat-takeoff-above-a-blanket-of-clouds',
      'exp-conversation-stranger'
    ];

    // Seed & artwork datasets loaded in parallel from /data/*.json before boot
    let ART_THEMES = {};
    let SEED_EXPERIENCES = [];
    // Zero fake reviews, zero fake members (P0.1 integrity)
    const SEED_REVIEWS = [];
    const SEED_MEMBERS = [];
    let SEED_LISTS = [];
    let COUNTRY_PAGES = [];
    let SEED_BLOG_POSTS = [];
    let seedDataLoaded = false;

    const SEED_DATASET_DEFS = [
      { key: 'experiences', fallbackUrl: '/data/experiences.json', label: 'Experiences catalogue', validate: Array.isArray },
      { key: 'lists', fallbackUrl: '/data/lists.json', label: 'Curated lists', validate: Array.isArray },
      { key: 'countries', fallbackUrl: '/data/countries.json', label: 'Country guides', validate: Array.isArray },
      { key: 'blogPosts', fallbackUrl: '/data/blog-posts.json', label: 'Stories', validate: Array.isArray },
      { key: 'artThemes', fallbackUrl: '/data/art-themes.json', label: 'Artwork themes', validate: (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v)) }
    ];

    function getDatasetUrl(key, fallbackUrl) {
      const preload = document.querySelector(`link[data-sensoory-dataset="${key}"]`);
      const href = preload ? preload.getAttribute('href') : '';
      return href || fallbackUrl;
    }

    async function fetchJsonDataset(def) {
      const url = getDatasetUrl(def.key, def.fallbackUrl);
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Could not load ${def.label} (HTTP ${res.status})`);
      }
      const data = await res.json();
      if (!def.validate(data)) {
        throw new Error(`Unexpected format for ${def.label}`);
      }
      return data;
    }

    async function loadSeedData() {
      const [experiences, lists, countries, blogPosts, artThemes] = await Promise.all(
        SEED_DATASET_DEFS.map(fetchJsonDataset)
      );
      SEED_EXPERIENCES = experiences;
      SEED_LISTS = lists;
      COUNTRY_PAGES = countries;
      SEED_BLOG_POSTS = blogPosts;
      ART_THEMES = artThemes;
      state.experiences = [...SEED_EXPERIENCES];
      state.lists = [...SEED_LISTS];
      state.blogPosts = [...SEED_BLOG_POSTS];
      seedDataLoaded = true;
    }

    let bootShellDismissed = false;
    function finishBootShell({ keepPrerender = false } = {}) {
      if (bootShellDismissed) return;
      bootShellDismissed = true;
      try {
        if (window.__sensooryBootFailsafe) {
          clearTimeout(window.__sensooryBootFailsafe);
          window.__sensooryBootFailsafe = null;
        }
      } catch (e) {}
      const root = document.documentElement;
      root.classList.remove('sensoory-js-booting');
      root.classList.add('sensoory-app-ready');
      if (keepPrerender) {
        const pre = document.getElementById('sensoory-seo-prerender');
        if (pre) pre.removeAttribute('aria-hidden');
      }
      const shell = document.getElementById('sensoory-boot-shell');
      if (shell) {
        const reduced = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
        if (reduced) {
          shell.remove();
        } else {
          shell.classList.add('sensoory-boot-fade-out');
          shell.setAttribute('aria-hidden', 'true');
          setTimeout(() => {
            if (shell.parentNode) shell.remove();
          }, 240);
        }
      }
    }

    function renderDataLoadError(err) {
      finishBootShell({ keepPrerender: true });
      const appEl = document.getElementById('app');
      if (!appEl) return;
      const existing = document.getElementById('sensoory-data-retry-banner');
      if (existing) existing.remove();

      const hasPrerenderedContent = Boolean(appEl.querySelector('main, article'));
      const card = document.createElement('div');
      card.id = 'sensoory-data-retry-banner';
      card.setAttribute('role', 'alert');
      card.className = hasPrerenderedContent
        ? 'max-w-2xl mx-auto mt-6 mb-2 px-4'
        : 'flex-1 flex items-center justify-center p-6';

      const detailText = err && err.message
        ? escapeHtml(err.message)
        : 'Part of the app data could not be loaded.';

      card.innerHTML = `
        <div class="w-full max-w-md mx-auto bg-white border border-[#EAE8E1] rounded-3xl p-6 sm:p-7 shadow-editorial text-center space-y-4">
          <div class="w-12 h-12 rounded-2xl bg-[#FDF7DF] border border-[#F6D978] mx-auto flex items-center justify-center text-xl" aria-hidden="true">☀️</div>
          <div class="space-y-1.5">
            <h2 class="font-display font-bold text-lg text-[#222222]">Sensoory is taking a moment to load</h2>
            <p class="text-sm text-[#666666] leading-relaxed">Some app data did not finish loading. Check your connection and try again.</p>
            <p class="text-xs text-[#858585]">${detailText}</p>
          </div>
          <div class="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button type="button" id="sensoory-retry-data-btn" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm transition">
              Try loading again
            </button>
            <button type="button" id="sensoory-reload-page-btn" class="px-4 py-2.5 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] text-[#222222] font-medium text-sm transition">
              Reload page
            </button>
          </div>
        </div>
      `;

      if (hasPrerenderedContent) {
        appEl.insertBefore(card, appEl.firstChild);
      } else {
        appEl.innerHTML = '';
        appEl.appendChild(card);
      }

      const retryBtn = document.getElementById('sensoory-retry-data-btn');
      if (retryBtn) {
        retryBtn.addEventListener('click', () => {
          retryBtn.disabled = true;
          retryBtn.textContent = 'Loading...';
          bootSensoory();
        });
      }
      const reloadBtn = document.getElementById('sensoory-reload-page-btn');
      if (reloadBtn) {
        reloadBtn.addEventListener('click', () => window.location.reload());
      }
    }

    // =========================================================================
    // 3. APPLICATION STATE & GUEST LOCAL STORE
    // =========================================================================
    function loadGuestStore() {
      try {
        const raw = localStorage.getItem('sensoory_guest_actions');
        const parsed = raw ? JSON.parse(raw) : {};
        return typeof parsed === 'object' && parsed ? parsed : {};
      } catch (e) {
        return {};
      }
    }

    function saveGuestStore(map) {
      try {
        localStorage.setItem('sensoory_guest_actions', JSON.stringify(map || {}));
      } catch (e) {}
    }

    const state = {
      user: null,
      userProfile: null,
      authReady: false,

      experiences: [],
      redirectAliases: {},
      ratings: [],
      reviews: [],
      diaryEntries: [],
      userExperiences: {}, // keyed by `${userId}_${experienceId}`
      guestActions: loadGuestStore(), // keyed by experienceId for guests prior to signup
      guestBarDismissed: false,
      comments: [],
      lists: [],
      blogPosts: [],
      usersMap: {},
      usernamesMap: {},
      notifications: [],
      reports: [],
      auditLogs: [],
      showdownVotes: [],
      activityEvents: [],

      moodCalendar: (() => {
        try {
          const pendingWipe = localStorage.getItem(PENDING_WIPE_KEY) === '1';
          const activeUid = localStorage.getItem(ACTIVE_UID_KEY) || '';
          const calOwner = localStorage.getItem(MOOD_CALENDAR_OWNER_KEY) || '';
          if (pendingWipe || (calOwner && calOwner !== '__guest__' && calOwner !== activeUid)) {
            localStorage.removeItem('sensoory_mood_calendar');
            localStorage.removeItem(MOOD_CALENDAR_OWNER_KEY);
            if (pendingWipe) {
              localStorage.removeItem('sensoory_guest_actions');
              localStorage.removeItem('sensoory_custom_exp_draft');
              localStorage.removeItem('sensoory_custom_rate');
              localStorage.removeItem(ACTIVE_UID_KEY);
            }
            return {};
          }
          return JSON.parse(localStorage.getItem('sensoory_mood_calendar') || '{}') || {};
        } catch (e) { return {}; }
      })(),
      calendarYear: new Date().getFullYear(),
      calendarMonth: new Date().getMonth(),
      moodCalendarUnsub: null,

      route: 'home',
      selectedExperienceId: null,
      selectedReviewId: null,
      selectedListId: null,
      selectedProfileId: null,
      selectedCountrySlug: null,
      selectedBlogSlug: null,
      discoverCountry: 'all',
      discoverSeason: 'all',
      discoverWho: 'all',
      discoverWhere: 'all',
      selectedShowdownId: SHOWDOWNS[0].id,
      pendingShareRef: null,
      previousView: null,
      pendingAuthAction: null,

      // Header search vs explicit archive search (never silently filters archive)
      globalSearch: '',
      searchFocused: false,
      archiveSearch: '',
      discoverCategory: 'All',
      discoverMood: 'all',
      discoverCost: 'all',
      discoverSetting: 'all',
      discoverSocial: 'all',
      discoverTag: '',
      discoverHideTried: false,
      discoverOnlyWant: false,
      discoverMinRating: 0,
      discoverSort: 'trending',
      discoverVisibleCount: 36,

      surpriseMood: 'all',
      surpriseExperienceId: 'exp-hand-in-rice',

      reviewSort: 'popular',
      activityTab: 'all',
      reportFilter: 'open',
      listsSort: 'popular',
      listsSearch: '',
      membersSort: 'popular',
      membersSearch: '',
      profileTab: 'activity',
      diaryYear: 'all',
      diaryRating: 'all',
      diaryCategory: 'all',
      diaryRepeat: 'all',

      // Device-local gallery images (stored inside IndexedDB on the user's own device)
      localMediaUrls: {},
      localMediaMeta: {},

      theme: (() => {
        try { return localStorage.getItem('sensoory_theme') === 'dark' ? 'dark' : 'light'; } catch (e) { return 'light'; }
      })()
    };

    // =========================================================================
    // 4. VISUAL POSTER ENGINE, STRUCTURED METADATA, SEARCH, DEDUP & REAL STATS
    // =========================================================================
    function renderSensooryLogo(sizeClass = 'w-9 h-9') {
      return `
        <svg class="${sizeClass} shrink-0" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="Sensoory emblem">
          <path d="M32 6C16.8 6 7.8 18.2 9.6 33.2C11.4 48.2 23.2 57.5 37.0 55.6C50.8 53.7 57.8 41.2 55.5 26.8C53.2 12.4 45.2 6 32 6Z" fill="#F6D978"/>
          <path d="M31.0 16.2C21.2 16.2 15.8 24.3 17.0 33.5C18.2 42.7 26.0 48.1 35.1 46.9C44.2 45.7 48.8 37.7 47.2 28.5C45.6 19.3 39.8 16.2 31.0 16.2Z" fill="#E6C04D" fill-opacity="0.62"/>
          <path class="sensoory-logo-cutout" d="M31.4 24.4C26.5 24.4 23.8 28.5 24.4 33.0C25.0 37.5 28.9 40.2 33.5 39.6C38.1 39.0 40.4 34.9 39.6 30.4C38.8 25.9 35.9 24.4 31.4 24.4Z" fill="#FAF9F5"/>
        </svg>
      `;
    }

    function escapeHtml(str) {
      if (str === null || str === undefined) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }

    function escapeJsAttr(str) {
      if (str === null || str === undefined) return '';
      return escapeHtml(
        String(str)
          .replace(/\\/g, '\\\\')
          .replace(/'/g, "\\'")
          .replace(/\r?\n/g, ' ')
      );
    }

    function slugify(text) {
      return String(text || '')
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    }

    function pluralize(count, singular, plural = null) {
      const n = Number(count) || 0;
      const p = plural || `${singular}s`;
      return `${n.toLocaleString()} ${n === 1 ? singular : p}`;
    }

    function hashString(str) {
      let h = 2166136261 >>> 0;
      const s = String(str || '');
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return h >>> 0;
    }

    function formatExactDate(ts) {
      if (!ts) return '';
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return '';
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    }

    function formatRelativeTime(ts) {
      if (!ts) return 'Recently';
      const now = Date.now();
      const diffSec = Math.floor((now - ts) / 1000);
      if (diffSec < 0) return formatExactDate(ts) || 'Just now';
      if (diffSec < 60) return 'Just now';
      if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
      if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
      const days = Math.floor(diffSec / 86400);
      if (days < 30) return `${days}d ago`;
      return formatExactDate(ts);
    }

    function renderStarsDisplay(rating, size = 15, uniqueSeed = '') {
      const val = Math.max(0, Math.min(5, Number(rating) || 0));
      let html = `<span class="inline-flex items-center gap-0.5" aria-label="${val > 0 ? `${val.toFixed(1)} out of 5 stars` : 'Not rated yet'}">`;
      const baseKey = hashString(`${uniqueSeed}-${val}-${size}`);
      for (let i = 1; i <= 5; i++) {
        const diff = val - (i - 1);
        const gradId = `hg-${baseKey}-${i}`;
        if (diff >= 0.75) {
          html += `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="#F6D978" stroke="#D1AE3A" stroke-width="1.5" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
        } else if (diff >= 0.25) {
          html += `<svg width="${size}" height="${size}" viewBox="0 0 24 24" stroke="#D1AE3A" stroke-width="1.5" aria-hidden="true">
            <defs><linearGradient id="${gradId}"><stop offset="50%" stop-color="#F6D978"/><stop offset="50%" stop-color="#EAE8E1"/></linearGradient></defs>
            <polygon fill="url(#${gradId})" points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
          </svg>`;
        } else {
          html += `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="#EAE8E1" stroke="#D5D2C7" stroke-width="1.2" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
        }
      }
      html += `</span>`;
      return html;
    }

    // =========================================================================
    // P0.7, DISTINCT, DETERMINISTIC POSTER ENGINE (every experience gets its own visual)
    // =========================================================================
    const CATEGORY_PALETTES = {
      'Sensory experiences': [
        ['#FDF5DA', '#EED382', '#9C7A22', '#2B2412'],
        ['#F6EDE1', '#DFC29D', '#7E5A32', '#2D2114'],
        ['#EAEFF5', '#BACBE0', '#4A6282', '#1B2636'],
        ['#F3E8EE', '#D8B3C6', '#7B4A66', '#2C1B24']
      ],
      'Food and drink': [
        ['#FDF0E4', '#F2B888', '#A64D24', '#331A0F'],
        ['#F9F2DF', '#E8CE7B', '#876818', '#2C230B'],
        ['#F6E8E4', '#DE9B8B', '#8F3C2C', '#2E1410'],
        ['#EDF2E6', '#BDD1A3', '#526B34', '#1F2A14']
      ],
      'Travel and exploration': [
        ['#E8F0F8', '#9CBCE0', '#2E5682', '#12243A'],
        ['#F5EBD9', '#DAB682', '#7E5825', '#2E200E'],
        ['#E6F2F0', '#96C9C0', '#2D6B62', '#132E2A'],
        ['#F7E6DC', '#E6A88A', '#8F462A', '#31170E']
      ],
      'Nature and outdoors': [
        ['#E6F2E2', '#9ECA90', '#3C6E31', '#182E14'],
        ['#E3F0F4', '#92C1D1', '#2B6275', '#122933'],
        ['#F4EFE1', '#D4C290', '#6E5B2A', '#29220F'],
        ['#E6EFEA', '#97C4AD', '#2F6B4E', '#132C20']
      ],
      'Physical activities': [
        ['#FCECE3', '#F0A47E', '#A8441F', '#33160A'],
        ['#E8F1FA', '#94BFE6', '#275987', '#10253B'],
        ['#F3F0E4', '#D6C685', '#75621E', '#2B240C'],
        ['#ECECF7', '#AEB0E0', '#45488A', '#1B1C38']
      ],
      'Social experiences': [
        ['#FDF1E2', '#F4C18A', '#9E581C', '#331D0A'],
        ['#FCEAF0', '#E8A9BE', '#8C3F5A', '#30151F'],
        ['#F5F0E1', '#DEC882', '#7E641C', '#2B2209'],
        ['#EAF2EE', '#9EC9B3', '#336B50', '#142C20']
      ],
      'Emotional experiences': [
        ['#EFEAF6', '#BEA9DB', '#583F80', '#201630'],
        ['#FCECE8', '#EBAC9E', '#8F4234', '#331813'],
        ['#E9EFF6', '#A2BCD9', '#38577A', '#152233'],
        ['#F9F0E2', '#E5C38A', '#855F24', '#2E210C']
      ],
      'Everyday life': [
        ['#F7F3E6', '#E0CE96', '#7A6526', '#2B230E'],
        ['#EFF2F0', '#BAC9BF', '#4E6657', '#1D2620'],
        ['#F5ECE6', '#D9B9A5', '#78533E', '#2B1E16'],
        ['#ECEFF5', '#B4C0D6', '#455470', '#1A202B']
      ],
      'Entertainment': [
        ['#1E2236', '#3B4570', '#F6D978', '#FAF9F5'],
        ['#2A1E2E', '#5D3C69', '#F2B888', '#FAF9F5'],
        ['#1D2B33', '#36586B', '#F6D978', '#FAF9F5'],
        ['#2E241E', '#6B4E3C', '#F6D978', '#FAF9F5']
      ],
      'Adventure': [
        ['#1D2E3B', '#335B75', '#F6D978', '#FAF9F5'],
        ['#243326', '#466B4B', '#F0C76E', '#FAF9F5'],
        ['#36231C', '#784634', '#F6D978', '#FAF9F5'],
        ['#1E2438', '#3F4F7D', '#F3B678', '#FAF9F5']
      ],
      'Personal milestones': [
        ['#FBF4DF', '#EBD07C', '#826314', '#2B2006'],
        ['#EDF3EE', '#A5CCA9', '#396B3F', '#162B19'],
        ['#F3EDF7', '#C3ABD9', '#5E427A', '#22182E'],
        ['#F9ECE6', '#E3B09A', '#8A4B33', '#301A12']
      ],
      'Learning and creativity': [
        ['#EFEFF8', '#B1B4DE', '#434785', '#191B36'],
        ['#FAF3E4', '#E5C682', '#82601D', '#2E220A'],
        ['#EAF4F2', '#99CCC2', '#2E6B60', '#132C27'],
        ['#F6ECEF', '#D9AABB', '#7D4156', '#2E171F']
      ],
      'Unusual experiences': [
        ['#1B1E2E', '#3A4366', '#EBC858', '#FAF9F5'],
        ['#231C2E', '#4F3C6E', '#A8E0D4', '#FAF9F5'],
        ['#1A2929', '#325959', '#F6D978', '#FAF9F5'],
        ['#2A1F24', '#634050', '#F6D978', '#FAF9F5']
      ]
    };

    const posterCache = new Map();

    function getPosterColors(exp) {
      const cat = (exp.categories && exp.categories[0]) || 'Everyday life';
      const palettes = CATEGORY_PALETTES[cat] || CATEGORY_PALETTES['Everyday life'];
      const h = hashString(`${exp.id}:${exp.title}`);
      return palettes[h % palettes.length];
    }

    function generateUniquePosterSvg(exp) {
      const key = `${exp.id}:${exp.title}:${(exp.categories || [])[0] || ''}`;
      if (posterCache.has(key)) return posterCache.get(key);

      const h1 = hashString(key);
      const h2 = hashString(`${exp.title}:${exp.description || ''}`);
      const [bg1, bg2, accent, ink] = getPosterColors(exp);
      const motif = h1 % 8;
      const cx = 80 + (h1 % 240);
      const cy = 48 + (h2 % 130);
      const r1 = 36 + (h1 % 48);
      const r2 = 20 + (h2 % 34);
      const angle = (h1 % 50) - 25;
      const gid = `pg-${h1.toString(36)}`;

      let artwork = '';
      if (motif === 0) {
        // Concentric sensory ripples
        artwork = `
          <circle cx="${cx}" cy="${cy}" r="${r1 + 48}" fill="none" stroke="${accent}" stroke-width="2" opacity="0.22"/>
          <circle cx="${cx}" cy="${cy}" r="${r1 + 24}" fill="none" stroke="${accent}" stroke-width="2.5" opacity="0.38"/>
          <circle cx="${cx}" cy="${cy}" r="${r1}" fill="${accent}" opacity="0.28"/>
          <circle cx="${cx}" cy="${cy}" r="${Math.max(12, Math.floor(r1 * 0.45))}" fill="${accent}" opacity="0.72"/>
          <path d="M0 ${175 + (h2 % 20)} Q 100 ${145 + (h1 % 25)} 200 ${170 + (h2 % 18)} T 400 ${160 + (h1 % 22)} V 240 H 0 Z" fill="${ink}" opacity="0.14"/>
        `;
      } else if (motif === 1) {
        // Layered horizon hills & sun/moon disc
        artwork = `
          <circle cx="${cx}" cy="${68 + (h2 % 40)}" r="${24 + (h1 % 24)}" fill="${accent}" opacity="0.82"/>
          <path d="M0 ${152 + (h1 % 18)} Q 110 ${108 + (h2 % 28)} 220 ${148 + (h1 % 18)} T 400 ${136 + (h2 % 20)} V 240 H 0 Z" fill="${bg2}" opacity="0.85"/>
          <path d="M0 ${182 + (h2 % 16)} Q 140 ${150 + (h1 % 20)} 270 ${185 + (h2 % 14)} T 400 ${174 + (h1 % 15)} V 240 H 0 Z" fill="${ink}" opacity="0.22"/>
        `;
      } else if (motif === 2) {
        // Editorial arched window + geometric light beam
        const wx = 125 + (h1 % 50);
        artwork = `
          <path d="M${wx} 240 V 96 A ${52 + (h2 % 16)} ${52 + (h2 % 16)} 0 0 1 ${wx + 104 + (h2 % 32)} 96 V 240 Z" fill="${bg2}" opacity="0.65"/>
          <path d="M${wx + 18} 240 V 104 A 34 34 0 0 1 ${wx + 86} 104 V 240 Z" fill="${accent}" opacity="0.32"/>
          <circle cx="${wx + 52}" cy="96" r="${14 + (h1 % 10)}" fill="${accent}" opacity="0.85"/>
          <line x1="0" y1="${195 - (h2 % 15)}" x2="400" y2="${195 - (h2 % 15)}" stroke="${ink}" stroke-width="2" opacity="0.16"/>
        `;
      } else if (motif === 3) {
        // Constellation / sparkle map
        const pts = [];
        for (let k = 0; k < 6; k++) {
          const px = 45 + ((h1 * (k + 3) + k * 67) % 310);
          const py = 35 + ((h2 * (k + 5) + k * 41) % 145);
          pts.push([px, py]);
        }
        const poly = pts.map((p) => p.join(',')).join(' ');
        const dots = pts.map((p, idx) => `<circle cx="${p[0]}" cy="${p[1]}" r="${idx % 2 === 0 ? 5.5 : 3.5}" fill="${accent}" opacity="${idx % 2 === 0 ? 0.9 : 0.65}"/>`).join('');
        artwork = `
          <polyline points="${poly}" fill="none" stroke="${accent}" stroke-width="1.8" stroke-dasharray="4 5" opacity="0.48"/>
          ${dots}
          <circle cx="${cx}" cy="${cy}" r="${r2 + 24}" fill="${bg2}" opacity="0.22"/>
        `;
      } else if (motif === 4) {
        // Flowing ribbon waves
        const y1 = 80 + (h1 % 35);
        const y2 = 128 + (h2 % 35);
        artwork = `
          <path d="M-20 ${y1} C 90 ${y1 - 45}, 180 ${y1 + 55}, 420 ${y1 - 15}" fill="none" stroke="${accent}" stroke-width="14" stroke-linecap="round" opacity="0.35"/>
          <path d="M-20 ${y2} C 110 ${y2 + 45}, 240 ${y2 - 50}, 420 ${y2 + 20}" fill="none" stroke="${accent}" stroke-width="6" stroke-linecap="round" opacity="0.72"/>
          <circle cx="${cx}" cy="${cy}" r="${r2}" fill="${ink}" opacity="0.16"/>
        `;
      } else if (motif === 5) {
        // Botanical / organic overlapping leaves
        artwork = `
          <g transform="rotate(${angle} 200 120)">
            <ellipse cx="155" cy="128" rx="68" ry="34" fill="${bg2}" opacity="0.75"/>
            <ellipse cx="245" cy="112" rx="62" ry="30" fill="${accent}" opacity="0.42"/>
            <ellipse cx="200" cy="140" rx="48" ry="24" fill="${ink}" opacity="0.16"/>
          </g>
          <circle cx="${cx}" cy="${56 + (h1 % 36)}" r="${14 + (h2 % 14)}" fill="${accent}" opacity="0.85"/>
        `;
      } else if (motif === 6) {
        // Bold modernist editorial blocks & half-disc
        artwork = `
          <rect x="${36 + (h1 % 40)}" y="34" width="${120 + (h2 % 50)}" height="172" rx="22" fill="${bg2}" opacity="0.62"/>
          <circle cx="${255 + (h1 % 55)}" cy="${120 + (h2 % 30) - 15}" r="${48 + (h1 % 18)}" fill="${accent}" opacity="0.58"/>
          <rect x="${180 + (h2 % 40)}" y="${148 + (h1 % 18)}" width="145" height="22" rx="11" fill="${ink}" opacity="0.22"/>
        `;
      } else {
        // Topographic acoustic bands
        artwork = `
          <ellipse cx="${cx}" cy="220" rx="210" ry="118" fill="none" stroke="${accent}" stroke-width="2" opacity="0.28"/>
          <ellipse cx="${cx}" cy="220" rx="158" ry="88" fill="none" stroke="${accent}" stroke-width="2.5" opacity="0.45"/>
          <ellipse cx="${cx}" cy="220" rx="108" ry="60" fill="${accent}" opacity="0.28"/>
          <circle cx="${400 - cx}" cy="${64 + (h1 % 32)}" r="${22 + (h2 % 14)}" fill="${accent}" opacity="0.82"/>
        `;
      }

      const initials = (exp.title || 'S')
        .split(/\s+/)
        .filter((w) => w.length > 2 && !['the', 'and', 'for', 'you', 'your', 'with', 'from', 'into', 'that'].includes(w.toLowerCase()))
        .slice(0, 2)
        .map((w) => w[0].toUpperCase())
        .join('') || 'SE';

      const svg = `<svg viewBox="0 0 400 240" class="w-full h-full object-cover" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="${bg1}"/>
            <stop offset="100%" stop-color="${bg2}"/>
          </linearGradient>
        </defs>
        <rect width="400" height="240" fill="url(#${gid})"/>
        ${artwork}
        <g transform="translate(22, 186)">
          <rect width="38" height="32" rx="10" fill="${ink}" opacity="0.16"/>
          <text x="19" y="21" text-anchor="middle" fill="${ink}" opacity="0.85" font-family="Plus Jakarta Sans, sans-serif" font-weight="800" font-size="13">${escapeHtml(initials)}</text>
        </g>
      </svg>`;

      posterCache.set(key, svg);
      return svg;
    }

    // =========================================================================
    // DEVICE-LOCAL MEDIA VAULT (IndexedDB, stores gallery photos on device only)
    // =========================================================================
    const MEDIA_DB_NAME = 'sensoory_device_media';
    const MEDIA_STORE_NAME = 'images';
    let mediaDbPromise = null;

    function openMediaDb() {
      if (mediaDbPromise) return mediaDbPromise;
      mediaDbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
          reject(new Error('Device storage (IndexedDB) is not available in this browser.'));
          return;
        }
        const req = indexedDB.open(MEDIA_DB_NAME, 1);
        req.onupgradeneeded = () => {
          const idb = req.result;
          if (!idb.objectStoreNames.contains(MEDIA_STORE_NAME)) {
            idb.createObjectStore(MEDIA_STORE_NAME, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('Could not open device storage.'));
      });
      return mediaDbPromise;
    }

    function formatBytes(bytes) {
      const b = Math.max(0, Number(bytes) || 0);
      if (b < 1024) return `${b} B`;
      if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB`;
      return `${(b / (1024 * 1024)).toFixed(2)} MB`;
    }

    async function compressImageFile(file, { maxW = 960, maxH = 640, square = false, quality = 0.78 } = {}) {
      if (!file || !file.type || !file.type.startsWith('image/')) {
        throw new Error('Please choose a valid image file (JPG, PNG, WebP, etc.).');
      }
      const dataUrlRaw = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Could not read the selected image file.'));
        reader.readAsDataURL(file);
      });

      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode this image. Try another photo.'));
        el.src = dataUrlRaw;
      });

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      let sx = 0, sy = 0, sw = img.width, sh = img.height;
      let dw = img.width, dh = img.height;

      if (square) {
        const side = Math.min(img.width, img.height);
        sx = Math.floor((img.width - side) / 2);
        sy = Math.floor((img.height - side) / 2);
        sw = side;
        sh = side;
        const target = Math.min(maxW, side);
        dw = target;
        dh = target;
      } else {
        const ratio = Math.min(1, maxW / img.width, maxH / img.height);
        dw = Math.max(1, Math.round(img.width * ratio));
        dh = Math.max(1, Math.round(img.height * ratio));
      }

      canvas.width = dw;
      canvas.height = dh;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);

      const blob = await new Promise((resolve) => {
        canvas.toBlob((b) => resolve(b), 'image/jpeg', quality);
      });
      if (!blob) {
        throw new Error('Could not compress image on this device.');
      }
      const previewUrl = canvas.toDataURL('image/jpeg', quality);
      return { blob, previewUrl, sizeBytes: blob.size, width: dw, height: dh };
    }

    async function saveLocalMediaRecord(key, compressed, kind = 'experience', label = '') {
      const record = {
        key,
        kind,
        label: label || key,
        blob: compressed.blob,
        sizeBytes: compressed.sizeBytes || compressed.blob.size,
        width: compressed.width || 0,
        height: compressed.height || 0,
        updatedAt: Date.now()
      };
      try {
        const idb = await openMediaDb();
        await new Promise((resolve, reject) => {
          const tx = idb.transaction(MEDIA_STORE_NAME, 'readwrite');
          tx.objectStore(MEDIA_STORE_NAME).put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error || new Error('Device storage write failed.'));
        });
      } catch (err) {
        // Fallback when IndexedDB is restricted (e.g. strict private browsing)
        throw new Error(err?.message || 'Could not save photo to device storage.');
      }

      if (state.localMediaUrls[key]) {
        try { URL.revokeObjectURL(state.localMediaUrls[key]); } catch (e) {}
      }
      const objUrl = URL.createObjectURL(record.blob);
      state.localMediaUrls[key] = objUrl;
      state.localMediaMeta[key] = {
        key: record.key,
        kind: record.kind,
        label: record.label,
        sizeBytes: record.sizeBytes,
        updatedAt: record.updatedAt
      };
      return record;
    }

    async function deleteLocalMediaRecord(key) {
      if (state.localMediaUrls[key]) {
        try { URL.revokeObjectURL(state.localMediaUrls[key]); } catch (e) {}
        delete state.localMediaUrls[key];
      }
      delete state.localMediaMeta[key];
      try {
        const idb = await openMediaDb();
        await new Promise((resolve, reject) => {
          const tx = idb.transaction(MEDIA_STORE_NAME, 'readwrite');
          tx.objectStore(MEDIA_STORE_NAME).delete(key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } catch (e) {}
    }

    async function clearAllLocalMediaRecords() {
      Object.values(state.localMediaUrls).forEach((url) => {
        try { URL.revokeObjectURL(url); } catch (e) {}
      });
      state.localMediaUrls = {};
      state.localMediaMeta = {};
      try {
        const idb = await openMediaDb();
        await new Promise((resolve, reject) => {
          const tx = idb.transaction(MEDIA_STORE_NAME, 'readwrite');
          tx.objectStore(MEDIA_STORE_NAME).clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } catch (e) {}
    }

    async function hydrateLocalMedia() {
      try {
        const idb = await openMediaDb();
        const records = await new Promise((resolve, reject) => {
          const tx = idb.transaction(MEDIA_STORE_NAME, 'readonly');
          const req = tx.objectStore(MEDIA_STORE_NAME).getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => reject(req.error);
        });
        let loaded = 0;
        records.forEach((rec) => {
          if (!rec || !rec.key || !rec.blob) return;
          if (state.localMediaUrls[rec.key]) {
            try { URL.revokeObjectURL(state.localMediaUrls[rec.key]); } catch (e) {}
          }
          state.localMediaUrls[rec.key] = URL.createObjectURL(rec.blob);
          state.localMediaMeta[rec.key] = {
            key: rec.key,
            kind: rec.kind || (rec.key.startsWith('avatar:') ? 'avatar' : 'experience'),
            label: rec.label || rec.key,
            sizeBytes: rec.sizeBytes || rec.blob.size || 0,
            updatedAt: rec.updatedAt || Date.now()
          };
          loaded++;
        });
        if (loaded > 0) render();
      } catch (e) {
        // Ignore if IndexedDB unavailable
      }
    }

    function getLocalMediaStats() {
      const items = Object.values(state.localMediaMeta).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      const totalBytes = items.reduce((acc, it) => acc + (Number(it.sizeBytes) || 0), 0);
      return { count: items.length, totalBytes, items };
    }

    function getLocalAvatarUrl(userId) {
      if (!userId) return '';
      return state.localMediaUrls[`avatar:${userId}`] || '';
    }

    function renderUserAvatar(userOrMeta, sizeClass = 'w-8 h-8', roundedClass = 'rounded-full', textClass = 'text-xs', extraClass = '') {
      const uid = userOrMeta?.id || userOrMeta?.userId || '';
      const rawLabel = userOrMeta?.avatar || userOrMeta?.userAvatar || userOrMeta?.username || 'U';
      const initials = String(rawLabel).slice(0, 2).toUpperCase();
      const localUrl = getLocalAvatarUrl(uid);
      const remoteUrl = (userOrMeta?.photoUrl && String(userOrMeta.photoUrl).trim().startsWith('http')) ? String(userOrMeta.photoUrl).trim() : '';
      const src = localUrl || remoteUrl;
      const alt = `${userOrMeta?.username || userOrMeta?.displayName || 'Member'} avatar`;

      if (src) {
        return `<span class="relative inline-flex ${sizeClass} ${roundedClass} overflow-hidden border border-[#F6D978] bg-[#FDF7DF] shrink-0 ${extraClass}">
          <img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" class="w-full h-full object-cover" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" />
          <span style="display:none;" class="w-full h-full items-center justify-center bg-[#F6D978] text-[#222222] font-display font-bold ${textClass}">${escapeHtml(initials)}</span>
        </span>`;
      }
      return `<span class="${sizeClass} ${roundedClass} bg-[#F6D978] text-[#222222] font-display font-bold ${textClass} flex items-center justify-center shrink-0 ${extraClass}">${escapeHtml(initials)}</span>`;
    }

    function getLocalExperienceImageUrl(expId) {
      if (!expId) return '';
      return state.localMediaUrls[`exp:${resolveCanonicalExpId(expId)}`] || '';
    }

    function isPublicExperience(exp) {
      return Boolean(
        exp &&
        exp.status !== 'merged' &&
        exp.status !== 'pending' &&
        exp.status !== 'removed' &&
        exp.status !== 'deleted'
      );
    }

    function renderExperienceCover(exp, heightClass = 'h-44') {
      const altText = `${exp.title}: ${(exp.categories || ['Experience'])[0]}`;
      const fallbackSvg = (exp.artKey && ART_THEMES[exp.artKey]) ? ART_THEMES[exp.artKey].svg : generateUniquePosterSvg(exp);
      const localUrl = getLocalExperienceImageUrl(exp.id);
      const activeSrc = localUrl || ((exp.imageUrl && exp.imageUrl.trim().startsWith('http')) ? exp.imageUrl.trim() : '');

      if (activeSrc) {
        return `
          <div class="relative ${heightClass} w-full overflow-hidden bg-[#F2EFE8]">
            <img src="${escapeHtml(activeSrc)}" alt="${escapeHtml(altText)}" loading="lazy" class="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-500" onerror="this.style.display='none'; this.nextElementSibling.style.display='block';" />
            <div style="display:none;" class="w-full h-full" role="img" aria-label="${escapeHtml(altText)}">${fallbackSvg}</div>
          </div>
        `;
      }
      return `
        <div class="relative ${heightClass} w-full overflow-hidden bg-[#FDF7DF]" role="img" aria-label="${escapeHtml(altText)}">
          <div class="w-full h-full group-hover:scale-[1.03] transition-transform duration-500">
            ${fallbackSvg}
          </div>
        </div>
      `;
    }

    // =========================================================================
    // P2.2, CONTROLLED TAG & STRUCTURED EXPERIENCE METADATA ENGINE
    // =========================================================================
    const metaCache = new Map();

    function getExperienceMeta(exp) {
      if (!exp) return { moods: [], senses: [], setting: 'Anywhere', duration: '15-60 min', cost: 'Free', social: 'Either', season: 'Anytime', tags: [] };
      const cacheKey = `${exp.id}:${(exp.tags || []).join(',')}`;
      if (metaCache.has(cacheKey)) return metaCache.get(cacheKey);

      const text = `${exp.title || ''} ${exp.description || ''} ${(exp.categories || []).join(' ')}`.toLowerCase();
      const cats = exp.categories || [];

      const moods = [];
      if (/\b(calm|quiet|still|silence|peace|cozy|rain|purr|hammock|nap|sheets|pillow|rice|tea|coffee|sunset|breeze|fog|library|book|mug|candle|morning|dawn|bath|shower|float)\b/.test(text)) moods.push('calm');
      if (/\b(childhood|nostalgia|old|vintage|grandparent|hometown|crayon|home video|tamil nadu|kolam|paper boat|school|remember|ten years|first time|summer|campfire|fireflies)\b/.test(text)) moods.push('nostalgia');
      if (/\b(laugh|joy|happy|celebrat|dance|concert|smile|dog|puppy|compliment|hug|gift|green light|saturday|cash|popping|peeling|bubble|ice cream|gelato|pizza|bread)\b/.test(text)) moods.push('joyful');
      if (/\b(weird|eerie|déjà vu|deja vu|jamais|paralysis|mirage|phantom|foil|chalkboard|lego|synesthesia|anechoic|abandoned|liminal|skywalk|sensory deprivation|lucid|nightmare|static)\b/.test(text) || cats.includes('Unusual experiences')) moods.push('weird');
      if (/\b(thrill|adrenaline|skydive|bungee|cliff|rapids|coaster|scuba|surf|paragliding|summit|volcano|motorcycle|helicopter|safari|snowboard|ski)\b/.test(text) || cats.includes('Adventure')) moods.push('thrilling');
      if (moods.length === 0) moods.push('joyful');

      const senses = [];
      if (/\b(hand|touch|barefoot|rice|velvet|sheets|pillow|warm|cold|ice|sand|grass|massage|water|hug|soap|mud|splinter|socks|jeans|clay|peel|pop)\b/.test(text)) senses.push('touch');
      if (/\b(eat|drink|taste|sip|bite|coffee|tea|chai|bread|pizza|sushi|gelato|mango|peach|chocolate|soup|taco|ramen|lemon|honey|spicy|salt|sweet|banana leaf|sundal|cider)\b/.test(text) || cats.includes('Food and drink')) senses.push('taste');
      if (/\b(smell|petrichor|aroma|scent|perfume|woodsmoke|jasmine|cut grass|old books|candle|coffee beans|bakery|fragrant)\b/.test(text)) senses.push('smell');
      if (/\b(hear|listen|sound|rain|thunder|vinyl|crackle|purr|music|song|concert|symphony|echo|birds|waves|crickets|crunch|whistle|bells|bass|podcast|audiobook)\b/.test(text)) senses.push('sound');
      if (/\b(watch|see|look|sunset|sunrise|stars|aurora|northern lights|rainbow|fireflies|eclipse|fog|blossom|clouds|moon|ocean|fireworks|cinema|movie|museum)\b/.test(text)) senses.push('sight');
      if (/\b(run|swim|dive|hike|climb|bike|stretch|yoga|skate|sprint|gym|pull-up|backflip|cramp|goosebumps|brain freeze|sneeze|cry|sleep)\b/.test(text) || cats.includes('Physical activities')) senses.push('body');
      if (senses.length === 0) senses.push('mind');

      let setting = 'Anywhere';
      if (/\b(bed|sheet|pillow|shower|kitchen|fridge|room|house|home|indoors|couch|bathtub|radiator|laundry|toast|drawer|door handle|window|porch|balcony|terrace)\b/.test(text)) setting = 'Home';
      else if (/\b(airport|flight|train|bus|country|border|hostel|hotel|city|subway|ferry|road trip|highway|passport|european|tokyo|italy|market|museum)\b/.test(text) || cats.includes('Travel and exploration')) setting = 'Travel';
      else if (/\b(grass|beach|sea|ocean|forest|mountain|camp|stars|river|lake|park|trail|waterfall|desert|snow|meadow|field|canyon|reef|sky|garden)\b/.test(text) || cats.includes('Nature and outdoors') || cats.includes('Adventure')) setting = 'Outdoors';

      let duration = '15-60 min';
      if (/\b(second|moment|sip|bite|peel|pop|plug|green light|sneeze|eye contact|compliment|wave|door|pillow|ice cube|crack|lego|toe|foil|splinter|5 am|alarm|cold water|3 am)\b/.test(text)) duration = 'Under 5 min';
      else if (/\b(overnight|sleeper|marathon|trek|trip|flight|holiday|week|years|100-hour|camping|all-nighter|weekend|move into)\b/.test(text)) duration = 'Hours / Multi-day';

      let cost = 'Free';
      if (/\b(flight|plane|helicopter|skydive|scuba|bungee|hotel|car|tattoo|concert|festival|ski|snowboard|symphony|paragliding|hot air balloon|safari|pc|apartment)\b/.test(text)) cost = 'Paid';
      else if (/\b(coffee|tea|chai|bakery|croissant|gelato|sushi|taco|ramen|movie|cinema|book|museum|pub|arcade|bus|train|ferry|candle|flowers|sundal|mango|pizza|soup|chocolate)\b/.test(text)) cost = 'Low-cost';

      let social = 'Either';
      if (/\b(alone|solo|solitude|by yourself|nobody|without speaking|in silence)\b/.test(text)) social = 'Solo';
      else if (/\b(friend|stranger|family|parents|couple|wedding|party|crowd|thousands|teammates|hostel|date|grandparent|baby|someone you love|together)\b/.test(text) || cats.includes('Social experiences')) social = 'With others';

      let season = 'Anytime';
      if (/\b(rain|monsoon|thunderstorm|downpour|puddle|umbrella)\b/.test(text)) season = 'Rainy / Monsoon';
      else if (/\b(snow|winter|frozen|radiator|ski|igloo|freezing|margazhi|cold day)\b/.test(text)) season = 'Winter';
      else if (/\b(summer|beach|watermelon|lemonade|fireflies|sweltering|sunburn|terrace|hot day)\b/.test(text)) season = 'Summer';
      else if (/\b(autumn|leaves|woodsmoke|cider|october|cherry blossom|spring)\b/.test(text)) season = 'Autumn / Spring';
      else if (/\b(night|midnight|3 am|2 am|stars|moon|dawn|sunrise|5 am|dusk|sunset)\b/.test(text)) season = 'Night / Dawn';

      const moodSituations = new Set(moods);
      if (duration === 'Under 5 min') moodSituations.add('5min');
      if (setting === 'Home') moodSituations.add('home');
      if (cost === 'Free') moodSituations.add('free');
      if (social === 'With others') moodSituations.add('friends');
      if (/\b(night|midnight|3 am|2 am|sleep|pillow|sheets|stars|insomnia|all-nighter|dream)\b/.test(text)) moodSituations.add('night');
      if (/\b(rain|monsoon|thunderstorm|storm|downpour|petrichor|umbrella)\b/.test(text)) moodSituations.add('rain');

      const extraTags = Array.isArray(exp.tags) ? exp.tags : [];
      const tags = Array.from(new Set([...moods, ...senses, setting.toLowerCase(), cost.toLowerCase(), ...extraTags])).slice(0, 8);

      const result = {
        moods,
        senses,
        setting,
        duration,
        cost,
        social,
        season,
        moodSituations: Array.from(moodSituations),
        tags
      };
      metaCache.set(cacheKey, result);
      return result;
    }

    // =========================================================================
    // P0.3, NATURAL LANGUAGE & FUZZY SEARCH ENGINE + PEOPLE SEARCH
    // =========================================================================
    const STOP_WORDS = new Set([
      'a', 'an', 'the', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'from', 'into',
      'up', 'down', 'out', 'over', 'under', 'your', 'my', 'our', 'their', 'his', 'her',
      'is', 'are', 'was', 'be', 'being', 'been', 'it', 'its', 'this', 'that', 'and', 'or',
      'you', 'when', 'while', 'after', 'before', 'about', 'off', 'just', 'really', 'very', 'putting'
    ]);

    const SEARCH_SYNONYMS = {
      uncooked: ['dry', 'raw', 'rice', 'grain', 'grains'],
      raw: ['uncooked', 'fresh', 'green'],
      rice: ['grain', 'grains', 'sack', 'bowl', 'uncooked', 'sticky'],
      rain: ['monsoon', 'storm', 'thunderstorm', 'downpour', 'petrichor', 'raindrop', 'wet', 'umbrella'],
      rainy: ['rain', 'monsoon', 'thunderstorm', 'petrichor', 'storm'],
      petrichor: ['rain', 'asphalt', 'earth', 'smell'],
      sleep: ['bed', 'pillow', 'sheets', 'nap', 'dream', 'night', 'insomnia'],
      sheets: ['bed', 'linen', 'cotton', 'washed', 'crisp'],
      pillow: ['cold', 'bed', 'sleep', 'cotton'],
      calm: ['quiet', 'peace', 'cozy', 'grounding', 'relax', 'therapeutic', 'still'],
      free: ['zero', 'no money', 'cheap', 'everyday'],
      water: ['sea', 'ocean', 'pool', 'swim', 'stream', 'drink', 'cold'],
      ocean: ['sea', 'beach', 'waves', 'saltwater', 'coast'],
      coffee: ['espresso', 'latte', 'beans', 'cafe', 'filter', 'morning', 'davara'],
      tea: ['chai', 'matcha', 'mug', 'monsoon'],
      sad: ['cry', 'heartbreak', 'lonely', 'dread', 'grief'],
      happy: ['joy', 'laugh', 'gratitude', 'bliss', 'smile', 'relief'],
      weird: ['unusual', 'strange', 'eerie', 'bizarre', 'liminal', 'deja'],
      friends: ['social', 'group', 'party', 'karaoke', 'games', 'bonfire'],
      solo: ['alone', 'solitude', 'quiet', 'single'],
      book: ['read', 'library', 'bookstore', 'novel', 'pages', 'chapter'],
      music: ['song', 'concert', 'vinyl', 'album', 'guitar', 'piano', 'symphony'],
      plane: ['flight', 'airport', 'takeoff', 'clouds', 'travel', 'window'],
      train: ['sleeper', 'bullet', 'subway', 'station', 'tracks']
    };

    function stemWord(word) {
      let w = String(word || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
      else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
      else if (w.length > 4 && w.endsWith('es')) w = w.slice(0, -2);
      else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
      return w;
    }

    function levenshtein(a, b) {
      if (a === b) return 0;
      if (!a.length) return b.length;
      if (!b.length) return a.length;
      if (Math.abs(a.length - b.length) > 3) return 4;
      const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
      for (let j = 1; j <= b.length; j++) dp[0][j] = j;
      for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
          const cost = a[i - 1] === b[j - 1] ? 0 : 1;
          dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
        }
      }
      return dp[a.length][b.length];
    }

    function tokenizeQuery(rawQuery) {
      const cleaned = String(rawQuery || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim();
      if (!cleaned) return [];
      const rawTokens = cleaned.split(/\s+/).filter(Boolean);
      const meaningful = rawTokens.filter((t) => t.length > 1 && !STOP_WORDS.has(t));
      return meaningful.length > 0 ? meaningful : rawTokens;
    }

    function scoreExperienceMatch(exp, rawQuery) {
      const q = String(rawQuery || '').trim().toLowerCase();
      if (!q) return 0;
      const meta = getExperienceMeta(exp);
      const titleLow = (exp.title || '').toLowerCase();
      const descLow = (exp.description || '').toLowerCase();
      const catLow = (exp.categories || []).join(' ').toLowerCase();
      const tagLow = meta.tags.join(' ').toLowerCase();
      const combined = `${titleLow} ${descLow} ${catLow} ${tagLow}`;

      let score = 0;
      if (titleLow === q) score += 120;
      else if (titleLow.includes(q)) score += 60;
      else if (descLow.includes(q)) score += 35;

      const tokens = tokenizeQuery(q);
      if (tokens.length === 0) return score;

      const combinedWords = combined.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
      const combinedStems = new Set(combinedWords.map(stemWord));
      let matchedTokens = 0;

      for (const tok of tokens) {
        const stem = stemWord(tok);
        const syns = SEARCH_SYNONYMS[tok] || SEARCH_SYNONYMS[stem] || [];
        let tokenHit = false;

        if (titleLow.includes(tok) || (stem.length >= 3 && titleLow.includes(stem))) {
          score += 18;
          tokenHit = true;
        } else if (tagLow.includes(tok) || catLow.includes(tok) || (stem.length >= 3 && (tagLow.includes(stem) || catLow.includes(stem)))) {
          score += 11;
          tokenHit = true;
        } else if (descLow.includes(tok) || combinedStems.has(stem)) {
          score += 9;
          tokenHit = true;
        } else {
          // Synonym hit
          for (const syn of syns) {
            if (combined.includes(syn)) {
              score += 6;
              tokenHit = true;
              break;
            }
          }
          // Fuzzy typo hit for tokens >= 4 chars
          if (!tokenHit && tok.length >= 4) {
            for (const cw of combinedWords) {
              if (cw.length >= 4 && levenshtein(tok, cw) <= (tok.length >= 7 ? 2 : 1)) {
                score += 5;
                tokenHit = true;
                break;
              }
            }
          }
        }
        if (tokenHit) matchedTokens++;
      }

      // Strong boost when ALL meaningful query tokens matched (e.g. "hand in uncooked rice")
      if (matchedTokens === tokens.length && tokens.length > 0) {
        score += 28;
      } else if (tokens.length >= 2 && matchedTokens === 0) {
        return 0;
      } else if (tokens.length >= 2 && matchedTokens / tokens.length < 0.5) {
        score = Math.floor(score * 0.4);
      }

      return score;
    }

    function searchExperiences(rawQuery, sourceList = null) {
      const pool = (sourceList || state.experiences).filter(isPublicExperience);
      const q = String(rawQuery || '').trim();
      if (!q) return pool;
      return pool
        .map((exp) => ({ exp, score: scoreExperienceMatch(exp, q) }))
        .filter((row) => row.score >= 6)
        .sort((a, b) => b.score - a.score || a.exp.title.localeCompare(b.exp.title))
        .map((row) => row.exp);
    }

    function findClosestFuzzyMatches(rawQuery, limit = 4) {
      const q = String(rawQuery || '').trim().toLowerCase();
      if (!q) return [];
      const tokens = tokenizeQuery(q);
      const pool = state.experiences.filter(isPublicExperience);
      return pool
        .map((exp) => {
          const titleWords = (exp.title || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
          let best = 0;
          for (const t of tokens) {
            for (const tw of titleWords) {
              if (tw.includes(t) || t.includes(tw)) best += 4;
              else if (t.length >= 3 && tw.length >= 3 && levenshtein(t, tw) <= 2) best += 3;
            }
          }
          return { exp, score: best + scoreExperienceMatch(exp, q) };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((x) => x.exp);
    }

    function getRealMembersList() {
      const seen = new Set();
      const members = [];
      for (const u of Object.values(state.usersMap)) {
        if (!u || !u.id || u.id.startsWith('member-') || u.id === 'sensoory-editorial') continue;
        const uname = (u.username || '').trim();
        if (!uname) continue;
        const low = uname.toLowerCase();
        if (seen.has(low)) continue;
        seen.add(low);
        members.push(u);
      }
      return members;
    }

    function searchPeople(rawQuery, limit = 6) {
      const q = String(rawQuery || '').trim().replace(/^@+/, '').toLowerCase();
      if (!q) return [];
      return getRealMembersList()
        .filter((u) => {
          const uname = (u.username || '').toLowerCase();
          const dname = (u.displayName || '').toLowerCase();
          return uname.includes(q) || dname.includes(q);
        })
        .sort((a, b) => {
          const aU = (a.username || '').toLowerCase();
          const bU = (b.username || '').toLowerCase();
          const aRank = aU === q ? 0 : aU.startsWith(q) ? 1 : 2;
          const bRank = bU === q ? 0 : bU.startsWith(q) ? 1 : 2;
          return aRank - bRank || aU.localeCompare(bU);
        })
        .slice(0, limit);
    }

    // =========================================================================
    // P0.4, CANONICAL DEDUPLICATION & LIST VALIDATION
    // =========================================================================
    const KNOWN_DUPLICATE_PATTERNS = [
      { test: /\bfresh(ly)?\s+(washed\s+)?(crisp\s+)?(bed\s+)?sheets\b/, canonicalId: 'exp-sinking-into-freshly-washed-crisp-bed-sheets' },
      { test: /\bpetrichor\b|\brain\s+on\s+hot\s+(asphalt|pavement)\b/, canonicalId: 'exp-smelling-rain-on-hot-asphalt-petrichor' },
      { test: /\b(cool|cold)\s+side\s+of\s+(the\s+)?pillow\b|\bpillow\s+to\s+the\s+cold\s+side\b/, canonicalId: 'exp-turning-over-your-pillow-to-the-cold-side' },
      { test: /\bgoosebumps\b.*\b(song|music)\b/, canonicalId: 'exp-feeling-goosebumps-during-a-live-song' },
      { test: /\bcancelling\s+plans\b/, canonicalId: 'exp-cancelling-plans-you-secretly-didn-t-want-to-attend' },
      { test: /\bice[- ]cold\s+water\s+at\s+3\s*am\b/, canonicalId: 'exp-drinking-ice-cold-water-at-3-am' }
    ];

    function normalizeTitleKey(title) {
      return String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    }

    function dedupeAndCanonicalizeExperiences(seedList, liveDocs) {
      const canonicalById = new Map();
      const canonicalByNormTitle = new Map();
      const aliases = {};

      // Seed canonicals first (these are our trusted canonical IDs)
      seedList.forEach((item) => {
        canonicalById.set(item.id, { ...item });
        canonicalByNormTitle.set(normalizeTitleKey(item.title), item.id);
      });

      liveDocs.forEach((docItem) => {
        if (!docItem || !docItem.id || !docItem.title) return;
        const normT = normalizeTitleKey(docItem.title);

        // If exact canonical ID exists, apply admin overrides & status (never re-introduce fake baseRatingCount!)
        if (canonicalById.has(docItem.id)) {
          const base = canonicalById.get(docItem.id);
          const mergedCats = (docItem.adminEdited && Array.isArray(docItem.categories) && docItem.categories.length > 0)
            ? docItem.categories
            : base.categories;
          const nextImg = (docItem.imageUrl !== undefined && (docItem.adminEdited || docItem.imageUrl))
            ? docItem.imageUrl
            : (base.imageUrl || '');
          const nextStatus = (docItem.status === 'merged' || docItem.status === 'removed' || docItem.status === 'deleted' || docItem.status === 'pending' || docItem.status === 'approved')
            ? docItem.status
            : base.status;
          canonicalById.set(docItem.id, {
            ...base,
            title: (docItem.adminEdited && docItem.title) ? docItem.title.trim() : base.title,
            description: (docItem.adminEdited && typeof docItem.description === 'string') ? docItem.description : base.description,
            categories: mergedCats,
            isEditorial: typeof docItem.isEditorial === 'boolean' ? docItem.isEditorial : base.isEditorial,
            status: nextStatus,
            mergedInto: docItem.mergedInto || base.mergedInto || null,
            removedAt: docItem.removedAt || null,
            removedBy: docItem.removedBy || null,
            removedReason: docItem.removedReason || '',
            imageUrl: nextImg,
            tags: Array.isArray(docItem.tags) ? docItem.tags : (base.tags || []),
            updatedAt: docItem.updatedAt || base.updatedAt || base.createdAt
          });
          if (docItem.status === 'merged' && docItem.mergedInto) {
            aliases[docItem.id] = docItem.mergedInto;
            if (docItem.slug) aliases[docItem.slug] = docItem.mergedInto;
          }
          return;
        }

        // Check if this live doc is a duplicate of a canonical entry by normalized title or known duplicate pattern
        let targetId = canonicalByNormTitle.get(normT) || null;
        if (!targetId) {
          for (const rule of KNOWN_DUPLICATE_PATTERNS) {
            if (rule.test.test(normT) && canonicalById.has(rule.canonicalId)) {
              targetId = rule.canonicalId;
              break;
            }
          }
        }

        if (targetId && targetId !== docItem.id) {
          aliases[docItem.id] = targetId;
          if (docItem.slug) aliases[docItem.slug] = targetId;
          return;
        }

        if (docItem.status === 'merged' && docItem.mergedInto) {
          aliases[docItem.id] = docItem.mergedInto;
          if (docItem.slug) aliases[docItem.slug] = docItem.mergedInto;
          return;
        }

        // Genuine unique community experience
        const cleaned = {
          id: docItem.id,
          title: docItem.title.trim(),
          slug: docItem.slug || slugify(docItem.title),
          description: docItem.description || '',
          categories: Array.isArray(docItem.categories) && docItem.categories.length > 0 ? docItem.categories : ['Everyday life'],
          artKey: '',
          imageUrl: docItem.imageUrl || '',
          tags: Array.isArray(docItem.tags) ? docItem.tags : [],
          isEditorial: Boolean(docItem.isEditorial),
          createdBy: docItem.createdBy || 'Community Member',
          createdByUid: docItem.createdByUid || '',
          status: docItem.status || 'approved',
          removedAt: docItem.removedAt || null,
          removedBy: docItem.removedBy || null,
          removedReason: docItem.removedReason || '',
          createdAt: docItem.createdAt || Date.now(),
          updatedAt: docItem.updatedAt || docItem.createdAt || Date.now()
        };
        canonicalById.set(cleaned.id, cleaned);
        canonicalByNormTitle.set(normT, cleaned.id);
      });

      state.redirectAliases = aliases;
      return Array.from(canonicalById.values());
    }

    function resolveCanonicalExpId(expId) {
      if (!expId) return expId;
      let cur = expId;
      const visited = new Set();
      while (state.redirectAliases[cur] && !visited.has(cur)) {
        visited.add(cur);
        cur = state.redirectAliases[cur];
      }
      return cur;
    }

    function isValidListTitle(title) {
      const t = String(title || '').trim();
      if (t.length < 3) return false;
      // Reject obvious keyboard mash / test gibberish like "xccbb", "fbd", "aaaa"
      if (/^(.)\1{2,}$/i.test(t)) return false;
      if (t.length <= 6 && !/[aeiouy\d\s]/i.test(t)) return false;
      return true;
    }

    function isValidPublicList(lst) {
      if (!lst || !lst.id) return false;
      if (lst.isEditorial) return true;
      const isMine = isSignedInMember() && lst.userId === state.user.uid;
      if (isMine) return true;
      if (lst.visibility !== 'public') return false;
      if (!isValidListTitle(lst.title)) return false;
      const validItems = (lst.experienceIds || []).map(resolveCanonicalExpId).filter((id) => state.experiences.some((e) => e.id === id && isPublicExperience(e)));
      if (validItems.length === 0) return false;
      return true;
    }

    // =========================================================================
    // P0.1, 100% REAL, MATHEMATICALLY RECONCILED STATS ENGINE
    // =========================================================================
    function getUserExpRecord(experienceId, uid = null) {
      const canonicalId = resolveCanonicalExpId(experienceId);
      if (!uid) {
        if (isSignedInMember()) {
          uid = state.user.uid;
        } else {
          return state.guestActions[canonicalId] || { tried: false, wantToTry: false, favourite: false, rating: null };
        }
      }
      const key = `${uid}_${canonicalId}`;
      const rec = state.userExperiences[key] || {};
      const ratingDoc = state.ratings.find((r) => r.userId === uid && resolveCanonicalExpId(r.experienceId) === canonicalId);
      const revDoc = state.reviews.find((r) => r.userId === uid && resolveCanonicalExpId(r.experienceId) === canonicalId);
      const diaryDoc = state.diaryEntries.find((d) => d.userId === uid && resolveCanonicalExpId(d.experienceId) === canonicalId);
      const rating = rec.rating || ratingDoc?.rating || revDoc?.rating || diaryDoc?.rating || null;
      return {
        tried: Boolean(rec.tried || rating || revDoc || diaryDoc),
        wantToTry: Boolean(rec.wantToTry),
        favourite: Boolean(rec.favourite),
        rating: rating ? Number(rating) : null
      };
    }

    function getUserRatingForExperience(experienceId) {
      return getUserExpRecord(experienceId).rating;
    }

    function getExperienceStats(exp) {
      const canonicalId = resolveCanonicalExpId(exp.id);
      const now = Date.now();
      const sevenDaysAgo = now - 7 * 86400000;

      // Deduplicate ratings per user across state.ratings, state.reviews, and state.diaryEntries
      const userRatingMap = new Map();
      let recentActivity = 0;

      state.ratings.forEach((r) => {
        if (resolveCanonicalExpId(r.experienceId) !== canonicalId) return;
        const val = Number(r.rating);
        if (val >= 0.5 && val <= 5.0) {
          userRatingMap.set(r.userId || r.id, val);
          if ((r.updatedAt || r.createdAt || 0) >= sevenDaysAgo) recentActivity += 2;
        }
      });

      const writtenReviews = state.reviews.filter((r) => {
        if (resolveCanonicalExpId(r.experienceId) !== canonicalId) return false;
        if (r.visibility === 'private' && (!isSignedInMember() || r.userId !== state.user.uid)) return false;
        return Boolean((r.content || '').trim());
      });

      writtenReviews.forEach((r) => {
        const val = Number(r.rating);
        if (val >= 0.5 && val <= 5.0) {
          userRatingMap.set(r.userId || r.id, val);
        }
        if ((r.createdAt || 0) >= sevenDaysAgo) recentActivity += 4;
      });

      // Include guest's own local rating so they see immediate feedback before signup
      if (!isSignedInMember() && state.guestActions[canonicalId]?.rating) {
        userRatingMap.set('__guest__', Number(state.guestActions[canonicalId].rating));
      }

      // Build distribution strictly from userRatingMap so distribution mathematically averages to `average`
      const dist = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      let sum = 0;
      userRatingMap.forEach((val) => {
        const snapped = Math.round(val * 2) / 2;
        const idx = Math.min(9, Math.max(0, Math.round(snapped * 2) - 1));
        dist[idx] += 1;
        sum += (idx + 1) * 0.5;
      });

      const totalRatings = userRatingMap.size;
      const average = totalRatings > 0 ? sum / totalRatings : 0;

      // Real Tried / Want to Try / Favourite counts
      const triedUsers = new Set(userRatingMap.keys());
      const wantUsers = new Set();
      const favUsers = new Set();

      Object.values(state.userExperiences).forEach((ue) => {
        if (resolveCanonicalExpId(ue.experienceId) !== canonicalId) return;
        if (ue.tried) triedUsers.add(ue.userId);
        if (ue.wantToTry) wantUsers.add(ue.userId);
        if (ue.favourite) favUsers.add(ue.userId);
        if ((ue.updatedAt || 0) >= sevenDaysAgo) recentActivity += 1;
      });

      state.diaryEntries.forEach((d) => {
        if (resolveCanonicalExpId(d.experienceId) !== canonicalId) return;
        if (d.visibility === 'private' && (!isSignedInMember() || d.userId !== state.user.uid)) return;
        triedUsers.add(d.userId);
        if ((d.createdAt || 0) >= sevenDaysAgo) recentActivity += 2;
      });

      if (!isSignedInMember() && state.guestActions[canonicalId]) {
        const ga = state.guestActions[canonicalId];
        if (ga.tried) triedUsers.add('__guest__');
        if (ga.wantToTry) wantUsers.add('__guest__');
        if (ga.favourite) favUsers.add('__guest__');
      }

      const listsContaining = state.lists.filter(
        (l) => isValidPublicList(l) && (l.experienceIds || []).some((id) => resolveCanonicalExpId(id) === canonicalId)
      );
      listsContaining.forEach((l) => {
        if (!l.isEditorial && (l.updatedAt || l.createdAt || 0) >= sevenDaysAgo) recentActivity += 2;
      });

      // Secondary scales averages (P2.3)
      let pSum = 0, pCnt = 0, iSum = 0, iCnt = 0, nSum = 0, nCnt = 0, againYes = 0, againTotal = 0;
      writtenReviews.forEach((r) => {
        const sc = r.scales || {};
        if (sc.pleasure >= 1 && sc.pleasure <= 5) { pSum += Number(sc.pleasure); pCnt++; }
        if (sc.intensity >= 1 && sc.intensity <= 5) { iSum += Number(sc.intensity); iCnt++; }
        if (sc.nostalgia >= 1 && sc.nostalgia <= 5) { nSum += Number(sc.nostalgia); nCnt++; }
        if (sc.wouldDoAgain === 'yes' || sc.wouldDoAgain === 'no' || sc.wouldDoAgain === 'maybe') {
          againTotal++;
          if (sc.wouldDoAgain === 'yes') againYes++;
        }
      });

      return {
        average,
        totalRatings,
        writtenReviewsCount: writtenReviews.length,
        triedCount: triedUsers.size,
        wantCount: wantUsers.size,
        favouriteCount: favUsers.size,
        listsCount: listsContaining.length,
        distribution: dist,
        recentActivity,
        scales: {
          count: Math.max(pCnt, iCnt, nCnt, againTotal),
          pleasure: pCnt > 0 ? pSum / pCnt : null,
          intensity: iCnt > 0 ? iSum / iCnt : null,
          nostalgia: nCnt > 0 ? nSum / nCnt : null,
          wouldDoAgainPct: againTotal > 0 ? Math.round((againYes / againTotal) * 100) : null
        }
      };
    }

    function getDailyExperience() {
      const approved = state.experiences.filter(isPublicExperience);
      if (approved.length === 0) return null;
      const todayKey = new Date().toISOString().slice(0, 10);
      const idx = hashString(`sensoory-daily-${todayKey}`) % approved.length;
      return approved[idx];
    }

    function updatePageMeta() {
      let title = 'Sensoory | Rate Human Feelings and Experiences';
      let desc = "Movies have Letterboxd. Feelings have Sensoory. Rate small human moments out of five, keep your memories and discover what to feel next.";

      if (state.route === 'experience-detail' && state.selectedExperienceId) {
        const exp = state.experiences.find((e) => e.id === resolveCanonicalExpId(state.selectedExperienceId));
        if (exp) {
          const st = getExperienceStats(exp);
          const ratingStr = st.totalRatings > 0 ? `, ${st.average.toFixed(1)}★ (${pluralize(st.totalRatings, 'rating')})` : '';
          title = `${exp.title}${ratingStr} on Sensoory`;
          desc = exp.description || desc;
        }
      } else if (state.route === 'review-detail' && state.selectedReviewId) {
        const rev = state.reviews.find((r) => r.id === state.selectedReviewId);
        const exp = rev ? state.experiences.find((e) => e.id === resolveCanonicalExpId(rev.experienceId)) : null;
        if (rev && exp) {
          title = `@${rev.username}'s ${Number(rev.rating).toFixed(1)}★ review of ${exp.title}: Sensoory`;
          desc = (rev.content || '').slice(0, 155);
        }
      } else if (state.route === 'list-detail' && state.selectedListId) {
        const lst = state.lists.find((l) => l.id === state.selectedListId);
        if (lst) {
          title = `${lst.title}: List on Sensoory`;
          desc = lst.description || desc;
        }
      } else if (state.route === 'profile') {
        const targetId = state.selectedProfileId || (isSignedInMember() ? state.user.uid : null);
        const prof = targetId ? (isSignedInMember() && targetId === state.user.uid ? state.userProfile : state.usersMap[targetId]) : null;
        if (prof?.username) {
          title = `@${prof.username}: Experience Journal on Sensoory`;
          desc = prof.bio || desc;
        } else {
          title = 'Your Experience Journal: Sensoory';
        }
      } else if (state.route === 'calendar') {
        title = 'Mood Calendar: Sensoory';
        desc = 'Your private daily feeling calendar on Sensoory.';
      } else if (state.route === 'blog') {
        title = 'Stories & Guides: Sensoory';
        desc = 'Calm, human stories about small pleasures, everyday feelings, nostalgia, and travel moments.';
      } else if (state.route === 'blog-detail' && state.selectedBlogSlug) {
        const bp = (state.blogPosts || SEED_BLOG_POSTS).find((p) => p.slug === state.selectedBlogSlug && (p.status === 'published' || isAdminUser()));
        if (bp) {
          title = `${bp.title}: Sensoory`;
          desc = bp.description || desc;
        }
      } else if (state.route === 'contact') {
        title = 'Help & Contact: Sensoory';
      } else if (state.route === 'discover') {
        title = 'Discover Feelings: Sensoory';
      } else if (state.route === 'experiences') {
        title = 'All Life Experiences: Sensoory';
      } else if (state.route === 'lists') {
        title = 'Community Experience Lists: Sensoory';
      } else if (state.route === 'showdowns') {
        title = 'Sensoory Showdowns: Head-to-Head Human Experiences';
      } else if (state.route === 'members') {
        title = 'Members: Sensoory Community';
      } else if (state.route === 'activity') {
        title = 'Activity & Notifications: Sensoory';
      } else if (state.route === 'guidelines') {
        title = 'Community Guidelines, Safety & Privacy: Sensoory';
      } else if (state.route === 'country-detail' && state.selectedCountrySlug) {
        const cp = COUNTRY_PAGES.find((c) => c.slug === state.selectedCountrySlug);
        if (cp) {
          title = `${cp.name} Experiences: Sensoory`;
          desc = cp.intro;
        }
      } else if (state.route === 'moderation') {
        title = 'Admin Moderation: Sensoory';
      }

      document.title = title;
      const metaDesc = document.getElementById('meta-description');
      if (metaDesc) metaDesc.setAttribute('content', desc);
      const canonicalUrl = `https://sensoory.com${buildPathForCurrentState()}`;
      const canonEl = document.getElementById('canonical-link');
      if (canonEl) canonEl.setAttribute('href', canonicalUrl);
      const ogTitle = document.getElementById('og-title');
      if (ogTitle) ogTitle.setAttribute('content', title);
      const ogDesc = document.getElementById('og-description');
      if (ogDesc) ogDesc.setAttribute('content', desc);
      const ogUrl = document.getElementById('og-url');
      if (ogUrl) ogUrl.setAttribute('content', canonicalUrl);
      const twTitle = document.getElementById('twitter-title');
      if (twTitle) twTitle.setAttribute('content', title);
      const twDesc = document.getElementById('twitter-description');
      if (twDesc) twDesc.setAttribute('content', desc);
    }

    function showToast(message, type = 'info') {
      const container = document.getElementById('toast-container');
      if (!container) return;
      const toast = document.createElement('div');
      const accent = type === 'error'
        ? 'border-red-300 bg-red-50 text-red-900'
        : 'border-[#EAE8E1] bg-[#222222] text-[#FAF9F5]';
      toast.className = `sensoory-toast-enter pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-xl border shadow-float text-sm font-medium transition-all duration-300 ${accent}`;
      toast.innerHTML = `
        <span class="w-2 h-2 rounded-full ${type === 'error' ? 'bg-red-500' : 'bg-[#F6D978]'}"></span>
        <span>${escapeHtml(message)}</span>
      `;
      container.appendChild(toast);
      setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translate3d(0, 6px, 0)';
        setTimeout(() => toast.remove(), 260);
      }, 3200);
    }

    // =========================================================================
    // 5. FIREBASE AUTHENTICATION, ADMIN CHECK & REAL-TIME LISTENERS
    // =========================================================================
    function isSignedInMember() {
      return Boolean(state.user && !state.user.isAnonymous);
    }

    function isAdminUser() {
      if (!isSignedInMember()) return false;
      const email = String(state.user?.email || state.userProfile?.email || '').trim().toLowerCase();
      return ADMIN_EMAILS.includes(email);
    }

    function normalizeUsername(raw) {
      return String(raw || '').trim().toLowerCase();
    }

    function validateUsernameFormat(raw) {
      const clean = String(raw || '').trim();
      if (clean.length < 3) return { valid: false, reason: 'Username must be at least 3 characters long.' };
      if (clean.length > 24) return { valid: false, reason: 'Username must be 24 characters or fewer.' };
      if (!/^[a-zA-Z0-9_.]+$/.test(clean)) return { valid: false, reason: 'Use only letters, numbers, underscores (_), or dots (.).' };
      return { valid: true, clean, lower: clean.toLowerCase() };
    }

    function isUsernameTakenLocally(rawUsername, ignoreUid = null) {
      const lower = normalizeUsername(rawUsername);
      if (!lower) return false;
      for (const member of Object.values(state.usersMap)) {
        if (ignoreUid && member.id === ignoreUid) continue;
        if (normalizeUsername(member.username) === lower) return true;
      }
      if (state.usernamesMap[lower] && (!ignoreUid || state.usernamesMap[lower].uid !== ignoreUid)) return true;
      return false;
    }

    async function isUsernameTaken(rawUsername, ignoreUid = null) {
      const lower = normalizeUsername(rawUsername);
      if (!lower) return false;
      if (isUsernameTakenLocally(lower, ignoreUid)) return true;
      if (!firebaseReady) return false;

      try {
        const handleSnap = await getDoc(pubDoc('usernames', lower));
        if (handleSnap.exists()) {
          const data = handleSnap.data() || {};
          if (!ignoreUid || data.uid !== ignoreUid) return true;
        }
      } catch (e) {}

      try {
        const usersSnap = await getDocs(pubCol('users'));
        for (const d of usersSnap.docs) {
          if (d.id.startsWith('member-')) continue;
          if (ignoreUid && d.id === ignoreUid) continue;
          const uData = d.data() || {};
          if (normalizeUsername(uData.username) === lower) {
            state.usersMap[d.id] = { id: d.id, ...uData };
            return true;
          }
        }
      } catch (e) {}

      return false;
    }

    async function ensureUserProfileDoc(firebaseUser, customUsername = null) {
      if (!firebaseReady || !firebaseUser || firebaseUser.isAnonymous) return;
      const ref = pubDoc('users', firebaseUser.uid);
      const snap = await getDoc(ref);

      if (!snap.exists()) {
        let baseName =
          (customUsername && customUsername.trim()) ||
          firebaseUser.displayName ||
          (firebaseUser.email ? firebaseUser.email.split('@')[0].replace(/[^a-zA-Z0-9_.]/g, '_') : `explorer_${firebaseUser.uid.slice(0, 5)}`);
        if (baseName.length < 3) baseName = `${baseName}_${firebaseUser.uid.slice(0, 4)}`;

        let finalName = baseName;
        if (await isUsernameTaken(finalName, firebaseUser.uid)) {
          finalName = `${baseName.slice(0, 18)}_${firebaseUser.uid.slice(0, 4)}`;
        }
        const lowerName = normalizeUsername(finalName);

        const profileData = {
          id: firebaseUser.uid,
          username: finalName,
          usernameLower: lowerName,
          displayName: finalName,
          email: firebaseUser.email || '',
          avatar: finalName.slice(0, 2).toUpperCase(),
          bio: '',
          location: '',
          favouriteFour: [],
          favouriteCategories: [],
          privacy: { diaryPublic: true, listsPublic: true },
          joinDate: new Date().toISOString().slice(0, 10),
          agreedToTerms: true,
          marketingConsent: true,
          termsAgreedAt: Date.now(),
          following: [],
          notificationPrefs: { likes: true, comments: true, follows: true }
        };
        await setDoc(ref, profileData);
        try {
          await setDoc(pubDoc('usernames', lowerName), {
            uid: firebaseUser.uid,
            username: finalName,
            usernameLower: lowerName,
            email: firebaseUser.email || '',
            createdAt: Date.now()
          });
        } catch (e) {}
        state.userProfile = profileData;
        state.usersMap[firebaseUser.uid] = profileData;
      } else {
        const existingData = { id: snap.id, ...snap.data() };
        const userEmail = existingData.email || firebaseUser.email || '';
        const cleanedFollowing = (existingData.following || []).filter((fid) => !String(fid).startsWith('member-'));
        existingData.following = cleanedFollowing;
        existingData.favouriteFour = Array.isArray(existingData.favouriteFour) ? existingData.favouriteFour.map(resolveCanonicalExpId) : [];
        if (!existingData.email && firebaseUser.email) {
          existingData.email = firebaseUser.email;
          try { await updateDoc(ref, { email: firebaseUser.email }); } catch (e) {}
        }
        state.userProfile = existingData;
        state.usersMap[firebaseUser.uid] = existingData;
        if (existingData.username) {
          try {
            const lowerExisting = normalizeUsername(existingData.username);
            const handleRef = pubDoc('usernames', lowerExisting);
            const handleSnap = await getDoc(handleRef);
            if (!handleSnap.exists()) {
              await setDoc(handleRef, {
                uid: firebaseUser.uid,
                username: existingData.username,
                usernameLower: lowerExisting,
                email: userEmail,
                createdAt: Date.now()
              });
            } else if (!handleSnap.data()?.email && userEmail) {
              await updateDoc(handleRef, { email: userEmail });
            }
          } catch (e) {}
        }
      }
    }

    async function migrateGuestActionsToAccount() {
      if (!isSignedInMember()) return 0;
      const entries = Object.entries(state.guestActions || {});
      if (entries.length === 0) return 0;
      let migrated = 0;

      for (const [expId, ga] of entries) {
        const canonicalId = resolveCanonicalExpId(expId);
        if (ga.rating) {
          const docId = `${state.user.uid}_${canonicalId}`;
          const payload = { id: docId, userId: state.user.uid, experienceId: canonicalId, rating: Number(ga.rating), updatedAt: Date.now() };
          state.ratings = [...state.ratings.filter((r) => r.id !== docId), payload];
          if (firebaseReady) { try { await setDoc(pubDoc('ratings', docId), payload); } catch (e) {} }
        }
        if (ga.tried || ga.wantToTry || ga.favourite || ga.rating) {
          const docId = `${state.user.uid}_${canonicalId}`;
          const payload = {
            id: docId,
            userId: state.user.uid,
            experienceId: canonicalId,
            tried: Boolean(ga.tried || ga.rating),
            wantToTry: Boolean(ga.wantToTry),
            favourite: Boolean(ga.favourite),
            rating: ga.rating ? Number(ga.rating) : null,
            updatedAt: Date.now()
          };
          state.userExperiences[docId] = payload;
          if (firebaseReady) { try { await setDoc(pubDoc('userExperiences', docId), payload); } catch (e) {} }
          migrated++;
        }
      }
      state.guestActions = {};
      saveGuestStore({});
      return migrated;
    }

    async function resolveEmailForLogin(rawIdentifier) {
      const trimmed = String(rawIdentifier || '').trim();
      if (!trimmed) return { email: null, isEmail: false, handle: '' };
      if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmed)) {
        return { email: trimmed, isEmail: true, handle: '' };
      }
      const handle = trimmed.replace(/^@+/, '').toLowerCase();
      if (!handle) return { email: null, isEmail: false, handle: '' };

      if (firebaseReady) {
        try {
          const handleSnap = await getDoc(pubDoc('usernames', handle));
          if (handleSnap.exists()) {
            const data = handleSnap.data() || {};
            if (data.email) return { email: data.email, isEmail: false, handle };
            if (data.uid) {
              const userSnap = await getDoc(pubDoc('users', data.uid));
              if (userSnap.exists() && userSnap.data()?.email) {
                return { email: userSnap.data().email, isEmail: false, handle };
              }
            }
          }
        } catch (e) {}
      }

      if (state.usernamesMap[handle]?.email) {
        return { email: state.usernamesMap[handle].email, isEmail: false, handle };
      }
      for (const member of Object.values(state.usersMap)) {
        const mLower = normalizeUsername(member.usernameLower || member.username);
        if (mLower === handle && member.email) {
          return { email: member.email, isEmail: false, handle };
        }
      }
      if (firebaseReady) {
        try {
          const usersSnap = await getDocs(pubCol('users'));
          for (const d of usersSnap.docs) {
            if (d.id.startsWith('member-')) continue;
            const uData = d.data() || {};
            const uLower = normalizeUsername(uData.usernameLower || uData.username);
            if (uLower === handle && uData.email) {
              state.usersMap[d.id] = { id: d.id, ...uData };
              return { email: uData.email, isEmail: false, handle };
            }
          }
        } catch (e) {}
      }
      return { email: null, isEmail: false, handle };
    }

    let unsubscribers = [];
    let adminUnsubscribers = [];

    function detachAdminListeners() {
      adminUnsubscribers.forEach((u) => { try { u(); } catch (e) {} });
      adminUnsubscribers = [];
      state.reports = [];
      state.auditLogs = [];
    }

    function ensureAdminListeners() {
      if (!firebaseReady || !isAdminUser()) {
        if (adminUnsubscribers.length > 0) detachAdminListeners();
        return;
      }
      if (adminUnsubscribers.length > 0) return;
      const errHandler = (label) => (err) => console.warn(`Admin Listener (${label}):`, err.message);
      adminUnsubscribers.push(
        onSnapshot(
          pubCol('reports'),
          (snap) => {
            state.reports = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            render();
          },
          errHandler('reports')
        )
      );
      adminUnsubscribers.push(
        onSnapshot(
          pubCol('auditLogs'),
          (snap) => {
            state.auditLogs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            render();
          },
          errHandler('auditLogs')
        )
      );
    }

    function attachFirestoreListeners() {
      if (!firebaseReady) return;
      unsubscribers.forEach((u) => u());
      unsubscribers = [];

      const errHandler = (label) => (err) => console.warn(`Listener (${label}):`, err.message);

      unsubscribers.push(
        onSnapshot(
          pubCol('experiences'),
          (snap) => {
            const live = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            state.experiences = dedupeAndCanonicalizeExperiences(SEED_EXPERIENCES, live);
            if (state.pendingShareRef) {
              const target = decodeURIComponent(state.pendingShareRef).toLowerCase();
              const aliasTarget = resolveCanonicalExpId(state.pendingShareRef);
              const found = state.experiences.find(
                (e) =>
                  e.id === aliasTarget ||
                  (e.slug || '').toLowerCase() === target ||
                  (e.id || '').toLowerCase() === target
              );
              if (found) {
                state.route = 'experience-detail';
                state.selectedExperienceId = found.id;
                state.pendingShareRef = null;
                syncLocationHash();
              }
            }
            render();
          },
          errHandler('experiences')
        )
      );

      unsubscribers.push(
        onSnapshot(
          pubCol('ratings'),
          (snap) => {
            state.ratings = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            render();
          },
          errHandler('ratings')
        )
      );

      unsubscribers.push(
        onSnapshot(
          pubCol('reviews'),
          (snap) => {
            // Exclude legacy fake seeded reviews (rev-seed-*); preserve 100% of real user reviews
            state.reviews = snap.docs
              .map((d) => ({ id: d.id, ...d.data() }))
              .filter((r) => !String(r.id).startsWith('rev-seed-') && !String(r.userId || '').startsWith('member-'));
            render();
          },
          errHandler('reviews')
        )
      );

      unsubscribers.push(
        onSnapshot(
          pubCol('diaryEntries'),
          (snap) => {
            state.diaryEntries = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            render();
          },
          errHandler('diaryEntries')
        )
      );

      unsubscribers.push(
        onSnapshot(
          pubCol('userExperiences'),
          (snap) => {
            const map = {};
            snap.docs.forEach((d) => {
              map[d.id] = { id: d.id, ...d.data() };
            });
            state.userExperiences = map;
            render();
          },
          errHandler('userExperiences')
        )
      );

      unsubscribers.push(
        onSnapshot(
          pubCol('comments'),
          (snap) => {
            state.comments = snap.docs
              .map((d) => ({ id: d.id, ...d.data() }))
              .filter((c) => !String(c.id).startsWith('com-seed-') && !String(c.userId || '').startsWith('member-'));
            render();
          },
          errHandler('comments')
        )
      );

      unsubscribers.push(
        onSnapshot(
          pubCol('lists'),
          (snap) => {
            const live = snap.docs
              .map((d) => ({ id: d.id, ...d.data() }))
              .filter((l) => !String(l.userId || '').startsWith('member-'));
            const merged = new Map();
            SEED_LISTS.forEach((l) => merged.set(l.id, { ...l }));
            live.forEach((l) => {
              // If an editorial list received real likes in Firestore, preserve editorial metadata & clean likes
              if (merged.has(l.id)) {
                const ed = merged.get(l.id);
                const realLikes = (l.likes || []).filter((uid) => !String(uid).startsWith('member-'));
                if (l.status === 'removed' || l.status === 'deleted') {
                  merged.delete(l.id);
                } else {
                  merged.set(l.id, {
                    ...ed,
                    title: (l.adminEdited && l.title) ? l.title : ed.title,
                    description: (l.adminEdited && typeof l.description === 'string') ? l.description : ed.description,
                    isEditorial: typeof l.isEditorial === 'boolean' ? l.isEditorial : ed.isEditorial,
                    visibility: (l.adminEdited && l.visibility) ? l.visibility : ed.visibility,
                    experienceIds: (l.adminEdited && Array.isArray(l.experienceIds)) ? l.experienceIds : ed.experienceIds,
                    likes: realLikes
                  });
                }
              } else if (l.status !== 'removed' && l.status !== 'deleted') {
                merged.set(l.id, {
                  ...l,
                  likes: (l.likes || []).filter((uid) => !String(uid).startsWith('member-'))
                });
              }
            });
            state.lists = Array.from(merged.values());
            render();
          },
          errHandler('lists')
        )
      );

      unsubscribers.push(
        onSnapshot(
          pubCol('users'),
          (snap) => {
            const map = {};
            snap.docs.forEach((d) => {
              if (d.id.startsWith('member-')) return; // Ignore legacy fake seed users
              const u = { id: d.id, ...d.data() };
              u.following = (u.following || []).filter((fid) => !String(fid).startsWith('member-'));
              map[d.id] = u;
            });
            state.usersMap = map;
            if (state.user && !state.user.isAnonymous && map[state.user.uid]) {
              state.userProfile = map[state.user.uid];
            }
            render();
          },
          errHandler('users')
        )
      );

      unsubscribers.push(
        onSnapshot(
          pubCol('usernames'),
          (snap) => {
            const uMap = {};
            snap.docs.forEach((d) => {
              uMap[d.id] = d.data() || {};
            });
            state.usernamesMap = uMap;
            render();
          },
          errHandler('usernames')
        )
      );

      unsubscribers.push(
        onSnapshot(
          pubCol('showdownVotes'),
          (snap) => {
            state.showdownVotes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            render();
          },
          errHandler('showdownVotes')
        )
      );

      unsubscribers.push(
        onSnapshot(
          pubCol('activityEvents'),
          (snap) => {
            state.activityEvents = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            render();
          },
          errHandler('activityEvents')
        )
      );

      unsubscribers.push(
        onSnapshot(
          pubCol('notifications'),
          (snap) => {
            state.notifications = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            render();
          },
          errHandler('notifications')
        )
      );

    }

    let onlineReconnectBound = false;

    function detachAllFirestoreListeners() {
      unsubscribers.forEach((u) => { try { u(); } catch (e) {} });
      unsubscribers = [];
      detachAdminListeners();
      if (typeof state.moodCalendarUnsub === 'function') {
        try { state.moodCalendarUnsub(); } catch (e) {}
        state.moodCalendarUnsub = null;
      }
    }

    function clearPersonalClientState(options = {}) {
      const { preserveGuestActions = false } = options;
      state.userProfile = null;
      state.selectedProfileId = null;
      state.pendingAuthAction = null;
      state.moodCalendar = {};
      state.diaryEntries = [];
      state.reviews = [];
      state.ratings = [];
      state.userExperiences = {};
      state.notifications = [];
      state.reports = [];
      state.auditLogs = [];
      state.comments = [];
      state.showdownVotes = [];
      state.activityEvents = [];
      state.usersMap = {};
      state.usernamesMap = {};
      state.experiences = dedupeAndCanonicalizeExperiences(SEED_EXPERIENCES, []);
      state.lists = SEED_LISTS.map((l) => ({ ...l }));

      try {
        localStorage.removeItem('sensoory_mood_calendar');
        localStorage.removeItem(MOOD_CALENDAR_OWNER_KEY);
        localStorage.removeItem('sensoory_custom_exp_draft');
        localStorage.removeItem('sensoory_custom_rate');
        localStorage.removeItem(ACTIVE_UID_KEY);
      } catch (e) {}

      if (!preserveGuestActions) {
        state.guestActions = {};
        try { localStorage.removeItem('sensoory_guest_actions'); } catch (e) {}
      }
    }

    async function flushPendingWritesBriefly(maxWaitMs = 1500) {
      if (!firebaseReady || !db || typeof waitForPendingWrites !== 'function') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      try {
        await Promise.race([
          waitForPendingWrites(db),
          new Promise((resolve) => setTimeout(resolve, maxWaitMs))
        ]);
      } catch (e) {}
    }

    async function resetFirestoreOnSessionBoundary(options = {}) {
      const { flushOnlinePending = false, signOutAuthFirst = false, signInGuestAfter = false } = options;
      authTransitionLock = true;
      try {
        if (flushOnlinePending) {
          await flushPendingWritesBriefly(1500);
        }

        // Crash-safe marker: if device shuts down mid-wipe, next boot finishes scrubbing before reading cache
        try { localStorage.setItem(PENDING_WIPE_KEY, '1'); } catch (e) {}

        if (typeof authStateUnsub === 'function') {
          try { authStateUnsub(); } catch (e) {}
          authStateUnsub = null;
        }
        detachAllFirestoreListeners();

        const hadPersistentCache = firebasePersistenceEnabled;
        let wipeSucceeded = true;

        if (db) {
          try {
            if (typeof terminate === 'function') {
              await terminate(db);
            }
            if (hadPersistentCache && typeof clearIndexedDbPersistence === 'function') {
              await clearIndexedDbPersistence(db);
              firestoreWipeCount += 1;
            }
          } catch (wipeErr) {
            wipeSucceeded = false;
            firebaseForceMemoryFallback = true;
            console.warn('Firestore cache clear failed; falling back to memory-only cache:', wipeErr && wipeErr.message ? wipeErr.message : wipeErr);
          }
        }

        if (signOutAuthFirst && auth && typeof signOut === 'function') {
          try { await signOut(auth); } catch (e) {}
        }

        clearPersonalClientState();
        lastSignedInUid = null;
        state.user = null;

        if (wipeSucceeded) {
          try { localStorage.removeItem(PENDING_WIPE_KEY); } catch (e) {}
        }

        // Recreate a clean Firebase app + fresh Firestore instance so the session stays operational
        if (firebaseReady && app) {
          if (typeof deleteApp === 'function') {
            try { await deleteApp(app); } catch (e) {}
          }
          app = initializeApp(firebaseConfig);
          auth = getAuth(app);
          db = createFirestoreDbForApp(app, { forceMemory: !wipeSucceeded });
          try {
            await setPersistence(auth, browserLocalPersistence);
          } catch (e) {}
          bindAuthStateListener();
          attachFirestoreListeners();
          if (signInGuestAfter && (!auth.currentUser)) {
            try { await signInAnonymously(auth); } catch (e) {}
          }
        }
      } finally {
        authTransitionLock = false;
      }
    }

    function bindAuthStateListener(onFirstAuth = null) {
      if (!firebaseReady || !auth || typeof onAuthStateChanged !== 'function') return;
      if (typeof authStateUnsub === 'function') {
        try { authStateUnsub(); } catch (e) {}
        authStateUnsub = null;
      }
      let firstFired = false;
      authStateUnsub = onAuthStateChanged(auth, async (user) => {
        if (authTransitionLock) return;
        const nextUid = (user && !user.isAnonymous) ? user.uid : null;
        let storedUid = null;
        try { storedUid = localStorage.getItem(ACTIVE_UID_KEY) || null; } catch (e) {}

        // Detect transition out of a signed-in account OR switch to a different account
        const prevUid = lastSignedInUid || storedUid;
        if (prevUid && prevUid !== nextUid) {
          clearPersonalClientState({ preserveGuestActions: !prevUid });
          if (firebasePersistenceEnabled && db) {
            await resetFirestoreOnSessionBoundary({
              flushOnlinePending: false,
              signOutAuthFirst: false,
              signInGuestAfter: false
            });
          }
        }

        state.user = user;
        state.authReady = true;
        if (!firstFired) {
          firstFired = true;
          if (typeof onFirstAuth === 'function') onFirstAuth(user);
        }

        if (user && !user.isAnonymous) {
          lastSignedInUid = user.uid;
          try { localStorage.setItem(ACTIVE_UID_KEY, user.uid); } catch (e) {}
          await ensureUserProfileDoc(user);
          ensureAdminListeners();
          await syncMoodCalendarOnAuth(user);
          await restorePendingCustomDraftOnAuth(user);
        } else {
          lastSignedInUid = null;
          state.userProfile = null;
          detachAdminListeners();
          if (typeof state.moodCalendarUnsub === 'function') {
            try { state.moodCalendarUnsub(); } catch (e) {}
            state.moodCalendarUnsub = null;
          }
          try { localStorage.removeItem(ACTIVE_UID_KEY); } catch (e) {}
        }
        render();
      });
    }

    async function initFirebaseLifecycle() {
      applyRouteFromLocation(false);
      hydrateLocalMedia();
      render();
      await connectFirebaseSession();
    }

    async function connectFirebaseSession() {
      if (firebaseLifecycleConnected) return;
      const loaded = await loadFirebaseSdk();
      if (!loaded || !firebaseReady) {
        state.authReady = true;
        if (!onlineReconnectBound && typeof window !== 'undefined') {
          onlineReconnectBound = true;
          window.addEventListener('online', () => {
            if (!firebaseLifecycleConnected) {
              connectFirebaseSession();
            }
          });
        }
        return;
      }
      firebaseLifecycleConnected = true;

      try {
        await setPersistence(auth, browserLocalPersistence);
      } catch (persistErr) {
        console.warn('Auth persistence notice:', persistErr.message);
      }

      attachFirestoreListeners();

      let resolveInitialAuth;
      const firstAuthResolved = new Promise((resolve) => {
        resolveInitialAuth = resolve;
      });
      bindAuthStateListener((u) => resolveInitialAuth(u));

      try {
        if (typeof auth.authStateReady === 'function') {
          await auth.authStateReady();
        } else {
          await Promise.race([firstAuthResolved, new Promise((r) => setTimeout(r, 1500))]);
        }
      } catch (e) {}

      try {
        if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) {
          await signInWithCustomToken(auth, __initial_auth_token);
        } else if (!auth.currentUser) {
          await signInAnonymously(auth);
        }
      } catch (err) {
        console.warn('Guest session note:', err.message);
      }
    }

    // =========================================================================
    // 6. CORE MUTATIONS (CORE LOOP, DIARY, REVIEWS, LISTS, SOCIAL, SHOWDOWNS)
    // =========================================================================
    function requireMemberAction(callback, intentPreview = '') {
      if (!isSignedInMember()) {
        state.pendingAuthAction = callback;
        openAuthModal('signin', intentPreview);
        return;
      }
      callback();
    }

    async function recordActivityEvent(event) {
      if (!isSignedInMember()) return;
      const payload = {
        userId: state.user.uid,
        username: state.userProfile?.username || state.user.displayName || 'member',
        userAvatar: state.userProfile?.avatar || (state.userProfile?.username || 'U').slice(0, 2).toUpperCase(),
        visibility: event.visibility || 'public',
        createdAt: Date.now(),
        ...event
      };
      const tempId = `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      state.activityEvents = [{ id: tempId, ...payload }, ...state.activityEvents];
      if (firebaseReady) {
        try { await addDoc(pubCol('activityEvents'), payload); } catch (e) {}
      }
    }

    async function createNotification({ recipientId, type, targetTitle, targetRoute = null }) {
      if (!firebaseReady || !isSignedInMember() || !recipientId || recipientId === state.user.uid || String(recipientId).startsWith('member-') || recipientId === 'sensoory-editorial') return;
      const actorName = state.userProfile?.username || state.user.displayName || 'Someone';
      try {
        await addDoc(pubCol('notifications'), {
          recipientId,
          actorId: state.user.uid,
          actorName,
          type,
          targetTitle,
          targetRoute,
          isRead: false,
          createdAt: Date.now()
        });
      } catch (e) {}
    }

    async function updateUserExperienceFlag(experienceId, patch, toastOn, toastOff) {
      const canonicalId = resolveCanonicalExpId(experienceId);
      const exp = state.experiences.find((e) => e.id === canonicalId);

      if (!isSignedInMember()) {
        // Guest can start tracking immediately, stored locally and carried over upon signup!
        const cur = state.guestActions[canonicalId] || { tried: false, wantToTry: false, favourite: false, rating: null };
        const next = { ...cur, ...patch };
        if (patch.tried === true) next.wantToTry = false;
        if (patch.favourite === true) next.tried = true;
        state.guestActions[canonicalId] = next;
        state.guestBarDismissed = false;
        saveGuestStore(state.guestActions);
        triggerHaptic('light');
        render();
        showToast(Object.values(patch)[0] ? `${toastOn} (saved locally, sign up to keep forever)` : toastOff);
        return;
      }

      const docId = `${state.user.uid}_${canonicalId}`;
      const cur = getUserExpRecord(canonicalId, state.user.uid);
      const next = {
        id: docId,
        userId: state.user.uid,
        experienceId: canonicalId,
        tried: cur.tried,
        wantToTry: cur.wantToTry,
        favourite: cur.favourite,
        rating: cur.rating,
        ...patch,
        updatedAt: Date.now()
      };
      if (patch.tried === true) next.wantToTry = false;
      if (patch.favourite === true) next.tried = true;

      const prevUe = state.userExperiences[docId] ? { ...state.userExperiences[docId] } : null;
      state.userExperiences[docId] = next;
      triggerHaptic(patch.favourite === true ? 'success' : 'light');
      render();

      const turnedOn = Object.values(patch)[0];
      showToast(turnedOn ? toastOn : toastOff);

      if (firebaseReady) {
        try {
          await setDoc(pubDoc('userExperiences', docId), next);
        } catch (e) {
          if (typeof navigator !== 'undefined' && navigator.onLine !== false) {
            if (prevUe) state.userExperiences[docId] = prevUe;
            else delete state.userExperiences[docId];
            render();
            showToast('Could not save update. Please try again.', 'error');
            return;
          }
        }
      }

      if (turnedOn && exp) {
        const type = patch.favourite ? 'favourite' : patch.wantToTry ? 'want' : 'tried';
        await recordActivityEvent({
          type,
          experienceId: canonicalId,
          targetTitle: exp.title
        });
      }
    }

    async function toggleTried(experienceId) {
      const cur = getUserExpRecord(experienceId);
      await updateUserExperienceFlag(
        experienceId,
        { tried: !cur.tried },
        'Marked as Tried ✓',
        'Removed from Tried'
      );
    }

    async function toggleWantToTry(experienceId) {
      const cur = getUserExpRecord(experienceId);
      await updateUserExperienceFlag(
        experienceId,
        { wantToTry: !cur.wantToTry },
        'Saved to Want to Try',
        'Removed from Want to Try'
      );
    }

    async function toggleFavourite(experienceId) {
      const cur = getUserExpRecord(experienceId);
      await updateUserExperienceFlag(
        experienceId,
        { favourite: !cur.favourite },
        'Added to Favourites ♥',
        'Removed from Favourites'
      );
    }

    async function setExperienceRating(experienceId, ratingVal) {
      const canonicalId = resolveCanonicalExpId(experienceId);
      const val = Number(ratingVal);
      if (val < 0.5 || val > 5.0) return;

      if (!isSignedInMember()) {
        const cur = state.guestActions[canonicalId] || { tried: false, wantToTry: false, favourite: false, rating: null };
        state.guestActions[canonicalId] = { ...cur, tried: true, wantToTry: false, rating: val };
        state.guestBarDismissed = false;
        saveGuestStore(state.guestActions);
        triggerHaptic(val >= 4.5 ? 'success' : 'medium');
        render();
        const guestStarBtn = document.querySelector(`[data-rating-step="${val}"]`);
        if (guestStarBtn) replayMotionClass(guestStarBtn, 'sensoory-star-pop', 380);
        motionDiagnostics.lastStarPop = val;
        showToast(`Rated ${val.toFixed(1)}★, sign up anytime to save your taste profile!`);
        return;
      }

      const ratingDocId = `${state.user.uid}_${canonicalId}`;
      const prevRatings = state.ratings.slice();
      const prevUe = state.userExperiences[ratingDocId] ? { ...state.userExperiences[ratingDocId] } : null;
      const payload = {
        id: ratingDocId,
        userId: state.user.uid,
        experienceId: canonicalId,
        rating: val,
        updatedAt: Date.now()
      };
      state.ratings = [...state.ratings.filter((r) => r.id !== ratingDocId), payload];

      const cur = getUserExpRecord(canonicalId, state.user.uid);
      const uePayload = {
        id: ratingDocId,
        userId: state.user.uid,
        experienceId: canonicalId,
        tried: true,
        wantToTry: false,
        favourite: cur.favourite,
        rating: val,
        updatedAt: Date.now()
      };
      state.userExperiences[ratingDocId] = uePayload;
      triggerHaptic(val >= 4.5 ? 'success' : 'medium');
      render();
      const memberStarBtn = document.querySelector(`[data-rating-step="${val}"]`);
      if (memberStarBtn) replayMotionClass(memberStarBtn, 'sensoory-star-pop', 380);
      motionDiagnostics.lastStarPop = val;
      showToast(`Rated ${val.toFixed(1)} / 5.0 ★`);

      if (firebaseReady) {
        try {
          await setDoc(pubDoc('ratings', ratingDocId), payload);
          await setDoc(pubDoc('userExperiences', ratingDocId), uePayload);
        } catch (e) {
          if (typeof navigator !== 'undefined' && navigator.onLine !== false) {
            state.ratings = prevRatings;
            if (prevUe) state.userExperiences[ratingDocId] = prevUe;
            else delete state.userExperiences[ratingDocId];
            render();
            showToast('Could not save rating. Please try again.', 'error');
            return;
          }
        }
      }
      const exp = state.experiences.find((e) => e.id === canonicalId);
      if (exp) {
        await recordActivityEvent({ type: 'rated', experienceId: canonicalId, targetTitle: exp.title, rating: val });
      }
    }

    async function removeExperienceRating(experienceId) {
      const canonicalId = resolveCanonicalExpId(experienceId);
      if (!isSignedInMember()) {
        if (state.guestActions[canonicalId]) {
          state.guestActions[canonicalId].rating = null;
          saveGuestStore(state.guestActions);
        }
        render();
        showToast('Rating removed');
        return;
      }

      const ratingDocId = `${state.user.uid}_${canonicalId}`;
      state.ratings = state.ratings.filter((r) => r.id !== ratingDocId);
      if (state.userExperiences[ratingDocId]) {
        state.userExperiences[ratingDocId] = { ...state.userExperiences[ratingDocId], rating: null, updatedAt: Date.now() };
      }
      render();
      showToast('Rating removed');
      if (firebaseReady) {
        try {
          await deleteDoc(pubDoc('ratings', ratingDocId));
          await setDoc(pubDoc('userExperiences', ratingDocId), state.userExperiences[ratingDocId] || { id: ratingDocId, userId: state.user.uid, experienceId: canonicalId, rating: null, updatedAt: Date.now() });
        } catch (e) {}
      }
    }

    async function toggleReviewLike(reviewId) {
      const rev = state.reviews.find((r) => r.id === reviewId);
      if (!rev) return;
      requireMemberAction(async () => {
        const likes = new Set(rev.likes || []);
        let added = false;
        if (likes.has(state.user.uid)) {
          likes.delete(state.user.uid);
        } else {
          likes.add(state.user.uid);
          added = true;
        }
        const nextLikes = Array.from(likes);
        state.reviews = state.reviews.map((r) => (r.id === reviewId ? { ...r, likes: nextLikes } : r));
        render();

        if (firebaseReady) {
          try { await updateDoc(pubDoc('reviews', reviewId), { likes: nextLikes }); } catch (e) {}
        }
        if (added) {
          const exp = state.experiences.find((e) => e.id === resolveCanonicalExpId(rev.experienceId));
          await createNotification({
            recipientId: rev.userId,
            type: 'like',
            targetTitle: exp ? exp.title : 'your review',
            targetRoute: `#review/${reviewId}`
          });
        }
      }, 'Sign in to mark reviews as helpful and save your likes.');
    }

    async function postComment(targetType, targetId, content, ownerId = null, targetTitle = '') {
      const text = (content || '').trim();
      if (!text) return;
      requireMemberAction(async () => {
        const payload = {
          targetType,
          targetId,
          userId: state.user.uid,
          username: state.userProfile?.username || 'member',
          content: text,
          createdAt: Date.now()
        };
        const tempId = `com-${Date.now()}`;
        state.comments = [...state.comments, { id: tempId, ...payload }];
        render();
        showToast('Comment posted');

        if (firebaseReady) {
          try { await addDoc(pubCol('comments'), payload); } catch (e) {}
        }
        if (ownerId) {
          await createNotification({
            recipientId: ownerId,
            type: 'comment',
            targetTitle: targetTitle || targetType
          });
        }
      }, 'Sign in to post comments and join the discussion.');
    }

    async function toggleFollowUser(targetUserId) {
      if (!targetUserId || targetUserId === 'sensoory-editorial') return;
      const targetUser = state.usersMap[targetUserId];
      requireMemberAction(async () => {
        if (targetUserId === state.user.uid) return;
        const following = new Set(state.userProfile?.following || []);
        let started = false;
        if (following.has(targetUserId)) {
          following.delete(targetUserId);
        } else {
          following.add(targetUserId);
          started = true;
        }
        const nextFollowing = Array.from(following);
        if (state.userProfile) {
          state.userProfile = { ...state.userProfile, following: nextFollowing };
          state.usersMap[state.user.uid] = state.userProfile;
        }
        render();
        showToast(started ? `Following @${targetUser?.username || 'member'}` : 'Unfollowed');

        if (firebaseReady) {
          try { await updateDoc(pubDoc('users', state.user.uid), { following: nextFollowing }); } catch (e) {}
        }
        if (started) {
          await createNotification({ recipientId: targetUserId, type: 'follow', targetTitle: 'you' });
          await recordActivityEvent({
            type: 'follow',
            targetUserId,
            targetTitle: `@${targetUser?.username || 'a member'}`
          });
        }
      }, `Sign in to follow @${targetUser?.username || 'this member'} and see their activity in your feed.`);
    }

    async function toggleListLike(listId) {
      const lst = state.lists.find((l) => l.id === listId);
      if (!lst) return;
      requireMemberAction(async () => {
        const likes = new Set(lst.likes || []);
        const added = !likes.has(state.user.uid);
        if (added) likes.add(state.user.uid);
        else likes.delete(state.user.uid);
        const nextLikes = Array.from(likes);
        state.lists = state.lists.map((l) => (l.id === listId ? { ...l, likes: nextLikes } : l));
        render();
        if (firebaseReady) {
          try {
            await setDoc(pubDoc('lists', listId), { ...lst, likes: nextLikes }, { merge: true });
          } catch (e) {}
        }
        if (added && lst.userId && lst.userId !== 'sensoory-editorial') {
          await createNotification({ recipientId: lst.userId, type: 'like', targetTitle: lst.title });
        }
      }, `Sign in to like "${lst.title}".`);
    }

    async function cloneList(listId) {
      const lst = state.lists.find((l) => l.id === listId);
      if (!lst) return;
      requireMemberAction(async () => {
        const newId = `list-${Date.now()}`;
        const cloned = {
          id: newId,
          userId: state.user.uid,
          username: state.userProfile?.username || 'member',
          title: `${lst.title} (My Copy)`,
          description: lst.description || '',
          visibility: 'public',
          ranked: Boolean(lst.ranked),
          tags: Array.isArray(lst.tags) ? [...lst.tags] : [],
          experienceIds: [...(lst.experienceIds || [])],
          likes: [],
          createdAt: Date.now(),
          updatedAt: Date.now()
        };
        state.lists = [cloned, ...state.lists];
        if (firebaseReady) {
          try { await setDoc(pubDoc('lists', newId), cloned); } catch (e) {}
        }
        await recordActivityEvent({ type: 'list_created', listId: newId, targetTitle: cloned.title });
        showToast('List cloned to your profile!');
        navigate('list-detail', { listId: newId });
      }, `Sign in to clone "${lst.title}" into your own customizable list.`);
    }

    async function updateListExperiences(listId, newExperienceIds) {
      const now = Date.now();
      state.lists = state.lists.map((l) =>
        l.id === listId ? { ...l, experienceIds: newExperienceIds, updatedAt: now } : l
      );
      render();
      if (firebaseReady) {
        try { await updateDoc(pubDoc('lists', listId), { experienceIds: newExperienceIds, updatedAt: now }); } catch (e) {}
      }
    }

    async function voteShowdown(showdownId, side) {
      const sd = SHOWDOWNS.find((s) => s.id === showdownId);
      if (!sd) return;
      requireMemberAction(async () => {
        const docId = `${state.user.uid}_${showdownId}`;
        const payload = {
          id: docId,
          showdownId,
          userId: state.user.uid,
          choice: side,
          updatedAt: Date.now()
        };
        state.showdownVotes = [...state.showdownVotes.filter((v) => v.id !== docId), payload];
        render();
        showToast('Showdown vote recorded!');
        if (firebaseReady) {
          try { await setDoc(pubDoc('showdownVotes', docId), payload); } catch (e) {}
        }
      }, `Sign in to vote in "${sd.question}".`);
    }

    // =========================================================================
    // 7. ROUTING, CANONICAL REDIRECTS & DEEP-LINK URL SHARING
    // =========================================================================
    let isSyncingHash = false;

    function buildPathForCurrentState() {
      if (state.route === 'experience-detail' && state.selectedExperienceId) {
        const cid = resolveCanonicalExpId(state.selectedExperienceId);
        const exp = state.experiences.find((e) => e.id === cid || e.slug === cid);
        return `/experience/${encodeURIComponent(exp?.slug || cid)}/`;
      }
      if (state.route === 'review-detail' && state.selectedReviewId) {
        return `/review/${encodeURIComponent(state.selectedReviewId)}/`;
      }
      if (state.route === 'list-detail' && state.selectedListId) {
        const lst = state.lists.find((l) => l.id === state.selectedListId || slugify(l.title) === state.selectedListId);
        const listSlug = lst ? (lst.slug || slugify(lst.title) || lst.id) : state.selectedListId;
        return `/lists/${encodeURIComponent(listSlug)}/`;
      }
      if (state.route === 'blog-detail' && state.selectedBlogSlug) {
        return `/blog/${encodeURIComponent(state.selectedBlogSlug)}/`;
      }
      if (state.route === 'country-detail' && state.selectedCountrySlug) {
        return `/countries/${encodeURIComponent(state.selectedCountrySlug)}/`;
      }
      if (state.route === 'profile' && state.selectedProfileId) {
        const u = state.usersMap[state.selectedProfileId];
        return `/members/${encodeURIComponent(u?.username || state.selectedProfileId)}/`;
      }
      if (state.route && state.route !== 'home') {
        return `/${encodeURIComponent(state.route)}/`;
      }
      return '/';
    }

    function syncLocationHash(push = false) {
      try {
        const targetPath = buildPathForCurrentState();
        const nextUrl = `${targetPath}${window.location.search || ''}`;
        if (`${window.location.pathname}${window.location.search || ''}` !== nextUrl || window.location.hash) {
          isSyncingHash = true;
          if (push) {
            window.history.pushState(null, '', nextUrl);
          } else {
            window.history.replaceState(null, '', nextUrl);
          }
          setTimeout(() => { isSyncingHash = false; }, 0);
        }
      } catch (e) {
        isSyncingHash = false;
      }
    }

    function applyRouteFromLocation(shouldRender = true) {
      const rawHash = (window.location.hash || '').replace(/^#\/?/, '').trim();
      const rawPath = (window.location.pathname || '/').replace(/^\/+|\/+$/g, '').trim();
      const params = new URLSearchParams(window.location.search || '');
      const queryExp = params.get('e') || params.get('experience');
      const queryList = params.get('list') || params.get('lists');
      const queryUser = params.get('u') || params.get('user') || params.get('members');
      const queryReview = params.get('review');

      let expToken = null, listToken = null, userToken = null, reviewToken = null, countryToken = null, blogToken = null, simpleRoute = null;
      let cameFromLegacyHash = false;

      // 1. Backwards compatibility for old #hash links (e.g. /#e/slug, /#lists/slug, /#members/username)
      if (rawHash) {
        cameFromLegacyHash = true;
        if (rawHash.startsWith('e/') || rawHash.startsWith('experience/')) {
          expToken = decodeURIComponent(rawHash.split('/').slice(1).join('/'));
        } else if (rawHash.startsWith('review/')) {
          reviewToken = decodeURIComponent(rawHash.split('/').slice(1).join('/'));
        } else if (rawHash.startsWith('list/') || rawHash.startsWith('lists/')) {
          listToken = decodeURIComponent(rawHash.split('/').slice(1).join('/'));
        } else if (rawHash.startsWith('blog/')) {
          blogToken = decodeURIComponent(rawHash.split('/').slice(1).join('/'));
        } else if (rawHash.startsWith('countries/') || rawHash.startsWith('country/')) {
          countryToken = decodeURIComponent(rawHash.split('/').slice(1).join('/'));
        } else if (rawHash.startsWith('u/') || rawHash.startsWith('user/') || rawHash.startsWith('profile/') || rawHash.startsWith('members/')) {
          userToken = decodeURIComponent(rawHash.split('/').slice(1).join('/'));
        } else if (['experiences', 'discover', 'calendar', 'contact', 'blog', 'lists', 'activity', 'profile', 'members', 'showdowns', 'guidelines', 'moderation', 'home'].includes(rawHash)) {
          simpleRoute = rawHash;
        }
      }

      // 2. Clean pathname URLs (/experience/slug, /lists/slug, /members/username)
      if (!expToken && !listToken && !userToken && !reviewToken && !simpleRoute && rawPath && rawPath !== 'index.html') {
        const cleanPath = rawPath.replace(/\/index\.html$/i, '');
        if (cleanPath.startsWith('experience/') || cleanPath.startsWith('e/')) {
          expToken = decodeURIComponent(cleanPath.split('/').slice(1).join('/'));
        } else if (cleanPath.startsWith('review/')) {
          reviewToken = decodeURIComponent(cleanPath.split('/').slice(1).join('/'));
        } else if (cleanPath.startsWith('lists/') || cleanPath.startsWith('list/')) {
          listToken = decodeURIComponent(cleanPath.split('/').slice(1).join('/'));
        } else if (cleanPath.startsWith('blog/')) {
          blogToken = decodeURIComponent(cleanPath.split('/').slice(1).join('/'));
        } else if (cleanPath.startsWith('countries/') || cleanPath.startsWith('country/')) {
          countryToken = decodeURIComponent(cleanPath.split('/').slice(1).join('/'));
        } else if (cleanPath.startsWith('members/') || cleanPath.startsWith('u/') || cleanPath.startsWith('user/') || cleanPath.startsWith('profile/')) {
          userToken = decodeURIComponent(cleanPath.split('/').slice(1).join('/'));
        } else if (['experiences', 'discover', 'calendar', 'contact', 'blog', 'lists', 'activity', 'profile', 'members', 'showdowns', 'guidelines', 'moderation', 'home'].includes(cleanPath)) {
          simpleRoute = cleanPath;
        }
      }

      // 3. Query string fallbacks
      if (!expToken && !listToken && !userToken && !reviewToken && !simpleRoute) {
        if (queryExp) expToken = queryExp;
        else if (queryReview) reviewToken = queryReview;
        else if (queryList) listToken = queryList;
        else if (queryUser) userToken = queryUser;
      }

      if (expToken) {
        const resolvedAlias = resolveCanonicalExpId(expToken);
        const lower = resolvedAlias.toLowerCase();
        const found = state.experiences.find(
          (e) => (e.slug || '').toLowerCase() === lower || (e.id || '').toLowerCase() === lower
        );
        state.route = 'experience-detail';
        if (found) {
          state.selectedExperienceId = found.id;
          state.pendingShareRef = null;
        } else {
          state.selectedExperienceId = expToken;
          state.pendingShareRef = expToken;
        }
      } else if (reviewToken) {
        state.route = 'review-detail';
        state.selectedReviewId = reviewToken;
      } else if (listToken) {
        const lowerL = listToken.toLowerCase();
        const foundList = state.lists.find(
          (l) => (l.id || '').toLowerCase() === lowerL || (l.slug || '').toLowerCase() === lowerL || slugify(l.title) === lowerL
        );
        state.route = 'list-detail';
        state.selectedListId = foundList ? foundList.id : listToken;
      } else if (blogToken) {
        state.route = 'blog-detail';
        state.selectedBlogSlug = blogToken.toLowerCase();
      } else if (countryToken) {
        state.route = 'country-detail';
        state.selectedCountrySlug = countryToken.toLowerCase();
      } else if (userToken) {
        const lowerU = userToken.replace(/^@+/, '').toLowerCase();
        const foundMember = Object.values(state.usersMap).find(
          (u) => (u.id || '').toLowerCase() === lowerU || (u.username || '').toLowerCase() === lowerU
        );
        state.route = 'profile';
        state.selectedProfileId = foundMember ? foundMember.id : userToken;
      } else if (simpleRoute) {
        state.route = simpleRoute;
        if (simpleRoute === 'profile') state.selectedProfileId = null;
      } else if (!rawPath || rawPath === 'index.html') {
        state.route = 'home';
      }

      // Automatically upgrade old #hash URLs to clean URLs without losing history
      if (cameFromLegacyHash) {
        syncLocationHash(false);
      }

      if (typeof storyAudio !== 'undefined' && storyAudio.status !== 'idle' && (state.route !== 'blog-detail' || state.selectedBlogSlug !== storyAudio.slug)) {
        stopStoryAudio({ trackEvent: false, skipUiSync: true });
      }

      if (shouldRender) render();
    }

    const SCROLL_PRESERVE_ROUTES = new Set(['home', 'experiences', 'lists', 'blog', 'discover']);
    const scrollMemory = {};

    function rememberCurrentScroll() {
      if (SCROLL_PRESERVE_ROUTES.has(state.route)) {
        scrollMemory[state.route] = window.scrollY || document.documentElement.scrollTop || 0;
      }
    }

    function restoreScrollForRoute(route, forceTop = false) {
      if (!forceTop && SCROLL_PRESERVE_ROUTES.has(route) && typeof scrollMemory[route] === 'number' && scrollMemory[route] > 0) {
        const y = scrollMemory[route];
        requestAnimationFrame(() => {
          window.scrollTo({ top: y, behavior: 'instant' });
        });
      } else {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    }

    // =========================================================================
    // FLUID MOTION HELPERS (View Transitions API + Graceful FLIP Fallback)
    // =========================================================================
    let activeViewTransition = null;
    let activeRevealObserver = null;
    const motionDiagnostics = {
      supportsViewTransitions: typeof document !== 'undefined' && typeof document.startViewTransition === 'function',
      lastTransitionType: 'none',
      lastTransitionMs: 0,
      transitionCount: 0,
      lastMoodAnimId: '',
      lastStarPop: 0,
    };

    function prefersReducedMotion() {
      try {
        return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      } catch (e) {
        return false;
      }
    }

    function replayMotionClass(el, cls, cleanupMs = 460) {
      if (!el || prefersReducedMotion()) return;
      el.classList.remove(cls);
      void el.offsetWidth;
      el.classList.add(cls);
      if (el._sensooryAnimTimers && el._sensooryAnimTimers[cls]) {
        clearTimeout(el._sensooryAnimTimers[cls]);
      }
      el._sensooryAnimTimers = el._sensooryAnimTimers || {};
      el._sensooryAnimTimers[cls] = setTimeout(() => {
        el.classList.remove(cls);
      }, cleanupMs);
    }

    function captureActiveNavRects() {
      const rects = {};
      try {
        const desktopActive = document.querySelector('header nav a[aria-current="page"]');
        if (desktopActive) {
          const r = desktopActive.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) rects.desktop = { left: r.left, width: r.width };
        }
        const mobileActive = document.querySelector('nav[aria-label="Mobile navigation"] a[aria-current="page"]');
        if (mobileActive) {
          const r = mobileActive.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) rects.mobile = { left: r.left, width: r.width };
        }
      } catch (e) {}
      return rects;
    }

    function animateNavPillFlip(prevRects) {
      if (!prevRects || prefersReducedMotion()) return;
      const pairs = [
        ['desktop', 'header nav a[aria-current="page"]'],
        ['mobile', 'nav[aria-label="Mobile navigation"] a[aria-current="page"]']
      ];
      pairs.forEach(([key, selector]) => {
        const prev = prevRects[key];
        if (!prev) return;
        const nextEl = document.querySelector(selector);
        if (!nextEl) return;
        const nextRect = nextEl.getBoundingClientRect();
        if (nextRect.width <= 0 || nextRect.height <= 0) return;
        const dx = prev.left - nextRect.left;
        if (Math.abs(dx) < 2) return;
        const sx = Math.max(0.75, Math.min(1.35, prev.width / nextRect.width));
        nextEl.style.transition = 'none';
        nextEl.style.transform = `translate3d(${dx.toFixed(1)}px, 0, 0) scaleX(${sx.toFixed(3)})`;
        void nextEl.offsetWidth;
        nextEl.classList.add('sensoory-nav-flip');
        nextEl.style.transition = '';
        nextEl.style.transform = 'translate3d(0, 0, 0) scaleX(1)';
        setTimeout(() => {
          nextEl.classList.remove('sensoory-nav-flip');
          nextEl.style.transform = '';
        }, 320);
      });
    }

    function initScrollReveal() {
      if (activeRevealObserver) {
        try { activeRevealObserver.disconnect(); } catch (e) {}
        activeRevealObserver = null;
      }
      if (prefersReducedMotion() || typeof IntersectionObserver !== 'function') return;
      const sections = [...document.querySelectorAll('#app main section')];
      if (sections.length < 2) return;
      const viewportH = window.innerHeight || 800;
      const belowFold = sections.filter((sec) => {
        const rect = sec.getBoundingClientRect();
        return rect.top > viewportH * 0.95;
      });
      if (belowFold.length === 0) return;

      belowFold.forEach((sec) => sec.classList.add('sensoory-reveal-pending'));
      const revealSection = (sec) => {
        sec.classList.remove('sensoory-reveal-pending');
        sec.classList.add('sensoory-reveal-visible');
      };
      activeRevealObserver = new IntersectionObserver((entries, obs) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            revealSection(entry.target);
            obs.unobserve(entry.target);
          }
        });
      }, { threshold: 0.05, rootMargin: '0px 0px -20px 0px' });

      belowFold.forEach((sec) => activeRevealObserver.observe(sec));
      // Safety guarantee: never leave any section hidden even if observer does not fire
      setTimeout(() => {
        belowFold.forEach((sec) => {
          if (sec.classList.contains('sensoory-reveal-pending') && sec.getBoundingClientRect().top < (window.innerHeight || 800) * 1.1) {
            revealSection(sec);
          }
        });
      }, 900);
    }

    function runWithRouteTransition(updateFn) {
      const t0 = performance.now();
      const prevRects = captureActiveNavRects();
      const reduced = prefersReducedMotion();
      const canUseVT = !reduced && typeof document !== 'undefined' && typeof document.startViewTransition === 'function';

      if (activeViewTransition && typeof activeViewTransition.skipTransition === 'function') {
        try { activeViewTransition.skipTransition(); } catch (e) {}
        activeViewTransition = null;
        document.documentElement.classList.remove('sensoory-vt-active');
      }

      if (!canUseVT) {
        updateFn();
        animateNavPillFlip(prevRects);
        motionDiagnostics.lastTransitionType = reduced ? 'reduced-motion' : 'css-fallback';
        motionDiagnostics.lastTransitionMs = Math.round(performance.now() - t0);
        motionDiagnostics.transitionCount += 1;
        return;
      }

      try {
        document.documentElement.classList.add('sensoory-vt-active');
        const vt = document.startViewTransition(() => {
          updateFn();
        });
        activeViewTransition = vt;
        motionDiagnostics.lastTransitionType = 'view-transition';
        motionDiagnostics.transitionCount += 1;
        const clearVtClass = () => {
          if (activeViewTransition === vt) {
            activeViewTransition = null;
            document.documentElement.classList.remove('sensoory-vt-active');
            motionDiagnostics.lastTransitionMs = Math.round(performance.now() - t0);
          }
        };
        const safetyTimer = setTimeout(clearVtClass, 380);
        if (vt.ready && typeof vt.ready.catch === 'function') vt.ready.catch(() => {});
        if (vt.updateCallbackDone && typeof vt.updateCallbackDone.catch === 'function') vt.updateCallbackDone.catch(() => {});
        vt.finished
          .catch(() => {})
          .finally(() => {
            clearTimeout(safetyTimer);
            clearVtClass();
          });
      } catch (e) {
        document.documentElement.classList.remove('sensoory-vt-active');
        updateFn();
        animateNavPillFlip(prevRects);
        motionDiagnostics.lastTransitionType = 'css-fallback';
        motionDiagnostics.lastTransitionMs = Math.round(performance.now() - t0);
        motionDiagnostics.transitionCount += 1;
      }
    }

    window.addEventListener('hashchange', () => {
      if (!seedDataLoaded) return;
      if (!isSyncingHash) applyRouteFromLocation(true);
    });
    window.addEventListener('popstate', () => {
      if (!seedDataLoaded) return;
      if (!isSyncingHash) {
        rememberCurrentScroll();
        runWithRouteTransition(() => {
          applyRouteFromLocation(true);
          restoreScrollForRoute(state.route, false);
        });
        trackSpaPageView();
      }
    });

    let lastTrackedSpaPath = `${window.location.pathname || '/'}${window.location.search || ''}`;
    function trackSpaPageView() {
      try {
        const currentPath = `${window.location.pathname || '/'}${window.location.search || ''}`;
        if (currentPath === lastTrackedSpaPath) return;
        lastTrackedSpaPath = currentPath;
        if (typeof window.gtag === 'function') {
          window.gtag('event', 'page_view', {
            page_path: currentPath,
            page_title: document.title,
            page_location: window.location.href
          });
        }
      } catch (e) {}
    }

    function navigate(route, params = {}) {
      rememberCurrentScroll();
      const targetRoute = route;
      const resetsFilter = params.category !== undefined || params.tag !== undefined || params.mood !== undefined || params.search !== undefined || params.country !== undefined;
      if (targetRoute === 'profile' && params.profileId) {
        const isViewingOther = !isSignedInMember() || params.profileId !== state.user.uid;
        if (isViewingOther && state.route !== 'profile') {
          state.previousView = {
            route: state.route,
            experienceId: state.selectedExperienceId,
            listId: state.selectedListId,
            category: state.discoverCategory
          };
        }
      }

      state.route = targetRoute;
      state.pendingShareRef = null;
      if (params.experienceId) state.selectedExperienceId = resolveCanonicalExpId(params.experienceId);
      if (params.reviewId) state.selectedReviewId = params.reviewId;
      if (params.listId) state.selectedListId = params.listId;
      if (params.blogSlug) state.selectedBlogSlug = params.blogSlug.toLowerCase();
      if (params.countrySlug) state.selectedCountrySlug = params.countrySlug.toLowerCase();
      if (params.country !== undefined) state.discoverCountry = params.country;
      if (params.season !== undefined) state.discoverSeason = params.season;
      if (params.who !== undefined) state.discoverWho = params.who;
      if (params.where !== undefined) state.discoverWhere = params.where;
      if (targetRoute === 'profile') {
        state.selectedProfileId = params.profileId || null;
        if (params.tab) state.profileTab = params.tab;
      }
      if (params.category !== undefined) state.discoverCategory = params.category;
      if (params.tag !== undefined) state.discoverTag = params.tag;
      if (params.mood !== undefined) state.discoverMood = params.mood;
      if (params.search !== undefined) state.archiveSearch = params.search;
      state.searchFocused = false;
      if (typeof storyAudio !== 'undefined' && storyAudio.status !== 'idle' && (state.route !== 'blog-detail' || state.selectedBlogSlug !== storyAudio.slug)) {
        stopStoryAudio({ trackEvent: false, skipUiSync: true });
      }
      syncLocationHash(true);
      runWithRouteTransition(() => {
        render();
        restoreScrollForRoute(targetRoute, resetsFilter || !SCROLL_PRESERVE_ROUTES.has(targetRoute));
      });
      trackSpaPageView();
    }

    function closeMemberProfile() {
      state.selectedProfileId = null;
      if (state.previousView && state.previousView.route) {
        const prev = state.previousView;
        state.previousView = null;
        navigate(prev.route, {
          experienceId: prev.experienceId,
          listId: prev.listId,
          category: prev.category
        });
      } else {
        navigate('home');
      }
    }

    function triggerSurpriseMe(openDirectly = false, moodOverride = null) {
      if (moodOverride !== null) state.surpriseMood = moodOverride;
      const approved = state.experiences.filter(isPublicExperience);
      if (approved.length === 0) return;

      let pool = approved;
      if (state.surpriseMood && state.surpriseMood !== 'all') {
        const filtered = approved.filter((e) => getExperienceMeta(e).moodSituations.includes(state.surpriseMood));
        if (filtered.length > 0) pool = filtered;
      }
      const withoutCurrent = pool.filter((e) => e.id !== state.surpriseExperienceId);
      const finalPool = withoutCurrent.length > 0 ? withoutCurrent : pool;
      const chosen = finalPool[Math.floor(Math.random() * finalPool.length)];
      state.surpriseExperienceId = chosen.id;

      if (openDirectly) {
        navigate('experience-detail', { experienceId: chosen.id });
      } else {
        render();
        showToast(`Surfaced: ${chosen.title}`);
      }
    }

    // =========================================================================
    // 8. MODALS (AUTH GATE, LOG/REVIEW, SUGGEST EXP, LISTS, FAV FOUR, ONBOARDING, SHARE CARDS)
    // =========================================================================
    function closeModal() {
      const root = document.getElementById('modal-root');
      if (root) root.innerHTML = '';
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const root = document.getElementById('modal-root');
        if (root && root.innerHTML.trim()) closeModal();
        if (state.searchFocused) {
          state.searchFocused = false;
          const dd = document.getElementById('global-search-dropdown');
          if (dd) dd.innerHTML = '';
        }
      }
    });

    function openAuthModal(initialTab = 'signin', intentPreview = '') {
      let mode = initialTab;
      const root = document.getElementById('modal-root');
      const guestCount = Object.keys(state.guestActions || {}).length;

      const draw = () => {
        root.innerHTML = `
          <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Account sign in" onclick="if(event.target===this) window.Sensoory.closeModal()">
            <div class="bg-white rounded-3xl max-w-md w-full p-6 sm:p-8 shadow-float border border-[#EAE8E1] relative max-h-[92vh] overflow-y-auto">
              <button type="button" onclick="window.Sensoory.closeModal()" class="absolute top-5 right-5 p-2 rounded-full hover:bg-[#FAF9F5] text-[#858585] hover:text-[#222222]" aria-label="Close modal">
                <i data-lucide="x" class="w-5 h-5"></i>
              </button>

              <div class="flex flex-col items-center text-center mb-5">
                ${renderSensooryLogo('w-12 h-12 mb-3')}
                <h2 class="font-display font-bold text-2xl text-[#222222]">
                  ${mode === 'signin' ? 'Welcome back to Sensoory' : mode === 'signup' ? 'Create your Sensoory journal' : 'Reset your password'}
                </h2>
                <p class="text-sm text-[#858585] mt-1">
                  ${
                    mode === 'reset'
                      ? 'Enter your username or email to receive a password reset link.'
                      : mode === 'signin'
                      ? 'Sign in with your unique username or email address.'
                      : "Track experiences you've tried, save what you want to feel, and share with friends."
                  }
                </p>
              </div>

              ${intentPreview ? `
                <div class="mb-4 rounded-xl bg-[#FDF7DF] border border-[#F6D978] px-3.5 py-2.5 flex items-start gap-2.5 text-left">
                  <i data-lucide="sparkles" class="w-4 h-4 text-[#6A5308] shrink-0 mt-0.5"></i>
                  <p class="text-xs text-[#6A5308] leading-relaxed">${escapeHtml(intentPreview)}</p>
                </div>
              ` : ''}

              ${guestCount > 0 && mode !== 'reset' ? `
                <div class="mb-4 rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 flex items-start gap-2.5 text-left">
                  <i data-lucide="check-circle-2" class="w-4 h-4 text-emerald-700 shrink-0 mt-0.5"></i>
                  <p class="text-xs text-emerald-700 leading-relaxed">
                    <strong>${pluralize(guestCount, 'experience')} saved on this device</strong> will automatically carry over to your account once you sign in.
                  </p>
                </div>
              ` : ''}

              <form id="auth-form" class="space-y-3.5">
                ${mode === 'signup' ? `
                  <div>
                    <label for="auth-username" class="block text-xs font-semibold text-[#222222] mb-1">Username <span class="font-normal text-[#858585]">(unique handle)</span></label>
                    <input type="text" id="auth-username" required minlength="3" maxlength="24" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="e.g. sensory_seeker" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:outline-none focus:border-[#222222] text-sm" />
                    <p id="username-status" class="mt-1 text-[11px] font-medium min-h-[16px]"></p>
                  </div>
                ` : ''}

                <div>
                  <label for="auth-email" class="block text-xs font-semibold text-[#222222] mb-1">
                    ${mode === 'signup' ? 'Email address' : 'Username or email'}
                  </label>
                  ${mode === 'signup'
                    ? `<input type="email" id="auth-email" required autocomplete="email" placeholder="you@example.com" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:outline-none focus:border-[#222222] text-sm" />
                       <p class="mt-1 text-[11px] text-[#858585]">Used for account recovery. After signup, you can sign in with just your username.</p>`
                    : `<input type="text" id="auth-email" required autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="e.g. sensory_seeker or you@example.com" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:outline-none focus:border-[#222222] text-sm" />`
                  }
                </div>

                ${mode !== 'reset' ? `
                  <div>
                    <div class="flex justify-between items-center mb-1">
                      <label for="auth-password" class="block text-xs font-semibold text-[#222222]">Password</label>
                      ${mode === 'signin' ? `<button type="button" id="switch-reset" class="text-xs text-[#858585] hover:text-[#222222] underline">Forgot password?</button>` : ''}
                    </div>
                    <input type="password" id="auth-password" required minlength="6" autocomplete="${mode === 'signup' ? 'new-password' : 'current-password'}" placeholder="At least 6 characters" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:outline-none focus:border-[#222222] text-sm" />
                  </div>
                ` : ''}

                ${mode === 'signup' ? `
                  <div class="pt-1 space-y-2">
                    <label class="flex items-start gap-2 cursor-pointer select-none">
                      <input type="checkbox" id="auth-terms" required class="mt-0.5 rounded border-[#EAE8E1] accent-[#222222]" />
                      <span class="text-[11px] text-[#555555] leading-snug">
                        I agree to Sensoory's <button type="button" onclick="window.Sensoory.closeModal(); window.Sensoory.navigate('guidelines')" class="underline font-semibold text-[#222222]">Community Guidelines, Privacy Policy & Terms</button>. Your session stays securely signed in on this browser until you sign out.
                      </span>
                    </label>
                  </div>
                ` : ''}

                <div id="auth-error" class="hidden text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg p-2.5"></div>
                <button type="submit" class="w-full py-3 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm transition shadow-sm">
                  ${mode === 'signin' ? 'Sign In' : mode === 'signup' ? 'Create Sensoory Account' : 'Send Password Reset Link'}
                </button>
              </form>

              <div class="mt-5 text-center text-xs text-[#858585]">
                ${mode === 'signin'
                  ? `New to Sensoory? <button type="button" id="switch-signup" class="font-semibold text-[#222222] underline">Create an account</button>`
                  : `Already have an account? <button type="button" id="switch-signin" class="font-semibold text-[#222222] underline">Sign in</button>`}
              </div>
            </div>
          </div>
        `;
        lucide.createIcons();

        const switchSignup = document.getElementById('switch-signup');
        const switchSignin = document.getElementById('switch-signin');
        const switchReset = document.getElementById('switch-reset');
        if (switchSignup) switchSignup.onclick = () => { mode = 'signup'; draw(); };
        if (switchSignin) switchSignin.onclick = () => { mode = 'signin'; draw(); };
        if (switchReset) switchReset.onclick = () => { mode = 'reset'; draw(); };

        const usernameInput = document.getElementById('auth-username');
        const usernameStatus = document.getElementById('username-status');
        let usernameCheckTimer = null;

        if (usernameInput && usernameStatus) {
          usernameInput.addEventListener('input', () => {
            clearTimeout(usernameCheckTimer);
            const rawVal = usernameInput.value;
            if (!rawVal.trim()) {
              usernameStatus.textContent = '';
              usernameStatus.className = 'mt-1 text-[11px] font-medium min-h-[16px]';
              return;
            }
            const check = validateUsernameFormat(rawVal);
            if (!check.valid) {
              usernameStatus.textContent = check.reason;
              usernameStatus.className = 'mt-1 text-[11px] font-medium text-amber-700 min-h-[16px]';
              return;
            }
            if (isUsernameTakenLocally(check.clean)) {
              usernameStatus.textContent = `✕ @${check.clean} is already taken, please choose another.`;
              usernameStatus.className = 'mt-1 text-[11px] font-semibold text-red-600 min-h-[16px]';
              return;
            }
            usernameStatus.textContent = `Checking @${check.clean}...`;
            usernameStatus.className = 'mt-1 text-[11px] font-medium text-[#858585] min-h-[16px]';
            usernameCheckTimer = setTimeout(async () => {
              const taken = await isUsernameTaken(check.clean);
              if (normalizeUsername(usernameInput.value) !== check.lower) return;
              if (taken) {
                usernameStatus.textContent = `✕ @${check.clean} is already taken, please choose another.`;
                usernameStatus.className = 'mt-1 text-[11px] font-semibold text-red-600 min-h-[16px]';
              } else {
                usernameStatus.textContent = `✓ @${check.clean} is available`;
                usernameStatus.className = 'mt-1 text-[11px] font-semibold text-emerald-700 min-h-[16px]';
              }
            }, 260);
          });
        }

        const form = document.getElementById('auth-form');
        form.onsubmit = async (e) => {
          e.preventDefault();
          const email = document.getElementById('auth-email').value.trim();
          const errBox = document.getElementById('auth-error');
          const submitBtn = form.querySelector('button[type="submit"]');
          errBox.classList.add('hidden');

          if (!firebaseReady) {
            errBox.textContent = 'Authentication service is unavailable right now.';
            errBox.classList.remove('hidden');
            return;
          }

          try {
            if (mode === 'reset') {
              if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Looking up account...'; }
              const resolved = await resolveEmailForLogin(email);
              if (!resolved.email) {
                if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Send Password Reset Link'; }
                errBox.textContent = resolved.handle
                  ? `No account found with username @${resolved.handle}. Check the spelling or enter your email address.`
                  : 'Please enter a valid username or email address.';
                errBox.classList.remove('hidden');
                return;
              }
              await sendPasswordResetEmail(auth, resolved.email);
              closeModal();
              showToast(resolved.isEmail ? 'Password reset email sent!' : `Password reset link sent for @${resolved.handle}!`);
              return;
            }

            const password = document.getElementById('auth-password').value;
            if (mode === 'signup') {
              const termsBox = document.getElementById('auth-terms');
              if (termsBox && !termsBox.checked) {
                errBox.textContent = 'Please accept the Community Guidelines, Privacy Policy & Terms to continue.';
                errBox.classList.remove('hidden');
                return;
              }
              const rawUsername = document.getElementById('auth-username').value;
              const check = validateUsernameFormat(rawUsername);
              if (!check.valid) {
                errBox.textContent = check.reason;
                errBox.classList.remove('hidden');
                return;
              }
              if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Checking username...'; }
              if (await isUsernameTaken(check.clean)) {
                if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Create Sensoory Account'; }
                errBox.textContent = `The username @${check.clean} is already taken. Please choose another.`;
                errBox.classList.remove('hidden');
                return;
              }
              if (submitBtn) submitBtn.textContent = 'Creating account...';
              if (lastSignedInUid) {
                await resetFirestoreOnSessionBoundary({ flushOnlinePending: true, signOutAuthFirst: true, signInGuestAfter: false });
              }
              const cred = await createUserWithEmailAndPassword(auth, email, password);
              await updateProfile(cred.user, { displayName: check.clean });
              state.user = cred.user;
              lastSignedInUid = cred.user.uid;
              try { localStorage.setItem(ACTIVE_UID_KEY, cred.user.uid); } catch (e) {}
              await ensureUserProfileDoc(cred.user, check.clean);
              const migrated = await migrateGuestActionsToAccount();
              closeModal();
              showToast(migrated > 0
                ? `Welcome @${check.clean}! ${pluralize(migrated, 'saved experience')} carried over.`
                : `Welcome to Sensoory, @${check.clean}!`);
              render();

              if (state.pendingAuthAction) {
                const fn = state.pendingAuthAction;
                state.pendingAuthAction = null;
                fn();
              } else {
                openOnboardingModal();
              }
            } else {
              if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Signing in...'; }
              const resolved = await resolveEmailForLogin(email);
              if (!resolved.email) {
                if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Sign In'; }
                errBox.textContent = resolved.handle
                  ? `No account found with username @${resolved.handle}. Check the spelling or sign in with your email.`
                  : 'Please enter a valid username or email address.';
                errBox.classList.remove('hidden');
                return;
              }
              if (lastSignedInUid) {
                await resetFirestoreOnSessionBoundary({ flushOnlinePending: true, signOutAuthFirst: true, signInGuestAfter: false });
              }
              const cred = await signInWithEmailAndPassword(auth, resolved.email, password);
              state.user = cred.user;
              lastSignedInUid = cred.user.uid;
              try { localStorage.setItem(ACTIVE_UID_KEY, cred.user.uid); } catch (e) {}
              await ensureUserProfileDoc(cred.user);
              const migrated = await migrateGuestActionsToAccount();
              closeModal();
              const signedName = state.userProfile?.username || resolved.handle;
              showToast(migrated > 0
                ? `Welcome back @${signedName}! Synced ${pluralize(migrated, 'guest rating')}.`
                : `Welcome back, @${signedName || 'explorer'}!`);
              render();

              if (state.pendingAuthAction) {
                const fn = state.pendingAuthAction;
                state.pendingAuthAction = null;
                fn();
              }
            }
          } catch (err) {
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = mode === 'signin' ? 'Sign In' : mode === 'signup' ? 'Create Sensoory Account' : 'Send Password Reset Link';
            }
            if (err && (err.code === 'auth/invalid-credential' || err.code === 'auth/wrong-password' || err.code === 'auth/user-not-found')) {
              errBox.textContent = 'Incorrect username/email or password. Please try again.';
            } else {
              errBox.textContent = (err?.message || 'Sign-in failed. Please try again.').replace('Firebase: ', '');
            }
            errBox.classList.remove('hidden');
          }
        };
      };

      draw();
    }

    // P1.3 & P2.3, Fast <30s Log / Diary / Rich Review Modal
    function openReviewModal(experienceId = null, existingReview = null, existingDiary = null) {
      const targetExpObj = experienceId ? state.experiences.find((e) => e.id === resolveCanonicalExpId(experienceId)) : null;
      const previewText = targetExpObj
        ? `Sign in to log or review "${targetExpObj.title}" in your Sensoory diary.`
        : 'Sign in to log an experience or write a review in your diary.';

      requireMemberAction(() => {
        let chosenExpId = existingReview
          ? resolveCanonicalExpId(existingReview.experienceId)
          : existingDiary
          ? resolveCanonicalExpId(existingDiary.experienceId)
          : targetExpObj
          ? targetExpObj.id
          : null;

        let selectedRating = existingReview?.rating || existingDiary?.rating || (chosenExpId ? getUserRatingForExperience(chosenExpId) : null) || 4.5;
        let isRepeat = Boolean(existingReview?.isRepeat || existingDiary?.isRepeat);
        let isFavourite = chosenExpId ? getUserExpRecord(chosenExpId).favourite : false;
        if (existingDiary?.isFavourite !== undefined) isFavourite = Boolean(existingDiary.isFavourite);

        const existingScales = existingReview?.scales || existingDiary?.scales || {};
        const existingCtx = existingReview?.context || existingDiary?.context || {};
        let scalePleasure = existingScales.pleasure || 0;
        let scaleIntensity = existingScales.intensity || 0;
        let scaleNostalgia = existingScales.nostalgia || 0;
        let wouldDoAgain = existingScales.wouldDoAgain || '';
        let showContext = Boolean(scalePleasure || scaleIntensity || scaleNostalgia || wouldDoAgain || existingCtx.place || existingCtx.companion);

        const root = document.getElementById('modal-root');
        const todayStr = new Date().toISOString().slice(0, 10);
        const defaultDate = existingDiary?.dateExperienced || existingReview?.dateExperienced || todayStr;

        const draw = () => {
          const exp = chosenExpId ? state.experiences.find((e) => e.id === chosenExpId) : null;
          const steps = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];

          root.innerHTML = `
            <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Log or review experience" onclick="if(event.target===this) window.Sensoory.closeModal()">
              <div class="bg-white rounded-3xl max-w-xl w-full p-6 sm:p-7 shadow-float border border-[#EAE8E1] max-h-[92vh] overflow-y-auto">
                <div class="flex items-start justify-between gap-4 mb-4">
                  <div>
                    <span class="text-[11px] font-bold uppercase tracking-wider text-[#6A5308] bg-[#FDF7DF] px-2.5 py-0.5 rounded-full border border-[#F6D978]">
                      ${existingReview ? 'Edit Review' : existingDiary ? 'Edit Diary Entry' : 'Log & Review'}
                    </span>
                    <h2 class="font-display font-bold text-xl text-[#222222] mt-1.5">
                      ${exp ? escapeHtml(exp.title) : 'Pick an experience to log'}
                    </h2>
                  </div>
                  <button type="button" onclick="window.Sensoory.closeModal()" class="p-2 rounded-full hover:bg-[#FAF9F5] text-[#858585]" aria-label="Close modal">
                    <i data-lucide="x" class="w-5 h-5"></i>
                  </button>
                </div>

                ${!exp ? `
                  <div class="space-y-3">
                    <input type="text" id="log-exp-search" placeholder="Search 520+ experiences (e.g. hand in uncooked rice)..." class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-sm focus:outline-none" />
                    <div id="log-exp-results" class="max-h-72 overflow-y-auto space-y-1.5">
                      ${state.experiences
                        .filter(isPublicExperience)
                        .slice(0, 14)
                        .map((e) => `
                          <button type="button" data-pick-exp="${e.id}" class="w-full flex items-center justify-between gap-3 p-2.5 rounded-xl border border-[#EAE8E1] hover:border-[#222222] hover:bg-[#FAF9F5] text-left transition">
                            <span class="text-sm font-semibold text-[#222222] truncate">${escapeHtml(e.title)}</span>
                            <span class="text-[11px] text-[#858585] shrink-0">${escapeHtml((e.categories || [])[0] || '')}</span>
                          </button>
                        `).join('')}
                    </div>
                  </div>
                ` : `
                  <form id="review-form" class="space-y-4">
                    <!-- Date + First Time / Again + Favourite Row -->
                    <div class="grid grid-cols-1 sm:grid-cols-12 gap-3 bg-[#FAF9F5] p-3.5 rounded-2xl border border-[#EAE8E1]">
                      <div class="sm:col-span-5">
                        <label for="rev-date" class="block text-[11px] font-bold uppercase tracking-wider text-[#858585] mb-1">Date experienced</label>
                        <input type="date" id="rev-date" value="${escapeHtml(defaultDate)}" class="w-full px-3 py-1.5 rounded-xl border border-[#EAE8E1] bg-white text-xs font-medium text-[#222222]" />
                      </div>
                      <div class="sm:col-span-5">
                        <span class="block text-[11px] font-bold uppercase tracking-wider text-[#858585] mb-1">Occurrence</span>
                        <div class="grid grid-cols-2 gap-1 bg-white p-1 rounded-xl border border-[#EAE8E1]">
                          <button type="button" id="occ-first" class="py-1 rounded-lg text-xs font-semibold transition ${!isRepeat ? 'bg-[#F6D978] text-[#222222]' : 'text-[#858585]'}">First time</button>
                          <button type="button" id="occ-again" class="py-1 rounded-lg text-xs font-semibold transition ${isRepeat ? 'bg-[#F6D978] text-[#222222]' : 'text-[#858585]'}">Again</button>
                        </div>
                      </div>
                      <div class="sm:col-span-2 flex flex-col justify-end">
                        <button type="button" id="log-fav-btn" class="w-full py-2 rounded-xl border text-xs font-bold inline-flex items-center justify-center gap-1 transition ${isFavourite ? 'bg-rose-50 border-rose-200 text-rose-600' : 'bg-white border-[#EAE8E1] text-[#858585] hover:text-[#222222]'}" title="Toggle Favourite">
                          <i data-lucide="heart" class="w-4 h-4 ${isFavourite ? 'fill-current' : ''}"></i>
                        </button>
                      </div>
                    </div>

                    <!-- Half-star rating -->
                    <div>
                      <div class="flex items-center justify-between mb-1.5">
                        <label class="text-xs font-semibold text-[#222222]">Your Rating</label>
                        <span class="text-xs font-bold text-[#6A5308] bg-[#FDF7DF] px-2.5 py-0.5 rounded-full border border-[#F6D978]">${selectedRating.toFixed(1)} / 5.0 ★</span>
                      </div>
                      <div class="flex flex-wrap gap-1.5">
                        ${steps.map((s) => `
                          <button type="button" data-rate="${s}" class="px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition ${
                            selectedRating === s ? 'bg-[#F6D978] border-[#C8A128] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#555555] hover:border-[#222222]'
                          }">${s.toFixed(1)}★</button>
                        `).join('')}
                      </div>
                    </div>

                    <!-- Review Headline & Notes -->
                    <div>
                      <label for="rev-title" class="block text-xs font-semibold text-[#222222] mb-1">One-line headline <span class="font-normal text-[#858585]">(optional)</span></label>
                      <input type="text" id="rev-title" maxlength="90" value="${escapeHtml(existingReview?.title || '')}" placeholder="e.g. Quietly grounding on a hectic evening" class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-sm focus:outline-none" />
                    </div>

                    <div>
                      <div class="flex flex-wrap items-center justify-between gap-1 mb-1">
                        <label for="rev-content" class="text-xs font-semibold text-[#222222]">Review / Diary Note <span class="font-normal text-[#858585]">(optional, leave blank for a quick diary log)</span></label>
                      </div>
                      <div class="flex flex-wrap gap-1.5 mb-2">
                        ${['What did it feel like?', 'When did you last feel this?', 'Who were you with?'].map((prompt) => `
                          <button type="button" data-prompt="${escapeHtml(prompt)}" class="text-[11px] px-2.5 py-1 rounded-full bg-[#FAF9F5] hover:bg-[#FDF7DF] border border-[#EAE8E1] text-[#555555] transition">+ ${escapeHtml(prompt)}</button>
                        `).join('')}
                      </div>
                      <textarea id="rev-content" rows="4" placeholder="Describe the sensation, emotion, or memory..." class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-sm focus:outline-none resize-y">${escapeHtml(existingReview?.content || existingDiary?.note || '')}</textarea>
                    </div>

                    <!-- Collapsible Human Context & Secondary Scales (P2.3) -->
                    <div class="rounded-2xl border border-[#EAE8E1] overflow-hidden">
                      <button type="button" id="toggle-context-btn" class="w-full flex items-center justify-between px-4 py-2.5 bg-[#FAF9F5] text-xs font-bold text-[#222222]">
                        <span class="inline-flex items-center gap-1.5">
                          <i data-lucide="sliders-horizontal" class="w-3.5 h-3.5"></i>
                          Add human context & sensation scales (optional)
                        </span>
                        <i data-lucide="${showContext ? 'chevron-up' : 'chevron-down'}" class="w-4 h-4 text-[#858585]"></i>
                      </button>
                      ${showContext ? `
                        <div class="p-4 space-y-3.5 bg-white border-t border-[#EAE8E1]">
                          <p class="text-[11px] text-[#858585]">A 5-star experience isn't always easy or calm. Capture how it actually felt:</p>
                          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            ${[
                              { id: 'pleasure', label: 'Pleasure', val: scalePleasure },
                              { id: 'intensity', label: 'Intensity', val: scaleIntensity },
                              { id: 'nostalgia', label: 'Nostalgia', val: scaleNostalgia }
                            ].map((sc) => `
                              <div class="bg-[#FAF9F5] p-2.5 rounded-xl border border-[#EAE8E1]">
                                <span class="block text-[11px] font-bold text-[#222222] mb-1.5">${sc.label} ${sc.val ? `(${sc.val}/5)` : ''}</span>
                                <div class="flex gap-1">
                                  ${[1, 2, 3, 4, 5].map((n) => `
                                    <button type="button" data-scale="${sc.id}" data-val="${n}" class="flex-1 py-1 rounded-md text-[11px] font-bold border ${sc.val === n ? 'bg-[#F6D978] border-[#C8A128] text-[#222222]' : 'bg-white border-[#EAE8E1] text-[#858585]'}">${n}</button>
                                  `).join('')}
                                </div>
                              </div>
                            `).join('')}
                          </div>

                          <div class="flex flex-wrap items-center gap-2">
                            <span class="text-xs font-semibold text-[#222222]">Would do again?</span>
                            ${['yes', 'maybe', 'no'].map((opt) => `
                              <button type="button" data-again="${opt}" class="px-3 py-1 rounded-lg text-xs font-semibold border capitalize ${wouldDoAgain === opt ? 'bg-[#222222] text-white border-[#222222]' : 'bg-[#FAF9F5] text-[#555555] border-[#EAE8E1]'}">${opt}</button>
                            `).join('')}
                          </div>

                          <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                            <div>
                              <label class="block text-[11px] font-semibold text-[#858585] mb-1">Who with</label>
                              <select id="ctx-companion" class="w-full px-2.5 py-1.5 rounded-lg border border-[#EAE8E1] bg-[#FAF9F5] text-xs">
                                <option value="">Not specified</option>
                                ${['Alone', 'With friends', 'With partner', 'With family', 'With strangers'].map((o) => `<option value="${o}" ${existingCtx.companion === o ? 'selected' : ''}>${o}</option>`).join('')}
                              </select>
                            </div>
                            <div>
                              <label class="block text-[11px] font-semibold text-[#858585] mb-1">Time of day</label>
                              <select id="ctx-time" class="w-full px-2.5 py-1.5 rounded-lg border border-[#EAE8E1] bg-[#FAF9F5] text-xs">
                                <option value="">Not specified</option>
                                ${['Dawn', 'Morning', 'Afternoon', 'Evening', 'Late night'].map((o) => `<option value="${o}" ${existingCtx.timeOfDay === o ? 'selected' : ''}>${o}</option>`).join('')}
                              </select>
                            </div>
                            <div>
                              <label class="block text-[11px] font-semibold text-[#858585] mb-1">Season</label>
                              <select id="ctx-season" class="w-full px-2.5 py-1.5 rounded-lg border border-[#EAE8E1] bg-[#FAF9F5] text-xs">
                                <option value="">Not specified</option>
                                ${['Spring', 'Summer', 'Monsoon / Rainy', 'Autumn', 'Winter'].map((o) => `<option value="${o}" ${existingCtx.season === o ? 'selected' : ''}>${o}</option>`).join('')}
                              </select>
                            </div>
                            <div class="col-span-2 sm:col-span-3">
                              <label class="block text-[11px] font-semibold text-[#858585] mb-1">Place / setting note</label>
                              <input type="text" id="ctx-place" value="${escapeHtml(existingCtx.place || '')}" placeholder="e.g. Kitchen counter at home, Marina Beach, overnight train..." class="w-full px-3 py-1.5 rounded-lg border border-[#EAE8E1] bg-[#FAF9F5] text-xs" />
                            </div>
                          </div>
                        </div>
                      ` : ''}
                    </div>

                    <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
                      <select id="rev-visibility" class="px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-semibold text-[#222222]">
                        <option value="public" ${(existingReview?.visibility || existingDiary?.visibility) !== 'private' ? 'selected' : ''}>Public entry</option>
                        <option value="private" ${(existingReview?.visibility || existingDiary?.visibility) === 'private' ? 'selected' : ''}>Private journal only</option>
                      </select>

                      <div class="flex items-center gap-2">
                        <button type="button" onclick="window.Sensoory.closeModal()" class="px-4 py-2.5 rounded-xl text-xs font-semibold text-[#858585] hover:text-[#222222]">Cancel</button>
                        <button type="submit" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm transition shadow-sm">
                          ${existingReview ? 'Update Review' : existingDiary ? 'Update Diary Entry' : 'Save Log'}
                        </button>
                      </div>
                    </div>
                  </form>
                `}
              </div>
            </div>
          `;
          lucide.createIcons();

          // Experience search picker if opened without preselected experience
          const pickSearch = document.getElementById('log-exp-search');
          if (pickSearch) {
            const bindPickers = () => {
              document.querySelectorAll('[data-pick-exp]').forEach((btn) => {
                btn.onclick = () => {
                  chosenExpId = btn.dataset.pickExp;
                  const rec = getUserExpRecord(chosenExpId);
                  if (rec.rating) selectedRating = rec.rating;
                  isFavourite = rec.favourite;
                  draw();
                };
              });
            };
            bindPickers();
            pickSearch.oninput = (ev) => {
              const matches = searchExperiences(ev.target.value).slice(0, 14);
              const box = document.getElementById('log-exp-results');
              if (box) {
                box.innerHTML = matches.length === 0
                  ? `<p class="text-xs text-[#858585] text-center py-4">No matching experiences found.</p>`
                  : matches.map((e) => `
                    <button type="button" data-pick-exp="${e.id}" class="w-full flex items-center justify-between gap-3 p-2.5 rounded-xl border border-[#EAE8E1] hover:border-[#222222] hover:bg-[#FAF9F5] text-left transition">
                      <span class="text-sm font-semibold text-[#222222] truncate">${escapeHtml(e.title)}</span>
                      <span class="text-[11px] text-[#858585] shrink-0">${escapeHtml((e.categories || [])[0] || '')}</span>
                    </button>
                  `).join('');
                bindPickers();
              }
            };
            return;
          }

          // Bind interactive modal controls
          const occFirst = document.getElementById('occ-first');
          const occAgain = document.getElementById('occ-again');
          const favBtn = document.getElementById('log-fav-btn');
          const ctxToggle = document.getElementById('toggle-context-btn');
          if (occFirst) occFirst.onclick = () => { isRepeat = false; draw(); };
          if (occAgain) occAgain.onclick = () => { isRepeat = true; draw(); };
          if (favBtn) favBtn.onclick = () => { isFavourite = !isFavourite; draw(); };
          if (ctxToggle) ctxToggle.onclick = () => { showContext = !showContext; draw(); };

          root.querySelectorAll('[data-rate]').forEach((b) => {
            b.onclick = () => { selectedRating = Number(b.dataset.rate); draw(); };
          });
          root.querySelectorAll('[data-scale]').forEach((b) => {
            b.onclick = () => {
              const k = b.dataset.scale;
              const v = Number(b.dataset.val);
              if (k === 'pleasure') scalePleasure = scalePleasure === v ? 0 : v;
              if (k === 'intensity') scaleIntensity = scaleIntensity === v ? 0 : v;
              if (k === 'nostalgia') scaleNostalgia = scaleNostalgia === v ? 0 : v;
              draw();
            };
          });
          root.querySelectorAll('[data-again]').forEach((b) => {
            b.onclick = () => { wouldDoAgain = wouldDoAgain === b.dataset.again ? '' : b.dataset.again; draw(); };
          });
          root.querySelectorAll('[data-prompt]').forEach((b) => {
            b.onclick = () => {
              const ta = document.getElementById('rev-content');
              if (ta) {
                const cur = ta.value.trim();
                ta.value = cur ? `${cur}\n\n${b.dataset.prompt} ` : `${b.dataset.prompt} `;
                ta.focus();
              }
            };
          });

          const form = document.getElementById('review-form');
          form.onsubmit = async (e) => {
            e.preventDefault();
            const title = document.getElementById('rev-title').value.trim();
            const content = document.getElementById('rev-content').value.trim();
            const dateExperienced = document.getElementById('rev-date').value;
            const visibility = document.getElementById('rev-visibility').value;

            const context = {
              companion: document.getElementById('ctx-companion')?.value || existingCtx.companion || '',
              timeOfDay: document.getElementById('ctx-time')?.value || existingCtx.timeOfDay || '',
              season: document.getElementById('ctx-season')?.value || existingCtx.season || '',
              place: document.getElementById('ctx-place')?.value?.trim() || existingCtx.place || ''
            };
            const scales = {
              pleasure: scalePleasure || null,
              intensity: scaleIntensity || null,
              nostalgia: scaleNostalgia || null,
              wouldDoAgain: wouldDoAgain || ''
            };

            // 1. Update rating & Tried / Favourite state
            const ratingDocId = `${state.user.uid}_${chosenExpId}`;
            const ratingPayload = { id: ratingDocId, userId: state.user.uid, experienceId: chosenExpId, rating: selectedRating, updatedAt: Date.now() };
            state.ratings = [...state.ratings.filter((r) => r.id !== ratingDocId), ratingPayload];

            const uePayload = {
              id: ratingDocId,
              userId: state.user.uid,
              experienceId: chosenExpId,
              tried: true,
              wantToTry: false,
              favourite: isFavourite,
              rating: selectedRating,
              updatedAt: Date.now()
            };
            state.userExperiences[ratingDocId] = uePayload;
            if (firebaseReady) {
              try {
                await setDoc(pubDoc('ratings', ratingDocId), ratingPayload);
                await setDoc(pubDoc('userExperiences', ratingDocId), uePayload);
              } catch (err) {}
            }

            // 2. Save written review if text was entered (or editing an existing review)
            let savedReviewId = existingReview?.id || null;
            if (content || existingReview) {
              const revPayload = {
                userId: state.user.uid,
                username: state.userProfile?.username || state.user.displayName || 'member',
                userAvatar: state.userProfile?.avatar || (state.userProfile?.username || 'U').slice(0, 2).toUpperCase(),
                experienceId: chosenExpId,
                rating: selectedRating,
                title,
                content: content || title || `Rated ${selectedRating.toFixed(1)}★`,
                dateExperienced,
                isRepeat,
                isFavourite,
                visibility,
                scales,
                context,
                likes: existingReview ? existingReview.likes || [] : [],
                createdAt: existingReview ? existingReview.createdAt : Date.now(),
                updatedAt: Date.now()
              };

              if (existingReview) {
                state.reviews = state.reviews.map((r) => (r.id === existingReview.id ? { ...r, ...revPayload } : r));
                if (firebaseReady) { try { await updateDoc(pubDoc('reviews', existingReview.id), revPayload); } catch (err) {} }
              } else {
                savedReviewId = `rev-${Date.now()}`;
                state.reviews = [{ id: savedReviewId, ...revPayload }, ...state.reviews];
                if (firebaseReady) { try { await setDoc(pubDoc('reviews', savedReviewId), revPayload); } catch (err) {} }
              }
            }

            // 3. Save dated Diary Entry (P1.3)
            if (dateExperienced) {
              const diaryId = existingDiary?.id || `diary-${Date.now()}`;
              const diaryPayload = {
                id: diaryId,
                userId: state.user.uid,
                username: state.userProfile?.username || 'member',
                experienceId: chosenExpId,
                dateExperienced,
                rating: selectedRating,
                isRepeat,
                isFavourite,
                reviewId: savedReviewId,
                note: content,
                visibility,
                scales,
                context,
                createdAt: existingDiary ? existingDiary.createdAt : Date.now(),
                updatedAt: Date.now()
              };
              state.diaryEntries = [diaryPayload, ...state.diaryEntries.filter((d) => d.id !== diaryId)];
              if (firebaseReady) { try { await setDoc(pubDoc('diaryEntries', diaryId), diaryPayload); } catch (err) {} }
            }

            // 4. Record activity event if public
            if (visibility === 'public' && exp) {
              await recordActivityEvent({
                type: content ? 'review' : 'diary_log',
                experienceId: chosenExpId,
                reviewId: savedReviewId,
                targetTitle: exp.title,
                rating: selectedRating,
                isRepeat
              });
            }

            closeModal();
            render();
            showToast(content ? 'Review & diary entry saved!' : 'Logged to your diary!');
          };
        };

        draw();
      }, previewText);
    }

    // P0.4, Suggest / Add Experience Modal with Live Duplicate Check + Review Queue
    function openAddExperienceModal(prefillName = '') {
      requireMemberAction(() => {
        const root = document.getElementById('modal-root');
        const isAdmin = isAdminUser();

        root.innerHTML = `
          <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Suggest a new experience" onclick="if(event.target===this) window.Sensoory.closeModal()">
            <div class="bg-white rounded-3xl max-w-xl w-full p-6 sm:p-8 shadow-float border border-[#EAE8E1] max-h-[90vh] overflow-y-auto">
              <div class="flex items-start justify-between gap-4 mb-4">
                <div>
                  <span class="text-xs font-bold uppercase tracking-wider text-[#6A5308] bg-[#FDF7DF] px-2.5 py-0.5 rounded-full border border-[#F6D978]">
                    ${isAdmin ? 'Add Canonical Experience' : 'Suggest an Experience'}
                  </span>
                  <h2 class="font-display font-bold text-2xl text-[#222222] mt-1.5">Contribute to the archive</h2>
                  <p class="text-xs text-[#858585] mt-1">
                    ${isAdmin ? 'Admin entries are published immediately.' : 'We check for duplicates first so every experience has one clean canonical page.'}
                  </p>
                </div>
                <button type="button" onclick="window.Sensoory.closeModal()" class="p-2 rounded-full hover:bg-[#FAF9F5] text-[#858585]" aria-label="Close modal">
                  <i data-lucide="x" class="w-5 h-5"></i>
                </button>
              </div>

              <form id="add-exp-form" class="space-y-4">
                <div>
                  <label for="new-exp-title" class="block text-xs font-semibold text-[#222222] mb-1">Experience Name</label>
                  <input type="text" id="new-exp-title" required minlength="4" maxlength="100" value="${escapeHtml(prefillName)}" placeholder="e.g. Listening to Rain on a Tin Roof" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-sm focus:outline-none" />
                </div>

                <!-- Live "Is it one of these?" duplicate detection -->
                <div id="duplicate-check-box" class="hidden rounded-xl border border-[#E6C04D] bg-[#FDF7DF] p-3.5">
                  <p class="text-xs font-bold text-[#6A5308] mb-2">Is it one of these existing experiences?</p>
                  <div id="duplicate-matches" class="space-y-2"></div>
                </div>

                <div>
                  <label for="new-exp-desc" class="block text-xs font-semibold text-[#222222] mb-1">Short Description</label>
                  <textarea id="new-exp-desc" required minlength="12" maxlength="320" rows="3" placeholder="What happens during this experience, and what makes it distinct?" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-sm focus:outline-none"></textarea>
                </div>

                <div>
                  <label class="block text-xs font-semibold text-[#222222] mb-1.5">Categories (choose 1-3)</label>
                  <div class="flex flex-wrap gap-1.5">
                    ${CATEGORIES.map((cat, idx) => `
                      <label class="cursor-pointer">
                        <input type="checkbox" name="exp-cat" value="${escapeHtml(cat)}" class="peer sr-only" ${idx === 0 ? 'checked' : ''} />
                        <span class="inline-block px-3 py-1 rounded-full text-xs font-medium border border-[#EAE8E1] bg-[#FAF9F5] text-[#555555] peer-checked:bg-[#F6D978] peer-checked:border-[#C8A128] peer-checked:text-[#222222] transition">
                          ${escapeHtml(cat)}
                        </span>
                      </label>
                    `).join('')}
                  </div>
                </div>

                <div>
                  <label for="new-exp-tags" class="block text-xs font-semibold text-[#222222] mb-1">Tags <span class="font-normal text-[#858585]">(optional, comma-separated)</span></label>
                  <input type="text" id="new-exp-tags" placeholder="e.g. calm, rain, childhood" class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs focus:outline-none focus:border-[#222222]" />
                </div>

                <!-- Custom Cover Image: Device Gallery Upload OR Public URL -->
                <div class="p-3.5 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] space-y-2.5">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-xs font-semibold text-[#222222]">Cover Image <span class="font-normal text-[#858585]">(optional)</span></span>
                    <span id="new-exp-local-meta" class="text-[11px] font-semibold text-emerald-700"></span>
                  </div>
                  <div id="new-exp-preview-wrap" class="hidden relative rounded-xl overflow-hidden border border-[#EAE8E1] h-32 bg-white">
                    <img id="new-exp-preview-img" src="" alt="Selected cover preview" class="w-full h-full object-cover" />
                    <button type="button" id="new-exp-clear-file" class="absolute top-2 right-2 px-2 py-1 rounded-lg bg-[#222222]/85 text-white text-[11px] font-bold hover:bg-black">Remove</button>
                  </div>
                  <div class="flex flex-wrap items-center gap-2">
                    <label class="cursor-pointer inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222] transition">
                      <i data-lucide="image-plus" class="w-3.5 h-3.5"></i>
                      <span>Upload from Gallery</span>
                      <input type="file" id="new-exp-file" accept="image/*" class="hidden" />
                    </label>
                    <input type="url" id="new-exp-img" placeholder="Or paste public https:// image URL" class="flex-1 min-w-[180px] px-3 py-2 rounded-xl border border-[#EAE8E1] bg-white text-xs focus:outline-none focus:border-[#222222]" />
                  </div>
                  <p class="text-[11px] text-[#858585] leading-snug">
                    Gallery uploads are compressed and saved on <strong>this device's storage</strong> (no cloud quota used). Visitors on other devices see the default artwork unless you paste a public image URL.
                  </p>
                </div>

                <div class="flex justify-end gap-2.5 pt-2">
                  <button type="button" onclick="window.Sensoory.closeModal()" class="px-4 py-2.5 rounded-xl text-sm font-medium text-[#858585] hover:text-[#222222]">Cancel</button>
                  <button type="submit" class="px-6 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm transition shadow-sm">
                    ${isAdmin ? 'Publish Experience' : 'Submit Suggestion'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        `;
        lucide.createIcons();

        const titleInput = document.getElementById('new-exp-title');
        const dupBox = document.getElementById('duplicate-check-box');
        const dupMatchesEl = document.getElementById('duplicate-matches');

        const checkDuplicates = () => {
          const val = titleInput.value.trim();
          if (val.length < 3) { dupBox.classList.add('hidden'); return; }
          const matches = searchExperiences(val).slice(0, 3);
          if (matches.length > 0) {
            dupBox.classList.remove('hidden');
            dupMatchesEl.innerHTML = matches.map((m) => `
              <div class="flex items-center justify-between gap-2 bg-white rounded-lg px-3 py-2 border border-[#EAE8E1]">
                <div class="min-w-0">
                  <p class="text-xs font-bold text-[#222222] truncate">${escapeHtml(m.title)}</p>
                  <p class="text-[11px] text-[#858585] truncate">${escapeHtml((m.categories || []).join(' · '))}</p>
                </div>
                <button type="button" onclick="window.Sensoory.closeModal(); window.Sensoory.navigate('experience-detail', { experienceId: '${m.id}' })" class="shrink-0 px-2.5 py-1 rounded-lg bg-[#222222] text-white text-xs font-semibold hover:bg-black">
                  Open this
                </button>
              </div>
            `).join('');
          } else {
            dupBox.classList.add('hidden');
          }
        };

        titleInput.addEventListener('input', checkDuplicates);
        if (prefillName) checkDuplicates();

        let pendingCompressedCover = null;
        const fileInp = document.getElementById('new-exp-file');
        const previewWrap = document.getElementById('new-exp-preview-wrap');
        const previewImg = document.getElementById('new-exp-preview-img');
        const localMeta = document.getElementById('new-exp-local-meta');
        const clearFileBtn = document.getElementById('new-exp-clear-file');

        if (fileInp) {
          fileInp.onchange = async (ev) => {
            const f = ev.target.files?.[0];
            if (!f) return;
            try {
              localMeta.textContent = 'Compressing...';
              pendingCompressedCover = await compressImageFile(f, { maxW: 960, maxH: 640, square: false, quality: 0.78 });
              previewImg.src = pendingCompressedCover.previewUrl;
              previewWrap.classList.remove('hidden');
              localMeta.textContent = `Saved locally (${formatBytes(pendingCompressedCover.sizeBytes)})`;
            } catch (err) {
              pendingCompressedCover = null;
              localMeta.textContent = '';
              showToast(err?.message || 'Could not load image', 'error');
            }
          };
        }
        if (clearFileBtn) {
          clearFileBtn.onclick = () => {
            pendingCompressedCover = null;
            if (fileInp) fileInp.value = '';
            previewWrap.classList.add('hidden');
            previewImg.src = '';
            localMeta.textContent = '';
          };
        }

        document.getElementById('add-exp-form').onsubmit = async (e) => {
          e.preventDefault();
          const title = titleInput.value.trim();
          const description = document.getElementById('new-exp-desc').value.trim();
          const imageUrl = document.getElementById('new-exp-img').value.trim();
          const tags = (document.getElementById('new-exp-tags').value || '')
            .split(',').map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 6);
          const selectedCats = Array.from(document.querySelectorAll('input[name="exp-cat"]:checked')).map((el) => el.value).slice(0, 3);
          const categories = selectedCats.length > 0 ? selectedCats : ['Everyday life'];

          // Prevent exact duplicate titles
          const exact = state.experiences.find((ex) => normalizeTitleKey(ex.title) === normalizeTitleKey(title) && ex.status !== 'merged' && ex.status !== 'removed' && ex.status !== 'deleted');
          if (exact) {
            closeModal();
            showToast('That experience already exists, opening its canonical page!');
            navigate('experience-detail', { experienceId: exact.id });
            return;
          }

          const newId = `exp-${slugify(title)}-${Date.now().toString(36)}`;
          const newExp = {
            id: newId,
            title,
            slug: slugify(title),
            description,
            categories,
            tags,
            artKey: '',
            imageUrl,
            createdBy: state.userProfile?.username || 'member',
            createdByUid: state.user.uid,
            status: isAdmin ? 'approved' : 'pending',
            createdAt: Date.now()
          };

          if (pendingCompressedCover) {
            try {
              await saveLocalMediaRecord(`exp:${newId}`, pendingCompressedCover, 'experience', title);
            } catch (err) {
              showToast('Experience saved, but device image failed: ' + (err?.message || ''), 'error');
            }
          }

          state.experiences = [newExp, ...state.experiences];
          if (firebaseReady) {
            try { await setDoc(pubDoc('experiences', newId), newExp); } catch (err) {}
          }
          closeModal();
          if (isAdmin) {
            showToast(`Published "${title}" to the canonical archive!`);
            navigate('experience-detail', { experienceId: newId });
          } else {
            showToast(`Thanks! "${title}" was submitted to the editorial review queue.`);
            render();
          }
        };
      }, 'Sign in to suggest a new experience for the Sensoory archive.');
    }

    function openAddToListModal(experienceId) {
      const canonicalId = resolveCanonicalExpId(experienceId);
      const exp = state.experiences.find((e) => e.id === canonicalId);
      if (!exp) return;

      requireMemberAction(() => {
        const root = document.getElementById('modal-root');

        const draw = () => {
          const myLists = state.lists.filter((l) => l.userId === state.user.uid);
          root.innerHTML = `
            <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Add to list" onclick="if(event.target===this) window.Sensoory.closeModal()">
              <div class="bg-white rounded-3xl max-w-md w-full p-6 shadow-float border border-[#EAE8E1] max-h-[88vh] overflow-y-auto">
                <div class="flex items-start justify-between gap-3 mb-4">
                  <div>
                    <h3 class="font-display font-bold text-lg text-[#222222]">Save to a List</h3>
                    <p class="text-xs text-[#858585] mt-0.5">${escapeHtml(exp.title)}</p>
                  </div>
                  <button type="button" onclick="window.Sensoory.closeModal()" class="p-1.5 rounded-full hover:bg-[#FAF9F5] text-[#858585]" aria-label="Close modal">
                    <i data-lucide="x" class="w-4 h-4"></i>
                  </button>
                </div>

                <div class="space-y-2 mb-5">
                  ${myLists.length === 0
                    ? `<p class="text-xs text-[#858585] bg-[#FAF9F5] p-3.5 rounded-xl border border-[#EAE8E1]">You haven't created any lists yet. Start one below!</p>`
                    : myLists.map((lst) => {
                        const included = (lst.experienceIds || []).map(resolveCanonicalExpId).includes(canonicalId);
                        return `
                          <button type="button" data-list-toggle="${lst.id}" class="w-full flex items-center justify-between gap-3 p-3 rounded-xl border transition text-left ${
                            included ? 'border-[#D8B43C] bg-[#FDF7DF]' : 'border-[#EAE8E1] hover:bg-[#FAF9F5]'
                          }">
                            <div class="min-w-0">
                              <p class="text-sm font-semibold text-[#222222] truncate">${escapeHtml(lst.title)}</p>
                              <p class="text-[11px] text-[#858585]">${pluralize((lst.experienceIds || []).length, 'experience')} · ${lst.visibility}</p>
                            </div>
                            <span class="px-2.5 py-1 rounded-lg text-xs font-bold shrink-0 ${included ? 'bg-[#222222] text-white' : 'bg-[#EAE8E1] text-[#222222]'}">
                              ${included ? 'Added ✓' : '+ Add'}
                            </span>
                          </button>
                        `;
                      }).join('')}
                </div>

                <form id="quick-list-form" class="pt-4 border-t border-[#EAE8E1] space-y-2.5">
                  <label for="quick-list-title" class="block text-xs font-semibold text-[#222222]">Or create a new list with this experience</label>
                  <div class="flex gap-2">
                    <input type="text" id="quick-list-title" required minlength="3" maxlength="80" placeholder="e.g. Rainy Afternoon Comforts" class="flex-1 px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs focus:outline-none focus:border-[#222222]" />
                    <button type="submit" class="px-4 py-2 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">Create</button>
                  </div>
                </form>
              </div>
            </div>
          `;
          lucide.createIcons();

          root.querySelectorAll('[data-list-toggle]').forEach((btn) => {
            btn.onclick = async () => {
              const listId = btn.dataset.listToggle;
              const target = state.lists.find((l) => l.id === listId);
              if (!target) return;
              const cur = (target.experienceIds || []).map(resolveCanonicalExpId);
              const exists = cur.includes(canonicalId);
              const next = exists ? cur.filter((id) => id !== canonicalId) : [...cur, canonicalId];
              await updateListExperiences(listId, next);
              if (!exists) {
                await recordActivityEvent({ type: 'list_add', listId, experienceId: canonicalId, targetTitle: `${exp.title} → ${target.title}` });
              }
              showToast(exists ? `Removed from "${target.title}"` : `Added to "${target.title}"`);
              draw();
            };
          });

          document.getElementById('quick-list-form').onsubmit = async (e) => {
            e.preventDefault();
            const title = document.getElementById('quick-list-title').value.trim();
            if (!isValidListTitle(title)) {
              showToast('Please enter a clear, descriptive list title (at least 3 characters).', 'error');
              return;
            }
            const newListId = `list-${Date.now()}`;
            const newList = {
              id: newListId,
              userId: state.user.uid,
              username: state.userProfile?.username || 'member',
              title,
              description: '',
              visibility: 'public',
              ranked: false,
              tags: [],
              experienceIds: [canonicalId],
              likes: [],
              createdAt: Date.now(),
              updatedAt: Date.now()
            };
            state.lists = [newList, ...state.lists];
            if (firebaseReady) { try { await setDoc(pubDoc('lists', newListId), newList); } catch (err) {} }
            await recordActivityEvent({ type: 'list_created', listId: newListId, targetTitle: title });
            showToast(`Created "${title}" with this experience!`);
            draw();
          };
        };

        draw();
      }, `Sign in to save "${exp.title}" to a custom list.`);
    }

    function openCreateListModal() {
      requireMemberAction(() => {
        const root = document.getElementById('modal-root');
        let selectedIds = [];

        const drawSelectedPills = () => {
          const box = document.getElementById('new-list-picked');
          if (!box) return;
          if (selectedIds.length === 0) {
            box.innerHTML = `<p class="text-[11px] text-[#858585]">Add at least 1 experience to publish publicly (or save as private draft).</p>`;
            return;
          }
          box.innerHTML = selectedIds.map((id) => {
            const ex = state.experiences.find((e) => e.id === id);
            return `
              <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FDF7DF] border border-[#F6D978] text-xs font-semibold text-[#222222]">
                ${escapeHtml(ex?.title || id)}
                <button type="button" data-remove-pick="${id}" class="text-[#6A5308] hover:text-red-600 font-bold" aria-label="Remove">×</button>
              </span>
            `;
          }).join('');
          box.querySelectorAll('[data-remove-pick]').forEach((b) => {
            b.onclick = () => {
              selectedIds = selectedIds.filter((x) => x !== b.dataset.removePick);
              drawSelectedPills();
            };
          });
        };

        root.innerHTML = `
          <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Create a list" onclick="if(event.target===this) window.Sensoory.closeModal()">
            <div class="bg-white rounded-3xl max-w-lg w-full p-6 sm:p-7 shadow-float border border-[#EAE8E1] max-h-[90vh] overflow-y-auto">
              <div class="flex items-start justify-between gap-3 mb-4">
                <div>
                  <h2 class="font-display font-bold text-xl text-[#222222]">Create a Curated List</h2>
                  <p class="text-xs text-[#858585] mt-0.5">Group experiences by mood, memory, place, or bucket list.</p>
                </div>
                <button type="button" onclick="window.Sensoory.closeModal()" class="p-1.5 rounded-full hover:bg-[#FAF9F5] text-[#858585]" aria-label="Close modal">
                  <i data-lucide="x" class="w-4 h-4"></i>
                </button>
              </div>

              <form id="create-list-form" class="space-y-4">
                <div>
                  <label for="list-title-input" class="block text-xs font-semibold text-[#222222] mb-1">List Title</label>
                  <input type="text" id="list-title-input" required minlength="3" maxlength="80" placeholder="e.g. 10 Small Joys That Fix a Bad Day" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-sm focus:outline-none" />
                </div>
                <div>
                  <label for="list-desc-input" class="block text-xs font-semibold text-[#222222] mb-1">Description</label>
                  <textarea id="list-desc-input" rows="2" maxlength="260" placeholder="What ties these experiences together?" class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-sm focus:outline-none"></textarea>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label for="list-vis-input" class="block text-xs font-semibold text-[#222222] mb-1">Visibility</label>
                    <select id="list-vis-input" class="w-full px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-semibold">
                      <option value="public">Public (requires ≥1 experience)</option>
                      <option value="private">Private (only you)</option>
                    </select>
                  </div>
                  <div>
                    <label for="list-tags-input" class="block text-xs font-semibold text-[#222222] mb-1">Tags <span class="font-normal text-[#858585]">(optional)</span></label>
                    <input type="text" id="list-tags-input" placeholder="e.g. calm, summer, solo" class="w-full px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs" />
                  </div>
                </div>

                <label class="flex items-center gap-2 text-xs font-semibold text-[#222222] cursor-pointer">
                  <input type="checkbox" id="list-ranked-input" class="rounded border-[#EAE8E1] accent-[#222222]" />
                  <span>Ranked list (numbered 1, 2, 3… and reorderable)</span>
                </label>

                <div class="space-y-2 pt-2 border-t border-[#EAE8E1]">
                  <label for="list-exp-search" class="block text-xs font-semibold text-[#222222]">Add starting experiences</label>
                  <input type="text" id="list-exp-search" placeholder="Search experiences to include..." class="w-full px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs focus:outline-none focus:border-[#222222]" />
                  <div id="list-exp-suggestions" class="max-h-32 overflow-y-auto space-y-1"></div>
                  <div id="new-list-picked" class="flex flex-wrap gap-1.5 pt-1"></div>
                </div>

                <div id="create-list-error" class="hidden text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg p-2.5"></div>

                <div class="flex justify-end gap-2 pt-2">
                  <button type="button" onclick="window.Sensoory.closeModal()" class="px-4 py-2 rounded-xl text-sm text-[#858585]">Cancel</button>
                  <button type="submit" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm">Create List</button>
                </div>
              </form>
            </div>
          </div>
        `;
        lucide.createIcons();
        drawSelectedPills();

        const expSearch = document.getElementById('list-exp-search');
        const sugBox = document.getElementById('list-exp-suggestions');
        const renderSugs = (q) => {
          const hits = (q.trim() ? searchExperiences(q) : state.experiences.filter((e) => e.isEditorial)).slice(0, 6);
          sugBox.innerHTML = hits.map((e) => `
            <button type="button" data-add-pick="${e.id}" class="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#FAF9F5] border border-[#EAE8E1] text-left text-xs">
              <span class="font-medium text-[#222222] truncate">${escapeHtml(e.title)}</span>
              <span class="text-[11px] font-bold text-[#6A5308] shrink-0">${selectedIds.includes(e.id) ? 'Added ✓' : '+ Add'}</span>
            </button>
          `).join('');
          sugBox.querySelectorAll('[data-add-pick]').forEach((b) => {
            b.onclick = () => {
              const id = b.dataset.addPick;
              if (!selectedIds.includes(id)) selectedIds.push(id);
              drawSelectedPills();
              renderSugs(expSearch.value);
            };
          });
        };
        renderSugs('');
        expSearch.oninput = (ev) => renderSugs(ev.target.value);

        document.getElementById('create-list-form').onsubmit = async (e) => {
          e.preventDefault();
          const errBox = document.getElementById('create-list-error');
          errBox.classList.add('hidden');
          const title = document.getElementById('list-title-input').value.trim();
          const description = document.getElementById('list-desc-input').value.trim();
          const visibility = document.getElementById('list-vis-input').value;
          const ranked = document.getElementById('list-ranked-input').checked;
          const tags = (document.getElementById('list-tags-input').value || '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 5);

          if (!isValidListTitle(title)) {
            errBox.textContent = 'Please enter a meaningful list title (at least 3 characters).';
            errBox.classList.remove('hidden');
            return;
          }
          if (visibility === 'public' && selectedIds.length === 0) {
            errBox.textContent = 'Add at least 1 experience before publishing a public list, or switch visibility to Private.';
            errBox.classList.remove('hidden');
            return;
          }

          const newListId = `list-${Date.now()}`;
          const newList = {
            id: newListId,
            userId: state.user.uid,
            username: state.userProfile?.username || 'member',
            title,
            description,
            visibility,
            ranked,
            tags,
            experienceIds: [...selectedIds],
            likes: [],
            createdAt: Date.now(),
            updatedAt: Date.now()
          };
          state.lists = [newList, ...state.lists];
          if (firebaseReady) { try { await setDoc(pubDoc('lists', newListId), newList); } catch (err) {} }
          if (visibility === 'public') {
            await recordActivityEvent({ type: 'list_created', listId: newListId, targetTitle: title });
          }
          closeModal();
          showToast('List created!');
          navigate('list-detail', { listId: newListId });
        };
      }, 'Sign in to create and share your own curated lists.');
    }

    // P1.2, Favourite Four Picker & Reorder Modal
    function openFavouriteFourModal() {
      requireMemberAction(() => {
        const root = document.getElementById('modal-root');
        let picks = [...(state.userProfile?.favouriteFour || [])].map(resolveCanonicalExpId).slice(0, 4);

        const draw = (searchVal = '') => {
          const matches = searchVal.trim()
            ? searchExperiences(searchVal).slice(0, 12)
            : state.experiences.filter(isPublicExperience)
                .sort((a, b) => {
                  const aRec = getUserExpRecord(a.id);
                  const bRec = getUserExpRecord(b.id);
                  return (bRec.favourite ? 2 : bRec.tried ? 1 : 0) - (aRec.favourite ? 2 : aRec.tried ? 1 : 0);
                })
                .slice(0, 12);

          root.innerHTML = `
            <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Choose Favourite Four" onclick="if(event.target===this) window.Sensoory.closeModal()">
              <div class="bg-white rounded-3xl max-w-xl w-full p-6 sm:p-7 shadow-float border border-[#EAE8E1] max-h-[90vh] overflow-y-auto">
                <div class="flex items-start justify-between gap-3 mb-4">
                  <div>
                    <h2 class="font-display font-bold text-xl text-[#222222]">Choose Your Favourite Four</h2>
                    <p class="text-xs text-[#858585] mt-0.5">The four human experiences that best define your taste, showcased at the top of your profile.</p>
                  </div>
                  <button type="button" onclick="window.Sensoory.closeModal()" class="p-1.5 rounded-full hover:bg-[#FAF9F5] text-[#858585]" aria-label="Close modal">
                    <i data-lucide="x" class="w-4 h-4"></i>
                  </button>
                </div>

                <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-5">
                  ${[0, 1, 2, 3].map((slot) => {
                    const exp = picks[slot] ? state.experiences.find((e) => e.id === picks[slot]) : null;
                    if (!exp) {
                      return `<div class="h-28 rounded-2xl border-2 border-dashed border-[#EAE8E1] bg-[#FAF9F5] flex flex-col items-center justify-center text-center p-2 text-[11px] text-[#858585]">Slot ${slot + 1}<br/>Empty</div>`;
                    }
                    return `
                      <div class="rounded-2xl border border-[#F6D978] bg-[#FDF7DF] overflow-hidden flex flex-col">
                        <div class="h-14 overflow-hidden">${renderExperienceCover(exp, 'h-14')}</div>
                        <div class="p-2 flex-1 flex flex-col justify-between gap-1">
                          <p class="text-[11px] font-bold text-[#222222] line-clamp-2 leading-tight">${escapeHtml(exp.title)}</p>
                          <div class="flex items-center justify-between gap-1 pt-1">
                            <button type="button" data-f4-move="${slot}:-1" ${slot === 0 ? 'disabled' : ''} class="text-[10px] px-1.5 py-0.5 rounded bg-white border border-[#EAE8E1] disabled:opacity-30">←</button>
                            <button type="button" data-f4-move="${slot}:1" ${slot === picks.length - 1 ? 'disabled' : ''} class="text-[10px] px-1.5 py-0.5 rounded bg-white border border-[#EAE8E1] disabled:opacity-30">→</button>
                            <button type="button" data-f4-del="${slot}" class="text-[10px] px-1.5 py-0.5 rounded bg-white border border-[#EAE8E1] text-red-600 font-bold">×</button>
                          </div>
                        </div>
                      </div>
                    `;
                  }).join('')}
                </div>

                <div class="space-y-2.5">
                  <input type="text" id="f4-search" value="${escapeHtml(searchVal)}" placeholder="Search experiences to add to your Favourite Four..." class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs focus:outline-none focus:border-[#222222]" />
                  <div class="max-h-52 overflow-y-auto space-y-1.5">
                    ${matches.map((e) => {
                      const picked = picks.includes(e.id);
                      return `
                        <button type="button" data-f4-pick="${e.id}" class="w-full flex items-center justify-between gap-3 p-2 rounded-xl border text-left transition ${picked ? 'border-[#C8A128] bg-[#FDF7DF]' : 'border-[#EAE8E1] hover:bg-[#FAF9F5]'}">
                          <span class="text-xs font-semibold text-[#222222] truncate">${escapeHtml(e.title)}</span>
                          <span class="text-[11px] font-bold shrink-0 ${picked ? 'text-[#6A5308]' : 'text-[#858585]'}">${picked ? 'Selected ✓' : picks.length >= 4 ? 'Full' : '+ Pick'}</span>
                        </button>
                      `;
                    }).join('')}
                  </div>
                </div>

                <div class="flex justify-end gap-2 pt-5 mt-4 border-t border-[#EAE8E1]">
                  <button type="button" onclick="window.Sensoory.closeModal()" class="px-4 py-2 text-xs font-semibold text-[#858585]">Cancel</button>
                  <button type="button" id="f4-save-btn" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">Save Favourite Four</button>
                </div>
              </div>
            </div>
          `;
          lucide.createIcons();

          const inp = document.getElementById('f4-search');
          if (inp) {
            inp.oninput = (ev) => {
              const v = ev.target.value;
              draw(v);
              const nextInp = document.getElementById('f4-search');
              if (nextInp) { nextInp.focus(); nextInp.setSelectionRange(v.length, v.length); }
            };
          }
          root.querySelectorAll('[data-f4-del]').forEach((b) => {
            b.onclick = () => { picks.splice(Number(b.dataset.f4Del), 1); draw(inp?.value || ''); };
          });
          root.querySelectorAll('[data-f4-move]').forEach((b) => {
            b.onclick = () => {
              const [s, d] = b.dataset.f4Move.split(':').map(Number);
              const t = s + d;
              if (t >= 0 && t < picks.length) { [picks[s], picks[t]] = [picks[t], picks[s]]; draw(inp?.value || ''); }
            };
          });
          root.querySelectorAll('[data-f4-pick]').forEach((b) => {
            b.onclick = () => {
              const id = b.dataset.f4Pick;
              if (picks.includes(id)) picks = picks.filter((x) => x !== id);
              else if (picks.length < 4) picks.push(id);
              else showToast('Remove one slot first to swap in another experience.');
              draw(inp?.value || '');
            };
          });
          document.getElementById('f4-save-btn').onclick = async () => {
            if (state.userProfile) {
              state.userProfile = { ...state.userProfile, favouriteFour: [...picks] };
              state.usersMap[state.user.uid] = state.userProfile;
            }
            if (firebaseReady) {
              try { await updateDoc(pubDoc('users', state.user.uid), { favouriteFour: [...picks] }); } catch (e) {}
            }
            closeModal();
            render();
            showToast('Favourite Four updated!');
          };
        };

        draw('');
      }, 'Sign in to showcase your Favourite Four experiences on your profile.');
    }

    // P1.8, Under-2-Minute Skippable Taste Profile Onboarding Modal
    // =========================================================================
    // GUIDED FIRST-RUN ONBOARDING (3 screens max, skippable, single scroll container, sticky footer)
    // =========================================================================
    function openGuidedFirstRun(preselectExpId = null) {
      const root = document.getElementById('modal-root');
      const starterItems = [
        { id: 'exp-turning-over-your-pillow-to-the-cold-side', short: 'Cold pillow at night' },
        { id: 'exp-thunderstorm-indoors', short: 'Rain while safe inside' },
        { id: 'exp-laughing-until-your-stomach-hurts-with-old-friends', short: 'Laughing like a child' },
        { id: 'exp-drinking-ice-cold-water-at-3-am', short: 'Cold water at 3 AM' },
        { id: 'exp-smelling-rain-on-hot-asphalt-petrichor', short: 'First rain on warm road' },
        { id: 'exp-hand-in-rice', short: 'Putting your hand in rice' }
      ].filter((it) => state.experiences.some((e) => e.id === it.id));

      let step = 1;
      let rateId = preselectExpId || (starterItems[0] && starterItems[0].id) || 'exp-hand-in-rice';
      let pickedRating = 0;
      let favPicks = preselectExpId ? [preselectExpId] : [];

      const saveGuestProgress = () => {
        if (rateId && pickedRating > 0) {
          const cur = state.guestActions[rateId] || {};
          state.guestActions[rateId] = { ...cur, tried: true, rating: pickedRating, updatedAt: Date.now() };
        }
        favPicks.slice(0, 4).forEach((fid) => {
          const cur = state.guestActions[fid] || {};
          state.guestActions[fid] = { ...cur, favourite: true, updatedAt: Date.now() };
        });
        saveGuestStore(state.guestActions);
      };

      const renderStep = () => {
        const rateExp = state.experiences.find((e) => e.id === rateId);
        const rateShort = (starterItems.find((s) => s.id === rateId) || {}).short || (rateExp ? rateExp.title : 'This feeling');
        let body = '';
        let footer = '';

        if (step === 1) {
          body = `
            <div class="space-y-3 text-center">
              <h3 class="font-display font-extrabold text-xl text-[#222222]">Try rating one feeling</h3>
              <p class="text-sm font-semibold text-[#555555] line-clamp-2">${escapeHtml(rateShort)}</p>
              <div class="flex items-center justify-center gap-2 py-4">
                ${[1, 2, 3, 4, 5].map((n) => `
                  <button type="button" data-star="${n}" aria-label="Rate ${n} stars" class="w-12 h-12 rounded-2xl border text-2xl transition active:scale-95 ${pickedRating >= n ? 'bg-[#F6D978] border-[#C8A128] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#C4C0B2]'}">★</button>
                `).join('')}
              </div>
              <p class="text-xs text-[#858585]">${pickedRating ? `You gave it ${pickedRating} out of 5 stars.` : 'Tap a star to try it. No account needed.'}</p>
            </div>
          `;
          footer = `
            <button type="button" id="gf-next-1" class="w-full py-3 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm transition">Continue</button>
          `;
        } else if (step === 2) {
          body = `
            <div class="space-y-3">
              <div class="text-center">
                <h3 class="font-display font-extrabold text-xl text-[#222222]">Pick 4 feelings you love</h3>
                <p class="text-xs text-[#858585] mt-1">${favPicks.length} of 4 chosen</p>
              </div>
              <div class="grid grid-cols-2 gap-2.5">
                ${starterItems.map((it) => {
                  const sel = favPicks.includes(it.id);
                  return `
                    <button type="button" data-fav-id="${it.id}" class="text-left p-3.5 rounded-2xl border min-h-[68px] flex items-center transition active:scale-95 ${sel ? 'bg-[#FDF7DF] border-[#222222] font-bold' : 'bg-[#FAF9F5] border-[#EAE8E1] hover:border-[#222222]'}">
                      <span class="font-display text-xs text-[#222222] leading-snug line-clamp-2">${escapeHtml(it.short)}</span>
                    </button>
                  `;
                }).join('')}
              </div>
            </div>
          `;
          footer = `
            <button type="button" id="gf-next-2" class="w-full py-3 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm transition">Continue</button>
          `;
        } else {
          body = `
            <div class="space-y-4 text-center py-2">
              <div class="w-12 h-12 mx-auto rounded-2xl bg-[#FDF7DF] border border-[#F6D978] flex items-center justify-center text-xl">✨</div>
              <h3 class="font-display font-extrabold text-xl text-[#222222]">Your board is ready</h3>
              <p class="text-sm text-[#666666] leading-relaxed">We saved your first choices on this device. You can keep exploring right away, or create a free account later to keep your board forever.</p>
            </div>
          `;
          footer = `
            <div class="space-y-2 w-full">
              <button type="button" id="gf-explore" class="w-full py-3 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm transition">Explore feelings</button>
              <button type="button" id="gf-signup" class="w-full py-2.5 rounded-xl border border-[#EAE8E1] text-xs font-semibold text-[#555555] hover:text-[#222222]">Save to a free account</button>
            </div>
          `;
        }

        root.innerHTML = `
          <div class="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" onclick="if(event.target===this) window.Sensoory.closeModal()">
            <div class="bg-white rounded-t-3xl sm:rounded-3xl max-w-md w-full max-h-[90dvh] flex flex-col shadow-float border border-[#EAE8E1] overflow-hidden">
              <div class="flex items-center justify-between px-6 pt-5 pb-3 border-b border-[#EAE8E1] shrink-0">
                <span class="text-xs font-bold uppercase tracking-wider text-[#6A5308]">Step ${step} of 3</span>
                <button type="button" onclick="window.Sensoory.closeModal()" class="text-xs font-semibold text-[#858585] hover:text-[#222222] px-2 py-1">Skip</button>
              </div>
              <div class="px-6 py-5 overflow-y-auto flex-1">${body}</div>
              <div class="px-6 py-4 border-t border-[#EAE8E1] bg-white shrink-0 sticky bottom-0">${footer}</div>
            </div>
          </div>
        `;
        lucide.createIcons();

        root.querySelectorAll('[data-star]').forEach((btn) => {
          btn.onclick = () => {
            pickedRating = Number(btn.dataset.star);
            saveGuestProgress();
            motionDiagnostics.lastStarPop = pickedRating;
            root.querySelectorAll('[data-star]').forEach((sBtn) => {
              const sv = Number(sBtn.dataset.star);
              const filled = pickedRating >= sv;
              sBtn.classList.toggle('bg-[#F6D978]', filled);
              sBtn.classList.toggle('border-[#C8A128]', filled);
              sBtn.classList.toggle('text-[#222222]', filled);
              sBtn.classList.toggle('bg-[#FAF9F5]', !filled);
              sBtn.classList.toggle('border-[#EAE8E1]', !filled);
              sBtn.classList.toggle('text-[#C4C0B2]', !filled);
              if (filled && !prefersReducedMotion()) {
                setTimeout(() => replayMotionClass(sBtn, 'sensoory-star-pop', 360), (sv - 1) * 32);
              }
            });
            const statusP = btn.closest('.space-y-3')?.querySelector('p.text-xs');
            if (statusP) {
              statusP.textContent = `You gave it ${pickedRating} out of 5 stars.`;
              replayMotionClass(statusP, 'sensoory-msg-enter', 280);
            }
          };
        });
        root.querySelectorAll('[data-fav-id]').forEach((btn) => {
          btn.onclick = () => {
            const id = btn.dataset.favId;
            if (favPicks.includes(id)) favPicks = favPicks.filter((x) => x !== id);
            else if (favPicks.length < 4) favPicks = [...favPicks, id];
            saveGuestProgress();
            renderStep();
          };
        });
        const n1 = document.getElementById('gf-next-1');
        if (n1) n1.onclick = () => { saveGuestProgress(); step = 2; renderStep(); };
        const n2 = document.getElementById('gf-next-2');
        if (n2) n2.onclick = () => { saveGuestProgress(); step = 3; renderStep(); };
        const ex = document.getElementById('gf-explore');
        if (ex) ex.onclick = () => { saveGuestProgress(); closeModal(); navigate('experiences'); };
        const su = document.getElementById('gf-signup');
        if (su) su.onclick = () => { saveGuestProgress(); closeModal(); openAuthModal('signup'); };
      };
      renderStep();
    }

    function openOnboardingModal() {
      const root = document.getElementById('modal-root');
      let step = 1;
      let pickedCats = [...(state.userProfile?.favouriteCategories || [])];
      let pickedFavFour = [...(state.userProfile?.favouriteFour || [])];

      const draw = () => {
        const onboardExps = ONBOARDING_EXPERIENCE_IDS
          .map((id) => state.experiences.find((e) => e.id === id))
          .filter(Boolean);
        const suggestedMembers = getRealMembersList()
          .filter((m) => !isSignedInMember() || m.id !== state.user.uid)
          .slice(0, 6);

        root.innerHTML = `
          <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Taste profile onboarding" onclick="if(event.target===this) window.Sensoory.closeModal()">
            <div class="bg-white rounded-3xl max-w-2xl w-full p-6 sm:p-8 shadow-float border border-[#EAE8E1] max-h-[92vh] overflow-y-auto">
              <div class="flex items-center justify-between gap-3 mb-4">
                <div class="flex items-center gap-2">
                  ${[1, 2, 3, 4].map((n) => `<span class="h-1.5 w-8 rounded-full ${step >= n ? 'bg-[#F6D978]' : 'bg-[#EAE8E1]'}"></span>`).join('')}
                  <span class="text-[11px] font-bold text-[#858585] ml-1">Step ${step} of 4</span>
                </div>
                <button type="button" onclick="window.Sensoory.closeModal()" class="text-xs font-semibold text-[#858585] hover:text-[#222222]">Skip for now</button>
              </div>

              ${step === 1 ? `
                <h2 class="font-display font-extrabold text-2xl text-[#222222]">What kinds of moments draw you in?</h2>
                <p class="text-sm text-[#858585] mt-1 mb-5">Pick a few favourite categories so we can tailor your discovery feed.</p>
                <div class="flex flex-wrap gap-2 mb-6">
                  ${CATEGORIES.map((cat) => {
                    const active = pickedCats.includes(cat);
                    return `
                      <button type="button" data-ob-cat="${escapeHtml(cat)}" class="px-3.5 py-2 rounded-xl text-xs font-semibold border transition ${
                        active ? 'bg-[#F6D978] border-[#C8A128] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#555555] hover:border-[#222222]'
                      }">${escapeHtml(cat)}</button>
                    `;
                  }).join('')}
                </div>
              ` : step === 2 ? `
                <h2 class="font-display font-extrabold text-2xl text-[#222222]">Have you felt these 10 experiences?</h2>
                <p class="text-sm text-[#858585] mt-1 mb-4">Tap Tried, Want, or a star score to seed your taste profile right away.</p>
                <div class="space-y-2.5 max-h-[52vh] overflow-y-auto pr-1 mb-5">
                  ${onboardExps.map((exp) => {
                    const rec = getUserExpRecord(exp.id);
                    return `
                      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1]">
                        <div class="min-w-0">
                          <p class="text-sm font-bold text-[#222222] truncate">${escapeHtml(exp.title)}</p>
                          <p class="text-[11px] text-[#858585] truncate">${escapeHtml((exp.categories || [])[0] || '')}</p>
                        </div>
                        <div class="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button type="button" data-ob-tried="${exp.id}" class="px-2.5 py-1 rounded-lg text-xs font-semibold border ${rec.tried ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-white border-[#EAE8E1] text-[#555555]'}">${rec.tried ? 'Tried ✓' : 'Tried'}</button>
                          <button type="button" data-ob-want="${exp.id}" class="px-2.5 py-1 rounded-lg text-xs font-semibold border ${rec.wantToTry ? 'bg-[#FDF7DF] border-[#F6D978] text-[#6A5308]' : 'bg-white border-[#EAE8E1] text-[#555555]'}">${rec.wantToTry ? 'Saved ✓' : 'Want'}</button>
                          ${[3, 4, 5].map((r) => `
                            <button type="button" data-ob-rate="${exp.id}:${r}" class="px-2 py-1 rounded-lg text-xs font-bold border ${rec.rating === r ? 'bg-[#F6D978] border-[#C8A128] text-[#222222]' : 'bg-white border-[#EAE8E1] text-[#555555]'}">${r}★</button>
                          `).join('')}
                        </div>
                      </div>
                    `;
                  }).join('')}
                </div>
              ` : step === 3 ? `
                <h2 class="font-display font-extrabold text-2xl text-[#222222]">Pick your Favourite Four (optional)</h2>
                <p class="text-sm text-[#858585] mt-1 mb-4">Choose up to 4 signature experiences to pin at the top of your profile.</p>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[50vh] overflow-y-auto mb-5">
                  ${onboardExps.map((exp) => {
                    const picked = pickedFavFour.includes(exp.id);
                    return `
                      <button type="button" data-ob-f4="${exp.id}" class="flex items-center justify-between gap-2.5 p-3 rounded-xl border text-left transition ${picked ? 'border-[#C8A128] bg-[#FDF7DF]' : 'border-[#EAE8E1] bg-[#FAF9F5] hover:border-[#222222]'}">
                        <span class="text-xs font-bold text-[#222222] truncate">${escapeHtml(exp.title)}</span>
                        <span class="text-[11px] font-bold shrink-0 ${picked ? 'text-[#6A5308]' : 'text-[#858585]'}">${picked ? '♥ Picked' : '+ Pin'}</span>
                      </button>
                    `;
                  }).join('')}
                </div>
              ` : `
                <h2 class="font-display font-extrabold text-2xl text-[#222222]">Follow explorers with similar taste</h2>
                <p class="text-sm text-[#858585] mt-1 mb-4">Follow real Sensoory members to see their ratings and reviews in your Following feed.</p>
                ${suggestedMembers.length === 0 ? `
                  <div class="p-6 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] text-center text-xs text-[#858585] mb-5">
                    You're one of the earliest explorers here! Invite friends to join and search their @username anytime.
                  </div>
                ` : `
                  <div class="space-y-2 mb-5">
                    ${suggestedMembers.map((m) => {
                      const isF = isSignedInMember() && (state.userProfile?.following || []).includes(m.id);
                      return `
                        <div class="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1]">
                          <div class="flex items-center gap-2.5 min-w-0">
                            ${renderUserAvatar(m, 'w-8 h-8', 'rounded-full', 'text-xs')}
                            <div class="min-w-0">
                              <p class="text-xs font-bold text-[#222222] truncate">@${escapeHtml(m.username)}</p>
                              <p class="text-[11px] text-[#858585] truncate">${escapeHtml(m.bio || 'Sensoory explorer')}</p>
                            </div>
                          </div>
                          <button type="button" data-ob-follow="${m.id}" class="px-3 py-1.5 rounded-lg text-xs font-bold ${isF ? 'bg-[#EAE8E1] text-[#222222]' : 'bg-[#F6D978] text-[#222222]'}">${isF ? 'Following ✓' : 'Follow'}</button>
                        </div>
                      `;
                    }).join('')}
                  </div>
                `}
              `}

              <div class="flex items-center justify-between gap-3 pt-4 border-t border-[#EAE8E1]">
                <button type="button" id="ob-back" class="px-4 py-2 rounded-xl text-xs font-semibold text-[#858585] hover:text-[#222222] ${step === 1 ? 'invisible' : ''}">← Back</button>
                <div class="flex items-center gap-2">
                  ${step < 4
                    ? `<button type="button" id="ob-next" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">Continue →</button>`
                    : `<button type="button" id="ob-finish" class="px-5 py-2.5 rounded-xl bg-[#222222] hover:bg-black text-white font-display font-bold text-xs">
                        ${isSignedInMember() ? 'Finish & Go to Feed' : 'Save Taste Profile →'}
                      </button>`}
                </div>
              </div>
            </div>
          </div>
        `;
        lucide.createIcons();

        root.querySelectorAll('[data-ob-cat]').forEach((b) => {
          b.onclick = () => {
            const c = b.dataset.obCat;
            pickedCats = pickedCats.includes(c) ? pickedCats.filter((x) => x !== c) : [...pickedCats, c];
            draw();
          };
        });
        root.querySelectorAll('[data-ob-tried]').forEach((b) => {
          b.onclick = async () => { await toggleTried(b.dataset.obTried); draw(); };
        });
        root.querySelectorAll('[data-ob-want]').forEach((b) => {
          b.onclick = async () => { await toggleWantToTry(b.dataset.obWant); draw(); };
        });
        root.querySelectorAll('[data-ob-rate]').forEach((b) => {
          b.onclick = async () => {
            const [eid, r] = b.dataset.obRate.split(':');
            await setExperienceRating(eid, Number(r));
            draw();
          };
        });
        root.querySelectorAll('[data-ob-f4]').forEach((b) => {
          b.onclick = () => {
            const id = b.dataset.obF4;
            if (pickedFavFour.includes(id)) pickedFavFour = pickedFavFour.filter((x) => x !== id);
            else if (pickedFavFour.length < 4) pickedFavFour.push(id);
            draw();
          };
        });
        root.querySelectorAll('[data-ob-follow]').forEach((b) => {
          b.onclick = async () => { await toggleFollowUser(b.dataset.obFollow); draw(); };
        });

        const backBtn = document.getElementById('ob-back');
        const nextBtn = document.getElementById('ob-next');
        const finBtn = document.getElementById('ob-finish');
        if (backBtn) backBtn.onclick = () => { if (step > 1) { step--; draw(); } };
        if (nextBtn) nextBtn.onclick = () => { step++; draw(); };
        if (finBtn) {
          finBtn.onclick = async () => {
            if (!isSignedInMember()) {
              closeModal();
              openAuthModal('signup', 'Create your free account to save your taste profile and ratings permanently.');
              return;
            }
            if (state.userProfile) {
              state.userProfile = {
                ...state.userProfile,
                favouriteCategories: pickedCats,
                favouriteFour: pickedFavFour.length > 0 ? pickedFavFour : (state.userProfile.favouriteFour || [])
              };
              state.usersMap[state.user.uid] = state.userProfile;
              if (firebaseReady) {
                try {
                  await updateDoc(pubDoc('users', state.user.uid), {
                    favouriteCategories: state.userProfile.favouriteCategories,
                    favouriteFour: state.userProfile.favouriteFour
                  });
                } catch (e) {}
              }
            }
            closeModal();
            showToast('Your Sensoory taste profile is ready!');
            navigate('home');
          };
        }
      };

      draw();
    }

    function openReportModal(targetType, targetId, label) {
      requireMemberAction(() => {
        const root = document.getElementById('modal-root');
        root.innerHTML = `
          <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Report content" onclick="if(event.target===this) window.Sensoory.closeModal()">
            <div class="bg-white rounded-3xl max-w-md w-full p-6 shadow-float border border-[#EAE8E1]">
              <h3 class="font-display font-bold text-lg text-[#222222] mb-1">Report ${escapeHtml(targetType)}</h3>
              <p class="text-xs text-[#858585] mb-4">Flagging "${escapeHtml(label)}" for admin moderation review.</p>
              <form id="report-form" class="space-y-3.5">
                <div>
                  <label for="report-reason" class="block text-xs font-semibold text-[#222222] mb-1">Reason</label>
                  <select id="report-reason" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm">
                    <option value="Duplicate experience">Duplicate experience</option>
                    <option value="Spam or irrelevant content">Spam or irrelevant content</option>
                    <option value="Abusive or unsafe content">Abusive or unsafe content</option>
                    <option value="Inaccurate description">Inaccurate description</option>
                    <option value="Other issue">Other issue</option>
                  </select>
                </div>
                <div>
                  <label for="report-note" class="block text-xs font-semibold text-[#222222] mb-1">Details <span class="font-normal text-[#858585]">(optional, helps admin act faster)</span></label>
                  <textarea id="report-note" rows="3" maxlength="400" placeholder="e.g. Duplicate of 'Watching a Thunderstorm from Indoors', or explain what looks wrong..." class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs focus:outline-none focus:border-[#222222]"></textarea>
                </div>
                <div class="flex justify-end gap-2">
                  <button type="button" onclick="window.Sensoory.closeModal()" class="px-4 py-2 text-sm text-[#858585]">Cancel</button>
                  <button type="submit" class="px-5 py-2 rounded-xl bg-[#222222] text-white font-semibold text-sm">Submit Report</button>
                </div>
              </form>
            </div>
          </div>
        `;
        document.getElementById('report-form').onsubmit = async (e) => {
          e.preventDefault();
          const reason = document.getElementById('report-reason').value;
          const note = (document.getElementById('report-note')?.value || '').trim();
          const payload = {
            targetType,
            targetId,
            label,
            reason,
            note,
            reportedBy: state.user.uid,
            reportedByUsername: state.userProfile?.username || 'member',
            status: 'open',
            createdAt: Date.now()
          };
          state.reports = [{ id: `rep-${Date.now()}`, ...payload }, ...state.reports];
          if (firebaseReady) { try { await addDoc(pubCol('reports'), payload); } catch (err) {} }
          closeModal();
          showToast('Report submitted. Thank you for keeping Sensoory trustworthy.');
        };
      }, 'Sign in to submit a moderation report.');
    }

    // Quick Gallery Photo Uploader for any Experience Cover or Own Profile Picture (device-local IndexedDB)
    function triggerDeviceImageUpload(kind, targetId, label = '') {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = 'image/*';
      inp.style.display = 'none';
      document.body.appendChild(inp);

      inp.onchange = async (ev) => {
        const file = ev.target.files?.[0];
        inp.remove();
        if (!file) return;
        try {
          showToast('Compressing & saving to this device...');
          const isAvatar = kind === 'avatar';
          const compressed = await compressImageFile(file, isAvatar
            ? { maxW: 320, maxH: 320, square: true, quality: 0.82 }
            : { maxW: 960, maxH: 640, square: false, quality: 0.78 }
          );
          const key = isAvatar ? `avatar:${targetId}` : `exp:${resolveCanonicalExpId(targetId)}`;
          await saveLocalMediaRecord(key, compressed, kind, label || targetId);
          render();
          showToast(isAvatar
            ? `Profile picture saved on this device (${formatBytes(compressed.sizeBytes)})`
            : `Custom cover saved on this device (${formatBytes(compressed.sizeBytes)})`
          );
        } catch (err) {
          showToast(err?.message || 'Could not save image on this device.', 'error');
        }
      };

      inp.click();
    }

    async function removeDeviceImage(kind, targetId) {
      const key = kind === 'avatar' ? `avatar:${targetId}` : `exp:${resolveCanonicalExpId(targetId)}`;
      await deleteLocalMediaRecord(key);
      render();
      showToast(kind === 'avatar' ? 'Profile picture removed from this device' : 'Custom cover removed, default artwork restored');
    }

    // WhatsApp-style Device Storage Manager
    function openStorageManagerModal() {
      const root = document.getElementById('modal-root');
      const draw = () => {
        const info = getLocalMediaStats();
        root.innerHTML = `
          <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Device storage manager" onclick="if(event.target===this) window.Sensoory.closeModal()">
            <div class="bg-white rounded-3xl max-w-lg w-full p-6 shadow-float border border-[#EAE8E1] max-h-[90vh] overflow-y-auto space-y-4">
              <div class="flex items-start justify-between gap-3">
                <div>
                  <h3 class="font-display font-bold text-lg text-[#222222]">Device Photo Storage</h3>
                  <p class="text-xs text-[#858585] mt-0.5">All gallery uploads are compressed and stored locally on this device, zero cloud storage used.</p>
                </div>
                <button type="button" onclick="window.Sensoory.closeModal()" class="p-1.5 rounded-full hover:bg-[#FAF9F5] text-[#858585]" aria-label="Close modal">
                  <i data-lucide="x" class="w-4 h-4"></i>
                </button>
              </div>

              <div class="bg-[#FDF7DF] border border-[#F6D978] rounded-2xl p-4 flex items-center justify-between gap-3">
                <div>
                  <p class="text-[11px] font-bold uppercase tracking-wider text-[#6A5308]">Stored on This Device</p>
                  <p class="font-display font-extrabold text-2xl text-[#222222] mt-0.5">${formatBytes(info.totalBytes)}</p>
                  <p class="text-xs text-[#6A5308]">${pluralize(info.count, 'custom image')}</p>
                </div>
                ${info.count > 0 ? `
                  <button type="button" id="clear-all-media-btn" class="px-3.5 py-2 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs font-bold hover:bg-red-100">
                    Clear All
                  </button>
                ` : ''}
              </div>

              ${info.count === 0 ? `
                <div class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-2xl p-6 text-center text-xs text-[#858585]">
                  No custom photos saved on this device yet. Upload a profile picture in <strong>Edit Profile</strong> or add a cover photo on any experience page.
                </div>
              ` : `
                <div class="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                  ${info.items.map((item) => {
                    const url = state.localMediaUrls[item.key] || '';
                    return `
                      <div class="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1]">
                        <div class="flex items-center gap-3 min-w-0">
                          <img src="${escapeHtml(url)}" alt="" class="w-12 h-12 rounded-lg object-cover border border-[#EAE8E1] shrink-0 bg-white" />
                          <div class="min-w-0">
                            <p class="text-xs font-bold text-[#222222] truncate">${escapeHtml(item.label || item.key)}</p>
                            <p class="text-[11px] text-[#858585]">${item.kind === 'avatar' ? 'Profile picture' : 'Experience cover'} · ${formatBytes(item.sizeBytes)}</p>
                          </div>
                        </div>
                        <button type="button" data-del-media="${escapeHtml(item.key)}" class="p-2 rounded-lg border border-[#EAE8E1] bg-white hover:bg-red-50 text-red-600 shrink-0" title="Delete from device">
                          <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                        </button>
                      </div>
                    `;
                  }).join('')}
                </div>
              `}
            </div>
          </div>
        `;
        lucide.createIcons();

        root.querySelectorAll('[data-del-media]').forEach((b) => {
          b.onclick = async () => {
            await deleteLocalMediaRecord(b.dataset.delMedia);
            render();
            draw();
            showToast('Removed image from device storage');
          };
        });
        const clearBtn = document.getElementById('clear-all-media-btn');
        if (clearBtn) {
          clearBtn.onclick = async () => {
            if (!window.confirm('Remove all custom uploaded photos from this device?')) return;
            await clearAllLocalMediaRecords();
            render();
            draw();
            showToast('Device photo storage cleared');
          };
        }
      };
      draw();
    }

    // ADMIN, Full Edit Modal for any Experience (canonical seed OR user-submitted)
    function openAdminEditExperienceModal(expId, resolveReportId = null) {
      if (!isAdminUser()) { showToast('Admin access required', 'error'); return; }
      const canonicalId = resolveCanonicalExpId(expId);
      const exp = state.experiences.find((e) => e.id === canonicalId);
      if (!exp) { showToast('Experience not found', 'error'); return; }

      const root = document.getElementById('modal-root');
      const localUrl = getLocalExperienceImageUrl(exp.id);
      const tagsStr = Array.isArray(exp.tags) ? exp.tags.join(', ') : '';

      root.innerHTML = `
        <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/55 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Admin edit experience" onclick="if(event.target===this) window.Sensoory.closeModal()">
          <div class="bg-white rounded-3xl max-w-xl w-full p-6 sm:p-7 shadow-float border border-[#F6D978] max-h-[92vh] overflow-y-auto">
            <div class="flex items-start justify-between gap-3 mb-4">
              <div>
                <span class="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-[#222222] text-[#F6D978]">
                  <i data-lucide="shield" class="w-3 h-3"></i> Admin Editor
                </span>
                <h2 class="font-display font-bold text-xl text-[#222222] mt-1.5">Edit Experience</h2>
                <p class="text-[11px] font-mono text-[#858585] mt-0.5">${escapeHtml(exp.id)}</p>
              </div>
              <button type="button" onclick="window.Sensoory.closeModal()" class="p-1.5 rounded-full hover:bg-[#FAF9F5] text-[#858585]" aria-label="Close modal">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>

            <form id="admin-edit-exp-form" class="space-y-4">
              <div>
                <label class="block text-xs font-semibold text-[#222222] mb-1">Title</label>
                <input type="text" id="ae-title" required minlength="3" maxlength="120" value="${escapeHtml(exp.title)}" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-sm focus:outline-none" />
              </div>

              <div>
                <label class="block text-xs font-semibold text-[#222222] mb-1">Description</label>
                <textarea id="ae-desc" required minlength="8" maxlength="500" rows="3" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-sm focus:outline-none">${escapeHtml(exp.description)}</textarea>
              </div>

              <div>
                <label class="block text-xs font-semibold text-[#222222] mb-1.5">Categories (1-3)</label>
                <div class="flex flex-wrap gap-1.5">
                  ${CATEGORIES.map((cat) => `
                    <label class="cursor-pointer">
                      <input type="checkbox" name="ae-cat" value="${escapeHtml(cat)}" class="peer sr-only" ${(exp.categories || []).includes(cat) ? 'checked' : ''} />
                      <span class="inline-block px-3 py-1 rounded-full text-xs font-medium border border-[#EAE8E1] bg-[#FAF9F5] text-[#555555] peer-checked:bg-[#F6D978] peer-checked:border-[#C8A128] peer-checked:text-[#222222] transition">${escapeHtml(cat)}</span>
                    </label>
                  `).join('')}
                </div>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label class="block text-xs font-semibold text-[#222222] mb-1">Tags (comma-separated)</label>
                  <input type="text" id="ae-tags" value="${escapeHtml(tagsStr)}" class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs" />
                </div>
                <div>
                  <label class="block text-xs font-semibold text-[#222222] mb-1">Status</label>
                  <select id="ae-status" class="w-full px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-semibold">
                    <option value="approved" ${exp.status === 'approved' || !exp.status ? 'selected' : ''}>Approved (Live)</option>
                    <option value="pending" ${exp.status === 'pending' ? 'selected' : ''}>Pending Review</option>
                    <option value="removed" ${exp.status === 'removed' || exp.status === 'deleted' ? 'selected' : ''}>Removed (Hidden)</option>
                  </select>
                </div>
              </div>

              <div class="p-3.5 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] space-y-2.5">
                <label class="block text-xs font-semibold text-[#222222]">Official Public Cover URL <span class="font-normal text-[#858585]">(visible on ALL devices)</span></label>
                <input type="url" id="ae-img" value="${escapeHtml(exp.imageUrl || '')}" placeholder="https://... (leave empty for default artwork)" class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-white text-xs focus:outline-none focus:border-[#222222]" />
                <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button type="button" id="ae-device-upload" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]">
                    <i data-lucide="image-plus" class="w-3.5 h-3.5"></i>
                    <span>${localUrl ? 'Replace My Device Photo' : 'Upload My Device Photo'}</span>
                  </button>
                  ${localUrl ? `<button type="button" id="ae-device-clear" class="text-xs font-semibold text-red-600 hover:underline">Clear device photo</button>` : ''}
                </div>
                <p class="text-[11px] text-[#858585]">Device photos are stored locally on this device only.</p>
              </div>

              <label class="flex items-center gap-2 text-xs font-semibold text-[#222222] cursor-pointer">
                <input type="checkbox" id="ae-editorial" ${exp.isEditorial ? 'checked' : ''} class="rounded accent-[#222222]" />
                <span>Feature as <strong>Editor's Pick</strong></span>
              </label>

              ${resolveReportId ? `
                <label class="flex items-center gap-2 text-xs font-semibold text-emerald-700 cursor-pointer bg-emerald-50 border border-emerald-200 rounded-xl p-2.5">
                  <input type="checkbox" id="ae-resolve-rep" checked class="rounded accent-emerald-700" />
                  <span>Mark linked report as Resolved after saving</span>
                </label>
              ` : ''}

              <div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#EAE8E1]">
                <button type="button" onclick="window.Sensoory.openRemoveExperienceModal('${exp.id}', '${escapeJsAttr(resolveReportId || '')}')" class="px-3.5 py-2 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs font-bold hover:bg-red-100">
                  Remove Experience
                </button>
                <div class="flex gap-2">
                  <button type="button" onclick="window.Sensoory.closeModal()" class="px-4 py-2 text-xs font-semibold text-[#858585]">Cancel</button>
                  <button type="submit" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">Save Changes</button>
                </div>
              </div>
            </form>
          </div>
        </div>
      `;
      lucide.createIcons();

      const devUp = document.getElementById('ae-device-upload');
      if (devUp) devUp.onclick = () => triggerDeviceImageUpload('experience', exp.id, exp.title);
      const devClr = document.getElementById('ae-device-clear');
      if (devClr) devClr.onclick = async () => { await removeDeviceImage('experience', exp.id); openAdminEditExperienceModal(exp.id, resolveReportId); };

      document.getElementById('admin-edit-exp-form').onsubmit = async (e) => {
        e.preventDefault();
        const title = document.getElementById('ae-title').value.trim();
        const description = document.getElementById('ae-desc').value.trim();
        const imageUrl = document.getElementById('ae-img').value.trim();
        const status = document.getElementById('ae-status').value;
        const isEditorial = document.getElementById('ae-editorial').checked;
        const tags = (document.getElementById('ae-tags').value || '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 8);
        const selectedCats = Array.from(document.querySelectorAll('input[name="ae-cat"]:checked')).map((el) => el.value).slice(0, 3);
        const categories = selectedCats.length > 0 ? selectedCats : (exp.categories || ['Everyday life']);

        const patch = {
          id: exp.id,
          slug: exp.slug || slugify(title),
          title,
          description,
          categories,
          tags,
          imageUrl,
          isEditorial,
          status,
          adminEdited: true,
          updatedAt: Date.now()
        };

        state.experiences = state.experiences.map((item) => (item.id === exp.id ? { ...item, ...patch } : item));
        const logEntry = { actor: state.userProfile?.username || 'admin', action: 'edit_experience', detail: `${title} (${exp.id})`, createdAt: Date.now() };
        state.auditLogs = [{ id: `aud-${Date.now()}`, ...logEntry }, ...state.auditLogs];

        if (firebaseReady) {
          try {
            await setDoc(pubDoc('experiences', exp.id), patch, { merge: true });
            await addDoc(pubCol('auditLogs'), logEntry);
          } catch (err) {
            showToast('Save failed: ' + (err?.message || 'Permission denied'), 'error');
            return;
          }
        }

        if (resolveReportId && document.getElementById('ae-resolve-rep')?.checked) {
          await resolveReportWithNote(resolveReportId, `Edited experience "${title}"`);
        }

        closeModal();
        render();
        showToast('Experience updated for all users!');
      };
    }

    // ADMIN, Remove / Hide Experience Modal (works for BOTH built-in 520 seeds AND custom docs!)
    function openRemoveExperienceModal(expId, resolveReportId = null) {
      if (!isAdminUser()) { showToast('Admin access required', 'error'); return; }
      const canonicalId = resolveCanonicalExpId(expId);
      const exp = state.experiences.find((e) => e.id === canonicalId);
      if (!exp) { showToast('Experience not found', 'error'); return; }
      const isSeedItem = SEED_EXPERIENCES.some((s) => s.id === exp.id);
      const root = document.getElementById('modal-root');

      root.innerHTML = `
        <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/55 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Remove experience" onclick="if(event.target===this) window.Sensoory.closeModal()">
          <div class="bg-white rounded-3xl max-w-md w-full p-6 shadow-float border border-red-200 space-y-4">
            <div class="flex items-start justify-between gap-3">
              <div>
                <span class="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-red-50 text-red-600 border border-red-200">Admin Removal</span>
                <h3 class="font-display font-bold text-lg text-[#222222] mt-1.5">Remove "${escapeHtml(exp.title)}"?</h3>
              </div>
              <button type="button" onclick="window.Sensoory.closeModal()" class="p-1.5 rounded-full hover:bg-[#FAF9F5] text-[#858585]" aria-label="Close modal">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>
            <p class="text-xs text-[#555555] leading-relaxed">
              Removing hides this experience from Home, Search, Archive, Lists, and Daily Experience for <strong>all visitors</strong>. You can restore it anytime from <strong>Admin Queue → Removed Experiences</strong>.
            </p>
            <div>
              <label class="block text-xs font-semibold text-[#222222] mb-1">Removal reason <span class="font-normal text-[#858585]">(saved in Audit Log)</span></label>
              <input type="text" id="rm-exp-reason" value="${resolveReportId ? 'Actioned from user report' : ''}" placeholder="e.g. Duplicate, inappropriate, spam..." class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs focus:outline-none focus:border-[#222222]" />
            </div>
            <div class="flex flex-col gap-2 pt-1">
              <button type="button" id="rm-soft-btn" class="w-full py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-display font-bold text-xs transition">
                Remove from Public Site (Reversible)
              </button>
              ${!isSeedItem ? `
                <button type="button" id="rm-perm-btn" class="w-full py-2.5 rounded-xl bg-red-50 border border-red-200 hover:bg-red-100 text-red-700 font-semibold text-xs transition">
                  Delete Permanently from Database
                </button>
              ` : ''}
              <button type="button" onclick="window.Sensoory.closeModal()" class="w-full py-2 text-xs font-semibold text-[#858585] hover:text-[#222222]">Cancel</button>
            </div>
          </div>
        </div>
      `;
      lucide.createIcons();

      document.getElementById('rm-soft-btn').onclick = async () => {
        const reason = (document.getElementById('rm-exp-reason')?.value || '').trim() || 'Removed by admin';
        const patch = {
          id: exp.id,
          title: exp.title,
          slug: exp.slug || slugify(exp.title),
          status: 'removed',
          removedAt: Date.now(),
          removedBy: state.userProfile?.username || state.user?.email || 'admin',
          removedReason: reason,
          adminEdited: true
        };
        state.experiences = state.experiences.map((item) => (item.id === exp.id ? { ...item, ...patch } : item));
        const logEntry = { actor: state.userProfile?.username || 'admin', action: 'remove_experience', detail: `${exp.title}, ${reason}`, createdAt: Date.now() };
        state.auditLogs = [{ id: `aud-${Date.now()}`, ...logEntry }, ...state.auditLogs];

        if (firebaseReady) {
          try {
            await setDoc(pubDoc('experiences', exp.id), patch, { merge: true });
            await addDoc(pubCol('auditLogs'), logEntry);
          } catch (err) {
            showToast('Could not remove experience: ' + (err?.message || 'Permission denied'), 'error');
            return;
          }
        }
        if (resolveReportId) {
          await resolveReportWithNote(resolveReportId, `Removed experience (${reason})`);
        }
        closeModal();
        showToast(`Removed "${exp.title}" from the public site`);
        if (state.route === 'experience-detail' && resolveCanonicalExpId(state.selectedExperienceId) === exp.id) {
          navigate('experiences');
        } else {
          render();
        }
      };

      const permBtn = document.getElementById('rm-perm-btn');
      if (permBtn) {
        permBtn.onclick = async () => {
          if (!window.confirm(`Permanently delete "${exp.title}"? This cannot be undone.`)) return;
          state.experiences = state.experiences.filter((item) => item.id !== exp.id);
          const logEntry = { actor: state.userProfile?.username || 'admin', action: 'delete_experience_permanent', detail: `${exp.title} (${exp.id})`, createdAt: Date.now() };
          state.auditLogs = [{ id: `aud-${Date.now()}`, ...logEntry }, ...state.auditLogs];
          if (firebaseReady) {
            try {
              await deleteDoc(pubDoc('experiences', exp.id));
              await addDoc(pubCol('auditLogs'), logEntry);
            } catch (err) {
              showToast('Could not delete: ' + (err?.message || 'Permission denied'), 'error');
              return;
            }
          }
          if (resolveReportId) {
            await resolveReportWithNote(resolveReportId, 'Permanently deleted experience');
          }
          closeModal();
          showToast(`Permanently deleted "${exp.title}"`);
          if (state.route === 'experience-detail') navigate('experiences');
          else render();
        };
      }
    }

    // ADMIN, Quick Merge Modal (pre-fills source duplicate)
    function openMergeModal(sourceExpId, resolveReportId = null) {
      if (!isAdminUser()) { showToast('Admin access required', 'error'); return; }
      const srcExp = state.experiences.find((e) => e.id === resolveCanonicalExpId(sourceExpId));
      if (!srcExp) return;
      const targets = state.experiences.filter((e) => isPublicExperience(e) && e.id !== srcExp.id);
      const root = document.getElementById('modal-root');

      root.innerHTML = `
        <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/55 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Merge duplicate experience" onclick="if(event.target===this) window.Sensoory.closeModal()">
          <div class="bg-white rounded-3xl max-w-lg w-full p-6 shadow-float border border-[#F6D978] space-y-4">
            <div class="flex items-start justify-between gap-3">
              <div>
                <span class="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-[#222222] text-[#F6D978]">Merge Duplicate</span>
                <h3 class="font-display font-bold text-lg text-[#222222] mt-1.5">Retire "${escapeHtml(srcExp.title)}"</h3>
              </div>
              <button type="button" onclick="window.Sensoory.closeModal()" class="p-1.5 rounded-full hover:bg-[#FAF9F5] text-[#858585]" aria-label="Close modal">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>
            <p class="text-xs text-[#555555]">All ratings, reviews, diary logs, and list entries move cleanly to the canonical target below, and old links redirect automatically.</p>
            <input type="text" id="qm-filter" placeholder="Search canonical target..." class="w-full px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs" />
            <select id="qm-target" class="w-full px-3 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs">
              ${targets.map((e) => `<option value="${e.id}">${escapeHtml(e.title)}</option>`).join('')}
            </select>
            <div class="flex justify-end gap-2 pt-2">
              <button type="button" onclick="window.Sensoory.closeModal()" class="px-4 py-2 text-xs text-[#858585]">Cancel</button>
              <button type="button" id="qm-confirm" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">Merge Into Target</button>
            </div>
          </div>
        </div>
      `;
      lucide.createIcons();

      const fInp = document.getElementById('qm-filter');
      const sel = document.getElementById('qm-target');
      fInp.oninput = () => {
        const q = fInp.value.trim();
        const filtered = q ? searchExperiences(q, targets) : targets;
        sel.innerHTML = filtered.map((e) => `<option value="${e.id}">${escapeHtml(e.title)}</option>`).join('');
      };

      document.getElementById('qm-confirm').onclick = async () => {
        const tgtId = sel.value;
        if (!tgtId) { showToast('Select a canonical target', 'error'); return; }
        await performExperienceMerge(srcExp.id, tgtId);
        if (resolveReportId) {
          const tgt = state.experiences.find((e) => e.id === tgtId);
          await resolveReportWithNote(resolveReportId, `Merged into "${tgt?.title || tgtId}"`);
        }
        closeModal();
        navigate('experience-detail', { experienceId: tgtId });
      };
    }

    async function performExperienceMerge(srcId, tgtId) {
      if (!isAdminUser() || !srcId || !tgtId || srcId === tgtId) return;
      state.redirectAliases[srcId] = tgtId;
      state.reviews = state.reviews.map((r) => (r.experienceId === srcId ? { ...r, experienceId: tgtId } : r));
      state.ratings = state.ratings.map((r) => (r.experienceId === srcId ? { ...r, experienceId: tgtId } : r));
      state.diaryEntries = state.diaryEntries.map((d) => (d.experienceId === srcId ? { ...d, experienceId: tgtId } : d));
      state.lists = state.lists.map((l) => ({
        ...l,
        experienceIds: Array.from(new Set((l.experienceIds || []).map((id) => (id === srcId ? tgtId : id))))
      }));
      state.experiences = state.experiences.map((ex) => (ex.id === srcId ? { ...ex, status: 'merged', mergedInto: tgtId } : ex));

      const logEntry = {
        actor: state.userProfile?.username || 'admin',
        action: 'merge_experience',
        detail: `${srcId} → ${tgtId}`,
        createdAt: Date.now()
      };
      state.auditLogs = [{ id: `aud-${Date.now()}`, ...logEntry }, ...state.auditLogs];
      render();
      showToast('Duplicate entry merged & redirected to canonical experience');

      if (firebaseReady) {
        try {
          await setDoc(pubDoc('experiences', srcId), { status: 'merged', mergedInto: tgtId, adminEdited: true, updatedAt: Date.now() }, { merge: true });
          await addDoc(pubCol('auditLogs'), logEntry);
        } catch (err) {}
      }
    }

    // ADMIN, Edit Any List Modal
    function openAdminEditListModal(listId) {
      if (!isAdminUser()) return;
      const lst = state.lists.find((l) => l.id === listId);
      if (!lst) return;
      const root = document.getElementById('modal-root');

      root.innerHTML = `
        <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/55 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Admin edit list" onclick="if(event.target===this) window.Sensoory.closeModal()">
          <div class="bg-white rounded-3xl max-w-md w-full p-6 shadow-float border border-[#F6D978] space-y-4">
            <div class="flex items-start justify-between">
              <div>
                <span class="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-[#222222] text-[#F6D978]">Admin List Control</span>
                <h3 class="font-display font-bold text-lg text-[#222222] mt-1">Edit List</h3>
              </div>
              <button type="button" onclick="window.Sensoory.closeModal()" class="p-1.5 rounded-full hover:bg-[#FAF9F5] text-[#858585]">×</button>
            </div>
            <form id="admin-edit-list-form" class="space-y-3">
              <div>
                <label class="block text-xs font-semibold text-[#222222] mb-1">Title</label>
                <input id="al-title" type="text" required value="${escapeHtml(lst.title)}" class="w-full px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-[#222222] mb-1">Description</label>
                <textarea id="al-desc" rows="2" class="w-full px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs">${escapeHtml(lst.description || '')}</textarea>
              </div>
              <div>
                <label class="block text-xs font-semibold text-[#222222] mb-1">Visibility</label>
                <select id="al-vis" class="w-full px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-semibold">
                  <option value="public" ${lst.visibility === 'public' ? 'selected' : ''}>Public</option>
                  <option value="private" ${lst.visibility === 'private' ? 'selected' : ''}>Private (Hidden from public)</option>
                </select>
              </div>
              <label class="flex items-center gap-2 text-xs font-semibold text-[#222222] cursor-pointer">
                <input type="checkbox" id="al-ed" ${lst.isEditorial ? 'checked' : ''} class="rounded accent-[#222222]" />
                <span>Mark as Editor's Pick</span>
              </label>
              <div class="flex justify-end gap-2 pt-2">
                <button type="button" onclick="window.Sensoory.closeModal()" class="px-4 py-2 text-xs text-[#858585]">Cancel</button>
                <button type="submit" class="px-5 py-2 rounded-xl bg-[#F6D978] font-display font-bold text-xs text-[#222222]">Save List</button>
              </div>
            </form>
          </div>
        </div>
      `;

      document.getElementById('admin-edit-list-form').onsubmit = async (e) => {
        e.preventDefault();
        const patch = {
          title: document.getElementById('al-title').value.trim(),
          description: document.getElementById('al-desc').value.trim(),
          visibility: document.getElementById('al-vis').value,
          isEditorial: document.getElementById('al-ed').checked,
          adminEdited: true,
          updatedAt: Date.now()
        };
        state.lists = state.lists.map((l) => (l.id === listId ? { ...l, ...patch } : l));
        if (firebaseReady) {
          try {
            await setDoc(pubDoc('lists', listId), { ...lst, ...patch }, { merge: true });
            await addDoc(pubCol('auditLogs'), { actor: state.userProfile?.username || 'admin', action: 'edit_list', detail: patch.title, createdAt: Date.now() });
          } catch (err) {}
        }
        closeModal();
        render();
        showToast('List updated by admin');
      };
    }

    // Helper to resolve a report with a concrete action note + audit log
    async function resolveReportWithNote(reportId, resolutionNote = 'Resolved by admin') {
      if (!isAdminUser()) return;
      const now = Date.now();
      const resolvedBy = state.userProfile?.username || state.user?.email || 'admin';
      state.reports = state.reports.map((r) =>
        r.id === reportId ? { ...r, status: 'resolved', resolutionNote, resolvedBy, resolvedAt: now } : r
      );
      const logEntry = { actor: resolvedBy, action: 'resolve_report', detail: `${reportId}: ${resolutionNote}`, createdAt: now };
      state.auditLogs = [{ id: `aud-${now}`, ...logEntry }, ...state.auditLogs];
      if (firebaseReady) {
        try {
          await updateDoc(pubDoc('reports', reportId), { status: 'resolved', resolutionNote, resolvedBy, resolvedAt: now });
          await addDoc(pubCol('auditLogs'), logEntry);
        } catch (err) {}
      }
      render();
    }

    // ADMIN, Open Reports Modal directly from an Experience Page
    function openTargetReportsModal(targetType, targetId) {
      if (!isAdminUser()) return;
      const root = document.getElementById('modal-root');
      const draw = () => {
        const matched = state.reports.filter((r) => r.targetType === targetType && (r.targetId === targetId || resolveCanonicalExpId(r.targetId) === resolveCanonicalExpId(targetId)));
        root.innerHTML = `
          <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/55 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Reports for item" onclick="if(event.target===this) window.Sensoory.closeModal()">
            <div class="bg-white rounded-3xl max-w-lg w-full p-6 shadow-float border border-amber-300 max-h-[88vh] overflow-y-auto space-y-4">
              <div class="flex items-start justify-between gap-2">
                <div>
                  <span class="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800">Action Reports</span>
                  <h3 class="font-display font-bold text-lg text-[#222222] mt-1">${pluralize(matched.length, 'report')} for this ${escapeHtml(targetType)}</h3>
                </div>
                <button type="button" onclick="window.Sensoory.closeModal()" class="p-1.5 rounded-full hover:bg-[#FAF9F5] text-[#858585]">×</button>
              </div>
              <div class="space-y-3">
                ${matched.map((rep) => `
                  <div class="p-3.5 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] space-y-2 text-xs">
                    <div class="flex items-center justify-between gap-2">
                      <span class="font-bold text-[#222222]">${escapeHtml(rep.reason)}</span>
                      <span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${rep.status === 'resolved' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-100 text-amber-800'}">${escapeHtml(rep.status)}</span>
                    </div>
                    ${rep.note ? `<p class="text-[#444444] italic">“${escapeHtml(rep.note)}”</p>` : ''}
                    <p class="text-[11px] text-[#858585]">Reported by @${escapeHtml(rep.reportedByUsername || 'member')} · ${formatRelativeTime(rep.createdAt)}</p>
                    ${rep.resolutionNote ? `<p class="text-[11px] text-emerald-700 font-semibold">Resolution: ${escapeHtml(rep.resolutionNote)}</p>` : ''}
                    ${rep.status !== 'resolved' ? `
                      <div class="flex flex-wrap gap-1.5 pt-1">
                        ${targetType === 'experience' ? `
                          <button type="button" onclick="window.Sensoory.openAdminEditExperienceModal('${targetId}', '${rep.id}')" class="px-2.5 py-1.5 rounded-lg bg-[#F6D978] text-[#222222] font-bold">Edit</button>
                          <button type="button" onclick="window.Sensoory.openMergeModal('${targetId}', '${rep.id}')" class="px-2.5 py-1.5 rounded-lg bg-white border border-[#EAE8E1] text-[#222222] font-semibold">Merge</button>
                          <button type="button" onclick="window.Sensoory.openRemoveExperienceModal('${targetId}', '${rep.id}')" class="px-2.5 py-1.5 rounded-lg bg-red-600 text-white font-bold">Remove</button>
                        ` : targetType === 'list' ? `
                          <button type="button" onclick="window.Sensoory.openAdminEditListModal('${targetId}')" class="px-2.5 py-1.5 rounded-lg bg-[#F6D978] text-[#222222] font-bold">Edit List</button>
                          <button type="button" onclick="window.Sensoory.adminDeleteList('${targetId}', '${rep.id}')" class="px-2.5 py-1.5 rounded-lg bg-red-600 text-white font-bold">Remove List</button>
                        ` : targetType === 'review' ? `
                          <button type="button" onclick="window.Sensoory.deleteReview('${targetId}', '${rep.id}')" class="px-2.5 py-1.5 rounded-lg bg-red-600 text-white font-bold">Delete Review</button>
                        ` : ''}
                        <button type="button" onclick="window.Sensoory.dismissReport('${rep.id}')" class="px-2.5 py-1.5 rounded-lg bg-[#222222] text-white font-semibold">Keep & Dismiss</button>
                      </div>
                    ` : ''}
                  </div>
                `).join('')}
              </div>
            </div>
          </div>
        `;
        lucide.createIcons();
      };
      draw();
    }

    // P2.5, Canvas Share Card Studio (PNG Generator for WhatsApp, IG Stories/Feed, X)
    function openShareCardModal(type, targetId = null) {
      let format = 'feed'; // 'feed' (1080x1350) | 'story' (1080x1920)
      const root = document.getElementById('modal-root');

      const buildShareMeta = () => {
        const base = `${window.location.origin}${window.location.pathname}`;
        if (type === 'experience') {
          const exp = state.experiences.find((e) => e.id === resolveCanonicalExpId(targetId));
          if (!exp) return null;
          const st = getExperienceStats(exp);
          const myR = getUserRatingForExperience(exp.id);
          return {
            shareUrl: `${base}#e/${encodeURIComponent(exp.slug || exp.id)}`,
            filename: `sensoory-${slugify(exp.title)}.png`,
            badge: (exp.categories || ['Experience'])[0],
            title: exp.title,
            subtitle: exp.description,
            colors: getPosterColors(exp),
            rating: myR || st.average,
            ratingLabel: myR ? `MY RATING · ${myR.toFixed(1)} / 5.0` : st.totalRatings > 0 ? `COMMUNITY · ${st.average.toFixed(1)} / 5.0 (${pluralize(st.totalRatings, 'rating')})` : 'BE THE FIRST TO RATE',
            username: isSignedInMember() ? `@${state.userProfile?.username || 'member'}` : 'sensoory.app',
            items: []
          };
        }
        if (type === 'review') {
          const rev = state.reviews.find((r) => r.id === targetId);
          const exp = rev ? state.experiences.find((e) => e.id === resolveCanonicalExpId(rev.experienceId)) : null;
          if (!rev || !exp) return null;
          return {
            shareUrl: `${base}#review/${encodeURIComponent(rev.id)}`,
            filename: `sensoory-review-${slugify(exp.title)}.png`,
            badge: 'WRITTEN REVIEW',
            title: exp.title,
            subtitle: `“${rev.content}”`,
            colors: getPosterColors(exp),
            rating: Number(rev.rating),
            ratingLabel: `${Number(rev.rating).toFixed(1)} / 5.0 ★${rev.isRepeat ? ' · EXPERIENCED AGAIN' : ''}`,
            username: `@${rev.username}`,
            items: []
          };
        }
        if (type === 'list-progress') {
          const lst = state.lists.find((l) => l.id === targetId);
          if (!lst) return null;
          const items = (lst.experienceIds || []).map(resolveCanonicalExpId).map((id) => state.experiences.find((e) => e.id === id)).filter(Boolean);
          const triedCount = items.filter((e) => getUserExpRecord(e.id).tried).length;
          return {
            shareUrl: `${base}#list/${encodeURIComponent(lst.id)}`,
            filename: `sensoory-list-${slugify(lst.title)}.png`,
            badge: 'LIST PROGRESS',
            title: lst.title,
            subtitle: isSignedInMember() || Object.keys(state.guestActions).length > 0
              ? `I've tried ${triedCount} of ${items.length} experiences on this list.`
              : lst.description || `${pluralize(items.length, 'experience')} curated on Sensoory.`,
            colors: ['#1E1E1C', '#2E2A20', '#F6D978', '#FAF9F5'],
            rating: 0,
            progress: items.length > 0 ? { tried: triedCount, total: items.length } : null,
            ratingLabel: `${triedCount} / ${items.length} TRIED`,
            username: isSignedInMember() ? `@${state.userProfile?.username}` : `@${lst.username}`,
            items: items.slice(0, 4)
          };
        }
        if (type === 'showdown') {
          const sd = SHOWDOWNS.find((s) => s.id === targetId) || SHOWDOWNS[0];
          const left = state.experiences.find((e) => e.id === sd.leftId);
          const right = state.experiences.find((e) => e.id === sd.rightId);
          const votes = state.showdownVotes.filter((v) => v.showdownId === sd.id);
          const lVotes = votes.filter((v) => v.choice === 'left').length;
          const rVotes = votes.filter((v) => v.choice === 'right').length;
          const tot = lVotes + rVotes;
          const lPct = tot > 0 ? Math.round((lVotes / tot) * 100) : 50;
          const rPct = tot > 0 ? 100 - lPct : 50;
          return {
            shareUrl: `${base}#showdowns`,
            filename: `sensoory-showdown-${sd.id}.png`,
            badge: 'SENSOORY SHOWDOWN',
            title: sd.question,
            subtitle: `${left?.title || ''} (${lPct}%)  VS  ${right?.title || ''} (${rPct}%)`,
            colors: ['#1A1C26', '#2D3247', '#F6D978', '#FAF9F5'],
            rating: 0,
            ratingLabel: tot > 0 ? `${pluralize(tot, 'vote')} cast` : 'CAST YOUR VOTE ON SENSOORY',
            username: isSignedInMember() ? `@${state.userProfile?.username}` : 'sensoory.app',
            items: [left, right].filter(Boolean)
          };
        }
        if (type === 'favourite-four') {
          const prof = (targetId && state.usersMap[targetId]) || state.userProfile;
          if (!prof) return null;
          const f4 = (prof.favouriteFour || []).map(resolveCanonicalExpId).map((id) => state.experiences.find((e) => e.id === id)).filter(Boolean);
          return {
            shareUrl: `${base}#u/${encodeURIComponent(prof.username)}`,
            filename: `sensoory-fav4-${prof.username}.png`,
            badge: 'FAVOURITE FOUR',
            title: `${prof.displayName || prof.username}'s Top 4 Human Experiences`,
            subtitle: prof.bio || 'Anything worth experiencing is worth reviewing.',
            colors: ['#1A1A18', '#2C2A22', '#F6D978', '#FAF9F5'],
            rating: 0,
            ratingLabel: 'MY SENSOORY TASTE PROFILE',
            username: `@${prof.username}`,
            items: f4
          };
        }
        if (type === 'year-in-sensations') {
          const prof = (targetId && state.usersMap[targetId]) || state.userProfile;
          if (!prof) return null;
          const stats = computeUserStats(prof.id);
          const year = new Date().getFullYear();
          return {
            shareUrl: `${base}#u/${encodeURIComponent(prof.username)}`,
            filename: `sensoory-${year}-${prof.username}.png`,
            badge: `YEAR IN SENSATIONS · ${year}`,
            title: `${pluralize(stats.triedCount, 'experience')} felt & logged`,
            subtitle: stats.topCategory
              ? `Top theme: ${stats.topCategory} · Avg rating ${stats.avgRating > 0 ? stats.avgRating.toFixed(1) + '★' : ', '}${stats.topExperience ? ` · Highest memory: ${stats.topExperience.title}` : ''}`
              : 'My real diary recap on Sensoory.',
            colors: ['#16181F', '#2B261B', '#F6D978', '#FAF9F5'],
            rating: stats.avgRating,
            ratingLabel: `${pluralize(stats.reviewsCount, 'written review')} · ${pluralize(stats.diaryCount, 'diary entry')}`,
            username: `@${prof.username}`,
            items: stats.topExperiences.slice(0, 4)
          };
        }
        return null;
      };

      const data = buildShareMeta();
      if (!data) {
        showToast('Nothing to generate a share card for yet.', 'error');
        return;
      }

      const drawCanvas = () => {
        const canvas = document.getElementById('share-card-canvas');
        if (!canvas) return;
        const W = 1080;
        const H = format === 'story' ? 1920 : 1350;
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d');

        // Background gradient
        const grad = ctx.createLinearGradient(0, 0, W, H);
        grad.addColorStop(0, data.colors[0]);
        grad.addColorStop(1, data.colors[1]);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, H);

        // Decorative translucent rings
        ctx.strokeStyle = data.colors[2];
        ctx.globalAlpha = 0.2;
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(W * 0.85, H * 0.16, 260, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(W * 0.85, H * 0.16, 170, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 1;

        const ink = data.colors[3];
        const accent = data.colors[2];
        const pad = 84;
        let y = format === 'story' ? 170 : 110;

        // Brand emblem + wordmark
        ctx.fillStyle = '#F6D978';
        ctx.beginPath(); ctx.arc(pad + 26, y + 26, 26, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = data.colors[0];
        ctx.beginPath(); ctx.arc(pad + 26, y + 26, 10, 0, Math.PI * 2); ctx.fill();

        ctx.fillStyle = ink;
        ctx.font = '800 38px "Plus Jakarta Sans", sans-serif';
        ctx.fillText('Sensoory', pad + 68, y + 38);

        ctx.globalAlpha = 0.72;
        ctx.font = '600 24px "Inter", sans-serif';
        ctx.fillText(data.username, W - pad - ctx.measureText(data.username).width, y + 36);
        ctx.globalAlpha = 1;

        y += 120;

        // Category / Badge pill
        ctx.font = '700 24px "Plus Jakarta Sans", sans-serif';
        const badgeText = String(data.badge || '').toUpperCase();
        const bw = ctx.measureText(badgeText).width + 44;
        ctx.fillStyle = '#F6D978';
        ctx.beginPath(); ctx.roundRect(pad, y, bw, 50, 25); ctx.fill();
        ctx.fillStyle = '#1A1A18';
        ctx.fillText(badgeText, pad + 22, y + 33);

        y += 100;

        // Helper for wrapped text
        const drawWrapped = (text, maxW, lineH, maxLines, fontStr, alpha = 1) => {
          ctx.font = fontStr;
          ctx.fillStyle = ink;
          ctx.globalAlpha = alpha;
          const words = String(text || '').split(/\s+/);
          let line = '';
          let linesDrawn = 0;
          for (let i = 0; i < words.length; i++) {
            const test = line ? `${line} ${words[i]}` : words[i];
            if (ctx.measureText(test).width > maxW && line) {
              ctx.fillText(line, pad, y);
              y += lineH;
              linesDrawn++;
              if (linesDrawn >= maxLines - 1) {
                let rest = words.slice(i).join(' ');
                while (ctx.measureText(rest + '…').width > maxW && rest.length > 4) rest = rest.slice(0, -1);
                ctx.fillText(rest + (rest.length < words.slice(i).join(' ').length ? '…' : ''), pad, y);
                y += lineH;
                ctx.globalAlpha = 1;
                return;
              }
              line = words[i];
            } else {
              line = test;
            }
          }
          if (line) { ctx.fillText(line, pad, y); y += lineH; }
          ctx.globalAlpha = 1;
        };

        // Main Title
        drawWrapped(data.title, W - pad * 2, 74, 3, '800 60px "Plus Jakarta Sans", sans-serif', 1);
        y += 16;

        // Stars or Progress Bar
        if (data.rating > 0) {
          const starsStr = '★'.repeat(Math.round(data.rating)) + '☆'.repeat(5 - Math.round(data.rating));
          ctx.fillStyle = '#F6D978';
          ctx.font = '700 54px sans-serif';
          ctx.fillText(starsStr, pad, y + 32);
          y += 72;
        }
        ctx.fillStyle = accent;
        ctx.font = '700 28px "Plus Jakarta Sans", sans-serif';
        ctx.fillText(data.ratingLabel, pad, y + 12);
        y += 58;

        if (data.progress) {
          const barW = W - pad * 2;
          const pct = Math.min(1, data.progress.tried / Math.max(1, data.progress.total));
          ctx.fillStyle = 'rgba(255,255,255,0.18)';
          ctx.beginPath(); ctx.roundRect(pad, y, barW, 24, 12); ctx.fill();
          ctx.fillStyle = '#F6D978';
          ctx.beginPath(); ctx.roundRect(pad, y, Math.max(24, barW * pct), 24, 12); ctx.fill();
          y += 64;
        }

        // Subtitle / Quote
        if (data.subtitle) {
          drawWrapped(data.subtitle, W - pad * 2, 46, format === 'story' ? 6 : 4, '500 32px "Inter", sans-serif', 0.86);
          y += 28;
        }

        // Grid of up to 4 item cards (for Favourite Four, Lists, Showdowns, Year in Sensations)
        if (data.items && data.items.length > 0) {
          const cols = 2;
          const gap = 24;
          const cardW = (W - pad * 2 - gap) / cols;
          const cardH = format === 'story' ? 230 : 175;
          data.items.slice(0, 4).forEach((item, idx) => {
            const col = idx % 2;
            const row = Math.floor(idx / 2);
            const cx = pad + col * (cardW + gap);
            const cy = y + row * (cardH + gap);
            const [c1, c2, cAcc, cInk] = getPosterColors(item);
            const cg = ctx.createLinearGradient(cx, cy, cx + cardW, cy + cardH);
            cg.addColorStop(0, c1); cg.addColorStop(1, c2);
            ctx.fillStyle = cg;
            ctx.beginPath(); ctx.roundRect(cx, cy, cardW, cardH, 24); ctx.fill();
            ctx.fillStyle = cAcc;
            ctx.globalAlpha = 0.28;
            ctx.beginPath(); ctx.arc(cx + cardW - 36, cy + 44, 42, 0, Math.PI * 2); ctx.fill();
            ctx.globalAlpha = 1;

            ctx.fillStyle = cInk;
            ctx.font = '800 24px "Plus Jakarta Sans", sans-serif';
            const words = item.title.split(' ');
            let ln = '', ly = cy + 64, lc = 0;
            for (const w of words) {
              const t = ln ? `${ln} ${w}` : w;
              if (ctx.measureText(t).width > cardW - 44 && ln) {
                ctx.fillText(ln, cx + 22, ly);
                ly += 30; lc++;
                ln = w;
                if (lc >= 2) break;
              } else ln = t;
            }
            if (ln && lc < 3) ctx.fillText(ln, cx + 22, ly);
          });
        }

        // Footer caption
        ctx.fillStyle = ink;
        ctx.globalAlpha = 0.65;
        ctx.font = '600 24px "Inter", sans-serif';
        ctx.fillText('Anything worth experiencing is worth reviewing · sensoory', pad, H - 72);
        ctx.globalAlpha = 1;
      };

      const renderModal = () => {
        root.innerHTML = `
          <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Share card studio" onclick="if(event.target===this) window.Sensoory.closeModal()">
            <div class="bg-white rounded-3xl max-w-lg w-full p-6 shadow-float border border-[#EAE8E1] max-h-[92vh] overflow-y-auto">
              <div class="flex items-center justify-between gap-3 mb-4">
                <div>
                  <h2 class="font-display font-bold text-lg text-[#222222]">Share Card Studio</h2>
                  <p class="text-xs text-[#858585]">Ready for WhatsApp, Instagram Stories, or X.</p>
                </div>
                <button type="button" onclick="window.Sensoory.closeModal()" class="p-1.5 rounded-full hover:bg-[#FAF9F5] text-[#858585]" aria-label="Close modal">
                  <i data-lucide="x" class="w-4 h-4"></i>
                </button>
              </div>

              <div class="flex items-center gap-2 mb-4">
                <button type="button" id="sc-fmt-feed" class="flex-1 py-2 rounded-xl text-xs font-bold border ${format === 'feed' ? 'bg-[#F6D978] border-[#C8A128] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#858585]'}">Feed Card (4:5)</button>
                <button type="button" id="sc-fmt-story" class="flex-1 py-2 rounded-xl text-xs font-bold border ${format === 'story' ? 'bg-[#F6D978] border-[#C8A128] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#858585]'}">Story Card (9:16)</button>
              </div>

              <div class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-2xl p-3 flex justify-center mb-4">
                <canvas id="share-card-canvas" class="rounded-xl shadow-md max-h-[46vh] w-auto"></canvas>
              </div>

              <div class="flex flex-wrap items-center gap-2">
                <button type="button" id="sc-native-share" class="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">
                  <i data-lucide="share-2" class="w-4 h-4"></i>
                  <span>Share</span>
                </button>
                <button type="button" id="sc-download" class="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] text-[#222222] font-display font-bold text-xs">
                  <i data-lucide="download" class="w-4 h-4"></i>
                  <span>Download PNG</span>
                </button>
                <button type="button" id="sc-copy-link" class="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#222222] hover:bg-black text-white font-semibold text-xs">
                  <i data-lucide="link" class="w-4 h-4"></i>
                  <span>Copy Link</span>
                </button>
              </div>
            </div>
          </div>
        `;
        lucide.createIcons();
        drawCanvas();

        document.getElementById('sc-fmt-feed').onclick = () => { format = 'feed'; renderModal(); };
        document.getElementById('sc-fmt-story').onclick = () => { format = 'story'; renderModal(); };
        document.getElementById('sc-native-share').onclick = async () => {
          await window.Sensoory.shareItem({
            title: data.title || 'Sensoory',
            text: data.subtitle || data.title || 'Discover human feelings on Sensoory',
            url: data.shareUrl
          });
        };
        document.getElementById('sc-download').onclick = () => {
          const canvas = document.getElementById('share-card-canvas');
          if (!canvas) return;
          const a = document.createElement('a');
          a.download = data.filename;
          a.href = canvas.toDataURL('image/png');
          a.click();
          showToast('Share card downloaded!');
        };
        document.getElementById('sc-copy-link').onclick = async () => {
          await copyTextToClipboard(data.shareUrl);
          showToast('Direct link copied to clipboard!');
        };
      };

      renderModal();
    }

    async function copyTextToClipboard(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
      }
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        return true;
      } catch (e) {
        return false;
      }
    }

    // =========================================================================
    // 9. SHARED UI COMPONENTS (CARDS, SEARCH, HEADER, NAV, FOOTER)
    // =========================================================================
    function renderExperienceCard(exp, compact = false) {
      const stats = getExperienceStats(exp);
      const rec = getUserExpRecord(exp.id);
      const meta = getExperienceMeta(exp);
      const primaryCat = (exp.categories && exp.categories[0]) || 'Everyday life';
      const primaryTag = meta.moods[0] || meta.senses[0] || '';
      const expHref = `/experience/${encodeURIComponent(exp.slug || slugify(exp.title) || exp.id)}/`;

      return `
        <article onclick="window.Sensoory.navigate('experience-detail', { experienceId: '${exp.id}' })" class="group cursor-pointer bg-white rounded-2xl border border-[#EAE8E1] hover:border-[#D5D1C4] shadow-editorial hover:shadow-md transition-all duration-200 overflow-hidden flex flex-col">
          <a href="${expHref}" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${exp.id}' })" class="block" aria-label="${escapeHtml(exp.title)}">
            ${renderExperienceCover(exp, compact ? 'h-36' : 'h-44')}
          </a>
          <div class="p-4 flex-1 flex flex-col">
            <div class="flex items-center justify-between gap-2 mb-2">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#FDF7DF] text-[#6A5308] border border-[#F6D978]/60 truncate">
                  ${escapeHtml(primaryCat)}
                </span>
                ${!compact && primaryTag ? `<span class="hidden sm:inline-flex px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#FAF9F5] text-[#858585] border border-[#EAE8E1] capitalize shrink-0">${escapeHtml(primaryTag)}</span>` : ''}
              </div>
              ${rec.rating ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#222222] text-[#F6D978] shrink-0">You: ${rec.rating.toFixed(1)}★</span>` : ''}
            </div>

            <h3 class="font-display font-bold text-base text-[#222222] group-hover:text-black leading-snug line-clamp-2">
              <a href="${expHref}" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${exp.id}' })" class="hover:underline">
                ${escapeHtml(exp.title)}
              </a>
            </h3>

            <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-2">
              ${stats.totalRatings > 0
                ? `${renderStarsDisplay(stats.average, 13, exp.id)}
                   <span class="text-xs font-bold text-[#222222]">${stats.average.toFixed(1)}<span class="text-[#858585] font-normal">/5</span></span>
                   <span class="text-[11px] text-[#858585]">· ${pluralize(stats.totalRatings, 'rating')}${stats.writtenReviewsCount > 0 ? ` · ${pluralize(stats.writtenReviewsCount, 'review')}` : ''}</span>`
                : `<span class="text-[11px] font-medium text-[#858585]">Not rated yet · ${stats.triedCount > 0 ? `${pluralize(stats.triedCount, 'person', 'people')} tried` : 'Be the first to log'}</span>`
              }
            </div>

            ${!compact ? `<p class="text-xs text-[#858585] mt-2 line-clamp-2 leading-relaxed flex-1">${escapeHtml(exp.description)}</p>` : '<div class="flex-1"></div>'}

            <!-- P1.1 Core Loop 1-Tap Action Bar on every card -->
            <div class="flex items-center justify-between gap-1.5 pt-3 mt-3 border-t border-[#EAE8E1]" onclick="event.stopPropagation()">
              <button type="button" onclick="window.Sensoory.toggleTried('${exp.id}')" aria-pressed="${rec.tried}" title="Mark as Tried" class="flex-1 inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg text-[11px] font-semibold border transition ${
                rec.tried ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#555555] hover:border-[#222222] hover:text-[#222222]'
              }">
                <i data-lucide="check" class="w-3.5 h-3.5"></i>
                <span>Tried</span>
              </button>
              <button type="button" onclick="window.Sensoory.toggleWantToTry('${exp.id}')" aria-pressed="${rec.wantToTry}" title="Save to Want to Try" class="flex-1 inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg text-[11px] font-semibold border transition ${
                rec.wantToTry ? 'bg-[#FDF7DF] border-[#F6D978] text-[#6A5308]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#555555] hover:border-[#222222] hover:text-[#222222]'
              }">
                <i data-lucide="bookmark" class="w-3.5 h-3.5 ${rec.wantToTry ? 'fill-current' : ''}"></i>
                <span>Want</span>
              </button>
              <button type="button" onclick="window.Sensoory.toggleFavourite('${exp.id}')" aria-pressed="${rec.favourite}" title="Mark Favourite" aria-label="Favourite ${escapeHtml(exp.title)}" class="p-1.5 rounded-lg border transition ${
                rec.favourite ? 'bg-rose-50 border-rose-200 text-rose-600' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#555555] hover:border-[#222222] hover:text-[#222222]'
              }">
                <i data-lucide="heart" class="w-3.5 h-3.5 ${rec.favourite ? 'fill-current' : ''}"></i>
              </button>
              <button type="button" onclick="window.Sensoory.openReviewModal('${exp.id}')" title="Log or Review" aria-label="Log ${escapeHtml(exp.title)}" class="p-1.5 rounded-lg border bg-[#FAF9F5] border-[#EAE8E1] text-[#555555] hover:bg-[#F6D978] hover:border-[#C8A128] hover:text-[#222222] transition">
                <i data-lucide="pen-line" class="w-3.5 h-3.5"></i>
              </button>
            </div>
          </div>
        </article>
      `;
    }

    // P0.3, Grouped Search Dropdown (Experiences / Lists / People) + Fuzzy Did You Mean
    function renderSearchDropdownHtml() {
      if (!state.searchFocused) return '';
      const rawQ = state.globalSearch.trim();
      const q = rawQ.toLowerCase();
      const isHandleSearch = rawQ.startsWith('@');

      if (!q) {
        const popularTerms = ['hand in uncooked rice', 'thunderstorm', 'sea at night', 'tamil nadu', 'petrichor', 'sleeper train'];
        return `
          <div class="absolute right-0 mt-2 w-80 sm:w-[26rem] bg-white border border-[#EAE8E1] rounded-2xl shadow-float p-4 z-50">
            <p class="text-[11px] font-bold uppercase tracking-wider text-[#858585] mb-2">Try searching a sensation, list, or @username</p>
            <div class="flex flex-wrap gap-1.5">
              ${popularTerms.map((term) => `
                <button type="button" onmousedown="window.Sensoory.applySearchTerm('${escapeJsAttr(term)}')" class="px-3 py-1 rounded-full bg-[#FAF9F5] hover:bg-[#FDF7DF] border border-[#EAE8E1] text-xs font-medium text-[#222222]">
                  ${escapeHtml(term)}
                </button>
              `).join('')}
            </div>
          </div>
        `;
      }

      const expMatches = isHandleSearch ? [] : searchExperiences(rawQ).slice(0, 5);
      const listMatches = isHandleSearch
        ? []
        : state.lists
            .filter((l) => isValidPublicList(l))
            .filter((l) => `${l.title} ${l.description || ''} ${(l.tags || []).join(' ')}`.toLowerCase().includes(q) || tokenizeQuery(q).every((t) => `${l.title} ${l.description || ''}`.toLowerCase().includes(t)))
            .slice(0, 3);
      const peopleMatches = searchPeople(rawQ, 5);
      const hasAny = expMatches.length > 0 || listMatches.length > 0 || peopleMatches.length > 0;
      const closest = !hasAny && !isHandleSearch ? findClosestFuzzyMatches(rawQ, 3) : [];

      return `
        <div class="absolute right-0 mt-2 w-80 sm:w-[28rem] bg-white border border-[#EAE8E1] rounded-2xl shadow-float p-3.5 z-50 max-h-[75vh] overflow-y-auto space-y-3">
          ${peopleMatches.length > 0 ? `
            <div>
              <p class="text-[10px] font-bold uppercase tracking-wider text-[#858585] px-2 mb-1">People (${peopleMatches.length})</p>
              ${peopleMatches.map((u) => `
                <button type="button" onmousedown="window.Sensoory.navigate('profile', { profileId: '${u.id}' })" class="w-full flex items-center justify-between gap-2.5 p-2 rounded-xl hover:bg-[#FAF9F5] text-left transition">
                  <div class="flex items-center gap-2.5 min-w-0">
                    ${renderUserAvatar(u, 'w-7 h-7', 'rounded-full', 'text-[11px]')}
                    <div class="min-w-0">
                      <p class="text-xs font-bold text-[#222222] truncate">${escapeHtml(u.displayName || u.username)} <span class="font-normal text-[#858585]">@${escapeHtml(u.username)}</span></p>
                      <p class="text-[11px] text-[#858585] truncate">${escapeHtml(u.bio || 'Sensoory member')}</p>
                    </div>
                  </div>
                  <span class="shrink-0 text-[11px] font-semibold text-[#6A5308] bg-[#FDF7DF] px-2 py-0.5 rounded-md">Profile →</span>
                </button>
              `).join('')}
            </div>
          ` : isHandleSearch ? `
            <div class="px-2 py-3 text-center text-xs text-[#858585]">
              No Sensoory member found matching <strong>${escapeHtml(rawQ)}</strong>.
            </div>
          ` : ''}

          ${expMatches.length > 0 ? `
            <div>
              <div class="flex items-center justify-between px-2 mb-1">
                <p class="text-[10px] font-bold uppercase tracking-wider text-[#858585]">Experiences</p>
                <button type="button" onmousedown="window.Sensoory.submitHeaderSearchToArchive()" class="text-[11px] font-semibold text-[#6A5308] hover:underline">See all in archive →</button>
              </div>
              ${expMatches.map((e) => {
                const st = getExperienceStats(e);
                return `
                  <button type="button" onmousedown="window.Sensoory.navigate('experience-detail', { experienceId: '${e.id}' })" class="w-full flex items-center justify-between gap-2 p-2 rounded-xl hover:bg-[#FAF9F5] text-left">
                    <div class="min-w-0">
                      <p class="text-xs font-bold text-[#222222] truncate">${escapeHtml(e.title)}</p>
                      <p class="text-[11px] text-[#858585] truncate">${escapeHtml((e.categories || [])[0] || '')}</p>
                    </div>
                    <span class="shrink-0 text-[11px] font-bold text-[#222222] bg-[#FDF7DF] px-2 py-0.5 rounded-md">${st.totalRatings > 0 ? `${st.average.toFixed(1)} ★` : 'New'}</span>
                  </button>
                `;
              }).join('')}
            </div>
          ` : ''}

          ${listMatches.length > 0 ? `
            <div>
              <p class="text-[10px] font-bold uppercase tracking-wider text-[#858585] px-2 mb-1">Lists</p>
              ${listMatches.map((l) => `
                <button type="button" onmousedown="window.Sensoory.navigate('list-detail', { listId: '${l.id}' })" class="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-[#FAF9F5] text-xs font-medium text-[#222222] text-left">
                  <span class="truncate">${escapeHtml(l.title)}</span>
                  <span class="text-[11px] text-[#858585] shrink-0">${pluralize((l.experienceIds || []).length, 'item')}</span>
                </button>
              `).join('')}
            </div>
          ` : ''}

          ${!hasAny && !isHandleSearch ? `
            <div class="px-2 py-2 space-y-2">
              <p class="text-xs font-semibold text-[#222222]">No exact match for "${escapeHtml(rawQ)}".</p>
              ${closest.length > 0 ? `
                <p class="text-[11px] text-[#858585]">Did you mean…</p>
                ${closest.map((c) => `
                  <button type="button" onmousedown="window.Sensoory.navigate('experience-detail', { experienceId: '${c.id}' })" class="w-full text-left px-2.5 py-1.5 rounded-lg bg-[#FAF9F5] hover:bg-[#FDF7DF] text-xs font-semibold text-[#222222]">
                    ${escapeHtml(c.title)} →
                  </button>
                `).join('')}
              ` : ''}
            </div>
          ` : ''}

          <div class="pt-2 border-t border-[#EAE8E1] flex items-center justify-between gap-2 px-2">
            <span class="text-[11px] text-[#858585]">Missing from archive?</span>
            <button type="button" onmousedown="window.Sensoory.openAddExperienceModal('${escapeJsAttr(rawQ)}')" class="text-xs font-bold text-[#222222] underline">
              Suggest "${escapeHtml(rawQ.slice(0, 28))}"
            </button>
          </div>
        </div>
      `;
    }

    function renderHeader() {
      const signedIn = isSignedInMember();
      const unreadCount = signedIn
        ? state.notifications.filter((n) => n.recipientId === state.user.uid && !n.isRead).length
        : 0;

      const navItems = [
        { id: 'home', href: '/', label: 'Home' },
        { id: 'experiences', href: '/experiences/', label: 'Experiences' },
        { id: 'discover', href: '/discover/', label: 'Discover' },
        { id: 'calendar', href: '/calendar/', label: 'Calendar' },
        { id: 'lists', href: '/lists/', label: 'Lists' },
        { id: 'blog', href: '/blog/', label: 'Stories' }
      ];

      const isDetailRoute = ['experience-detail', 'list-detail', 'blog-detail', 'country-detail', 'review-detail', 'guidelines', 'contact'].includes(state.route);

      return `
        <header class="sticky top-0 z-40 bg-[#FAF9F5]/95 backdrop-blur-md border-b border-[#EAE8E1]">
          <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3">
            ${isDetailRoute ? `
              <button type="button" onclick="window.Sensoory.navigateBack()" class="sensoory-native-back-btn text-[#222222] shrink-0" aria-label="Go back">
                <i data-lucide="arrow-left" class="w-4 h-4"></i>
              </button>
            ` : ''}
            <a href="/" onclick="window.Sensoory.handleLink(event, 'home')" class="sensoory-brand-link flex items-center gap-2.5 text-left group shrink-0" aria-label="Sensoory home">
              ${renderSensooryLogo('w-8 h-8 group-hover:scale-105 transition-transform')}
              <span class="font-display font-extrabold text-xl tracking-tight text-[#222222]">Sensoory</span>
            </a>

            <nav class="hidden lg:flex items-center gap-1" aria-label="Primary navigation">
              ${navItems.map((item) => {
                const active = item.id === 'blog'
                  ? (state.route === 'blog' || state.route === 'blog-detail')
                  : state.route === item.id;
                return `
                  <a href="${item.href}" onclick="window.Sensoory.handleLink(event, '${item.id}')" ${active ? 'aria-current="page"' : ''} class="whitespace-nowrap px-2.5 xl:px-3 py-2 rounded-xl text-sm font-medium transition ${
                    active ? 'bg-[#F6D978] text-[#222222] font-semibold' : 'text-[#555555] hover:text-[#222222] hover:bg-white'
                  }">
                    ${item.label}
                  </a>
                `;
              }).join('')}
            </nav>

            <div class="flex items-center gap-2 flex-1 lg:flex-none justify-end">
              <a href="/experiences/" onclick="window.Sensoory.handleLink(event, 'experiences')" class="sm:hidden p-2 rounded-xl bg-white border border-[#EAE8E1] text-[#222222] hover:border-[#222222] shadow-sm transition inline-flex items-center justify-center" aria-label="Search experiences">
                <i data-lucide="search" class="w-4 h-4"></i>
              </a>
              <div class="relative hidden sm:block sm:flex-1 max-w-xs sm:max-w-sm lg:w-56 xl:w-64">
                <form onsubmit="event.preventDefault(); window.Sensoory.submitHeaderSearchToArchive();" class="flex items-center bg-white border border-[#EAE8E1] focus-within:border-[#222222] rounded-xl px-3 py-1.5 shadow-sm transition">
                  <i data-lucide="search" class="w-4 h-4 text-[#858585] shrink-0 mr-2"></i>
                  <input
                    id="global-search-input"
                    type="text"
                    value="${escapeHtml(state.globalSearch)}"
                    onfocus="window.Sensoory.setSearchFocus(true)"
                    onblur="setTimeout(() => window.Sensoory.setSearchFocus(false), 180)"
                    oninput="window.Sensoory.handleGlobalSearchInput(this.value)"
                    placeholder="Search experiences or @username..."
                    aria-label="Search experiences, lists, or people"
                    class="w-full bg-transparent text-xs sm:text-sm text-[#222222] placeholder-[#858585] focus:outline-none"
                  />
                  ${state.globalSearch ? `
                    <button type="button" onclick="window.Sensoory.clearGlobalSearch()" class="p-0.5 text-[#858585] hover:text-[#222222] ml-1" aria-label="Clear search">
                      <i data-lucide="x" class="w-3.5 h-3.5"></i>
                    </button>
                  ` : ''}
                </form>
                <div id="global-search-dropdown">${renderSearchDropdownHtml()}</div>
              </div>

              <button type="button" onclick="window.Sensoory.openPlusSheet()" class="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs transition shrink-0 shadow-sm">
                <i data-lucide="plus" class="w-4 h-4"></i>
                <span>Log</span>
              </button>

              ${signedIn ? `
                ${isAdminUser() ? (() => {
                  const openRepCount = state.reports.filter((r) => r.status === 'open').length;
                  const pendingCount = state.experiences.filter((e) => e.status === 'pending').length;
                  const badgeTotal = openRepCount + pendingCount;
                  return `<button type="button" onclick="window.Sensoory.navigate('moderation')" class="relative p-2 rounded-xl bg-[#FDF7DF] border border-[#F6D978] hover:border-[#222222] text-[#6A5308] transition" title="Admin Queue (${openRepCount} open reports, ${pendingCount} pending)" aria-label="Admin Queue">
                    <i data-lucide="shield" class="w-4 h-4"></i>
                    ${badgeTotal > 0 ? `<span class="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center">${badgeTotal}</span>` : ''}
                  </button>`;
                })() : ''}
                <button type="button" onclick="window.Sensoory.navigate('activity'); window.Sensoory.setActivityTab('notifications')" class="relative p-2 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-[#222222] transition" title="Notifications" aria-label="Notifications">
                  <i data-lucide="bell" class="w-4 h-4"></i>
                  ${unreadCount > 0 ? `<span class="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-[#222222] text-[#F6D978] text-[10px] font-bold flex items-center justify-center">${unreadCount}</span>` : ''}
                </button>
                <a href="/profile/" onclick="window.Sensoory.handleLink(event, 'profile')" class="hidden sm:inline-flex items-center gap-2 pl-2 pr-3 py-1.5 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] transition">
                  ${renderUserAvatar(state.userProfile || { id: state.user?.uid, avatar: 'ME' }, 'w-6 h-6', 'rounded-full', 'text-[10px]')}
                  <span class="text-xs font-semibold text-[#222222] max-w-[90px] truncate">${escapeHtml(state.userProfile?.username || 'Profile')}</span>
                </a>
              ` : `
                <button type="button" onclick="window.Sensoory.openAuthModal('signin')" class="px-3.5 py-2 rounded-xl bg-[#222222] hover:bg-black text-white font-semibold text-xs sm:text-sm transition shrink-0">
                  Sign In
                </button>
              `}
            </div>
          </div>
        </header>
      `;
    }

    function renderMobileBottomNav() {
      const signedIn = isSignedInMember();
      const isOwnProfileRoute =
        state.route === 'profile' &&
        (!state.selectedProfileId || (signedIn && state.selectedProfileId === state.user.uid));
      const mobileItems = [
        { id: 'home', href: '/', icon: 'home', label: 'Home' },
        { id: 'experiences', href: '/experiences/', icon: 'compass', label: 'Experiences' },
        { id: 'add-trigger', icon: 'plus', label: 'Add' },
        { id: 'calendar', href: '/calendar/', icon: 'calendar', label: 'Calendar' },
        { id: 'profile', href: '/profile/', icon: 'user', label: 'Profile' }
      ];

      return `
        <nav class="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-[#EAE8E1] px-1.5 py-1.5 flex items-center justify-between gap-0.5" aria-label="Mobile navigation">
          ${mobileItems.map((item) => {
            if (item.id === 'add-trigger') {
              return `
                <button type="button" onclick="window.Sensoory.openPlusSheet()" aria-label="Log or add your own experience" class="flex-1 min-w-0 flex flex-col items-center justify-center py-0.5 text-[#222222]">
                  <span class="w-10 h-10 rounded-full bg-[#F6D978] hover:bg-[#EBC858] flex items-center justify-center shadow-sm border border-[#E6C04D]">
                    <i data-lucide="plus" class="w-5 h-5 text-[#222222]"></i>
                  </span>
                </button>
              `;
            }
            const active = item.id === 'profile' ? isOwnProfileRoute : state.route === item.id;
            return `
              <a href="${item.href}" onclick="window.Sensoory.handleLink(event, '${item.id}')" ${active ? 'aria-current="page"' : ''} class="flex-1 min-w-0 flex flex-col items-center justify-center px-1 py-1.5 rounded-2xl transition ${active ? 'bg-[#F6D978] text-[#222222] font-bold' : 'text-[#666666] hover:text-[#222222]'}">
                <i data-lucide="${item.icon}" class="w-4 h-4 shrink-0 ${active ? 'stroke-[2.4]' : ''}"></i>
                <span class="text-[10px] leading-tight mt-0.5 whitespace-nowrap">${item.label}</span>
              </a>
            `;
          }).join('')}
        </nav>
      `;
    }

    function renderGuestSaveBar() {
      const root = document.getElementById('guest-bar-root');
      if (!root) return;
      const count = Object.keys(state.guestActions || {}).length;
      if (isSignedInMember() || count === 0 || state.guestBarDismissed) {
        root.innerHTML = '';
        return;
      }
      root.innerHTML = `
        <div class="fixed bottom-16 md:bottom-5 left-4 right-4 md:left-auto md:right-6 md:max-w-md z-40 bg-[#222222] text-[#FAF9F5] rounded-2xl p-3.5 shadow-float border border-[#EAE8E1]/20 flex items-center justify-between gap-3 animate-view">
          <div class="min-w-0">
            <p class="text-xs font-bold">${pluralize(count, 'experience')} tracked on this device</p>
            <p class="text-[11px] opacity-80">Save your board so you never lose your feelings or ratings.</p>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" onclick="window.Sensoory.openAuthModal('signup', 'Create your free account, your ${count} saved experiences will transfer automatically.')" class="px-3 py-1.5 rounded-xl bg-[#F6D978] text-[#222222] font-display font-bold text-xs">Save Profile</button>
            <button type="button" onclick="window.Sensoory.dismissGuestBar()" class="p-1.5 text-[#FAF9F5]/70 hover:text-white" aria-label="Dismiss">×</button>
          </div>
        </div>
      `;
    }

    function renderFooter() {
      const isDark = state.theme === 'dark';
      const isAdmin = isAdminUser();
      return `
        <footer class="border-t border-[#EAE8E1] bg-white mt-16">
          <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div class="flex items-center gap-3">
              ${renderSensooryLogo('w-8 h-8')}
              <div>
                <p class="font-display font-bold text-base text-[#222222]">Sensoory</p>
                <p class="text-xs text-[#858585]">Anything worth experiencing is worth reviewing.</p>
              </div>
            </div>

            <div class="flex flex-col items-start md:items-end gap-4 w-full md:w-auto">
              <div class="flex flex-wrap items-center gap-4 text-xs font-medium text-[#858585]">
                <a href="/experiences/" onclick="window.Sensoory.handleLink(event, 'experiences')" class="hover:text-[#222222]">Experience Archive</a>
                <a href="/lists/" onclick="window.Sensoory.handleLink(event, 'lists')" class="hover:text-[#222222]">Lists</a>
                <a href="/blog/" onclick="window.Sensoory.handleLink(event, 'blog')" class="hover:text-[#222222]">Stories</a>
                <a href="/showdowns/" onclick="window.Sensoory.handleLink(event, 'showdowns')" class="hover:text-[#222222]">Showdowns</a>
                <a href="/members/" onclick="window.Sensoory.handleLink(event, 'members')" class="hover:text-[#222222]">Members</a>
                <a href="/guidelines/" onclick="window.Sensoory.handleLink(event, 'guidelines')" class="hover:text-[#222222]">Guidelines</a>
                <a href="/contact/" onclick="window.Sensoory.handleLink(event, 'contact')" class="hover:text-[#222222]">Help &amp; Contact</a>
                <button type="button" onclick="window.Sensoory.openStorageManagerModal()" class="hover:text-[#222222]">Device Storage${getLocalMediaStats().count > 0 ? ` (${formatBytes(getLocalMediaStats().totalBytes)})` : ''}</button>
                ${isAdmin ? (() => {
                  const openCnt = state.reports.filter((r) => r.status === 'open').length;
                  return `<button onclick="window.Sensoory.navigate('moderation')" class="text-[#6A5308] font-bold hover:underline">Admin Queue${openCnt > 0 ? ` (${openCnt})` : ''}</button>`;
                })() : ''}
                <a href="https://buymeacoffee.com/sensoory" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#FDF7DF] border border-[#F6D978] text-[#222222] font-semibold hover:bg-[#F6D978] transition">
                  <i data-lucide="coffee" class="w-3.5 h-3.5"></i>
                  <span>Buy Me a Coffee</span>
                </a>
              </div>

              <div class="flex flex-wrap items-center gap-2.5">
                <span class="text-[11px] font-medium text-[#858585] mr-0.5">Follow us:</span>
                <a href="https://www.linkedin.com/company/sensoory/" target="_blank" rel="noopener noreferrer" title="Sensoory on LinkedIn" aria-label="Sensoory on LinkedIn" class="w-8 h-8 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] hover:bg-[#FDF7DF] text-[#555555] hover:text-[#222222] inline-flex items-center justify-center transition">
                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 3A2 2 0 0 1 21 5V19A2 2 0 0 1 19 21H5A2 2 0 0 1 3 19V5A2 2 0 0 1 5 3H19ZM8.34 10.17H5.67V18.33H8.34V10.17ZM7 5.83A1.55 1.55 0 1 0 7 8.93A1.55 1.55 0 1 0 7 5.83ZM18.33 13.52C18.33 11.17 17.07 9.95 15.13 9.95C13.79 9.95 13.06 10.69 12.71 11.24V10.17H10.04C10.08 10.92 10.04 18.33 10.04 18.33H12.71V13.77C12.71 13.53 12.73 13.28 12.8 13.11C13 12.62 13.44 12.11 14.19 12.11C15.17 12.11 15.66 12.86 15.66 13.95V18.33H18.33V13.52Z"/></svg>
                </a>
                <a href="https://www.facebook.com/sensoory" target="_blank" rel="noopener noreferrer" title="Sensoory on Facebook" aria-label="Sensoory on Facebook" class="w-8 h-8 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] hover:bg-[#FDF7DF] text-[#555555] hover:text-[#222222] inline-flex items-center justify-center transition">
                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.5 21V13.2H16.12L16.51 10.16H13.5V8.22C13.5 7.34 13.75 6.74 15.01 6.74H16.62V4.02C16.34 3.98 15.39 3.9 14.28 3.9C11.97 3.9 10.38 5.31 10.38 7.9V10.16H7.75V13.2H10.38V21H13.5Z"/></svg>
                </a>
                <a href="https://www.instagram.com/sensoory_app/" target="_blank" rel="noopener noreferrer" title="Sensoory on Instagram" aria-label="Sensoory on Instagram" class="w-8 h-8 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] hover:bg-[#FDF7DF] text-[#555555] hover:text-[#222222] inline-flex items-center justify-center transition">
                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5" ry="5"></rect><circle cx="12" cy="12" r="4"></circle><circle cx="17.5" cy="6.5" r="0.8" fill="currentColor" stroke="none"></circle></svg>
                </a>

                <span class="w-px h-5 bg-[#EAE8E1] mx-1 hidden sm:inline-block" aria-hidden="true"></span>

                <button type="button" onclick="window.Sensoory.toggleTheme()" aria-pressed="${isDark ? 'true' : 'false'}" aria-label="${isDark ? 'Switch to light mode' : 'Switch to dark mode'}" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] hover:bg-[#FDF7DF] text-xs font-semibold text-[#222222] transition">
                  <i data-lucide="${isDark ? 'sun' : 'moon'}" class="w-3.5 h-3.5"></i>
                  <span>${isDark ? 'Light Mode' : 'Dark Mode'}</span>
                </button>
              </div>
            </div>
          </div>
        </footer>
      `;
    }

    // =========================================================================
    // 10. VIEW RENDERERS (HOME, ARCHIVE, DETAIL, REVIEW, LISTS, SHOWDOWNS, MEMBERS, ACTIVITY, PROFILE, GUIDELINES, ADMIN)
    // =========================================================================
    const DAILY_MOOD_BANNERS = {
      0: { key: 'sunday',    label: 'Sunday',    alt: 'Quiet rooftop terrace at evening beneath a soft dusk sky' },
      1: { key: 'monday',    label: 'Monday',    alt: 'Raindrops on a window in soft grey-gold light' },
      2: { key: 'tuesday',   label: 'Tuesday',   alt: 'Golden sunset over soft green grass' },
      3: { key: 'wednesday', label: 'Wednesday', alt: 'Train window passing quietly through green fields' },
      4: { key: 'thursday',  label: 'Thursday',  alt: 'Soft kitchen morning light with gentle steam rising' },
      5: { key: 'friday',    label: 'Friday',    alt: 'Calm sea horizon at dusk' },
      6: { key: 'saturday',  label: 'Saturday',  alt: 'Warm home light capturing a cozy weekend evening' }
    };

    function getTodayMoodBanner() {
      const dayIdx = new Date().getDay();
      return DAILY_MOOD_BANNERS[dayIdx] || DAILY_MOOD_BANNERS[4];
    }

    function renderCountryDetailView() {
      const cp = COUNTRY_PAGES.find((c) => c.slug === state.selectedCountrySlug) || COUNTRY_PAGES[0];
      const allExps = state.experiences.filter(isPublicExperience);
      const expById = new Map(allExps.map((e) => [e.id, e]));
      const countryExps = (cp.experienceIds || []).map((id) => expById.get(id)).filter(Boolean);
      // Separate into Food, Nature, City, Home/Family human moments
      const foodExps = countryExps.filter((e) => (e.categories || []).includes('Food and drink'));
      const natureExps = countryExps.filter((e) => (e.categories || []).includes('Nature and outdoors'));
      const homeExps = countryExps.filter((e) => (e.where === 'Home' || (e.categories || []).includes('Everyday life')));
      const cityExps = countryExps.filter((e) => !foodExps.includes(e) && !natureExps.includes(e));
      const relatedCountries = (cp.related || []).map((sl) => COUNTRY_PAGES.find((x) => x.slug === sl)).filter(Boolean);

      const renderMiniCard = (exp) => {
        const rec = getUserExpRecord(exp.id);
        return `
          <article class="bg-white border border-[#EAE8E1] rounded-2xl p-4 shadow-editorial flex flex-col justify-between gap-3">
            <div>
              <a href="/experience/${encodeURIComponent(exp.slug || exp.id)}/" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${exp.id}' })" class="block font-display font-bold text-sm text-[#222222] hover:underline leading-snug">${escapeHtml(exp.title)}</a>
              <p class="text-xs text-[#666666] mt-1 line-clamp-2">${escapeHtml(exp.description || '')}</p>
            </div>
            <div class="flex items-center gap-1.5 pt-2 border-t border-[#EAE8E1]">
              <button type="button" onclick="window.Sensoory.toggleTried('${exp.id}')" class="px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${rec.tried ? 'bg-[#222222] text-white border-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#222222]'}">${rec.tried ? 'Tried ✓' : 'Tried'}</button>
              <button type="button" onclick="window.Sensoory.toggleWantToTry('${exp.id}')" class="px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${rec.wantToTry ? 'bg-[#F6D978] border-[#C8A128] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#222222]'}">${rec.wantToTry ? 'Saved' : 'Want'}</button>
              <button type="button" onclick="window.Sensoory.toggleFavourite('${exp.id}')" class="ml-auto px-2 py-1 rounded-lg text-[11px] border ${rec.favourite ? 'bg-rose-50 border-rose-200 text-rose-600' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#858585]'}" title="Favourite">♥</button>
            </div>
          </article>`;
      };

      return `
        <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-10 animate-view">
          <div class="bg-white border border-[#EAE8E1] rounded-3xl p-7 sm:p-10 shadow-editorial">
            <div class="flex flex-wrap items-center gap-2 text-xs text-[#858585] mb-3">
              <a href="/" onclick="window.Sensoory.handleLink(event, 'home')" class="hover:underline">Home</a>
              <span>/</span>
              <a href="/discover/" onclick="window.Sensoory.handleLink(event, 'discover')" class="hover:underline">Discover</a>
              <span>/</span>
              <span class="text-[#222222] font-semibold">${escapeHtml(cp.region)}</span>
            </div>
            <h1 class="font-display font-extrabold text-3xl sm:text-5xl text-[#222222]">${cp.flag} ${escapeHtml(cp.name)}</h1>
            <p class="text-base sm:text-lg text-[#666666] mt-3 max-w-3xl leading-relaxed">${escapeHtml(cp.intro)}</p>
            <div class="mt-5 inline-flex items-start gap-2 rounded-2xl bg-[#FDF7DF] border border-[#F6D978] px-4 py-3 text-xs text-[#6A5308] max-w-2xl">
              <i data-lucide="sun" class="w-4 h-4 shrink-0 mt-0.5"></i>
              <span><strong>Seasons in ${escapeHtml(cp.name)}:</strong> ${escapeHtml(cp.seasonNote)}</span>
            </div>
            <div class="flex flex-wrap gap-3 mt-6">
              <a href="/lists/feelings-of-${encodeURIComponent(cp.slug)}/" onclick="window.Sensoory.handleLink(event, 'list-detail', { listId: 'list-country-${cp.slug}' })" class="inline-flex items-center px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">Open 12-item ${escapeHtml(cp.name)} List</a>
              <a href="/experiences/" onclick="window.Sensoory.handleLink(event, 'experiences', { country: '${escapeJsAttr(cp.name)}' })" class="inline-flex items-center px-5 py-2.5 rounded-xl bg-[#222222] text-white font-display font-semibold text-xs">Filter Archive by ${escapeHtml(cp.name)}</a>
            </div>
          </div>

          <section class="space-y-4">
            <h2 class="font-display font-bold text-xl text-[#222222]">Top experiences to feel in ${escapeHtml(cp.name)} (${countryExps.length})</h2>
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">${countryExps.map(renderMiniCard).join('')}</div>
          </section>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
            ${foodExps.length ? `<section class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-3xl p-6 space-y-3"><h3 class="font-display font-bold text-lg text-[#222222]">Food & Drink Moments</h3><ul class="space-y-2 text-sm text-[#444444]">${foodExps.map((e) => `<li><a href="/experience/${encodeURIComponent(e.slug)}/" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${e.id}' })" class="hover:underline font-medium">${escapeHtml(e.title)}</a></li>`).join('')}</ul></section>` : ''}
            ${natureExps.length ? `<section class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-3xl p-6 space-y-3"><h3 class="font-display font-bold text-lg text-[#222222]">Nature & Weather</h3><ul class="space-y-2 text-sm text-[#444444]">${natureExps.map((e) => `<li><a href="/experience/${encodeURIComponent(e.slug)}/" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${e.id}' })" class="hover:underline font-medium">${escapeHtml(e.title)}</a></li>`).join('')}</ul></section>` : ''}
            ${cityExps.length ? `<section class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-3xl p-6 space-y-3"><h3 class="font-display font-bold text-lg text-[#222222]">City & Everyday Streets</h3><ul class="space-y-2 text-sm text-[#444444]">${cityExps.map((e) => `<li><a href="/experience/${encodeURIComponent(e.slug)}/" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${e.id}' })" class="hover:underline font-medium">${escapeHtml(e.title)}</a></li>`).join('')}</ul></section>` : ''}
            ${homeExps.length ? `<section class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-3xl p-6 space-y-3"><h3 class="font-display font-bold text-lg text-[#222222]">Home, Family & Quiet Life</h3><ul class="space-y-2 text-sm text-[#444444]">${homeExps.map((e) => `<li><a href="/experience/${encodeURIComponent(e.slug)}/" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${e.id}' })" class="hover:underline font-medium">${escapeHtml(e.title)}</a></li>`).join('')}</ul></section>` : ''}
          </div>

          <section class="pt-4 border-t border-[#EAE8E1]">
            <h2 class="font-display font-bold text-sm uppercase tracking-wider text-[#858585] mb-3">Related Countries</h2>
            <div class="flex flex-wrap gap-3">
              ${relatedCountries.map((rc) => `<a href="/countries/${rc.slug}/" onclick="window.Sensoory.handleLink(event, 'country-detail', { countrySlug: '${rc.slug}' })" class="px-4 py-2.5 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-sm font-semibold text-[#222222] transition">${rc.flag} ${escapeHtml(rc.name)} →</a>`).join('')}
            </div>
          </section>
        </div>
      `;
    }

    // =========================================================================
    // PHASE 3: MEMORIES, ON THIS DAY (Private by default, leap-day safe, care controls)
    // =========================================================================
    function getMemoriesPrefs() {
      const defaults = { enabled: true, snoozeUntil: '', hiddenIds: [], optInNotify: false };
      try {
        const raw = localStorage.getItem('sensoory_memories_prefs');
        if (!raw) return defaults;
        const parsed = JSON.parse(raw);
        return {
          enabled: parsed.enabled !== false,
          snoozeUntil: typeof parsed.snoozeUntil === 'string' ? parsed.snoozeUntil : '',
          hiddenIds: Array.isArray(parsed.hiddenIds) ? parsed.hiddenIds : [],
          optInNotify: Boolean(parsed.optInNotify)
        };
      } catch (e) {
        return defaults;
      }
    }

    function saveMemoriesPrefs(prefs) {
      try {
        localStorage.setItem('sensoory_memories_prefs', JSON.stringify(prefs));
      } catch (e) {}
    }

    function isLeapYear(y) {
      return (y % 4 === 0 && y % 100 !== 0) || (y % 400 === 0);
    }

    function parseMemoryDate(raw) {
      if (!raw) return null;
      if (typeof raw === 'number') {
        const d = new Date(raw);
        return Number.isNaN(d.getTime()) ? null : { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
      }
      const s = String(raw).trim();
      const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (iso) return { y: Number(iso[1]), m: Number(iso[2]), d: Number(iso[3]) };
      const d = new Date(s);
      return Number.isNaN(d.getTime()) ? null : { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
    }

    function getOnThisDayMemories(uid) {
      if (!uid) return { groups: [], totalCount: 0, snoozed: false, disabled: false };
      const prefs = getMemoriesPrefs();
      const now = new Date();
      const todayY = now.getFullYear();
      const todayM = now.getMonth() + 1;
      const todayD = now.getDate();
      const todayIso = `${todayY}-${String(todayM).padStart(2, '0')}-${String(todayD).padStart(2, '0')}`;
      const isSnoozed = Boolean(prefs.snoozeUntil && prefs.snoozeUntil >= todayIso);
      if (!prefs.enabled) return { groups: [], totalCount: 0, snoozed: false, disabled: true };
      if (isSnoozed) return { groups: [], totalCount: 0, snoozed: true, snoozeUntil: prefs.snoozeUntil, disabled: false };

      const hiddenSet = new Set(prefs.hiddenIds || []);
      const seenKeys = new Set();
      const rawMatches = [];
      const nonLeapToday = !isLeapYear(todayY);

      const checkDateMatch = (pd) => {
        if (!pd || pd.y >= todayY) return { match: false, leapLabel: '' };
        if (pd.m === todayM && pd.d === todayD) return { match: true, leapLabel: '' };
        // Leap day graceful handling: show Feb 29 memories on Feb 28 (or Mar 1) in non-leap years
        if (nonLeapToday && pd.m === 2 && pd.d === 29 && ((todayM === 2 && todayD === 28) || (todayM === 3 && todayD === 1))) {
          return { match: true, leapLabel: `Logged on leap day (Feb 29, ${pd.y})` };
        }
        return { match: false, leapLabel: '' };
      };

      // 1. Diary entries first (prefer dateExperienced over createdAt)
      state.diaryEntries
        .filter((d) => d.userId === uid)
        .forEach((d) => {
          if (hiddenSet.has(d.id)) return;
          const dateSource = d.dateExperienced || d.createdAt;
          const dateLabel = d.dateExperienced ? 'Date experienced' : 'Date logged';
          const pd = parseMemoryDate(dateSource);
          const { match, leapLabel } = checkDateMatch(pd);
          if (!match) return;
          const cid = resolveCanonicalExpId(d.experienceId);
          const exp = state.experiences.find((e) => e.id === cid);
          if (!exp) return;
          seenKeys.add(`${pd.y}_${cid}`);
          rawMatches.push({
            id: d.id,
            source: 'diary',
            year: pd.y,
            yearsAgo: todayY - pd.y,
            exp,
            rating: d.rating || null,
            text: d.notes || d.review || d.content || '',
            dateStr: d.dateExperienced || formatExactDate(d.createdAt),
            dateLabel,
            leapLabel,
            who: d.who || d.company || '',
            where: d.where || d.location || '',
            isPrivate: d.visibility === 'private'
          });
        });

      // 2. Past reviews if not already represented by a diary entry for the same year & experience
      state.reviews
        .filter((r) => r.userId === uid)
        .forEach((r) => {
          if (hiddenSet.has(r.id)) return;
          const pd = parseMemoryDate(r.dateExperienced || r.createdAt);
          const { match, leapLabel } = checkDateMatch(pd);
          if (!match) return;
          const cid = resolveCanonicalExpId(r.experienceId);
          if (seenKeys.has(`${pd.y}_${cid}`)) return;
          const exp = state.experiences.find((e) => e.id === cid);
          if (!exp) return;
          seenKeys.add(`${pd.y}_${cid}`);
          rawMatches.push({
            id: r.id,
            source: 'review',
            year: pd.y,
            yearsAgo: todayY - pd.y,
            exp,
            rating: r.rating || null,
            text: r.content || '',
            dateStr: r.dateExperienced || formatExactDate(r.createdAt),
            dateLabel: r.dateExperienced ? 'Date experienced' : 'Date logged',
            leapLabel,
            who: r.who || '',
            where: r.where || '',
            isPrivate: r.visibility === 'private'
          });
        });

      // Group by year descending with warm headings
      const byYear = new Map();
      rawMatches.sort((a, b) => b.year - a.year).forEach((m) => {
        if (!byYear.has(m.year)) byYear.set(m.year, []);
        byYear.get(m.year).push(m);
      });

      const groups = Array.from(byYear.entries()).map(([yr, items]) => {
        const ago = todayY - yr;
        const heading = ago === 1 ? 'One year ago today' : ago === 2 ? 'Two years ago today' : `On this day in ${yr}`;
        return { year: yr, yearsAgo: ago, heading, items };
      });

      return { groups, totalCount: rawMatches.length, snoozed: false, disabled: false };
    }

    function openShareMemoryModal(memoryId) {
      if (!isSignedInMember()) return;
      const { groups } = getOnThisDayMemories(state.user.uid);
      let mem = null;
      for (const g of groups) {
        const f = g.items.find((it) => it.id === memoryId);
        if (f) { mem = f; break; }
      }
      if (!mem) { showToast('Memory not found.', 'error'); return; }
      const root = document.getElementById('modal-root');
      let includePrivate = !mem.isPrivate;

      const draw = () => {
        const displayText = includePrivate ? (mem.text || '') : '';
        root.innerHTML = `
          <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" onclick="if(event.target===this) window.Sensoory.closeModal()">
            <div class="bg-white rounded-3xl max-w-md w-full p-6 shadow-float border border-[#EAE8E1] space-y-4">
              <div class="flex items-center justify-between">
                <h3 class="font-display font-bold text-lg text-[#222222]">Share Memory Card</h3>
                <button type="button" onclick="window.Sensoory.closeModal()" class="p-1.5 rounded-full hover:bg-[#FAF9F5] text-[#858585]"><i data-lucide="x" class="w-4 h-4"></i></button>
              </div>
              <div class="rounded-2xl bg-[#FAF9F5] border border-[#F6D978] p-5 space-y-2.5">
                <p class="text-[11px] font-bold uppercase tracking-wider text-[#6A5308]">On this day in ${mem.year} · Sensoory</p>
                <p class="font-display font-extrabold text-lg text-[#222222] leading-snug">${escapeHtml(mem.exp.title)}</p>
                ${mem.rating ? `<div class="flex items-center gap-1.5">${renderStarsDisplay(mem.rating, 14, mem.id)}<span class="text-xs font-bold text-[#6A5308]">${Number(mem.rating).toFixed(1)}</span></div>` : ''}
                ${displayText ? `<p class="text-xs text-[#444444] leading-relaxed italic">"${escapeHtml(displayText.slice(0, 260))}"</p>` : `<p class="text-[11px] text-[#858585] italic">Private note excluded from share card.</p>`}
                <p class="text-[11px] text-[#858585] pt-1">${escapeHtml(mem.dateLabel)}: ${escapeHtml(mem.dateStr)}</p>
              </div>
              ${mem.isPrivate ? `
                <label class="flex items-center gap-2 text-xs text-[#555555] cursor-pointer">
                  <input type="checkbox" id="mem-share-include-private" ${includePrivate ? 'checked' : ''} class="accent-[#222222]" />
                  <span>Include my private diary text on this shared card</span>
                </label>
              ` : ''}
              <div class="flex gap-2">
                <button type="button" id="mem-copy-share-btn" class="flex-1 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">Copy Share Text & Link</button>
                <button type="button" onclick="window.Sensoory.closeModal()" class="px-4 py-2.5 rounded-xl border border-[#EAE8E1] text-xs font-semibold text-[#222222]">Close</button>
              </div>
            </div>
          </div>
        `;
        lucide.createIcons();
        const cb = document.getElementById('mem-share-include-private');
        if (cb) cb.onchange = () => { includePrivate = cb.checked; draw(); };
        const copyBtn = document.getElementById('mem-copy-share-btn');
        if (copyBtn) copyBtn.onclick = async () => {
          const shareUrl = `https://sensoory.com/experience/${encodeURIComponent(mem.exp.slug || mem.exp.id)}/`;
          const shareText = `${mem.yearsAgo === 1 ? 'One year ago today' : `On this day in ${mem.year}`}: ${mem.exp.title}${mem.rating ? ` (${Number(mem.rating).toFixed(1)}★)` : ''}${displayText ? `\n"${displayText.slice(0, 260)}"` : ''}`;
          const res = await shareContent({ title: mem.exp.title, text: shareText, url: shareUrl });
          if (res.shared) {
            showToast('Memory shared!');
          } else if (!res.cancelled) {
            await copyTextToClipboard(`${shareText}\n${shareUrl}`);
            showToast('Memory card text & link copied!');
          }
          closeModal();
        };
      };
      draw();
    }

    function renderMemoriesPanelHtml(isOwn) {
      if (!isOwn) return '';
      const prefs = getMemoriesPrefs();
      const data = getOnThisDayMemories(state.user.uid);
      const snoozeControls = `
        <div class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div class="flex items-center gap-2 text-[#555555]">
            <i data-lucide="lock" class="w-3.5 h-3.5 text-[#6A5308]"></i>
            <span>Memories are <strong>private to you</strong> by default.</span>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" onclick="window.Sensoory.toggleMemoriesEnabled()" class="px-3 py-1.5 rounded-xl border border-[#EAE8E1] bg-white hover:border-[#222222] font-semibold text-[#222222]">
              ${prefs.enabled ? 'Turn Memories Off' : 'Turn Memories On'}
            </button>
            ${prefs.enabled ? `
              <select onchange="if(this.value) window.Sensoory.snoozeMemories(this.value)" class="px-2.5 py-1.5 rounded-xl border border-[#EAE8E1] bg-white text-xs font-semibold text-[#222222]">
                <option value="">Snooze...</option>
                <option value="7">Snooze 7 days</option>
                <option value="30">Snooze 30 days</option>
                <option value="clear">Clear snooze</option>
              </select>
            ` : ''}
          </div>
        </div>
      `;

      if (data.disabled) {
        return `<div class="space-y-4">${snoozeControls}<div class="bg-white border border-[#EAE8E1] rounded-2xl p-8 text-center text-sm text-[#858585]">Memories are turned off. You can turn them back on anytime above.</div></div>`;
      }
      if (data.snoozed) {
        return `<div class="space-y-4">${snoozeControls}<div class="bg-white border border-[#EAE8E1] rounded-2xl p-8 text-center text-sm text-[#858585]">Memories are snoozed until <strong>${escapeHtml(data.snoozeUntil)}</strong>.</div></div>`;
      }
      if (data.totalCount === 0) {
        return `
          <div class="space-y-4">
            ${snoozeControls}
            <div class="bg-white border border-[#EAE8E1] rounded-3xl p-10 text-center space-y-2 shadow-editorial">
              <p class="font-display font-bold text-lg text-[#222222]">No memories from this date yet.</p>
              <p class="text-sm text-[#858585]">Log one feeling today, and future you will thank you.</p>
              <button type="button" onclick="window.Sensoory.openReviewModal()" class="mt-3 px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">+ Log Today's Feeling</button>
            </div>
          </div>
        `;
      }

      return `
        <div class="space-y-6">
          ${snoozeControls}
          ${data.groups.map((g) => `
            <div class="space-y-3">
              <h3 class="font-display font-bold text-base text-[#222222]">${escapeHtml(g.heading)}</h3>
              <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                ${g.items.map((m) => `
                  <article class="bg-white border border-[#EAE8E1] rounded-2xl p-5 shadow-editorial space-y-3">
                    <div class="flex items-start justify-between gap-2">
                      <div>
                        <a href="/experience/${encodeURIComponent(m.exp.slug || m.exp.id)}/" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${m.exp.id}' })" class="font-display font-bold text-sm text-[#222222] hover:underline">${escapeHtml(m.exp.title)}</a>
                        <p class="text-[11px] text-[#858585] mt-0.5">${escapeHtml(m.dateLabel)}: ${escapeHtml(m.dateStr)}${m.leapLabel ? ` · <span class="text-[#6A5308] font-semibold">${escapeHtml(m.leapLabel)}</span>` : ''}</p>
                      </div>
                      ${m.rating ? `<span class="text-xs font-bold px-2 py-0.5 rounded-full bg-[#FDF7DF] text-[#6A5308] border border-[#F6D978]">${Number(m.rating).toFixed(1)}★</span>` : ''}
                    </div>
                    ${m.text ? `<p class="text-xs text-[#444444] leading-relaxed">${escapeHtml(m.text)}</p>` : ''}
                    ${(m.who || m.where || m.isPrivate) ? `
                      <div class="flex flex-wrap gap-1.5 text-[10px] font-semibold">
                        ${m.where ? `<span class="px-2 py-0.5 rounded-full bg-[#FAF9F5] border border-[#EAE8E1] text-[#555555]">Where: ${escapeHtml(m.where)}</span>` : ''}
                        ${m.who ? `<span class="px-2 py-0.5 rounded-full bg-[#FAF9F5] border border-[#EAE8E1] text-[#555555]">Who: ${escapeHtml(m.who)}</span>` : ''}
                        ${m.isPrivate ? `<span class="px-2 py-0.5 rounded-full bg-[#FAF9F5] border border-[#EAE8E1] text-[#6A5308]">Private</span>` : ''}
                      </div>
                    ` : ''}
                    <div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#EAE8E1]">
                      <a href="/experience/${encodeURIComponent(m.exp.slug || m.exp.id)}/" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${m.exp.id}' })" class="px-2.5 py-1 rounded-lg bg-[#FAF9F5] border border-[#EAE8E1] text-[11px] font-semibold text-[#222222]">View</a>
                      <button type="button" onclick="window.Sensoory.openReviewModal('${m.exp.id}')" class="px-2.5 py-1 rounded-lg bg-[#F6D978] text-[11px] font-bold text-[#222222]">Log Again / How does this feel now?</button>
                      <button type="button" onclick="window.Sensoory.openShareMemoryModal('${m.id}')" class="px-2.5 py-1 rounded-lg bg-white border border-[#EAE8E1] text-[11px] font-semibold text-[#222222]">Share</button>
                      <button type="button" onclick="window.Sensoory.hideMemory('${m.id}')" class="ml-auto px-2 py-1 rounded-lg text-[11px] text-[#858585] hover:text-red-600">Hide</button>
                    </div>
                  </article>
                `).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      `;
    }

    function renderDiscoverHubView() {
      const todayLine = [
        'You do not have to feel better today. Small is enough.',
        'Ordinary moments count as much as big milestones.',
        'Quiet feelings are allowed to take up space here.'
      ][new Date().getDay() % 3];
      return `
        <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-10 animate-view">
          <div class="space-y-2">
            <h1 class="font-display font-extrabold text-3xl sm:text-4xl text-[#222222]">Discover</h1>
            <p class="text-sm sm:text-base text-[#666666]">Find feelings to try by mood, country, season, and community picks.</p>
          </div>
          <div class="bg-[#FDF7DF] border border-[#F6D978] rounded-3xl p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <p class="text-[11px] font-bold uppercase tracking-wider text-[#6A5308]">Daily note</p>
              <p class="font-display font-bold text-base text-[#222222] mt-1">${escapeHtml(todayLine)}</p>
            </div>
            <button type="button" onclick="window.Sensoory.triggerSurpriseMe(true)" class="px-4 py-2.5 rounded-xl bg-[#222222] text-white text-xs font-display font-bold">Surprise me</button>
          </div>
          <section class="space-y-3">
            <h2 class="font-display font-bold text-lg text-[#222222]">Find a feeling for your mood</h2>
            <div class="flex flex-wrap gap-2">
              ${[
                { label: 'Calm', mood: 'calm' },
                { label: 'Nostalgic', mood: 'nostalgia' },
                { label: 'With friends', mood: 'friends' },
                { label: 'At home', mood: 'home' },
                { label: 'Late night', mood: 'night' },
                { label: 'Rainy day', mood: 'rain' }
              ].map((m) => `<button type="button" onclick="window.Sensoory.navigate('experiences', { mood: '${m.mood}' })" class="px-4 py-2.5 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]">${m.label}</button>`).join('')}
            </div>
          </section>
          <section class="space-y-3">
            <h2 class="font-display font-bold text-lg text-[#222222]">Where are you going?</h2>
            <div class="flex flex-wrap gap-2.5">
              ${COUNTRY_PAGES.map((cp) => `<a href="/countries/${cp.slug}/" onclick="window.Sensoory.handleLink(event, 'country-detail', { countrySlug: '${cp.slug}' })" class="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]"><span>${cp.flag}</span><span>${escapeHtml(cp.name)}</span></a>`).join('')}
            </div>
          </section>
          <section class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <a href="/lists/" onclick="window.Sensoory.handleLink(event, 'lists')" class="block text-left bg-white border border-[#EAE8E1] hover:border-[#222222] rounded-2xl p-5 shadow-editorial space-y-1 transition">
              <p class="font-display font-bold text-base text-[#222222]">Curated Lists</p>
              <p class="text-xs text-[#666666]">Themed sets of human moments to try and save.</p>
            </a>
            <a href="/showdowns/" onclick="window.Sensoory.handleLink(event, 'showdowns')" class="block text-left bg-white border border-[#EAE8E1] hover:border-[#222222] rounded-2xl p-5 shadow-editorial space-y-1 transition">
              <p class="font-display font-bold text-base text-[#222222]">Showdowns</p>
              <p class="text-xs text-[#666666]">Vote between two favourite everyday feelings.</p>
            </a>
            <a href="/members/" onclick="window.Sensoory.handleLink(event, 'members')" class="block text-left bg-white border border-[#EAE8E1] hover:border-[#222222] rounded-2xl p-5 shadow-editorial space-y-1 transition">
              <p class="font-display font-bold text-base text-[#222222]">Members</p>
              <p class="text-xs text-[#666666]">Explore honest notes from real Sensoory members.</p>
            </a>
            <a href="/activity/" onclick="window.Sensoory.handleLink(event, 'activity')" class="block text-left bg-white border border-[#EAE8E1] hover:border-[#222222] rounded-2xl p-5 shadow-editorial space-y-1 transition">
              <p class="font-display font-bold text-base text-[#222222]">Activity</p>
              <p class="text-xs text-[#666666]">Recent community ratings, lists, and notifications.</p>
            </a>
          </section>
        </div>
      `;
    }

    function renderContactView() {
      const signedIn = isSignedInMember();
      return `
        <div class="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-8 animate-view">
          <div class="space-y-2">
            <h1 class="font-display font-extrabold text-3xl text-[#222222]">Help &amp; Contact</h1>
            <p class="text-sm text-[#666666]">Send a private note straight to the Sensoory team. We reply as soon as we can.</p>
          </div>
          <form id="contact-form" class="bg-white border border-[#EAE8E1] rounded-3xl p-6 sm:p-8 shadow-editorial space-y-4">
            <input type="text" name="_gotcha" class="hidden" tabindex="-1" autocomplete="off" />
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label class="block text-xs font-semibold text-[#222222] mb-1">Your name</label>
                <input required name="name" type="text" placeholder="Alex" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-[#222222] mb-1">Email</label>
                <input required name="email" type="email" placeholder="you@example.com" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]" />
              </div>
            </div>
            <div>
              <label class="block text-xs font-semibold text-[#222222] mb-1">Topic</label>
              <select name="topic" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]">
                <option value="Feedback">Feedback</option>
                <option value="Bug report">Bug report</option>
                <option value="Suggest a feeling">Suggest a feeling</option>
                <option value="Privacy & account">Privacy &amp; account</option>
              </select>
            </div>
            <div>
              <label class="block text-xs font-semibold text-[#222222] mb-1">Message</label>
              <textarea required name="message" rows="4" placeholder="How can we help?" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]"></textarea>
            </div>
            <label class="flex items-start gap-2 text-xs text-[#666666] cursor-pointer">
              <input required type="checkbox" name="consent" class="mt-0.5 accent-[#222222]" />
              <span>I agree to let Sensoory use my email only to reply to this message.</span>
            </label>
            <button type="submit" class="px-6 py-3 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm">Send message</button>
            <p class="text-[11px] text-[#858585]">Contact delivery activates once the Formspree endpoint is configured in <code>FORMSPREE_ENDPOINT</code>.</p>
          </form>
          <section class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-3xl p-6 space-y-3">
            <h2 class="font-display font-bold text-lg text-[#222222]">Private message to admin</h2>
            <p class="text-xs text-[#666666]">One private thread per logged-in member. Only you and the Sensoory admin can read your messages.</p>
            ${signedIn ? `
              <button type="button" onclick="window.Sensoory.openAdminChatNotice()" class="px-4 py-2.5 rounded-xl bg-[#222222] text-white text-xs font-display font-bold">Open private thread</button>
            ` : `
              <button type="button" onclick="window.Sensoory.openAuthModal('login')" class="px-4 py-2.5 rounded-xl bg-white border border-[#EAE8E1] text-[#222222] text-xs font-semibold">Sign in to message admin</button>
            `}
          </section>
        </div>
      `;
    }

    const DAILY_FEELINGS = [
      { id: 'happy', emoji: '😊', label: 'Happy' },
      { id: 'calm', emoji: '😌', label: 'Calm' },
      { id: 'loved', emoji: '🥰', label: 'Loved' },
      { id: 'excited', emoji: '🤩', label: 'Excited' },
      { id: 'grateful', emoji: '🙏', label: 'Grateful' },
      { id: 'nostalgic', emoji: '🕰️', label: 'Nostalgic' },
      { id: 'tired', emoji: '😴', label: 'Tired' },
      { id: 'sad', emoji: '😢', label: 'Sad' },
      { id: 'lonely', emoji: '🫂', label: 'Lonely' },
      { id: 'anxious', emoji: '😰', label: 'Anxious' },
      { id: 'angry', emoji: '😠', label: 'Angry' },
      { id: 'okay', emoji: '🙂', label: 'Okay' }
    ];

    function getLocalDateKey(d = new Date()) {
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function getMoodCalendarData() {
      try {
        const expectedOwner = isSignedInMember() ? state.user.uid : '__guest__';
        const storedOwner = localStorage.getItem(MOOD_CALENDAR_OWNER_KEY) || '';
        if (storedOwner && storedOwner !== expectedOwner) {
          return state.moodCalendar || {};
        }
        const local = JSON.parse(localStorage.getItem('sensoory_mood_calendar') || '{}') || {};
        return { ...local, ...(state.moodCalendar || {}) };
      } catch (e) {
        return state.moodCalendar || {};
      }
    }

    function persistMoodCalendarData(cal) {
      const prevCal = { ...(state.moodCalendar || {}) };
      state.moodCalendar = cal;
      triggerHaptic('success');
      const ownerTag = isSignedInMember() && state.user ? state.user.uid : '__guest__';
      try {
        localStorage.setItem('sensoory_mood_calendar', JSON.stringify(cal));
        localStorage.setItem(MOOD_CALENDAR_OWNER_KEY, ownerTag);
      } catch (e) {}
      if (isSignedInMember() && firebaseReady && db && state.user) {
        setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'moodCalendars', state.user.uid), {
          entries: cal,
          ownerId: state.user.uid,
          updatedAt: Date.now()
        }, { merge: true }).catch(() => {
          if (typeof navigator !== 'undefined' && navigator.onLine !== false) {
            state.moodCalendar = prevCal;
            try { localStorage.setItem('sensoory_mood_calendar', JSON.stringify(prevCal)); } catch (e) {}
            render();
            showToast('Could not save mood check-in. Restored previous state.', 'error');
          }
        });
      }
    }

    async function syncMoodCalendarOnAuth(user) {
      if (!user || user.isAnonymous || !firebaseReady || !db) return;
      if (typeof state.moodCalendarUnsub === 'function') {
        try { state.moodCalendarUnsub(); } catch (e) {}
        state.moodCalendarUnsub = null;
      }
      const targetUid = user.uid;
      const ref = doc(db, 'artifacts', appId, 'public', 'data', 'moodCalendars', targetUid);
      try {
        const snap = await getDoc(ref);
        if (!isSignedInMember() || state.user.uid !== targetUid) return;
        const remote = (snap.exists() && snap.data()?.entries) ? snap.data().entries : {};
        let local = {};
        let storedOwner = '';
        try {
          storedOwner = localStorage.getItem(MOOD_CALENDAR_OWNER_KEY) || '';
          // Only merge local entries created during a guest session or already owned by this exact user
          if (!storedOwner || storedOwner === '__guest__' || storedOwner === targetUid) {
            local = JSON.parse(localStorage.getItem('sensoory_mood_calendar') || '{}') || {};
          }
        } catch (e) {}
        const merged = { ...remote };
        let needsWrite = false;
        Object.keys(local).forEach((k) => {
          if (!merged[k] || (local[k]?.updatedAt || 0) > (merged[k]?.updatedAt || 0)) {
            merged[k] = local[k];
            needsWrite = true;
          }
        });
        state.moodCalendar = merged;
        try {
          localStorage.setItem('sensoory_mood_calendar', JSON.stringify(merged));
          localStorage.setItem(MOOD_CALENDAR_OWNER_KEY, targetUid);
        } catch (e) {}
        if (needsWrite) {
          await setDoc(ref, { entries: merged, ownerId: targetUid, updatedAt: Date.now() }, { merge: true });
        }
      } catch (e) {}

      state.moodCalendarUnsub = onSnapshot(ref, (snap) => {
        if (!isSignedInMember() || state.user.uid !== targetUid) return;
        if (snap.exists() && snap.data()?.entries) {
          const remote = snap.data().entries;
          state.moodCalendar = { ...state.moodCalendar, ...remote };
          try {
            localStorage.setItem('sensoory_mood_calendar', JSON.stringify(state.moodCalendar));
            localStorage.setItem(MOOD_CALENDAR_OWNER_KEY, targetUid);
          } catch (e) {}
          if (state.route === 'calendar' || state.route === 'home') render();
        }
      }, () => {});
    }

    function getLinkedExperiencesForDate(dateKey) {
      const uid = isSignedInMember() ? state.user.uid : null;
      if (!uid) return [];
      const items = [];
      const seen = new Set();
      (state.diaryEntries || []).forEach((d) => {
        if (d.userId !== uid) return;
        const dk = d.dateExperienced || (d.createdAt ? getLocalDateKey(new Date(d.createdAt)) : '');
        if (dk === dateKey) {
          const exp = state.experiences.find((e) => e.id === d.experienceId);
          const key = `d-${d.id}`;
          if (!seen.has(key)) {
            seen.add(key);
            items.push({ title: d.experienceTitle || exp?.title || 'Logged feeling', rating: d.rating, note: d.notes || d.memory || '', expId: d.experienceId });
          }
        }
      });
      (state.reviews || []).forEach((r) => {
        if (r.userId !== uid) return;
        const dk = r.dateExperienced || (r.createdAt ? getLocalDateKey(new Date(r.createdAt)) : '');
        if (dk === dateKey) {
          const exp = state.experiences.find((e) => e.id === r.experienceId);
          const key = `r-${r.experienceId}`;
          if (!seen.has(key)) {
            seen.add(key);
            items.push({ title: exp?.title || 'Reviewed feeling', rating: r.rating, note: r.content || '', expId: r.experienceId });
          }
        }
      });
      return items;
    }

    function renderCalendarView() {
      const cal = getMoodCalendarData();
      const year = state.calendarYear;
      const month = state.calendarMonth;
      const todayKey = getLocalDateKey();
      const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      const dayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const firstDay = new Date(year, month, 1).getDay();
      const daysInMonth = new Date(year, month + 1, 0).getDate();
      const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}-`;

      const monthCounts = {};
      let monthTotal = 0;
      Object.keys(cal).forEach((k) => {
        if (k.startsWith(monthPrefix) && cal[k]?.id) {
          monthTotal++;
          const mid = cal[k].id;
          monthCounts[mid] = (monthCounts[mid] || 0) + 1;
        }
      });
      let topMood = null;
      let topCount = 0;
      Object.entries(monthCounts).forEach(([mid, cnt]) => {
        if (cnt > topCount) {
          topCount = cnt;
          topMood = DAILY_FEELINGS.find((f) => f.id === mid) || null;
        }
      });

      const cells = [];
      for (let i = 0; i < firstDay; i++) {
        cells.push('<div class="h-14 sm:h-16 rounded-2xl bg-[#FAF9F5]/40"></div>');
      }
      for (let day = 1; day <= daysInMonth; day++) {
        const dk = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const entry = cal[dk];
        const linked = getLinkedExperiencesForDate(dk);
        const isToday = dk === todayKey;
        cells.push(`
          <button type="button" data-cal-day="${dk}" onclick="window.Sensoory.openCalendarDayModal('${dk}')" class="h-14 sm:h-16 rounded-2xl border p-1.5 flex flex-col items-center justify-between transition active:scale-95 ${
            isToday
              ? 'bg-[#FDF7DF] border-[#222222] ring-1 ring-[#F6D978]'
              : entry
              ? 'bg-white border-[#EAE8E1] hover:border-[#222222]'
              : 'bg-[#FAF9F5]/70 border-transparent hover:border-[#EAE8E1]'
          }">
            <span class="text-[11px] font-semibold ${isToday ? 'text-[#222222]' : 'text-[#858585]'}">${day}</span>
            <span data-cal-emoji class="text-lg leading-none" aria-hidden="true">${entry ? entry.emoji : ''}</span>
            <span class="flex items-center gap-0.5 h-1.5">
              ${entry?.note ? '<span class="w-1.5 h-1.5 rounded-full bg-[#C8A128]" title="Has note"></span>' : ''}
              ${linked.length > 0 ? '<span class="w-1.5 h-1.5 rounded-full bg-[#222222]" title="Linked experience"></span>' : ''}
            </span>
          </button>
        `);
      }

      const signedIn = isSignedInMember();

      return `
        <div class="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-8 space-y-6 animate-view">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div>
              <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FDF7DF] border border-[#F6D978] text-[11px] font-bold text-[#6A5308]">
                <i data-lucide="lock" class="w-3 h-3"></i>
                Private to you
              </span>
              <h1 class="font-display font-extrabold text-2xl sm:text-3xl text-[#222222] mt-2">Mood Calendar</h1>
              <p class="text-xs sm:text-sm text-[#666666] mt-1">Your daily check-ins and notes stay private. Never posted to the activity feed. No streaks or guilt.</p>
            </div>
            <div class="text-xs text-[#666666] bg-white border border-[#EAE8E1] rounded-2xl px-3.5 py-2.5">
              ${signedIn
                ? '<span class="font-semibold text-emerald-700">Synced privately across your devices</span>'
                : '<span>Saved on this device. </span><button type="button" onclick="window.Sensoory.openAuthModal(\'signup\', \'Sign up to sync your private mood calendar across devices.\')" class="font-bold text-[#222222] underline">Sign in to sync</button>'}
            </div>
          </div>

          <section class="bg-white border border-[#EAE8E1] rounded-3xl p-4 sm:p-6 shadow-editorial space-y-4">
            <div class="flex items-center justify-between gap-2">
              <button type="button" onclick="window.Sensoory.changeCalendarMonth(-1)" class="px-3 py-2 rounded-xl border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]" aria-label="Previous month">← Prev</button>
              <div class="text-center">
                <h2 class="font-display font-extrabold text-lg sm:text-xl text-[#222222]">${monthNames[month]} ${year}</h2>
                <button type="button" onclick="window.Sensoory.jumpCalendarToday()" class="text-[11px] font-semibold text-[#6A5308] hover:underline">Jump to today</button>
              </div>
              <button type="button" onclick="window.Sensoory.changeCalendarMonth(1)" class="px-3 py-2 rounded-xl border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]" aria-label="Next month">Next →</button>
            </div>

            <div class="grid grid-cols-7 gap-1.5 text-center sensoory-cal-grid-enter">
              ${dayLabels.map((d) => `<div class="text-[11px] font-bold text-[#858585] py-1">${d}</div>`).join('')}
              ${cells.join('')}
            </div>

            <p class="text-[11px] text-[#858585] text-center">Tap any day to view or edit your feeling, add a short note, or see experiences logged that day.</p>
          </section>

          <section class="bg-white border border-[#EAE8E1] rounded-3xl p-5 sm:p-6 shadow-editorial space-y-4">
            <h3 class="font-display font-bold text-base text-[#222222]">${monthNames[month]} Recap</h3>
            ${monthTotal === 0 ? `
              <p class="text-sm text-[#666666]">No check-ins yet for ${monthNames[month]}. Tap today above whenever you feel ready.</p>
            ` : `
              <div class="grid grid-cols-2 gap-3">
                <div class="p-4 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1]">
                  <p class="text-[11px] font-semibold text-[#858585]">Days checked in</p>
                  <p class="font-display font-extrabold text-2xl text-[#222222] mt-1">${monthTotal}</p>
                </div>
                <div class="p-4 rounded-2xl bg-[#FDF7DF] border border-[#F6D978]">
                  <p class="text-[11px] font-semibold text-[#6A5308]">Most common feeling</p>
                  <p class="font-display font-extrabold text-xl text-[#222222] mt-1">${topMood ? `${topMood.emoji} ${topMood.label}` : 'Mixed'}</p>
                </div>
              </div>
              <div class="flex flex-wrap gap-2">
                ${Object.entries(monthCounts).sort((a, b) => b[1] - a[1]).map(([mid, cnt]) => {
                  const f = DAILY_FEELINGS.find((x) => x.id === mid);
                  if (!f) return '';
                  return `<span class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#FAF9F5] border border-[#EAE8E1] text-xs font-semibold text-[#222222]"><span>${f.emoji}</span><span>${f.label}</span><span class="text-[#858585]">${cnt}</span></span>`;
                }).join('')}
              </div>
            `}
          </section>
        </div>
      `;
    }

    function openCalendarDayModal(dateKey) {
      const cal = getMoodCalendarData();
      const existing = cal[dateKey] || null;
      const linked = getLinkedExperiencesForDate(dateKey);
      let pickedId = existing?.id || '';
      let noteVal = existing?.note || '';

      const root = document.getElementById('modal-root');
      if (!root) return;

      const draw = () => {
        root.innerHTML = `
          <div class="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-[#222222]/45 backdrop-blur-sm" onclick="if(event.target===this) window.Sensoory.closeModal()">
            <div class="bg-white rounded-t-3xl sm:rounded-3xl max-w-lg w-full max-h-[90dvh] flex flex-col shadow-float border border-[#EAE8E1] overflow-hidden">
              <div class="flex items-center justify-between px-6 pt-5 pb-3 border-b border-[#EAE8E1] shrink-0">
                <div>
                  <span class="text-[11px] font-bold uppercase tracking-wider text-[#6A5308]">Private check-in</span>
                  <h3 class="font-display font-extrabold text-lg text-[#222222]">${escapeHtml(dateKey)}</h3>
                </div>
                <button type="button" onclick="window.Sensoory.closeModal()" class="text-xs font-semibold text-[#858585] hover:text-[#222222] px-2 py-1">Close</button>
              </div>
              <div class="px-6 py-4 overflow-y-auto flex-1 space-y-4">
                <div class="grid grid-cols-3 sm:grid-cols-4 gap-2">
                  ${DAILY_FEELINGS.map((m) => {
                    const sel = pickedId === m.id;
                    return `<button type="button" data-cal-mood="${m.id}" aria-pressed="${sel ? 'true' : 'false'}" class="relative min-h-[60px] px-2 py-2 rounded-2xl border-2 text-xs font-semibold flex flex-col items-center justify-center gap-1 transition ${sel ? 'bg-[#F6D978] border-[#222222] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#222222] hover:border-[#222222]'}"><span data-mood-check class="absolute top-1.5 right-1.5 text-[#222222] ${sel ? '' : 'hidden'}" aria-hidden="true"><svg viewBox="0 0 12 12" class="w-3 h-3 sensoory-check-svg" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path class="sensoory-check-path" d="M2.2 6.3 4.8 8.9 9.8 3.4"></path></svg></span><span data-mood-emoji class="text-lg leading-none">${m.emoji}</span><span class="leading-tight text-center">${m.label}</span></button>`;
                  }).join('')}
                </div>
                <div>
                  <label class="block text-xs font-semibold text-[#222222] mb-1">Optional private note</label>
                  <textarea id="cal-day-note" rows="3" maxlength="280" placeholder="A short private note for yourself about today..." class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]">${escapeHtml(noteVal)}</textarea>
                </div>
                <div class="space-y-2">
                  <p class="text-xs font-bold text-[#222222]">Experiences logged on ${escapeHtml(dateKey)}</p>
                  ${linked.length === 0 ? `<p class="text-xs text-[#858585]">None logged on this day yet.</p>` : `
                    <div class="space-y-1.5">
                      ${linked.map((it) => `
                        <div class="p-3 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] flex items-center justify-between gap-2">
                          <div class="min-w-0">
                            <p class="text-xs font-bold text-[#222222]">${escapeHtml(it.title)}</p>
                            ${it.note ? `<p class="text-[11px] text-[#666666] mt-0.5">${escapeHtml(it.note)}</p>` : ''}
                          </div>
                          ${it.rating ? `<span class="text-xs font-bold text-[#6A5308] shrink-0">${Number(it.rating).toFixed(1)}★</span>` : ''}
                        </div>
                      `).join('')}
                    </div>
                  `}
                </div>
              </div>
              <div class="px-6 py-4 border-t border-[#EAE8E1] bg-white shrink-0 flex items-center justify-between gap-2">
                ${existing ? `<button type="button" id="cal-clear-btn" class="px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] text-xs font-semibold text-[#666666] hover:text-red-600">Clear day</button>` : '<span></span>'}
                <button type="button" id="cal-save-btn" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm transition">Save privately</button>
              </div>
            </div>
          </div>
        `;
        root.querySelectorAll('[data-cal-mood]').forEach((b) => {
          b.onclick = () => {
            const ta = document.getElementById('cal-day-note');
            if (ta) noteVal = ta.value;
            pickedId = b.dataset.calMood;
            root.querySelectorAll('[data-cal-mood]').forEach((chip) => {
              const active = chip.dataset.calMood === pickedId;
              chip.setAttribute('aria-pressed', active ? 'true' : 'false');
              chip.classList.toggle('bg-[#F6D978]', active);
              chip.classList.toggle('border-[#222222]', active);
              chip.classList.toggle('bg-[#FAF9F5]', !active);
              chip.classList.toggle('border-[#EAE8E1]', !active);
              const chk = chip.querySelector('[data-mood-check]');
              if (chk) chk.classList.toggle('hidden', !active);
              if (active) {
                replayMotionClass(chip, 'sensoory-mood-ripple', 460);
                const em = chip.querySelector('[data-mood-emoji]');
                if (em) replayMotionClass(em, 'sensoory-emoji-pop', 400);
              }
            });
          };
        });
        const clearBtn = document.getElementById('cal-clear-btn');
        if (clearBtn) clearBtn.onclick = () => {
          const next = getMoodCalendarData();
          delete next[dateKey];
          persistMoodCalendarData(next);
          closeModal();
          render();
          showToast('Cleared ' + dateKey);
        };
        const saveBtn = document.getElementById('cal-save-btn');
        if (saveBtn) saveBtn.onclick = () => {
          const ta = document.getElementById('cal-day-note');
          const cleanNote = (ta ? ta.value : noteVal).trim().slice(0, 280);
          const found = DAILY_FEELINGS.find((f) => f.id === pickedId);
          if (!found) {
            showToast('Pick a feeling first.');
            return;
          }
          const next = getMoodCalendarData();
          next[dateKey] = { id: found.id, emoji: found.emoji, label: found.label, note: cleanNote, updatedAt: Date.now() };
          persistMoodCalendarData(next);
          closeModal();
          render();
          const calEmojiEl = document.querySelector(`[data-cal-day="${dateKey}"] [data-cal-emoji]`);
          if (calEmojiEl) replayMotionClass(calEmojiEl, 'sensoory-emoji-pop', 420);
          showToast('Saved privately: ' + found.emoji + ' ' + found.label);
        };
      };
      draw();
    }

    // =========================================================================
    // PLUS SHEET & ADD YOUR OWN EXPERIENCE (CUSTOM FORM + DUPLICATE SEARCH + ANTI-SPAM)
    // =========================================================================
    function openPlusSheet() {
      const root = document.getElementById('modal-root');
      if (!root) return;
      root.innerHTML = `
        <div class="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" onclick="if(event.target===this) window.Sensoory.closeModal()">
          <div class="bg-white rounded-t-3xl sm:rounded-3xl max-w-md w-full p-6 shadow-float border border-[#EAE8E1] space-y-4">
            <div class="flex items-center justify-between">
              <h3 class="font-display font-extrabold text-xl text-[#222222]">What would you like to add?</h3>
              <button type="button" onclick="window.Sensoory.closeModal()" class="text-xs font-semibold text-[#858585] hover:text-[#222222] px-2 py-1">Close</button>
            </div>
            <div class="space-y-2.5">
              <button type="button" onclick="window.Sensoory.closeModal(); window.Sensoory.openReviewModal();" class="w-full text-left p-4 rounded-2xl bg-[#FAF9F5] hover:bg-[#FDF7DF] border border-[#EAE8E1] hover:border-[#222222] transition flex items-start gap-3">
                <span class="w-10 h-10 shrink-0 rounded-xl bg-white border border-[#EAE8E1] flex items-center justify-center text-lg">🔍</span>
                <div>
                  <p class="font-display font-bold text-sm text-[#222222]">Log a feeling</p>
                  <p class="text-xs text-[#666666] mt-0.5">Search existing experiences and rate or write a note.</p>
                </div>
              </button>
              <button type="button" onclick="window.Sensoory.openCustomExperienceModal()" class="w-full text-left p-4 rounded-2xl bg-[#FDF7DF] hover:bg-[#F6D978]/60 border border-[#F6D978] hover:border-[#222222] transition flex items-start gap-3">
                <span class="w-10 h-10 shrink-0 rounded-xl bg-[#F6D978] flex items-center justify-center text-lg">✨</span>
                <div>
                  <p class="font-display font-bold text-sm text-[#222222]">Add your own experience</p>
                  <p class="text-xs text-[#666666] mt-0.5">Type any personal moment in your own words. Private by default.</p>
                </div>
              </button>
            </div>
          </div>
        </div>
      `;
    }

    function isSpamOrAbusive(text) {
      const s = String(text || '').toLowerCase();
      if (!s.trim()) return false;
      const badWords = ['http://', 'https://', 'www.', 'buy now', 'free crypto', 'casino', 'porn', 'viagra', 'kill yourself'];
      return badWords.some((w) => s.includes(w));
    }

    function checkCustomRateLimit() {
      try {
        const now = Date.now();
        const times = (JSON.parse(localStorage.getItem('sensoory_custom_rate') || '[]') || []).filter((t) => now - t < 10 * 60 * 1000);
        if (times.length >= 5) return false;
        times.push(now);
        localStorage.setItem('sensoory_custom_rate', JSON.stringify(times));
        return true;
      } catch (e) { return true; }
    }

    async function commitCustomExperience(draft, user) {
      const uid = user.uid;
      const cleanTitle = (draft.title || '').trim().slice(0, 120);
      if (!cleanTitle) return;
      const customId = `exp-custom-${uid.slice(0, 6)}-${Date.now()}`;
      const isPublic = draft.visibility === 'public';
      const expObj = {
        id: customId,
        title: cleanTitle,
        slug: slugify(cleanTitle) || customId,
        description: (draft.description || '').trim().slice(0, 320),
        categories: draft.categories && draft.categories.length ? draft.categories : ['Everyday life'],
        mood: draft.mood || '',
        where: (draft.where || '').trim().slice(0, 60),
        who: (draft.who || '').trim().slice(0, 60),
        artKey: '',
        imageUrl: '',
        createdBy: state.userProfile?.username || user.displayName || 'member',
        ownerId: uid,
        visibility: isPublic ? 'public' : 'private',
        status: isPublic ? 'pending' : 'private',
        isEditorial: false,
        isCustom: true,
        createdAt: Date.now()
      };

      // Add immediately to user's local experiences & diary so it appears on their board right away
      state.experiences = [expObj, ...state.experiences];
      const diaryObj = {
        id: `diary-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        userId: uid,
        username: state.userProfile?.username || user.displayName || 'member',
        experienceId: customId,
        experienceTitle: cleanTitle,
        rating: Number(draft.rating) || 5,
        notes: (draft.memory || '').trim().slice(0, 500),
        dateExperienced: draft.date || getLocalDateKey(),
        visibility: isPublic ? 'public' : 'private',
        createdAt: Date.now()
      };
      state.diaryEntries = [diaryObj, ...state.diaryEntries];

      if (firebaseReady && db) {
        try {
          if (isPublic) {
            await setDoc(pubDoc('experiences', customId), expObj);
          } else {
            await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'privateExperiences', customId), expObj);
          }
          await addDoc(pubCol('diaryEntries'), diaryObj);
        } catch (e) {
          console.warn('Custom experience save note:', e.message);
        }
      }
      try { localStorage.removeItem('sensoory_custom_exp_draft'); } catch (e) {}
      showToast(isPublic ? 'Added to your diary and sent for public review.' : 'Saved privately to your diary and board.');
      render();
    }

    async function restorePendingCustomDraftOnAuth(user) {
      if (!user || user.isAnonymous) return;
      try {
        const raw = localStorage.getItem('sensoory_custom_exp_draft');
        if (!raw) return;
        const draft = JSON.parse(raw);
        if (draft && draft.pendingCommit && draft.title) {
          await commitCustomExperience(draft, user);
        }
      } catch (e) {}
    }

    function openCustomExperienceModal() {
      const root = document.getElementById('modal-root');
      if (!root) return;
      let savedDraft = {};
      try { savedDraft = JSON.parse(localStorage.getItem('sensoory_custom_exp_draft') || '{}') || {}; } catch (e) {}

      let form = {
        title: savedDraft.title || '',
        description: savedDraft.description || '',
        categories: Array.isArray(savedDraft.categories) ? savedDraft.categories : ['Everyday life'],
        mood: savedDraft.mood || '',
        where: savedDraft.where || '',
        who: savedDraft.who || '',
        rating: Number(savedDraft.rating) || 5,
        memory: savedDraft.memory || '',
        date: savedDraft.date || getLocalDateKey(),
        visibility: savedDraft.visibility === 'public' ? 'public' : 'private'
      };

      const saveDraftLocal = () => {
        try { localStorage.setItem('sensoory_custom_exp_draft', JSON.stringify(form)); } catch (e) {}
      };

      const updateDuplicateSuggestions = () => {
        const box = document.getElementById('custom-dup-box');
        if (!box) return;
        const q = (form.title || '').trim().toLowerCase();
        if (q.length < 3) {
          box.innerHTML = '';
          return;
        }
        const words = q.split(/\s+/).filter((w) => w.length > 2);
        const matches = state.experiences
          .filter((e) => e.status === 'approved')
          .filter((e) => {
            const t = (e.title || '').toLowerCase();
            return t.includes(q) || (words.length >= 2 && words.every((w) => t.includes(w)));
          })
          .slice(0, 3);
        if (matches.length === 0) {
          box.innerHTML = '';
          return;
        }
        box.innerHTML = `
          <div class="p-3 rounded-2xl bg-[#FDF7DF] border border-[#F6D978] space-y-2">
            <p class="text-[11px] font-bold text-[#6A5308]">Similar experiences already exist. Tap one to log it, or keep typing if yours is different:</p>
            <div class="space-y-1.5">
              ${matches.map((m) => `
                <button type="button" onclick="window.Sensoory.closeModal(); window.Sensoory.openReviewModal('${m.id}');" class="w-full text-left px-3 py-2 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222] flex items-center justify-between gap-2">
                  <span>${escapeHtml(m.title)}</span>
                  <span class="text-[11px] text-[#6A5308] shrink-0">Log this →</span>
                </button>
              `).join('')}
            </div>
          </div>
        `;
      };

      const draw = () => {
        root.innerHTML = `
          <div class="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" onclick="if(event.target===this) window.Sensoory.closeModal()">
            <div class="bg-white rounded-t-3xl sm:rounded-3xl max-w-xl w-full max-h-[92dvh] flex flex-col shadow-float border border-[#EAE8E1] overflow-hidden">
              <div class="flex items-center justify-between px-6 pt-5 pb-3 border-b border-[#EAE8E1] shrink-0">
                <div>
                  <span class="text-[11px] font-bold uppercase tracking-wider text-[#6A5308]">Add your own experience</span>
                  <h3 class="font-display font-extrabold text-lg text-[#222222]">Put a moment in your own words</h3>
                </div>
                <button type="button" onclick="window.Sensoory.closeModal()" class="text-xs font-semibold text-[#858585] hover:text-[#222222] px-2 py-1">Close</button>
              </div>
              <form id="custom-exp-form" class="px-6 py-4 overflow-y-auto flex-1 space-y-4">
                <div>
                  <label class="block text-xs font-bold text-[#222222] mb-1">Title <span class="text-red-600">*</span></label>
                  <input id="custom-exp-title" required maxlength="120" type="text" value="${escapeHtml(form.title)}" placeholder="Hearing my daughter laugh in kitchen. First salary credit message. Rain on train window going home." class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]" />
                  <div id="custom-dup-box" class="mt-2"></div>
                </div>
                <div>
                  <label class="block text-xs font-semibold text-[#222222] mb-1">Short description (optional)</label>
                  <textarea id="custom-exp-desc" rows="2" maxlength="320" placeholder="What makes this moment feel the way it does?" class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]">${escapeHtml(form.description)}</textarea>
                </div>
                <div>
                  <label class="block text-xs font-semibold text-[#222222] mb-1.5">Categories</label>
                  <div class="flex flex-wrap gap-1.5">
                    ${CATEGORIES.map((cat) => {
                      const sel = form.categories.includes(cat);
                      return `<button type="button" data-cust-cat="${escapeHtml(cat)}" class="px-3 py-1.5 rounded-xl border text-[11px] font-semibold transition ${sel ? 'bg-[#F6D978] border-[#222222] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#555555]'}">${escapeHtml(cat)}</button>`;
                    }).join('')}
                  </div>
                </div>
                <div>
                  <label class="block text-xs font-semibold text-[#222222] mb-1.5">Mood</label>
                  <div class="flex flex-wrap gap-1.5">
                    ${DAILY_FEELINGS.map((m) => {
                      const sel = form.mood === m.id;
                      return `<button type="button" data-cust-mood="${m.id}" class="px-2.5 py-1.5 rounded-xl border text-[11px] font-semibold transition ${sel ? 'bg-[#F6D978] border-[#222222] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#555555]'}">${m.emoji} ${m.label}</button>`;
                    }).join('')}
                  </div>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Where (optional)</label>
                    <input id="custom-exp-where" maxlength="60" type="text" value="${escapeHtml(form.where)}" placeholder="Kitchen, train, home" class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]" />
                  </div>
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Who with (optional)</label>
                    <input id="custom-exp-who" maxlength="60" type="text" value="${escapeHtml(form.who)}" placeholder="Solo, family, friends" class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]" />
                  </div>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Rating</label>
                    <div class="flex items-center gap-1.5">
                      ${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-cust-star="${n}" aria-label="${n} stars" class="w-10 h-10 rounded-xl border text-xl transition ${form.rating >= n ? 'bg-[#F6D978] border-[#222222] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#C4C0B2]'}">★</button>`).join('')}
                    </div>
                  </div>
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Date</label>
                    <input id="custom-exp-date" type="date" value="${escapeHtml(form.date)}" class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]" />
                  </div>
                </div>
                <div>
                  <label class="block text-xs font-semibold text-[#222222] mb-1">One-line memory (optional)</label>
                  <input id="custom-exp-memory" maxlength="240" type="text" value="${escapeHtml(form.memory)}" placeholder="A small detail you want to remember later" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]" />
                </div>
                <div class="p-3.5 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] space-y-2">
                  <p class="text-xs font-bold text-[#222222]">Visibility</p>
                  <div class="flex gap-2">
                    <button type="button" data-cust-vis="private" class="flex-1 py-2 px-3 rounded-xl border text-xs font-bold transition ${form.visibility === 'private' ? 'bg-[#F6D978] border-[#222222] text-[#222222]' : 'bg-white border-[#EAE8E1] text-[#666666]'}">🔒 Private (default)</button>
                    <button type="button" data-cust-vis="public" class="flex-1 py-2 px-3 rounded-xl border text-xs font-bold transition ${form.visibility === 'public' ? 'bg-[#F6D978] border-[#222222] text-[#222222]' : 'bg-white border-[#EAE8E1] text-[#666666]'}">🌍 Submit to public</button>
                  </div>
                  <p class="text-[11px] text-[#666666]">${form.visibility === 'private' ? 'Only you can see this in your diary and board.' : 'Appears in your diary immediately. Public listing goes to moderation before joining the shared catalogue.'}</p>
                </div>
              </form>
              <div class="px-6 py-4 border-t border-[#EAE8E1] bg-white shrink-0 flex items-center justify-between gap-2">
                <span class="text-[11px] text-[#858585]">${isSignedInMember() ? 'Saves straight to your diary' : 'Draft saved on this device'}</span>
                <button type="submit" form="custom-exp-form" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm transition">
                  ${isSignedInMember() ? 'Save experience' : 'Sign up to save'}
                </button>
              </div>
            </div>
          </div>
        `;

        const titleEl = document.getElementById('custom-exp-title');
        const descEl = document.getElementById('custom-exp-desc');
        const whereEl = document.getElementById('custom-exp-where');
        const whoEl = document.getElementById('custom-exp-who');
        const dateEl = document.getElementById('custom-exp-date');
        const memEl = document.getElementById('custom-exp-memory');

        const syncInputs = () => {
          if (titleEl) form.title = titleEl.value;
          if (descEl) form.description = descEl.value;
          if (whereEl) form.where = whereEl.value;
          if (whoEl) form.who = whoEl.value;
          if (dateEl) form.date = dateEl.value || getLocalDateKey();
          if (memEl) form.memory = memEl.value;
          saveDraftLocal();
        };

        if (titleEl) titleEl.oninput = () => { syncInputs(); updateDuplicateSuggestions(); };
        [descEl, whereEl, whoEl, dateEl, memEl].forEach((el) => { if (el) el.oninput = syncInputs; });
        updateDuplicateSuggestions();

        root.querySelectorAll('[data-cust-cat]').forEach((b) => {
          b.onclick = () => {
            syncInputs();
            const c = b.dataset.custCat;
            if (form.categories.includes(c)) {
              if (form.categories.length > 1) form.categories = form.categories.filter((x) => x !== c);
            } else if (form.categories.length < 3) {
              form.categories = [...form.categories, c];
            }
            saveDraftLocal();
            draw();
          };
        });
        root.querySelectorAll('[data-cust-mood]').forEach((b) => {
          b.onclick = () => { syncInputs(); form.mood = form.mood === b.dataset.custMood ? '' : b.dataset.custMood; saveDraftLocal(); draw(); };
        });
        root.querySelectorAll('[data-cust-star]').forEach((b) => {
          b.onclick = () => { syncInputs(); form.rating = Number(b.dataset.custStar); saveDraftLocal(); draw(); };
        });
        root.querySelectorAll('[data-cust-vis]').forEach((b) => {
          b.onclick = () => { syncInputs(); form.visibility = b.dataset.custVis; saveDraftLocal(); draw(); };
        });

        const fEl = document.getElementById('custom-exp-form');
        if (fEl) fEl.onsubmit = async (ev) => {
          ev.preventDefault();
          syncInputs();
          const t = (form.title || '').trim();
          if (t.length < 3) { showToast('Please enter a short title.'); return; }
          if (isSpamOrAbusive(t) || isSpamOrAbusive(form.description) || isSpamOrAbusive(form.memory)) {
            showToast('Please remove links or inappropriate language before saving.');
            return;
          }
          if (!checkCustomRateLimit()) {
            showToast('You are adding entries very quickly. Please wait a few minutes.');
            return;
          }
          if (!isSignedInMember()) {
            try { localStorage.setItem('sensoory_custom_exp_draft', JSON.stringify({ ...form, pendingCommit: true })); } catch (e) {}
            closeModal();
            openAuthModal('signup', 'Create a free account to save "' + t + '" to your diary.');
            return;
          }
          closeModal();
          await commitCustomExperience(form, state.user);
        };
      };
      draw();
    }

    function renderBlogIndexView() {
      const posts = (state.blogPosts || SEED_BLOG_POSTS).filter((p) => p.status === 'published');
      return `
        <div class="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-8 animate-view">
          <nav class="text-xs text-[#858585]" aria-label="Breadcrumb">
            <a href="/" onclick="event.preventDefault(); window.Sensoory.navigate('home')" class="hover:underline">Home</a> / <span class="text-[#222222] font-semibold">Stories</span>
          </nav>
          <div class="flex flex-wrap items-start justify-between gap-4">
            <div class="space-y-2">
              <h1 class="font-display font-extrabold text-3xl sm:text-4xl text-[#222222]">Sensoory Stories</h1>
              <p class="text-sm sm:text-base text-[#666666] leading-relaxed">Thoughtful essays on small everyday pleasures, feelings explained, nostalgia, and travel moments.</p>
            </div>
            ${isAdminUser() ? `<button type="button" onclick="window.Sensoory.openAdminBlogStudio()" class="px-4 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs shadow-sm transition">+ Admin Blog Studio</button>` : ''}
          </div>
          <div class="grid grid-cols-1 gap-5">
            ${posts.map((p) => `
              <article class="bg-white border border-[#EAE8E1] hover:border-[#222222] rounded-3xl p-6 shadow-editorial transition">
                <div class="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-[#6A5308]">
                  <span class="px-2.5 py-0.5 rounded-full bg-[#FDF7DF] border border-[#F6D978]">${escapeHtml(p.pillar || 'Story')}</span>
                  <span class="text-[#858585]">Updated ${escapeHtml(p.updatedAt || p.publishedAt)}</span>
                </div>
                <h2 class="font-display font-extrabold text-xl sm:text-2xl text-[#222222] mt-2.5">
                  <a href="/blog/${encodeURIComponent(p.slug)}/" onclick="event.preventDefault(); window.Sensoory.navigate('blog-detail', { blogSlug: '${escapeHtml(p.slug)}' })" class="hover:underline">${escapeHtml(p.title)}</a>
                </h2>
                <p class="text-sm text-[#666666] mt-2 leading-relaxed">${escapeHtml(p.description)}</p>
                <div class="mt-4 flex items-center justify-between gap-2">
                  <span class="text-xs text-[#858585]">By ${escapeHtml(p.author)}</span>
                  <a href="/blog/${encodeURIComponent(p.slug)}/" onclick="event.preventDefault(); window.Sensoory.navigate('blog-detail', { blogSlug: '${escapeHtml(p.slug)}' })" class="text-xs font-bold text-[#222222] hover:underline">Read story →</a>
                </div>
              </article>
            `).join('')}
          </div>
        </div>
      `;
    }

    // =========================================================================
    // STORY AUDIO NARRATION PLAYER (Web Speech API speechSynthesis)
    // =========================================================================
    const STORY_AUDIO_SPEEDS = [0.9, 1, 1.1, 1.25];
    const STORY_AUDIO_SPEED_KEY = 'sensoory_story_audio_speed';

    function loadSavedStoryAudioSpeed() {
      try {
        const raw = parseFloat(localStorage.getItem(STORY_AUDIO_SPEED_KEY));
        if (STORY_AUDIO_SPEEDS.includes(raw)) return raw;
      } catch (e) {}
      return 1;
    }

    const storyAudio = {
      slug: null,
      title: '',
      chunks: [],
      totalWords: 0,
      currentIndex: 0,
      status: 'idle', // 'idle' | 'playing' | 'paused' | 'completed'
      speed: loadSavedStoryAudioSpeed(),
      sessionId: 0,
      preferredVoice: null,
      voicesBound: false,
      activeUtterance: null
    };

    function isSpeechSynthesisSupported() {
      try {
        return (
          typeof window !== 'undefined' &&
          'speechSynthesis' in window &&
          Boolean(window.speechSynthesis) &&
          typeof window.SpeechSynthesisUtterance === 'function'
        );
      } catch (e) {
        return false;
      }
    }

    function scoreStoryVoice(voice) {
      if (!voice) return -999;
      const lang = String(voice.lang || '').toLowerCase().replace('_', '-');
      const name = String(voice.name || '');
      let score = 0;

      if (lang === 'en-gb') score += 120;
      else if (lang.startsWith('en-gb')) score += 110;
      else if (lang === 'en-ie' || lang === 'en-au' || lang === 'en-nz') score += 75;
      else if (lang.startsWith('en')) score += 60;
      else return -500;

      if (/natural|neural|enhanced|premium|google uk english|daniel|serena|martha|arthur|libby|sonia|ryan|oliver|kate/i.test(name)) {
        score += 45;
      } else if (/google us english|samantha|moira|tessa|karen|ava|allison/i.test(name)) {
        score += 25;
      }
      if (/espeak|whisper|zarvox|trinoids|boing|albert|bad news|bells|bubbles|cellos|deranged|good news|hysterical|pipe organ|bahh|fred|junior|kathy|princess|ralph/i.test(name)) {
        score -= 120;
      }
      if (voice.default) score += 5;
      return score;
    }

    function refreshStoryAudioVoices() {
      if (!isSpeechSynthesisSupported()) return null;
      try {
        const voices = window.speechSynthesis.getVoices() || [];
        if (!voices.length) return storyAudio.preferredVoice;
        let best = null;
        let bestScore = -999;
        for (const v of voices) {
          const s = scoreStoryVoice(v);
          if (s > bestScore) {
            bestScore = s;
            best = v;
          }
        }
        storyAudio.preferredVoice = bestScore > 0 ? best : (voices.find((v) => /^en/i.test(v.lang || '')) || voices[0] || null);
      } catch (e) {}
      return storyAudio.preferredVoice;
    }

    function bindStoryAudioVoices() {
      if (!isSpeechSynthesisSupported()) return;
      refreshStoryAudioVoices();
      if (storyAudio.voicesBound) return;
      storyAudio.voicesBound = true;
      try {
        if (typeof window.speechSynthesis.addEventListener === 'function') {
          window.speechSynthesis.addEventListener('voiceschanged', refreshStoryAudioVoices);
        } else {
          window.speechSynthesis.onvoiceschanged = refreshStoryAudioVoices;
        }
      } catch (e) {}
    }

    function getNormalizedStoryContent(post) {
      if (!post) return { title: '', directAnswer: '', sections: [], faq: [] };
      const title = String(post.title || '').trim();
      const directAnswer = String(post.directAnswer || '').trim();
      const rawSections = (Array.isArray(post.sections) && post.sections.length > 0)
        ? post.sections
        : (post.body ? parseBodyToSections(post.body) : []);
      const sections = rawSections
        .map((s, idx) => ({
          id: String((s && s.id) || slugify((s && s.heading) || '') || `section-${idx + 1}`),
          heading: String((s && s.heading) || '').trim(),
          paragraphs: Array.isArray(s && s.paragraphs)
            ? s.paragraphs.map((p) => String(p || '').trim()).filter(Boolean)
            : [],
          bullets: Array.isArray(s && s.bullets)
            ? s.bullets.map((b) => String(b || '').trim()).filter(Boolean)
            : []
        }))
        .filter((s) => s.heading || s.paragraphs.length || s.bullets.length);

      const rawFaq = (Array.isArray(post.faq) && post.faq.length > 0)
        ? post.faq
        : (post.faqText ? parseFaqText(post.faqText) : []);
      const faq = rawFaq
        .map((f) => ({
          q: String((f && f.q) || '').trim(),
          a: String((f && f.a) || '').trim()
        }))
        .filter((f) => f.q || f.a);

      return { title, directAnswer, sections, faq };
    }

    function splitNarrationText(text, maxLen = 220) {
      const clean = String(text || '').replace(/\s+/g, ' ').trim();
      if (!clean) return [];
      if (clean.length <= maxLen) return [clean];

      const sentences = clean.match(/[^.!?]+(?:[.!?]+["')\]]*|$)/g) || [clean];
      const pieces = [];

      const splitLongSegment = (seg) => {
        const trimmed = seg.trim();
        if (!trimmed) return;
        if (trimmed.length <= maxLen) {
          pieces.push(trimmed);
          return;
        }
        const clauses = trimmed.split(/(?<=[,;:])\s+/);
        let buf = '';
        for (const clause of clauses) {
          if (!buf) {
            if (clause.length <= maxLen) {
              buf = clause;
            } else {
              const words = clause.split(/\s+/);
              let wBuf = '';
              for (const w of words) {
                if (wBuf && (wBuf.length + 1 + w.length) > maxLen) {
                  pieces.push(wBuf);
                  wBuf = w;
                } else {
                  wBuf = wBuf ? `${wBuf} ${w}` : w;
                }
              }
              if (wBuf) buf = wBuf;
            }
          } else if ((buf.length + 1 + clause.length) <= maxLen) {
            buf = `${buf} ${clause}`;
          } else {
            pieces.push(buf);
            buf = '';
            if (clause.length <= maxLen) {
              buf = clause;
            } else {
              splitLongSegment(clause);
            }
          }
        }
        if (buf) pieces.push(buf);
      };

      for (const s of sentences) splitLongSegment(s);

      const merged = [];
      let current = '';
      for (const piece of pieces) {
        if (!current) {
          current = piece;
        } else if ((current.length + 1 + piece.length) <= maxLen) {
          current = `${current} ${piece}`;
        } else {
          merged.push(current);
          current = piece;
        }
      }
      if (current) merged.push(current);
      return merged;
    }

    function countNarrationWords(text) {
      const cleaned = String(text || '').trim();
      return cleaned ? cleaned.split(/\s+/).filter(Boolean).length : 0;
    }

    function buildStoryNarrationPlan(post) {
      const content = getNormalizedStoryContent(post);
      const chunks = [];
      const pushChunks = (rawText, sectionLabel, targetId, kind, isBox = false) => {
        const parts = splitNarrationText(rawText, 220);
        for (const text of parts) {
          chunks.push({
            text,
            sectionLabel,
            targetId,
            kind,
            isBox,
            wordCount: countNarrationWords(text)
          });
        }
      };

      if (content.title) {
        pushChunks(content.title, 'Introduction', 'story-title', 'title', false);
      }
      if (content.directAnswer) {
        pushChunks(content.directAnswer, 'Quick answer', 'quick-answer', 'quick-answer', true);
      }
      content.sections.forEach((sec, sIdx) => {
        const label = sec.heading || `Section ${sIdx + 1}`;
        if (sec.heading) {
          pushChunks(sec.heading, label, `sec-${sIdx}-h`, 'heading', false);
        }
        sec.paragraphs.forEach((para, pIdx) => {
          pushChunks(para, label, `sec-${sIdx}-p-${pIdx}`, 'paragraph', false);
        });
        sec.bullets.forEach((bullet, bIdx) => {
          pushChunks(bullet, label, `sec-${sIdx}-b-${bIdx}`, 'bullet', false);
        });
      });
      if (content.faq.length) {
        content.faq.forEach((item, fIdx) => {
          if (item.q) {
            pushChunks(item.q, 'Frequently asked questions', `faq-${fIdx}`, 'faq-q', false);
          }
          if (item.a) {
            pushChunks(item.a, 'Frequently asked questions', `faq-${fIdx}`, 'faq-a', false);
          }
        });
      }

      const totalWords = chunks.reduce((sum, c) => sum + c.wordCount, 0);
      return { chunks, totalWords, content };
    }

    function estimateStoryListenMinutes(totalWords, speed = 1) {
      const safeSpeed = Number(speed) > 0 ? Number(speed) : 1;
      const effectiveWpm = 160 * safeSpeed;
      return Math.max(1, Math.round((Number(totalWords) || 0) / effectiveWpm));
    }

    function trackStoryAudioEvent(eventName, slug, speed) {
      try {
        if (typeof window.gtag === 'function' && slug) {
          window.gtag('event', eventName, {
            story_slug: String(slug),
            playback_speed: Number(speed)
          });
        }
      } catch (e) {}
    }

    function findStoryPostBySlug(slug) {
      const target = String(slug || state.selectedBlogSlug || '').toLowerCase();
      if (!target) return null;
      return (state.blogPosts || SEED_BLOG_POSTS).find(
        (p) => (p.slug || '').toLowerCase() === target && (p.status === 'published' || isAdminUser())
      ) || null;
    }

    function getStoryAudioIconSvg(kind, sizeClass = 'w-4 h-4') {
      if (kind === 'pause') {
        return `<svg class="${sizeClass}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect></svg>`;
      }
      if (kind === 'restart') {
        return `<svg class="${sizeClass}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"></path><path d="M3 3v5h5"></path></svg>`;
      }
      if (kind === 'stop') {
        return `<svg class="${sizeClass}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"></rect></svg>`;
      }
      if (kind === 'headphones') {
        return `<svg class="${sizeClass}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"></path></svg>`;
      }
      return `<svg class="${sizeClass}" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>`;
    }

    function clearStoryAudioHighlights() {
      document.querySelectorAll('.story-audio-reading, .story-audio-reading-box').forEach((el) => {
        el.classList.remove('story-audio-reading', 'story-audio-reading-box');
      });
    }

    function getStoryAudioDisplayMetrics(post) {
      const slug = post ? post.slug : storyAudio.slug;
      const isCurrent = Boolean(slug && storyAudio.slug === slug);
      const status = isCurrent ? storyAudio.status : 'idle';
      const chunks = isCurrent && storyAudio.chunks.length ? storyAudio.chunks : (post ? buildStoryNarrationPlan(post).chunks : []);
      const totalWords = isCurrent && storyAudio.totalWords ? storyAudio.totalWords : (post ? buildStoryNarrationPlan(post).totalWords : 0);
      const total = chunks.length;
      const idx = isCurrent ? storyAudio.currentIndex : 0;
      const percent = status === 'completed'
        ? 100
        : (total > 0 && (status === 'playing' || status === 'paused') ? Math.min(100, Math.round((idx / total) * 100)) : 0);
      const activeChunk = (status === 'playing' || status === 'paused') && chunks[idx] ? chunks[idx] : null;
      const sectionLabel = status === 'completed'
        ? 'Finished listening'
        : (activeChunk ? activeChunk.sectionLabel : 'Ready to listen');
      const statusLabel = status === 'playing'
        ? 'Playing'
        : (status === 'paused' ? 'Paused' : (status === 'completed' ? 'Completed' : 'Ready'));
      const listenMinutes = estimateStoryListenMinutes(totalWords, storyAudio.speed);

      return { slug, status, total, idx, percent, activeChunk, sectionLabel, statusLabel, listenMinutes };
    }

    function syncStoryAudioUi() {
      clearStoryAudioHighlights();

      const post = state.route === 'blog-detail' ? findStoryPostBySlug(state.selectedBlogSlug) : null;
      const stickyEl = document.getElementById('story-audio-sticky');
      if (!post) {
        if (stickyEl) stickyEl.classList.add('hidden');
        return;
      }

      const m = getStoryAudioDisplayMetrics(post);
      const isPlaying = m.status === 'playing';
      const isPaused = m.status === 'paused';
      const isActive = isPlaying || isPaused;

      // Update inline player controls in place (preserves focus & scroll)
      const timeEl = document.getElementById('story-audio-time');
      if (timeEl) timeEl.textContent = `About ${m.listenMinutes} min listen`;

      const toggleBtn = document.getElementById('story-audio-toggle');
      if (toggleBtn) {
        const label = isPlaying ? 'Pause' : (isPaused ? 'Resume' : 'Play');
        toggleBtn.setAttribute('aria-pressed', isPlaying ? 'true' : 'false');
        toggleBtn.setAttribute('aria-label', `${label} story audio`);
        toggleBtn.innerHTML = `${getStoryAudioIconSvg(isPlaying ? 'pause' : 'play', 'w-4 h-4')}<span>${label}</span>`;
      }

      const stopBtn = document.getElementById('story-audio-stop');
      if (stopBtn) {
        const canStop = isActive || m.status === 'completed';
        stopBtn.disabled = !canStop;
        stopBtn.classList.toggle('opacity-50', !canStop);
        stopBtn.classList.toggle('cursor-not-allowed', !canStop);
      }

      const sectionEl = document.getElementById('story-audio-section');
      if (sectionEl) sectionEl.textContent = m.sectionLabel;

      const percentEl = document.getElementById('story-audio-percent');
      if (percentEl) percentEl.textContent = isActive || m.status === 'completed' ? `${m.percent}%` : m.statusLabel;

      const progressBar = document.getElementById('story-audio-progressbar');
      if (progressBar) {
        progressBar.setAttribute('aria-valuenow', String(m.percent));
        progressBar.setAttribute('aria-valuetext', `${m.percent}% complete, ${m.sectionLabel}`);
      }

      const progressFill = document.getElementById('story-audio-progress-fill');
      if (progressFill) progressFill.style.width = `${m.percent}%`;

      document.querySelectorAll('[data-story-speed]').forEach((btn) => {
        const btnSpeed = Number(btn.getAttribute('data-story-speed'));
        const selected = btnSpeed === storyAudio.speed;
        btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
        btn.className = selected
          ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-[#222222] text-[#FAF9F5] transition'
          : 'px-2.5 py-1 rounded-lg text-xs font-semibold text-[#555555] hover:text-[#222222] hover:bg-[#FAF9F5] transition';
      });

      // Highlight currently spoken paragraph or section without forcing auto-scroll
      if (isActive && m.activeChunk && m.activeChunk.targetId) {
        const target = document.querySelector(`[data-audio-target="${m.activeChunk.targetId}"]`);
        if (target) {
          target.classList.add(m.activeChunk.isBox ? 'story-audio-reading-box' : 'story-audio-reading');
        }
      }

      // Sync compact sticky controls bar
      if (stickyEl) {
        if (isActive && isSpeechSynthesisSupported()) {
          stickyEl.classList.remove('hidden');
          const stickyToggle = document.getElementById('story-audio-sticky-toggle');
          if (stickyToggle) {
            const label = isPlaying ? 'Pause story audio' : 'Resume story audio';
            stickyToggle.setAttribute('aria-label', label);
            stickyToggle.setAttribute('aria-pressed', isPlaying ? 'true' : 'false');
            stickyToggle.innerHTML = getStoryAudioIconSvg(isPlaying ? 'pause' : 'play', 'w-4 h-4');
          }
          const stickyStatus = document.getElementById('story-audio-sticky-status');
          if (stickyStatus) stickyStatus.textContent = `${isPlaying ? 'Listening' : 'Paused'} · ${storyAudio.speed}x`;
          const stickySection = document.getElementById('story-audio-sticky-section');
          if (stickySection) stickySection.textContent = m.sectionLabel;
          const stickyFill = document.getElementById('story-audio-sticky-fill');
          if (stickyFill) stickyFill.style.width = `${m.percent}%`;
        } else {
          stickyEl.classList.add('hidden');
        }
      }
    }

    function speakCurrentStoryChunk() {
      if (!isSpeechSynthesisSupported()) return;
      if (storyAudio.status !== 'playing') return;
      const chunk = storyAudio.chunks[storyAudio.currentIndex];
      if (!chunk) {
        storyAudio.status = 'completed';
        storyAudio.activeUtterance = null;
        trackStoryAudioEvent('story_audio_complete', storyAudio.slug, storyAudio.speed);
        syncStoryAudioUi();
        return;
      }

      bindStoryAudioVoices();
      const synth = window.speechSynthesis;
      storyAudio.sessionId += 1;
      const mySession = storyAudio.sessionId;

      try {
        synth.cancel();
      } catch (e) {}

      const utterance = new window.SpeechSynthesisUtterance(chunk.text);
      const voice = storyAudio.preferredVoice || refreshStoryAudioVoices();
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang || 'en-GB';
      } else {
        utterance.lang = 'en-GB';
      }
      utterance.rate = storyAudio.speed;
      utterance.pitch = 1;

      utterance.onend = () => {
        if (mySession !== storyAudio.sessionId || storyAudio.status !== 'playing') return;
        storyAudio.activeUtterance = null;
        if (storyAudio.currentIndex + 1 < storyAudio.chunks.length) {
          storyAudio.currentIndex += 1;
          syncStoryAudioUi();
          speakCurrentStoryChunk();
        } else {
          storyAudio.currentIndex = storyAudio.chunks.length;
          storyAudio.status = 'completed';
          trackStoryAudioEvent('story_audio_complete', storyAudio.slug, storyAudio.speed);
          syncStoryAudioUi();
        }
      };

      utterance.onerror = (event) => {
        if (mySession !== storyAudio.sessionId) return;
        const errCode = event && event.error ? String(event.error).toLowerCase() : '';
        if (errCode === 'canceled' || errCode === 'interrupted') return;
        storyAudio.activeUtterance = null;
        storyAudio.status = storyAudio.currentIndex > 0 ? 'paused' : 'idle';
        syncStoryAudioUi();
      };

      storyAudio.activeUtterance = utterance;
      syncStoryAudioUi();
      try {
        synth.speak(utterance);
      } catch (e) {
        storyAudio.activeUtterance = null;
        storyAudio.status = 'idle';
        syncStoryAudioUi();
      }
    }

    function startStoryAudio(slug, startIndex = 0) {
      if (!isSpeechSynthesisSupported()) {
        syncStoryAudioUi();
        return;
      }
      const post = findStoryPostBySlug(slug);
      if (!post) return;
      const plan = buildStoryNarrationPlan(post);
      if (!plan.chunks.length) return;

      storyAudio.slug = post.slug;
      storyAudio.title = plan.content.title;
      storyAudio.chunks = plan.chunks;
      storyAudio.totalWords = plan.totalWords;
      storyAudio.currentIndex = Math.max(0, Math.min(startIndex, plan.chunks.length - 1));
      storyAudio.status = 'playing';

      trackStoryAudioEvent('story_audio_play', storyAudio.slug, storyAudio.speed);
      speakCurrentStoryChunk();
    }

    function playStoryAudio(slug) {
      const targetSlug = slug || state.selectedBlogSlug;
      if (!isSpeechSynthesisSupported() || !targetSlug) return;
      if (storyAudio.slug === targetSlug && storyAudio.status === 'playing') {
        return; // Prevent duplicate narration on repeated play taps
      }
      if (storyAudio.slug === targetSlug && storyAudio.status === 'paused') {
        resumeStoryAudio();
        return;
      }
      startStoryAudio(targetSlug, 0);
    }

    function pauseStoryAudio() {
      if (storyAudio.status !== 'playing') return;
      storyAudio.sessionId += 1;
      storyAudio.status = 'paused';
      storyAudio.activeUtterance = null;
      if (isSpeechSynthesisSupported()) {
        try { window.speechSynthesis.cancel(); } catch (e) {}
      }
      trackStoryAudioEvent('story_audio_pause', storyAudio.slug, storyAudio.speed);
      syncStoryAudioUi();
    }

    function resumeStoryAudio() {
      if (!isSpeechSynthesisSupported()) return;
      if (storyAudio.status !== 'paused' || !storyAudio.chunks.length) return;
      storyAudio.status = 'playing';
      trackStoryAudioEvent('story_audio_play', storyAudio.slug, storyAudio.speed);
      speakCurrentStoryChunk();
    }

    function toggleStoryAudio(slug) {
      const targetSlug = slug || state.selectedBlogSlug;
      if (!isSpeechSynthesisSupported() || !targetSlug) return;
      if (storyAudio.slug === targetSlug && storyAudio.status === 'playing') {
        pauseStoryAudio();
      } else if (storyAudio.slug === targetSlug && storyAudio.status === 'paused') {
        resumeStoryAudio();
      } else {
        startStoryAudio(targetSlug, 0);
      }
    }

    function stopStoryAudio(options = {}) {
      const { trackEvent = true, skipUiSync = false } = options;
      const wasActive = storyAudio.status === 'playing' || storyAudio.status === 'paused';
      const prevSlug = storyAudio.slug;

      storyAudio.sessionId += 1;
      storyAudio.status = 'idle';
      storyAudio.currentIndex = 0;
      storyAudio.activeUtterance = null;

      if (isSpeechSynthesisSupported()) {
        try { window.speechSynthesis.cancel(); } catch (e) {}
      }
      if (trackEvent && wasActive && prevSlug) {
        trackStoryAudioEvent('story_audio_stop', prevSlug, storyAudio.speed);
      }
      if (!skipUiSync) {
        syncStoryAudioUi();
      }
    }

    function restartStoryAudio(slug) {
      const targetSlug = slug || state.selectedBlogSlug;
      if (!isSpeechSynthesisSupported() || !targetSlug) return;
      startStoryAudio(targetSlug, 0);
    }

    function setStoryAudioSpeed(speed) {
      const num = Number(speed);
      if (!STORY_AUDIO_SPEEDS.includes(num)) return;
      storyAudio.speed = num;
      try {
        localStorage.setItem(STORY_AUDIO_SPEED_KEY, String(num));
      } catch (e) {}

      if (storyAudio.status === 'playing' && storyAudio.chunks.length) {
        // Apply new speed from the current chunk without restarting the story
        speakCurrentStoryChunk();
      } else {
        syncStoryAudioUi();
      }
    }

    function renderStoryAudioPlayerCard(post, plan) {
      const supported = isSpeechSynthesisSupported();
      const listenMinutes = estimateStoryListenMinutes(plan.totalWords, storyAudio.speed);

      if (!supported) {
        return `
          <section id="story-audio-player" aria-label="Listen to this story" class="p-4 sm:p-5 rounded-3xl bg-white border border-[#EAE8E1] shadow-editorial space-y-1.5">
            <div class="flex items-center gap-2 text-[#222222]">
              <span class="w-8 h-8 rounded-full bg-[#FDF7DF] border border-[#F6D978] text-[#6A5308] flex items-center justify-center shrink-0">${getStoryAudioIconSvg('headphones', 'w-4 h-4')}</span>
              <h2 class="font-display font-bold text-sm sm:text-base text-[#222222]">Listen to this story</h2>
            </div>
            <p class="text-xs sm:text-sm text-[#666666] leading-relaxed">Audio playback is not supported in this browser. You can still read the full story below.</p>
          </section>
        `;
      }

      bindStoryAudioVoices();
      const m = getStoryAudioDisplayMetrics(post);
      const isPlaying = m.status === 'playing';
      const isPaused = m.status === 'paused';
      const canStop = isPlaying || isPaused || m.status === 'completed';
      const primaryLabel = isPlaying ? 'Pause' : (isPaused ? 'Resume' : 'Play');
      const slugAttr = escapeHtml(post.slug);

      return `
        <section id="story-audio-player" aria-label="Listen to this story" class="p-4 sm:p-5 rounded-3xl bg-white border border-[#EAE8E1] shadow-editorial space-y-3.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-9 h-9 rounded-full bg-[#FDF7DF] border border-[#F6D978] text-[#6A5308] flex items-center justify-center shrink-0">${getStoryAudioIconSvg('headphones', 'w-4 h-4')}</span>
              <div class="min-w-0">
                <h2 class="font-display font-bold text-sm sm:text-base text-[#222222] leading-snug">Listen to this story</h2>
                <p id="story-audio-time" class="text-xs text-[#858585]">About ${listenMinutes} min listen</p>
              </div>
            </div>
            <div class="inline-flex items-center gap-1 p-1 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1]" role="group" aria-label="Playback speed">
              ${STORY_AUDIO_SPEEDS.map((spd) => {
                const selected = spd === storyAudio.speed;
                return `<button type="button" data-story-speed="${spd}" onclick="window.Sensoory.setStoryAudioSpeed(${spd})" aria-pressed="${selected ? 'true' : 'false'}" aria-label="Playback speed ${spd}x" class="${selected ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-[#222222] text-[#FAF9F5] transition' : 'px-2.5 py-1 rounded-lg text-xs font-semibold text-[#555555] hover:text-[#222222] hover:bg-[#FAF9F5] transition'}">${spd}x</button>`;
              }).join('')}
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button type="button" id="story-audio-toggle" onclick="window.Sensoory.toggleStoryAudio('${slugAttr}')" aria-pressed="${isPlaying ? 'true' : 'false'}" aria-label="${primaryLabel} story audio" class="px-4 py-2 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs sm:text-sm inline-flex items-center gap-2 shadow-sm transition">
              ${getStoryAudioIconSvg(isPlaying ? 'pause' : 'play', 'w-4 h-4')}<span>${primaryLabel}</span>
            </button>
            <button type="button" id="story-audio-restart" onclick="window.Sensoory.restartStoryAudio('${slugAttr}')" aria-label="Restart story audio" class="px-3 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222] inline-flex items-center gap-1.5 transition">
              ${getStoryAudioIconSvg('restart', 'w-3.5 h-3.5')}<span>Restart</span>
            </button>
            <button type="button" id="story-audio-stop" onclick="window.Sensoory.stopStoryAudio()" aria-label="Stop story audio" ${canStop ? '' : 'disabled'} class="px-3 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222] inline-flex items-center gap-1.5 transition ${canStop ? '' : 'opacity-50 cursor-not-allowed'}">
              ${getStoryAudioIconSvg('stop', 'w-3.5 h-3.5')}<span>Stop</span>
            </button>
          </div>

          <div class="space-y-1.5">
            <div class="flex items-center justify-between gap-3 text-xs">
              <span id="story-audio-section" class="text-[#555555] font-medium truncate">${escapeHtml(m.sectionLabel)}</span>
              <span id="story-audio-percent" class="text-[#858585] font-semibold shrink-0">${(isPlaying || isPaused || m.status === 'completed') ? `${m.percent}%` : m.statusLabel}</span>
            </div>
            <div id="story-audio-progressbar" role="progressbar" aria-label="Story audio progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${m.percent}" aria-valuetext="${m.percent}% complete, ${escapeHtml(m.sectionLabel)}" class="h-1.5 w-full rounded-full bg-[#EAE8E1] overflow-hidden">
              <div id="story-audio-progress-fill" class="story-audio-progress-fill h-full rounded-full" style="width: ${m.percent}%"></div>
            </div>
          </div>
        </section>
      `;
    }

    function renderStoryAudioStickyBar() {
      if (!isSpeechSynthesisSupported()) return '';
      const post = findStoryPostBySlug(state.selectedBlogSlug);
      if (!post) return '';
      const m = getStoryAudioDisplayMetrics(post);
      const isPlaying = m.status === 'playing';
      const isActive = isPlaying || m.status === 'paused';
      const slugAttr = escapeHtml(post.slug);

      return `
        <aside id="story-audio-sticky" aria-label="Story audio playback controls" class="story-audio-sticky ${isActive ? '' : 'hidden'}">
          <div class="rounded-2xl bg-white/95 backdrop-blur-md border border-[#EAE8E1] shadow-float px-3 py-2.5 flex items-center gap-3">
            <button type="button" id="story-audio-sticky-toggle" onclick="window.Sensoory.toggleStoryAudio('${slugAttr}')" aria-pressed="${isPlaying ? 'true' : 'false'}" aria-label="${isPlaying ? 'Pause story audio' : 'Resume story audio'}" class="w-9 h-9 rounded-full bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] flex items-center justify-center shrink-0 shadow-sm transition">
              ${getStoryAudioIconSvg(isPlaying ? 'pause' : 'play', 'w-4 h-4')}
            </button>
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex items-center justify-between gap-2 text-[11px]">
                <span id="story-audio-sticky-status" class="font-bold text-[#6A5308] shrink-0">${isPlaying ? 'Listening' : 'Paused'} · ${storyAudio.speed}x</span>
                <span id="story-audio-sticky-section" class="text-[#555555] truncate">${escapeHtml(m.sectionLabel)}</span>
              </div>
              <div class="h-1 w-full rounded-full bg-[#EAE8E1] overflow-hidden">
                <div id="story-audio-sticky-fill" class="story-audio-progress-fill h-full rounded-full" style="width: ${m.percent}%"></div>
              </div>
            </div>
            <button type="button" id="story-audio-sticky-stop" onclick="window.Sensoory.stopStoryAudio()" aria-label="Stop story audio" class="px-2.5 py-1.5 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] text-[11px] font-semibold text-[#222222] shrink-0 transition">Stop</button>
          </div>
        </aside>
      `;
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => stopStoryAudio({ trackEvent: false, skipUiSync: true }));
      window.addEventListener('beforeunload', () => stopStoryAudio({ trackEvent: false, skipUiSync: true }));
    }

    function renderBlogPostView() {
      const post = (state.blogPosts || SEED_BLOG_POSTS).find((p) => p.slug === state.selectedBlogSlug && (p.status === 'published' || isAdminUser()));
      if (!post) {
        return `
          <div class="max-w-3xl mx-auto px-4 pt-12 text-center space-y-4">
            <h1 class="font-display font-extrabold text-2xl text-[#222222]">Story not found</h1>
            <p class="text-sm text-[#666666]">This story may have moved or is still in draft.</p>
            <a href="/blog/" onclick="window.Sensoory.handleLink(event, 'blog')" class="inline-block px-5 py-2.5 rounded-xl bg-[#F6D978] text-[#222222] font-display font-bold text-sm">Browse all stories</a>
          </div>
        `;
      }

      const plan = buildStoryNarrationPlan(post);
      const { sections, faq, directAnswer } = plan.content;
      const relExps = (post.relatedExperiences || [])
        .map((id) => state.experiences.find((e) => e.id === id))
        .filter(Boolean);
      const relList = post.relatedList ? state.lists.find((l) => l.id === post.relatedList) : null;
      const relCountry = post.relatedCountry ? COUNTRY_PAGES.find((c) => c.slug === post.relatedCountry) : null;
      const shareUrl = `https://sensoory.com/blog/${encodeURIComponent(post.slug)}/`;

      return `
        <article class="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-8 animate-view">
          <nav class="text-xs text-[#858585]" aria-label="Breadcrumb">
            <a href="/" onclick="event.preventDefault(); window.Sensoory.navigate('home')" class="hover:underline">Home</a> /
            <a href="/blog/" onclick="event.preventDefault(); window.Sensoory.navigate('blog')" class="hover:underline">Stories</a> /
            <span class="text-[#222222] font-semibold">${escapeHtml(post.pillar || 'Article')}</span>
          </nav>

          <header class="space-y-3">
            <div class="flex flex-wrap items-center gap-2 text-xs text-[#858585]">
              <span class="px-2.5 py-0.5 rounded-full bg-[#FDF7DF] border border-[#F6D978] text-[#6A5308] font-bold">${escapeHtml(post.pillar || 'Story')}</span>
              <span>Published ${escapeHtml(post.publishedAt)}</span>
              <span>·</span>
              <span>Updated ${escapeHtml(post.updatedAt || post.publishedAt)}</span>
            </div>
            <h1 data-audio-target="story-title" class="font-display font-extrabold text-3xl sm:text-4xl text-[#222222] leading-tight">${escapeHtml(post.title)}</h1>
            <p class="text-base text-[#555555] leading-relaxed">${escapeHtml(post.description)}</p>
          </header>

          ${renderStoryAudioPlayerCard(post, plan)}

          ${directAnswer ? `
            <div data-audio-target="quick-answer" class="p-5 rounded-3xl bg-[#FDF7DF] border border-[#F6D978] space-y-1.5">
              <p class="text-[11px] font-bold uppercase tracking-wider text-[#6A5308]">Quick answer</p>
              <p class="text-sm sm:text-base text-[#222222] leading-relaxed">${escapeHtml(directAnswer)}</p>
            </div>
          ` : ''}

          ${sections.length >= 2 ? `
            <nav class="p-4 rounded-2xl bg-white border border-[#EAE8E1] space-y-2" aria-label="Table of contents">
              <p class="text-xs font-bold uppercase tracking-wider text-[#858585]">In this story</p>
              <ul class="space-y-1.5 text-sm">
                ${sections.map((s) => `<li><a href="#${escapeHtml(s.id)}" class="text-[#222222] hover:underline">${escapeHtml(s.heading)}</a></li>`).join('')}
              </ul>
            </nav>
          ` : ''}

          <div class="space-y-7 text-[#333333] leading-relaxed">
            ${sections.map((s, sIdx) => `
              <section id="${escapeHtml(s.id)}" class="space-y-3">
                <h2 data-audio-target="sec-${sIdx}-h" class="font-display font-extrabold text-xl sm:text-2xl text-[#222222]">${escapeHtml(s.heading)}</h2>
                ${s.paragraphs.map((para, pIdx) => `<p data-audio-target="sec-${sIdx}-p-${pIdx}" class="text-sm sm:text-base leading-relaxed">${escapeHtml(para)}</p>`).join('')}
                ${s.bullets.length ? `
                  <ul class="list-disc pl-5 space-y-1.5 text-sm sm:text-base">
                    ${s.bullets.map((b, bIdx) => `<li data-audio-target="sec-${sIdx}-b-${bIdx}">${escapeHtml(b)}</li>`).join('')}
                  </ul>
                ` : ''}
              </section>
            `).join('')}
          </div>

          ${faq.length ? `
            <section class="p-5 sm:p-6 rounded-3xl bg-white border border-[#EAE8E1] space-y-4">
              <h2 class="font-display font-extrabold text-xl text-[#222222]">Frequently asked questions</h2>
              <div class="space-y-4">
                ${faq.map((f, fIdx) => `
                  <div data-audio-target="faq-${fIdx}" class="space-y-1">
                    <h3 class="font-display font-bold text-sm sm:text-base text-[#222222]">${escapeHtml(f.q)}</h3>
                    <p class="text-sm text-[#555555] leading-relaxed">${escapeHtml(f.a)}</p>
                  </div>
                `).join('')}
              </div>
            </section>
          ` : ''}

          ${relExps.length ? `
            <section class="space-y-3">
              <h2 class="font-display font-extrabold text-xl text-[#222222]">Feelings mentioned in this story</h2>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                ${relExps.map((e) => `
                  <div class="p-4 rounded-2xl bg-white border border-[#EAE8E1] flex flex-col justify-between gap-3">
                    <div>
                      <a href="/experience/${encodeURIComponent(e.slug || e.id)}/" onclick="event.preventDefault(); window.Sensoory.navigate('experience-detail', { experienceId: '${escapeHtml(e.id)}' })" class="font-display font-bold text-sm text-[#222222] hover:underline">${escapeHtml(e.title)}</a>
                      <p class="text-xs text-[#666666] mt-1">${escapeHtml(e.description || '')}</p>
                    </div>
                    <button type="button" onclick="window.Sensoory.openReviewModal('${escapeHtml(e.id)}')" class="self-start px-3 py-1.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">Rate this feeling</button>
                  </div>
                `).join('')}
              </div>
            </section>
          ` : ''}

          <section class="flex flex-wrap items-center gap-2.5">
            ${relList ? `<a href="/lists/${encodeURIComponent(relList.slug || slugify(relList.title))}/" onclick="event.preventDefault(); window.Sensoory.navigate('list-detail', { listId: '${escapeHtml(relList.id)}' })" class="px-4 py-2 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]">List: ${escapeHtml(relList.title)} →</a>` : ''}
            ${relCountry ? `<a href="/countries/${encodeURIComponent(relCountry.slug)}/" onclick="event.preventDefault(); window.Sensoory.navigate('country-detail', { countrySlug: '${escapeHtml(relCountry.slug)}' })" class="px-4 py-2 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]">${relCountry.flag} Feelings of ${escapeHtml(relCountry.name)} →</a>` : ''}
            <button type="button" onclick="window.Sensoory.shareStoryBySlug('${escapeHtml(post.slug)}')" class="px-4 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]">Share story link</button>
          </section>


        </article>
      `;
    }

    // =========================================================================
    // ADMIN-ONLY WEEKLY BLOG STUDIO + LIVE SEO & AEO RANKING SCORER
    // =========================================================================
    function computeSeoAeoScores(draft) {
      const title = (draft.title || '').trim();
      const desc = (draft.description || '').trim();
      const slug = (draft.slug || '').trim();
      const directAnswer = (draft.directAnswer || '').trim();
      const body = (draft.body || '').trim();
      const faqText = (draft.faqText || '').trim();
      const relExps = (draft.relatedExperiences || '').split(',').map((x) => x.trim()).filter(Boolean);
      const relList = (draft.relatedList || '').trim();
      const relCountry = (draft.relatedCountry || '').trim();

      const bodyWords = (directAnswer + ' ' + body).trim().split(/\s+/).filter(Boolean).length;
      const answerWords = directAnswer.split(/\s+/).filter(Boolean).length;
      const h2Lines = body.split(/\r?\n/).filter((l) => l.trim().startsWith('## '));
      const questionH2s = h2Lines.filter((l) => /\?$/.test(l.trim()) || /^##\s+(why|how|what|when|where|can|do|does|is|are)\b/i.test(l.trim()));
      const hasBullets = body.split(/\r?\n/).some((l) => l.trim().startsWith('- '));
      const faqPairs = faqText.split(/\r?\n\r?\n+/).map((b) => b.trim()).filter((b) => b.includes('\n'));
      const hasLongDash = /[\u2014\u2013]/.test(title + desc + directAnswer + body + faqText);

      const seoChecks = [
        { ok: title.length >= 35 && title.length <= 68, pts: 20, label: `Title length 35 to 68 chars (${title.length})` },
        { ok: desc.length >= 110 && desc.length <= 165, pts: 20, label: `Meta description 110 to 165 chars (${desc.length})` },
        { ok: /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length >= 6, pts: 10, label: 'Clean lowercase URL slug' },
        { ok: h2Lines.length >= 2, pts: 15, label: `At least 2 H2 headings (##) (${h2Lines.length})` },
        { ok: bodyWords >= 300, pts: 15, label: `Substantial depth 300+ words (${bodyWords} words)` },
        { ok: relExps.length >= 3 || (relExps.length >= 2 && (relList || relCountry)), pts: 20, label: `Internal links: 3+ experiences/list/country (${relExps.length} exps)` }
      ];

      const aeoChecks = [
        { ok: answerWords >= 35 && answerWords <= 90, pts: 30, label: `Direct answer in first 80 words (${answerWords} words)` },
        { ok: questionH2s.length >= 1, pts: 20, label: `Question-based H2 heading for AI answers (${questionH2s.length})` },
        { ok: hasBullets, pts: 15, label: 'Scannable bullet list (- item)' },
        { ok: faqPairs.length >= 1, pts: 20, label: `Visible FAQ Q&A for FAQPage schema (${faqPairs.length})` },
        { ok: !hasLongDash && directAnswer.length > 0, pts: 15, label: 'Clean punctuation (zero em/en dashes)' }
      ];

      const seoScore = seoChecks.reduce((s, c) => s + (c.ok ? c.pts : 0), 0);
      const aeoScore = aeoChecks.reduce((s, c) => s + (c.ok ? c.pts : 0), 0);
      return { seoScore, aeoScore, seoChecks, aeoChecks, bodyWords };
    }

    function parseBodyToSections(body) {
      const blocks = String(body || '').trim().split(/\r?\n\r?\n+/).map((b) => b.trim()).filter(Boolean);
      const sections = [];
      let current = { id: 'story', heading: 'Overview', paragraphs: [], bullets: [] };
      for (const b of blocks) {
        if (b.startsWith('## ')) {
          if (current.paragraphs.length || current.bullets.length) sections.push(current);
          const h = b.replace(/^##\s+/, '').trim();
          current = { id: slugify(h) || 'section', heading: h, paragraphs: [], bullets: [] };
        } else if (b.startsWith('- ')) {
          current.bullets.push(...b.split(/\r?\n/).map((x) => x.replace(/^-\s+/, '').trim()).filter(Boolean));
        } else {
          current.paragraphs.push(b);
        }
      }
      if (current.paragraphs.length || current.bullets.length) sections.push(current);
      return sections;
    }

    function parseFaqText(faqText) {
      return String(faqText || '').trim().split(/\r?\n\r?\n+/).map((block) => {
        const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (lines.length < 2) return null;
        return { q: lines[0].replace(/^Q:\s*/i, ''), a: lines.slice(1).join(' ').replace(/^A:\s*/i, '') };
      }).filter(Boolean);
    }

    function openAdminBlogStudio(editSlug = null) {
      if (!isAdminUser()) {
        showToast('Admin access required.');
        return;
      }
      const root = document.getElementById('modal-root');
      if (!root) return;

      const allPosts = state.blogPosts || SEED_BLOG_POSTS;
      const existing = editSlug ? allPosts.find((p) => p.slug === editSlug) : null;
      const todayKey = getLocalDateKey();

      const serializeSections = (secs) => (secs || []).map((s) => {
        const parts = [`## ${s.heading}`];
        (s.paragraphs || []).forEach((p) => parts.push(p));
        if (s.bullets && s.bullets.length) parts.push(s.bullets.map((b) => `- ${b}`).join('\n'));
        return parts.join('\n\n');
      }).join('\n\n');

      const serializeFaq = (faqs) => (faqs || []).map((f) => `Q: ${f.q}\nA: ${f.a}`).join('\n\n');

      let draft = existing ? {
        title: existing.title || '',
        slug: existing.slug || '',
        description: existing.description || '',
        pillar: existing.pillar || 'Small pleasures',
        tags: (existing.tags || []).join(', '),
        directAnswer: existing.directAnswer || '',
        body: serializeSections(existing.sections),
        faqText: serializeFaq(existing.faq),
        relatedExperiences: (existing.relatedExperiences || []).join(', '),
        relatedList: existing.relatedList || '',
        relatedCountry: existing.relatedCountry || '',
        publishedAt: existing.publishedAt || todayKey,
        status: existing.status || 'published'
      } : {
        title: '',
        slug: '',
        description: '',
        pillar: 'Small pleasures',
        tags: 'small pleasures, everyday life',
        directAnswer: '',
        body: '## Why does this feeling matter?\n\nWrite your story in short, calm paragraphs.\n\n- Example moment one\n- Example moment two\n\n## How to notice it this week?\n\nShare a simple personal observation.',
        faqText: 'Q: Why do small moments matter?\nA: They ground you in the present and build a bank of positivity.',
        relatedExperiences: 'exp-hand-in-rice, exp-thunderstorm-indoors, exp-drinking-ice-cold-water-at-3-am',
        relatedList: 'list-editorial-small-pleasures',
        relatedCountry: '',
        publishedAt: todayKey,
        status: 'published'
      };

      const pillars = [
        'Small pleasures', 'Nostalgia and home', 'Feelings explained', 'Travel feelings by country',
        'Food memories', 'Gaming feelings', 'Heavy days and gentle hope', 'Couples, friends and family',
        'Seasonal feelings', 'Building Sensoory'
      ];

      const renderScorePanelHtml = () => {
        const { seoScore, aeoScore, seoChecks, aeoChecks } = computeSeoAeoScores(draft);
        const badge = (score) => score >= 80
          ? '<span class="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold">Strong</span>'
          : score >= 55
          ? '<span class="px-2 py-0.5 rounded-full bg-[#FDF7DF] border border-[#F6D978] text-[#6A5308] text-[11px] font-bold">Almost ready</span>'
          : '<span class="px-2 py-0.5 rounded-full bg-red-50 border border-red-200 text-red-600 text-[11px] font-bold">Needs work</span>';
        return `
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div class="p-4 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] space-y-2.5">
              <div class="flex items-center justify-between gap-2">
                <span class="font-display font-extrabold text-sm text-[#222222]">SEO Ranking: ${seoScore}/100</span>
                ${badge(seoScore)}
              </div>
              <div class="w-full h-2 rounded-full bg-[#EAE8E1] overflow-hidden">
                <div class="h-full bg-[#222222] transition-all" style="width:${seoScore}%"></div>
              </div>
              <ul class="space-y-1 text-[11px]">
                ${seoChecks.map((c) => `<li class="flex items-start gap-1.5 ${c.ok ? 'text-emerald-700' : 'text-[#666666]'}"><span>${c.ok ? '✓' : '○'}</span><span>${escapeHtml(c.label)}</span></li>`).join('')}
              </ul>
            </div>
            <div class="p-4 rounded-2xl bg-[#FDF7DF]/70 border border-[#F6D978] space-y-2.5">
              <div class="flex items-center justify-between gap-2">
                <span class="font-display font-extrabold text-sm text-[#222222]">AEO (AI Answers): ${aeoScore}/100</span>
                ${badge(aeoScore)}
              </div>
              <div class="w-full h-2 rounded-full bg-[#EAE8E1] overflow-hidden">
                <div class="h-full bg-[#C8A128] transition-all" style="width:${aeoScore}%"></div>
              </div>
              <ul class="space-y-1 text-[11px]">
                ${aeoChecks.map((c) => `<li class="flex items-start gap-1.5 ${c.ok ? 'text-emerald-700' : 'text-[#666666]'}"><span>${c.ok ? '✓' : '○'}</span><span>${escapeHtml(c.label)}</span></li>`).join('')}
              </ul>
            </div>
          </div>
        `;
      };

      const refreshScoresInPlace = () => {
        const el = document.getElementById('admin-seo-aeo-panel');
        if (el) el.innerHTML = renderScorePanelHtml();
      };

      root.innerHTML = `
        <div class="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-[#222222]/50 backdrop-blur-sm animate-view" onclick="if(event.target===this) window.Sensoory.closeModal()">
          <div class="bg-white rounded-t-3xl sm:rounded-3xl max-w-4xl w-full max-h-[94dvh] flex flex-col shadow-float border border-[#EAE8E1] overflow-hidden">
            <div class="flex items-center justify-between px-6 pt-5 pb-3 border-b border-[#EAE8E1] shrink-0">
              <div>
                <span class="text-[11px] font-bold uppercase tracking-wider text-[#6A5308]">Admin Only</span>
                <h2 class="font-display font-extrabold text-xl text-[#222222]">Weekly Blog Studio (Live SEO + AEO)</h2>
              </div>
              <button type="button" onclick="window.Sensoory.closeModal()" class="text-xs font-semibold text-[#858585] hover:text-[#222222] px-2 py-1">Close</button>
            </div>
            <div class="px-6 py-4 overflow-y-auto flex-1 space-y-5">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-xs font-bold text-[#858585]">Existing stories:</span>
                <button type="button" onclick="window.Sensoory.openAdminBlogStudio(null)" class="px-2.5 py-1 rounded-xl border text-xs font-bold ${!existing ? 'bg-[#F6D978] border-[#222222] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#555555]'}">+ New Story</button>
                ${allPosts.map((p) => `<button type="button" onclick="window.Sensoory.openAdminBlogStudio('${escapeHtml(p.slug)}')" class="px-2.5 py-1 rounded-xl border text-xs font-semibold ${existing && existing.slug === p.slug ? 'bg-[#F6D978] border-[#222222] text-[#222222]' : 'bg-white border-[#EAE8E1] text-[#555555]'}">${escapeHtml(p.title.slice(0, 28))}${p.title.length > 28 ? '...' : ''} (${escapeHtml(p.status)})</button>`).join('')}
              </div>

              <div id="admin-seo-aeo-panel">${renderScorePanelHtml()}</div>

              <form id="admin-blog-form" class="space-y-4">
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label class="block text-xs font-bold text-[#222222] mb-1">Title (target 35 to 68 chars)</label>
                    <input id="ab-title" required type="text" value="${escapeHtml(draft.title)}" placeholder="Why Small Everyday Pleasures Stay With Us" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]" />
                  </div>
                  <div>
                    <label class="block text-xs font-bold text-[#222222] mb-1">URL Slug (/blog/slug)</label>
                    <input id="ab-slug" required type="text" value="${escapeHtml(draft.slug)}" placeholder="why-small-everyday-pleasures-stay" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]" />
                  </div>
                </div>

                <div>
                  <label class="block text-xs font-bold text-[#222222] mb-1">Meta Description (target 110 to 165 chars)</label>
                  <textarea id="ab-desc" required rows="2" placeholder="One clear summary sentence for Google search results and AI answer engines." class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]">${escapeHtml(draft.description)}</textarea>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Content Pillar</label>
                    <select id="ab-pillar" class="w-full px-3 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs text-[#222222]">
                      ${pillars.map((pl) => `<option value="${escapeHtml(pl)}" ${draft.pillar === pl ? 'selected' : ''}>${escapeHtml(pl)}</option>`).join('')}
                    </select>
                  </div>
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Status</label>
                    <select id="ab-status" class="w-full px-3 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs text-[#222222]">
                      <option value="published" ${draft.status === 'published' ? 'selected' : ''}>Published (Live on /blog)</option>
                      <option value="draft" ${draft.status === 'draft' ? 'selected' : ''}>Draft (Admin only)</option>
                    </select>
                  </div>
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Publish Date</label>
                    <input id="ab-date" type="date" value="${escapeHtml(draft.publishedAt)}" class="w-full px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs text-[#222222]" />
                  </div>
                </div>

                <div>
                  <label class="block text-xs font-bold text-[#222222] mb-1">Direct Answer Box (first 40 to 80 words for AI chatbots & featured snippets)</label>
                  <textarea id="ab-answer" required rows="3" placeholder="Answer the core question directly in plain, calm language." class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm text-[#222222]">${escapeHtml(draft.directAnswer)}</textarea>
                </div>

                <div>
                  <label class="block text-xs font-bold text-[#222222] mb-1">Article Body (use ## for H2 questions and - for bullet points)</label>
                  <textarea id="ab-body" required rows="8" class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-sm font-mono text-[#222222]">${escapeHtml(draft.body)}</textarea>
                </div>

                <div>
                  <label class="block text-xs font-bold text-[#222222] mb-1">Visible FAQ (one blank line between Q&A pairs, generates FAQPage schema)</label>
                  <textarea id="ab-faq" rows="4" placeholder="Q: Your question?\nA: Your clear answer." class="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-mono text-[#222222]">${escapeHtml(draft.faqText)}</textarea>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Related Experience IDs (comma-separated)</label>
                    <input id="ab-exps" type="text" value="${escapeHtml(draft.relatedExperiences)}" class="w-full px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs text-[#222222]" />
                  </div>
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Related List ID (optional)</label>
                    <input id="ab-list" type="text" value="${escapeHtml(draft.relatedList)}" class="w-full px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs text-[#222222]" />
                  </div>
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Related Country Slug (optional)</label>
                    <input id="ab-country" type="text" value="${escapeHtml(draft.relatedCountry)}" placeholder="india, japan, uk" class="w-full px-3 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs text-[#222222]" />
                  </div>
                </div>
              </form>
            </div>
            <div class="px-6 py-4 border-t border-[#EAE8E1] bg-white shrink-0 flex flex-wrap items-center justify-between gap-2">
              ${existing ? `<button type="button" id="ab-delete-btn" class="px-3.5 py-2 rounded-xl border border-red-200 text-xs font-bold text-red-600 hover:bg-red-50">Delete story</button>` : '<span class="text-[11px] text-[#858585]">Publishes immediately to /blog and Firestore.</span>'}
              <button type="submit" form="admin-blog-form" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm transition">Save &amp; Publish Story</button>
            </div>
          </div>
        </div>
      `;

      const bindField = (id, key, autoSlug = false) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.oninput = () => {
          draft[key] = el.value;
          if (autoSlug && !existing) {
            const slEl = document.getElementById('ab-slug');
            const auto = slugify(el.value);
            draft.slug = auto;
            if (slEl) slEl.value = auto;
          }
          refreshScoresInPlace();
        };
      };
      bindField('ab-title', 'title', true);
      bindField('ab-slug', 'slug');
      bindField('ab-desc', 'description');
      bindField('ab-pillar', 'pillar');
      bindField('ab-status', 'status');
      bindField('ab-date', 'publishedAt');
      bindField('ab-answer', 'directAnswer');
      bindField('ab-body', 'body');
      bindField('ab-faq', 'faqText');
      bindField('ab-exps', 'relatedExperiences');
      bindField('ab-list', 'relatedList');
      bindField('ab-country', 'relatedCountry');

      const delBtn = document.getElementById('ab-delete-btn');
      if (delBtn && existing) {
        delBtn.onclick = async () => {
          if (firebaseReady && db) {
            try { await setDoc(pubDoc('blogPosts', existing.slug), { slug: existing.slug, status: 'deleted', updatedAt: todayKey }, { merge: true }); } catch (e) {}
          }
          state.blogPosts = (state.blogPosts || []).filter((p) => p.slug !== existing.slug);
          closeModal();
          render();
          showToast('Story deleted.');
        };
      }

      const formEl = document.getElementById('admin-blog-form');
      if (formEl) {
        formEl.onsubmit = async (ev) => {
          ev.preventDefault();
          const cleanSlug = slugify(draft.slug || draft.title);
          if (!cleanSlug) { showToast('Please enter a valid title and slug.'); return; }
          const postObj = {
            slug: cleanSlug,
            title: draft.title.trim(),
            description: draft.description.trim(),
            author: 'Ruban Rajasekaran',
            publishedAt: draft.publishedAt || todayKey,
            updatedAt: todayKey,
            status: draft.status === 'draft' ? 'draft' : 'published',
            pillar: draft.pillar || 'Small pleasures',
            tags: String(draft.tags || '').split(',').map((x) => x.trim()).filter(Boolean),
            heroImage: '',
            relatedExperiences: String(draft.relatedExperiences || '').split(',').map((x) => x.trim()).filter(Boolean),
            relatedList: (draft.relatedList || '').trim(),
            relatedCountry: (draft.relatedCountry || '').trim().toLowerCase(),
            directAnswer: draft.directAnswer.trim(),
            sections: parseBodyToSections(draft.body),
            faq: parseFaqText(draft.faqText)
          };
          if (firebaseReady && db) {
            try { await setDoc(pubDoc('blogPosts', cleanSlug), postObj); } catch (e) {
              console.warn('Blog save note:', e.message);
            }
          }
          const others = (state.blogPosts || []).filter((p) => p.slug !== cleanSlug);
          state.blogPosts = [postObj, ...others];
          closeModal();
          navigate('blog-detail', { blogSlug: cleanSlug });
          showToast(postObj.status === 'published' ? 'Weekly story published!' : 'Saved as draft.');
        };
      }
    }

    function renderHomeView() {
      const approved = state.experiences.filter(isPublicExperience);
      const withStats = approved.map((e) => ({ exp: e, st: getExperienceStats(e) }));

      // Deterministic, explainable ranking, NEVER random on reload
      const activeLast7d = withStats.filter((x) => x.st.recentActivity > 0);
      const hasRealTrending = activeLast7d.length >= 3;
      const featuredSectionTitle = hasRealTrending ? 'Trending this week' : "Editor's picks";
      const featuredSectionSub = hasRealTrending
        ? 'Ranked by real ratings, written reviews, and list additions over the last 7 days'
        : 'Canonical human moments hand-picked to start your Sensoory diary';

      const featured = (hasRealTrending
        ? [...activeLast7d].sort((a, b) => b.st.recentActivity - a.st.recentActivity || b.st.totalRatings - a.st.totalRatings || a.exp.id.localeCompare(b.exp.id))
        : [...withStats].sort((a, b) => b.st.totalRatings - a.st.totalRatings || (b.exp.isEditorial ? 1 : 0) - (a.exp.isEditorial ? 1 : 0) || a.exp.id.localeCompare(b.exp.id))
      ).slice(0, 6).map((x) => x.exp);

      const mostRated = [...withStats]
        .filter((x) => x.st.totalRatings > 0)
        .sort((a, b) => b.st.totalRatings - a.st.totalRatings || b.st.average - a.st.average || a.exp.id.localeCompare(b.exp.id))
        .slice(0, 4)
        .map((x) => x.exp);

      const dailyExp = getDailyExperience();
      const dailyStats = dailyExp ? getExperienceStats(dailyExp) : null;

      const surpriseExp = approved.find((e) => e.id === state.surpriseExperienceId) || approved[0];
      const surpriseStats = surpriseExp ? getExperienceStats(surpriseExp) : null;
      const surpriseRec = surpriseExp ? getUserExpRecord(surpriseExp.id) : {};

      const recentReviews = [...state.reviews]
        .filter((r) => r.visibility !== 'private' && (r.content || '').trim())
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .slice(0, 4);

      const featuredLists = state.lists.filter(isValidPublicList).slice(0, 4);
      const activeShowdown = SHOWDOWNS[0];
      const sdLeft = approved.find((e) => e.id === activeShowdown.leftId);
      const sdRight = approved.find((e) => e.id === activeShowdown.rightId);
      const sdVotes = state.showdownVotes.filter((v) => v.showdownId === activeShowdown.id);
      const sdMyVote = isSignedInMember() ? sdVotes.find((v) => v.userId === state.user.uid)?.choice : null;
      const sdLeftVotes = sdVotes.filter((v) => v.choice === 'left').length;
      const sdRightVotes = sdVotes.filter((v) => v.choice === 'right').length;
      const sdTotal = sdLeftVotes + sdRightVotes;

      return `
        <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 sm:pt-10 space-y-12 animate-view">
          <!-- Hero Section (P1.1 Sensoory Core Loop + Daily Mood Banner) -->
          ${(() => {
            const mood = getTodayMoodBanner();
            return `
          <section class="hero-mood-card border border-[#EAE8E1] rounded-3xl p-7 sm:p-11 shadow-editorial relative overflow-hidden" data-mood-day="${mood.key}">
            <div class="hero-mood-media" aria-hidden="true">
              <picture class="hero-mood-picture">
                <source media="(max-width: 639px)" srcset="/banners/${mood.key}-mobile.webp" type="image/webp" />
                <img
                  src="/banners/${mood.key}.webp"
                  alt="${escapeHtml(mood.alt)}"
                  loading="lazy"
                  decoding="async"
                  onload="this.classList.add('is-loaded')"
                  onerror="this.style.display='none'"
                  class="hero-mood-img"
                />
              </picture>
              <div class="hero-mood-overlay"></div>
            </div>
            <div class="max-w-2xl relative z-10">`;
          })()}
              <h1 class="font-display font-extrabold text-[#222222]" style="font-size: clamp(32px, 6vw, 48px); line-height: 1.05; letter-spacing: -0.03em; text-wrap: balance;">
                <span class="block">Movies have Letterboxd.</span>
                <span class="block">Feelings have Sensoory.</span>
              </h1>
              <p class="text-base sm:text-lg text-[#666666] mt-4 leading-relaxed">
                Appreciate life's little pleasures. Build your bank of positivity.
              </p>
              <div class="mt-7 p-4 sm:p-5 rounded-3xl bg-white/95 border border-[#EAE8E1] shadow-sm space-y-3">
                <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-0.5 sm:gap-2">
                  <p class="font-display font-bold text-sm sm:text-base text-[#222222]">How are you feeling today?</p>
                  <span id="today-mood-saved" class="text-[11px] font-bold text-[#6A5308] min-h-[18px] leading-[18px] block">${(() => {
                    try {
                      const cal = JSON.parse(localStorage.getItem('sensoory_mood_calendar') || '{}');
                      const _d = new Date();
                      const key = `${_d.getFullYear()}-${String(_d.getMonth() + 1).padStart(2, '0')}-${String(_d.getDate()).padStart(2, '0')}`;
                      return cal[key] ? 'Saved privately: ' + cal[key].emoji + ' ' + cal[key].label : '';
                    } catch (e) { return ''; }
                  })()}</span>
                </div>
                <div class="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2" id="hero-mood-chips">
                  ${[
                    { id: 'happy', emoji: '😊', label: 'Happy' },
                    { id: 'calm', emoji: '😌', label: 'Calm' },
                    { id: 'loved', emoji: '🥰', label: 'Loved' },
                    { id: 'excited', emoji: '🤩', label: 'Excited' },
                    { id: 'grateful', emoji: '🙏', label: 'Grateful' },
                    { id: 'nostalgic', emoji: '🕰️', label: 'Nostalgic' },
                    { id: 'tired', emoji: '😴', label: 'Tired' },
                    { id: 'sad', emoji: '😢', label: 'Sad' },
                    { id: 'lonely', emoji: '🫂', label: 'Lonely' },
                    { id: 'anxious', emoji: '😰', label: 'Anxious' },
                    { id: 'angry', emoji: '😠', label: 'Angry' },
                    { id: 'okay', emoji: '🙂', label: 'Okay' }
                  ].map((m) => {
                    let isSel = false;
                    try {
                      const cal = JSON.parse(localStorage.getItem('sensoory_mood_calendar') || '{}');
                      const _d = new Date();
                      const key = `${_d.getFullYear()}-${String(_d.getMonth() + 1).padStart(2, '0')}-${String(_d.getDate()).padStart(2, '0')}`;
                      isSel = cal[key] && cal[key].id === m.id;
                    } catch (e) {}
                    return `<button type="button" data-mood-chip="${m.id}" aria-pressed="${isSel ? 'true' : 'false'}" onclick="window.Sensoory.saveTodayMood('${m.id}', '${m.emoji}', '${m.label}')" class="relative min-h-[64px] px-2 py-2.5 rounded-2xl border-2 text-xs font-semibold flex flex-col items-center justify-center gap-1 transition active:scale-95 ${isSel ? 'bg-[#F6D978] border-[#222222] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#222222] hover:border-[#222222]'}"><span data-mood-check class="absolute top-1.5 right-1.5 text-[#222222] ${isSel ? '' : 'hidden'}" aria-hidden="true"><svg viewBox="0 0 12 12" class="w-3 h-3 sensoory-check-svg" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path class="sensoory-check-path" d="M2.2 6.3 4.8 8.9 9.8 3.4"></path></svg></span><span data-mood-emoji class="text-lg leading-none" aria-hidden="true">${m.emoji}</span><span class="leading-tight text-center">${m.label}</span></button>`;
                  }).join('')}
                </div>
                <div id="mood-calendar-preview" class="pt-2 border-t border-[#EAE8E1]/70 flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
                  ${(() => {
                    try {
                      const cal = JSON.parse(localStorage.getItem('sensoory_mood_calendar') || '{}');
                      const days = [];
                      const now = new Date();
                      const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
                      for (let i = 6; i >= 0; i--) {
                        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
                        const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                        const entry = cal[k];
                        const isToday = i === 0;
                        days.push(`<div class="flex flex-col items-center gap-0.5 min-w-[36px] px-1.5 py-1 rounded-xl ${isToday ? 'bg-[#FDF7DF] border border-[#F6D978]' : ''}"><span class="text-[10px] font-semibold ${isToday ? 'text-[#222222]' : 'text-[#858585]'}">${isToday ? 'Today' : dayNames[d.getDay()]}</span><span class="text-sm leading-none" data-preview-day="${k}">${entry ? entry.emoji : '·'}</span></div>`);
                      }
                      return days.join('');
                    } catch (e) { return ''; }
                  })()}
                </div>
                <p id="gentle-affirmation-line" class="text-xs text-[#666666] leading-relaxed">${(() => {
                  const AFFS = {
                    happy: 'Hold onto this bright feeling. Notice one small detail that made today good.',
                    calm: 'Steady and quiet is a wonderful place to be. Let yourself linger here.',
                    loved: 'Being cared for is worth remembering. You deserve every bit of that warmth.',
                    excited: 'Enjoy the spark. Good energy is even better when you savor the moment.',
                    grateful: 'Noticing what you appreciate turns an ordinary day into enough.',
                    nostalgic: 'Old memories are proof that good moments stay with you.',
                    tired: 'Rest is allowed. Small and quiet is more than enough today.',
                    sad: 'You do not have to rush past feeling sad. Take today gently.',
                    lonely: 'Feeling alone does not mean you are unlovable. Quiet space is okay.',
                    anxious: 'Take one slow breath. You only need to handle the next small step.',
                    angry: 'Strong feelings pass. It is okay to pause before doing anything next.',
                    okay: 'An okay day is still a good day. Ordinary moments count too.'
                  };
                  try {
                    const cal = JSON.parse(localStorage.getItem('sensoory_mood_calendar') || '{}');
                    const _d = new Date();
                    const key = `${_d.getFullYear()}-${String(_d.getMonth() + 1).padStart(2, '0')}-${String(_d.getDate()).padStart(2, '0')}`;
                    const m = cal[key];
                    return m && AFFS[m.id] ? AFFS[m.id] : 'Tap a feeling above to save today privately. Your mood stays yours.';
                  } catch (e) { return 'Tap a feeling above to save today privately. Your mood stays yours.'; }
                })()}</p>
                <div class="pt-1 flex flex-wrap items-center justify-between gap-2">
                  <button type="button" onclick="window.Sensoory.openHowItWorks()" class="text-xs font-semibold text-[#555555] hover:text-[#222222] underline underline-offset-4 transition py-1">
                    See how it works
                  </button>
                  <a href="/calendar/" onclick="window.Sensoory.handleLink(event, 'calendar')" class="text-xs font-semibold text-[#6A5308] hover:text-[#222222] transition py-1">
                    Open full calendar →
                  </a>
                </div>
              </div>
              <div class="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                ${[
                  { id: 'exp-turning-over-your-pillow-to-the-cold-side', label: 'Cold pillow at night' },
                  { id: 'exp-thunderstorm-indoors', label: 'Hearing rain while safe inside' },
                  { id: 'exp-laughing-until-your-stomach-hurts-with-old-friends', label: 'An old friend making you laugh like a child' }
                ].map((ex) => `
                  <button type="button" onclick="window.Sensoory.openGuidedFirstRun('${ex.id}')" class="text-left p-3.5 rounded-2xl bg-white/90 hover:bg-white border border-[#EAE8E1] hover:border-[#222222] transition shadow-sm flex flex-col justify-between gap-2">
                    <span class="font-display font-bold text-xs text-[#222222] leading-snug">${escapeHtml(ex.label)}</span>
                    <span class="text-[11px] tracking-tight text-[#D1AE3A]" aria-hidden="true">★★★★★</span>
                  </button>
                `).join('')}
              </div>
              ${(() => {
                let dismissed = false;
                try { dismissed = sessionStorage.getItem('sensoory_aff_dismissed') === '1'; } catch (e) {}
                if (dismissed) return '';
                const lines = [
                  'You do not have to feel better today. Small is enough.',
                  'Ordinary moments count as much as big milestones.',
                  'Quiet feelings are allowed to take up space here.'
                ];
                const line = lines[new Date().getDay() % lines.length];
                return `
                  <div class="mt-5 inline-flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-[#FDF7DF]/80 border border-[#F6D978]/70 text-xs text-[#6A5308]">
                    <span>${escapeHtml(line)}</span>
                    <button type="button" onclick="try{sessionStorage.setItem('sensoory_aff_dismissed','1')}catch(e){}; this.parentElement.remove();" class="text-[#858585] hover:text-[#222222] font-bold" aria-label="Dismiss daily line">×</button>
                  </div>
                `;
              })()}
            </div>

          </section>

          <!-- How It Works + Who It Is For + Mood Check-in (Human words, zero jargon) -->
          <!-- Removed duplicate lower homepage mood section -->

          <!-- Category Quick Pills (Full labels, clean horizontal scroll on mobile, P0.6) -->
          <section>
            <div class="flex items-center justify-between mb-3">
              <h2 class="font-display font-bold text-xs uppercase tracking-wider text-[#858585]">Browse by sensation & theme</h2>
              <a href="/experiences/" onclick="window.Sensoory.handleLink(event, 'experiences', { category: 'All' })" class="text-xs font-semibold text-[#222222] hover:underline">All 13 categories →</a>
            </div>
            <div class="flex items-center gap-2 overflow-x-auto no-scrollbar chip-scroll-row pb-1.5">
              ${CATEGORIES.map((cat) => `
                <button type="button" onclick="window.Sensoory.navigate('experiences', { category: '${escapeJsAttr(cat)}' })" class="shrink-0 whitespace-nowrap px-3.5 py-2 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-medium text-[#222222] transition">
                  ${escapeHtml(cat)}
                </button>
              `).join('')}
            </div>
          </section>

          ${(() => {
            if (!isSignedInMember()) return '';
            const mData = getOnThisDayMemories(state.user.uid);
            if (!mData.totalCount) return '';
            return `
              <section class="bg-[#FDF7DF] border border-[#F6D978] rounded-3xl px-6 py-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p class="text-[11px] font-bold uppercase tracking-wider text-[#6A5308]">Private Memories · On This Day</p>
                  <p class="font-display font-bold text-sm text-[#222222] mt-0.5">You have ${pluralize(mData.totalCount, 'memory', 'memories')} from this date in past years.</p>
                </div>
                <a href="/profile/" onclick="window.Sensoory.handleLink(event, 'profile', { tab: 'memories' })" class="px-4 py-2 rounded-xl bg-[#222222] text-white text-xs font-display font-bold">Open Memories →</a>
              </section>
            `;
          })()}

          <!-- Where are you going? Country Discovery Row (Phase 2) -->
          <section>
            <div class="flex items-center justify-between mb-3">
              <h2 class="font-display font-bold text-xs uppercase tracking-wider text-[#858585]">Where are you going?</h2>
              <span class="text-xs text-[#858585]">${COUNTRY_PAGES.length} countries</span>
            </div>
            <div class="flex items-center gap-2.5 overflow-x-auto no-scrollbar chip-scroll-row pb-1.5">
              ${COUNTRY_PAGES.map((cp) => `
                <a href="/countries/${cp.slug}/" onclick="window.Sensoory.handleLink(event, 'country-detail', { countrySlug: '${cp.slug}' })" class="shrink-0 whitespace-nowrap inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-[#EAE8E1] hover:border-[#222222] shadow-editorial text-xs font-semibold text-[#222222] transition">
                  <span aria-hidden="true">${cp.flag}</span>
                  <span>${escapeHtml(cp.name)}</span>
                </a>
              `).join('')}
            </div>
          </section>

          <!-- Daily Experience + Active Showdown Row (P2.1) -->
          <section class="grid grid-cols-1 lg:grid-cols-12 gap-5">
            ${dailyExp ? (() => {
              const dailyHref = `/experience/${encodeURIComponent(dailyExp.slug || slugify(dailyExp.title) || dailyExp.id)}/`;
              return `
              <div class="lg:col-span-6 bg-white border border-[#EAE8E1] rounded-3xl p-6 shadow-editorial flex flex-col justify-between">
                <div>
                  <div class="flex items-center justify-between gap-2 mb-3">
                    <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FDF7DF] border border-[#F6D978] text-[#6A5308] font-display font-bold text-xs">
                      <i data-lucide="sun" class="w-3.5 h-3.5"></i>
                      Daily Experience
                    </span>
                    <span class="text-[11px] font-medium text-[#858585]">${formatExactDate(Date.now())}</span>
                  </div>
                  <div class="flex flex-col sm:flex-row gap-4 items-stretch">
                    <a href="${dailyHref}" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${dailyExp.id}' })" class="block cursor-pointer sm:w-40 rounded-2xl overflow-hidden border border-[#EAE8E1] shrink-0" aria-label="${escapeHtml(dailyExp.title)}">
                      ${renderExperienceCover(dailyExp, 'h-32 sm:h-full')}
                    </a>
                    <div class="flex-1 min-w-0">
                      <h3 class="font-display font-extrabold text-xl text-[#222222] leading-snug">
                        <a href="${dailyHref}" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${dailyExp.id}' })" class="hover:underline">
                          ${escapeHtml(dailyExp.title)}
                        </a>
                      </h3>
                      <p class="text-xs text-[#858585] mt-1.5 line-clamp-3 leading-relaxed">${escapeHtml(dailyExp.description)}</p>
                      <p class="text-[11px] text-[#858585] mt-2">
                        ${dailyStats.totalRatings > 0 ? `<strong class="text-[#222222]">${dailyStats.average.toFixed(1)}★</strong> · ${pluralize(dailyStats.totalRatings, 'rating')}` : 'Unrated today, start the consensus!'}
                      </p>
                    </div>
                  </div>
                </div>
                <div class="flex flex-wrap items-center gap-2 mt-4 pt-4 border-t border-[#EAE8E1]">
                  <button type="button" onclick="window.Sensoory.openReviewModal('${dailyExp.id}')" class="px-4 py-2 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">Log Today's Pick</button>
                  <a href="${dailyHref}" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${dailyExp.id}' })" class="px-4 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]">View details →</a>
                </div>
              </div>
              `;
            })() : ''}

            ${sdLeft && sdRight ? `
              <div class="lg:col-span-6 bg-white border border-[#EAE8E1] rounded-3xl p-6 shadow-editorial flex flex-col justify-between">
                <div>
                  <div class="flex items-center justify-between gap-2 mb-3">
                    <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#222222] text-[#F6D978] font-display font-bold text-xs">
                      <i data-lucide="swords" class="w-3.5 h-3.5"></i>
                      Showdown
                    </span>
                    <a href="/showdowns/" onclick="window.Sensoory.handleLink(event, 'showdowns')" class="text-xs font-semibold text-[#222222] hover:underline">All showdowns →</a>
                  </div>
                  <h3 class="font-display font-extrabold text-xl text-[#222222] mb-3">${escapeHtml(activeShowdown.question)}</h3>
                  <div class="grid grid-cols-2 gap-3">
                    ${[
                      { side: 'left', exp: sdLeft, votes: sdLeftVotes },
                      { side: 'right', exp: sdRight, votes: sdRightVotes }
                    ].map((opt) => {
                      const pct = sdTotal > 0 ? Math.round((opt.votes / sdTotal) * 100) : 0;
                      const chosen = sdMyVote === opt.side;
                      return `
                        <button type="button" onclick="window.Sensoory.voteShowdown('${activeShowdown.id}', '${opt.side}')" class="p-3 rounded-2xl border text-left transition flex flex-col justify-between ${
                          chosen ? 'border-[#C8A128] bg-[#FDF7DF]' : 'border-[#EAE8E1] bg-[#FAF9F5] hover:border-[#222222]'
                        }">
                          <p class="text-xs font-bold text-[#222222] line-clamp-2 leading-snug">${escapeHtml(opt.exp.title)}</p>
                          <div class="mt-2.5">
                            ${sdTotal > 0 ? `
                              <div class="w-full h-1.5 rounded-full bg-[#EAE8E1] overflow-hidden mb-1">
                                <div class="h-full bg-[#F6D978]" style="width: ${pct}%"></div>
                              </div>
                              <span class="text-[11px] font-bold text-[#6A5308]">${pct}% (${opt.votes})</span>
                            ` : `<span class="text-[11px] font-semibold text-[#6A5308]">Vote this →</span>`}
                          </div>
                        </button>
                      `;
                    }).join('')}
                  </div>
                </div>
                <div class="flex items-center justify-between gap-2 mt-4 pt-4 border-t border-[#EAE8E1] text-xs text-[#858585]">
                  <span>${sdTotal > 0 ? pluralize(sdTotal, 'vote') + ' cast' : 'Cast the first vote!'}</span>
                  <button type="button" onclick="window.Sensoory.openShareCardModal('showdown', '${activeShowdown.id}')" class="inline-flex items-center gap-1 font-semibold text-[#222222] hover:underline">
                    <i data-lucide="share-2" class="w-3.5 h-3.5"></i>
                    Share card
                  </button>
                </div>
              </div>
            ` : ''}
          </section>

          <!-- Mood-Aware Surprise Me Discovery (P2.1) -->
          ${surpriseExp ? (() => {
            const surpriseHref = `/experience/${encodeURIComponent(surpriseExp.slug || slugify(surpriseExp.title) || surpriseExp.id)}/`;
            return `
            <section class="bg-white border border-[#EAE8E1] rounded-3xl p-6 sm:p-8 shadow-editorial space-y-5">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F6D978] text-[#222222] font-display font-bold text-xs">
                    <i data-lucide="sparkles" class="w-3.5 h-3.5"></i>
                    Surprise Me by Mood & Situation
                  </span>
                </div>
                <button type="button" onclick="window.Sensoory.triggerSurpriseMe(false)" class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] hover:bg-[#FDF7DF] text-xs font-semibold text-[#222222] transition">
                  <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>
                  Shuffle another
                </button>
              </div>

              <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar chip-scroll-row pb-1">
                ${MOOD_FILTERS.map((mf) => `
                  <button type="button" onclick="window.Sensoory.triggerSurpriseMe(false, '${mf.id}')" class="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-semibold border transition ${
                    state.surpriseMood === mf.id ? 'bg-[#222222] text-white border-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#555555] hover:text-[#222222]'
                  }">${escapeHtml(mf.label)}</button>
                `).join('')}
              </div>

              <div class="flex flex-col lg:flex-row items-stretch gap-6">
                <a href="${surpriseHref}" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${surpriseExp.id}' })" class="block cursor-pointer lg:w-80 rounded-2xl overflow-hidden border border-[#EAE8E1] shrink-0" aria-label="${escapeHtml(surpriseExp.title)}">
                  ${renderExperienceCover(surpriseExp, 'h-48 lg:h-full')}
                </a>
                <div class="flex-1 flex flex-col justify-between">
                  <div>
                    <h3 class="font-display font-extrabold text-2xl text-[#222222]">
                      <a href="${surpriseHref}" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${surpriseExp.id}' })" class="hover:underline">
                        ${escapeHtml(surpriseExp.title)}
                      </a>
                    </h3>
                    <div class="flex items-center gap-2.5 mt-2">
                      ${surpriseStats.totalRatings > 0
                        ? `${renderStarsDisplay(surpriseStats.average, 16, 'surp-' + surpriseExp.id)}
                           <span class="font-bold text-sm text-[#222222]">${surpriseStats.average.toFixed(1)}/5</span>
                           <span class="text-xs text-[#858585]">(${pluralize(surpriseStats.totalRatings, 'rating')})</span>`
                        : `<span class="text-xs font-medium text-[#858585]">Unrated so far, be the first to rate it!</span>`}
                    </div>
                    <p class="text-sm text-[#858585] mt-3 leading-relaxed max-w-2xl">${escapeHtml(surpriseExp.description)}</p>
                  </div>
                  <div class="flex flex-wrap items-center gap-2 mt-5 pt-4 border-t border-[#EAE8E1]">
                    <button type="button" onclick="window.Sensoory.toggleTried('${surpriseExp.id}')" class="px-3.5 py-2 rounded-xl text-xs font-bold border transition ${surpriseRec.tried ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#222222]'}">${surpriseRec.tried ? 'Tried ✓' : 'Mark Tried'}</button>
                    <button type="button" onclick="window.Sensoory.toggleWantToTry('${surpriseExp.id}')" class="px-3.5 py-2 rounded-xl text-xs font-bold border transition ${surpriseRec.wantToTry ? 'bg-[#FDF7DF] border-[#F6D978] text-[#6A5308]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#222222]'}">${surpriseRec.wantToTry ? 'Saved ✓' : 'Want to Try'}</button>
                    <button type="button" onclick="window.Sensoory.openReviewModal('${surpriseExp.id}')" class="px-4 py-2 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs transition">Log / Review</button>
                    <a href="${surpriseHref}" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${surpriseExp.id}' })" class="px-4 py-2 rounded-xl bg-[#222222] hover:bg-black text-white font-semibold text-xs transition">Open page →</a>
                  </div>
                </div>
              </div>
            </section>
            `;
          })() : ''}

          <!-- Trending or Honest Editor's Picks -->
          <section>
            <div class="flex items-end justify-between mb-5">
              <div>
                <h2 class="font-display font-bold text-2xl text-[#222222]">${featuredSectionTitle}</h2>
                <p class="text-sm text-[#858585] mt-0.5">${featuredSectionSub}</p>
              </div>
              <a href="/experiences/" onclick="window.Sensoory.handleLink(event, 'experiences')" class="text-sm font-semibold text-[#222222] hover:underline">View all →</a>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              ${featured.map((exp) => renderExperienceCard(exp)).join('')}
            </div>
          </section>

          <!-- Most Rated So Far (only rendered when real ratings exist!) -->
          ${mostRated.length > 0 ? `
            <section>
              <div class="flex items-end justify-between mb-5">
                <div>
                  <h2 class="font-display font-bold text-2xl text-[#222222]">Most rated so far</h2>
                  <p class="text-sm text-[#858585] mt-0.5">Experiences with the most real member ratings</p>
                </div>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                ${mostRated.map((exp) => renderExperienceCard(exp, true)).join('')}
              </div>
            </section>
          ` : ''}

          <!-- Editorial & Community Lists -->
          <section>
            <div class="flex items-end justify-between mb-5">
              <div>
                <h2 class="font-display font-bold text-2xl text-[#222222]">Curated experience lists</h2>
                <p class="text-sm text-[#858585] mt-0.5">Track your progress across themed canons and bucket lists</p>
              </div>
              <a href="/lists/" onclick="window.Sensoory.handleLink(event, 'lists')" class="text-sm font-semibold text-[#222222] hover:underline">All lists →</a>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              ${featuredLists.map((lst) => {
                const items = (lst.experienceIds || []).map(resolveCanonicalExpId).map((id) => approved.find((e) => e.id === id)).filter(Boolean);
                const triedInList = items.filter((e) => getUserExpRecord(e.id).tried).length;
                const listHref = `/lists/${encodeURIComponent(lst.slug || slugify(lst.title) || lst.id)}/`;
                return `
                  <a href="${listHref}" onclick="window.Sensoory.handleLink(event, 'list-detail', { listId: '${lst.id}' })" class="block cursor-pointer bg-white border border-[#EAE8E1] hover:border-[#222222] rounded-2xl p-4 shadow-editorial flex flex-col justify-between transition">
                    <div>
                      <div class="grid grid-cols-2 gap-1.5 mb-3">
                        ${items.slice(0, 4).map((e) => `<div class="rounded-lg overflow-hidden border border-[#EAE8E1]">${renderExperienceCover(e, 'h-14')}</div>`).join('')}
                      </div>
                      ${lst.isEditorial ? `<span class="inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#FDF7DF] text-[#6A5308] border border-[#F6D978] mb-1.5">Editor's Pick</span>` : ''}
                      <h3 class="font-display font-bold text-sm text-[#222222] leading-snug line-clamp-2">${escapeHtml(lst.title)}</h3>
                      <p class="text-[11px] text-[#858585] mt-1">${pluralize(items.length, 'experience')}${triedInList > 0 ? ` · You've tried ${triedInList}` : ''}</p>
                    </div>
                  </a>
                `;
              }).join('')}
            </div>
          </section>

          <!-- Latest Stories -->
          ${(() => {
            const homeStories = (state.blogPosts || SEED_BLOG_POSTS)
              .filter((p) => p && p.slug && p.status === 'published')
              .slice(0, 4);
            if (!homeStories.length) return '';
            return `
              <section>
                <div class="flex items-end justify-between gap-3 mb-5">
                  <div>
                    <h2 class="font-display font-bold text-2xl text-[#222222]">Latest stories</h2>
                    <p class="text-sm text-[#858585] mt-0.5">Calm essays on small everyday pleasures, nostalgia, and travel feelings</p>
                  </div>
                  <a href="/blog/" onclick="window.Sensoory.handleLink(event, 'blog')" class="text-sm font-semibold text-[#222222] hover:underline shrink-0">All stories →</a>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  ${homeStories.map((post) => `
                    <article class="bg-white border border-[#EAE8E1] hover:border-[#222222] rounded-2xl p-5 shadow-editorial flex flex-col justify-between gap-3 transition">
                      <div class="space-y-2">
                        <div class="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
                          <span class="px-2.5 py-0.5 rounded-full bg-[#FDF7DF] border border-[#F6D978] text-[#6A5308]">${escapeHtml(post.pillar || 'Story')}</span>
                          ${post.publishedAt ? `<span class="text-[#858585]">${escapeHtml(post.updatedAt || post.publishedAt)}</span>` : ''}
                        </div>
                        <h3 class="font-display font-bold text-base sm:text-lg text-[#222222] leading-snug">
                          <a href="/blog/${encodeURIComponent(post.slug)}/" onclick="window.Sensoory.handleLink(event, 'blog-detail', { blogSlug: '${escapeHtml(post.slug)}' })" class="hover:underline">${escapeHtml(post.title)}</a>
                        </h3>
                        <p class="text-xs sm:text-sm text-[#666666] leading-relaxed line-clamp-2">${escapeHtml(post.description || '')}</p>
                      </div>
                      <div class="pt-2 border-t border-[#EAE8E1] flex items-center justify-between text-xs">
                        <span class="text-[#858585]">By ${escapeHtml(post.author || 'Ruban Rajasekaran')}</span>
                        <a href="/blog/${encodeURIComponent(post.slug)}/" onclick="window.Sensoory.handleLink(event, 'blog-detail', { blogSlug: '${escapeHtml(post.slug)}' })" class="font-semibold text-[#222222] hover:underline">Read story →</a>
                      </div>
                    </article>
                  `).join('')}
                </div>
              </section>
            `;
          })()}

          <!-- How Sensoory Works (Concise editorial overview) -->
          <section class="bg-white border border-[#EAE8E1] rounded-3xl p-6 sm:p-8 shadow-editorial space-y-5">
            <div class="max-w-2xl space-y-1.5">
              <h2 class="font-display font-bold text-2xl text-[#222222]">How Sensoory works</h2>
              <p class="text-sm text-[#666666] leading-relaxed">
                Sensoory is a calm journal for noticing real human moments, rating what they actually felt like out of five, and keeping a private record of your everyday moods.
              </p>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div class="p-4 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] space-y-1.5">
                <h3 class="font-display font-bold text-sm text-[#222222]">What Sensoory is</h3>
                <p class="text-xs sm:text-sm text-[#666666] leading-relaxed">
                  Movies have Letterboxd. Feelings have Sensoory. Instead of tracking only major milestones, you can remember quiet comforts, sensory details, and memorable travel moments in one place.
                </p>
              </div>
              <div class="p-4 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] space-y-1.5">
                <h3 class="font-display font-bold text-sm text-[#222222]">Rate experiences out of five</h3>
                <p class="text-xs sm:text-sm text-[#666666] leading-relaxed">
                  Score any moment in half-star steps from 0.5 to 5, mark it Tried or Want to Try, and add a short field note. Start with <a href="/lists/25-experiences-everyone-should-try/" onclick="window.Sensoory.handleLink(event, 'list-detail', { listId: 'list-editorial-25-try' })" class="font-semibold text-[#222222] underline hover:text-[#6A5308]">25 Experiences Everyone Should Try</a> or browse <a href="/experiences/" onclick="window.Sensoory.handleLink(event, 'experiences')" class="font-semibold text-[#222222] underline hover:text-[#6A5308]">all ${state.experiences.filter(isPublicExperience).length} experiences</a>.
                </p>
              </div>
              <div class="p-4 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] space-y-1.5">
                <h3 class="font-display font-bold text-sm text-[#222222]">Mood calendar and personal memories</h3>
                <p class="text-xs sm:text-sm text-[#666666] leading-relaxed">
                  Record how each day felt in your <a href="/calendar/" onclick="window.Sensoory.handleLink(event, 'calendar')" class="font-semibold text-[#222222] underline hover:text-[#6A5308]">Mood Calendar</a> with no streaks and no pressure. Your mood check-ins stay private while your memories help you see what brings you calm.
                </p>
              </div>
              <div class="p-4 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] space-y-1.5">
                <h3 class="font-display font-bold text-sm text-[#222222]">Discover by feeling, category or country</h3>
                <p class="text-xs sm:text-sm text-[#666666] leading-relaxed">
                  Explore themed <a href="/lists/" onclick="window.Sensoory.handleLink(event, 'lists')" class="font-semibold text-[#222222] underline hover:text-[#6A5308]">curated lists</a>, read calm essays in <a href="/blog/" onclick="window.Sensoory.handleLink(event, 'blog')" class="font-semibold text-[#222222] underline hover:text-[#6A5308]">Stories</a>, or browse everyday country guides like <a href="/countries/japan/" onclick="window.Sensoory.handleLink(event, 'country-detail', { countrySlug: 'japan' })" class="font-semibold text-[#222222] underline hover:text-[#6A5308]">Japan</a>, <a href="/countries/india/" onclick="window.Sensoory.handleLink(event, 'country-detail', { countrySlug: 'india' })" class="font-semibold text-[#222222] underline hover:text-[#6A5308]">India</a>, <a href="/countries/france/" onclick="window.Sensoory.handleLink(event, 'country-detail', { countrySlug: 'france' })" class="font-semibold text-[#222222] underline hover:text-[#6A5308]">France</a> and <a href="/countries/uk/" onclick="window.Sensoory.handleLink(event, 'country-detail', { countrySlug: 'uk' })" class="font-semibold text-[#222222] underline hover:text-[#6A5308]">the UK</a>.
                </p>
              </div>
            </div>
          </section>

          <!-- Recent Community Reviews (100% real) -->
          <section>
            <div class="flex items-end justify-between mb-5">
              <div>
                <h2 class="font-display font-bold text-2xl text-[#222222]">Recent community reviews</h2>
                <p class="text-sm text-[#858585] mt-0.5">Real field notes from members logging what life feels like</p>
              </div>
              <a href="/activity/" onclick="window.Sensoory.handleLink(event, 'activity')" class="text-sm font-semibold text-[#222222] hover:underline">Full activity feed →</a>
            </div>
            ${recentReviews.length === 0 ? `
              <div class="bg-white border border-[#EAE8E1] rounded-3xl p-8 text-center shadow-editorial">
                <p class="font-display font-bold text-lg text-[#222222]">Be among the first reviewers</p>
                <p class="text-sm text-[#858585] mt-1 max-w-md mx-auto">We never fabricate fake reviews. Pick any experience above and share what it genuinely felt like.</p>
                <button type="button" onclick="window.Sensoory.openReviewModal('exp-hand-in-rice')" class="mt-4 px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">
                  Review "Putting Your Hand in Rice"
                </button>
              </div>
            ` : `
              <div class="grid grid-cols-1 md:grid-cols-2 gap-5">
                ${recentReviews.map((rev) => {
                  const exp = state.experiences.find((e) => e.id === resolveCanonicalExpId(rev.experienceId));
                  const expHref = exp ? `/experience/${encodeURIComponent(exp.slug || slugify(exp.title) || exp.id)}/` : '';
                  const memberHref = `/members/${encodeURIComponent(rev.username || rev.userId)}/`;
                  const reviewHref = `/review/${encodeURIComponent(rev.id)}/`;
                  const liked = isSignedInMember() && (rev.likes || []).includes(state.user.uid);
                  const commentCount = state.comments.filter((c) => c.targetType === 'review' && c.targetId === rev.id).length;
                  return `
                    <article class="bg-white border border-[#EAE8E1] rounded-2xl p-5 shadow-editorial flex flex-col justify-between">
                      <div>
                        <div class="flex items-center justify-between gap-3 mb-3">
                          <a href="${memberHref}" onclick="window.Sensoory.handleLink(event, 'profile', { profileId: '${rev.userId}' })" class="flex items-center gap-2.5 text-left group">
                            ${renderUserAvatar(state.usersMap[rev.userId] || { id: rev.userId, username: rev.username, avatar: rev.userAvatar }, 'w-8 h-8', 'rounded-full', 'text-xs')}
                            <div>
                              <p class="text-xs font-bold text-[#222222] group-hover:underline">@${escapeHtml(rev.username)}</p>
                              <p class="text-[11px] text-[#858585]" title="${escapeHtml(formatExactDate(rev.createdAt))}">${formatRelativeTime(rev.createdAt)}</p>
                            </div>
                          </a>
                          <div class="flex items-center gap-1.5">
                            ${renderStarsDisplay(rev.rating, 13, 'hr-' + rev.id)}
                            <span class="text-xs font-bold text-[#222222]">${Number(rev.rating).toFixed(1)}</span>
                          </div>
                        </div>
                        ${exp ? `<a href="${expHref}" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${exp.id}' })" class="text-xs font-bold text-[#6A5308] bg-[#FDF7DF] px-2.5 py-1 rounded-lg hover:bg-[#F6D978] transition mb-2 inline-block">${escapeHtml(exp.title)}</a>` : ''}
                        ${rev.title ? `<h4 class="font-display font-bold text-base text-[#222222] mb-1">${escapeHtml(rev.title)}</h4>` : ''}
                        <p class="text-sm text-[#444444] leading-relaxed line-clamp-3">${escapeHtml(rev.content)}</p>
                      </div>
                      <div class="flex items-center justify-between pt-3 mt-4 border-t border-[#EAE8E1] text-xs text-[#858585]">
                        <div class="flex items-center gap-4">
                          <button type="button" onclick="window.Sensoory.toggleReviewLike('${rev.id}')" class="inline-flex items-center gap-1.5 font-medium ${liked ? 'text-[#222222] font-bold' : 'hover:text-[#222222]'}">
                            <i data-lucide="thumbs-up" class="w-3.5 h-3.5 ${liked ? 'fill-[#F6D978]' : ''}"></i>
                            <span>${(rev.likes || []).length} helpful</span>
                          </button>
                          <a href="${reviewHref}" onclick="window.Sensoory.handleLink(event, 'review-detail', { reviewId: '${rev.id}' })" class="inline-flex items-center gap-1.5 hover:text-[#222222]">
                            <i data-lucide="message-square" class="w-3.5 h-3.5"></i>
                            <span>${commentCount}</span>
                          </a>
                        </div>
                        <a href="${reviewHref}" onclick="window.Sensoory.handleLink(event, 'review-detail', { reviewId: '${rev.id}' })" class="font-semibold text-[#222222] hover:underline">Read review →</a>
                      </div>
                    </article>
                  `;
                }).join('')}
              </div>
            `}
          </section>
        </div>
      `;
    }

    // P0.3, P0.6, P2.1, P2.2, Experiences Archive View (No "Central Database", full mood/cost/setting/social filters)
    function renderDiscoverOrExperiencesView() {
      let list = state.experiences.filter(isPublicExperience);
      const activeQuery = state.archiveSearch.trim();

      if (activeQuery) {
        list = searchExperiences(activeQuery, list);
      }
      if (state.discoverCategory !== 'All') {
        list = list.filter((e) => (e.categories || []).includes(state.discoverCategory));
      }
      if (state.discoverMood !== 'all') {
        list = list.filter((e) => getExperienceMeta(e).moodSituations.includes(state.discoverMood));
      }
      if (state.discoverCost !== 'all') {
        list = list.filter((e) => getExperienceMeta(e).cost === state.discoverCost);
      }
      if (state.discoverSetting !== 'all') {
        list = list.filter((e) => getExperienceMeta(e).setting === state.discoverSetting);
      }
      if (state.discoverSocial !== 'all') {
        list = list.filter((e) => getExperienceMeta(e).social === state.discoverSocial);
      }
      if (state.discoverTag) {
        const tg = state.discoverTag.toLowerCase();
        list = list.filter((e) => getExperienceMeta(e).tags.includes(tg));
      }
      if (state.discoverHideTried) {
        list = list.filter((e) => !getUserExpRecord(e.id).tried);
      }
      if (state.discoverOnlyWant) {
        list = list.filter((e) => getUserExpRecord(e.id).wantToTry);
      }
      if (state.discoverMinRating > 0) {
        list = list.filter((e) => {
          const st = getExperienceStats(e);
          return st.totalRatings > 0 && st.average >= state.discoverMinRating;
        });
      }

      if (!activeQuery) {
        list = [...list].sort((a, b) => {
          const sa = getExperienceStats(a);
          const sb = getExperienceStats(b);
          if (state.discoverSort === 'highest') return sb.average - sa.average || sb.totalRatings - sa.totalRatings || a.title.localeCompare(b.title);
          if (state.discoverSort === 'lowest_score') {
            if (sa.totalRatings === 0 && sb.totalRatings === 0) return a.title.localeCompare(b.title);
            if (sa.totalRatings === 0) return 1;
            if (sb.totalRatings === 0) return -1;
            return sa.average - sb.average || sb.totalRatings - sa.totalRatings;
          }
          if (state.discoverSort === 'fewest_ratings') return sa.totalRatings - sb.totalRatings || a.title.localeCompare(b.title);
          if (state.discoverSort === 'reviewed') return sb.writtenReviewsCount - sa.writtenReviewsCount || sb.totalRatings - sa.totalRatings || a.title.localeCompare(b.title);
          if (state.discoverSort === 'recent') return (b.createdAt || 0) - (a.createdAt || 0);
          if (state.discoverSort === 'discussed') {
            const ca = state.comments.filter((c) => state.reviews.some((r) => r.id === c.targetId && resolveCanonicalExpId(r.experienceId) === a.id)).length;
            const cb = state.comments.filter((c) => state.reviews.some((r) => r.id === c.targetId && resolveCanonicalExpId(r.experienceId) === b.id)).length;
            return cb - ca || sb.writtenReviewsCount - sa.writtenReviewsCount;
          }
          // Default trending: deterministic 7-day real activity -> ratings -> editorial -> title
          return sb.recentActivity - sa.recentActivity || sb.totalRatings - sa.totalRatings || (b.isEditorial ? 1 : 0) - (a.isEditorial ? 1 : 0) || a.id.localeCompare(b.id);
        });
      }

      const hasFilters = Boolean(
        activeQuery || state.discoverCategory !== 'All' || state.discoverMood !== 'all' ||
        state.discoverCost !== 'all' || state.discoverSetting !== 'all' || state.discoverSocial !== 'all' ||
        state.discoverTag || state.discoverHideTried || state.discoverOnlyWant || state.discoverMinRating > 0
      );

      const closestMatches = list.length === 0 && activeQuery ? findClosestFuzzyMatches(activeQuery, 4) : [];
      const fallbackPopular = list.length === 0 ? state.experiences.filter((e) => e.isEditorial && isPublicExperience(e)).slice(0, 3) : [];

      return `
        <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-6 animate-view">
          <div class="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <h1 class="font-display font-extrabold text-3xl text-[#222222]">All Life Experiences</h1>
              <p class="text-sm text-[#666666] mt-1 max-w-2xl">
                Showing ${pluralize(list.length, 'canonical experience')}. Filter by feeling, category, cost, or setting, or browse everyday moments, <a href="/lists/" onclick="window.Sensoory.handleLink(event, 'lists')" class="font-semibold text-[#222222] underline hover:text-[#6A5308]">curated lists</a>, <a href="/discover/" onclick="window.Sensoory.handleLink(event, 'discover')" class="font-semibold text-[#222222] underline hover:text-[#6A5308]">country guides</a>, and <a href="/blog/" onclick="window.Sensoory.handleLink(event, 'blog')" class="font-semibold text-[#222222] underline hover:text-[#6A5308]">Stories</a>.
              </p>
            </div>
            <div class="flex items-center gap-2.5">
              <button type="button" onclick="window.Sensoory.triggerSurpriseMe(true)" class="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]">
                <i data-lucide="shuffle" class="w-4 h-4"></i>
                <span>Surprise Me</span>
              </button>
              <button type="button" onclick="window.Sensoory.openAddExperienceModal('${escapeJsAttr(activeQuery)}')" class="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">
                <i data-lucide="plus" class="w-4 h-4"></i>
                <span>Suggest Experience</span>
              </button>
            </div>
          </div>

          <!-- Filter & Explicit Archive Search Panel -->
          <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4 sm:p-5 space-y-4 shadow-editorial">
            <div class="flex flex-col sm:flex-row gap-3">
              <div class="relative flex-1">
                <i data-lucide="search" class="w-4 h-4 text-[#858585] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"></i>
                <input
                  id="archive-search-input"
                  type="text"
                  value="${escapeHtml(state.archiveSearch)}"
                  oninput="window.Sensoory.setArchiveSearch(this.value)"
                  placeholder="Filter experiences naturally (e.g. hand in uncooked rice, calm rain, free solo)..."
                  class="w-full pl-10 pr-9 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-xs sm:text-sm focus:outline-none"
                />
                ${state.archiveSearch ? `
                  <button type="button" onclick="window.Sensoory.setArchiveSearch('')" class="absolute right-3 top-1/2 -translate-y-1/2 text-[#858585] hover:text-[#222222]" aria-label="Clear archive search">
                    <i data-lucide="x" class="w-4 h-4"></i>
                  </button>
                ` : ''}
              </div>

              <div class="flex items-center gap-2 shrink-0">
                <label for="archive-sort" class="text-xs font-semibold text-[#858585] whitespace-nowrap">Sort by:</label>
                <select id="archive-sort" onchange="window.Sensoory.setDiscoverFilter('sort', this.value)" class="px-3 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-semibold text-[#222222] focus:outline-none">
                  <option value="trending" ${state.discoverSort === 'trending' ? 'selected' : ''}>Trending</option>
                  <option value="highest" ${state.discoverSort === 'highest' ? 'selected' : ''}>Highest Rated</option>
                  <option value="lowest_score" ${state.discoverSort === 'lowest_score' ? 'selected' : ''}>Lowest Rated (Score)</option>
                  <option value="fewest_ratings" ${state.discoverSort === 'fewest_ratings' ? 'selected' : ''}>Fewest Ratings</option>
                  <option value="reviewed" ${state.discoverSort === 'reviewed' ? 'selected' : ''}>Most Reviewed</option>
                  <option value="recent" ${state.discoverSort === 'recent' ? 'selected' : ''}>Recently Added</option>
                  <option value="discussed" ${state.discoverSort === 'discussed' ? 'selected' : ''}>Most Discussed</option>
                </select>
              </div>
            </div>

            <!-- Category Chips (Scrollable, full labels readable, P0.6) -->
            <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar chip-scroll-row pb-1">
              <button type="button" onclick="window.Sensoory.setDiscoverFilter('category', 'All')" class="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-semibold transition ${
                state.discoverCategory === 'All' ? 'bg-[#F6D978] text-[#222222]' : 'bg-[#FAF9F5] text-[#858585] hover:text-[#222222]'
              }">All Categories</button>
              ${CATEGORIES.map((cat) => `
                <button type="button" onclick="window.Sensoory.setDiscoverFilter('category', '${escapeJsAttr(cat)}')" class="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-semibold transition ${
                  state.discoverCategory === cat ? 'bg-[#F6D978] text-[#222222]' : 'bg-[#FAF9F5] text-[#858585] hover:text-[#222222]'
                }">${escapeHtml(cat)}</button>
              `).join('')}
            </div>

            <!-- Structured Metadata Filters (P2.1 & P2.2) -->
            <div class="flex flex-wrap items-center gap-2 pt-3 border-t border-[#EAE8E1]">
              <select onchange="window.Sensoory.setDiscoverFilter('mood', this.value)" aria-label="Filter by mood" class="px-2.5 py-1.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-semibold text-[#222222]">
                ${MOOD_FILTERS.map((m) => `<option value="${m.id}" ${state.discoverMood === m.id ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
              </select>
              <select onchange="window.Sensoory.setDiscoverFilter('cost', this.value)" aria-label="Filter by cost" class="px-2.5 py-1.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-semibold text-[#222222]">
                <option value="all" ${state.discoverCost === 'all' ? 'selected' : ''}>Any cost</option>
                <option value="Free" ${state.discoverCost === 'Free' ? 'selected' : ''}>Free</option>
                <option value="Low-cost" ${state.discoverCost === 'Low-cost' ? 'selected' : ''}>Low-cost</option>
                <option value="Paid" ${state.discoverCost === 'Paid' ? 'selected' : ''}>Paid</option>
              </select>
              <select onchange="window.Sensoory.setDiscoverFilter('setting', this.value)" aria-label="Filter by setting" class="px-2.5 py-1.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-semibold text-[#222222]">
                <option value="all" ${state.discoverSetting === 'all' ? 'selected' : ''}>Any setting</option>
                <option value="Home" ${state.discoverSetting === 'Home' ? 'selected' : ''}>At Home</option>
                <option value="Outdoors" ${state.discoverSetting === 'Outdoors' ? 'selected' : ''}>Outdoors</option>
                <option value="Travel" ${state.discoverSetting === 'Travel' ? 'selected' : ''}>Travel</option>
              </select>
              <select onchange="window.Sensoory.setDiscoverFilter('social', this.value)" aria-label="Filter by social setting" class="px-2.5 py-1.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-semibold text-[#222222]">
                <option value="all" ${state.discoverSocial === 'all' ? 'selected' : ''}>Solo or group</option>
                <option value="Solo" ${state.discoverSocial === 'Solo' ? 'selected' : ''}>Solo</option>
                <option value="With others" ${state.discoverSocial === 'With others' ? 'selected' : ''}>With others</option>
              </select>

              <button type="button" onclick="window.Sensoory.setDiscoverFilter('hideTried', !${state.discoverHideTried})" class="px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${state.discoverHideTried ? 'bg-[#222222] text-white border-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#555555]'}">Hide Tried</button>
              <button type="button" onclick="window.Sensoory.setDiscoverFilter('onlyWant', !${state.discoverOnlyWant})" class="px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${state.discoverOnlyWant ? 'bg-[#FDF7DF] text-[#6A5308] border-[#F6D978]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#555555]'}">Only Want to Try</button>

              ${state.discoverTag ? `
                <button type="button" onclick="window.Sensoory.setDiscoverFilter('tag', '')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#FDF7DF] border border-[#F6D978] text-xs font-bold text-[#6A5308]">
                  #${escapeHtml(state.discoverTag)} ×
                </button>
              ` : ''}

              ${hasFilters ? `
                <button type="button" onclick="window.Sensoory.resetDiscoverFilters()" class="ml-auto text-xs font-semibold text-[#858585] hover:text-[#222222] underline">
                  Clear all filters
                </button>
              ` : ''}
            </div>
          </div>

          ${list.length === 0 ? `
            <div class="bg-white border border-[#EAE8E1] rounded-3xl p-8 text-center space-y-5 shadow-editorial">
              <div>
                <p class="font-display font-bold text-xl text-[#222222]">
                  ${activeQuery ? `No exact match for "${escapeHtml(activeQuery)}"` : 'No experiences match those filters'}
                </p>
                <p class="text-sm text-[#858585] mt-1">
                  ${closestMatches.length > 0 ? 'Did you mean one of these?' : 'Try clearing a filter or suggest this experience for the archive.'}
                </p>
              </div>
              <div class="flex flex-wrap items-center justify-center gap-2.5">
                ${hasFilters ? `<button type="button" onclick="window.Sensoory.resetDiscoverFilters()" class="px-4 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-bold text-[#222222]">Reset Filters</button>` : ''}
                <button type="button" onclick="window.Sensoory.openAddExperienceModal('${escapeJsAttr(activeQuery)}')" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">
                  + Suggest "${escapeHtml(activeQuery || 'New Experience')}"
                </button>
              </div>
              ${(closestMatches.length > 0 || fallbackPopular.length > 0) ? `
                <div class="pt-5 border-t border-[#EAE8E1] text-left">
                  <p class="text-xs font-bold uppercase tracking-wider text-[#858585] mb-3">${closestMatches.length > 0 ? 'Closest matches' : 'Popular starting experiences'}</p>
                  <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    ${(closestMatches.length > 0 ? closestMatches.slice(0, 3) : fallbackPopular).map((e) => renderExperienceCard(e, true)).join('')}
                  </div>
                </div>
              ` : ''}
            </div>
          ` : `
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              ${list.slice(0, state.discoverVisibleCount).map((exp) => renderExperienceCard(exp)).join('')}
            </div>
            ${list.length > state.discoverVisibleCount ? `
              <div class="flex flex-col items-center justify-center pt-4 gap-2">
                <p class="text-xs text-[#858585]">Showing ${state.discoverVisibleCount} of ${list.length} experiences</p>
                <button type="button" onclick="window.Sensoory.loadMoreExperiences()" class="px-6 py-3 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] font-display font-bold text-sm text-[#222222] shadow-sm transition">
                  Load More Experiences (${list.length - state.discoverVisibleCount} remaining)
                </button>
              </div>
            ` : ''}
          `}

          <!-- Explore Priority Lists, Country Guides & Stories -->
          ${(() => {
            const hubListIds = ['list-editorial-25-try', 'list-editorial-small-pleasures', 'list-editorial-instant-calm', 'list-curated-06', 'list-curated-13'];
            const hubLists = hubListIds.map((id) => state.lists.find((l) => l.id === id && isValidPublicList(l))).filter(Boolean);
            const hubCountries = COUNTRY_PAGES.slice(0, 6);
            const hubStorySlugs = [
              'why-does-a-cold-pillow-feel-so-good',
              'why-do-childhood-smells-bring-back-memories-so-strongly',
              'quiet-things-to-do-when-you-feel-lonely-at-home',
              'things-to-feel-in-japan-not-just-things-to-do'
            ];
            const hubStories = hubStorySlugs
              .map((sl) => (state.blogPosts || SEED_BLOG_POSTS).find((p) => p.slug === sl && p.status === 'published'))
              .filter(Boolean);
            return `
              <section class="bg-white border border-[#EAE8E1] rounded-3xl p-6 sm:p-8 shadow-editorial space-y-6">
                <div class="max-w-2xl space-y-1.5">
                  <h2 class="font-display font-bold text-xl sm:text-2xl text-[#222222]">Browse by feeling, collection or country</h2>
                  <p class="text-sm text-[#666666] leading-relaxed">
                    Use the filters above to narrow the catalogue by mood, budget, solo or social setting, and everyday routines, or jump straight into a curated list, country guide, or essay below.
                  </p>
                </div>
                <div class="grid grid-cols-1 md:grid-cols-3 gap-5">
                  <div class="space-y-2.5">
                    <div class="flex items-center justify-between">
                      <h3 class="font-display font-bold text-sm text-[#222222]">Priority lists</h3>
                      <a href="/lists/" onclick="window.Sensoory.handleLink(event, 'lists')" class="text-xs font-semibold text-[#6A5308] hover:underline">All lists →</a>
                    </div>
                    <ul class="space-y-1.5 text-xs sm:text-sm">
                      ${hubLists.map((lst) => {
                        const slug = lst.slug || slugify(lst.title) || lst.id;
                        return `<li><a href="/lists/${encodeURIComponent(slug)}/" onclick="window.Sensoory.handleLink(event, 'list-detail', { listId: '${lst.id}' })" class="text-[#444444] hover:text-[#222222] hover:underline">${escapeHtml(lst.title)}</a></li>`;
                      }).join('')}
                    </ul>
                  </div>
                  <div class="space-y-2.5">
                    <div class="flex items-center justify-between">
                      <h3 class="font-display font-bold text-sm text-[#222222]">Country guides</h3>
                      <a href="/discover/" onclick="window.Sensoory.handleLink(event, 'discover')" class="text-xs font-semibold text-[#6A5308] hover:underline">All ${COUNTRY_PAGES.length} countries →</a>
                    </div>
                    <div class="flex flex-wrap gap-2">
                      ${hubCountries.map((cp) => `
                        <a href="/countries/${encodeURIComponent(cp.slug)}/" onclick="window.Sensoory.handleLink(event, 'country-detail', { countrySlug: '${escapeHtml(cp.slug)}' })" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222] transition">
                          <span>${cp.flag}</span><span>${escapeHtml(cp.name)}</span>
                        </a>
                      `).join('')}
                    </div>
                  </div>
                  <div class="space-y-2.5">
                    <div class="flex items-center justify-between">
                      <h3 class="font-display font-bold text-sm text-[#222222]">Stories to read</h3>
                      <a href="/blog/" onclick="window.Sensoory.handleLink(event, 'blog')" class="text-xs font-semibold text-[#6A5308] hover:underline">All stories →</a>
                    </div>
                    <ul class="space-y-1.5 text-xs sm:text-sm">
                      ${hubStories.map((post) => `
                        <li><a href="/blog/${encodeURIComponent(post.slug)}/" onclick="window.Sensoory.handleLink(event, 'blog-detail', { blogSlug: '${escapeHtml(post.slug)}' })" class="text-[#444444] hover:text-[#222222] hover:underline">${escapeHtml(post.title)}</a></li>
                      `).join('')}
                    </ul>
                  </div>
                </div>
              </section>
            `;
          })()}
        </div>
      `;
    }

    // P1.5, P2.2, P2.3, Social Experience Detail View
    function renderExperienceDetailView() {
      const canonicalId = resolveCanonicalExpId(state.selectedExperienceId);
      const exp = state.experiences.find((e) => e.id === canonicalId);
      const isAdmin = isAdminUser();

      if (!exp) {
        return `
          <div class="max-w-lg mx-auto px-4 pt-14 text-center animate-view">
            <div class="bg-white border border-[#EAE8E1] rounded-3xl p-8 shadow-editorial space-y-3">
              <div class="w-12 h-12 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] flex items-center justify-center mx-auto text-[#858585]">
                <i data-lucide="compass" class="w-5 h-5"></i>
              </div>
              <h1 class="font-display font-bold text-xl text-[#222222]">Experience not found</h1>
              <p class="text-xs text-[#858585]">This experience may have been removed or merged into another page.</p>
              <button type="button" onclick="window.Sensoory.navigate('experiences')" class="mt-2 px-5 py-2.5 rounded-xl bg-[#F6D978] text-[#222222] font-display font-bold text-xs">Browse All Experiences</button>
            </div>
          </div>
        `;
      }

      const isRemoved = exp.status === 'removed' || exp.status === 'deleted';
      if (isRemoved && !isAdmin) {
        return `
          <div class="max-w-lg mx-auto px-4 pt-14 text-center animate-view">
            <div class="bg-white border border-[#EAE8E1] rounded-3xl p-8 shadow-editorial space-y-3">
              <div class="w-12 h-12 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] flex items-center justify-center mx-auto text-[#858585]">
                <i data-lucide="eye-off" class="w-5 h-5"></i>
              </div>
              <h1 class="font-display font-bold text-xl text-[#222222]">Experience Removed</h1>
              <p class="text-xs text-[#858585]">This experience has been removed from the public Sensoory archive by an administrator.</p>
              <button type="button" onclick="window.Sensoory.navigate('experiences')" class="mt-2 px-5 py-2.5 rounded-xl bg-[#F6D978] text-[#222222] font-display font-bold text-xs">Browse Experiences</button>
            </div>
          </div>
        `;
      }

      const localExpImg = getLocalExperienceImageUrl(exp.id);
      const expOpenReports = isAdmin ? state.reports.filter((r) => r.status === 'open' && r.targetType === 'experience' && (r.targetId === exp.id || resolveCanonicalExpId(r.targetId) === exp.id)) : [];
      const stats = getExperienceStats(exp);
      const rec = getUserExpRecord(exp.id);
      const meta = getExperienceMeta(exp);
      const maxBucket = Math.max(1, ...stats.distribution);

      let reviews = state.reviews.filter(
        (r) =>
          resolveCanonicalExpId(r.experienceId) === exp.id &&
          (r.content || '').trim() &&
          (r.visibility !== 'private' || (isSignedInMember() && r.userId === state.user.uid))
      );
      if (state.reviewSort === 'popular') {
        reviews.sort((a, b) => (b.likes?.length || 0) - (a.likes?.length || 0) || (b.createdAt || 0) - (a.createdAt || 0));
      } else {
        reviews.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      }

      // Friends you follow who tried/rated this (P1.5)
      const followingIds = isSignedInMember() ? (state.userProfile?.following || []) : [];
      const friendsActivity = followingIds
        .map((fid) => {
          const u = state.usersMap[fid];
          if (!u) return null;
          const fRec = getUserExpRecord(exp.id, fid);
          if (!fRec.tried && !fRec.rating && !fRec.wantToTry) return null;
          return { user: u, rec: fRec };
        })
        .filter(Boolean);

      // Similar experiences (editorial curated matches first, then category + mood overlap)
      const editorialRelated = (exp.editorial?.relatedExperienceIds || [])
        .map((id) => state.experiences.find((e) => e.id === id && e.id !== exp.id && isPublicExperience(e)))
        .filter(Boolean);
      const editorialRelatedSet = new Set(editorialRelated.map((e) => e.id));
      const fallbackSimilar = state.experiences
        .filter((e) => e.id !== exp.id && !editorialRelatedSet.has(e.id) && isPublicExperience(e))
        .map((e) => {
          const eMeta = getExperienceMeta(e);
          const catScore = (e.categories || []).filter((c) => (exp.categories || []).includes(c)).length * 3;
          const moodScore = eMeta.moods.filter((m) => meta.moods.includes(m)).length * 2;
          const senseScore = eMeta.senses.filter((s) => meta.senses.includes(s)).length;
          return { e, score: catScore + moodScore + senseScore };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || a.e.id.localeCompare(b.e.id))
        .map((x) => x.e);
      const similar = [...editorialRelated, ...fallbackSimilar].slice(0, editorialRelated.length > 0 ? Math.min(6, editorialRelated.length) : 3);

      const listSeen = new Set();
      const inLists = [];
      for (const l of state.lists) {
        if (isValidPublicList(l) && (l.experienceIds || []).map(resolveCanonicalExpId).includes(exp.id)) {
          listSeen.add(l.id);
          inLists.push(l);
        }
      }
      for (const relListId of (exp.editorial?.relatedListIds || [])) {
        if (listSeen.has(relListId)) continue;
        const found = state.lists.find((l) => l.id === relListId && isValidPublicList(l));
        if (found) {
          listSeen.add(found.id);
          inLists.push(found);
        }
      }
      const visibleLists = inLists.slice(0, 5);

      const relatedStories = (state.blogPosts || SEED_BLOG_POSTS)
        .filter((p) => p && p.slug && p.status === 'published' && Array.isArray(p.relatedExperiences) && p.relatedExperiences.includes(exp.id));

      const halfSteps = [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0];
      const signedIn = isSignedInMember();

      return `
        <div class="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-10 space-y-10 animate-view">
          <div class="flex items-center justify-between gap-2 text-xs text-[#858585]">
            <a href="/experiences/" onclick="window.Sensoory.handleLink(event, 'experiences')" class="inline-flex items-center gap-1 hover:text-[#222222] font-medium">
              <i data-lucide="arrow-left" class="w-3.5 h-3.5"></i>
              <span>Back to Experiences</span>
            </a>
            <span class="font-mono text-[11px] bg-white border border-[#EAE8E1] px-2.5 py-0.5 rounded-md truncate max-w-[220px] sm:max-w-none">#e/${escapeHtml(exp.slug || exp.id)}</span>
          </div>

          ${isAdmin ? `
            <!-- Admin-Only Controls Bar (hidden from all public profiles) -->
            <div class="rounded-2xl border ${isRemoved ? 'bg-red-50 border-red-200' : 'bg-[#FDF7DF] border-[#F6D978]'} p-3.5 sm:px-4 flex flex-wrap items-center justify-between gap-2.5 shadow-sm">
              <div class="flex flex-wrap items-center gap-2 text-xs">
                <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#222222] text-[#F6D978] font-bold uppercase tracking-wider text-[10px]">
                  <i data-lucide="shield" class="w-3 h-3"></i> Admin Controls
                </span>
                ${isRemoved ? `<span class="font-bold text-red-700">HIDDEN FROM PUBLIC${exp.removedReason ? `, ${escapeHtml(exp.removedReason)}` : ''}</span>` : ''}
                ${exp.status === 'pending' ? `<span class="font-bold text-amber-700">PENDING APPROVAL</span>` : ''}
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                ${exp.status === 'pending' ? `
                  <button type="button" onclick="window.Sensoory.approveExperience('${exp.id}')" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition">Approve</button>
                ` : ''}
                <button type="button" onclick="window.Sensoory.openAdminEditExperienceModal('${exp.id}')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-bold text-[#222222] transition">
                  <i data-lucide="edit-3" class="w-3.5 h-3.5"></i> Edit
                </button>
                <button type="button" onclick="window.Sensoory.toggleEditorial('${exp.id}')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222] transition">
                  <i data-lucide="star" class="w-3.5 h-3.5 ${exp.isEditorial ? 'fill-[#F6D978]' : ''}"></i> ${exp.isEditorial ? "Unfeature" : "Feature"}
                </button>
                <button type="button" onclick="window.Sensoory.openMergeModal('${exp.id}')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222] transition">
                  <i data-lucide="git-merge" class="w-3.5 h-3.5"></i> Merge
                </button>
                ${expOpenReports.length > 0 ? `
                  <button type="button" onclick="window.Sensoory.openTargetReportsModal('experience', '${exp.id}')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold transition">
                    <i data-lucide="flag" class="w-3.5 h-3.5"></i> Reports (${expOpenReports.length})
                  </button>
                ` : ''}
                ${isRemoved ? `
                  <button type="button" onclick="window.Sensoory.restoreExperience('${exp.id}')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition">
                    <i data-lucide="rotate-ccw" class="w-3.5 h-3.5"></i> Restore
                  </button>
                ` : `
                  <button type="button" onclick="window.Sensoory.openRemoveExperienceModal('${exp.id}')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition">
                    <i data-lucide="trash-2" class="w-3.5 h-3.5"></i> Remove
                  </button>
                `}
              </div>
            </div>
          ` : ''}

          <!-- Hero Card -->
          <div class="bg-white border border-[#EAE8E1] rounded-3xl overflow-hidden shadow-editorial">
            <div class="grid grid-cols-1 lg:grid-cols-12">
              <div class="lg:col-span-5 border-b lg:border-b-0 lg:border-r border-[#EAE8E1] relative">
                ${renderExperienceCover(exp, 'h-64 sm:h-80 lg:h-full')}
                <div class="absolute bottom-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2">
                  ${localExpImg ? `<span class="px-2.5 py-1 rounded-full bg-[#222222]/80 backdrop-blur-sm text-[#FAF9F5] text-[10px] font-semibold">My device photo</span>` : `<span></span>`}
                  <div class="flex items-center gap-1.5">
                    <button type="button" onclick="window.Sensoory.triggerDeviceImageUpload('experience', '${exp.id}', '${escapeJsAttr(exp.title)}')" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/95 hover:bg-[#F6D978] border border-[#EAE8E1] text-[#222222] text-[11px] font-bold shadow-sm transition" title="Upload a custom photo stored only on this device">
                      <i data-lucide="image-plus" class="w-3.5 h-3.5"></i>
                      <span>${localExpImg ? 'Change Photo' : 'My Photo'}</span>
                    </button>
                    ${localExpImg ? `
                      <button type="button" onclick="window.Sensoory.removeDeviceImage('experience', '${exp.id}')" class="p-1.5 rounded-full bg-[#222222]/85 hover:bg-red-600 text-white shadow-sm transition" title="Remove my device photo" aria-label="Remove custom device photo">
                        <i data-lucide="x" class="w-3.5 h-3.5"></i>
                      </button>
                    ` : ''}
                  </div>
                </div>
              </div>

              <div class="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-between">
                <div>
                  <div class="flex flex-wrap items-center gap-2 mb-3">
                    ${(exp.categories || []).map((cat) => `
                      <button type="button" onclick="window.Sensoory.navigate('experiences', { category: '${escapeJsAttr(cat)}' })" class="px-3 py-1 rounded-full text-xs font-semibold bg-[#FDF7DF] hover:bg-[#F6D978] text-[#6A5308] border border-[#F6D978] transition">
                        ${escapeHtml(cat)}
                      </button>
                    `).join('')}
                  </div>

                  <h1 class="font-display font-extrabold text-2xl sm:text-4xl text-[#222222] tracking-tight leading-tight">
                    ${escapeHtml(exp.title)}
                  </h1>

                  <p class="text-sm sm:text-base text-[#555555] mt-3 leading-relaxed">${escapeHtml(exp.description)}</p>

                  <!-- Structured Experience Metadata & Clickable Tags (P2.2) -->
                  <div class="flex flex-wrap items-center gap-1.5 mt-4 text-[11px]">
                    <span class="px-2.5 py-1 rounded-lg bg-[#FAF9F5] border border-[#EAE8E1] text-[#555555]"><strong>Setting:</strong> ${escapeHtml(meta.setting)}</span>
                    <span class="px-2.5 py-1 rounded-lg bg-[#FAF9F5] border border-[#EAE8E1] text-[#555555]"><strong>Duration:</strong> ${escapeHtml(meta.duration)}</span>
                    <span class="px-2.5 py-1 rounded-lg bg-[#FAF9F5] border border-[#EAE8E1] text-[#555555]"><strong>Cost:</strong> ${escapeHtml(meta.cost)}</span>
                    <span class="px-2.5 py-1 rounded-lg bg-[#FAF9F5] border border-[#EAE8E1] text-[#555555]"><strong>Social:</strong> ${escapeHtml(meta.social)}</span>
                    <span class="px-2.5 py-1 rounded-lg bg-[#FAF9F5] border border-[#EAE8E1] text-[#555555]"><strong>When:</strong> ${escapeHtml(meta.season)}</span>
                  </div>
                  <div class="flex flex-wrap items-center gap-1.5 mt-2">
                    ${meta.tags.map((tg) => `
                      <button type="button" onclick="window.Sensoory.navigate('experiences', { tag: '${escapeJsAttr(tg)}' })" class="px-2.5 py-0.5 rounded-full bg-white border border-[#EAE8E1] hover:border-[#222222] text-[11px] font-medium text-[#555555] hover:text-[#222222] transition">#${escapeHtml(tg)}</button>
                    `).join('')}
                  </div>

                  <!-- Reconciled Community Rating + Exact Distribution Bars (P0.1) -->
                  <div class="mt-6 pt-6 border-t border-[#EAE8E1] grid grid-cols-1 sm:grid-cols-12 gap-6 items-center">
                    <div class="sm:col-span-5">
                      <span class="text-[11px] font-bold uppercase tracking-wider text-[#858585]">Community Rating</span>
                      ${stats.totalRatings > 0 ? `
                        <div class="flex items-baseline gap-2 mt-1">
                          <span class="font-display font-extrabold text-4xl text-[#222222]">${stats.average.toFixed(1)}</span>
                          <span class="text-sm text-[#858585]">/ 5.0</span>
                        </div>
                        <div class="mt-1.5">${renderStarsDisplay(stats.average, 17, 'det-' + exp.id)}</div>
                      ` : `
                        <p class="font-display font-bold text-xl text-[#222222] mt-1">Unrated yet</p>
                        <p class="text-xs text-[#858585] mt-1">Rate below to set the first score.</p>
                      `}
                      <p class="text-xs text-[#858585] mt-2">
                        <strong class="text-[#222222]">${pluralize(stats.totalRatings, 'rating')}</strong> · <strong class="text-[#222222]">${pluralize(stats.writtenReviewsCount, 'written review')}</strong>
                      </p>
                    </div>

                    <div class="sm:col-span-7">
                      <div class="flex items-center justify-between text-[11px] text-[#858585] mb-1.5">
                        <span>Rating Distribution (0.5★, 5.0★)</span>
                        <span>${pluralize(stats.totalRatings, 'rating')}</span>
                      </div>
                      <div class="h-20 flex items-end gap-1.5 bg-[#FAF9F5] p-2.5 rounded-xl border border-[#EAE8E1]">
                        ${stats.distribution.map((count, idx) => {
                          const score = ((idx + 1) * 0.5).toFixed(1);
                          const pct = count === 0 ? 4 : Math.max(12, Math.round((count / maxBucket) * 100));
                          return `
                            <div class="flex-1 flex flex-col items-center justify-end h-full group relative" title="${score} ★ : ${pluralize(count, 'rating')}">
                              <div class="w-full rounded-t-sm ${count > 0 ? 'bg-[#F6D978] group-hover:bg-[#E6C04D]' : 'bg-[#EAE8E1]'} transition-all" style="height: ${pct}%"></div>
                            </div>
                          `;
                        }).join('')}
                      </div>
                      <div class="flex justify-between text-[10px] text-[#858585] mt-1 px-1">
                        <span>0.5★</span><span>2.5★</span><span>5.0★</span>
                      </div>
                    </div>
                  </div>

                  <!-- Real Social Counts Strip (P1.5) -->
                  <div class="grid grid-cols-4 gap-2 mt-4">
                    <div class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-xl p-2.5 text-center">
                      <p class="font-display font-extrabold text-base text-[#222222]">${stats.triedCount}</p>
                      <p class="text-[10px] font-semibold text-[#858585] uppercase">Tried</p>
                    </div>
                    <div class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-xl p-2.5 text-center">
                      <p class="font-display font-extrabold text-base text-[#222222]">${stats.wantCount}</p>
                      <p class="text-[10px] font-semibold text-[#858585] uppercase">Want to Try</p>
                    </div>
                    <div class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-xl p-2.5 text-center">
                      <p class="font-display font-extrabold text-base text-[#222222]">${stats.favouriteCount}</p>
                      <p class="text-[10px] font-semibold text-[#858585] uppercase">Favourites</p>
                    </div>
                    <div class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-xl p-2.5 text-center">
                      <p class="font-display font-extrabold text-base text-[#222222]">${stats.listsCount}</p>
                      <p class="text-[10px] font-semibold text-[#858585] uppercase">Lists</p>
                    </div>
                  </div>

                  <!-- Secondary Sensation Scales Averages when data exists (P2.3) -->
                  ${stats.scales.count > 0 ? `
                    <div class="mt-4 p-3.5 rounded-2xl bg-[#FDF7DF]/70 border border-[#F6D978] flex flex-wrap items-center gap-4 text-xs">
                      <span class="font-bold text-[#6A5308] uppercase text-[10px] tracking-wider">Sensation Profile</span>
                      ${stats.scales.pleasure !== null ? `<span>Pleasure: <strong class="text-[#222222]">${stats.scales.pleasure.toFixed(1)}/5</strong></span>` : ''}
                      ${stats.scales.intensity !== null ? `<span>Intensity: <strong class="text-[#222222]">${stats.scales.intensity.toFixed(1)}/5</strong></span>` : ''}
                      ${stats.scales.nostalgia !== null ? `<span>Nostalgia: <strong class="text-[#222222]">${stats.scales.nostalgia.toFixed(1)}/5</strong></span>` : ''}
                      ${stats.scales.wouldDoAgainPct !== null ? `<span>Would do again: <strong class="text-[#222222]">${stats.scales.wouldDoAgainPct}%</strong></span>` : ''}
                    </div>
                  ` : ''}
                </div>

                <!-- Core Loop Controls + Quick Half-Star Rating -->
                <div class="mt-6 pt-5 border-t border-[#EAE8E1] space-y-4">
                  <div class="flex flex-wrap items-center gap-2">
                    <button type="button" onclick="window.Sensoory.toggleTried('${exp.id}')" aria-pressed="${rec.tried}" class="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold border transition ${
                      rec.tried ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#222222] hover:border-[#222222]'
                    }">
                      <i data-lucide="check" class="w-4 h-4"></i>
                      <span>${rec.tried ? 'Tried ✓' : 'Tried it'}</span>
                    </button>
                    <button type="button" onclick="window.Sensoory.toggleWantToTry('${exp.id}')" aria-pressed="${rec.wantToTry}" class="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold border transition ${
                      rec.wantToTry ? 'bg-[#FDF7DF] border-[#F6D978] text-[#6A5308]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#222222] hover:border-[#222222]'
                    }">
                      <i data-lucide="bookmark" class="w-4 h-4 ${rec.wantToTry ? 'fill-current' : ''}"></i>
                      <span>${rec.wantToTry ? 'Want to Try ✓' : 'Want to Try'}</span>
                    </button>
                    <button type="button" onclick="window.Sensoory.toggleFavourite('${exp.id}')" aria-pressed="${rec.favourite}" class="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold border transition ${
                      rec.favourite ? 'bg-rose-50 border-rose-200 text-rose-600' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#222222] hover:border-[#222222]'
                    }">
                      <i data-lucide="heart" class="w-4 h-4 ${rec.favourite ? 'fill-current' : ''}"></i>
                      <span>${rec.favourite ? 'Favourited' : 'Favourite'}</span>
                    </button>
                  </div>

                  <div class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-2xl p-4">
                    <div class="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                      <span class="text-xs font-bold text-[#222222]">
                        ${rec.rating ? `Your Rating: ${rec.rating.toFixed(1)} / 5.0 ★` : 'Quick rate (half-star increments):'}
                      </span>
                      ${rec.rating ? `<button type="button" onclick="window.Sensoory.removeExperienceRating('${exp.id}')" class="text-xs font-medium text-[#858585] hover:text-red-600 underline">Remove rating</button>` : ''}
                    </div>
                    <div class="grid grid-cols-5 sm:grid-cols-10 gap-1.5">
                      ${halfSteps.map((step) => `
                        <button type="button" data-rating-step="${step}" onclick="window.Sensoory.setExperienceRating('${exp.id}', ${step})" class="py-2 rounded-lg text-xs font-bold border transition ${
                          rec.rating === step ? 'bg-[#F6D978] border-[#C8A128] text-[#222222] shadow-sm' : 'bg-white border-[#EAE8E1] text-[#222222] hover:bg-[#FDF7DF]'
                        }">${step.toFixed(1)}★</button>
                      `).join('')}
                    </div>
                  </div>

                  <div class="flex flex-wrap items-center gap-2.5">
                    <button type="button" onclick="window.Sensoory.openReviewModal('${exp.id}')" class="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm transition">
                      <i data-lucide="pen-line" class="w-4 h-4"></i>
                      <span>Log / Write Review</span>
                    </button>
                    <button type="button" onclick="window.Sensoory.openAddToListModal('${exp.id}')" class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-[#222222] font-semibold text-sm transition">
                      <i data-lucide="list-plus" class="w-4 h-4"></i>
                      <span>Add to List</span>
                    </button>
                    <button type="button" onclick="window.Sensoory.openShareCardModal('experience', '${exp.id}')" class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-[#222222] font-semibold text-sm transition">
                      <i data-lucide="share-2" class="w-4 h-4"></i>
                      <span>Share Card</span>
                    </button>
                    <button type="button" onclick="window.Sensoory.openReportModal('experience', '${exp.id}', '${escapeJsAttr(exp.title)}')" class="ml-auto text-xs text-[#858585] hover:text-[#222222]">
                      Report
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- Editorial Guide (when available for this experience) -->
          ${exp.editorial && Array.isArray(exp.editorial.sections) && exp.editorial.sections.length > 0 ? `
            <section class="bg-white border border-[#EAE8E1] rounded-3xl p-6 sm:p-8 shadow-editorial space-y-6">
              <div class="space-y-2 max-w-3xl">
                <p class="text-[11px] font-bold uppercase tracking-wider text-[#6A5308]">Experience Guide</p>
                ${exp.editorial.lead ? `<p class="text-sm sm:text-base text-[#333333] leading-relaxed font-medium">${escapeHtml(exp.editorial.lead)}</p>` : ''}
              </div>
              <div class="grid grid-cols-1 md:grid-cols-2 gap-5">
                ${exp.editorial.sections.map((sec) => `
                  <div class="p-4 sm:p-5 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] space-y-2.5">
                    <h2 class="font-display font-bold text-base sm:text-lg text-[#222222]">${escapeHtml(sec.heading)}</h2>
                    ${(sec.paragraphs || []).map((para) => `<p class="text-xs sm:text-sm text-[#555555] leading-relaxed">${escapeHtml(para)}</p>`).join('')}
                  </div>
                `).join('')}
              </div>
            </section>
          ` : ''}

          <!-- Friends Who Tried This (P1.5) -->
          ${signedIn && friendsActivity.length > 0 ? `
            <section class="bg-white border border-[#EAE8E1] rounded-2xl p-5 shadow-editorial">
              <h2 class="font-display font-bold text-sm uppercase tracking-wider text-[#858585] mb-3">Friends you follow who tried this</h2>
              <div class="flex flex-wrap gap-3">
                ${friendsActivity.map(({ user, rec: fRec }) => `
                  <button type="button" onclick="window.Sensoory.navigate('profile', { profileId: '${user.id}' })" class="flex items-center gap-2.5 px-3 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] transition">
                    ${renderUserAvatar(user, 'w-7 h-7', 'rounded-full', 'text-xs')}
                    <div class="text-left">
                      <p class="text-xs font-bold text-[#222222]">@${escapeHtml(user.username)}</p>
                      <p class="text-[11px] text-[#6A5308] font-semibold">${fRec.rating ? `${fRec.rating.toFixed(1)}★` : fRec.tried ? 'Tried ✓' : 'Want to try'}</p>
                    </div>
                  </button>
                `).join('')}
              </div>
            </section>
          ` : ''}

          <!-- Reviews + Sidebar (Similar Experiences, In These Lists & Related Stories) -->
          <section class="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div class="lg:col-span-8 space-y-5">
              <div class="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#EAE8E1]">
                <h2 class="font-display font-bold text-xl text-[#222222]">
                  Written Reviews <span class="text-sm font-normal text-[#858585]">(${reviews.length})</span>
                </h2>
                <div class="flex items-center gap-1.5 bg-white p-1 rounded-xl border border-[#EAE8E1]">
                  <button type="button" onclick="window.Sensoory.setReviewSort('popular')" class="px-3 py-1 rounded-lg text-xs font-semibold ${state.reviewSort === 'popular' ? 'bg-[#F6D978] text-[#222222]' : 'text-[#858585]'}">Popular</button>
                  <button type="button" onclick="window.Sensoory.setReviewSort('recent')" class="px-3 py-1 rounded-lg text-xs font-semibold ${state.reviewSort === 'recent' ? 'bg-[#F6D978] text-[#222222]' : 'text-[#858585]'}">Recent</button>
                </div>
              </div>

              ${reviews.length === 0 ? `
                <div class="bg-white border border-[#EAE8E1] rounded-2xl p-8 text-center">
                  <p class="font-display font-bold text-base text-[#222222]">No written reviews yet</p>
                  <p class="text-xs text-[#858585] mt-1">Be the first to describe what "${escapeHtml(exp.title)}" actually feels like.</p>
                  <button type="button" onclick="window.Sensoory.openReviewModal('${exp.id}')" class="mt-4 px-4 py-2 rounded-xl bg-[#F6D978] text-[#222222] font-bold text-xs">
                    Write the First Review
                  </button>
                </div>
              ` : reviews.map((rev) => renderReviewArticle(rev, exp, signedIn)).join('')}
            </div>

            <aside class="lg:col-span-4 space-y-6">
              ${visibleLists.length > 0 ? `
                <div class="bg-white border border-[#EAE8E1] rounded-2xl p-5 space-y-3 shadow-editorial">
                  <h3 class="font-display font-bold text-base text-[#222222]">In These Lists (${visibleLists.length})</h3>
                  <div class="space-y-2">
                    ${visibleLists.map((lst) => {
                      const listHref = `/lists/${encodeURIComponent(lst.slug || slugify(lst.title) || lst.id)}/`;
                      return `
                      <a href="${listHref}" onclick="window.Sensoory.handleLink(event, 'list-detail', { listId: '${lst.id}' })" class="block w-full text-left p-2.5 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] transition">
                        <p class="text-xs font-bold text-[#222222] truncate">${escapeHtml(lst.title)}</p>
                        <p class="text-[11px] text-[#858585]">${pluralize((lst.experienceIds || []).length, 'experience')} · by ${escapeHtml(lst.username)}</p>
                      </a>
                      `;
                    }).join('')}
                  </div>
                </div>
              ` : ''}

              ${relatedStories.length > 0 ? `
                <div class="bg-white border border-[#EAE8E1] rounded-2xl p-5 space-y-3 shadow-editorial">
                  <h3 class="font-display font-bold text-base text-[#222222]">Related Stories</h3>
                  <div class="space-y-2">
                    ${relatedStories.map((post) => `
                      <a href="/blog/${encodeURIComponent(post.slug)}/" onclick="window.Sensoory.handleLink(event, 'blog-detail', { blogSlug: '${escapeHtml(post.slug)}' })" class="block w-full text-left p-2.5 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] transition">
                        <p class="text-xs font-bold text-[#222222] leading-snug">${escapeHtml(post.title)}</p>
                        <p class="text-[11px] text-[#858585] mt-0.5">${escapeHtml(post.pillar || 'Story')}</p>
                      </a>
                    `).join('')}
                  </div>
                </div>
              ` : ''}

              <div class="space-y-4">
                <h3 class="font-display font-bold text-lg text-[#222222]">Similar Experiences</h3>
                <div class="space-y-4">
                  ${similar.map((rel) => renderExperienceCard(rel, true)).join('')}
                </div>
              </div>
            </aside>
          </section>
        </div>
      `;
    }

    function renderReviewArticle(rev, exp, signedIn) {
      const isOwner = signedIn && rev.userId === state.user.uid;
      const isAdmin = isAdminUser();
      const liked = signedIn && (rev.likes || []).includes(state.user.uid);
      const revComments = state.comments.filter((c) => c.targetType === 'review' && c.targetId === rev.id);
      const ctx = rev.context || {};
      const sc = rev.scales || {};
      const ctxChips = [ctx.companion, ctx.timeOfDay, ctx.season, ctx.place].filter(Boolean);

      return `
        <article class="bg-white border border-[#EAE8E1] rounded-2xl p-5 sm:p-6 shadow-editorial space-y-3.5">
          <div class="flex items-start justify-between gap-3">
            <button type="button" onclick="window.Sensoory.navigate('profile', { profileId: '${rev.userId}' })" class="flex items-center gap-3 text-left group">
              ${renderUserAvatar(state.usersMap[rev.userId] || { id: rev.userId, username: rev.username, avatar: rev.userAvatar }, 'w-9 h-9', 'rounded-full', 'text-xs')}
              <div>
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="text-sm font-bold text-[#222222] group-hover:underline">@${escapeHtml(rev.username)}</span>
                  ${rev.isRepeat ? `<span class="text-[10px] px-2 py-0.5 rounded-full bg-[#FDF7DF] text-[#6A5308] border border-[#F6D978] font-semibold">Again</span>` : `<span class="text-[10px] px-2 py-0.5 rounded-full bg-[#FAF9F5] text-[#858585] border border-[#EAE8E1] font-medium">First time</span>`}
                  ${rev.visibility === 'private' ? `<span class="text-[10px] px-2 py-0.5 rounded bg-[#EAE8E1] text-[#222222] font-semibold">Private</span>` : ''}
                </div>
                <p class="text-xs text-[#858585]" title="Posted ${escapeHtml(formatExactDate(rev.createdAt))}">
                  ${rev.dateExperienced ? `Experienced ${escapeHtml(rev.dateExperienced)} · ` : ''}${formatRelativeTime(rev.createdAt)}
                </p>
              </div>
            </button>

            <div class="flex items-center gap-1.5 shrink-0">
              ${renderStarsDisplay(rev.rating, 14, 'rv-' + rev.id)}
              <span class="text-xs font-bold text-[#222222]">${Number(rev.rating).toFixed(1)}</span>
            </div>
          </div>

          ${rev.title ? `<h3 class="font-display font-bold text-lg text-[#222222]">${escapeHtml(rev.title)}</h3>` : ''}
          <p class="text-sm text-[#333333] leading-relaxed whitespace-pre-line">${escapeHtml(rev.content)}</p>

          ${(ctxChips.length > 0 || sc.pleasure || sc.intensity || sc.nostalgia || sc.wouldDoAgain) ? `
            <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
              ${ctxChips.map((c) => `<span class="px-2.5 py-0.5 rounded-full bg-[#FAF9F5] border border-[#EAE8E1] text-[#555555]">${escapeHtml(c)}</span>`).join('')}
              ${sc.pleasure ? `<span class="px-2 py-0.5 rounded-full bg-[#FDF7DF] text-[#6A5308] font-semibold">Pleasure ${sc.pleasure}/5</span>` : ''}
              ${sc.intensity ? `<span class="px-2 py-0.5 rounded-full bg-[#FDF7DF] text-[#6A5308] font-semibold">Intensity ${sc.intensity}/5</span>` : ''}
              ${sc.nostalgia ? `<span class="px-2 py-0.5 rounded-full bg-[#FDF7DF] text-[#6A5308] font-semibold">Nostalgia ${sc.nostalgia}/5</span>` : ''}
              ${sc.wouldDoAgain ? `<span class="px-2 py-0.5 rounded-full bg-[#FAF9F5] border border-[#EAE8E1] text-[#222222] font-semibold capitalize">Again? ${escapeHtml(sc.wouldDoAgain)}</span>` : ''}
            </div>
          ` : ''}

          <div class="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#EAE8E1] text-xs text-[#858585]">
            <div class="flex items-center gap-4">
              <button type="button" onclick="window.Sensoory.toggleReviewLike('${rev.id}')" class="inline-flex items-center gap-1.5 font-medium ${liked ? 'text-[#222222] font-bold' : 'hover:text-[#222222]'}">
                <i data-lucide="thumbs-up" class="w-3.5 h-3.5 ${liked ? 'fill-[#F6D978]' : ''}"></i>
                <span>Helpful (${(rev.likes || []).length})</span>
              </button>
              <button type="button" onclick="window.Sensoory.navigate('review-detail', { reviewId: '${rev.id}' })" class="inline-flex items-center gap-1 hover:text-[#222222]">
                <i data-lucide="message-square" class="w-3.5 h-3.5"></i>
                <span>${pluralize(revComments.length, 'comment')}</span>
              </button>
              <button type="button" onclick="window.Sensoory.openShareCardModal('review', '${rev.id}')" class="inline-flex items-center gap-1 hover:text-[#222222]">
                <i data-lucide="share-2" class="w-3.5 h-3.5"></i>
                <span>Share</span>
              </button>
            </div>

            <div class="flex items-center gap-3">
              ${isOwner ? `
                <button type="button" onclick="window.Sensoory.editReview('${rev.id}')" class="font-semibold text-[#222222] hover:underline">Edit</button>
                <button type="button" onclick="window.Sensoory.deleteReview('${rev.id}')" class="font-semibold text-red-600 hover:underline">Delete</button>
              ` : isAdmin ? `
                <button type="button" onclick="window.Sensoory.deleteReview('${rev.id}')" class="inline-flex items-center gap-1 font-bold text-red-600 hover:underline"><i data-lucide="trash-2" class="w-3 h-3"></i> Admin Delete</button>
                <button type="button" onclick="window.Sensoory.openReportModal('review', '${rev.id}', 'review by @${escapeJsAttr(rev.username)}')" class="hover:text-[#222222]">Report</button>
              ` : `
                <button type="button" onclick="window.Sensoory.openReportModal('review', '${rev.id}', 'review by @${escapeJsAttr(rev.username)}')" class="hover:text-[#222222]">Report</button>
              `}
            </div>
          </div>

          <div class="bg-[#FAF9F5] rounded-xl p-3.5 space-y-2.5 border border-[#EAE8E1]">
            ${revComments.map((c) => `
              <div class="text-xs flex items-start justify-between gap-2">
                <div>
                  <button type="button" onclick="window.Sensoory.navigate('profile', { profileId: '${c.userId}' })" class="font-bold text-[#222222] hover:underline">@${escapeHtml(c.username)}:</button>
                  <span class="text-[#444444]">${escapeHtml(c.content)}</span>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                  <span class="text-[10px] text-[#858585]" title="${escapeHtml(formatExactDate(c.createdAt))}">${formatRelativeTime(c.createdAt)}</span>
                  ${(isAdmin || (signedIn && c.userId === state.user.uid)) ? `<button type="button" onclick="window.Sensoory.deleteComment('${c.id}')" class="text-[11px] font-bold text-red-500 hover:text-red-700" title="Delete comment" aria-label="Delete comment">×</button>` : ''}
                </div>
              </div>
            `).join('')}

            ${signedIn ? `
              <form onsubmit="event.preventDefault(); const inp = this.querySelector('input'); window.Sensoory.postComment('review', '${rev.id}', inp.value, '${rev.userId}', '${escapeJsAttr(exp?.title || '')}'); inp.value='';" class="flex gap-2 pt-1">
                <input type="text" placeholder="Add a thoughtful reply..." class="flex-1 px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] text-xs focus:outline-none focus:border-[#222222]" />
                <button type="submit" class="px-3 py-1.5 rounded-lg bg-[#222222] text-white text-xs font-semibold">Reply</button>
              </form>
            ` : `
              <div class="flex items-center justify-between gap-2 pt-1 text-xs">
                <span class="text-[#858585]">Sign in to reply to @${escapeHtml(rev.username)}</span>
                <button type="button" onclick="window.Sensoory.openAuthModal('signin', 'Sign in to join the conversation on this review.')" class="px-3 py-1 rounded-lg bg-white border border-[#EAE8E1] hover:border-[#222222] font-semibold text-[#222222]">Sign in to comment</button>
              </div>
            `}
          </div>
        </article>
      `;
    }

    // P2.3, Dedicated Review Permalink View (#review/<id>)
    function renderReviewDetailView() {
      const rev = state.reviews.find((r) => r.id === state.selectedReviewId);
      if (!rev) {
        return `
          <div class="max-w-2xl mx-auto px-4 pt-12 text-center animate-view">
            <div class="bg-white border border-[#EAE8E1] rounded-3xl p-8 shadow-editorial">
              <h1 class="font-display font-bold text-xl text-[#222222]">Review not found</h1>
              <p class="text-sm text-[#858585] mt-1">This review may have been removed or set to private.</p>
              <button type="button" onclick="window.Sensoory.navigate('activity')" class="mt-4 px-5 py-2.5 rounded-xl bg-[#F6D978] text-[#222222] font-display font-bold text-xs">Back to Activity</button>
            </div>
          </div>
        `;
      }
      const exp = state.experiences.find((e) => e.id === resolveCanonicalExpId(rev.experienceId));
      return `
        <div class="max-w-3xl mx-auto px-4 sm:px-6 pt-8 space-y-6 animate-view">
          ${exp ? `
            <button type="button" onclick="window.Sensoory.navigate('experience-detail', { experienceId: '${exp.id}' })" class="w-full flex items-center gap-4 p-4 rounded-2xl bg-white border border-[#EAE8E1] hover:border-[#222222] shadow-editorial text-left transition">
              <div class="w-20 h-16 rounded-xl overflow-hidden border border-[#EAE8E1] shrink-0">${renderExperienceCover(exp, 'h-16')}</div>
              <div class="min-w-0">
                <p class="text-[11px] font-bold uppercase tracking-wider text-[#858585]">Review of</p>
                <h1 class="font-display font-extrabold text-lg text-[#222222] truncate">${escapeHtml(exp.title)}</h1>
              </div>
              <span class="ml-auto text-xs font-bold text-[#6A5308] shrink-0">View experience →</span>
            </button>
          ` : ''}
          ${renderReviewArticle(rev, exp, isSignedInMember())}
        </div>
      `;
    }

    // P1.6, Upgraded Lists Index & Detail Views
    function renderListsView() {
      let visibleLists = state.lists.filter(isValidPublicList);
      const q = state.listsSearch.trim().toLowerCase();
      if (q) {
        visibleLists = visibleLists.filter((l) =>
          `${l.title} ${l.description || ''} ${l.username || ''} ${(l.tags || []).join(' ')}`.toLowerCase().includes(q)
        );
      }

      if (state.listsSort === 'editorial') {
        visibleLists = visibleLists.filter((l) => l.isEditorial);
      } else if (state.listsSort === 'updated') {
        visibleLists = [...visibleLists].sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
      } else if (state.listsSort === 'liked') {
        visibleLists = [...visibleLists].sort((a, b) => (b.likes?.length || 0) - (a.likes?.length || 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
      } else {
        visibleLists = [...visibleLists].sort((a, b) => (b.likes?.length || 0) - (a.likes?.length || 0) || (b.isEditorial ? 1 : 0) - (a.isEditorial ? 1 : 0) || a.title.localeCompare(b.title));
      }

      return `
        <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-6 animate-view">
          <div class="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <h1 class="font-display font-extrabold text-3xl text-[#222222]">Experience Lists (${visibleLists.length})</h1>
              <p class="text-sm text-[#858585] mt-1">Editorial canons, bucket lists, and themed sensory collections you can track and clone.</p>
            </div>
            <button type="button" onclick="window.Sensoory.openCreateListModal()" class="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm transition">
              <i data-lucide="plus" class="w-4 h-4"></i>
              <span>Create a List</span>
            </button>
          </div>

          <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 shadow-editorial">
            <div class="relative flex-1">
              <i data-lucide="search" class="w-4 h-4 text-[#858585] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"></i>
              <input id="lists-search-input" type="text" value="${escapeHtml(state.listsSearch)}" oninput="window.Sensoory.setListsFilter('search', this.value)" placeholder="Search lists by title, mood, or creator..." class="w-full pl-9 pr-8 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-xs sm:text-sm focus:outline-none" />
              ${state.listsSearch ? `<button type="button" onclick="window.Sensoory.setListsFilter('search', '')" class="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#858585] hover:text-[#222222]" aria-label="Clear">×</button>` : ''}
            </div>
            <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar chip-scroll-row">
              ${[
                { id: 'popular', label: 'Popular' },
                { id: 'editorial', label: "Editor's Picks" },
                { id: 'updated', label: 'Recently Updated' },
                { id: 'liked', label: 'Most Liked' }
              ].map((opt) => `
                <button type="button" onclick="window.Sensoory.setListsFilter('sort', '${opt.id}')" class="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                  state.listsSort === opt.id ? 'bg-[#F6D978] border-[#C8A128] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#858585] hover:text-[#222222]'
                }">${opt.label}</button>
              `).join('')}
            </div>
          </div>

          ${visibleLists.length === 0 ? `
            <div class="bg-white border border-[#EAE8E1] rounded-3xl p-10 text-center text-sm text-[#858585]">
              No lists match that search yet. Try clearing your search or create your own!
            </div>
          ` : `
            <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
              ${visibleLists.map((lst) => {
                const items = (lst.experienceIds || []).map(resolveCanonicalExpId).map((id) => state.experiences.find((e) => e.id === id)).filter(Boolean);
                const triedCount = items.filter((e) => getUserExpRecord(e.id).tried).length;
                const liked = isSignedInMember() && (lst.likes || []).includes(state.user.uid);
                const commentCount = state.comments.filter((c) => c.targetType === 'list' && c.targetId === lst.id).length;
                const listHref = `/lists/${encodeURIComponent(lst.slug || slugify(lst.title) || lst.id)}/`;

                return `
                  <article class="bg-white border border-[#EAE8E1] hover:border-[#D5D1C4] rounded-2xl p-6 shadow-editorial flex flex-col justify-between transition">
                    <div>
                      <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
                        <div class="flex items-center gap-2">
                          ${lst.isEditorial ? `<span class="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#FDF7DF] text-[#6A5308] border border-[#F6D978]">Editor's Pick</span>` : ''}
                          <span class="text-xs font-semibold text-[#858585]">by <strong class="text-[#222222]">${lst.isEditorial ? escapeHtml(lst.username) : '@' + escapeHtml(lst.username)}</strong></span>
                        </div>
                        <span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[#FAF9F5] border border-[#EAE8E1] text-[#222222]">
                          ${pluralize(items.length, 'experience')}
                        </span>
                      </div>

                      <h2 class="font-display font-bold text-xl text-[#222222]">
                        <a href="${listHref}" onclick="window.Sensoory.handleLink(event, 'list-detail', { listId: '${lst.id}' })" class="hover:underline">
                          ${escapeHtml(lst.title)}
                        </a>
                      </h2>
                      <p class="text-sm text-[#858585] mt-1.5 line-clamp-2">${escapeHtml(lst.description || '')}</p>

                      ${triedCount > 0 ? `
                        <div class="mt-3 flex items-center gap-2">
                          <div class="flex-1 h-1.5 rounded-full bg-[#EAE8E1] overflow-hidden">
                            <div class="h-full bg-[#F6D978]" style="width: ${Math.round((triedCount / Math.max(1, items.length)) * 100)}%"></div>
                          </div>
                          <span class="text-[11px] font-bold text-[#6A5308] shrink-0">Tried ${triedCount}/${items.length}</span>
                        </div>
                      ` : ''}

                      <div class="grid grid-cols-4 gap-2 mt-4">
                        ${items.slice(0, 4).map((exp) => `
                          <a href="/experience/${encodeURIComponent(exp.slug || slugify(exp.title) || exp.id)}/" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${exp.id}' })" class="block cursor-pointer rounded-xl overflow-hidden border border-[#EAE8E1]" title="${escapeHtml(exp.title)}" aria-label="${escapeHtml(exp.title)}">
                            ${renderExperienceCover(exp, 'h-16')}
                          </a>
                        `).join('')}
                      </div>
                    </div>

                    <div class="flex items-center justify-between pt-4 mt-5 border-t border-[#EAE8E1] text-xs">
                      <div class="flex items-center gap-4">
                        <button type="button" onclick="window.Sensoory.toggleListLike('${lst.id}')" class="inline-flex items-center gap-1.5 font-semibold ${liked ? 'text-[#222222]' : 'text-[#858585] hover:text-[#222222]'}">
                          <i data-lucide="heart" class="w-4 h-4 ${liked ? 'fill-[#F6D978] text-[#222222]' : ''}"></i>
                          <span>${pluralize((lst.likes || []).length, 'like')}</span>
                        </button>
                        <a href="${listHref}" onclick="window.Sensoory.handleLink(event, 'list-detail', { listId: '${lst.id}' })" class="inline-flex items-center gap-1 text-[#858585] hover:text-[#222222]">
                          <i data-lucide="message-square" class="w-3.5 h-3.5"></i>
                          <span>${commentCount}</span>
                        </a>
                      </div>
                      <a href="${listHref}" onclick="window.Sensoory.handleLink(event, 'list-detail', { listId: '${lst.id}' })" class="font-display font-bold text-[#222222] hover:underline">
                        Open List →
                      </a>
                    </div>
                  </article>
                `;
              }).join('')}
            </div>
          `}
        </div>
      `;
    }

    function renderListDetailView() {
      const lst = state.lists.find((l) => l.id === state.selectedListId);
      if (!lst) {
        return `
          <div class="max-w-lg mx-auto px-4 pt-14 text-center animate-view">
            <div class="bg-white border border-[#EAE8E1] rounded-3xl p-8 shadow-editorial space-y-3">
              <h1 class="font-display font-bold text-xl text-[#222222]">List not found</h1>
              <p class="text-xs text-[#858585]">This list may have been removed or set to private.</p>
              <a href="/lists/" onclick="window.Sensoory.handleLink(event, 'lists')" class="inline-block mt-2 px-5 py-2.5 rounded-xl bg-[#F6D978] text-[#222222] font-display font-bold text-xs">Browse Lists</a>
            </div>
          </div>
        `;
      }
      const signedIn = isSignedInMember();
      const isAdmin = isAdminUser();
      const isOwner = signedIn && lst.userId === state.user.uid;
      const listOpenReports = isAdmin ? state.reports.filter((r) => r.status === 'open' && r.targetType === 'list' && r.targetId === lst.id) : [];
      const liked = signedIn && (lst.likes || []).includes(state.user.uid);
      const items = (lst.experienceIds || []).map(resolveCanonicalExpId).map((id) => state.experiences.find((e) => e.id === id)).filter(Boolean);
      const triedCount = items.filter((e) => getUserExpRecord(e.id).tried).length;
      const pct = items.length > 0 ? Math.round((triedCount / items.length) * 100) : 0;
      const listComments = state.comments.filter((c) => c.targetType === 'list' && c.targetId === lst.id);

      return `
        <div class="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-8 animate-view">
          <a href="/lists/" onclick="window.Sensoory.handleLink(event, 'lists')" class="inline-flex items-center gap-1.5 text-xs font-medium text-[#858585] hover:text-[#222222]">
            <i data-lucide="arrow-left" class="w-3.5 h-3.5"></i>
            <span>Back to all lists</span>
          </a>

          <div class="bg-white border border-[#EAE8E1] rounded-3xl p-6 sm:p-8 shadow-editorial space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-2">
                ${lst.isEditorial ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#FDF7DF] text-[#6A5308] border border-[#F6D978]">Editor's Pick</span>` : ''}
                <span class="text-xs font-semibold text-[#858585]">
                  Curated by ${lst.isEditorial ? `<strong class="text-[#222222]">${escapeHtml(lst.username)}</strong>` : `<button onclick="window.Sensoory.navigate('profile', { profileId: '${lst.userId}' })" class="text-[#222222] font-bold hover:underline">@${escapeHtml(lst.username)}</button>`}
                </span>
              </div>
              <div class="flex items-center gap-2">
                ${lst.ranked ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#FAF9F5] border border-[#EAE8E1] text-[#222222]">Ranked</span>` : ''}
                <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#FDF7DF] text-[#6A5308] border border-[#F6D978] capitalize">${escapeHtml(lst.visibility)}</span>
              </div>
            </div>

            <div>
              <h1 class="font-display font-extrabold text-2xl sm:text-3xl text-[#222222]">${escapeHtml(lst.title)}</h1>
              <p class="text-sm text-[#858585] mt-2">${escapeHtml(lst.description || '')}</p>
              ${lst.editorial && Array.isArray(lst.editorial.introParagraphs) && lst.editorial.introParagraphs.length > 0 ? `
                <div class="mt-4 pt-4 border-t border-[#EAE8E1] space-y-2.5">
                  ${lst.editorial.introParagraphs.map((para) => `<p class="text-xs sm:text-sm text-[#555555] leading-relaxed">${escapeHtml(para)}</p>`).join('')}
                </div>
              ` : ''}
            </div>

            <!-- Progress bar (P1.6) -->
            ${items.length > 0 ? `
              <div class="bg-[#FAF9F5] border border-[#EAE8E1] rounded-2xl p-4 space-y-2">
                <div class="flex items-center justify-between text-xs">
                  <span class="font-bold text-[#222222]">
                    ${signedIn || triedCount > 0 ? `You've tried ${triedCount} of ${items.length} (${pct}%)` : `${pluralize(items.length, 'experience')}, tap "Tried" on any item below to track your progress`}
                  </span>
                  <span class="text-[#858585]">${pluralize(items.length - triedCount, 'left')}</span>
                </div>
                <div class="w-full h-2.5 rounded-full bg-[#EAE8E1] overflow-hidden">
                  <div class="h-full bg-[#F6D978] rounded-full transition-all duration-300" style="width: ${pct}%"></div>
                </div>
              </div>
            ` : ''}

            <div class="flex flex-wrap items-center gap-2.5 pt-2">
              <button type="button" onclick="window.Sensoory.toggleListLike('${lst.id}')" class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border text-xs font-bold transition ${liked ? 'bg-[#FDF7DF] border-[#F6D978] text-[#6A5308]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#222222] hover:border-[#222222]'}">
                <i data-lucide="heart" class="w-3.5 h-3.5 ${liked ? 'fill-current' : ''}"></i>
                <span>${pluralize((lst.likes || []).length, 'Like')}</span>
              </button>
              <button type="button" onclick="window.Sensoory.cloneList('${lst.id}')" class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222] transition">
                <i data-lucide="copy" class="w-3.5 h-3.5"></i>
                <span>Clone List</span>
              </button>
              <button type="button" onclick="window.Sensoory.openShareCardModal('list-progress', '${lst.id}')" class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-xs font-display font-bold text-[#222222] transition">
                <i data-lucide="share-2" class="w-3.5 h-3.5"></i>
                <span>Share Progress Card</span>
              </button>
              ${!isOwner ? `<button type="button" onclick="window.Sensoory.openReportModal('list', '${lst.id}', '${escapeJsAttr(lst.title)}')" class="ml-auto text-xs text-[#858585] hover:text-[#222222]">Report</button>` : ''}
              ${isAdmin ? `
                <div class="w-full flex flex-wrap items-center gap-2 pt-3 mt-2 border-t border-[#EAE8E1]">
                  <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#222222] text-[#F6D978] text-[10px] font-bold uppercase"><i data-lucide="shield" class="w-3 h-3"></i> Admin</span>
                  <button type="button" onclick="window.Sensoory.openAdminEditListModal('${lst.id}')" class="px-3 py-1 rounded-lg bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]">Edit List</button>
                  ${listOpenReports.length > 0 ? `<button type="button" onclick="window.Sensoory.openTargetReportsModal('list', '${lst.id}')" class="px-3 py-1 rounded-lg bg-amber-500 text-white text-xs font-bold">Reports (${listOpenReports.length})</button>` : ''}
                  <button type="button" onclick="window.Sensoory.adminDeleteList('${lst.id}')" class="px-3 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold">Remove List</button>
                </div>
              ` : isOwner ? `
                <button type="button" onclick="window.Sensoory.adminDeleteList('${lst.id}')" class="ml-auto text-xs font-semibold text-red-600 hover:underline">Delete List</button>
              ` : ''}
            </div>
          </div>

          <!-- List Items WITH Artwork Preserved + Tried Status (P1.6) -->
          <div class="space-y-3">
            ${items.length === 0 ? `
              <div class="bg-white border border-[#EAE8E1] rounded-2xl p-8 text-center text-sm text-[#858585]">
                This list has no experiences yet. Open any experience page and tap "Add to List".
              </div>
            ` : items.map((exp, idx) => {
              const stats = getExperienceStats(exp);
              const rec = getUserExpRecord(exp.id);
              const expHref = `/experience/${encodeURIComponent(exp.slug || slugify(exp.title) || exp.id)}/`;
              const editorialNote = lst.editorial?.itemNotes?.[exp.id] || '';
              return `
                <div class="bg-white border border-[#EAE8E1] rounded-2xl p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 shadow-sm">
                  <div class="flex items-start sm:items-center gap-3.5 min-w-0">
                    ${lst.ranked ? `
                      <span class="w-8 h-8 rounded-xl bg-[#FDF7DF] border border-[#F6D978] font-display font-extrabold text-sm text-[#222222] flex items-center justify-center shrink-0">
                        ${idx + 1}
                      </span>
                    ` : ''}
                    <a href="${expHref}" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${exp.id}' })" class="block w-16 h-12 rounded-xl overflow-hidden border border-[#EAE8E1] shrink-0" aria-label="${escapeHtml(exp.title)}">
                      ${renderExperienceCover(exp, 'h-12')}
                    </a>
                    <div class="min-w-0">
                      <h3 class="font-display font-bold text-sm sm:text-base text-[#222222]">
                        <a href="${expHref}" onclick="window.Sensoory.handleLink(event, 'experience-detail', { experienceId: '${exp.id}' })" class="hover:underline">${escapeHtml(exp.title)}</a>
                      </h3>
                      ${editorialNote ? `<p class="text-xs text-[#666666] leading-relaxed mt-0.5">${escapeHtml(editorialNote)}</p>` : ''}
                      <div class="flex flex-wrap items-center gap-2 mt-1">
                        ${stats.totalRatings > 0
                          ? `${renderStarsDisplay(stats.average, 12, 'li-' + exp.id)}
                             <span class="text-xs font-bold text-[#222222]">${stats.average.toFixed(1)}</span>`
                          : `<span class="text-[11px] text-[#858585]">Unrated</span>`}
                        <span class="text-xs text-[#858585]">· ${escapeHtml((exp.categories || [])[0] || '')}</span>
                      </div>
                    </div>
                  </div>

                  <div class="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                    <button type="button" onclick="window.Sensoory.toggleTried('${exp.id}')" class="px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition ${
                      rec.tried ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#555555] hover:border-[#222222]'
                    }">${rec.tried ? 'Tried ✓' : 'Mark Tried'}</button>
                    ${isOwner ? `
                      <button type="button" onclick="window.Sensoory.moveListItem('${lst.id}', ${idx}, -1)" ${idx === 0 ? 'disabled' : ''} class="p-1.5 rounded-lg border border-[#EAE8E1] disabled:opacity-30 hover:bg-[#FAF9F5]" title="Move up" aria-label="Move up">
                        <i data-lucide="chevron-up" class="w-4 h-4"></i>
                      </button>
                      <button type="button" onclick="window.Sensoory.moveListItem('${lst.id}', ${idx}, 1)" ${idx === items.length - 1 ? 'disabled' : ''} class="p-1.5 rounded-lg border border-[#EAE8E1] disabled:opacity-30 hover:bg-[#FAF9F5]" title="Move down" aria-label="Move down">
                        <i data-lucide="chevron-down" class="w-4 h-4"></i>
                      </button>
                      <button type="button" onclick="window.Sensoory.removeListItem('${lst.id}', '${exp.id}')" class="p-1.5 rounded-lg border border-[#EAE8E1] text-red-600 hover:bg-red-50" title="Remove" aria-label="Remove item">
                        <i data-lucide="trash-2" class="w-4 h-4"></i>
                      </button>
                    ` : ''}
                  </div>
                </div>
              `;
            }).join('')}
          </div>

          <!-- Related Lists, Stories & Country Guides (when editorial context exists) -->
          ${(() => {
            if (!lst.editorial) return '';
            const relLists = (lst.editorial.relatedListIds || [])
              .map((id) => state.lists.find((l) => l.id === id && isValidPublicList(l)))
              .filter(Boolean);
            const relStories = (lst.editorial.relatedStorySlugs || [])
              .map((sl) => (state.blogPosts || SEED_BLOG_POSTS).find((p) => p.slug === sl && p.status === 'published'))
              .filter(Boolean);
            const relCountries = (lst.editorial.relatedCountrySlugs || [])
              .map((sl) => COUNTRY_PAGES.find((c) => c.slug === sl))
              .filter(Boolean);
            if (!relLists.length && !relStories.length && !relCountries.length) return '';
            return `
              <section class="bg-white border border-[#EAE8E1] rounded-3xl p-6 shadow-editorial space-y-5">
                <h2 class="font-display font-bold text-lg sm:text-xl text-[#222222]">Keep exploring</h2>
                <div class="grid grid-cols-1 md:grid-cols-3 gap-5">
                  ${relLists.length ? `
                    <div class="space-y-2">
                      <h3 class="font-display font-bold text-xs uppercase tracking-wider text-[#858585]">Related lists</h3>
                      <ul class="space-y-1.5 text-xs sm:text-sm">
                        ${relLists.map((rl) => {
                          const slug = rl.slug || slugify(rl.title) || rl.id;
                          return `<li><a href="/lists/${encodeURIComponent(slug)}/" onclick="window.Sensoory.handleLink(event, 'list-detail', { listId: '${rl.id}' })" class="text-[#444444] hover:text-[#222222] hover:underline">${escapeHtml(rl.title)}</a></li>`;
                        }).join('')}
                      </ul>
                    </div>
                  ` : ''}
                  ${relStories.length ? `
                    <div class="space-y-2">
                      <h3 class="font-display font-bold text-xs uppercase tracking-wider text-[#858585]">Related stories</h3>
                      <ul class="space-y-1.5 text-xs sm:text-sm">
                        ${relStories.map((post) => `
                          <li><a href="/blog/${encodeURIComponent(post.slug)}/" onclick="window.Sensoory.handleLink(event, 'blog-detail', { blogSlug: '${escapeHtml(post.slug)}' })" class="text-[#444444] hover:text-[#222222] hover:underline">${escapeHtml(post.title)}</a></li>
                        `).join('')}
                      </ul>
                    </div>
                  ` : ''}
                  ${relCountries.length ? `
                    <div class="space-y-2">
                      <h3 class="font-display font-bold text-xs uppercase tracking-wider text-[#858585]">Country guides</h3>
                      <div class="flex flex-wrap gap-2">
                        ${relCountries.map((cp) => `
                          <a href="/countries/${encodeURIComponent(cp.slug)}/" onclick="window.Sensoory.handleLink(event, 'country-detail', { countrySlug: '${escapeHtml(cp.slug)}' })" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222] transition">
                            <span>${cp.flag}</span><span>${escapeHtml(cp.name)}</span>
                          </a>
                        `).join('')}
                      </div>
                    </div>
                  ` : ''}
                </div>
              </section>
            `;
          })()}

          <!-- Comments (Guest-safe, P0.6) -->
          <div class="bg-white border border-[#EAE8E1] rounded-2xl p-5 space-y-3">
            <h3 class="font-display font-bold text-base text-[#222222]">Comments on this list (${listComments.length})</h3>
            ${listComments.length === 0 ? `<p class="text-xs text-[#858585]">No comments yet, suggest an experience that belongs on this list!</p>` : listComments.map((c) => `
              <div class="text-xs py-1.5 border-b border-[#EAE8E1] last:border-0 flex items-start justify-between gap-2">
                <div>
                  <button type="button" onclick="window.Sensoory.navigate('profile', { profileId: '${c.userId}' })" class="font-bold text-[#222222] hover:underline">@${escapeHtml(c.username)}:</button>
                  <span class="text-[#444444]">${escapeHtml(c.content)}</span>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                  <span class="text-[10px] text-[#858585]" title="${escapeHtml(formatExactDate(c.createdAt))}">${formatRelativeTime(c.createdAt)}</span>
                  ${(isAdmin || (signedIn && c.userId === state.user.uid)) ? `<button type="button" onclick="window.Sensoory.deleteComment('${c.id}')" class="text-[11px] font-bold text-red-500 hover:text-red-700" title="Delete comment" aria-label="Delete comment">×</button>` : ''}
                </div>
              </div>
            `).join('')}

            ${signedIn ? `
              <form onsubmit="event.preventDefault(); const inp = this.querySelector('input'); window.Sensoory.postComment('list', '${lst.id}', inp.value, '${lst.userId}', '${escapeJsAttr(lst.title)}'); inp.value='';" class="flex gap-2 pt-1">
                <input type="text" placeholder="Share a thought or suggest an experience for this list..." class="flex-1 px-3.5 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] text-xs focus:outline-none focus:border-[#222222]" />
                <button type="submit" class="px-4 py-2 rounded-xl bg-[#F6D978] text-[#222222] font-bold text-xs">Comment</button>
              </form>
            ` : `
              <div class="flex items-center justify-between gap-3 pt-2 border-t border-[#EAE8E1] text-xs">
                <span class="text-[#858585]">Want to comment or suggest additions to this list?</span>
                <button type="button" onclick="window.Sensoory.openAuthModal('signin', 'Sign in to comment on community lists.')" class="px-3.5 py-1.5 rounded-xl bg-[#222222] text-white font-semibold">Sign in to comment</button>
              </div>
            `}
          </div>
        </div>
      `;
    }

    // P2.1: Sensoory Showdowns View (#showdowns)
    function renderShowdownsView() {
      const signedIn = isSignedInMember();
      const renderCard = (sd) => {
        const left = state.experiences.find((e) => e.id === sd.leftId);
        const right = state.experiences.find((e) => e.id === sd.rightId);
        if (!left || !right) return '';
        const votes = state.showdownVotes.filter((v) => v.showdownId === sd.id);
        const lVotes = votes.filter((v) => v.choice === 'left').length;
        const rVotes = votes.filter((v) => v.choice === 'right').length;
        const total = lVotes + rVotes;
        const myChoice = signedIn ? votes.find((v) => v.userId === state.user.uid)?.choice : null;
        const sdComments = state.comments.filter((c) => c.targetType === 'showdown' && c.targetId === sd.id);

        return `
          <article class="bg-white border border-[#EAE8E1] rounded-3xl p-6 shadow-editorial space-y-4">
            <div class="flex items-center justify-between gap-2">
              <span class="px-3 py-1 rounded-full text-[11px] font-bold ${sd.status === 'active' ? 'bg-[#F6D978] text-[#222222]' : 'bg-[#FAF9F5] border border-[#EAE8E1] text-[#858585]'}">${escapeHtml(sd.weekLabel)}</span>
              <div class="flex items-center gap-3 text-xs text-[#858585]">
                <span>${pluralize(total, 'vote')}</span>
                <button type="button" onclick="window.Sensoory.openShareCardModal('showdown', '${sd.id}')" class="inline-flex items-center gap-1 font-semibold text-[#222222] hover:underline">
                  <i data-lucide="share-2" class="w-3.5 h-3.5"></i>
                  Share
                </button>
              </div>
            </div>

            <h2 class="font-display font-extrabold text-xl sm:text-2xl text-[#222222]">${escapeHtml(sd.question)}</h2>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
              ${[
                { side: 'left', exp: left, count: lVotes },
                { side: 'right', exp: right, count: rVotes }
              ].map((opt) => {
                const pct = total > 0 ? Math.round((opt.count / total) * 100) : 0;
                const picked = myChoice === opt.side;
                return `
                  <div class="rounded-2xl border overflow-hidden flex flex-col justify-between transition ${picked ? 'border-[#C8A128] bg-[#FDF7DF]' : 'border-[#EAE8E1] bg-[#FAF9F5]'}">
                    <div onclick="window.Sensoory.navigate('experience-detail', { experienceId: '${opt.exp.id}' })" class="cursor-pointer">
                      ${renderExperienceCover(opt.exp, 'h-32')}
                      <div class="p-4">
                        <h3 class="font-display font-bold text-base text-[#222222] hover:underline">${escapeHtml(opt.exp.title)}</h3>
                        <p class="text-xs text-[#858585] mt-1 line-clamp-2">${escapeHtml(opt.exp.description)}</p>
                      </div>
                    </div>
                    <div class="px-4 pb-4 space-y-2">
                      ${total > 0 ? `
                        <div class="flex items-center justify-between text-xs font-bold text-[#222222]">
                          <span>${pct}%</span>
                          <span class="text-[#858585] font-normal">${pluralize(opt.count, 'vote')}</span>
                        </div>
                        <div class="w-full h-2 rounded-full bg-[#EAE8E1] overflow-hidden">
                          <div class="h-full bg-[#F6D978]" style="width: ${pct}%"></div>
                        </div>
                      ` : ''}
                      <button type="button" onclick="window.Sensoory.voteShowdown('${sd.id}', '${opt.side}')" class="w-full py-2.5 rounded-xl font-display font-bold text-xs transition ${
                        picked ? 'bg-[#222222] text-white' : 'bg-white border border-[#EAE8E1] hover:border-[#222222] text-[#222222]'
                      }">
                        ${picked ? 'Your Pick ✓' : 'Vote for this'}
                      </button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>

            <div class="bg-[#FAF9F5] rounded-2xl p-3.5 border border-[#EAE8E1] space-y-2">
              <p class="text-[11px] font-bold uppercase tracking-wider text-[#858585]">Debate (${sdComments.length})</p>
              ${sdComments.map((c) => `
                <div class="text-xs flex items-start justify-between gap-2">
                  <div><strong class="text-[#222222]">@${escapeHtml(c.username)}:</strong> <span class="text-[#444444]">${escapeHtml(c.content)}</span></div>
                  <div class="flex items-center gap-2 shrink-0">
                    <span class="text-[10px] text-[#858585]">${formatRelativeTime(c.createdAt)}</span>
                    ${(isAdminUser() || (signedIn && c.userId === state.user.uid)) ? `<button type="button" onclick="window.Sensoory.deleteComment('${c.id}')" class="text-[11px] font-bold text-red-500 hover:text-red-700" title="Delete comment" aria-label="Delete comment">×</button>` : ''}
                  </div>
                </div>
              `).join('')}
              ${signedIn ? `
                <form onsubmit="event.preventDefault(); const inp = this.querySelector('input'); window.Sensoory.postComment('showdown', '${sd.id}', inp.value, null, '${escapeJsAttr(sd.question)}'); inp.value='';" class="flex gap-2 pt-1">
                  <input type="text" placeholder="Defend your pick..." class="flex-1 px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] text-xs focus:outline-none focus:border-[#222222]" />
                  <button type="submit" class="px-3.5 py-1.5 rounded-lg bg-[#222222] text-white text-xs font-semibold">Post</button>
                </form>
              ` : `
                <div class="flex items-center justify-between text-xs pt-1">
                  <span class="text-[#858585]">Sign in to debate this showdown</span>
                  <button type="button" onclick="window.Sensoory.openAuthModal('signin', 'Sign in to vote and debate in Sensoory Showdowns.')" class="px-3 py-1 rounded-lg bg-white border border-[#EAE8E1] font-semibold text-[#222222]">Sign in to comment</button>
                </div>
              `}
            </div>
          </article>
        `;
      };

      return `
        <div class="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-8 animate-view">
          <div>
            <h1 class="font-display font-extrabold text-3xl text-[#222222]">Sensoory Showdowns</h1>
            <p class="text-sm text-[#858585] mt-1">Head-to-head matchups between iconic human sensations. Vote, debate, and share the result card.</p>
          </div>
          <div class="space-y-6">
            ${SHOWDOWNS.filter((s) => s.status === 'active').map(renderCard).join('')}
          </div>
          <div class="pt-4 space-y-5">
            <h2 class="font-display font-bold text-xl text-[#222222]">Past Showdowns Archive</h2>
            ${SHOWDOWNS.filter((s) => s.status === 'archive').map(renderCard).join('')}
          </div>
        </div>
      `;
    }

    // P1.7, Members Discovery Page (#members)
    function renderMembersView() {
      const signedIn = isSignedInMember();
      let members = getRealMembersList().map((u) => {
        const st = computeUserStats(u.id);
        const followers = getRealMembersList().filter((m) => (m.following || []).includes(u.id)).length;
        return { user: u, st, followers };
      });

      const q = state.membersSearch.trim().replace(/^@+/, '').toLowerCase();
      if (q) {
        members = members.filter(({ user }) =>
          (user.username || '').toLowerCase().includes(q) || (user.displayName || '').toLowerCase().includes(q)
        );
      }

      if (state.membersSort === 'newest') {
        members.sort((a, b) => String(b.user.joinDate || '').localeCompare(String(a.user.joinDate || '')));
      } else {
        members.sort((a, b) => (b.st.reviewsCount * 3 + b.st.triedCount + b.followers * 2) - (a.st.reviewsCount * 3 + a.st.triedCount + a.followers * 2));
      }

      return `
        <div class="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-6 animate-view">
          <div class="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <h1 class="font-display font-extrabold text-3xl text-[#222222]">Community Members (${members.length})</h1>
              <p class="text-sm text-[#858585] mt-1">Real explorers logging life on Sensoory. Follow people to fill your Following feed and see their ratings on every experience page.</p>
            </div>
            ${!signedIn ? `<button type="button" onclick="window.Sensoory.openAuthModal('signup', 'Join the Sensoory community to build your profile and connect with friends.')" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">Join Sensoory</button>` : ''}
          </div>

          <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 shadow-editorial">
            <div class="relative flex-1">
              <i data-lucide="search" class="w-4 h-4 text-[#858585] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"></i>
              <input id="members-search-input" type="text" value="${escapeHtml(state.membersSearch)}" oninput="window.Sensoory.setMembersFilter('search', this.value)" placeholder="Find friends by @username or display name..." class="w-full pl-9 pr-8 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-xs sm:text-sm focus:outline-none" />
              ${state.membersSearch ? `<button type="button" onclick="window.Sensoory.setMembersFilter('search', '')" class="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#858585]">×</button>` : ''}
            </div>
            <div class="flex items-center gap-1.5">
              <button type="button" onclick="window.Sensoory.setMembersFilter('sort', 'popular')" class="px-3 py-1.5 rounded-xl text-xs font-semibold border ${state.membersSort === 'popular' ? 'bg-[#F6D978] border-[#C8A128] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#858585]'}">Most Active</button>
              <button type="button" onclick="window.Sensoory.setMembersFilter('sort', 'newest')" class="px-3 py-1.5 rounded-xl text-xs font-semibold border ${state.membersSort === 'newest' ? 'bg-[#F6D978] border-[#C8A128] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#858585]'}">Newest</button>
            </div>
          </div>

          ${members.length === 0 ? `
            <div class="bg-white border border-[#EAE8E1] rounded-3xl p-10 text-center space-y-2 shadow-editorial">
              <p class="font-display font-bold text-lg text-[#222222]">${q ? `No member found matching "${escapeHtml(state.membersSearch)}"` : 'No members listed yet'}</p>
              <p class="text-xs text-[#858585]">Sensoory only displays real member accounts, invite your friends to sign up and search their @username here.</p>
            </div>
          ` : `
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              ${members.map(({ user, st, followers }) => {
                const isSelf = signedIn && user.id === state.user.uid;
                const isFollowing = signedIn && (state.userProfile?.following || []).includes(user.id);
                const f4 = (user.favouriteFour || []).map(resolveCanonicalExpId).map((id) => state.experiences.find((e) => e.id === id)).filter(Boolean).slice(0, 4);
                return `
                  <article class="bg-white border border-[#EAE8E1] rounded-2xl p-5 shadow-editorial flex flex-col justify-between gap-4">
                    <div>
                      <div class="flex items-start justify-between gap-3">
                        <button type="button" onclick="window.Sensoory.navigate('profile', { profileId: '${user.id}' })" class="flex items-center gap-3 text-left group min-w-0">
                          ${renderUserAvatar(user, 'w-11 h-11', 'rounded-2xl', 'text-sm font-extrabold')}
                          <div class="min-w-0">
                            <p class="font-display font-bold text-sm text-[#222222] group-hover:underline truncate">${escapeHtml(user.displayName || user.username)}</p>
                            <p class="text-xs text-[#858585] truncate">@${escapeHtml(user.username)}</p>
                          </div>
                        </button>
                        ${!isSelf ? `
                          <button type="button" onclick="window.Sensoory.toggleFollowUser('${user.id}')" class="px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 transition ${isFollowing ? 'bg-[#EAE8E1] text-[#222222]' : 'bg-[#F6D978] hover:bg-[#EBC858] text-[#222222]'}">
                            ${isFollowing ? 'Following' : 'Follow'}
                          </button>
                        ` : `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#FAF9F5] border border-[#EAE8E1] text-[#858585]">You</span>`}
                      </div>
                      ${user.bio ? `<p class="text-xs text-[#555555] mt-3 line-clamp-2">${escapeHtml(user.bio)}</p>` : ''}
                      ${f4.length > 0 ? `
                        <div class="grid grid-cols-4 gap-1.5 mt-3">
                          ${f4.map((ex) => `<div onclick="window.Sensoory.navigate('experience-detail', { experienceId: '${ex.id}' })" class="cursor-pointer rounded-lg overflow-hidden border border-[#EAE8E1]" title="${escapeHtml(ex.title)}">${renderExperienceCover(ex, 'h-11')}</div>`).join('')}
                        </div>
                      ` : ''}
                    </div>
                    <div class="flex items-center justify-between pt-3 border-t border-[#EAE8E1] text-[11px] text-[#858585]">
                      <span><strong class="text-[#222222]">${st.triedCount}</strong> tried · <strong class="text-[#222222]">${st.reviewsCount}</strong> reviews</span>
                      <span><strong class="text-[#222222]">${followers}</strong> followers</span>
                    </div>
                  </article>
                `;
              }).join('')}
            </div>
          `}
        </div>
      `;
    }

    // P0.6 & P2.6, Multi-Event Activity Feed & Guest-Safe Following/Notifications
    function buildUnifiedActivityFeed(filterUserIds = null) {
      const items = [];
      const seenKeys = new Set();

      state.reviews
        .filter((r) => r.visibility !== 'private' && (r.content || '').trim())
        .forEach((r) => {
          if (filterUserIds && !filterUserIds.includes(r.userId)) return;
          const exp = state.experiences.find((e) => e.id === resolveCanonicalExpId(r.experienceId));
          const key = `rev:${r.id}`;
          seenKeys.add(key);
          items.push({
            id: key,
            type: 'review',
            userId: r.userId,
            username: r.username,
            experienceId: exp?.id || r.experienceId,
            reviewId: r.id,
            targetTitle: exp?.title || 'an experience',
            rating: r.rating,
            content: r.content,
            createdAt: r.createdAt || 0
          });
        });

      state.activityEvents
        .filter((ev) => ev.visibility !== 'private')
        .forEach((ev) => {
          if (filterUserIds && !filterUserIds.includes(ev.userId)) return;
          if (ev.type === 'review' && ev.reviewId && seenKeys.has(`rev:${ev.reviewId}`)) return;
          items.push(ev);
        });

      return items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 50);
    }

    function renderActivityView() {
      const signedIn = isSignedInMember();
      const followingIds = state.userProfile?.following || [];
      const feedItems = state.activityTab === 'following'
        ? (signedIn ? buildUnifiedActivityFeed(followingIds) : [])
        : buildUnifiedActivityFeed(null);

      const myNotifications = signedIn
        ? state.notifications.filter((n) => n.recipientId === state.user.uid).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        : [];

      const eventMeta = (type) => {
        if (type === 'review') return { icon: 'pen-line', verb: 'reviewed' };
        if (type === 'diary_log') return { icon: 'calendar', verb: 'logged in their diary' };
        if (type === 'rated') return { icon: 'star', verb: 'rated' };
        if (type === 'tried') return { icon: 'check-circle-2', verb: 'marked as tried' };
        if (type === 'want') return { icon: 'bookmark', verb: 'wants to try' };
        if (type === 'favourite') return { icon: 'heart', verb: 'favourited' };
        if (type === 'list_created') return { icon: 'list-plus', verb: 'created a list' };
        if (type === 'list_add') return { icon: 'bookmark-plus', verb: 'added to a list' };
        if (type === 'follow') return { icon: 'user-plus', verb: 'started following' };
        return { icon: 'sparkles', verb: 'shared' };
      };

      return `
        <div class="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-6 animate-view">
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 class="font-display font-extrabold text-3xl text-[#222222]">Activity & Notifications</h1>
              <p class="text-sm text-[#858585] mt-1">Reviews, diary logs, favourites, lists, and follows across Sensoory.</p>
            </div>

            <div class="flex items-center gap-1.5 bg-white p-1.5 rounded-2xl border border-[#EAE8E1]">
              <button type="button" onclick="window.Sensoory.setActivityTab('all')" class="px-3.5 py-1.5 rounded-xl text-xs font-semibold ${state.activityTab === 'all' ? 'bg-[#F6D978] text-[#222222]' : 'text-[#858585]'}">All Activity</button>
              <button type="button" onclick="window.Sensoory.setActivityTab('following')" class="px-3.5 py-1.5 rounded-xl text-xs font-semibold ${state.activityTab === 'following' ? 'bg-[#F6D978] text-[#222222]' : 'text-[#858585]'}">Following</button>
              <button type="button" onclick="window.Sensoory.setActivityTab('notifications')" class="px-3.5 py-1.5 rounded-xl text-xs font-semibold ${state.activityTab === 'notifications' ? 'bg-[#F6D978] text-[#222222]' : 'text-[#858585]'}">Notifications${signedIn ? ` (${myNotifications.length})` : ''}</button>
            </div>
          </div>

          ${state.activityTab === 'notifications' ? `
            <div class="bg-white border border-[#EAE8E1] rounded-3xl p-6 sm:p-8 shadow-editorial space-y-4">
              <div class="flex items-center justify-between pb-3 border-b border-[#EAE8E1]">
                <h2 class="font-display font-bold text-lg text-[#222222]">In-App Notifications</h2>
                ${signedIn && myNotifications.length > 0 ? `<button type="button" onclick="window.Sensoory.markAllNotificationsRead()" class="text-xs font-semibold text-[#222222] underline">Mark all as read</button>` : ''}
              </div>
              ${!signedIn ? `
                <div class="py-8 text-center space-y-3">
                  <div class="w-12 h-12 rounded-2xl bg-[#FDF7DF] border border-[#F6D978] flex items-center justify-center mx-auto text-[#6A5308]"><i data-lucide="bell" class="w-5 h-5"></i></div>
                  <h3 class="font-display font-bold text-lg text-[#222222]">Stay in the loop with your friends</h3>
                  <p class="text-xs text-[#858585] max-w-sm mx-auto">Sign in to see notifications when someone finds your review helpful, replies to your comment, or follows your experience journal.</p>
                  <button type="button" onclick="window.Sensoory.openAuthModal('signin', 'Sign in to view your Sensoory notifications.')" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">Sign In to View Inbox</button>
                </div>
              ` : myNotifications.length === 0 ? `
                <p class="text-sm text-[#858585] py-8 text-center">You're all caught up! Write a review, vote in a showdown, or follow friends to start connecting.</p>
              ` : myNotifications.map((n) => `
                <div class="flex items-center justify-between gap-3 p-3.5 rounded-xl ${n.isRead ? 'bg-[#FAF9F5]' : 'bg-[#FDF7DF] border border-[#F6D978]'}">
                  <p class="text-xs sm:text-sm text-[#222222]">
                    <strong>@${escapeHtml(n.actorName)}</strong>
                    ${n.type === 'like' ? 'found your review helpful on' : n.type === 'comment' ? 'commented on' : 'started following'}
                    <strong>${escapeHtml(n.targetTitle)}</strong>
                  </p>
                  <span class="text-[11px] text-[#858585] shrink-0" title="${escapeHtml(formatExactDate(n.createdAt))}">${formatRelativeTime(n.createdAt)}</span>
                </div>
              `).join('')}
            </div>
          ` : state.activityTab === 'following' && !signedIn ? `
            <div class="bg-white border border-[#EAE8E1] rounded-3xl p-8 sm:p-10 text-center shadow-editorial space-y-3">
              <div class="w-12 h-12 rounded-2xl bg-[#FDF7DF] border border-[#F6D978] flex items-center justify-center mx-auto text-[#6A5308]"><i data-lucide="users" class="w-5 h-5"></i></div>
              <h2 class="font-display font-extrabold text-xl text-[#222222]">Your Following Feed</h2>
              <p class="text-sm text-[#858585] max-w-md mx-auto">Sign in to follow friends and explorers with great taste. Every experience they try, rate, favourite, or add to a list will appear right here.</p>
              <div class="flex justify-center gap-2.5 pt-2">
                <button type="button" onclick="window.Sensoory.openAuthModal('signup', 'Create a free account to build your personalised Following feed.')" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">Create Account</button>
                <button type="button" onclick="window.Sensoory.openAuthModal('signin')" class="px-5 py-2.5 rounded-xl bg-[#222222] text-white font-semibold text-xs">Sign In</button>
              </div>
            </div>
          ` : `
            <div class="space-y-4">
              ${feedItems.length === 0 ? `
                <div class="bg-white border border-[#EAE8E1] rounded-3xl p-10 text-center space-y-3 shadow-editorial">
                  <p class="font-display font-bold text-base text-[#222222]">
                    ${state.activityTab === 'following' ? 'No activity from people you follow yet' : 'No community activity logged yet'}
                  </p>
                  <p class="text-xs text-[#858585] max-w-md mx-auto">
                    ${state.activityTab === 'following'
                      ? 'Follow members from the Members directory to see what they try and review here.'
                      : 'Log your first experience, mark something Tried, or write a review to kick off the feed.'}
                  </p>
                  <button type="button" onclick="${state.activityTab === 'following' ? "window.Sensoory.navigate('members')" : "window.Sensoory.openReviewModal()"}" class="px-5 py-2.5 rounded-xl bg-[#F6D978] text-[#222222] font-display font-bold text-xs">
                    ${state.activityTab === 'following' ? 'Discover Members →' : 'Log an Experience'}
                  </button>
                </div>
              ` : feedItems.map((ev) => {
                const em = eventMeta(ev.type);
                return `
                  <div class="bg-white border border-[#EAE8E1] rounded-2xl p-5 shadow-editorial space-y-2">
                    <div class="flex items-center justify-between gap-2">
                      <div class="flex items-center gap-2 min-w-0">
                        <span class="w-7 h-7 rounded-full bg-[#FDF7DF] border border-[#F6D978] text-[#6A5308] flex items-center justify-center shrink-0">
                          <i data-lucide="${em.icon}" class="w-3.5 h-3.5"></i>
                        </span>
                        <p class="text-xs text-[#555555] truncate">
                          <button type="button" onclick="window.Sensoory.navigate('profile', { profileId: '${ev.userId}' })" class="font-bold text-[#222222] hover:underline">@${escapeHtml(ev.username)}</button>
                          <span> ${em.verb} </span>
                          ${ev.experienceId ? `
                            <button type="button" onclick="window.Sensoory.navigate('experience-detail', { experienceId: '${resolveCanonicalExpId(ev.experienceId)}' })" class="font-bold text-[#222222] underline">${escapeHtml(ev.targetTitle)}</button>
                          ` : ev.listId ? `
                            <button type="button" onclick="window.Sensoory.navigate('list-detail', { listId: '${ev.listId}' })" class="font-bold text-[#222222] underline">${escapeHtml(ev.targetTitle)}</button>
                          ` : `<strong class="text-[#222222]">${escapeHtml(ev.targetTitle)}</strong>`}
                          ${ev.rating ? ` · <strong class="text-[#222222]">${Number(ev.rating).toFixed(1)}★</strong>` : ''}
                        </p>
                      </div>
                      <span class="text-[11px] text-[#858585] shrink-0" title="${escapeHtml(formatExactDate(ev.createdAt))}">${formatRelativeTime(ev.createdAt)}</span>
                    </div>
                    ${ev.content ? `<p class="text-sm text-[#333333] leading-relaxed pl-9">${escapeHtml(ev.content)}</p>` : ''}
                    ${ev.reviewId ? `<div class="pl-9"><button type="button" onclick="window.Sensoory.navigate('review-detail', { reviewId: '${ev.reviewId}' })" class="text-xs font-semibold text-[#6A5308] hover:underline">Open review →</button></div>` : ''}
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>
      `;
    }

    // P2.4, Personal Stats Computation (100% real data)
    function computeUserStats(uid) {
      const triedSet = new Set();
      const wantSet = new Set();
      const favSet = new Set();
      const ratingMap = new Map();

      Object.values(state.userExperiences).forEach((ue) => {
        if (ue.userId !== uid) return;
        const cid = resolveCanonicalExpId(ue.experienceId);
        if (ue.tried) triedSet.add(cid);
        if (ue.wantToTry) wantSet.add(cid);
        if (ue.favourite) { favSet.add(cid); triedSet.add(cid); }
        if (ue.rating) { ratingMap.set(cid, Number(ue.rating)); triedSet.add(cid); }
      });

      state.ratings.filter((r) => r.userId === uid).forEach((r) => {
        const cid = resolveCanonicalExpId(r.experienceId);
        ratingMap.set(cid, Number(r.rating));
        triedSet.add(cid);
      });

      const myReviews = state.reviews.filter((r) => r.userId === uid && (r.content || '').trim());
      myReviews.forEach((r) => {
        const cid = resolveCanonicalExpId(r.experienceId);
        if (r.rating) ratingMap.set(cid, Number(r.rating));
        triedSet.add(cid);
      });

      const myDiary = state.diaryEntries.filter((d) => d.userId === uid);
      myDiary.forEach((d) => triedSet.add(resolveCanonicalExpId(d.experienceId)));

      const dist = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      let sum = 0;
      ratingMap.forEach((val) => {
        const idx = Math.min(9, Math.max(0, Math.round(val * 2) - 1));
        dist[idx] += 1;
        sum += (idx + 1) * 0.5;
      });
      const avgRating = ratingMap.size > 0 ? sum / ratingMap.size : 0;

      const catCounts = {};
      const moodCounts = {};
      const tagCounts = {};
      triedSet.forEach((cid) => {
        const exp = state.experiences.find((e) => e.id === cid);
        if (!exp) return;
        (exp.categories || []).forEach((c) => { catCounts[c] = (catCounts[c] || 0) + 1; });
        const meta = getExperienceMeta(exp);
        meta.moods.forEach((m) => { moodCounts[m] = (moodCounts[m] || 0) + 1; });
        meta.tags.forEach((t) => { tagCounts[t] = (tagCounts[t] || 0) + 1; });
      });

      const topCategories = Object.entries(catCounts).sort((a, b) => b[1] - a[1]);
      const topMoods = Object.entries(moodCounts).sort((a, b) => b[1] - a[1]);
      const topTags = Object.entries(tagCounts).sort((a, b) => b[1] - a[1]).slice(0, 8);

      const firstTimes = myDiary.filter((d) => !d.isRepeat).length;
      const repeats = myDiary.filter((d) => d.isRepeat).length;

      const monthly = {};
      myDiary.forEach((d) => {
        const ym = String(d.dateExperienced || '').slice(0, 7);
        if (ym) monthly[ym] = (monthly[ym] || 0) + 1;
      });

      const topExperiences = Array.from(ratingMap.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([cid]) => state.experiences.find((e) => e.id === cid))
        .filter(Boolean);

      return {
        triedIds: Array.from(triedSet),
        wantIds: Array.from(wantSet),
        favIds: Array.from(favSet),
        triedCount: triedSet.size,
        wantCount: wantSet.size,
        favCount: favSet.size,
        ratingsCount: ratingMap.size,
        reviewsCount: myReviews.length,
        diaryCount: myDiary.length,
        avgRating,
        dist,
        topCategories,
        topCategory: topCategories[0]?.[0] || '',
        topMoods,
        topTags,
        firstTimes,
        repeats,
        monthly: Object.entries(monthly).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 6),
        topExperiences,
        topExperience: topExperiences[0] || null
      };
    }

    function renderNativeAppSettingsCard() {
      const ota = getCachedOtaState();
      const activeLabel = ota.bundleMeta?.bundleVersion || ota.activeVersion || 'builtin';
      const channel = getOtaChannel();
      return `
          <section class="sensoory-native-only bg-white border border-[#EAE8E1] rounded-3xl p-5 space-y-4 shadow-editorial mt-6" aria-label="App settings">
            <div class="flex items-center justify-between gap-2">
              <h2 class="font-display font-bold text-base text-[#222222]">App Settings</h2>
              <span id="sensoory-ota-version-badge" class="text-[11px] text-[#858585] font-medium">Bundle: ${escapeHtml(activeLabel)}</span>
            </div>
            ${ota.pendingVersion ? `<p id="sensoory-ota-pending-note" class="text-xs font-medium text-[#6A5308] bg-[#FDF7DF] border border-[#F6D978] rounded-xl px-3 py-2">Update ${escapeHtml(ota.pendingVersion)} ready and will apply on next launch.</p>` : ''}
            <div class="flex flex-wrap gap-2">
              <button type="button" onclick="window.Sensoory.toggleTheme()" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] text-xs font-semibold text-[#222222]">
                <i data-lucide="${state.theme === 'dark' ? 'sun' : 'moon'}" class="w-3.5 h-3.5"></i>
                <span>${state.theme === 'dark' ? 'Light Mode' : 'Dark Mode'}</span>
              </button>
              <button type="button" onclick="window.Sensoory.toggleHaptics()" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] text-xs font-semibold text-[#222222]">
                <span>Haptics: ${areHapticsEnabled() ? 'On' : 'Off'}</span>
              </button>
              <button type="button" onclick="window.Sensoory.toggleReducedTransparency()" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] text-xs font-semibold text-[#222222]">
                <span>Glass: ${document.documentElement.classList.contains('sensoory-reduce-transparency') ? 'Off' : 'On'}</span>
              </button>
              <button type="button" onclick="window.Sensoory.checkForUpdates(true)" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] text-xs font-semibold text-[#222222]">
                <span>Check for Updates</span>
              </button>
              <button type="button" onclick="window.Sensoory.toggleOtaChannel()" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] text-xs font-semibold text-[#222222]">
                <span>Channel: ${escapeHtml(channel)}</span>
              </button>
              <button type="button" onclick="window.Sensoory.openStorageManagerModal()" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] text-xs font-semibold text-[#222222]">
                <span>Device Storage</span>
              </button>
              <a href="/guidelines/" onclick="window.Sensoory.handleLink(event, 'guidelines')" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] text-xs font-semibold text-[#222222]">Guidelines</a>
              <a href="/contact/" onclick="window.Sensoory.handleLink(event, 'contact')" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] text-xs font-semibold text-[#222222]">Help &amp; Contact</a>
            </div>
          </section>
      `;
    }

    // P1.2, P1.3, P1.4, P2.4, Complete Member Profile (Favourite Four + 10 Real Tabs + Diary + Stats)
    function renderProfileView() {
      const signedIn = isSignedInMember();
      if (!signedIn && !state.selectedProfileId) {
        const guestCount = Object.keys(state.guestActions || {}).length;
        return `
          <div class="max-w-lg mx-auto px-4 pt-12 animate-view">
            <div class="bg-white border border-[#EAE8E1] rounded-3xl p-8 text-center shadow-editorial space-y-4">
              ${renderSensooryLogo('w-14 h-14 mx-auto')}
              <h1 class="font-display font-extrabold text-2xl text-[#222222]">Your Personal Experience Journal</h1>
              <p class="text-sm text-[#858585] leading-relaxed">
                Track experiences you've tried, keep a dated Diary, showcase your Favourite Four, and see your Year in Sensations.
              </p>
              ${guestCount > 0 ? `<p class="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl py-2 px-3">You have ${pluralize(guestCount, 'experience')} tracked on this device ready to sync!</p>` : ''}
              <div class="flex flex-col sm:flex-row gap-3 justify-center pt-2">
                <button onclick="window.Sensoory.openAuthModal('signup')" class="px-6 py-3 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm">Create Account</button>
                <button onclick="window.Sensoory.openAuthModal('signin')" class="px-6 py-3 rounded-xl bg-[#222222] text-white font-semibold text-sm">Sign In</button>
              </div>
            </div>
            ${renderNativeAppSettingsCard()}
          </div>
        `;
      }

      const targetId = state.selectedProfileId || state.user.uid;
      const isOwn = signedIn && targetId === state.user.uid;
      const profile = isOwn ? state.userProfile : state.usersMap[targetId];

      if (!profile) {
        return `
          <div class="max-w-lg mx-auto px-4 pt-12 animate-view text-center">
            <div class="bg-white border border-[#EAE8E1] rounded-3xl p-8 shadow-editorial">
              <h1 class="font-display font-bold text-xl text-[#222222]">Member not found</h1>
              <p class="text-sm text-[#858585] mt-1">This profile may not exist or hasn't finished loading yet.</p>
              <button type="button" onclick="window.Sensoory.navigate('members')" class="mt-4 px-5 py-2.5 rounded-xl bg-[#F6D978] text-[#222222] font-display font-bold text-xs">Browse Members</button>
            </div>
          </div>
        `;
      }

      const stats = computeUserStats(profile.id);
      const isFollowing = signedIn && (state.userProfile?.following || []).includes(profile.id);
      const followers = getRealMembersList().filter((u) => (u.following || []).includes(profile.id));
      const followingUsers = (profile.following || []).map((fid) => state.usersMap[fid]).filter(Boolean);
      const myReviews = state.reviews.filter((r) => r.userId === profile.id && (r.content || '').trim() && (isOwn || r.visibility !== 'private')).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const myLists = state.lists.filter((l) => l.userId === profile.id && (isOwn || (l.visibility === 'public' && (profile.privacy?.listsPublic !== false))));
      const diaryVisible = isOwn || profile.privacy?.diaryPublic !== false;
      const allDiary = diaryVisible ? state.diaryEntries.filter((d) => d.userId === profile.id && (isOwn || d.visibility !== 'private')).sort((a, b) => String(b.dateExperienced || '').localeCompare(String(a.dateExperienced || '')) || (b.createdAt || 0) - (a.createdAt || 0)) : [];
      const diaryYears = Array.from(new Set(allDiary.map((d) => String(d.dateExperienced || '').slice(0, 4)).filter(Boolean))).sort().reverse();

      const filteredDiary = allDiary.filter((d) => {
        if (state.diaryYear !== 'all' && !String(d.dateExperienced || '').startsWith(state.diaryYear)) return false;
        if (state.diaryRating !== 'all' && Number(d.rating) < Number(state.diaryRating)) return false;
        if (state.diaryRepeat === 'first' && d.isRepeat) return false;
        if (state.diaryRepeat === 'again' && !d.isRepeat) return false;
        if (state.diaryCategory !== 'all') {
          const ex = state.experiences.find((e) => e.id === resolveCanonicalExpId(d.experienceId));
          if (!ex || !(ex.categories || []).includes(state.diaryCategory)) return false;
        }
        return true;
      });

      const favFourExps = (profile.favouriteFour || []).map(resolveCanonicalExpId).map((id) => state.experiences.find((e) => e.id === id)).filter(Boolean).slice(0, 4);
      const profileActivity = buildUnifiedActivityFeed([profile.id]);

      const tabs = [
        { id: 'activity', label: 'Activity', count: profileActivity.length },
        { id: 'tried', label: 'Tried', count: stats.triedCount },
        { id: 'diary', label: 'Diary', count: allDiary.length },
        ...(isOwn ? [{ id: 'memories', label: 'Memories', count: getOnThisDayMemories(state.user.uid).totalCount }] : []),
        { id: 'reviews', label: 'Reviews', count: myReviews.length },
        { id: 'want', label: 'Want to Try', count: stats.wantCount },
        { id: 'lists', label: 'Lists', count: myLists.length },
        { id: 'favourites', label: 'Favourites', count: stats.favCount },
        { id: 'following', label: 'Following', count: followingUsers.length },
        { id: 'followers', label: 'Followers', count: followers.length },
        { id: 'stats', label: 'Stats', count: null }
      ];

      return `
        <div class="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-8 animate-view">
          ${!isOwn ? `
            <div class="flex items-center justify-between gap-2">
              <button type="button" onclick="window.Sensoory.closeMemberProfile()" class="inline-flex items-center gap-1.5 text-xs font-semibold text-[#858585] hover:text-[#222222] transition">
                <i data-lucide="arrow-left" class="w-4 h-4"></i>
                <span>Back</span>
              </button>
              <button type="button" onclick="window.Sensoory.closeMemberProfile()" class="p-2 rounded-full bg-white border border-[#EAE8E1] hover:border-[#222222] text-[#858585] hover:text-[#222222] transition" aria-label="Close member profile">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>
          ` : ''}

          <!-- Profile Identity Header -->
          <section class="bg-white border border-[#EAE8E1] rounded-3xl p-6 sm:p-8 shadow-editorial space-y-6">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
              <div class="flex items-center gap-4">
                <div class="relative shrink-0">
                  ${renderUserAvatar(profile, 'w-16 h-16 sm:w-20 sm:h-20', 'rounded-2xl', 'text-2xl font-extrabold', 'border-2 border-[#E6C04D]')}
                  ${isOwn ? `
                    <button type="button" onclick="window.Sensoory.triggerDeviceImageUpload('avatar', '${profile.id}', '${escapeJsAttr(profile.username)} profile photo')" class="absolute -bottom-1.5 -right-1.5 w-7 h-7 rounded-full bg-[#222222] hover:bg-black text-[#F6D978] border-2 border-white flex items-center justify-center shadow-sm transition" title="Upload profile picture (saved on this device)" aria-label="Change profile picture">
                      <i data-lucide="camera" class="w-3.5 h-3.5"></i>
                    </button>
                  ` : ''}
                </div>
                <div>
                  <div class="flex flex-wrap items-center gap-2">
                    <h1 class="font-display font-extrabold text-2xl sm:text-3xl text-[#222222]">${escapeHtml(profile.displayName || profile.username)}</h1>
                    ${(isOwn && isAdminUser()) || ADMIN_EMAILS.includes(String(profile.email || '').toLowerCase()) ? `
                      <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#222222] text-[#F6D978] text-[10px] font-bold uppercase tracking-wider">
                        <i data-lucide="shield" class="w-3 h-3"></i> Admin
                      </span>
                    ` : ''}
                  </div>
                  <p class="text-xs font-semibold text-[#858585]">@${escapeHtml(profile.username)}${profile.location ? ` · ${escapeHtml(profile.location)}` : ''}${profile.joinDate ? ` · Joined ${escapeHtml(profile.joinDate)}` : ''}</p>
                  ${profile.bio ? `<p class="text-sm text-[#555555] mt-1.5 max-w-xl">${escapeHtml(profile.bio)}</p>` : ''}
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-2">
                ${isOwn ? `
                  ${isAdminUser() ? (() => {
                    const openCnt = state.reports.filter((r) => r.status === 'open').length;
                    return `<button type="button" onclick="window.Sensoory.navigate('moderation')" class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#FDF7DF] border border-[#F6D978] hover:border-[#222222] text-[#6A5308] text-xs font-bold transition"><i data-lucide="shield" class="w-3.5 h-3.5"></i> Admin Queue${openCnt > 0 ? ` (${openCnt})` : ''}</button>`;
                  })() : ''}
                  <button type="button" onclick="window.Sensoory.openReviewModal()" class="px-4 py-2 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] text-xs font-display font-bold transition">+ Log Entry</button>
                  <button type="button" onclick="window.Sensoory.openEditProfileModal()" class="px-4 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] hover:border-[#222222] text-xs font-semibold text-[#222222]">Edit Profile</button>
                  <button type="button" onclick="window.Sensoory.signOutUser()" class="px-4 py-2 rounded-xl bg-[#222222] text-white text-xs font-semibold hover:bg-black">Sign Out</button>
                ` : `
                  <button type="button" onclick="window.Sensoory.toggleFollowUser('${profile.id}')" class="px-5 py-2.5 rounded-xl font-display font-bold text-xs transition ${isFollowing ? 'bg-[#EAE8E1] text-[#222222]' : 'bg-[#F6D978] hover:bg-[#EBC858] text-[#222222]'}">
                    ${isFollowing ? 'Following ✓' : '+ Follow'}
                  </button>
                `}
              </div>
            </div>

            ${(!isOwn && isAdminUser()) ? `
              <div class="rounded-2xl bg-[#FDF7DF] border border-[#F6D978] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div class="flex flex-wrap items-center gap-2 text-[#6A5308]">
                  <span class="font-bold uppercase text-[10px] px-2 py-0.5 rounded-full bg-[#222222] text-[#F6D978]">Admin View</span>
                  <span>UID: <code class="font-mono text-[11px]">${escapeHtml(profile.id.slice(0, 10))}…</code></span>
                  ${profile.email ? `<span>· ${escapeHtml(profile.email)}</span>` : ''}
                </div>
                <button type="button" onclick="window.Sensoory.navigate('moderation')" class="font-bold text-[#222222] underline">Open Admin Queue →</button>
              </div>
            ` : ''}

            <!-- Reconciled Real Counts -->
            <div class="grid grid-cols-3 sm:grid-cols-5 gap-3 pt-5 border-t border-[#EAE8E1]">
              <button type="button" onclick="window.Sensoory.setProfileTab('tried')" class="bg-[#FAF9F5] hover:bg-[#FDF7DF] rounded-2xl p-3 text-center border border-[#EAE8E1] transition">
                <p class="font-display font-extrabold text-xl text-[#222222]">${stats.triedCount}</p>
                <p class="text-[11px] text-[#858585] font-medium">Tried</p>
              </button>
              <button type="button" onclick="window.Sensoory.setProfileTab('reviews')" class="bg-[#FAF9F5] hover:bg-[#FDF7DF] rounded-2xl p-3 text-center border border-[#EAE8E1] transition">
                <p class="font-display font-extrabold text-xl text-[#222222]">${myReviews.length}</p>
                <p class="text-[11px] text-[#858585] font-medium">Reviews</p>
              </button>
              <button type="button" onclick="window.Sensoory.setProfileTab('lists')" class="bg-[#FAF9F5] hover:bg-[#FDF7DF] rounded-2xl p-3 text-center border border-[#EAE8E1] transition">
                <p class="font-display font-extrabold text-xl text-[#222222]">${myLists.length}</p>
                <p class="text-[11px] text-[#858585] font-medium">Lists</p>
              </button>
              <button type="button" onclick="window.Sensoory.setProfileTab('followers')" class="bg-[#FAF9F5] hover:bg-[#FDF7DF] rounded-2xl p-3 text-center border border-[#EAE8E1] transition">
                <p class="font-display font-extrabold text-xl text-[#222222]">${followers.length}</p>
                <p class="text-[11px] text-[#858585] font-medium">Followers</p>
              </button>
              <button type="button" onclick="window.Sensoory.setProfileTab('following')" class="bg-[#FAF9F5] hover:bg-[#FDF7DF] rounded-2xl p-3 text-center border border-[#EAE8E1] transition">
                <p class="font-display font-extrabold text-xl text-[#222222]">${followingUsers.length}</p>
                <p class="text-[11px] text-[#858585] font-medium">Following</p>
              </button>
            </div>

            <!-- P1.2, Favourite Four Showcase -->
            <div class="pt-5 border-t border-[#EAE8E1]">
              <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 class="text-xs font-bold uppercase tracking-wider text-[#858585]">Favourite Four</h2>
                <div class="flex items-center gap-2">
                  ${favFourExps.length > 0 ? `
                    <button type="button" onclick="window.Sensoory.openShareCardModal('favourite-four', '${profile.id}')" class="inline-flex items-center gap-1 text-xs font-semibold text-[#6A5308] hover:underline">
                      <i data-lucide="share-2" class="w-3.5 h-3.5"></i>
                      Share Card
                    </button>
                  ` : ''}
                  ${isOwn ? `<button type="button" onclick="window.Sensoory.openFavouriteFourModal()" class="text-xs font-bold text-[#222222] underline">${favFourExps.length > 0 ? 'Edit Favourite Four' : '+ Choose Favourite Four'}</button>` : ''}
                </div>
              </div>

              ${favFourExps.length === 0 ? `
                <div class="rounded-2xl border-2 border-dashed border-[#EAE8E1] bg-[#FAF9F5] p-6 text-center">
                  <p class="text-xs font-semibold text-[#222222]">${isOwn ? 'Pin your 4 signature human experiences' : `@${escapeHtml(profile.username)} hasn't chosen their Favourite Four yet.`}</p>
                  ${isOwn ? `<button type="button" onclick="window.Sensoory.openFavouriteFourModal()" class="mt-2.5 px-4 py-2 rounded-xl bg-[#F6D978] text-[#222222] font-display font-bold text-xs">Choose Favourite Four</button>` : ''}
                </div>
              ` : `
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  ${favFourExps.map((ex) => {
                    const mRec = getUserExpRecord(ex.id, profile.id);
                    return `
                      <article onclick="window.Sensoory.navigate('experience-detail', { experienceId: '${ex.id}' })" class="cursor-pointer group rounded-2xl border border-[#EAE8E1] hover:border-[#222222] overflow-hidden bg-[#FAF9F5] transition">
                        ${renderExperienceCover(ex, 'h-24')}
                        <div class="p-2.5">
                          <p class="font-display font-bold text-xs text-[#222222] line-clamp-2 leading-snug">${escapeHtml(ex.title)}</p>
                          ${mRec.rating ? `<p class="text-[11px] font-bold text-[#6A5308] mt-1">${mRec.rating.toFixed(1)}★</p>` : ''}
                        </div>
                      </article>
                    `;
                  }).join('')}
                </div>
              `}
            </div>
          </section>

          <!-- Profile Tabs (10 tabs, clean horizontal scroll) -->
          <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar chip-scroll-row bg-white p-1.5 rounded-2xl border border-[#EAE8E1] shadow-sm">
            ${tabs.map((t) => `
              <button type="button" onclick="window.Sensoory.setProfileTab('${t.id}')" class="shrink-0 whitespace-nowrap px-3.5 py-2 rounded-xl text-xs font-semibold transition ${
                state.profileTab === t.id ? 'bg-[#F6D978] text-[#222222] font-bold' : 'text-[#858585] hover:text-[#222222]'
              }">
                ${t.label}${t.count !== null ? ` <span class="opacity-70">(${t.count})</span>` : ''}
              </button>
            `).join('')}
          </div>

          <!-- Active Profile Tab Panel -->
          <section>
            ${state.profileTab === 'memories' ? renderMemoriesPanelHtml(isOwn) : state.profileTab === 'diary' ? `
              ${!diaryVisible ? `
                <div class="bg-white border border-[#EAE8E1] rounded-2xl p-8 text-center text-sm text-[#858585]">This member's diary is set to private.</div>
              ` : `
                <div class="space-y-4">
                  <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                    <div class="flex flex-wrap items-center gap-2">
                      <select onchange="window.Sensoory.setDiaryFilter('year', this.value)" class="px-2.5 py-1.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-semibold">
                        <option value="all" ${state.diaryYear === 'all' ? 'selected' : ''}>All years</option>
                        ${diaryYears.map((y) => `<option value="${y}" ${state.diaryYear === y ? 'selected' : ''}>${y}</option>`).join('')}
                      </select>
                      <select onchange="window.Sensoory.setDiaryFilter('rating', this.value)" class="px-2.5 py-1.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-semibold">
                        <option value="all" ${state.diaryRating === 'all' ? 'selected' : ''}>Any rating</option>
                        <option value="4" ${state.diaryRating === '4' ? 'selected' : ''}>4.0+ ★</option>
                        <option value="4.5" ${state.diaryRating === '4.5' ? 'selected' : ''}>4.5+ ★</option>
                        <option value="5" ${state.diaryRating === '5' ? 'selected' : ''}>5.0 ★</option>
                      </select>
                      <select onchange="window.Sensoory.setDiaryFilter('repeat', this.value)" class="px-2.5 py-1.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-semibold">
                        <option value="all" ${state.diaryRepeat === 'all' ? 'selected' : ''}>First time & Again</option>
                        <option value="first" ${state.diaryRepeat === 'first' ? 'selected' : ''}>First time only</option>
                        <option value="again" ${state.diaryRepeat === 'again' ? 'selected' : ''}>Again (repeats)</option>
                      </select>
                      <select onchange="window.Sensoory.setDiaryFilter('category', this.value)" class="px-2.5 py-1.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs font-semibold">
                        <option value="all" ${state.diaryCategory === 'all' ? 'selected' : ''}>All categories</option>
                        ${CATEGORIES.map((c) => `<option value="${escapeHtml(c)}" ${state.diaryCategory === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
                      </select>
                    </div>
                    ${isOwn ? `<button type="button" onclick="window.Sensoory.openReviewModal()" class="px-3.5 py-1.5 rounded-xl bg-[#F6D978] text-[#222222] font-display font-bold text-xs">+ Log to Diary</button>` : ''}
                  </div>

                  ${filteredDiary.length === 0 ? `
                    <div class="bg-white border border-[#EAE8E1] rounded-2xl p-10 text-center space-y-2">
                      <p class="font-display font-bold text-base text-[#222222]">No diary entries yet</p>
                      <p class="text-xs text-[#858585]">${isOwn ? 'Log any experience with a date to build your personal timeline of sensations.' : 'Nothing logged in this diary yet.'}</p>
                    </div>
                  ` : `
                    <div class="bg-white border border-[#EAE8E1] rounded-2xl divide-y divide-[#EAE8E1] overflow-hidden shadow-editorial">
                      ${filteredDiary.map((entry) => {
                        const ex = state.experiences.find((e) => e.id === resolveCanonicalExpId(entry.experienceId));
                        const dateObj = entry.dateExperienced ? new Date(entry.dateExperienced + 'T12:00:00') : new Date(entry.createdAt);
                        const mon = dateObj.toLocaleDateString('en-US', { month: 'short' });
                        const day = dateObj.getDate();
                        const yr = dateObj.getFullYear();
                        return `
                          <div class="p-4 flex items-center justify-between gap-4 hover:bg-[#FAF9F5] transition">
                            <div class="flex items-center gap-3.5 min-w-0">
                              <div class="w-12 text-center bg-[#FAF9F5] border border-[#EAE8E1] rounded-xl py-1.5 shrink-0">
                                <p class="text-[10px] font-bold uppercase text-[#858585]">${mon}</p>
                                <p class="font-display font-extrabold text-base text-[#222222] leading-none">${day}</p>
                                <p class="text-[9px] text-[#858585]">${yr}</p>
                              </div>
                              <div class="min-w-0">
                                <div class="flex flex-wrap items-center gap-1.5">
                                  <button type="button" onclick="window.Sensoory.navigate('experience-detail', { experienceId: '${ex?.id || entry.experienceId}' })" class="font-display font-bold text-sm text-[#222222] hover:underline truncate">${escapeHtml(ex?.title || 'Experience')}</button>
                                  ${entry.isRepeat ? `<span class="text-[10px] px-2 py-0.5 rounded-full bg-[#FDF7DF] text-[#6A5308] border border-[#F6D978] font-semibold">Again</span>` : `<span class="text-[10px] px-2 py-0.5 rounded-full bg-[#FAF9F5] text-[#858585] border border-[#EAE8E1]">First time</span>`}
                                  ${entry.isFavourite ? `<span class="text-rose-500 text-xs" title="Favourite">♥</span>` : ''}
                                </div>
                                <div class="flex items-center gap-2 mt-1">
                                  ${entry.rating ? `${renderStarsDisplay(entry.rating, 12, 'dy-' + entry.id)} <span class="text-xs font-bold text-[#222222]">${Number(entry.rating).toFixed(1)}</span>` : ''}
                                  ${entry.note ? `<span class="text-xs text-[#858585] truncate max-w-xs">· “${escapeHtml(entry.note)}”</span>` : ''}
                                </div>
                              </div>
                            </div>
                            ${isOwn ? `
                              <div class="flex items-center gap-2 shrink-0 text-xs">
                                <button type="button" onclick="window.Sensoory.editDiaryEntry('${entry.id}')" class="font-semibold text-[#222222] hover:underline">Edit</button>
                                <button type="button" onclick="window.Sensoory.deleteDiaryEntry('${entry.id}')" class="font-semibold text-red-600 hover:underline">Delete</button>
                              </div>
                            ` : ''}
                          </div>
                        `;
                      }).join('')}
                    </div>
                  `}
                </div>
              `}
            ` : state.profileTab === 'tried' ? `
              ${stats.triedIds.length === 0 ? `<div class="bg-white border border-[#EAE8E1] rounded-2xl p-8 text-center text-sm text-[#858585]">No tried experiences logged yet.</div>` : `
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  ${stats.triedIds.map((id) => state.experiences.find((e) => e.id === id)).filter(Boolean).map((e) => renderExperienceCard(e, true)).join('')}
                </div>
              `}
            ` : state.profileTab === 'want' ? `
              ${stats.wantIds.length === 0 ? `<div class="bg-white border border-[#EAE8E1] rounded-2xl p-8 text-center text-sm text-[#858585]">No experiences saved to Want to Try yet.</div>` : `
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  ${stats.wantIds.map((id) => state.experiences.find((e) => e.id === id)).filter(Boolean).map((e) => renderExperienceCard(e, true)).join('')}
                </div>
              `}
            ` : state.profileTab === 'favourites' ? `
              ${stats.favIds.length === 0 ? `<div class="bg-white border border-[#EAE8E1] rounded-2xl p-8 text-center text-sm text-[#858585]">No favourited experiences yet. Tap the heart on any experience you love.</div>` : `
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  ${stats.favIds.map((id) => state.experiences.find((e) => e.id === id)).filter(Boolean).map((e) => renderExperienceCard(e, true)).join('')}
                </div>
              `}
            ` : state.profileTab === 'reviews' ? `
              ${myReviews.length === 0 ? `<div class="bg-white border border-[#EAE8E1] rounded-2xl p-8 text-center text-sm text-[#858585]">No written reviews yet.</div>` : `
                <div class="space-y-4">
                  ${myReviews.map((rev) => {
                    const exp = state.experiences.find((e) => e.id === resolveCanonicalExpId(rev.experienceId));
                    return `
                      <article onclick="window.Sensoory.navigate('review-detail', { reviewId: '${rev.id}' })" class="cursor-pointer bg-white border border-[#EAE8E1] hover:border-[#222222] rounded-2xl p-5 shadow-sm transition">
                        <div class="flex items-center justify-between gap-2 mb-1.5">
                          <h3 class="font-display font-bold text-base text-[#222222]">${escapeHtml(exp?.title || 'Experience')}</h3>
                          <div class="flex items-center gap-2 shrink-0">
                            <span class="text-xs font-bold bg-[#FDF7DF] px-2.5 py-0.5 rounded-lg text-[#222222]">${Number(rev.rating).toFixed(1)} ★</span>
                            ${(isOwn || isAdminUser()) ? `<button type="button" onclick="event.stopPropagation(); window.Sensoory.deleteReview('${rev.id}')" class="text-[11px] font-bold text-red-600 hover:underline">Delete</button>` : ''}
                          </div>
                        </div>
                        ${rev.title ? `<p class="text-xs font-semibold text-[#6A5308] mb-1">${escapeHtml(rev.title)}</p>` : ''}
                        <p class="text-sm text-[#444444] line-clamp-3">${escapeHtml(rev.content)}</p>
                      </article>
                    `;
                  }).join('')}
                </div>
              `}
            ` : state.profileTab === 'lists' ? `
              ${myLists.length === 0 ? `<div class="bg-white border border-[#EAE8E1] rounded-2xl p-8 text-center text-sm text-[#858585]">No lists created yet.</div>` : `
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  ${myLists.map((lst) => `
                    <div onclick="window.Sensoory.navigate('list-detail', { listId: '${lst.id}' })" class="cursor-pointer bg-white border border-[#EAE8E1] hover:border-[#222222] rounded-2xl p-5 flex items-start justify-between gap-2 transition">
                      <div class="min-w-0">
                        <p class="font-display font-bold text-base text-[#222222] truncate">${escapeHtml(lst.title)}</p>
                        <p class="text-xs text-[#858585] mt-1">${pluralize((lst.experienceIds || []).length, 'experience')} · ${escapeHtml(lst.visibility)}</p>
                      </div>
                      ${(isOwn || isAdminUser()) ? `<button type="button" onclick="event.stopPropagation(); window.Sensoory.adminDeleteList('${lst.id}')" class="text-[11px] font-bold text-red-600 hover:underline shrink-0">Delete</button>` : ''}
                    </div>
                  `).join('')}
                </div>
              `}
            ` : state.profileTab === 'following' || state.profileTab === 'followers' ? `
              ${((state.profileTab === 'following' ? followingUsers : followers).length === 0) ? `
                <div class="bg-white border border-[#EAE8E1] rounded-2xl p-8 text-center text-sm text-[#858585]">
                  ${state.profileTab === 'following' ? 'Not following anyone yet.' : 'No followers yet.'}
                </div>
              ` : `
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  ${(state.profileTab === 'following' ? followingUsers : followers).map((u) => `
                    <button type="button" onclick="window.Sensoory.navigate('profile', { profileId: '${u.id}' })" class="flex items-center gap-3 p-4 rounded-2xl bg-white border border-[#EAE8E1] hover:border-[#222222] text-left transition">
                      ${renderUserAvatar(u, 'w-10 h-10', 'rounded-xl', 'text-xs')}
                      <div class="min-w-0">
                        <p class="text-sm font-bold text-[#222222] truncate">${escapeHtml(u.displayName || u.username)}</p>
                        <p class="text-xs text-[#858585] truncate">@${escapeHtml(u.username)}</p>
                      </div>
                    </button>
                  `).join('')}
                </div>
              `}
            ` : state.profileTab === 'stats' ? `
              <!-- P2.4, Personal Stats & Year in Sensations -->
              <div class="space-y-6">
                <div class="bg-[#222222] text-[#FAF9F5] rounded-3xl p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-editorial">
                  <div>
                    <span class="text-[11px] font-bold uppercase tracking-wider text-[#F6D978]">Year in Sensations · ${new Date().getFullYear()}</span>
                    <h2 class="font-display font-extrabold text-2xl sm:text-3xl mt-1">
                      ${stats.triedCount > 0 ? `${pluralize(stats.triedCount, 'experience')} felt & recorded` : 'Your annual recap starts with your first log'}
                    </h2>
                    <p class="text-xs sm:text-sm opacity-80 mt-1">
                      ${stats.triedCount > 0
                        ? `Avg rating ${stats.avgRating > 0 ? stats.avgRating.toFixed(1) + '★' : ', '}${stats.topCategory ? ` · Top theme: ${stats.topCategory}` : ''}${stats.topExperience ? ` · Highest memory: ${stats.topExperience.title}` : ''}`
                        : 'Rate or log a few experiences to generate your personalized Year in Sensations card.'}
                    </p>
                  </div>
                  <button type="button" onclick="window.Sensoory.openShareCardModal('year-in-sensations', '${profile.id}')" class="shrink-0 px-5 py-3 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">
                    Generate Recap Card
                  </button>
                </div>

                <div class="grid grid-cols-2 sm:grid-cols-4 gap-4">
                  <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4">
                    <p class="text-xs text-[#858585]">Average Rating Given</p>
                    <p class="font-display font-extrabold text-2xl text-[#222222] mt-1">${stats.avgRating > 0 ? stats.avgRating.toFixed(2) + ' ★' : ', '}</p>
                  </div>
                  <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4">
                    <p class="text-xs text-[#858585]">First-Times vs Repeats</p>
                    <p class="font-display font-extrabold text-2xl text-[#222222] mt-1">${stats.firstTimes} / ${stats.repeats}</p>
                  </div>
                  <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4">
                    <p class="text-xs text-[#858585]">Diary Entries</p>
                    <p class="font-display font-extrabold text-2xl text-[#222222] mt-1">${stats.diaryCount}</p>
                  </div>
                  <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4">
                    <p class="text-xs text-[#858585]">Written Reviews</p>
                    <p class="font-display font-extrabold text-2xl text-[#222222] mt-1">${stats.reviewsCount}</p>
                  </div>
                </div>

                <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div class="bg-white border border-[#EAE8E1] rounded-2xl p-5 space-y-3">
                    <h3 class="font-display font-bold text-sm uppercase tracking-wider text-[#858585]">Your Rating Distribution</h3>
                    <div class="h-24 flex items-end gap-1.5 bg-[#FAF9F5] p-3 rounded-xl border border-[#EAE8E1]">
                      ${stats.dist.map((cnt, idx) => {
                        const maxB = Math.max(1, ...stats.dist);
                        const pct = cnt === 0 ? 5 : Math.max(14, Math.round((cnt / maxB) * 100));
                        return `<div class="flex-1 h-full flex items-end" title="${((idx + 1) * 0.5).toFixed(1)}★: ${cnt}"><div class="w-full rounded-t ${cnt > 0 ? 'bg-[#F6D978]' : 'bg-[#EAE8E1]'}" style="height:${pct}%"></div></div>`;
                      }).join('')}
                    </div>
                  </div>

                  <div class="bg-white border border-[#EAE8E1] rounded-2xl p-5 space-y-3">
                    <h3 class="font-display font-bold text-sm uppercase tracking-wider text-[#858585]">Mood Balance & Top Themes</h3>
                    ${stats.topMoods.length === 0 ? `<p class="text-xs text-[#858585]">Mark experiences as Tried to see your mood breakdown.</p>` : `
                      <div class="flex flex-wrap gap-2">
                        ${stats.topMoods.map(([m, c]) => `<span class="px-3 py-1 rounded-full bg-[#FDF7DF] border border-[#F6D978] text-xs font-semibold text-[#6A5308] capitalize">${escapeHtml(m)} (${c})</span>`).join('')}
                      </div>
                      <div class="flex flex-wrap gap-1.5 pt-2">
                        ${stats.topTags.map(([t, c]) => `<span class="px-2.5 py-0.5 rounded-full bg-[#FAF9F5] border border-[#EAE8E1] text-[11px] text-[#555555]">#${escapeHtml(t)} (${c})</span>`).join('')}
                      </div>
                    `}
                  </div>
                </div>
              </div>
            ` : `
              <!-- Profile Activity Tab -->
              ${profileActivity.length === 0 ? `<div class="bg-white border border-[#EAE8E1] rounded-2xl p-8 text-center text-sm text-[#858585]">No public activity yet.</div>` : `
                <div class="space-y-3">
                  ${profileActivity.slice(0, 15).map((ev) => `
                    <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4 flex items-center justify-between gap-3">
                      <p class="text-xs text-[#444444]">
                        <strong class="text-[#222222]">${escapeHtml(ev.type.replace('_', ' '))}</strong> ·
                        ${ev.experienceId ? `<button type="button" onclick="window.Sensoory.navigate('experience-detail', { experienceId: '${resolveCanonicalExpId(ev.experienceId)}' })" class="font-bold text-[#222222] underline">${escapeHtml(ev.targetTitle)}</button>` : `<strong>${escapeHtml(ev.targetTitle)}</strong>`}
                        ${ev.rating ? ` (${Number(ev.rating).toFixed(1)}★)` : ''}
                      </p>
                      <span class="text-[11px] text-[#858585] shrink-0" title="${escapeHtml(formatExactDate(ev.createdAt))}">${formatRelativeTime(ev.createdAt)}</span>
                    </div>
                  `).join('')}
                </div>
              `}
            `}
          </section>

          ${renderNativeAppSettingsCard()}
        </div>
      `;
    }

    // P0.2, Public Guidelines, Safety & Privacy Page (#guidelines)
    function renderGuidelinesView() {
      return `
        <div class="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 pt-10 space-y-8 animate-view">
          <div>
            <span class="text-xs font-bold uppercase tracking-wider text-[#6A5308] bg-[#FDF7DF] px-3 py-1 rounded-full border border-[#F6D978]">Community Standards</span>
            <h1 class="font-display font-extrabold text-3xl sm:text-4xl text-[#222222] mt-3">Sensoory Guidelines, Safety & Privacy</h1>
            <p class="text-sm text-[#858585] mt-2 leading-relaxed">
              Sensoory is a shared archive for the human experiences that make people human. These principles keep our catalogue authentic, clean, and welcoming.
            </p>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-5">
            <section class="bg-white border border-[#EAE8E1] rounded-2xl p-6 space-y-2.5 shadow-editorial">
              <h2 class="font-display font-bold text-lg text-[#222222]">1. What counts as an experience?</h2>
              <p class="text-xs sm:text-sm text-[#555555] leading-relaxed">
                Any repeatable sensory moment, routine, food ritual, place-independent feeling, adventure, or life milestone that another human could try or recognize, from <em>Putting Your Hand in Rice</em> to <em>Watching a Thunderstorm from Indoors</em>. One canonical page per distinct experience; near-duplicates are merged without losing anyone's reviews.
              </p>
            </section>

            <section class="bg-white border border-[#EAE8E1] rounded-2xl p-6 space-y-2.5 shadow-editorial">
              <h2 class="font-display font-bold text-lg text-[#222222]">2. Honest review standards</h2>
              <p class="text-xs sm:text-sm text-[#555555] leading-relaxed">
                Describe what it genuinely felt like, temperature, sound, mood, or memory. Avoid hate speech, harassment, spam links, or personal attacks. Remember that a low-pleasure moment (like stepping on Lego) can still earn a vivid, funny, or reflective review.
              </p>
            </section>

            <section class="bg-white border border-[#EAE8E1] rounded-2xl p-6 space-y-2.5 shadow-editorial">
              <h2 class="font-display font-bold text-lg text-[#222222]">3. Data integrity & zero fake numbers</h2>
              <p class="text-xs sm:text-sm text-[#555555] leading-relaxed">
                Every average star score, distribution bar, Tried count, and review count on Sensoory is computed directly from real member entries. If an experience has 0 ratings, we show it honestly rather than inventing numbers.
              </p>
            </section>

            <section class="bg-white border border-[#EAE8E1] rounded-2xl p-6 space-y-2.5 shadow-editorial">
              <h2 class="font-display font-bold text-lg text-[#222222]">4. Reporting, safety & privacy</h2>
              <p class="text-xs sm:text-sm text-[#555555] leading-relaxed">
                Never encourage dangerous or illegal acts. Use the <strong>Report</strong> button on any experience or review to alert our admin team. You control your diary and list privacy inside <strong>Edit Profile</strong>, and you can export your full JSON journal at any time.
              </p>
            </section>
          </div>
        </div>
      `;
    }

    // P0.2, Strictly Admin-Only Moderation & Duplicate Queue (#moderation)
    function renderModerationView() {
      if (!isAdminUser()) {
        return `
          <div class="max-w-lg mx-auto px-4 pt-14 text-center animate-view">
            <div class="bg-white border border-[#EAE8E1] rounded-3xl p-8 shadow-editorial space-y-3">
              <div class="w-12 h-12 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] flex items-center justify-center mx-auto text-[#858585]">
                <i data-lucide="shield-alert" class="w-5 h-5"></i>
              </div>
              <h1 class="font-display font-bold text-xl text-[#222222]">Admin Access Required</h1>
              <div class="mt-3"><button type="button" onclick="window.Sensoory.openAdminBlogStudio()" class="px-4 py-2 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs shadow-sm">+ Open Weekly Blog Studio (SEO &amp; AEO)</button></div>
              <p class="text-xs text-[#858585]">Catalogue moderation and merge tools are restricted to the Sensoory administrator account.</p>
              <div class="flex justify-center gap-2 pt-2">
                <button type="button" onclick="window.Sensoory.navigate('guidelines')" class="px-4 py-2 rounded-xl bg-[#F6D978] text-[#222222] font-display font-bold text-xs">Read Community Guidelines</button>
                <button type="button" onclick="window.Sensoory.navigate('home')" class="px-4 py-2 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] text-xs font-semibold text-[#222222]">Go Home</button>
              </div>
            </div>
          </div>
        `;
      }

      const activeExps = state.experiences.filter(isPublicExperience);
      const pendingExps = state.experiences.filter((e) => e.status === 'pending');
      const removedExps = state.experiences.filter((e) => e.status === 'removed' || e.status === 'deleted');
      const validListsCount = state.lists.filter(isValidPublicList).length;
      const openReports = state.reports.filter((r) => r.status === 'open');
      const resolvedReports = state.reports.filter((r) => r.status === 'resolved');

      const filteredReports = state.reportFilter === 'open'
        ? openReports
        : state.reportFilter === 'resolved'
        ? resolvedReports
        : [...state.reports];
      filteredReports.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

      const renderReportCard = (rep) => {
        const isResolved = rep.status === 'resolved';
        const tType = rep.targetType || 'item';
        const canonicalTargetId = tType === 'experience' ? resolveCanonicalExpId(rep.targetId) : rep.targetId;
        const targetExp = tType === 'experience' ? state.experiences.find((e) => e.id === canonicalTargetId || e.id === rep.targetId) : null;
        const targetRev = tType === 'review' ? state.reviews.find((r) => r.id === rep.targetId) : null;
        const targetList = tType === 'list' ? state.lists.find((l) => l.id === rep.targetId) : null;
        const revExp = targetRev ? state.experiences.find((e) => e.id === resolveCanonicalExpId(targetRev.experienceId)) : null;

        let targetPreview = '';
        if (tType === 'experience') {
          if (targetExp) {
            const stLabel = (targetExp.status === 'removed' || targetExp.status === 'deleted')
              ? '<span class="px-2 py-0.5 rounded-full bg-red-50 text-red-600 border border-red-200 text-[10px] font-bold">REMOVED</span>'
              : targetExp.status === 'merged'
              ? '<span class="px-2 py-0.5 rounded-full bg-[#FAF9F5] text-[#858585] border border-[#EAE8E1] text-[10px] font-bold">MERGED</span>'
              : targetExp.status === 'pending'
              ? '<span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold">PENDING</span>'
              : '<span class="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">LIVE</span>';
            targetPreview = `
              <div class="flex items-center gap-3 p-2.5 rounded-xl bg-white border border-[#EAE8E1]">
                <div class="w-16 h-11 rounded-lg overflow-hidden border border-[#EAE8E1] shrink-0">${renderExperienceCover(targetExp, 'h-11')}</div>
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <p class="text-xs font-bold text-[#222222] truncate">${escapeHtml(targetExp.title)}</p>
                    ${stLabel}
                  </div>
                  <p class="text-[11px] text-[#858585] line-clamp-1 mt-0.5">${escapeHtml(targetExp.description)}</p>
                </div>
              </div>
            `;
          } else {
            targetPreview = `<p class="text-[11px] text-[#858585] italic bg-white border border-[#EAE8E1] rounded-xl px-3 py-2">Target experience no longer exists in the database (${escapeHtml(rep.label || rep.targetId)}).</p>`;
          }
        } else if (tType === 'review') {
          if (targetRev) {
            targetPreview = `
              <div class="p-3 rounded-xl bg-white border border-[#EAE8E1] space-y-1">
                <p class="text-[11px] font-bold text-[#222222]">@${escapeHtml(targetRev.username)} rated ${Number(targetRev.rating).toFixed(1)}★ ${revExp ? `on "${escapeHtml(revExp.title)}"` : ''}</p>
                <p class="text-xs text-[#444444] line-clamp-3">“${escapeHtml(targetRev.content)}”</p>
              </div>
            `;
          } else {
            targetPreview = `<p class="text-[11px] text-[#858585] italic bg-white border border-[#EAE8E1] rounded-xl px-3 py-2">Reported review has already been deleted.</p>`;
          }
        } else if (tType === 'list') {
          if (targetList) {
            targetPreview = `
              <div class="p-3 rounded-xl bg-white border border-[#EAE8E1] space-y-0.5">
                <p class="text-xs font-bold text-[#222222]">${escapeHtml(targetList.title)} <span class="font-normal text-[#858585]">by @${escapeHtml(targetList.username)} · ${pluralize((targetList.experienceIds || []).length, 'item')} · ${escapeHtml(targetList.visibility)}</span></p>
                ${targetList.description ? `<p class="text-[11px] text-[#555555] line-clamp-2">${escapeHtml(targetList.description)}</p>` : ''}
              </div>
            `;
          } else {
            targetPreview = `<p class="text-[11px] text-[#858585] italic bg-white border border-[#EAE8E1] rounded-xl px-3 py-2">Reported list has already been removed.</p>`;
          }
        }

        return `
          <div class="p-4 rounded-2xl bg-[#FAF9F5] border ${isResolved ? 'border-[#EAE8E1] opacity-90' : 'border-[#F6D978]'} space-y-3">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="space-y-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="px-2 py-0.5 rounded-md bg-[#222222] text-[#F6D978] text-[10px] font-bold uppercase">${escapeHtml(tType)}</span>
                  <span class="text-xs font-bold text-[#222222]">${escapeHtml(rep.reason)}</span>
                  <span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${isResolved ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-100 text-amber-800'}">${escapeHtml(rep.status || 'open')}</span>
                </div>
                <p class="text-[11px] text-[#858585]">Reported by <strong>@${escapeHtml(rep.reportedByUsername || 'member')}</strong> · ${formatRelativeTime(rep.createdAt)} (${formatExactDate(rep.createdAt)})</p>
              </div>
              <button type="button" onclick="window.Sensoory.deleteReport('${rep.id}')" class="p-1.5 rounded-lg border border-[#EAE8E1] bg-white hover:bg-red-50 text-[#858585] hover:text-red-600 transition" title="Delete report record" aria-label="Delete report">
                <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
              </button>
            </div>

            ${rep.note ? `<p class="text-xs text-[#333333] bg-white border border-[#EAE8E1] rounded-xl px-3 py-2 italic">User note: “${escapeHtml(rep.note)}”</p>` : ''}
            ${targetPreview}
            ${rep.resolutionNote ? `<p class="text-[11px] font-semibold text-emerald-700">✓ ${escapeHtml(rep.resolutionNote)}${rep.resolvedBy ? `, by @${escapeHtml(rep.resolvedBy)}` : ''}</p>` : ''}

            <div class="flex flex-wrap items-center gap-1.5 pt-1">
              ${!isResolved ? `
                ${tType === 'experience' && targetExp ? `
                  <button type="button" onclick="window.Sensoory.navigate('experience-detail', { experienceId: '${targetExp.id}' })" class="px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]">Open Page</button>
                  <button type="button" onclick="window.Sensoory.openAdminEditExperienceModal('${targetExp.id}', '${rep.id}')" class="px-3 py-1.5 rounded-lg bg-[#F6D978] hover:bg-[#EBC858] text-xs font-bold text-[#222222]">Edit</button>
                  <button type="button" onclick="window.Sensoory.openMergeModal('${targetExp.id}', '${rep.id}')" class="px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]">Merge</button>
                  ${(targetExp.status === 'removed' || targetExp.status === 'deleted')
                    ? `<button type="button" onclick="window.Sensoory.restoreExperience('${targetExp.id}', '${rep.id}')" class="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold">Restore</button>`
                    : `<button type="button" onclick="window.Sensoory.openRemoveExperienceModal('${targetExp.id}', '${rep.id}')" class="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold">Remove</button>`
                  }
                ` : ''}
                ${tType === 'review' && targetRev ? `
                  <button type="button" onclick="window.Sensoory.navigate('review-detail', { reviewId: '${targetRev.id}' })" class="px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]">Open Review</button>
                  <button type="button" onclick="window.Sensoory.deleteReview('${targetRev.id}', '${rep.id}')" class="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold">Delete Review</button>
                ` : ''}
                ${tType === 'list' && targetList ? `
                  <button type="button" onclick="window.Sensoory.navigate('list-detail', { listId: '${targetList.id}' })" class="px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]">Open List</button>
                  <button type="button" onclick="window.Sensoory.openAdminEditListModal('${targetList.id}')" class="px-3 py-1.5 rounded-lg bg-[#F6D978] hover:bg-[#EBC858] text-xs font-bold text-[#222222]">Edit List</button>
                  <button type="button" onclick="window.Sensoory.adminDeleteList('${targetList.id}', '${rep.id}')" class="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold">Remove List</button>
                ` : ''}
                <button type="button" onclick="window.Sensoory.dismissReport('${rep.id}')" class="ml-auto px-3 py-1.5 rounded-lg bg-[#222222] hover:bg-black text-white text-xs font-semibold">Keep & Dismiss</button>
              ` : `
                ${tType === 'experience' && targetExp ? `
                  <button type="button" onclick="window.Sensoory.navigate('experience-detail', { experienceId: '${targetExp.id}' })" class="px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] text-xs font-semibold text-[#222222]">Open Page</button>
                  ${(targetExp.status === 'removed' || targetExp.status === 'deleted') ? `<button type="button" onclick="window.Sensoory.restoreExperience('${targetExp.id}')" class="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold">Restore Experience</button>` : ''}
                ` : ''}
                <button type="button" onclick="window.Sensoory.reopenReport('${rep.id}')" class="ml-auto px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] hover:border-[#222222] text-xs font-semibold text-[#222222]">Reopen</button>
              `}
            </div>
          </div>
        `;
      };

      return `
        <div class="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-8 animate-view">
          <div class="flex flex-wrap items-end justify-between gap-3">
            <div>
              <span class="inline-flex items-center gap-1 text-xs font-bold uppercase tracking-wider text-[#F6D978] bg-[#222222] px-3 py-1 rounded-full">
                <i data-lucide="shield" class="w-3.5 h-3.5"></i> Private Admin Dashboard
              </span>
              <h1 class="font-display font-extrabold text-3xl text-[#222222] mt-2">Moderation & Canonical Queue</h1>
              <p class="text-xs text-[#858585] mt-1">Signed in as <strong>${escapeHtml(state.user?.email || 'admin')}</strong>, sole administrator.</p>
            </div>
            <button type="button" onclick="window.Sensoory.openAddExperienceModal()" class="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">
              <i data-lucide="plus" class="w-4 h-4"></i> Add Experience
            </button>
          </div>

          <div class="grid grid-cols-2 sm:grid-cols-6 gap-3">
            <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4"><p class="text-[11px] text-[#858585]">Live Experiences</p><p class="font-display font-extrabold text-2xl text-[#222222] mt-1">${activeExps.length}</p></div>
            <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4"><p class="text-[11px] text-[#858585]">Pending Queue</p><p class="font-display font-extrabold text-2xl text-[#222222] mt-1">${pendingExps.length}</p></div>
            <div class="bg-white border ${openReports.length > 0 ? 'border-amber-300' : 'border-[#EAE8E1]'} rounded-2xl p-4"><p class="text-[11px] text-[#858585]">Open Reports</p><p class="font-display font-extrabold text-2xl ${openReports.length > 0 ? 'text-amber-700' : 'text-[#222222]'} mt-1">${openReports.length}</p></div>
            <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4"><p class="text-[11px] text-[#858585]">Removed</p><p class="font-display font-extrabold text-2xl text-[#222222] mt-1">${removedExps.length}</p></div>
            <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4"><p class="text-[11px] text-[#858585]">Real Reviews</p><p class="font-display font-extrabold text-2xl text-[#222222] mt-1">${state.reviews.length}</p></div>
            <div class="bg-white border border-[#EAE8E1] rounded-2xl p-4"><p class="text-[11px] text-[#858585]">Valid Lists</p><p class="font-display font-extrabold text-2xl text-[#222222] mt-1">${validListsCount}</p></div>
          </div>

          <!-- Actionable Community Reports -->
          <div class="bg-white border border-[#EAE8E1] rounded-2xl p-6 space-y-4 shadow-editorial">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <h2 class="font-display font-bold text-lg text-[#222222]">Community Reports</h2>
              <div class="flex items-center gap-1 bg-[#FAF9F5] p-1 rounded-xl border border-[#EAE8E1]">
                ${[
                  { id: 'open', label: `Open (${openReports.length})` },
                  { id: 'resolved', label: `Resolved (${resolvedReports.length})` },
                  { id: 'all', label: `All (${state.reports.length})` }
                ].map((t) => `
                  <button type="button" onclick="window.Sensoory.setReportFilter('${t.id}')" class="px-3 py-1 rounded-lg text-xs font-semibold transition ${state.reportFilter === t.id ? 'bg-[#F6D978] text-[#222222] font-bold' : 'text-[#858585] hover:text-[#222222]'}">${t.label}</button>
                `).join('')}
              </div>
            </div>
            ${filteredReports.length === 0 ? `<p class="text-xs text-[#858585] py-4 text-center">No ${state.reportFilter === 'all' ? '' : state.reportFilter + ' '}reports right now.</p>` : `
              <div class="space-y-3">
                ${filteredReports.map(renderReportCard).join('')}
              </div>
            `}
          </div>

          <!-- Pending Suggestions Queue -->
          <div class="bg-white border border-[#EAE8E1] rounded-2xl p-6 space-y-3 shadow-editorial">
            <h2 class="font-display font-bold text-lg text-[#222222]">Pending Experience Suggestions (${pendingExps.length})</h2>
            ${pendingExps.length === 0 ? `<p class="text-xs text-[#858585]">No pending experience suggestions right now.</p>` : pendingExps.map((pe) => `
              <div class="p-3.5 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p class="text-sm font-bold text-[#222222]">${escapeHtml(pe.title)}</p>
                  <p class="text-xs text-[#555555]">${escapeHtml(pe.description)}</p>
                  <p class="text-[11px] text-[#858585] mt-0.5">Suggested by @${escapeHtml(pe.createdBy)}</p>
                </div>
                <div class="flex flex-wrap items-center gap-2 shrink-0">
                  <button type="button" onclick="window.Sensoory.openAdminEditExperienceModal('${pe.id}')" class="px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] text-[#222222] font-semibold text-xs">Edit</button>
                  <button type="button" onclick="window.Sensoory.approveExperience('${pe.id}')" class="px-3 py-1.5 rounded-lg bg-[#F6D978] text-[#222222] font-bold text-xs">Approve</button>
                  <button type="button" onclick="window.Sensoory.rejectExperience('${pe.id}')" class="px-3 py-1.5 rounded-lg bg-red-50 border border-red-200 text-red-600 font-bold text-xs">Reject</button>
                </div>
              </div>
            `).join('')}
          </div>

          <!-- Removed Experiences (Restore anytime) -->
          <div class="bg-white border border-[#EAE8E1] rounded-2xl p-6 space-y-3 shadow-editorial">
            <h2 class="font-display font-bold text-lg text-[#222222]">Removed Experiences (${removedExps.length})</h2>
            <p class="text-xs text-[#858585]">Hidden from all public pages, search, and lists. Restore any entry in one click.</p>
            ${removedExps.length === 0 ? `<p class="text-xs text-[#858585]">No removed experiences.</p>` : removedExps.map((re) => `
              <div class="p-3.5 rounded-xl bg-red-50 border border-red-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div class="min-w-0">
                  <p class="text-sm font-bold text-[#222222] truncate">${escapeHtml(re.title)}</p>
                  <p class="text-[11px] text-[#555555]">${re.removedReason ? `Reason: ${escapeHtml(re.removedReason)} · ` : ''}${re.removedBy ? `by @${escapeHtml(re.removedBy)}` : ''}${re.removedAt ? ` · ${formatExactDate(re.removedAt)}` : ''}</p>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                  <button type="button" onclick="window.Sensoory.navigate('experience-detail', { experienceId: '${re.id}' })" class="px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] text-xs font-semibold text-[#222222]">View</button>
                  <button type="button" onclick="window.Sensoory.restoreExperience('${re.id}')" class="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold">Restore</button>
                </div>
              </div>
            `).join('')}
          </div>

          <!-- Duplicate Merge Tool -->
          <div class="bg-white border border-[#EAE8E1] rounded-2xl p-6 space-y-4 shadow-editorial">
            <h2 class="font-display font-bold text-lg text-[#222222]">Merge Duplicate Experiences</h2>
            <p class="text-xs text-[#858585]">Moves ratings, reviews, diary logs, and list entries to the canonical entry, redirects old URLs, and writes an audit record.</p>
            <form id="merge-form" class="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <div>
                <label class="block text-xs font-semibold text-[#222222] mb-1">Duplicate Entry (to retire)</label>
                <select id="merge-source" class="w-full px-3 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs">
                  ${activeExps.map((e) => `<option value="${e.id}">${escapeHtml(e.title)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="block text-xs font-semibold text-[#222222] mb-1">Canonical Target (to keep)</label>
                <select id="merge-target" class="w-full px-3 py-2.5 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] text-xs">
                  ${activeExps.map((e, idx) => `<option value="${e.id}" ${idx === 1 ? 'selected' : ''}>${escapeHtml(e.title)}</option>`).join('')}
                </select>
              </div>
              <button type="submit" class="px-5 py-2.5 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-xs">Merge Entries</button>
            </form>
          </div>

          <!-- Audit Log -->
          <div class="bg-white border border-[#EAE8E1] rounded-2xl p-6 space-y-2.5">
            <h2 class="font-display font-bold text-base text-[#222222]">Audit Log (${state.auditLogs.length})</h2>
            ${state.auditLogs.length === 0 ? `<p class="text-xs text-[#858585]">No admin actions recorded yet.</p>` : [...state.auditLogs].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 25).map((log) => `
              <div class="text-xs flex items-center justify-between gap-2 py-1.5 border-b border-[#EAE8E1] last:border-0">
                <span class="text-[#444444]"><strong>@${escapeHtml(log.actor)}</strong> · ${escapeHtml(log.action)}: ${escapeHtml(log.detail)}</span>
                <span class="text-[10px] text-[#858585] shrink-0">${formatExactDate(log.createdAt)}</span>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }

    // =========================================================================
    // 11. MAIN RENDER LOOP & EVENT BINDING
    // =========================================================================
    function render() {
      const appEl = document.getElementById('app');
      if (!appEl) return;

      updatePageMeta();

      let mainContent = '';
      switch (state.route) {
        case 'experiences':
          mainContent = renderDiscoverOrExperiencesView();
          break;
        case 'experience-detail':
          mainContent = renderExperienceDetailView();
          break;
        case 'review-detail':
          mainContent = renderReviewDetailView();
          break;
        case 'lists':
          mainContent = renderListsView();
          break;
        case 'list-detail':
          mainContent = renderListDetailView();
          break;
        case 'showdowns':
          mainContent = renderShowdownsView();
          break;
        case 'members':
          mainContent = renderMembersView();
          break;
        case 'activity':
          mainContent = renderActivityView();
          break;
        case 'profile':
          mainContent = renderProfileView();
          break;
        case 'guidelines':
          mainContent = renderGuidelinesView();
          break;
        case 'moderation':
          mainContent = renderModerationView();
          break;
        case 'contact':
          mainContent = renderContactView();
          break;
        case 'blog':
          mainContent = renderBlogIndexView();
          break;
        case 'blog-detail':
          mainContent = renderBlogPostView();
          break;
        case 'calendar':
          mainContent = renderCalendarView();
          break;
        case 'discover':
          mainContent = renderDiscoverHubView();
          break;
        case 'country-detail':
          mainContent = renderCountryDetailView();
          break;
        case 'home':
        default:
          mainContent = renderHomeView();
          break;
      }

      const offlineBannerHtml = state.isOffline ? `
        <div id="sensoory-offline-banner" role="status" class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-3">
          <div class="px-3.5 py-2 rounded-2xl bg-[#FDF7DF] border border-[#F6D978] text-xs font-medium text-[#6A5308] flex items-center justify-between gap-2">
            <span>Offline mode: browsing saved Sensoory content. Changes sync once back online.</span>
          </div>
        </div>
      ` : '';

      appEl.innerHTML = `
        ${renderHeader()}
        ${offlineBannerHtml}
        <main class="flex-1">${mainContent}</main>
        ${renderFooter()}
        ${renderMobileBottomNav()}
        ${state.route === 'blog-detail' ? renderStoryAudioStickyBar() : ''}
      `;

      renderGuestSaveBar();
      lucide.createIcons();
      hideNativeSplash();
      finishBootShell();
      initScrollReveal();
      if (state.route === 'blog-detail') {
        syncStoryAudioUi();
      }

      const mergeForm = document.getElementById('merge-form');
      if (mergeForm) {
        mergeForm.onsubmit = async (e) => {
          e.preventDefault();
          if (!isAdminUser()) { showToast('Admin role required', 'error'); return; }
          const srcId = document.getElementById('merge-source').value;
          const tgtId = document.getElementById('merge-target').value;
          if (srcId === tgtId) { showToast('Choose two different experiences to merge', 'error'); return; }

          await performExperienceMerge(srcId, tgtId);
        };
      }
    }

    // =========================================================================
    // 12. PUBLIC CONTROLLER (window.Sensoory)
    // =========================================================================
    window.Sensoory = {
      navigate,
      handleLink(event, route, params = {}) {
        if (event && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (typeof event.button === 'number' && event.button !== 0))) {
          return;
        }
        if (event) {
          event.preventDefault();
          event.stopPropagation();
        }
        navigate(route, params);
      },
      closeMemberProfile,
      closeModal,
      openAuthModal,
      openReviewModal,
      openAddExperienceModal,
      openAddToListModal,
      openCreateListModal,
      openFavouriteFourModal,
      openOnboardingModal,
      openGuidedFirstRun,
      changeCalendarMonth(delta) {
        let m = state.calendarMonth + delta;
        let y = state.calendarYear;
        if (m < 0) { m = 11; y--; }
        if (m > 11) { m = 0; y++; }
        state.calendarMonth = m;
        state.calendarYear = y;
        render();
      },
      jumpCalendarToday() {
        const now = new Date();
        state.calendarYear = now.getFullYear();
        state.calendarMonth = now.getMonth();
        render();
      },
      openCalendarDayModal,
      openPlusSheet,
      openCustomExperienceModal,
      openAdminBlogStudio,
      toggleStoryAudio,
      playStoryAudio,
      pauseStoryAudio,
      stopStoryAudio() { stopStoryAudio({ trackEvent: true }); },
      restartStoryAudio,
      setStoryAudioSpeed,
      getStoryAudioPlan(slug) {
        const post = typeof slug === 'object' && slug !== null ? slug : findStoryPostBySlug(slug);
        return post ? buildStoryNarrationPlan(post) : null;
      },
      getStoryAudioState() {
        return {
          slug: storyAudio.slug,
          status: storyAudio.status,
          speed: storyAudio.speed,
          currentIndex: storyAudio.currentIndex,
          totalChunks: storyAudio.chunks.length,
          voiceName: storyAudio.preferredVoice ? storyAudio.preferredVoice.name : null,
          voiceLang: storyAudio.preferredVoice ? storyAudio.preferredVoice.lang : null,
          supported: isSpeechSynthesisSupported()
        };
      },
      getRuntimeDiagnostics() {
        return {
          firebaseReady,
          firebaseOfflineMode,
          firebasePersistenceEnabled,
          firebaseCacheMode,
          firestoreWipeCount,
          activeSessionUid: lastSignedInUid,
          nativeCapacitor: isNativeCapacitorRuntime(),
          seedDataLoaded,
          localIcons: Boolean(window.lucide && window.lucide.__sensooryLocal)
        };
      },
      getMotionDiagnostics() {
        return {
          ...motionDiagnostics,
          reducedMotion: prefersReducedMotion(),
          reducedTransparency: document.documentElement.classList.contains('sensoory-reduce-transparency')
        };
      },
      openHowItWorks() {
        const target = document.getElementById('how-it-works');
        if (window.innerWidth >= 640 && target) {
          const y = target.getBoundingClientRect().top + window.scrollY - 80;
          window.scrollTo({ top: Math.max(0, y), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
          return;
        }
        const root = document.getElementById('modal-root');
        if (!root) return;
        root.innerHTML = `
          <div class="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-[#222222]/45 backdrop-blur-sm" onclick="if(event.target===this) window.Sensoory.closeModal()">
            <div class="bg-white rounded-t-3xl sm:rounded-3xl max-w-md w-full p-6 shadow-float border border-[#EAE8E1] space-y-5">
              <div class="flex items-center justify-between">
                <h3 class="font-display font-extrabold text-xl text-[#222222]">How Sensoory works</h3>
                <button type="button" onclick="window.Sensoory.closeModal()" class="text-xs font-semibold text-[#858585] hover:text-[#222222] px-2 py-1">Close</button>
              </div>
              <ol class="space-y-3 text-sm text-[#555555]">
                <li class="flex gap-3"><span class="w-6 h-6 shrink-0 rounded-full bg-[#F6D978] text-[#222222] font-bold text-xs flex items-center justify-center">1</span><span><strong class="text-[#222222]">Check in today.</strong> Tap how you feel in one second. It saves privately to your mood calendar.</span></li>
                <li class="flex gap-3"><span class="w-6 h-6 shrink-0 rounded-full bg-[#F6D978] text-[#222222] font-bold text-xs flex items-center justify-center">2</span><span><strong class="text-[#222222]">Rate small moments.</strong> Give everyday feelings 1 to 5 stars and keep short notes for yourself.</span></li>
                <li class="flex gap-3"><span class="w-6 h-6 shrink-0 rounded-full bg-[#F6D978] text-[#222222] font-bold text-xs flex items-center justify-center">3</span><span><strong class="text-[#222222]">Build your bank of positivity.</strong> Revisit your favourite feelings and memories anytime.</span></li>
              </ol>
              <button type="button" onclick="window.Sensoory.closeModal(); window.Sensoory.openGuidedFirstRun();" class="w-full py-3 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] text-[#222222] font-display font-bold text-sm transition">Try rating a feeling</button>
            </div>
          </div>
        `;
      },
      saveTodayMood(id, emoji, label, dateKey = null) {
        try {
          const _d = new Date();
          const localKey = `${_d.getFullYear()}-${String(_d.getMonth() + 1).padStart(2, '0')}-${String(_d.getDate()).padStart(2, '0')}`;
          const key = dateKey || localKey;
          const cal = getMoodCalendarData();
          const prevNote = cal[key]?.note || '';
          cal[key] = { id, emoji, label, note: prevNote, updatedAt: Date.now() };
          persistMoodCalendarData(cal);
          triggerHaptic('selection');
          motionDiagnostics.lastMoodAnimId = id;
          // In-place DOM update: zero scroll jump, zero layout shift, instant & non-blocking
          document.querySelectorAll('[data-mood-chip]').forEach((btn) => {
            const active = btn.dataset.moodChip === id;
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            btn.classList.toggle('bg-[#F6D978]', active);
            btn.classList.toggle('border-[#222222]', active);
            btn.classList.toggle('bg-[#FAF9F5]', !active);
            btn.classList.toggle('border-[#EAE8E1]', !active);
            const chk = btn.querySelector('[data-mood-check]');
            if (chk) chk.classList.toggle('hidden', !active);
            if (active) {
              replayMotionClass(btn, 'sensoory-mood-ripple', 460);
              const em = btn.querySelector('[data-mood-emoji]');
              if (em) replayMotionClass(em, 'sensoory-emoji-pop', 400);
            }
          });
          const savedEl = document.getElementById('today-mood-saved');
          if (savedEl) {
            savedEl.textContent = 'Saved privately: ' + emoji + ' ' + label;
            replayMotionClass(savedEl, 'sensoory-msg-enter', 300);
          }
          const prevEl = document.querySelector(`[data-preview-day="${key}"]`);
          if (prevEl) {
            prevEl.textContent = emoji;
            replayMotionClass(prevEl, 'sensoory-emoji-pop', 400);
          }
          const calDayEmoji = document.querySelector(`[data-cal-day="${key}"] [data-cal-emoji]`);
          if (calDayEmoji) {
            calDayEmoji.textContent = emoji;
            replayMotionClass(calDayEmoji, 'sensoory-emoji-pop', 400);
          }
          const affMap = {
            happy: 'Hold onto this bright feeling. Notice one small detail that made today good.',
            calm: 'Steady and quiet is a wonderful place to be. Let yourself linger here.',
            loved: 'Being cared for is worth remembering. You deserve every bit of that warmth.',
            excited: 'Enjoy the spark. Good energy is even better when you savor the moment.',
            grateful: 'Noticing what you appreciate turns an ordinary day into enough.',
            nostalgic: 'Old memories are proof that good moments stay with you.',
            tired: 'Rest is allowed. Small and quiet is more than enough today.',
            sad: 'You do not have to rush past feeling sad. Take today gently.',
            lonely: 'Feeling alone does not mean you are unlovable. Quiet space is okay.',
            anxious: 'Take one slow breath. You only need to handle the next small step.',
            angry: 'Strong feelings pass. It is okay to pause before doing anything next.',
            okay: 'An okay day is still a good day. Ordinary moments count too.'
          };
          const affEl = document.getElementById('gentle-affirmation-line');
          if (affEl && affMap[id]) {
            affEl.textContent = affMap[id];
            replayMotionClass(affEl, 'sensoory-msg-enter', 300);
          }
          showToast('Saved privately: ' + emoji + ' ' + label);
        } catch (e) {}
      },
      openAdminChatNotice() {
        showToast('Private admin chat thread requires Firestore rules deployed for supportThreads/{uid}. See report for exact rules.');
      },
      openReportModal,
      triggerDeviceImageUpload,
      removeDeviceImage,
      openStorageManagerModal,
      openAdminEditExperienceModal,
      openRemoveExperienceModal,
      openMergeModal,
      openAdminEditListModal,
      openTargetReportsModal,
      openShareCardModal,
      openShareMemoryModal,
      hideMemory(id) {
        const prefs = getMemoriesPrefs();
        if (!prefs.hiddenIds.includes(id)) prefs.hiddenIds.push(id);
        saveMemoriesPrefs(prefs);
        render();
        showToast('Memory hidden from On This Day.');
      },
      snoozeMemories(val) {
        const prefs = getMemoriesPrefs();
        if (val === 'clear') {
          prefs.snoozeUntil = '';
          showToast('Memories snooze cleared.');
        } else {
          const days = Number(val) || 7;
          const d = new Date(Date.now() + days * 86400000);
          prefs.snoozeUntil = d.toISOString().slice(0, 10);
          showToast(`Memories snoozed until ${prefs.snoozeUntil}.`);
        }
        saveMemoriesPrefs(prefs);
        render();
      },
      toggleMemoriesEnabled() {
        const prefs = getMemoriesPrefs();
        prefs.enabled = !prefs.enabled;
        saveMemoriesPrefs(prefs);
        render();
        showToast(prefs.enabled ? 'Memories turned on.' : 'Memories turned off.');
      },
      triggerSurpriseMe,
      toggleTried,
      toggleWantToTry,
      toggleFavourite,
      setExperienceRating,
      removeExperienceRating,
      toggleReviewLike,
      postComment,
      toggleFollowUser,
      toggleListLike,
      cloneList,
      voteShowdown,

      dismissGuestBar() {
        state.guestBarDismissed = true;
        renderGuestSaveBar();
      },

      async syncLiveUsersForSearch(rawQuery) {
        if (!firebaseReady) return;
        const handle = String(rawQuery || '').trim().replace(/^@+/, '').toLowerCase();
        if (handle.length < 2) return;
        try {
          const usersSnap = await getDocs(pubCol('users'));
          const map = { ...state.usersMap };
          let changed = false;
          usersSnap.docs.forEach((d) => {
            if (d.id.startsWith('member-')) return;
            const uData = d.data() || {};
            if (!map[d.id] || map[d.id].username !== uData.username) {
              map[d.id] = { id: d.id, ...uData };
              changed = true;
            }
          });
          if (changed) {
            state.usersMap = map;
            const dd = document.getElementById('global-search-dropdown');
            if (dd && state.searchFocused) dd.innerHTML = renderSearchDropdownHtml();
          }
        } catch (e) {}
      },

      setSearchFocus(focused) {
        state.searchFocused = focused;
        const dd = document.getElementById('global-search-dropdown');
        if (dd) dd.innerHTML = renderSearchDropdownHtml();
        if (focused && state.globalSearch.trim().length >= 2) {
          this.syncLiveUsersForSearch(state.globalSearch);
        }
      },

      handleGlobalSearchInput(val) {
        state.globalSearch = val;
        state.searchFocused = true;
        const dd = document.getElementById('global-search-dropdown');
        if (dd) dd.innerHTML = renderSearchDropdownHtml();
        this.syncLiveUsersForSearch(val);
      },

      clearGlobalSearch() {
        state.globalSearch = '';
        state.searchFocused = false;
        render();
      },

      submitHeaderSearchToArchive() {
        const q = state.globalSearch.trim();
        if (!q) return;
        if (q.startsWith('@')) {
          state.membersSearch = q;
          state.searchFocused = false;
          navigate('members');
          return;
        }
        state.archiveSearch = q;
        state.discoverVisibleCount = 36;
        state.searchFocused = false;
        navigate('experiences');
      },

      applySearchTerm(term) {
        state.globalSearch = term;
        state.searchFocused = true;
        const inp = document.getElementById('global-search-input');
        if (inp) { inp.value = term; inp.focus(); }
        const dd = document.getElementById('global-search-dropdown');
        if (dd) dd.innerHTML = renderSearchDropdownHtml();
      },

      setArchiveSearch(val) {
        state.archiveSearch = val;
        state.discoverVisibleCount = 36;
        render();
        const inp = document.getElementById('archive-search-input');
        if (inp) { inp.focus(); inp.setSelectionRange(val.length, val.length); }
      },

      setDiscoverFilter(key, value) {
        if (key === 'category') state.discoverCategory = value;
        if (key === 'mood') state.discoverMood = value;
        if (key === 'cost') state.discoverCost = value;
        if (key === 'setting') state.discoverSetting = value;
        if (key === 'social') state.discoverSocial = value;
        if (key === 'tag') state.discoverTag = value;
        if (key === 'hideTried') state.discoverHideTried = Boolean(value);
        if (key === 'onlyWant') state.discoverOnlyWant = Boolean(value);
        if (key === 'minRating') state.discoverMinRating = Number(value);
        if (key === 'sort') state.discoverSort = value;
        state.discoverVisibleCount = 36;
        render();
      },

      resetDiscoverFilters() {
        state.archiveSearch = '';
        state.discoverCategory = 'All';
        state.discoverMood = 'all';
        state.discoverCost = 'all';
        state.discoverSetting = 'all';
        state.discoverSocial = 'all';
        state.discoverTag = '';
        state.discoverHideTried = false;
        state.discoverOnlyWant = false;
        state.discoverMinRating = 0;
        state.discoverSort = 'trending';
        state.discoverVisibleCount = 36;
        render();
      },

      loadMoreExperiences() {
        state.discoverVisibleCount += 36;
        render();
      },

      setListsFilter(key, value) {
        if (key === 'sort') state.listsSort = value;
        if (key === 'search') state.listsSearch = value;
        render();
        if (key === 'search') {
          const inp = document.getElementById('lists-search-input');
          if (inp) { inp.focus(); inp.setSelectionRange(value.length, value.length); }
        }
      },

      setMembersFilter(key, value) {
        if (key === 'sort') state.membersSort = value;
        if (key === 'search') state.membersSearch = value;
        render();
        if (key === 'search') {
          const inp = document.getElementById('members-search-input');
          if (inp) { inp.focus(); inp.setSelectionRange(value.length, value.length); }
        }
      },

      setProfileTab(tab) {
        state.profileTab = tab;
        render();
      },

      setDiaryFilter(key, value) {
        if (key === 'year') state.diaryYear = value;
        if (key === 'rating') state.diaryRating = value;
        if (key === 'category') state.diaryCategory = value;
        if (key === 'repeat') state.diaryRepeat = value;
        render();
      },

      setReviewSort(sort) {
        state.reviewSort = sort;
        render();
      },

      setActivityTab(tab) {
        state.activityTab = tab;
        render();
      },

      editReview(reviewId) {
        const rev = state.reviews.find((r) => r.id === reviewId);
        if (rev) openReviewModal(rev.experienceId, rev, null);
      },

      async deleteReview(reviewId, resolveReportId = null) {
        requireMemberAction(async () => {
          const rev = state.reviews.find((r) => r.id === reviewId);
          if (!rev) return;
          const isAdmin = isAdminUser();
          if (rev.userId !== state.user.uid && !isAdmin) {
            showToast('You can only delete your own reviews.', 'error');
            return;
          }
          if (isAdmin && rev.userId !== state.user.uid && !window.confirm(`Admin: Delete @${rev.username}'s review?`)) return;
          state.reviews = state.reviews.filter((r) => r.id !== reviewId);
          if (firebaseReady) {
            try {
              await deleteDoc(pubDoc('reviews', reviewId));
              if (isAdmin && rev.userId !== state.user.uid) {
                const logEntry = { actor: state.userProfile?.username || 'admin', action: 'delete_review', detail: `Review by @${rev.username} (${reviewId})`, createdAt: Date.now() };
                state.auditLogs = [{ id: `aud-${Date.now()}`, ...logEntry }, ...state.auditLogs];
                await addDoc(pubCol('auditLogs'), logEntry);
              }
            } catch (e) {
              showToast('Could not delete review: ' + (e?.message || 'Permission denied'), 'error');
              return;
            }
          }
          if (resolveReportId) {
            await resolveReportWithNote(resolveReportId, `Deleted review by @${rev.username}`);
          }
          showToast('Review deleted');
          if (state.route === 'review-detail' && state.selectedReviewId === reviewId) navigate('activity');
          else render();
        });
      },

      async deleteComment(commentId) {
        requireMemberAction(async () => {
          const com = state.comments.find((c) => c.id === commentId);
          if (!com) return;
          const isAdmin = isAdminUser();
          if (com.userId !== state.user.uid && !isAdmin) {
            showToast('You can only delete your own comments.', 'error');
            return;
          }
          state.comments = state.comments.filter((c) => c.id !== commentId);
          render();
          showToast('Comment deleted');
          if (firebaseReady) {
            try {
              await deleteDoc(pubDoc('comments', commentId));
              if (isAdmin && com.userId !== state.user.uid) {
                await addDoc(pubCol('auditLogs'), { actor: state.userProfile?.username || 'admin', action: 'delete_comment', detail: `Comment by @${com.username}`, createdAt: Date.now() });
              }
            } catch (e) {}
          }
        });
      },

      async adminDeleteList(listId, resolveReportId = null) {
        requireMemberAction(async () => {
          const lst = state.lists.find((l) => l.id === listId);
          if (!lst) return;
          const isAdmin = isAdminUser();
          if (lst.userId !== state.user.uid && !isAdmin) {
            showToast('You can only delete your own lists.', 'error');
            return;
          }
          if (!window.confirm(`Remove list "${lst.title}"?`)) return;
          const isSeed = SEED_LISTS.some((s) => s.id === listId);
          state.lists = state.lists.filter((l) => l.id !== listId);
          if (firebaseReady) {
            try {
              if (isSeed) {
                await setDoc(pubDoc('lists', listId), { ...lst, status: 'removed', adminEdited: true, updatedAt: Date.now() }, { merge: true });
              } else {
                await deleteDoc(pubDoc('lists', listId));
              }
              if (isAdmin) {
                await addDoc(pubCol('auditLogs'), { actor: state.userProfile?.username || 'admin', action: 'remove_list', detail: `${lst.title} (${listId})`, createdAt: Date.now() });
              }
            } catch (e) {
              showToast('Could not remove list: ' + (e?.message || 'Permission denied'), 'error');
              return;
            }
          }
          if (resolveReportId) {
            await resolveReportWithNote(resolveReportId, `Removed list "${lst.title}"`);
          }
          showToast(`Removed list "${lst.title}"`);
          if (state.route === 'list-detail' && state.selectedListId === listId) navigate('lists');
          else render();
        });
      },

      editDiaryEntry(diaryId) {
        const entry = state.diaryEntries.find((d) => d.id === diaryId);
        if (!entry) return;
        const linkedRev = entry.reviewId ? state.reviews.find((r) => r.id === entry.reviewId) : null;
        openReviewModal(entry.experienceId, linkedRev, entry);
      },

      async deleteDiaryEntry(diaryId) {
        requireMemberAction(async () => {
          state.diaryEntries = state.diaryEntries.filter((d) => d.id !== diaryId);
          render();
          showToast('Diary entry deleted');
          if (firebaseReady) { try { await deleteDoc(pubDoc('diaryEntries', diaryId)); } catch (e) {} }
        });
      },

      async moveListItem(listId, index, delta) {
        const lst = state.lists.find((l) => l.id === listId);
        if (!lst) return;
        const arr = [...(lst.experienceIds || [])];
        const targetIdx = index + delta;
        if (targetIdx < 0 || targetIdx >= arr.length) return;
        [arr[index], arr[targetIdx]] = [arr[targetIdx], arr[index]];
        await updateListExperiences(listId, arr);
      },

      async removeListItem(listId, expId) {
        const lst = state.lists.find((l) => l.id === listId);
        if (!lst) return;
        const next = (lst.experienceIds || []).filter((id) => resolveCanonicalExpId(id) !== resolveCanonicalExpId(expId));
        await updateListExperiences(listId, next);
        showToast('Removed from list');
      },

      async markAllNotificationsRead() {
        if (!isSignedInMember()) return;
        const mine = state.notifications.filter((n) => n.recipientId === state.user.uid && !n.isRead);
        state.notifications = state.notifications.map((n) => (n.recipientId === state.user.uid ? { ...n, isRead: true } : n));
        render();
        showToast('All notifications marked as read');
        if (firebaseReady) {
          for (const n of mine) { try { await updateDoc(pubDoc('notifications', n.id), { isRead: true }); } catch (e) {} }
        }
      },

      exportMyData() {
        if (!isSignedInMember()) return;
        const uid = state.user.uid;
        const bundle = {
          exportedAt: new Date().toISOString(),
          profile: state.userProfile,
          ratings: state.ratings.filter((r) => r.userId === uid),
          diaryEntries: state.diaryEntries.filter((d) => d.userId === uid),
          reviews: state.reviews.filter((r) => r.userId === uid),
          lists: state.lists.filter((l) => l.userId === uid),
          userExperiences: Object.values(state.userExperiences).filter((ue) => ue.userId === uid)
        };
        const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `sensoory-export-${state.userProfile?.username || 'journal'}.json`;
        a.click();
        showToast('Your Sensoory data export downloaded!');
      },

      openEditProfileModal() {
        requireMemberAction(() => {
          const root = document.getElementById('modal-root');
          const p = state.userProfile || {};
          const currentUsername = p.username || state.user?.displayName || '';
          const diaryPublic = p.privacy?.diaryPublic !== false;
          const listsPublic = p.privacy?.listsPublic !== false;

          root.innerHTML = `
            <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#222222]/45 backdrop-blur-sm animate-view" role="dialog" aria-modal="true" aria-label="Edit profile" onclick="if(event.target===this) window.Sensoory.closeModal()">
              <div class="bg-white rounded-3xl max-w-md w-full p-6 shadow-float border border-[#EAE8E1] max-h-[90vh] overflow-y-auto">
                <div class="flex items-center justify-between mb-4">
                  <h3 class="font-display font-bold text-lg text-[#222222]">Edit Profile & Privacy</h3>
                  <button type="button" onclick="window.Sensoory.closeModal()" class="p-1.5 rounded-full hover:bg-[#FAF9F5] text-[#858585]" aria-label="Close modal">
                    <i data-lucide="x" class="w-4 h-4"></i>
                  </button>
                </div>
                <div class="mb-4 p-3.5 rounded-2xl bg-[#FAF9F5] border border-[#EAE8E1] flex items-center gap-3.5">
                  <div id="edit-avatar-preview">
                    ${renderUserAvatar({ ...p, id: state.user.uid }, 'w-14 h-14', 'rounded-2xl', 'text-lg font-extrabold')}
                  </div>
                  <div class="flex-1 min-w-0 space-y-1.5">
                    <p class="text-xs font-bold text-[#222222]">Profile Picture <span class="font-normal text-[#858585]">(this device)</span></p>
                    <div class="flex flex-wrap items-center gap-2">
                      <button type="button" id="edit-avatar-upload-btn" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#EAE8E1] hover:border-[#222222] text-[11px] font-bold text-[#222222] transition">
                        <i data-lucide="camera" class="w-3 h-3"></i>
                        <span>${getLocalAvatarUrl(state.user.uid) ? 'Change Photo' : 'Upload Photo'}</span>
                      </button>
                      ${getLocalAvatarUrl(state.user.uid) ? `<button type="button" id="edit-avatar-remove-btn" class="text-[11px] font-semibold text-red-600 hover:underline">Remove</button>` : ''}
                    </div>
                    <p class="text-[10px] text-[#858585]">Compressed square JPG saved on this device's storage.</p>
                  </div>
                </div>
                <form id="profile-edit-form" class="space-y-3.5">
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Display Name</label>
                    <input type="text" id="edit-displayname-input" maxlength="40" value="${escapeHtml(p.displayName || currentUsername)}" class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-sm focus:outline-none" />
                  </div>
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Username <span class="font-normal text-[#858585]">(unique)</span></label>
                    <input type="text" id="edit-username-input" required minlength="3" maxlength="24" autocomplete="off" value="${escapeHtml(currentUsername)}" class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-sm focus:outline-none" />
                    <p id="edit-username-status" class="mt-1 text-[11px] font-medium min-h-[16px] text-[#858585]">Letters, numbers, underscores (_) or dots (.)</p>
                  </div>
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Location <span class="font-normal text-[#858585]">(optional)</span></label>
                    <input type="text" id="edit-location-input" maxlength="60" value="${escapeHtml(p.location || '')}" placeholder="e.g. Chennai, London..." class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-sm focus:outline-none" />
                  </div>
                  <div>
                    <label class="block text-xs font-semibold text-[#222222] mb-1">Bio</label>
                    <textarea id="bio-input" rows="3" maxlength="200" placeholder="What kinds of experiences do you love noticing?" class="w-full px-3.5 py-2 rounded-xl border border-[#EAE8E1] bg-[#FAF9F5] focus:bg-white focus:border-[#222222] text-sm focus:outline-none">${escapeHtml(p.bio || '')}</textarea>
                  </div>
                  <div class="p-3 rounded-xl bg-[#FAF9F5] border border-[#EAE8E1] space-y-2 text-xs">
                    <p class="font-bold text-[#222222]">Privacy Controls</p>
                    <label class="flex items-center gap-2 cursor-pointer"><input type="checkbox" id="priv-diary" ${diaryPublic ? 'checked' : ''} /> <span>Allow public visitors to see my Diary tab</span></label>
                    <label class="flex items-center gap-2 cursor-pointer"><input type="checkbox" id="priv-lists" ${listsPublic ? 'checked' : ''} /> <span>Allow public visitors to see my Lists tab</span></label>
                  </div>
                  <div id="edit-profile-error" class="hidden text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg p-2.5"></div>
                  <div class="flex items-center justify-between gap-2 pt-2 border-t border-[#EAE8E1]">
                    <div class="flex flex-wrap items-center gap-3">
                      <button type="button" onclick="window.Sensoory.exportMyData()" class="text-xs font-semibold text-[#6A5308] hover:underline">Export JSON</button>
                      <button type="button" onclick="window.Sensoory.openStorageManagerModal()" class="text-xs font-semibold text-[#858585] hover:text-[#222222] underline">Photo Storage (${formatBytes(getLocalMediaStats().totalBytes)})</button>
                    </div>
                    <div class="flex gap-2">
                      <button type="button" onclick="window.Sensoory.closeModal()" class="px-3.5 py-2 text-xs text-[#858585]">Cancel</button>
                      <button type="submit" id="save-profile-btn" class="px-5 py-2 rounded-xl bg-[#F6D978] hover:bg-[#EBC858] font-display font-bold text-xs text-[#222222]">Save Changes</button>
                    </div>
                  </div>
                </form>
              </div>
            </div>
          `;
          lucide.createIcons();

          const avUpBtn = document.getElementById('edit-avatar-upload-btn');
          if (avUpBtn) {
            avUpBtn.onclick = () => {
              const inp = document.createElement('input');
              inp.type = 'file';
              inp.accept = 'image/*';
              inp.style.display = 'none';
              document.body.appendChild(inp);
              inp.onchange = async (ev) => {
                const file = ev.target.files?.[0];
                inp.remove();
                if (!file) return;
                try {
                  const compressed = await compressImageFile(file, { maxW: 320, maxH: 320, square: true, quality: 0.82 });
                  await saveLocalMediaRecord(`avatar:${state.user.uid}`, compressed, 'avatar', `${currentUsername} profile photo`);
                  render();
                  window.Sensoory.openEditProfileModal();
                  showToast(`Profile picture saved locally (${formatBytes(compressed.sizeBytes)})`);
                } catch (err) {
                  showToast(err?.message || 'Could not save photo', 'error');
                }
              };
              inp.click();
            };
          }
          const avRmBtn = document.getElementById('edit-avatar-remove-btn');
          if (avRmBtn) {
            avRmBtn.onclick = async () => {
              await removeDeviceImage('avatar', state.user.uid);
              window.Sensoory.openEditProfileModal();
            };
          }

          const uInput = document.getElementById('edit-username-input');
          const uStatus = document.getElementById('edit-username-status');
          let checkTimer = null;
          uInput.addEventListener('input', () => {
            clearTimeout(checkTimer);
            const check = validateUsernameFormat(uInput.value);
            if (!check.valid) { uStatus.textContent = check.reason; uStatus.className = 'mt-1 text-[11px] text-amber-700'; return; }
            if (check.lower === normalizeUsername(currentUsername)) { uStatus.textContent = 'Current username'; uStatus.className = 'mt-1 text-[11px] text-[#858585]'; return; }
            checkTimer = setTimeout(async () => {
              const taken = await isUsernameTaken(check.clean, state.user.uid);
              if (normalizeUsername(uInput.value) !== check.lower) return;
              uStatus.textContent = taken ? `✕ @${check.clean} is taken` : `✓ @${check.clean} is available`;
              uStatus.className = `mt-1 text-[11px] font-semibold ${taken ? 'text-red-600' : 'text-emerald-700'}`;
            }, 250);
          });

          document.getElementById('profile-edit-form').onsubmit = async (e) => {
            e.preventDefault();
            const errBox = document.getElementById('edit-profile-error');
            const saveBtn = document.getElementById('save-profile-btn');
            errBox.classList.add('hidden');

            const check = validateUsernameFormat(uInput.value);
            if (!check.valid) { errBox.textContent = check.reason; errBox.classList.remove('hidden'); return; }
            const oldLower = normalizeUsername(currentUsername);
            const usernameChanged = check.lower !== oldLower;

            if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving...'; }
            try {
              if (usernameChanged && (await isUsernameTaken(check.clean, state.user.uid))) {
                if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save Changes'; }
                errBox.textContent = `The username @${check.clean} is already taken.`;
                errBox.classList.remove('hidden');
                return;
              }

              const displayName = document.getElementById('edit-displayname-input').value.trim() || check.clean;
              const location = document.getElementById('edit-location-input').value.trim();
              const bio = document.getElementById('bio-input').value.trim();
              const privacy = {
                diaryPublic: document.getElementById('priv-diary').checked,
                listsPublic: document.getElementById('priv-lists').checked
              };
              const newAvatar = check.clean.slice(0, 2).toUpperCase();

              state.userProfile = { ...state.userProfile, displayName, username: check.clean, usernameLower: check.lower, avatar: newAvatar, location, bio, privacy };
              state.usersMap[state.user.uid] = state.userProfile;

              if (firebaseReady && auth.currentUser) {
                try { await updateProfile(auth.currentUser, { displayName: check.clean }); } catch (e) {}
                await updateDoc(pubDoc('users', state.user.uid), { displayName, username: check.clean, usernameLower: check.lower, avatar: newAvatar, location, bio, privacy });
                if (usernameChanged) {
                  await setDoc(pubDoc('usernames', check.lower), {
                    uid: state.user.uid, username: check.clean, usernameLower: check.lower,
                    email: state.userProfile?.email || auth.currentUser?.email || '', updatedAt: Date.now()
                  });
                  if (oldLower && oldLower !== check.lower) {
                    const oldRef = pubDoc('usernames', oldLower);
                    const oldSnap = await getDoc(oldRef);
                    if (oldSnap.exists() && oldSnap.data()?.uid === state.user.uid) await deleteDoc(oldRef);
                  }
                }
              }
              closeModal();
              render();
              showToast('Profile updated!');
            } catch (err) {
              if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save Changes'; }
              errBox.textContent = (err?.message || 'Could not update profile').replace('Firebase: ', '');
              errBox.classList.remove('hidden');
            }
          };
        });
      },

      async approveExperience(expId) {
        if (!isAdminUser()) return;
        state.experiences = state.experiences.map((e) => (e.id === expId ? { ...e, status: 'approved' } : e));
        const logEntry = { actor: state.userProfile?.username || 'admin', action: 'approve_experience', detail: expId, createdAt: Date.now() };
        state.auditLogs = [{ id: `aud-${Date.now()}`, ...logEntry }, ...state.auditLogs];
        render();
        showToast('Experience approved & published to canonical archive!');
        if (firebaseReady) {
          try { await updateDoc(pubDoc('experiences', expId), { status: 'approved' }); await addDoc(pubCol('auditLogs'), logEntry); } catch (e) {}
        }
      },

      async rejectExperience(expId) {
        if (!isAdminUser()) return;
        state.experiences = state.experiences.filter((e) => e.id !== expId);
        const logEntry = { actor: state.userProfile?.username || 'admin', action: 'reject_experience', detail: expId, createdAt: Date.now() };
        state.auditLogs = [{ id: `aud-${Date.now()}`, ...logEntry }, ...state.auditLogs];
        render();
        showToast('Pending suggestion removed');
        if (firebaseReady) {
          try { await deleteDoc(pubDoc('experiences', expId)); await addDoc(pubCol('auditLogs'), logEntry); } catch (e) {}
        }
      },

      setReportFilter(filter) {
        state.reportFilter = filter || 'open';
        render();
      },

      async toggleEditorial(expId) {
        if (!isAdminUser()) return;
        const exp = state.experiences.find((e) => e.id === resolveCanonicalExpId(expId));
        if (!exp) return;
        const nextVal = !exp.isEditorial;
        state.experiences = state.experiences.map((e) => (e.id === exp.id ? { ...e, isEditorial: nextVal } : e));
        const logEntry = { actor: state.userProfile?.username || 'admin', action: nextVal ? 'feature_experience' : 'unfeature_experience', detail: exp.title, createdAt: Date.now() };
        state.auditLogs = [{ id: `aud-${Date.now()}`, ...logEntry }, ...state.auditLogs];
        render();
        showToast(nextVal ? "Featured as Editor's Pick!" : "Removed from Editor's Picks");
        if (firebaseReady) {
          try {
            await setDoc(pubDoc('experiences', exp.id), { id: exp.id, title: exp.title, slug: exp.slug || slugify(exp.title), isEditorial: nextVal, adminEdited: true, updatedAt: Date.now() }, { merge: true });
            await addDoc(pubCol('auditLogs'), logEntry);
          } catch (e) {}
        }
      },

      async restoreExperience(expId, resolveReportId = null) {
        if (!isAdminUser()) return;
        const exp = state.experiences.find((e) => e.id === resolveCanonicalExpId(expId) || e.id === expId);
        if (!exp) return;
        state.experiences = state.experiences.map((e) => (e.id === exp.id ? { ...e, status: 'approved', removedAt: null, removedBy: null, removedReason: '' } : e));
        const logEntry = { actor: state.userProfile?.username || 'admin', action: 'restore_experience', detail: `${exp.title} (${exp.id})`, createdAt: Date.now() };
        state.auditLogs = [{ id: `aud-${Date.now()}`, ...logEntry }, ...state.auditLogs];
        if (firebaseReady) {
          try {
            await setDoc(pubDoc('experiences', exp.id), { status: 'approved', removedAt: null, removedBy: null, removedReason: '', adminEdited: true, updatedAt: Date.now() }, { merge: true });
            await addDoc(pubCol('auditLogs'), logEntry);
          } catch (e) {}
        }
        if (resolveReportId) {
          await resolveReportWithNote(resolveReportId, `Restored "${exp.title}"`);
        }
        render();
        showToast(`Restored "${exp.title}" to the public archive!`);
      },

      async resolveReport(reportId) {
        await resolveReportWithNote(reportId, 'Marked resolved by admin');
        showToast('Report marked resolved');
      },

      async dismissReport(reportId) {
        await resolveReportWithNote(reportId, 'Reviewed, content kept (dismissed)');
        closeModal();
        showToast('Report dismissed');
      },

      async reopenReport(reportId) {
        if (!isAdminUser()) return;
        state.reports = state.reports.map((r) => (r.id === reportId ? { ...r, status: 'open', resolutionNote: '', resolvedBy: '', resolvedAt: null } : r));
        render();
        showToast('Report reopened');
        if (firebaseReady) {
          try { await updateDoc(pubDoc('reports', reportId), { status: 'open', resolutionNote: '', resolvedBy: '', resolvedAt: null }); } catch (e) {}
        }
      },

      async deleteReport(reportId) {
        if (!isAdminUser()) return;
        if (!window.confirm('Delete this report record permanently?')) return;
        state.reports = state.reports.filter((r) => r.id !== reportId);
        render();
        showToast('Report record deleted');
        if (firebaseReady) {
          try { await deleteDoc(pubDoc('reports', reportId)); } catch (e) {}
        }
      },

      toggleTheme() {
        const nextTheme = state.theme === 'dark' ? 'light' : 'dark';
        state.theme = nextTheme;
        document.documentElement.classList.toggle('dark', nextTheme === 'dark');
        try { localStorage.setItem('sensoory_theme', nextTheme); } catch (e) {}
        const meta = document.getElementById('theme-color-meta');
        if (meta) meta.setAttribute('content', nextTheme === 'dark' ? '#141413' : '#FAF9F5');
        syncNativeSystemBars(nextTheme === 'dark');
        triggerHaptic('selection');
        render();
        showToast(nextTheme === 'dark' ? 'Dark mode enabled' : 'Light mode enabled');
      },

      toggleHaptics() {
        const currentlyOn = areHapticsEnabled();
        const nextVal = currentlyOn ? 'off' : 'on';
        try { localStorage.setItem('sensoory_haptics', nextVal); } catch (e) {}
        if (nextVal === 'on') triggerHaptic('light');
        render();
        showToast(nextVal === 'on' ? 'Haptic feedback enabled' : 'Haptic feedback muted');
      },

      toggleReducedTransparency() {
        const nextReduced = !document.documentElement.classList.contains('sensoory-reduce-transparency');
        document.documentElement.classList.toggle('sensoory-reduce-transparency', nextReduced);
        try { localStorage.setItem('sensoory_reduce_transparency', nextReduced ? '1' : '0'); } catch (e) {}
        triggerHaptic('selection');
        render();
        showToast(nextReduced ? 'Reduced transparency enabled' : 'Glass surfaces enabled');
      },

      navigateBack() {
        triggerHaptic('selection');
        if (window.history.length > 1) {
          window.history.back();
        } else {
          navigate('home');
        }
      },

      getScrollMemory() {
        return { ...scrollMemory };
      },

      getOtaState() {
        return getCachedOtaState();
      },

      async checkForUpdates(force = true) {
        const res = await checkForOtaUpdate({ force: Boolean(force) });
        render();
        if (res.status === 'staged') {
          showToast(`Update ${res.bundleVersion || ''} downloaded. It will apply on next launch.`);
        } else if (res.status === 'up_to_date') {
          showToast('Sensoory is up to date');
        } else if (res.status === 'incompatible') {
          showToast('A newer Android app release is needed for this update');
        } else if (res.status === 'offline') {
          showToast('Connect to the internet to check for updates');
        }
        return res;
      },

      async toggleOtaChannel() {
        const current = getOtaChannel();
        const next = await setOtaChannel(current === 'internal' ? 'production' : 'internal');
        triggerHaptic('selection');
        render();
        showToast(`Update channel set to ${next}`);
        return next;
      },

      async shareItem({ title = 'Sensoory', text = '', url = '' } = {}) {
        const cleanUrl = url || window.location.href || 'https://sensoory.com/';
        const res = await shareContent({ title, text, url: cleanUrl });
        if (res.shared) {
          showToast('Shared');
          return res;
        }
        if (res.cancelled) return res;
        await copyTextToClipboard(text ? `${text}\n${cleanUrl}` : cleanUrl);
        showToast('Link copied to clipboard');
        return { shared: false, copied: true, method: 'clipboard' };
      },

      async shareStoryBySlug(slug) {
        const post = findStoryPostBySlug(slug);
        const shareUrl = `https://sensoory.com/blog/${encodeURIComponent(slug || '')}/`;
        return this.shareItem({
          title: post?.title || 'Sensoory Story',
          text: post?.description || post?.title || 'Read on Sensoory',
          url: shareUrl
        });
      },

      triggerHaptic,
      getNativeAppInfo,

      handleDeepLink(rawUrl) {
        const internalTarget = parseSensooryDeepLink(rawUrl) || (typeof rawUrl === 'string' && rawUrl.startsWith('/') ? rawUrl : null);
        if (!internalTarget) return false;
        try {
          window.history.pushState({}, '', internalTarget);
        } catch (e) {}
        applyRouteFromLocation(true);
        trackSpaPageView();
        return true;
      },

      async signOutUser() {
        closeModal();
        if (firebaseReady) {
          await resetFirestoreOnSessionBoundary({
            flushOnlinePending: true,
            signOutAuthFirst: true,
            signInGuestAfter: true
          });
        } else {
          if (isNativeCapacitorRuntime()) {
            try { localStorage.setItem(PENDING_WIPE_KEY, '1'); } catch (e) {}
          }
          clearPersonalClientState();
          lastSignedInUid = null;
          state.user = null;
        }
        navigate('home');
        showToast('Signed out');
      }
    };

    let bootInFlight = false;
    async function bootSensoory() {
      if (bootInFlight || seedDataLoaded) return;
      bootInFlight = true;
      state.isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      initNativeShellLifecycle({
        hasOpenModal: () => {
          const root = document.getElementById('modal-root');
          return Boolean(root && root.innerHTML.trim());
        },
        closeModal,
        hasOpenSearch: () => Boolean(state.searchFocused),
        closeSearch: () => {
          state.searchFocused = false;
          const dd = document.getElementById('global-search-dropdown');
          if (dd) dd.innerHTML = '';
        },
        getCurrentRoute: () => state.route,
        goHome: () => navigate('home'),
        onDeepLink: (internalPath) => window.Sensoory.handleDeepLink(internalPath),
        onResume: () => {
          state.isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
          if (!firebaseReady && !state.isOffline) {
            initFirebaseLifecycle().catch(() => {});
          }
          try {
            window.dispatchEvent(new CustomEvent('sensoory:app-resume'));
          } catch (e) {}
        },
        onPause: () => {
          try {
            window.dispatchEvent(new CustomEvent('sensoory:app-pause'));
          } catch (e) {}
        },
        onConnectivityChange: (online) => {
          state.isOffline = !online;
          if (online && !firebaseReady) {
            initFirebaseLifecycle().catch(() => {});
          }
          if (seedDataLoaded) render();
        },
        showToast
      });
      try {
        await loadSeedData();
      } catch (err) {
        console.error('Sensoory data load failed:', err);
        renderDataLoadError(err);
        hideNativeSplash();
        bootInFlight = false;
        return;
      }
      bootInFlight = false;
      const existingBanner = document.getElementById('sensoory-data-retry-banner');
      if (existingBanner) existingBanner.remove();
      initOtaLifecycle({
        onStateChange: () => {
          if (state.route === 'profile') render();
        }
      });
      await initFirebaseLifecycle();
      hideNativeSplash();
    }

    window.Sensoory.retryLoadData = bootSensoory;

    // Start Sensoory (keeps prerendered SEO HTML visible while JSON datasets load)
    bootSensoory();
