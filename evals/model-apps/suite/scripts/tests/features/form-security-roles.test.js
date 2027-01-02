'use strict'; // @test area=features layer=unit kind=behaviour
// `forms[].securityRoles` — offering a form to specific security roles. AB#6648526.
//
// This capability was documented in SKILL.md as **impossible through any API**, with detailed live
// evidence, and that documentation was correct about the platform and wrong about the conclusion.
// The roles are not a relationship — `systemform` reports
// `CanBeInManyToMany: { Value: false, CanBeChanged: false }`, declares no many-to-many relationships,
// and there is no `systemformrole` entity — so every `associateRecords` shape genuinely does fail.
// They live INSIDE `formxml`, as a `<DisplayConditions>` child of `<form>`, and the vendored SDK now
// writes them there through `setFormSecurityRoles`.
//
// Two things make this surface easy to get silently wrong, so both are pinned here:
//
//   1. ORDERING. Roles do not exist until the `security` phase (13th), and forms are built at the
//      `forms` phase (7th). Applying this in the forms phase would resolve every persona to nothing.
//   2. DIRECTION. A form with no `<DisplayConditions>` is offered to EVERY role. So declaring
//      `securityRoles` RESTRICTS a form. A typo that silently resolved to an empty role list would
//      hide the form from everyone — which is why an unresolvable persona halts rather than warns.
const test = require('node:test');
const assert = require('node:assert');

// An apply that names no app folder and no workspace gets an app folder of its own: it holds its build lease in its workspace (helpers/own-app-folder.js).
const { inOwnFolder } = require('../helpers/own-app-folder.js');
const { runSdkBuild: runSdkBuildInPlace } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const runSdkBuild = inOwnFolder(runSdkBuildInPlace);
const { makeSimpleMockSdk } = require('../helpers/mock-sdk.js');
const { directWriterRoute } = require('../helpers/direct-writer-route.js');

function specWithFormRoles(securityRoles, extra = {}) {
  return {
    solution: { uniqueName: 'FR', displayName: 'FR', publisherPrefix: 'new' },
    app: { name: 'FR App', description: 'd' },
    entities: [{
      schemaName: 'new_ticket', displayName: 'Ticket', pluralName: 'Tickets',
      primaryAttribute: { schemaName: 'new_subject', displayName: 'Subject' },
      columns: [{ schemaName: 'new_notes', displayName: 'Notes', type: 'Memo' }],
    }],
    forms: [{ entity: 'new_ticket', name: 'Main', formType: 'Main', ...(securityRoles ? { securityRoles } : {}) }],
    personas: [
      { persona: 'Dispatcher', jobs: [{ name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] },
      { persona: 'Technician', jobs: [{ name: 'Work', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] },
    ],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'R', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
    ...extra,
  };
}

// The forms phase alone, for the tests of what it does with a spec that offers no form to a role: a FULL mock SDK, its
// `setFormSecurityRoles` RECORDED rather than stubbed away. Such a spec declares no persona (`personas` is dropped), so the build
// grants nothing and needs no admission.
function provisionForRoles({ failSet } = {}) {
  const calls = [];
  const { sdk } = makeSimpleMockSdk();
  const provision = Object.create(sdk);
  // The shared mock answers EVERY queryRecords with a truthy row, which makes `resolveExistingFormId`
  // believe a form already exists and reconcile onto an id of `undefined` — every form then gets the
  // same non-id, and an assertion that two forms differ passes vacuously. Answer `systemform`
  // honestly so the forms phase takes the CREATE path and mints distinct ids.
  provision.queryRecords = async (entity) => {
    if (entity === 'solution') return [];
    if (entity === 'systemform') return [];
    return [{ publisherid: 'pub-1' }];
  };
  provision.addSolutionComponent = async () => undefined;
  provision.setFormSecurityRoles = async (formId, opts) => {
    calls.push(['setFormSecurityRoles', formId, opts]);
    if (failSet) throw new Error('setFormSecurityRoles exploded');
  };
  return { calls, provision };
}

const withoutPersonas = (spec) => { const { personas, ...rest } = spec; return rest; };
async function buildForms(spec, { warn } = {}) {
  const { sdk } = makeSimpleMockSdk();
  const { provision, calls } = provisionForRoles();
  const res = await runSdkBuild(withoutPersonas(spec), { sdk, provisionSdk: provision, apply: true, phases: ['forms', 'security'], emit: () => {}, warn: warn || (() => {}) });
  return { res, calls };
}

// A spec that offers a form to its personas runs over the route a maker's apply takes (helpers/direct-writer-route.js): the real SDK
// over the fake environment, admitted first. Its table is made in the same run, so its persona grants need no key. The roles live in
// the form's formxml, as a <DisplayConditions> child of <form>, which the security phase writes with a PATCH of the form once the
// roles exist — so a test reads that PATCH among what was sent, and the form as the environment holds it afterwards.
// `failSet`: the environment refuses that PATCH.
async function build(spec, { failSet, warn, phases = ['solution', 'data-model', 'forms', 'security'] } = {}) {
  const refuseRoles = (request) => async (req) => (req.method === 'PATCH' && /\/systemforms\(/.test(req.url) && /<Role |<Everyone/.test(String(req.body || ''))
    && sentRoles ? { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040203', message: 'the form could not be saved' } }) } : request(req));
  let sentRoles = false;
  const route = directWriterRoute(failSet ? { transport: (request) => { const refuse = refuseRoles(request); return async (req) => { if (req.method === 'POST' && /\/roles$/.test(new URL(req.url).pathname)) sentRoles = true; return refuse(req); }; } } : {});
  const run = await route.apply(spec, { phases, publish: phases.includes('publish'), emit: () => {}, warn: warn || (() => {}) });
  if (run.refusal) throw Object.assign(new Error(run.refusal.message), { code: run.refusal.code });
  if (run.error) throw run.error;
  return { res: run.result, sent: run.sent, org: route.org };
}
const roleIdOf = (org, name) => org.find('roles', (r) => r.name === name)[0].roleid;
// The <DisplayConditions> of a form's saved formxml, e.g.
//   <DisplayConditions Order="0" FallbackForm="true"><Role Id="{04ea9bd2-…}" /><Role Id="{a0bb202d-…}" /></DisplayConditions>
// or, offered to every role, <DisplayConditions FallbackForm="true"><Everyone /></DisplayConditions>.
function displayConditions(formxml) {
  const node = /<DisplayConditions([^>]*)>([\s\S]*?)<\/DisplayConditions>/.exec(String(formxml || ''));
  if (!node) return undefined;
  const attribute = (name) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(node[1]); return m ? m[1] : undefined; };
  const roleIds = [...node[2].matchAll(/<Role Id="\{?([^}"]+)\}?"/g)].map((m) => m[1].toLowerCase());
  return { ...(/<Everyone/.test(node[2]) ? { everyone: true } : {}), ...(roleIds.length ? { roleIds } : {}), fallbackForm: attribute('FallbackForm'), order: attribute('Order') };
}
const formOf = (org, id) => org.find('systemforms', (x) => x.formid === id)[0];
// The forms phase also gives a new table's first Main form its place (Order="0") through a PATCH of the same form. The writes this
// file is about are the security phase's: the form PATCHes sent once the first role was.
const rolesWrites = (sent) => {
  const firstRole = sent.findIndex((r) => r.method === 'POST' && r.path === '/roles');
  return firstRole < 0 ? [] : sent.slice(firstRole).filter((r) => r.method === 'PATCH' && /^\/systemforms\(/.test(r.path));
};

// --- the multi-Main-form warning ------------------------------------------------------------------
//
// `created.forms` keeps ONE id per entity, so a second Main form silently replaces the first there.
// The warning exists so the reader is not left believing the id was lost — and it must be HONEST
// about whether `created.formIds` can actually separate the two, because it sends the reader there.

test('two DISTINCTLY NAMED Main forms are warned about, and pointed at created.formIds', async () => {
  const spec = specWithFormRoles(null);
  spec.forms = [
    { entity: 'new_ticket', name: 'Standard', formType: 'Main' },
    { entity: 'new_ticket', name: 'Expanded', formType: 'Main' },
  ];
  const warnings = [];
  const { res } = await buildForms(spec, { warn: (m) => warnings.push(String(m)) });
  const w = warnings.find((m) => /more than one Main form/.test(m));
  assert.ok(w, JSON.stringify(warnings));
  assert.match(w, /The other ids are in created\.formIds/);
  assert.notStrictEqual(res.created.formIds['new_ticket|Main|Standard'], undefined);
  assert.notStrictEqual(res.created.formIds['new_ticket|Main|Expanded'], undefined);
  assert.notStrictEqual(res.created.formIds['new_ticket|Main|Standard'], res.created.formIds['new_ticket|Main|Expanded'],
    'distinct names really do separate them, which is what the warning promises');
});

test('two UNNAMED Main forms are told the truth: formIds cannot separate them either', async () => {
  // The defect: `distinct` was computed by rebuilding an identity key from the earlier form's
  // DISPLAY name ("new_ticket form"), while `formIdentityKey` uses the RAW name (""). Two unnamed
  // forms therefore looked distinct and the warning sent the reader to `created.formIds` — where
  // both collide on the SAME key and the first id is genuinely gone. The warning must instead say
  // "give them distinct names".
  const spec = specWithFormRoles(null);
  spec.forms = [
    { entity: 'new_ticket', formType: 'Main' },
    { entity: 'new_ticket', formType: 'Main' },
  ];
  const warnings = [];
  const { res } = await buildForms(spec, { warn: (m) => warnings.push(String(m)) });
  const w = warnings.find((m) => /more than one Main form/.test(m));
  assert.ok(w, JSON.stringify(warnings));
  assert.match(w, /created\.formIds cannot separate them either/);
  assert.doesNotMatch(w, /The other ids are in created\.formIds/,
    'promising a map that cannot answer the question is the bug');
  assert.strictEqual(Object.keys(res.created.formIds).filter((k) => k.startsWith('new_ticket|Main|')).length, 1,
    'and the collision is real: both unnamed forms land on one key');
});

test('a form offered to two personas resolves them to the roles this build created', async () => {
  const { res, sent, org } = await build(specWithFormRoles({ personas: ['Dispatcher', 'Technician'] }));
  assert.strictEqual(res.ok, true);

  const set = rolesWrites(sent)[0];
  assert.ok(set, `the form must be written with the roles; sent: ${JSON.stringify(sent.map((r) => `${r.method} ${r.path}`))}`);
  assert.deepStrictEqual(displayConditions(set.body.formxml).roleIds, [roleIdOf(org, 'Dispatcher'), roleIdOf(org, 'Technician')]);

  // The id must be the FORM's, not the entity's or the app's.
  assert.strictEqual(set.path, `/systemforms(${res.created.forms['new_ticket']})`);
});

test('role assignment runs AFTER the roles are created, never before', async () => {
  // The ordering bug this surface invites: applied in the forms phase, every persona resolves to
  // nothing and the form is offered to no one. Assert on call ORDER, which is the only thing that
  // distinguishes the correct implementation from the broken one.
  const { sent, org } = await build(specWithFormRoles({ personas: ['Dispatcher'] }));
  const role = roleIdOf(org, 'Dispatcher');
  const firstRole = sent.findIndex((r) => r.method === 'POST' && r.path === '/roles');
  const set = sent.findIndex((r) => r.method === 'PATCH' && /^\/systemforms\(/.test(r.path) && ((displayConditions(r.body && r.body.formxml) || {}).roleIds || []).includes(role));
  assert.ok(firstRole > -1 && set > -1, JSON.stringify(sent.map((r) => `${r.method} ${r.path}`)));
  assert.ok(set > firstRole, 'the form may only be assigned once the role it names exists');
});

test('everyone: true emits the Everyone shape and no role list', async () => {
  const { sent } = await build(specWithFormRoles({ everyone: true }));
  const set = rolesWrites(sent)[0];
  assert.ok(set, 'the security phase writes the form');
  const written = displayConditions(set.body.formxml);
  assert.strictEqual(written.everyone, true);
  assert.strictEqual('roleIds' in written, false,
    'the platform models <Everyone /> as a REPLACEMENT for the role list, and the SDK rejects both together');
});

test('fallbackForm and order are sent only when the author set them', async () => {
  // The SDK PRESERVES both when omitted. Sending `undefined` would be indistinguishable from
  // "reset it" if that ever changes, so omission must stay omission.
  // Through the real SDK an omitted value is the one the form already held: the forms phase gave it Order="0", and the form was
  // created a fallback (FallbackForm="true").
  const bare = await build(specWithFormRoles({ personas: ['Dispatcher'] }));
  const bareOpts = displayConditions(rolesWrites(bare.sent)[0].body.formxml);
  assert.deepStrictEqual(bareOpts, { roleIds: [roleIdOf(bare.org, 'Dispatcher')], fallbackForm: 'true', order: '0' });

  const full = await build(specWithFormRoles({ personas: ['Dispatcher'], fallbackForm: true, order: 3 }));
  const fullOpts = displayConditions(rolesWrites(full.sent)[0].body.formxml);
  assert.deepStrictEqual(fullOpts, { roleIds: [roleIdOf(full.org, 'Dispatcher')], fallbackForm: 'true', order: '3' });

  // `false` and `0` must SURVIVE — they are meaningful values, not absence.
  const falsy = await build(specWithFormRoles({ personas: ['Dispatcher'], fallbackForm: false, order: 0 }));
  const falsyOpts = displayConditions(rolesWrites(falsy.sent)[0].body.formxml);
  assert.strictEqual(falsyOpts.fallbackForm, 'false');
  assert.strictEqual(falsyOpts.order, '0');
});

test('a persona-restricted form that is not its table\'s first Main form keeps the non-zero place the forms phase gave it', async () => {
  // The security phase's role write omits `order` when the author set none, so the form keeps the Order the forms phase wrote (1, the
  // second Main form of its table), not a reset to 0 that would make it the form the table opens with.
  const spec = specWithFormRoles(null);
  spec.forms = [
    { entity: 'new_ticket', name: 'Standard', formType: 'Main' },
    { entity: 'new_ticket', name: 'Dispatch', formType: 'Main', securityRoles: { personas: ['Dispatcher'] } },
  ];
  const { res, org } = await build(spec);
  assert.strictEqual(res.ok, true, JSON.stringify(res.errors || res).slice(0, 400));
  const held = displayConditions(formOf(org, res.created.formIds['new_ticket|Main|Dispatch']).formxml);
  assert.deepStrictEqual(held, { roleIds: [roleIdOf(org, 'Dispatcher')], fallbackForm: 'true', order: '1' });
  assert.strictEqual(displayConditions(formOf(org, res.created.formIds['new_ticket|Main|Standard']).formxml).order, '0');
});

test('a persona the build did not create HALTS — it must never silently hide the form', async () => {
  // A form with no DisplayConditions is visible to every role, so an unresolved name that produced
  // an empty role list would REMOVE access rather than fail to add it. That is the one outcome this
  // surface must not reach quietly.
  await assert.rejects(
    () => build(specWithFormRoles({ personas: ['Dispatcher', 'Ghost'] })),
    (err) => /Ghost/.test(String(err.message)) && /personas\[\]/.test(String(err.message)),
    'the halt must name the offending persona and how to fix it');
});

test('a form without securityRoles gets no role write — the only write is its place in the form order', async () => {
  const { calls } = await buildForms(specWithFormRoles(null));
  assert.strictEqual(calls.some((call) => call[0] === 'setFormSecurityRoles' && (call[2].roleIds !== undefined || call[2].everyone === true)), false,
    'omitting securityRoles must not touch the form — every role can see it, which is the default');
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'setFormSecurityRoles').map((c) => c[2]), [{ order: 0 }],
    'a form the SDK creates has no order, so the forms phase writes the first form of its table');
});

test('a failure to assign roles HALTS the build', async () => {
  // Not a warning: the author asked for a restriction, and reporting success while the form stays
  // universally visible is a security-relevant lie.
  await assert.rejects(() => build(specWithFormRoles({ personas: ['Dispatcher'] }), { failSet: true }), /the form could not be saved/);
});

test('the dry-run plan lists form role assignment under security, not forms', async () => {
  const { sdk } = makeSimpleMockSdk();
  const events = [];
  const res = await runSdkBuild(specWithFormRoles({ personas: ['Dispatcher'] }), {
    sdk, apply: false, emit: (e) => events.push(e),
  });
  const item = res.plan.find((l) => /form roles for/.test(l));
  assert.ok(item, `the plan must mention it; plan: ${JSON.stringify(res.plan)}`);
  const ev = events.find((e) => /form roles for/.test(e.label || ''));
  assert.strictEqual(ev.phase, 'security',
    'planning it under `forms` would put it before the roles exist, which is the bug this ordering avoids');
});

test('a non-Main form is addressed by its own identity, not the entity default', async () => {
  // `created.forms` is keyed by ENTITY and holds only the Main form. A QuickCreate form annotated
  // with securityRoles must resolve to ITS id — binding to the Main form would restrict the wrong
  // form, and every structural assertion would still pass.
  const spec = specWithFormRoles(null);
  spec.forms = [
    { entity: 'new_ticket', name: 'Main', formType: 'Main' },
    { entity: 'new_ticket', name: 'Quick', formType: 'QuickCreate', securityRoles: { personas: ['Dispatcher'] } },
  ];
  const { res, sent } = await build(spec);
  const set = rolesWrites(sent).find((r) => (displayConditions(r.body.formxml) || {}).roleIds);
  assert.ok(set, 'the QuickCreate form must still be assignable');
  assert.notStrictEqual(set.path, `/systemforms(${res.created.forms['new_ticket']})`,
    'it must NOT resolve to the entity Main form');
  assert.strictEqual(set.path, `/systemforms(${res.created.formIds['new_ticket|QuickCreate|Quick']})`);
});

// --- spec-gate validation -----------------------------------------------------------------------
//
// Every failure here is ACCESS-relevant, because the direction is counter-intuitive: a form with no
// assignment is offered to EVERY role, so a malformed or empty assignment REMOVES access rather than
// failing to add it. They are therefore hard errors, not warnings.

const { validateAppSpec } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const errorsFor = (securityRoles, mutate) => {
  const spec = specWithFormRoles(securityRoles);
  if (mutate) mutate(spec);
  return validateAppSpec(spec, { profile: 'plan' }).errors || [];
};

test('a well-formed assignment validates', () => {
  assert.deepStrictEqual(errorsFor({ personas: ['Dispatcher'] }), []);
  assert.deepStrictEqual(errorsFor({ everyone: true }), []);
  assert.deepStrictEqual(errorsFor({ personas: ['Dispatcher'], fallbackForm: true, order: 2 }), []);
});

test('a persona not declared in personas[] is caught at the GATE, not two minutes into a build', () => {
  const errs = errorsFor({ personas: ['Ghost'] });
  assert.ok(errs.some((e) => /'Ghost'/.test(e) && /not declared in personas\[\]/.test(e)),
    `expected a persona error, got ${JSON.stringify(errs)}`);
});

test('an EMPTY persona list is rejected — it would offer the form to nobody', () => {
  const errs = errorsFor({ personas: [] });
  assert.ok(errs.some((e) => /offer the form to NO role/.test(e)), JSON.stringify(errs));
});

test('everyone and personas together are rejected — the platform treats them as exclusive', () => {
  const errs = errorsFor({ everyone: true, personas: ['Dispatcher'] });
  assert.ok(errs.some((e) => /cannot set both/.test(e)), JSON.stringify(errs));
});

test('everyone: false is rejected, and the message names the way to actually undo a restriction', () => {
  // It looks like "restrict to nobody" and means nothing. The fix an author needs is
  // `everyone: true` — deleting the block does NOT undo a deployed restriction, because the build
  // only visits forms that declare `securityRoles`. Steering them to "just omit it" was wrong.
  const errs = errorsFor({ everyone: false });
  assert.ok(errs.some((e) => /does nothing/.test(e) && /"everyone": true/.test(e)), JSON.stringify(errs));
});

test('an assignment that says nothing at all is rejected', () => {
  const errs = errorsFor({ fallbackForm: true });
  assert.ok(errs.some((e) => /must say who the form is for/.test(e)), JSON.stringify(errs));
});

test('wrong types are rejected rather than coerced', () => {
  assert.ok(errorsFor(['Dispatcher']).some((e) => /securityRoles must be an object/.test(e)));
  assert.ok(errorsFor({ personas: 'Dispatcher' }).some((e) => /must be an array of persona names/.test(e)));
  assert.ok(errorsFor({ personas: ['Dispatcher'], fallbackForm: 'true' }).some((e) => /fallbackForm must be a boolean/.test(e)),
    'the string "true" is truthy in JS, so coercing it would hide the mistake');
  assert.ok(errorsFor({ personas: ['Dispatcher'], order: -1 }).some((e) => /non-negative integer/.test(e)));
  assert.ok(errorsFor({ personas: ['Dispatcher'], order: 1.5 }).some((e) => /non-negative integer/.test(e)));
});

test('an unknown key is reported instead of silently ignored', () => {
  // A typo like `roles` instead of `personas` would otherwise validate, build, and restrict nothing.
  const errs = errorsFor({ personas: ['Dispatcher'], roles: ['Dispatcher'] });
  assert.ok(errs.some((e) => /unknown key 'roles'/.test(e)), JSON.stringify(errs));
});

test('a duplicated persona is reported', () => {
  const errs = errorsFor({ personas: ['Dispatcher', 'dispatcher'] });
  assert.ok(errs.some((e) => /more than once/.test(e)), JSON.stringify(errs));
});

test('an AMBIGUOUS form identity is rejected rather than resolved by build order', () => {
  // Only QuickView forms are checked for a unique (entity, name); Main and Card may both be called
  // "Information" harmlessly. Harmless, that is, until one declares securityRoles — the build's
  // (entity, formType, name) map would keep whichever was built last, so the restriction would land
  // on the WRONG form while every structural check passed and the build reported success.
  const spec = specWithFormRoles(null);
  spec.forms = [
    { entity: 'new_ticket', name: 'Information', formType: 'Main', securityRoles: { personas: ['Dispatcher'] } },
    { entity: 'new_ticket', name: 'Information', formType: 'Main' },
  ];
  const errs = validateAppSpec(spec, { profile: 'plan' }).errors || [];
  assert.ok(errs.some((e) => /unambiguously/.test(e) && /Information/.test(e)),
    `expected an ambiguity error naming the form, got ${JSON.stringify(errs)}`);
});

test('two forms with the SAME name but different types are fine', () => {
  // The identity includes formType, so this pair is unambiguous and must not be rejected — that is
  // exactly the Main/Card "Information" case the QuickView-only check was written to permit.
  const spec = specWithFormRoles(null);
  spec.forms = [
    { entity: 'new_ticket', name: 'Information', formType: 'Main', securityRoles: { personas: ['Dispatcher'] } },
    { entity: 'new_ticket', name: 'Information', formType: 'QuickCreate' },
  ];
  assert.deepStrictEqual(validateAppSpec(spec, { profile: 'plan' }).errors || [], []);
});

test('a persona named in a DIFFERENT CASE resolves — the gate and the build must agree', async () => {
  // Found in review. The spec gate lower-cases both sides; the build looked the role up in a
  // case-SENSITIVE map keyed by the persona's own casing. So `personas: ["dispatcher"]` against a
  // declared "Dispatcher" passed validation and then threw inside the security phase — which is the
  // LAST thing a build does, after every table, column, form, view, chart, dashboard, page and role
  // already exists. Exactly the half-built outcome the business-rule skip was written to avoid, and
  // it falsified this surface's own promise that a bad name is caught at the gate.
  const spec = specWithFormRoles({ personas: ['dispatcher'] });   // declared as 'Dispatcher'
  assert.deepStrictEqual(validateAppSpec(spec, { profile: 'plan' }).errors || [], [],
    'the gate accepts it case-insensitively');

  const { res, sent, org } = await build(spec);
  assert.strictEqual(res.ok, true, 'so the build must too, rather than halting at the last phase');
  const set = rolesWrites(sent)[0];
  assert.deepStrictEqual(displayConditions(set.body.formxml).roleIds, [roleIdOf(org, 'Dispatcher')]);
});

test('surrounding whitespace in a persona name also resolves', async () => {
  // canonicalPersonaName trims, and the roles map is keyed by the trimmed name — so the lookup has
  // to trim too or this is the same bug wearing a different hat.
  const spec = specWithFormRoles({ personas: ['  Dispatcher  '] });
  const { res, sent, org } = await build(spec);
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(displayConditions(rolesWrites(sent)[0].body.formxml).roleIds, [roleIdOf(org, 'Dispatcher')]);
});

test('the case-insensitive persona lookup DEPENDS on personas[] being unique case-insensitively', () => {
  // The build resolves `securityRoles.personas` through a lower-cased index of the roles it created.
  // That is only unambiguous because `personas[]` already rejects two names that differ solely by
  // case — a check that lives in a completely different part of app-spec.js and was written for an
  // unrelated reason (the SDK trims and matches role names, so near-duplicates collapse onto one
  // role and the second silently replaces the first's privileges).
  //
  // Nothing connects the two. If that uniqueness rule were ever relaxed, the index would silently
  // keep one of the two roles and a form could be offered to the WRONG one, with every test here
  // still green. This pins the dependency so relaxing it fails loudly instead.
  const spec = specWithFormRoles({ personas: ['Dispatcher'] });
  spec.personas = [
    { persona: 'Dispatcher', jobs: [{ name: 'a', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] },
    { persona: 'dispatcher', jobs: [{ name: 'b', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] },
  ];
  const errs = validateAppSpec(spec, { profile: 'plan' }).errors || [];
  assert.ok(errs.some((e) => /duplicate persona name/.test(e)),
    `personas[] must keep rejecting case-only duplicates, or the role index below becomes ambiguous; got ${JSON.stringify(errs)}`);
});

test('an entity whose ONLY form is a QuickCreate is still PUBLISHED, or the restriction never lands', async () => {
  // `created.forms` is written only for MAIN forms, so for an entity whose sole declared form is a
  // QuickCreate carrying `securityRoles`, the publish phase's fallback to `created.formIds` is the
  // ONLY thing that puts that entity in the publish set.
  //
  // Why that matters: MEASURED live, `setFormSecurityRoles` writes to the UNPUBLISHED layer — the
  // published row still read `<Everyone />` until PublishXml ran. So without the fallback,
  // `--apply --publish` reports success, the security phase reports "1 role(s)", and the form stays
  // visible to every role. A silent widening of access behind a green build.
  const spec = specWithFormRoles(null);
  spec.forms = [{ entity: 'new_ticket', name: 'Quick', formType: 'QuickCreate', securityRoles: { personas: ['Dispatcher'] } }];

  const { res, org } = await build(spec, { phases: ['solution', 'data-model', 'forms', 'security', 'publish'] });
  assert.strictEqual(res.ok, true);

  const qcId = res.created.formIds['new_ticket|QuickCreate|Quick'];
  assert.ok(qcId, 'the QuickCreate form must have been built');
  assert.strictEqual(res.created.forms['new_ticket'], undefined,
    'and created.forms must NOT hold it — that is the whole point of this test');
  // What the environment SHOWS is the published layer: the restriction is there only if the form was published after the roles landed.
  const published = org.rowsOf('systemforms').get(qcId).published;
  assert.deepStrictEqual((displayConditions(published && published.formxml) || {}).roleIds, [roleIdOf(org, 'Dispatcher')],
    `the entity must be published via its QuickCreate form; published: ${JSON.stringify(org.publishes)}`);
});
