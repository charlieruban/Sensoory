// generate-seo.mjs
// Builds static prerendered HTML pages for GitHub Pages + sitemap.xml + robots.txt
// for sensoory.com directly from index.html (and live public Firestore REST API when reachable).
//
// Usage: node generate-seo.mjs
// Output directory: ./dist (deployed to GitHub Pages by .github/workflows/seo-build.yml)

import fs from 'node:fs';
import path from 'node:path';

const SITE_URL = 'https://sensoory.com';
const PROJECT_ID = 'sensoory-95265';
const BASE_PATH = `projects/${PROJECT_ID}/databases/(default)/documents/artifacts/${PROJECT_ID}/public/data`;
const FS_BASE = `https://firestore.googleapis.com/v1/${BASE_PATH}`;
const DIST_DIR = path.resolve('dist');
const TODAY = new Date().toISOString().slice(0, 10);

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

function extractJsonArray(src, constName) {
  const re = new RegExp(`const ${constName} = (\\[[\\s\\S]*?\\]);`);
  const m = src.match(re);
  if (!m) return [];
  try {
    return JSON.parse(m[1]);
  } catch (e) {
    console.warn(`[seo] Could not parse ${constName}: ${e.message}`);
    return [];
  }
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

  // Inject semantic HTML inside <div id="app"> for crawlers without JS.
  // When the SPA boots, render() replaces #app immediately without changing the visual design.
  if (seoBodyHtml) {
    out = out.replace(
      /<div id="app" class="flex-1 flex flex-col">[\s\S]*?<\/div>\s*<!-- Guest Save-Taste Floating Bar Root -->/,
      `<div id="app" class="flex-1 flex flex-col">\n${seoBodyHtml}\n  </div>\n\n  <!-- Guest Save-Taste Floating Bar Root -->`
    );
  }

  if (jsonLd) {
    const ldTag = `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>`;
    out = out.replace('</head>', `  ${ldTag}\n</head>`);
  }
  return out;
}

function buildRatingSummaryText(expId, ratings, reviews) {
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
  if (total === 0) return 'Not rated yet: be the first to log and review this experience on Sensoory.';
  const sum = Array.from(map.values()).reduce((a, b) => a + b, 0);
  const avg = (sum / total).toFixed(1);
  return `Community rating: ${avg} / 5.0 from ${total} rating${total === 1 ? '' : 's'} and ${writtenCount} written review${writtenCount === 1 ? '' : 's'}.`;
}

async function main() {
  const templateHtml = fs.readFileSync('index.html', 'utf8');

  // Clean & recreate dist/
  if (fs.existsSync(DIST_DIR)) fs.rmSync(DIST_DIR, { recursive: true, force: true });
  ensureDir(DIST_DIR);

  // Copy static assets that exist in repo root (keeps CNAME, manifest, sw.js, css, js, icons intact)
  const skipEntries = new Set(['.git', '.github', 'dist', 'node_modules', 'generate-seo.mjs', 'sitemap.xml', 'robots.txt', 'index.html']);
  for (const entry of fs.readdirSync('.')) {
    if (skipEntries.has(entry)) continue;
    const srcPath = path.resolve(entry);
    const dstPath = path.join(DIST_DIR, entry);
    fs.cpSync(srcPath, dstPath, { recursive: true });
  }

  // Load seed data from index.html
  const seedExps = extractJsonArray(templateHtml, 'SEED_EXPERIENCES');
  const seedLists = extractJsonArray(templateHtml, 'SEED_LISTS');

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
        status: e.status || base.status
      });
    } else {
      expById.set(e.id, e);
    }
  }
  const publicExps = [];
  const seenExpSlugs = new Set();
  for (const e of expById.values()) {
    if (['merged', 'pending', 'removed', 'deleted'].includes(e.status)) continue;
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
        experienceIds: (l.adminEdited && Array.isArray(l.experienceIds)) ? l.experienceIds : base.experienceIds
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

  const sitemapUrls = [];

  // 1. Homepage (/)
  const homeLinks = publicExps.slice(0, 12).map((e) => `<li><a href="/experience/${esc(e._slug)}">${esc(e.title)}</a></li>`).join('\n      ');
  const homeListLinks = publicLists.slice(0, 8).map((l) => `<li><a href="/lists/${esc(l._slug)}">${esc(l.title)}</a></li>`).join('\n      ');
  writeFile('index.html', injectSeo(templateHtml, {
    title: 'Sensoory: Anything worth experiencing is worth reviewing',
    description: "Track experiences you've tried. Save the ones you want to feel. Tell your friends what's worth it. Browse 520+ human experiences on Sensoory.",
    canonicalUrl: `${SITE_URL}/`,
    seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-6">
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">Sensoory: Anything worth experiencing is worth reviewing</h1>
    <p>Track experiences you've tried, save the ones you want to feel, and tell your friends what's worth it.</p>
    <nav><a href="/experiences">Browse all ${publicExps.length} experiences</a> · <a href="/lists">Browse ${publicLists.length} curated lists</a></nav>
    <section><h2>Popular Experiences</h2><ul>${homeLinks}</ul></section>
    <section><h2>Curated Lists</h2><ul>${homeListLinks}</ul></section>
  </main>`
  }));
  sitemapUrls.push({ loc: `${SITE_URL}/`, priority: '1.0', changefreq: 'daily' });

  // 2. Experiences index (/experiences/index.html)
  const allExpLinks = publicExps.map((e) => `<li><a href="/experience/${esc(e._slug)}">${esc(e.title)}</a></li>`).join('\n      ');
  writeFile('experiences/index.html', injectSeo(templateHtml, {
    title: 'All Life Experiences: Sensoory',
    description: `Explore ${publicExps.length} canonical human experiences across sensory moments, food, travel, nature, and everyday life.`,
    canonicalUrl: `${SITE_URL}/experiences`,
    seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-6">
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">All Life Experiences (${publicExps.length})</h1>
    <p>Explore canonical human experiences across sensory moments, food, travel, nature, and everyday life.</p>
    <ul>${allExpLinks}</ul>
  </main>`
  }));
  sitemapUrls.push({ loc: `${SITE_URL}/experiences`, priority: '0.9', changefreq: 'daily' });

  // 3. Lists index (/lists/index.html)
  const allListLinks = publicLists.map((l) => `<li><a href="/lists/${esc(l._slug)}">${esc(l.title)}</a>: ${esc(l.description || '')}</li>`).join('\n      ');
  writeFile('lists/index.html', injectSeo(templateHtml, {
    title: 'Community Experience Lists: Sensoory',
    description: `Browse ${publicLists.length} curated collections of life experiences on Sensoory.`,
    canonicalUrl: `${SITE_URL}/lists`,
    seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-6">
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">Community Experience Lists (${publicLists.length})</h1>
    <p>Curated collections of grounding, memorable, and unusual human experiences.</p>
    <ul>${allListLinks}</ul>
  </main>`
  }));
  sitemapUrls.push({ loc: `${SITE_URL}/lists`, priority: '0.9', changefreq: 'daily' });

  // 4. Individual Experience pages (/experience/<slug>/index.html)
  for (const e of publicExps) {
    const ratingSummary = buildRatingSummaryText(e.id, liveRatings, liveReviews);
    const cats = (e.categories || []).join(', ');
    const related = publicExps.filter((x) => x.id !== e.id && (x.categories || []).some((c) => (e.categories || []).includes(c))).slice(0, 6);
    const relatedHtml = related.map((x) => `<li><a href="/experience/${esc(x._slug)}">${esc(x.title)}</a></li>`).join('\n      ');
    writeFile(`experience/${e._slug}/index.html`, injectSeo(templateHtml, {
      title: `${e.title}: Sensoory`,
      description: e.description || `Read community ratings and reviews for "${e.title}" on Sensoory.`,
      canonicalUrl: `${SITE_URL}/experience/${e._slug}`,
      ogType: 'article',
      seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-4">
    <nav><a href="/">Home</a> / <a href="/experiences">Experiences</a></nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">${esc(e.title)}</h1>
    <p>${esc(e.description || '')}</p>
    <p><strong>Categories:</strong> ${esc(cats)}</p>
    <p>${esc(ratingSummary)}</p>
    <section><h2>Related Experiences</h2><ul>${relatedHtml}</ul></section>
  </main>`
    }));
    sitemapUrls.push({ loc: `${SITE_URL}/experience/${e._slug}`, priority: '0.8', changefreq: 'weekly' });
  }

  // 5. Individual Public List pages (/lists/<slug>/index.html)
  for (const l of publicLists) {
    const items = (l.experienceIds || []).map((id) => expById.get(id)).filter((x) => x && !['merged', 'pending', 'removed', 'deleted'].includes(x.status));
    const itemsHtml = items.map((x) => `<li><a href="/experience/${esc(x.slug || slugify(x.title))}">${esc(x.title)}</a></li>`).join('\n      ');
    writeFile(`lists/${l._slug}/index.html`, injectSeo(templateHtml, {
      title: `${l.title}: List on Sensoory`,
      description: l.description || `A curated list of ${items.length} experiences on Sensoory.`,
      canonicalUrl: `${SITE_URL}/lists/${l._slug}`,
      seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-4">
    <nav><a href="/">Home</a> / <a href="/lists">Lists</a></nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">${esc(l.title)}</h1>
    <p>${esc(l.description || '')}</p>
    <p>Curated by ${esc(l.username || 'Sensoory Editorial')} · ${items.length} experiences</p>
    <ol>${itemsHtml}</ol>
  </main>`
    }));
    sitemapUrls.push({ loc: `${SITE_URL}/lists/${l._slug}`, priority: '0.8', changefreq: 'weekly' });
  }

  // 6. Public Member Profile pages (/members/<username>/index.html)
  for (const u of publicMembers) {
    const uname = String(u.username).trim();
    const display = u.displayName || uname;
    const desc = u.bio || `${display} (@${uname}) on Sensoory: human experience journal.`;
    writeFile(`members/${uname}/index.html`, injectSeo(templateHtml, {
      title: `${display} (@${uname}): Sensoory`,
      description: desc,
      canonicalUrl: `${SITE_URL}/members/${encodeURIComponent(uname)}`,
      ogType: 'profile',
      seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-4">
    <nav><a href="/">Home</a> / <a href="/experiences">Experiences</a></nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">${esc(display)} (@${esc(uname)})</h1>
    <p>${esc(desc)}</p>
  </main>`
    }));
    sitemapUrls.push({ loc: `${SITE_URL}/members/${encodeURIComponent(uname)}`, priority: '0.6', changefreq: 'weekly' });
  }


  // 6b. Blog & Stories (/blog/index.html, /blog/<slug>/index.html, /blog/rss.xml, /feed.xml, /llms.txt)
  const seedBlogPosts = extractJsonArray(templateHtml, 'SEED_BLOG_POSTS');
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
        authorRole: 'Founder of Sensoory',
        publishedAt: meta.publishedAt || TODAY,
        updatedAt: meta.updatedAt || meta.publishedAt || TODAY,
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

  const blogListHtml = publishedPosts
    .map((p) => `<li><a href="/blog/${esc(p.slug)}">${esc(p.title)}</a> (${esc(p.updatedAt || p.publishedAt || TODAY)}): ${esc(p.description || '')}</li>`)
    .join('\n      ');

  writeFile('blog/index.html', injectSeo(templateHtml, {
    title: 'Stories & Guides: Sensoory',
    description: 'Calm, human stories about small pleasures, everyday feelings, nostalgia, and travel moments. Written by Ruban Rajasekaran.',
    canonicalUrl: `${SITE_URL}/blog`,
    seoBodyHtml: `<main class="max-w-4xl mx-auto px-4 py-12 space-y-6">
    <nav><a href="/">Home</a> / Stories</nav>
    <h1 class="font-display font-extrabold text-3xl text-[#222222]">Sensoory Stories</h1>
    <p>Thoughtful essays on small everyday pleasures, feelings explained, nostalgia, and travel moments.</p>
    <ul>${blogListHtml}</ul>
  </main>`
  }));
  sitemapUrls.push({ loc: `${SITE_URL}/blog`, priority: '0.8', changefreq: 'weekly', lastmod: TODAY });

  for (const p of publishedPosts) {
    const postUrl = `${SITE_URL}/blog/${encodeURIComponent(p.slug)}`;
    const postLastmod = p.updatedAt || p.publishedAt || TODAY;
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
        <ul>${relExps.map((e) => `<li><a href="/experience/${esc(e.slug || slugify(e.title))}">${esc(e.title)}</a></li>`).join('')}</ul>
      </section>` : '';

    const ldGraph = [
      {
        '@type': 'Article',
        headline: p.title,
        description: p.description,
        author: { '@type': 'Person', name: p.author || 'Ruban Rajasekaran' },
        publisher: { '@type': 'Organization', name: 'Sensoory', url: SITE_URL },
        datePublished: p.publishedAt || TODAY,
        dateModified: postLastmod,
        mainEntityOfPage: postUrl
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: 'Stories', item: `${SITE_URL}/blog` },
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
    <nav><a href="/">Home</a> / <a href="/blog">Stories</a> / ${esc(p.pillar || 'Story')}</nav>
    <h1>${esc(p.title)}</h1>
    <p>By ${esc(p.author || 'Ruban Rajasekaran')} · Published ${esc(p.publishedAt || TODAY)} · Updated ${esc(postLastmod)}</p>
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
      <link>${SITE_URL}/blog/${esc(p.slug)}</link>
      <guid>${SITE_URL}/blog/${esc(p.slug)}</guid>
      <pubDate>${new Date((p.publishedAt || TODAY) + 'T00:00:00Z').toUTCString()}</pubDate>
      <description>${esc(p.description || p.directAnswer || '')}</description>
    </item>`).join('\n');
  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Sensoory Stories</title>
    <link>${SITE_URL}/blog</link>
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
- Home: ${SITE_URL}/
- Experiences Catalogue: ${SITE_URL}/experiences
- Discover: ${SITE_URL}/discover
- Curated Lists: ${SITE_URL}/lists
- Stories & Guides: ${SITE_URL}/blog
- RSS Feed: ${SITE_URL}/blog/rss.xml

## Published Stories
${publishedPosts.map((p) => `- ${p.title}: ${SITE_URL}/blog/${p.slug}`).join('\n')}
`;
  writeFile('llms.txt', llmsTxt);

  // 7. Write sitemap.xml inside dist/ (goes live ONLY together with the prerendered pages!)
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...sitemapUrls.map((u) => `  <url>\n    <loc>${esc(u.loc)}</loc>\n    <lastmod>${u.lastmod || TODAY}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`),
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

  console.log(`[seo] Build complete -> dist/`);
  console.log(`[seo] Pages generated: ${sitemapUrls.length} (${publicExps.length} experiences, ${publicLists.length} lists, ${publicMembers.length} public members)`);
}

main().catch((err) => {
  console.error('[seo] Build failed:', err);
  process.exit(1);
});
