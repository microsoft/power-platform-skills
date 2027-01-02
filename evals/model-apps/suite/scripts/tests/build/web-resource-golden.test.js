'use strict'; // @test area=build layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The declared web-resource reconcile and the content comparison CREATE and UPDATE web resources in a user's environment and
// decide "changed / unchanged" by comparing bytes, so what they decide and send is pinned here. The scenarios
// (helpers/web-resource-vectors.js) were run on engine/features/web-resources/web-resource-reconcile.js and host/web-resource-content.js as they were before
// their logic moved into the engine, and fixtures/web-resource-golden.json is what they answered: every plan, every result, every
// GET path, every createWebResource / updateWebResource call with its whole body, and every receipt noted or cleared.
//
// `node scripts/tests/build/web-resource-golden.test.js --write` rewrites the fixture from the Node answers. It was run ONCE, before the
// change; running it again after a behaviour change would bless the change, which is the one thing this file exists to catch.
// The vectors added later (a read that fails after its path was confined, a display-name-only change) were recorded the same way:
// --write run on a checkout of the released modules with only the new vectors copied in, never on the changed modules.
// Two answers were re-recorded on purpose when the lookup by name started refusing a row that names another web resource (it was
// dropped, so an answer of only such rows read as "absent" and the plan created a second resource): 'by name' and 'by name another
// case only' now answer `unreadable` and plan no create. Every other vector, and every request line, is the one recorded before.
// The comparisons with a deployed content of null were re-recorded on purpose too: null is how Dataverse answers an emptied web resource, so it is compared as empty.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createWebResourceVectors, FILES, readFailure } = require('../helpers/web-resource-vectors.js');
const { readGoldenText } = require('../helpers/golden-text.js');

const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'web-resource-golden.json');
const LIB = path.join(PLUGIN_ROOT, 'scripts', 'lib');

// An app folder holding the vectors' files, on disk, as the Node binding reads them.
function nodeAppDir() {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-resource-golden-'));
  for (const [rel, bytes] of Object.entries(FILES)) {
    fs.mkdirSync(path.join(appDir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(appDir, rel), Buffer.from(bytes));
  }
  return appDir;
}

// The answers as the fixture's text: the temporary app folder is named `<app>` wherever a message carries it.
function asText(answers, appDir) {
  const text = `${JSON.stringify(answers, null, 1)}\n`;
  return text.split(JSON.stringify(appDir).slice(1, -1)).join('<app>');
}

// The read failures the vectors name (READ_FAILS) are made by replacing fs.readFileSync for the run: the binding, like the released
// module, looks readFileSync up on the fs module at each read, so the replacement is what it calls.
async function nodeAnswers() {
  const appDir = nodeAppDir();
  const readFileSync = fs.readFileSync;
  fs.readFileSync = function readFailing(file, ...rest) {
    const err = readFailure(file);
    if (err) throw err;
    return readFileSync.call(this, file, ...rest);
  };
  try {
    const content = require('../../../../../../plugins/model-apps/scripts/host/web-resource-content.js');
    const answers = await createWebResourceVectors({ reconcile: require('../../../../../../plugins/model-apps/engine/features/web-resources/web-resource-reconcile.js'), content, appDir });
    return asText(answers, appDir);
  } finally {
    fs.readFileSync = readFileSync;
    fs.rmSync(appDir, { recursive: true, force: true });
  }
}

// A 16 MiB web resource, text and binary, compared and planned in no more heap than the released modules' own steps need ON THIS
// NODE. The text is read with one native UTF-8 read, and the published answer arrives as a JSON-parsed string, as a Dataverse answer
// does. A change that holds another whole copy of the content on the heap — a second string of the text or of its base64, a rope
// flattened for hashing — runs out of memory and the child dies (SIGABRT).
// The budget is relative, not a number of MiB: what the same content costs varies with the V8 version (the released modules
// planned the text in 30 MiB on Node 26 and 44 MiB on Node 20 and 22), so a fixed budget measured on one Node aborts on another.
// REFERENCE is the released modules' steps for these scenarios, in Buffer, exactly as host/web-resource-content.js and
// engine/features/web-resources/web-resource-reconcile.js took them before the fold (the same reads, Buffer.from of the spec and of the published text, the
// hash of each one's base64 text through engine/support/hash.js, Buffer#equals). Its smallest heap is found under this Node (in
// steps of 2 MiB), and the modules must complete within it plus HEADROOM: allocation noise is a step or two, a whole extra copy
// is at least 16 MiB. Copies held as byte arrays live outside this heap; the count test above pins those.
const MIB = 1024 * 1024;
const HEADROOM_MIB = 8;
const LARGE = [
  { scenario: 'text-state', answer: 'same' },
  { scenario: 'bin-state', answer: 'same' },
  { scenario: 'text-plan', answer: 'noChange' },
  { scenario: 'bin-plan', answer: 'noChange' },
];
const INPUTS = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const [lib, scenario, dir] = process.argv.slice(1);
const heapString = (file) => JSON.parse('"' + fs.readFileSync(file, 'latin1') + '"');
const text = scenario.startsWith('text');
`;
const REFERENCE = INPUTS + String.raw`
const { sha256 } = require(path.join(lib, '..', '..', 'engine', 'support', 'hash.js'));
const webResourceOpts = (wr) => (wr.contentBase64 !== undefined ? { contentBase64: wr.contentBase64 } : { content: fs.readFileSync(path.join(dir, wr.contentPath), 'utf8') });
const wantedBytes = (options) => (options.contentBase64 !== undefined ? Buffer.from(String(options.contentBase64), 'base64') : Buffer.from(String(options.content), 'utf8'));
const bytesSha = (buf) => sha256(buf.toString('base64'));
function contentState(wr, deployed) {
  const options = webResourceOpts(wr);
  const wanted = wantedBytes(options);
  return Buffer.from(deployed, 'base64').equals(wanted) ? 'same' : 'differs';
}
async function plan(options, readPublished) {
  const wanted = wantedBytes(options);
  const desiredSha = bytesSha(wanted);
  const published = await readPublished();
  const live = Buffer.from(published.content, 'base64');
  return bytesSha(live) === desiredSha && live.equals(wanted) ? 'noChange' : 'update';
}
(async () => {
  const wr = text ? { contentPath: 'big.js' } : { contentBase64: heapString(path.join(dir, 'bin.b64')) };
  const published = heapString(path.join(dir, text ? 'text.b64' : 'bin.b64'));
  if (scenario.endsWith('state')) return contentState(wr, published);
  return plan(webResourceOpts(wr), async () => ({ content: published }));
})().then((answer) => process.stdout.write(answer), (err) => { process.stdout.write('ERR ' + err.message); });
`;
const CHILD = INPUTS + String.raw`
const content = require(path.join(lib, '..', 'host', 'web-resource-content.js'));
const reconcile = require(path.join(lib, '..', '..', 'engine', 'features', 'web-resources', 'web-resource-reconcile.js'));
(async () => {
  const wr = text ? { name: 'contoso_/big.js', type: 'js', reconcile: 'declared', contentPath: 'big.js' } : { name: 'contoso_/big.png', type: 'png', reconcile: 'declared', contentBase64: heapString(path.join(dir, 'bin.b64')) };
  const published = heapString(path.join(dir, text ? 'text.b64' : 'bin.b64'));
  if (scenario.endsWith('state')) return content.webResourceContentState(wr, dir, published).state;
  const id = '11111111-1111-1111-1111-111111111111';
  const row = { '@odata.etag': 'W/"1"', webresourceid: id, name: wr.name, webresourcetype: text ? 3 : 5 };
  const client = { get: async (p) => ({ status: 200, body: /,content$/.test(p) ? { webresourceid: id, content: published } : row }) };
  const ctx = { managed: { lookup: () => ({ id, intentSha256: 'x', origin: 'created' }) } };
  const plan = await reconcile.planWebResourceUpdate({ webResource: wr, options: content.webResourceOpts(wr, dir), reads: reconcile.webResourceReads(client) }, ctx);
  return plan.action || JSON.stringify(plan.refused.concat(plan.unknown));
})().then((answer) => process.stdout.write(answer), (err) => { process.stdout.write('ERR ' + err.message); });
`;

// The same scenarios, counting the arrays that hold a whole copy of the content's bytes (within a tenth of its size) as they are
// made: a byte array the engine allocates (it names the global Uint8Array at each `new`; a view over an existing buffer allocates
// none), a Buffer.from copy, a Buffer a read answers. The released modules made two for a resource the build leaves alone — the spec's
// bytes and the published bytes (Buffer.from twice) — and so does the engine: a canonical base64 answer is decoded into one array
// at its size. A decode into an upper-bound array then copied to its size was a third, a resource-sized array alive while the
// content compares (a 31 MiB script's unchanged rerun peaked ~21 MiB higher). The arrays the hash makes of the base64 text's codes
// are a third larger than the content and not counted here: they replace the released modules' base64 strings of that length,
// which the heap budgets above pin. A count, not a peak, so it is the same on every platform.
const COUNTING = String.raw`
const RESOURCE = Number(process.argv[4]);
const made = [];
const note = (length) => { if (length >= RESOURCE * 0.9 && length <= RESOURCE * 1.1) made.push(length); };
const RealUint8Array = globalThis.Uint8Array;
globalThis.Uint8Array = new Proxy(RealUint8Array, { construct(target, args, newTarget) {
  const array = Reflect.construct(target, args, newTarget === globalThis.Uint8Array ? target : newTarget);
  if (typeof args[0] === 'number') note(array.length);
  return array;
} });
const bufferFrom = Buffer.from;
Buffer.from = function (value, ...rest) {
  const copy = bufferFrom.call(this, value, ...rest);
  if (!(value instanceof ArrayBuffer)) note(copy.length);
  return copy;
};
const readFile = require('node:fs').readFileSync;
require('node:fs').readFileSync = function (...args) {
  const answer = readFile.apply(this, args);
  if (typeof answer !== 'string') note(answer.length);
  return answer;
};
process.on('exit', () => process.stdout.write(' ' + made.length));
`;

function countLarge(lib, dir, scenario, mib) {
  const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  return spawnSync(process.execPath, ['-e', COUNTING + CHILD, lib, scenario, dir, String(mib * MIB)], { encoding: 'utf8', env });
}

function largeDir(mib = 16) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-resource-large-'));
  const line = 'var x = "abcdefghijklmnopqrstuvwxyz0123456789";\n';
  const textBytes = Buffer.from(line.repeat(Math.ceil((mib * MIB) / line.length)).slice(0, mib * MIB), 'latin1');
  fs.writeFileSync(path.join(dir, 'big.js'), textBytes);
  fs.writeFileSync(path.join(dir, 'text.b64'), textBytes.toString('base64'));
  const binBytes = Buffer.alloc(mib * MIB);
  for (let i = 0; i < binBytes.length; i += 1) binBytes[i] = (i * 31 + 7) & 0xff;
  fs.writeFileSync(path.join(dir, 'bin.b64'), binBytes.toString('base64'));
  return dir;
}

// A child run of `script` under a heap of `heapMiB`, answered as { status, stdout, stderr }. Asynchronous, so the scenarios search
// their heaps side by side.
function runLarge(dir, scenario, heapMiB, script = CHILD) {
  const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${heapMiB}`, '-e', script, LIB, scenario, dir], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

// The smallest heap, in steps of 2 MiB, `script` completes `scenario` in under this Node: a binary search, as a run that completes
// in a heap completes in every larger one. Null when it does not complete in 128 MiB.
async function smallestHeap(dir, scenario, script) {
  let low = 8; // fails
  let high = 128; // completes
  if ((await runLarge(dir, scenario, high, script)).status !== 0) return null;
  while (high - low > 2) {
    const mid = low + Math.floor((high - low) / 4) * 2;
    if ((await runLarge(dir, scenario, mid, script)).status === 0) high = mid;
    else low = mid;
  }
  return high;
}

if (process.argv.includes('--write')) {
  nodeAnswers().then((text) => fs.writeFileSync(FIXTURE, text));
} else if (process.argv.includes('--measure')) {
  // The smallest heap each scenario completes in under this Node: the released modules' steps (REFERENCE) and the modules.
  const dir = largeDir();
  (async () => {
    for (const { scenario } of LARGE) process.stdout.write(`${process.version} ${scenario} reference ${await smallestHeap(dir, scenario, REFERENCE)} modules ${await smallestHeap(dir, scenario, CHILD)}\n`);
  })().finally(() => fs.rmSync(dir, { recursive: true, force: true }));
} else {
  test('the library bindings decide, send and note what the released modules did', async () => {
    assert.strictEqual(await nodeAnswers(), readGoldenText(FIXTURE));
  });

  test('the engine halves over an in-memory app folder decide, send and note what the released modules did', async () => {
    const reconcile = require('../../../../../../plugins/model-apps/engine/features/web-resources/web-resource-reconcile.js');
    const { createWebResourceContent } = require('../../../../../../plugins/model-apps/engine/features/web-resources/web-resource-content.js');
    const { createMemoryStatePorts } = require('../helpers/memory-state-ports.js');
    const { memoryAppHost } = require('../helpers/web-resource-memory-host.js');
    const host = memoryAppHost(createMemoryStatePorts, FILES, readFailure);
    const answers = await createWebResourceVectors({ reconcile, content: createWebResourceContent({ files: host.files }), appDir: host.appDir });
    assert.strictEqual(asText(answers, host.appDir), readGoldenText(FIXTURE));
  });

  test('the engine halves run in a hosting worker\'s strict realm, over the memory app folder built there, as they ran in Node', async () => {
    const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
    const HELPERS = '../../../scripts/tests/helpers/';
    const hosted = createHostedRealm({
      entries: {
        reconcile: 'features/web-resources/web-resource-reconcile.js', content: 'features/web-resources/web-resource-content.js',
        appSourcePath: 'contract/app-source-path.js', utf8: 'support/utf8.js', bytes: 'support/bytes.js',
      },
      helpers: { statePorts: `${HELPERS}memory-state-ports.js`, vectors: `${HELPERS}web-resource-vectors.js`, host: `${HELPERS}web-resource-memory-host.js` },
    });
    // Nothing made in Node crosses into the realm: the folder, its bytes and every answer are built there, and come back as text.
    const run = hosted.realm.evaluate(`(function (statePorts, vectors, host, content, reconcile) {
      'use strict';
      var h = host.memoryAppHost(statePorts.createMemoryStatePorts, vectors.FILES, vectors.readFailure);
      return vectors.createWebResourceVectors({ reconcile: reconcile, content: content.createWebResourceContent({ files: h.files }), appDir: h.appDir })
        .then(function (answers) { return JSON.stringify(answers, null, 1) + '\\n'; });
    })`, { filename: 'web-resource-hosted-run.js', owner: 'harness' });
    const { helpers, engine } = hosted;
    const text = await run(helpers.statePorts, helpers.vectors, helpers.host, engine.content, engine.reconcile);
    assert.strictEqual(text, readGoldenText(FIXTURE));
    assert.deepStrictEqual(hosted.trespass(), []);
  });

  test('the content comparison refuses a files port without the two reads it makes, before it reads anything', () => {
    const { createWebResourceContent } = require('../../../../../../plugins/model-apps/engine/features/web-resources/web-resource-content.js');
    for (const ports of [undefined, {}, { files: null }, { files: { readText() {} } }, { files: { appSource() {} } }]) {
      assert.throws(() => createWebResourceContent(ports), { code: 'PORT_MISSING' });
    }
  });

  test('a content is hashed as the SHA-256 of its padded base64 text, as Buffer#toString(\'base64\') wrote it, for every length 0–64', async () => {
    const crypto = require('node:crypto');
    const reconcile = require('../../../../../../plugins/model-apps/engine/features/web-resources/web-resource-reconcile.js');
    const reads = reconcile.webResourceReads({ get: async () => ({ status: 200, body: { value: [] } }) });
    for (let length = 0; length <= 64; length += 1) {
      const bytes = Buffer.alloc(length);
      for (let i = 0; i < length; i += 1) bytes[i] = (i * 151 + length * 17 + 255) & 0xff;
      const wr = { name: 'contoso_/images/x.png', type: 'png', reconcile: 'declared', contentBase64: bytes.toString('base64') };
      const plan = await reconcile.planWebResourceUpdate({ webResource: wr, options: { name: wr.name, displayName: wr.name, type: 'png', contentBase64: wr.contentBase64 }, reads }, {});
      assert.strictEqual(plan.action, 'create', `length ${length}`);
      assert.strictEqual(plan.desiredSha, crypto.createHash('sha256').update(bytes.toString('base64')).digest('hex'), `length ${length}`);
    }
  });

  test('the library paths keep the named exports an ES module imports', async () => {
    const { pathToFileURL } = require('node:url');
    const named = async (file) => Object.keys(await import(pathToFileURL(path.join(LIB, file)).href)).filter((k) => k !== 'default' && k !== 'module.exports').sort();
    assert.deepStrictEqual(await named(path.join('..', 'host', 'web-resource-content.js')), ['webResourceContentState', 'webResourceOpts']);
    assert.deepStrictEqual(await named(path.join('..', '..', 'engine', 'features', 'web-resources', 'web-resource-reconcile.js')), [
      'KIND', 'WEB_RESOURCE_COMPONENT_TYPE', 'applyWebResourceUpdate', 'isDeclaredWebResource', 'planWebResourceUpdate', 'readWebResourceDependents', 'settleWebResourceReceipt', 'webResourceReads',
    ]);
  });

  test('a resource the build leaves alone is held as two whole copies of its bytes, as the released modules held it', () => {
    for (const { mib, scenarios } of [{ mib: 16, scenarios: LARGE.map((large) => large.scenario) }, { mib: 48, scenarios: ['bin-state'] }]) {
      const dir = largeDir(mib);
      try {
        for (const scenario of scenarios) {
          const run = countLarge(LIB, dir, scenario, mib);
          assert.strictEqual(run.status, 0, `${scenario} ${mib} MiB: ${run.stderr.slice(0, 400)}`);
          assert.strictEqual(run.stdout, `${LARGE.find((large) => large.scenario === scenario).answer} 2`, `${scenario} ${mib} MiB`);
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test('a 16 MiB web resource is compared and planned in the heap the released modules\' own steps need on this Node', async () => {
    const dir = largeDir();
    try {
      await Promise.all(LARGE.map(async ({ scenario, answer }) => {
        const reference = await smallestHeap(dir, scenario, REFERENCE);
        assert.ok(reference !== null, `${scenario}: the released modules' steps did not complete in 128 MiB`);
        const run = await runLarge(dir, scenario, reference + HEADROOM_MIB);
        assert.strictEqual(run.status, 0, `${scenario}: did not complete in ${reference + HEADROOM_MIB} MiB (the released modules' steps: ${reference} MiB on ${process.version}): ${run.stderr.slice(0, 400)}`);
        assert.strictEqual(run.stdout, answer, scenario);
      }));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
