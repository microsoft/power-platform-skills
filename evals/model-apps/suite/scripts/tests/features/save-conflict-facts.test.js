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
  assert.deepEqual(lostChanges('app', { base: BASE, local: renamed, server, wanted: renamed })[0], { side: 'server', what: 'the app: description', was: '"One."', theirs: '"Theirs."', wanted: '"One."', facts: ['["own","app","description","One."]', '["own","app","description","Theirs."]'] });
  // The unsaved edit is held to as well: the spec no longer makes it. When the server has it already, nothing is lost.
  assert.deepEqual(lost('app', BASE, renamed, server, server), ['local: the group "g1": title']);
  assert.deepEqual(lost('app', BASE, renamed, renamed, renamed), []);
});

test('the place of an entry is a value of its own: another group, back again, its neighbours, and being there at all', () => {
  const moved = app([group('g1', entry('b')), group('g2', entry('c'), entry('a'))]);
  assert.deepEqual(lost('app', BASE, BASE, moved, moved), []);
  assert.deepEqual(lost('app', BASE, BASE, moved, BASE), ['server: the navigation entry "a"', 'server: the order in the group "g2"', 'server: the order in the group "g1"']);
  // Moved there and back: nothing was changed there, so this save may move it.
  assert.deepEqual(lost('app', BASE, moved, BASE, moved), []);
  const turned = app([group('g1', entry('b'), entry('a')), group('g2', entry('c'))]);
  assert.deepEqual(lost('app', BASE, BASE, turned, BASE), ['server: the order in the group "g1"']);
  const added = app([group('g1', entry('a'), entry('new'), entry('b')), group('g2', entry('c'))]);
  const appended = app([group('g1', entry('a'), entry('b'), entry('new')), group('g2', entry('c'))]);
  assert.deepEqual(lost('app', BASE, BASE, added, appended), ['server: the order in the group "g1"'], 'there, and in another place');
  const removed = app([group('g1', entry('a')), group('g2', entry('c'))]);
  assert.deepEqual(lost('app', BASE, BASE, removed, BASE), ['server: the navigation entry "b"', 'server: the order in the group "g1"']);
  assert.match(JSON.stringify(lostChanges('app', { base: BASE, local: BASE, server: removed, wanted: BASE })[0]), /"was":"in the group \\"g1\\"","theirs":"not there","wanted":"in the group/);
});

test('a column put in between two others is a change, and so is its width', () => {
  const [base, between] = [view('name', 'created'), view('name', 'phone', 'created')];
  assert.deepEqual(lost('view', base, base, between, view('name', 'created', 'phone')), ['server: the order in the view']);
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
      const what = draw(5);
      if (what === 0) next.description = `d${draw(3)}`;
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
  const copy = { description: 'Two.', columns: [{ name: 'a' }, { name: 'c' }, { name: 'd' }], note: 1 };
  const changes = [{ pointer: '/description', type: 'modified', oldValue: 'One.', newValue: 'Two.' }, { pointer: '/note', type: 'added', newValue: 1 }, { pointer: '/columns/1', type: 'removed', oldValue: { name: 'b' } }, { pointer: '/columns/2', type: 'added', newValue: { name: 'd' } }];
  assert.deepEqual(baseOf(copy, changes), { description: 'One.', columns: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] });
  assert.equal(copy.description, 'Two.');
  for (const wrong of [{ pointer: '', type: 'added', newValue: copy }, { pointer: '/description', type: 'modified', oldValue: 'x', newValue: 'y' }, { pointer: '/gone/0', type: 'added', newValue: 1 }]) assert.throws(() => baseOf(copy, [wrong]), /does not fit/);
});

// The records, over a store in memory: one artifact whose copy on the server is `now`, and its version.
function records({ texts = [], keep = (text) => text, approved } = {}) {
  const files = new Map(texts.map((text, i) => [`first-${i}`, text]));
  const at = { files, version: 1, moved: 0, approved: new Set(approved || []) };
  const store = {
    list: () => [...files].map(([name, text]) => ({ name, type: 'app', id: 'a1', text })),
    add: (type, id, text) => { const name = `added-${files.size}`; files.set(name, keep(text)); return name; },
    remove: (name) => files.delete(name), fileOf: (name) => name, header: () => ({ version: at.version }), moveAway: () => { at.moved += 1; return true; },
  };
  const sdk = { getArtifact: async () => ({ description: 'Ours.' }), fetchArtifact: async () => ({}), diffArtifact: async () => ({ changes: [{ pointer: '/description', type: 'modified', oldValue: 'Theirs.', newValue: 'Ours.' }] }) };
  at.guard = () => createSaveConflicts(store, { environment: 'https://contoso.crm.dynamics.com', approved: at.approved, sha256Hex: (text) => createHash('sha256').update(text).digest('hex'), clearFolder: 'clear it' }).guard(sdk, 'app', 'a1', { key: 'app:desk', label: 'The app', about: {} });
  return at;
}
const waiting = JSON.stringify({ version: 1, environment: 'https://contoso.crm.dynamics.com', type: 'app', id: 'a1', base: { description: 'One.' }, local: { description: 'Ours.' } });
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

test('a save settles the records it was checked against, and no other', async () => {
  const at = records({ texts: [waiting] });
  at.approved.add(await keyOf(at));
  const guard = at.guard();
  await guard.check();
  at.files.set('meanwhile', waiting);
  guard.settled();
  assert.deepEqual([...at.files.keys()], ['meanwhile']);
});

test('the copy is given up only for a record that reads back as it was written', async () => {
  for (const [keep, moved, said] of [[(text) => text, 1, /^Run the same command again: it reads/], [(text) => text.replace('Ours.', 'Our'), 0, /did not read back as it was written/]]) {
    const at = records({ keep });
    const stop = await at.guard().refused(new Error('412'));
    assert.deepEqual([at.moved, stop.code], [moved, 'version-conflict']);
    assert.match(stop.message, said);
  }
});
