'use strict';
// The one process the suite's harness (memory-budget.js measure()) starts for a chain: it runs the chain's steps one after another, each a
// command line of whichever version the step names, in a FRESH Node process, over the same fake service, the same app folder and the same
// home. It decides nothing: the parent (lib/chain.js) is asked for each step over the harness's own fake connection, at addresses under
// /__regress/ that the fake never sees, and is told how each ended.
//
//   POST /__regress/next    { ended? }                          -> { script, args, cwd, timeoutMs } | { done: true }
//   POST /__regress/pid     { pid }                             the step's process, so the parent can kill it at a chosen request
//
// A step's output goes straight to files (step-<n>.out / .err), so nothing it wrote is lost when it is killed.
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { spawn } = require('node:child_process');

const HOST = 'contoso.crm.dynamics.com';
const [preload, folder] = process.argv.slice(2);

function ask(where, body) {
  return new Promise((resolve, reject) => {
    const text = JSON.stringify(body || {});
    const request = https.request({ host: HOST, path: `/__regress/${where}`, method: 'POST', agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } }, (response) => {
      const chunks = [];
      response.on('data', (c) => chunks.push(c));
      response.on('error', reject);
      response.on('end', () => {
        const answer = Buffer.concat(chunks).toString('utf8');
        if (response.statusCode !== 200) reject(new Error(`the parent answered ${response.statusCode} to ${where}: ${answer.slice(0, 2000)}`));
        else resolve(JSON.parse(answer));
      });
    });
    request.on('error', reject);
    request.end(text);
  });
}

function runStep(step, n) {
  return new Promise((resolve, reject) => {
    const out = fs.openSync(path.join(folder, `step-${n}.out`), 'w');
    const err = fs.openSync(path.join(folder, `step-${n}.err`), 'w');
    const started = Date.now();
    const env = { ...process.env, MEMORY_BUDGET_PEAK: path.join(folder, `peak-${n}.txt`), MEMORY_BUDGET_PEAK_RSS: path.join(folder, `rss-${n}.txt`) };
    const child = spawn(process.execPath, ['--require', preload, step.script, ...step.args], { cwd: step.cwd, env, windowsHide: true, stdio: ['ignore', out, err] });
    // Windows gives the id of an ended process to another one after a few hundred starts, and a lock of a killed step then looks held by a process that runs. It never does while a handle
    // to the ended process is open (https://learn.microsoft.com/windows/win32/procthread/process-handles-and-identifiers), so this process keeps the one it started the step with until the chain ends.
    if (process.platform === 'win32' && child.pid) {
      if (typeof child._handle.close !== 'function') throw new Error('this Node keeps a process handle in another way: the id of a killed step could be given away');
      child._handle.close = () => {};
    }
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, step.timeoutMs);
    child.on('error', reject);
    const told = ask('pid', { pid: child.pid });
    child.on('exit', (status, signal) => {
      clearTimeout(timer);
      fs.closeSync(out);
      fs.closeSync(err);
      told.then(() => resolve({ status, signal, timedOut, ms: Date.now() - started }), reject);
    });
  });
}

(async () => {
  fs.mkdirSync(folder, { recursive: true });
  let ended;
  for (let n = 1; ; n += 1) {
    const step = await ask('next', { ended });
    if (step.done) return;
    ended = await runStep(step, n);
  }
})().catch((error) => {
  process.stderr.write(`chain-child: ${error && error.stack ? error.stack : error}\n`);
  process.exitCode = 70;
});
