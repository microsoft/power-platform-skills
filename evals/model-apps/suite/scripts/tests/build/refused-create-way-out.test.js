'use strict'; // @test area=build layer=entry kind=behaviour
// A declared create that Dataverse refused must not stop every later build (engine/build/writer/refused-creates.js). All of it through the build command:
// the first build is refused, and then the maker leaves the entry as it was, corrects it, or takes it out of the spec. The other half is what must stay:
// a create whose answer was lost, a row that is there after all, and a read that does not say so all keep the attempt and never send a second create.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mainRun, PUBLISH, bindingStore, workflowsOn, ruleSpec } = require('../helpers/engine-entry-route.js');
const org = require('../helpers/route-oracle-org.js');
const { createWorkflowWire } = require('../helpers/workflow-wire.js');

const ITEM = { schemaName: 'contoso_item', displayName: 'Item', pluralName: 'Items', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['A', 'B'] }] };
const appShell = { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] };
const stable = { minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1' };
// Per kind: its spec, its list, a correction, its create request, its collection, and the folder of a local draft (none: a later build finds none).
const KINDS = {
  rule: { spec: ruleSpec, list: 'businessRules', fix: (x) => { x.actions[0].visible = true; }, post: /CreateProcessWithWfomJson/, set: 'workflows' },
  bpf: {
    spec: () => org.spec({ minimumPluginVersion: '2.21.0', entities: [ruleSpec().entities[0]], businessProcessFlows: [{ name: 'Project flow', entity: 'contoso_project', status: 'Active', reconcile: 'declared', stages: [{ key: 'triage', name: 'Triage', steps: [{ key: 'notes', name: 'Notes', field: 'contoso_notes' }] }] }] }),
    list: 'businessProcessFlows', fix: (x) => { x.stages[0].name = 'Triage it'; }, post: /\/workflows(\?|$)/, set: 'workflows',
  },
  form: {
    spec: () => org.spec({ ...stable, forms: [{ entity: 'contoso_project', name: 'Project', layout: 'explicit', reconcile: 'declared', tabs: [{ label: 'General', sections: [{ label: 'Details', fields: ['contoso_name'] }] }] }] }),
    list: 'forms', fix: (x) => { x.tabs[0].label = 'Main'; }, post: /\/systemforms(\?|$)/, set: 'systemforms',
  },
  dashboard: {
    spec: () => org.spec({ ...stable, entities: [ITEM], appShell, dashboards: [{ name: 'Status board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }] }),
    list: 'dashboards', fix: (x) => { x.tiles[0].url = 'https://contoso.example/other'; }, post: /\/systemforms(\?|$)/, set: 'systemforms', drafts: 'dashboards',
  },
  view: {
    spec: () => org.spec({ ...stable, entities: [ITEM], appShell, views: [{ entity: 'contoso_item', name: 'Items', reconcile: 'declared', activeOnly: false, columns: ['contoso_name', 'contoso_kind'] }] }),
    list: 'views', fix: (x) => { x.columns = ['contoso_name']; }, post: /\/savedqueries(\?|$)/, set: 'savedqueries', drafts: 'views',
  },
  chart: {
    spec: () => org.spec({ ...stable, entities: [ITEM], appShell, charts: [{ entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared' }] }),
    list: 'charts', fix: (x) => { x.chartType = 'Bar'; }, post: /\/savedqueryvisualizations(\?|$)/, set: 'savedqueryvisualizations', drafts: 'charts',
  },
};
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const REFUSED = json(400, { error: { code: '0x80040203', message: 'The label is not set' } });
const lost = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
const FIRST = {
  made: async (carry) => carry(),
  refused: async () => REFUSED,
  'answered 400 by a proxy': async () => ({ statusCode: 400, headers: { 'content-type': 'text/html' }, body: '<html>Bad request</html>' }),
  'refused, and saved all the same': async (carry) => { await carry(); return REFUSED; },
  'lost, and never carried out': async () => { throw lost(); },
  'lost, never carried out, and the publish after it refused': async () => { throw lost(); },
  'lost, and carried out': async (carry) => { await carry(); throw lost(); },
};
// What is done with the entry besides: a plain one in its place, one under a key of its own, and the declared one back.
const OTHER = {
  plain: (spec, K) => { const x = spec[K.list][0]; delete x.reconcile; for (const tile of x.tiles || []) delete tile.key; for (const stage of x.stages || []) { delete stage.key; for (const step of stage.steps) delete step.key; } },
  'declared under another key': (spec, K) => { spec[K.list][0].key = 'another-key'; },
  'declared again': () => {},
};
const NEXT = { left: () => {}, corrected: (spec, K) => K.fix(spec[K.list][0]), 'taken out': (spec, K) => { delete spec[K.list]; } };

// One environment and one workspace, whose first build has its create answered by FIRST[how].
async function afterFirst(t, kind, how) {
  const K = KINDS[kind];
  const world = { K, sends: 0, strong: [], read: () => null };
  const orgOf = org.makeOrg();
  const workflows = workflowsOn(createWorkflowWire());
  const carry = async (req, text) => (await workflows(req, text)) || orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text });
  let first = true;
  const answer = async (req, text) => {
    if (req.method === 'POST' && K.post.test(req.url) && (text || '').includes(K.spec()[K.list][0].name)) {
      world.sends += 1;
      if (first) return FIRST[how](() => carry(req, text));
    }
    if (first && /the publish after it refused/.test(how) && req.method === 'POST' && /\/PublishXml/.test(req.url)) { world.publishRefused = true; return REFUSED; }
    // The fresh reads of the create's own row, by id and by name.
    if (!first && req.method === 'GET' && req.url.includes(`/${K.set}`) && Object.entries(req.headers || {}).some(([k, v]) => /^consistency$/i.test(k) && v === 'Strong')) {
      const url = decodeURIComponent(req.url);
      world.strong.push(url);
      const own = world.read(url);
      if (own) return own;
    }
    return workflows(req, text);
  };
  const at = (folder) => {
    const store = bindingStore(folder) || { attempts: [], groups: [] };
    return { attempt: store.attempts.find((a) => a.family === kind) || null, groups: store.groups.filter((g) => g.family === kind).length, root: (store.groups.find((g) => g.family === kind) || { root: {} }).root.id };
  };
  const words = (r) => [r.settled.thrown && r.settled.thrown.message, JSON.stringify(r.run.printed.payload || {}), r.run.cli.stderrText()].join('\n').replaceAll('\\\\', '\\');
  const started = await mainRun(t, K.spec(), { orgOf, answer });
  first = false;
  world.folder = started.folder;
  world.now = () => at(started.folder);
  world.first = { exitCode: started.settled.exitCode, sends: world.sends, words: words(started), ...world.now() };
  world.file = () => path.join(started.folder.workspaceDir, K.drafts, `${world.first.attempt ? world.first.attempt.root.id : world.first.root}.json`);
  world.remove = (id) => orgOf.request({ url: `https://contoso.crm.dynamics.com/api/data/v9.0/${K.set}(${id})`, method: 'DELETE', headers: {} });
  // The same command, with the spec changed in this way.
  world.build = async (change) => {
    const spec = structuredClone(K.spec());
    (NEXT[change] || OTHER[change])(spec, K);
    fs.writeFileSync(started.folder.specPath, JSON.stringify(spec));
    world.sends = 0;
    world.strong = [];
    const r = await mainRun(t, spec, { orgOf, answer, folder: started.folder, argv: [...PUBLISH, '--allow-destructive'] });
    if (process.env.SHOW) console.log(kind, change, r.settled.exitCode, JSON.stringify(at(started.folder).attempt, ['phase', 'sendWindow', 'possible', 'notStarted', 'epoch', 'token']), JSON.stringify(bindingStore(started.folder).workflowEffects.map((e) => [e.effect, e.state])), world.strong.length);
    return { exitCode: r.settled.exitCode, sends: world.sends, words: words(r), ...world.now() };
  };
  return world;
}
const ended = ({ exitCode, sends, attempt, groups }) => ({ exitCode, sends, pending: !!attempt, groups });

for (const [kind, K] of Object.entries(KINDS)) {
  for (const change of Object.keys(NEXT)) {
    test(`a refused ${kind} whose entry is ${change}: one command goes on, and nothing is made twice`, async (t) => {
      const world = await afterFirst(t, kind, 'refused');
      assert.notEqual(world.first.exitCode, 0);
      assert.ok(world.first.attempt, 'the first build leaves the attempt');
      let next = await world.build(change);
      const stopsAtDraft = K.drafts && change !== 'taken out' && !(kind === 'dashboard' && change === 'left');
      if (stopsAtDraft) {
        // The one file is named, and deleting it is all that is asked.
        assert.notEqual(next.exitCode, 0);
        assert.equal(next.sends, 0);
        assert.ok(next.words.includes(world.file()), next.words.slice(0, 1500));
        assert.match(next.words, /a fresh read shows that nothing of it exists in the environment/);
        assert.match(next.words, /run the same command again/);
        assert.ok(fs.existsSync(world.file()), 'a build removes no draft');
        fs.unlinkSync(world.file());
        next = await world.build(change);
      }
      const made = change === 'taken out' ? 0 : 1;
      assert.deepEqual(ended(next), { exitCode: 0, sends: made, pending: false, groups: made }, next.words.slice(0, 1500));
      if (change === 'taken out') {
        assert.match(next.words, /The spec no longer has it, so nothing more is done for it/);
        if (K.drafts) assert.ok(next.words.includes(world.file()) && fs.existsSync(world.file()), 'its draft is named and kept');
      }
      const after = await world.build(change);
      assert.deepEqual(ended(after), { exitCode: 0, sends: 0, pending: false, groups: made }, `and the build after it has nothing to do: ${after.words.slice(0, 1500)}`);
    });
  }

  for (const how of Object.keys(FIRST).filter((x) => x.startsWith('lost'))) {
    test(`a ${kind} whose create was ${how}, keeps its protection`, async (t) => {
      const world = await afterFirst(t, kind, how);
      const { attempt } = world.first;
      if (K.set === 'workflows' && /publish/.test(how)) assert.ok(world.publishRefused, 'its table was published after it');
      if (!attempt) return assert.equal(how, 'lost, and carried out', 'only a row that is there settles in the build itself');
      const next = await world.build('taken out');
      assert.equal(next.sends, 0, 'no second create');
      assert.doesNotMatch(next.words, /Dataverse refused the create/);
      if (how !== 'lost, and carried out') assert.deepEqual([next.attempt && next.attempt.token, next.exitCode === 0], [attempt.token, false], next.words.slice(0, 1500));
    });
  }

  test(`a ${kind} that was refused and saved all the same is not made a second time`, async (t) => {
    const world = await afterFirst(t, kind, 'refused, and saved all the same');
    if (world.first.attempt) world.file = null;
    // An unchanged form is the one that sends its create again, under the same id, as 2.32.0 does: Dataverse refuses the second.
    for (const change of [...(kind === 'form' ? [] : ['left']), 'corrected', 'taken out']) {
      const next = await world.build(change);
      assert.equal(next.sends, 0, change);
      assert.doesNotMatch(next.words, /nothing of it exists/);
    }
  });

  test(`a refused ${kind}: a read that finds a row, or does not say that none is there, keeps the attempt`, async (t) => {
    const world = await afterFirst(t, kind, 'refused');
    const { token, root } = world.first.attempt;
    const byId = (url) => url.includes(`/${K.set}(${root.id})`);
    const byName = (url) => /[?&]\$filter=/.test(url);
    const absent = { code: '0x80040217', message: 'It does not exist' };
    const reads = {
      'by id, no right to read': [byId, json(403, { error: { code: '0x80040220', message: 'No access' } })],
      'by id, a 404 that is not Dataverse’s': [byId, { statusCode: 404, headers: {}, body: '<html>Not found</html>' }],
      'by name, a row': [byName, json(200, { value: [{}] })],
      'by name, an empty page that says there is more': [byName, json(200, { value: [], '@Microsoft.Dynamics.CRM.morerecords': true })],
      'by name, an error beside an empty list': [byName, json(200, { value: [], error: absent })],
      'by name, an empty page with an empty link to a next one': [byName, json(200, { value: [], '@odata.nextLink': '' })],
      'by name, an empty page that counts rows': [byName, json(200, { value: [], '@odata.count': 1 })],
      'by name, an error in capitals beside an empty list': [byName, json(200, { value: [], Error: absent })],
      'by id, a code that is no text': [byId, json(404, { error: { code: 2147746327, message: 'It does not exist' } })],
      'by name, no right to read': [byName, json(403, { error: { code: '0x80040220', message: 'No access' } })],
      // The published layer alone: what was published is there, though the saved layer has nothing.
      ...(K.set === 'workflows' ? {} : { 'by id, a row in the published layer alone': [(url) => byId(url) && !url.includes('RetrieveUnpublished'), json(200, {})] }),
    };
    for (const [what, [meets, answer]] of Object.entries(reads)) {
      let met = 0;
      world.read = (url) => { if (!meets(url)) return null; met += 1; return answer; };
      const next = await world.build('taken out');
      assert.ok(met > 0, `${what}: asked`);
      assert.deepEqual([next.attempt && next.attempt.token, next.sends, next.exitCode === 0], [token, 0, false], what);
    }
    world.read = () => null;
    assert.deepEqual(ended(await world.build('taken out')), { exitCode: 0, sends: 0, pending: false, groups: 0 }, 'and with plain answers it goes on');
    const layers = world.strong.filter((url) => byId(url) || byName(url)).map((url) => url.includes('RetrieveUnpublished'));
    assert.deepEqual(layers.slice(0, 4), K.set === 'workflows' ? layers.slice(0, 4).map(() => false) : [true, false, true, false]);
  });
}

// The store of a rule, flow or dashboard whose create an older version had refused: it counted the publish after it as well, so its record does not say which of the two
// requests was refused (the same record is left by a create whose answer was lost, and a refused publish).
// `said`: the create's own effect says that it was not carried out, as 2.32.0 leaves it where Dataverse answered that it could not host the rule.
const older = (folder, said = false) => {
  const file = fs.readdirSync(folder.workspaceDir).filter((name) => /^managed-bindings\..+\.json$/.test(name)).map((name) => path.join(folder.workspaceDir, name))[0];
  const store = JSON.parse(fs.readFileSync(file, 'utf8'));
  store.attempts[0].sendWindow = { possible: store.attempts[0].family === 'dashboard' ? 1 : 5, notStarted: 1, epoch: 1 }; // as 2.32.0 was seen to leave it
  if (said) Object.assign(store.workflowEffects[0], { state: 'definitely-unsent', dispatchToken: null });
  fs.writeFileSync(file, JSON.stringify(store, null, 2));
};
// The next build, and, where it stops at a local draft, the one after its file is deleted as the stop says.
async function followed(world, change) {
  const next = await world.build(change);
  if (next.exitCode === 0 || !world.K.drafts || !next.words.includes(`delete the file ${world.file()}`)) return next;
  assert.equal(next.sends, 0);
  assert.doesNotMatch(next.words, /--authorize/, 'no other way is printed beside it');
  fs.unlinkSync(world.file());
  return world.build(change);
}
for (const [kind, K] of Object.entries(KINDS)) for (const back of ['left', 'corrected']) {
  test(`a refused ${kind} that was taken out of the spec and is put back (${back}): where its draft is in the way, the stop names that one file, and following it goes on`, async (t) => {
    const world = await afterFirst(t, kind, 'refused');
    assert.equal((await world.build('taken out')).exitCode, 0);
    let next = await world.build(back);
    if (K.drafts) {
      assert.deepEqual([next.exitCode === 0, next.sends], [false, 0]);
      assert.ok(next.words.includes(`delete the file ${world.file()}`), next.words.slice(0, 2500));
      assert.match(next.words, /run the same command again/);
      assert.doesNotMatch(next.words, /--authorize/);
      fs.unlinkSync(world.file());
      next = await world.build(back);
    }
    assert.deepEqual(ended(next), { exitCode: 0, sends: 1, pending: false, groups: 1 }, next.words.slice(0, 2500));
    assert.deepEqual(ended(await world.build(back)), { exitCode: 0, sends: 0, pending: false, groups: 1 });
  });
}
// The SDK keeps a record of what it last fetched beside a copy (.metadata/<kind>/<id>.meta.json and .baseline.json), which outlives the copy's file.
for (const kind of ['dashboard', 'view', 'chart']) for (const how of ['made', 'refused']) {
  test(`a ${kind} (${how} at first) whose local copy somebody edited: the stop names its one file, and following it goes on with the environment's`, async (t) => {
    const world = await afterFirst(t, kind, how);
    if (how === 'refused') await followed(world, 'left');
    else assert.deepEqual(ended(world.first), { exitCode: 0, sends: 1, pending: false, groups: 1 }, world.first.words.slice(0, 2500));
    const before = fs.readFileSync(world.file(), 'utf8');
    fs.writeFileSync(world.file(), JSON.stringify({ ...JSON.parse(before), description: 'somebody was here' }));
    for (let again = 0; again < 2; again += 1) {
      const held = await world.build('left');
      assert.deepEqual([held.exitCode === 0, held.sends], [false, 0]);
      assert.ok(held.words.includes(`delete the file ${world.file()}, then run the same command again`), held.words.slice(0, 2500));
      assert.match(fs.readFileSync(world.file(), 'utf8'), /somebody was here/, 'the edit is kept');
    }
    fs.unlinkSync(world.file());
    const next = await world.build('left');
    assert.deepEqual(ended(next), { exitCode: 0, sends: 0, pending: false, groups: 1 }, next.words.slice(0, 2500));
    assert.doesNotMatch(fs.readFileSync(world.file(), 'utf8'), /somebody was here/);
    assert.deepEqual(ended(await world.build('left')), { exitCode: 0, sends: 0, pending: false, groups: 1 });
  });
}
for (const kind of ['dashboard', 'view', 'chart']) for (const row of ['there', 'deleted']) {
  test(`a ${kind} (${row}) whose local copy somebody edited, where the record that it is this build's own is gone: what has to be deleted is named in one go, and then the copy is no longer in the way`, async (t) => {
    const world = await afterFirst(t, kind, 'made');
    const file = world.file();
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), description: 'somebody was here' }));
    for (const name of fs.readdirSync(world.folder.workspaceDir).filter((n) => /^managed-bindings\./.test(n))) fs.rmSync(path.join(world.folder.workspaceDir, name));
    if (row === 'deleted') await world.remove(world.first.root);
    // A dashboard found by its name has a row, so its record in the SDK can stay. A create over that record would be sent as an update.
    const whole = !(kind === 'dashboard' && row === 'there');
    const files = [file, ...['meta', 'baseline'].map((part) => path.join(world.folder.workspaceDir, '.metadata', world.K.drafts, `${world.first.root}.${part}.json`))];
    const words = `${whole ? `delete these files, as far as they are there: ${files.join(', ')}` : `delete the file ${file}`}, then run the same command again`;
    let held = await world.build('left');
    assert.ok(held.words.includes(words), held.words.slice(0, 2500));
    assert.equal(held.sends, 0);
    fs.unlinkSync(file);
    if (whole) {
      held = await world.build('left');
      assert.ok(held.words.includes(words), `with the copy alone deleted it names them still: ${held.words.slice(0, 2500)}`);
      assert.equal(held.sends, 0);
      for (const name of files.slice(1)) fs.unlinkSync(name);
    }
    held = await world.build('left');
    if (row === 'deleted') return assert.deepEqual(ended(held), { exitCode: 0, sends: 1, pending: false, groups: 1 }, held.words.slice(0, 2500));
    assert.doesNotMatch(held.words, /local copy|workspace copy/);
    assert.match(held.words, kind === 'dashboard' ? /adopt it/ : new RegExp(`adopt:${kind}:`), 'what is left is whose the row is');
    assert.equal(held.sends, 0);
  });
}
for (const kind of ['rule', 'bpf', 'dashboard']) {
  for (const change of ['plain', 'declared under another key']) {
    if (kind === 'bpf' && change !== 'plain') continue; // a flow takes no key
    test(`a refused ${kind} that an older version left, whose entry is now ${change}: it is not made under another id, and putting it back goes on`, async (t) => {
      const world = await afterFirst(t, kind, 'refused');
      older(world.folder);
      const { token, root } = world.first.attempt;
      const held = await world.build(change);
      assert.deepEqual([held.attempt && held.attempt.token, held.sends, held.exitCode === 0], [token, 0, false], held.words.slice(0, 1500));
      assert.match(held.words, change === 'plain' ? /Put its (business(Rules|ProcessFlows)\[\] )?entry back (with reconcile|as "reconcile":) "declared"/ : /Put its entry back as "reconcile": "declared" under the key it had, run the build again, and keep that key/);
      const back = await followed(world, 'declared again');
      assert.deepEqual(ended(back), { exitCode: 0, sends: 1, pending: false, groups: 1 }, back.words.slice(0, 1500));
      assert.equal(back.root, root.id, 'under the id of the refused create');
      if (change === 'plain') return;
      // As the stop says: what is made stays under its key. Another one stops the build and makes nothing, and the old one goes on.
      const moved = await world.build(change);
      assert.deepEqual([moved.exitCode === 0, moved.sends], [false, 0], moved.words.slice(0, 1500));
      assert.deepEqual(ended(await world.build('declared again')), { exitCode: 0, sends: 0, pending: false, groups: 1 });
    });
  }
  for (const said of kind === 'dashboard' ? [false] : [false, true]) for (const change of ['left', 'corrected', 'taken out', ...(said ? ['plain'] : [])]) {
    test(`a refused ${kind} that an older version left${said ? ', whose effect says so' : ''}, whose entry is ${change}: one command goes on`, async (t) => {
      const world = await afterFirst(t, kind, 'refused');
      older(world.folder, said);
      const made = change === 'taken out' ? 0 : 1;
      const next = await followed(world, change);
      assert.deepEqual(ended(next), { exitCode: 0, sends: made, pending: false, groups: change === 'plain' ? 0 : made }, next.words.slice(0, 1500));
      if (next.groups) assert.equal(next.root, world.first.attempt.root.id, 'under the same id');
    });
  }
  test(`a refused ${kind} whose entry is now plain is made once, by the record of this version`, async (t) => {
    const world = await afterFirst(t, kind, 'refused');
    assert.deepEqual(world.first.attempt.sendWindow, { possible: 0, notStarted: 1, epoch: 1 }, 'the publish after it is not counted');
    const next = await world.build('plain');
    assert.deepEqual(ended(next), { exitCode: 0, sends: 1, pending: false, groups: 0 }, next.words.slice(0, 1500));
  });
  if (kind !== 'dashboard') test(`a ${kind} whose create a proxy answered: nothing says that a correction is enough, and the next build keeps it`, async (t) => {
    const world = await afterFirst(t, kind, 'answered 400 by a proxy');
    assert.match(world.first.words, /That answer does not prove the create never started, so it is not sent again from this attempt/);
    assert.doesNotMatch(world.first.words, /Correct the entry/);
    const next = await world.build('corrected');
    assert.deepEqual([next.attempt && next.attempt.token, next.sends, next.exitCode === 0], [world.first.attempt.token, 0, false]);
    assert.doesNotMatch(next.words, /Correct the entry/);
  });
  test(`a refused ${kind}: the stop says what to do, and doing it goes on`, async (t) => {
    const world = await afterFirst(t, kind, 'refused');
    assert.match(world.first.words, /Correct the entry, or take it out of the spec, and run the build again/);
    assert.equal((await followed(world, 'corrected')).exitCode, 0);
  });
}

test('a dashboard create is called refused only where the answer itself was a refusal: a 5xx, or no answer, says nothing of that', () => {
  const { rateLimitedWords } = require('../../../../../../plugins/model-apps/engine/features/dashboards/dashboard-create-reopen.js');
  const ID = '0d0d0d0d-1111-4111-8111-111111111111';
  // A record that proves the create unsent, as after a refusal: what failed now need not be that create.
  const pending = { family: 'dashboard', key: 'board', token: 't', baseGeneration: null, phase: 'sending', root: { id: ID }, expected: { baseObservation: null, baseProofSha256: null }, savedObservation: null,
    sendWindow: { possible: 0, notStarted: 1, epoch: 1 }, dashboardCreate: { rootId: ID, draftSha256: 'a'.repeat(64), dispatchToken: 'd', sendEpoch: 1, acknowledged: false } };
  const said = (failure) => rateLimitedWords(failure, 'board', ID, pending, []);
  for (const failure of [Object.assign(new Error('Server error'), { statusCode: 500 }), new Error('socket hang up'), undefined]) assert.equal(said(failure), null, String(failure));
  const refused = said(Object.assign(new Error('The label is not set'), { statusCode: 400 }));
  assert.equal(refused.refused, true);
  assert.match(refused.words, /^Dataverse refused the create of dashboard 'board' \(The label is not set\)\. Correct the entry, or take it out of the spec, and run the build again/);
});
