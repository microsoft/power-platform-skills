'use strict'; // @test area=features layer=root kind=behaviour
// The shared answers to the all-tables privilege read (helpers/privilege-map-cases.js) at the send: the write boundary reads the map
// again immediately before each privilege action (engine/build/writer/grant-boundary.js), and holds that fresh answer to the rules
// admission holds its own to (engine/tests/app-build-grant-admission.test.js runs the same table there). These run the real vendored SDK
// over the stateful fake environment (helpers/direct-writer-route.js); what was physically sent is what reached the fake.
//   - a refused answer: admission read the map unchanged and admitted the grant; only the boundary's fresh answer is rewritten. The run
//     stops incomplete, the privilege action is not sent, and no membership or solution/app write for the role follows. Earlier writes are
//     not asserted to have been undone.
//   - an accepted answer replaces both map responses. The accepted action carries both expected Read IDs: the granted table and appmodule.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { directWriterRoute, writesOf } = require('../helpers/direct-writer-route.js');
const { CASES, PADDED_SOURCE_CASES, padOwnRead } = require('../helpers/privilege-map-cases.js');

const TEAM = 'aaaaaaaa-0000-4000-8000-00000000000a';
const REFUSED = 'ROLE_GRANT_UNAUTHORIZED';
const PARTIAL = 'The refused request was not sent. An earlier role create, privilege replacement or individual membership add may already have succeeded. Remaining operations were withheld; the run is incomplete.';
const KEY = 'grant:role:dispatcher@root/new_ticket/read=user';
const WORDING = {
  incomplete: "The tables the privilege 'prvReadnew_ticket' applies to could not be read completely, so this build will not grant it.",
  mismatch: "The privilege 'prvReadnew_ticket' of 'new_ticket' does not read back as applying to 'new_ticket', so this build will not grant it.",
};
// Every table's privileges, the one read that says which tables each privilege applies to (decoded URL).
const ALL_TABLES = /\/EntityDefinitions\?\$select=LogicalName,Privileges$/;
const OWN = /^(new_ticket|new_note|appmodule)$/i;

const table = (schemaName, displayName) => ({ schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: `${schemaName}name`, displayName: 'Name' } });
// Two tables an earlier run made; this run's persona Dispatcher reads new_ticket (so its grant needs its key) and is given to one team.
const spec = (personas) => ({
  solution: { uniqueName: 'GA', displayName: 'GA', publisherPrefix: 'new' },
  app: { name: 'GA App', description: 'd' },
  entities: [table('new_ticket', 'Ticket'), table('new_note', 'Note')],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'R', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
  ...(personas ? { personas } : {}),
});
const PERSONA = [{ persona: 'Dispatcher', jobs: [{ name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read'] }] }], assignTo: { teams: [TEAM] } }];
const haltOf = (run) => run.error || (run.result && !run.result.ok ? run.result : undefined);
const messageOf = (run) => String((haltOf(run) && (haltOf(run).message || haltOf(run).error)) || (run.refusal && run.refusal.message) || '');

// `rewriteFrom`: 'security' rewrites only the reads the security phase makes after admission (the write boundary's); 'admission' every one.
// `ownTable` rewrites new_ticket's own definition as admission and the write boundary each read it to check the map against, e.g.
//   GET EntityDefinitions(LogicalName='new_ticket')?$select=LogicalName,MetadataId,Privileges
//   GET EntityDefinitions?$select=LogicalName,MetadataId,Privileges&$filter=LogicalName eq 'new_ticket' or LogicalName eq 'appmodule'
// and not the SDK's own read of the privileges it compiles (`?$select=LogicalName,Privileges`, which holds every id to a GUID itself).
const OWN_DEFINITION = /\/EntityDefinitions(\(LogicalName='new_ticket'\)\?\$select=LogicalName,MetadataId,Privileges$|\?\$select=LogicalName,MetadataId,Privileges&\$filter=.*'new_ticket')/;
async function run(rewrite, rewriteFrom, { ownTable } = {}) {
  let security = false;
  let admitted = false;
  const hits = { admission: 0, boundary: 0 };
  const r = directWriterRoute({
    failing: { provision: { withTransport: (real) => (wrap) => { security = true; return real(wrap); } } },
    transport: (request) => async (req) => {
      const res = await request(req);
      if (ownTable && admitted && req.method === 'GET' && OWN_DEFINITION.test(decodeURIComponent(req.url))) {
        const body = JSON.parse(res.body);
        return { ...res, body: JSON.stringify(Array.isArray(body.value) ? { ...body, value: body.value.map((row) => (row.LogicalName === 'new_ticket' ? ownTable(row) : row)) } : ownTable(body)) };
      }
      if (!(admitted && req.method === 'GET' && ALL_TABLES.test(decodeURIComponent(req.url)))) return res;
      hits[security ? 'boundary' : 'admission'] += 1;
      if (rewriteFrom === 'security' && !security) return res;
      const body = JSON.parse(res.body);
      const unrelated = body.value.find((row) => !OWN.test(row.LogicalName)).LogicalName.toLowerCase();
      return { ...res, body: JSON.stringify(rewrite(body, { granted: 'new_ticket', unrelated })) };
    },
  });
  r.org.seedRow('teams', { teamid: TEAM, name: 'Team A', _businessunitid_value: r.org.IDS.businessUnit });
  const made = await r.apply(spec(), { phases: ['solution', 'data-model'] });
  assert.equal(made.result && made.result.ok, true, messageOf(made));
  admitted = true;
  const sent = await r.apply(spec(PERSONA), { phases: ['security'], authorize: [KEY], emit: () => {}, warn: () => {} });
  return { r, run: sent, hits };
}
const privilegeActions = (sent) => writesOf(sent).filter((w) => /PrivilegesRole$/.test(w));
const memberships = (sent) => writesOf(sent).filter((w) => /_association\/\$ref$/.test(w));
// The role's place in the solution or the app, sent after its privileges and memberships.
const downstream = (r, sent) => { const ids = r.org.find('roles', (x) => x.name === 'Dispatcher').map((x) => x.roleid.toLowerCase()); return sent.filter((q) => q.method === 'POST' && (q.path === '/AddSolutionComponent' || q.path === '/AddAppComponents') && ids.some((id) => JSON.stringify(q.body || '').toLowerCase().includes(id))); };

// `ownTable`: new_ticket's own definition gives its read id with surrounding spaces; compared trimmed, it is refused with the
// source-mismatch sentence wherever its unpadded twin is, and accepted where its unpadded twin is.
const RUNS = [
  ...CASES.map((c) => ({ c, label: `${c.control} at the send: ${c.what}` })),
  ...PADDED_SOURCE_CASES.map((c) => ({ c, ownTable: padOwnRead, label: `${c.control} at the send: ${c.what}, the granted table's own definition giving its read id with surrounding spaces,` })),
];
for (const { c, ownTable, label } of RUNS) {
  if (c.expect === 'accept') {
    test(`${label} is accepted, and the grant is sent with the granted table's read`, async () => {
      const { r, run: sent, hits } = await run(c.rewrite, 'admission', { ownTable });
      assert.equal(sent.result && sent.result.ok, true, messageOf(sent));
      assert.deepEqual(hits, { admission: 1, boundary: 1 }, 'admission and the boundary each read the map once');
      const actions = sent.sent.filter((q) => q.method === 'POST' && /PrivilegesRole$/.test(q.path));
      assert.equal(actions.length, 1, privilegeActions(sent.sent).join('\n'));
      const readOfTable = (name) => r.org.metadata.tables.get(name).Privileges.find((p) => p.PrivilegeType === 'Read').PrivilegeId.toLowerCase();
      // The persona's read of its table, then the read of the app it opens (appmodule) its app access adds.
      assert.deepEqual(actions[0].body.Privileges.map((p) => p.PrivilegeId.toLowerCase()), [readOfTable('new_ticket'), readOfTable('appmodule')]);
      assert.equal(memberships(sent.sent).length, 1, 'the membership followed');
    });
  } else {
    test(`${label} is refused, and the privilege action is not sent`, async () => {
      const { r, run: sent, hits } = await run(c.rewrite, 'security', { ownTable });
      assert.equal((haltOf(sent) || {}).code, REFUSED, messageOf(sent));
      assert.ok(messageOf(sent).includes(PARTIAL), messageOf(sent));
      assert.ok(messageOf(sent).includes(WORDING[c.expect]), messageOf(sent));
      assert.deepEqual(hits, { admission: 1, boundary: 1 }, 'admission read the map unchanged; the boundary read it once and followed nothing');
      assert.deepEqual(privilegeActions(sent.sent), []);
      assert.deepEqual(memberships(sent.sent), []);
      assert.deepEqual(downstream(r, sent.sent), []);
    });
  }
}
