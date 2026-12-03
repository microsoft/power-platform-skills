'use strict';
// The page upload's and the page commands' ports in memory (engine/contract/page-upload-ports.js, page-command-ports.js): every member
// of the contract, answering what scripts/host/page-upload-node.js and genpage-node.js answer over a backend and a disk that hold the
// one page, its source file and nothing else. A run names each call it makes as `capability.member` in `calls`, with its arguments, so a
// test can compare one run with another. The answers are data: the same world built twice answers the same calls the same way.
const ENV = 'https://contoso.crm.dynamics.com';
const APP = '7c6b5a49-3829-4716-a5b4-c3d2e1f0a9b8';
const PAGE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const SOURCE = 'export default function Overview() {\n  return null;\n}\n';
const SOURCE_FILE = '/work/pages/Overview.tsx';

// The answer of `backend()` / `markerStore()`: the port itself, at once and unrecorded — the object the rules call its members on.
const SELF = Symbol('the port itself');

// What a member answers, by name; a function answers from its arguments. A missing name answers undefined.
const UPLOAD_ANSWERS = {
  environment: {
    solutionTarget: (name) => ({ uniqueName: name }),
    read: (pageId) => ({ pageId, name: 'Overview', source: SOURCE, dataSources: [] }),
    enumeratePages: () => ({ ok: true, pages: [] }),
    baseLanguage: () => 1033,
    create: () => ({ pageId: PAGE, publish: { kind: 'published' } }),
    update: (pageId) => ({ pageId, publish: { kind: 'published' } }),
    placeInApp: (appId, plan) => ({ added: [plan.pageId || PAGE] }),
    addToSolution: () => ({ added: true }),
    backend: SELF,
    underLease: (appId, run) => (appId ? run({ appId }) : run()),
  },
  files: {
    resolve: (p) => (p.startsWith('/') ? p : `/work/${p}`),
    linkProblem: () => null,
    readText: () => SOURCE,
    readBytes: () => new TextEncoder().encode(SOURCE),
    writeText: (p) => p,
    readTurnRecord: () => null,
    openMarker: () => undefined,
    readMarker: () => null,
    readPlainText: () => SOURCE,
    pageHash: (text) => `sha256:${String(text).length}`,
    lineDelta: () => ({ added: 0, removed: 0 }),
    compareWithMarker: () => ({ same: true }),
    deployedCopyPath: (codeFile) => `${codeFile}.deployed`,
    writeMarker: () => undefined,
    deleteMarker: () => undefined,
    markerStore: SELF,
  },
};

const COMMAND_ANSWERS = {
  environment: {
    enumerateEnv: () => ({ ok: true, pages: [{ pageId: PAGE, name: 'Overview' }] }),
    enumeratePages: () => ({ ok: true, pages: [{ pageId: PAGE, name: 'Overview' }] }),
    read: (pageId) => ({ pageId, name: 'Overview', files: [{ name: 'page.tsx', content: SOURCE }] }),
    runtimeTypes: () => 'declare const tables: {};\n',
    describe: (pageId) => ({ pageId, name: 'Overview', dataSources: [] }),
    baseLanguage: () => 1033,
    placeInApp: (appId, plan) => ({ added: plan.pages.map((p) => p.pageId), alreadyPlaced: [], appEdited: true, pinnedViews: [] }),
    removeFromApp: () => ({ removed: true, published: true }),
    delete: (pageId) => ({ pageId, name: 'Overview', fileRows: 1, conversationMessages: 0, historyRemoved: true, verified: true }),
    compilerRefresh: () => ({ ok: true }),
    underLease: (appId, run) => (appId ? run({ appId }) : run()),
  },
  files: {
    resolve: (p) => (p.startsWith('/') ? p : `/work/${p}`),
    dirname: (p) => p.slice(0, p.lastIndexOf('/')) || '/',
    join: (folder, name) => `${folder}/${name}`,
    isThere: () => false,
    outputFolder: (p) => (p.startsWith('/') ? p : `/work/${p}`),
    plainFileTarget: () => undefined,
    sameFile: () => false,
    readBytes: () => null,
    readText: () => SOURCE,
    writeText: (p) => p,
    removeFile: () => false,
  },
};

// One world: `answers` as above, overridden member by member by `over` ({ environment: { create: () => … } }). Environment members answer
// promises (the backend is asked over the network); files members answer at once, as the contract says.
function world(answers, over = {}) {
  const calls = [];
  const ports = {};
  for (const capability of Object.keys(answers)) {
    const own = { ...answers[capability], ...(over[capability] || {}) };
    ports[capability] = {};
    for (const [member, answer] of Object.entries(own)) {
      if (answer === SELF) {
        ports[capability][member] = () => ports[capability];
        continue;
      }
      ports[capability][member] = capability === 'environment'
        ? async (...args) => { calls.push([capability, member, args]); return answer(...args); }
        : (...args) => { calls.push([capability, member, args]); return answer(...args); };
    }
  }
  return { ports, calls };
}

const uploadWorld = (over) => world(UPLOAD_ANSWERS, over);
const commandWorld = (over) => world(COMMAND_ANSWERS, over);

module.exports = { ENV, APP, PAGE, SOURCE, SOURCE_FILE, UPLOAD_ANSWERS, COMMAND_ANSWERS, uploadWorld, commandWorld };
