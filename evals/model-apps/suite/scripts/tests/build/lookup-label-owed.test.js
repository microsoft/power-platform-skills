'use strict'; // @test area=build layer=entry kind=behaviour
// A lookup column an older build labelled with its table's logical name is relabelled on a rebuild, and its table published (engine/features/tables/entity-provision.js). Where that publish is
// refused the new label stays, for a label that is saved is shown before it is published: the table is published again before the app, and a run that ends without it is not complete
// (engine/build/writer/refused-tables.js). Whole builds over the real vendored SDK, on the stateful fake Dataverse.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { STAGES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');

const LIMIT = { timeout: 240000 };
const pathOf = (r) => decodeURIComponent(r.url).replace(/^.*\/api\/data\/v9\.\d/, '');
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const NO = json(400, { error: { code: '0x80040220', message: 'Refused (test)' } });
const BUSY = json(503, { error: { code: '0x80040216', message: 'Try again later (test)' } });
const COLUMN = 'contoso_projectid';
const [OLD, NEW] = ['contoso_project', 'Project'];
// The child table carries nothing in this spec that another step publishes it for, as a downloaded spec's may.
const spec = (displayName, { view = false } = {}) => {
  const one = kitchenSinkSpec();
  for (const entity of one.entities) { delete entity.vectorIcon; entity.enrichDefaultViews = false; }
  for (const form of one.forms) { delete form.subgrids; delete form.securityRoles; }
  one.forms = one.forms.filter((form) => form.entity !== 'contoso_task');
  if (!view) one.views = one.views.filter((v) => v.entity !== 'contoso_task');
  const { lookup } = one.relationships[0];
  if (displayName) lookup.displayName = displayName; else delete lookup.displayName;
  return one;
};

/** An app whose lookup has the old label. `build(spec, { publish, meet, flag })`: `publish(n)` may answer the n-th publish of the child table, and `meet(at, method)` any request. */
async function world() {
  const org = createLifecycleOrg();
  const state = { live: null };
  const label = async () => {
    const answer = await org.request({ method: 'GET', url: `${org.API}/EntityDefinitions(LogicalName='contoso_task')/Attributes?$select=LogicalName,DisplayName&$filter=LogicalName eq '${COLUMN}'`, headers: {} });
    return JSON.parse(answer.body).value[0].DisplayName.LocalizedLabels.map((one) => one.Label).join('|');
  };
  const request = async (req) => {
    const at = pathOf(req).toLowerCase();
    const met = state.meet && state.meet(at, req.method);
    if (met) return met;
    if (req.method === 'PUT' && String(JSON.parse(req.body).LogicalName).toLowerCase() === COLUMN) {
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
  const build = async (what, { publish = () => null, meet = null, flag = true, phases } = {}) => {
    Object.assign(state, { publish, meet, publishes: 0, log: [] });
    const { result } = await harness.build(what, { authorize: KITCHEN_SINK_GRANT_KEYS, verify: false, publish: flag, ...(phases ? { phases } : {}) }).catch((stop) => ({ result: { ok: false, error: stop.message, code: stop.code } }));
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

test('refused once: the new label stays, and its table is published again before the app', LIMIT, async () => {
  for (const flag of [true, false]) {
    const build = await world();
    const r = await build(spec(), { flag, publish: (n) => (n === 1 ? NO : null) });
    assert.deepEqual([r.ok, r.label, r.live], [true, NEW, NEW], r.message);
    assert.deepEqual(untilApp(r.log).slice(0, 3), [`label ${NEW}`, 'publish refused', 'publish taken']);
    assert.equal(r.log.filter((line) => line.startsWith('label')).length, 1);
  }
});

// The table has no view or form in the spec, so a run without --publish has no reason to publish it: with --publish it is published as one the app has a form of. So is a label an earlier
// release saved and left unpublished.
test('refused every time: the new label stays, the run is not complete and says what publishes it, and that does', LIMIT, async () => {
  const build = await world();
  const r = await build(spec(), { flag: false, publish: () => NO });
  assert.deepEqual([r.ok, r.code, r.label, r.live], [false, 'LOOKUP_LABEL_NOT_PUBLISHED', NEW, OLD], r.message);
  assert.match(r.message, /table contoso_task: the new label of lookup 'contoso_task\.contoso_projectid' is saved and may already be shown, but the publish of the table was refused \(.*HTTP 400.*\)\. Once the cause is cleared, run the same command again with --publish, or publish table contoso_task in Power Apps\./);
  assert.equal(r.log.filter((line) => line.startsWith('label')).length, 1);
  const without = await build(spec(), { flag: false });
  assert.deepEqual([without.ok, without.log.includes('publish taken'), without.live], [true, false, OLD], without.message);
  const again = await build(spec());
  assert.deepEqual([again.ok, untilApp(again.log), again.live], [true, ['publish taken'], NEW], again.message);
});

test('refused every time, with a view of the table in the spec: the same command publishes it', LIMIT, async () => {
  const build = await world();
  const r = await build(spec(undefined, { view: true }), { flag: false, publish: () => NO });
  assert.deepEqual([r.ok, r.label, r.live], [false, NEW, OLD], r.message);
  assert.match(r.message, /Once the cause is cleared, run the same command again\b(?! with --publish)/);
  const again = await build(spec(undefined, { view: true }), { flag: false });
  assert.deepEqual([again.ok, again.label, again.live], [true, NEW, NEW], again.message);
});

// Off (the words of a whole build): the same command finds the label right, publishes nothing and is complete.
test('refused every time in a run of the tables alone: it names the whole build or Power Apps, not the same command, and the whole build publishes it', LIMIT, async () => {
  for (const view of [false, true]) {
    const build = await world();
    const wanted = spec(undefined, { view });
    const r = await build(wanted, { flag: false, phases: STAGES.data, publish: () => NO });
    assert.deepEqual([r.ok, r.code, r.label, r.live], [false, 'LOOKUP_LABEL_NOT_PUBLISHED', NEW, OLD], r.message);
    assert.match(r.message, /Once the cause is cleared, build the whole app with --publish, without --stage data, or publish table contoso_task in Power Apps\./);
    assert.doesNotMatch(r.message, /same command/);
    const whole = await build(wanted);
    assert.deepEqual([whole.ok, untilApp(whole.log).includes('publish taken'), whole.live], [true, true, NEW], whole.message);
  }
});

test('a publish that may have gone through is not sent again, and the run is not complete', LIMIT, async () => {
  const build = await world();
  const r = await build(spec(), { flag: false, publish: () => BUSY });
  assert.deepEqual([r.ok, r.code, r.label], [false, 'LOOKUP_LABEL_NOT_PUBLISHED', NEW], r.message);
  assert.match(r.message, /is saved and may already be shown, but whether the table was published is not confirmed \(/);
  assert.deepEqual(r.log.filter((line) => line !== 'app'), [`label ${NEW}`, 'publish refused']);
});

// The second attempt finds the label right, so only what the first one kept says that its table is to be published.
test('an attempt that ends after the refusal leaves the table to the next attempt of the same run', LIMIT, async () => {
  const build = await world();
  let left = 0;
  const r = await build(spec(), { flag: false, publish: (n) => { if (n > 1) return null; left = 8; return NO; }, meet: (at, method) => (method === 'GET' && at.startsWith('/savedqueries') && left > 0 && (left -= 1) >= 0 ? BUSY : null) });
  assert.deepEqual([r.ok, r.label, r.live], [true, NEW, NEW], r.message);
  assert.ok(left === 0, String(left));
});
