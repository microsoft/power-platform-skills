// @test area=support layer=unit kind=behaviour
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { EventEmitter } = require('node:events');

const {
  buildMcpArgs,
  launch,
} = require('../../../../../plugins/model-apps/scripts/launch-playwright-mcp.js');
const { invocation } = require('../../../../../plugins/model-apps/scripts/host/process-runner.js');

test('buildMcpArgs launches Playwright MCP with fullscreen config', () => {
  const expectedConfigPath = path.join(PLUGIN_ROOT, 'scripts', 'playwright-mcp-fullscreen.config.json');
  const args = buildMcpArgs('chrome');
  const configIndex = args.indexOf('--config');

  assert.deepEqual(args.slice(0, 4), ['-y', '@playwright/mcp@latest', '--browser', 'chrome']);
  assert.equal(args.includes('--viewport-size'), false);
  assert.notEqual(configIndex, -1);
  assert.equal(args[configIndex + 1], expectedConfigPath, 'the path is passed as-is; the process runner quotes it where needed');
});

// An exact version is MAJOR.MINOR.PATCH with an optional pre-release part (https://semver.org); a dist-tag ("latest",
// "next") and every range form npm accepts ("^1.2.3", "~1.2.3", ">=1.2.3", "1.x", "*", "1.2.3 - 1.2.5", "1.2.3 || 1.2.4")
// fail it, so the version is only ever changed on purpose.
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?$/;

test('the browser tool runs at an exact, reviewed version held in one constant', () => {
  const source = fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'launch-playwright-mcp.js'), 'utf8');
  const declarations = [...source.matchAll(/const PLAYWRIGHT_MCP_VERSION = '([^']*)';/g)];
  assert.equal(declarations.length, 1, 'one constant holds the version');
  const version = declarations[0][1];
  assert.match(version, EXACT_VERSION, `"${version}" is a tag or a range, not an exact version`);

  assert.equal(buildMcpArgs('chrome')[1], `@playwright/mcp@${version}`);
});

test('the exact-version rule refuses a tag and a range and accepts an exact version', () => {
  for (const bad of ['latest', 'next', '', '^0.0.86', '~0.0.86', '>=0.0.86', '0.0.x', '0.x', '*', 'v0.0.86', '0.0', '0.0.85 - 0.0.86', '0.0.85 || 0.0.86', ' 0.0.86']) {
    assert.doesNotMatch(bad, EXACT_VERSION, JSON.stringify(bad));
  }
  for (const good of ['0.0.86', '1.12.3', '0.0.79-alpha-1787869812000', '2.0.0-rc.1']) {
    assert.match(good, EXACT_VERSION, good);
  }
});

test('a Windows config path containing spaces reaches the npx shim as one quoted argument', () => {
  const configPath = 'C:\\Users\\Power User\\.claude\\plugins\\model-apps\\scripts\\playwright-mcp-fullscreen.config.json';
  const inv = invocation('npx', buildMcpArgs('msedge', { configPath }), {
    platform: 'win32',
    env: { Path: 'C:\\nodejs', PATHEXT: '.EXE;.CMD', SystemRoot: 'C:\\Windows' },
    exists: (p) => p === 'C:\\nodejs\\npx.cmd',
  });
  assert.equal(inv.options.shell, false);
  assert.ok(inv.args[4].endsWith(`--config "${configPath}""`), inv.args[4]);
});
test('fullscreen config maximizes the browser and uses the real viewport size', () => {
  const configPath = path.join(PLUGIN_ROOT, 'scripts', 'playwright-mcp-fullscreen.config.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

  assert.deepEqual(config.browser.launchOptions.args, ['--start-maximized', '--start-fullscreen']);
  assert.equal(config.browser.contextOptions.viewport, null);
});

test('launch wires spawn and process exit handling', () => {
  let spawnCall;
  const child = new EventEmitter();

  launch({
    browser: 'msedge',
    spawnFn(command, args, options) {
      spawnCall = { command, args, options };
      return child;
    },
    onExit(code) {
      spawnCall.exitCode = code;
    },
  });

  assert.equal(spawnCall.command, 'npx');
  assert.deepEqual(spawnCall.args.slice(0, 4), ['-y', '@playwright/mcp@latest', '--browser', 'msedge']);
  assert.deepEqual(spawnCall.options, { stdio: 'inherit' }, 'no shell: the process runner decides how npx starts');

  child.emit('exit', 7);
  assert.equal(spawnCall.exitCode, 7);
});

test('launch handles the child error event (npx fails to spawn)', () => {
  const child = new EventEmitter();
  let handled;
  launch({
    browser: 'chrome',
    spawnFn: () => child,
    onError: (err) => { handled = err.message; },
  });
  child.emit('error', new Error('spawn npx ENOENT'));
  assert.equal(handled, 'spawn npx ENOENT');
});

test('launch reports a launch that cannot start (npx not on PATH) through onError', () => {
  let handled;
  const child = launch({
    browser: 'chrome',
    spawnFn: () => { const e = new Error('spawn npx ENOENT: not found on PATH'); e.code = 'ENOENT'; throw e; },
    onError: (err) => { handled = err.code; },
  });
  assert.equal(handled, 'ENOENT');
  assert.equal(child, null);
});
// --- #588.7: a signal termination is a failure, not a clean shutdown -----------------------------
// Node calls the exit handler with (code, signal); on a SIGNAL death `code` is null and `signal`
// carries the name. `process.exit(code || 0)` therefore reported every crash and every kill as exit
// 0, so an MCP host saw a server that had DIED as one that had shut down cleanly.
test('a signal-terminated child exits non-zero and names the signal', () => {
  const exits = [];
  const errs = [];
  const realExit = process.exit;
  const realWrite = process.stderr.write.bind(process.stderr);
  process.exit = (c) => { exits.push(c); };
  process.stderr.write = (chunk) => { errs.push(String(chunk)); return true; };
  try {
    const handlers = {};
    const child = { on: (evt, fn) => { handlers[evt] = fn; } };
    launch({ spawnFn: () => child });
    handlers.exit(null, 'SIGTERM');
  } finally {
    process.exit = realExit;
    process.stderr.write = realWrite;
  }
  assert.strictEqual(exits.length, 1);
  assert.notStrictEqual(exits[0], 0, `a signal death must not report success; got ${exits[0]}`);
  assert.ok(exits[0] > 128, `the shell convention is 128 + signum; got ${exits[0]}`);
  assert.ok(errs.join('').includes('SIGTERM'), `the signal must be named; got ${JSON.stringify(errs)}`);
});

test('an ordinary clean exit is still reported as success', () => {
  const exits = [];
  const realExit = process.exit;
  process.exit = (c) => { exits.push(c); };
  try {
    const handlers = {};
    const child = { on: (evt, fn) => { handlers[evt] = fn; } };
    launch({ spawnFn: () => child });
    handlers.exit(0, null);
  } finally { process.exit = realExit; }
  assert.deepStrictEqual(exits, [0], 'a clean shutdown must stay exit 0');
});

test('a non-zero child exit code is passed through unchanged', () => {
  const exits = [];
  const realExit = process.exit;
  process.exit = (c) => { exits.push(c); };
  try {
    const handlers = {};
    const child = { on: (evt, fn) => { handlers[evt] = fn; } };
    launch({ spawnFn: () => child });
    handlers.exit(3, null);
  } finally { process.exit = realExit; }
  assert.deepStrictEqual(exits, [3]);
});
