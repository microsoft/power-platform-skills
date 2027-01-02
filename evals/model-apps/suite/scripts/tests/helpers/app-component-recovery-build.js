'use strict';
// The world the build's stop on an unconfirmed app component pin, and its recovery, are proved in (app-component-recovery-build.test.js): the kitchen-sink app built once, cold, through the
// build's real entry on the engine route (helpers/engine-entry-route.js) over the lifecycle organisation, then changed in Maker the way
// a maker changes it (a view, a quick-create form, a command, a role, a relationship, a key and the page deleted), so the next build
// recreates the view and its component pin is the SDK's guarded change set (one `$batch` that adds the missing view to the app).
// Each later build is one invocation of a root - `main` (build-model-app.js main(), as a maker runs it) or `apply` (the exported
// runBuildCommand) - against that same organisation and app folder, and a build with `fault: true` has every pin change set lose its
// connection before any answer: the organisation never sees the send, so the view is still missing when the build reads the app's
// components again. What a build sent is recorded in order, so a test asserts what follows the pin, not a count that happens to match.
//
// With `fresh: true` every build runs in a Node process of its own, as a maker re-running the command would: the organisation stays in
// this process, and the child's sends reach it over the child's IPC channel (runChild, below). The child is given only what a maker's
// invocation has - the root, its arguments, whether the grants are authorized, and the app folder's paths - so nothing a previous build
// held in memory (its writer state, role ids, debts or approvals) can carry into the next one.
const fs = require('node:fs');
const path = require('node:path');
const { makeOrg } = require('./route-oracle-org.js');
const { engineEntryOver } = require('./engine-entry-route.js');
const { appFolder } = require('./build-command-harness.js');
const { kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS, seedForeignWork, PAGE_SOURCE } = require('./lifecycle-harness.js');
const { checkGrantTokens } = require('../../../../../../plugins/model-apps/engine/features/security/grant-approval.js');

const PUBLISH = ['--publish', '--non-interactive'];
const AUTHORIZE = KITCHEN_SINK_GRANT_KEYS.flatMap((key) => ['--authorize', key]);
const CHILD_FLAG = '--component-recovery-child';
// A child that has not ended this long after it was started is stopped, and the build counts as failed to settle.
const CHILD_LIMIT_MS = 600000;
const bare = (id) => String(id).replace(/[{}]/g, '').toLowerCase();
const text = (body) => (body == null ? '' : Buffer.isBuffer(body) ? body.toString('utf8') : typeof body === 'string' ? body : JSON.stringify(body));
// The pin change set: `POST …/$batch` whose parts carry the app's AddAppComponents.
const isPin = (method, pathname, body) => method === 'POST' && /\/\$batch$/.test(pathname) && /AddAppComponents/.test(body);
// "METHOD /path?query" with the API's version prefix taken off, as the wire carried it.
const targetOf = (url) => { const u = new URL(url, 'https://x'); return decodeURIComponent(u.pathname + u.search).replace(/^\/api\/data\/v9\.\d/, ''); };
// The app's own row read by id (`GET /appmodules(<id>)?$select=appmoduleid`): the read whose etag the guarded pin's If-Match must carry.
const APP_ROW_READ = /^\/appmodules\([0-9a-f-]{36}\)(?:\?|$)/i;
// The build's leases in its workspace: the build lease (`app-build.<sha256>.lock`), the pages lease under its current and its legacy
// name (`app-pages.<sha256>.lock`, `pages-<app>.lock`; scripts/host/app-operation-lease.js) and any other lease a run takes there.
const LEASE = /\.lock$/;
// The row version an answer carries: a row's `@odata.etag` (a read by id, or a write answered with `return=representation`), else its `ETag`
// header. A collection answer carries none of its own.
function etagOf(res) {
  if (!(res.statusCode >= 200 && res.statusCode < 300)) return undefined;
  let row = null;
  try { row = JSON.parse(text(res.body)); } catch { /* not JSON */ }
  const headers = res.headers || {};
  return (row && row['@odata.etag']) || headers.etag || headers.ETag || undefined;
}

// Every file the run's workspace holds, by its path under the workspace, with its bytes.
function workspaceFiles(dir) {
  const out = {};
  const walk = (at) => {
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      const p = path.join(at, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8');
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}
const leasesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => LEASE.test(name)).sort() : []);

// What a halt or a refusal carries that the tests read, copied by name: the properties a halt keeps out of enumeration (the stop marker,
// the retry policy) are not copied by a structured clone.
const errorFacts = (e) => (e ? { name: e.name, message: e.message, code: e.code, phase: e.phase, recoverable: e.recoverable, transient: e.transient, retry: e.retry, stopsServiceWrites: e.stopsServiceWrites } : undefined);
const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value, (key, v) => (v instanceof Set ? [...v] : v instanceof Error ? errorFacts(v) : v))));

/**
 * @param {import('node:test').TestContext} t
 * @param {{ root: 'main'|'apply', fresh?: boolean }} options
 */
async function pinHoldWorld(t, { root, fresh = false }) {
  const org = makeOrg();
  await seedForeignWork(org);
  const orig = org.request.bind(org);
  let sent = null;
  let fault = false;
  // Set for one build: what is looked at as a request arrives, before the organisation answers it.
  let watch = null;
  org.request = async (req) => {
    if (sent && watch) watch(req, text(req.body));
    const res = await orig(req);
    if (sent) {
      const target = targetOf(req.url);
      const entry = { method: req.method, target, body: req.method === 'GET' ? '' : text(req.body), status: res.statusCode };
      const etag = etagOf(res);
      if (etag) entry.etag = etag;
      sent.push(entry);
    }
    return res;
  };
  // A lost connection: no answer at all, and nothing the organisation applies.
  const answer = (req, body) => {
    if (!(sent && fault && isPin(req.method, new URL(req.url, 'https://x').pathname, body || ''))) return null;
    if (watch) watch(req, body || '');
    sent.push({ method: req.method, target: targetOf(req.url), body: body || '', status: 'reset', pin: true });
    return { reset: true };
  };
  const route = fresh ? null : engineEntryOver(t, { org, answer });
  const spec = kitchenSinkSpec();
  const folder = appFolder(spec);
  fs.writeFileSync(path.join(folder.appDir, 'KitchenPage.tsx'), PAGE_SOURCE);

  const inProcess = async ({ argv, authorize }) => {
    if (root === 'apply') {
      const grants = checkGrantTokens(spec, authorize ? [...KITCHEN_SINK_GRANT_KEYS] : []);
      const started = route.apply(spec, { folder, opts: { allowDestructive: true, authorizedDestructive: new Set(), authorizedRoleGrants: grants.approved } });
      let value;
      let thrown;
      try { value = await started.result; } catch (error) { thrown = error; }
      return { exit: thrown ? 1 : value && value.ok ? 0 : 1, thrown, value, stderr: started.run.cli.stderrText() };
    }
    const started = route.main(spec, { argv: [...argv, ...(authorize ? AUTHORIZE : [])], folder });
    const settled = await started.result;
    return { exit: settled.exitCode, thrown: settled.thrown, printed: started.run.printed, stderr: started.run.cli.stderrText() };
  };
  const once = fresh ? (invocation) => inChild({ root: invocation.root || root, ...invocation, folder, serve: org.request, answer }) : inProcess;

  const one = (set, match) => org.find(set, match)[0];
  const app = () => one('appmodules', (a) => a.uniquename && /kitchen/i.test(a.uniquename));
  return {
    org, folder, spec,
    // The cold build (always the command line: it is the world every root starts from).
    async cold() {
      if (fresh) return (await once({ root: 'main', argv: PUBLISH, authorize: false })).exit;
      const started = route.main(spec, { argv: PUBLISH, folder });
      const settled = await started.result;
      return settled.exitCode;
    },
    // The maker's deletions in Maker, sent to the organisation directly.
    async damage() {
      const inMaker = (method, where) => orig({ url: `${org.API}${where}`, method, headers: {} });
      await inMaker('DELETE', `/savedqueries(${one('savedqueries', (v) => v.name === 'My Open Tasks').savedqueryid})`);
      await inMaker('DELETE', `/systemforms(${one('systemforms', (f) => f.name === 'Task Quick Create').formid})`);
      await inMaker('DELETE', `/appactions(${one('appactions', (a) => a.buttonlabeltext === 'Escalate').appactionid})`);
      await inMaker('DELETE', `/roles(${one('roles', (r) => r.name === 'Kitchen Planner').roleid})`);
      await inMaker('DELETE', `/RelationshipDefinitions(${org.metadata.relationships.get('contoso_tag_contoso_task').MetadataId})`);
      await inMaker('DELETE', "/EntityDefinitions(LogicalName='contoso_project')/Keys(LogicalName='contoso_emailkey')");
      const page = [...org.pageServer.state.projects.values()].find((p) => p.name === 'Kitchen Page');
      for (const m of org.pageServer.messagesOf(page.id)) await inMaker('DELETE', `/agentconversationmessages(${m.id})`);
      await inMaker('DELETE', `/uxagentprojects(${page.id})`);
    },
    /**
     * One rebuild on the root, with `--allow-destructive`. `fault`: every pin change set loses its connection. `authorize`: the
     * spec's role grants are authorized (absent, the build is given none). `onRequest(req, leases, body)`: called as each request of the
     * build arrives, before the organisation answers it, with the leases the workspace holds at that moment and the request's body.
     */
    async build({ fault: lose = false, authorize = true, onRequest = null } = {}) {
      sent = [];
      fault = lose;
      const leasesSeen = new Set();
      let leasesAtFirstPin = null;
      watch = (req, body) => {
        const leases = leasesIn(folder.workspaceDir);
        for (const name of leases) leasesSeen.add(name);
        if (leasesAtFirstPin === null && isPin(req.method, new URL(req.url, 'https://x').pathname, body)) leasesAtFirstPin = leases;
        if (onRequest) onRequest(req, leases, body);
      };
      const publishedBefore = org.publishes.length;
      let run;
      try { run = await once({ argv: [...PUBLISH, '--allow-destructive'], authorize }); } finally { fault = false; watch = null; }
      const requests = sent;
      sent = null;
      const writes = requests.filter((r) => r.method !== 'GET');
      const lastPin = requests.map((r, i) => (r.pin ? i : -1)).filter((i) => i >= 0).pop();
      return {
        ...run, requests, writes,
        pins: requests.filter((r) => r.pin).length,
        // What the run sent after its last lost pin, reads included.
        afterLastPin: lastPin === undefined ? null : requests.slice(lastPin + 1),
        // What the organisation published for the build (fake-lifecycle-org.js: `{ entities, apps, sitemaps, dashboards, xml }`, or `{ all: true }`).
        publishes: org.publishes.slice(publishedBefore),
        appPublishes: org.publishes.slice(publishedBefore).filter((p) => p.apps && p.apps.length).length,
        files: workspaceFiles(folder.workspaceDir),
        // The workspace's leases: every one seen while the build ran, those held when its first pin was sent, and those left once it
        // ended (read after the build's process has exited and before the next one starts, so a stale lease is not taken for a released one).
        leases: { seen: [...leasesSeen].sort(), atFirstPin: leasesAtFirstPin, after: leasesIn(folder.workspaceDir) },
      };
    },
    // The app's components on the server ("<componenttype>:<objectid>").
    components() {
      const id = bare(app().appmoduleidunique);
      return [...org.rowsOf('appmodulecomponents').values()].filter((c) => bare(c.data._appmoduleidunique_value) === id).map((c) => `${c.data.componenttype}:${bare(c.data.objectid)}`).sort();
    },
    // A change to the spec the next builds apply (written to the app folder, where the command line reads it).
    revise(change) {
      change(spec);
      fs.writeFileSync(folder.specPath, JSON.stringify(spec));
    },
    files: () => workspaceFiles(folder.workspaceDir),
    view: () => one('savedqueries', (v) => v.name === 'My Open Tasks'),
    roles: (name) => org.find('roles', (r) => r.name === name),
    app,
  };
}

// One build in a Node process of its own (this file, run with CHILD_FLAG). The child's requests are served here by `serve` (the
// organisation's request) after `answer` (the fault injector) has had its turn, exactly as engineEntryOver serves them in process.
// A response body crosses the channel as base64 so its bytes arrive unchanged.
function inChild({ root, argv, authorize, folder, serve, answer }) {
  const { fork } = require('node:child_process');
  return new Promise((resolve, reject) => {
    const child = fork(__filename, [CHILD_FLAG], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: process.env });
    // The child instance identifies this launch even when Windows recycles a PID after exit.
    const invocation = Symbol('build child');
    const output = [];
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.on('data', (chunk) => output.push(chunk));
    let done = null;
    const timer = setTimeout(() => child.kill(), CHILD_LIMIT_MS);
    child.on('message', async (m) => {
      if (m.type === 'done') { done = m; return; }
      if (m.type !== 'call') return;
      try {
        let value;
        if (m.kind === 'answer') value = await answer(m.req, m.text);
        else {
          const res = await serve(m.req);
          // As engineEntryOver hands an answer to the socket: a Buffer as it is, anything else as its string.
          const body = Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.body === undefined ? '' : String(res.body), 'utf8');
          value = { statusCode: res.statusCode, headers: res.headers || {}, body64: body.toString('base64') };
        }
        if (child.connected) child.send({ type: 'reply', id: m.id, value: value || null });
      } catch (error) {
        if (child.connected) child.send({ type: 'reply', id: m.id, error: String(error && error.stack || error) });
      }
    });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      if (!done) { reject(new Error(`the build's process ended (${code}, ${signal}) before it reported: ${Buffer.concat(output).toString('utf8').slice(-2000)}`)); return; }
      resolve({ ...done.run, invocation, processExit: code });
    });
    child.send({ type: 'start', root, argv, authorize, folder: { appDir: folder.appDir, specPath: folder.specPath, workspaceDir: folder.workspaceDir, lock: folder.lock } });
  });
}

// The child's side: the build's real entry on the engine route (engineEntryOver), over an organisation whose every request is a call
// on the channel. Only the invocation's own inputs come in: the spec is read from the app folder, and the grants are given afresh.
function runChild() {
  const pending = new Map();
  let next = 0;
  const call = (kind, payload) => new Promise((resolve, reject) => {
    next += 1;
    pending.set(next, { resolve, reject });
    process.send({ type: 'call', id: next, kind, ...payload });
  });
  const request = async (req) => {
    const value = await call('request', { req: { url: req.url, method: req.method, headers: req.headers || {}, body: req.body } });
    return { statusCode: value.statusCode, headers: value.headers, body: Buffer.from(value.body64, 'base64') };
  };
  const answer = (req, body) => call('answer', { req: { url: req.url, method: req.method, headers: req.headers || {} }, text: body });
  process.on('message', async (m) => {
    if (m.type === 'reply') {
      const waiting = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) waiting.reject(new Error(m.error)); else waiting.resolve(m.value);
      return;
    }
    if (m.type !== 'start') return;
    const cleanups = [];
    const t = { after: (fn) => cleanups.push(fn) };
    const route = engineEntryOver(t, { org: { request }, answer });
    const spec = JSON.parse(fs.readFileSync(m.folder.specPath, 'utf8'));
    let run;
    if (m.root === 'apply') {
      const grants = checkGrantTokens(spec, m.authorize ? [...KITCHEN_SINK_GRANT_KEYS] : []);
      const started = route.apply(spec, { folder: m.folder, opts: { allowDestructive: true, authorizedDestructive: new Set(), authorizedRoleGrants: grants.approved } });
      let value;
      let thrown;
      try { value = await started.result; } catch (error) { thrown = error; }
      run = { exit: thrown ? 1 : value && value.ok ? 0 : 1, thrown: errorFacts(thrown), value: plain(value), stderr: started.run.cli.stderrText() };
    } else {
      const started = route.main(spec, { argv: [...m.argv, ...(m.authorize ? AUTHORIZE : [])], folder: m.folder });
      const settled = await started.result;
      run = { exit: settled.exitCode, thrown: errorFacts(settled.thrown), printed: plain(started.run.printed), stderr: started.run.cli.stderrText() };
    }
    for (const fn of cleanups.reverse()) await fn();
    process.send({ type: 'done', run }, () => process.disconnect());
  });
}

// The writes of a run that are a grant's or a role's: what an authorized grant sends.
const GRANT_WRITE = /^\/roles(?:\(|$)|\/appmoduleroles_association\/\$ref$|\/Microsoft\.Dynamics\.CRM\.(?:Add|Replace)PrivilegesRole$/;

module.exports = { pinHoldWorld, GRANT_WRITE, isPin, APP_ROW_READ };

if (require.main === module && process.argv.includes(CHILD_FLAG)) runChild();
