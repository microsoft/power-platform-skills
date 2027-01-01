'use strict';
// A CHAIN: one fake environment, one app folder, one home, and command lines of DIFFERENT plugin versions run on them one after another.
//
// REUSED, all from the version under test's own suite: the harness that isolates a command and serves it (memory-budget.js measure(), with its
// loopback TLS service, fake `az`, home and temporary folders), the stateful fake environment behind it (fake-lifecycle-org.js), the fake of a
// row repair (data-fix-org.js) and the folder snapshot (cli-differential.js snapshot()). What is added is only the order of the steps and a
// place to stop one of them: measure() runs children/chain-child.js as "the command", and the child asks this file for each step.
//
// A CUT ends the running step's process (SIGKILL; TerminateProcess on Windows) at the nth request that matches, in one of four ways:
//   before   the request reached the service and nothing was done with it      (a send that never landed)
//   after    the service did it, and the process never saw an answer           (a commit whose reply was lost)
//   late     the process ends first; the service does it while the NEXT step runs  (a late success)
//   receipt  the answer was delivered; the process ends as its next request arrives (whatever it wrote about the answer is on disk)
const fs = require('node:fs');
const path = require('node:path');
const { CHILDREN, ENVIRONMENT, TMP } = require('./setup.js');

const CONTROL = `${ENVIRONMENT}/__regress/`;
const FOLDER = '.regress';
const LATE_AFTER = 3;
const STEP_TIMEOUT_MS = 600000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs a chain. `steps` are { id, tree, script, args(ctx), before?(ctx), check?(ctx) -> what is wrong now, cut?, service?: 'data-fix',
 * plugin?: 'pcf', timeoutMs?, serve?(request, ctx) -> the answer in the fake's place, facts?({ ctx, exit, stderr, requests }) -> what is kept of its end };
 * `args` and `before` are called when the step is about to start, with
 * ctx = { run, app, org, dataFix, steps: <the ended ones> }. Answers { steps, problems, run facts } — each step with its exit, output, requests,
 * and the environment and folder before and after it.
 */
async function runChain(v, { id, steps, seed }) {
  const budget = v.helper('memory-budget');
  const cli = v.helper('cli-differential');
  const preload = path.join(v.helpersDir, 'memory-budget-preload.js');
  const driver = path.join(CHILDREN, 'chain-child.js');
  const ctx = { run: null, app: null, org: null, dataFix: null, steps: [] };
  const problems = [];
  let index = -1;
  let current = null;
  let late = null;
  let seeded = false;
  const skip = (rel) => cli.HARNESS_ENTRY(rel) || rel === FOLDER || rel.startsWith(`${FOLDER}/`) || rel === 'home' || rel.startsWith('home/') || rel === 'tmp' || rel.startsWith('tmp/');
  const folder = () => cli.snapshot(ctx.run, skip);
  const environment = () => ({
    inventory: ctx.org.inventory(), contents: ctx.org.contents(), unpublished: ctx.org.unpublished(), rows: ctx.dataFix ? ctx.dataFix.snapshot() : null,
  });

  const respondTo = (step, request) => (step.serve ? step.serve(request, ctx) : step.service === 'data-fix' ? dataFix().request(request) : ctx.org.request(request));
  function dataFix() {
    // Fixed rows, as the command-line differential seeds them: a plan's digest is over the rows it read.
    if (!ctx.dataFix) {
      const ids = ['aaaaaaa1-0000-4000-8000-000000000001', 'aaaaaaa2-0000-4000-8000-000000000002', 'aaaaaaa3-0000-4000-8000-000000000003'];
      ctx.dataFix = v.helper('data-fix-org').createDataFixOrg({ seed: {
        tickets: ids.map((row, i) => [row, { contoso_ticketid: row, contoso_name: `Ticket ${i}`, contoso_note: `a note of ticket ${i}`, contoso_status: 'open', etag: `W/"${101 + i}"` }]),
        version: 103,
        identity: { UserId: '11111111-1111-4111-8111-111111111111', OrganizationId: '22222222-2222-4222-8222-222222222222', BusinessUnitId: '33333333-3333-4333-8333-333333333333' },
      } });
    }
    return ctx.dataFix;
  }

  async function landLate() {
    if (!late) return;
    const { request, step } = late;
    late = null;
    const answer = await respondTo(step, request);
    step.cutFired.landed = answer.statusCode;
  }

  function endStep(ended) {
    const step = current;
    current = null;
    const read = (name) => fs.readFileSync(path.join(ctx.run, FOLDER, name));
    const n = index + 1;
    const unexpected = ctx.org.unexpected.slice(step.unexpectedFrom);
    ctx.steps.push({
      id: step.id, pid: step.pid, version: step.tree.label, script: step.script, argv: step.argv, exit: ended.status, signal: ended.signal, timedOut: ended.timedOut, ms: ended.ms,
      stdout: read(`step-${n}.out`).toString('utf8'), stderr: read(`step-${n}.err`).toString('utf8'),
      requests: step.requests, writes: step.requests.filter((r) => r.write), unexpected, cut: step.cut || null, cutFired: step.cutFired,
      faults: step.check && ended.status === 0 ? step.check(ctx) : [],
      facts: step.facts ? step.facts({ ctx, exit: ended.status, stderr: read(`step-${n}.err`).toString('utf8'), requests: step.requests }) : null,
      folderBefore: step.folderBefore, folderAfter: folder(), before: step.environmentBefore, after: environment(),
    });
    // Windows reports a process another one ended as exit 1 with no signal, so what counts is that this file ended it.
    if (step.cut && !step.killed) problems.push(`${step.id}: its cut never fired, so nothing was interrupted (exit ${ended.status})`);
    if (unexpected.length) problems.push(`${step.id}: the fake does not model ${unexpected.length} request(s): ${unexpected.slice(0, 3).join(' | ').slice(0, 900)}`);
  }

  async function control(where, body) {
    if (where === 'pid') { if (current) current.pid = body.pid; return {}; }
    if (where !== 'next') throw new Error(`an unknown control address ${where}`);
    if (current) {
      // A late success lands at the latest when the step after the cut has ended.
      if (late && late.step !== current) await landLate();
      endStep(body.ended);
    }
    index += 1;
    if (index >= steps.length) return { done: true };
    const step = steps[index];
    if (!seeded) { seeded = true; if (seed) await seed(ctx); }
    if (step.before) await step.before(ctx);
    const plugin = step.plugin === 'pcf' ? step.tree.pcf : step.tree.plugin;
    current = {
      ...step, requests: [], pid: null, seen: 0, cutFired: null, unexpectedFrom: ctx.org.unexpected.length,
      folderBefore: folder(), environmentBefore: environment(), argv: step.args(ctx).map(String),
    };
    return {
      script: path.isAbsolute(step.script) ? step.script : path.join(plugin, 'scripts', step.script),
      args: current.argv, cwd: ctx.run, timeoutMs: step.timeoutMs || STEP_TIMEOUT_MS,
    };
  }

  async function kill(step) {
    // The child says its process id right after it starts it; a request can only just have overtaken that.
    for (let i = 0; !step.pid && i < 2000; i += 1) await wait(5);
    if (!step.pid) throw new Error(`${step.id}: no process id to end`);
    // Noted at once: the child can report the end of the process before this has seen that it is gone.
    try { process.kill(step.pid, 'SIGKILL'); step.killed = true; } catch (error) { if (error.code !== 'ESRCH') throw error; }
    // Nothing may be answered to a process that is still ending: give the signal time to arrive.
    for (let i = 0; i < 400; i += 1) {
      try { process.kill(step.pid, 0); } catch { return; }
      await wait(5);
    }
    throw new Error(`${step.id}: process ${step.pid} did not end`);
  }
  const NEVER_SEEN = { statusCode: 503, headers: {}, body: '' };

  async function answer(request, org) {
    if (request.url.startsWith(CONTROL)) {
      if (!ctx.org) ctx.org = org;
      return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: await control(request.url.slice(CONTROL.length), JSON.parse(request.body || '{}')) };
    }
    const step = current;
    if (!step) { problems.push(`a request between steps: ${request.method} ${request.url}`); return NEVER_SEEN; }
    const where = request.url.slice(ENVIRONMENT.length);
    // What is put into a solution is said in the body alone: {"ComponentId":"…","ComponentType":60,…}
    const type = /\/AddSolutionComponent$/.test(where) && /"ComponentType":\s*(\d+)/.exec(String(request.body || ''));
    const entry = { method: request.method, where: type ? `${where} (ComponentType ${type[1]})` : where, write: request.method !== 'GET' && request.method !== 'HEAD', status: null };
    step.requests.push(entry);
    if (late && late.step !== step && step.requests.length > LATE_AFTER) await landLate();
    const respond = () => respondTo(step, request);
    const cut = step.cut;
    if (cut && step.cutFired) {
      if (cut.how === 'receipt' && !step.ended) { step.ended = true; await kill(step); }
      return NEVER_SEEN;
    }
    if (cut && (!cut.method || cut.method === request.method) && (!cut.path || cut.path.test(decodeURIComponent(where))) && (!cut.body || cut.body.test(String(request.body || ''))) && (cut.any || entry.write)) {
      step.seen += 1;
      if (step.seen === (cut.nth || 1)) {
        step.cutFired = { how: cut.how, request: `${request.method} ${where}`.slice(0, 300) };
        if (cut.how === 'receipt') {
          const given = await respond();
          entry.status = given.statusCode;
          return given;
        }
        if (cut.how === 'after') entry.status = (await respond()).statusCode;
        if (cut.how === 'late') late = { request, step };
        await kill(step);
        return NEVER_SEEN;
      }
    }
    const given = await respond();
    entry.status = given.statusCode;
    if (given.statusCode >= 400) entry.error = String(given.body || '').slice(0, 600);
    return given;
  }

  const egress = path.join(TMP, `egress-${process.pid}-${id.replace(/[^\w-]/g, '_')}.jsonl`);
  fs.rmSync(egress, { force: true });
  const result = await budget.measure({
    // measure() starts <plugin>/scripts/<script>: a path relative to that folder names the driver without changing the harness.
    command: { name: 'chain', script: path.relative(path.join(v.T.plugin, 'scripts'), driver), args: (run) => [preload, path.join(run, FOLDER)] },
    input: 'small', plugin: v.T.plugin, root: TMP, traceGc: false, tokenGenerations: true, timeoutMs: 60 * 60 * 1000,
    prepare: (run) => { ctx.run = run; ctx.app = path.join(run, 'app'); },
    env: (run) => ({
      NODE_OPTIONS: `--require "${path.join(CHILDREN, 'egress-guard.js').replace(/\\/g, '/')}"`,
      REGRESS_EGRESS_LOG: egress,
      POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
    }),
    answer,
  });
  if (result.status !== 0) problems.push(`the chain itself ended with ${result.status}: ${String(result.stderr).slice(-1500)}`);
  if (ctx.steps.length !== steps.length) problems.push(`${ctx.steps.length} of ${steps.length} steps ran`);
  if (result.foreign.length) problems.push(`requests to another host: ${result.foreign.slice(0, 5).join(', ')}`);
  if (fs.existsSync(egress)) { problems.push(`a connection off this machine was refused: ${fs.readFileSync(egress, 'utf8').slice(0, 600)}`); fs.rmSync(egress, { force: true }); }
  return { id, steps: ctx.steps, problems };
}

module.exports = { runChain };
