'use strict';
// Runs one maker command in an OS process of its own (helpers/ordinary-view-process.js) over an organisation THIS process holds, so
// a sequence of runs — a stopped view create, its rerun, a teardown, the next build — shares only the folder on disk and the
// organisation, as a maker's runs do. `answer(req, text, from)` sees every request first (from: 'engine', 'today' or 'teardown') and
// answers it, or null to let the organisation answer.
const path = require('node:path');
const { fork } = require('node:child_process');

const CHILD = path.join(__dirname, 'ordinary-view-process.js');
// A body the organisation answers as bytes crosses the channel as base64.
const sendable = (res) => (res && Buffer.isBuffer(res.body) ? { ...res, body: undefined, b64: res.body.toString('base64') } : res);

function inProcess(job, { orgOf, answer = null }) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    // The child is a command, not a test file: node:test must not take over its output.
    delete env.NODE_TEST_CONTEXT;
    const child = fork(CHILD, [], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let log = '';
    let out = null;
    child.stdout.on('data', (d) => { log += d; });
    child.stderr.on('data', (d) => { log += d; });
    child.on('message', async (m) => {
      if (m.t === 'done') { out = m.out; return; }
      try {
        const res = m.t === 'answer' ? (answer ? await answer(m.req, m.req.body, m.from) : null) : await orgOf.request(m.req);
        child.send({ reply: m.n, res: sendable(res === undefined ? null : res) });
      } catch (error) {
        child.kill();
        reject(error);
      }
    });
    child.on('exit', (code) => {
      if (!out) return reject(new Error(`the ${job.kind} process ended (${code}) without its result:\n${log.slice(-3000)}`));
      if (out.thrown) return reject(new Error(`the ${job.kind} process threw:\n${out.thrown}`));
      return resolve({ ...out, log });
    });
    child.send({ ...job, origin: orgOf.origin });
  });
}

module.exports = { inProcess };
