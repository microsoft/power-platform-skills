'use strict';
// The page-plan writer of /app-builder Phase 1.5: an App Spec projected into the plan document the page-builder worker reads, written
// into the working folder, and the `pages[]` echo Phase 1.5 dispatches one worker per page from — so this one rule is the source of
// truth for BOTH the plan content and the per-page dispatch parameters (the entry is scripts/write-page-plan.js).
//
// The file is `app-builder-page-plan.md`, NOT `genpage-plan.md`: both skills derive their working folder from a slug of the request, so
// the two can land on the same folder, and `genpage-plan.md` is the file standalone /genpage treats as its authoritative state. Writing
// there would let a later /genpage run silently consume an app-builder plan, whose dialect differs (`Mode: app-builder` + stable keys
// vs. no Mode + filename stems), producing wrong PAGEREF tokens. It is not configurable: an `--out` could name any file — the input
// `app-spec.json`, the page manifest, /genpage's own plan — and the plan would overwrite it, so the working folder alone decides the path.
//
// Pure: the folder is the `files` port (engine/contract/page-plan-write-ports.js), taken once before anything is read; the Node host is
// scripts/host/page-plan-write-node.js. Every refusal is said through the `report` port where it is decided, before anything is written, and
// answered `{ ok: false, message }`.

const { takePorts } = require('../../support/required-ports.js');
const { buildPagePlan, pageKey, pageFile, planFile, pageDataMode, mdText } = require('./page-plan.js');
const { PAGE_PLAN_WRITE_PORTS } = require('../../contract/page-plan-write-ports.js');

const PLAN_FILE = 'app-builder-page-plan.md';

// `input`: the migrated spec, the working folder and the plugin root as absolute paths, the samples folder, and the three plan labels.
function writePagePlan(input, ports) {
  const { files, report } = takePorts('writePagePlan', ports, PAGE_PLAN_WRITE_PORTS);
  const { spec, workingDir, pluginRoot, samplesDir, envUrl, appLabel, languages } = input;
  // Said where it is decided: the refusal of a working folder that is not a folder is made inside the inspection's own `try`, as the
  // command always made it, so a report that fails there is read as a failure to inspect the folder.
  const refuse = (message) => {
    report.refuse(message);
    return { ok: false, message };
  };

  const markdown = buildPagePlan(spec, {
    envUrl,
    appLabel,
    languages,
    // Forward slashes: the plan schema requires them on Windows because downstream agents embed the path in shell commands where a
    // backslash is an escape character.
    workingDir: workingDir.replace(/\\/g, '/'),
    // The worker resolves `${PLUGIN_ROOT}/references/...` and `${PLUGIN_ROOT}/samples/...` from this value.
    pluginRoot: pluginRoot.replace(/\\/g, '/'),
  });

  const planPath = files.join(workingDir, PLAN_FILE);

  // Fail BEFORE writing if the plan names a sample that does not exist — the worker's Step 3 reads `${PLUGIN_ROOT}/samples/<name>` and a
  // missing file derails generation with a confusing error.
  const named = [...new Set([...markdown.matchAll(/\|\s*(\d+-[a-z0-9-]+\.tsx)\s*\|/gi)].map((m) => m[1]))];
  const missing = named.filter((n) => !files.exists(files.join(samplesDir, n)));
  if (missing.length) return refuse(`page plan references sample(s) that do not exist in samples/: ${missing.join(', ')}`);

  // The checks that need the disk — a link at a page path, a folder that links outside the working folder, a page already there under
  // another spelling — run HERE, where the working folder is known: buildPagePlan applies only the lexical rules and collisions. /genpage
  // runs the same checks through check-page-files.js before its workers; this is /app-builder's, before Phase 1.5 dispatches any. Only the
  // pages a worker will write are held to the whole rule — a built page is written by nobody — but the built pages go along as `built`,
  // in the plan's own spelling: a new page must not reach one through a link or junction (`loop/home.tsx`, with `loop` pointing back
  // here, IS `home.tsx`), and only here is the working folder known to resolve that.
  // The working folder ITSELF must not be a link — the rule generate-page-manifest.js and the page-file rule apply to it. Phase 0's
  // `mkdir -p` succeeds silently on a link already at that path, and the plan is written INTO the folder, so a planted link redirected the
  // plan write whether or not any page was left for a worker. A linked ancestor is still followed. A folder not there yet is created below.
  let linkedWorkingDir = false;
  try {
    const at = files.lstat(workingDir);
    linkedWorkingDir = at.isSymbolicLink();
    // Anything else that is not a folder — a file there — cannot hold the plan: refused before the write, not left to throw EEXIST out of
    // the folder's creation. generate-page-manifest.js applies the same rule.
    if (!linkedWorkingDir && !at.isDirectory()) return refuse(`refusing to write the page plan into ${workingDir}: it exists and is not a directory`);
  } catch (e) {
    if (!(e && e.code === 'ENOENT')) return refuse(`cannot inspect the working directory ${workingDir} (${(e && e.code) || e}); fix its permissions or pass another one`);
  }
  if (linkedWorkingDir) return refuse(`refusing to write the page plan into ${workingDir}: it is a symbolic link or junction. Pass the directory it points to if that is intended.`);
  // The plan file itself, directly in the working folder whose own checks are above. A link at its path — or a hard link, whose other names
  // the write rewrites too — put the plan wherever it points, outside the working folder included. Nothing else is ever at that path, so
  // refusing costs a legitimate run nothing, and a plain plan left by an earlier run is still rewritten; a folder there gets a reason, not
  // EISDIR.
  let planEntry = null;
  try {
    planEntry = files.lstat(planPath);
  } catch (e) {
    if (!(e && e.code === 'ENOENT')) return refuse(`cannot inspect ${planPath} (${(e && e.code) || e}); fix its permissions or remove it`);
  }
  if (planEntry && (!planEntry.isFile() || planEntry.nlink > 1)) {
    return refuse(`refusing to write the page plan to ${planPath}: it is not a plain file (a link, junction, hard link or folder). Remove it and re-run.`);
  }
  const intentFiles = (spec.pages || []).filter((p) => p && (!p.source || p.source.kind === 'intent')).map(pageFile);
  const builtFiles = (spec.pages || []).filter((p) => p && p.source && p.source.kind === 'tsx' && p.source.codeFile).map(planFile);
  const problems = files.pageFileProblems(intentFiles, { workingDir, built: builtFiles });
  if (problems.length) return refuse(`page file(s) are not safe to write in ${workingDir}: ${problems.map((p) => p.message).join('; ')}`);

  files.makeFolder(files.parentOf(planPath));
  files.writeText(planPath, markdown);

  const pages = (spec.pages || []).filter(Boolean).map((p) => ({
    // `name` is required by the worker's dispatch prompt ("Generate the **[Page Name]** page"), and the caller interpolates it straight
    // into that prompt — so it must be sanitised HERE, not just where it lands in the plan body. An unsanitised multi-line name would let
    // author- or download-supplied text inject lines into the instructions given to a file-writing agent.
    name: mdText(p.name, pageKey(p)),
    key: pageKey(p),
    file: pageFile(p),
    dataMode: pageDataMode(p),
    intent: !p.source || p.source.kind === 'intent',
  }));
  return { ok: true, planPath, pages };
}

module.exports = { writePagePlan, PLAN_FILE };
