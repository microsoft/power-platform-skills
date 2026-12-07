'use strict';
// A teardown's expectations recorded on today's route, read on the route of the bundle that is loaded.
//
// On a bundle whose deletes are guarded (one that answers typed outcomes: engine/transport/push-result.js answersTypedOutcomes; the SDK
// transport/sdk-facade.js makes for it reads as guardedDeletesOf), a teardown's plan — its dry run, the registered preview and an
// apply alike — moves the page manifest after the last step (engine/teardown/run-guard.js planFor), so a run a survivor stopped keeps
// it. That is the only difference in ORDER the guarded route makes. The records, goldens and inline expectations below were taken on
// today's route and stay as taken; a test reads them through `onRoute`, which makes exactly that one move on the guarded route and
// returns them unchanged on today's.
const { answersTypedOutcomes } = require('../../../../../../plugins/model-apps/engine/transport/push-result.js');

const GUARDED = answersTypedOutcomes(require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js'));

// A plan label that is the page manifest's step: `web resource <app>_pagemanifest (page manifest)`, with whatever an apply adds after
// it (` (1 deleted)`, ` (not found)`).
const isManifest = (label) => typeof label === 'string' && / \(page manifest\)/.test(label);
const manifestLast = (labels) => [...labels.filter((l) => !isManifest(l)), ...labels.filter(isManifest)];

// The lines a teardown prints for its steps, with the manifest's step moved last and every step renumbered. The block is the one
// teardown-model-app.js cliEmit prints: each phase a blank line and a heading, then its steps, e.g.
//   (blank)
//   ▶ web-resources
//     [10/12] ✓ web resource contoso_reach_icon (generated app icon) (1 deleted)
//     [11/12] ⊘ web resource contoso_reach_pagemanifest (page manifest) (not found)
//   (blank)
//   ▶ solution
//     [12/12] ✓ solution ContosoReach (1 deleted)
// A line under a step that is neither a heading nor a step (a detail it printed) stays with that step; everything before the first
// heading and after the last step's own indented lines (the summary) is kept as it is. With no manifest step, the very text.
function manifestLastText(text) {
  const lines = text.split('\n');
  const STEP = /^ {2}\[\d+\/(\d+)\] (.*)$/;
  const stepAt = lines.map((line, i) => (STEP.test(line) ? i : -1)).filter((i) => i >= 0);
  if (!stepAt.length || !stepAt.some((i) => isManifest(STEP.exec(lines[i])[2]))) return text;
  const firstHeading = lines.findIndex((line) => line.startsWith('▶ '));
  const start = firstHeading > 0 && lines[firstHeading - 1] === '' ? firstHeading - 1 : firstHeading;
  let end = stepAt[stepAt.length - 1] + 1;
  // Only an indented line under the last step is its own; an unindented one straight after it (`Operation completed with 1
  // error(s); see stdout JSON`) is the summary.
  while (end < lines.length && lines[end].startsWith(' ') && !STEP.test(lines[end])) end += 1;
  const steps = [];
  let phase = null;
  for (const line of lines.slice(start, end)) {
    if (line.startsWith('▶ ')) phase = line;
    else if (STEP.test(line)) steps.push({ phase, total: STEP.exec(line)[1], rest: STEP.exec(line)[2], under: [] });
    else if (line !== '') steps[steps.length - 1].under.push(line);
  }
  const moved = [...steps.filter((s) => !isManifest(s.rest)), ...steps.filter((s) => isManifest(s.rest))];
  const block = [];
  moved.forEach((s, i) => {
    if (i === 0 || moved[i - 1].phase !== s.phase) block.push('', s.phase);
    block.push(`  [${i + 1}/${s.total}] ${s.rest}`, ...s.under);
  });
  return [...lines.slice(0, start), ...block, ...lines.slice(end)].join('\n');
}

// A plan result printed as JSON (`{"ok":…,"plan":[…]}`, a trailing newline kept), its plan read on the route.
function manifestLastStdout(stdout) {
  const tail = stdout.endsWith('\n') ? '\n' : '';
  const result = JSON.parse(stdout);
  if (!result || !Array.isArray(result.plan)) return stdout;
  return `${JSON.stringify({ ...result, plan: manifestLast(result.plan) })}${tail}`;
}

const same = (value) => value;
const onRoute = Object.freeze({
  guarded: GUARDED,
  labels: GUARDED ? manifestLast : same,
  text: GUARDED ? manifestLastText : same,
  stdout: GUARDED ? manifestLastStdout : same,
  // A plan oracle's golden ({ requests, stdout, stderr, exit, … }): a dry run reads nothing per step, so its requests are as recorded.
  golden: GUARDED ? (g) => ({ ...g, stdout: manifestLastStdout(g.stdout), stderr: manifestLastText(g.stderr) }) : same,
});

module.exports = { onRoute, manifestLast, manifestLastText, manifestLastStdout };
