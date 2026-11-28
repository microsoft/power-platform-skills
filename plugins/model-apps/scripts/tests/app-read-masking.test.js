'use strict';
// A SUCCESSFUL REPLY THAT ECHOES THE BEARER INSIDE DATA THE READ PUBLISHES is masked as the command line masks it. A successful
// answer is the caller's data — the transport hands it on as it came (engine/transport/http-client.js scrubs only an answer that is
// not a success) — so a token echoed in a projected field (the app's description, a page's source) reaches the bytes the read
// publishes. Today's writers (lib/safe-fs.js writeFileSafe, lib/apply-snapshot-store.js writeFileAtomic) take every token the
// process noted out of what they write (lib/output-redaction.js), and the Node host notes the token its tokens port obtains
// (lib/engine-node-tokens.js), so the registered app.read over the Node host's tokens and staging ports must leave the very bytes
// the command line leaves: the spec, page.tsx and the baseline masked the same way, and the safe answer, the warning hook and the
// host's events free of the token.
//
// The command line downloads with its own token; each successful reply echoes the bearer it was sent in the app's description and
// in the page's source. The native run replays those replies with ITS token in their place, obtained through the Node host's Azure
// CLI token source (its `az` answered by the test), so nothing but the Node host noted it: what is masked is masked by the host.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { ORG, recordDownload, hostAnswering, runInNode, byIdOrder } = require('./helpers/app-read-replay.js');
const { createAzTokenSource } = require('../lib/engine-node-tokens.js');
const { createNodeStaging } = require('../host/node/staging.js');

// Synthetic: shaped as a JWT (three base64url parts, an `exp` far ahead) so the token source reads its expiry; it names no tenant or user.
const NATIVE_TOKEN = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from('{"sub":"masking-read4","exp":4102444800}').toString('base64url')}.${Buffer.from('masking-signature-read4').toString('base64url')}`;

const bearerOf = (headers) => {
  const header = Object.entries(headers || {}).find(([name]) => name.toLowerCase() === 'authorization');
  return header ? [].concat(header[1]).join('') : null;
};

// The service echoes the request's bearer in two fields the read projects: the app's description (the saved layer's app read) and
// the page's source (its file column's `$value`).
function echoBearer(sent, answer) {
  if (answer.statusCode !== 200) return answer;
  const bearer = bearerOf(sent.headers);
  const text = Buffer.isBuffer(answer.body) ? answer.body.toString('utf8') : String(answer.body);
  let echoed = text;
  if (/\/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)/.test(sent.url)) {
    echoed = text.replace('"description":"One app that uses every feature."', `"description":"One app that uses every feature. ${bearer}"`);
  } else if (/\/uxagentprojectfiles\([^)]+\)\/filecontent\/\$value$/.test(sent.url)) {
    echoed = text.replace('return half;', `return half; // ${bearer}`);
  }
  return echoed === text ? answer : { ...answer, body: Buffer.isBuffer(answer.body) ? Buffer.from(echoed, 'utf8') : echoed };
}

function filesUnder(dir) {
  const files = {};
  const walk = (at, prefix) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(at, entry.name), `${prefix}${entry.name}/`);
      else files[`${prefix}${entry.name}`] = fs.readFileSync(path.join(at, entry.name));
    }
  };
  walk(dir, '');
  return files;
}

test('a bearer echoed in the app description and a page reply is masked in the spec, page.tsx and baseline exactly as the command line masks it', async () => {
  const root = makeTempDir('app-read-masking-');
  const recorded = await recordDownload({ root, guessedPage: false, rewrite: echoBearer });
  const cliBearer = bearerOf(recorded.sent[0].headers);
  const cliToken = cliBearer.replace(/^Bearer /, '');
  const echoedAt = recorded.sent.map((x, i) => (x.replyBody.toString('utf8').includes(cliBearer) ? i : -1)).filter((i) => i >= 0);
  assert.equal(echoedAt.length, 2, 'the app read and the page reply echo the bearer');
  // The positive control: the command line published the echo, masked by today's writers.
  const cli = recorded.files;
  for (const name of ['app-spec.json', '.maker-workspace/last-applied.json']) {
    const text = cli[name].toString('utf8');
    assert.ok(!text.includes(cliToken) && text.includes('One app that uses every feature. Bearer <token>'), `the command line masked ${name}`);
  }
  const pageFile = Object.keys(cli).find((name) => name.endsWith('/page.tsx'));
  assert.match(cli[pageFile].toString('utf8'), /return half; \/\/ Bearer <token>/);

  // The native run: the same replies, each echo carrying the native token instead.
  const replayed = recorded.sent.map((x) => ({ ...x, replyBody: Buffer.from(x.replyBody.toString('utf8').split(cliToken).join(NATIVE_TOKEN), 'utf8') }));
  assert.equal(replayed.filter((x) => x.replyBody.toString('utf8').includes(NATIVE_TOKEN)).length, 2);
  const answering = hostAnswering(replayed, replayed, { token: NATIVE_TOKEN });
  const profile = JSON.stringify({ subscriptions: [{ isDefault: true, tenantId: 'tenant-a', user: { name: 'maker@contoso.onmicrosoft.com', type: 'user' } }] });
  const asked = [];
  const tokens = createAzTokenSource({ env: { AZURE_CONFIG_DIR: path.join(root, 'az') }, readFile: () => profile, exec: (command) => { asked.push(command); return `${NATIVE_TOKEN}\n`; } });
  const out = path.join(root, 'native');
  fs.mkdirSync(out);
  const warnings = [];
  const staging = createNodeStaging({ outDir: out, environment: ORG, appUniqueName: recorded.app, warn: (line) => { warnings.push(line); } });
  const hooked = [];
  const { answer } = await runInNode(answering, recorded.app, {
    onWarning: (warning) => { hooked.push(warning); },
    ports: (ports) => ({ ...ports, http: Object.freeze({ ...ports.http, tokens }), staging: staging.port }),
  });
  assert.equal(answer.ok, true, `${JSON.stringify(answer)} ${staging.failure() && staging.failure().error}`);
  assert.deepEqual(answering.offOrder, []);
  assert.ok(asked.length > 0, "the native token came from the Node host's token source");
  assert.deepEqual(warnings, []);

  const native = filesUnder(out);
  assert.deepEqual(Object.keys(native).sort(), Object.keys(cli).sort());
  for (const name of Object.keys(cli)) assert.equal(native[name].toString('utf8'), cli[name].toString('utf8'), `${name} is the command line's bytes`);
  const safe = { answer: JSON.stringify(answer), 'warning hook': JSON.stringify(hooked), events: JSON.stringify(answering.host.events) };
  for (const [where, text] of Object.entries(safe)) {
    for (const token of [NATIVE_TOKEN, ...NATIVE_TOKEN.split('.').filter((part) => part.length >= 24)]) assert.ok(!text.includes(token), `the token reached the ${where}`);
  }

  // The command line's own route now runs app.read through the same host: under the same echoes it leaves the older read's bytes.
  // It runs against a fresh environment, whose ids are new: each id is named by the order it first appears in, in both downloads.
  const switched = await recordDownload({ root: makeTempDir('app-read-masking-switched-'), guessedPage: false, rewrite: echoBearer, download: { legacyRead: false } });
  assert.equal(switched.sent.filter((x) => x.replyBody.toString('utf8').includes(cliBearer)).length, 2);
  assert.deepEqual(byIdOrder(switched.files), byIdOrder(cli));
});
