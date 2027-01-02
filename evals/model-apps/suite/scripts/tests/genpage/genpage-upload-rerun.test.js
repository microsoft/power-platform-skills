'use strict'; // @test area=genpage layer=root kind=behaviour
// A placed create (--add-to-sitemap, no --page-id, no --turn-id) that sent its page and then lost the answer, or was stopped before the
// page reached the app's navigation, left a page the navigation does not show. Run again, the same command made a SECOND page under the
// same title: the navigation check (genpage-upload-name-taken.test.js) reads only what is placed. So the create keeps a record on this
// machine, made before its page is sent and kept until the page is placed, and a rerun that finds one reads that page by its id, drafts
// included: still named so, or renamed alone, the rerun is refused and names it; gone, unreadable or renamed with other code, it stops and says where the record is. Both
// ways in run here, through the REAL vendored SDK over the fake page tables: genpage-upload.js's main and the one-process dispatcher's
// page.upload. What a create that is not one of these still does — the throttled resend under the id the create minted, the navigation
// refusal first, a create that places nothing — is held too.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { replaceFile } = require('../helpers/replace-file.js');
const { makeTempDir, ownConfigDir } = require('../helpers/temp-dirs.js');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { readMarker, writeMarker } = require('../../../../../../plugins/model-apps/scripts/host/genpage-base.js');
const uploadMain = require('../../../../../../plugins/model-apps/scripts/genpage-upload.js').main;
const { runPageLine, nodeHands } = require('../../../../../../plugins/model-apps/scripts/host/page-operations-node.js');
const commandMain = require('../../../../../../plugins/model-apps/scripts/genpage.js').main;
const { FakeGenPageServer, INSTANCE, appTransport, ACCOUNT_TABLE, APP_ID, APP_EXISTING_PAGE_ID, APP_VIEW_ID } = require('../helpers/fake-genpage-server.js');

// The records live under the config folder: this file's own, never the real home's.
const CONFIG = ownConfigDir();
const RECORDS = path.join(CONFIG, 'model-apps', 'page-create');
const SOURCE = "import * as React from 'react';\nexport default function Page() { return <div>Stock</div>; }\n";
const EDITED = "import * as React from 'react';\nexport default function Page() { return <div>Stock, edited</div>; }\n";
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SERVICE_PROTECTION = { error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } };
const PAGE_WRITES = ['POST /$batch', 'POST /PublishXml', 'PATCH /sitemaps(#)', 'POST /PublishXml'];

// An app whose navigation holds one page, "Existing" (helpers/fake-genpage-server.js appTransport). `trace` is every request, as
// `METHOD /route` with each id `#` and the query dropped. `fault` (set by a test) is { at, kind } for the at-th write: 'lost' carries the
// write out and loses its answer; 'stop' carries it out and never answers, as a run killed right after it was sent (`stopped` resolves
// then); 'fail' does not carry it out and answers `status` (500 by default), or with `applied` carries it out and answers that all the same. `unavailable` is a pattern of the requests answered 503.
// `beforeWrite(n, line)` (set by a test) runs as the n-th write is about to be handled; `onRead(url, answer)` answers a read in place of
// the fake tables' `answer`. `told` is what the dispatcher's upload said on its onWarning, in order.
function environment() {
  const server = new FakeGenPageServer();
  server.serveTable(ACCOUNT_TABLE);
  server.seedPage(APP_EXISTING_PAGE_ID, { name: 'Existing' });
  const app = appTransport(server);
  const trace = [];
  const env = { server, app, trace, unavailable: null, fault: null, slept: [], told: [], beforeWrite: null, onRead: null, inSolution: [] };
  let writes = 0;
  let stop;
  env.stopped = new Promise((resolve) => { stop = resolve; });
  const http = {};
  for (const [verb, send] of Object.entries(app.http)) {
    http[verb] = (url, ...rest) => {
      const line = `${verb.replace(/Raw$/, '').toUpperCase()} ${new URL(url).pathname.replace(/^\/api\/data\/v[0-9.]+/, '').replace(GUID, '#')}`;
      trace.push(line);
      const solution = solutionAnswer(env, line, url, rest[0]);
      if (solution) return Promise.resolve(solution);
      if (env.unavailable && env.unavailable.test(line)) return Promise.resolve({ status: 503, headers: {}, body: { error: { message: 'unavailable' } } });
      if (line.startsWith('GET ')) return env.onRead ? Promise.resolve(send(url, ...rest)).then((answer) => env.onRead(url, answer)) : send(url, ...rest);
      writes += 1;
      if (env.beforeWrite) env.beforeWrite(writes, line);
      const fault = env.fault && env.fault.at === writes ? env.fault : null;
      if (!fault) return send(url, ...rest);
      if (fault.applied) return Promise.resolve(send(url, ...rest)).then(() => ({ status: fault.status, headers: {}, body: { error: { message: 'gateway timeout' } } }));
      if (fault.kind === 'fail') return Promise.resolve({ status: fault.status || 500, headers: {}, body: { error: { message: 'injected' } } });
      if (fault.kind === 'lost') return Promise.resolve(send(url, ...rest)).then(() => Promise.reject(new Error('Request failed: socket hang up')));
      return Promise.resolve(send(url, ...rest)).then(() => { stop(); return new Promise(() => {}); });
    };
  }
  env.http = http;
  env.makeBackend = () => makeGenpageSdk(INSTANCE, { httpClient: http, sleep: async (ms) => { env.slept.push(ms); }, random: () => 0 });
  env.writes = () => trace.filter((line) => !line.startsWith('GET '));
  // The pages this create's runs made: every page but the app's own.
  env.made = () => [...server.state.projects.keys()].filter((id) => id !== APP_EXISTING_PAGE_ID);
  env.held = () => ({ xml: app.state.xml, publishedXml: app.state.publishedXml, appWrites: app.state.writes.length, publishes: app.state.publishAttempts, pages: server.state.projects.size, pageWrites: server.writes().length });
  return env;
}

// One unmanaged solution, and what is added to it (env.inSolution), as the requests of --solution find it.
function solutionAnswer(env, line, url, body) {
  const json = (value, status = 200) => ({ status, headers: {}, body: value });
  if (line === 'GET /solutions') return json({ value: [{ solutionid: '77777777-7777-4777-8777-777777777777', uniquename: 'ContosoCore', friendlyname: 'Core', version: '1.0.0.0', ismanaged: false }] });
  if (line === "GET /EntityDefinitions(LogicalName='solution')") return json({ LogicalName: 'solution', EntitySetName: 'solutions' });
  if (line === "GET /EntityDefinitions(LogicalName='uxagentproject')" && url.includes('ObjectTypeCode')) return json({ LogicalName: 'uxagentproject', ObjectTypeCode: 10372, EntitySetName: 'uxagentprojects' });
  if (line !== 'POST /AddSolutionComponent') return null;
  env.inSolution.push([body.SolutionUniqueName, String(body.ComponentId).toLowerCase()]);
  return json({ id: '88888888-8888-4888-8888-888888888888' });
}

function codeFile(text = SOURCE) {
  const file = path.join(makeTempDir('gp-rerun-'), 'page.tsx');
  fs.writeFileSync(file, text);
  return file;
}

// The two ways in. Each answers what the command line prints: { ok, ...payload }.
const INGRESSES = {
  'genpage-upload.js': async (env, file, { name = 'Overview', extra = [], appDir, envUrl = INSTANCE, placed = true }) => uploadMain(
    ['--env', envUrl, '--app-id', APP_ID, '--code-file', file, ...(name === null ? [] : ['--name', name]), '--prompt', 'p', '--agent-message', 'm', ...(placed ? ['--add-to-sitemap'] : []), '--app-dir', appDir, ...extra],
    { emit: (ok, payload) => ({ ok, ...payload }), makeGenpageSdk: env.makeBackend },
  ),
  'page.upload': async (env, file, { name = 'Overview', input = {}, appDir, envUrl = INSTANCE, placed = true }) => {
    const hands = { ...nodeHands(), makeGenpageSdk: env.makeBackend, nodeTransport: () => ({}), stderr: () => {} };
    const envelope = await runPageLine({ op: 'page.upload', input: { env: envUrl, appId: APP_ID, codeFile: file, ...(name === null ? {} : { name }), prompt: 'p', agentMessage: 'm', ...(placed ? { addToSitemap: true } : {}), appDir, ...input }, env: envUrl }, { onWarning: (w) => env.told.push(w) }, hands);
    return envelope.ok ? { ok: true, ...envelope.result } : { ok: false, ...((envelope.error && envelope.error.details && envelope.error.details.outcome) || { code: envelope.error && envelope.error.code }) };
  },
};
const OPTION = { 'genpage-upload.js': { extra: ['--draft'] }, 'page.upload': { input: { draft: true } } };
// Another table for the page, and another model: options the record keeps, never part of what names it.
const TABLES = { 'genpage-upload.js': { extra: ['--data-sources', 'account'] }, 'page.upload': { input: { dataSources: 'account' } } };
const MODEL = { 'genpage-upload.js': { extra: ['--model', 'other-model'] }, 'page.upload': { input: { model: 'other-model' } } };

// The first run, faulted, then the same command again over what it left. A stopped first run never settles: its lease is held by
// this process, so the rerun works in another folder, as a rerun after a kill finds the dead run's lease and takes it.
async function firstThenRerun(ingress, env, fault, { first = {}, rerun = {}, between } = {}) {
  const file = first.file || codeFile();
  env.fault = fault;
  const run = INGRESSES[ingress](env, file, { appDir: makeTempDir('gp-rerun-app-'), ...first });
  const firstOut = fault.kind === 'stop' ? await Promise.race([run, env.stopped.then(() => null)]) : await run;
  env.fault = null;
  if (between) await between(file);
  const made = env.made();
  const marker = readMarker(file);
  const before = env.held();
  env.trace.length = 0;
  const appDir = makeTempDir('gp rerun-app-');
  const second = await INGRESSES[ingress](env, rerun.file || file, { appDir, ...rerun });
  return { firstOut, second, made, marker, file, before, appDir };
}

const records = () => (fs.existsSync(RECORDS) ? fs.readdirSync(RECORDS) : []);
const clearRecords = () => fs.rmSync(RECORDS, { recursive: true, force: true });

function assertRefusedNaming(result, pageId, what) {
  const { second, made, marker, file, before } = result;
  assert.strictEqual(made.length, 1, `${what}: the first run made one page`);
  assert.strictEqual(second.ok, false, `${what}: ${JSON.stringify(second)}`);
  assert.strictEqual(second.code, 'page-create-pending', `${what}: ${JSON.stringify(second)}`);
  assert.strictEqual(second.outcome, 'nothing', what);
  assert.strictEqual(second.existingPageId, pageId, `${what}: the page the first run made is named`);
  assert.ok(!('pageId' in second), `${what}: no page id of its own — the rerun wrote no page`);
  assert.ok(second.error.includes(pageId), `${what}: the message names the page: ${second.error}`);
  assert.deepStrictEqual(result.trace.filter((line) => !line.startsWith('GET ')), [], `${what}: no second $batch, placement, publish or solution add`);
  assert.deepStrictEqual(result.env.held(), before, `${what}: the environment is as the first run left it`);
  assert.deepStrictEqual(result.env.made(), made, `${what}: still one page of this create`);
  // What lets the way the message gives finish the page: a marker that says so, made when the first run was stopped too early to make one.
  const { recordedAt, ...said } = readMarker(file) || {};
  if (/ --draft\. /.test(second.error)) assert.deepStrictEqual(readMarker(file), marker, `${what}: a draft needs no marker`);
  else assert.deepStrictEqual([said.pageId, said.appId, said.unfinished], [pageId, APP_ID, 'place'], `${what}: ${JSON.stringify(said)}`);
}

// The options of a run as each way in takes them, from { flag: value }.
const asked = (options) => ({ extra: Object.entries(options).flatMap(([flag, value]) => (value === true ? [`--${flag}`] : [`--${flag}`, value])), input: Object.fromEntries(Object.entries(options).map(([flag, value]) => [flag.replace(/-(.)/g, (_, c) => c.toUpperCase()), value])) });
const THEIR_NAME = 'Their name';
const rename = (env, id, name = THEIR_NAME) => { env.server.state.projects.get(id).name = name; };
const isLive = (env, id) => env.server.publishedPages.has(id);
const placedIn = (xml, id) => xml.toLowerCase().includes(id);
// The commands a message prints, each as the arguments a shell hands on: words apart, and what is in single quotes one word as it is.
//   node scripts/genpage.js add-to-app --env https://contoso.crm.dynamics.com --app-id <id> --app-dir 'C:\my app' --page-id <id> --draft
const commandsIn = (message) => [...message.matchAll(/node (scripts\/[a-z-]+\.js)((?: (?:'[^']*'|(?!and\b|to\b|places\b)[\w./:-]*[\w/]))+)/g)]
  .map(([, script, rest]) => ({ script, argv: [...rest.matchAll(/'([^']*)'|(\S+)/g)].map(([, quoted, bare]) => (quoted === undefined ? bare : quoted)) }));
/** Runs one printed command against `env`. */
async function runPrinted(env, { script, argv }) {
  if (script === 'scripts/genpage.js') return commandMain(argv, { emit: (ok, payload) => ({ ok, ...payload }), makeGenpageSdk: env.makeBackend, stderr: () => {} });
  assert.strictEqual(script, 'scripts/add-page-to-solution.js', script);
  const [envUrl, solution, flag, ids] = argv;
  assert.deepStrictEqual([envUrl, flag], [INSTANCE, '--page-ids']);
  await env.makeBackend().addToSolution(ids, await env.makeBackend().solutionTarget(solution));
  return { ok: true };
}
/** What the refusal says to run, run as printed: the same command with --page-id added, or for a draft each command in turn. */
async function follow(ingress, env, file, options, message, appDir = makeTempDir('gp rerun-app-')) {
  const same = / run the same command again with --page-id (\S+) added and nothing else changed: /.exec(message);
  if (same) return INGRESSES[ingress](env, file, { appDir, ...asked({ ...options, 'page-id': same[1] }) });
  const printed = commandsIn(message);
  assert.ok(printed.length, message);
  let done;
  for (const command of printed) {
    done = await runPrinted(env, command);
    assert.strictEqual(done.ok, true, JSON.stringify(done));
  }
  return done;
}
/** Another maker's change of the page's settings (its config.json row), or of its name, saved as a draft. */
function otherMaker(env, page, change) {
  const [key, value] = Object.entries(change)[0];
  if (key === 'name') {
    Object.assign(env.server.state.projects.get(page), { name: value, etag: env.server.nextEtag(), version: env.server.nextVersion(), draft: true });
  } else {
    env.server.otherWorkspaceDraft(page, 'config.json', JSON.stringify({ ...JSON.parse(env.server.rowText(page, 'config.json')), [key]: value }));
  }
}
const configOf = (env, page) => JSON.parse(env.server.rowText(page, 'config.json'));

for (const ingress of Object.keys(INGRESSES)) {
  // Off (add-to-app advised for every page): the navigation goes live with a page that is not, and the page never joins the solution.
  for (const [what, fault, live] of [
    ['the page\u2019s publish was answered 503', { at: 2, kind: 'fail', status: 503 }, false],
    ['the page\u2019s change set lost its answer', { at: 1, kind: 'lost' }, false],
    ['it was stopped after the page went live', { at: 2, kind: 'stop' }, true],
  ]) {
    for (const options of [{}, { solution: 'ContosoCore' }, { draft: true }, { draft: true, solution: 'ContosoCore' }]) {
      const draft = options.draft === true;
      if (draft && fault.at === 2) continue; // a draft's second write is no publish
      test(`${ingress} ${JSON.stringify(options)}: after a create where ${what}, the way the refusal prints finishes all of it, and the run after is an ordinary one`, async () => {
        clearRecords();
        const env = environment();
        const { second, made: [page], file, appDir } = await firstThenRerun(ingress, env, fault, { first: asked(options), rerun: asked(options) });
        assert.strictEqual(second.code, 'page-create-pending', JSON.stringify(second));
        assert.deepStrictEqual([isLive(env, page), placedIn(env.app.state.xml, page), env.inSolution], [live, false, []]);
        env.trace.length = 0;
        const done = await follow(ingress, env, file, options, second.error);
        assert.strictEqual(done.ok, true, JSON.stringify(done));
        // Off (--app-dir left out of the printed command): it takes the lease of the folder it is run from.
        if (draft) assert.strictEqual(commandsIn(second.error)[0].argv[commandsIn(second.error)[0].argv.indexOf('--app-dir') + 1], appDir);
        // Off (publishedAlready): the page that is live is published a second time.
        assert.deepStrictEqual(env.writes().filter((line) => line.startsWith('POST /PublishXml')).length, draft ? 0 : live ? 1 : 2, 'the page is published when it is not live, and the app');
        assert.deepStrictEqual(env.made(), [page], 'one page');
        assert.deepStrictEqual([isLive(env, page), placedIn(env.app.state.xml, page), placedIn(env.app.state.publishedXml, page)], [!draft, true, !draft]);
        assert.strictEqual(env.app.state.publishAttempts, draft ? 0 : 1, 'a draft publishes nothing');
        assert.deepStrictEqual(env.inSolution, options.solution ? [['ContosoCore', page]] : []);
        assert.deepStrictEqual(records(), [], 'the record is gone');
        if (!draft) assert.strictEqual(readMarker(file).unfinished, undefined, 'and the marker says the page is finished');
        const third = await INGRESSES[ingress](env, file, { appDir: makeTempDir('gp-rerun-app-'), ...asked(options) });
        assert.deepStrictEqual([third.code, third.existingPageId], ['page-name-taken', page], 'refused for its title, as any page that is placed');
      });
    }
  }

  // Off (the hash of the file as it is now recorded as the base): the page, which nobody changed, is taken for changed and the way back is refused.
  test(`${ingress}: the way back finishes the page with the code file edited since the first run`, async () => {
    clearRecords();
    const env = environment();
    const { second, made: [page], file } = await firstThenRerun(ingress, env, { at: 1, kind: 'lost' }, { between: (code) => fs.writeFileSync(code, EDITED) });
    const done = await follow(ingress, env, file, {}, second.error);
    assert.strictEqual(done.ok, true, JSON.stringify(done));
    assert.deepStrictEqual([env.made(), isLive(env, page), placedIn(env.app.state.publishedXml, page), records()], [[page], true, true, []]);
    assert.strictEqual((await env.makeBackend().read(page)).source, EDITED);
  });

  // Off (the hash of the changed page recorded as the base): the other change is written over.
  test(`${ingress}: the way back does not write over a change someone else made to the page since`, async () => {
    for (const between of [() => {}, (file) => fs.writeFileSync(file, EDITED)]) {
      clearRecords();
      const env = environment();
      const { second, made: [page], file } = await firstThenRerun(ingress, env, { at: 1, kind: 'lost' }, { between: (code) => {
        between(code);
        for (const row of env.server.state.files.values()) if (row.projectId === env.made()[0] && /\.tsx$/.test(row.filename)) row.content = Buffer.from(`${SOURCE}// someone else's\n`);
      } });
      assert.strictEqual(second.code, 'page-create-pending', JSON.stringify(second));
      env.trace.length = 0;
      const stopped = await follow(ingress, env, file, {}, second.error);
      assert.strictEqual(stopped.code, 'deployed-changed', JSON.stringify(stopped));
      assert.deepStrictEqual([env.writes(), placedIn(env.app.state.xml, page), records().length], [[], false, 1]);
    }
  });

  // Every field a create sends. The first run sends them all; another maker then changes one, before the printed command or between that run's two reads of the
  // page. Off (changedSinceSent): the update puts the first run's value back.
  const bindings = { connectors: [{ connectionReference: 'contoso_ref', apiName: 'shared_office365' }], actions: [{ name: 'contoso_Approve' }] };
  const everyField = () => {
    const dir = makeTempDir('gp-rerun-bindings-');
    const write = (name) => { const file = path.join(dir, `${name}.json`); fs.writeFileSync(file, JSON.stringify(bindings[name])); return file; };
    return { 'data-sources': 'account', model: 'gpt-x', connectors: write('connectors'), actions: write('actions'), solution: 'ContosoCore' };
  };
  for (const [change, said] of [
    [{ dataSources: ['account', 'contact'] }, 'data sources'],
    [{ model: 'another-model' }, 'model'],
    [{ connectorBindings: [] }, 'connector bindings'],
    [{ actionBindings: [{ name: 'contoso_Reject' }] }, 'Custom API bindings'],
    [{ name: 'Overview (reviewed)' }, 'name'],
  ]) {
    test(`${ingress}: another maker's change of ${JSON.stringify(change)} since the first run stops the printed command with nothing written, and both ways it gives finish the page`, async () => {
      for (const [when, way] of [['before', 'keep'], ['between the reads', 'replace']]) {
        clearRecords();
        const env = environment();
        const options = everyField();
        const { second, made: [page], file } = await firstThenRerun(ingress, env, { at: 2, kind: 'fail', status: 503 }, { first: asked(options), rerun: asked(options) });
        if (when === 'before') otherMaker(env, page, change);
        else {
          let reads = 0;
          env.onRead = (url, answer) => {
            // The page's own row is read once by the upload's check and once more by the update.
            if (new URL(url).pathname.toLowerCase().endsWith(`/uxagentprojects(${page})`) && ++reads === 2) { otherMaker(env, page, change); return env.server.http().get(url, { headers: { 'MSCRM.IncludeUnpublished': 'true' } }); }
            return answer;
          };
        }
        env.trace.length = 0;
        const stopped = await follow(ingress, env, file, options, second.error);
        env.onRead = null;
        assert.deepStrictEqual([stopped.code, stopped.outcome], ['deployed-changed', 'nothing'], `${when}: ${JSON.stringify(stopped)}`);
        assert.match(stopped.error, new RegExp(`it does not hold the (?:${said}) that run sent\\. Nothing was changed\\.`), when);
        assert.deepStrictEqual([env.writes(), placedIn(env.app.state.xml, page), records().length], [[], false, 1], when);
        const [key, value] = Object.entries(change)[0];
        const held = () => (key === 'name' ? env.server.state.projects.get(page).name : configOf(env, page)[key]);
        if (way === 'keep') {
          assert.match(stopped.error, new RegExp(`To keep that change, review it and publish page ${page} in Maker, then run node scripts/genpage\\.js add-to-app `));
          env.server.otherWorkspacePublishes(page);
          for (const command of commandsIn(stopped.error)) assert.strictEqual((await runPrinted(env, command)).ok, true);
          assert.deepStrictEqual(held(), value, 'their change is kept');
        } else {
          assert.match(stopped.error, / run this same command again with --overwrite-deployed added /);
          const done = await follow(ingress, env, file, { ...options, 'overwrite-deployed': true }, second.error);
          assert.strictEqual(done.ok, true, JSON.stringify(done));
          assert.notDeepStrictEqual(held(), value, 'this command\u2019s value is back, as asked');
        }
        assert.deepStrictEqual([env.made(), isLive(env, page), placedIn(env.app.state.publishedXml, page), env.inSolution, records()], [[page], true, true, [['ContosoCore', page]], []], way);
      }
    });
  }

  // Off (the marks compared only when there is nothing to write): the older model, or the tables, go back over theirs and live.
  test(`${ingress}: an update whose publish failed, run again after another maker changed only the model or only the tables, sends nothing`, async () => {
    for (const [change, said] of [[{ model: 'their-model' }, 'model'], [{ dataSources: [] }, 'data sources']]) {
      clearRecords();
      const env = environment();
      const file = codeFile();
      const options = { 'data-sources': 'account', model: 'our-model' };
      const appDir = makeTempDir('gp-rerun-app-');
      assert.strictEqual((await INGRESSES[ingress](env, file, { appDir, ...asked(options) })).ok, true);
      const [page] = env.made();
      fs.writeFileSync(file, EDITED);
      const update = () => INGRESSES[ingress](env, file, { appDir, placed: false, ...asked({ ...options, 'page-id': page }) });
      env.fault = { at: env.writes().length + 2, kind: 'fail', status: 503 };
      assert.strictEqual((await update()).ok, false);
      env.fault = null;
      otherMaker(env, page, change);
      env.trace.length = 0;
      const stopped = await update();
      assert.deepStrictEqual([stopped.code, stopped.outcome, env.writes()], ['deployed-changed', 'nothing', []], JSON.stringify(stopped));
      assert.ok(stopped.error.includes(`it does not hold the ${said} that run sent`), stopped.error);
      assert.deepStrictEqual(configOf(env, page)[Object.keys(change)[0]], Object.values(change)[0]);
    }
  });

  // Off (the marks compared as the options were typed, not as the page holds them): the finishing run takes its own page for a changed one.
  test(`${ingress}: a create of every option is finished by the printed command, and one a marker of an earlier release records is held to this command's own values`, async () => {
    for (const legacy of [false, true]) {
      for (const changed of legacy ? [false, true] : [false]) {
        clearRecords();
        const env = environment();
        const options = { ...everyField(), 'data-sources': ' Account ' };
        env.fault = { at: 2, kind: 'fail', status: 503 };
        const file = codeFile();
        const first = await INGRESSES[ingress](env, file, { appDir: makeTempDir('gp-rerun-app-'), ...asked(options) });
        env.fault = null;
        assert.strictEqual(first.ok, false);
        const [page] = env.made();
        if (legacy) { const { sent, ...before } = readMarker(file); writeMarker(file, before); assert.ok(sent); assert.strictEqual(readMarker(file).sent, undefined); }
        if (changed) otherMaker(env, page, { model: 'another-model' });
        env.trace.length = 0;
        const done = await follow(ingress, env, file, options, first.error);
        if (changed) assert.deepStrictEqual([done.code, env.writes()], ['deployed-changed', []], JSON.stringify(done));
        else assert.deepStrictEqual([done.ok, isLive(env, page), records()], [true, true, []], JSON.stringify(done));
      }
    }
  });

  // Off (publishedAlready answering yes for any published copy): what runs stays another page's text.
  test(`${ingress}: a finishing run publishes the page when its published copy is not what the page holds`, async () => {
    clearRecords();
    const env = environment();
    const { second, made: [page], file } = await firstThenRerun(ingress, env, { at: 2, kind: 'stop' });
    const source = env.server.rowText(page, 'src/pages/page.tsx');
    env.server.otherWorkspaceDraft(page, 'src/pages/page.tsx', `${SOURCE}// published meanwhile\n`);
    env.server.otherWorkspacePublishes(page);
    env.server.otherWorkspaceDraft(page, 'src/pages/page.tsx', source);
    env.trace.length = 0;
    assert.strictEqual((await follow(ingress, env, file, {}, second.error)).ok, true);
    assert.deepStrictEqual(env.writes(), ['POST /PublishXml', 'PATCH /sitemaps(#)', 'POST /PublishXml']);
    assert.strictEqual(env.server.publishedPages.get(page).files.find((row) => row.filename === 'src/pages/page.tsx').content.toString(), source);
  });

  // The app's publish answered 504, for views alone (an upload that places nothing) and for a placement. Off (placementPublishFailure without maybeApplied):
  // the views end as a warning and exit 0. Off (appShowsAll): the placement's next run publishes the app again although it is live.
  for (const placed of [false, true]) {
    for (const applied of [true, false]) {
      test(`${ingress}: an app publish answered 504 (${placed ? 'a placement' : 'views alone'}, ${applied ? 'applied' : 'not applied'}) is owed, and the printed command publishes the app only when it has to`, async () => {
        clearRecords();
        const env = environment();
        const file = codeFile();
        const options = { 'data-sources': 'account', solution: 'ContosoCore' };
        let publishes = 0;
        env.beforeWrite = (n, line) => { if (line === 'POST /PublishXml' && ++publishes === 2) env.fault = { at: n, kind: 'fail', status: 504, applied }; };
        const out = await INGRESSES[ingress](env, file, { appDir: makeTempDir('gp-rerun-app-'), placed, ...asked(options) });
        env.beforeWrite = null;
        env.fault = null;
        const [page] = env.made();
        assert.deepStrictEqual([out.ok, out.code, out.pageId], [false, 'publish-owed', page], JSON.stringify(out));
        assert.match(out.error, /, but the app's publish is owed: .+ may still take effect\. It was not sent again; /);
        assert.match(out.error, new RegExp(` The page is not in solution ContosoCore yet: .+ run node scripts/add-page-to-solution\\.js ${INSTANCE} ContosoCore --page-ids ${page}\\.$`));
        env.trace.length = 0;
        if (placed) {
          const done = await follow(ingress, env, file, options, out.error);
          assert.strictEqual(done.ok, true, JSON.stringify(done));
        } else {
          const printed = commandsIn(out.error);
          assert.deepStrictEqual(printed.map(({ argv }) => argv.includes('--views-only')), [true, false]);
          for (const command of printed) assert.strictEqual((await runPrinted(env, command)).ok, true);
        }
        assert.strictEqual(env.writes().filter((line) => line.startsWith('POST /PublishXml')).length, applied ? 0 : 1);
        assert.deepStrictEqual([env.app.state.publishedViews, env.app.state.views.has(APP_VIEW_ID), placedIn(env.app.state.publishedXml, page), env.inSolution], [null, true, placed, [['ContosoCore', page]]]);
        assert.deepStrictEqual(records(), []);
      });
    }
  }

  // Off (the marker of the other page replaced): that page's next update has no base to compare with.
  test(`${ingress}: a code file whose base marker is for another page keeps it, and a copy of the file finishes the page`, async () => {
    clearRecords();
    const env = environment();
    const other = { pageId: APP_EXISTING_PAGE_ID, appId: APP_ID, deployedSha256: 'a'.repeat(64), localSha256: 'a'.repeat(64), source: 'download' };
    const { second, made: [page], file } = await firstThenRerun(ingress, env, { at: 1, kind: 'lost' }, { between: (code) => writeMarker(code, other) });
    assert.match(second.error, new RegExp(` copy \\S+ to a file of its own first \\(the base marker beside it, .+ is for page ${APP_EXISTING_PAGE_ID} in app ${APP_ID}\\) and run the same command with that file`));
    assert.strictEqual(readMarker(file).pageId, APP_EXISTING_PAGE_ID);
    const copy = codeFile();
    const again = await INGRESSES[ingress](env, copy, { appDir: makeTempDir('gp-rerun-app-') });
    assert.strictEqual((await follow(ingress, env, copy, {}, again.error)).ok, true);
    assert.deepStrictEqual([env.made(), isLive(env, page), placedIn(env.app.state.publishedXml, page), records()], [[page], true, true, []]);
  });
}

for (const ingress of Object.keys(INGRESSES)) {
  // The page's change set sent and its answer lost; the run stopped right after it was sent; and right after its publish.
  for (const fault of [{ at: 1, kind: 'lost' }, { at: 1, kind: 'stop' }, { at: 2, kind: 'stop' }]) {
    test(`${ingress}: a placed create rerun after its page was sent (${fault.kind} at write ${fault.at}) is refused and names that page — no second page`, async () => {
      clearRecords();
      const env = environment();
      const result = await firstThenRerun(ingress, env, fault);
      assertRefusedNaming({ ...result, trace: env.trace, env }, result.made[0], `${ingress} ${fault.kind}@${fault.at}`);
      assert.strictEqual(records().length, 1, 'the record of the unfinished create is kept');
    });
  }

  test(`${ingress}: edited source, a changed option, a draft and the name in another case are refused alike after a lost answer`, async () => {
    const variants = [
      ['edited source', { between: (file) => fs.writeFileSync(file, EDITED) }],
      ['changed option', { rerun: OPTION[ingress] }],
      ['the name spaced and in capitals', { rerun: { name: '  OVERVIEW ' } }],
      ['a draft first run', { first: OPTION[ingress] }],
      ['other tables', { rerun: TABLES[ingress] }],
      ['another model', { rerun: MODEL[ingress] }],
      ['no name first, the default name spelled out after', { first: { name: null }, rerun: { name: 'GENERATIVE page ' } }],
      ['the environment typed in capitals with a slash', { rerun: { envUrl: `${INSTANCE.toUpperCase()}/` } }],
    ];
    for (const [what, how] of variants) {
      clearRecords();
      const env = environment();
      const result = await firstThenRerun(ingress, env, { at: 1, kind: 'lost' }, how);
      assertRefusedNaming({ ...result, trace: env.trace, env }, result.made[0], `${ingress} ${what}`);
    }
  });

  test(`${ingress}: a rerun that cannot confirm the recorded page — gone, renamed with other code, or unreadable — stops, names the record, and sends nothing`, async () => {
    const variants = [
      ['gone', (env) => { env.server.state.projects.delete(env.made()[0]); }],
      ['renamed with other code', (env) => { rename(env, env.made()[0]); env.server.otherWorkspaceDraft(env.made()[0], 'src/pages/page.tsx', EDITED); }],
      ['unreadable', (env) => { env.unavailable = /^GET \/uxagentprojects/; }],
    ];
    for (const [what, change] of variants) {
      clearRecords();
      const env = environment();
      const result = await firstThenRerun(ingress, env, { at: 1, kind: 'lost' }, { between: () => change(env) });
      const { second } = result;
      const [record] = records();
      assert.strictEqual(second.ok, false, `${what}: ${JSON.stringify(second)}`);
      assert.strictEqual(second.code, 'page-create-unresolved', `${what}: ${JSON.stringify(second)}`);
      assert.strictEqual(second.outcome, 'nothing', what);
      assert.ok(record, `${what}: the record is kept`);
      assert.strictEqual(second.record, path.join(RECORDS, record), `${what}: the record is named by its path`);
      assert.ok(second.error.includes(path.join(RECORDS, record)), `${what}: ${second.error}`);
      assert.match(second.error, /Check the environment before clearing this record\. To create a different page, give it another name/, what);
      assert.deepStrictEqual(env.writes(), [], `${what}: nothing was sent`);
    }
  });

  // Off (the name alone decides whose page it is): the rerun stops and names the record only; once that is cleared, the same command makes a second page.
  for (const [left, fault, marked] of [['lost its answer, and no base marker,', { at: 1, kind: 'lost' }, false], ['did not publish it, and a base marker,', { at: 2, kind: 'fail' }, true]]) {
    test(`${ingress}: a page someone renamed after a create that ${left} is named by the rerun, and keeping the name and putting it back both finish it`, async () => {
      for (const way of ['keep', 'replace']) {
        clearRecords();
        const env = environment();
        const result = await firstThenRerun(ingress, env, fault, { between: () => rename(env, env.made()[0]) });
        const { second, file, appDir, made: [page] } = result;
        assert.strictEqual(Boolean(result.marker), marked);
        assertRefusedNaming({ ...result, trace: env.trace, env }, page, `${left} ${way}`);
        assert.ok(second.error.includes(`already made page ${page} ("${THEIR_NAME}", renamed since; it was sent as "Overview")`), second.error);
        assert.match(second.error, /it stops over the name first, and says how to keep the one the page has now and how to put "Overview" back\. /);
        assert.strictEqual(env.trace.filter((line) => line === 'GET /uxagentprojects(#)').length, 1, 'the page is read once, as before');
        env.trace.length = 0;
        const stop = await follow(ingress, env, file, {}, second.error, appDir);
        assert.deepStrictEqual([stop.ok, stop.code, env.writes()], [false, 'deployed-changed', []], JSON.stringify(stop));
        assert.match(stop.error, /it does not hold the name that run sent/);
        if (way === 'keep') {
          assert.ok(stop.error.includes(`To keep that change, review it and publish page ${page} in Maker, then run node scripts/genpage.js add-to-app `), stop.error);
          assert.match(stop.error, / Maker publishes a page only from an app that has it: open app [0-9a-f-]{36} in the app designer, add the page there if it is not in it /);
          env.server.otherWorkspacePublishes(page);
          const [place, ...more] = commandsIn(stop.error);
          assert.deepStrictEqual(more, []);
          assert.strictEqual((await runPrinted(env, place)).ok, true);
        } else {
          assert.match(stop.error, / run this same command again with --overwrite-deployed added \(/);
          const done = await INGRESSES[ingress](env, file, { appDir, ...asked({ 'page-id': page, 'overwrite-deployed': true }) });
          assert.strictEqual(done.ok, true, JSON.stringify(done));
        }
        assert.deepStrictEqual(env.made(), [page], 'one page');
        assert.strictEqual(env.server.state.projects.get(page).name, way === 'keep' ? THEIR_NAME : 'Overview');
        assert.ok(isLive(env, page) && placedIn(env.app.state.publishedXml, page), `${way}: the page is live, and in the app that runs`);
        assert.deepStrictEqual(records(), [], 'and its record is gone');
      }
    });
  }

  test(`${ingress}: a draft someone renamed is placed as a draft, under the name it has now`, async () => {
    clearRecords();
    const env = environment();
    const result = await firstThenRerun(ingress, env, { at: 1, kind: 'lost' }, { first: OPTION[ingress], rerun: OPTION[ingress], between: () => rename(env, env.made()[0]) });
    const { second, file, made: [page] } = result;
    assertRefusedNaming({ ...result, trace: env.trace, env }, page, 'draft');
    assert.strictEqual((await follow(ingress, env, file, { draft: true }, second.error)).ok, true);
    assert.deepStrictEqual([env.server.state.projects.get(page).name, placedIn(env.app.state.xml, page), placedIn(env.app.state.publishedXml, page), isLive(env, page), records()], [THEIR_NAME, true, false, false, []]);
  });

  test(`${ingress}: a rerun whose recorded page is read back as another page under the same title stops, names the record, and sends nothing`, async () => {
    clearRecords();
    const env = environment();
    const other = '5f0c3a1e-8b7d-4c2a-9e6f-1a2b3c4d5e6f';
    let pageId;
    let asked = 0;
    const result = await firstThenRerun(ingress, env, { at: 1, kind: 'lost' }, {
      between: () => {
        [pageId] = env.made();
        // The page's own row, read by the id the record holds, answered as another page's row: the same title, another id.
        env.onRead = (url, answer) => {
          if (!new URL(url).pathname.toLowerCase().endsWith(`/uxagentprojects(${pageId})`) || !answer || !answer.body) return answer;
          asked += 1;
          return { ...answer, body: { ...answer.body, uxagentprojectid: other } };
        };
      },
    });
    const [record] = records();
    const file = path.join(RECORDS, record);
    assert.strictEqual(asked, 1, 'the recorded id is the one read');
    assert.deepStrictEqual(result.second, {
      ok: false,
      error: `nothing was written: an earlier run of this create sent page ${pageId} and did not place it, and that page is no longer named "Overview". `
        + `The record of the earlier run is ${file}. Check the environment before clearing this record. To create a different page, give it another name.`,
      outcome: 'nothing',
      record: file,
      code: 'page-create-unresolved',
    });
    assert.deepStrictEqual(env.writes(), [], 'nothing was sent');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).pageId, pageId, 'the record is kept as it was');
    assert.deepStrictEqual(readMarker(result.file), result.marker, 'the base marker is not replaced');
    assert.deepStrictEqual(env.made(), [pageId], 'still one page of this create');
  });

  test(`${ingress}: a record this run made that was replaced is kept and said once - in the placed page's warnings, or beside a failure that stands`, async (t) => {
    // The record put back as another file holding the same bytes, as the n-th write is about to be sent.
    const swapAt = (env, n) => {
      env.beforeWrite = (at) => {
        if (at !== n) return;
        const file = path.join(RECORDS, records()[0]);
        const bytes = fs.readFileSync(file);
        replaceFile(file, bytes);
        env.kept = { file, bytes };
      };
    };
    const said = (file) => `removal of this run's record could not be confirmed (EREPLACED). The expected record path is ${file}. Check the environment before clearing this record. To create a different page, give it another name.`;
    for (const [what, swap, fault] of [
      ['placed', 3, null],
      ['saved, not published', 3, { at: 4, kind: 'fail' }],
      ['a create that wrote nothing', 1, { at: 1, kind: 'fail', status: 400 }],
    ]) {
      clearRecords();
      const control = environment();
      control.fault = fault;
      const expected = await INGRESSES[ingress](control, codeFile(), { appDir: makeTempDir('gp-rerun-app-') });
      clearRecords();
      const env = environment();
      env.fault = fault;
      swapAt(env, swap);
      const stderr = [];
      t.mock.method(process.stderr, 'write', (chunk) => { stderr.push(String(chunk)); return true; });
      let out;
      try {
        out = await INGRESSES[ingress](env, codeFile(), { appDir: makeTempDir('gp-rerun-app-') });
      } finally {
        t.mock.restoreAll();
      }
      const message = said(env.kept.file);
      const toldOn = ingress === 'page.upload' ? env.told : stderr.filter((line) => line.startsWith('WARNING: ')).map((line) => line.slice('WARNING: '.length, -1));
      assert.deepStrictEqual([out.ok, out.code, out.outcome], [expected.ok, expected.code, expected.outcome], `${what}: the run ends as it ends with its record removed`);
      if (fault) {
        assert.deepStrictEqual(toldOn.filter((w) => w === message), [message], `${what}: said once beside the failure`);
      } else {
        assert.deepStrictEqual((out.warnings || []).filter((w) => w === message), [message], `${what}: said once, in the placed page's warnings`);
        assert.deepStrictEqual(toldOn.filter((w) => w === message), [], `${what}: and nowhere else`);
      }
      if (ingress === 'page.upload') assert.deepStrictEqual(stderr.filter((line) => line.includes(message)), [], `${what}: one channel only`);
      assert.deepStrictEqual(fs.readFileSync(env.kept.file), env.kept.bytes, `${what}: the file is kept, byte for byte`);
    }
  });

  test(`${ingress}: a fresh placed create throttled on its change set waits and resends under the id it minted, and leaves no record`, async () => {
    clearRecords();
    const env = environment();
    env.server.failBatch = (n) => (n === 1 ? { status: 429, headers: { 'retry-after': '9' }, body: SERVICE_PROTECTION } : undefined);
    const out = await INGRESSES[ingress](env, codeFile(), { appDir: makeTempDir('gp-rerun-app-') });
    assert.strictEqual(out.ok, true, JSON.stringify(out));
    assert.deepStrictEqual(env.slept, [9000], 'the Retry-After the platform gave');
    assert.deepStrictEqual(env.writes(), ['POST /$batch', ...PAGE_WRITES], 'the change set twice, then what a placed create always sends');
    assert.deepStrictEqual(env.made(), [out.pageId], 'one page, under the id the create minted');
    assert.deepStrictEqual(records(), [], 'a placed create leaves no record');
  });

  test(`${ingress}: the navigation refusal comes first: a rerun after the placement was written is refused for the title, as before`, async () => {
    for (const [what, first, rerun] of [
      ['the same name', {}, {}],
      ['the name spaced and in capitals', {}, { name: '  OVERVIEW ' }],
      ['the default name both times', { name: null }, { name: null }],
    ]) {
      clearRecords();
      const env = environment();
      const result = await firstThenRerun(ingress, env, { at: 3, kind: 'lost' }, { first, rerun });
      assert.strictEqual(result.second.code, 'page-name-taken', `${what}: ${JSON.stringify(result.second)}`);
      assert.strictEqual(result.second.existingPageId, result.made[0], what);
      assert.deepStrictEqual(env.writes(), [], what);
      // The placement's answer was lost, so whether the page reached the navigation was not known to the first run: its record stays.
      assert.strictEqual(records().length, 1, `${what}: a placement whose answer was lost keeps the record`);
    }
  });

  test(`${ingress}: a placement saved and then not published still retires the record; a create that wrote nothing retires it too`, async () => {
    clearRecords();
    const env = environment();
    env.fault = { at: 4, kind: 'fail' };
    const placed = await INGRESSES[ingress](env, codeFile(), { appDir: makeTempDir('gp-rerun-app-') });
    assert.strictEqual(placed.ok, false, JSON.stringify(placed));
    assert.ok(env.app.state.xml.includes(env.made()[0]), 'the page is in the saved navigation');
    assert.deepStrictEqual(records(), [], 'its record is gone: the navigation now refuses a rerun for the title');

    const refused = environment();
    refused.fault = { at: 1, kind: 'fail', status: 400 };
    const nothing = await INGRESSES[ingress](refused, codeFile(), { appDir: makeTempDir('gp-rerun-app-') });
    assert.strictEqual(nothing.ok, false, JSON.stringify(nothing));
    assert.deepStrictEqual(refused.made(), [], 'the change set was refused: no page');
    assert.deepStrictEqual(records(), [], 'a create that proved it wrote nothing leaves no record');
  });

  test(`${ingress}: a record of one create never stops another title, another app's create or another environment's`, async () => {
    for (const [what, rerun] of [
      ['another title', { name: 'Overview two' }],
      ['another environment', { envUrl: 'https://fabrikam.crm.dynamics.com' }],
    ]) {
      clearRecords();
      const env = environment();
      const result = await firstThenRerun(ingress, env, { at: 1, kind: 'lost' }, { rerun });
      assert.strictEqual(result.second.ok, true, `${what}: ${JSON.stringify(result.second)}`);
      assert.strictEqual(env.made().length, 2, `${what}: a page of its own`);
      assert.strictEqual(records().length, 1, `${what}: the first create's record is kept, the second's retired once placed`);
    }
  });
}

test('a placed create under --turn-id that lost its answer keeps no record: its turn is how it is retried', async () => {
  clearRecords();
  const env = environment();
  const appDir = makeTempDir('gp-rerun-app-');
  env.fault = { at: 1, kind: 'lost' };
  // A turn's upload keeps its turn record in the app folder's turn store, which the backend is handed with the rest of its deps.
  const out = await uploadMain(
    ['--env', INSTANCE, '--app-id', APP_ID, '--code-file', codeFile(), '--name', 'Overview', '--prompt', 'p', '--agent-message', 'm', '--add-to-sitemap', '--turn-id', '3f2504e0-4f89-41d3-9a0c-0305e82c3301', '--app-dir', appDir],
    { appDir, emit: (ok, payload) => ({ ok, ...payload }), reportCompletion: async () => {}, makeGenpageSdk: (e, deps) => makeGenpageSdk(INSTANCE, { ...deps, httpClient: env.http }) },
  );
  assert.strictEqual(out.ok, false, JSON.stringify(out));
  assert.strictEqual(env.writes()[0], 'POST /$batch', `the page was sent: ${JSON.stringify(out)}`);
  assert.deepStrictEqual(records(), [], 'no record of it');
  assert.strictEqual(fs.existsSync(RECORDS), false, 'no record folder is made');
});

test('a create that places nothing is made whatever its name, again and again, and keeps no record', async () => {
  clearRecords();
  const env = environment();
  const appDir = makeTempDir('gp-rerun-app-');
  const unplaced = (file) => uploadMain(['--env', INSTANCE, '--app-id', APP_ID, '--code-file', file, '--name', 'Overview', '--prompt', 'p', '--agent-message', 'm'], { appDir, emit: (ok, payload) => ({ ok, ...payload }), makeGenpageSdk: env.makeBackend });
  const first = await unplaced(codeFile());
  const second = await unplaced(codeFile());
  assert.strictEqual(first.ok && second.ok, true, JSON.stringify([first, second]));
  assert.strictEqual(env.made().length, 2, 'two pages, as before');
  assert.deepStrictEqual(records(), [], 'no record of any of them');
});

// The backend port genpage-upload.js hands its run, seen through a fresh load of it over a watched host/page-upload-node.js: the arguments
// of each call made with the backend this run made, and the options that backend was made with.
async function scriptPortArguments(t, argv) {
  const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
  const uploadNode = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'page-upload-node.js'));
  const script = path.join(PLUGIN_ROOT, 'scripts', 'genpage-upload.js');
  const calls = [];
  const real = uploadNode.backendPort;
  t.mock.method(uploadNode, 'backendPort', (...args) => { calls.push(args); return real(...args); });
  const loaded = require.cache[script];
  delete require.cache[script];
  const env = environment();
  const made = [];
  try {
    const { main } = require(script);
    const appDir = makeTempDir('gp-rerun-app-');
    await main(argv(codeFile(), appDir), {
      appDir,
      emit: (ok, payload) => ({ ok, ...payload }),
      reportCompletion: async () => {},
      makeGenpageSdk: (e, deps) => { const backend = makeGenpageSdk(INSTANCE, { ...deps, httpClient: env.http }); made.push({ backend, deps }); return backend; },
    });
  } finally {
    require.cache[script] = loaded;
    t.mock.restoreAll();
  }
  return { ports: calls.filter((args) => made.some((m) => m.backend === args[0])), made };
}

test('genpage-upload.js hands the backend port of a create that places its page its flags, its record and its own warn; every other upload, the backend alone', async (t) => {
  clearRecords();
  const base = (file) => ['--env', INSTANCE, '--app-id', APP_ID, '--code-file', file, '--name', 'Overview', '--prompt', 'p', '--agent-message', 'm'];
  const placed = await scriptPortArguments(t, (file) => [...base(file), '--add-to-sitemap']);
  assert.strictEqual(placed.ports.length, 1);
  const [args] = placed.ports;
  assert.strictEqual(args.length, 4);
  assert.strictEqual(args[1]['add-to-sitemap'], true);
  assert.strictEqual(typeof args[2], 'function');
  assert.strictEqual(args[3], placed.made[0].deps.warn, 'the warn the backend was made with');
  for (const [what, argv] of [
    ['not placed', (file) => base(file)],
    ['an update of a page id', (file) => [...base(file), '--page-id', APP_EXISTING_PAGE_ID]],
    ['a turn id', (file, appDir) => [...base(file), '--add-to-sitemap', '--turn-id', '3f2504e0-4f89-41d3-9a0c-0305e82c3301', '--app-dir', appDir]],
  ]) {
    const { ports } = await scriptPortArguments(t, argv);
    assert.strictEqual(ports.length, 1, what);
    assert.strictEqual(ports[0].length, 1, what);
  }
});
