'use strict'; // @test area=build layer=entry kind=behaviour
// Sample rows with a key, a unique name or an alternate key, are added once although two inserts were sent: each carries an id worked out from its key (engine/features/tables/keyed-sample-rows.js), so the
// service refuses the second insert whole, and the run that lost then sends only what is not there. Each case is a whole build over the REAL vendored SDK and the plugin's own HTTP client, on the stateful fake
// Dataverse, which refuses a create under an id that is there with 412 0x80040237 and rolls the insert back. What it cannot do - keys, rows an account may not read, a language that tells accents apart - the
// tests answer in its place, in the words the service was measured to use.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { table, lookup, spec, json, refusal, RESET, pathOf, isInsert, maker, through } = require('../helpers/sample-maker.js');
const { keyedIdOf } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'keyed-sample-rows.js'));

const { dashboardNameKey } = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'app-spec.js'));

const LIMIT = { timeout: 240000 };
const named = (...names) => names.map((name) => ({ contoso_name: name, contoso_note: `note ${name}` }));
const under = (parent, name) => ({ contoso_name: name, $parent: { entity: 'contoso_log', match: { contoso_name: parent } } });
const rows = (org) => org.find('contoso_logs', () => true);
const names = (org) => rows(org).map((row) => row.contoso_name).sort();
const rowNamed = (org, name) => rows(org).find((row) => row.contoso_name === name);
// Which parent each child row is bound to, by the parent's name.
const links = (org) => Object.fromEntries(org.find('contoso_entrys', () => true).map((c) => [c.contoso_name, (rows(org).find((p) => p.contoso_logid === c._contoso_logref_value) || {}).contoso_name]));
const call = (org, method, at, body) => org.request({ method, url: `${org.origin}/api/data/v9.2/${at}`, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
const rename = async (org, from, to) => assert.equal((await call(org, 'PATCH', `contoso_logs(${rowNamed(org, from).contoso_logid})`, { contoso_name: to })).statusCode, 204);
const world = async (s, observer) => { const org = createLifecycleOrg(), build = maker(org, observer); if (s) assert.equal((await build(s)).ok, true); return { org, build }; };
const EMPTY = spec(null);
const isEntryInsert = (req) => req.method === 'POST' && pathOf(req) === '/contoso_entrys/Microsoft.Dynamics.CRM.CreateMultiple';
const byId = (req) => (req.method === 'GET' && /^\/contoso_logs\(([^)]+)\)\?\$select=contoso_logid$/.exec(pathOf(req)) || [])[1];
const byIds = (gets) => gets.filter((g) => /^\/contoso_logs\?\$select=contoso_logid,contoso_name&\$filter=contoso_logid eq /.test(g));
const byNames = (gets) => gets.filter((g) => /^\/contoso_logs\?\$select=.*\$filter=contoso_name eq /.test(g));
const SQL = (number) => json(400, { error: { code: '0x80073002', message: ` Sql error: The operation attempted to insert a duplicate value for an attribute with a unique constraint. CRM ErrorCode: -2147012606 Sql ErrorCode: -2146232060 Sql Number: ${number}` } });
const UNSURE = 'WARNING: could not read whether a build had added sample rows to contoso_log before they had a contoso_name (HTTP 40';
const LATE = (n, of) => `WARNING: ${n} of the ${of} sample row(s) for contoso_log were added just before this build got to them, by another build or by an insert whose answer was lost`;
// Rows of the table an account may not read: a list leaves them out, and a read by id says so.
const hiding = (org, hidden) => async (req) => {
  const id = byId(req);
  if (id && hidden().some((row) => row.contoso_logid === id)) return refusal(403, '0x80048306');
  if (req.method !== 'GET' || !/^\/contoso_logs\?/.test(pathOf(req))) return null;
  const answer = await org.request(req), body = JSON.parse(answer.body), ids = hidden().map((row) => row.contoso_logid);
  return json(answer.statusCode, { ...body, value: body.value.filter((row) => !ids.includes(row.contoso_logid)) });
};

test('the id of a named row is one value for one key of one table of one organization: the text it is the hash of is a contract between versions', () => {
  const own = { organizationId: 'aaaaaaaa-0000-4000-8000-000000000001', metadataId: 'bbbbbbbb-0000-4000-8000-000000000002', table: 'contoso_log' };
  assert.deepEqual([keyedIdOf(own, 'contoso_name', 'Alpha'), keyedIdOf(own, 'contoso_name', 'ALPHA'), keyedIdOf(own, 'contoso_name', 'Alpha', 2)], ['087c8d8b-7c9d-8262-9e8a-47c6b2e4f927', '087c8d8b-7c9d-8262-9e8a-47c6b2e4f927', '749956b6-de17-8024-8920-c407d42fbcdf']);
});

for (const first of [true, false]) {
  test(`a lost insert that commits ${first ? 'before' : 'after'} the next run's own leaves one copy of each row, and the child rows bind to it`, LIMIT, async () => {
    for (const entry of ['the build', 'data.add', 'provision-entities']) {
      const { org, build } = await world(EMPTY);
      const s = spec(named('A', 'B'), { entries: [under('B', 'b1')] });
      let held = null;
      assert.equal((await build(s, (req) => { if (!isInsert(req)) return null; held = req; return RESET; })).code, 'SAMPLE_DATA_OUTCOME_UNKNOWN');
      let landed = null;
      const on = async (req) => {
        if (!isInsert(req) || landed) return null;
        if (first) { landed = await org.request(held); return null; }
        const own = await org.request(req);
        landed = await org.request(held);
        return own;
      };
      const r = entry === 'the build' ? await build(s, on) : await through(entry, org, s, on);
      assert.deepEqual([r.ok, landed && landed.statusCode, names(org), links(org), r.inserts.length], [true, first ? 200 : 412, ['A', 'B'], { b1: 'B' }, 1], `${entry}: ${r.message}`);
      if (first) assert.ok(r.said.includes(LATE(2, 2)), `${entry}: ${r.said}`);
      const again = await build(s);
      assert.deepEqual([again.ok, again.inserts.length, names(org)], [true, 0, ['A', 'B']], again.message);
    }
  });
}

test('two builds of two specs at once: each named row is there once, and the one that lost sends only what the other did not', LIMIT, async () => {
  const { org, build } = await world(EMPTY);
  const other = maker(org);
  let raced = null;
  const r = await build(spec(named('A', 'B', 'C'), { entries: [under('A', 'a1'), under('C', 'c1')] }), async (req) => { if (isInsert(req) && !raced) raced = await other(spec(named('B', 'A', 'D'), { app: 'Other' })); return null; });
  assert.equal(raced.ok, true, raced.message);
  assert.deepEqual([r.ok, names(org), links(org), r.inserts.map((sent) => sent.map((row) => row.contoso_name))], [true, ['A', 'B', 'C', 'D'], { a1: 'A', c1: 'C' }, [['A', 'B', 'C'], ['C']]], r.message);
  assert.ok(r.said.includes(LATE(2, 3)), r.said.join());
  assert.deepEqual(r.records.contoso_log, ['A', 'B', 'C'].map((name) => rowNamed(org, name).contoso_logid));
});

test('a row a maker renamed counts as there: it is left as it is, said, and child rows bind to it', LIMIT, async () => {
  const { org, build } = await world(spec(named('A', 'B')));
  await rename(org, 'A', 'Mine');
  const s = spec(named('A', 'B', 'C'), { entries: [under('A', 'a1')] });
  const r = await build(s);
  assert.deepEqual([r.ok, names(org), links(org), r.said.at(-1)], [true, ['B', 'C', 'Mine'], { a1: 'Mine' }, "WARNING: sample row(s) for contoso_log are there already with another contoso_name: 'A' is now 'Mine'"], r.message);
  assert.deepEqual([byIds(r.gets).length, r.gets.filter((g) => g.startsWith('/contoso_logs(')).length, r.inserts.length], [2, 0, 2]);
  // Its name taken off altogether, it is still that row.
  await call(org, 'PATCH', `contoso_logs(${rowNamed(org, 'Mine').contoso_logid})`, { contoso_name: null });
  assert.deepEqual([(await build(s)).ok, rows(org).length, links(org)], [true, 3, { a1: null }]);
});

test('a row renamed to the name of another row of the spec is that row: the first is added again, and no two rows of the spec share one record', LIMIT, async () => {
  const child = (name, parent) => ({ contoso_name: name, contoso_note: 'x', $parent: { entity: 'contoso_log', match: { contoso_name: parent } } });
  for (const [what, second, more] of [['one insert', named('A', 'B'), {}], ['B in a later part', [...named('A'), child('B', 'A')], {}]]) {
    const { org, build } = await world(spec(named('A')));
    const old = rowNamed(org, 'A').contoso_logid;
    await rename(org, 'A', 'B');
    const s = spec(second, { entries: [under('A', 'a1'), under('B', 'b1')], ...more });
    const r = await build(s);
    assert.deepEqual([r.ok, names(org), links(org), rowNamed(org, 'B').contoso_logid], [true, ['A', 'B'], { a1: 'A', b1: 'B' }, old], `${what}: ${r.message}`);
    // The second id is as fixed as the first: the same insert sent again is refused, not doubled.
    const again = maker(org);
    await call(org, 'DELETE', `contoso_logs(${rowNamed(org, 'A').contoso_logid})`);
    let raced = null;
    const other = await build(s, async (req) => { if (isInsert(req) && !raced) raced = await again(s); return null; });
    assert.deepEqual([other.ok, raced.ok, names(org)], [true, true, ['A', 'B']], `${what}: ${other.message}`);
    assert.equal((await build(s)).ok, true, what);
  }
});

test('in a language that tells accents apart, two such names are two rows, also when two builds add the second at once', LIMIT, async () => {
  const { org, build } = await world(spec(named('Cafe')));
  // The lookup by name answers rows with the very letters asked for there, and those of any accent elsewhere.
  const lookupBy = (at, same) => (req) => {
    if (req.method !== 'GET' || !/\$filter=contoso_name eq /.test(pathOf(req))) return null;
    const asked = [...pathOf(req).matchAll(/contoso_name eq '([^']*)'/g)].map(([, name]) => same(name));
    return json(200, { value: rows(at).filter((row) => asked.includes(same(row.contoso_name))).map(({ contoso_logid, contoso_name }) => ({ contoso_logid, contoso_name })) });
  };
  const strict = lookupBy(org, (name) => name.toLowerCase());
  const s = spec(named('Caf\u00e9'), { entries: [under('Caf\u00e9', 'e1')] });
  const other = maker(org);
  let raced = null;
  const r = await build(s, async (req) => { if (isInsert(req) && !raced) raced = await other(s, strict); return strict(req); });
  assert.deepEqual([r.ok, raced.ok, names(org), links(org)], [true, true, ['Cafe', 'Caf\u00e9'], { e1: 'Caf\u00e9' }], `${r.message} ${raced.message}`);
  // Where it does not, a row that came between the two reads is the row.
  const plain = await world(EMPTY);
  let landed = false;
  const loose = lookupBy(plain.org, dashboardNameKey);
  const late = await plain.build(s, async (req) => { if (isInsert(req) && !landed) { landed = true; await call(plain.org, 'POST', 'contoso_logs', { contoso_name: 'Cafe', contoso_logid: JSON.parse(req.body).Targets[0].contoso_logid }); } return loose(req); });
  assert.deepEqual([late.ok, names(plain.org), links(plain.org)], [true, ['Cafe'], { e1: 'Cafe' }], late.message);
});

test('a row this account may not read is not added a second time when the service says that it is there; any other refusal of that read says nothing', LIMIT, async () => {
  const s = spec(named('A', 'B', 'C'), { entries: [under('A', 'a1')] });
  const { org, build } = await world(spec(named('A', 'B')));
  const old = rowNamed(org, 'A').contoso_logid;
  const r = await build(s, hiding(org, () => rows(org).filter((row) => row.contoso_logid === old)));
  assert.deepEqual([r.ok, names(org), links(org), r.said.at(-1)], [true, ['A', 'B', 'C'], { a1: 'A' }, "WARNING: sample row(s) 'A' for contoso_log are there already, but this account may not read them"], r.message);
  // A 403 of the table, whatever the id: no proof, so the build ends on the refusal, after one insert.
  const none = await world(EMPTY);
  const stop = await none.build(spec(named('A')), (req) => (isInsert(req) ? SQL(2601) : byId(req) ? refusal(403, '0x80040220') : null));
  assert.deepEqual([stop.ok, stop.inserts.length, names(none.org), stop.warnings], [false, 1, [], []]);
  assert.match(stop.message, /HTTP 400/);
});

test('rows that refer to one another, the first part there and hidden: the later part is added or shown to be there before the build ends well', LIMIT, async () => {
  const s = spec([...named('A'), { contoso_name: 'B', contoso_note: 'x', $parent: { entity: 'contoso_log', match: { contoso_name: 'A' } } }]);
  for (const [what, before] of [['the other build added its first part only', spec(named('A'))], ['it added all', s]]) {
    const { org, build } = await world(before);
    const old = rows(org).map((row) => row.contoso_logid);
    const r = await build(s, hiding(org, () => rows(org).filter((row) => old.includes(row.contoso_logid))));
    assert.deepEqual([r.ok, names(org), rowNamed(org, 'B')._contoso_above_value], [true, ['A', 'B'], rowNamed(org, 'A').contoso_logid], `${what}: ${r.message}`);
  }
});

test('a key or an id that is taken is said in other words too, and a refusal that none of the rows explains stops the build as before', LIMIT, async () => {
  const s = spec(named('A', 'B'));
  // The first insert after a column was added names the id's own constraint.
  const one = await world(EMPTY);
  let at = 0;
  const lost = await one.build(s, async (req) => { if (!isInsert(req)) return null; at += 1; if (at > 1) return null; await one.org.request(req); return SQL(2627); });
  assert.deepEqual([lost.ok, names(one.org), lost.inserts.length], [true, ['A', 'B'], 1], lost.message);
  // A row an earlier version's insert added late, without an id of ours, in a table whose alternate key is active.
  for (const answer of [SQL(2601), refusal(412, '0x80060892')]) {
    const two = await world(EMPTY);
    let raced = false;
    const r = await two.build(s, async (req) => { if (!isInsert(req) || raced) return null; raced = true; await call(two.org, 'POST', 'contoso_logs', { contoso_name: 'A' }); return answer; });
    assert.deepEqual([r.ok, names(two.org), r.inserts.length], [true, ['A', 'B'], 2], r.message);
  }
  for (const [what, answer, inserts] of [['another rule\'s key', SQL(2601), 1], ['another SQL error', SQL(547), 1], ['a value the table refuses', refusal(400, '0x80044331'), 1]]) {
    const { org, build } = await world(EMPTY);
    const r = await build(s, (req) => (isInsert(req) ? answer : null));
    assert.deepEqual([r.ok, r.inserts.length, names(org), byIds(r.gets).length], [false, inserts, [], what === 'another rule\'s key' ? 2 : 1], `${what}: ${r.message}`);
  }
});

test('rows that still have to be added travel in one insert: a bad one undoes them all, beside a renamed one too', LIMIT, async () => {
  const { org, build } = await world(spec(named('A')));
  await rename(org, 'A', 'Mine');
  const bad = (req) => (isInsert(req) && JSON.parse(req.body).Targets.some((row) => row.contoso_name === 'C') && !JSON.parse(req.body).Targets.some((row) => row.contoso_name === 'A') ? refusal(400, '0x80044331') : null);
  const r = await build(spec(named('A', 'B', 'C')), bad);
  assert.deepEqual([r.ok, names(org), r.inserts.map((sent) => sent.length)], [false, ['Mine'], [3, 2]], r.message);
});

test('an id the spec states is the spec\'s word: a row under it with another name is no renamed row, and the build stops as before', LIMIT, async () => {
  const id = 'cccccccc-0000-4000-8000-000000000003';
  const { org, build } = await world(EMPTY);
  await call(org, 'POST', 'contoso_logs', { contoso_logid: id, contoso_name: 'Theirs' });
  const s = spec([{ contoso_name: 'A', contoso_note: 'a', contoso_logid: id }, ...named('B')], { entries: [under('A', 'a1')] });
  const r = await build(s);
  assert.deepEqual([r.ok, names(org), links(org), r.inserts.length, r.inserts[0][0].contoso_logid], [false, ['Theirs'], {}, 1, id], r.message);
});

// A 412 is an answer: nothing was written. The stop says so, and names only ways that end green when they are followed.
const NO_ANSWER = /no answer|may already be in|A re-run/, NONE_ADDED = / None of these 2 was added\. /;
const OWN_ID = 'cccccccc-0000-4000-8000-000000000003';
const stating = (name = 'A') => spec([{ contoso_name: name, contoso_note: 'a', contoso_logid: OWN_ID }, ...named('B')], { entries: [under(name, 'a1')] });
// A build added both rows; the one that states its id was renamed since, and the other removed.
async function renamedOwnId() {
  const w = await world(stating());
  await rename(w.org, 'A', 'Mine');
  assert.equal((await call(w.org, 'DELETE', `contoso_logs(${rowNamed(w.org, 'B').contoso_logid})`)).statusCode, 204);
  return w;
}
test('a row that states its own id and was renamed: the stop says that Dataverse refused the rows and none was added, each time the command is run', LIMIT, async () => {
  const { org, build } = await renamedOwnId();
  for (let again = 0; again < 2; again += 1) {
    const r = await build(stating());
    assert.deepEqual([r.ok, r.code, r.inserts.length, names(org)], [false, 'SAMPLE_DATA_OUTCOME_UNKNOWN', 1, ['Mine']]);
    assert.equal(r.message, "sample-data failed: Dataverse refused the 2 sample rows this build sent for contoso_log (HTTP 412, 0x80040237): a row that is there has the id or a key of one of them. None of these 2 was added. "
      + "The App Spec states an id for 'A', so the row in the way may be the one with that id. A build looks for rows by their contoso_name only. If this account does not read every row of contoso_log, run the same command with one that does. "
      + "If the row has another contoso_name, give it the one in the App Spec. Or write the one it has now into the App Spec, unless another sample row has that: in its sample row, and in every $parent.match and $parents match that names it. Then run the same command again, with an account that reads every row. "
      + 'Until then it stops here again. Or run it without --sample-data.');
  }
});
for (const [way, follow, after] of [
  ['the row is given its name back', async ({ org, build }) => { await rename(org, 'Mine', 'A'); return build(stating()); }, { rows: ['A', 'B'], links: { a1: 'A' } }],
  ['without --sample-data', ({ build }) => build(stating(), () => null, { sampleData: false }), { rows: ['Mine'], links: { a1: 'Mine' } }],
]) {
  test(`the ways out of that stop end green when they are followed: ${way}`, LIMIT, async () => {
    const w = await renamedOwnId();
    assert.equal((await w.build(stating())).ok, false);
    const r = await follow(w);
    assert.deepEqual([r.ok, names(w.org), links(w.org)], [true, after.rows, after.links], r.message);
  });
}
test('the App Spec takes the name the row has now, in every place the stop names: the build ends green, and with the sample row alone it is refused before it asks anything', LIMIT, async () => {
  const { org, build } = await world({ ...stating(), sampleData: { ...stating().sampleData, contoso_entry: [under('A', 'a1'), { contoso_name: 'a2', $parents: [under('A').$parent] }] } });
  await rename(org, 'A', 'Mine');
  const s = { ...stating(), sampleData: { contoso_log: [...stating().sampleData.contoso_log, ...named('C')], contoso_entry: [under('A', 'a1'), { contoso_name: 'a2', $parents: [under('A').$parent] }] } };
  const stop = await build(s);
  const [, name] = /states an id for '([^']+)'/.exec(stop.message), now = rows(org).find((row) => row.contoso_logid === OWN_ID).contoso_name;
  s.sampleData.contoso_log.find((row) => row.contoso_name === name).contoso_name = now;
  const half = await build(s);
  assert.deepEqual([half.ok, half.writes, names(org)], [false, [], ['B', 'Mine']]);
  const places = /App Spec, unless another sample row has that: in its sample row, and in every (\S+)\.match and (\S+) match that names it\. /.exec(stop.message).slice(1);
  for (const child of s.sampleData.contoso_entry) for (const place of places) for (const bind of [].concat(child[place] || [])) if (bind.match.contoso_name === name) bind.match.contoso_name = now;
  const r = await build(s);
  assert.deepEqual([r.ok, names(org), links(org)], [true, ['B', 'C', 'Mine'], { a1: 'Mine', a2: 'Mine' }], r.message);
});
test('the stop counts only the rows the refused request held, and names of these only the ones that state an id: rows that were found are said to be there', LIMIT, async () => {
  const own = (n, name) => ({ contoso_name: name, contoso_logid: `cccccccc-0000-4000-8000-00000000000${n}` });
  const { org, build } = await world(spec([own(3, 'A'), own(4, 'Kept'), ...named('B')]));
  await rename(org, 'A', 'Mine');
  const one = await build(spec([own(3, 'A'), own(4, 'Kept'), ...named('B')]));
  assert.match(one.message, /refused the sample row this build sent for contoso_log \(HTTP 412, 0x80040237\): a row that is there has the id or a key of it\. It was not added\. 2 other sample rows are there already\. The App Spec states an id for 'A', so the row in the way may be the one with that id\. /);
  const r = await build(spec([own(3, 'A'), own(4, 'Kept'), own(5, 'New'), ...named('C')]));
  assert.match(r.message, /refused the 3 sample rows this build sent for contoso_log .* None of these 3 was added\. 1 other sample row is there already\. The App Spec states ids for 'A', 'New', so the row in the way may be one with such an id\. /);
  assert.deepEqual([one.inserts.map((sent) => sent.length), r.inserts.map((sent) => sent.length), names(org)], [[1], [3], ['B', 'Kept', 'Mine']]);
});
test('rows another build added in between are not counted as refused: the insert went out again without them', LIMIT, async () => {
  const { org, build } = await renamedOwnId();
  let raced = null;
  const r = await build(stating(), async (req) => { if (isInsert(req) && !raced) raced = await maker(org)(spec(named('B'))); return null; });
  assert.deepEqual([raced.ok, r.ok, r.inserts.map((sent) => sent.map((row) => row.contoso_name)), names(org)], [true, false, [['A', 'B'], ['A']], ['B', 'Mine']], r.message);
  assert.match(r.message, /refused the sample row this build sent for contoso_log .* It was not added\. 1 other sample row is there already\. The App Spec states an id for 'A', /);
});
test('an account that is not shown the row stops each time although no name is wrong, and is told so by itself: nothing has to be changed, and one that reads every row goes through', LIMIT, async () => {
  const { org, build } = await world(stating());
  assert.equal((await call(org, 'DELETE', `contoso_logs(${rowNamed(org, 'B').contoso_logid})`)).statusCode, 204);
  for (let again = 0; again < 2; again += 1) {
    const stop = await build(stating(), hiding(org, () => rows(org).filter((row) => row.contoso_logid === OWN_ID)));
    assert.deepEqual([stop.ok, names(org)], [false, ['A']]);
    assert.match(stop.message, / If this account does not read every row of contoso_log, run the same command with one that does\. If the row has another contoso_name, /);
  }
  const r = await build(stating());
  assert.deepEqual([r.ok, names(org), links(org)], [true, ['A', 'B'], { a1: 'A' }], r.message);
});
test('a refusal after a send of the same rows that was not answered is an unknown outcome still', LIMIT, async () => {
  const { org, build } = await renamedOwnId();
  let sends = 0;
  const r = await build(stating(), (req) => (isInsert(req) ? ((sends += 1) === 1 ? refusal(503, '0x80044151') : refusal(412, '0x80040237')) : null));
  assert.deepEqual([r.ok, r.code, names(org)], [false, 'SAMPLE_DATA_OUTCOME_UNKNOWN', ['Mine']]);
  assert.match(r.message, /got no answer that says whether it ran/);
});
for (const [what, rowsOf, set] of [['rows with a name in an elastic table', named('A', 'B'), { TableType: 'Elastic' }], ['rows without a name', named('A', 'B').map(({ contoso_name: _name, ...row }) => row), {}]]) {
  test(`a refusal that no row explains says that none was added, and both of its ways end green: ${what}`, LIMIT, async () => {
    for (const other of [true, false]) {
      const { org, build } = await world(EMPTY);
      Object.assign(org.metadata.tables.get('contoso_log'), set);
      const s = spec(rowsOf), r = await build(s, (req) => (isInsert(req) ? refusal(412, '0x80040237') : null));
      assert.deepEqual([r.ok, r.code, r.inserts.length, rows(org).length], [false, 'SAMPLE_DATA_OUTCOME_UNKNOWN', 1, 0]);
      assert.match(r.message, NONE_ADDED);
      assert.doesNotMatch(r.message, NO_ANSWER);
      assert.ok(r.message.endsWith(' Nothing shows which row that is. If another build is adding the same rows, let it finish, then run the same command again. If it stops here again, run it without --sample-data.'), r.message);
      if (other) assert.equal((await maker(org)(s)).ok, true); // the other build
      const then = await build(s, () => null, other ? {} : { sampleData: false });
      assert.deepEqual([then.ok, rows(org).length], [true, other ? 2 : 0], then.message);
    }
  });
}
test('the smaller commands say the same of a row that states its own id and was renamed', LIMIT, async () => {
  for (const entry of ['data.add', 'provision-entities']) {
    const { org } = await renamedOwnId();
    const r = await through(entry, org, stating(), () => null);
    const text = `${r.ok} ${r.message} ${r.said}`;
    assert.deepEqual([r.ok === true, r.inserts.length, names(org)], [false, 1, ['Mine']], `${entry}: ${text}`);
    assert.match(text, NONE_ADDED, entry);
    assert.match(text, /The App Spec states an id for 'A', so /, entry);
    assert.doesNotMatch(text, NO_ANSWER, entry);
  }
});

test('only rows of a standard table that is no activity table get ids; a fact that cannot be read leaves them as they were', LIMIT, async () => {
  const ids = (r) => r.inserts.flat().map((row) => 'contoso_logid' in row);
  const who = (req) => req.method === 'GET' && /^\/WhoAmI/.test(pathOf(req));
  const kind = (req) => req.method === 'GET' && /EntityDefinitions\(LogicalName='contoso_log'\)\?\$select=.*TableType,IsActivity$/.test(pathOf(req));
  for (const [what, set, on, has] of [
    ['standard', {}, () => null, true], ['elastic', { TableType: 'Elastic' }, () => null, false], ['virtual', { TableType: 'Virtual' }, () => null, false], ['an activity table', { IsActivity: true }, () => null, false],
    ['the organization is not answered', {}, async (req, org) => { if (!who(req)) return null; const answer = await org.request(req); const { OrganizationId: _none, ...rest } = JSON.parse(answer.body); return json(200, rest); }, false],
    ['an answer without the kind', {}, async (req, org) => { if (!kind(req)) return null; const { IsActivity: _none, ...rest } = JSON.parse((await org.request(req)).body); return json(200, rest); }, false],
  ]) {
    const { org, build } = await world(EMPTY);
    Object.assign(org.metadata.tables.get('contoso_log'), set);
    const r = await build(spec(named('A', 'B')), (req) => on(req, org));
    assert.deepEqual([r.ok, names(org), ids(r)], [true, ['A', 'B'], [has, has]], `${what}: ${r.message}`);
  }
});

test('ids cost a build no request: the same ones as before, one identity read and one by ids in the smaller commands, and nothing for rows that are there', LIMIT, async () => {
  const whoAmI = (sent) => sent.filter((g) => /WhoAmI/.test(g)).length;
  const kinds = (gets) => gets.filter((g) => /TableType,IsActivity$/.test(g));
  const { org, build } = await world(EMPTY);
  const more = await build(spec(named('A', 'B')));
  assert.deepEqual([kinds(more.gets), whoAmI(more.gets), byIds(more.gets).length, byNames(more.gets).length], [["/EntityDefinitions(LogicalName='contoso_log')?$select=EntitySetName,PrimaryIdAttribute,TableType,IsActivity"], 1, 1, 1]); // the build command takes the identity from its sign-in check, which this harness has none of, and then needs no read by ids either (the rows named since, below)
  const same = await build(spec(named('A', 'B')));
  assert.deepEqual([same.inserts.length, byIds(same.gets).length, whoAmI(same.gets)], [0, 0, 0]);
  for (const entry of ['data.add', 'provision-entities']) {
    const there = await through(entry, org, spec(named('A', 'B')), () => null);
    const added = await through(entry, org, spec(named('A', 'B', entry)), () => null);
    assert.deepEqual([there.ok, added.ok, whoAmI(there.gets), whoAmI(added.gets), added.gets.length - there.gets.length], [true, true, 0, 1, 2], `${entry}: ${added.message}`);
  }
  // A table the build makes: what its create answered is enough.
  const fresh = createLifecycleOrg();
  const first = await maker(fresh)(spec(named('A')));
  assert.deepEqual([first.ok, kinds(first.gets), 'contoso_logid' in first.inserts[0][0]], [true, [], true]);
});

test('rows an earlier version added without such ids are found by their names, and never sent or changed', LIMIT, async () => {
  const { org, build } = await world(EMPTY);
  for (const name of ['A', 'b']) await call(org, 'POST', 'contoso_logs', { contoso_name: name, contoso_note: 'edited' });
  const held = rows(org).map((row) => JSON.stringify(row));
  const r = await build(spec(named('A', 'B', 'C')));
  assert.deepEqual([r.ok, r.inserts.map((sent) => sent.map((row) => row.contoso_name)), names(org), r.warnings], [true, [['C']], ['A', 'C', 'b'], []], r.message);
  assert.ok(held.every((row) => rows(org).some((now) => JSON.stringify(now) === row)));
});

test('what is there and cannot be read stops the run to be run again, and the build\'s own retry gets over it', LIMIT, async () => {
  const attempts = [];
  const { org, build } = await world(EMPTY, { attempt: (ms) => attempts.push(ms) });
  let raced = false;
  const isRead = (req) => req.method === 'GET' && byIds([pathOf(req)]).length === 1;
  const on = (answer) => async (req) => { if (isInsert(req) && !raced) { raced = true; await org.request(req); return null; } return isRead(req) && raced && !attempts.length ? answer : null; };
  const r = await build(spec(named('A', 'B'), { entries: [under('A', 'a1')] }), on(refusal(503, '0x80044151')));
  assert.deepEqual([r.ok, attempts.length > 0, names(org), links(org)], [true, true, ['A', 'B'], { a1: 'A' }], r.message);
  const other = await world(EMPTY);
  let sent = false;
  const stop = await other.build(spec(named('A')), async (req) => { if (isInsert(req)) { sent = true; await other.org.request(req); return null; } return isRead(req) && sent ? refusal(400, '0x80040216') : null; });
  assert.deepEqual([stop.code, names(other.org)], ['SAMPLE_DATA_STATE_UNREAD', ['A']]);
  assert.match(stop.message, /Dataverse refused the sample rows of contoso_log because rows are there, and which ones could not be read \(/);
  // The look for rows a build added before they had a name is this version's own: no other finds them, and each adds the rows. It fails: so does this one, and says so.
  const first = await world(EMPTY);
  const early = await first.build(spec(named('A', 'B')), (req) => (isRead(req) ? refusal(400, '0x80040216') : null));
  assert.deepEqual([early.ok, names(first.org), early.said.map((line) => line.startsWith(UNSURE))], [true, ['A', 'B'], [true]], early.message);
});

test('a second insert that is not answered is an unknown outcome, and the next build finds what it did', LIMIT, async () => {
  const { org, build } = await world(spec(named('A')));
  await rename(org, 'A', 'Mine');
  let at = 0;
  const s = spec(named('A', 'B'));
  const r = await build(s, async (req) => { if (!isInsert(req)) return null; at += 1; if (at === 1) return null; await org.request(req); return RESET; });
  assert.deepEqual([r.code, names(org)], ['SAMPLE_DATA_OUTCOME_UNKNOWN', ['B', 'Mine']]);
  assert.deepEqual([(await build(s)).ok, names(org)], [true, ['B', 'Mine']]);
});

test('other builds that add rows each time in between: the run gives up after a few looks, and says to run it again', LIMIT, async () => {
  const { org, build } = await world(EMPTY);
  const s = spec(named(...'ABCDEFGHIJ'));
  const r = await build(s, async (req) => { if (isInsert(req)) await call(org, 'POST', 'contoso_logs', JSON.parse(req.body).Targets[0]); return null; });
  assert.deepEqual([r.code, r.inserts.length, names(org).length], ['SAMPLE_DATA_ROWS_NOT_THERE', 7, 7], r.message);
  assert.match(r.message, /another build is adding them too\. Not added: .*'J'.*\. Let the other build finish, then run the same command again\./);
  assert.deepEqual([(await build(s)).ok, names(org).length], [true, 10]);
});

test('many rows a refusal is about cost few requests: a hundred ids to a read, a read by itself only for rows nothing else explains', LIMIT, async () => {
  const many = Array.from({ length: 150 }, (_, i) => `R${i}`);
  const { org, build } = await world(spec(named(...many)));
  const ids = rows(org).map((row) => row.contoso_logid);
  const hidden = await build(spec(named(...many)), hiding(org, () => rows(org).filter((row) => ids.includes(row.contoso_logid))));
  assert.deepEqual([hidden.ok, rows(org).length, hidden.inserts.length, byIds(hidden.gets).length, hidden.gets.filter((g) => g.startsWith('/contoso_logs(')).length], [true, 150, 1, 3, 150], hidden.message);
  for (const row of rows(org)) await call(org, 'PATCH', `contoso_logs(${row.contoso_logid})`, { contoso_name: `Mine ${row.contoso_name}` });
  const renamed = await build(spec(named(...many)));
  assert.deepEqual([renamed.ok, rows(org).length, renamed.inserts.length, byIds(renamed.gets).length, renamed.gets.filter((g) => g.startsWith('/contoso_logs(')).length], [true, 150, 1, 3, 0], renamed.message);
  assert.match(renamed.told, /'R9' is now 'Mine R9' and 140 more\./);
});

// A build of this version added the rows without a name, and the App Spec names them since.
const nameless = (rowsOf) => rowsOf.map(({ contoso_name: _name, ...row }) => row);
const byNote = (note) => ({ $parent: { entity: 'contoso_log', match: { contoso_note: note } } });
test('rows a build added without a name are not added again when the App Spec names them: each is known by its id, child rows bind to it, and later rows go in beside them', LIMIT, async () => {
  const rowsNow = named('A', 'B', 'C');
  for (const entry of ['the build', 'data.add', 'provision-entities']) {
    const { org, build } = await world(spec(nameless(rowsNow)));
    const held = rows(org).map((row) => JSON.stringify(row));
    const s = spec(rowsNow, { entries: [under('B', 'b1')] });
    const r = entry === 'the build' ? await build(s) : await through(entry, org, s, () => null);
    assert.deepEqual([r.ok, r.inserts.length, rows(org).map((row) => JSON.stringify(row))], [true, 0, held], `${entry}: ${r.message}`);
    const child = org.find('contoso_entrys', () => true);
    assert.deepEqual([child.length, rows(org).find((row) => row.contoso_logid === child[0]._contoso_logref_value).contoso_note], [1, 'note B'], entry);
    const words = "WARNING: sample row(s) 'A', 'B', 'C' for contoso_log are there already, without a contoso_name: a build added them before the App Spec gave them one. They count as added and were left as they are. Give the rows in the table their contoso_name, and later builds find them by it.";
    assert.ok(entry === 'the build' ? r.warnings.includes(`${words}\n`) : r.said.includes(words), `${entry}: ${r.warnings || r.said}`);
    // The advice: with their names they are found as any row is, and nothing more is said of them.
    for (const row of rows(org)) await call(org, 'PATCH', `contoso_logs(${row.contoso_logid})`, { contoso_name: row.contoso_note.slice(5) });
    const found = await build(spec([...rowsNow, ...named('D')], { entries: [under('B', 'b1')] }));
    assert.deepEqual([found.ok, found.inserts.map((sent) => sent.map((row) => row.contoso_name)), names(org), found.warnings], [true, [['D']], ['A', 'B', 'C', 'D'], []], found.message);
  }
});

test('so are their child rows, named since as well, and the parts of rows that refer to one another; a removed one is added again, one given another name is still itself', LIMIT, async () => {
  const logs = [...named('A'), { contoso_name: 'B', contoso_note: 'note B', ...byNote('note A') }];
  const entries = [{ contoso_name: 'e1', contoso_note: 'one', ...byNote('note A') }, { contoso_name: 'e2', contoso_note: 'two', ...byNote('note B') }];
  const before = spec(nameless(logs), { entries: nameless(entries) });
  const now = spec(logs, { entries });
  const children = (org) => org.find('contoso_entrys', () => true).length;
  const { org, build } = await world(before);
  const both = await build(now);
  assert.deepEqual([both.ok, both.writes.filter((w) => /CreateMultiple/.test(w)), rows(org).length, children(org)], [true, [], 2, 2], both.message);
  // The parents have their names by now, so this run finds them by those; the child rows are still without.
  for (const row of rows(org)) await call(org, 'PATCH', `contoso_logs(${row.contoso_logid})`, { contoso_name: row.contoso_note.slice(5) });
  const half = await build(now);
  assert.deepEqual([half.ok, rows(org).length, children(org)], [true, 2, 2], half.message);
  const one = await world(spec(nameless(named('A', 'B', 'C'))));
  const at = (note) => rows(one.org).find((row) => row.contoso_note === note).contoso_logid;
  await call(one.org, 'DELETE', `contoso_logs(${at('note B')})`);
  await call(one.org, 'PATCH', `contoso_logs(${at('note C')})`, { contoso_name: 'Mine' });
  const r = await one.build(spec(named('A', 'B', 'C')));
  assert.deepEqual([r.ok, r.inserts.map((sent) => sent.map((row) => row.contoso_name)), names(one.org)], [true, [['B']], ['B', 'Mine', undefined]], r.message);
  assert.deepEqual((await one.build(spec(named('A', 'B', 'C')))).inserts, []);
});

test('rows a build added without a name that are not known to be these are said, and the named rows go in as before', LIMIT, async () => {
  // Another change beside the names: only the id every spec's first row has is there. One row alone has no other id.
  for (const [what, was, now] of [['another value was changed too', named('A', 'B'), [named('A')[0], { contoso_name: 'B', contoso_note: 'other' }]], ['a single row', named('A'), named('A')]]) {
    const { org, build } = await world(spec(nameless(was)));
    const r = await build(spec(now));
    assert.deepEqual([r.ok, rows(org).length], [true, was.length + now.length], `${what}: ${r.message}`);
    assert.equal(r.told, `WARNING: contoso_log has a row that a build added as a sample row without a contoso_name, and nothing shows which one it is. ${now.length} sample row(s) were added beside it. If it is one of these, remove one of the two.\n`, what);
    const again = await build(spec(now));
    assert.deepEqual([again.ok, again.inserts.length, again.warnings], [true, 0, []], what);
  }
  // Rows of an earlier version have ids the service made: nothing can be known of them, and nothing is asked twice.
  const old = await world(EMPTY);
  await call(old.org, 'POST', 'contoso_logs', { contoso_note: 'note A' });
  const r = await old.build(spec(named('A', 'B')));
  assert.deepEqual([r.ok, rows(old.org).length, r.warnings], [true, 3, []], r.message);
});

// The sample-data step alone, as the build command calls it: handed what its sign-in check was told.
async function stepOver(org) {
  const { provisionSampleData, makeRunner } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'entity-provision.js'));
  const { createAzHttpClient } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
  const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js'));
  const { makeTempDir } = require('../helpers/temp-dirs.js');
  const who = JSON.parse((await org.request({ method: 'GET', url: `${org.origin}/api/data/v9.2/WhoAmI`, headers: {} })).body);
  return async (s, on = () => null) => {
    const sent = [], said = [];
    const http = createAzHttpClient(org.origin, { getToken: () => 'named-rows-token-0123456789', sleep: async () => {}, request: async (req) => { sent.push(`${req.method} ${pathOf(req)}`); return (await on(req)) || org.request(req); } });
    const make = () => createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('named-rows-')), instanceUrl: org.origin, httpClient: http });
    const stop = await provisionSampleData({ sdk: make(), provision: make(), runner: makeRunner({ emit: () => {}, total: 1 }), spec: s, dataModel: { entities: {}, statusReasonValues: {} }, writeStderr: (text) => said.push(text), whoAmI: async () => who }).then(() => null, (error) => error);
    return { sent, stop, said: said.join('') };
  };
}
// The lookup of rows by their names, as a language answers it that takes two names as one only when `same` gives one value for both. Rows asked for by id come with it.
const lookupIn = (org, same) => (req) => {
  const at = pathOf(req);
  if (req.method !== 'GET' || !/^\/contoso_logs\?.*\$filter=contoso_name eq /.test(at)) return null;
  const asked = [...at.matchAll(/contoso_name eq '([^']*)'/g)].map(([, name]) => same(name)), byId = [...at.matchAll(/contoso_logid eq ([-0-9a-f]{36})/g)].map(([, id]) => id);
  return json(200, { value: rows(org).filter((row) => byId.includes(row.contoso_logid) || (row.contoso_name && asked.includes(same(row.contoso_name)))).map(({ contoso_logid, contoso_name }) => ({ contoso_logid, contoso_name })) });
};
test('a row that only an id asked for with the lookup brings in answers for no name: where the language tells the two apart the named row is added, and child rows bind to it', LIMIT, async () => {
  const ACCENT = 'Caf\u00e9';
  for (const [what, same, both] of [['accents told apart', (name) => name.toLowerCase(), true], ['accents taken as one', dashboardNameKey, false]]) {
    const { org } = await world(EMPTY), step = await stepOver(org);
    assert.equal((await step(spec(nameless(named('A', 'B'))))).stop, null);
    await call(org, 'PATCH', `contoso_logs(${rows(org).find((row) => row.contoso_note === 'note A').contoso_logid})`, { contoso_name: 'Cafe' });
    const s = spec([{ contoso_name: ACCENT, contoso_note: 'another' }], { entries: [under(ACCENT, 'e1')] });
    const r = await step(s, lookupIn(org, same));
    assert.deepEqual([r.stop, rows(org).map((row) => row.contoso_name || '').sort(), links(org)], [null, both ? ['', 'Cafe', ACCENT].sort() : ['', 'Cafe'], { e1: both ? ACCENT : 'Cafe' }], what);
    assert.equal(r.sent.filter((line) => /\$filter=contoso_name eq /.test(line) && line.includes('contoso_logs')).length, 2, `${what}: the lookup is sent once more, as the SDK asked it`);
  }
});

test('two names a language tells apart by letter case are two rows, although they give one id', LIMIT, async () => {
  const { org } = await world(EMPTY), step = await stepOver(org);
  assert.equal((await step(spec(named('BIR')))).stop, null);
  for (const posts of [3, 0]) { // the refused insert, the row's own, and the child row's
    const r = await step(spec(named('bir'), { entries: [under('bir', 'e1')] }), lookupIn(org, (name) => name));
    assert.deepEqual([r.stop, names(org), links(org), r.sent.filter((line) => line.startsWith('POST')).length], [null, ['BIR', 'bir'], { e1: 'bir' }, posts]);
  }
});

test('a name given away again and again is added each time: taking the next id is no sign of another build', LIMIT, async () => {
  const { org } = await world(EMPTY), step = await stepOver(org), kept = [];
  assert.equal((await step(spec(named('A')))).stop, null);
  for (let k = 1; k <= 8; k += 1) {
    await rename(org, 'A', `B${k}`);
    kept.push(`B${k}`);
    const r = await step(spec(named('A', ...kept)));
    assert.deepEqual([r.stop && r.stop.message, names(org)], [null, ['A', ...kept]], `after ${k}`);
  }
});

test('looking for rows added before they had a name costs the build command no request: a few ids go with the lookup of the names; a read that fails is run again', LIMIT, async () => {
  const { org } = await world(EMPTY);
  const step = await stepOver(org);
  const first = await step(spec(named('A', 'B')));
  assert.deepEqual([first.stop, first.sent.length, first.sent.filter((r) => /contoso_logid eq /.test(r)).length], [null, 3, 1], first.sent.join('\n'));
  assert.match(first.sent[1], /\$filter=contoso_name eq 'A' or contoso_name eq 'B' or contoso_logid eq [-0-9a-f]{36} or contoso_logid eq [-0-9a-f]{36}$/);
  const rebuilt = await step(spec(named('A', 'B')));
  assert.deepEqual([rebuilt.stop, rebuilt.sent.length], [null, 2], rebuilt.sent.join('\n'));
  for (const row of rows(org)) await call(org, 'DELETE', `contoso_logs(${row.contoso_logid})`);
  assert.equal((await step(spec(nameless(named('A', 'B'))))).stop, null);
  const late = await step(spec(named('A', 'B')));
  assert.deepEqual([late.stop, rows(org).length, late.sent.length, late.sent.some((r) => r.startsWith('POST'))], [null, 2, 3, false], late.sent.join('\n'));
  const failed = await step(spec(named('A', 'B')), (req) => (/^\/contoso_logs\?\$select=contoso_logid,contoso_name&/.test(pathOf(req)) ? refusal(400, '0x80040216') : null));
  assert.deepEqual([failed.stop && failed.stop.code, rows(org).length], ['SAMPLE_DATA_STATE_UNREAD', 2]);
  assert.match(failed.stop.message, /could not read which sample rows of contoso_log are there without a contoso_name, and some are \(HTTP 400.*None of them was added\. Run the command again once the environment answers\./);
});

// What the service takes at most: 500 conditions in a query.
//   400 { "error": { "code": "0x8004430C", "message": "Number of conditions in query exceeded maximum limit." } }
const conditionsIn = (at) => (at.replace(/'(?:[^']|'')*'/g, '').match(/ eq /g) || []).length;
const limited = (req) => (req.method === 'GET' && /\$filter=/.test(pathOf(req)) && conditionsIn(pathOf(req)) > 500 ? refusal(400, '0x8004430C') : null);
// Rows whose lookup is short enough for its address with 500 of them: a name column of four letters.
const short = (s) => JSON.parse(JSON.stringify(s).replaceAll('contoso_name', 'ab_n').replaceAll('contoso', 'ab'));
const numbered = (n) => Array.from({ length: n }, (_, i) => ({ contoso_name: String(i), contoso_note: `note ${i}` }));
const shortRows = (org) => org.find('ab_logs', () => true);
const lookups = (sent) => sent.filter((line) => /^GET \/ab_logs\?.*\$filter=ab_n eq /.test(line)), idReads = (sent) => sent.filter((line) => /^GET \/ab_logs\?.*\$filter=ab_logid eq /.test(line));
const withIds = (line) => / or (?:ab|contoso)_logid eq /.test(line);
const shortWorld = async () => { const org = createLifecycleOrg(); assert.equal((await maker(org)(short(EMPTY))).ok, true); return { org, step: await stepOver(org) }; };
for (const n of [497, 498, 499, 500]) {
  test(`a lookup never asks for more than the 500 conditions the service takes: ${n} rows`, LIMIT, async () => {
    const { org, step } = await shortWorld(), s = short(spec(numbered(n))), room = n + 3 <= 500;
    const r = await step(s, limited);
    assert.deepEqual([r.stop && r.stop.message, shortRows(org).length, lookups(r.sent).length, withIds(lookups(r.sent)[0]), idReads(r.sent).length, r.said], [null, n, 1, room, room ? 0 : 1, '']);
    const same = await step(s, limited);
    assert.deepEqual([same.stop, lookups(same.sent).length, same.sent.length], [null, 1, 2], 'rows that are there cost nothing more');
  });
}
test('500 rows added before they had a name are known where their ids have no room in the lookup', LIMIT, async () => {
  const { org, step } = await shortWorld();
  assert.equal((await step(short(spec(nameless(numbered(500)))), limited)).stop, null);
  const r = await step(short(spec(numbered(500))), limited);
  assert.deepEqual([r.stop, shortRows(org).length, lookups(r.sent).length, idReads(r.sent).length, r.sent.some((line) => line.startsWith('POST'))], [null, 500, 1, 6, false]);
  assert.match(r.said, /are there already, without a ab_n: a build added them before the App Spec gave them one/);
});
test('more rows than the service takes in one query end as the SDK\'s own lookup ends, which is sent as it is', LIMIT, async () => {
  const { org, step } = await shortWorld();
  const r = await step(short(spec(numbered(501))), limited);
  assert.ok(r.stop);
  assert.deepEqual([shortRows(org).length, lookups(r.sent).map(withIds), idReads(r.sent)], [0, [false], []]);
});

test('whatever the lookup with ids in it is refused with, the SDK\'s own is sent once, and the ids are read before an insert', LIMIT, async () => {
  const longer = (req) => req.method === 'GET' && /\$filter=contoso_name eq .* or contoso_logid eq /.test(pathOf(req));
  const own = (sent) => sent.filter((line) => /^GET \/contoso_logs\?.*\$filter=contoso_name eq /.test(line) && !withIds(line)).length, ids = (sent) => byIds(sent.map((line) => line.slice(4))).length;
  for (const answer of [refusal(400, '0x8004430C'), refusal(403, '0x80040220'), refusal(414, 'x'), refusal(500, '0x80040216'), RESET, json(200, { odd: true })]) {
    for (const before of [null, nameless(named('A', 'B'))]) {
      const { org } = await world(EMPTY), step = await stepOver(org), what = `${answer.statusCode || answer.code}, ${before ? 'rows without a name there' : 'none there'}`;
      if (before) assert.equal((await step(spec(before))).stop, null);
      const r = await step(spec(named('A', 'B')), (req) => (longer(req) ? answer : null));
      assert.deepEqual([r.stop && r.stop.message, rows(org).length, own(r.sent), ids(r.sent), r.sent.some((line) => line.startsWith('POST'))], [null, 2, 1, 1, !before], what);
    }
  }
  // The SDK's own is refused too: the step ends on that, as without the ids.
  const { org } = await world(EMPTY), step = await stepOver(org);
  const r = await step(spec(named('A', 'B')), (req) => (/\$filter=contoso_name eq /.test(pathOf(req)) && pathOf(req).startsWith('/contoso_logs') ? refusal(403, '0x80040220') : null));
  assert.deepEqual([Boolean(r.stop), own(r.sent), ids(r.sent), rows(org).length], [true, 1, 0, 0]);
});

test('a look for rows without a name that fails stops no run, and is not taken for none: the rows are added, and a warning says what to look for', LIMIT, async () => {
  const isRead = (req) => req.method === 'GET' && byIds([pathOf(req)]).length === 1;
  for (const before of [null, nameless(named('A', 'B'))]) {
    for (const entry of ['data.add', 'provision-entities']) {
      const { org } = await world(EMPTY);
      if (before) assert.equal((await (await stepOver(org))(spec(before))).stop, null);
      const r = await through(entry, org, spec(named('A', 'B')), (req) => (isRead(req) ? refusal(403, '0x80040220') : null));
      assert.deepEqual([r.ok, rows(org).filter((row) => row.contoso_name).length, r.said.includes(UNSURE)], [true, 2, true], `${entry}: ${r.message}${r.said}`);
    }
  }
  // A row under the id that every spec's first row has says nothing of this one's.
  const other = await world(EMPTY), build = await stepOver(other.org);
  assert.equal((await build(spec(nameless(named('X', 'Y'))))).stop, null);
  const beside = await build(spec(named('A', 'B')), (req) => (isRead(req) ? refusal(403, '0x80040220') : null));
  assert.deepEqual([beside.stop && beside.stop.message, rows(other.org).length, beside.said.includes(UNSURE)], [null, 4, true]);
  const { org, step } = await shortWorld(), s = short(spec(numbered(500)));
  const r = await step(s, (req) => limited(req) || (/\$filter=ab_logid eq /.test(pathOf(req)) ? RESET : null));
  assert.deepEqual([r.stop, shortRows(org).length], [null, 500]);
  assert.match(r.said, /could not read whether a build had added sample rows to ab_log before they had a ab_n/);
});

test('a lookup whose address would grow too long with ids in it goes out as it is', LIMIT, async () => {
  const { org } = await world(EMPTY), step = await stepOver(org), seen = new Set();
  for (let n = 125; n <= 132; n += 1) {
    const s = spec(Array.from({ length: n }, (_, i) => ({ contoso_name: `${String(i).padStart(3, '0')}${'x'.repeat(90)}`, contoso_note: `n${i}` })));
    let lookup;
    const r = await step(s, (req) => { if (/^\/contoso_logs\?.*\$filter=contoso_name eq /.test(pathOf(req))) lookup = req.url; return null; });
    assert.equal(r.stop, null);
    const has = withIds(decodeURIComponent(lookup));
    assert.ok(!has || lookup.length <= 16000, `${n} rows: ${lookup.length}`);
    seen.add(has);
  }
  assert.equal(seen.size, 2, 'both sides of the limit');
});

test('a table that is not read with the two columns more is read as the SDK asks for it, and its rows are added without ids', LIMIT, async () => {
  const { org } = await world(EMPTY), step = await stepOver(org);
  const r = await step(spec(named('A', 'B')), (req) => (/TableType/.test(pathOf(req)) ? refusal(400, '0x80060888') : null));
  assert.deepEqual([r.stop && r.stop.message, names(org)], [null, ['A', 'B']]);
});

// The advice to give the rows names, followed to the letter by an account that is shown none of them: it names every table to empty, and who removes the rows, but not who builds then.
for (const [what, emptied, oneMissing, ids] of [
  ['only the parents were removed, as the words said before', ['logs'], true, true], ['all the tables it names were emptied', ['entrys', 'logs'], false, true],
  ['all it names, of rows a version without ids added', ['entrys', 'logs'], true, false],
]) {
  test(`an account that is shown none of the rows names them, and builds itself: each row is there once. ${what}`, LIMIT, async () => {
    const before = spec(nameless(named('A', 'B')), { entries: [{ contoso_name: 'C one', ...byNote('note A') }, { contoso_name: 'C two', ...byNote('note B') }] });
    const after = spec(named('A', 'B'), { entries: [under('A', 'C one'), under('B', 'C two')] });
    const entries = (org) => org.find('contoso_entrys', () => true);
    const remove = (org, set, row) => call(org, 'DELETE', `contoso_${set}(${row[set === 'logs' ? 'contoso_logid' : 'contoso_entryid']})`);
    // What the second account is shown: no row that was there before it came.
    const shown = (org) => {
      const held = new Set([...rows(org).map((row) => row.contoso_logid), ...entries(org).map((row) => row.contoso_entryid)]);
      return async (req) => {
        const at = pathOf(req), one = /^\/contoso_(?:logs|entrys)\(([^)]+)\)/.exec(at);
        if (req.method !== 'GET' || !/^\/contoso_(?:logs|entrys)[?(]/.test(at)) return null;
        if (one) return held.has(one[1]) ? refusal(403, '0x80048306') : null;
        const answer = await org.request(req), body = JSON.parse(answer.body), value = (body.value || []).filter((row) => !held.has(row.contoso_logid) && !held.has(row.contoso_entryid));
        return json(answer.statusCode, { ...body, ...(body['@odata.count'] === undefined ? {} : { '@odata.count': value.length }), value });
      };
    };
    const { org, build } = await world(ids ? before : EMPTY);
    if (!ids) { for (const row of nameless(named('A', 'B'))) await call(org, 'POST', 'contoso_logs', row); for (const contoso_name of ['C one', 'C two']) await call(org, 'POST', 'contoso_entrys', { contoso_name }); }
    if (ids) {
      const stop = await build(before, shown(org));
      assert.ok(stop.warnings.join('').includes('first remove the rows of contoso_entry, then of contoso_log, if nobody needs them, with an account that reads every row ('), stop.warnings.join(''));
      assert.match(stop.message, /remove the rows of contoso_entry, then of contoso_log, if nobody needs them, with an account that reads every row, and run the same command again\./);
    }
    if (oneMissing) await remove(org, 'logs', rows(org)[0]);
    const hidden = shown(org);
    for (const set of emptied) for (const row of org.find(`contoso_${set}`, () => true)) await remove(org, set, row);
    for (let again = 0; again < 2; again += 1) {
      const r = await build(after, hidden);
      assert.deepEqual([r.ok, names(org), entries(org).map((row) => row.contoso_name).sort()], [true, ['A', 'B'], ['C one', 'C two']], r.message);
      if (emptied.length === 2) assert.deepEqual(links(org), { 'C one': 'A', 'C two': 'B' });
      else assert.match(r.told, /sample row\(s\) 'C one', 'C two' for contoso_entry are there already, but this account may not read them/);
    }
  });
}
