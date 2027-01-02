'use strict'; // @test area=hosts layer=unit kind=behaviour
// The configuration quarantine (quarantineUnreadableReceipt in host/configuration-create-state.js) through today's function and
// through the Node records adapter (scripts/host/node/records.js), the adapter's side made of the port's lease and writes
// (helpers/records-quarantine-patterns.js). The adapter is not wired; these tests hold it to today's files before any caller is.
//   PARITY      twin folders, one quarantine (or one continuation of an interrupted one) each way: the same steps in the same
//               order, the same locks during each write, the same folder after. The ONE difference is how the archive's staged
//               copy is made (today copies the state file by the volume, then reopens and fsyncs it; the adapter creates it
//               exclusively, writes the bytes it read and fsyncs them): `asToday` folds exactly that, comparing the locks at
//               today's copy with those at the adapter's write, and a test pins that it is all it folds.
//   BYTES       the archive is the original's bytes, verbatim, on both sides — bytes that are not UTF-8, and bytes that spell a
//               token this process obtained (today's copy is never masked; any other record the adapter writes is).
//   KILLED      a quarantine killed after each step, by either side, then finished by either side: the state at each step is
//               what the last commit point passed says, the same for both killers (the adapter's empty staged file, a cut today
//               never has, asserted apart), and every finisher — the adapter alone included — leaves the same quarantine.
//   MIXED       today's and the adapter's quarantine exclude each other through the state's lock, across processes; and a
//               quarantine made by one is read back, after a restart, by the other.
const test = require('node:test');
const { afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { treeOf, normalContent } = require('../helpers/records-trace.js');
const { pinDeadLeases } = require('../helpers/pid-gone.js');
const harness = require('../helpers/records-harness.js');
const { quarantineName, archiveName, markerText, STATE_FILE } = require('../helpers/records-quarantine-patterns.js');
const { writeFileAtomic, readSnapshot } = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const { makeEnvelope, serializeEnvelope } = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot.js');
const { discoverConfigurationCreateState } = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-state.js');
const { createNodeRecords } = require('../../../../../../plugins/model-apps/scripts/host/node/records.js');
const { createNodeClock } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');

const BASE = makeTempDir('node-records-quarantine-');
const folder = harness.folders(BASE);
afterEach(harness.endAll);

const ID = '0f1e2d3c-4b5a-4968-8776-655443322110';
// Neither UTF-8 nor JSON: what an unreadable state file can hold.
const ORIGINAL = Buffer.from([0x7b, 0x22, 0xff, 0xfe, 0x00, 0x0a, 0x80, 0x41, 0xc3]);
const SNAPSHOT = 'apply-snapshot.json';
const unreadable = (bytes = ORIGINAL) => (root) => { fs.writeFileSync(path.join(root, STATE_FILE), bytes); };
const withSnapshot = (root) => {
  unreadable()(root);
  writeFileAtomic(path.join(root, SNAPSHOT), serializeEnvelope(makeEnvelope({}, { generation: 'g-1' })));
};
const put = (root, name, data) => fs.writeFileSync(path.join(root, name), data);
const marker = (state) => (root) => writeFileAtomic(path.join(root, quarantineName(ID)), markerText(ID, state));
const archived = (root) => put(root, archiveName(ID), ORIGINAL);
const all = (...steps) => (root) => { for (const step of steps) step(root); };

// The finished quarantine, as both sides leave it: the archive holds the original's bytes, the marker says deferred, and the
// state file and every lock are gone.
const FINISHED = treeOfFinished();
function treeOfFinished() {
  const root = path.join(BASE, 'finished');
  fs.mkdirSync(root);
  archived(root);
  put(root, quarantineName(ID), markerText(ID, 'deferred'));
  return treeOf(root);
}

// Today's archive staging (`copy <state> <archive>.<tmp>`, then `open-r+` and `fsync` of the copy) against the adapter's
// (`open-wx`, `write`, `fsync` of the bytes it read). The bytes land at today's copy and at the adapter's write, so the locks at
// today's copy, and at its reopen, are compared with the locks at the adapter's write. The adapter's open before that write is a
// cut today never has (an empty staged file): its locks are answered apart (`emptyCut`, [at the open, at the write]). Nothing
// else is folded; `folds` counts how often it applied.
const STAGED = `${archiveName(ID)}.<tmp>`;
function asToday({ steps, locks }) {
  const out = { steps: [], locks: [], folds: 0, emptyCut: [] };
  let lock = 0;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step === `open-wx ${STAGED}` && steps[i + 1] === `write ${STAGED}`) {
      out.steps.push(`copy ${STATE_FILE} ${STAGED}`, `open-r+ ${STAGED}`);
      out.locks.push(locks[lock + 1], locks[lock + 1]);
      out.emptyCut.push([locks[lock], locks[lock + 1]]);
      lock += 2;
      i += 1;
      out.folds += 1;
      continue;
    }
    out.steps.push(step);
    if (/^(write|open-|copy )/.test(step)) { out.locks.push(locks[lock]); lock += 1; }
  }
  return out;
}

async function parity(setup, pattern, outcome) {
  const seen = {};
  for (const side of ['legacy', 'adapter']) {
    const root = folder(side);
    setup(root);
    const { outcome: got, trace } = await harness.runOne(side, root, pattern, { id: ID });
    assert.equal(got, outcome, `${side}: the outcome`);
    seen[side] = { steps: trace.steps, locks: trace.locksAtWrite, tree: treeOf(root), root };
  }
  const folded = asToday(seen.adapter);
  assert.deepEqual(folded.steps, seen.legacy.steps, 'the steps that changed the folder, in order');
  assert.deepEqual(folded.locks, seen.legacy.locks, 'the locks, with their contents, during each write');
  for (const [open, write] of folded.emptyCut) assert.deepEqual(open, write, 'the adapter\'s empty staged archive is made under the locks of its write');
  assert.deepEqual(seen.adapter.tree, seen.legacy.tree, 'the folder after');
  return { ...seen, folds: folded.folds };
}

const FRESH = [
  ['an unreadable state, no apply snapshot', unreadable()],
  ['an unreadable state and an apply snapshot (it is invalidated: ineligible, its generation rotated)', withSnapshot],
];
for (const [title, setup] of FRESH) {
  test(`PARITY a fresh quarantine: ${title}`, async () => {
    const seen = await parity(setup, 'quarantine', 'done');
    assert.equal(seen.folds, 1, 'the archive staging is the only step folded');
    for (const side of ['legacy', 'adapter']) {
      const left = treeOf(seen[side].root).filter(([name]) => name !== SNAPSHOT);
      assert.deepEqual(left, FINISHED, `${side}: the finished quarantine`);
    }
    if (setup === withSnapshot) for (const side of ['legacy', 'adapter']) assert.equal(readSnapshot(seen[side].root).generation, ID, `${side}: the generation rotated`);
  });
}

test('PARITY the comparison sees an archive made otherwise: unfolded, the steps differ at the archive staging alone', async () => {
  const seen = await parity(unreadable(), 'quarantine', 'done');
  const raw = seen.adapter.steps.filter((s, i) => s !== seen.legacy.steps[i]);
  assert.ok(raw.length > 0 && raw.every((s) => s.includes(archiveName(ID)) || /\.lock$|v1\.json$|quarantine\./.test(s)), raw.join(' | '));
  assert.deepEqual(asToday({ steps: seen.legacy.steps, locks: seen.legacy.locks }).folds, 0, 'today\'s own steps fold nothing');
});

// Interrupted quarantines, each as a kill at that point leaves it (no staged second name: those are KILLED's), and an orphan.
const CONTINUED = [
  ['the marker says archiving, the archive was never made', all(unreadable(), marker('archiving')), 'done'],
  ['the marker says archiving, the archive is made, the state is still there', all(unreadable(), marker('archiving'), archived), 'done'],
  ['the marker says archiving, the archive is made, the state is gone', all(marker('archiving'), archived), 'done'],
  ['an orphan archive: its marker was never made (it is made, deferred)', all(archived), 'done'],
  ['already deferred: nothing to do', all(marker('deferred'), archived), 'done'],
  ['the state and its archive differ: both are kept', all(unreadable(Buffer.from('other')), marker('archiving'), archived), 'differ'],
  ['nothing with that id', unreadable(), 'stale'],
];
for (const [title, setup, outcome] of CONTINUED) {
  test(`PARITY a continuation: ${title}`, async () => {
    const seen = await parity(setup, 'quarantine-continue', outcome);
    assert.equal(seen.folds, setup === CONTINUED[0][1] ? 1 : 0);
    if (outcome === 'done') for (const side of ['legacy', 'adapter']) assert.deepEqual(treeOf(seen[side].root), FINISHED, `${side}: the finished quarantine`);
  });
}

// Killed after each step, by either side; then finished by either side. Today's staged names are the adapter's too, so a staged
// second name either left — a kill between a link and the removal of its staged name — is removed by either continuation
// (today's releaseOwnStagedName; the adapter's exclusive create of the taken name, scripts/host/node/records.js) before it goes on.
// The commit points, in order: the marker linked to its name, the archive linked to its name, the state removed, the marker
// renamed to its deferred form. Past the locks and the staged names, a kill leaves what the last commit point passed says.
const COMMITS = [
  `link ${quarantineName(ID)}.<tmp> ${quarantineName(ID)}`,
  `link ${STAGED} ${archiveName(ID)}`,
  `remove ${STATE_FILE}`,
  `rename ${quarantineName(ID)}.<tmp> ${quarantineName(ID)}`,
];
function treeOfFiles(name, files) {
  const root = path.join(BASE, name);
  fs.mkdirSync(root);
  for (const [file, data] of files) put(root, file, data);
  return treeOf(root);
}
const STAGES = [
  treeOfFiles('stage-0', [[STATE_FILE, ORIGINAL]]),
  treeOfFiles('stage-1', [[STATE_FILE, ORIGINAL], [quarantineName(ID), markerText(ID, 'archiving')]]),
  treeOfFiles('stage-2', [[STATE_FILE, ORIGINAL], [quarantineName(ID), markerText(ID, 'archiving')], [archiveName(ID), ORIGINAL]]),
  treeOfFiles('stage-3', [[quarantineName(ID), markerText(ID, 'archiving')], [archiveName(ID), ORIGINAL]]),
  FINISHED,
];
const settled = (tree) => tree.filter(([name]) => !name.endsWith('.lock') && !name.endsWith('.<tmp>'));
const twinNamed = (root) => fs.readdirSync(root).some((name) => name.endsWith('.tmp') && fs.lstatSync(path.join(root, name)).nlink > 1);
test('KILLED a quarantine after each step, by either side, then finished by either side: the state each commit point says, and the same quarantine at the end', async () => {
  const probe = {};
  for (const side of ['legacy', 'adapter']) {
    const root = folder(`probe-${side}`);
    unreadable()(root);
    probe[side] = (await harness.runOne(side, root, 'quarantine', { id: ID })).trace.steps;
  }
  assert.deepEqual(asToday({ steps: probe.adapter, locks: [] }).steps, probe.legacy, 'the two sides\' steps, folded');
  for (const commit of COMMITS) assert.ok(probe.legacy.includes(commit), `a commit point: ${commit}`);
  const states = { legacy: [], adapter: [] };
  let twins = 0;
  for (const killer of ['legacy', 'adapter']) {
    for (let n = 1; n < probe[killer].length; n += 1) {
      const stage = probe[killer].slice(0, n).filter((step) => COMMITS.includes(step)).length;
      for (const finisher of ['legacy', 'adapter']) {
        const root = folder(`killed-${killer}-${n}-${finisher}`);
        unreadable()(root);
        const c = harness.child(['write', killer, 'quarantine', root, String(n), JSON.stringify({ id: ID })]);
        await c.waitFor(new RegExp(`^stopped ${n}$`, 'm'));
        await c.kill();
        const at = `${killer} killed after step ${n} (${probe[killer][n - 1]}), ${finisher} finishing`;
        const atKill = treeOf(root);
        assert.deepEqual(settled(atKill), STAGES[stage], `${at}: what commit point ${stage} says`);
        if (finisher === 'legacy') states[killer].push([probe[killer][n - 1], atKill]);
        if (finisher === 'adapter' && twinNamed(root)) twins += 1;
        const begun = fs.readdirSync(root).some((name) => name.includes(ID) && !name.endsWith('.tmp'));
        const pattern = begun ? 'quarantine-continue' : 'quarantine';
        pinDeadLeases(root, c.proc.pid);
        assert.equal((await harness.runOne(finisher, root, pattern, { id: ID })).outcome, 'done', at);
        // A staged file never installed is left, as today's leaves it (best effort; host/configuration-create-state.js TEMP_RE).
        assert.deepEqual(treeOf(root).filter(([name]) => !name.endsWith('.<tmp>')), FINISHED, `${at}: the finished quarantine`);
      }
    }
  }
  // A kill between a link and the removal of its staged name — of the marker and of the archive, by either killer — finished by
  // the adapter alone.
  assert.equal(twins, 4, 'the adapter finished each install cut between its link and the removal of its staged name');
  // Every cut leaves, locks and staged names included, what today's leaves after the same step — but the adapter's empty staged
  // archive (after its open-wx, where today's copy has landed): the same, with that file empty.
  assert.equal(states.adapter.length, states.legacy.length);
  for (const [i, [step, tree]] of states.adapter.entries()) {
    const [todayStep, todayTree] = states.legacy[i];
    const want = step === `open-wx ${STAGED}` ? todayTree.map(([name, content]) => [name, name === STAGED ? normalContent(STAGED, Buffer.alloc(0)) : content]) : todayTree;
    if (step === `open-wx ${STAGED}`) assert.ok(todayTree.some(([name]) => name === STAGED), 'today\'s copy is staged at the same cut');
    assert.deepEqual(tree, want, `killed after today's ${todayStep} / the adapter's ${step}`);
  }
});

test('KILLED the adapter removes the staged name of a cut install only when it is today\'s staged name of that same file, its only other name', async () => {
  const name = quarantineName(ID);
  const text = markerText(ID, 'archiving');
  const cases = [
    ['the staged name of its install', `${name}.4242.1700000000000.k3j2h1.tmp`, true],
    ['another hard link', `${name}.backup`, false],
    ['a staged name of another file', `${archiveName(ID)}.4242.1700000000000.k3j2h1.tmp`, false],
  ];
  for (const [title, other, removed] of cases) {
    const root = folder('twin');
    put(root, name, text);
    fs.linkSync(path.join(root, name), path.join(root, other));
    const { port } = createNodeRecords({ root, clock: createNodeClock() });
    assert.equal((await port.read(name)).unreadable, 'unsafe', `${title}: two names`);
    assert.equal((await port.createExclusive(name, Buffer.from(text))).kind, 'conflict', `${title}: the name is taken`);
    assert.equal(fs.existsSync(path.join(root, other)), !removed, `${title}: ${removed ? 'removed' : 'left'}`);
    assert.equal(fs.readFileSync(path.join(root, name), 'utf8'), text, `${title}: the file keeps its bytes`);
    // The one change a conflict may make (engine/ports/records.js, conflict): the read that answered 'unsafe' now reads the record.
    const after = await port.read(name);
    if (removed) assert.equal(Buffer.from(after.bytes).toString('utf8'), text, `${title}: readable once its staged name is gone`);
    else assert.equal(after.unreadable, 'unsafe', `${title}: still two names, nothing changed`);
  }
  const root = folder('third');
  put(root, name, text);
  for (const other of [`${name}.4242.1700000000000.k3j2h1.tmp`, `${name}.backup`]) fs.linkSync(path.join(root, name), path.join(root, other));
  const { port } = createNodeRecords({ root, clock: createNodeClock() });
  assert.equal((await port.createExclusive(name, Buffer.from(text))).kind, 'conflict');
  assert.equal(fs.readdirSync(root).length, 3, 'a third name leaves every name');
});

test('MIXED today\'s quarantine and the adapter\'s exclude each other through the state\'s lock, held by another process', async () => {
  for (const [holder, taker] of [['legacy', 'adapter'], ['adapter', 'legacy']]) {
    const root = folder(`held-${holder}`);
    unreadable()(root);
    const c = harness.child(['hold', holder, 'record', root, STATE_FILE, '-1']);
    await c.waitFor(/^held /m);
    const before = treeOf(root);
    assert.equal((await harness.runOne(taker, root, 'quarantine', { id: ID })).outcome, 'busy', `${holder} holds, ${taker} takes`);
    assert.deepEqual(treeOf(root), before, 'nothing changed');
    await c.kill();
    assert.equal(pinDeadLeases(root, c.proc.pid).files.length, 1, 'the killed holder owned the record lease');
    assert.equal((await harness.runOne(taker, root, 'quarantine', { id: ID })).outcome, 'done', 'once the holder is gone');
  }
});

test('MIXED a quarantine made in one process is read back after a restart by the other side', async () => {
  for (const [writer, reader] of [['legacy', 'adapter'], ['adapter', 'legacy']]) {
    const root = folder(`restart-${writer}`);
    unreadable()(root);
    const c = harness.child(['write', writer, 'quarantine', root, '0', JSON.stringify({ id: ID })]);
    await c.finish(/^done done$/m);
    if (reader === 'legacy') {
      const found = discoverConfigurationCreateState(root);
      assert.equal(found.sidecar.status, 'absent');
      assert.deepEqual(found.quarantines.map((q) => [q.quarantineId, q.status, q.state]), [[ID, 'valid', 'deferred']]);
    } else {
      const { port } = createNodeRecords({ root, clock: createNodeClock() });
      assert.equal(await port.read(STATE_FILE), null);
      assert.deepEqual(Buffer.from((await port.read(archiveName(ID))).bytes), ORIGINAL);
      assert.equal(Buffer.from((await port.read(quarantineName(ID))).bytes).toString('utf8'), markerText(ID, 'deferred'));
    }
    assert.equal((await harness.runOne(reader, root, 'quarantine-continue', { id: ID })).outcome, 'done', `${reader} continues ${writer}'s: nothing to do`);
    assert.deepEqual(treeOf(root), FINISHED);
  }
});

// Last in this file: noting a token changes what this process masks from then on.
test('BYTES the archive keeps the original\'s bytes verbatim, a token this process obtained included; an exclusive create of another record that masking would change is refused', async () => {
  const { noteToken } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
  const token = `eyJ${'q'.repeat(40)}.eyJ${'r'.repeat(40)}.${'s'.repeat(43)}`;
  noteToken(token);
  const holding = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(token, 'utf8'), Buffer.from([0x80])]);
  const seen = await parity(unreadable(holding), 'quarantine', 'done');
  for (const side of ['legacy', 'adapter']) assert.deepEqual(fs.readFileSync(path.join(seen[side].root, archiveName(ID))), holding, `${side}: verbatim`);
  const root = folder('masked');
  const { port } = createNodeRecords({ root, clock: createNodeClock() });
  await assert.rejects(port.createExclusive('other.bin', new Uint8Array(holding)), /masking changes the bytes/);
  assert.equal(fs.existsSync(path.join(root, 'other.bin')), false, 'nothing is written');
});
