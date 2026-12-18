'use strict';

// Browser tooling for /design-eval: the pinned Playwright library, the installed Chrome or Edge to drive, and the
// hash-checked axe-core script. Nothing is loaded from the app being evaluated: requiring a module from its
// node_modules would run that project's code.
//
// Playwright comes from one exact playwright-core version that npm keeps in its own exec cache. The scripts resolve it
// themselves (`npm exec --package=<pinned spec>` in an empty private folder, lifecycle scripts disabled); the agent never
// runs a package runner for it. DESIGN_EVAL_PLAYWRIGHT may point at an existing playwright or playwright-core folder instead (tests,
// offline machines); it is only ever an explicit path, never a project lookup.

const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const PLAYWRIGHT_VERSION = '1.66.0';
const PLAYWRIGHT_PACKAGE = `playwright-core@${PLAYWRIGHT_VERSION}`;
const TEMP_PREFIX = 'mobile-design-eval-npm-';

// axe-core 4.10.3 (MPL-2.0). The integrity value is the hash cdnjs publishes for this file, and it matches axe.min.js in
// the axe-core@4.10.3 npm package byte for byte (the same pin the Power Pages plugin uses).
const AXE_SCRIPT = {
  url: 'https://cdnjs.cloudflare.com/ajax/libs/axe-core/4.10.3/axe.min.js',
  integrity: 'sha512-Y6Vva0IT8gxKyqgZjlEfG76U48eXakSZ8UqY6vMQMe6xES2So8WuItGYcHi3tH1OAlMKjTWjSeN/5x2aysOXIQ==',
  maxBytes: 2 * 1024 * 1024,
};

const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };

// npm's exec entry point (npx-cli.js) beside the running Node, so `npm exec` runs without a shell on every platform.
function resolveNpxCli({ execPath = process.execPath, platform = process.platform, existsSync = exists } = {}) {
  const api = platform === 'win32' ? path.win32 : path.posix;
  const dir = api.dirname(execPath);
  const candidates = [
    api.resolve(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'),
    api.join(dir, 'node_modules', 'npm', 'bin', 'npx-cli.js'),
  ];
  if (platform !== 'win32') {
    candidates.push(api.resolve(dir, '..', 'share', 'nodejs', 'npm', 'bin', 'npx-cli.js'));
    // Homebrew runs Node from its Cellar and installs npm under the Homebrew prefix.
    const cellar = execPath.lastIndexOf('/Cellar/');
    if (cellar > 0) candidates.push(api.join(execPath.slice(0, cellar), 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'));
  }
  const hit = candidates.find((c) => existsSync(c));
  if (!hit) throw new Error('Could not locate npm/bin/npx-cli.js beside the current Node installation. Install Node.js with npm.');
  return hit;
}

// `npm exec --package=<spec> -c <command>` installs the pinned package into npm's exec cache and puts that install's
// node_modules/.bin first on PATH; printing PATH reveals the install folder. npm runs in a fresh empty folder so no
// project .npmrc, node_modules/.bin, or local `node` can take part.
function findPinnedNodeModules({ spawnSyncFn = spawnSync, npxCli = resolveNpxCli, delimiter = path.delimiter } = {}) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
  let result;
  try {
    result = spawnSyncFn(process.execPath, [npxCli(), '--yes', '--ignore-scripts', `--prefix=${work}`, `--package=${PLAYWRIGHT_PACKAGE}`, '-c', 'node -p process.env.PATH'],
      { cwd: work, encoding: 'utf8', shell: false, timeout: 180000 });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  if (!result || result.status !== 0 || !result.stdout) return null;
  const bin = result.stdout.trim().split(delimiter).map((e) => e.trim()).find((e) => /[\\/]_npx[\\/][^\\/]+[\\/]node_modules[\\/]\.bin$/.test(e));
  return bin ? bin.replace(/[\\/]\.bin$/, '') : null;
}

function loadPlaywright({ env = process.env, requireFn = require, find = findPinnedNodeModules } = {}) {
  const override = env.DESIGN_EVAL_PLAYWRIGHT;
  if (override) {
    try { return requireFn(path.resolve(override)); } catch { return null; }
  }
  let modules;
  try { modules = find(); } catch { return null; }
  if (!modules) return null;
  for (const name of ['playwright-core', 'playwright']) {
    try { return requireFn(path.join(modules, name)); } catch { /* next */ }
  }
  return null;
}

function whichExists(cmd) {
  try { execFileSync('which', [cmd], { stdio: 'ignore', shell: false }); return true; } catch { return false; }
}

// Launch options for the installed Chrome or Edge, so no browser download is needed. DESIGN_EVAL_CHANNEL overrides.
function browserLaunchOptions({ platform = os.platform(), env = process.env, has = whichExists, existsSync = exists } = {}) {
  if (env.DESIGN_EVAL_CHANNEL) return { channel: env.DESIGN_EVAL_CHANNEL };
  if (platform === 'darwin') {
    if (existsSync('/Applications/Google Chrome.app')) return { channel: 'chrome' };
    if (existsSync('/Applications/Microsoft Edge.app')) return { channel: 'msedge' };
    return {};
  }
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
    if (roots.some((r) => existsSync(path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe')))) return { channel: 'msedge' };
    if (roots.some((r) => existsSync(path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe')))) return { channel: 'chrome' };
    return {};
  }
  for (const c of ['google-chrome', 'google-chrome-stable']) if (has(c)) return { channel: 'chrome' };
  for (const c of ['microsoft-edge', 'microsoft-edge-stable']) if (has(c)) return { channel: 'msedge' };
  return {};
}

function matchesIntegrity(buffer, integrity) {
  const m = /^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(String(integrity || ''));
  if (!m) throw new Error(`Unsupported integrity value: ${integrity}`);
  return `${m[1]}-${crypto.createHash(m[1]).update(buffer).digest('base64')}` === integrity;
}

// HTTPS only, no redirects, size-capped, and refused unless the bytes match the committed hash.
function downloadPinned({ url, integrity, maxBytes, timeoutMs = 30000, httpsImpl = https }) {
  if (new URL(url).protocol !== 'https:') return Promise.reject(new Error(`Refusing to download ${url}: only https is allowed.`));
  return new Promise((resolve, reject) => {
    const req = httpsImpl.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`GET ${url} failed with ${res.statusCode}`)); return; }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(); reject(new Error(`GET ${url} exceeded ${maxBytes} bytes`)); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        if (size > maxBytes) return;
        if (!matchesIntegrity(body, integrity)) { reject(new Error(`${url} does not match its pinned hash; refusing to run it.`)); return; }
        resolve(body);
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`GET ${url} timed out`)));
    req.on('error', reject);
  });
}

// axe-core source: DESIGN_EVAL_AXE may name a local axe.min.js, which must still match the pinned hash.
async function loadAxeSource({ env = process.env, download = downloadPinned } = {}) {
  if (env.DESIGN_EVAL_AXE) {
    const body = fs.readFileSync(path.resolve(env.DESIGN_EVAL_AXE));
    if (!matchesIntegrity(body, AXE_SCRIPT.integrity)) throw new Error('DESIGN_EVAL_AXE does not match the pinned axe-core hash.');
    return body.toString('utf8');
  }
  return (await download(AXE_SCRIPT)).toString('utf8');
}

module.exports = {
  AXE_SCRIPT, PLAYWRIGHT_PACKAGE, PLAYWRIGHT_VERSION,
  browserLaunchOptions, downloadPinned, findPinnedNodeModules, loadAxeSource, loadPlaywright, matchesIntegrity, resolveNpxCli,
};
