'use strict';
// Runs genpage.js or genpage-upload.js IN PROCESS (their exported `main(argv, deps)`, the seam the scripts keep for this), over the fake
// page tables (helpers/fake-genpage-server.js), with ONE fault at the n-th write the run sends, and then runs the same command line
// again over the world that fault left — a lost answer, or a refusal (401, 412, 429, 500). It does so for every n up to the number of
// writes a clean run sends, and prints, as one JSON document, what each run answered and every request it sent, in order, with a hash
// of its body. page-write-faults-pinned.test.js runs it as a child process and pins what it printed.
//
//   node page-fault-driver.js <case.json>      run in a folder holding `template/`, the files the command line names
//
// case.json: { script, argv, world, kinds }. `world` is the fake's FAKE_GENPAGE object (pages, app); `kinds` the faults to inject.
// What counts as a write: a request that is not a GET, and a `$batch` as ONE write (its parts commit or fail together). A lost answer
// is the request carried out and its answer replaced by the transport failure the plugin's client reports; a refusal answers the status
// instead of carrying it out. Ids the fake or the script mint at random (a new page's id, a batch boundary) are renamed in order of first
// appearance, and the run's own folder is written <RUN>, so the output is the same on every run and every machine.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const client = require(path.resolve(__dirname, '..', '..', 'lib', 'sdk-http-client.js'));
const { FakeGenPageServer, ACCOUNT_TABLE, appTransport } = require('./fake-genpage-server.js');
const { runFolderNormaliser } = require('./run-folder.js');

const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const root = process.cwd();
const SCRIPT = path.resolve(__dirname, '..', '..', spec.script);

function makeWorld(world) {
  const server = new FakeGenPageServer();
  server.serveTable(ACCOUNT_TABLE);
  for (const { id, ...page } of world.pages || []) server.seedPage(id, page);
  const app = world.app ? appTransport(server, world.app === true ? {} : { publishFailures: world.app.publishFailures || 0 }) : null;
  if (app && world.app !== true) {
    const entry = (id) => `<SubArea Id="s_${id}" GenPageId="${id}"><Titles><Title LCID="1033" Title="Page ${id.slice(0, 4)}"/></Titles></SubArea>`;
    const into = (xml, ids) => xml.replace('</Group>', `${ids.map(entry).join('')}</Group>`);
    app.state.publishedXml = into(app.state.publishedXml, world.app.published || []);
    app.state.xml = into(into(app.state.xml, world.app.published || []), world.app.savedOnly || []);
  }
  return { server, http: app ? app.http : server.http() };
}

// Wraps the client the scripts are handed: records every call, in order, and arms ONE fault at the `at`-th write. The app's own rows
// (its navigation, its components, its publish) are served by `appTransport` above the page tables, so this is the one layer that sees
// every request the run sends. `count()` says how many writes were seen; `disarm()` lets the rerun through.
const SERVICE_PROTECTION = { error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } };
function arm(http, fault) {
  let writes = 0;
  const calls = [];
  const wrapped = {};
  for (const [name, fn] of Object.entries(http)) {
    if (typeof fn !== 'function') { wrapped[name] = fn; continue; }
    const method = { get: 'GET', post: 'POST', patch: 'PATCH', delete: 'DELETE', postRaw: 'POST', patchRaw: 'PATCH' }[name] || name;
    wrapped[name] = (url, ...rest) => {
      const body = name === 'get' || name === 'delete' ? undefined : rest[0];
      calls.push([method, String(url), name === 'postRaw' ? 'batch' : 'direct', body]);
      if (method === 'GET') return fn(url, ...rest);
      writes += 1;
      if (!fault || writes !== fault.at) return fn(url, ...rest);
      if (fault.kind === 'lost') return Promise.resolve(fn(url, ...rest)).then(() => Promise.reject(new Error('Request failed: socket hang up')));
      const status = Number(fault.kind);
      return Promise.resolve({ status, headers: {}, body: status === 429 ? SERVICE_PROTECTION : { error: { message: 'injected' } } });
    };
  }
  return { http: wrapped, calls, count: () => writes, disarm: () => { fault = null; } };
}
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const FIXED = new Set((spec.fixedIds || []).map((id) => id.toLowerCase()));
function namer() {
  const names = new Map();
  const name = (id) => {
    const key = id.toLowerCase();
    if (FIXED.has(key)) return id;
    if (!names.has(key)) names.set(key, `<id-${names.size + 1}>`);
    return names.get(key);
  };
  // A new navigation entry is named after its page's id without the dashes (`genpage_ff5810555e2a45f0afb422d08e056675`): the same id, so
  // the same name.
  const dashed = (h) => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  return (text) => text.replace(GUID, name).replace(/(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/gi, (hex) => name(dashed(hex)));
}
const bodyText = (body) => (body === undefined ? '' : Buffer.isBuffer(body) ? body.toString('utf8') : typeof body === 'string' ? body : JSON.stringify(body));

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    const src = path.join(from, name);
    if (fs.statSync(src).isDirectory()) copyDir(src, path.join(to, name)); else fs.copyFileSync(src, path.join(to, name));
  }
}

async function runOnce(main, dir, armed, rename) {
  client.createAzHttpClient = () => armed.http;
  const from = armed.calls.length;
  const errors = [];
  let answer = null;
  process.chdir(dir);
  // genpage-upload warns on process.stderr itself (a throttle's wait), so what the process writes there is this run's too.
  const write = process.stderr.write;
  process.stderr.write = (chunk) => { errors.push(String(chunk)); return true; };
  try {
    await main(spec.argv, {
      emit: (ok, payload) => { answer = { ok, payload }; },
      stderr: (text) => errors.push(text),
      reportCompletion: async () => {},
      appDir: dir,
    });
  } catch (error) {
    answer = { threw: String((error && error.message) || error) };
  } finally {
    process.stderr.write = write;
    process.chdir(root);
  }
  // The run's folder as the test made it and as the script resolved it (its real path), each raw and JSON-escaped (helpers/run-folder.js).
  const toRun = runFolderNormaliser(dir);
  const norm = (text) => rename(toRun(text));
  const requests = armed.calls.slice(from).map(([method, url, via, body]) => {
    const text = norm(bodyText(body));
    return [method, norm(url.replace(/^https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0/, '')), via, text ? `${crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)}:${Buffer.byteLength(text)}` : ''];
  });
  return { answer: JSON.parse(norm(JSON.stringify(answer))), stderr: norm(errors.join('')), requests };
}

(async () => {
  const { main } = require(SCRIPT);
  const out = {};
  // The clean run says how many writes there are to fault.
  const clean = (() => {
    const dir = path.join(root, 'clean');
    copyDir(path.join(root, 'template'), dir);
    const counter = arm(makeWorld(spec.world).http, null);
    return runOnce(main, dir, counter, namer()).then((r) => ({ ...r, writes: counter.count() }));
  })();
  out.clean = await clean;
  for (const kind of spec.kinds) {
    for (let at = 1; at <= out.clean.writes; at += 1) {
      const dir = path.join(root, `${kind}-${at}`);
      copyDir(path.join(root, 'template'), dir);
      const fault = arm(makeWorld(spec.world).http, { at, kind });
      const rename = namer();
      const first = await runOnce(main, dir, fault, rename);
      fault.disarm();
      const rerun = await runOnce(main, dir, fault, rename);
      out[`${kind}@${at}`] = { first, rerun };
    }
  }
  process.stdout.write(`${JSON.stringify(out, null, 1)}\n`);
})().catch((error) => {
  process.stderr.write(`driver failed: ${error && error.stack}\n`);
  process.exitCode = 1;
});
