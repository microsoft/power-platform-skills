'use strict'; // @test area=hosts layer=unit kind=behaviour
// The page upload's ports (engine/contract/page-upload-ports.js) as the Node host (scripts/host/page-upload-node.js) and the in-memory
// supplier (engine/tests/helpers/page-upload-memory.js) give them: each has every member its phases take, the backend's members are the
// backend's methods called on it with the arguments as given, and the members whose contract says what they answer for a plain file, a
// missing one and a folder answer it alike on both.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PAGE_UPLOAD_PORTS } = require('../../../../../../plugins/model-apps/engine/contract/page-upload-ports.js');
const { backendPort, filesPort } = require('../../../../../../plugins/model-apps/scripts/host/page-upload-node.js');
const memory = require('../../../engine/tests/helpers/page-upload-memory.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const nodeFiles = () => filesPort({ path, readFile: fs.readFileSync, chooseBase: () => ({}), captured: {} });

test('the Node host has every member the upload\'s two phases take, and the memory supplier every member the operation pins', () => {
  const { prepare, run, operation } = PAGE_UPLOAD_PORTS;
  const node = { environment: backendPort({}), files: nodeFiles() };
  for (const phase of [prepare, run]) {
    for (const [capability, members] of Object.entries(phase)) {
      for (const member of members) assert.equal(typeof node[capability][member], 'function', `node ${capability}.${member}`);
    }
  }
  const { ports } = memory.uploadWorld();
  for (const [capability, members] of Object.entries(operation)) {
    for (const member of members) assert.equal(typeof ports[capability][member], 'function', `memory ${capability}.${member}`);
  }
});

test('each backend member is the backend\'s method of the same name, called on the backend with the arguments as given', async () => {
  const seen = [];
  const genpage = {};
  const methods = PAGE_UPLOAD_PORTS.run.environment.filter((member) => member !== 'backend');
  for (const member of methods) {
    genpage[member] = function backend(...args) { seen.push([member, this === genpage, args.length]); return Promise.resolve(member); };
  }
  const port = backendPort(genpage);
  for (const member of methods) assert.equal(await port[member]('a', 'b'), member);
  assert.deepEqual(seen, methods.map((member) => [member, true, 2]));
  assert.equal(port.backend(), genpage, 'backend() is the backend itself');
});

test('linkProblem: no sentence for a plain file or for nothing there, a sentence for a folder; the memory world\'s source is plain', () => {
  const dir = makeTempDir('page-upload-ports-');
  const plain = path.join(dir, 'Page.tsx');
  fs.writeFileSync(plain, '\uFEFFexport default 1;\n');
  const node = nodeFiles();
  assert.equal(node.linkProblem(plain), null);
  assert.equal(node.linkProblem(path.join(dir, 'missing.tsx')), null);
  assert.match(node.linkProblem(dir), /is not a plain file/);
  assert.equal(memory.uploadWorld().ports.files.linkProblem(memory.SOURCE_FILE), null, 'the memory world\'s source is a plain file');
  // readText keeps a leading BOM (the rule strips it); readBytes answers the bytes.
  assert.equal(node.readText(plain), '\uFEFFexport default 1;\n');
  assert.ok(node.readBytes(plain) instanceof Uint8Array);
  assert.ok(memory.uploadWorld().ports.files.readBytes(memory.SOURCE_FILE) instanceof Uint8Array);
  assert.throws(() => node.readText(path.join(dir, 'missing.tsx')), (e) => e.code === 'ENOENT');
});

test('openMarker asks for the base-marker store once, and each marker member is that store\'s method, called on it', () => {
  const calls = [];
  const store = {};
  for (const member of ['readMarker', 'readPlainText', 'pageHash', 'lineDelta', 'compareWithMarker', 'deployedCopyPath', 'writeMarker', 'deleteMarker']) {
    store[member] = function marker(...args) { calls.push([member, this === store, args]); return member; };
  }
  let chosen = 0;
  const port = filesPort({ path, readFile: fs.readFileSync, chooseBase: () => { chosen += 1; return store; }, captured: {} });
  assert.equal(chosen, 0, 'nothing is chosen before the rule opens the store');
  port.openMarker();
  assert.equal(port.readMarker('Page.tsx'), 'readMarker');
  assert.equal(port.writeMarker('Page.tsx', { pageId: memory.PAGE }), 'writeMarker');
  assert.equal(port.markerStore(), store, 'markerStore() is the store openMarker chose');
  assert.equal(chosen, 1);
  assert.deepEqual(calls, [['readMarker', true, ['Page.tsx']], ['writeMarker', true, ['Page.tsx', { pageId: memory.PAGE }]]]);
});
