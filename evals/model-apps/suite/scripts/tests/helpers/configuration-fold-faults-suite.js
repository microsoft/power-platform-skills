'use strict';

// The fault pins of the configuration plan and create modules, shared by configuration-fold-faults.test.js (the library route, and
// the build runtime's lost answers) and configuration-fold-runtime-faults.test.js (the build runtime's refusals), split so each file
// runs in its own process in about the time a test file may take.
//
// A case faults the n-th write of a first build (helpers/configuration-fold-vectors.js faultCase), then runs the next build with
// nothing faulted. It records the write it faulted, the writes each run sent (in order, with their answers), what each run decided,
// and a hash of the whole record (every request with a hash of its body, the plan, the result and the files under the workspace).
// No bound value or connection may reach a record or a file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const V = require('./configuration-fold-vectors.js');

// The writes a first build sends with nothing faulted (each suite checks the count): every one of them is faulted in turn.
const WRITES = { library: 9, runtime: 16 };

const items = (list, fields) => (list || []).map((x) => fields.map((f) => (x[f] === undefined ? null : x[f])).join(' '));
// What a run decided, short enough to read in the fixture; the hash beside it holds the rest.
function summary(run) {
  const out = { writes: run.requests.filter((r) => r[0] !== 'GET').map((r) => `${r[0]} ${r[1].replace(/\?.*$/, '')} ${r[2]}`) };
  if (run.threw) out.threw = run.threw;
  if (run.result) {
    out.saved = items(run.result.saved, ['kind', 'key', 'action']);
    out.unknown = items(run.result.unknown, ['kind', 'key', 'code', 'cause']);
    out.refused = items(run.result.refused, ['kind', 'key', 'code']);
    out.unchanged = items(run.result.unchanged, ['kind', 'key']);
  }
  if (run.step) {
    const halt = run.step.halt;
    out.halt = halt ? { code: halt.code === undefined ? null : halt.code, retry: halt.retry === undefined ? null : halt.retry } : null;
    out.files = run.files.map(([name]) => name);
  }
  return out;
}

// `plan`: [[route, [fault kinds]]]. `fixture`: the file under tests/fixtures; `record`: rewrite it (only ever from the code the
// pins are meant to hold).
function faultSuite({ fixture, record, plan }) {
  const FIXTURE = path.join(__dirname, '..', 'fixtures', fixture);
  const C = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
  const answers = {};
  let tmpRoot = null;
  let restoreTimers = null;

  test.before(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'configuration-fold-faults-'));
    restoreTimers = V.fastTimers();
  });
  test.after(() => {
    restoreTimers();
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
    if (record) fs.writeFileSync(FIXTURE, `${JSON.stringify(answers, null, 2)}\n`);
  });

  function pin(section, value) {
    answers[section] = value;
    if (record) return;
    const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n'));
    assert.deepEqual(value, recorded[section], section);
  }

  async function faultCase(route, kind, at) {
    const caseDir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
    const makeTemp = (prefix) => fs.mkdtempSync(path.join(caseDir, prefix));
    const norm = V.caseNormaliser([caseDir]);
    return V.faultCase({ C, makeTemp, norm }, route, kind, at);
  }

  for (const [route, kinds] of plan) {
    test(`${route}: a first build sends the writes every fault below is taken at`, async () => {
      const { writes, h } = await faultCase(route, 'lost', 0);
      assert.deepEqual(h.org.unexpected, []);
      assert.equal(writes, WRITES[route]);
    });
    for (const kind of kinds) {
      test(`${route}: a ${kind} answer at each write, then the next build`, async () => {
        const out = [];
        for (let at = 1; at <= WRITES[route]; at += 1) {
          const { h, runs, dirs, faulted } = await faultCase(route, kind, at);
          assert.deepEqual(h.org.unexpected, [], `${kind} at ${at}`);
          assert.deepEqual(V.leaks(runs, dirs), [], `${kind} at ${at}: no bound value or connection reaches a record or a file`);
          out.push({ at, faulted, first: summary(runs[0]), next: summary(runs[1]), sha: V.sha(JSON.stringify(runs)) });
        }
        pin(`${route}:${kind}`, out);
      });
    }
  }
}

module.exports = { faultSuite };
