'use strict'; // @test area=features layer=unit kind=behaviour

// What a save would lose of somebody else's change, or of an edit that could not be saved (engine/features/app/save-conflict-facts.js),
// and the records a save is held to (save-conflict.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { lostChanges, baseOf } = require('../../../../../../plugins/model-apps/engine/features/app/save-conflict-facts.js');
const { createSaveConflicts } = require('../../../../../../plugins/model-apps/engine/features/app/save-conflict.js');

const entry = (entity, title = entity, id = `sub_${entity}`) => ({ id, title, type: 'Entity', entity, bag: { a: [['Id', id], ['Entity', entity]], c: [] } });
const group = (id, ...subAreas) => ({ id, title: id, subAreas });
const app = (groups, more = {}) => ({ id: 'app', name: 'Desk', description: 'One.', siteMap: { areas: [{ id: 'area_0', title: 'Area', groups }] }, ...more });
const view = (...columns) => ({ id: 'v', name: 'Active', description: '', columns: columns.map((name, order) => ({ name, width: 100, order })) });
const lost = (type, base, local, server, wanted) => lostChanges(type, { base, local, server, wanted }).map((one) => `${one.side}: ${one.what}`);

const BASE = app([group('g1', entry('a'), entry('b')), group('g2', entry('c'))]);

test('a change made there is lost when this save puts the old value back, and kept when it does not touch it', () => {
  const server = { ...BASE, description: 'Theirs.' };
  const renamed = structuredClone(BASE);
  renamed.siteMap.areas[0].groups[0].title = 'Ours';
  const both = { ...structuredClone(renamed), description: 'Theirs.' };
  assert.deepEqual(lost('app', BASE, renamed, server, both), []);
  assert.deepEqual(lost('app', BASE, renamed, server, renamed), ['server: the app: description']);
  assert.deepEqual(lostChanges('app', { base: BASE, local: renamed, server, wanted: renamed })[0], { side: 'server', what: 'the app: description', was: '"One."', theirs: '"Theirs."', wanted: '"One."', full: ['own', 'app', 'description', 'One.', 'Theirs.', 'One.'] });
  // The unsaved edit is held to as well: the spec no longer makes it. When the server has it already, nothing is lost.
  assert.deepEqual(lost('app', BASE, renamed, server, server), ['local: the group "g1": title']);
  assert.deepEqual(lost('app', BASE, renamed, renamed, renamed), []);
});

test('what somebody cleared or took out stays so: another value, or another place, is no better than the old one', () => {
  const was = { ...BASE, aiDescription: 'Before.' };
  const ours = { ...BASE, aiDescription: 'Spec.' };
  for (const cleared of [BASE, { ...BASE, aiDescription: '' }]) {
    assert.deepEqual(lostChanges('app', { base: was, local: ours, server: cleared, wanted: ours }).map(({ what, was: before, theirs, wanted }) => [what, before, theirs, wanted]), [['the app: routing description', '"Before."', 'nothing', '"Spec."']]);
    assert.deepEqual(lost('app', was, was, cleared, cleared), []);
  }
    // The same of a member of an entry, and of an entry itself.
  const plain = app([group('g1', { ...entry('a'), icon: 'old' }, entry('b')), group('g2', entry('c'))]);
  const other = app([group('g1', { ...entry('a'), icon: 'new' }, entry('b')), group('g2', entry('c'))]);
  assert.deepEqual(lost('app', plain, plain, BASE, other), ['server: the navigation entry "a": its icon']);
  const gone = app([group('g1', entry('a')), group('g2', entry('c'))]);
  const elsewhere = app([group('g1', entry('a')), group('g2', entry('c'), entry('b', 'b', 'drawn'))]);
  assert.deepEqual(lost('app', BASE, BASE, gone, elsewhere), ['server: the navigation entry "b"']);
  // The id a run draws for the entry it puts back is not the same the next time, and no part of what is approved.
  const again = app([group('g1', entry('a')), group('g2', entry('c'), entry('b', 'b', 'drawn-again'))]);
  assert.deepEqual(...[elsewhere, again].map((wanted) => lostChanges('app', { base: BASE, local: BASE, server: gone, wanted })));
});

test('the place of an entry is a value of its own: another group, back again, its neighbours, and being there at all', () => {
  const moved = app([group('g1', entry('b')), group('g2', entry('c'), entry('a'))]);
  assert.deepEqual(lost('app', BASE, BASE, moved, moved), []);
  assert.deepEqual(lost('app', BASE, BASE, moved, BASE), ['server: the navigation entry "a"']);
  // Moved and renamed there: two changes, and both are printed.
  const renamed = app([group('g1', entry('b')), group('g2', entry('c'), entry('a', 'Theirs'))]);
  assert.deepEqual(lost('app', BASE, BASE, renamed, BASE).slice(0, 2), ['server: the navigation entry "a": title', 'server: the navigation entry "a"']);
  // Moved there and back: nothing was changed there, so this save may move it.
  assert.deepEqual(lost('app', BASE, moved, BASE, moved), []);
  const turned = app([group('g1', entry('b'), entry('a')), group('g2', entry('c'))]);
  assert.deepEqual(lost('app', BASE, BASE, turned, BASE), ['server: the order in the group "g1"']);
  const added = app([group('g1', entry('a'), entry('new'), entry('b')), group('g2', entry('c'))]);
  const appended = app([group('g1', entry('a'), entry('b'), entry('new')), group('g2', entry('c'))]);
  assert.deepEqual(lost('app', BASE, BASE, added, appended), ['server: the order in the group "g1"'], 'there, and in another place');
  const removed = app([group('g1', entry('a')), group('g2', entry('c'))]);
  assert.deepEqual(lost('app', BASE, BASE, removed, BASE), ['server: the navigation entry "b"']);
  assert.match(JSON.stringify(lostChanges('app', { base: BASE, local: BASE, server: removed, wanted: BASE })[0]), /"was":"in the group \\"g1\\"","theirs":"not there","wanted":"in the group/);
});

test('a column put in between two others is a change, and so is its width', () => {
  const [base, between] = [view('name', 'created'), view('name', 'phone', 'created')];
  assert.deepEqual(lost('view', base, base, between, view('name', 'created', 'phone')), ['server: the order in the view']);
  // The order is of what both have: a column that came or went is said as that, and turned nothing round.
  assert.deepEqual(lost('view', view('name', 'phone'), view('name', 'phone'), view('name'), view('name', 'phone')), ['server: the column phone']);
  assert.deepEqual(lost('view', view('name', 'note', 'phone'), view('name', 'note', 'phone'), view('note', 'name'), view('name', 'note', 'phone')), ['server: the column phone', 'server: the order in the view']);
  assert.deepEqual(lost('view', base, base, between, between), []);
  const wide = structuredClone(base);
  wide.columns[0].width = 300;
  assert.deepEqual(lost('view', base, base, wide, base), ['server: the column name: width']);
  // The same edit by another build, and one that only renumbered: no change is lost.
  assert.deepEqual(lost('view', base, between, between, between), []);
});

test('entries that cannot be told apart are compared with everything around them', () => {
  const two = app([group('g1', entry('a', 'a', 'x'), entry('a', 'a again', 'y')), group('g2', entry('c'))]);
  const other = structuredClone(two);
  other.siteMap.areas[0].groups[0].subAreas[1].title = 'Theirs';
  const ours = structuredClone(two);
  ours.siteMap.areas[0].groups[0].title = 'Ours';
  assert.deepEqual(lost('app', two, ours, other, ours), ['server: what is in the group "Ours"']);
  // Deleted and made again: the same target, another entry. Keeping the rest of the group as it is there is not enough to call it the same.
  const again = app([group('g1', entry('a', 'a', 'made-again'), entry('b')), group('g2', entry('c'))]);
  assert.deepEqual(lost('app', BASE, BASE, again, app([group('g1', entry('a', 'a', 'made-again'), entry('b'), entry('d')), group('g2', entry('c'))])), ['server: what is in the group "g1"']);
  const nameless = app([group('g1', { id: 'z', title: 'z' }), group('g2', entry('c'))]);
  assert.deepEqual(lost('app', nameless, nameless, app([group('g1', { id: 'z', title: 'Theirs' }), group('g2', entry('c'))]), nameless), ['server: what is in the group "g1"']);
});

test('the id a run draws for a new entry is not compared', () => {
  const ours = app([group('g1', entry('a'), entry('b'), entry('new', 'new', 'drawn-1')), group('g2', entry('c'))]);
  const later = app([group('g1', entry('a'), entry('b'), entry('new', 'new', 'drawn-2')), group('g2', entry('c'))]);
  assert.deepEqual(lost('app', BASE, ours, BASE, later), []);
});

test('whatever two sides did: a save that is let through has every change of both, and one that is stopped lacks something', () => {
  let seed = 7;
  const draw = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const change = (state) => {
    const next = structuredClone(state);
    const groups = next.siteMap.areas[0].groups;
    const from = groups[draw(groups.length)];
    for (let n = draw(3); n >= 0; n--) {
      const what = draw(7);
      if (what === 0) next.description = `d${draw(3)}`;
      else if (what === 5) delete next.description;
      else if (what === 6 && from.subAreas.length) from.subAreas.splice(draw(from.subAreas.length), 1);
      else if (what === 1 && from.subAreas.length) from.subAreas[draw(from.subAreas.length)].title = `t${draw(3)}`;
      else if (what === 2 && from.subAreas.length) groups[draw(groups.length)].subAreas.push(from.subAreas.splice(draw(from.subAreas.length), 1)[0]);
      else if (what === 3) { const name = `n${draw(3)}`; if (!JSON.stringify(next).includes(`"${name}"`)) from.subAreas.splice(draw(from.subAreas.length + 1), 0, entry(name)); } else from.subAreas.reverse();
    }
    return next;
  };
  // Read apart from the code under test: where each entry is, what is left of it, and what it is called.
  const places = (state) => new Map(state.siteMap.areas[0].groups.flatMap((one) => one.subAreas.map((sub, i) => [sub.entity, { in: one.id, title: sub.title, left: one.subAreas.slice(0, i).map((s) => s.entity) }])));
  const keeps = (base, side, wanted) => {
    const [was, is, will] = [base, side, wanted].map(places);
    if (side.description !== base.description && wanted.description !== side.description) return false;
    for (const key of was.keys()) if (!is.has(key) && will.has(key)) return false;
    for (const key of new Set([...was.keys(), ...is.keys()])) {
      const [a, b, c] = [was.get(key), is.get(key), will.get(key)];
      if (!!a !== !!b && !!b !== !!c) return false;
      if (b && c && (!a || a.in !== b.in) && c.in !== b.in) return false;
      if (b && c && (!a || a.title !== b.title) && c.title !== b.title) return false;
      for (const other of b && c && c.in === b.in ? b.left : []) if (!(a && a.in === b.in && a.left.includes(other)) && will.get(other) && will.get(other).in === c.in && !c.left.includes(other)) return false;
    }
    return true;
  };
  let [passed, stopped] = [0, 0];
  for (let i = 0; i < 4000; i++) {
    const [local, server] = [change(BASE), change(BASE)];
    const wanted = [server, local, change(server), change(local)][draw(4)];
    if (lostChanges('app', { base: BASE, local, server, wanted }).length) { stopped++; continue; }
    passed++;
    assert.ok(keeps(BASE, server, wanted) && keeps(BASE, local, wanted), JSON.stringify({ local, server, wanted }));
  }
  assert.ok(passed > 300 && stopped > 1000, `${passed} passed, ${stopped} stopped`);
});

test('the base is the copy with the SDK\'s list of differences taken back, and a list that does not fit is refused', () => {
  const copy = { description: 'Two.', columns: ['a', 'b'], joins: ['x', 'y', 'z'], note: 1 };
  const changes = [{ pointer: '/description', type: 'modified', oldValue: 'One.', newValue: 'Two.' }, { pointer: '/note', type: 'added', newValue: 1 },
    ...['c', 'd', 'e'].map((name, i) => ({ pointer: `/columns/${i + 2}`, type: 'removed', oldValue: name })), ...['y', 'z'].map((name, i) => ({ pointer: `/joins/${i + 1}`, type: 'added', newValue: name }))];
  assert.deepEqual(baseOf(copy, changes), { description: 'One.', columns: ['a', 'b', 'c', 'd', 'e'], joins: ['x'] });
  assert.equal(copy.description, 'Two.');
  for (const wrong of [{ pointer: '', type: 'added', newValue: copy }, { pointer: '/description', type: 'modified', oldValue: 'x', newValue: 'y' }, { pointer: '/gone/0', type: 'added', newValue: 1 }, { pointer: '/columns/3', type: 'removed', oldValue: 'd' }]) assert.throws(() => baseOf(copy, [wrong]), /does not fit/);
});

// The records, over a store in memory: one artifact whose copy on the server is `now`, and its version.
function records({ texts = [], keep = (text) => text, approved, ours = { description: 'Ours.' }, theirs = { description: 'Theirs.' }, flags, other = null, aside = [], warn } = {}) {
  const files = new Map(texts.map((text, i) => [`first-${i}`, text]));
  const at = { files, version: 1, moved: 0, approved: new Set(approved || []), ours, warned: [] };
  const store = {
    list: () => [...files].map(([name, text]) => ({ name, type: 'app', id: 'a1', text })),
    add: (type, id, text) => { const name = `added-${files.size}`; files.set(name, keep(text)); return name; },
    remove: (name) => files.delete(name), fileOf: (name) => name, header: () => ({ version: at.version }), moveAway: () => { at.moved += 1; return other; }, displaced: (type, id) => aside.filter((one) => id === undefined || one.toLowerCase() === id.toLowerCase()).map((one) => ({ name: `${one}.copy`, id: one, text: '{}' })),
  };
  const sdk = { getArtifact: async () => at.ours, fetchArtifact: async () => ({}), diffArtifact: async () => ({ changes: Object.keys(at.ours).filter((key) => JSON.stringify(theirs[key]) !== JSON.stringify(at.ours[key])).map((key) => ({ pointer: `/${key}`, type: 'modified', oldValue: theirs[key], newValue: at.ours[key] })) }) };
  at.conflicts = () => createSaveConflicts(store, { environment: 'https://contoso.crm.dynamics.com', approved: at.approved, sha256Hex: (text) => createHash('sha256').update(text).digest('hex'), flags, warn: warn === undefined ? (text) => at.warned.push([text, files.size]) : warn });
  at.guard = () => at.conflicts().guard(sdk, 'app', 'a1', { key: 'app:desk', label: () => 'The app', about: {} });
  at.take = () => at.conflicts().takeCopy(sdk, 'app', 'a1', {});
  return at;
}
const waiting = JSON.stringify({ version: 1, environment: 'https://contoso.crm.dynamics.com', type: 'app', id: 'a1', base: { description: 'One.' }, local: { description: 'Ours.' } });
const { setupSaveConflicts } = require('../../../../../../plugins/model-apps/engine/build/writer/run-save-conflicts.js');
const keyOf = async (at) => { try { await at.guard().check(); return null; } catch (stop) { return /"overwrite:([^"]+)"/.exec(stop.message)[1]; } };

test('an approval is good for one version of the artifact, whatever that version says', async () => {
  const at = records({ texts: [waiting] });
  const key = await keyOf(at);
  at.approved.add(key);
  assert.equal(await keyOf(at), null);
  at.version = 2;
  assert.notEqual(await keyOf(at), null);
  assert.notEqual(await keyOf(at), key);
});

test('an approval is good for the whole of what is saved: a text that differs at its end, and another order, need their own', async () => {
  const long = 'x'.repeat(200);
  const at = records({ texts: [waiting], ours: { description: `${long}1` } });
  at.approved.add(await keyOf(at));
  at.ours = { description: `${long}2` };
  assert.notEqual(await keyOf(at), null);

  const nav = (...names) => app([group('g1', ...names.map((name) => entry(name)))]).siteMap;
  const turned = records({ texts: [JSON.stringify({ ...JSON.parse(waiting), base: { siteMap: nav('a', 'b', 'c') }, local: { siteMap: nav('a', 'b', 'c') } })], theirs: { siteMap: nav('c', 'b', 'a') }, ours: { siteMap: nav('a', 'b', 'c') } });
  turned.approved.add(await keyOf(turned));
  assert.equal(await keyOf(turned), null);
  turned.ours = { siteMap: nav('b', 'a', 'c') };
  assert.notEqual(await keyOf(turned), null);
});

test('a stop prints every change, whole, and every approval the next run needs', async () => {
  const names = Array.from({ length: 12 }, (_, i) => `n${i}`);
  const nav = (title) => app([group('g1', ...names.map((name) => entry(name, `${name} ${title}`)))]).siteMap;
  const record = JSON.stringify({ ...JSON.parse(waiting), base: { siteMap: nav('one') }, local: { siteMap: nav('one') } });
  const at = records({ texts: [record], theirs: { siteMap: nav('theirs') }, ours: { siteMap: nav('one'), description: 'y'.repeat(300) }, flags: '--allow-destructive ' });
  await assert.rejects(at.guard().check(), (stop) => {
    for (const name of names) assert.ok(stop.message.includes(`changed there from "${name} one" to "${name} theirs"`), name);
    assert.match(stop.message, /run it with --allow-destructive --authorize "overwrite:app:desk@/);
    return true;
  });
  const turned = records({ texts: [record], theirs: { siteMap: { areas: [{ ...nav('one').areas[0], groups: [group('g1', ...names.map((name) => entry(name, `${name} one`)).reverse())] }] } }, ours: { siteMap: nav('one') } });
  await assert.rejects(turned.guard().check(), /the order in the group "g1": changed there from the navigation entry "n0 one", .*"n11 one" to the navigation entry "n11 one", .*"n0 one", this build would save the navigation entry "n0 one"/);
});

test('a copy of another build that could not go back is named in the stop', async () => {
  await assert.rejects(records({ other: { kept: 'app.a1.other.copy' } }).take(), (stop) => stop.code === 'version-conflict' && /^Run the same command again: .* The copy it had is kept in app\.a1\.other\.copy\.$/.test(stop.message));
});

test('a save that changes nothing there goes on, whatever it lacks of the unsaved edit, and says what was dropped', async () => {
  const at = records({ texts: [waiting], theirs: { description: 'Theirs.', note: '' }, ours: { description: 'Theirs.' } });
  const guard = at.guard();
  await guard.check();
  assert.deepEqual(at.warned, [], 'said once it is saved');
  guard.settled();
  assert.equal(at.warned.length, 1);
  assert.equal(at.warned[0][1], 1, 'said while the record is still there');
  assert.deepEqual([...at.files.keys()], []);
  assert.match(at.warned[0][0], /^The app: .*dropped:\n {2}- the app: description: "Ours\."$/);
  // The same with one change of its own: that save stops.
  const more = records({ texts: [waiting], theirs: { description: 'Theirs.', name: 'Desk' }, ours: { description: 'Theirs.', name: 'Counter' } });
  await assert.rejects(more.guard().check(), /"Ours\." in the edit that was not saved/);
});

test('what was dropped and cannot be said keeps its record', async () => {
  for (const warn of [null, () => { throw new Error('the output is closed'); }]) {
    const at = records({ texts: [waiting], theirs: { description: 'Theirs.' }, ours: { description: 'Theirs.' }, warn });
    const guard = at.guard();
    await guard.check();
    guard.settled();
    assert.equal(at.files.size, 1);
  }
});

test('a copy that stands aside stops the save of its own artifact only', async () => {
  const same = { description: 'Ours.' };
  await records({ aside: ['b2'], ours: same, theirs: same }).guard().check();
  await assert.rejects(records({ aside: ['b2', 'A1'], ours: same, theirs: same }).guard().check(), (stop) => stop.code === 'save-conflict-unreadable' && stop.message.startsWith('A1.copy holds'));
});

test('an edited copy of the app that the fetch kept is taken before this run edits it, once a folder of records is there', async () => {
  for (const there of [true, false]) {
    const taken = [];
    const run = { spec: { app: { uniqueName: 'desk' } }, opts: { apply: true, env: 'https://contoso.crm.dynamics.com' }, provision: { fetchArtifact: async () => ({}) }, ports: { saveConflicts: { any: () => there, open: () => ({ takeCopy: async (sdk, type, id) => { taken.push([type, id]); return true; } }) }, leases: { workspaceOf: () => 'folder' } } };
    setupSaveConflicts(run);
    await run.saveConflicts.takeWaitingApp('a1', 'Desk');
    assert.deepEqual(taken, there ? [['app', 'a1']] : []);
  }
});

test('a run looks for the folder of the records at every use until it is there: another build of the workspace may have made it meanwhile', async () => {
  let looks = 0;
  let there = false;
  const run = { spec: { app: { uniqueName: 'desk' } }, opts: { apply: true, env: 'https://contoso.crm.dynamics.com' }, provision: {}, ports: { saveConflicts: { any: () => { looks += 1; return there; }, open: () => ({ takeCopy: async () => true, refuseDisplaced: () => {}, waits: () => true, waiting: () => [{ id: 'v1', about: { table: 'cnf_loan' } }] }) }, leases: { workspaceOf: () => 'folder' } } };
  setupSaveConflicts(run);
  assert.equal(looks, 0);
  await run.saveConflicts.takeWaitingApp('a1', 'Desk');
  run.saveConflicts.refuseDeclared('v1', 'Active');
  assert.deepEqual([run.saveConflicts.waitingViews('cnf_loan'), looks], [[], 3]);
  // Another app's build meets a conflict of a view both use, and takes the server's copy: this run must not save over it.
  there = true;
  assert.throws(() => run.saveConflicts.refuseDeclared('v1', 'Active'), { code: 'save-conflict' });
  assert.deepEqual([run.saveConflicts.waitingViews('cnf_loan'), looks], [['v1'], 4], 'and once it is there, that is known');
  // One this run has made itself is there without a look.
  const own = { ...run, ports: { ...run.ports, saveConflicts: { ...run.ports.saveConflicts, any: () => { throw new Error('no look'); } } } };
  setupSaveConflicts(own);
  assert.equal(await own.saveConflicts.takeView({ code: 'LOCAL_EDITS_WOULD_BE_LOST', type: 'view', id: 'v1' }, 'cnf_loan'), true);
  assert.deepEqual(own.saveConflicts.waitingViews('cnf_loan'), ['v1']);
});

test('an unfinished app being finished keeps its own way with a refused save, and is held to a waiting conflict all the same', async () => {
  const checked = [];
  const run = { spec: { app: { uniqueName: 'desk' } }, opts: { apply: true, env: 'https://contoso.crm.dynamics.com' }, provision: {}, ports: { saveConflicts: { any: () => true, open: () => ({ guard: (sdk, type, id) => ({ check: async () => { checked.push(id); } }) }) }, leases: { workspaceOf: () => 'folder' } } };
  setupSaveConflicts(run);
  const [finishing, ordinary] = [run.saveConflicts.app('a1', 'Desk', true), run.saveConflicts.app('a1', 'Desk')];
  assert.deepEqual([finishing, ordinary].map((one) => one.isRefused({ code: 'VERSION_CONFLICT' })), [false, true]);
  await finishing.check();
  assert.deepEqual(checked, ['a1']);
});

test('a save stops when the folder of the records cannot be looked at, and goes on when it is not there', async () => {
  for (const [any, stops] of [[() => false, false], [() => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); }, true]]) {
    const run = { spec: { app: { uniqueName: 'desk' } }, opts: { apply: true, env: 'https://contoso.crm.dynamics.com' }, provision: {}, ports: { saveConflicts: { any, open: () => { throw new Error('not opened'); } }, leases: { workspaceOf: () => 'folder' } } };
    setupSaveConflicts(run);
    const save = async () => { await run.saveConflicts.app('a1', 'Desk').check(); run.saveConflicts.refuseDeclared('v1', 'Active'); return run.saveConflicts.waitingViews('cnf_loan'); };
    if (stops) await assert.rejects(save(), { code: 'save-conflict-unreadable' }); else assert.deepEqual(await save(), []);
    if (stops) for (const one of [() => run.saveConflicts.waitingViews('cnf_loan'), () => run.saveConflicts.refuseDeclared('v1', 'Active')]) assert.throws(one, { code: 'save-conflict-unreadable' });
    if (stops) await assert.rejects(run.saveConflicts.app('a1', 'Desk').check(), { code: 'save-conflict-unreadable' });
  }
});

test('a save settles the records it was checked against, and no other', async () => {
  const at = records({ texts: [waiting] });
  at.approved.add(await keyOf(at));
  const guard = at.guard();
  await guard.check();
  at.files.set('meanwhile', waiting);
  guard.settled();
  assert.deepEqual([...at.files.keys()], ['meanwhile']);
});

test('a refused save is written down and its copy stays; the next run gives the copy up only for a record that reads back as it was written', async () => {
  const at = records();
  const stop = await at.guard().refused(new Error('412'));
  assert.deepEqual([at.files.size, at.moved, stop.code], [1, 0, 'version-conflict']);
  assert.match(stop.message, /^Run the same command again: it reads/);
  assert.equal(await at.take(), true);
  assert.deepEqual([at.files.size, at.moved], [1, 1], 'and is not written down twice');
  const torn = records({ keep: (text) => text.replace('Ours.', 'Our') });
  await assert.rejects(torn.take(), /did not read back as it was written/);
  assert.equal(torn.moved, 0);
  // Nothing is lost where it cannot be written down: the copy stays.
  assert.match((await torn.guard().refused(new Error('412'))).message, /^Run the same command again: it reads/);
  assert.equal(torn.moved, 0);
});

test('an entry that came, went or moved is said as that', async () => {
  const nav = (...groups) => app(groups).siteMap;
  const base = nav(group('g1', entry('a')), group('g2', entry('b')));
  const record = JSON.stringify({ ...JSON.parse(waiting), base: { siteMap: base }, local: { siteMap: base } });
  for (const [theirs, line] of [
    [nav(group('g1', entry('a'), entry('new')), group('g2', entry('b'))), 'the navigation entry "new": added there, in the group "g1", this build would leave it out'],
    [nav(group('g1'), group('g2', entry('b'))), 'the navigation entry "a": taken out there (it was in the group "g1"), this build would save it again, in the group "g1"'],
    [nav(group('g1'), group('g2', entry('b'), entry('a'))), 'the navigation entry "a": moved there from the group "g1" to the group "g2", this build would save it in the group "g1"'],
  ]) await assert.rejects(records({ texts: [record], theirs: { siteMap: theirs }, ours: { siteMap: base } }).guard().check(), (stop) => { assert.ok(stop.message.includes(`\n  - ${line}`), stop.message); return !/not there/.test(stop.message); });
});
