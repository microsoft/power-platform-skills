'use strict';
// A page upload run as the one-process dispatcher runs it (scripts/host/page-operations-node.js runPageLine), over the shipped local engine,
// with a page backend whose create throws: what the caller is answered for that error. `failedCreate(thrown, { input, answer })` runs the
// upload with `input` added to a plain create of a code file, and the backend answering `answer(name, args)` for every other member
// (null when not given); `thrown` is the error, or a function that makes it when the create is called.
//   -> { envelope, outcome (envelope.error.details.outcome: the fields a caller reads), created (the create's arguments), told (onWarning, in order),
//        genpage (the backend), options (what makeGenpageSdk was handed, each time) }
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('./plugin-root.js');
const { makeTempDir } = require('./temp-dirs.js');
const memory = require('../../../engine/tests/helpers/page-upload-memory.js');

const ENV = 'https://contoso.crm.dynamics.com';

async function failedCreate(thrown, { input = {}, answer = () => null } = {}) {
  const { runPageLine, nodeHands } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'page-operations-node.js'));
  const dir = makeTempDir('page-upload-failure-');
  const codeFile = path.join(dir, 'Overview.tsx');
  fs.writeFileSync(codeFile, memory.SOURCE);
  const created = [];
  const told = [];
  const options = [];
  const genpage = new Proxy({}, {
    get: (_, name) => (name === 'then' ? undefined : async (...args) => {
      if (name === 'create') {
        created.push(args[0]);
        throw typeof thrown === 'function' ? thrown() : thrown;
      }
      return name === 'dispose' ? {} : answer(name, args);
    }),
  });
  const hands = { ...nodeHands(), makeGenpageSdk: (env, o) => { options.push(o); return genpage; }, nodeTransport: () => ({}), stderr: () => {} };
  const envelope = await runPageLine({ op: 'page.upload', input: { env: ENV, codeFile, ...input }, env: ENV }, { onWarning: (w) => told.push(w) }, hands);
  return { envelope, outcome: envelope.error && envelope.error.details ? envelope.error.details.outcome : undefined, created, told, genpage, options };
}

module.exports = { failedCreate, ENV };
