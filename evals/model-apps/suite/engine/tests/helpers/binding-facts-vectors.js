'use strict';
// Scenarios for the pure facts a managed build reads off its binding store's records, and for the small pure pieces beside them:
//   - the verdicts over a persisted record (classifyPersisted, attemptProvenUnsent, resumableCreate, rootCreateAcknowledged,
//     dashboardCreateAcknowledged, dashboardCreateResumable), each on every record shape that decides it and on malformed ones;
//   - the typed approval, remedy and refusal fields of an unconfirmed publish (publicationRiskApproval, publicationRemedy,
//     blockedPublication), which decide what a maker is offered when a publication is withheld;
//   - the declaration rule (checkDeclaration) and the completion estimate (checkCompletionBytes), including the byte counts of
//     multibyte and lone-surrogate text at the declaration's byte limit;
//   - whether a publish answer proves its publication, a carrier's bound runner, the workflow port's bind, and the byte budget
//     of the shared-form-cells note.
// Plain JavaScript with no host API, so the same scenarios run on Node and inside the bare-V8 realm (helpers/hosted-realm.js).
// Every input is made here, in the realm the scenarios run in, so a check of an object's prototype reads that realm's own.

// An opaque access token (not JWT-shaped, so only the redaction a host hands in can find it in a declaration).
const TOKEN = 'opaque-access-token-0123456789abcdefghijklmnopqrstuv';
// The redaction a host that obtained TOKEN, and nothing else, would apply.
const redactToken = (text) => String(text).split(TOKEN).join('[redacted]');

// One answer, as plain data: the value as JSON keeps it, or what was thrown. A coded error keeps its message (each is this code's
// own wording); an uncoded one (a TypeError from a malformed input) keeps only its name.
function outcome(fn) {
  try {
    return { value: plain(fn()) };
  } catch (e) {
    return { threw: thrown(e) };
  }
}
function thrown(e) {
  const out = { name: e && e.name, code: e && e.code !== undefined ? e.code : null, message: e && e.code !== undefined ? e.message : null };
  if (e && e.code !== undefined && e.cause && e.cause.message !== undefined) out.cause = e.cause.message;
  return out;
}
const plain = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

// --- the verdicts over a persisted record ---------------------------------------------------------------------------------------

const TABLE = { type: 'table', table: 'contoso_item' };
const BOARD = { type: 'dashboard', id: 'D0000000-0000-4000-8000-00000000000D' };

function classifyUnits() {
  const owedTable = { state: 'owed', scope: TABLE };
  return [
    ['no unit', undefined],
    ['an empty unit', {}],
    ['a corrupt group', { family: 'form', key: 'main', invalid: 'groups[0]: is not an object', group: { publication: owedTable, root: { id: 'A0000000-0000-4000-8000-0000000000AA' } } }],
    ['a corrupt group with an uncertain effect', { family: 'rule', key: 'r', invalid: 'bad', effects: [{ state: 'dispatching', dispatchToken: 't-1', rowId: 'B1' }] }],
    ['an effect dispatching', { family: 'rule', key: 'r', effects: [{ state: 'confirmed', dispatchToken: 't-0', rowId: 'B0' }, { state: 'dispatching', dispatchToken: 't-1', rowId: 'B1' }] }],
    ['an effect unconfirmed', { family: 'bpf', key: 'f', effects: [{ state: 'unconfirmed', dispatchToken: 't-2', rowId: 'b2' }], attempt: { token: 'A-1' } }],
    ['an effect unconfirmed with no dispatch token', { family: 'bpf', key: 'f', effects: [{ state: 'unconfirmed', rowId: 'b2' }] }],
    ['a group publication dispatching', { family: 'form', key: 'main', group: { publication: { state: 'dispatching', dispatchToken: 'p-1', scope: TABLE } } }],
    ['a group publication unconfirmed under an attempt', { family: 'view', key: 'v', group: { publication: { state: 'unconfirmed', dispatchToken: 'p-2', scope: TABLE } }, attempt: { token: 'A-2' } }],
    ['an attempt pending', {
      family: 'form', key: 'main',
      attempt: { token: 'A-3', knownScopes: [TABLE, { type: 'table', table: 'contoso_item' }, null, 'x', { type: 'table', table: 'account' }], publication: { scope: BOARD }, root: { id: 'C0000000-0000-4000-8000-0000000000CC' } },
    }],
    ['an attempt pending over an owed group', { family: 'chart', key: 'c', group: { publication: owedTable }, attempt: { token: 'A-4' } }],
    ['an attempt whose known scopes are no list', { family: 'form', key: 'main', attempt: { token: 'A-5', knownScopes: { 0: TABLE } } }],
    ['an owed group', { family: 'form', key: 'main', group: { publication: owedTable, root: { id: 'E0000000-0000-4000-8000-0000000000EE' } } }],
    ['a confirmed group', { family: 'view', key: 'v', group: { publication: { state: 'confirmed', scope: TABLE } } }],
    ['a group that owes nothing', { family: 'view', key: 'v', group: { publication: { state: 'not-needed' } } }],
    ['a group with no publication', { family: 'rule', key: 'r', group: { root: { id: 7 } } }],
    ['a dashboard: its ids are its scopes', {
      family: 'dashboard', key: 'd',
      group: { publication: { state: 'owed', scope: BOARD }, root: { id: BOARD.id } },
      attempt: { token: 'A-6', root: { id: 'F0000000-0000-4000-8000-0000000000FF' } },
      effects: [{ state: 'confirmed', rowId: 'F0000000-0000-4000-8000-0000000000FF' }],
    }],
    ['a dashboard with no rows', { family: 'dashboard', key: 'd', group: { publication: { state: 'owed' } } }],
    ['pieces that are no objects', { family: 'form', key: 'main', group: 'x', attempt: 7, effects: ['y', 3] }],
    ['a group publication with a scope that is no object', { family: 'form', key: 'main', group: { publication: { state: 'owed', scope: 'table:x' } } }],
    ['an effect that is null', { family: 'rule', key: 'r', effects: [null] }],
    ['effects that are no list', { family: 'rule', key: 'r', effects: {} }],
  ];
}

const SENDING = () => ({ token: 'A', family: 'form', phase: 'sending', expected: { baseObservation: null, baseProofSha256: null }, acknowledgedRoot: false, savedObservation: null, sendWindow: { possible: 0, epoch: 3 }, baseGeneration: null, root: { id: 'R' } });
const effect = (over) => ({ attemptToken: 'A', effect: 'create', state: 'definitely-unsent', dispatchToken: null, ...over });

function provenUnsentCases() {
  const a = SENDING;
  return [
    ['no attempt', null, []],
    ['a sending attempt, nothing counted', a(), []],
    ['no effects list', a(), undefined],
    ['prepared, not sending', { ...a(), phase: 'prepared' }, []],
    ['saved', { ...a(), phase: 'saved' }, []],
    ['no expected proof', { ...a(), expected: null }, []],
    ['a root acknowledged', { ...a(), acknowledgedRoot: true }, []],
    ['a save observed', { ...a(), savedObservation: {} }, []],
    ['a dashboard create acknowledged', { ...a(), dashboardCreate: { acknowledged: true } }, []],
    ['a dashboard create dispatched, not acknowledged', { ...a(), dashboardCreate: { acknowledged: false } }, []],
    ['no send window', { ...a(), sendWindow: null }, []],
    ['a mutation possibly applied', { ...a(), sendWindow: { possible: 1, epoch: 3 } }, []],
    ['a window whose count is no number', { ...a(), sendWindow: { possible: '0', epoch: 3 } }, []],
    ['a row dispatched', { ...a(), rowProtocol: { rows: [{ dispatched: true }], effects: [] } }, []],
    ['a row effect dispatched', { ...a(), rowProtocol: { rows: [{ dispatched: false }], effects: [{ dispatched: true }] } }, []],
    ['a row protocol, nothing dispatched', { ...a(), rowProtocol: { rows: [{ dispatched: false }], effects: [{ dispatched: false }] } }, []],
    ['an owned effect unsent', a(), [effect()]],
    ['an owned effect fulfilled', a(), [effect({ effect: 'state', state: 'fulfilled' })]],
    ['an owned effect unsent with a dispatch token', a(), [effect({ dispatchToken: 'd' })]],
    ['an owned effect dispatching', a(), [effect({ state: 'dispatching', dispatchToken: 'd' })]],
    ['an owned effect confirmed', a(), [effect({ state: 'confirmed' })]],
    ['another attempt\'s effect dispatching', a(), [effect({ attemptToken: 'B', state: 'dispatching', dispatchToken: 'd' })]],
  ];
}

function resumableCases() {
  const a = SENDING;
  return [
    ['a committed group', { generation: 1 }, a(), []],
    ['no attempt', null, null, []],
    ['a base generation', null, { ...a(), baseGeneration: 0 }, []],
    ['no expected proof', null, { ...a(), expected: null }, []],
    ['a base proof', null, { ...a(), expected: { baseProofSha256: 'x', baseObservation: null } }, []],
    ['a base observation', null, { ...a(), expected: { baseProofSha256: null, baseObservation: {} } }, []],
    ['an undefined base proof', null, { ...a(), expected: { baseObservation: null } }, []],
    ['not sending', null, { ...a(), phase: 'prepared' }, []],
    ['a root acknowledged', null, { ...a(), acknowledgedRoot: true }, []],
    ['a save observed', null, { ...a(), savedObservation: {} }, []],
    ['a create, nothing else', null, a(), []],
    ['an owned create unsent', null, a(), [effect()]],
    ['an owned body effect', null, a(), [effect({ effect: 'body' })]],
    ['an owned create dispatched', null, a(), [effect({ dispatchToken: 'd' })]],
    ['an owned create fulfilled', null, a(), [effect({ state: 'fulfilled' })]],
    ['another attempt\'s body effect', null, a(), [effect({ attemptToken: 'B', effect: 'body' })]],
  ];
}

// A receipted dashboard create of a new root under the attempt's current send epoch.
const RECEIPTED = () => ({ ...SENDING(), family: 'dashboard', dashboardCreate: { acknowledged: true, dispatchToken: 'dc-1', rootId: 'R', sendEpoch: 3 } });

function acknowledgedCases() {
  const r = RECEIPTED;
  return [
    ['no attempt', null],
    ['no expected proof', { ...SENDING(), expected: null, acknowledgedRoot: true }],
    ['an edit of an existing row', { ...SENDING(), acknowledgedRoot: true, expected: { baseObservation: {}, baseProofSha256: null } }],
    ['a create acknowledged', { ...SENDING(), acknowledgedRoot: true }],
    ['a create acknowledged on its save', { ...SENDING(), savedObservation: { acknowledgedRoot: true } }],
    ['a save with no acknowledgement', { ...SENDING(), savedObservation: { acknowledgedRoot: false } }],
    ['a receipted dashboard create', r()],
    ['a receipt on a form', { ...r(), family: 'form' }],
    ['a receipt not acknowledged', { ...r(), dashboardCreate: { ...r().dashboardCreate, acknowledged: 'yes' } }],
    ['a receipt with no dispatch', { ...r(), dashboardCreate: { ...r().dashboardCreate, dispatchToken: null } }],
    ['a receipt that is no object', { ...r(), dashboardCreate: [true] }],
    ['a receipt over a committed base', { ...r(), baseGeneration: 2 }],
    ['a receipt with a base proof', { ...r(), expected: { baseObservation: null, baseProofSha256: 'x' } }],
    ['a receipt of another root', { ...r(), root: { id: 'S' } }],
    ['a receipt of an earlier send epoch', { ...r(), sendWindow: { possible: 0, epoch: 4 } }],
    ['a receipt with no send window', { ...r(), sendWindow: null }],
  ];
}

function dashboardResumableCases() {
  const r = RECEIPTED;
  return [
    ['a receipted create, nothing open', null, r(), []],
    ['a committed group', { generation: 1 }, r(), []],
    ['no attempt', null, null, []],
    ['not sending', null, { ...r(), phase: 'saved' }, []],
    ['a save observed', null, { ...r(), savedObservation: {} }, []],
    ['a root acknowledged', null, { ...r(), acknowledgedRoot: true }, []],
    ['no receipt', null, { ...r(), dashboardCreate: undefined }, []],
    ['the create\'s own effect confirmed', null, r(), [effect({ state: 'confirmed' })]],
    ['an owned effect fulfilled', null, r(), [effect({ state: 'fulfilled' })]],
    ['an owned effect still unsent', null, r(), [effect()]],
    ['another attempt\'s effect unsent', null, r(), [effect({ attemptToken: 'B' })]],
  ];
}

function publicationCases() {
  return [
    ['a table', TABLE, '0f8fad5b-d9cb-469f-a165-70867728950e'],
    ['a dashboard', BOARD, '0f8fad5b-d9cb-469f-a165-70867728950e'],
    ['a table with no dispatch token', TABLE, undefined],
    ['a scope with no type', { id: 'x', table: 'y' }, 'd'],
    ['a scope of another type', { type: 'view', id: 'v', table: 't' }, 'd'],
    ['no scope', null, 'd'],
  ];
}

// --- the declaration rule -------------------------------------------------------------------------------------------------------

class Shaped {
  constructor() { this.a = 1; }
}
// A declaration whose canonical JSON, `{"t":"<text>"}`, is `n` bytes of `unit` text plus its 8 fixed bytes, then `tail`.
const sized = (unit, count, tail = '') => ({ t: unit.repeat(count) + tail });

function declarationCases() {
  const getter = {};
  Object.defineProperty(getter, 'name', { get: () => 'x', enumerable: true });
  const hidden = {};
  Object.defineProperty(hidden, 'name', { value: 'x', enumerable: false });
  const sparse = [1, , 2]; // eslint-disable-line no-sparse-arrays
  const extra = [1, 2];
  extra.label = 'x';
  const proto = JSON.parse('{"__proto__":{"polluted":true},"name":"x"}');
  let deep = { leaf: 'x' };
  for (let i = 0; i < 33; i += 1) deep = { n: deep };
  let atLimit = { leaf: 'x' };
  for (let i = 0; i < 31; i += 1) atLimit = { n: atLimit };
  // 349,522 three-byte characters are 1,048,566 bytes; with the 8 fixed bytes the declaration is 1,048,574.
  return [
    ['a form declaration', 'form', { name: 'Main', tabs: [{ label: 'Général 日本 😀', columns: [1, 2.5, true, null] }] }],
    ['a dashboard declaration', 'dashboard', { tiles: [{ url: 'https://contoso.com/a?b=1#c' }] }],
    ['a rule declaration', 'rule', { conditions: [] }],
    ['a process flow declaration', 'bpf', { stages: [] }],
    ['a view keeps no declaration', 'view', { columns: [] }],
    ['a chart keeps no declaration', 'chart', {}],
    ['a row family keeps no declaration', 'environmentVariable', {}],
    ['an unknown family', 'bogus', {}],
    ['a list', 'form', [1]],
    ['null', 'form', null],
    ['a string', 'form', 'x'],
    ['a class instance', 'form', new Shaped()],
    ['a nested class instance', 'form', { a: new Shaped() }],
    ['a null-prototype object', 'form', Object.assign(Object.create(null), { a: 1 })],
    ['nested 33 deep', 'form', deep],
    ['nested 32 deep', 'form', atLimit],
    ['an accessor', 'form', getter],
    ['a hidden property', 'form', hidden],
    ['a symbol key', 'form', { [Symbol('s')]: 1 }],
    ['a hole', 'form', { a: sparse }],
    ['an extra list property', 'form', { a: extra }],
    ['a __proto__ key', 'form', proto],
    ['an infinite number', 'form', { a: Infinity }],
    ['NaN', 'form', { a: NaN }],
    ['undefined', 'form', { a: undefined }],
    ['a function', 'form', { a() {} }],
    ['a JWT', 'form', { a: 'Bearer eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4' }],
    ['a JWT as a key', 'form', { 'eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4': 1 }],
    ['a URL with credentials', 'form', { a: 'see https://maker:secret@contoso.com/x' }],
    ['a URL with credentials split by a newline', 'form', { a: 'see https://maker:sec\nret@contoso.com/x' }],
    ['a bare link before an address', 'form', { a: 'Visit https://contoso.com or write to sales@contoso.com' }],
    ['a bare link ended by a slash', 'form', { a: 'Visit https://contoso.com/ or write to sales@contoso.com' }],
    ['a bracketed link before an address', 'form', { a: '[help](https://contoso.com) sales@contoso.com' }],
    ['an @ with nothing after it', 'form', { a: 'https://contoso.com @ x' }],
    ['a secret parameter', 'form', { a: 'https://contoso.com/a?client_secret=x' }],
    ['an encoded secret parameter', 'form', { a: '#/route&access%5Ftoken=x' }],
    ['a parameter encoded twice', 'form', { a: '?a%2541=1' }],
    ['a parameter that does not decode', 'form', { a: '?%E0%A4%A=1' }],
    ['a connection secret', 'form', { a: 'Endpoint=sb://x;SharedAccessKey=abc' }],
    ['a private key', 'form', { a: '-----BEGIN RSA PRIVATE KEY-----' }],
    ['a service document', 'form', { a: '  <form><tabs/></form>' }],
    ['a token this process obtained', 'form', { a: `prefix ${TOKEN} suffix` }],
    ['three-byte text under the limit', 'form', sized('€', 349522)],
    ['three-byte text at the limit', 'form', sized('€', 349522, 'ab')],
    ['three-byte text one byte past the limit', 'form', sized('€', 349522, 'abc')],
    ['four-byte text past the limit', 'form', sized('😀', 262143, 'x')],
    ['four-byte text at the limit', 'form', sized('😀', 262142)],
    ['lone surrogates near the limit', 'form', sized('\ud800', 174761, 'ab')],
    ['lone surrogates past the limit', 'form', sized('\udfff', 174762)],
    ['lone surrogate keys', 'form', { '\ud800k': 'a\udc00' }],
    ['two-byte text past the limit', 'form', sized('é', 524284, 'x')],
  ];
}

function completionCases(F) {
  return [
    [undefined], [0], [1], [F.COMPLETION_BASE_BYTES], [F.COMPLETION_MAX_BYTES], [F.COMPLETION_MAX_BYTES + 1], [-1], [1.5], ['5'], [NaN], [null],
    [2 ** 53], [F.COMPLETION_MAX_BYTES + 1, 'the plan\'s completionBytes'],
  ];
}

/**
 * Every verdict of the binding facts, as plain data. `F` holds the facts (the library's exports, or the engine module's), and
 * `checkDeclaration` one that redacts TOKEN as obtained.
 */
function factsAnswers(F) {
  const out = {};
  out.classifyPersisted = classifyUnits().map(([name, unit]) => ({ name, ...outcome(() => F.classifyPersisted(unit)) }));
  out.attemptProvenUnsent = provenUnsentCases().map(([name, a, effects]) => ({ name, ...outcome(() => F.attemptProvenUnsent(a, effects)) }));
  out.resumableCreate = resumableCases().map(([name, group, a, effects]) => ({ name, ...outcome(() => F.resumableCreate(group, a, effects)) }));
  out.rootCreateAcknowledged = acknowledgedCases().map(([name, a]) => ({ name, ...outcome(() => F.rootCreateAcknowledged(a)) }));
  out.dashboardCreateAcknowledged = acknowledgedCases().map(([name, a]) => ({ name, ...outcome(() => F.dashboardCreateAcknowledged(a)) }));
  out.dashboardCreateResumable = dashboardResumableCases().map(([name, group, a, effects]) => ({ name, ...outcome(() => F.dashboardCreateResumable(group, a, effects)) }));
  out.publication = publicationCases().map(([name, scope, token]) => ({
    name,
    approval: outcome(() => F.publicationRiskApproval(scope, token)),
    remedy: outcome(() => F.publicationRemedy(scope, token)),
    blocked: outcome(() => F.blockedPublication(scope, token)),
  }));
  out.checkDeclaration = declarationCases().map(([name, family, declaration]) => {
    const answer = outcome(() => F.checkDeclaration(family, 'k', declaration));
    // A large accepted snapshot is kept by its size only.
    if (answer.value && JSON.stringify(answer.value).length > 4096) answer.value = { jsonLength: JSON.stringify(answer.value).length };
    return { name, ...answer };
  });
  out.checkCompletionBytes = completionCases(F).map((args) => ({ args: plain(args.map((a) => (Number.isNaN(a) ? 'NaN' : a))), ...outcome(() => F.checkCompletionBytes(...args)) }));
  return out;
}

// --- a publish answer -----------------------------------------------------------------------------------------------------------

function publishAnswerCases() {
  const kinds = ['submitted', 'verified', 'unverifiable', 'failed', 'notApplicable', 'none', 'notRequested', 'Verified', 'other', undefined, null];
  const cases = [['no answer', undefined], ['null', null], ['an empty answer', {}], ['shipped, with no publish', { shipped: true }], ['a publish that is null', { publish: null }],
    ['a publish that is a string', { publish: 'verified' }], ['a publish that is a list', { publish: ['verified'] }], ['a string answer', 'verified']];
  for (const kind of kinds) {
    cases.push([`kind ${String(kind)}`, { publish: { kind } }]);
    cases.push([`kind ${String(kind)}, shipped`, { type: 'form', id: 'x', shipped: true, publish: { kind } }]);
    cases.push([`kind ${String(kind)}, not shipped`, { type: 'form', id: 'x', shipped: false, publish: { kind } }]);
  }
  return cases;
}

function publishAnswers(proves) {
  return publishAnswerCases().map(([name, answer]) => ({ name, ...outcome(() => proves(answer)) }));
}

// --- a carrier's bound runner ---------------------------------------------------------------------------------------------------

async function runnerOutcome(runner, args) {
  try {
    return { value: plain(await runner(args)) };
  } catch (e) {
    return { threw: { ...thrown(e), ...(e && e.halted ? { halted: e.halted } : {}) } };
  }
}

async function boundRunnerAnswers(boundRunner) {
  const own = async () => 'ran';
  const halts = [];
  const halt = (phase, label, code, { cause }) => {
    halts.push({ phase, label, code, cause: cause && cause.message, causeCode: cause && cause.code, causeOf: cause && cause.cause ? cause.cause.message : null });
    return Object.assign(new Error(`${label} stopped`), { code: 'typed-stop', halted: phase });
  };
  const carriers = [
    ['no runners', {}],
    ['runners that are no function', { runners: { form: own } }],
    ['runners that throw', { runners: () => { throw new Error('lease ended'); } }],
    ['runners that answer nothing', { runners: () => undefined }],
    ['runners that answer no function', { runners: () => ({ run: own }) }],
    ['runners that answer a runner', { runners: (base) => (base === 'form' ? own : null) }],
  ];
  const out = [];
  for (const [name, bound] of carriers) {
    const runner = boundRunner(bound, 'form');
    const entry = { name, same: runner === own, frozen: Object.isFrozen(runner) };
    entry.withHalt = await runnerOutcome(runner, { phase: 'forms', label: 'form main', halt });
    entry.haltReturnsNothing = await runnerOutcome(runner, { phase: 'forms', label: 'form main', halt: () => 'stop' });
    entry.noHalt = await runnerOutcome(runner, { phase: 'forms' });
    entry.noArgs = await runnerOutcome(runner, undefined);
    out.push(entry);
  }
  return { carriers: out, halts };
}

// --- the workflow port's bind ---------------------------------------------------------------------------------------------------

function workflowPortAnswers({ bindWorkflowPort, workflowPortBound }) {
  const ports = [
    ['bound', { bindStore: () => true }],
    ['the family off', { bindStore: () => false }],
    ['an answer that is no boolean', { bindStore: () => 'yes' }],
    ['a bind that throws', { bindStore: () => { throw new Error('nothing latched'); } }],
    ['a bind that throws no error', { bindStore: () => { throw 'lease over'; } }], // eslint-disable-line no-throw-literal
    ['no bind', {}],
    ['no port', null],
  ];
  return ports.map(([name, port]) => {
    const bind = (() => {
      try {
        return { value: plain(bindWorkflowPort(port)) };
      } catch (e) {
        return { threw: { name: e.name, message: e.message, phase: e.phase, code: e.code, recoverable: e.recoverable, retry: e.retry, transient: e.transient, cause: e.cause instanceof Error ? e.cause.name : plain(e.cause) } };
      }
    })();
    return { name, bind, bound: outcome(() => workflowPortBound(port)) };
  });
}

// --- the shared-form-cells note's byte budget -----------------------------------------------------------------------------------

// A scan of one table that found `cells` shared cells, each held by two forms whose captions differ.
function sharingResult(table, cellId, caption) {
  const form = (formId, text) => ({ formId, savedName: 'Main', publishedName: 'Main', saved: { state: 'caption', text }, published: { state: 'caption', text }, observedIn: 'both' });
  const cell = (n) => ({ cellId: `${cellId}-${n}`, languageCode: 1033, rootFormId: 'root', forms: [form('a', caption), form('b', `${caption}!`)] });
  return { table, cells: [cell(1), cell(2), cell(3)], scan: { status: 'complete', skippedRows: {} } };
}

// The smallest note budget that keeps every cell entry, found by bisection over the renderer: it moves by one with each byte the
// renderer counts, so it pins the count itself. Then what the renderer keeps one byte below it.
function captionSharingAnswers(render) {
  const results = [
    ['ASCII', sharingResult('account', 'cell', 'Name')],
    ['three-byte table and cell', sharingResult('账户', '单元', '名称')],
    ['four-byte captions', sharingResult('account', 'cell', '😀😀')],
    ['lone surrogates in the table and cell', sharingResult('acc\ud800', 'c\udc00', 'Na\ud800me')],
  ];
  return results.map(([name, result]) => {
    const kept = (maxNoteBytes) => render(result, { limits: { maxNoteBytes } }).display.omittedCells === 0;
    let lo = 0;
    let hi = 1 << 16;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (kept(mid)) hi = mid;
      else lo = mid + 1;
    }
    const below = render(result, { limits: { maxNoteBytes: lo - 1 } });
    return { name, smallestWhole: lo, belowOmits: below.display.omittedCells, belowLength: below.text.length };
  });
}

module.exports = { TOKEN, redactToken, factsAnswers, publishAnswers, boundRunnerAnswers, workflowPortAnswers, captionSharingAnswers };
