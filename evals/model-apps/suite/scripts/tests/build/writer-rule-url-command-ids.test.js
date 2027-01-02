'use strict'; // @test area=build layer=unit kind=behaviour
// Two Node reads in the writer's business-rules and commands parts are pinned here from the released code, so a port that replaces
// them can be held to the very answers the local build gave:
//   - whether an error's request URL is a call of the business-rule member decides whether a 400 reads as "rules are switched off
//     here" (a skipped step) or halts the build; the released code asked the host's WHATWG URL parser for the path, so an odd,
//     relative or unparsable URL must get the same yes / no from whatever parser answers for it;
//   - a command's control ids are fresh v4 ids, one drawn per control, depth first, before the control's web resource is checked:
//     the order and number of draws decide which id each control gets when the ids come from a fixed sequence (a replay, a recorder).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const crypto = require('node:crypto');

const { isBusinessRuleMemberUrl } = require('../../../../../../plugins/model-apps/engine/build/writer/business-rules.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');

const MEMBER = 'Microsoft.Dynamics.CRM.CreateProcessWithWfomJson';
const ENV = 'https://contoso.crm.dynamics.com';

// Recorded from the released code (`new URL(String(url), 'https://placeholder.invalid').pathname.endsWith('/' + member)`), on inputs
// whose answer the URL Standard fixes on every Node the plugin supports: the member as the path's last segment, the member only in a
// query or fragment, relative forms (resolved against the placeholder base), percent-encoded separators and dots (not decoded in a
// path), backslashes (a path separator for special schemes), stripped surrounding spaces and controls, removed tab / newline,
// dot segments, non-special and opaque schemes, an invalid port or host (the parse fails: not the member).
const MEMBER_URL_VECTORS = [
  [`${ENV}/api/data/v9.0/workflows(00000000-0000-0000-0000-000000000000)/${MEMBER}`, true],
  [`${ENV}/api/data/v9.0/workflows(00000000-0000-0000-0000-000000000000)/${MEMBER}?x=1#h`, true],
  [`${ENV}/api/data/v9.0/workflows?$filter=name eq '${MEMBER}'`, false],
  [`${ENV}/api/data/v9.0/workflows#/${MEMBER}`, false],
  [`/api/data/v9.0/workflows(00000000-0000-0000-0000-000000000000)/${MEMBER}`, true],
  [`workflows(1)/${MEMBER}`, true],
  [MEMBER, true],
  [`/${MEMBER}`, true],
  [`./${MEMBER}`, true],
  [`../../${MEMBER}`, true],
  [`${ENV}/api/data/v9.0/workflows(1)/${MEMBER}/`, false],
  [`${ENV}/api/data/v9.0/workflows(1)/${MEMBER}/..`, false],
  [`${ENV}/api/data/v9.0/workflows(1)/x/../${MEMBER}`, true],
  [`${ENV}/api/data/v9.0/workflows(1)/${MEMBER}/.`, false],
  [`${ENV}/api/data/v9.0/workflows(1)%2F${MEMBER}`, false],
  [`${ENV}/api/data/v9.0/workflows(1)/${MEMBER.replace(/\./g, '%2E')}`, false],
  [`${ENV}/api/data/v9.0/workflows(1)/${MEMBER.replace('Create', '%43reate')}`, false],
  [`${ENV}/api/data/v9.0/workflows(1)/${MEMBER.toLowerCase()}`, false],
  [`${ENV}\\api\\data\\v9.0\\workflows(1)\\${MEMBER}`, true],
  [`HTTPS://CONTOSO.CRM.DYNAMICS.COM/api/data/v9.0/workflows(1)/${MEMBER}`, true],
  [`  ${ENV}/api/data/v9.0/workflows(1)/${MEMBER}  `, true],
  [`${ENV}/api/data/v9.0/work\tflows(1)/${MEMBER}\n`, true],
  [`${ENV}/api/${MEMBER}\u0000`, true],
  [`${ENV}:99999/api/data/v9.0/workflows(1)/${MEMBER}`, false],
  ['https://[::1/api/' + MEMBER, false],
  [`https://exa mple.org/${MEMBER}`, false],
  [`https://example.org:443/${MEMBER}`, true],
  [`http://user:pass@example.org/${MEMBER}`, true],
  [`file:///${MEMBER}`, true],
  [`file://server/share/${MEMBER}`, true],
  [`mailto:someone/${MEMBER}`, true],
  [`javascript:void(0)/${MEMBER}`, true],
  [`data:text/plain,/${MEMBER}`, true],
  [`urn:${MEMBER}`, false],
  [`blob:${ENV}/${MEMBER}`, true],
  [`//example.org/${MEMBER}`, true],
  [`///${MEMBER}`, false],
  [`?/${MEMBER}`, false],
  [`#/${MEMBER}`, false],
  [`${ENV}/api/caf\u00e9/${MEMBER}`, true],
  [`${ENV}/api/\u{1F600}/${MEMBER}`, true],
  [`${ENV}/api/x%zz/${MEMBER}`, true],
  [`${ENV}/api/x%/${MEMBER}`, true],
  ['', false],
  [' ', false],
  ['not a url', false],
  ['http://', false],
  ['https://', false],
  ['%%%', false],
  ['\\\\', false],
];

// What is not a string is made one first (String(url), inside the parse's own failure handling), so an array or an object with a
// toString of its own answers by its text, and one whose toString throws is not the member — the released code never threw here.
const MEMBER_URL_ODD = [
  ['undefined', undefined, false],
  ['null', null, false],
  ['a number', 42, false],
  ['an array of two', [`${ENV}/x`, MEMBER], false],
  ['an array of one', [`${ENV}/x/${MEMBER}`], true],
  ['an object with a toString', { toString: () => `${ENV}/x/${MEMBER}` }, true],
  ['an object whose toString throws', { toString() { throw new Error('boom'); } }, false],
  ['a symbol', Symbol('s'), false],
  ['a plain object', {}, false],
];

// Inputs whose answer depends on the host's IDNA tables (an empty punycode label, an empty label): not pinned to a value, only to
// the released expression on the Node running the test.
const HOST_DEPENDENT = [`https://xn--/${MEMBER}`, `https://contoso..crm.dynamics.com/${MEMBER}`];
const released = (url) => { try { return new URL(String(url), 'https://placeholder.invalid').pathname.endsWith(`/${MEMBER}`); } catch { return false; } };

// The parse is the writer's `url` port: the Node host's, and the memory writer ports' (what the hosted tests hand the writer).
const PARSERS = [['the Node url port', createNodeUrl().parse], ['the memory writer ports', createMemoryWriterPorts().ports.url.parse]];

for (const [host, parse] of PARSERS) {
  test(`the business-rule member is told from a request URL as the released code told it, through ${host}`, () => {
    for (const [url, expected] of MEMBER_URL_VECTORS) assert.strictEqual(isBusinessRuleMemberUrl(url, parse), expected, JSON.stringify(url));
    for (const [what, url, expected] of MEMBER_URL_ODD) assert.strictEqual(isBusinessRuleMemberUrl(url, parse), expected, what);
    for (const url of HOST_DEPENDENT) assert.strictEqual(isBusinessRuleMemberUrl(url, parse), released(url), url);
    for (const [url] of MEMBER_URL_VECTORS) assert.strictEqual(isBusinessRuleMemberUrl(url, parse), released(url), JSON.stringify(url));
  });
}

// The port answers for the path, not the host's global URL: a parse that refuses, throws, or answers without a path is not the member
// (the 400 then halts, as an unparsable URL did), and the text is asked with the placeholder base.
test('the member check asks the url port, and any failure of it is not the member', () => {
  const member = `${ENV}/api/data/v9.0/workflows(1)/${MEMBER}`;
  const asked = [];
  assert.strictEqual(isBusinessRuleMemberUrl(member, () => null), false);
  assert.strictEqual(isBusinessRuleMemberUrl(member, () => { throw new Error('parser down'); }), false);
  assert.strictEqual(isBusinessRuleMemberUrl(member, () => ({ pathname: 42 })), false);
  assert.strictEqual(isBusinessRuleMemberUrl(member, () => undefined), false);
  assert.strictEqual(isBusinessRuleMemberUrl('anything', (text, base) => { asked.push([text, base]); return { pathname: `/x/${MEMBER}` }; }), true);
  assert.deepStrictEqual(asked, [['anything', 'https://placeholder.invalid']]);
  assert.strictEqual(isBusinessRuleMemberUrl(member, undefined), false);
});

// Recorded from the released code with node:crypto's randomUUID answering a counter: ten controls, ids drawn depth first (an
// anchor before its children), one bar per location in first-seen order.
const COMMANDS = [
  { entity: 'new_t', label: 'Go', library: 'x.js', function: 'Ns.go' },
  { entity: 'new_t', label: 'Menu', type: 'FlyoutAnchor', icon: 'i', children: [
    { label: 'One', library: 'x.js', function: 'Ns.one' },
    { label: 'Sub', type: 'SplitButton', children: [{ label: 'Deep', hidden: true }, { label: 'Deeper', disabled: true, library: 'x.js', function: 'Ns.d', parameters: '' }] },
  ] },
  { entity: 'new_t', label: 'Bulk', location: 'HomeTab', library: 'x.js', function: 'Ns.bulk' },
  { entity: 'new_t', label: 'Sub', location: 'ContextualTab', library: 'x.js', function: 'Ns.sub', parameters: '[{"type":99,"value":1}]' },
  { entity: 'new_t', label: 'Odd', location: 'Elsewhere', library: 'x.js', function: 'Ns.odd' },
  { entity: 'new_t', label: 'Plain' },
];
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const js = (fn, parameters) => ({ type: 'javascript', webResourceId: 'wr-1', functionName: fn, parameters });
const FORM = '[{"type":5,"value":null}]';
const COMMANDS_DEF = {
  entityLogicalName: 'new_t',
  commandBars: [
    { location: 'MainTab', groups: [{ id: '', title: '', controls: [
      { id: id(1), type: 'Button', label: 'Go', command: id(1), action: js('Ns.go', FORM) },
      { id: id(2), type: 'FlyoutAnchor', label: 'Menu', command: id(2), icon: 'i', children: [
        { id: id(3), type: 'Button', label: 'One', command: id(3), action: js('Ns.one', FORM) },
        { id: id(4), type: 'SplitButton', label: 'Sub', command: id(4), children: [
          { id: id(5), type: 'Button', label: 'Deep', command: id(5), hidden: true },
          { id: id(6), type: 'Button', label: 'Deeper', command: id(6), action: js('Ns.d', ''), disabled: true },
        ] },
      ] },
      { id: id(10), type: 'Button', label: 'Plain', command: id(10) },
    ] }] },
    { location: 'HomeTab', groups: [{ id: '', title: '', controls: [{ id: id(7), type: 'Button', label: 'Bulk', command: id(7), action: js('Ns.bulk', '[{"type":12,"value":null},{"type":24,"value":null}]') }] }] },
    { location: 'ContextualTab', groups: [{ id: '', title: '', controls: [{ id: id(8), type: 'Button', label: 'Sub', command: id(8), action: js('Ns.sub', '[{"type":99,"value":1}]') }] }] },
    { location: 'Elsewhere', groups: [{ id: '', title: '', controls: [{ id: id(9), type: 'Button', label: 'Odd', command: id(9), action: js('Ns.odd', FORM) }] }] },
  ],
};
// The id of a control is drawn before its web resource is looked up, so a refusal comes after the draw: the second control's id is
// spent when it is refused.
const MISSING = [{ label: 'A' }, { label: 'B', library: 'missing.js', function: 'f' }, { label: 'C' }];
const MISSING_WORDS = "command \"B\" references web resource 'missing.js' which wasn't created — declare it in webResources[] and don't skip the web-resources phase";

// The Node host's entropy port takes `randomUUID` out of node:crypto when it loads, so the counter is swapped in for a fresh load of
// it (and of the part) alone.
function loadCommandsWithCounter() {
  const files = [path.join(PLUGIN_ROOT, 'engine', 'build', 'writer', 'commands.js'), path.join(PLUGIN_ROOT, 'scripts', 'host', 'node', 'entropy.js')];
  const counter = { draws: 0 };
  const real = crypto.randomUUID;
  crypto.randomUUID = () => id(++counter.draws);
  for (const file of files) delete require.cache[file];
  try {
    return { counter, commands: require(files[0]), nodePorts: { entropy: require(files[1]).createNodeEntropy() } };
  } finally {
    crypto.randomUUID = real;
    for (const file of files) delete require.cache[file];
  }
}

// What the released code drew from node:crypto, the Node host's entropy port draws: the same ids, in the same order and number.
test('command control ids are drawn one per control, depth first, as the released code drew them', () => {
  const { counter, commands, nodePorts } = loadCommandsWithCounter();
  assert.deepStrictEqual(commands.commandDef('new_t', COMMANDS, { 'x.js': 'wr-1' }, nodePorts), COMMANDS_DEF);
  assert.strictEqual(counter.draws, 10);
  counter.draws = 0;
  assert.throws(() => commands.commandDef('new_t', MISSING, {}, nodePorts), (err) => err instanceof Error && err.message === MISSING_WORDS);
  assert.strictEqual(counter.draws, 2);
});

// Through the writer's entropy port the ids are the port's, drawn in the same order and number, and node:crypto is not drawn at all.
function counterPorts() {
  const port = { draws: 0 };
  port.ports = { entropy: { uuid: () => id(++port.draws), bytes: () => new Uint8Array(0) } };
  return port;
}

test('through the entropy port, command ids are the port\'s, drawn as the released code drew them', () => {
  const { counter, commands } = loadCommandsWithCounter();
  const sequence = counterPorts();
  assert.deepStrictEqual(commands.commandDef('new_t', COMMANDS, { 'x.js': 'wr-1' }, sequence.ports), COMMANDS_DEF);
  assert.strictEqual(sequence.draws, 10);
  sequence.draws = 0;
  assert.throws(() => commands.commandDef('new_t', MISSING, {}, sequence.ports), (err) => err instanceof Error && err.message === MISSING_WORDS);
  assert.strictEqual(sequence.draws, 2);
  assert.strictEqual(counter.draws, 0, 'node:crypto is not drawn when the port is given');
});

// A port set without a callable entropy.uuid is the host's mistake: refused by name before any id is drawn, from either source.
test('a port set without entropy.uuid is refused with PORT_MISSING before any id is drawn', () => {
  const { counter, commands } = loadCommandsWithCounter();
  const drawn = { n: 0 };
  for (const [what, ports] of [['no ports', undefined], ['null', null], ['no entropy', {}], ['entropy without uuid', { entropy: { bytes: () => { drawn.n += 1; } } }], ['uuid not a function', { entropy: { uuid: 'x' } }]]) {
    assert.throws(() => commands.commandDef('new_t', COMMANDS, { 'x.js': 'wr-1' }, ports), (err) => err instanceof TypeError && err.code === 'PORT_MISSING' && err.ports.join() === 'entropy.uuid', what);
  }
  assert.strictEqual(counter.draws, 0);
  assert.strictEqual(drawn.n, 0);
});

// The phase hands the writer's captured ports to the definition: a new command bar gets its ids from callInputs.ports.entropy.
test('the commands phase draws a new command bar\'s ids from the writer\'s entropy port', async () => {
  const { counter, commands } = loadCommandsWithCounter();
  const sequence = counterPorts();
  const created = [];
  const callInputs = {
    spec: { commands: [{ entity: 'new_t', label: 'Go' }, { entity: 'new_t', label: 'Menu', type: 'FlyoutAnchor', children: [{ label: 'One' }] }] },
    opts: { warn: () => {} },
    provision: {
      resolveArtifact: async () => [],
      createArtifact: async (kind, def) => { created.push([kind, def]); return { id: 'art-1' }; },
      pushArtifact: async () => ({ id: 'cmd-1', type: 'command', saved: true }),
    },
    ports: Object.freeze(sequence.ports),
  };
  const result = { created: { webResources: {}, commands: {} } };
  const runner = { run: async (_phase, _label, fn) => fn(), skip: () => assert.fail('nothing is skipped') };
  await commands.commandsPhase(callInputs, { runner, result, featureCtx: {}, settleFeatureResult: () => ({ ok: true }), commandStateRun: null });
  assert.deepStrictEqual(created.map(([kind, def]) => [kind, def.commandBars[0].groups[0].controls.map((c) => [c.label, c.id, (c.children || []).map((ch) => [ch.label, ch.id])])]),
    [['command', [['Go', id(1), []], ['Menu', id(2), [['One', id(3)]]]]]]);
  assert.strictEqual(sequence.draws, 3);
  assert.strictEqual(counter.draws, 0);
  assert.strictEqual(result.created.commands.new_t, 'cmd-1');
});

// The part runs where the hosting worker runs the engine: in a hosted realm (engine/tests/helpers/hosted-realm.js, the worker's
// globals only, no Node built-in) the definition is the one Node makes from the same fixed id sequence, the refusal is the same
// after the same draws, and the ids come from the entropy port alone — the realm's `crypto` global is never read.
test('in a hosted realm a command\'s definition is Node\'s from the same id sequence, and no crypto global is read', () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const { commands } = loadCommandsWithCounter();
  const hosted = createHostedRealm({ entries: { commands: 'build/writer/commands.js' } });
  const commandDef = createRealmCopy({ realm: hosted.realm }).toHost(hosted.engine.commands.commandDef);
  const answers = (def) => {
    const sequence = counterPorts();
    const made = def('new_t', COMMANDS, { 'x.js': 'wr-1' }, sequence.ports);
    const draws = sequence.draws;
    sequence.draws = 0;
    let refused;
    try { def('new_t', MISSING, {}, sequence.ports); } catch (err) { refused = [err.name, err.message]; }
    let missing;
    try { def('new_t', COMMANDS, {}, {}); } catch (err) { missing = [err.name, err.code, err.ports]; }
    return { made, draws, refused, refusedDraws: sequence.draws, missing };
  };
  const inRealm = answers(commandDef);
  assert.deepStrictEqual(inRealm, answers(commands.commandDef));
  assert.deepStrictEqual(inRealm.made, COMMANDS_DEF);
  assert.deepStrictEqual([inRealm.draws, inRealm.refusedDraws], [10, 2]);
  assert.deepStrictEqual(inRealm.refused, ['Error', MISSING_WORDS]);
  assert.deepStrictEqual(hosted.trespass(), [], 'the part reached for nothing the hosting worker lacks');
  assert.ok(!hosted.globalsRead().includes('crypto'), `globals read: ${hosted.globalsRead().join(', ')}`);
});
