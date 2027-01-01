'use strict'; // @test area=teardown layer=root kind=behaviour
// What a teardown delete that did not go through means, and where it stops the teardown: the outcome classes of a conditional
// (`guarded`) delete and the stop rule (engine/teardown/delete-outcomes.js) — a protected or unresolved row this teardown owns ends the
// run at the step that met it, nothing about it is persisted, and a re-run reads it again — as the runner applies them
// (host/sdk-teardown.js runTeardownSteps), the row versions a conditional delete may carry (engine/contract/row-version.js), and the
// command bar's scope check and dry-run line (engine/features/commands/bar-scope.js).
//
// The integration cases below mark a stand-in handler `guarded: true` and feed it the errors the SDK throws. The guarded handlers
// themselves (fetch, then one guarded delete) are driven with a stand-in SDK, and over the vendored bundle against the fake service;
// the last cases classify that bundle's real error classes and refusal words too.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planTeardown, runTeardown: productRunTeardown, deleteStep, KIND_HANDLERS, teardownHandlers } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');
const { answeringPreflight } = require('../helpers/teardown-preflight-answers.js');
const runTeardown = answeringPreflight(productRunTeardown);
const { answersTypedOutcomes, guardedDeletesOf, markGuardedDeletes } = require('../../../../../../plugins/model-apps/engine/transport/push-result.js');
const { createFakeDataverse } = require('../helpers/fake-dataverse.js');
const { familiesWith, ownFamilies, FAMILIES } = require('../helpers/sdk-views.js');
const {
  classifyRefusedDelete, guardedDeleteStep, guardedListing, roleDeleteVerdict, guardedRoleListing, refusalParts, keptRowsError,
  resolveUnprovenError, stoppedLabel, survivorClearRefusal, CAUSES,
} = require('../../../../../../plugins/model-apps/engine/teardown/delete-outcomes.js');
const { createRunGuard, planFor, guardedFlags } = require('../../../../../../plugins/model-apps/engine/teardown/run-guard.js');
const { concreteVersion } = require('../../../../../../plugins/model-apps/engine/contract/row-version.js');
const records = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { SDK_ROLE_MARKER } = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');
const { commandBarScope, commandBarPreview, FOREIGN_BAR_REASON } = require('../../../../../../plugins/model-apps/engine/features/commands/bar-scope.js');

const sdkError = (code, message, status) => Object.assign(new Error(message), code ? { code } : {}, status ? { statusCode: status } : {});
const conflict = () => sdkError('VERSION_CONFLICT', 'Version conflict for savedquery/v-1: local=W/"7", server=W/"9". Re-fetch and reapply changes.', 412);
const forbidden = () => sdkError(null, 'Principal user is missing prvDeleteSavedQuery privilege', 403);
const notFound = () => sdkError(null, 'savedquery With Id = v-1 Does Not Exist', 404);
const serverError = (status = 500, message = 'There is no active transaction.') => sdkError(null, message, status);
const ROLE = {
  foreign: "Role 'r-1' was not created by the SDK (it lacks the SDK marker or is managed); refusing to delete it.",
  creator: "Role 'r-1' carries the SDK marker but was created by another identity; refusing to delete it. Run as the identity that created it.",
  modifier: "Role 'r-1' carries the SDK marker but was last modified by another identity; refusing to delete it. Check the role and its members first.",
  noToken: "the read answered no version token, so the delete could not be made conditional, so whether role 'r-1' is the SDK's own is unknown; nothing was deleted",
  unreadable: "the role carries the SDK marker but no readable managed state, creator or modifier, so whether role 'r-1' is the SDK's own is unknown; nothing was deleted",
};
const WORDS = { trustWords: true };
const ENV = 'https://contoso.crm.dynamics.com';

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contoso-teardown-stop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// --- the classes ----------------------------------------------------------------------------------------------------------------

test('each refusal of a conditional delete is classed by its code, then its status, then — only when trusted — its words', async () => {
  const cases = [
    [conflict(), {}, 'protected', 'changed-since-read'],
    [sdkError('COMMAND_ROW_NOT_IN_BAR', 'x'), {}, 'protected', 'membership-changed'],
    [sdkError('ARTIFACT_DELETE_NO_ETAG', 'Refusing to delete view \'v-1\': no usable version is held for it'), {}, 'unresolved', 'version-unknown'],
    [sdkError('ARTIFACT_DELETE_UNVERIFIABLE', 'x'), {}, 'unresolved', 'unverifiable'],
    [sdkError('COMMAND_TABLE_MISMATCH', 'x'), {}, 'unresolved', 'table-mismatch'],
    [sdkError('INVALID_ARGUMENT', ROLE.foreign), WORDS, 'foreign', 'managed-or-foreign'],
    [sdkError('INVALID_ARGUMENT', ROLE.creator), WORDS, 'foreign', 'created-by-other'],
    [sdkError('INVALID_ARGUMENT', ROLE.modifier), WORDS, 'protected', 'modified-by-other'],
    [sdkError('CONNECTION_ERROR', ROLE.noToken, 200), { status: 200, ...WORDS }, 'unresolved', 'version-unknown'],
    [sdkError('CONNECTION_ERROR', ROLE.unreadable, 200), { status: 200, ...WORDS }, 'unresolved', 'ownership-unreadable'],
    [new Error('Precondition Failed'), { status: 412 }, 'protected', 'changed-since-read'],
    [forbidden(), { status: 403 }, 'unresolved', 'access-denied'],
    [sdkError(null, 'Unauthorized', 401), { status: 401 }, 'unresolved', 'access-denied'],
    [notFound(), { status: 404, notFound: true }, 'unresolved', 'absence-unproven'],
    [notFound(), { status: 404, notFound: false }, 'unresolved', 'absence-unproven'],
  ];
  for (const [err, ctx, outcome, cause] of cases) {
    assert.deepStrictEqual(await classifyRefusedDelete(err, ctx), { outcome, cause }, err.message);
    assert.strictEqual(CAUSES[cause].outcome, outcome);
  }
});

test('the classification is total and fails closed: every answer it cannot read is unresolved, never null and never "deleted"', async () => {
  const ambiguous = { outcome: 'unresolved', cause: 'ambiguous' };
  // A dependency block, a 500, a 503, a batch answered 200 with no part for this row, a transport failure.
  assert.deepStrictEqual(await classifyRefusedDelete(new Error('The savedquery component cannot be deleted because it is referenced by 1 other components'), { status: 400 }), ambiguous);
  assert.deepStrictEqual(await classifyRefusedDelete(serverError(), { status: 500 }), ambiguous);
  assert.deepStrictEqual(await classifyRefusedDelete(serverError(503), { status: 503 }), ambiguous);
  assert.deepStrictEqual(await classifyRefusedDelete(new Error('the change set answered 200 with no part for this row'), { status: 200 }), ambiguous);
  assert.deepStrictEqual(await classifyRefusedDelete(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })), ambiguous);
  for (const odd of [null, undefined, 'boom', 7, {}]) assert.deepStrictEqual(await classifyRefusedDelete(odd), ambiguous);
  const hostile = { get code() { throw new Error('getter'); } };
  assert.deepStrictEqual(await classifyRefusedDelete(hostile, { status: 412 }), ambiguous, 'an error it cannot read is ambiguous, and it never throws');
});

test('foreign and protected come only from the SDK\'s own refusal: words inside a 4xx, a 5xx or a transport failure never make a row either', async () => {
  // INVALID_ARGUMENT is the SDK's generic code: by itself it says nothing about whose the row is.
  for (const message of [ROLE.foreign, ROLE.creator, ROLE.modifier]) {
    assert.deepStrictEqual(await classifyRefusedDelete(sdkError('INVALID_ARGUMENT', message), {}), { outcome: 'unresolved', cause: 'ambiguous' }, message);
    // Trusted, but answered by the server (a status): its words are no refusal of the SDK's.
    for (const status of [400, 500, 502]) {
      assert.deepStrictEqual(await classifyRefusedDelete(sdkError('INVALID_ARGUMENT', message, status), { status, ...WORDS }), { outcome: 'unresolved', cause: 'ambiguous' }, `${status} ${message}`);
      assert.deepStrictEqual(await classifyRefusedDelete(serverError(status, `upstream said: ${message}`), { status, ...WORDS }), { outcome: 'unresolved', cause: 'ambiguous' }, `${status} ${message}`);
    }
    assert.deepStrictEqual(await classifyRefusedDelete(Object.assign(new Error(message), { code: 'ECONNRESET' }), WORDS), { outcome: 'unresolved', cause: 'ambiguous' });
  }
  // Words that can only name why a row is unresolved still count from any answer.
  assert.deepStrictEqual(await classifyRefusedDelete(serverError(500, ROLE.unreadable), { status: 500, ...WORDS }), { outcome: 'unresolved', cause: 'ownership-unreadable' });
  assert.deepStrictEqual(await classifyRefusedDelete(sdkError(null, `Forbidden: ${ROLE.foreign}`, 403), { status: 403, ...WORDS }), { outcome: 'unresolved', cause: 'access-denied' });
  assert.deepStrictEqual(await classifyRefusedDelete(sdkError(null, `Not found: ${ROLE.foreign}`, 404), { status: 404, notFound: true, ...WORDS }), { outcome: 'unresolved', cause: 'absence-unproven' });
  assert.deepStrictEqual(await classifyRefusedDelete(sdkError(null, ROLE.modifier, 412), { status: 412, ...WORDS }), { outcome: 'protected', cause: 'changed-since-read' });
});

test('a "not found" is absent only when the authoritative read answers exactly true', async () => {
  const ctx = (confirmAbsent) => ({ status: 404, notFound: true, confirmAbsent });
  assert.deepStrictEqual(await classifyRefusedDelete(notFound(), ctx(async () => true)), { outcome: 'absent', cause: null });
  for (const proof of [async () => false, async () => 1, async () => 'yes', async () => undefined, async () => { throw new Error('read failed'); }, () => { throw new Error('sync'); }, null, true]) {
    assert.deepStrictEqual(await classifyRefusedDelete(notFound(), ctx(proof)), { outcome: 'unresolved', cause: 'absence-unproven' });
  }
  // A proof is never asked for a refusal that is not a "not found": a 412 stays protected however gone the row looks.
  assert.deepStrictEqual(await classifyRefusedDelete(conflict(), { status: 412, confirmAbsent: async () => true }), { outcome: 'protected', cause: 'changed-since-read' });
});

// --- one guarded step -------------------------------------------------------------------------------------------------------------

const hooks = (over) => ({ statusOf: (e) => e.statusCode || 0, notFoundOf: (e) => e.statusCode === 404, ...over });
const sendLog = (replies) => {
  const sent = [];
  return { sent, del: async (item) => { sent.push(item.id); const r = replies.shift(); if (typeof r === 'function') return r(item); if (r) throw r; return { ok: 1 }; } };
};
const receipt = (a) => (a && a.ok ? 'deleted' : null);

test('a guarded step: a deletion needs this row\'s receipt; without one, proven absence is ABSENT (not deleted) and anything else is unresolved', async () => {
  const one = (over) => guardedDeleteStep([{ id: 'r-1' }], hooks(over));
  assert.deepStrictEqual(await one({ del: async () => undefined }),
    { deletedIds: [], absentIds: [], skipped: [{ id: 'r-1', reason: 'unresolved', cause: 'receipt-unproven' }], skippedIds: ['r-1'], handledIds: [], notAttemptedIds: [] });
  const proven = await one({ del: async () => undefined, confirmAbsent: async () => true });
  assert.deepStrictEqual([proven.deletedIds, proven.absentIds], [[], ['r-1']], 'gone, but nothing says this request removed it');
  assert.deepStrictEqual((await one({ del: async () => ({ ok: 1 }), receipt })).deletedIds, ['r-1']);
  // A receipt that says anything but 'deleted' — 'absent' included — is no receipt; a receipt reader that throws is none either.
  for (const r of [() => 'absent', () => true, () => { throw new Error('x'); }]) {
    assert.deepStrictEqual((await one({ del: async () => ({}), receipt: r, confirmAbsent: async () => false })).skipped, [{ id: 'r-1', reason: 'unresolved', cause: 'receipt-unproven' }]);
  }
  // A child's (or a projection's, a related row's, a batch part's, a resolver's) 404: the row itself is not proven gone.
  const child = await one({ del: async () => { throw notFound(); }, confirmAbsent: async () => false });
  assert.deepStrictEqual(child.skipped, [{ id: 'r-1', reason: 'unresolved', cause: 'absence-unproven', detail: 'savedquery With Id = v-1 Does Not Exist' }]);
});

test('a guarded step stops at its first survivor: nothing after it is sent, and what came before stays recorded', async () => {
  const log = sendLog([undefined, conflict(), undefined, undefined]);
  const out = await guardedDeleteStep([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], hooks({ del: log.del, receipt }));
  assert.deepStrictEqual(log.sent, ['a', 'b']);
  assert.deepStrictEqual([out.deletedIds, out.notAttemptedIds], [['a'], ['c', 'd']]);
  assert.deepStrictEqual(out.skipped, [{ id: 'b', reason: 'protected', cause: 'changed-since-read', detail: conflict().message }]);
  // 412 first: the rest is never sent — no later answer can hide it.
  const first = sendLog([conflict(), serverError(), undefined]);
  const stopped = await guardedDeleteStep([{ id: 'a' }, { id: 'b' }, { id: 'c' }], hooks({ del: first.del, receipt }));
  assert.deepStrictEqual([first.sent, stopped.notAttemptedIds, stopped.skipped.map((s) => s.reason)], [['a'], ['b', 'c'], ['protected']]);
  // A row without an id is a find that proves nothing: unresolved, and the step stops there too.
  const idless = await guardedDeleteStep([{ id: ' ' }, { id: 'b' }], hooks({ del: async () => ({ ok: 1 }), receipt }));
  assert.deepStrictEqual([idless.skipped, idless.notAttemptedIds], [[{ id: ' ', reason: 'unresolved', cause: 'resolve-unproven' }], ['b']]);
});

test('a fail-closed error is unresolved and stops the step, and neither it nor the item is written to', async () => {
  const err = Object.freeze(Object.assign(new Error('the dashboard ownership read failed'), { failClosed: true }));
  const item = Object.freeze({ id: 'a' });
  const out = await guardedDeleteStep([item, Object.freeze({ id: 'b' })], hooks({ del: async () => { throw err; } }));
  assert.deepStrictEqual(out.skipped, [{ id: 'a', reason: 'unresolved', cause: 'check-failed', detail: 'the dashboard ownership read failed' }]);
  assert.deepStrictEqual(out.notAttemptedIds, ['b']);
  const hostile = { get failClosed() { throw new Error('getter'); }, get message() { throw new Error('getter'); } };
  const odd = await guardedDeleteStep([{ id: 'a' }], hooks({ del: async () => { throw hostile; }, statusOf: () => { throw new Error('x'); } }));
  assert.deepStrictEqual(odd.skipped, [{ id: 'a', reason: 'unresolved', cause: 'ambiguous', detail: 'an unreadable error' }]);
});

test('the handler\'s own reading counts only as "referenced", for a 4xx no class reads; "failed to verify whether system-managed" is unresolved at any status', async () => {
  const verify = 'Failed to verify whether the component is system-managed';
  const ownReading = () => 'undeletable';
  const as500 = await guardedDeleteStep([{ id: 'v' }], hooks({ del: async () => { throw serverError(500, verify); }, ownReading }));
  assert.deepStrictEqual(as500.skipped.map((s) => [s.reason, s.cause]), [['unresolved', 'ambiguous']]);
  const transport = await guardedDeleteStep([{ id: 'v' }], hooks({ del: async () => { throw Object.assign(new Error(verify), { code: 'ECONNRESET' }); }, ownReading }));
  assert.deepStrictEqual(transport.skipped.map((s) => s.reason), ['unresolved']);
  // No answer's words make a row "undeletable" under a conditional delete: the ambiguous 400 is a survivor, and the step stops at it.
  const as400 = await guardedDeleteStep([{ id: 'v' }, { id: 'w' }], hooks({ del: async (item) => { throw item.id === 'v' ? serverError(400, verify) : conflict(); }, ownReading }));
  assert.deepStrictEqual([as400.skipped.map((s) => [s.id, s.reason, s.cause]), as400.notAttemptedIds], [[['v', 'unresolved', 'ambiguous']], ['w']]);
  const referenced = await guardedDeleteStep([{ id: 'v' }, { id: 'w' }], hooks({ del: async (item) => { if (item.id === 'v') throw serverError(400, 'referenced by 2 other components'); return { ok: true }; }, receipt, ownReading: () => 'referenced' }));
  assert.deepStrictEqual([referenced.skipped, referenced.deletedIds], [[{ id: 'v', reason: 'referenced' }], ['w']], 'a page another component references is the handler\'s, and not a survivor: the step goes on');
});

test('a 400 the handler proves another app still uses is kept-shared — foreign, not a survivor — and anything less stays unresolved', async () => {
  const inUse = () => serverError(400, 'The SystemForm(d-1) component cannot be deleted because it is referenced by 1 other components.');
  const asked = [];
  const sharedUse = (answer) => (err, item) => { asked.push([err.statusCode, item.id]); return typeof answer === 'function' ? answer() : answer; };
  const rest = { receipt, del: async (item) => { if (item.id === 'd') throw inUse(); return { ok: true }; } };
  for (const answer of [true, () => Promise.resolve(true)]) {
    const kept = await guardedDeleteStep([{ id: 'd' }, { id: 'w' }], hooks({ ...rest, sharedUse: sharedUse(answer) }));
    assert.deepStrictEqual([kept.skipped, kept.deletedIds, kept.notAttemptedIds], [[{ id: 'd', reason: 'foreign', cause: 'shared' }], ['w'], []], 'kept, and the step goes on');
  }
  // No proof — false, a promise of anything but exactly true, a rejection, a throw — is the answer it was: unresolved, and the step stops.
  for (const answer of [false, null, 'true', () => Promise.resolve(1), () => Promise.reject(new Error('read failed')), () => { throw new Error('x'); }]) {
    const out = await guardedDeleteStep([{ id: 'd' }, { id: 'w' }], hooks({ ...rest, sharedUse: sharedUse(answer) }));
    assert.deepStrictEqual([out.skipped.map((s) => [s.id, s.reason, s.cause]), out.notAttemptedIds], [[['d', 'unresolved', 'ambiguous']], ['w']], String(answer));
  }
  // Asked only of a 400 no class and no own reading reads: never of a 409, a 412 (protected), a 5xx, or a page's "referenced".
  asked.length = 0;
  for (const err of [serverError(409, 'x'), conflict(), serverError(500, 'x')]) await guardedDeleteStep([{ id: 'd' }], hooks({ receipt, del: async () => { throw err; }, sharedUse: sharedUse(true) }));
  const page = await guardedDeleteStep([{ id: 'd' }], hooks({ ...rest, ownReading: () => 'referenced', sharedUse: sharedUse(true) }));
  assert.deepStrictEqual([asked, page.skipped], [[], [{ id: 'd', reason: 'referenced' }]]);
  // Said as this tooling's own row, kept: not "not this tooling's".
  assert.deepStrictEqual(refusalParts([{ id: 'd', reason: 'foreign', cause: 'shared' }]), ['1 kept — another app still uses it']);
  assert.deepStrictEqual(refusalParts([{ id: 'd', reason: 'foreign', cause: 'shared' }, { id: 'e', reason: 'foreign', cause: 'shared' }]), ['2 kept — another app still uses them']);
  assert.strictEqual(keptRowsError({ label: 'dashboard "Overview"' }, 0, [{ id: 'd', reason: 'foreign', cause: 'shared' }]), null, 'no survivor');
});

test('an id is sent at most one delete per run: a duplicate after success is "already handled", across steps too', async () => {
  const handled = new Map();
  const log = sendLog([]);
  const out = await guardedDeleteStep([{ id: 'X-1' }, { id: 'x-1' }], hooks({ del: log.del, receipt, handled }));
  assert.deepStrictEqual([log.sent, out.deletedIds, out.handledIds], [['X-1'], ['X-1'], ['x-1']]);
  const later = await guardedDeleteStep([{ id: 'x-1' }, { id: 'y' }], hooks({ del: log.del, receipt, handled }));
  assert.deepStrictEqual([log.sent, later.handledIds, later.deletedIds], [['X-1', 'y'], ['x-1'], ['y']], 'another step finding the same row sends nothing');
  // A duplicate after a survivor is never reached: the step stopped.
  const stop = sendLog([conflict()]);
  const kept = await guardedDeleteStep([{ id: 'z' }, { id: 'Z' }], hooks({ del: stop.del, receipt }));
  assert.deepStrictEqual([stop.sent, kept.notAttemptedIds], [['z'], ['Z']]);
});

// --- listings and roles -------------------------------------------------------------------------------------------------------------

test('a guarded find is a listing only when it is complete and well-formed: {} , null or a row without an id is not "nothing there"', () => {
  assert.deepStrictEqual(guardedListing([]), []);
  assert.deepStrictEqual(guardedListing([{ id: 'a' }]), [{ id: 'a' }]);
  assert.deepStrictEqual(guardedListing({ items: [{ id: 'a' }], kept: [] }), [{ id: 'a' }]);
  assert.deepStrictEqual(guardedListing({ items: [], skipReason: 'existing table' }), []);
  for (const odd of [{}, null, undefined, 'x', 7, { items: null }, { items: {} }, { items: [], complete: false }, { items: [], readError: 'boom' },
    { items: [], kept: {} }, [{ name: 'x' }], [null], [{ id: '' }], [{ id: 7 }], { items: [{ id: 'a' }, {}] }]) {
    assert.strictEqual(guardedListing(odd), null, JSON.stringify(odd));
  }
});

test('a security role: foreign by design when proven not this tooling\'s, protected when another identity last changed an owned one, unresolved when unread', () => {
  const owned = { caller: 'U-1', createdBy: 'u-1', modifiedBy: 'U-1', marker: true, managed: false, usedByOtherApp: false, version: 'W/"5"' };
  assert.deepStrictEqual(roleDeleteVerdict(owned), { outcome: 'delete', cause: null, version: 'W/"5"' });
  const cases = [
    [{ managed: true }, 'foreign', 'managed'],
    [{ marker: false }, 'foreign', 'no-marker'],
    [{ createdBy: 'u-2' }, 'foreign', 'created-by-other'],
    [{ createdBy: 'u-2', modifiedBy: 'u-2' }, 'foreign', 'created-by-other'],
    [{ usedByOtherApp: true }, 'foreign', 'shared'],
    [{ modifiedBy: 'u-2' }, 'protected', 'modified-by-other'],
    [{ caller: null }, 'unresolved', 'ownership-unreadable'],
    [{ createdBy: null }, 'unresolved', 'ownership-unreadable'],
    [{ modifiedBy: null }, 'unresolved', 'ownership-unreadable'],
    [{ managed: null }, 'unresolved', 'ownership-unreadable'],
    [{ managed: undefined }, 'unresolved', 'ownership-unreadable'],
    [{ marker: null }, 'unresolved', 'ownership-unreadable'],
    [{ marker: undefined }, 'unresolved', 'ownership-unreadable'],
    [{ usedByOtherApp: null }, 'unresolved', 'association-unreadable'],
    [{ version: null }, 'unresolved', 'version-unknown'],
    [{ version: '  ' }, 'unresolved', 'version-unknown'],
    [{ version: '*' }, 'unresolved', 'version-unknown'],
    [{ version: 'W/"*"' }, 'unresolved', 'version-unknown'],
    [{ version: 5 }, 'unresolved', 'version-unknown'],
  ];
  for (const [over, outcome, cause] of cases) assert.deepStrictEqual(roleDeleteVerdict({ ...owned, ...over }), { outcome, cause }, JSON.stringify(over));
  for (const odd of [null, undefined, 'x', {}]) assert.deepStrictEqual(roleDeleteVerdict(odd), { outcome: 'unresolved', cause: 'ownership-unreadable' });
  // The delete after that read: a 412 is protected (changed since the read) — never a re-read and an unconditional retry.
  return classifyRefusedDelete(sdkError(null, 'Precondition Failed', 412), { status: 412 }).then((v) => assert.deepStrictEqual(v, { outcome: 'protected', cause: 'changed-since-read' }));
});

const ROLE_ID = '6f3c1b2a-0000-4000-8000-00000000c001';
const roleRow = (over = {}) => ({ roleid: ROLE_ID, name: 'Clerk', description: SDK_ROLE_MARKER, ismanaged: false, ...over });

test('a guarded role listing reads every row whole: a missing field, a non-GUID id or an unreadable association throws; foreign roles are kept, said why', async () => {
  const list = (rows, apps = async () => []) => guardedRoleListing({ rows, name: 'Clerk', marker: SDK_ROLE_MARKER, appsUsing: apps });
  assert.deepStrictEqual(await list([roleRow()]), { items: [{ id: ROLE_ID, name: 'Clerk' }], kept: [] });
  for (const rows of [{}, null, undefined, { value: [] }]) await assert.rejects(list(rows), /no list of roles/, JSON.stringify(rows));
  for (const over of [{ ismanaged: undefined }, { ismanaged: 'false' }, { description: undefined }, { description: 7 }, { roleid: 'r-1' }, { roleid: undefined }]) {
    await assert.rejects(list([roleRow(over)]), /could not be read whole/, JSON.stringify(over));
  }
  for (const apps of [async () => ({}), async () => null, async () => { throw forbidden(); }, async () => [{}], async () => [null], async () => [{ appmoduleid: 'x' }]]) await assert.rejects(list([roleRow()], apps), /could not be read|prvDeleteSavedQuery/);
  const ids = ['a01', 'a02', 'a03', 'a04'].map((n) => `6f3c1b2a-0000-4000-8000-000000000${n}`);
  const kept = await list([roleRow({ roleid: ids[0], ismanaged: true }), roleRow({ roleid: ids[1], description: null }), roleRow({ roleid: ids[2], description: 'hand-made' }), roleRow({ roleid: ids[3] })], async () => [{ appmoduleid: '6f3c1b2a-0000-4000-8000-00000000a991' }]);
  assert.deepStrictEqual(kept.items, []);
  assert.deepStrictEqual(kept.kept.map((k) => k.reason), [`not this tooling's: ${CAUSES.managed.words}`, `not this tooling's: ${CAUSES['no-marker'].words}`, `not this tooling's: ${CAUSES['no-marker'].words}`, `not this tooling's: ${CAUSES.shared.words}`]);
});

test('a guarded role resolve fails closed: an unreadable business unit, role read or app association is a failed find, never "no role"', async () => {
  const guarded = { ...KIND_HANDLERS.role, guarded: true };
  const sdk = (fail) => ({
    deleteSecurityRole: async () => {},
    queryRecords: async (entity) => {
      if (entity === fail) throw forbidden();
      if (entity === 'businessunit') return [{ businessunitid: '6f3c1b2a-0000-4000-8000-00000000b0b0', parentbusinessunitid: null }];
      if (entity === 'role') return [roleRow()];
      return [];
    },
  });
  for (const fail of ['businessunit', 'role', 'appmodule']) {
    await assert.rejects(guarded.resolve(sdk(fail), { name: 'Clerk' }), (e) => e && /prvDeleteSavedQuery|business unit/.test(e.message), fail);
    // Unguarded: an unreadable business unit or association keeps the role (no role in scope; not proved unused). An unreadable role
    // inventory is no "no role": it stops the whole teardown on both routes (readRoleInventory), never an empty list.
    if (fail === 'role') await assert.rejects(KIND_HANDLERS.role.resolve(sdk(fail), { name: 'Clerk' }), (e) => e.stopsTeardown === true && /role query failed .*prvDeleteSavedQuery/.test(e.message));
    else assert.deepStrictEqual(await KIND_HANDLERS.role.resolve(sdk(fail), { name: 'Clerk' }), [], fail);
  }
  assert.deepStrictEqual(await guarded.resolve(sdk(null), { name: 'Clerk' }), { items: [{ id: ROLE_ID, name: 'Clerk' }], kept: [] });
  await assert.rejects(guarded.resolve({ queryRecords: async () => [] }, { name: 'Clerk' }), /cannot read or delete security roles/);
  assert.deepStrictEqual(await KIND_HANDLERS.role.resolve({ queryRecords: async () => [] }, { name: 'Clerk' }), []);
});

// The role steps' evidence, on the REAL bundle through a fake transport: the SDK answers a page that names an `@odata.nextLink` as an
// array with a non-enumerable `hasMore: true` (engine/support/query-completeness.js). Both routes — the guarded listing and today's
// unguarded resolve — read it by one rule: an app association is enough to keep a role, NO association counts only on a complete
// answer, the role inventory is read to its end, and an inventory that is not complete stops the whole run: nothing further is deleted.
const ORIGIN = 'https://contoso.crm.dynamics.com';
const ROLE_2 = '6f3c1b2a-0000-4000-8000-00000000c002';
// Runs `use(sdk)` on a real-bundle SDK whose fake service answers `sets` (see below); a throw is answered as { threw: message }.
async function withRealSdk(sets, use) {
  const { withThrowawaySdk } = require('../../../../../../plugins/model-apps/scripts/host/throwaway-sdk.js');
  const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const sent = [];
  // Each entity set answers its pages in turn; a page is addressed by `$skiptoken=pN` in the next link the previous one named. A set
  // given as a function answers (url, page) itself — a query whose answer depends on its filter.
  sets = { businessunits: [{ value: [{ businessunitid: '6f3c1b2a-0000-4000-8000-00000000b0b0', parentbusinessunitid: null }] }], ...sets };
  const request = async ({ url, method }) => {
    const u = decodeURIComponent(url);
    sent.push(`${method} ${u}`);
    const logical = /LogicalName='(\w+)'/.exec(u);
    if (logical) return { statusCode: 200, headers: {}, body: JSON.stringify({ EntitySetName: `${logical[1]}s` }) };
    const set = /\/api\/data\/v9\.\d\/(\w+)/.exec(u)[1];
    const page = /\$skiptoken=p(\d)/.exec(u);
    const n = page ? Number(page[1]) : 0;
    const { '@test.status': status = 200, ...body } = (typeof sets[set] === 'function' ? sets[set](u, n) : sets[set][n]) || {};
    return { statusCode: status, headers: {}, body: JSON.stringify(body) };
  };
  const client = createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(48), request, sleep: async () => {} });
  const answer = await withThrowawaySdk({ env: ORIGIN, httpClient: client, prefix: 'teardown-role-evidence-test-' }, async (make) => {
    try { return await use(make()); } catch (e) { return { threw: e.message }; }
  });
  return { answer, sent };
}
async function realRoleResolve({ roles, apps }, guarded) {
  const handler = guarded ? { ...KIND_HANDLERS.role, guarded: true } : KIND_HANDLERS.role;
  return withRealSdk({ roles, appmodules: apps }, (sdk) => handler.resolve(sdk, { name: 'Clerk' }));
}
const nextLink = (set, n) => `${ORIGIN}/api/data/v9.0/${set}?$skiptoken=p${n}`;

test('a role is deleted only on complete evidence, on both routes: an empty association page that names a next page keeps it', async () => {
  const roles = [{ value: [roleRow()] }];
  // Control: a complete, empty association answer proves no app uses the role.
  assert.deepStrictEqual((await realRoleResolve({ roles, apps: [{ value: [] }] }, true)).answer, { items: [{ id: ROLE_ID, name: 'Clerk' }], kept: [] });
  assert.deepStrictEqual((await realRoleResolve({ roles, apps: [{ value: [] }] }, false)).answer, [{ id: ROLE_ID, name: 'Clerk' }]);
  // No row, but a next page: only that page can say whether another app uses the role.
  const cut = [{ value: [], '@odata.nextLink': nextLink('appmodules', 1) }, { value: [{ appmoduleid: '6f3c1b2a-0000-4000-8000-00000000a991' }] }];
  const guarded = await realRoleResolve({ roles, apps: cut }, true);
  assert.match(String(guarded.answer.threw), /could not be read/, 'guarded: the step is unresolved, the role not listed for deletion');
  assert.deepStrictEqual((await realRoleResolve({ roles, apps: cut }, false)).answer, [], 'unguarded: the role is kept');
});

test('the role inventory is read to its end, with no hard top, on both routes; an inventory that is not complete stops the run on both', async () => {
  const roles = [{ value: [roleRow()], '@odata.nextLink': nextLink('roles', 1) }, { value: [roleRow({ roleid: ROLE_2 })] }];
  const guarded = await realRoleResolve({ roles, apps: [{ value: [] }] }, true);
  assert.deepStrictEqual(guarded.answer, { items: [{ id: ROLE_ID, name: 'Clerk' }, { id: ROLE_2, name: 'Clerk' }], kept: [] });
  assert.ok(guarded.sent.some((s) => /\/roles\?.*\$skiptoken=p1/.test(s)), 'the second page of roles is read');
  assert.ok(!guarded.sent.some((s) => /\/roles\?.*\$top=/.test(s)), 'no hard top on the role query');
  const unguarded = await realRoleResolve({ roles, apps: [{ value: [] }] }, false);
  assert.deepStrictEqual(unguarded.answer, [{ id: ROLE_ID, name: 'Clerk' }, { id: ROLE_2, name: 'Clerk' }]);
  // An SDK that stops before the end says so on the array; both routes stop the whole run on such a scan.
  const partial = Object.defineProperty([roleRow()], 'hasMore', { value: true, enumerable: false });
  const sdk = {
    deleteSecurityRole: async () => {},
    queryRecords: async (entity) => (entity === 'businessunit' ? [{ businessunitid: '6f3c1b2a-0000-4000-8000-00000000b0b0', parentbusinessunitid: null }] : entity === 'role' ? partial : []),
  };
  for (const handler of [{ ...KIND_HANDLERS.role, guarded: true }, KIND_HANDLERS.role]) {
    await assert.rejects(handler.resolve(sdk, { name: 'Clerk' }), (e) => e.stopsTeardown === true && /more roles/.test(e.message));
  }
});

// Every row of the role inventory is read whole before any is selected, and a role is judged once, by its id, on both routes: the same
// id answered marked on one page and unmarked on another, or not as a managed role on one and a managed one on another, is evidence that
// disagrees with itself — kept, never also listed for deletion; its association is read once; a malformed row stops both routes alike.
const twoPages = (first, second) => [{ value: first, '@odata.nextLink': nextLink('roles', 1) }, { value: second }];
// The kept reason names what each read said, in order — never an ownership no read showed.
const conflictReason = (readings) => `the role query answered it with different evidence on different reads (${readings}), so whether it is this tooling's is unknown`;
test('a role the paged inventory answers with conflicting evidence is kept on both routes, never also listed for deletion', async () => {
  for (const [what, roles, readings] of [
    ['marked, then unmarked', twoPages([roleRow()], [roleRow({ description: null })]), 'unmanaged with this tooling\'s marker, then unmanaged without it'],
    ['unmarked, then marked', twoPages([roleRow({ description: 'hand-made' })], [roleRow()]), 'unmanaged without this tooling\'s marker, then unmanaged with this tooling\'s marker'],
    ['unmanaged, then managed', twoPages([roleRow()], [roleRow({ ismanaged: true })]), 'unmanaged with this tooling\'s marker, then managed'],
    ['marked, then unmarked under another casing of its id', twoPages([roleRow()], [roleRow({ roleid: ROLE_ID.toUpperCase(), description: null })]), 'unmanaged with this tooling\'s marker, then unmanaged without it'],
    ['managed, then unmarked', twoPages([roleRow({ ismanaged: true })], [roleRow({ description: null })]), 'managed, then unmanaged without this tooling\'s marker'],
  ]) {
    const guarded = await realRoleResolve({ roles, apps: [{ value: [] }] }, true);
    assert.strictEqual(guarded.answer.threw, `role ${roles[0].value[0].roleid}: ${conflictReason(readings)}`, `guarded, ${what}: the step is unresolved`);
    const kept = [{ id: roles[0].value[0].roleid, name: 'Clerk', reason: conflictReason(readings) }];
    assert.deepStrictEqual((await realRoleResolve({ roles, apps: [{ value: [] }] }, false)).answer, { items: [], kept }, `unguarded, ${what}: the role is not deleted; it is kept, with why`);
  }
  // Two other roles beside the conflicting one: each still settles on its own evidence (the unguarded route).
  const third = '6f3c1b2a-0000-4000-8000-00000000c003';
  const mixed = twoPages([roleRow(), roleRow({ roleid: ROLE_2 })], [roleRow({ description: null }), roleRow({ roleid: third, ismanaged: true })]);
  assert.deepStrictEqual((await realRoleResolve({ roles: mixed, apps: [{ value: [] }] }, false)).answer, { items: [{ id: ROLE_2, name: 'Clerk' }], kept: [{ id: ROLE_ID, name: 'Clerk', reason: conflictReason('unmanaged with this tooling\'s marker, then unmanaged without it') }] });
});

test('a role the paged inventory repeats is judged once, by one association read, on both routes', async () => {
  const roles = twoPages([roleRow()], [roleRow({ roleid: ROLE_ID.toUpperCase() })]);
  for (const guarded of [true, false]) {
    const { answer, sent } = await realRoleResolve({ roles, apps: [{ value: [] }] }, guarded);
    assert.deepStrictEqual(guarded ? answer : { items: answer, kept: [] }, { items: [{ id: ROLE_ID, name: 'Clerk' }], kept: [] }, `guarded ${guarded}`);
    assert.strictEqual(sent.filter((s) => /\/appmodules\?/.test(s)).length, 1, `guarded ${guarded}: one association read for the role`);
  }
});

test('a malformed row anywhere in the paged role inventory stops both routes the same way, before any role is selected', async () => {
  for (const [what, bad] of [['null', null], ['no id', { name: 'Clerk', description: SDK_ROLE_MARKER, ismanaged: false }], ['no managed state', { roleid: ROLE_2, name: 'Clerk', description: SDK_ROLE_MARKER }], ['an id that is no GUID', roleRow({ roleid: 'r-2' })]]) {
    for (const guarded of [true, false]) {
      const { answer, sent } = await realRoleResolve({ roles: twoPages([roleRow()], [bad]), apps: [{ value: [] }] }, guarded);
      assert.match(String(answer.threw), /could not be read whole/, `${what}, guarded ${guarded}`);
      assert.ok(!sent.some((s) => /\/appmodules\?/.test(s)), `${what}, guarded ${guarded}: no role was judged before every row was read`);
    }
  }
});

// The same rule for the whole RUN, through the real planner and runner on the real bundle: persona A's inventory answers a valid role on
// page 1 and, on page 2 (or at the SDK's answer), something that is not a whole inventory; persona B's is whole. Every such inventory
// stops the teardown on both routes — A's step is the survivor (unresolved), B's role is not attempted, nothing further is deleted and
// the run is not ok — never A's step read as "not found", or failing alone, while the run goes on to delete B's. A teardown is not
// transactional: a role an earlier step deleted stays deleted; the promise is that nothing FURTHER is. The deletes are recorded, not sent.
const ROLE_B = '6f3c1b2a-0000-4000-8000-00000000c0b1';
async function realRoleRun(t, { second, page2, roleAnswer } = {}, guarded = false) {
  const spec = { personas: ['A', 'B'].map((persona) => ({ persona, jobs: [{ name: 'w', privileges: [] }] })) };
  const pagesOf = {
    A: [{ value: [roleRow({ name: 'A' })], '@odata.nextLink': `${nextLink('roles', 1)}&persona=A` }, page2 || { value: [second] }],
    B: [{ value: [roleRow({ roleid: ROLE_B, name: 'B' })] }],
  };
  const deletes = [];
  // The exact read of one role's id that proves a guarded delete (engine/teardown/guarded.js role.confirmAbsent). The deletes are recorded,
  // not sent, so a recorded one reads as gone and any other as there.
  const exact = (u) => /roleid eq ([0-9a-f-]{36})/.exec(u);
  const roles = (u, n) => (exact(u) ? { value: deletes.includes(exact(u)[1]) ? [] : [{ roleid: exact(u)[1] }] }
    : pagesOf[/persona=(\w)|name eq '(\w)'/.exec(u).slice(1).find(Boolean)][n]);
  const events = [];
  const { answer } = await withRealSdk({ roles, appmodules: [{ value: [] }] }, (sdk) => {
    if (guarded) markGuardedDeletes(sdk, true);
    // The bundle's remote deletes are guarded (engine/transport/push-result.js guardedDeletesOf), so the SDK it makes carries the mark
    // already. Today's route — the kinds' own handlers, which an SDK without guarded deletes is torn down by — is reached by hiding it.
    const route = (key) => guarded || typeof key !== 'symbol' || key.description !== 'compat guarded deletes';
    const recording = new Proxy(sdk, ownFamilies({ get(target, key) {
      if (!route(key)) return undefined;
      if (key === 'deleteSecurityRole') return async (id) => { deletes.push(id); };
      // An answer the SDK itself gives for A's inventory (a cut-short list, a non-list), in place of what the pages say.
      const answered = async (entity, o) => (entity === 'role' && /'A'/.test(o.filter) ? roleAnswer : target.queryRecords(entity, o));
      if (key === 'queryRecords' && roleAnswer) return answered;
      // A reader reaching the member where the SDK places it (engine/support/sdk-families.js) gets the same answer.
      if (key === FAMILIES && roleAnswer) return familiesWith(target, { queryRecords: answered });
      const v = Reflect.get(target, key);
      return typeof v === 'function' ? v.bind(target) : v;
    } }));
    return runTeardown(spec, { apply: true, workspaceDir: workspace(t), env: ORIGIN }, { sdk: recording, emit: (e) => events.push(e) });
  });
  return { result: answer, deletes, line: (re) => events.filter((e) => e.status !== 'start' && re.test(e.label)).pop() };
}
const ROLE_A_STEP = 'security role "A"';

test('a role inventory not read whole stops the WHOLE teardown on both routes: nothing further is deleted, A unresolved, B not attempted', async (t) => {
  // Control (today's route): with A's second page whole, every role goes.
  const whole = await realRoleRun(t, { second: roleRow({ roleid: ROLE_2, name: 'A' }) });
  assert.strictEqual(whole.result.ok, true, JSON.stringify(whole.result.errors));
  assert.deepStrictEqual(whole.deletes, [ROLE_ID, ROLE_2, ROLE_B]);
  const cutShort = Object.defineProperty([roleRow({ name: 'A' })], 'hasMore', { value: true, enumerable: false });
  for (const [what, over] of [
    ['a malformed (null) row on page 2', { second: null }],
    ['page 2 failing', { page2: { '@test.status': 400, error: { code: '0x80040203', message: 'the page could not be read' } } }],
    ['page 2 answering {}', { page2: {} }],
    ['page 2 answering { value: {…} }', { page2: { value: { wrong: true } } }],
    ['the SDK answering a list that says more roles exist', { roleAnswer: cutShort }],
    ['the SDK answering no list', { roleAnswer: {} }],
  ]) {
    for (const guarded of [false, true]) {
      const at = `${what}, guarded ${guarded}`;
      const { result, deletes, line } = await realRoleRun(t, over, guarded);
      assert.deepStrictEqual(deletes, [], `${at}: nothing further is deleted — not A's valid role, not B's`);
      assert.strictEqual(result.ok, false, at);
      assert.deepStrictEqual(result.survivors, [{ step: ROLE_A_STEP, id: null, outcome: 'unresolved', cause: 'resolve-unproven' }], at);
      const a = line(/^security role "A"/);
      assert.deepStrictEqual([a.skip, a.label], ['unresolved', `${ROLE_A_STEP} (kept — unresolved: ${CAUSES['resolve-unproven'].words})`], at);
      const b = line(/^security role "B"/);
      assert.deepStrictEqual([b.status, b.skip, b.label], ['skip', 'not-attempted', stoppedLabel('security role "B"', ROLE_A_STEP)], at);
    }
  }
});

test('a role kept because its evidence conflicts is reported as kept, with what each read said — never as "not found" — and the run goes on (today\'s route)', async (t) => {
  // A's role read again on page 2 under the same id, unmarked: kept, said so, and B's role still goes.
  const kept = conflictReason('unmanaged with this tooling\'s marker, then unmanaged without it');
  const { result, deletes, line } = await realRoleRun(t, { second: roleRow({ name: 'A', description: null }) });
  assert.deepStrictEqual(deletes, [ROLE_B], 'the conflicting role is not deleted; B\'s is');
  assert.strictEqual(result.ok, true, 'a deliberate keep from a complete inventory');
  const a = line(/^security role "A"/);
  assert.deepStrictEqual([a.status, a.skip, a.label], ['skip', 'kept', `${ROLE_A_STEP} (${ROLE_ID} "A" (kept — ${kept}))`]);
  assert.ok(result.skipped.includes(`${ROLE_ID} "A" (kept — ${kept})`), JSON.stringify(result.skipped));
  // The guarded route (the bundle's own) leaves such a role unresolved instead, and the run stops there: nothing is deleted.
  const guarded = await realRoleRun(t, { second: roleRow({ name: 'A', description: null }) }, true);
  assert.deepStrictEqual([guarded.deletes, guarded.result.ok, guarded.result.survivors], [[], false, [{ step: ROLE_A_STEP, id: null, outcome: 'unresolved', cause: 'resolve-unproven' }]]);
});

// --- words ------------------------------------------------------------------------------------------------------------------------

test('a refusal is said in its own words: only a row another identity last modified says "modified"', async () => {
  const words = async (err, ctx) => { const v = await classifyRefusedDelete(err, ctx); return refusalParts([{ id: 'x', reason: v.outcome, cause: v.cause }])[0]; };
  assert.strictEqual(await words(sdkError('INVALID_ARGUMENT', ROLE.modifier), WORDS), '1 kept — protected: this tooling\'s identity created it, and another identity modified it since');
  assert.strictEqual(await words(sdkError('INVALID_ARGUMENT', ROLE.creator), WORDS), '1 not deleted — not this tooling\'s: another identity created it');
  assert.strictEqual(await words(sdkError('INVALID_ARGUMENT', ROLE.foreign), WORDS), '1 not deleted — not this tooling\'s: it is managed, or does not carry this tooling\'s marker');
  assert.strictEqual(await words(forbidden(), { status: 403 }), '1 kept — unresolved: the signed-in identity may not read or delete it (HTTP 401/403)');
  assert.strictEqual(await words(conflict()), '1 kept — protected: it changed after this teardown read it (a concurrent edit), so its conditional delete was refused');
  for (const cause of Object.keys(CAUSES).filter((c) => c !== 'modified-by-other')) assert.doesNotMatch(CAUSES[cause].words, /modified/, cause);
});

test('the step report counts each cause, foreign first; a protected or unresolved row is what stops the run, and it is said so', () => {
  const skipped = [
    { id: 'a', reason: 'unresolved', cause: 'access-denied' },
    { id: 'b', reason: 'protected', cause: 'changed-since-read', detail: 'Precondition Failed' },
    { id: 'c', reason: 'foreign', cause: 'managed-or-foreign' },
    { id: 'd', reason: 'protected', cause: 'changed-since-read' },
    { id: 'e', reason: 'undeletable' },
    { id: 'f', reason: 'protected', cause: 'access-denied' }, // a cause of another class is not counted under this one
  ];
  assert.deepStrictEqual(refusalParts(skipped), [
    '1 not deleted — not this tooling\'s: it is managed, or does not carry this tooling\'s marker',
    `2 kept — protected: ${CAUSES['changed-since-read'].words}`,
    `1 kept — unresolved: ${CAUSES['access-denied'].words}`,
  ]);
  const step = { label: 'view "Open" (new_widget)' };
  assert.strictEqual(keptRowsError(step, 1, [{ id: 'c', reason: 'foreign', cause: 'managed-or-foreign' }, { id: 'e', reason: 'undeletable' }]), null);
  const err = keptRowsError(step, 1, skipped.slice(0, 2));
  assert.strictEqual(err.keptRows, 'unresolved', 'any unresolved row makes the step unresolved');
  assert.deepStrictEqual(err.survivorRows, [{ step: step.label, id: 'a', outcome: 'unresolved', cause: 'access-denied' }, { step: step.label, id: 'b', outcome: 'protected', cause: 'changed-since-read' }]);
  assert.strictEqual(keptRowsError(step, 0, [skipped[1]]).keptRows, 'protected');
  assert.match(err.label, /^view "Open" \(new_widget\) \(1 deleted, 1 kept — protected: .*, 1 kept — unresolved: /);
  assert.strictEqual(err.message, `kept a row this teardown owns (row a — unresolved: ${CAUSES['access-denied'].words}; row b — protected: ${CAUSES['changed-since-read'].words} (answer: Precondition Failed)); the teardown stops here — nothing after this step runs (no parent, table, choice or solution delete, no evidence clean-up), and a re-run reads these rows again`);
  const unproven = resolveUnprovenError(step, new Error('Forbidden'));
  assert.deepStrictEqual([unproven.keptRows, unproven.survivorRows], ['unresolved', [{ step: step.label, id: null, outcome: 'unresolved', cause: 'resolve-unproven' }]]);
  assert.match(unproven.message, /failed \(Forbidden\)/);
  assert.match(resolveUnprovenError(step, null).message, /answered no complete listing/);
  assert.strictEqual(stoppedLabel('table new_widget', step.label), 'table new_widget (not attempted — the teardown stopped at view "Open" (new_widget), which kept a row this teardown owns as protected or unresolved)');
  assert.strictEqual(survivorClearRefusal(err.survivorRows), 'the teardown stopped at view "Open" (new_widget), which kept a row it owns as protected or unresolved; the workspace (its tombstone and page evidence) is kept for a re-run, which reads that row again');
});

// --- the order ----------------------------------------------------------------------------------------------------------------------

const { widgetSpec, APP, widgetWorld } = require('../helpers/teardown-world.js');

test('the order invariant: guarded children before their parents, and — only once a handler is guarded — the page manifest after everything', () => {
  const plan = planTeardown(widgetSpec(APP));
  const at = (kind) => plan.map((s, i) => (s.kind === kind ? i : -1)).filter((i) => i >= 0);
  const [table] = at('table');
  const [choice] = at('globalChoice');
  const [solution] = at('solution');
  assert.ok(at('view').every((i) => i < table) && table < choice && choice < solution, plan.map((s) => s.kind).join(','));
  const isManifest = (s) => / \(page manifest\)$/.test(s.label);
  assert.ok(plan.findIndex(isManifest) < choice, 'today the manifest is deleted between the table and the choice');
  // No handler guarded: the very plan, in the very order — today's writes are not reordered.
  const guardOf = (...kinds) => createRunGuard({ handlers: Object.fromEntries(kinds.map((k) => [k, { guarded: true }])) });
  assert.strictEqual(planFor(plan, guardOf()).plan, plan);
  const guarded = planFor(plan, guardOf('globalChoice')).plan;
  assert.ok(isManifest(guarded[guarded.length - 1]), 'the manifest is the last step');
  assert.deepStrictEqual(guarded.filter((s) => !isManifest(s)), plan.filter((s) => !isManifest(s)), 'nothing else moves');
  // A declared web resource that only shares a name with no manifest is not evidence.
  assert.deepStrictEqual(planFor(planTeardown(widgetSpec()), guardOf('view')).plan.map((s) => s.label), planTeardown(widgetSpec()).map((s) => s.label));
});

// --- the stop rule, through runTeardown ---------------------------------------------------------------------------------------------

const VIEW = 'view "Open widgets" (new_widget)';
const stopped = (line, at = VIEW) => assert.deepStrictEqual([line.status, line.skip, line.label], ['skip', 'not-attempted', stoppedLabel(line.label.replace(/ \(not attempted — .*$/, ''), at)]);
const assertStoppedAfter = (world, run, at = VIEW) => {
  for (const re of [/^table /, /^global choice /, /^solution /]) stopped(run.line(re), at);
  assert.ok(['table', 'choice', 'solution'].every((r) => world.rows.has(r)), 'nothing that would remove the kept row went');
};

test('a protected view stops the teardown: its table, the choice and the solution are not attempted; the run is incomplete and names the row', async (t) => {
  const world = widgetWorld(t, { viewDelete: [conflict()] });
  const run = await world.run();
  const { result, events, line } = run;
  assert.strictEqual(result.ok, false, 'incomplete: a nonzero exit');
  assert.deepStrictEqual(result.survivors, [{ step: VIEW, id: 'view', outcome: 'protected', cause: 'changed-since-read' }]);
  assert.deepStrictEqual(result.errors.map((e) => e.step), [VIEW]);
  assert.match(result.errors[0].message, /^kept a row this teardown owns \(row view — protected: it changed after this teardown read it .*\); the teardown stops here/);
  assert.deepStrictEqual(world.writes, ['view'], 'no other delete was sent');
  assert.deepStrictEqual([line(/^view /).status, line(/^view /).skip, line(/^view /).label], ['skip', 'protected', `${VIEW} (0 deleted, 1 kept — protected: ${CAUSES['changed-since-read'].words})`]);
  assertStoppedAfter(world, run);
  assert.ok(!events.some((e) => e.status === 'error'), 'a kept row is not reported as a failed step');
});

test('a survivor among several rows: the rows before it are deleted, the rest of the step is not attempted, and no later answer can hide it', async (t) => {
  const world = widgetWorld(t, { views: ['v1', 'v2', 'v3'], viewDelete: [undefined, conflict(), serverError()] });
  const run = await world.run();
  assert.deepStrictEqual(world.writes, ['v1', 'v2'], 'v3 — whose 500 could have overwritten the verdict — is never sent');
  assert.deepStrictEqual(run.result.deleted, { view: ['v1'] });
  assert.deepStrictEqual(run.result.survivors.map((r) => [r.id, r.outcome]), [['v2', 'protected']]);
  assert.match(run.line(/^view /).label, /\(1 deleted, 1 kept — protected: .*, 1 not attempted\)$/);
  assertStoppedAfter(world, run);
});

test('an answer that proves nothing is unresolved and stops the run: a 503, a 403, a delete without a receipt, a fail-closed check, an unconfirmed 404', async (t) => {
  const failClosed = Object.assign(new Error('the ownership read failed'), { failClosed: true });
  for (const [reply, cause] of [[serverError(503), 'ambiguous'], [forbidden(), 'access-denied'], [() => undefined, 'receipt-unproven'], [failClosed, 'check-failed'], [notFound(), 'absence-unproven']]) {
    const world = widgetWorld(t, { viewDelete: [reply], confirmAbsent: (rows, item) => !rows.has(item.id) });
    const run = await world.run();
    assert.strictEqual(run.result.ok, false, cause);
    assert.deepStrictEqual(run.result.survivors.map((r) => [r.outcome, r.cause]), [['unresolved', cause]]);
    assert.strictEqual(run.line(/^view /).skip, 'unresolved');
    assert.doesNotMatch(run.line(/^view /).label, cause === 'access-denied' ? /changed|modified/ : /^$/, 'least privilege is never called a concurrent edit');
    assertStoppedAfter(world, run);
  }
});

test('a guarded find that fails or answers no complete listing is unresolved, never "nothing there": nothing at all is deleted', async (t) => {
  const answers = [() => { throw notFound(); }, () => ({}), () => null, () => ({ items: null }), () => ({ items: [], complete: false }), () => [{ name: 'view' }], () => ({ items: [], readError: 'page 2 failed' })];
  for (const resolveView of answers) {
    const world = widgetWorld(t, { resolveView });
    const run = await world.run();
    assert.strictEqual(run.result.ok, false, String(resolveView));
    assert.deepStrictEqual(run.result.survivors, [{ step: VIEW, id: null, outcome: 'unresolved', cause: 'resolve-unproven' }]);
    assert.strictEqual(run.line(/^view /).label, `${VIEW} (kept — unresolved: ${CAUSES['resolve-unproven'].words})`);
    assert.deepStrictEqual(world.writes, []);
    assertStoppedAfter(world, run);
  }
});

test('two consecutive teardowns and a third: nothing is persisted — each run reads the row again, stops again while it is changed, and goes on once it is not', async (t) => {
  const dir = workspace(t);
  const world = widgetWorld(t, { viewDelete: [conflict(), conflict()], confirmAbsent: (rows, item) => !rows.has(item.id) });
  const first = await world.run({ workspaceDir: dir });
  assert.strictEqual(first.result.ok, false);
  assert.deepStrictEqual(fs.readdirSync(dir), [], 'nothing about the survivor is written to the workspace');
  const second = await world.run({ workspaceDir: dir });
  assert.deepStrictEqual(second.result.survivors, first.result.survivors, 'refused again, and stopped again');
  assert.deepStrictEqual(world.writes, ['view', 'view'], 'the row is read and sent its conditional delete again; nothing else is');
  assertStoppedAfter(world, second);
  // The maker settled the row: the third run deletes it and the rest.
  const third = await world.run({ workspaceDir: dir });
  assert.strictEqual(third.result.ok, true, JSON.stringify(third.result.errors));
  assert.strictEqual(third.result.survivors, undefined);
  assert.deepStrictEqual(world.writes, ['view', 'view', 'view', 'table', 'choice', 'solution']);
});

test('already gone, proven by the authoritative read: a step that found nothing, and the table goes as before', async (t) => {
  const world = widgetWorld(t, {
    viewDelete: [(rows) => { rows.delete('view'); throw notFound(); }],
    confirmAbsent: (rows, item) => !rows.has(item.id),
  });
  const { result, line } = await world.run();
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  assert.deepStrictEqual([line(/^view /).skip, line(/^view /).label], ['not-found', `${VIEW} (not found)`]);
  assert.deepStrictEqual(result.deleted.view, undefined, 'proven absent is not a deletion');
  assert.deepStrictEqual([...world.rows], []);
});

test('a duplicate in a guarded listing is sent one delete; the second is "already handled"', async (t) => {
  const world = widgetWorld(t, { resolveView: (rows) => (rows.has('view') ? [{ id: 'view' }, { id: 'VIEW' }] : []) });
  const { result, line } = await world.run();
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  assert.deepStrictEqual(world.writes, ['view', 'table', 'choice', 'solution']);
  assert.strictEqual(line(/^view /).label, `${VIEW} (1 deleted, 1 already handled)`);
});

test('a row not this tooling\'s does not stop the run, and is not promised to survive: the table goes — taking it with it, as today', async (t) => {
  const world = widgetWorld(t, { viewDelete: [sdkError('INVALID_ARGUMENT', ROLE.foreign)], trustWords: true });
  const { result, line } = await world.run();
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  assert.strictEqual(result.survivors, undefined);
  assert.deepStrictEqual([line(/^view /).status, line(/^view /).label], ['ok', `${VIEW} (0 deleted, 1 not deleted — not this tooling's: ${CAUSES['managed-or-foreign'].words})`]);
  assert.deepStrictEqual(world.writes, ['view', 'table', 'choice', 'solution']);
  assert.deepStrictEqual([...world.rows], [], 'the table\'s delete removed the view with it');
});

const manifestWorld = (t, over) => {
  const manifest = planTeardown(widgetSpec(APP)).find((s) => / \(page manifest\)$/.test(s.label));
  const world = widgetWorld(t, {
    ...over,
    extra: {
      spec: APP,
      handlers: (rows, writes) => {
        rows.add('manifest');
        return {
          webResource: { resolve: async (sdk, target) => (target.name === manifest.target.name && rows.has('manifest') ? [{ id: 'manifest', name: target.name }] : []), del: async () => { writes.push('manifest'); rows.delete('manifest'); } },
          ...(over.handlers ? over.handlers(rows, writes) : {}),
        };
      },
    },
  });
  return { world, manifest };
};

test('the evidence goes last: a survivor met after the table — [table, manifest, choice] with a protected choice — keeps the page manifest', async (t) => {
  const { world, manifest } = manifestWorld(t, {
    guarded: false,
    handlers: (rows, writes) => ({ globalChoice: { guarded: true, resolve: async () => (rows.has('choice') ? [{ id: 'choice' }] : []), del: async () => { writes.push('choice'); throw conflict(); } } }),
  });
  const { result, line, events } = await world.run();
  assert.strictEqual(result.ok, false);
  assert.deepStrictEqual(world.writes, ['view', 'table', 'choice'], 'the manifest, between the table and the choice today, is not deleted');
  assert.ok(world.rows.has('manifest') && world.rows.has('solution'));
  const CHOICE = 'global choice new_size';
  assert.strictEqual(line(/\(page manifest\)/).label, stoppedLabel(manifest.label, CHOICE));
  assert.strictEqual(events[events.length - 1].label, stoppedLabel(manifest.label, CHOICE), 'it is the last step of the run');
  assert.strictEqual(line(/^solution /).label, stoppedLabel('solution S', CHOICE));
});

test('a survivor keeps the page evidence too: the page manifest is not attempted although the pages step succeeded', async (t) => {
  const { world, manifest } = manifestWorld(t, { viewDelete: [conflict()] });
  const { result, line } = await world.run();
  assert.strictEqual(result.ok, false);
  assert.strictEqual(line(/\(page manifest\)/).label, stoppedLabel(manifest.label, VIEW));
  assert.ok(world.rows.has('manifest'));
});

test('a page proven absent settles its teardown receipt, never a create that was never acknowledged — and it is not counted deleted', async (t) => {
  const P1 = '6f3c1b2a-0000-4000-8000-00000000d001';
  const P2 = '6f3c1b2a-0000-4000-8000-00000000d002';
  const app = planTeardown(widgetSpec(APP)).find((s) => s.kind === 'genpage').target.appUnique;
  // P1 is gone between the find and the delete: the delete answers "not found", or answers with no receipt; the read proves it gone.
  for (const [goneAnswer, answered] of [[() => { throw notFound(); }, false], [() => undefined, true]]) {
    const dir = workspace(t);
    records.recordPagePending(dir, app, 'one', P1, 'One', ENV, 'a'.repeat(64));
    records.recordPagePending(dir, app, 'two', P2, 'Two', ENV, 'b'.repeat(64));
    const world = widgetWorld(t, {
      views: [],
      extra: {
        spec: APP,
        handlers: (rows, writes) => {
          rows.add(P1);
          rows.add(P2);
          return {
            genpage: {
              guarded: true,
              receipt: (answer) => (answer && answer.receipt) || null,
              confirmAbsent: async (sdk, item) => !rows.has(item.id),
              resolve: async () => [P1, P2].filter((id) => rows.has(id)).map((id) => ({ id, key: id === P1 ? 'one' : 'two', name: id === P1 ? 'One' : 'Two' })),
              del: async (sdk, item) => {
                writes.push(item.id);
                rows.delete(item.id);
                return item.id === P1 ? goneAnswer() : { receipt: 'deleted' };
              },
            },
          };
        },
      },
    });
    const { result, line } = await world.run({ workspaceDir: dir, sdk: { dataverse: { get: async () => ({ status: 200, body: { value: [] } }) } } });
    assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
    assert.deepStrictEqual(result.deleted.genpage, [P2]);
    assert.deepStrictEqual(records.readPageOwnership(dir, app, ENV).teardown, [], 'both teardown receipts are settled');
    assert.deepStrictEqual([...records.readPendingCreations(dir, app, ENV).keys()], ['one'], 'the absent page\'s pending create is kept; the deleted one\'s is settled');
    // A delete that ANSWERED, with no receipt, and a read then proved the page gone, is said as such: it may be what removed the page.
    assert.strictEqual(line(/^generative pages/).label, `generative pages proven for this app (1 deleted${answered ? ', 1 gone after its delete answered (a read proved it gone)' : ''})`);
  }
});

test('no handler is guarded on today\'s bundle: no old path yields protected or unresolved, and no new store is opened', async (t) => {
  assert.deepStrictEqual(Object.entries(KIND_HANDLERS).filter(([, h]) => h && h.guarded === true).map(([k]) => k), []);
  // The very errors that stop a guarded step read as they always did on an unguarded one: a 412 or 403 is a failed step that keeps
  // nothing else (the table goes), a 404 is a delete.
  const world = widgetWorld(t, { guarded: false, viewDelete: [conflict()] });
  const { result, line } = await world.run();
  assert.deepStrictEqual([line(/^view /).status, line(/^table /).status, line(/^solution /).skip], ['error', 'ok', 'kept']);
  assert.strictEqual(result.survivors, undefined);
  for (const err of [conflict(), forbidden()]) {
    await assert.rejects(deleteStep({}, { del: async () => { throw err; } }, [{ id: 'v-1' }]), (e) => e === err);
  }
  assert.deepStrictEqual(await deleteStep({}, { del: async () => { throw notFound(); } }, [{ id: 'v-1' }]), { deletedIds: ['v-1'], absentIds: [], skippedIds: [], skipped: [] });
});

// Only today's own reads list it (the standalone fence, which tolerates a failure): no survivor store is opened, so none can fail the run.
test('an unguarded data-only apply opens no new store: a workspace listing that fails with EACCES leaves it ok, as it did before', async (t) => {
  const dir = workspace(t);
  const world = widgetWorld(t, { guarded: false });
  const original = fs.readdirSync;
  fs.readdirSync = (p, ...rest) => {
    if (path.resolve(String(p)).toLowerCase().startsWith(path.resolve(dir).toLowerCase())) { throw Object.assign(new Error(`EACCES: permission denied, scandir '${p}'`), { code: 'EACCES' }); }
    return original.call(fs, p, ...rest);
  };
  try {
    const { result } = await world.run({ workspaceDir: dir });
    assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  } finally {
    fs.readdirSync = original;
  }
});

// --- versions ---------------------------------------------------------------------------------------------------------------------

test('a concrete version is an ETag a read answered: a wildcard, none or a non-string is not one, and a weak tag only where weak will do', () => {
  assert.strictEqual(concreteVersion('W/"1234567"'), 'W/"1234567"');
  assert.strictEqual(concreteVersion(' "abc" '), '"abc"');
  for (const odd of ['*', ' * ', 'W/*', '"*"', 'W/"*"', 'w/"*"', '""', 'W/""', 'W/', '', '  ', null, undefined, 5, {}, ['W/"1"']]) {
    assert.strictEqual(concreteVersion(odd), null, JSON.stringify(odd));
  }
  assert.strictEqual(concreteVersion('W/"5"', { strong: true }), null);
  assert.strictEqual(concreteVersion('"5"', { strong: true }), '"5"');
});

// --- the command bar --------------------------------------------------------------------------------------------------------------

const TABLE_ID = '6f3c1b2a-0000-4000-8000-00000000a001';
const row = (id, parent = null, over = {}) => ({ appactionid: id, _parentappactionid_value: parent, contextvalue: 'new_widget', _contextentity_value: TABLE_ID, '@odata.etag': `W/"${id}1"`, ...over });
const reviewed = (rows) => ({ entity: 'new_widget', metadataId: TABLE_ID, complete: true, rows: rows.map((r) => ({ id: r.appactionid, version: r['@odata.etag'] })) });
const scope = (over) => {
  const contextRows = over.contextRows || [];
  return commandBarScope({ entity: 'new_widget', metadataId: TABLE_ID, ownsTable: true, contextRows, barRows: contextRows, complete: { byName: true, byTableId: true }, preview: reviewed(contextRows), ...over });
};

test('the command bar is one scope only when both complete reads and the reviewed snapshot name the same rows of this table at the same versions', () => {
  // A flyout three deep (anchor, group, button) plus a top-level button, read in different orders: one scope, children first.
  const bar = [row('A'), row('g', 'A'), row('b1', 'g'), row('top')];
  const ok = scope({ contextRows: bar, barRows: [bar[3], bar[2], bar[1], bar[0]] });
  assert.deepStrictEqual([ok.ok, ok.finding], [true, null]);
  assert.deepStrictEqual(ok.members, [{ id: 'b1', version: 'W/"b11"' }, { id: 'g', version: 'W/"g1"' }, { id: 'a', version: 'W/"A1"' }, { id: 'top', version: 'W/"top1"' }], 'ids compare lower-cased');

  const refused = (over, key, ids) => {
    const r = scope(over);
    assert.deepStrictEqual([r.ok, r.finding], [false, 'scope-mismatch'], JSON.stringify(over));
    assert.deepStrictEqual(r.mismatch[key], ids, key);
    assert.match(r.detail, /^the command bar of new_widget is not the scope that was reviewed: .*; nothing is deleted$/);
  };
  // Table GUID vs name only: a row bound by name only, and one bound to the table id the name read does not name.
  const legacy = row('legacy', null, { _contextentity_value: null });
  refused({ contextRows: [row('A'), legacy], barRows: [row('A')] }, 'onlyByName', ['legacy']);
  const byIdOnly = row('x', null, { contextvalue: null });
  refused({ contextRows: [row('A')], barRows: [row('A'), byIdOnly], preview: reviewed([row('A'), byIdOnly]) }, 'onlyByTableId', ['x']);
  // A foreign button: bound to another table, by name or by id.
  refused({ contextRows: [row('A'), row('f', null, { contextvalue: 'account' })] }, 'wrongTable', ['f']);
  refused({ contextRows: [row('A'), row('f', null, { _contextentity_value: 'another-id' })] }, 'wrongTable', ['f']);
  // A button nested under a row outside the bar, and a parent cycle (reported, never followed for ever).
  refused({ contextRows: [row('b', 'elsewhere')] }, 'parentOutside', ['b']);
  refused({ contextRows: [row('p', 'q'), row('q', 'p')] }, 'cyclic', ['p', 'q']);
  // The same row described differently by the two reads: one says its parent is outside the bar, the other says it has none.
  refused({ contextRows: [row('A'), row('button', 'outside')], barRows: [row('A'), row('button', null)], preview: reviewed([row('A'), row('button')]) }, 'contradictory', ['button']);
  // A row read twice by one read.
  refused({ contextRows: [row('A'), row('A')], barRows: [row('A')], preview: reviewed([row('A')]) }, 'duplicate', ['a']);
  // A button added after the dry run (a later or foreign button on the same owned table), one gone since, one changed since, one with no version.
  refused({ contextRows: [row('A'), row('late')], preview: reviewed([row('A')]) }, 'added', ['late']);
  refused({ contextRows: [row('A')], preview: reviewed([row('A'), row('gone')]) }, 'missing', ['gone']);
  refused({ contextRows: [row('A', null, { '@odata.etag': 'W/"99"' })], preview: reviewed([row('A')]) }, 'changed', ['a']);
  refused({ contextRows: [row('A', null, { '@odata.etag': undefined })], preview: { ...reviewed([row('A')]), rows: [{ id: 'A', version: null }] } }, 'changed', ['a']);
  // A wildcard version, read now and reviewed: no conditional delete can carry it, so it never agrees — not even with itself.
  const wild = row('A', null, { '@odata.etag': '*' });
  refused({ contextRows: [wild], preview: reviewed([wild]) }, 'changed', ['a']);
  refused({ contextRows: [row('A', null, { '@odata.etag': 'W/"*"' })], preview: reviewed([row('A', null, { '@odata.etag': 'W/"*"' })]) }, 'changed', ['a']);
  refused({ contextRows: [row('A', null, { '@odata.etag': 7 })], preview: { ...reviewed([row('A')]), rows: [{ id: 'A', version: 7 }] } }, 'changed', ['a']);
});

test('the command bar of a table the spec does not create is never in scope; an incomplete read, no reviewed snapshot, another table or a malformed row is refused', () => {
  const bar = [row('A')];
  assert.deepStrictEqual(scope({ ownsTable: false, contextRows: bar }).finding, 'not-owned');
  assert.strictEqual(scope({ ownsTable: false, contextRows: bar }).detail, FOREIGN_BAR_REASON);
  assert.strictEqual(scope({ ownsTable: 'yes', contextRows: bar }).finding, 'not-owned');
  for (const complete of [undefined, { byName: true }, { byName: true, byTableId: false }, { byName: 'yes', byTableId: true }]) {
    assert.strictEqual(scope({ contextRows: bar, complete }).finding, 'incomplete', JSON.stringify(complete));
  }
  for (const preview of [undefined, null, { ...reviewed(bar), complete: false }, { ...reviewed(bar), rows: undefined }]) {
    assert.strictEqual(scope({ contextRows: bar, preview }).finding, 'unreviewed', JSON.stringify(preview));
  }
  assert.strictEqual(scope({ contextRows: bar, metadataId: null }).finding, 'table-changed', 'a table whose id is unknown');
  assert.strictEqual(scope({ contextRows: bar, metadataId: '6f3c1b2a-0000-4000-8000-00000000a002' }).finding, 'table-changed', 'a re-created same-named table');
  assert.strictEqual(scope({ contextRows: bar, preview: { ...reviewed(bar), entity: 'new_other' } }).finding, 'table-changed');
  const unreadable = [null, 'x', {}, { entity: 'new_widget', ownsTable: true, contextRows: bar }, { entity: 'new_widget', ownsTable: true, contextRows: [{}], barRows: bar, complete: { byName: true, byTableId: true }, metadataId: TABLE_ID, preview: reviewed(bar) },
    { entity: 'new_widget', ownsTable: true, contextRows: bar, barRows: bar, complete: { byName: true, byTableId: true }, metadataId: TABLE_ID, preview: { ...reviewed(bar), rows: [{}] } },
    { entity: 'new_widget', ownsTable: true, contextRows: bar, get barRows() { throw new Error('getter'); } }];
  unreadable.forEach((input, i) => {
    const r = commandBarScope(input);
    assert.deepStrictEqual([r.ok, r.finding, r.members], [false, 'bad-input', []], `input #${i}`);
  });
  // A malformed row is never read as a top-level one or as bound to this table: a numeric or empty parent, a row a read answered
  // without the field it selects by.
  const malformed = [
    { contextRows: [row('A'), row('b', 7)] },
    { contextRows: [row('A'), row('b', '')] },
    { contextRows: [row('A'), row('b', { id: 'A' })] },
    { contextRows: [row('A')], barRows: [row('A', null, { _contextentity_value: null })] },
    { contextRows: [row('A', null, { contextvalue: null })], barRows: [row('A')] },
    { contextRows: [row('A', null, { contextvalue: 7 })] },
  ];
  malformed.forEach((over, i) => assert.strictEqual(scope(over).finding, 'bad-input', `malformed #${i}`));
});

test('the dry run says what today\'s apply deletes for a command bar — the only line of today\'s command line that changes', async () => {
  const spec = { ...widgetSpec(), commands: [{ entity: 'new_widget', label: 'Go', library: 'new_widget.js', function: 'W.go' }, { entity: 'account', label: 'Go', library: 'new_widget.js', function: 'W.go' }] };
  const plan = planTeardown(spec);
  const dry = await runTeardown(spec, { apply: false });
  const changed = dry.plan.map((line, i) => [plan[i].label, line]).filter(([was, now]) => was !== now);
  // Before: the dry run said only the step's label for both bars.
  assert.deepStrictEqual(changed.map(([was]) => was), ['command bar for new_widget', 'command bar for account']);
  assert.deepStrictEqual(changed.map(([, now]) => now), [
    "command bar for new_widget (would delete — the command bar of new_widget, a table this spec creates: first the command rows a listing finds bound to it (contextvalue eq 'new_widget', at most 200, children first; a listing that fails deletes none of them), then the bar; buttons on other tables are not touched)",
    `command bar for account (kept — ${FOREIGN_BAR_REASON})`,
  ]);
  assert.doesNotMatch(changed[0][1], /every/, 'it promises no more than the apply enumerates');
  assert.strictEqual(commandBarPreview('command bar for new_o', { entity: "new_o'x", ownsTable: true }).includes("contextvalue eq 'new_o''x'"), true, 'the filter it names is the one the apply sends, quoted');
});

// --- the vendored SDK's own errors --------------------------------------------------------------------------------------------------

const VENDOR = path.join(PLUGIN_ROOT, 'scripts', 'vendor');
test('the vendored SDK\'s error classes and refusal words are classed as the stand-ins above', async () => {
  require(path.join(VENDOR, 'cds-maker-sdk.node.cjs'));
  const sdk = require(path.join(VENDOR, 'cds-maker-sdk.core.cjs'));
  const source = fs.readFileSync(path.join(VENDOR, 'cds-maker-sdk.core.cjs'), 'utf8');
  const version = new sdk.VersionConflictError('securityRole', 'r-1', 'W/"7"', null, 'The role changed after its ownership was read; nothing was deleted.');
  assert.deepStrictEqual(await classifyRefusedDelete(version, { status: 0 }), { outcome: 'protected', cause: 'changed-since-read' });
  for (const [code, cause] of [['ARTIFACT_DELETE_NO_ETAG', 'version-unknown'], ['ARTIFACT_DELETE_UNVERIFIABLE', 'unverifiable'], ['COMMAND_TABLE_MISMATCH', 'table-mismatch'], ['COMMAND_ROW_NOT_IN_BAR', 'membership-changed']]) {
    assert.ok(source.includes(code), `${code} is one of the bundle's codes`);
    assert.strictEqual((await classifyRefusedDelete(new sdk.SdkError(code, 'refused'), {})).cause, cause, code);
  }
  // The role delete's refusals, word for word as the bundle builds them (the role id filled in), read as the role handler will: trusted.
  const fill = (template) => template.replace(/\$\{\w+\}/g, 'r-1');
  const refusals = [...source.matchAll(/`(Role '\$\{\w+\}' [^`]*refusing to delete it\.[^`]*)`/g)].map((m) => fill(m[1]));
  assert.strictEqual(refusals.length, 3, refusals.join('\n'));
  const unknown = [...source.matchAll(/`\$\{\w+\}(, so whether role '\$\{\w+\}' is the SDK's own is unknown; nothing was deleted)`/g)].map((m) => fill(m[1]));
  assert.strictEqual(unknown.length, 1);
  const causes = [];
  for (const message of refusals) causes.push((await classifyRefusedDelete(new sdk.InvalidArgumentError(message), WORDS)).cause);
  causes.push((await classifyRefusedDelete(new sdk.ConnectionError('https://contoso.crm.dynamics.com/api/data/v9.2/roles(r-1)', 200, `the read answered no version token, so the delete could not be made conditional${unknown[0]}`), { status: 200, ...WORDS })).cause);
  causes.push((await classifyRefusedDelete(new sdk.ConnectionError('https://contoso.crm.dynamics.com/api/data/v9.2/roles(r-1)', 200, `the role carries no readable creator${unknown[0]}`), { status: 200, ...WORDS })).cause);
  assert.deepStrictEqual(causes, ['managed-or-foreign', 'created-by-other', 'modified-by-other', 'version-unknown', 'ownership-unreadable']);
  // Untrusted, the same words are no class of their own; nor are they, trusted, on an error the server answered.
  assert.strictEqual((await classifyRefusedDelete(new sdk.InvalidArgumentError(refusals[0]), {})).cause, 'ambiguous');
  assert.strictEqual((await classifyRefusedDelete(new sdk.ConnectionError('https://contoso.crm.dynamics.com/api/data/v9.2/roles(r-1)', 500, refusals[0]), { status: 500, ...WORDS })).cause, 'ambiguous');
});

// --- the guarded handlers: fetch, then one guarded delete -------------------------------------------------------------------------

// An SDK whose remote deletes are guarded deletes a row only on the version its workspace holds (host/sdk-teardown.js teardownHandlers):
// each such handler fetches the row, then sends one delete. A stand-in SDK answers each call from its queue, in order.
const GUARDED_KINDS = ['chart', 'commands', 'dashboard', 'form', 'genpage', 'role', 'view'];
function heldSdk({ fetch = [], del = [], rows = [], saved = [] } = {}) {
  const calls = [];
  const next = async (queue) => { const r = queue.shift(); if (r instanceof Error) throw r; return r; };
  const sdk = {
    fetchArtifact: async (kind, id, options) => { calls.push(['fetch', kind, id, options]); return next(fetch); },
    deleteRemoteArtifact: async (kind, id) => { calls.push(['delete', kind, id]); return next(del); },
    deleteSecurityRole: async (id) => { calls.push(['delete', 'role', id]); return next(del); },
    queryRecords: async (table, query) => { calls.push(['read', table, query.filter]); return rows; },
    // The exact-id read of a row's saved layer: each answer a { status, body } or an Error, in order.
    dataverse: { get: async (url) => { calls.push(['read', url]); return next(saved); } },
  };
  return { sdk, calls, handlers: teardownHandlers(sdk, { guarded: true }) };
}
const verbs = (calls) => calls.map((c) => c[0]);

test('a guarded SDK gets fetch-then-delete handlers for exactly seven kinds, each keeping its kind\'s finds; nothing else reads as guarded', () => {
  const { handlers } = heldSdk();
  assert.deepStrictEqual(Object.keys(handlers).filter((k) => handlers[k] && handlers[k].guarded === true).sort(), GUARDED_KINDS);
  for (const kind of Object.keys(KIND_HANDLERS).filter((k) => !GUARDED_KINDS.includes(k))) assert.strictEqual(handlers[kind], KIND_HANDLERS[kind], kind);
  for (const kind of GUARDED_KINDS.filter((k) => k !== 'commands')) assert.strictEqual(handlers[kind].resolve, KIND_HANDLERS[kind].resolve, kind);
  // The capability is a symbol only the compat SDK sets: a plain flag, a hostile object or no SDK at all is today's table.
  const hostile = new Proxy({}, { get() { throw new Error('unreadable'); } });
  for (const sdk of [null, undefined, {}, { guarded: true }, hostile]) {
    assert.strictEqual(guardedDeletesOf(sdk), false);
    assert.strictEqual(teardownHandlers(sdk), KIND_HANDLERS);
  }
});

test('the engine\'s preview, which has no handlers of its own, plans by the guarded kinds\' flags: the order a guarded dry run plans', () => {
  const { handlers } = heldSdk();
  assert.deepStrictEqual(Object.keys(guardedFlags(true)).sort(), GUARDED_KINDS);
  for (const flag of [false, undefined, 'true', 1]) assert.deepStrictEqual(guardedFlags(flag), {}, String(flag));
  // A spec with a page: its manifest is the evidence a guarded run keeps until the last step (run-guard.js planFor).
  const spec = { ...widgetSpec(), app: { name: 'Widgets', uniqueName: 'new_widgets' }, pages: [{ key: 'overview', name: 'Overview' }] };
  const labels = (table) => planFor(planTeardown(spec), createRunGuard({ handlers: table })).plan.map((p) => p.label);
  const today = labels(KIND_HANDLERS);
  const guarded = labels(guardedFlags(true));
  assert.deepStrictEqual(guarded, labels(handlers), 'the preview\'s flags plan what the guarded handlers plan');
  assert.match(guarded[guarded.length - 1], /\(page manifest\)$/);
  assert.notDeepStrictEqual(guarded, today, 'today the manifest is not the last step');
  assert.deepStrictEqual(labels(guardedFlags(false)), today);
});

test('a guarded view, chart, form or dashboard is fetched once from the server, then deleted once; that delete resolving is its receipt', async () => {
  for (const kind of ['view', 'chart', 'form', 'dashboard']) {
    const w = heldSdk({ fetch: [{}], del: [undefined] });
    const out = await deleteStep(w.sdk, w.handlers[kind], [{ id: 'x-1', entity: 'new_ticket' }]);
    assert.deepStrictEqual([out.deletedIds, out.skipped], [['x-1'], []], kind);
    assert.deepStrictEqual(w.calls, [['fetch', kind, 'x-1', { overwrite: true }], ['delete', kind, 'x-1']], kind);
  }
});

test('a guarded delete is never re-fetched: a row changed after its fetch is protected, and a fetch that fails or finds nothing sends no delete', async () => {
  const changed = heldSdk({ fetch: [{}, {}], del: [conflict(), undefined] });
  const out = await deleteStep(changed.sdk, changed.handlers.view, [{ id: 'v-1' }, { id: 'v-2' }]);
  assert.deepStrictEqual(out.skipped, [{ id: 'v-1', reason: 'protected', cause: 'changed-since-read', detail: conflict().message }]);
  assert.deepStrictEqual([out.notAttemptedIds, verbs(changed.calls)], [['v-2'], ['fetch', 'delete']]);
  const failed = heldSdk({ fetch: [serverError()] });
  const kept = await deleteStep(failed.sdk, failed.handlers.chart, [{ id: 'c-1' }]);
  assert.deepStrictEqual(kept.skipped, [{ id: 'c-1', reason: 'unresolved', cause: 'check-failed', detail: 'could not read chart c-1 to hold its current version, so no conditional delete was sent: There is no active transaction.' }]);
  assert.deepStrictEqual(verbs(failed.calls), ['fetch']);
  // A fetch's "not found" is absence only when an exact read of the row's id in its SAVED layer finds nothing (as a page's and a role's
  // are proven): confirmed, the row is counted gone; a read that still finds it, or that fails, leaves it unresolved. No delete is sent.
  const ROW = '6f3c1b2a-0000-4000-8000-00000000a404';
  const empty = { status: 200, headers: {}, body: { value: [] } };
  for (const [kind, set, idField] of [['view', 'savedqueries', 'savedqueryid'], ['chart', 'savedqueryvisualizations', 'savedqueryvisualizationid'],
    ['form', 'systemforms', 'formid'], ['dashboard', 'systemforms', 'formid']]) {
    const missing = heldSdk({ fetch: [notFound()], saved: [empty] });
    const gone = await deleteStep(missing.sdk, missing.handlers[kind], [{ id: ROW, entity: 'new_ticket' }]);
    assert.deepStrictEqual([gone.deletedIds, gone.absentIds, gone.skipped], [[], [ROW], []], kind);
    assert.deepStrictEqual(missing.calls, [['fetch', kind, ROW, { overwrite: true }],
      ['read', `/${set}/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=${idField}&$filter=${idField} eq ${ROW}`]], kind);
  }
  for (const answer of [{ status: 200, headers: {}, body: { value: [{ formid: ROW }] } }, { status: 500, headers: {}, body: {} }, { status: 200, headers: {}, body: {} }, new Error('socket hang up')]) {
    const still = heldSdk({ fetch: [notFound()], saved: [answer] });
    const kept = await deleteStep(still.sdk, still.handlers.form, [{ id: ROW }]);
    assert.deepStrictEqual(kept.skipped.map((s) => [s.reason, s.cause]), [['unresolved', 'absence-unproven']], JSON.stringify(answer));
    assert.deepStrictEqual(verbs(still.calls), ['fetch', 'read']);
  }
  // An id that is no GUID is never put in a read: unresolved, and nothing sent.
  const missing = heldSdk({ fetch: [notFound()], saved: [empty] });
  const odd = await deleteStep(missing.sdk, missing.handlers.form, [{ id: 'f-1' }]);
  assert.deepStrictEqual(odd.skipped.map((s) => [s.reason, s.cause]), [['unresolved', 'absence-unproven']]);
  assert.deepStrictEqual(verbs(missing.calls), ['fetch']);
});

test('a guarded command bar is fetched and deleted by its table, and only a receipt naming THAT table is a deletion', async () => {
  const bar = { id: 'bar-1', entity: 'new_ticket', kind: 'bar' };
  const ok = heldSdk({ fetch: [{}], del: [{ kind: 'commandRowsDeleted', table: 'New_Ticket', deletedRowIds: ['a', 'b'] }] });
  assert.deepStrictEqual((await deleteStep(ok.sdk, ok.handlers.commands, [bar])).deletedIds, ['bar-1']);
  assert.deepStrictEqual(ok.calls, [['fetch', 'command', 'new_ticket', { overwrite: true }], ['delete', 'command', 'new_ticket']]);
  for (const answer of [{ kind: 'commandRowsDeleted', table: 'account', deletedRowIds: [] }, undefined, { ok: 1 }]) {
    const other = heldSdk({ fetch: [{}], del: [answer] });
    assert.deepStrictEqual((await deleteStep(other.sdk, other.handlers.commands, [bar])).skipped, [{ id: 'bar-1', reason: 'unresolved', cause: 'receipt-unproven' }]);
  }
  // The bar alone: its rows are deleted by the SDK in the bar's own change set, so no row of it is listed for a delete of its own.
  const listed = [];
  const resolved = await ok.handlers.commands.resolve({ resolveArtifact: async () => [{ id: 'bar-1' }], queryRecords: async (...a) => { listed.push(a); return []; } }, { ownsTable: true, entity: 'new_ticket' });
  assert.deepStrictEqual([resolved, listed], [[bar], []]);
});

test('a guarded page is fetched and deleted as one; history the SDK could not remove is the page deleted, with a warning', async () => {
  const w = heldSdk({ fetch: [{}], del: [sdkError('GENPAGE_HISTORY_NOT_DELETED', '2 conversation messages remain')] });
  const warnings = [];
  const out = await deleteStep(w.sdk, w.handlers.genpage, [{ id: 'p-1' }], { warnings });
  assert.deepStrictEqual([out.deletedIds, w.calls], [['p-1'], [['fetch', 'genPage', 'p-1', { overwrite: true }], ['delete', 'genPage', 'p-1']]]);
  assert.deepStrictEqual(warnings, ['page p-1 was deleted, but its conversation history was not fully removed: 2 conversation messages remain']);
});

test('a guarded role is not fetched: the SDK reads it itself, its refusals are read in its words, and an answered delete is proven by an exact read', async () => {
  const gone = heldSdk({ del: [undefined], rows: [] });
  const out = await deleteStep(gone.sdk, gone.handlers.role, [{ id: ROLE_ID }]);
  assert.deepStrictEqual([out.deletedIds, out.absentIds, out.answeredAbsentIds], [[], [ROLE_ID], [ROLE_ID]]);
  assert.deepStrictEqual(gone.calls, [['delete', 'role', ROLE_ID], ['read', 'role', `roleid eq ${ROLE_ID}`]]);
  const still = heldSdk({ del: [undefined], rows: [{ roleid: ROLE_ID }] });
  assert.deepStrictEqual((await deleteStep(still.sdk, still.handlers.role, [{ id: ROLE_ID }])).skipped, [{ id: ROLE_ID, reason: 'unresolved', cause: 'receipt-unproven' }]);
  const foreign = heldSdk({ del: [sdkError('INVALID_ARGUMENT', ROLE.foreign)] });
  assert.deepStrictEqual((await deleteStep(foreign.sdk, foreign.handlers.role, [{ id: ROLE_ID }])).skipped.map((s) => [s.reason, s.cause]), [['foreign', 'managed-or-foreign']]);
});

// The exact-id read that proves an answered role delete is proof only when its answer is complete: an empty page that names a next page
// (the SDK's non-enumerable `hasMore: true`) says nothing of the page it did not read, so the role is unresolved, not absent.
test('an answered role delete is absent only on a complete, empty read of its id: an empty page that names a next page is unresolved', async () => {
  const cut = heldSdk({ del: [undefined], rows: Object.defineProperty([], 'hasMore', { value: true, enumerable: false }) });
  const out = await deleteStep(cut.sdk, cut.handlers.role, [{ id: ROLE_ID }]);
  assert.deepStrictEqual([out.absentIds, out.skipped], [[], [{ id: ROLE_ID, reason: 'unresolved', cause: 'receipt-unproven' }]]);
  // On the real bundle: the read of the id goes on to the page the first one names, and only an empty end proves the role gone.
  const confirm = (sdk) => teardownHandlers(sdk, { guarded: true }).role.confirmAbsent(sdk, { id: ROLE_ID });
  const emptyThenNext = (last) => ({ roles: [{ value: [], '@odata.nextLink': nextLink('roles', 1) }, { value: last }] });
  assert.strictEqual((await withRealSdk(emptyThenNext([{ roleid: ROLE_ID }]), confirm)).answer, false, 'the role is on the next page');
  assert.strictEqual((await withRealSdk(emptyThenNext([]), confirm)).answer, true, 'control: the read ends empty');
});

// The bundle the plugin loads (sdk-bundle.js) carries guarded deletes, and its conditional deletes go to the fake service as the guarded
// handlers send them.
test('REAL BUNDLE: the teardown reads the bundle\'s own capability; a guarded bundle fetches each view, chart, form and dashboard and deletes it on the version it fetched', async (t) => {
  const bundle = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
  const fake = createFakeDataverse({ entities: { new_ticket: { attributes: { new_name: 'String' } } } });
  // A row changed by someone else between the fetch and the delete: the service moves its version just before that DELETE lands.
  const STALE = '6f3c1b2a-0000-4000-8000-00000000b002';
  const httpClient = { ...fake.httpClient, delete: async (url, options) => {
    if (url.includes(STALE)) await fake.httpClient.patch(url, { description: 'edited by a maker' }, {});
    return fake.httpClient.delete(url, options);
  } };
  const sdk = bundle.createMakerSdk({ workspaceStorage: bundle.createNodeWorkspaceStorage(workspace(t)), instanceUrl: ENV, httpClient });
  assert.strictEqual(guardedDeletesOf(sdk), answersTypedOutcomes(bundle));
  assert.strictEqual(guardedDeletesOf(sdk), true, 'the vendored bundle\'s deletes are guarded');
  await sdk.initWorkspace();
  const ORG = `${ENV}/api/data/v9.2`;
  const ids = { view: '6f3c1b2a-0000-4000-8000-00000000b001', chart: '6f3c1b2a-0000-4000-8000-00000000c001', form: '6f3c1b2a-0000-4000-8000-00000000f001', dashboard: '6f3c1b2a-0000-4000-8000-00000000d001' };
  const view = (id) => ({ savedqueryid: id, name: 'Open tickets', returnedtypecode: 'new_ticket', querytype: 0, fetchxml: '<fetch><entity name="new_ticket"><attribute name="new_name"/></entity></fetch>',
    layoutxml: '<grid name="resultset" object="1" jump="new_name" select="1" icon="1" preview="1"><row name="result" id="new_ticketid"><cell name="new_name" width="100"/></row></grid>' });
  await fake.httpClient.post(`${ORG}/savedqueries`, view(ids.view));
  await fake.httpClient.post(`${ORG}/savedqueries`, view(STALE));
  await fake.httpClient.post(`${ORG}/savedqueryvisualizations`, { savedqueryvisualizationid: ids.chart, name: 'By name', primaryentitytypecode: 'new_ticket',
    datadescription: '<datadefinition><fetchcollection><fetch><entity name="new_ticket"><attribute name="new_name" groupby="true" alias="g"/><attribute name="new_ticketid" aggregate="count" alias="c"/></entity></fetch></fetchcollection><categorycollection><category><measurecollection><measure alias="c"/></measurecollection></category></categorycollection></datadefinition>',
    presentationdescription: '<Chart><Series><Series ChartType="Column"/></Series></Chart>' });
  await fake.httpClient.post(`${ORG}/systemforms`, { formid: ids.form, name: 'Quick', objecttypecode: 'new_ticket', type: 7, formxml: '<form><tabs/></form>' });
  await fake.httpClient.post(`${ORG}/systemforms`, { formid: ids.dashboard, name: 'Board', objecttypecode: 'none', type: 0, formxml: '<form><tabs/></form>' });
  const handlers = teardownHandlers(sdk);
  const SETS = { view: 'savedqueries', chart: 'savedqueryvisualizations', form: 'systemforms', dashboard: 'systemforms' };
  for (const kind of ['view', 'chart', 'form', 'dashboard']) {
    const mark = fake.mark();
    const out = await deleteStep(sdk, handlers[kind], [{ id: ids[kind], entity: 'new_ticket' }]);
    assert.deepStrictEqual([out.deletedIds, out.skipped], [[ids[kind]], []], kind);
    const sent = fake.since(mark);
    const deletes = sent.filter((r) => r.method === 'DELETE');
    assert.deepStrictEqual(deletes.map((r) => [r.path, r.headers['If-Match']]), [[`/${SETS[kind]}(${ids[kind]})`, 'W/"1"']], kind);
    assert.ok(sent.indexOf(deletes[0]) > 0 && sent.slice(0, sent.indexOf(deletes[0])).every((r) => r.method === 'GET'), `${kind}: read before its delete, nothing else sent`);
    assert.ok(!fake.rows(SETS[kind]).some((r) => Object.values(r.data).includes(ids[kind])), `${kind} is gone`);
  }
  // The same rows met again (a re-run that finds them already deleted): the fetch answers 404, an exact read of the id in the saved layer
  // confirms it, and the row is counted gone — no delete is sent.
  for (const kind of ['view', 'chart', 'form', 'dashboard']) {
    const mark = fake.mark();
    const again = await deleteStep(sdk, handlers[kind], [{ id: ids[kind], entity: 'new_ticket' }]);
    assert.deepStrictEqual([again.deletedIds, again.absentIds, again.skipped], [[], [ids[kind]], []], kind);
    const sent = fake.since(mark);
    assert.ok(sent.every((r) => r.method === 'GET') && sent.some((r) => /RetrieveUnpublishedMultiple/.test(r.path) && String(r.query.$filter).includes(ids[kind])), kind);
  }
  const stale = await deleteStep(sdk, handlers.view, [{ id: STALE }]);
  assert.deepStrictEqual(stale.skipped.map((s) => [s.id, s.reason, s.cause]), [[STALE, 'protected', 'changed-since-read']]);
  assert.strictEqual(fake.rows('savedqueries').filter((r) => r.data.savedqueryid === STALE).length, 1, 'the edited view is kept');
});

// The platform refuses the delete of a table's last active Main form (HTTP 400, FallbackFormDeactivation 0x8004F661; the run's own
// handling is sdk-teardown.test.js's "Main form" cases). The bundle's own error reaches the run as that refusal: the platform's
// words, marked for the table's delete to settle — after one fetch and one conditional delete, and
// with no row kept as a survivor (a re-run is refused the same way, so a stop there could never end).
test('REAL BUNDLE: the refusal of a table\'s last active Main form reaches the run marked for its table\'s delete, never a survivor', async (t) => {
  const bundle = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
  const fake = createFakeDataverse({ entities: { new_ticket: { attributes: { new_name: 'String' } } } });
  const FORM = '6f3c1b2a-0000-4000-8000-00000000f661';
  const WORDS = 'This operation can’t be completed. You must have at least one active Main form.';
  const deletes = [];
  const httpClient = { ...fake.httpClient, delete: async (url, options) => {
    if (!url.includes(FORM)) return fake.httpClient.delete(url, options);
    deletes.push({ ifMatch: options && options.headers && (options.headers['If-Match'] || options.headers['if-match']), readsBefore: fake.requests.filter((r) => r.path.includes(FORM)).length });
    return { status: 400, headers: {}, body: { error: { code: '0x8004F661', message: WORDS } } };
  } };
  const sdk = bundle.createMakerSdk({ workspaceStorage: bundle.createNodeWorkspaceStorage(workspace(t)), instanceUrl: ENV, httpClient });
  assert.strictEqual(guardedDeletesOf(sdk), true, 'the vendored bundle\'s deletes are guarded');
  await sdk.initWorkspace();
  await fake.httpClient.post(`${ENV}/api/data/v9.2/systemforms`, { formid: FORM, name: 'Information', objecttypecode: 'new_ticket', type: 2, formxml: '<form><tabs/></form>' });
  const guard = createRunGuard({ handlers: teardownHandlers(sdk) });
  const err = await deleteStep(sdk, teardownHandlers(sdk).form, [{ id: FORM, entity: 'new_ticket' }], {}, { guard, kind: 'form', label: 'form "Information" (new_ticket)' })
    .then(() => null, (e) => e);
  assert.ok(err, 'the refusal is thrown on to the run');
  assert.deepStrictEqual(err.lastMainFormRefusal, { id: FORM, entity: 'new_ticket' });
  assert.match(err.message, new RegExp(`^HTTP 400 from .*/systemforms\\(${FORM}\\): .*You must have at least one active Main form`));
  assert.strictEqual(err.keptRows, undefined, 'not classed');
  assert.strictEqual(guard.stopped, false, 'no survivor stops the run');
  assert.strictEqual(fake.rows('systemforms').filter((r) => r.data.formid === FORM).length, 1, 'the form is still there, for its table\'s delete');
  assert.strictEqual(deletes.length, 1, 'one delete');
  assert.ok(deletes[0].readsBefore > 0 && deletes[0].ifMatch === 'W/"1"', 'fetched, then deleted on the version it fetched');
});

// A dashboard another app still uses: the platform refuses its delete with HTTP 400 and CannotDeleteInUseComponent (0x8004F01F), and its
// RetrieveDependenciesForDelete names one row per app (dependent component type 80) — both answers as live-captured. The guarded dashboard
// is then kept as shared, not a survivor; the dependency read is sent only after that refusal, and anything it cannot prove stays unresolved.
test('REAL BUNDLE: a dashboard another app still uses is kept — its in-use refusal, confirmed by a dependency read naming apps only — never a survivor', async (t) => {
  const bundle = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
  const DASH = '6f3c1b2a-0000-4000-8000-00000000f01f';
  const inUse = (code) => ({ status: 400, headers: {}, body: { error: { code, message: `The SystemForm(${DASH}) component cannot be deleted because it is referenced by 1 other components. For a list of referenced components, use the RetrieveDependenciesForDeleteRequest.` } } });
  const appRow = (n) => ({ dependencyid: `00000000-0000-4000-8000-00000000000${n}`, dependencytype: 4, requiredcomponenttype: 60, requiredcomponentobjectid: DASH, dependentcomponenttype: 80, dependentcomponentobjectid: `aaaaaaaa-0000-4000-8000-00000000000${n}` });
  async function run({ kind = 'dashboard', refusal = inUse('0x8004f01f'), dependencies = { status: 200, headers: {}, body: { value: [appRow(1)] } } } = {}) {
    const fake = createFakeDataverse({ entities: { new_ticket: { attributes: { new_name: 'String' } } } });
    const sent = [];
    const httpClient = {
      ...fake.httpClient,
      get: async (url, options) => {
        if (!url.includes('RetrieveDependenciesForDelete')) return fake.httpClient.get(url, options);
        sent.push(['GET', url.replace(/^.*\/api\/data\/v[\d.]+/, '')]);
        return typeof dependencies === 'function' ? dependencies() : dependencies;
      },
      delete: async (url, options) => {
        if (!url.includes(DASH)) return fake.httpClient.delete(url, options);
        sent.push(['DELETE', url.replace(/^.*\/api\/data\/v[\d.]+/, '')]);
        if (refusal instanceof Error) throw refusal;
        return refusal;
      },
    };
    const sdk = bundle.createMakerSdk({ workspaceStorage: bundle.createNodeWorkspaceStorage(workspace(t)), instanceUrl: ENV, httpClient });
    await sdk.initWorkspace();
    if (kind === 'dashboard') await fake.httpClient.post(`${ENV}/api/data/v9.2/systemforms`, { formid: DASH, name: 'Overview', objecttypecode: 'none', type: 0, formxml: '<form><tabs/></form>' });
    else await fake.httpClient.post(`${ENV}/api/data/v9.2/savedqueries`, { savedqueryid: DASH, name: 'Open', returnedtypecode: 'new_ticket', querytype: 0, fetchxml: '<fetch><entity name="new_ticket"/></fetch>', layoutxml: '<grid/>' });
    const guard = createRunGuard({ handlers: teardownHandlers(sdk) });
    const out = await deleteStep(sdk, teardownHandlers(sdk)[kind], [{ id: DASH }], {}, { guard, kind, label: `${kind} "Overview"` });
    return { out, sent, stopped: guard.stopped };
  }
  const DEPENDENCIES = ['GET', `/RetrieveDependenciesForDelete(ObjectId=${DASH},ComponentType=60)`];
  const DELETE = (set) => ['DELETE', `/${set}(${DASH})`];
  for (const code of ['0x8004f01f', '0x8004F01F']) {
    const kept = await run({ refusal: inUse(code) });
    assert.deepStrictEqual([kept.out.skipped, kept.out.deletedIds, kept.stopped], [[{ id: DASH, reason: 'foreign', cause: 'shared' }], [], false], code);
    assert.deepStrictEqual(kept.sent, [DELETE('systemforms'), DEPENDENCIES], 'one delete, then one dependency read');
  }
  const twoApps = await run({ dependencies: { status: 200, headers: {}, body: { value: [appRow(1), appRow(2)] } } });
  assert.deepStrictEqual(twoApps.out.skipped.map((s) => s.cause), ['shared']);
  // Unproven: a dependent that is not an app (a chart), an app type that is not the number 80 (an array or a string: a malformed row is
  // not coerced into an app), no dependents, a malformed or failed read — the refusal stays unresolved and stops the run.
  for (const dependencies of [
    { status: 200, headers: {}, body: { value: [appRow(1), { ...appRow(2), dependentcomponenttype: 59 }] } },
    { status: 200, headers: {}, body: { value: [{ ...appRow(1), dependentcomponenttype: [80] }] } },
    { status: 200, headers: {}, body: { value: [{ ...appRow(1), dependentcomponenttype: '80' }] } },
    { status: 200, headers: {}, body: { value: [] } },
    { status: 200, headers: {}, body: {} },
    { status: 500, headers: {}, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } } },
    () => { throw new Error('socket hang up'); },
  ]) {
    const unproven = await run({ dependencies });
    assert.deepStrictEqual([unproven.out.skipped.map((s) => [s.reason, s.cause]), unproven.stopped], [[['unresolved', 'ambiguous']], true], JSON.stringify(dependencies));
    assert.deepStrictEqual(unproven.sent, [DELETE('systemforms'), DEPENDENCIES]);
  }
  // Another code on the same status, and this code on another kind: today's answer, and no dependency read is sent.
  const other = await run({ refusal: inUse('0x80040237') });
  assert.deepStrictEqual([other.out.skipped.map((s) => [s.reason, s.cause]), other.stopped, other.sent], [[['unresolved', 'ambiguous']], true, [DELETE('systemforms')]]);
  // The code in an answer that is no refusal - a gateway's, or a success that holds an error, a 400 written inside it included - says nothing of the dashboard.
  for (const [status, extra] of [[504, {}], [200, {}], [200, { status: 400, statusCode: 400 }]]) {
    const { body } = inUse('0x8004f01f');
    const unclear = await run({ refusal: { status, headers: {}, body: { ...body, ...extra } } });
    assert.deepStrictEqual([unclear.out.skipped.map((s) => [s.reason, s.cause]), unclear.stopped], [[['unresolved', 'ambiguous']], true], `HTTP ${status} ${JSON.stringify(extra)}`);
    assert.deepStrictEqual(unclear.sent, [DELETE('systemforms')]);
  }
  // Nor is a delete that ended without an answer a row that is gone, whatever number its error carries.
  const ended = await run({ kind: 'view', refusal: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET', statusCode: 404 }) });
  assert.deepStrictEqual([ended.out.skipped.map((s) => [s.reason, s.cause]), ended.out.deletedIds, ended.stopped, ended.sent], [[['unresolved', 'ambiguous']], [], true, [DELETE('savedqueries')]]);
  const view = await run({ kind: 'view' });
  assert.deepStrictEqual([view.out.skipped.map((s) => [s.reason, s.cause]), view.stopped, view.sent], [[['unresolved', 'ambiguous']], true, [DELETE('savedqueries')]]);
});