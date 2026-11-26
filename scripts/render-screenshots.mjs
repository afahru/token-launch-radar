// Render the entry's three screenshots with a headless browser.
//
// This is a build-time tool, not part of the graded program: main.ts only copies the
// screenshots/ it finds. The screenshots are real renders of the dashboard this repository
// ships, taken from the same data.js main.ts writes, so the screenshots and the code agree.
//
//   node scripts/render-screenshots.mjs --input ../token-radar-01-kit/input/snapshot.json
//
// It stages the dashboard and its data in out-preview/, opens it in headless Chromium three
// times (board, one protocol detail, filtered view), and writes the PNGs to screenshots/.
// Needs a Chromium binary: CHROME_BIN, or the Playwright cache under ~/.cache/ms-playwright.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../dashboard/model.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = resolve(here, '..');

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1];
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const M = globalThis.RadarModel;
if (!M) {
  process.stderr.write('render: dashboard/model.js did not publish RadarModel\n');
  process.exit(2);
}

const inputArg = arg('input', '../token-radar-01-kit/input/snapshot.json');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`render: no snapshot at ${inputFile}\n`);
  process.exit(2);
}

const home = process.env.HOME || '';
const candidates = [
  process.env.CHROME_BIN || '',
  join(home, '.cache/ms-playwright/chromium-1181/chrome-linux/chrome'),
  join(home, '.cache/ms-playwright/chromium_headless_shell-1181/chrome-linux/headless_shell'),
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome'
].filter(Boolean);
const chrome = candidates.find((c) => existsSync(c));
if (!chrome) {
  process.stderr.write('render: no Chromium binary found; set CHROME_BIN\n');
  process.exit(2);
}

// Stage the dashboard and the data main.ts writes, so the screenshots show the real entry.
const staging = join(repo, 'out-preview');
const snapshot = M.parseSnapshot(readFileSync(inputFile, 'utf8'));
const { radar } = M.buildRadar(snapshot);
mkdirSync(join(staging, 'dashboard'), { recursive: true });
for (const name of readdirSync(join(repo, 'dashboard'))) {
  const path = join(repo, 'dashboard', name);
  if (statSync(path).isFile()) copyFileSync(path, join(staging, 'dashboard', name));
}
writeFileSync(join(staging, 'data.js'), M.dataScript(radar));

const shots = [
  { file: '1-board.png', url: 'index.html?shot=board' },
  { file: '2-detail.png', url: 'index.html?shot=detail&slug=steakhouse-financial' },
  { file: '3-filtered.png', url: 'index.html?shot=filtered&category=Lending' }
];
mkdirSync(join(repo, 'screenshots'), { recursive: true });
for (const shot of shots) {
  const out = join(repo, 'screenshots', shot.file);
  const url = `file://${join(staging, 'dashboard', shot.url)}`;
  execFileSync(chrome, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--hide-scrollbars', '--window-size=1280,800',
    '--virtual-time-budget=8000', '--run-all-compositor-stages-before-draw',
    `--screenshot=${out}`, url
  ], { stdio: 'inherit', timeout: 120000 });
  const size = statSync(out).size;
  process.stdout.write(`render: ${shot.file} ${size} bytes\n`);
}
process.stdout.write(`render: staged in ${staging}, screenshots in ${join(repo, 'screenshots')}\n`);
