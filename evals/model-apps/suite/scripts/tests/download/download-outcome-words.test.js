'use strict'; // @test area=download layer=unit kind=behaviour
// What the maker is told about their folder when a download on the engine route fails after it began publishing
// (host/app-read-download.js readForDownload). The engine settles a failed run with what it may have changed — the answer's
// `outcome` ('nothing' or 'unknown') and the staging publication's facts (engine/read/staging-publish.js) — and the command line
// turns those into words: nothing replaced, the files under the folder replaced, or not known which; with what to do next. The
// answer itself is never printed.
//
// The three runs fail at the publication's three moments, on the real Node staging and a recorded org:
//   - a read refused while the commit was being entered: the commit is never made (the session fault, engine/gates/session-fault.js);
//   - a read refused after the commit was acknowledged: every file was published, and the run still fails;
//   - the commit itself throws (a warning the command line could not write, while it wrote the baseline): no answer came back,
//     so whether anything was replaced is not known.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, appUniqueName } = require('../helpers/lifecycle-harness.js');
const { capturePrior, readForDownload } = require('../../../../../../plugins/model-apps/scripts/host/app-read-download.js');
const OPERATIONS = require('../../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();

const roots = [];
test.after(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); roots.push(d); return d; };

let built = null;
async function builtApp() {
  if (built) return built;
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, tmp('dl-outcome-'));
  const spec = kitchenSinkSpec();
  const step = await harness.build(spec);
  assert.equal(step.result.ok, true, JSON.stringify(step.result.steps || step.result));
  built = { org, harness, spec };
  return built;
}

// The registered app.read with its staging publication's publish wrapped: `around(publish, facade)` is called instead of it, with the
// session's app facade the operation was handed (so a test can read through it after the session closed, as feature code might).
async function withPublishWrapped(around, run) {
  const op = Object.values(OPERATIONS).find((candidate) => candidate.id === 'app.read');
  const original = op.run;
  op.run = async function wrapped(context) {
    let facade = null;
    const read = (use, options) => context.ports.session.read((sessions, ...rest) => { facade = sessions.app; return use(sessions, ...rest); }, options);
    const open = async () => {
      const staging = await context.ports.staging.open();
      return Object.freeze({ ...staging, publish: () => around(() => staging.publish(), facade) });
    };
    return original.call(this, { ...context, ports: Object.freeze({ ...context.ports, session: Object.freeze({ read }), staging: Object.freeze({ open }) }) });
  };
  try {
    return await run();
  } finally {
    op.run = original;
  }
}

// A read the session refuses (it is closed by then), caught as feature code reading on with fewer rows would catch it.
const lateRead = (facade) => facade.queryRecords('appmodule', { select: ['uniquename'], top: 1 }).catch(() => {});

async function download({ stderrWrite, prepare } = {}) {
  const { org, harness, spec } = await builtApp();
  const outDir = tmp('dl-outcome-out-');
  if (prepare) prepare(outDir);
  const said = [];
  let answered = null;
  let thrown = null;
  try {
    answered = await readForDownload({
      env: org.origin, appArg: appUniqueName(spec), outDir, prior: await capturePrior(outDir), transport: harness.commandLineTransport(),
      options: { allowLossy: false, resetPageKeys: false, includeCapabilities: false },
      stderr: { write: (t) => { said.push(String(t)); if (stderrWrite) stderrWrite(String(t)); return true; } },
    });
  } catch (error) {
    thrown = error;
  }
  const told = thrown ? thrown.message : answered && answered[1] && answered[1].error;
  return { outDir, answered, thrown, told: String(told), said: said.join('') };
}

const noEnvelope = (text) => assert.doesNotMatch(text, /"outcome"|"publication"|"faultCode"|\[object Object\]/, 'never the answer itself');

test('the control: the same wrapped publication with no late read downloads', async () => {
  const ran = await withPublishWrapped((publish) => publish(), () => download());
  assert.equal(ran.thrown, null, ran.thrown && ran.thrown.stack);
  assert.equal(ran.answered[0], true, JSON.stringify(ran.answered));
  assert.ok(fs.existsSync(path.join(ran.outDir, 'app-spec.json')));
});

test('a read refused while the commit is entered: the maker is told nothing was replaced', async () => {
  const ran = await withPublishWrapped((publish, facade) => {
    const publishing = publish();
    lateRead(facade);
    return publishing;
  }, () => download());
  assert.equal(fs.existsSync(path.join(ran.outDir, 'app-spec.json')), false, 'nothing was committed');
  assert.match(ran.told, /SESSION_CLOSED|session/i, 'the refusal is named');
  assert.match(ran.told, /stopped before replacing anything/);
  assert.ok(ran.told.includes(ran.outDir), ran.told);
  noEnvelope(ran.told);
});

test('a read refused after the commit was acknowledged: the maker is told the files under the folder were replaced, and to run again to verify', async () => {
  const ran = await withPublishWrapped(async (publish, facade) => {
    const publication = await publish();
    lateRead(facade);
    return publication;
  }, () => download());
  assert.ok(fs.existsSync(path.join(ran.outDir, 'app-spec.json')), 'the commit was acknowledged: the spec was published');
  assert.match(ran.told, /SESSION_CLOSED|session/i, 'the refusal is named');
  assert.match(ran.told, /replaced/);
  assert.doesNotMatch(ran.told, /before replacing anything|not known/);
  assert.ok(ran.told.includes(path.join(ran.outDir, 'app-spec.json')), ran.told);
  assert.match(ran.told, /run the same download again to verify/);
  noEnvelope(ran.told);
});

test('the commit throws (a warning it could not write): the maker is told whether anything was replaced is not known', async () => {
  // A link where the baseline folder goes is named with a WARNING during the commit (host/node/staging.js); the write of that
  // warning throws, as a closed stream may, so the commit answers nothing.
  const prepare = (outDir) => fs.symlinkSync(tmp('dl-outcome-elsewhere-'), path.join(outDir, '.maker-workspace'), 'junction');
  const stderrWrite = (text) => { if (/^WARNING:/.test(text) && text.includes('.maker-workspace')) throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }); };
  const ran = await withPublishWrapped((publish) => publish(), () => download({ prepare, stderrWrite }));
  assert.ok(fs.existsSync(path.join(ran.outDir, 'app-spec.json')), 'the spec was written before the throw: "nothing" would be wrong');
  assert.match(ran.told, /not published/, 'the failure is named');
  assert.match(ran.told, /not known/);
  assert.ok(ran.told.includes(ran.outDir), ran.told);
  assert.match(ran.told, /run the same download again to verify/);
  noEnvelope(ran.told);
});
