'use strict'; // @test area=genpage layer=unit kind=behaviour
// The title check a create that places its page runs before it writes (page-name-taken.js): its two collaborators — the page backend
// (`genpage.baseLanguage`, `genpage.enumeratePages`) and the base-marker store (`base.readMarker`) — are refused at entry, by name and
// with nothing asked, when a host hands in neither; and the check answers alike on Node and in a V8 realm with nothing of Node in it.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createBareRealm, moduleTexts } = require('../helpers/bare-commonjs.js');
const nameTaken = require('../../../../../../plugins/model-apps/engine/features/pages/page-name-taken.js');

const MODULE = 'engine/features/pages/page-name-taken.js';

// A page backend and marker store that answer from memory and record every call, so "nothing was asked" can be proven.
function memoryCollaborators({ pages = [], languageCode = 1033, marker = null } = {}) {
  const calls = [];
  return {
    calls,
    genpage: {
      async baseLanguage() { calls.push('genpage.baseLanguage'); return languageCode; },
      async enumeratePages(appId, options) { calls.push(`genpage.enumeratePages ${appId} ${JSON.stringify(options)}`); return { ok: true, pages }; },
    },
    base: { readMarker(codeFile) { calls.push(`base.readMarker ${codeFile}`); return marker; } },
  };
}

const ARGS = { appId: 'app-1', title: '  Stock   Levels ', codeFile: 'pages/stock.tsx', turnId: 'turn-1' };

test('page-name-taken: a host that hands in no page backend or marker store is refused by name, and nothing is asked', async () => {
  const cases = [
    [{}, ['genpage.baseLanguage', 'genpage.enumeratePages', 'base.readMarker']],
    [{ base: 'present' }, ['genpage.baseLanguage', 'genpage.enumeratePages']],
    [{ genpage: 'present', base: null }, ['base.readMarker']],
    [{ genpage: { baseLanguage() {} }, base: 'present' }, ['genpage.enumeratePages']],
  ];
  for (const [shape, missing] of cases) {
    const memory = memoryCollaborators();
    const args = { ...ARGS };
    if ('genpage' in shape) args.genpage = shape.genpage === 'present' ? memory.genpage : shape.genpage;
    if ('base' in shape) args.base = shape.base === 'present' ? memory.base : shape.base;
    await assert.rejects(nameTaken.checkPageName(args), (error) => error instanceof TypeError && error.code === 'PORT_MISSING'
      && JSON.stringify(error.ports) === JSON.stringify(missing) && error.message.startsWith('page-name-taken checkPageName:'), JSON.stringify(shape));
    assert.deepEqual(memory.calls, [], `${JSON.stringify(shape)}: nothing was asked`);
  }
});

// The answers the check gives: a free title (the language it was read in), a taken one (the general remedy, or this upload's own
// unfinished create's), and an unreadable navigation.
async function answers(check, memoryCollaborators, ARGS) {
  const out = [];
  for (const setup of [
    {},
    { pages: [{ name: 'stock levels', pageId: 'P-9' }] },
    { pages: [{ name: 'Stock Levels', pageId: 'P-9' }], marker: { unfinished: true, pageId: 'p-9' } },
  ]) {
    const memory = memoryCollaborators(setup);
    out.push({ answer: await check({ ...ARGS, genpage: memory.genpage, base: memory.base }), calls: memory.calls });
  }
  const unreadable = memoryCollaborators();
  unreadable.genpage.enumeratePages = async () => ({ ok: false, error: 'HTTP 403' });
  out.push({ answer: await check({ ...ARGS, genpage: unreadable.genpage, base: unreadable.base }), calls: unreadable.calls });
  return JSON.stringify(out);
}

test('page-name-taken: answers alike on Node and in a V8 realm with nothing of Node', async () => {
  const onNode = await answers(nameTaken.checkPageName, memoryCollaborators, ARGS);
  assert.match(onNode, /"code":"page-name-taken"/);
  assert.match(onNode, /"languageCode":1033/);
  const realm = createBareRealm({ texts: moduleTexts([MODULE]) });
  const bare = realm.require(MODULE);
  const inRealm = await realm.run(`(${answers})`)(bare.checkPageName, realm.run(`(${memoryCollaborators})`), realm.run(`(${JSON.stringify(ARGS)})`));
  assert.equal(inRealm, onNode);
  assert.deepStrictEqual([...realm.refused], []);
  assert.deepStrictEqual(realm.injected, []);
  assert.equal(bare.titleKey('  Stock   Levels '), 'stock levels');
});
