// generate-seo.mjs
// Builds static prerendered HTML pages for GitHub Pages + sitemap.xml + robots.txt
// for sensoory.com directly from index.html (and live public Firestore REST API when reachable).
//
// Usage: node generate-seo.mjs
// Output directory: ./dist (deployed to GitHub Pages by .github/workflows/seo-build.yml)

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SITE_URL = 'https://sensoory.com';
const PROJECT_ID = 'sensoory-95265';
const BASE_PATH = `projects/${PROJECT_ID}/databases/(default)/documents/artifacts/${PROJECT_ID}/public/data`;
const FS_BASE = `https://firestore.googleapis.com/v1/${BASE_PATH}`;
const DIST_DIR = path.resolve('dist');
const TODAY = new Date().toISOString().slice(0, 10);

function hashContent(data) {
  return crypto.createHash('sha256').update(data).digest('hex').slice(0, 8);
}

function hashFile(relPath) {
  return hashContent(fs.readFileSync(path.resolve(relPath)));
}

// Phase 1 priority sitemap allowlists (all other pages are still generated and live)
const PRIORITY_LIST_SLUGS = new Set([
  '25-experiences-everyone-should-try',
  'small-human-pleasures',
  'things-that-instantly-calm-you-down',
  'childhood-in-tamil-nadu',
  'zero-dollar-dopamine-hits',
  'peak-rainy-day-coziness',
  'quiet-joys-of-being-happily-alone',
  'tactile-pleasures-for-sensory-seekers',
  'nostalgia-straight-from-childhood',
  'small-acts-of-self-care-that-actually-work',
  'heavy-days-honest-feelings',
  'unforgettable-travel-rituals'
]);

const PRIORITY_EXPERIENCE_SLUGS = new Set([
  'turning-over-your-pillow-to-the-cold-side',
  'putting-your-hand-in-rice',
  'walking-barefoot-on-grass',
  'smelling-rain-on-hot-asphalt-petrichor',
  'sinking-into-freshly-washed-crisp-bed-sheets',
  'watching-a-thunderstorm-from-indoors',
  'listening-to-rain-tap-on-a-car-roof',
  'drinking-ice-cold-water-at-3-am',
  'swimming-in-the-sea-at-night',
  'cancelling-plans-you-secretly-didn-t-want-to-attend',
  'white-water-rafting-through-class-iv-rapids'
]);

function toValidLastmod(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed <= TODAY ? trimmed : null;
    }
    const ms = Date.parse(trimmed);
    if (!Number.isNaN(ms)) {
      const iso = new Date(ms).toISOString().slice(0, 10);
      return iso <= TODAY ? iso : null;
    }
    return null;
  }
  if (typeof val === 'number' && Number.isFinite(val) && val > 946684800000) {
    const iso = new Date(val).toISOString().slice(0, 10);
    return iso <= TODAY ? iso : null;
  }
  return null;
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeFile(relPath, content) {
  const full = path.join(DIST_DIR, relPath);
  ensureDir(path.dirname(full));
  fs.writeFileSync(full, content, 'utf8');
}

// Parse Firestore REST API typed value into plain JS
function fromFsVal(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFsVal);
  if ('mapValue' in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) out[k] = fromFsVal(val);
    return out;
  }
  return null;
}

async function fetchCollection(colName) {
  const docs = [];
  let pageToken = '';
  try {
    do {
      const url = `${FS_BASE}/${colName}?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
      const res = await fetch(url);
      if (!res.ok) {
        console.warn(`[seo] Skipping live collection "${colName}" (HTTP ${res.status})`);
        return docs;
      }
      const data = await res.json();
      for (const d of data.documents || []) {
        const id = d.name.split('/').pop();
        const obj = { id };
        for (const [k, val] of Object.entries(d.fields || {})) obj[k] = fromFsVal(val);
        docs.push(obj);
      }
      pageToken = data.nextPageToken || '';
    } while (pageToken);
  } catch (err) {
    console.warn(`[seo] Could not reach Firestore for "${colName}": ${err.message}`);
  }
  return docs;
}

function readJsonFile(relPath) {
  return JSON.parse(fs.readFileSync(path.resolve(relPath), 'utf8'));
}

function injectSeo(templateHtml, { title, description, canonicalUrl, ogType = 'website', seoBodyHtml = '', jsonLd = null }) {
  let out = templateHtml;

  // Replace <title>
  out = out.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`);

  // Replace meta description
  out = out.replace(
    /<meta name="description"[^>]*id="meta-description"[^>]*\/?>/,
    `<meta name="description" content="${esc(description)}" id="meta-description" />`
  );

  // Replace canonical link
  if (out.includes('id="canonical-link"')) {
    out = out.replace(
      /<link rel="canonical"[^>]*id="canonical-link"[^>]*\/?>/,
      `<link rel="canonical" href="${esc(canonicalUrl)}" id="canonical-link" />`
    );
  }

  // Replace Open Graph & Twitter tags
  out = out.replace(
    /<meta property="og:type"[^>]*\/?>/,
    `<meta property="og:type" content="${esc(ogType)}" />`
  );
  out = out.replace(
    /<meta property="og:title"[^>]*id="og-title"[^>]*\/?>/,
    `<meta property="og:title" content="${esc(title)}" id="og-title" />`
  );
  out = out.replace(
    /<meta property="og:description"[^>]*id="og-description"[^>]*\/?>/,
    `<meta property="og:description" content="${esc(description)}" id="og-description" />`
  );
  out = out.replace(
    /<meta property="og:url"[^>]*id="og-url"[^>]*\/?>/,
    `<meta property="og:url" content="${esc(canonicalUrl)}" id="og-url" />`
  );
  out = out.replace(
    /<meta name="twitter:title"[^>]*id="twitter-title"[^>]*\/?>/,
    `<meta name="twitter:title" content="${esc(title)}" id="twitter-title" />`
  );
  out = out.replace(
    /<meta name="twitter:description"[^>]*id="twitter-description"[^>]*\/?>/,
    `<meta name="twitter:description" content="${esc(description)}" id="twitter-description" />`
  );

  // Inject semantic HTML inside #sensoory-seo-prerender for crawlers and no-JS visitors.
  // JS-enabled browsers show the calm #sensoory-boot-shell until app.js renders cleanly into #app.
  if (seoBodyHtml) {
    out = out.replace(
      /<div id="app" class="flex-1 flex flex-col">[\s\S]*?<\/div>\s*<!-- Guest Save-Taste Floating Bar Root -->/,
      `<div id="app" class="flex-1 flex flex-col">\n    <div id="sensoory-seo-prerender">\n${seoBodyHtml}\n    </div>\n  </div>\n\n  <!-- Guest Save-Taste Floating Bar Root -->`
    );
  }

  if (jsonLd) {
    const ldTag = `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>`;
    out = out.replace('</head>', `  ${ldTag}\n</head>`);
  }
  return out;
}

function buildRatingStats(expId, ratings, reviews) {
  const map = new Map();
  for (const r of ratings) {
    if (r.experienceId === expId && Number(r.rating) >= 0.5 && Number(r.rating) <= 5.0) {
      map.set(r.userId || r.id, Number(r.rating));
    }
  }
  let writtenCount = 0;
  for (const rv of reviews) {
    if (rv.experienceId === expId && rv.visibility !== 'private' && String(rv.content || '').trim()) {
      writtenCount++;
      if (Number(rv.rating) >= 0.5 && Number(rv.rating) <= 5.0) {
        map.set(rv.userId || rv.id, Number(rv.rating));
      }
    }
  }
  const total = map.size;
  if (total === 0) return { total: 0, average: null, writtenCount };
  const sum = Array.from(map.values()).reduce((a, b) => a + b, 0);
  return { total, average: Number((sum / total).toFixed(1)), writtenCount };
}

function buildRatingSummaryText(expId, ratings, reviews) {
  const { total, average, writtenCount } = buildRatingStats(expId, ratings, reviews);
  if (total === 0) return 'Not rated yet: be the first to log and review this experience on Sensoory.';
  return `Community rating: ${average.toFixed(1)} / 5.0 from ${total} rating${total === 1 ? '' : 's'} and ${writtenCount} written review${writtenCount === 1 ? '' : 's'}.`;
}

async function main() {
  const BUILD_ASSETS_DIR = path.resolve('.build-assets');
  const buildManifestPath = path.join(BUILD_ASSETS_DIR, 'build-manifest.json');
  if (!fs.existsSync(buildManifestPath)) {
    throw new Error('Compiled assets not found in .build-assets/. Run `npm run build:assets` (or `npm run build:web`) before `node generate-seo.mjs`.');
  }
  const buildManifest = JSON.parse(fs.readFileSync(buildManifestPath, 'utf8'));
  const rawTemplateHtml = fs.readFileSync('index.html', 'utf8');

  // Content-hash cache-busting for compiled static assets, fonts, Firebase bundle & JSON datasets
  const assetHashes = {
    fontsCss: buildManifest.assets.fontsCss.hash,
    tailwindCss: buildManifest.assets.tailwindCss.hash,
    appCss: hashFile('app.css'),
    appJs: buildManifest.assets.appJs.hash,
    iconsJs: hashFile('icons.js'),
    mobileCss: hashFile('mobile-adaptive.css'),
    androidShellCss: hashFile('android-shell.css'),
    glassPreviewCss: hashFile('glassmorphism-preview.css'),
    motionCss: hashFile('motion.css'),
    sensoryJs: hashFile('sensory-engine.js'),
    firebaseBundle: buildManifest.assets.firebaseBundle.hash,
    fontInter400: buildManifest.fonts['inter-latin-400-normal.woff2'].hash,
    fontInter600: buildManifest.fonts['inter-latin-600-normal.woff2'].hash,
    fontJakarta700: buildManifest.fonts['plus-jakarta-sans-latin-700-normal.woff2'].hash,
    fontJakarta800: buildManifest.fonts['plus-jakarta-sans-latin-800-normal.woff2'].hash,
    dataExperiences: hashFile('data/experiences.json'),
    dataLists: hashFile('data/lists.json'),
    dataCountries: hashFile('data/countries.json'),
    dataBlogPosts: hashFile('data/blog-posts.json'),
    dataArtThemes: hashFile('data/art-themes.json')
  };
  const versionedUrls = {
    fontsCss: `/fonts.css?v=${assetHashes.fontsCss}`,
    tailwindCss: `/tailwind.min.css?v=${assetHashes.tailwindCss}`,
    appCss: `/app.css?v=${assetHashes.appCss}`,
    appJs: `/app.js?v=${assetHashes.appJs}`,
    iconsJs: `/icons.js?v=${assetHashes.iconsJs}`,
    mobileCss: `/mobile-adaptive.css?v=${assetHashes.mobileCss}`,
    androidShellCss: `/android-shell.css?v=${assetHashes.androidShellCss}`,
    glassPreviewCss: `/glassmorphism-preview.css?v=${assetHashes.glassPreviewCss}`,
    motionCss: `/motion.css?v=${assetHashes.motionCss}`,
    sensoryJs: `/sensory-engine.js?v=${assetHashes.sensoryJs}`,
    firebaseBundle: `/vendor/firebase.bundle.js?v=${assetHashes.firebaseBundle}`,
    fontInter400: `/fonts/inter-latin-400-normal.woff2?v=${assetHashes.fontInter400}`,
    fontInter600: `/fonts/inter-latin-600-normal.woff2?v=${assetHashes.fontInter600}`,
    fontJakarta700: `/fonts/plus-jakarta-sans-latin-700-normal.woff2?v=${assetHashes.fontJakarta700}`,
    fontJakarta800: `/fonts/plus-jakarta-sans-latin-800-normal.woff2?v=${assetHashes.fontJakarta800}`,
    dataExperiences: `/data/experiences.json?v=${assetHashes.dataExperiences}`,
    dataLists: `/data/lists.json?v=${assetHashes.dataLists}`,
    dataCountries: `/data/countries.json?v=${assetHashes.dataCountries}`,
    dataBlogPosts: `/data/blog-posts.json?v=${assetHashes.dataBlogPosts}`,
    dataArtThemes: `/data/art-themes.json?v=${assetHashes.dataArtThemes}`
  };
  const buildHash = hashContent([
    hashContent(rawTemplateHtml),
    ...Object.values(assetHashes),
    hashFile('manifest.json')
  ].join(':'));

  const templateHtml = rawTemplateHtml
    .replace('href="/fonts.css"', `href="${versionedUrls.fontsCss}"`)
    .replace('href="/tailwind.min.css"', `href="${versionedUrls.tailwindCss}"`)
    .replace('href="/app.css"', `href="${versionedUrls.appCss}"`)
    .replace('href="/app.js"', `href="${versionedUrls.appJs}"`)
    .replace('src="/app.js"', `src="${versionedUrls.appJs}"`)
    .replace('src="/icons.js"', `src="${versionedUrls.iconsJs}"`)
    .replace('href="/mobile-adaptive.css"', `href="${versionedUrls.mobileCss}"`)
    .replace('href="/android-shell.css"', `href="${versionedUrls.androidShellCss}"`)
    .replace('href="/glassmorphism-preview.css"', `href="${versionedUrls.glassPreviewCss}"`)
    .replace('href="/motion.css"', `href="${versionedUrls.motionCss}"`)
    .replace('src="/sensory-engine.js"', `src="${versionedUrls.sensoryJs}"`)
    .replace('href="/vendor/firebase.bundle.js"', `href="${versionedUrls.firebaseBundle}"`)
    .replace('href="/fonts/inter-latin-400-normal.woff2"', `href="${versionedUrls.fontInter400}"`)
    .replace('href="/fonts/plus-jakarta-sans-latin-700-normal.woff2"', `href="${versionedUrls.fontJakarta700}"`)
    .replace('href="/data/experiences.json"', `href="${versionedUrls.dataExperiences}"`)
    .replace('href="/data/lists.json"', `href="${versionedUrls.dataLists}"`)
    .replace('href="/data/countries.json"', `href="${versionedUrls.dataCountries}"`)
    .replace('href="/data/blog-posts.json"', `href="${versionedUrls.dataBlogPosts}"`)
    .replace('href="/data/art-themes.json"', `href="${versionedUrls.dataArtThemes}"`);

  const htmlCheckedKeys = [
    'fontsCss', 'tailwindCss', 'appCss', 'appJs', 'iconsJs', 'mobileCss', 'androidShellCss', 'glassPreviewCss', 'motionCss', 'sensoryJs',
    'firebaseBundle', 'fontInter400', 'fontJakarta700',
    'dataExperiences', 'dataLists', 'dataCountries', 'dataBlogPosts', 'dataArtThemes'
  ];
  for (const key of htmlCheckedKeys) {
    const url = versionedUrls[key];
    if (!templateHtml.includes(url)) {
      throw new Error(`Failed to inject content-hash query string for ${key} (${url}) into index.html`);
    }
  }

  // Clean & recreate dist/
  if (fs.existsSync(DIST_DIR)) fs.rmSync(DIST_DIR, { recursive: true, force: true });
  ensureDir(DIST_DIR);

  // Copy static assets that exist in repo root (keeps CNAME, manifest, css, js, data/, icons, banners, assets intact)
  const skipEntries = new Set([
    '.git', '.github', '.gitignore', '.build-assets', 'dist', 'www', 'node_modules',
    'android', 'ios', 'capacitor.config.json', 'docs', 'cap-android', 'cap-ios', 'cap-resources',
    'src', 'scripts', 'tests', 'package.json', 'package-lock.json', 'tailwind.config.js',
    'generate-seo.mjs', 'sitemap.xml', 'robots.txt', 'index.html', 'sw.js', 'app.js'
  ]);
  for (const entry of fs.readdirSync('.')) {
    if (skipEntries.has(entry)) continue;
    const srcPath = path.resolve(entry);
    const dstPath = path.join(DIST_DIR, entry);
    fs.cpSync(srcPath, dstPath, { recursive: true });
  }

  // Copy compiled production assets (.build-assets -> dist/)
  fs.copyFileSync(path.join(BUILD_ASSETS_DIR, 'tailwind.min.css'), path.join(DIST_DIR, 'tailwind.min.css'));
  fs.copyFileSync(path.join(BUILD_ASSETS_DIR, 'fonts.css'), path.join(DIST_DIR, 'fonts.css'));
  fs.copyFileSync(path.join(BUILD_ASSETS_DIR, 'app.js'), path.join(DIST_DIR, 'app.js'));
  fs.cpSync(path.join(BUILD_ASSETS_DIR, 'fonts'), path.join(DIST_DIR, 'fonts'), { recursive: true });
  fs.cpSync(path.join(BUILD_ASSETS_DIR, 'vendor'), path.join(DIST_DIR, 'vendor'), { recursive: true });

  // Write versioned dist/sw.js so returning visitors purge old caches and pre-cache exact hashed shell, fonts & data assets
  const swCacheName = `sensoory-v8-${buildHash}`;
  const rawSw = fs.readFileSync('sw.js', 'utf8');
  const distSw = rawSw
    .replace("const CACHE_NAME = 'sensoory-v8';", `const CACHE_NAME = '${swCacheName}';`)
    .replace("'/fonts.css'", `'${versionedUrls.fontsCss}'`)
    .replace("'/tailwind.min.css'", `'${versionedUrls.tailwindCss}'`)
    .replace("'/app.css'", `'${versionedUrls.appCss}'`)
    .replace("'/app.js'", `'${versionedUrls.appJs}'`)
    .replace("'/icons.js'", `'${versionedUrls.iconsJs}'`)
    .replace("'/mobile-adaptive.css'", `'${versionedUrls.mobileCss}'`)
    .replace("'/android-shell.css'", `'${versionedUrls.androidShellCss}'`)
    .replace("'/glassmorphism-preview.css'", `'${versionedUrls.glassPreviewCss}'`)
    .replace("'/motion.css'", `'${versionedUrls.motionCss}'`)
    .replace("'/sensory-engine.js'", `'${versionedUrls.sensoryJs}'`)
    .replace("'/vendor/firebase.bundle.js'", `'${versionedUrls.firebaseBundle}'`)
    .replace("'/fonts/inter-latin-400-normal.woff2'", `'${versionedUrls.fontInter400}'`)
    .replace("'/fonts/inter-latin-600-normal.woff2'", `'${versionedUrls.fontInter600}'`)
    .replace("'/fonts/plus-jakarta-sans-latin-700-normal.woff2'", `'${versionedUrls.fontJakarta700}'`)
    .replace("'/fonts/plus-jakarta-sans-latin-800-normal.woff2'", `'${versionedUrls.fontJakarta800}'`)
    .replace("'/data/experiences.json'", `'${versionedUrls.dataExperiences}'`)
    .replace("'/data/lists.json'", `'${versionedUrls.dataLists}'`)
    .replace("'/data/countries.json'", `'${versionedUrls.dataCountries}'`)
    .replace("'/data/blog-posts.json'", `'${versionedUrls.dataBlogPosts}'`)
    .replace("'/data/art-themes.json'", `'${versionedUrls.dataArtThemes}'`);
  if (!distSw.includes(swCacheName)) {
    throw new Error('Failed to inject versioned cache name into dist/sw.js');
  }
  for (const [key, url] of Object.entries(versionedUrls)) {
    if (!distSw.includes(`'${url}'`)) {
      throw new Error(`Failed to inject versioned precache URL for ${key} (${url}) into dist/sw.js`);
    }
  }
  writeFile('sw.js', distSw);

  // Helper to guarantee trailing slash on all directory URLs (eliminates GitHub Pages 301 redirects)
  const dirUrl = (relPath) => {
    const clean = String(relPath || '').replace(/^\/+|\/+$/g, '');
    return clean ? `${SITE_URL}/${clean}/` : `${SITE_URL}/`;
  };

  // Load seed data directly from data/*.json
  const seedExps = readJsonFile('data/experiences.json');
  const seedLists = readJsonFile('data/lists.json');
  const countryPages = readJsonFile('data/countries.json');
  const artThemes = readJsonFile('data/art-themes.json');
  if (
    !Array.isArray(seedExps) || !seedExps.length ||
    !Array.isArray(seedLists) || !seedLists.length ||
    !Array.isArray(countryPages) || !countryPages.length ||
    !artThemes || typeof artThemes !== 'object' || !Object.keys(artThemes).length
  ) {
    throw new Error(`Invalid seed JSON datasets (experiences=${seedExps?.length}, lists=${seedLists?.length}, countries=${countryPages?.length}, artThemes=${Object.keys(artThemes || {}).length})`);
  }

  // Attempt to merge live Firestore public data (falls back cleanly to seed data if offline)
  const [liveExps, liveLists, liveUsers, liveRatings, liveReviews, liveBlogPosts] = await Promise.all([
    fetchCollection('experiences'),
    fetchCollection('lists'),
    fetchCollection('users'),
    fetchCollection('ratings'),
    fetchCollection('reviews'),
    fetchCollection('blogPosts')
  ]);

  // Merge experiences (live admin edits/removals override seed entries)
  const expById = new Map();
  for (const e of seedExps) expById.set(e.id, { ...e });
  for (const e of liveExps) {
    if (!e.id || !e.title) continue;
    if (expById.has(e.id)) {
      const base = expById.get(e.id);
      expById.set(e.id, {
        ...base,
        title: (e.adminEdited && e.title) ? e.title : base.title,
        description: (e.adminEdited && typeof e.description === 'string') ? e.description : base.description,
        categories: (e.adminEdited && Array.isArray(e.categories) && e.categories.length) ? e.categories : base.categories,
        status: e.status || base.status,
        updatedAt: e.updatedAt || base.updatedAt
      });
    } else {
      expById.set(e.id, e);
    }
  }
  const publicExps = [];
  const seenExpSlugs = new Set();
  for (const e of expById.values()) {
    if (['merged', 'pending', 'removed', 'deleted', 'private'].includes(e.status)) continue;
    const s = e.slug || slugify(e.title);
    if (!s || seenExpSlugs.has(s)) continue;
    seenExpSlugs.add(s);
    publicExps.push({ ...e, _slug: s });
  }

  // Merge lists
  const listById = new Map();
  for (const l of seedLists) listById.set(l.id, { ...l });
  for (const l of liveLists) {
    if (!l.id) continue;
    if (l.status === 'removed' || l.status === 'deleted') {
      listById.delete(l.id);
    } else if (listById.has(l.id)) {
      const base = listById.get(l.id);
      listById.set(l.id, {
        ...base,
        title: (l.adminEdited && l.title) ? l.title : base.title,
        description: (l.adminEdited && typeof l.description === 'string') ? l.description : base.description,
        visibility: (l.adminEdited && l.visibility) ? l.visibility : base.visibility,
        experienceIds: (l.adminEdited && Array.isArray(l.experienceIds)) ? l.experienceIds : base.experienceIds,
        updatedAt: l.updatedAt || base.updatedAt
      });
    } else if (l.visibility === 'public' && l.title && !String(l.userId || '').startsWith('member-')) {
      listById.set(l.id, l);
    }
  }
  const publicLists = [];
  const seenListSlugs = new Set();
  for (const l of listById.values()) {
    if (l.visibility !== 'public') continue;
    const s = l.slug || slugify(l.title) || l.id;
    if (!s || seenListSlugs.has(s)) continue;
    seenListSlugs.add(s);
    publicLists.push({ ...l, _slug: s });
  }

  // Public members
  const publicMembers = [];
  const seenUsers = new Set();
  for (const u of liveUsers) {
    if (!u.id || u.id.startsWith('member-') || u.id === 'sensoory-editorial') continue;
    const uname = String(u.username || '').trim();
    if (!uname) continue;
    const low = uname.toLowerCase();
    if (seenUsers.has(low)) continue;
    seenUsers.add(low);
    publicMembers.push(u);
  }

  // Load & merge published Stories before generating pages so Homepage, Experiences hub, Lists, Countries & Experience pages can link to them naturally
  const seedBlogPosts = readJsonFile('data/blog-posts.json');
  if (!Array.isArray(seedBlogPosts) || !seedBlogPosts.length) {
    throw new Error('Failed to read data/blog-posts.json');
  }
  const mdPosts = [];
  const blogDir = path.resolve('content/blog');
  if (fs.existsSync(blogDir)) {
    for (const file of fs.readdirSync(blogDir).filter((f) => f.endsWith('.md'))) {
      const raw = fs.readFileSync(path.join(blogDir, file), 'utf8');
      const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
      if (!fmMatch) continue;
      const meta = {};
      for (const line of fmMatch[1].split(/\r?\n/)) {
        const kv = line.match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
        if (!kv) continue;
        const k = kv[1].trim();
        let v = kv[2].trim().replace(/^["']|["']$/g, '');
        if (['tags', 'relatedExperiences'].includes(k)) {
          meta[k] = v.replace(/^\[|\]$/g, '').split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
        } else {
          meta[k] = v;
        }
      }
      if ((meta.status || 'draft').toLowerCase() !== 'published') continue;
      const bodyText = fmMatch[2].trim();
      const blocks = bodyText.split(/\r?\n\r?\n+/).map((b) => b.trim()).filter(Boolean);
      const sections = [];
      let current = { id: 'intro', heading: 'Overview', paragraphs: [], bullets: [] };
      for (const b of blocks) {
        if (b.startsWith('## ')) {
          if (current.paragraphs.length || current.bullets.length) sections.push(current);
          const h = b.replace(/^##\s+/, '').trim();
          current = { id: slugify(h), heading: h, paragraphs: [], bullets: [] };
        } else if (b.startsWith('- ')) {
          current.bullets.push(...b.split(/\r?\n/).map((x) => x.replace(/^-\s+/, '').trim()).filter(Boolean));
        } else {
          current.paragraphs.push(b);
        }
      }
      if (current.paragraphs.length || current.bullets.length) sections.push(current);
      mdPosts.push({
        slug: meta.slug || slugify(meta.title || file.replace(/\.md$/, '')),
        title: meta.title || file.replace(/\.md$/, ''),
        description: meta.description || '',
        author: meta.author || 'Ruban Rajasekaran',
        publishedAt: meta.publishedAt || '',
        updatedAt: meta.updatedAt || meta.publishedAt || '',
        status: 'published',
        pillar: meta.pillar || 'Stories',
        tags: meta.tags || [],
        heroImage: meta.heroImage || '',
        relatedExperiences: meta.relatedExperiences || [],
        relatedList: meta.relatedList || '',
        relatedCountry: meta.relatedCountry || '',
        directAnswer: meta.directAnswer || (sections[0]?.paragraphs?.[0] || ''),
        sections,
        faq: []
      });
    }
  }
  const blogBySlug = new Map();
  for (const p of seedBlogPosts) { if (p && p.slug) blogBySlug.set(p.slug, p); }
  for (const p of mdPosts) { if (p && p.slug) blogBySlug.set(p.slug, p); }
  for (const p of liveBlogPosts) {
    if (!p || !p.slug) continue;
    if (p.status === 'deleted') blogBySlug.delete(p.slug);
    else blogBySlug.set(p.slug, p);
  }
  const publishedPosts = Array.from(blogBySlug.values())
    .filter((p) => p && p.slug && p.status === 'published');
  const publicListById = new Map(publicLists.map((l) => [l.id, l]));
  const publicExpById = new Map(publicExps.map((e) => [e.id, e]));
  const countryBySlug = new Map(countryPages.map((c) => [c.slug, c]));

  const sitemapUrls = [];

  // 1. Homepage (/)
  const homeLinks = publicExps.slice(0, 12).map((e) => `<li><a href="/experience/${esc(e._slug)}/">${esc(e.title)}</a></li>`).join('\n      ');
  const homeListLinks = publicLists.slice(0, 8).map((l) => `<li><a href="/lists/${esc(l._slug)}/">${esc(l.title)}</a></li>`).join('\n      ');
  const homeCountryLinks = countryPages.map((c) => `<li><a href="/countries/${esc(c.slug)}/">Feelings of ${esc(c.name)}</a></li>`).join('\n      ');
  const homeStoryLinks = publishedPosts.slice(0, 4).map((p) => `<li><a href="/blog/${esc(p.slug)}/">${esc(p.title)}</a>: ${esc(p.description || '')}</li>`).join('\n      ');
  writeFile('index.html', injectSeo(templateHtml, {
    title: 'Sensoory | Rate Human Feelings and Experiences',
    description: 'Movies have Letterboxd. Feelings have Sensoory. Rate small human moments out of five, keep your memories and discover what to feel next.',
    canonicalUrl: dirUrl(''),
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'Sensoory',
      url: dirUrl(''),
      description: 'Movies have Letterboxd. Feelings have Sensoory. Rate small human moments out of five, keep your memories and discover what to feel next.'
    },
    seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-6">
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">Sensoory | Rate Human Feelings and Experiences</h1>
    <p>Movies have Letterboxd. Feelings have Sensoory. Appreciate life's little pleasures, rate real human moments out of five, keep private mood notes, and discover what to feel next.</p>
    <nav><a href="/experiences/">Browse all ${publicExps.length} experiences</a> · <a href="/discover/">Discover</a> · <a href="/calendar/">Mood Calendar</a> · <a href="/lists/">Browse ${publicLists.length} curated lists</a> · <a href="/blog/">Stories</a> · <a href="/contact/">Contact</a></nav>
    <section>
      <h2>How Sensoory works</h2>
      <p>Sensoory is a calm journal for noticing real human moments, rating what they actually felt like out of five, and keeping a private record of your everyday moods.</p>
      <h3>What Sensoory is</h3>
      <p>Instead of tracking only major milestones, Sensoory lets you remember quiet comforts, sensory details, and memorable travel moments in one place.</p>
      <h3>Rate experiences out of five</h3>
      <p>Score any moment in half-star steps from 0.5 to 5, mark it Tried or Want to Try, and add a short field note. Start with <a href="/lists/25-experiences-everyone-should-try/">25 Experiences Everyone Should Try</a> or browse <a href="/experiences/">all ${publicExps.length} experiences</a>.</p>
      <h3>Mood calendar and personal memories</h3>
      <p>Record how each day felt in your <a href="/calendar/">Mood Calendar</a> with no streaks and no pressure. Your mood check-ins stay private while your memories help you see what brings you calm.</p>
      <h3>Discover by feeling, category or country</h3>
      <p>Explore themed <a href="/lists/">curated lists</a>, read calm essays in <a href="/blog/">Stories</a>, or browse everyday country guides like <a href="/countries/japan/">Japan</a>, <a href="/countries/india/">India</a>, <a href="/countries/france/">France</a> and <a href="/countries/uk/">the UK</a>.</p>
    </section>
    <section><h2>Latest Stories</h2><ul>${homeStoryLinks}</ul><p><a href="/blog/">Read all stories</a></p></section>
    <section><h2>Popular Experiences</h2><ul>${homeLinks}</ul></section>
    <section><h2>Curated Lists</h2><ul>${homeListLinks}</ul></section>
    <section><h2>Feelings by Country</h2><ul>${homeCountryLinks}</ul></section>
  </main>`
  }));
  sitemapUrls.push({ loc: dirUrl(''), priority: '1.0', changefreq: 'daily' });

  // 2. Experiences index (/experiences/)
  const hubPriorityListIds = ['list-editorial-25-try', 'list-editorial-small-pleasures', 'list-editorial-instant-calm', 'list-curated-06', 'list-curated-13'];
  const hubPriorityListHtml = hubPriorityListIds
    .map((id) => publicListById.get(id))
    .filter(Boolean)
    .map((l) => `<li><a href="/lists/${esc(l._slug)}/">${esc(l.title)}</a></li>`)
    .join('\n      ');
  const hubCountryHtml = countryPages.slice(0, 6)
    .map((c) => `<li><a href="/countries/${esc(c.slug)}/">Feelings of ${esc(c.name)}</a></li>`)
    .join('\n      ');
  const hubStorySlugs = [
    'why-does-a-cold-pillow-feel-so-good',
    'why-do-childhood-smells-bring-back-memories-so-strongly',
    'quiet-things-to-do-when-you-feel-lonely-at-home',
    'things-to-feel-in-japan-not-just-things-to-do'
  ];
  const hubStoryHtml = hubStorySlugs
    .map((sl) => blogBySlug.get(sl))
    .filter((p) => p && p.status === 'published')
    .map((p) => `<li><a href="/blog/${esc(p.slug)}/">${esc(p.title)}</a></li>`)
    .join('\n      ');
  const allExpLinks = publicExps.map((e) => `<li><a href="/experience/${esc(e._slug)}/">${esc(e.title)}</a></li>`).join('\n      ');
  writeFile('experiences/index.html', injectSeo(templateHtml, {
    title: 'All Life Experiences: Sensoory',
    description: `Explore ${publicExps.length} canonical human experiences across sensory moments, food, travel, nature, and everyday life. Filter by feeling, category, cost, or country.`,
    canonicalUrl: dirUrl('experiences'),
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'CollectionPage',
          name: 'All Life Experiences: Sensoory',
          description: `Explore ${publicExps.length} canonical human experiences across sensory moments, food, travel, nature, and everyday life.`,
          url: dirUrl('experiences'),
          isPartOf: { '@type': 'WebSite', name: 'Sensoory', url: dirUrl('') }
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: dirUrl('') },
            { '@type': 'ListItem', position: 2, name: 'Experiences', item: dirUrl('experiences') }
          ]
        }
      ]
    },
    seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-6">
    <nav><a href="/">Home</a> / Experiences</nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">All Life Experiences (${publicExps.length})</h1>
    <p>Explore ${publicExps.length} canonical human experiences across sensory moments, food, travel, nature, and everyday life. Filter by feeling, category, cost, or setting, or jump into curated lists, country guides, and calm essays in Stories.</p>
    <section>
      <h2>Browse by feeling, collection or country</h2>
      <p>Use the Sensoory archive to narrow everyday moments by mood, budget, solo or group setting, and category, or start with a themed collection below.</p>
      <h3>Priority Lists</h3>
      <ul>${hubPriorityListHtml}</ul>
      <p><a href="/lists/">Browse all ${publicLists.length} curated lists</a></p>
      <h3>Country Guides</h3>
      <ul>${hubCountryHtml}</ul>
      <p><a href="/discover/">Explore all ${countryPages.length} countries</a></p>
      <h3>Stories to Read</h3>
      <ul>${hubStoryHtml}</ul>
      <p><a href="/blog/">Read all stories</a></p>
    </section>
    <section>
      <h2>Full Experience Archive</h2>
      <ul>${allExpLinks}</ul>
    </section>
  </main>`
  }));
  sitemapUrls.push({ loc: dirUrl('experiences'), priority: '0.9', changefreq: 'daily' });

  // 2b. Discover hub (/discover/)
  writeFile('discover/index.html', injectSeo(templateHtml, {
    title: 'Discover Feelings: Sensoory',
    description: 'Explore human feelings by mood, season, country, curated lists, and community showdowns on Sensoory.',
    canonicalUrl: dirUrl('discover'),
    seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-6">
    <nav><a href="/">Home</a> / Discover</nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">Discover Feelings</h1>
    <p>Explore curated lists, countries, showdowns, and everyday moments.</p>
    <section><h2>Countries</h2><ul>${homeCountryLinks}</ul></section>
  </main>`
  }));
  sitemapUrls.push({ loc: dirUrl('discover'), priority: '0.8', changefreq: 'weekly' });

  // 3. Lists index (/lists/)
  const allListLinks = publicLists.map((l) => `<li><a href="/lists/${esc(l._slug)}/">${esc(l.title)}</a>: ${esc(l.description || '')}</li>`).join('\n      ');
  writeFile('lists/index.html', injectSeo(templateHtml, {
    title: 'Community Experience Lists: Sensoory',
    description: `Browse ${publicLists.length} curated collections of life experiences on Sensoory.`,
    canonicalUrl: dirUrl('lists'),
    seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-6">
    <nav><a href="/">Home</a> / Lists</nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">Community Experience Lists (${publicLists.length})</h1>
    <p>Curated collections of grounding, memorable, and unusual human experiences.</p>
    <ul>${allListLinks}</ul>
  </main>`
  }));
  sitemapUrls.push({ loc: dirUrl('lists'), priority: '0.9', changefreq: 'daily' });

  // 3b. Country pages (/countries/<slug>/)
  for (const cp of countryPages) {
    const cSlug = cp.slug || slugify(cp.name);
    if (!cSlug) continue;
    const cExps = (cp.experienceIds || []).map((id) => expById.get(id)).filter(Boolean);
    const cExpsHtml = cExps.map((e) => `<li><a href="/experience/${esc(e.slug || slugify(e.title))}/">${esc(e.title)}</a></li>`).join('\n      ');
    const cStories = publishedPosts.filter((p) => p.relatedCountry === cSlug);
    const cStoriesHtml = cStories.length
      ? `<section><h2>Related Stories</h2><ul>${cStories.map((p) => `<li><a href="/blog/${esc(p.slug)}/">${esc(p.title)}</a></li>`).join('')}</ul></section>`
      : '';
    writeFile(`countries/${cSlug}/index.html`, injectSeo(templateHtml, {
      title: `Feelings of ${cp.name}: Sensoory`,
      description: cp.intro || `Explore everyday sensory and travel feelings of ${cp.name} on Sensoory.`,
      canonicalUrl: dirUrl(`countries/${cSlug}`),
      seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-4">
    <nav><a href="/">Home</a> / <a href="/discover/">Discover</a> / ${esc(cp.name)}</nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">Feelings of ${esc(cp.name)}</h1>
    <p>${esc(cp.intro || '')}</p>
    <p>${esc(cp.seasonNote || '')}</p>
    <section><h2>Experiences in ${esc(cp.name)}</h2><ul>${cExpsHtml}</ul></section>
    ${cStoriesHtml}
  </main>`
    }));
    sitemapUrls.push({ loc: dirUrl(`countries/${cSlug}`), priority: '0.8', changefreq: 'weekly' });
  }

  // 3c. Calendar (/calendar/) and Contact (/contact/)
  writeFile('calendar/index.html', injectSeo(templateHtml, {
    title: 'Mood Calendar: Sensoory',
    description: 'Check in daily with how you feel in your private Sensoory mood calendar. No streaks, no pressure, synced privately across devices.',
    canonicalUrl: dirUrl('calendar'),
    seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-4">
    <nav><a href="/">Home</a> / Calendar</nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">Sensoory Mood Calendar</h1>
    <p>Keep a private daily check-in of how you feel, add optional notes, and revisit your month recap without streaks or pressure.</p>
  </main>`
  }));
  sitemapUrls.push({ loc: dirUrl('calendar'), priority: '0.7', changefreq: 'monthly' });

  writeFile('contact/index.html', injectSeo(templateHtml, {
    title: 'Help & Contact: Sensoory',
    description: 'Get help, share feedback, or contact the Sensoory team.',
    canonicalUrl: dirUrl('contact'),
    seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-4">
    <nav><a href="/">Home</a> / Contact</nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">Help &amp; Contact</h1>
    <p>Questions, feedback, or suggestions for Sensoory? Reach out anytime.</p>
  </main>`
  }));

  // 4. Individual Experience pages (/experience/<slug>/)
  // All public experience pages remain generated & live; only signature priority pages enter sitemap.xml
  for (const e of publicExps) {
    const ratingStats = buildRatingStats(e.id, liveRatings, liveReviews);
    const ratingSummary = buildRatingSummaryText(e.id, liveRatings, liveReviews);
    const cats = (e.categories || []).join(', ');
    const editorialRelExps = (e.editorial?.relatedExperienceIds || [])
      .map((id) => publicExpById.get(id))
      .filter((x) => x && x.id !== e.id);
    const editorialRelSet = new Set(editorialRelExps.map((x) => x.id));
    const fallbackRelExps = publicExps
      .filter((x) => x.id !== e.id && !editorialRelSet.has(x.id) && (x.categories || []).some((c) => (e.categories || []).includes(c)));
    const related = [...editorialRelExps, ...fallbackRelExps].slice(0, 6);
    const relatedHtml = related.map((x) => `<li><a href="/experience/${esc(x._slug)}/">${esc(x.title)}</a></li>`).join('\n      ');

    const expListSeen = new Set();
    const expLists = [];
    for (const l of publicLists) {
      if ((l.experienceIds || []).includes(e.id)) {
        expListSeen.add(l.id);
        expLists.push(l);
      }
    }
    for (const relListId of (e.editorial?.relatedListIds || [])) {
      if (expListSeen.has(relListId)) continue;
      const found = publicListById.get(relListId);
      if (found) {
        expListSeen.add(found.id);
        expLists.push(found);
      }
    }
    const expListsHtml = expLists.length
      ? `<section><h2>In These Lists</h2><ul>${expLists.slice(0, 5).map((l) => `<li><a href="/lists/${esc(l._slug)}/">${esc(l.title)}</a></li>`).join('\n      ')}</ul></section>`
      : '';

    const expStories = publishedPosts.filter((p) => Array.isArray(p.relatedExperiences) && p.relatedExperiences.includes(e.id));
    const expStoriesHtml = expStories.length
      ? `<section><h2>Related Stories</h2><ul>${expStories.map((p) => `<li><a href="/blog/${esc(p.slug)}/">${esc(p.title)}</a></li>`).join('\n      ')}</ul></section>`
      : '';

    const editorialHtml = e.editorial && Array.isArray(e.editorial.sections) && e.editorial.sections.length
      ? `<section>
      ${e.editorial.lead ? `<p>${esc(e.editorial.lead)}</p>` : ''}
      ${e.editorial.sections.map((sec) => `
        <h2>${esc(sec.heading)}</h2>
        ${(sec.paragraphs || []).map((para) => `<p>${esc(para)}</p>`).join('\n        ')}
      `).join('\n      ')}
    </section>`
      : '';

    const expCanonical = dirUrl(`experience/${e._slug}`);
    const expGraph = [
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: dirUrl('') },
          { '@type': 'ListItem', position: 2, name: 'Experiences', item: dirUrl('experiences') },
          { '@type': 'ListItem', position: 3, name: e.title, item: expCanonical }
        ]
      }
    ];
    // Only emit AggregateRating when genuine ratings exist in Firestore (never invent ratings)
    if (ratingStats.total > 0 && ratingStats.average !== null) {
      expGraph.push({
        '@type': 'Thing',
        name: e.title,
        description: e.editorial?.lead || e.description || '',
        url: expCanonical,
        aggregateRating: {
          '@type': 'AggregateRating',
          ratingValue: ratingStats.average,
          bestRating: 5,
          worstRating: 0.5,
          ratingCount: ratingStats.total
        }
      });
    }

    writeFile(`experience/${e._slug}/index.html`, injectSeo(templateHtml, {
      title: `${e.title}: Sensoory`,
      description: e.editorial?.lead || e.description || `Read community ratings and reviews for "${e.title}" on Sensoory.`,
      canonicalUrl: expCanonical,
      ogType: 'article',
      jsonLd: { '@context': 'https://schema.org', '@graph': expGraph },
      seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-4">
    <nav><a href="/">Home</a> / <a href="/experiences/">Experiences</a> / ${esc(e.title)}</nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">${esc(e.title)}</h1>
    <p>${esc(e.description || '')}</p>
    <p><strong>Categories:</strong> ${esc(cats)}</p>
    <p>${esc(ratingSummary)}</p>
    ${editorialHtml}
    ${expListsHtml}
    ${expStoriesHtml}
    <section><h2>Related Experiences</h2><ul>${relatedHtml}</ul></section>
  </main>`
    }));
    if (PRIORITY_EXPERIENCE_SLUGS.has(e._slug)) {
      sitemapUrls.push({
        loc: expCanonical,
        priority: '0.8',
        changefreq: 'weekly',
        lastmod: toValidLastmod(e.updatedAt || e.createdAt)
      });
    }
  }

  // 5. Individual Public List pages (/lists/<slug>/)
  // All public list pages remain generated & live; only priority curated lists enter sitemap.xml
  for (const l of publicLists) {
    const items = (l.experienceIds || []).map((id) => expById.get(id)).filter((x) => x && !['merged', 'pending', 'removed', 'deleted'].includes(x.status));
    const listCanonical = dirUrl(`lists/${l._slug}`);
    const introHtml = l.editorial && Array.isArray(l.editorial.introParagraphs) && l.editorial.introParagraphs.length
      ? l.editorial.introParagraphs.map((para) => `<p>${esc(para)}</p>`).join('\n    ')
      : '';
    const itemsHtml = items.map((x) => {
      const slug = x.slug || slugify(x.title);
      const note = l.editorial?.itemNotes?.[x.id] || '';
      return note
        ? `<li><a href="/experience/${esc(slug)}/">${esc(x.title)}</a>: ${esc(note)}</li>`
        : `<li><a href="/experience/${esc(slug)}/">${esc(x.title)}</a></li>`;
    }).join('\n      ');

    const relListsHtml = (l.editorial?.relatedListIds || [])
      .map((id) => publicListById.get(id))
      .filter(Boolean)
      .map((rl) => `<li><a href="/lists/${esc(rl._slug)}/">${esc(rl.title)}</a></li>`)
      .join('\n      ');
    const relStoriesHtml = (l.editorial?.relatedStorySlugs || [])
      .map((sl) => blogBySlug.get(sl))
      .filter((p) => p && p.status === 'published')
      .map((p) => `<li><a href="/blog/${esc(p.slug)}/">${esc(p.title)}</a></li>`)
      .join('\n      ');
    const relCountriesHtml = (l.editorial?.relatedCountrySlugs || [])
      .map((sl) => countryBySlug.get(sl))
      .filter(Boolean)
      .map((c) => `<li><a href="/countries/${esc(c.slug)}/">Feelings of ${esc(c.name)}</a></li>`)
      .join('\n      ');
    const listKeepExploringHtml = (relListsHtml || relStoriesHtml || relCountriesHtml)
      ? `<section>
      <h2>Keep Exploring</h2>
      ${relListsHtml ? `<h3>Related Lists</h3><ul>${relListsHtml}</ul>` : ''}
      ${relStoriesHtml ? `<h3>Related Stories</h3><ul>${relStoriesHtml}</ul>` : ''}
      ${relCountriesHtml ? `<h3>Country Guides</h3><ul>${relCountriesHtml}</ul>` : ''}
    </section>`
      : '';

    const listJsonLd = {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'CollectionPage',
          name: l.title,
          description: l.description || `A curated list of ${items.length} experiences on Sensoory.`,
          url: listCanonical,
          isPartOf: { '@type': 'WebSite', name: 'Sensoory', url: dirUrl('') }
        },
        {
          '@type': 'ItemList',
          name: l.title,
          numberOfItems: items.length,
          itemListOrder: l.ranked ? 'https://schema.org/ItemListOrderAscending' : 'https://schema.org/ItemListUnordered',
          itemListElement: items.map((x, idx) => ({
            '@type': 'ListItem',
            position: idx + 1,
            name: x.title,
            url: dirUrl(`experience/${x.slug || slugify(x.title)}`)
          }))
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: dirUrl('') },
            { '@type': 'ListItem', position: 2, name: 'Lists', item: dirUrl('lists') },
            { '@type': 'ListItem', position: 3, name: l.title, item: listCanonical }
          ]
        }
      ]
    };

    writeFile(`lists/${l._slug}/index.html`, injectSeo(templateHtml, {
      title: `${l.title}: List on Sensoory`,
      description: l.description || `A curated list of ${items.length} experiences on Sensoory.`,
      canonicalUrl: listCanonical,
      jsonLd: listJsonLd,
      seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-4">
    <nav><a href="/">Home</a> / <a href="/lists/">Lists</a> / ${esc(l.title)}</nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">${esc(l.title)}</h1>
    <p>${esc(l.description || '')}</p>
    ${introHtml}
    <p>Curated by ${esc(l.username || 'Sensoory Editorial')} · ${items.length} experiences</p>
    <ol>${itemsHtml}</ol>
    ${listKeepExploringHtml}
  </main>`
    }));
    if (PRIORITY_LIST_SLUGS.has(l._slug)) {
      sitemapUrls.push({
        loc: listCanonical,
        priority: '0.8',
        changefreq: 'weekly',
        lastmod: toValidLastmod(l.updatedAt || l.createdAt)
      });
    }
  }

  // 6. Public Member Profile pages (/members/<username>/)
  // Kept live and prerendered, omitted from priority sitemap.xml
  for (const u of publicMembers) {
    const uname = String(u.username).trim();
    const display = u.displayName || uname;
    const desc = u.bio || `${display} (@${uname}) on Sensoory: human experience journal.`;
    writeFile(`members/${uname}/index.html`, injectSeo(templateHtml, {
      title: `${display} (@${uname}): Sensoory`,
      description: desc,
      canonicalUrl: dirUrl(`members/${encodeURIComponent(uname)}`),
      ogType: 'profile',
      seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-4">
    <nav><a href="/">Home</a> / <a href="/experiences/">Experiences</a></nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">${esc(display)} (@${esc(uname)})</h1>
    <p>${esc(desc)}</p>
  </main>`
    }));
  }

  // 6b. Blog & Stories (/blog/, /blog/<slug>/, /blog/rss.xml, /feed.xml, /llms.txt)
  const latestBlogLastmod = publishedPosts
    .map((p) => toValidLastmod(p.updatedAt || p.publishedAt))
    .filter(Boolean)
    .sort()
    .pop() || null;

  const blogListHtml = publishedPosts
    .map((p) => `<li><a href="/blog/${esc(p.slug)}/">${esc(p.title)}</a> (${esc(p.updatedAt || p.publishedAt || '')}): ${esc(p.description || '')}</li>`)
    .join('\n      ');

  writeFile('blog/index.html', injectSeo(templateHtml, {
    title: 'Stories & Guides: Sensoory',
    description: 'Calm, human stories about small pleasures, everyday feelings, nostalgia, and travel moments.',
    canonicalUrl: dirUrl('blog'),
    seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-6">
    <nav><a href="/">Home</a> / Stories</nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">Sensoory Stories</h1>
    <p>Thoughtful essays on small everyday pleasures, feelings explained, nostalgia, and travel moments.</p>
    <ul>${blogListHtml}</ul>
  </main>`
  }));
  sitemapUrls.push({ loc: dirUrl('blog'), priority: '0.9', changefreq: 'weekly', lastmod: latestBlogLastmod });

  for (const p of publishedPosts) {
    const postUrl = dirUrl(`blog/${encodeURIComponent(p.slug)}`);
    const postLastmod = toValidLastmod(p.updatedAt || p.publishedAt);
    const postPublished = toValidLastmod(p.publishedAt) || postLastmod;
    const relExps = (p.relatedExperiences || []).map((id) => expById.get(id)).filter(Boolean);
    const sectionsHtml = (p.sections || []).map((s) => `
      <section id="${esc(s.id)}">
        <h2>${esc(s.heading)}</h2>
        ${(s.paragraphs || []).map((para) => `<p>${esc(para)}</p>`).join('\n        ')}
        ${(s.bullets && s.bullets.length) ? `<ul>${s.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
      </section>`).join('\n    ');
    const faqHtml = (p.faq && p.faq.length) ? `
      <section>
        <h2>Frequently asked questions</h2>
        ${p.faq.map((f) => `<div><h3>${esc(f.q)}</h3><p>${esc(f.a)}</p></div>`).join('\n        ')}
      </section>` : '';
    const relExpsHtml = relExps.length ? `
      <section>
        <h2>Feelings mentioned in this story</h2>
        <ul>${relExps.map((e) => `<li><a href="/experience/${esc(e.slug || slugify(e.title))}/">${esc(e.title)}</a></li>`).join('')}</ul>
      </section>` : '';

    const ldGraph = [
      {
        '@type': 'Article',
        headline: p.title,
        description: p.description,
        author: { '@type': 'Person', name: p.author || 'Ruban Rajasekaran' },
        publisher: { '@type': 'Organization', name: 'Sensoory', url: dirUrl('') },
        ...(postPublished ? { datePublished: postPublished } : {}),
        ...(postLastmod ? { dateModified: postLastmod } : {}),
        mainEntityOfPage: postUrl
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: dirUrl('') },
          { '@type': 'ListItem', position: 2, name: 'Stories', item: dirUrl('blog') },
          { '@type': 'ListItem', position: 3, name: p.title, item: postUrl }
        ]
      }
    ];
    if (p.faq && p.faq.length) {
      ldGraph.push({
        '@type': 'FAQPage',
        mainEntity: p.faq.map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a }
        }))
      });
    }

    writeFile(`blog/${p.slug}/index.html`, injectSeo(templateHtml, {
      title: `${p.title}: Sensoory`,
      description: p.description || p.directAnswer || p.title,
      canonicalUrl: postUrl,
      ogType: 'article',
      jsonLd: { '@context': 'https://schema.org', '@graph': ldGraph },
      seoBodyHtml: `<article class="max-w-3xl mx-auto px-4 py-12 space-y-6">
    <nav><a href="/">Home</a> / <a href="/blog/">Stories</a> / ${esc(p.pillar || 'Story')}</nav>
    <h1>${esc(p.title)}</h1>
    <p>By ${esc(p.author || 'Ruban Rajasekaran')}${postPublished ? ` · Published ${esc(postPublished)}` : ''}${postLastmod ? ` · Updated ${esc(postLastmod)}` : ''}</p>
    <p><strong>Quick answer:</strong> ${esc(p.directAnswer || p.description || '')}</p>
    ${sectionsHtml}
    ${faqHtml}
    ${relExpsHtml}
  </article>`
    }));
    sitemapUrls.push({ loc: postUrl, priority: '0.8', changefreq: 'monthly', lastmod: postLastmod });
  }

  // RSS Feed (/blog/rss.xml and /feed.xml)
  const rssItems = publishedPosts.map((p) => `    <item>
      <title>${esc(p.title)}</title>
      <link>${dirUrl(`blog/${encodeURIComponent(p.slug)}`)}</link>
      <guid>${dirUrl(`blog/${encodeURIComponent(p.slug)}`)}</guid>
      <pubDate>${new Date((p.publishedAt || TODAY) + 'T00:00:00Z').toUTCString()}</pubDate>
      <description>${esc(p.description || p.directAnswer || '')}</description>
    </item>`).join('\n');
  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Sensoory Stories</title>
    <link>${dirUrl('blog')}</link>
    <description>Calm, human stories about small pleasures, everyday feelings, nostalgia, and travel moments.</description>
    <language>en</language>
${rssItems}
  </channel>
</rss>
`;
  writeFile('blog/rss.xml', rssXml);
  writeFile('feed.xml', rssXml);

  // llms.txt (accurate summary of Sensoory for AI answer engines)
  const llmsTxt = `# Sensoory
> Movies have Letterboxd. Feelings have Sensoory.

Sensoory is a calm, human-centered web platform for appreciating life's little pleasures, rating everyday experiences, keeping a private daily mood calendar, and remembering meaningful moments. Sensoory is a personal journal, not therapy or medical advice.

## Key Pages
- Home: ${dirUrl('')}
- Experiences Catalogue: ${dirUrl('experiences')}
- Discover: ${dirUrl('discover')}
- Mood Calendar: ${dirUrl('calendar')}
- Curated Lists: ${dirUrl('lists')}
- Stories & Guides: ${dirUrl('blog')}
- Contact: ${dirUrl('contact')}
- RSS Feed: ${SITE_URL}/blog/rss.xml

## Published Stories
${publishedPosts.map((p) => `- ${p.title}: ${dirUrl(`blog/${encodeURIComponent(p.slug)}`)}`).join('\n')}
`;
  writeFile('llms.txt', llmsTxt);

  // 7. Write sitemap.xml inside dist/ (priority pages only, trailing slashes, honest lastmod only)
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...sitemapUrls.map((u) => {
      const lines = [
        '  <url>',
        `    <loc>${esc(u.loc)}</loc>`,
        ...(u.lastmod ? [`    <lastmod>${esc(u.lastmod)}</lastmod>`] : []),
        `    <changefreq>${u.changefreq}</changefreq>`,
        `    <priority>${u.priority}</priority>`,
        '  </url>'
      ];
      return lines.join('\n');
    }),
    '</urlset>',
    ''
  ].join('\n');
  writeFile('sitemap.xml', xml);

  // 8. Write robots.txt inside dist/
  const robots = `User-agent: *
Allow: /
Disallow: /moderation
Disallow: /settings
Disallow: /activity

Sitemap: ${SITE_URL}/sitemap.xml
`;
  writeFile('robots.txt', robots);

  // 9. Copy SPA fallback 404.html so any unknown/new dynamic clean URL still boots the app cleanly
  writeFile('404.html', templateHtml);

  // 10. Android App Links (.well-known/assetlinks.json) and .nojekyll for GitHub Pages dotfile serving
  writeFile('.nojekyll', '');
  const rawFingerprints = (process.env.SENSOORY_APP_LINKS_SHA256 || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const fingerprints = rawFingerprints.length > 0
    ? rawFingerprints
    : ['REPLACE_WITH_PLAY_APP_SIGNING_SHA256_FINGERPRINT'];
  const assetLinks = [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: 'com.sensoory.app',
        sha256_cert_fingerprints: fingerprints
      }
    }
  ];
  writeFile('.well-known/assetlinks.json', JSON.stringify(assetLinks, null, 2) + '\n');

  const totalGeneratedPages = 7 + publicExps.length + publicLists.length + countryPages.length + publishedPosts.length + publicMembers.length;
  console.log(`[seo] Build complete -> dist/`);
  console.log(`[seo] Pages generated: ${totalGeneratedPages} (${publicExps.length} experiences, ${publicLists.length} lists, ${countryPages.length} countries, ${publishedPosts.length} blog posts, ${publicMembers.length} public members)`);
  console.log(`[seo] Priority sitemap URLs: ${sitemapUrls.length}`);
  console.log(`[seo] SW cache: ${swCacheName} (app.css=${assetHashes.appCss}, app.js=${assetHashes.appJs}, mobile-adaptive.css=${assetHashes.mobileCss}, sensory-engine.js=${assetHashes.sensoryJs})`);
  console.log(`[seo] Data hashes: experiences=${assetHashes.dataExperiences}, lists=${assetHashes.dataLists}, countries=${assetHashes.dataCountries}, blog-posts=${assetHashes.dataBlogPosts}, art-themes=${assetHashes.dataArtThemes}`);
}

main().catch((err) => {
  console.error('[seo] Build failed:', err);
  process.exit(1);
});
