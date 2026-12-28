#!/usr/bin/env node
/**
 * Sensoory Release Changelog & Play Store "What's New" Generator (Phase 4)
 *
 * Generates clean Markdown release notes and a <= 500-character Play Store
 * "What's new" summary directly from git history, with zero long dashes.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function cleanCopy(str) {
  return String(str || '').replace(/[\u2013\u2014]/g, '-').trim();
}

function getVersionInfo() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const versionName = process.env.SENSOORY_VERSION_NAME || pkg.version || '1.1.0';
  const parts = versionName.split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const defaultCode = (parts[0] || 1) * 10000 + (parts[1] || 0) * 100 + (parts[2] || 0);
  const versionCode = parseInt(process.env.SENSOORY_VERSION_CODE || String(defaultCode), 10);
  return { versionName, versionCode };
}

function getRecentCommits(limit = 20) {
  try {
    const raw = execFileSync(
      'git',
      ['log', `-n`, String(limit), '--no-merges', '--pretty=format:%h|%ad|%s', '--date=short'],
      { cwd: ROOT, encoding: 'utf8' }
    );
    return raw
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sha, date, ...rest] = line.split('|');
        return { sha, date, subject: cleanCopy(rest.join('|')) };
      });
  } catch (e) {
    return [];
  }
}

function main() {
  const { versionName, versionCode } = getVersionInfo();
  const commits = getRecentCommits(20);
  const today = new Date().toISOString().slice(0, 10);

  const mdLines = [
    `# Sensoory Android Release Notes - v${versionName} (Build ${versionCode})`,
    '',
    `Generated: ${today}`,
    '',
    '## Highlights',
    '- Offline-first compiled styling, self-hosted fonts, local icons, and local Firebase bundle.',
    '- Native Android shell with adaptive Material You launcher icon, zero-flash light/dark splash screen, edge-to-edge layout, predictive back, haptics, native share sheet, and deep links.',
    '- Warm editorial glassmorphism for floating navigation, headers, sheets, and Story audio controls, with 60fps gradient cards and reduced-motion/transparency support.',
    '- Automatic self-hosted website-to-app web bundle updates with SHA-256 and ECDSA P-256 verification plus automatic rollback.',
    '',
    '## Recent Commits',
    ...commits.map((c) => `- \`${c.sha}\` (${c.date}) ${c.subject}`),
    ''
  ];

  const playNotes = cleanCopy(
    `Sensoory v${versionName}:\n` +
    `- Warm glass navigation, headers, sheets, and Story audio controls in light and dark mode.\n` +
    `- Faster offline-first startup with self-hosted fonts and compiled styles.\n` +
    `- Native Android back navigation, share sheet, haptics, and sensoory.com deep links.\n` +
    `- Automatic background web updates with integrity verification and safe rollback.`
  ).slice(0, 500);

  const outDir = path.resolve(ROOT, process.env.SENSOORY_CHANGELOG_OUT_DIR || '.build-release');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'CHANGELOG.md'), mdLines.join('\n'), 'utf8');
  fs.writeFileSync(path.join(outDir, 'whats-new-en-US.txt'), playNotes + '\n', 'utf8');

  console.log(JSON.stringify({
    versionName,
    versionCode,
    commitsCount: commits.length,
    playNotesLength: playNotes.length,
    outDir: path.relative(ROOT, outDir)
  }, null, 2));
}

main();
