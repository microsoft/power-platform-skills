'use strict'; // @test area=build layer=entry kind=behaviour
// A declared create that Dataverse refused must not stop every later build (engine/build/writer/refused-creates.js). All of it through the build command:
// the first build is refused, and then the maker leaves the entry as it was, corrects it, or takes it out of the spec. The other half is what must stay:
// a create whose answer was lost, a row that is there after all, and a read that does not say so all keep the attempt and never send a second create.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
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
    spec: () => org.spec({ ...stable, dashboards: [{ name: 'Status board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }] }),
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
  refused: async () => REFUSED,
  'refused, and saved all the same': async (carry) => { await carry(); return REFUSED; },
  'lost, and never carried out': async () => { throw lost(); },
  'lost, never carried out, and the publish after it refused': async () => { throw lost(); },
  'lost, and carried out': async (carry) => { await carry(); throw lost(); },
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
    const store = bindingStore(folder);
    return { attempt: store.attempts.find((a) => a.family === kind) || null, groups: store.groups.filter((g) => g.family === kind).length };
  };
  const words = (r) => [r.settled.thrown && r.settled.thrown.message, JSON.stringify(r.run.printed.payload || {}), r.run.cli.stderrText()].join('\n').replaceAll('\\\\', '\\');
  const started = await mainRun(t, K.spec(), { orgOf, answer });
  first = false;
  world.folder = started.folder;
  world.now = () => at(started.folder);
  world.first = { exitCode: started.settled.exitCode, sends: world.sends, ...world.now() };
  world.file = () => require('node:path').join(started.folder.workspaceDir, K.drafts, `${world.first.attempt.root.id}.json`);
  // The same command, with the spec changed in this way.
  world.build = async (change) => {
    const spec = K.spec();
    NEXT[change](spec, K);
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
    for (const change of ['corrected', 'taken out']) {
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
