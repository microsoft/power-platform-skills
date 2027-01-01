'use strict'; // @test area=build layer=root kind=behaviour
// A plain dashboard (one the spec does not declare) through the real build entry on the engine route: the sealed root's own lease,
// barrier, guard and ordinary publish (helpers/plain-dashboard-root.js), with nothing stood in for. The create leaves once under its
// pin with the record `prepared`, the publish leaves once with the record `may-have-been-applied`, and only the published layer read
// back equal settles it; when the layers already agree, nothing is published.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { plainDashboardBuild, recordsIn, BOARD } = require('../helpers/plain-dashboard-root.js');

const API = /^\/api\/data\/v9\.\d/;
// Every request a plain dashboard's build is expected to make, by its shape, `id` the created dashboard's.
const expected = (id) => [
  ['GET', /^\/EntityDefinitions\(LogicalName='systemform'\)\?\$select=EntitySetName$/],
  ['GET', new RegExp(`^/systemforms\\?\\$select=formid,name&\\$filter=name eq '${BOARD}' and type eq 0$`)],
  ['POST', /^\/systemforms\?\$select=formid$/],
  ['GET', new RegExp(`^/systemforms\\(${id}\\)/Microsoft\\.Dynamics\\.CRM\\.RetrieveUnpublished\\(\\)\\?`)],
  ['GET', new RegExp(`^/systemforms\\(${id}\\)\\?\\$select=`)],
  ['POST', /^\/PublishXml$/],
  ['POST', /^\/AddSolutionComponent$/],
];
const kind = (s) => `${s.method} ${s.path.replace(API, '').replace(/[?(].*$/, '')}`;

// One build, keeping what the record read as each create and each publish reached the wire.
async function build(options = {}) {
  const at = { create: [], publish: [] };
  const where = {};
  const r = await plainDashboardBuild({
    ...options,
    before: (ctx) => { where.dir = ctx.workspaceDir; },
    hold: async (request) => {
      const p = request.path.replace(API, '');
      if (request.method === 'POST' && /^\/systemforms(\?|$)/.test(p)) at.create.push(recordsIn(where.dir));
      if (request.method === 'POST' && p === '/PublishXml') at.publish.push(recordsIn(where.dir));
      return null;
    },
  });
  const created = r.seen.filter((s) => kind(s) === 'POST /systemforms');
  const id = created.length ? JSON.parse(created[0].body).formid.toLowerCase() : null;
  const shapes = expected(id);
  const unexpected = r.seen.filter((s) => !shapes.some(([m, re]) => s.method === m && re.test(s.path.replace(API, '')))).map((s) => `${s.method} ${s.path}`);
  return { ...r, at, id, created, unexpected, kinds: r.seen.map(kind) };
}

test('an undeclared dashboard builds through the real entry: one create, one publish of it alone, one add, read back equal and settled', async () => {
  const r = await build();
  assert.deepEqual(r.errors.map((e) => e.message), [], 'the build succeeds');
  assert.equal(r.value.ok, true);
  assert.equal(r.created.length, 1, 'one physical systemforms create');
  assert.equal(r.value.created.dashboards[BOARD], r.id, 'the build answers the id it created');
  assert.match(r.at.create[0], /"state":"prepared"/, 'the record is prepared as the create reaches the wire');
  assert.match(r.at.publish[0], /"pub":"may-have-been-applied"/, 'the record is marked as the publish reaches the wire');
  assert.deepEqual(r.kinds.filter((k) => k === 'POST /PublishXml' || k === 'POST /AddSolutionComponent'), ['POST /PublishXml', 'POST /AddSolutionComponent'], 'one publish, then one solution add');
  const publish = r.seen.find((s) => kind(s) === 'POST /PublishXml');
  assert.equal(JSON.parse(publish.body).ParameterXml, `<importexportxml><dashboards><dashboard>${r.id}</dashboard></dashboards></importexportxml>`);
  const after = r.seen.slice(r.seen.indexOf(publish) + 1);
  assert.ok(after.some((s) => s.method === 'GET' && s.path.replace(API, '').startsWith(`/systemforms(${r.id})?`)), 'the published layer is read back after the publish');
  assert.doesNotMatch(recordsIn(r.workspaceDir), new RegExp(r.id), 'its record entry is retired');
  assert.deepEqual(r.barrier.withheld(), [], 'no hold left on the barrier');
  assert.deepEqual(r.unexpected, []);
});

test('an undeclared dashboard whose published layer already agrees: created and added, never published', async () => {
  const r = await build({ published: true });
  assert.deepEqual(r.errors.map((e) => e.message), [], 'the build succeeds');
  assert.equal(r.created.length, 1, 'one physical systemforms create');
  assert.equal(r.value.created.dashboards[BOARD], r.id);
  assert.deepEqual(r.kinds.filter((k) => k === 'POST /PublishXml'), [], 'no publish');
  assert.equal(r.kinds.filter((k) => k === 'POST /AddSolutionComponent').length, 1, 'one solution add');
  assert.doesNotMatch(recordsIn(r.workspaceDir), new RegExp(r.id), 'its record entry is retired');
  assert.deepEqual(r.barrier.withheld(), [], 'no hold left on the barrier');
  assert.deepEqual(r.unexpected, []);
});
