#!/usr/bin/env node
'use strict';
// Record what an EARLIER release leaves of a declared dashboard it could not finish, as features/dashboard-older-attempts.test.js goes on with it: the files of
// the app's workspace, the writes that made the environment, the one that was interrupted, and what the next build of the last release given does with them. Run over a whole checkout (or `git archive`) of that release, e.g.
//   git archive <commit of 2.31.1> plugins/model-apps | tar -x -C <dir>
//   node scripts/tests/record-older-dashboard-attempts.js --out scripts/tests/fixtures/older-dashboard-attempts.json.gz 2.28.0=<dir of it> 2.31.1=<dir of it>
// With --stopped, the dashboards a build of that release made and then refused itself (stopped-dashboards.json.gz; 2.31.1 and 2.32.0).
// The environment is this checkout's stand-in (helpers/managed-wire.js), so both releases and this one are answered alike. No test writes the fixture.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { mock } = require('node:test');
const { ORIGIN, createManagedWire } = require('./helpers/managed-wire.js');
const { CASES: INTERRUPTED, STOPPED, DELETED, specOf, platformOf, languagesOf, contentWrites, replay, requestLine, LATER_MS } = require('./helpers/older-dashboard-attempts.js');

// Where the releases keep the modules this needs: scripts/host since 2.29.0, scripts/lib before.
const load = (root, ...names) => {
  const file = ['host', 'lib', 'vendor'].flatMap((dir) => names.map((name) => path.join(root, 'plugins', 'model-apps', 'scripts', dir, name))).find((f) => fs.existsSync(f));
  if (!file) throw new Error(`${root}: no ${names[0]}`);
  return require(file);
};
const filesOf = (dir, at = '') => fs.readdirSync(path.join(dir, at), { withFileTypes: true }).flatMap((e) => {
  const rel = at ? `${at}/${e.name}` : e.name;
  return e.isDirectory() ? filesOf(dir, rel) : [[rel, fs.readFileSync(path.join(dir, rel), 'utf8')]];
});

// One build of the release over `dir`: why it stopped, or null.
async function build(root, wire, dir, { languages, more, own = 1033, publishes, authorize = {} }) {
  const { runSdkBuild } = load(root, 'sdk-build.js');
  const { createPublicationBarrier } = load(root, 'publication-barrier.js');
  const { createAttemptSendObserver } = load(root, 'managed-feature-contract.js');
  const { createMakerSdk, createNodeWorkspaceStorage } = load(root, 'sdk-bundle.js', 'cds-maker-sdk.cjs');
  const { createAzHttpClient } = load(root, 'sdk-http-client.js');
  const barrier = createPublicationBarrier();
  const sendObserver = createAttemptSendObserver();
  const httpClient = createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(40), request: barrier.gateRequest(sendObserver.wrap(wire.request)), sleep: async () => {} });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: ORIGIN, httpClient, languageCode: own });
  await sdk.initWorkspace();
  try {
    await runSdkBuild(specOf(more), { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => {}, phases: ['dashboards'], publicationBarrier: barrier, sendObserver, publicationSettle: { sleep: async () => {} }, provisionedLanguages: async () => languagesOf(languages), ...authorize });
  } catch (e) {
    if (publishes) await httpClient.post(`${ORIGIN}/api/data/v9.2/PublishXml`, { ParameterXml: `<importexportxml><entities><entity>${publishes}</entity></entities></importexportxml>` });
    return String(e.message).split('\n')[0];
  }
  return null;
}

async function leave(root, goesOn, c) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'older-attempt-'));
  const wire = createManagedWire({ platform: platformOf(c.languages) });
  const builtBefore = async (to, at) => { const stop = await build(root, to, at, { languages: c.languages }); if (stop) throw new Error(stop); };
  // The place of the last request before the write, counted in a build nothing interrupts.
  let writeAt;
  if (c.more) {
    const twin = { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'older-attempt-')), wire: createManagedWire({ platform: platformOf(c.languages) }) };
    await builtBefore(twin.wire, twin.dir);
    const at = twin.wire.log.length;
    await build(root, twin.wire, twin.dir, c);
    writeAt = twin.wire.log.slice(at).findIndex((e) => e.method === 'PATCH');
    fs.rmSync(twin.dir, { recursive: true, force: true });
    await builtBefore(wire, dir);
  }
  const writes = contentWrites(wire.log);
  c.interrupt(wire, writeAt);
  const at = wire.log.length;
  const stop = await build(root, wire, dir, c);
  if (!stop) throw new Error('the build finished: nothing was interrupted');
  const [sent = null] = contentWrites(wire.log.slice(at));
  if (c.discarded) for (const name of ['dashboards', '.metadata', 'manifest.json']) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  const files = Object.fromEntries(filesOf(dir).filter(([name]) => !/\.(lock|tmp)$/.test(name)));
  if (!c.more && wire.saved.size > 0 && !c.gone) writes.push(sent);
  // The next build, in the same environment once it answers again. Later (LATER_MS), as the test that goes on with the recording is.
  const answering = createManagedWire({ platform: platformOf(c.languages) });
  await replay(answering, writes);
  const from = answering.log.length;
  mock.timers.enable({ apis: ['Date'], now: Date.now() + LATER_MS });
  const next = { stop: await build(goesOn, answering, dir, c), requests: answering.log.slice(from).map(requestLine), writes: contentWrites(answering.log.slice(from)) };
  mock.timers.reset();
  const after = c.publishes ? { after: Object.fromEntries(filesOf(dir).filter(([name]) => !/\.(lock|tmp)$/.test(name))) } : {};
  fs.rmSync(dir, { recursive: true, force: true });
  return { stop, files, writes, sent, next, ...after };
}

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== '--stopped');
  const CASES = process.argv.includes('--stopped') ? { ...STOPPED, ...DELETED } : INTERRUPTED;
  const at = args.indexOf('--out');
  if (at < 0 || !args[at + 1]) throw new Error('usage: record-older-dashboard-attempts.js --out <file> <release>=<checkout> ...');
  const out = path.resolve(args[at + 1]);
  const releases = args.filter((a, i) => i !== at && i !== at + 1).map((arg) => [arg.slice(0, arg.indexOf('=')), path.resolve(arg.slice(arg.indexOf('=') + 1))]);
  const recorded = {};
  for (const [release, root] of releases) {
    recorded[release] = {};
    for (const [name, c] of Object.entries(CASES)) {
      recorded[release][name] = await leave(root, releases.at(-1)[1], c);
      console.log(`${release} ${name}: ${recorded[release][name].stop.slice(0, 120)} | next: ${recorded[release][name].next.stop}`);
    }
  }
  fs.writeFileSync(out, zlib.gzipSync(JSON.stringify(recorded), { level: 9 }));
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
