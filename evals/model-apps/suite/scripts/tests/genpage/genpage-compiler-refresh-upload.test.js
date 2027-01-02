'use strict'; // @test area=genpage layer=root kind=behaviour
// The compiler refresh of a page, as the /genpage skill runs it: `genpage.js prepare-compiler-refresh` writes the proposed source to its --output-file, the
// user approves the one-line change, and the page is updated through genpage-upload.js. The update compares the deployed page with the BASE MARKER beside the
// file it is given, and that marker sits beside the page's own source file (`.page.tsx.genpage-base.json`), where the download or the earlier upload wrote it —
// the proposed file has none. So uploading the proposed file itself is refused (`no-base`), and the step that works is: copy the approved proposal over the
// page's source file, and upload that file. These run both through the REAL vendored SDK, and hold the skill's text to the step that works.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
// A page create placed in an app keeps its record on this machine, under the config folder: this file's own, never the real home's.
require('../helpers/temp-dirs.js').ownConfigDir();
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { COMPILER_REFRESH_MARKER } = require('../../../../../../plugins/model-apps/scripts/host/compiler-refresh.js');
const { markerPath, readMarker } = require('../../../../../../plugins/model-apps/scripts/host/genpage-base.js');
const uploadMain = require('../../../../../../plugins/model-apps/scripts/genpage-upload.js').main;
const verbsMain = require('../../../../../../plugins/model-apps/scripts/genpage.js').main;
const { FakeGenPageServer, INSTANCE, appTransport, APP_ID, APP_EXISTING_PAGE_ID } = require('../helpers/fake-genpage-server.js');

const SOURCE = "import * as React from 'react';\nexport default function Page() { return <div>Stock</div>; }\n";
const PROPOSED = `${SOURCE}${COMPILER_REFRESH_MARKER}\n`;

const folders = [];
test.after(() => { for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true }); });
const tmp = () => { const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-refresh-')); folders.push(folder); return folder; };
// The app's pages lease is taken in a folder's .maker-workspace: this file's own, never the one the tests run in.
const LEASE_DIR = tmp();
const emit = (ok, payload) => ({ ok, ...payload });

// A page this upload created and placed in the app, its source in `page.tsx` with the base marker the upload wrote beside it, and the proposal
// `prepare-compiler-refresh` wrote to `page.refresh.tsx` — the state the skill is in when the user has approved the refresh.
async function approvedRefresh() {
  const server = new FakeGenPageServer();
  server.seedPage(APP_EXISTING_PAGE_ID, { name: 'Existing' });
  const app = appTransport(server);
  const makeBackend = () => makeGenpageSdk(INSTANCE, { httpClient: app.http });
  const upload = (argv) => uploadMain(argv, { appDir: LEASE_DIR, emit, makeGenpageSdk: makeBackend });
  const dir = tmp();
  const file = path.join(dir, 'page.tsx');
  const proposal = path.join(dir, 'page.refresh.tsx');
  fs.writeFileSync(file, SOURCE);
  const made = await upload(['--env', INSTANCE, '--app-id', APP_ID, '--code-file', file, '--name', 'Stock', '--prompt', 'p', '--agent-message', 'm', '--add-to-sitemap']);
  assert.strictEqual(made.ok, true, JSON.stringify(made));
  const prepared = await verbsMain(['prepare-compiler-refresh', '--env', INSTANCE, '--page-id', made.pageId, '--file', file, '--output-file', proposal], { appDir: LEASE_DIR, emit, makeGenpageSdk: makeBackend, stderr: () => {} });
  assert.strictEqual(prepared.ok, true, JSON.stringify(prepared));
  assert.strictEqual(fs.readFileSync(proposal, 'utf8'), PROPOSED, 'the proposal is the page plus the one marker line');
  const deployed = async () => { const backend = makeBackend(); try { return (await backend.read(made.pageId)).source; } finally { await backend.dispose(); } };
  const update = (codeFile) => upload(['--env', INSTANCE, '--app-id', APP_ID, '--page-id', made.pageId, '--code-file', codeFile, '--prompt', 'Compiler refresh']);
  return { server, pageId: made.pageId, file, proposal, deployed, update };
}

test('REAL BUNDLE: uploading the proposed file itself is refused no-base — the base marker is beside the page\'s source file, not beside the proposal — and the page is not written', async () => {
  const { server, pageId, file, proposal, deployed, update } = await approvedRefresh();
  assert.ok(fs.existsSync(markerPath(file)), 'the marker the create wrote sits beside page.tsx');
  assert.ok(!fs.existsSync(markerPath(proposal)), 'and there is none beside the proposal');
  const writesBefore = server.writes().length;
  const out = await update(proposal);
  assert.strictEqual(out.ok, false, JSON.stringify(out));
  assert.strictEqual(out.code, 'no-base');
  assert.strictEqual(out.pageId, pageId);
  assert.strictEqual(server.writes().length, writesBefore, 'nothing was written');
  assert.strictEqual(await deployed(), SOURCE, 'the page holds what it held');
});

test('REAL BUNDLE: the proposal copied over the page\'s source file is uploaded as an ordinary update, and the page then holds the refreshed source', async () => {
  const { pageId, file, proposal, deployed, update } = await approvedRefresh();
  fs.copyFileSync(proposal, file);
  const out = await update(file);
  assert.strictEqual(out.ok, true, JSON.stringify(out));
  assert.strictEqual(out.updated, true);
  assert.strictEqual(out.pageId, pageId);
  assert.strictEqual(await deployed(), PROPOSED);
  assert.strictEqual(readMarker(file).pageId, pageId, 'and the marker beside page.tsx is the page\'s still, for the next update');
});

test('genpage SKILL.md: the compiler-refresh step names the file that is uploaded — the proposal copied over the page\'s source file — and says the proposal itself is refused', () => {
  const skill = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills', 'genpage', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
  const start = skill.indexOf('**Compiler refresh**');
  assert.ok(start > 0, 'the step is there');
  const step = skill.slice(start, skill.indexOf('\n#### ', start)).replace(/\s+/g, ' ');
  assert.match(step, /--file '<working-dir>\/<file>\.tsx' --output-file '<working-dir>\/<file>\.refresh\.tsx'/, 'the two files are named as the test above names them');
  assert.match(step, /upload the proposed file as an ordinary update \(above\) only as that check allows: copy it over `<file>\.tsx` and pass that file as `--code-file`/);
  assert.match(step, /the base marker sits beside `<file>\.tsx`, so `<file>\.refresh\.tsx` itself is refused \(`no-base`\)/);
  assert.doesNotMatch(step, /--code-file '?<working-dir>\/<file>\.refresh\.tsx/, 'the proposal is never the --code-file');
});
