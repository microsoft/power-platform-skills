'use strict'; // @test area=engine-core layer=root kind=behaviour
// The managed table publisher on the engine route (host/managed-scope-publisher.js, its second argument). Handed the lease's
// publication selector, its workspace scopes, the provision SDK and the run's own barrier, each table's publish opens ONE
// short-lived provision workspace scope of purpose 'managed-table', registers a fresh selection in it, hands that selection's
// producer to publishManagedScope, and sends its one PublishXml over the facet the permit hands its work, never over the parent
// client; the scope is closed as the publish settles, also on failure. Names coalesce case-insensitively, and an unrouted table
// opens nothing. A wiring missing a part, or on another barrier, is refused before any publisher work. Without wiring the
// publisher is today's (its route is held by publication-wiring-route-lock.test.js).
//
// Over a fake lease (a selector, coordinator and permit that log what they are asked), the real barrier and a real store.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { ORIGIN } = require('../helpers/command-state-org.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createManagedTablePublisher } = require('../../../../../../plugins/model-apps/scripts/host/managed-scope-publisher.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { transferRequestScope } = require('../../../../../../plugins/model-apps/engine/context/request-scope.js');

const PROVISION = Object.freeze({ name: 'provision' });
const halt = (phase, label, code, extra) => Object.assign(new Error(`${phase} ${label} ${code}`), { code, extra });

// A fake lease: its selector answers only a selection its coordinator registered and has not closed; the permit runs the work
// with one frozen {post}, which marks the dispatch and then answers `answer(table)` — or, `refuse`d, rejects before the mark,
// as a send the gate refuses before the wire does.
function lease(log, { answer = () => ({ status: 204, body: null }), refuse = false } = {}) {
  const live = new Set();
  const workspaces = (scope) => {
    log.push(`workspaces ${scope.purpose}/${scope.operation}/${scope.base}`);
    const mine = [];
    return Object.freeze({
      register: (sel, ws) => { assert.equal(ws, PROVISION, 'the source is the provision SDK'); log.push('register'); mine.push(sel); live.add(sel); },
      close: () => { log.push('close'); for (const s of mine) live.delete(s); },
    });
  };
  const publication = (sel) => {
    if (!live.has(sel)) throw Object.assign(new Error('not registered'), { code: 'refused' });
    return Object.freeze({
      ready: () => true, receiptReady: () => false, receipt: () => Promise.reject(new Error('no receipt')),
      permit: async (args, fn) => {
        log.push(`permit ${args.scope.type} ${args.scope.table}`);
        return fn(Object.freeze({
          post: async (p, body) => {
            if (refuse) throw Object.assign(new Error('refused before the wire'), { code: 'gate-refused' });
            await args.onDispatch();
            log.push(`facet POST ${p} ${body.ParameterXml}`);
            return answer(args.scope.table);
          },
        }));
      },
    });
  };
  return { publication, workspaces, live };
}

function publisherOf(log, { wiring, barrier = createPublicationBarrier(), sendLater } = {}) {
  const { store } = openManagedContext({ workspaceDir: makeTempDir('ms-pub-wiring-'), environment: ORIGIN, appUniqueName: 'contoso_Support', solutionUniqueName: 'ContosoSD', barrier });
  const send = barrier.gateRequest(async () => ({ statusCode: 204, headers: {}, body: '' }));
  const client = {
    get: async () => { throw new Error('no layer is read'); },
    // Like the plugin's HTTP client, a request sent through a scoped view of this client carries its scope to the gate.
    post: async (p, body, options) => { log.push(`parent POST ${p}`); const res = await send(transferRequestScope(options, { method: 'POST', url: `${ORIGIN}/api/data/v9.2${p}`, headers: {}, body: JSON.stringify(body) })); return { status: res.statusCode, body: null }; },
  };
  return { barrier, publisher: createManagedTablePublisher({ store, barrier, client, halt, sendLater }, ...(wiring === undefined ? [] : [wiring(barrier)])) };
}

test('wired, each routed table\'s publish opens one managed-table selection, sends ONE PublishXml over its permit\'s facet and closes it; duplicate or mixed-case names coalesce, an unrouted table opens nothing', async () => {
  const log = [];
  const fake = lease(log);
  const { barrier, publisher } = publisherOf(log, { wiring: (b) => ({ publication: fake.publication, workspaces: fake.workspaces, provision: PROVISION, barrier: b }) });
  barrier.route('contoso_task', 'test');
  barrier.route('contoso_project', 'test');
  const out = await publisher.flush(['Contoso_Task', 'contoso_task', 'account', 'CONTOSO_PROJECT']);
  assert.deepEqual(out, { published: ['contoso_task', 'contoso_project'], withheld: [] });
  const one = (t) => ['workspaces managed-table/build/provision', 'register', `permit table ${t}`, `facet POST /PublishXml <importexportxml><entities><entity>${t}</entity></entities></importexportxml>`, 'close'];
  assert.deepEqual(log, [...one('contoso_task'), ...one('contoso_project')], 'one selection, one permit and one publish a table; none for account; nothing on the parent');
  assert.equal(fake.live.size, 0, 'every selection is closed');
  log.length = 0;
  barrier.route('contoso_task', 'again');
  await publisher.flush(['contoso_task']);
  assert.deepEqual(log, one('contoso_task'), 'a later flush opens a fresh selection');
});

test('wired, a publish that fails or is refused still closes its selection, and the parent client never sends', async () => {
  for (const [what, opts, code] of [
    ['a refused PublishXml', { answer: () => ({ status: 503, body: null }) }, 'managed-publication-unconfirmed'],
    ['a post that throws', { answer: () => { throw Object.assign(new Error('lost'), { code: 'ECONNRESET' }); } }, 'managed-publication-unconfirmed'],
  ]) {
    const log = [];
    const fake = lease(log, opts);
    const { barrier, publisher } = publisherOf(log, { wiring: (b) => ({ publication: fake.publication, workspaces: fake.workspaces, provision: PROVISION, barrier: b }) });
    barrier.route('contoso_task', 'test');
    const thrown = await publisher.flush(['contoso_task']).then(() => null, (e) => e);
    assert.equal(thrown && thrown.code, code, what);
    assert.ok(log.at(-1) === 'close' && !log.some((l) => l.startsWith('parent')), `${what}: ${log.join(' | ')}`);
    assert.equal(fake.live.size, 0, what);
  }
});

test('wired, a halted publish names its table failed only once its PublishXml passed the dispatch mark, never on entry to the publish', async () => {
  for (const [what, opts, failed] of [
    ['a post refused before the wire', { refuse: true }, []],
    ['a post answered 503 after its dispatch', { answer: () => ({ status: 503, body: null }) }, ['contoso_task']],
  ]) {
    const told = [];
    const fake = lease([], opts);
    const { barrier, publisher } = publisherOf([], { wiring: (b) => ({ publication: fake.publication, workspaces: fake.workspaces, provision: PROVISION, barrier: b }) });
    barrier.route('contoso_task', 'test');
    await assert.rejects(publisher.flush(['contoso_task'], { onHalt: (p) => told.push(p) }), what);
    assert.deepEqual(told, [{ published: [], withheld: [], failed }], what);
  }
});

test('wired, a publish refused for a column this build just made is waited for and sent under a selection and a permit of its own; any other refusal is not', async () => {
  const noColumn = { status: 400, body: { error: { code: '0x80040303', message: "'contoso_Task' entity doesn't contain attribute with Name = 'contoso_due' and NameMapping = 'Logical'" } } };
  for (const [names, sends] of [[true, 2], [false, 1]]) {
    const log = [], answers = [noColumn, { status: 204, body: null }];
    const fake = lease(log, { answer: () => answers.shift() });
    const sendLater = () => ({ names: () => names, again: async (outcome, send) => { assert.equal(outcome.answered.status, 400); log.push('wait'); return send(); } });
    const { barrier, publisher } = publisherOf(log, { sendLater, wiring: (b) => ({ publication: fake.publication, workspaces: fake.workspaces, provision: PROVISION, barrier: b }) });
    barrier.route('contoso_task', 'test');
    const end = await publisher.flush(['contoso_task']).catch((e) => e.code);
    assert.deepEqual(end, names ? { published: ['contoso_task'], withheld: [] } : 'managed-publication-unconfirmed');
    assert.deepEqual(log.map((line) => line.split(' ')[0]), Array.from({ length: sends }, () => ['workspaces', 'register', 'permit', 'facet', 'close']).reduce((all, one) => [...all, 'wait', ...one]));
  }
});

test('a wiring missing a part, or on another barrier, is refused not-composed as a routed table\'s publish begins, before any of its work; a build that publishes no table never asks', async () => {
  const fake = lease([]);
  const whole = (b) => ({ publication: fake.publication, workspaces: fake.workspaces, provision: PROVISION, barrier: b });
  for (const [what, wiring] of [
    ['null', () => null],
    ['no selector', (b) => ({ ...whole(b), publication: undefined })],
    ['a selector that is not a function', (b) => ({ ...whole(b), publication: Object.freeze({ permit() {} }) })],
    ['no workspaces', (b) => ({ ...whole(b), workspaces: null })],
    ['no provision SDK', (b) => ({ ...whole(b), provision: null })],
    ['a look-alike barrier', () => ({ ...whole(createPublicationBarrier()) })],
    ['no barrier', (b) => ({ ...whole(b), barrier: undefined })],
  ]) {
    const log = [];
    const { barrier, publisher } = publisherOf(log, { wiring });
    assert.deepEqual(await publisher.flush(['contoso_task']), { published: [], withheld: [] }, `${what}: an unrouted table asks nothing`);
    barrier.route('contoso_task', 'test');
    await assert.rejects(publisher.flush(['contoso_task']), (e) => e.code === 'not-composed' || (e.cause && e.cause.code) === 'not-composed', what);
    assert.deepEqual(log, [], `${what}: nothing ran`);
  }
});

test('without wiring a routed table\'s publish is sent over the parent client, with no selection', async () => {
  const log = [];
  const { barrier, publisher } = publisherOf(log);
  barrier.route('contoso_task', 'test');
  assert.deepEqual(await publisher.flush(['contoso_task']), { published: ['contoso_task'], withheld: [] });
  assert.deepEqual(log, ['parent POST /PublishXml']);
});
