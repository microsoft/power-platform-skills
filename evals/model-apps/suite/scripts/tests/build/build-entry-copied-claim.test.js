'use strict'; // @test area=build layer=entry kind=behaviour
// The root admits a plain dashboard's ordinary publish only for the very port and selection its claim was issued for, at the
// switched entry (main() on the engine route, the real body over the production root; helpers/engine-entry-route.js).
//
// build-entry-engine.test.js already refuses a frozen copy of a claim's two strings, but that copy is a different object, so a
// check of the issued record's membership alone passes it too. These tests hand the root the genuine claim object itself — under
// another selection, and issued for another port — so only the full check of what it was issued for refuses them.
//
// The body takes `openPlainDashboardPublication` when it is loaded, so the hook is installed here, before anything loads it; each
// test file runs in its own process, so no other file sees it.
const plainModule = require('../../../../../../plugins/model-apps/scripts/host/dashboard-plain-publication.js');
const openPlain = plainModule.openPlainDashboardPublication;
let onPlainOpened = null;
plainModule.openPlainDashboardPublication = (args) => openPlain(onPlainOpened ? onPlainOpened(args) : args);

const { test } = require('node:test');
const assert = require('node:assert');
const { appFolder } = require('../helpers/build-command-harness.js');
const { mainRun, ok, plainDashboardSpec, dashboardCreates, dashboardJournal } = require('../helpers/engine-entry-route.js');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');

const refusedFirst = (fn) => { try { fn(); return 'registered'; } catch (e) { return e && e.code; } };
const dashboardPublishes = (wire, id) => wire.filter((w) => /\/PublishXml$/.test(w.url) && (w.body || '').includes(`<dashboard>${id}</dashboard>`));
const ISSUED_KEYS = ['barrier', 'dashboardId', 'hold', 'port', 'sel', 'token'];

// Hears the module's private `issued.set(claim, record)` for the record issued for `port` — the claim exists only from that call
// until its synchronous `register` ends, and nothing else hands it out — and runs `then(claim, record)` once, just after it.
// Armed only from the barrier's first ordinary hold query (the module asks it immediately before it issues), and disarmed at
// once, so no other WeakMap in the run is touched.
function onIssued(t, port, then) {
  const set = WeakMap.prototype.set;
  let armed = false;
  // eslint-disable-next-line no-extend-native
  WeakMap.prototype.set = function hearing(key, value) {
    const out = set.call(this, key, value);
    if (armed && value && typeof value === 'object' && value.port === port && Object.keys(value).sort().join() === ISSUED_KEYS.join()) {
      armed = false;
      then(key, value);
    }
    return out;
  };
  // eslint-disable-next-line no-extend-native
  t.after(() => { WeakMap.prototype.set = set; });
  return () => { armed = true; };
}

// The barrier's ordinary hold queries, the first of which is the record's own as it is about to issue the genuine claim.
function onFirstHoldQuery(barrier, fn) {
  const screen = barrier.publishScreen;
  let n = 0;
  barrier.publishScreen = function publishScreen() {
    const answered = screen.call(this);
    return { ...answered, ordinaryHold: (token, id) => { if ((n += 1) === 1) fn(); return answered.ordinaryHold(token, id); } };
  };
}

test('the genuine claim object under another selection is refused with nothing marked, spends nothing, and the genuine publish leaves once', async (t) => {
  const spec = plainDashboardSpec();
  const folder = appFolder(spec);
  const record = () => JSON.stringify(dashboardJournal(folder));
  const tried = {};
  onPlainOpened = (args) => {
    const arm = onIssued(t, args.ordinary, (claim, issuedFor) => {
      const before = record();
      const other = Object.freeze({});
      tried.genuine = Object.isFrozen(claim) && claim.dashboardId === issuedFor.dashboardId && claim.token === issuedFor.token;
      tried.otherSelection = refusedFirst(() => args.ordinary.register(other, claim));
      tried.unmarked = record() === before;
    });
    onFirstHoldQuery(args.barrier, arm);
    return args;
  };
  t.after(() => { onPlainOpened = null; });
  const run = await mainRun(t, spec, { folder });
  ok(run);
  assert.strictEqual(tried.genuine, true, 'the very claim the record issued was handed in');
  assert.strictEqual(tried.otherSelection, TERMINAL_CODES.REFUSED, 'under a selection it was not issued for, it registers nothing');
  assert.strictEqual(tried.unmarked, true, 'nothing was marked for it');
  const id = JSON.parse(dashboardCreates(run.route.wire)[0].body).formid;
  assert.strictEqual(dashboardPublishes(run.route.wire, id).length, 1, 'the refusal spent nothing: the genuine registration still admits its one publish');
  assert.deepStrictEqual(dashboardJournal(folder).flatMap((j) => Object.keys(j.entries)), [], 'and its record settles');
});

test('a claim issued for another port is refused by the root: nothing is sent or marked done for the dashboard, and its publish stays owed', async (t) => {
  const spec = plainDashboardSpec();
  const folder = appFolder(spec);
  const tried = {};
  // A port that only forwards to the root's: the module issues its claim for this one, so the root, checking its own, refuses it.
  onPlainOpened = (args) => {
    const real = args.ordinary;
    const other = Object.freeze({
      register: (sel, claim) => { try { return real.register(sel, claim); } catch (e) { tried.registration = e && e.code; throw e; } },
      publication: (sel) => real.publication(sel),
      dataverseOf: (child) => real.dataverseOf(child),
    });
    return { ...args, ordinary: other };
  };
  t.after(() => { onPlainOpened = null; });
  const run = await mainRun(t, spec, { folder });
  assert.strictEqual(tried.registration, TERMINAL_CODES.REFUSED, 'the root refused the registration');
  const creates = dashboardCreates(run.route.wire);
  assert.strictEqual(creates.length, 1, 'the dashboard was made');
  const id = JSON.parse(creates[0].body).formid;
  assert.deepStrictEqual(dashboardPublishes(run.route.wire, id), [], 'no publish of it was sent');
  const entries = dashboardJournal(folder).flatMap((j) => Object.values(j.entries));
  assert.strictEqual(entries.length, 1, 'its record keeps it');
  assert.notStrictEqual(entries[0].pub, 'done', 'its publish is not marked done');
  assert.notStrictEqual(run.settled.exitCode, 0, 'the run does not report success');
});
