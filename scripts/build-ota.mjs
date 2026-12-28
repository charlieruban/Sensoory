#!/usr/bin/env node
/**
 * Sensoory Self-Hosted Android OTA Web-Bundle Packager & Signer (Phase 3)
 *
 * Packages the compiled offline-first Android web bundle (www/) into a zip archive
 * inside dist/ota/android/bundles/, computes SHA-256 checksum, optionally signs the
 * canonical payload with ECDSA P-256 (SHA256withECDSA) using OTA_SIGNING_PRIVATE_KEY,
 * and publishes production and internal channel manifests on sensoory.com.
 *
 * Strictly packages web assets only (HTML/CSS/JS/JSON/WOFF2/WebP/PNG). Never includes
 * native executable code (.dex/.so/.apk/.jar) or the 32.5 MB Soundscapes MP3 library.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const SITE_URL = (process.env.SENSOORY_SITE_URL || 'https://sensoory.com').replace(/\/+$/, '');
const WWW_DIR = path.resolve(ROOT, process.env.SENSOORY_OTA_WWW_DIR || 'www');
const DIST_OTA_DIR = path.resolve(ROOT, process.env.SENSOORY_OTA_OUT_DIR || path.join('dist', 'ota', 'android'));

const FORBIDDEN_EXTENSIONS = ['.dex', '.so', '.apk', '.jar', '.odex', '.vdex', '.art', '.mp3'];

function getGitInfo() {
  let commitSha = process.env.GITHUB_SHA || '';
  let commitSubject = 'Sensoory web update';
  try {
    if (!commitSha) {
      commitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    }
    commitSubject = execFileSync('git', ['log', '-1', '--pretty=%s'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch (e) {}
  commitSha = commitSha || 'localdev00000000000000000000000000000000';
  // Ensure no long dashes in visible release notes
  commitSubject = commitSubject.replace(/[\u2013\u2014]/g, '-').slice(0, 140);
  return { commitSha, shortSha: commitSha.slice(0, 7), commitSubject };
}

function getPackageVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  return pkg.version || '1.1.0';
}

function computeVersionCode(semver) {
  const parts = String(semver).split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  return (parts[0] || 1) * 10000 + (parts[1] || 0) * 100 + (parts[2] || 0);
}

function auditBundleFiles(dir) {
  const files = [];
  function walk(cur) {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        const rel = path.relative(dir, full).replace(/\\/g, '/');
        const lower = rel.toLowerCase();
        for (const ext of FORBIDDEN_EXTENSIONS) {
          if (lower.endsWith(ext)) {
            throw new Error(`Forbidden file in OTA web bundle: ${rel}`);
          }
        }
        files.push(rel);
      }
    }
  }
  walk(dir);
  for (const req of ['index.html', 'app.js', 'tailwind.min.css', 'vendor/firebase.bundle.js']) {
    if (!files.includes(req)) {
      throw new Error(`Required OTA web bundle file missing: ${req}`);
    }
  }
  return files;
}

export function buildCanonicalPayload(manifest) {
  return [
    'v1',
    manifest.channel,
    manifest.bundleVersion,
    manifest.commitSha,
    String(manifest.minNativeVersionCode),
    String(manifest.maxNativeVersionCode),
    String(manifest.sizeBytes),
    manifest.sha256
  ].join('|');
}

function signCanonicalPayload(canonicalPayload, privateKeyPem) {
  if (!privateKeyPem || !privateKeyPem.trim()) return '';
  const signer = crypto.createSign('SHA256');
  signer.update(canonicalPayload, 'utf8');
  signer.end();
  return signer.sign(privateKeyPem, 'base64');
}

function createZipArchive(sourceDir, outZipPath) {
  fs.mkdirSync(path.dirname(outZipPath), { recursive: true });
  if (fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
  // Deterministic zip using Python zipfile (available on Linux, macOS, and GitHub Actions)
  const py = `
import os, sys, zipfile
src, dst = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(dst, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for root, dirs, files in os.walk(src):
        dirs.sort()
        for fn in sorted(files):
            full = os.path.join(root, fn)
            rel = os.path.relpath(full, src).replace(os.sep, '/')
            zi = zipfile.ZipInfo(rel, date_time=(2026, 1, 1, 0, 0, 0))
            zi.compress_type = zipfile.ZIP_DEFLATED
            with open(full, 'rb') as f:
                zf.writestr(zi, f.read())
`;
  execFileSync('python3', ['-c', py, sourceDir, outZipPath], { stdio: 'inherit' });
}

function main() {
  if (!fs.existsSync(WWW_DIR)) {
    throw new Error(`Android www/ directory not found at ${WWW_DIR}. Run \`npm run build:android-www\` first.`);
  }

  const { commitSha, shortSha, commitSubject } = getGitInfo();
  const nativeVersion = getPackageVersion();
  const minNativeVersion = process.env.SENSOORY_OTA_MIN_NATIVE_VERSION || '1.1.0';
  const maxNativeVersion = process.env.SENSOORY_OTA_MAX_NATIVE_VERSION || '1.99.99';
  const minNativeVersionCode = parseInt(process.env.SENSOORY_OTA_MIN_NATIVE_CODE || String(computeVersionCode(minNativeVersion)), 10);
  const maxNativeVersionCode = parseInt(process.env.SENSOORY_OTA_MAX_NATIVE_CODE || '19999', 10);
  const publishedAt = new Date().toISOString();
  const datePart = publishedAt.slice(0, 10).replace(/-/g, '.');
  const bundleVersion = process.env.SENSOORY_OTA_BUNDLE_VERSION || `${datePart}.${shortSha}`;
  const releaseNotes = (process.env.SENSOORY_OTA_RELEASE_NOTES || commitSubject).replace(/[\u2013\u2014]/g, '-');

  // Stamp ota-meta.json into www/ before zipping so the running bundle reports its exact version & commit
  const otaMeta = {
    bundleVersion,
    commitSha,
    shortSha,
    publishedAt,
    nativeVersionTarget: nativeVersion,
    releaseNotes
  };
  fs.writeFileSync(path.join(WWW_DIR, 'ota-meta.json'), JSON.stringify(otaMeta, null, 2) + '\n', 'utf8');

  const files = auditBundleFiles(WWW_DIR);

  const bundlesDir = path.join(DIST_OTA_DIR, 'bundles');
  const zipFilename = `sensoory-web-${shortSha}.zip`;
  const zipPath = path.join(bundlesDir, zipFilename);
  createZipArchive(WWW_DIR, zipPath);

  const zipBuf = fs.readFileSync(zipPath);
  const sizeBytes = zipBuf.length;
  const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');

  const privateKeyPem = process.env.OTA_SIGNING_PRIVATE_KEY || '';
  const hasSigningKey = Boolean(privateKeyPem.trim());

  const channels = ['production', 'internal'];
  const generatedManifests = {};

  for (const channel of channels) {
    const manifest = {
      schemaVersion: 1,
      channel,
      bundleVersion,
      commitSha,
      publishedAt,
      minNativeVersion,
      maxNativeVersion,
      minNativeVersionCode,
      maxNativeVersionCode,
      url: `${SITE_URL}/ota/android/bundles/${zipFilename}`,
      sizeBytes,
      sha256,
      signatureAlgorithm: 'SHA256withECDSA',
      signatureMode: hasSigningKey ? 'ecdsa-p256' : 'sha256-https',
      signature: '',
      mandatory: false,
      rollbackPolicy: 'auto-previous-or-builtin',
      releaseNotes
    };
    const canonical = buildCanonicalPayload(manifest);
    manifest.signature = hasSigningKey ? signCanonicalPayload(canonical, privateKeyPem) : '';
    const chDir = path.join(DIST_OTA_DIR, channel);
    fs.mkdirSync(chDir, { recursive: true });
    fs.writeFileSync(path.join(chDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    generatedManifests[channel] = manifest;
  }

  // Convenience alias at /ota/android/manifest.json pointing to production manifest
  fs.writeFileSync(
    path.join(DIST_OTA_DIR, 'manifest.json'),
    JSON.stringify(generatedManifests.production, null, 2) + '\n',
    'utf8'
  );

  console.log('[build-ota] Packaged Android OTA bundle:');
  console.log(JSON.stringify({
    bundleVersion,
    commitSha,
    filesCount: files.length,
    zipPath: path.relative(ROOT, zipPath),
    sizeBytes,
    sizeMiB: Number((sizeBytes / 1048576).toFixed(2)),
    sha256,
    signatureMode: generatedManifests.production.signatureMode,
    channels
  }, null, 2));
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isDirectRun) {
  main();
}
