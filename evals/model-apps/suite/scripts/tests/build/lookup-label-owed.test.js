'use strict'; // @test area=build layer=entry kind=behaviour
// A lookup column an older build labelled with its table's logical name is relabelled on a rebuild, and its table published (engine/features/tables/lookup-label-repair.js). Where that publish does
// not go through, the next run would find the new label and have nothing to repair: so the old text is put back, the repair is made once more before the app, and a run that ends without it is not
// complete. Whole builds over the real vendored SDK, on the stateful fake Dataverse.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { publishRelabelled } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'lookup-label-repair.js'));

const LIMIT = { timeout: 240000 };
const pathOf = (r) => decodeURIComponent(r.url).replace(/^.*\/api\/data\/v9\.\d/, '');
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const NO = json(400, { error: { code: '0x80040220', message: 'Refused (test)' } });
const BUSY = json(503, { error: { code: '0x80040216', message: 'Try again later (test)' } });
const COLUMN = 'contoso_projectid';
const [OLD, NEW] = ['contoso_project', 'Project'];
// The child table carries nothing in this spec that another step publishes it for, as a downloaded spec's may.
const spec = (displayName) => {
  const one = kitchenSinkSpec();
  for (const entity of one.entities) { delete entity.vectorIcon; entity.enrichDefaultViews = false; }
  for (const form of one.forms) { delete form.subgrids; delete form.securityRoles; }
  one.forms = one.forms.filter((form) => form.entity !== 'contoso_task');
  one.views = one.views.filter((view) => view.entity !== 'contoso_task');
  const { lookup } = one.relationships[0];
  if (displayName) lookup.displayName = displayName; else delete lookup.displayName;
  return one;
};

/** An app whose lookup has the old label. `build(spec, { publish, put, flag })`: `publish(n)` and `put(n)` may answer the n-th publish of the child table and the n-th change of the column. */
async function world() {
  const org = createLifecycleOrg();
  const state = { live: null };
  const label = async () => {
    const answer = await org.request({ method: 'GET', url: `${org.API}/EntityDefinitions(LogicalName='contoso_task')/Attributes?$select=LogicalName,DisplayName&$filter=LogicalName eq '${COLUMN}'`, headers: {} });
    return JSON.parse(answer.body).value[0].DisplayName.LocalizedLabels.map((one) => one.Label).join('|');
  };
  const request = async (req) => {
    const at = pathOf(req).toLowerCase();
    if (req.method === 'PUT' && String(JSON.parse(req.body).LogicalName).toLowerCase() === COLUMN && state.put) {
      const refused = state.put(state.puts += 1);
      if (refused) return refused;
      const answer = await org.request(req);
      state.log.push(`label ${await label()}`);
      return answer;
    }
    if (req.method === 'POST' && at === '/publishxml' && state.publish) {
      const xml = String(JSON.parse(req.body).ParameterXml);
      if (xml.includes('<entity>contoso_task</entity>')) {
        const refused = state.publish(state.publishes += 1);
        state.log.push(refused ? 'publish refused' : 'publish taken');
        if (refused) return refused;
        state.live = await label();
      } else if (xml.includes('<appmodule>')) state.log.push('app');
    }
    return org.request(req);
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('label-owed-'));
  const build = async (what, { publish = () => null, put = () => null, flag = true } = {}) => {
    Object.assign(state, { publish, put, publishes: 0, puts: 0, log: [] });
    const { result } = await harness.build(what, { authorize: KITCHEN_SINK_GRANT_KEYS, verify: false, publish: flag }).catch((stop) => ({ result: { ok: false, error: stop.message, code: stop.code } }));
    return { ok: result.ok, code: result.code, message: String(result.error || (result.errors || []).map((e) => e.message || e).join(' ')), log: state.log, label: await label(), live: state.live };
  };
  const first = await build(spec(OLD));
  assert.deepEqual([first.ok, first.label], [true, OLD], first.message);
  return build;
}
const untilApp = (log) => log.slice(0, log.indexOf('app'));

test('a repair whose publish is taken is the label and its publish, once, and nothing more', LIMIT, async () => {
  const build = await world();
  const r = await build(spec());
  assert.deepEqual([r.ok, r.label, r.live], [true, NEW, NEW], r.message);
  assert.deepEqual(r.log.slice(0, 2), [`label ${NEW}`, 'publish taken']);
  assert.equal(r.log.filter((line) => line.startsWith('label')).length, 1);
});

test('refused once: the old label is put back, and the repair is made again before the app', LIMIT, async () => {
  for (const flag of [true, false]) {
    const build = await world();
    const r = await build(spec(), { flag, publish: (n) => (n === 1 ? NO : null) });
    assert.deepEqual([r.ok, r.label, r.live], [true, NEW, NEW], r.message);
    assert.deepEqual(untilApp(r.log).slice(0, 5), [`label ${NEW}`, 'publish refused', `label ${OLD}`, `label ${NEW}`, 'publish taken']);
  }
});

test('refused again: the run is not complete and says so, with the old label saved as it is published; the same command then repairs it', LIMIT, async () => {
  const build = await world();
  const r = await build(spec(), { flag: false, publish: () => NO });
  assert.deepEqual([r.ok, r.code, r.label], [false, 'LOOKUP_LABEL_NOT_PUBLISHED', OLD], r.message);
  assert.match(r.message, /lookup 'contoso_task\.contoso_projectid': its new label "Project" was not published \(.*HTTP 400.*\), so it has its old one, "contoso_project", again\. Once the cause is cleared, run the same command again\./);
  assert.deepEqual(r.log, [`label ${NEW}`, 'publish refused', `label ${OLD}`, `label ${NEW}`, 'publish refused', `label ${OLD}`, ...r.log.slice(6)]);
  assert.ok(r.log.slice(6).length > 0 && r.log.slice(6).every((line) => line === 'app'), 'the app is written: no label waits for a publish');
  const again = await build(spec(), { flag: false });
  assert.deepEqual([again.ok, again.label, again.live], [true, NEW, NEW], again.message);
});

test('a publish that may have gone through is not sent again, and the run is not complete; the same command repairs it', LIMIT, async () => {
  const build = await world();
  const r = await build(spec(), { flag: false, publish: () => BUSY });
  assert.deepEqual([r.ok, r.code, r.label], [false, 'LOOKUP_LABEL_NOT_PUBLISHED', OLD], r.message);
  assert.match(r.message, /whether its new label "Project" was published is not confirmed \(/);
  assert.deepEqual(untilApp(r.log), [`label ${NEW}`, 'publish refused', `label ${OLD}`]);
  const again = await build(spec(), { flag: false });
  assert.deepEqual([again.ok, again.label, again.live], [true, NEW, NEW], again.message);
});

test('a label that can be neither published nor put back stops the build before the app, and says what to publish', LIMIT, async () => {
  const build = await world();
  const r = await build(spec(), { flag: false, publish: () => NO, put: (n) => (n > 1 ? NO : null) });
  assert.deepEqual([r.ok, r.code, r.label], [false, 'lookup-label-unpublished', NEW], r.message);
  assert.match(r.message, /its new label "Project" is saved and not published \(.*\), and its old one could not be put back \(.*\)\. Publish table contoso_task in Power Apps, then run the same command again\. The app was not written/);
  assert.ok(!r.log.includes('app'), r.log.join());
});

test('a label somebody else has changed meanwhile is theirs: it is neither put back nor set again', async () => {
  const [changes, publishes] = [[], []];
  const labels = { a: 'New', b: 'New' };
  const shown = (name) => ({ LogicalName: name, DisplayName: { LocalizedLabels: [{ Label: labels[name], LanguageCode: 1033 }] } });
  const client = {
    get: async (at) => ({ status: 200, body: { value: ['a', 'b'].filter((name) => decodeURIComponent(at).includes(`'${name}'`)).map(shown) } }),
    post: async (at, body) => { publishes.push(body.ParameterXml); labels.b = 'Theirs'; return { status: 403, body: { error: { code: '0x80040220', message: 'no' } } }; },
  };
  const sdk = { updateColumn: async (child, column, { displayName }) => { changes.push(`${column} ${displayName}`); labels[column] = displayName; } };
  const left = await publishRelabelled(['a', 'b'].map((column) => ({ child: 't_child', column, key: column, from: 'old', to: 'New' })), ['t_child'], { sdk, client, languageCode: 1033, lookupLabels: {}, keep: true });
  const incomplete = [];
  await left.beforeApp();
  await left.settle((entry) => incomplete.push(entry.message));
  assert.deepEqual([changes, publishes.length, labels.b, incomplete.length], [['a old', 'a New', 'a old'], 2, 'Theirs', 1]);
});
