#!/usr/bin/env node
/**
 * Sensoory Shared Reproducible Web & Mobile Asset Builder
 *
 * Compiles Tailwind CSS, bundles & tree-shakes Firebase 11.6.1 locally,
 * minifies app.js, copies self-hosted Inter & Plus Jakarta Sans WOFF2 weights
 * (with Latin subset + font-display: swap), and writes content-hashed asset
 * metadata for both generate-seo.mjs (website) and Capacitor mobile www/ builds.
 *
 * Usage:
 *   node scripts/build-web.mjs --out=.build-assets
 *   node scripts/build-web.mjs --out=www --mobile=android
 *   node scripts/build-web.mjs --out=www --mobile=ios
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();

function parseArgs(argv) {
  const args = { out: '.build-assets', mobile: null };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--out=')) args.out = arg.slice('--out='.length);
    else if (arg.startsWith('--mobile=')) args.mobile = arg.slice('--mobile='.length);
  }
  return args;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function hashBuf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8);
}

function measureFile(filePath) {
  const buf = fs.readFileSync(filePath);
  const gz = zlib.gzipSync(buf, { level: 9 });
  return { rawBytes: buf.length, gzipBytes: gz.length, hash: hashBuf(buf) };
}

const FONT_SPECS = [
  {
    pkg: '@fontsource/inter',
    family: 'Inter',
    weight: 400,
    file: 'inter-latin-400-normal.woff2',
    critical: true
  },
  {
    pkg: '@fontsource/inter',
    family: 'Inter',
    weight: 500,
    file: 'inter-latin-500-normal.woff2',
    critical: false
  },
  {
    pkg: '@fontsource/inter',
    family: 'Inter',
    weight: 600,
    file: 'inter-latin-600-normal.woff2',
    critical: true
  },
  {
    pkg: '@fontsource/inter',
    family: 'Inter',
    weight: 700,
    file: 'inter-latin-700-normal.woff2',
    critical: false
  },
  {
    pkg: '@fontsource/plus-jakarta-sans',
    family: 'Plus Jakarta Sans',
    weight: 500,
    file: 'plus-jakarta-sans-latin-500-normal.woff2',
    critical: false
  },
  {
    pkg: '@fontsource/plus-jakarta-sans',
    family: 'Plus Jakarta Sans',
    weight: 600,
    file: 'plus-jakarta-sans-latin-600-normal.woff2',
    critical: false
  },
  {
    pkg: '@fontsource/plus-jakarta-sans',
    family: 'Plus Jakarta Sans',
    weight: 700,
    file: 'plus-jakarta-sans-latin-700-normal.woff2',
    critical: true
  },
  {
    pkg: '@fontsource/plus-jakarta-sans',
    family: 'Plus Jakarta Sans',
    weight: 800,
    file: 'plus-jakarta-sans-latin-800-normal.woff2',
    critical: true
  }
];

const LATIN_UNICODE_RANGE =
  'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';

async function main() {
  const { out, mobile } = parseArgs(process.argv);
  const outDir = path.resolve(ROOT, out);

  if (fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  ensureDir(outDir);
  ensureDir(path.join(outDir, 'vendor'));
  ensureDir(path.join(outDir, 'fonts'));

  const esbuild = require('esbuild');
  const twBin = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'tailwindcss.cmd' : 'tailwindcss');
  if (!fs.existsSync(twBin)) {
    throw new Error('tailwindcss binary not found in node_modules. Run `npm ci` first.');
  }

  // 1. Compile & minify Tailwind CSS v3
  const twOut = path.join(outDir, 'tailwind.min.css');
  execFileSync(twBin, ['-c', 'tailwind.config.js', '-i', 'src/tailwind.css', '-o', twOut, '--minify'], {
    cwd: ROOT,
    stdio: 'inherit'
  });

  // 2. Bundle & tree-shake Firebase 11.6.1 locally as single minified ESM file
  const fbOut = path.join(outDir, 'vendor', 'firebase.bundle.js');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'firebase-bundle.js')],
    outfile: fbOut,
    bundle: true,
    format: 'esm',
    minify: true,
    target: ['es2020', 'chrome90'],
    legalComments: 'none',
    define: {
      'process.env.NODE_ENV': '"production"'
    }
  });

  // 3. Bundle local src/ helpers & minify app.js (keeps repo source readable while trimming deployed JS weight)
  const appOut = path.join(outDir, 'app.js');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'app.js')],
    outfile: appOut,
    bundle: true,
    external: ['/vendor/*'],
    format: 'esm',
    minify: true,
    target: ['es2020', 'chrome90'],
    legalComments: 'none'
  });

  // 4. Copy self-hosted Inter & Plus Jakarta Sans Latin WOFF2 files and generate fonts.css
  const fontManifest = {};
  const fontFaceRules = [];
  for (const spec of FONT_SPECS) {
    const srcFont = path.join(ROOT, 'node_modules', ...spec.pkg.split('/'), 'files', spec.file);
    if (!fs.existsSync(srcFont)) {
      throw new Error(`Expected font file not found: ${srcFont}`);
    }
    const dstFont = path.join(outDir, 'fonts', spec.file);
    fs.copyFileSync(srcFont, dstFont);
    const stats = measureFile(dstFont);
    fontManifest[spec.file] = {
      ...stats,
      url: `/fonts/${spec.file}?v=${stats.hash}`,
      family: spec.family,
      weight: spec.weight,
      critical: spec.critical
    };
    fontFaceRules.push(
      `@font-face{font-family:'${spec.family}';font-style:normal;font-display:swap;font-weight:${spec.weight};src:url('/fonts/${spec.file}?v=${stats.hash}') format('woff2');unicode-range:${LATIN_UNICODE_RANGE};}`
    );
  }

  const fontsCssOut = path.join(outDir, 'fonts.css');
  fs.writeFileSync(fontsCssOut, fontFaceRules.join('\n') + '\n', 'utf8');

  const manifest = {
    generatedAt: new Date().toISOString(),
    assets: {
      tailwindCss: { url: `/tailwind.min.css?v=${measureFile(twOut).hash}`, ...measureFile(twOut) },
      fontsCss: { url: `/fonts.css?v=${measureFile(fontsCssOut).hash}`, ...measureFile(fontsCssOut) },
      firebaseBundle: { url: `/vendor/firebase.bundle.js?v=${measureFile(fbOut).hash}`, ...measureFile(fbOut) },
      appJs: { url: `/app.js?v=${measureFile(appOut).hash}`, ...measureFile(appOut) }
    },
    fonts: fontManifest
  };

  // 5. Mobile mode (Android / iOS Capacitor www/) packages complete self-contained offline bundle
  if (mobile === 'android' || mobile === 'ios') {
    const rootFiles = [
      'app.css',
      'icons.js',
      'mobile-adaptive.css',
      'android-shell.css',
      'glassmorphism-preview.css',
      'motion.css',
      'sensory-engine.js',
      'manifest.json',
      'sw.js',
      'icon-512.png',
      'favicon.ico',
      'favicon-48.png',
      'favicon-96.png',
      'favicon-192.png',
      'favicon-512.png',
      'apple-touch-icon.png',
      'THIRD_PARTY_LICENSES.md'
    ];
    for (const f of rootFiles) {
      const src = path.join(ROOT, f);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(outDir, f));
      }
    }

    if (fs.existsSync(path.join(ROOT, 'data'))) {
      fs.cpSync(path.join(ROOT, 'data'), path.join(outDir, 'data'), { recursive: true });
    }

    const bannersDir = path.join(ROOT, 'banners');
    if (fs.existsSync(bannersDir)) {
      ensureDir(path.join(outDir, 'banners'));
      for (const bf of fs.readdirSync(bannersDir)) {
        if (mobile === 'android' && !bf.includes('-mobile.webp')) continue;
        fs.copyFileSync(path.join(bannersDir, bf), path.join(outDir, 'banners', bf));
      }
    }

    // Android streams & caches MP3 soundscapes on demand from sensoory.com; iOS keeps existing layout
    if (mobile === 'ios' && fs.existsSync(path.join(ROOT, 'assets'))) {
      fs.cpSync(path.join(ROOT, 'assets'), path.join(outDir, 'assets'), { recursive: true });
    }

    // Rewrite mobile index.html with hashed asset URLs for deterministic cache hygiene
    const hashRoot = (rel) => measureFile(path.join(outDir, rel)).hash;
    let mobileHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
      .replace('href="/fonts.css"', `href="${manifest.assets.fontsCss.url}"`)
      .replace('href="/tailwind.min.css"', `href="${manifest.assets.tailwindCss.url}"`)
      .replace('href="/vendor/firebase.bundle.js"', `href="${manifest.assets.firebaseBundle.url}"`)
      .replace('href="/app.js"', `href="${manifest.assets.appJs.url}"`)
      .replace('src="/app.js"', `src="${manifest.assets.appJs.url}"`)
      .replace('href="/app.css"', `href="/app.css?v=${hashRoot('app.css')}"`)
      .replace('src="/icons.js"', `src="/icons.js?v=${hashRoot('icons.js')}"`)
      .replace('href="/mobile-adaptive.css"', `href="/mobile-adaptive.css?v=${hashRoot('mobile-adaptive.css')}"`)
      .replace('href="/android-shell.css"', `href="/android-shell.css?v=${hashRoot('android-shell.css')}"`)
      .replace('href="/glassmorphism-preview.css"', `href="/glassmorphism-preview.css?v=${hashRoot('glassmorphism-preview.css')}"`)
      .replace('href="/motion.css"', `href="/motion.css?v=${hashRoot('motion.css')}"`)
      .replace('src="/sensory-engine.js"', `src="/sensory-engine.js?v=${hashRoot('sensory-engine.js')}"`)
      .replace('href="/fonts/inter-latin-400-normal.woff2"', `href="${fontManifest['inter-latin-400-normal.woff2'].url}"`)
      .replace('href="/fonts/plus-jakarta-sans-latin-700-normal.woff2"', `href="${fontManifest['plus-jakarta-sans-latin-700-normal.woff2'].url}"`)
      .replace('href="/data/experiences.json"', `href="/data/experiences.json?v=${hashRoot('data/experiences.json')}"`)
      .replace('href="/data/lists.json"', `href="/data/lists.json?v=${hashRoot('data/lists.json')}"`)
      .replace('href="/data/countries.json"', `href="/data/countries.json?v=${hashRoot('data/countries.json')}"`)
      .replace('href="/data/blog-posts.json"', `href="/data/blog-posts.json?v=${hashRoot('data/blog-posts.json')}"`)
      .replace('href="/data/art-themes.json"', `href="/data/art-themes.json?v=${hashRoot('data/art-themes.json')}"`);
    fs.writeFileSync(path.join(outDir, 'index.html'), mobileHtml, 'utf8');
  } else {
    fs.writeFileSync(path.join(outDir, 'build-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  }

  const fontRawTotal = Object.values(fontManifest).reduce((s, x) => s + x.rawBytes, 0);
  console.log('[build-web] Output:', outDir, mobile ? `(mobile=${mobile})` : '(web assets)');
  console.log(JSON.stringify({
    tailwindMinCss: { raw: manifest.assets.tailwindCss.rawBytes, gzip: manifest.assets.tailwindCss.gzipBytes },
    fontsCss: { raw: manifest.assets.fontsCss.rawBytes, gzip: manifest.assets.fontsCss.gzipBytes },
    fontsWoff2Total: { files: FONT_SPECS.length, raw: fontRawTotal },
    firebaseBundleJs: { raw: manifest.assets.firebaseBundle.rawBytes, gzip: manifest.assets.firebaseBundle.gzipBytes },
    appJsMinified: { raw: manifest.assets.appJs.rawBytes, gzip: manifest.assets.appJs.gzipBytes }
  }, null, 2));
}

main().catch((err) => {
  console.error('[build-web] Fatal error:', err);
  process.exit(1);
});
