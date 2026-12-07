'use strict';
// Conformance cases for a `staging` port (engine/ports/staging.js), for any host. Register them with a fixture factory:
//
//   registerStagingConformance('memory host', async (options) => fixture)
//
// A fixture is made fresh for every case; `options.limits`, when given, are the bounds its port declares. A fixture has:
//   port                  the staging port under test;
//   spec(generation)      the bytes, as text, of a valid spec that names `generation` ('old' or 'new');
//   visible()             what the maker's folder shows now: { spec, baseline } (the generation each names, or null when there is
//                         none) and { tree } (each page file under pages/ by its key, with its text; null when there is no pages/);
//   scratch()             how many unpublished things the host still holds for its sessions (a staging folder, staged entries);
//   inject(at, took)      the next commit fails at the step `at` ('checks', 'tree', 'spec' or 'baseline'); `took` says whether
//                         the failing step took effect before it reported its failure (a rename that took effect and then threw);
//   fragments             whether the host publishes the managed fragments file (its cases run only when it does);
//   finish({ misuse })    the host's own end-of-case checks; `misuse` is how many calls the case made that the contract refuses on
//                         purpose, so a host that records refused calls can expect exactly that many.
//
// Every case is judged by the files the host makes visible, not only by the answer it gives: an answer that says less than what
// happened, or more, fails as surely as a wrong file.
//
// What this suite does NOT certify: a link or junction put in place of a folder the host made, or of the maker's pages/, between
// two of its own steps (the Node host's own tests do), and a crash part way (no answer is given at all, which the engine meets
// as an acknowledgement that never came: engine/read/staging-publish.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkStaging, checkStagingSession, checkStagingCommit, stagingDue } = require('../../../../../../plugins/model-apps/engine/ports/staging.js');

const OLD_TREE = Object.freeze({ 'pages/p0/page.tsx': 'page p0 old', 'pages/p1/page.tsx': 'page p1 old' });
const NEW_TREE = Object.freeze({ 'pages/p1/page.tsx': 'page p1 new', 'pages/p2/config.json': '{"p2":"new"}' });
const bytesOf = (text) => new TextEncoder().encode(text);
const textOf = (bytes) => new TextDecoder().decode(bytes);
const uncertain = (confirmed, unknown) => ({ kind: 'uncertain', confirmed, unknown });
const PUBLISHED = Object.freeze({ kind: 'published', baseline: 'written' });

function registerStagingConformance(label, makeFixture) {
  const run = (name, body, { when, options } = {}) => test(`${label}: staging: ${name}`, async (t) => {
    const fixture = await makeFixture(options || {});
    const why = when ? when(fixture) : null;
    if (why) { t.skip(why); await fixture.finish({ misuse: 0 }); return; }
    const misuse = await body(fixture);
    await fixture.finish({ misuse: misuse || 0 });
  });
  const open = async (fixture) => {
    const session = await fixture.port.open({ purpose: 'download' });
    assert.deepEqual(checkStagingSession(session), []);
    return session;
  };
  const stage = async (session, entries) => {
    for (const [key, text] of Object.entries(entries)) await session.write(key, bytesOf(text));
  };
  // The maker's folder as an earlier download left it: the old spec, its baseline and the old tree.
  const seed = async (fixture) => {
    const session = await open(fixture);
    await stage(session, { ...OLD_TREE, 'app-spec.json': fixture.spec('old') });
    assert.deepEqual(await session.commit(), PUBLISHED, 'the earlier download publishes');
    assert.deepEqual(fixture.visible(), { spec: 'old', tree: { ...OLD_TREE }, baseline: 'old' });
  };
  const shows = (fixture, spec, tree, baseline, why) => assert.deepEqual(fixture.visible(), { spec, tree: tree && { ...tree }, baseline }, why);

  run('the port has the shape the contract defines', async (fixture) => {
    assert.deepEqual(checkStaging(fixture.port), []);
  });

  run('nothing staged is visible before the commit; a staged entry reads back as staged, one never staged as null', async (fixture) => {
    await seed(fixture);
    const session = await open(fixture);
    await stage(session, { ...NEW_TREE, 'app-spec.json': fixture.spec('new') });
    shows(fixture, 'old', OLD_TREE, 'old', 'nothing is visible before the commit');
    assert.equal(textOf(await session.read('pages/p2/config.json')), NEW_TREE['pages/p2/config.json']);
    assert.equal(textOf(await session.read('app-spec.json')), fixture.spec('new'));
    // A page file of the earlier download is on disk, but this session never staged it.
    assert.equal(await session.read('pages/p0/page.tsx'), null);
    await stage(session, { 'pages/p2/config.json': '{"p2":"newer"}' });
    assert.equal(textOf(await session.read('pages/p2/config.json')), '{"p2":"newer"}', 'a replaced entry reads back as replaced');
    await session.abort();
    shows(fixture, 'old', OLD_TREE, 'old', 'abort leaves the earlier copy as it was');
    assert.equal(fixture.scratch(), 0, 'abort discards what was staged');
  });

  // With a page file staged, the tree is due: every boundary, with and without its effect.
  const TREE_CASES = [
    { at: null, answer: PUBLISHED, shows: ['new', NEW_TREE, 'new'] },
    { at: 'baseline', answer: { kind: 'published', baseline: 'not-written' }, shows: ['new', NEW_TREE, 'old'] },
    { at: 'checks', answer: { kind: 'refused' }, shows: ['old', OLD_TREE, 'old'] },
    { at: 'tree', took: false, answer: uncertain('checks', 'tree'), shows: ['old', OLD_TREE, 'old'] },
    { at: 'tree', took: true, answer: uncertain('checks', 'tree'), shows: ['old', NEW_TREE, 'old'] },
    { at: 'spec', took: false, answer: uncertain('tree', 'spec'), shows: ['old', NEW_TREE, 'old'] },
    { at: 'spec', took: true, answer: uncertain('tree', 'spec'), shows: ['new', NEW_TREE, 'old'] },
  ];
  // With no page file staged, no tree is due: the maker's pages/ stays as it is, never replaced by an empty tree, and the answer
  // never names the tree.
  const SPEC_CASES = [
    { at: null, answer: PUBLISHED, shows: ['new', OLD_TREE, 'new'] },
    { at: 'baseline', answer: { kind: 'published', baseline: 'not-written' }, shows: ['new', OLD_TREE, 'old'] },
    { at: 'spec', took: false, answer: uncertain('checks', 'spec'), shows: ['old', OLD_TREE, 'old'] },
    { at: 'spec', took: true, answer: uncertain('checks', 'spec'), shows: ['new', OLD_TREE, 'old'] },
  ];
  for (const [kind, cases, entries] of [['a tree due', TREE_CASES, NEW_TREE], ['no tree due', SPEC_CASES, {}]]) {
    for (const c of cases) {
      const name = c.at === null ? 'none' : `${c.at}${c.took === undefined ? '' : c.took ? ', with its effect' : ', without its effect'}`;
      run(`${kind}, a failure at ${name}: the answer names what is known, and the folder shows exactly that`, async (fixture) => {
        await seed(fixture);
        const session = await open(fixture);
        const staged = { ...entries, 'app-spec.json': fixture.spec('new') };
        await stage(session, staged);
        if (c.at !== null) fixture.inject(c.at, c.took === true);
        const answer = await session.commit();
        assert.deepEqual(checkStagingCommit(answer, stagingDue(Object.keys(staged))), [], 'the answer is one the steps due allow');
        assert.deepEqual(answer, c.answer);
        shows(fixture, ...c.shows);
        // After any commit only abort is taken, and it discards only what was never published: it rewinds nothing.
        await session.abort();
        shows(fixture, ...c.shows, 'abort rewinds nothing that became visible');
        assert.equal(fixture.scratch(), 0, 'nothing unpublished is left');
      });
    }
  }

  run('a commit with no spec staged is refused, and replaces nothing', async (fixture) => {
    await seed(fixture);
    const session = await open(fixture);
    await stage(session, NEW_TREE);
    assert.deepEqual(await session.commit(), { kind: 'refused' });
    shows(fixture, 'old', OLD_TREE, 'old');
    await session.abort();
    assert.equal(fixture.scratch(), 0);
  });

  run('after a commit, whatever it answered, a session takes only abort: it is never written, read or committed again', async (fixture) => {
    const session = await open(fixture);
    await stage(session, { ...NEW_TREE, 'app-spec.json': fixture.spec('new') });
    assert.deepEqual(await session.commit(), PUBLISHED);
    await assert.rejects(session.write('pages/p3/page.tsx', bytesOf('late')));
    await assert.rejects(session.read('app-spec.json'));
    await assert.rejects(session.commit());
    await session.abort();
    shows(fixture, 'new', NEW_TREE, 'new');
    return 3;
  });

  run('a key the contract does not define, or another spelling of one already staged, is refused and stages nothing', async (fixture) => {
    const session = await open(fixture);
    await stage(session, { 'pages/p1/page.tsx': 'page' });
    const bad = ['pages/p1', 'pages/p1/src/page.tsx', 'pages/../app-spec.json', 'pages/p1/con.tsx', 'notes.txt', 'pages/P1/page.tsx', 'pages/p1/Page.tsx'];
    for (const key of bad) await assert.rejects(session.write(key, bytesOf('x')), key);
    assert.equal(await session.read('pages/P1/page.tsx'), null);
    await stage(session, { 'app-spec.json': fixture.spec('new') });
    assert.deepEqual(await session.commit(), PUBLISHED, 'the refused writes left the session whole');
    shows(fixture, 'new', { 'pages/p1/page.tsx': 'page' }, 'new');
    await session.abort();
    return bad.length;
  });

  run('a host that does not publish the managed fragments file refuses its key', async (fixture) => {
    const session = await open(fixture);
    await assert.rejects(session.write('managed-fragments.json', bytesOf('{}')));
    await session.abort();
    return 1;
  }, { when: (fixture) => (fixture.fragments ? 'this host publishes the fragments file' : null) });

  run('a write past the declared bounds is refused before it is kept; a replacement counts only its difference', async (fixture) => {
    assert.deepEqual({ ...fixture.port.limits }, { maxEntries: 2, maxTotalBytes: 10 });
    const session = await open(fixture);
    await session.write('pages/p1/page.tsx', bytesOf('aaaa'));
    // Replacing a file counts its difference, not its size twice.
    await session.write('pages/p1/page.tsx', bytesOf('aaaaaaaa'));
    await session.write('pages/p2/page.tsx', bytesOf('b'));
    await assert.rejects(session.write('pages/p3/page.tsx', bytesOf('c')), 'a third entry');
    await assert.rejects(session.write('pages/p1/page.tsx', bytesOf('a'.repeat(10))), 'past the bytes');
    assert.equal(textOf(await session.read('pages/p1/page.tsx')), 'aaaaaaaa', 'a refused write keeps nothing of itself');
    assert.equal(await session.read('pages/p3/page.tsx'), null);
    await session.write('pages/p1/page.tsx', bytesOf('aaa'));
    await session.write('pages/p2/page.tsx', bytesOf('1234567'));
    await assert.rejects(session.write('pages/p2/page.tsx', bytesOf('12345678')), 'the bytes again, after a replacement made room');
    await session.abort();
    assert.equal(fixture.scratch(), 0);
    return 3;
  }, { options: { limits: { maxEntries: 2, maxTotalBytes: 10 } } });

  run('a session never committed and aborted leaves the earlier copy exactly as it was', async (fixture) => {
    await seed(fixture);
    const session = await open(fixture);
    await stage(session, { ...NEW_TREE, 'app-spec.json': fixture.spec('new') });
    await session.abort();
    await session.abort();
    shows(fixture, 'old', OLD_TREE, 'old');
    assert.equal(fixture.scratch(), 0);
  });
}

module.exports = { registerStagingConformance, OLD_TREE, NEW_TREE };
