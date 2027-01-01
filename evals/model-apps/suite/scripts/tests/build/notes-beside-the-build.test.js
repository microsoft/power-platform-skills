'use strict'; // @test area=build layer=entry kind=behaviour
// What a build waits for to note what it makes (scripts/host/made-here-account.js), run as a maker runs it: on Windows the programs that make the private folder run in a thread, so the build itself starts none
// of them however many pages it makes, and a build that makes nothing starts neither them nor the thread and leaves nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { measure } = require('../helpers/memory-budget.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const WINDOWS = process.platform === 'win32';
// Loaded first into the measured command: notes the programs its own thread starts for a private folder, and the threads it starts for one.
const WATCH = path.join(makeTempDir('notes-watch-'), 'watch.js');
fs.writeFileSync(WATCH, `const threads = require('node:worker_threads');
if (threads.isMainThread) {
  const fs = require('node:fs'); const path = require('node:path'); const cp = require('node:child_process');
  const say = (what) => fs.appendFileSync(process.env.NOTES_WATCH, what + '\\n');
  const real = cp.spawnSync;
  cp.spawnSync = function (file, args, ...rest) { const list = (args || []).join(' '); if (list.includes('first-build')) say('program ' + path.basename(String(file))); return real.call(this, file, args, ...rest); };
  const { Worker } = threads;
  threads.Worker = class extends Worker { constructor(file, ...rest) { super(file, ...rest); if (String(file).endsWith('private-account-worker.js')) say('thread'); } };
}
`);

async function build({ pages, first = null, flags = ['--apply', '--publish'] }) {
  const args = (count, more) => (run) => {
    const app = path.join(run, 'app');
    const keys = Array.from({ length: count }, (_, i) => `page${i}`);
    for (const key of keys) fs.writeFileSync(path.join(app, `${key}.tsx`), "import * as React from 'react';\nexport default function KitchenPage() { return <div>Kitchen</div>; }\n");
    fs.writeFileSync(path.join(app, 'app-spec.json'), JSON.stringify({
      schemaVersion: 2, solution: { uniqueName: 'ContosoOrders', displayName: 'Contoso Orders', publisherPrefix: 'contoso' }, app: { name: 'Orders', uniqueName: 'contoso_orders' },
      entities: [{ schemaName: 'contoso_order', displayName: 'Order', pluralName: 'Orders', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' } }],
      ...(count ? { pages: keys.map((key) => ({ key, name: key, purpose: 'Review orders', dataSources: ['contoso_order'], source: { kind: 'tsx', codeFile: `${key}.tsx` } })) } : {}),
      appShell: { areas: [{ label: 'Work', groups: [{ label: 'Orders', subAreas: [{ entity: 'contoso_order', title: 'Orders' }, ...keys.map((key) => ({ page: key, title: key }))] }] }] },
    }));
    return ['--env', 'https://contoso.crm.dynamics.com', '--spec', `@${path.join(app, 'app-spec.json')}`, '--workspace', path.join(run, 'workspace'), ...more];
  };
  const result = await measure({
    command: { name: 'notes', script: 'build-model-app.js', ...(first === null ? {} : { setup: { script: 'build-model-app.js', args: args(first, ['--apply', '--publish']) } }), args: args(pages, flags) },
    input: 'small', root: makeTempDir('notes-build-'), traceGc: false, closeStdin: true, timeoutMs: 120000, nodeFlags: ['--require', WATCH], env: (run) => ({ NOTES_WATCH: path.join(run, 'watched.txt') }),
    inspect: ({ run }) => {
      const folder = path.join(run, 'home', '.power-platform-skills', 'model-apps', 'first-build');
      const watched = path.join(run, 'watched.txt');
      return { notes: fs.existsSync(folder) ? fs.readdirSync(folder).sort().map((name) => fs.readFileSync(path.join(folder, name), 'utf8').split('\n').length - 1) : null, started: fs.existsSync(watched) ? fs.readFileSync(watched, 'utf8').trim().split('\n') : [] };
    },
  });
  assert.equal(result.status, 0, result.stderr.slice(-1800));
  return result.inspected;
}

test('a first build notes its app and each page before they are sent and waits for no program of it', async () => {
  for (const pages of [0, 4]) assert.deepEqual(await build({ pages }), { notes: [1 + pages], started: WINDOWS ? ['thread'] : [] }, `${pages} pages`);
});

test('a build that adds a page notes that one; one that makes nothing, and a dry run, start nothing and leave what is there', async () => {
  assert.deepEqual(await build({ pages: 2, first: 1 }), { notes: [2, 1], started: WINDOWS ? ['thread'] : [] });
  assert.deepEqual(await build({ pages: 1, first: 1 }), { notes: [2], started: [] });
  assert.deepEqual(await build({ pages: 1, flags: [] }), { notes: null, started: [] });
});