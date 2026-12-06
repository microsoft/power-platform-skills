'use strict'; // @test area=genpage layer=unit kind=behaviour
// The page worker-output gate (engine/features/pages/worker-output.js) runs in a bare V8 context — no `process`, `Buffer`, `require` of
// a Node built-in — over in-memory ports, and answers there what the command's library surface (genpage-worker-output.js, over the Node
// host and a real folder) answers for the same pages and stamps. A mutant of the gate that reaches a Node global fails the proof.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadBare } = require('./helpers/bare-vm.js');
const { makeTempDir } = require('../../scripts/tests/helpers/temp-dirs.js');
const entry = require('../../../../../plugins/model-apps/scripts/genpage-worker-output.js');
const { guessedPageViews } = require('../../../../../plugins/model-apps/scripts/host/typescript-views.js');

const GATE = 'features/pages/worker-output.js';
const ROOT = '/work';

// The in-memory working folder: one plain record per path; a write moves a clock, as a write moves a file's modification time.
function memoryFiles(seed = {}) {
  const entries = new Map();
  let clock = 1000;
  const put = (p, bytes) => entries.set(p, { kind: 'file', bytes, mtimeMs: (clock += 1) });
  for (const [p, value] of Object.entries(seed)) {
    if (value === 'dir') entries.set(p, { kind: 'dir' });
    else put(p, value);
  }
  const missing = (p) => Object.assign(new Error(`ENOENT: no such file or directory, lstat '${p}'`), { code: 'ENOENT' });
  const parentOf = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
  const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
  return {
    files: {
      resolve: (p) => (p.startsWith('/') ? p : `${ROOT}/${p}`),
      parentOf,
      baseName,
      join: (folder, name) => `${folder}/${name}`,
      samePath: (recorded, abs) => recorded === abs,
      lstat: (p) => {
        const e = entries.get(p);
        if (!e) throw missing(p);
        return { isFile: () => e.kind === 'file', isSymbolicLink: () => false, nlink: 1, size: e.kind === 'file' ? e.bytes.length : 0, mtimeMs: e.mtimeMs || 0 };
      },
      readBytes: (p) => {
        const e = entries.get(p);
        if (!e) throw missing(p);
        return e.bytes;
      },
      writeText: (p, text) => put(p, new TextEncoder().encode(text)),
      remove: (p) => { entries.delete(p); },
    },
    entries,
  };
}

const VALID = 'import * as React from "react";\nexport default function GeneratedComponent() {\n  return <div>Café — ☕</div>;\n}\n';
const bytesOf = (text) => new TextEncoder().encode(text);
const PAGES = {
  valid: bytesOf(VALID),
  bom: Uint8Array.from([0xef, 0xbb, 0xbf, ...bytesOf(VALID)]),
  crlf: bytesOf(VALID.replace(/\n/g, '\r\n')),
  invalidUtf8: Uint8Array.from([...bytesOf(VALID.slice(0, 60)), 0xc3, 0x28, 0xe2, 0x82, ...bytesOf(VALID.slice(60))]),
  truncated: bytesOf('export default function GeneratedComponent() {\n  return <div>truncated\n'),
  large: bytesOf(VALID.replace('return', `const big = "${'x'.repeat(200000)}";\n  return`)),
};

// Each scenario: what is in the folder before, then the calls made in order (stamp or check of page.tsx), and a write between them.
const SCENARIOS = [
  ['no --file', {}, [['check', {}], ['stamp', {}]]],
  ['never written', { dir: true }, [['check'], ['stamp']]],
  ['no folder', {}, [['stamp']]],
  ...Object.keys(PAGES).map((name) => [`${name} page, no stamp`, { dir: true, page: PAGES[name] }, [['check']]]),
  ['stamped and left unchanged', { dir: true, page: PAGES.valid }, [['stamp'], ['check'], ['check']]],
  ['stamped and rewritten', { dir: true, page: PAGES.valid }, [['stamp'], ['write', PAGES.crlf], ['check'], ['check']]],
  ['stamped while missing, then written', { dir: true }, [['stamp'], ['write', PAGES.bom], ['check']]],
  ['a sidecar that is not a stamp', { dir: true, page: PAGES.valid, sidecar: bytesOf('{"existed":true}') }, [['check']]],
  ['a sidecar that is not JSON', { dir: true, page: PAGES.valid, sidecar: Uint8Array.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d]) }, [['check']]],
  ['a folder at the page path', { dir: true, pageDir: true }, [['stamp'], ['check']]],
];

function runOnDisk(start, calls) {
  const dir = makeTempDir('worker-output-bare-');
  const work = path.join(dir, 'work');
  const page = path.join(work, 'page.tsx');
  if (start.dir || start.pageDir) fs.mkdirSync(work);
  if (start.pageDir) fs.mkdirSync(page);
  if (start.page) fs.writeFileSync(page, start.page);
  if (start.sidecar) fs.writeFileSync(path.join(work, '.page.tsx.dispatch-stamp.json'), start.sidecar);
  return calls.map(([kind, args]) => {
    if (kind === 'write') { fs.writeFileSync(page, args); return 'written'; }
    const result = (kind === 'stamp' ? entry.stampPageTarget : entry.validatePageOutput)(args || { filePath: page });
    // The folder's own name and separator, written as the memory folder writes them. The folder is named both as made and as resolved:
    // macOS reaches temp through a link (/var -> /private/var) and a Windows runner through a short name (RUNNER~1).
    const real = fs.existsSync(work) ? fs.realpathSync.native(work) : work;
    return JSON.parse(JSON.stringify(result), (key, value) => (typeof value === 'string' ? value.split(real).join(ROOT).split(work).join(ROOT).replace(/\\/g, '/') : value));
  });
}

function runInMemory(gate, start, calls) {
  const seed = {};
  if (start.dir || start.pageDir) seed[ROOT] = 'dir';
  if (start.pageDir) seed[`${ROOT}/page.tsx`] = 'dir';
  if (start.page) seed[`${ROOT}/page.tsx`] = start.page;
  if (start.sidecar) seed[`${ROOT}/.page.tsx.dispatch-stamp.json`] = start.sidecar;
  const { files } = memoryFiles(seed);
  const pageViews = { guessedPageViews: (...args) => guessedPageViews(...args) };
  return calls.map(([kind, args]) => {
    if (kind === 'write') { files.writeText(`${ROOT}/page.tsx`, new TextDecoder().decode(args)); return 'written'; }
    const result = kind === 'stamp' ? gate.stampPageTarget(args || { filePath: 'page.tsx' }, { files }) : gate.validatePageOutput(args || { filePath: 'page.tsx' }, { files, pageViews });
    return JSON.parse(JSON.stringify(result));
  });
}

test('the gate in a bare V8 context over memory ports answers what the command answers over a real folder', () => {
  const { exports: { gate } } = loadBare({ gate: GATE });
  for (const [name, start, calls] of SCENARIOS) {
    // The memory folder writes the page as text; a page whose bytes are not UTF-8 is compared only where it is not rewritten.
    assert.deepStrictEqual(runInMemory(gate, start, calls), runOnDisk(start, calls), name);
  }
});

test('a gate that reaches a Node global fails the proof', () => {
  const { exports: { gate } } = loadBare({ gate: GATE }, {
    transform: (abs, source) => (abs.endsWith(path.join('pages', 'worker-output.js')) ? source.replaceAll('const abs = files.resolve(filePath);', 'const abs = process.cwd() + filePath;') : source),
  });
  assert.throws(() => runInMemory(gate, { dir: true, page: PAGES.valid }, [['check']]), /process is not defined/);
});

test('the gate takes its ports before it reads anything, and refuses a missing one by name', () => {
  const { exports: { gate } } = loadBare({ gate: GATE });
  const { files } = memoryFiles();
  const { remove, ...partial } = files;
  assert.throws(() => gate.validatePageOutput({ filePath: 'page.tsx' }, { files: partial, pageViews: { guessedPageViews } }), (e) => e.code === 'PORT_MISSING' && e.ports.includes('files.remove'));
  // The stamp does not remove, so it does not ask for it.
  assert.equal(gate.stampPageTarget({ filePath: 'page.tsx' }, { files: partial }).ok, true);
});
