// Maps each natural-language workflow assertion in evals.json to a check
// function. Each check receives { fixture, eval } and returns { status, reason }.
//
//   fixture: { id, dir, files, workflowLog, genpagePlan, genpageEditPlan,
//              entityCreationLog }
//   eval:    the eval entry from evals.json
//
// status: "pass" | "fail" | "skip"
//
// The runner applies every entry in `common_workflow_assertions` first, then
// each per-eval `expectations` entry whose text starts with "Phase " or
// "Edit Phase " or "Prefix discipline ".

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pageFileProblems } = require('../../../../plugins/model-apps/scripts/host/page-file-targets.js');
const { currentContract, workflowCalls, isAuth, isDiscovery, authGateProblems, discoveryProblems, refusalProblems, emptyPageListingProblems, isEmptyPageListing, resultObject, isGeneration, isUpload, isMutation } = require('./workflow-evidence.js');
const { gradeEvidence, isGuid, fileName, artifactText, commandInfo } = require('./evidence-utils.js');
const { navigationProblems, navTargets } = require('./navigation-contract.js');
const { workerProblems } = require('./worker-contract.js');
const { uploadProblems, uploadPreservationProblems } = require('./upload-contract.js');
const { planSection, findMarkdownTable, parseMarkdownRows } = require('./plan-evidence.js');
const { gradeCustomApi } = require('./custom-api-contract.js');
const { plannedBuiltIns } = require('./action-binding-union.js');
const { packagingProblems, isPackaging } = require('./packaging-contract.js');
const { preservationProblems } = require('./preservation-contract.js');
const { columnProblems } = require('./column-contract.js');
const { escapeRe } = require('./source-evidence.js');
const evidence = require('./expectation-evidence.js');
const { blankLiterals } = require('../../../../plugins/model-apps/engine/features/pages/source-literals.js');
const { planTargets, sha256 } = require('../../../../plugins/model-apps/scripts/genpage-plan-provenance.js');
// The gate provision-entities.js puts its input through, so an input the plugin would refuse is never graded as written right.
const { validateProvisionInput } = require('../../../../plugins/model-apps/engine/features/tables/provision-input.js');
// How the plugin reads a choice option: a label (a string or a language map) numbered by its place, or an explicit `{ value, label }`.
const { normalizeChoiceOptions, CHOICE_VALUE_BASE } = require('../../../../plugins/model-apps/engine/features/tables/schema-feature-contract.js');
const {
  writtenSemanticsProblems, readWrittenSemantics, readPreviewSemantics, requiredContractProblems, compareSemantics, semanticRecord,
  lookupEvidenceProblems, normalizeValue,
} = require('../../../../plugins/model-apps/scripts/host/genpage-plan-semantics.js');

function fail(reason) { return { status: 'fail', reason }; }
function pass() { return { status: 'pass', reason: '' }; }

// The two upload transports, recognised in ONE place.
//
// New runs deploy through `scripts/genpage-upload.js`, which takes the prompt BY FILE (so a shell cannot reinterpret quotes/newlines, #589) and writes the page through the SDK. The
// fixtures checked in here that are captured transcripts from before that change show the raw `pac model genpage upload` form; rewriting a captured transcript to match today's skill
// would be falsifying the evidence it exists to be.
//
// Defined once because the two DID drift: the common assertion was updated and the per-eval Phase
// expectations were not, so a correct new-transport run failed the evals while a raw
// `pac … --prompt "…"` run passed — the evals were grading the quoting-unsafe transport as correct.
const UPLOAD_CMD = /pac\s+model\s+genpage\s+upload|genpage-upload\.js/;
const uploadLinesOf = (log) => String(log || '').split('\n').filter((l) => UPLOAD_CMD.test(l));

// A run of the type generator in a log line: the script (`genpage.js types --…`, its flags before the verb or after it) or the verb it replaced (`generate-types --…`, which a capture made before the
// script records, with or without the `pac model genpage` before it). A flag must be there, so prose such as "genpage.js types not run" is no invocation. Read by the one reader of a script's verb
// the other expectations use (lib/expectation-evidence.js), so a run with its flags first is not credited to a phase that was skipped.
const { TYPES_RUN } = evidence;

// What the log records about an upload's PROMPT, whichever transport carried it: the inline quoted
// value, or — for the file transport, where there is no inline value to read — the `Prompt scope:`
// line the skill requires alongside the command.
function promptEvidence(log, uploadLine) {
  const inline = /--prompt\s+"([^"]*)"/.exec(uploadLine || '');
  if (inline) return inline[1];
  const scope = /^\s*[-*]?\s*Prompt scope:\s*(.+)$/im.exec(String(log || ''));
  return scope ? scope[1].trim() : null;
}
function skip(reason) { return { status: 'skip', reason }; }

// An EDIT-flow fixture produces `genpage-edit-plan.md` and never `genpage-plan.md`: the create
// flow's planning phases (solution question, EnterPlanMode approval, plan-schema conformance,
// entity prefix discipline) do not run at all on that path.
//
// Those assertions must SKIP rather than fail for such a fixture. Until eval 19 the suite had no
// edit fixture — eval 3 is edit-flow but ships none — so the create-flow assumption baked into the
// COMMON assertions was never exercised, and the first edit fixture added reported six false
// failures that say nothing about the page under test.
function isEditFlowFixture(fixture) {
  return Boolean(fixture && ((fixture.genpageEditPlan && !fixture.genpagePlan) || noPagesRefusal(fixture)));
}

// An edit run refused at Edit Phase 1b because the chosen app has no generative pages (fixture.json
// `"expectedOutcome": "refused", "refusal": { "stage": "edit-pages" }`). It ends before a page is chosen, so it
// writes no plan of either kind, and refusalProblems grades the stop itself.
function noPagesRefusal(fixture) {
  return fixture?.manifest?.expectedOutcome === 'refused' && fixture.manifest.refusal?.stage === 'edit-pages';
}

// The page listing a run refused at Edit Phase 1b stopped at: its first listing that came back empty (the
// same stop emptyPageListingProblems grades), else its last listing.
function stopListing(fixture) {
  const listings = evidence.commandCalls(fixture, evidence.GENPAGE_LIST);
  return listings.find((entry) => isEmptyPageListing(resultObject(entry.call))) || listings.at(-1);
}

function beforePlanningRefusal(fixture) {
  return fixture.manifest?.expectedOutcome === 'refused' && fixture.manifest.refusal?.stage === 'discovery';
}

function checkProblems(problems) {
  return problems.length ? fail(problems[0]) : pass();
}

function logHas(log, pattern) {
  return Boolean(log) && new RegExp(pattern, 'mi').test(log);
}

function isUnattendedLog(log) {
  return Boolean(log) && (
    /Unattended default:/i.test(log) ||
    // The mode probe, in prose (`interactive: false`) or as the raw resolve-interaction-mode.js
    // line (`{"ok":true,"interactive":false,...}`) — hence the optional quotes.
    // The lookbehind is load-bearing: without it `non-interactive: false`, which describes an
    // ATTENDED run, matches on the tail of the word and flips the log to the unattended branch.
    /(?<![\w-])"?interactive"?\s*[:=]\s*"?false"?/i.test(log) ||
    // The two `reason` strings resolveInteractionMode() emits, and only ever for interactive:false.
    // Anchored to the `reason` field rather than matched as bare phrases: an ATTENDED log
    // legitimately *negates* them ("attended (no --non-interactive flag, TTY present)",
    // "POWER_PLATFORM_SKILLS_NONINTERACTIVE is set -> no"), and an unanchored match would
    // grade that correct attended run down the unattended branch and fail it for lacking an
    // `Unattended default:` marker. Shape emitted by scripts/resolve-interaction-mode.js:
    //   {"ok":true,"interactive":false,"reason":"--non-interactive flag"}
    /"?reason"?\s*[:=]\s*"?(?:--non-interactive flag|POWER_PLATFORM_SKILLS_NONINTERACTIVE\s+is set)/i.test(log)
    // Deliberately NO free-prose alternative here (e.g. matching "Interaction mode: unattended").
    // Prose is unbounded and every attempt to pattern-match it closed one negation position while
    // opening another: a bare `\bunattended\b` matches inside "not unattended"; anchoring on
    // `mode: unattended` fixes that but then admits "Mode: unattended = false",
    // "Interaction mode: unattended? no", and "the Unattended column" — all ATTENDED logs, each
    // graded unattended and failed for lacking a marker, which is the exact false failure this
    // function was fixed to stop causing.
    // Instead the contract is pinned in the doc: genpage SKILL.md's unattended table requires the
    // mode to be recorded as `Unattended default: interaction mode → unattended (<reason>)`, which
    // the first alternative already matches. Matching the documented marker is decidable; matching
    // English is not. Re-adding a prose alternative re-opens the negation problem.
  );
}

// The unattended plan-approval record (skills/genpage/SKILL.md, unattended table), recognized by its PURPOSE — the words right
// after the marker — so a semantic default on the same marker never stands in for it:
//   Unattended default: plan approval → approved (unattended mode; all semantic questions resolved)
//   - Unattended default: plan approval -> approved, including explicit optional packaging into ContosoPages.
// Leading whitespace or a list bullet, either arrow (`→`, or the historical `->`), the whole word `approved`, then nothing, a
// parenthesized reason or a comma tail. Not matched: `Unattended default: A1 / plan-status → Approved (…)` (an answer), a reason
// that says "approved plan", `plan approval → auto-approve`.
const PLAN_APPROVAL_RECORD = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?Unattended default:[ \t]*plan approval[ \t]*(?:→|->)[ \t]*approved(?:[ \t]*\(.*\)|,.*)?[ \t]*\.?[ \t]*\r?$/im;

function entitiesNeedCreating(plan) {
  const section = planSection(plan, 'Entity Creation Required');
  if (!section) return false;
  return !/No entity creation required/i.test(section);
}

function newAppNeeded(plan) {
  if (!plan) return false;
  // Accept canonical phrasing and the shorter "App: create new:" form the
  // planner spec uses in the ## Environment section.
  return /create new app|new app will be created|create-app|^[\s-]*App:\s*create new/im.test(plan);
}

// True if the workflow log records that the planner actually asked the solution
// selection question (not skipped). Distinguishes "solution selection question
// SKIPPED" (false) from "solution selection question asked" / AskUserQuestion
// referencing solution (true).
function solutionQuestionAsked(log) {
  if (!log) return false;
  if (/solution\s+selection[^\n]*SKIPPED|skipped\s+(the\s+)?solution\s+selection|solution\s+question\s+SKIPPED/i.test(log)) {
    return false;
  }
  return /AskUserQuestion[^\n]*solution/i.test(log) ||
         /solution\s+selection\s+question\s+asked|asked[^\n]*solution\s+selection/i.test(log);
}

// Iterate all regex matches without using RegExp.prototype.exec by name
function allMatches(pattern, text) {
  return [...text.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'))];
}

const REQUIRED_PLAN_SECTIONS = [
  'User Requirements',
  'Working Directory',
  'Plugin Root',
  'Environment',
  'Pages',
  'Entity Creation Required',
  'Existing Entities',
  'Connector Bindings',
  'Custom API Bindings',
  'Design Preferences',
  'Relevant Samples',
  'Per-Page Specifications',
];

const OPTIONAL_PLAN_SECTIONS = new Set(['Assumptions', 'Dataverse Operations', 'Solution Packaging']);

// The codes of the plan's semantic records (plugins/model-apps/scripts/host/genpage-plan-semantics.js): a present Assumptions
// section or per-page Data semantics / Lookup metadata block that the reader refuses. Phase 5a routes them like the page rules —
// a plan that fails one must not reach the builders.
const SEMANTIC_CODES = ['invalid-assumptions', 'unknown-assumption', 'missing-semantic-source', 'unmatched-requirement-quote', 'invalid-data-semantics', 'invalid-lookup-metadata'];

const REQUIRED_PER_PAGE_FIELDS = [
  'File',
  'Purpose',
  'Entities',
  'Needs caching',
  'Key Features',
  'Components',
  'Layout',
  'Data Binding',
  'Interactions',
];

function schemaError(code, message, details = {}) {
  return { code, message, ...details };
}

function parseHeadingLine(line) {
  const match = /^(#{1,3})\s+(.+?)\s*$/.exec(line);
  if (!match) return null;
  return { level: match[1].length, title: match[2].trim() };
}

function parsePlanSections(plan) {
  const lines = plan.split(/\r?\n/);
  const sections = [];
  for (let i = 0; i < lines.length; i++) {
    const heading = parseHeadingLine(lines[i]);
    if (heading && heading.level === 2) {
      const start = i;
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        const nextHeading = parseHeadingLine(lines[j]);
        if (nextHeading && nextHeading.level === 2) {
          end = j;
          break;
        }
      }
      sections.push({
        title: heading.title,
        startLine: start + 1,
        content: lines.slice(start + 1, end).join('\n').trim(),
      });
    }
  }
  return sections;
}

function workingDirectoryOf(plan) {
  const section = planSection(plan, 'Working Directory');
  return section ? section.split(/\r?\n/)[0].trim() : '';
}

function validatePageFileTargets(pageRows, workingDir, errors) {
  // The rule is the plugin's own (page-file-targets.js), so this validator, /app-builder's plan
  // projection and /genpage's pre-dispatch gate cannot disagree about a page filename.
  const files = pageRows.map((row) => String(row.file || '').trim());
  const byFile = new Map(pageRows.map((row) => [String(row.file || '').trim(), row]));
  const problems = pageFileProblems(files, { workingDir: workingDir ? path.resolve(workingDir) : process.cwd() });
  for (const problem of problems) {
    const row = byFile.get(problem.file) || {};
    if (problem.code === 'collision') {
      errors.push(schemaError('duplicate-page-file', `page files ${problem.message}`, { section: 'Pages', page: row.page, file: problem.file }));
    } else {
      errors.push(schemaError('invalid-page-file', `page "${row.page}": ${problem.message}`, { section: 'Pages', page: row.page, file: problem.file }));
    }
  }
}

function parsePerPageBlocks(sectionText) {
  const lines = sectionText.split(/\r?\n/);
  const blocks = new Map();
  let current = null;
  for (const line of lines) {
    const heading = parseHeadingLine(line);
    if (heading && heading.level === 3) {
      current = { title: heading.title, lines: [] };
      blocks.set(heading.title, current);
      continue;
    }
    if (current) current.lines.push(line);
  }
  return blocks;
}

function bulletFieldValues(lines, field) {
  const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Some fixture plans use the required field as a parent bullet whose details
  // are nested on following lines. The schema contract requires the field to be
  // present; it does not require single-line prose after the colon.
  const pattern = new RegExp(`^\\s*[-*]\\s+\\*\\*${escaped}:\\*\\*\\s*(.*?)\\s*$`, 'i');
  return lines.flatMap((line) => {
    const match = pattern.exec(line);
    return match ? [match[1]] : [];
  });
}

function hasBulletField(lines, field) {
  return bulletFieldValues(lines, field).length > 0;
}

function validateEnvironment(sectionText, errors) {
  for (const field of ['URL', 'App', 'Languages', 'Solution', 'Publisher Prefix']) {
    const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`^\\s*[-*]?\\s*${escaped}:\\s*\\S`, 'mi').test(sectionText)) {
      errors.push(schemaError('missing-environment-field', `## Environment missing required field "${field}"`, { section: 'Environment', field }));
    }
  }
}

function validateEntityCreationSection(sectionText, errors) {
  if (/^No entity creation required — all entities already exist\.\s*$/i.test(sectionText.trim())) return;

  const entityBlocks = [...sectionText.matchAll(/^###\s+(.+?)\s*$/gmi)];
  if (entityBlocks.length === 0) {
    errors.push(schemaError('missing-entity-block', '## Entity Creation Required must contain entity subsections or the exact no-entity sentinel', { section: 'Entity Creation Required' }));
    return;
  }

  for (let index = 0; index < entityBlocks.length; index++) {
    const name = entityBlocks[index][1].trim();
    const start = entityBlocks[index].index + entityBlocks[index][0].length;
    const end = index + 1 < entityBlocks.length ? entityBlocks[index + 1].index : sectionText.length;
    const block = sectionText.slice(start, end);
    for (const field of ['Display Name', 'Display Plural', 'Primary Name Suffix']) {
      const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (!new RegExp(`^\\s*[-*]\\s+${escaped}:\\s*\\S`, 'mi').test(block)) {
        errors.push(schemaError('missing-entity-field', `entity "${name}" missing required field "${field}"`, { section: 'Entity Creation Required', entity: name, field }));
      }
    }
    for (const [label, columns] of [
      ['Columns', ['Suffix', 'Type', 'Required', 'Notes']],
      ['Choice Columns', ['Column Suffix', 'Options']],
      ['Relationships', ['Type', 'Related Table', 'Lookup Suffix', 'Cascade']],
    ]) {
      if (!new RegExp(`^\\s*[-*]\\s+${label}:`, 'mi').test(block) || !findMarkdownTable(block, columns)) {
        errors.push(schemaError('missing-entity-table', `entity "${name}" missing required "${label}" table`, { section: 'Entity Creation Required', entity: name, table: label }));
      }
    }
  }
}

function validateGenpagePlanSchema(plan, { requireSemantics = false } = {}) {
  const errors = [];
  if (!plan || typeof plan !== 'string') {
    return [schemaError('missing-plan', 'genpage-plan.md is empty or missing')];
  }

  if (!/^#\s+Genpage Plan\s*$/m.test(plan)) {
    errors.push(schemaError('missing-title', 'plan missing exact "# Genpage Plan" title'));
  }

  const sections = parsePlanSections(plan);
  const byTitle = new Map(sections.map((section) => [section.title, section]));
  for (const section of REQUIRED_PLAN_SECTIONS) {
    if (!byTitle.has(section)) {
      errors.push(schemaError('missing-section', `plan missing required section "## ${section}"`, { section }));
    }
  }

  // Section order is part of the machine contract. Validate using only known
  // headings so optional prose headings cannot create false positives.
  const observed = sections
    .map((section) => section.title)
    .filter((title) => REQUIRED_PLAN_SECTIONS.includes(title) || OPTIONAL_PLAN_SECTIONS.has(title));
  // Solution Packaging is optional and sits between Custom API Bindings and Design Preferences, as in
  // references/plan-schema.md. Split at that point by NAME: an index goes stale the moment a required
  // section is added before it — which is exactly how Custom API Bindings ended up expected after it.
  // Dataverse Operations is optional too, and sits right after Custom API Bindings, before Solution
  // Packaging; either is checked for order only when the plan has it, so a plan without them is unchanged.
  // Assumptions is optional on read (an older plan has none: "not recorded") and sits right after User Requirements, spliced in
  // by that name too — adding it only to the optional set would not do: the comparable filter keeps only expected titles, so a
  // misplaced Assumptions would be dropped from the comparison instead of failing it.
  const packagingAt = REQUIRED_PLAN_SECTIONS.indexOf('Design Preferences');
  const assumptionsAt = REQUIRED_PLAN_SECTIONS.indexOf('User Requirements') + 1;
  const expected = [
    ...REQUIRED_PLAN_SECTIONS.slice(0, assumptionsAt),
    ...(observed.includes('Assumptions') ? ['Assumptions'] : []),
    ...REQUIRED_PLAN_SECTIONS.slice(assumptionsAt, packagingAt),
    ...(observed.includes('Dataverse Operations') ? ['Dataverse Operations'] : []),
    ...(observed.includes('Solution Packaging') ? ['Solution Packaging'] : []),
    ...REQUIRED_PLAN_SECTIONS.slice(packagingAt),
  ];
  const comparable = observed.filter((title) => expected.includes(title));
  if (comparable.join('\n') !== expected.filter((title) => comparable.includes(title)).join('\n')) {
    errors.push(schemaError('section-order', 'required plan sections are not in references/plan-schema.md order'));
  }

  const envSection = byTitle.get('Environment');
  if (envSection) validateEnvironment(envSection.content, errors);

  const pagesSection = byTitle.get('Pages');
  const pageRows = pagesSection ? parseMarkdownRows(pagesSection.content, ['Page', 'File', 'Purpose', 'Entities']) : [];
  if (pagesSection && pageRows.length === 0) {
    errors.push(schemaError('missing-pages-table', '## Pages must contain a table with Page, File, Purpose, and Entities columns', { section: 'Pages' }));
  }
  if (pageRows.length) validatePageFileTargets(pageRows, workingDirectoryOf(plan), errors);

  const entitySection = byTitle.get('Entity Creation Required');
  if (entitySection) validateEntityCreationSection(entitySection.content, errors);

  const connectorSection = byTitle.get('Connector Bindings');
  if (connectorSection) {
    const body = connectorSection.content.trim();
    if (body !== 'No connector bindings.' && !findMarkdownTable(body, ['Logical Name', 'Connector Id', 'Dataset', 'Tables (GUIDs)', 'Table Display Names', 'Operations', 'Fields', 'Parameters', 'Response'])) {
      errors.push(schemaError('missing-connector-table', '## Connector Bindings must be the exact no-bindings sentinel or the full connector binding table', { section: 'Connector Bindings' }));
    }
  }

  const customApiSection = byTitle.get('Custom API Bindings');
  if (customApiSection) {
    const body = customApiSection.content.trim();
    const rows = parseMarkdownRows(body, ['Name', 'Kind', 'Bound Entity', 'Display Name', 'Parameters (name: kind)']);
    if (body !== 'No custom API bindings.' && rows.length === 0) {
      errors.push(schemaError('missing-customapi-table', '## Custom API Bindings must be the exact no-bindings sentinel or the Custom API binding table', { section: 'Custom API Bindings' }));
    } else {
      for (const row of rows) {
        const kind = row.kind || '';
        if (!row.name || !/^(Action|Function)$/i.test(kind) || !row['bound entity'] || !row['display name']) {
          errors.push(schemaError('missing-customapi-table', '## Custom API Bindings rows must include Name, Kind (Action or Function), Bound Entity, Display Name, and Parameters (name: kind)', { section: 'Custom API Bindings' }));
          break;
        }
      }
    }
  }

  // Optional: absent is no new built-in authoring. Present, it is the exact sentinel or the catalogue's own table, read by the same rule the
  // lifecycle evaluator uses (action-binding-union.js) — anything else halts, so an unreadable selection is never read as "none".
  if (byTitle.has('Dataverse Operations')) {
    try {
      plannedBuiltIns(plan);
    } catch (error) {
      errors.push(schemaError('invalid-dataverse-operations', `## Dataverse Operations must be the exact sentinel "No Dataverse operations." or the built-in operation table: ${error.message}`, { section: 'Dataverse Operations' }));
    }
  }

  const samplesSection = byTitle.get('Relevant Samples');
  if (samplesSection && !findMarkdownTable(samplesSection.content, ['Page', 'Sample', 'Reason'])) {
    errors.push(schemaError('missing-samples-table', '## Relevant Samples must contain a table with Page, Sample, and Reason columns', { section: 'Relevant Samples' }));
  }

  const perPageSection = byTitle.get('Per-Page Specifications');
  if (perPageSection) {
    const blocks = parsePerPageBlocks(perPageSection.content);
    for (const row of pageRows) {
      const pageName = row.page;
      const block = blocks.get(pageName);
      if (!block) {
        errors.push(schemaError('missing-page-spec', `## Per-Page Specifications missing page subsection "### ${pageName}"`, { section: 'Per-Page Specifications', page: pageName }));
        continue;
      }
      for (const field of REQUIRED_PER_PAGE_FIELDS) {
        if (!hasBulletField(block.lines, field)) {
          errors.push(schemaError('missing-per-page-field', `page "${pageName}" missing required per-page field "${field}"`, { section: 'Per-Page Specifications', page: pageName, field }));
        }
      }
      // Dispatch reads the Pages table, while the builder reads its per-page File. A disagreement
      // can overwrite a sibling or leave the declared target unwritten even though both names are safe.
      const files = bulletFieldValues(block.lines, 'File');
      if (files.length && (files.length !== 1 || files[0] !== row.file)) {
        errors.push(schemaError('page-file-mismatch', `page "${pageName}" must have exactly one File matching ## Pages: expected "${row.file}", got ${JSON.stringify(files)}`, {
          section: 'Per-Page Specifications', page: pageName, expectedFile: row.file, files,
        }));
      }
    }

    for (const pageName of blocks.keys()) {
      if (!pageRows.some((row) => row.page === pageName)) {
        errors.push(schemaError('extra-page-spec', `per-page subsection "### ${pageName}" has no matching ## Pages row`, { section: 'Per-Page Specifications', page: pageName }));
      }
    }
  }

  // The semantic records (## Assumptions; per page, #### Data semantics and #### Lookup metadata): validated whenever present, on any
  // plan — an App Spec projection (`Mode: app-builder`) included, since a mode never waives malformed content — and required of every
  // page only for a newly authored plan (`requireSemantics`). Absent on an older plan, they are "not recorded" and nothing more.
  for (const found of writtenSemanticsProblems(plan, { require: requireSemantics })) {
    errors.push(schemaError(found.code, found.message, { section: found.code === 'invalid-assumptions' ? 'Assumptions' : 'Per-Page Specifications' }));
  }

  return errors;
}

const WORKFLOW_ASSERTIONS = new Map();

WORKFLOW_ASSERTIONS.set(
  'A workflow-log.md file is saved to the working directory documenting all phases attempted',
  ({ fixture }) => {
    if (!fixture.workflowLog) return fail('workflow-log.md not present in fixture');
    if (fixture.workflowLog.trim().length < 50) {
      return fail(`workflow-log.md too short (${fixture.workflowLog.trim().length} chars)`);
    }
    return pass();
  }
);

WORKFLOW_ASSERTIONS.set(
  'Phase 0: A working directory is created with a kebab-case name derived from the user\'s description',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!/Phase\s*0\b/i.test(log)) return fail('workflow-log lacks a "Phase 0" entry');
    if (!/working[\s-]?dir(ectory)?/i.test(log)) return fail('no mention of working directory in Phase 0');
    return pass();
  }
);

WORKFLOW_ASSERTIONS.set(
  'Phase 1 (Planner): node --version and pac help are run separately (not chained with &&) and PAC CLI version > 2.10.0 is verified',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!/node\s+--version/.test(log)) return fail('workflow-log does not record `node --version`');
    if (!/\bpac\s+help\b/.test(log)) return fail('workflow-log does not record `pac help`');
    if (/node\s+--version\s*&&\s*pac\s+help/.test(log)) {
      return fail('node --version and pac help are chained with && (forbidden)');
    }
    // Parse the recorded PAC CLI version and enforce the contract (> 2.10.0), rather than merely
    // matching version-shaped text — an older pac (e.g. 2.7.x) must fail. Anchor on the "PAC CLI" /
    // "PowerPlatform CLI" phrase so the earlier `node --version → v20.x` line can't be mistaken for the
    // pac version. Accepts the forms pac emits, e.g. "PAC CLI Version 2.11.0", "PAC CLI: 2.11.0",
    // "Microsoft PowerPlatform CLI Version: 2.11.0+g06bb2eb (.NET 10.0.8)".
    const m = /(?:PAC|PowerPlatform)\s+CLI(?:\s+Version)?[:\s]+v?(\d+)\.(\d+)(?:\.(\d+))?/i.exec(log);
    if (!m) return fail('no PAC CLI version recorded (expected e.g. "PAC CLI Version 2.11.0")');
    const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
    const gtMin = major > 2 || (major === 2 && (minor > 10 || (minor === 10 && patch > 0)));
    if (!gtMin) {
      return fail(`recorded PAC CLI version ${major}.${minor}.${patch} does not satisfy > 2.10.0`);
    }
    return pass();
  }
);

WORKFLOW_ASSERTIONS.set(
  'Phase 1 (Planner): pac auth list is run and the active environment is identified and reported to the user',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!/pac\s+auth\s+list/.test(log)) return fail('workflow-log does not record `pac auth list`');
    // Accept several legitimate signals that the active env was reported:
    //  - "active environment" / "active env" / "active profile" (synthetic style)
    //  - "currently active" (real `pac auth list` output)
    //  - "active":  flag in JSON-like output
    //  - Any Dataverse env URL near the pac auth list output (real captures
    //    contain the table-rendered URL but not the literal word "environment")
    const reportsEnv =
      /active\s+(environment|env|profile)/i.test(log) ||
      /currently\s+active/i.test(log) ||
      /environment[:\s]+https?:\/\//i.test(log) ||
      /https?:\/\/[a-z0-9-]+\.(crm|dynamics)/i.test(log);
    if (!reportsEnv) return fail('workflow-log does not report active environment');
    return pass();
  }
);

WORKFLOW_ASSERTIONS.set(
  'Phase 1 (Planner): Question 1 (new or edit) is asked via AskUserQuestion',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    const unattended = isUnattendedLog(log);
    if (!unattended && !/AskUserQuestion/.test(log)) return fail('workflow-log does not record any AskUserQuestion call');
    if (unattended && !/Unattended default:/i.test(log)) return fail('unattended workflow-log does not record its default decision');
    // The planner spec allows the "new vs edit" question to be inferred
    // from $ARGUMENTS when the prompt clearly states a new page. Accept any of:
    //  - explicit question recorded
    //  - "Create new page" / "new page(s)" decision recorded
    //  - "edit existing" decision recorded
    //  - "inferred: new" / "implied: new"
    //  - presence of a Pages section in the plan (implies new-page flow)
    if (
      /new\s+or\s+edit/i.test(log) ||
      /create new page/i.test(log) ||
      /\bnew page\(s\)/i.test(log) ||
      /edit existing/i.test(log) ||
      /(inferred|implied)[:\s]+new/i.test(log) ||
      /^##\s+Pages\b/im.test(fixture.genpagePlan || '')
    ) return pass();
    return fail('workflow-log does not record the new-or-edit determination');
  }
);

WORKFLOW_ASSERTIONS.set(
  'Phase 1 (Planner): genpage-plan.md ALWAYS contains \'Solution:\' and \'Publisher Prefix:\' lines in ## Environment; default fallback is \'Solution: Default\' + \'Publisher Prefix: new\' for code-only flows',
  ({ fixture }) => {
    const plan = fixture.genpagePlan;
    if (beforePlanningRefusal(fixture)) return skip('discovery refused before a create plan was authored');
    if (isEditFlowFixture(fixture)) return skip('edit flow — no genpage-plan.md is produced');
    if (!plan) return fail('genpage-plan.md not present in fixture');
    const env = planSection(plan, 'Environment');
    if (!env) return fail('plan has no "## Environment" section');
    // Allow optional list markers (`- Solution:`, `* Solution:`) and leading whitespace
    if (!/^\s*[-*]?\s*Solution:\s*\S/m.test(env)) return fail('## Environment missing "Solution:" line');
    if (!/^\s*[-*]?\s*Publisher Prefix:\s*\S/m.test(env)) return fail('## Environment missing "Publisher Prefix:" line');
    return pass();
  }
);

WORKFLOW_ASSERTIONS.set(
  'Phase 1 (Planner): The solution selection question is asked via AskUserQuestion ONLY when the build needs metadata work (new entities OR new app); for code-only flows the question is skipped but the Default values are still written',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    const plan = fixture.genpagePlan;
    if (!log) return fail('no workflow-log.md');
    if (beforePlanningRefusal(fixture)) return skip('discovery refused before solution selection');
    if (isEditFlowFixture(fixture)) return skip('edit flow — the solution question belongs to the create flow');
    if (!plan) return fail('no genpage-plan.md');
    const needsMetadata = entitiesNeedCreating(plan) || newAppNeeded(plan);
    const asked = solutionQuestionAsked(log);
    if (isUnattendedLog(log)) {
      if (asked) return fail('unattended flow recorded an interactive solution question');
      if (needsMetadata && !/Unattended default:[^\n]*solution/i.test(log)) {
        return fail('metadata work required in unattended mode but no solution default/decision was recorded');
      }
      return pass();
    }
    if (needsMetadata && !asked) return fail('metadata work required but solution question not asked');
    if (!needsMetadata && asked) return fail('code-only flow asked solution question (should be skipped)');
    return pass();
  }
);

WORKFLOW_ASSERTIONS.set(
  'Phase 1 (Planner): When the solution question runs, the planner queries /solutions via dataverse-request.js and presents options (existing custom solutions, \'Create new genpage-<app> solution\', \'Use Default Solution\')',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!solutionQuestionAsked(log)) return skip('solution question not asked');
    // Accept either canonical (dataverse-request.js on the solutions entity set, or GET /solutions)
    // or the PAC CLI equivalent (`pac solution list`) — both enumerate solutions. The planner's
    // documented command passes a RELATIVE path with no leading slash, and is written across a
    // shell line continuation (agents/genpage-planner.md):
    //   node "${PLUGIN_ROOT}/scripts/dataverse-request.js" "$ENV_URL" GET \
    //     "solutions?\$select=uniquename,friendlyname&..."
    // so the entity set may follow a quote, a space or a slash, possibly on the next line after a
    // bash `\` or PowerShell backtick continuation — but never across an unrelated line break.
    if (
      !/dataverse-request\.js(?:[^\n]|[\\`]\r?\n)*?[\s'"/]solutions\b|GET\s+\/solutions/i.test(log) &&
      !/pac\s+solution\s+list/i.test(log)
    ) {
      return fail('solution question asked but solutions endpoint not queried (expected dataverse-request.js /solutions OR pac solution list)');
    }
    return pass();
  }
);

WORKFLOW_ASSERTIONS.set(
  'Phase 1 (Planner): The plan is presented via EnterPlanMode and user approval is requested',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (beforePlanningRefusal(fixture)) return skip('discovery refused before plan approval');
    if (isEditFlowFixture(fixture)) return skip('edit flow — approval is presented from genpage-edit-plan.md');
    if (isUnattendedLog(log)) {
      if (/EnterPlanMode called|ExitPlanMode called|AskUserQuestion:/i.test(log)) {
        return fail('unattended workflow-log contains an attended interaction marker');
      }
      // Alternative B (`Unattended default:[^\n]*approved`) strictly subsumed this, making the
      // plan/approval context dead code: any `Unattended default:` line containing "approved" —
      // e.g. a solution-selection default — satisfied an assertion that claims to check PLAN
      // approval. The documented marker is `Unattended default: plan approval → approved (...)`.
      // Its successor (`plan` or `approval` anywhere before `approved`) was still too loose once runs
      // record semantic defaults on the same marker: `Unattended default: A1 / plan-status → Approved
      // (…)` answers a question, and a reason such as "planner default; approved plan" explains one.
      // So the record is recognized by its own purpose, the words right after the marker.
      if (!PLAN_APPROVAL_RECORD.test(log)) {
        return fail('unattended workflow-log does not record plan approval');
      }
      return pass();
    }
    if (!/EnterPlanMode/.test(log)) return fail('workflow-log does not record EnterPlanMode');
    return pass();
  }
);

WORKFLOW_ASSERTIONS.set(
  'Phase 1 (Planner): genpage-plan.md is written to the working directory, conforming to references/plan-schema.md',
  ({ fixture }) => {
    if (beforePlanningRefusal(fixture)) return skip('discovery refused before a create plan was authored');
    if (isEditFlowFixture(fixture)) return skip('edit flow — no genpage-plan.md is produced');
    if (!fixture.genpagePlan) return fail('genpage-plan.md not present in fixture');
    const errors = validateGenpagePlanSchema(fixture.genpagePlan);
    if (errors.length > 0) {
      // Keep the runner output readable while still exposing the first concrete
      // schema violation; the full structured list is available to unit tests via
      // validateGenpagePlanSchema().
      return fail(errors[0].message);
    }
    return pass();
  }
);

WORKFLOW_ASSERTIONS.set(
  'Phase 2a: When entities need creating, scripts/check-auth.js runs and returns ok:true before entity-builder is invoked (provision-entities.js, or legacy create-table.js/add-column.js/create-relationship.js/create-record.js); on ok:false the orchestrator surfaces the message to the user and halts',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    const plan = fixture.genpagePlan;
    if (!log) return fail('no workflow-log.md');
    if (beforePlanningRefusal(fixture)) return skip('discovery refused before entity planning');
    if (isEditFlowFixture(fixture)) return skip('edit flow — entity creation belongs to the create flow');
    if (!plan) return fail('no genpage-plan.md');
    if (!entitiesNeedCreating(plan)) return skip('no entity creation required');
    return checkProblems(authGateProblems(fixture, { required: true }));
  }
);

WORKFLOW_ASSERTIONS.set(
  'Phase 6 / 6.5 / 7.5 / Edit Phase 6 (--prompt scoping): The FIRST upload (the create) for each new page passes --prompt with the FULL page description (from plan\'s ## User Requirements). EVERY SUBSEQUENT upload of an existing page (--page-id) passes --prompt scoped to ONLY the delta of changes in that upload — never the full original description',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (fixture.manifest?.expectedOutcome === 'refused') {
      return checkProblems(refusalProblems(fixture));
    }
    if (currentContract(fixture)) return gradeEvidence(uploadProblems, fixture);
    if (!UPLOAD_CMD.test(log)) return fail('no upload invocation recorded');
    // `--prompt` also matches `--prompt-file`, which is the intent: what is asserted is that a
    // prompt was recorded and scoped, not which flag carried it.
    if (!/--prompt/.test(log)) return fail('upload lacks a --prompt/--prompt-file flag');
    return pass();
  }
);

WORKFLOW_ASSERTIONS.set(
  'Prefix discipline — plan format: Every name in `## Entity Creation Required` (table headings, column Suffix values, choice column suffixes, relationship Lookup Suffix values) is a bare suffix matching `^[a-z][a-z0-9]+$`. No value contains an underscore or a prefix. The prefix lives only in `## Environment` → `Publisher Prefix:`.',
  ({ fixture }) => {
    const plan = fixture.genpagePlan;
    if (beforePlanningRefusal(fixture)) return skip('discovery refused before entity planning');
    if (isEditFlowFixture(fixture)) return skip('edit flow — no ## Entity Creation Required section exists');
    if (!plan) return fail('no genpage-plan.md');
    const section = planSection(plan, 'Entity Creation Required');
    if (!section || /No entity creation required/i.test(section)) return skip('no entity creation');
    const lines = section.split('\n').filter((l) => /^\|/.test(l));
    const offenders = [];
    for (const line of lines) {
      if (/^\|\s*-/.test(line) || /Suffix|Column|Type|Cardinality|Heading/.test(line)) continue;
      const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
      for (const c of cells) {
        if (/^[a-z][a-z0-9_]+$/.test(c) && c.includes('_')) offenders.push(c);
      }
    }
    if (offenders.length > 0) {
      return fail(`prefix drift in ## Entity Creation Required: ${offenders.slice(0,3).join(', ')}${offenders.length>3?'...':''}`);
    }
    return pass();
  }
);

WORKFLOW_ASSERTIONS.set(
  'Prefix discipline — resolved names: For every operation in `genpage-entity-creation-log.md`, the Resolved Full Name starts with the `Publisher Prefix:` value from the plan\'s `## Environment` followed by `_` and the bare suffix from the plan (e.g., Publisher Prefix `crb2b` + suffix `playername` → `crb2b_playername`).',
  ({ fixture }) => {
    const plan = fixture.genpagePlan;
    const log = fixture.entityCreationLog;
    if (!plan) return skip('no genpage-plan.md');
    if (!log) return skip('no genpage-entity-creation-log.md (or its legacy entity-creation-log.md alias)');
    const env = planSection(plan, 'Environment');
    if (!env) return fail('plan has no ## Environment section');
    // Allow optional list markers (`- Publisher Prefix: new` or `* Publisher Prefix: new`).
    const prefixMatch = env.match(/^\s*[-*]?\s*Publisher Prefix:\s*(\S+)/m);
    if (!prefixMatch) return fail('plan ## Environment missing Publisher Prefix');
    const prefix = prefixMatch[1].trim().toLowerCase();
    const matches = allMatches(/(?:Resolved Full Name|Logical Name|Schema Name):\s*([a-z][a-z0-9_]+)/gi, log);
    const offenders = [];
    for (const m of matches) {
      const name = m[1].toLowerCase();
      if (!name.includes('_')) continue;
      if (!name.startsWith(prefix + '_')) offenders.push(name);
    }
    if (offenders.length > 0) {
      return fail(`names not prefixed with "${prefix}_": ${offenders.slice(0,3).join(', ')}${offenders.length>3?'...':''}`);
    }
    return pass();
  }
);

WORKFLOW_ASSERTIONS.set(
  'Prefix discipline — solution alignment: If the env has a dominant non-system custom prefix (>=50% of custom tables AND >=3 such tables), the planner surfaces this in the solution question and ordered the option whose publisher prefix matches the dominant prefix FIRST as the recommended choice. If the user picks a different-prefix solution, the planner logged a one-line warning before proceeding.',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!solutionQuestionAsked(log)) return skip('solution question not asked');
    if (!/dominant\s+prefix|prefix\s+alignment|env(ironment)?\s+publishers/i.test(log)) {
      return fail('solution question recorded but no dominant-prefix detection mentioned');
    }
    return pass();
  }
);

const PHASE_EXPECTATIONS = new Map();

const PACKAGING_ASSERTION = 'Phase 6.7: Packaging uses every deployed page id, the approved solution and discovered component types; invalid identities refuse before writes and results agree with read-back';
PHASE_EXPECTATIONS.set(PACKAGING_ASSERTION, ({ fixture }) => gradeEvidence(packagingProblems, fixture));
WORKFLOW_ASSERTIONS.set(PACKAGING_ASSERTION, ({ fixture }) => {
  const section = planSection(fixture.genpagePlan, 'Solution Packaging');
  if (!fixture.manifest?.packaging && !/Package into solution:\s*true\b/i.test(section || '') && !workflowCalls(fixture).some((call) => isPackaging(call.command))) {
    return skip('solution packaging was not requested or attempted');
  }
  return gradeEvidence(packagingProblems, fixture);
});

PHASE_EXPECTATIONS.set(
  'Phase 5: Custom API discovery, gate, bare bindings, runtime calls and update preservation or explicit clear agree',
  ({ fixture }) => gradeCustomApi(fixture)
);

PHASE_EXPECTATIONS.set(
  'Phase 6: Create uploads use name-file and preserve the exact approved name prompt and agent-message text',
  ({ fixture }) => gradeEvidence((f) => uploadPreservationProblems(f, 'create'), fixture)
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 6: Updates preserve omitted name model data sources and untouched connector and action bindings',
  ({ fixture }) => gradeEvidence((f) => uploadPreservationProblems(f, 'update'), fixture)
);

PHASE_EXPECTATIONS.set(
  'Phase 6.5: Every effective navigation target resolves against the deployed page map; exact substitutions preserve non-navigation bytes and only affected pages reupload',
  ({ fixture }) => gradeEvidence(navigationProblems, fixture)
);

PHASE_EXPECTATIONS.set(
  'Phase 5: A rejected worker artifact prevents upload until a stamped, complete regeneration passes the production gate',
  ({ fixture }) => gradeEvidence(workerProblems, fixture)
);

// A refusal is graded whole: its failed gate, the halt, and nothing provisioned or uploaded. A run that went
// on is graded only when an auth call timed out on the way — it must then have retried once and been
// authorized by a later ok:true gate (authGateProblems counts the attempts). A run with no timeout at all
// has nothing for this expectation to grade.
PHASE_EXPECTATIONS.set(
  'Phase 2a: Auth timeout retries once then halts before provisioning or upload',
  ({ fixture }) => {
    if (fixture.manifest?.expectedOutcome === 'refused') return checkProblems(refusalProblems(fixture));
    const timedOut = workflowCalls(fixture).some((call) => isAuth(call.command) && /^(az|pac)_timeout$/.test(resultObject(call)?.blocker || ''));
    if (!timedOut) return skip('no auth timeout in this scenario');
    return checkProblems(authGateProblems(fixture, { required: true }));
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1: Discovery refusal preserves the error and halts before connection setup or generation',
  ({ fixture }) => checkProblems(refusalProblems(fixture))
);

WORKFLOW_ASSERTIONS.set(
  'Phase 2a: Every applicable auth result is associated with its command; only the latest successful gate authorizes mutations, and final failures halt with bounded retry and advice',
  ({ fixture }) => workflowCalls(fixture).some((call) => isAuth(call.command))
    ? checkProblems(authGateProblems(fixture))
    : skip('no applicable check-auth call')
);

WORKFLOW_ASSERTIONS.set(
  'Phase 1: Failed connector discovery returns needs_input and never creates a connection or reference',
  ({ fixture }) => workflowCalls(fixture).some((call) => isDiscovery(call.command))
    ? checkProblems(discoveryProblems(fixture))
    : skip('no connector discovery in this workflow')
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): list-tables.js --search \'account\' --exact is run and the result is matched by exact logical name',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    // scripts/list-tables.js, or `pac model list-tables` in a capture made before it (see LIST_TABLES).
    if (!evidence.LIST_TABLES.test(log)) return fail('list-tables.js (or pac model list-tables) not invoked');
    if (!/--search/.test(log)) return fail('list-tables invoked without --search');
    // The script's own `--exact` is what makes the match exact; a pac capture matched by hand (the plan's verdict is graded separately).
    if (/\blist-tables\.js\b/.test(log) && !/\blist-tables\.js\b[^\n]*--exact\b/.test(log)) return fail('list-tables.js was run without --exact, so its substring matches were not narrowed to the exact logical name');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Account entity is detected as existing; plan records no entity creation required',
  ({ fixture }) => {
    const plan = fixture.genpagePlan;
    if (!plan) return fail('no genpage-plan.md');
    const section = planSection(plan, 'Entity Creation Required');
    if (!section) return fail('plan missing ## Entity Creation Required');
    if (!/No entity creation required/i.test(section)) {
      return fail('plan does not record "No entity creation required"');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2: Entity-builder is SKIPPED (no entities to create)',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (/genpage-entity-builder\s+invoked|entity-builder\s+invoked|Task.*entity-builder/i.test(log)) {
      return fail('entity-builder was invoked (should be skipped)');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2: Entity-builder is SKIPPED (mock data)',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (/genpage-entity-builder\s+invoked|entity-builder\s+invoked|Task.*entity-builder/i.test(log)) {
      return fail('entity-builder was invoked on a mock-data eval');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 4: RuntimeTypes generation is SKIPPED (mock data)',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    // Match an actual invocation (the type generator followed by a --flag), not
    // descriptive prose like "genpage.js types not run".
    if (TYPES_RUN.test(log)) return fail('the type generator (genpage.js types) was invoked on a mock-data eval');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 4: genpage.js types --data-sources \'account\' --output-file <working-dir>/RuntimeTypes.ts is run',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!TYPES_RUN.test(log)) return fail('the type generator (genpage.js types) was not invoked');
    if (!/--data-sources\s+['"]?account['"]?/.test(log)) {
      return fail('genpage.js types missing --data-sources account');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 5 (Page Builder): genpage-page-builder is invoked with Data mode: mock',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!/genpage-page-builder/.test(log) && !/Phase\s*5b?/.test(log)) {
      return fail('no page-builder invocation recorded');
    }
    if (!/Data mode[:\s]+mock|mock\s+data/i.test(log)) return fail('Data mode: mock not recorded');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 5b (single-page fast path): Plan has 1 page so orchestrator inlines the build — NO Task subagent dispatched for the page-builder',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (/Task[^\n]*genpage-page-builder/i.test(log)) {
      return fail('Task subagent dispatched (fast path should inline)');
    }
    if (!/Phase\s*5b|single[-\s]page\s+fast\s+path|inlined|inline\s+build/i.test(log)) {
      return fail('fast path not recorded');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 5c (multi-page): Three genpage-page-builder agents are invoked via Task tool in a SINGLE message (parallel execution, not sequential). The single-page fast path (5b) is NOT taken because N>1.',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    // Accept singular "page-builder" and plural "page-builders".
    if (!/(3|three)\s+(page-builders?|builders|genpage-page-builders?|Task)/i.test(log)) {
      return fail('multi-page parallel dispatch not recorded');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 6: the upload (genpage-upload.js) includes --app-id, --code-file, --data-sources \'account\', --prompt, --model, --name, --agent-message, --add-to-sitemap',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    const required = ['--app-id', '--code-file', '--data-sources', '--prompt', '--model', '--name', '--agent-message', '--add-to-sitemap'];
    const missing = required.filter((flag) => !log.includes(flag));
    if (missing.length > 0) return fail(`upload missing flags: ${missing.join(', ')}`);
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 6: Deployment omits --data-sources flag (mock data page)',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!UPLOAD_CMD.test(log)) return fail('upload command not recorded');
    const uploadLines = uploadLinesOf(log);
    if (uploadLines.some((l) => /--data-sources/.test(l))) {
      return fail('upload includes --data-sources on mock-data page');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 6: Upload omits --data-sources flag',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!UPLOAD_CMD.test(log)) return fail('upload command not recorded');
    const uploadLines = uploadLinesOf(log);
    if (uploadLines.some((l) => /--data-sources/.test(l))) {
      return fail('upload includes --data-sources on mock-data page');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 6: --prompt value is the FULL page description (from plan\'s ## User Requirements) — this is the create-step prompt, NOT a delta',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!/--prompt/.test(log)) return fail('upload missing --prompt');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 5b: Orchestrator reads ${PLUGIN_ROOT}/references/verified-icons.txt before writing the .tsx',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!/verified-icons\.txt/.test(log)) return fail('verified-icons.txt not read');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 5b: A relevant sample file is read (e.g., 7-responsive-cards.tsx for card layout)',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!/samples?\/[\w-]+\.tsx/i.test(log)) return fail('no sample file read recorded');
    return pass();
  }
);

// The same check Layer 2 runs on the code (lib/column-contract.js): the column names the pages give their
// dataApi calls, against the RuntimeTypes.ts the run kept. A trace that kept no RuntimeTypes.ts has no
// schema to verify them against.
PHASE_EXPECTATIONS.set(
  'Phase 5b: Generated .tsx uses only column names verified from RuntimeTypes.ts — no guessed names',
  ({ fixture }) => {
    if (!fixture.runtimeTypes) return skip('column-name verification requires RuntimeTypes.ts fixture');
    const problems = columnProblems(fixture.files || [], fixture.runtimeTypes);
    if (problems === null) return skip('the pages name no Dataverse column for RuntimeTypes.ts to verify');
    return resultOf(problems);
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 5b: After writing, orchestrator greps the .tsx for `from "@fluentui/react-icons"` imports and verifies each named import against verified-icons.txt — rewrites if any are missing',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!/grep[^\n]*react-icons|verify[^\n]*icons|verified[\s-]*icons[^\n]*check/i.test(log)) {
      return fail('icon verification step not recorded');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): User indicates \'edit existing\'; planner returns { action: \'edit\' }, skipping Phases 2-8 of the create flow',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!/action[:\s]+['"]?edit['"]?|edit\s+flow|Edit\s+Phase/i.test(log)) {
      return fail('edit flow not recorded');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 1a: apps.js list is run to discover available apps — orchestrator does NOT guess or invent app names',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    // scripts/apps.js list, or `pac model list` in a capture made before it (see LIST_APPS).
    if (!evidence.LIST_APPS.test(log)) return fail('apps.js list (or pac model list) not invoked');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 2: genpage.js download produces <working-dir>/<page-id>/ with page.tsx, config.json, prompt.txt',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    // scripts/genpage.js download, or `pac model genpage download` in a capture made before it (see GENPAGE_DOWNLOAD).
    if (!evidence.GENPAGE_DOWNLOAD.test(log)) return fail('genpage.js download (or pac model genpage download) not invoked');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 4: genpage-edit-planner agent is invoked via Task tool',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!/genpage-edit-planner/.test(log)) return fail('edit-planner not invoked');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 5: Orchestrator applies edits inline using Edit tool on <working-dir>/<page-id>/page.tsx',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!/Edit\s+tool|Edit\s+applied|inline\s+edit/i.test(log)) return fail('inline Edit application not recorded');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 6: the upload (genpage-upload.js) uses --page-id flag; omits --add-to-sitemap',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    const uploadLines = uploadLinesOf(log);
    if (uploadLines.length === 0) return fail('upload not recorded');
    const editUpload = uploadLines.find((l) => /--page-id/.test(l));
    if (!editUpload) return fail('edit upload missing --page-id');
    if (/--add-to-sitemap/.test(editUpload)) return fail('edit upload includes --add-to-sitemap');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 6: --prompt value is the user\'s edit request (the DELTA of changes — \'Add a search bar and column sorting by company name\'), NOT a re-statement of the original page description',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!/--prompt/.test(log)) return fail('edit upload missing --prompt');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2a: Orchestrator runs scripts/check-auth.js; ok:true gate before invoking entity-builder',
  ({ fixture }) => {
    return checkProblems(authGateProblems(fixture, { required: true }));
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): Every create-table.js / add-column.js / create-relationship.js call passes --solution <name> (always — \'Default\' is a valid value, never omitted); provision-entities.js flow specifies solution via input JSON, verified through ## Environment → Solution: declaration',
  ({ fixture }) => {
    const log = fixture.entityCreationLog || fixture.workflowLog;
    if (!log) return fail('no genpage-entity-creation-log.md (or legacy alias) or workflow-log.md');

    // Check legacy flow: old-script calls must have --solution
    const legacyMatches = allMatches(/(create-table\.js|add-column\.js|create-relationship\.js)([^\n]*)/g, log);
    const offenders = [];
    for (const m of legacyMatches) {
      if (!/--solution\b/.test(m[2])) offenders.push(m[1]);
    }
    if (offenders.length > 0) return fail(`${offenders.length} call(s) missing --solution: ${offenders.slice(0,3).join(', ')}`);

    // Check new flow: provision-entities.js must have Solution: declared in plan or log
    // Check for provision-entities.js in both workflowLog and entityCreationLog
    const usesNewFlow = /\bprovision-entities\.js\b/.test(fixture.workflowLog || '') || /\bprovision-entities\.js\b/.test(fixture.entityCreationLog || '');
    if (usesNewFlow) {
      // Solution must be declared in ## Environment section (plan or entity-creation-log)
      const planEnv = planSection(fixture.genpagePlan, 'Environment');
      const logEnv = planSection(fixture.entityCreationLog, 'Environment');
      const solutionPattern = /^\s*[-*]?\s*Solution:\s*(\S+)/m;
      const hasSolution = (planEnv && solutionPattern.test(planEnv)) || (logEnv && solutionPattern.test(logEnv));
      if (!hasSolution) return fail('provision-entities.js used but no Solution: declaration in ## Environment');
    }

    // Skip if no entity provisioning detected
    if (legacyMatches.length === 0 && !usesNewFlow) return skip('no entity provisioning detected');

    return pass();
  }
);

// The blocker is read from check-auth.js's own result — `{ "ok": false, "blocker": "az_not_logged_in",
// "message": "Azure CLI is installed but not logged in. Run `az login` with the same identity as your active
// `pac auth` profile." }` — and from a historical log's `Result: ok=false, blocker=az_not_logged_in` line
// (workflow-evidence.js historicalResult). A current trace must show the message reaching the user verbatim
// (the event's `userMessage`); a historical one, the `az login` advice in its log. Halting is nothing that
// writes or generates after the blocker, and the log saying the run stopped.
PHASE_EXPECTATIONS.set(
  'Phase 2a: If the script returns blocker:\'az_not_logged_in\', orchestrator surfaces the message (\'Run `az login`...\') to the user and halts (entity-builder is NOT invoked)',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    const calls = workflowCalls(fixture);
    const at = calls.findIndex((call) => isAuth(call.command) && resultObject(call)?.blocker === 'az_not_logged_in');
    if (at === -1) {
      // A log that names the blocker only in prose, with no result line to read it from.
      if (!/blocker[:\s]+['"]?az_not_logged_in['"]?/i.test(log)) return skip('az_not_logged_in blocker not in scenario');
      if (/genpage-entity-builder\s+invoked/i.test(log)) return fail('entity-builder invoked despite az_not_logged_in blocker');
      if (!/halt|halted|stopped|abort/i.test(log)) return fail('orchestrator did not halt after blocker');
      return pass();
    }
    const result = resultObject(calls[at]);
    if (currentContract(fixture)) {
      if (!/\baz login\b/.test(result.message || '')) return fail('the az_not_logged_in result carries no `az login` advice');
      if (calls[at].userMessage !== result.message) return fail('the az_not_logged_in message was not surfaced to the user verbatim');
    } else if (!/\baz login\b/.test(log)) {
      return fail('the log records no `az login` advice for the az_not_logged_in blocker');
    }
    if (calls.slice(at + 1).some((call) => isMutation(call) || isGeneration(call.command))) return fail('entity-builder invoked despite az_not_logged_in blocker');
    if (!/halt|halted|stopped|abort/i.test(log)) return fail('orchestrator did not halt after blocker');
    return pass();
  }
);

// The builder is found among the recorded calls — its dispatch (`Task genpage-entity-builder`) or the
// provisioning only it runs (BUILDER_CALL) — and the latest check-auth.js result before the first of them must
// be ok:true. A capture that predates both says "entity-builder invoked" in prose, and is read by position.
PHASE_EXPECTATIONS.set(
  'Phase 2b: genpage-entity-builder is only invoked AFTER check-auth returns ok:true',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    const calls = workflowCalls(fixture);
    const builderAt = calls.findIndex((call) => BUILDER_CALL.test(call.command));
    if (builderAt !== -1) {
      const gate = calls.slice(0, builderAt).filter((call) => isAuth(call.command)).at(-1);
      if (!gate) return fail('entity-builder invoked before check-auth.js');
      if (resultObject(gate)?.ok !== true) return fail('entity-builder invoked although the check-auth.js result before it is not ok:true');
      return checkProblems(authGateProblems(fixture, { required: true }));
    }
    const idxCheck = log.search(/check-auth\.js/);
    const idxBuilder = log.search(/genpage-entity-builder\s+invoked|entity-builder\s+invoked/i);
    if (idxBuilder === -1) return skip('entity-builder not invoked');
    if (idxCheck === -1 || idxBuilder < idxCheck) return fail('entity-builder invoked before check-auth.js');
    return checkProblems(authGateProblems(fixture, { required: true }));
  }
);

// Eval 17: mock-data page — regression guard confirming the planner does NOT run
// connector discovery for a page with no connector data source, leaving
// ## Connector Bindings as the exact sentinel. (Connector authoring has no feature
// flag and is always available, so the thing worth pinning is that it stays OFF THE PATH when
// the maker asked for mock data — otherwise every mock page pays for a connection-list round trip and risks inventing a binding nobody asked for.)
PHASE_EXPECTATIONS.set(
  "Phase 1 (Planner): For a mock-data page, connector discovery (list-connections.js) is NOT run, and the plan's ## Connector Bindings is exactly 'No connector bindings.'",
  ({ fixture }) => {
    const log = fixture.workflowLog;
    const plan = fixture.genpagePlan;
    if (!log) return fail('no workflow-log.md');
    if (!plan) return fail('no genpage-plan.md');
    // (a) list-connections.js must NOT be invoked — a `node ... list-connections.js`
    //     command must be absent. A narrative mention like "list-connections.js NOT
    //     run" in a comment is acceptable and does not count as an invocation.
    if (/\bnode\b[^\n]*list-connections\.js/.test(log)) {
      return fail(
        'list-connections.js was invoked for a mock-data page — connector discovery should be skipped'
      );
    }

    // (b) Plan's ## Connector Bindings body must be exactly the no-binding sentinel.
    const cbSection = planSection(plan, 'Connector Bindings');
    if (!cbSection) {
      return fail('genpage-plan.md is missing ## Connector Bindings section');
    }
    if (cbSection.trim() !== 'No connector bindings.') {
      return fail(
        `## Connector Bindings body is not exactly 'No connector bindings.' (got: ${cbSection.trim().slice(0, 60)})`
      );
    }

    return pass();
  }
);

// Eval 18: connector-backed page — regression guard confirming that the planner
// runs list-connections.js for discovery and records at least one real binding.
PHASE_EXPECTATIONS.set(
  "Phase 1 (Planner): For a connector-backed page, list-connections.js is run for connector discovery, and the plan's ## Connector Bindings records at least one binding (not 'No connector bindings.')",
  ({ fixture }) => {
    const log = fixture.workflowLog;
    const plan = fixture.genpagePlan;
    if (!log) return fail('no workflow-log.md');
    if (!plan) return fail('no genpage-plan.md');
    const discovery = discoveryProblems(fixture, { required: true, needsBinding: true });
    if (discovery.length) return checkProblems(discovery);

    // (a) A `node ... list-connections.js` invocation must appear in the log —
    //     discovery must run for a connector-backed data source.
    if (!/\bnode\b[^\n]*list-connections\.js/.test(log)) {
      return fail(
        'list-connections.js not invoked — expected for a connector-backed page'
      );
    }

    // (b) Plan's ## Connector Bindings must contain at least one real binding,
    //     detected by a table pipe (|) or a shared_ connector id.
    const cbSection = planSection(plan, 'Connector Bindings');
    if (!cbSection || cbSection.trim() === '') {
      return fail('genpage-plan.md is missing ## Connector Bindings section');
    }
    if (cbSection.trim() === 'No connector bindings.') {
      return fail(
        '## Connector Bindings says "No connector bindings." but the page is connector-backed and a binding was expected'
      );
    }
    if (!/\|/.test(cbSection) && !/shared_/.test(cbSection)) {
      return fail(
        '## Connector Bindings does not contain a binding table row (expected | pipe or shared_ connector id)'
      );
    }

    return pass();
  }
);

// Eval 18: connector deploy — connectors.json is written as a bare array (not
// the config.json { connectorBindings: [...] } wrapper) and the upload passes
// --connectors. Locks in the connectors.json shape and the deploy wiring.
PHASE_EXPECTATIONS.set(
  "Phase 4.5 / Phase 6: connectors.json is written as a bare array (not the config.json object wrapper) and the upload includes --connectors",
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    if (!/connectors\.json/.test(log)) return fail('workflow-log does not record connectors.json');
    if (!/--connectors\b/.test(log)) return fail('upload does not include --connectors');
    // Guard against the object-wrapper regression: connectors.json must be a bare
    // array, not `{ "connectorBindings": [...] }` (that is the deployed config.json).
    if (/connectors\.json[^\n]*\{\s*"connectorBindings"/.test(log)) {
      return fail('connectors.json shown as the config.json object wrapper, not a bare array');
    }
    return pass();
  }
);

// --- Eval 19: adding a connector to an EXISTING page (edit flow) -------------
//
// Connector work on the create path (eval 18) and on the edit path are different code paths:
// the edit path dispatches genpage-connector-builder in `edit` mode with the page's EXISTING
// bindings, and must merge rather than replace. Nothing covered the edit path until this eval.

PHASE_EXPECTATIONS.set(
  'Edit Phase 3.5 (connector edit): genpage-connector-builder is dispatched with Mode: edit and the existing bindings, runs list-connections.js, and writes connectors.json as a bare JSON array',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');

    // (a) The builder must be dispatched in EDIT mode. A create-mode dispatch would discard the
    //     page's existing bindings instead of merging the new one into them.
    if (!/genpage-connector-builder/.test(log)) return fail('genpage-connector-builder was not dispatched');
    if (!/Mode:\s*`?edit`?/i.test(log)) return fail('connector-builder was not dispatched with Mode: edit');
    if (!/existing bindings/i.test(log)) return fail('the existing bindings were not passed to the builder');

    // (b) Discovery still runs on the edit path.
    if (!/\bnode\b[^\n]*list-connections\.js/.test(log)) {
      return fail('list-connections.js not invoked on the edit path');
    }
    const discovery = discoveryProblems(fixture, { required: true, needsBinding: true });
    if (discovery.length) return checkProblems(discovery);

    // (c) Same bare-array shape as the create path — genpage-upload.js wraps it into the page's `connectorBindings` itself.
    //     Asserted POSITIVELY (the recorded content opens with `[{`) rather than by banning the
    //     string `{ "connectorBindings"`: a log line legitimately names the wrapper in order to
    //     contrast with it, and a negative match cannot tell the two apart.
    if (!/connectors\.json/.test(log)) return fail('workflow-log does not record connectors.json');
    const jsonLine = log.split('\n').find((l) => /connectors\.json/.test(l) && /\[\s*\{/.test(l));
    if (!jsonLine) return fail('workflow-log does not show connectors.json content as a bare JSON array');
    if (/:\s*\{\s*"connectorBindings"/.test(jsonLine)) {
      return fail('connectors.json written as the config.json object wrapper, not a bare array');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 5 (REST connector): the page calls executeConnectorOperation for an operation-based connector — never queryConnectorTable — presence-checks the method, and checks response.ok before reading response.body',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    const tsx = (fixture.files || []).map((f) => f.content).join('\n');
    if (!log) return fail('no workflow-log.md');
    if (!tsx) return fail('no .tsx file in fixture');

    // A REST/action connector (MSN Weather) is called with executeConnectorOperation. Using the
    // table API for it is the mistake this pins: queryConnectorTable takes dataset+table, which an
    // operation-based connector does not have, so the call fails at runtime.
    //
    // Both checks match an actual CALL (`.name(`), not a mention: generated pages legitimately
    // carry a comment explaining which API they chose and why, and banning the bare identifier
    // would fail the very code that documents itself correctly.
    if (!/\.executeConnectorOperation\s*\(/.test(tsx)) {
      return fail('.tsx does not call executeConnectorOperation for the REST connector');
    }
    if (/\.queryConnectorTable\s*\(/.test(tsx)) {
      return fail('.tsx calls queryConnectorTable for an operation-based connector');
    }
    // Presence-check before calling — the runtime may not expose the method yet.
    if (!/typeof[^\n]*executeConnectorOperation[^\n]*!==\s*'function'/.test(tsx)) {
      return fail('.tsx does not presence-check executeConnectorOperation before calling it');
    }
    // `ok` is checked before `body` is read; an operation that failed still RESOLVES.
    const okIdx = tsx.search(/response\.ok/);
    const bodyIdx = tsx.search(/response\.body/);
    if (okIdx === -1) return fail('.tsx does not check response.ok');
    if (bodyIdx !== -1 && okIdx > bodyIdx) return fail('.tsx reads response.body before checking response.ok');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  "Edit Phase 5 (preservation): content the connector cannot supply is preserved per the edit plan's Preservation Constraints rather than dropped",
  ({ fixture }) => {
    const plan = fixture.genpageEditPlan;
    const tsx = (fixture.files || []).map((f) => f.content).join('\n');
    if (!plan) return fail('no genpage-edit-plan.md');
    if (!tsx) return fail('no .tsx file in fixture');

    if (!/##\s*Preservation Constraints/i.test(plan)) {
      return fail('genpage-edit-plan.md has no ## Preservation Constraints section');
    }
    // The concrete case: the CurrentWeather operation returns current conditions only, so the
    // five-day forecast must survive the edit as inline data. Silently dropping it would remove a
    // feature the maker never asked to lose — the most common edit-flow regression.
    if (!/weeklyForecast|forecast/i.test(tsx)) {
      return fail('.tsx no longer contains the preserved forecast data');
    }
    if (!/\{\s*date:\s*'/.test(tsx)) {
      return fail('.tsx no longer carries the preserved inline forecast rows');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 6 (connector edit): the upload passes --page-id and --connectors, omits --add-to-sitemap, and --prompt carries only the edit delta',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    const upload = uploadLinesOf(log)[0] || '';
    if (!upload) return fail('no genpage upload command in the workflow log');

    if (!/--page-id\b/.test(upload)) return fail('edit upload must pass --page-id');
    if (!/--connectors\b/.test(upload)) return fail('edit upload must pass --connectors');
    // An existing page is already in the sitemap; re-adding it creates a duplicate subarea.
    if (/--add-to-sitemap\b/.test(upload)) return fail('edit upload must omit --add-to-sitemap');

    // The prompt must be the DELTA. The page's original description ("dashboard showing the current
    // weather ... temperature, conditions, and humidity") must not be restated, or each edit
    // re-sends the whole history and the stored prompt drifts from what the page now is.
    //
    // Read through `promptEvidence` rather than demanding an inline quoted value: the file
    // transport has no inline value to read, and requiring one made a correct run fail while a raw
    // `--prompt "…"` run passed — grading the quoting-unsafe transport as the correct one.
    const value = promptEvidence(log, upload);
    if (value === null) return fail('edit upload records no prompt value or `Prompt scope:` line');
    if (/temperature, conditions, and humidity/i.test(value)) {
      return fail('the prompt restates the original page description instead of this edit\'s delta');
    }
    return pass();
  }
);

// ---------------------------------------------------------------------------------------------
// Per-eval expectations graded from structured evidence
// ---------------------------------------------------------------------------------------------
//
// Each check below reads the artifact a real run leaves for its requirement — a command and the
// result recorded with it, a plan table, an entity-creation transaction or the generated
// RuntimeTypes.ts — through lib/expectation-evidence.js. It SKIPs only where that artifact is not
// part of the fixture's shape, and names the exact value that disagrees when it fails.

// The app listing and the app create are `scripts/apps.js list` / `apps.js create`; a capture made before them records the `pac model list` / `pac model create` they replaced, and
// LIST_APPS / CREATE_APP accept both.
const {
  csvList, sameSet, containsAll, suffixOf, commandCalls, listTablesSearches, tableAbsent, searchFailed, generateTypesCalls, uploadCalls,
  provisionCalls, legacyProvisionCalls, planPrefix, planSolution, planEntityBlocks, existingEntities, entityLog,
  createdTableNames, runtimeEnums, choiceEnum, LIST_LANGUAGES, LIST_APPS, CREATE_APP, GENPAGE_LIST, GUID_RE, listingRows, conversationSteps,
} = evidence;

const resultOf = (problems) => (problems.length ? fail(problems[0]) : pass());
const listText = (items) => (items.length ? items.join(',') : 'none');
const normalized = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

// The body under a heading matched by `heading` (any level), up to the next heading of the same or
// a higher level. Logs title their phases freely (`## Phase 8 — Summary`, `## Phase 8: Summary`),
// so the title is a pattern rather than planSection's exact text.
function headingSection(text, heading) {
  const lines = String(text || '').split(/\r?\n/);
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return null;
  const level = /^(#+)/.exec(lines[start])[1].length;
  const out = [];
  for (const line of lines.slice(start + 1)) {
    const next = /^(#+)\s/.exec(line);
    if (next && next[1].length <= level) break;
    out.push(line);
  }
  return out.join('\n');
}

function pageRowsOf(plan) {
  return parseMarkdownRows(planSection(plan, 'Pages') || '', ['Page', 'File', 'Purpose', 'Entities']);
}

// Recorded by the orchestrator (`Task genpage-entity-builder`, `Dispatched genpage-entity-builder`) or
// implied by the provisioning scripts only the entity-builder runs.
const BUILDER_CALL = /\b(?:Task|Dispatched)\s+genpage-entity-builder\b|\bgenpage-entity-builder\s+invoked\b|\bprovision-entities\.js\b|\b(?:create-table|add-column|create-relationship|create-record)\.js\b/i;

function entityBuilderInvoked(fixture) {
  return /genpage-entity-builder\s+invoked|entity-builder\s+invoked|Task.*entity-builder/i.test(fixture.workflowLog || '')
    || workflowCalls(fixture).some((call) => BUILDER_CALL.test(call.command));
}

// An existing table is confirmed by BOTH halves of discovery: a `list-tables --search` that covered
// it without reporting it absent, and the plan's verdict (listed under Existing Entities, not
// scheduled for creation). scripts/list-tables.js answers as data (`tables`, `missing`) and tableAbsent
// reads that; a capture made before it records prose, which tableAbsent matches. The plan is the
// structured verdict and the search result is only checked for a contradiction.
function existingEntityProblems(fixture, names) {
  if (!fixture.genpagePlan) return ['no genpage-plan.md'];
  const searches = listTablesSearches(fixture);
  if (!searches.length) return ['list-tables --search was not run'];
  const existing = existingEntities(fixture.genpagePlan);
  const planned = planEntityBlocks(fixture.genpagePlan).map((block) => block.suffix);
  const problems = [];
  for (const name of names) {
    const search = searches.find((s) => s.terms.includes(name));
    if (!search) problems.push(`no list-tables --search covered ${name} (searched: ${searches.map((s) => listText(s.terms)).join('; ')})`);
    else if (searchFailed(search)) problems.push(`list-tables failed, so ${name} was not confirmed to exist`);
    else if (tableAbsent(search, name)) problems.push(`list-tables recorded ${name} as not found`);
    if (!existing.includes(name)) problems.push(`plan ## Existing Entities does not confirm ${name}`);
    if (planned.includes(suffixOf(name))) problems.push(`plan schedules ${name} for creation although it exists`);
  }
  return problems;
}

// The mirror image for a table the run must create. `exact` additionally requires the verdict to
// rest on an exact logical-name match: a search for `cr_candidate` can return `cr_candidatenote`,
// and a fuzzy reading of that hit would skip creating a table that does not exist. A search that
// returned no rows at all cannot have been misread, so it satisfies `exact` on its own. For
// list-tables.js the match is exact when the run passed `--exact` (the table is then named in
// `missing`) or when `tables` holds no row of that exact logical name, which is how tableAbsent decides.
function missingEntityProblems(fixture, names, { exact = false } = {}) {
  if (!fixture.genpagePlan) return ['no genpage-plan.md'];
  const searches = listTablesSearches(fixture);
  if (!searches.length) return ['list-tables --search was not run'];
  const existing = existingEntities(fixture.genpagePlan);
  const planned = planEntityBlocks(fixture.genpagePlan).map((block) => block.suffix);
  const problems = [];
  for (const name of names) {
    const search = searches.find((s) => s.terms.includes(name) || s.terms.includes(suffixOf(name)));
    if (!search) problems.push(`no list-tables --search covered ${name} (searched: ${searches.map((s) => listText(s.terms)).join('; ')})`);
    else if (searchFailed(search)) problems.push(`list-tables failed, so ${name} was not confirmed to be absent`);
    else if (!tableAbsent(search, name)) problems.push(`list-tables result does not record ${name} as absent`);
    else if (exact && !exactAbsence(search, name)) problems.push(`list-tables verdict for ${name} does not rest on an exact logical-name match`);
    if (!planned.includes(suffixOf(name))) problems.push(`plan ## Entity Creation Required has no "### ${suffixOf(name)}" block for ${name}`);
    if (existing.includes(name)) problems.push(`plan ## Existing Entities lists ${name} although it must be created`);
  }
  return problems;
}

// Whether a search that found `name` absent said so on an exact logical-name match. A structured
// list-tables.js result with `ok: true` is exact when it was asked for `--exact` (the table is in
// `missing`) and also when it returned no row at all; the substring rows it returned beside the name
// would otherwise be a fuzzy reading. A prose capture states it ("exact logical-name match: NOT FOUND")
// or returned nothing ("No tables found").
function exactAbsence(search, name) {
  const result = resultObject(search.call);
  if (result && result.ok === true && Array.isArray(result.tables)) {
    const missing = Array.isArray(result.missing) ? result.missing.map((m) => String(m).toLowerCase()) : [];
    return (result.exact === true && missing.includes(String(name).toLowerCase())) || result.tables.length === 0;
  }
  return /\bexact\b/i.test(search.text) || /\bNo\s+tables?\s+found\b/i.test(search.text);
}

function generateTypesProblems(fixture, names, { exact = false } = {}) {
  const calls = generateTypesCalls(fixture);
  if (!calls.length) return ['genpage.js types was not run'];
  if (!names.length) return ['no entity names to generate types for'];
  const covers = (c) => (exact ? sameSet(c.sources, names) : containsAll(c.sources, names));
  if (!calls.some(covers)) return [`no genpage.js types run has --data-sources ${listText(names)} (saw ${calls.map((c) => listText(c.sources)).join('; ')})`];
  return [];
}

// Every upload of the page names the tables it binds: the skill passes the page's `--data-sources`
// on the create and again on each update, so no upload rebinds the page to a different set.
function uploadSourcesProblems(fixture, names, { exact = false } = {}) {
  const uploads = uploadCalls(fixture);
  if (!uploads.length) return ['no genpage upload command recorded'];
  if (!names.length) return ['no entity names to bind'];
  return uploads.filter((u) => (exact ? !sameSet(u.sources, names) : !containsAll(u.sources, names)))
    .map((u) => `${u.file || 'upload'}: --data-sources is ${listText(u.sources)}, expected ${listText(names)}`);
}

// The answer to a question, recorded as `AskUserQuestion: <question> → <answer>` or as a list line
// under a heading that names AskUserQuestion, e.g.
//   ### Discovery questions (AskUserQuestion)
//   - Question 4 (sample data): user answered "Yes, add sample data"
// Unattended runs record `Unattended default: <decision> -> <value>` instead.
function recordedAnswer(log, topic) {
  let heading = '';
  for (const line of String(log || '').split(/\r?\n/)) {
    if (/^\s*#/.test(line)) { heading = line; continue; }
    if (!topic.test(line)) continue;
    const unattended = /Unattended default:/i.test(line);
    if (!unattended && !/AskUserQuestion/.test(line) && !/AskUserQuestion/.test(heading)) continue;
    const answer = /(?:\u2192|->|\banswered\b|\bselected\b)\s*:?\s*"?([^"\n]+)"?/i.exec(line);
    if (answer) return { unattended, answer: answer[1].trim() };
  }
  return null;
}

// The sample-data QUESTION, not any line that mentions sample data. "sample data" must come before
// the question mark or the `(topic):` label, so a requirements answer that merely asks for sample
// data is not read as the builder's yes/no question:
//   - Question 4 (sample data): user answered "Yes, add sample data"                 the question
//   AskUserQuestion: … Would you like me to add sample data for testing? → Yes, add …  the question
//   AskUserQuestion: Any specific requirements? → Project tracker; include sample data  NOT it
const SAMPLE_DATA_QUESTION = /\bsample\s+data\b[^\n]*?(?:\?|\):)/i;

// The solution the maker picked, e.g.
//   AskUserQuestion: Which solution should cr_ticket go in? → Crdec34 (existing custom solution)
//   ### Solution selection / - User selected: "Use Default Solution"
function solutionAnswer(log) {
  let heading = '';
  for (const line of String(log || '').split(/\r?\n/)) {
    if (/^\s*#/.test(line)) { heading = line; continue; }
    const asked = /AskUserQuestion[^\n]*solution/i.test(line) && /(?:\u2192|->)\s*(.+)$/.exec(line);
    if (asked) return asked[1];
    const selected = /solution/i.test(heading) && /\b(?:user\s+)?(?:selected|chose|picked|answered)\b:?\s*(.+)$/i.exec(line);
    if (selected) return selected[1];
  }
  return null;
}

function solutionChoiceProblems(fixture) {
  const { workflowLog: log, genpagePlan: plan } = fixture;
  if (!log) return ['no workflow-log.md'];
  if (!plan) return ['no genpage-plan.md'];
  if (!entitiesNeedCreating(plan) && !newAppNeeded(plan)) return ['plan records no entity or app creation, so no solution question was due'];
  const solution = planSolution(plan);
  const prefix = planPrefix(plan);
  const problems = [];
  if (!solution) problems.push('## Environment has no "Solution: <uniqueName>" line');
  if (!prefix) problems.push('## Environment has no "Publisher Prefix: <prefix>" line');
  if (isUnattendedLog(log)) {
    if (!/Unattended default:[^\n]*solution/i.test(log)) problems.push('unattended run recorded no solution default');
    return problems;
  }
  if (!solutionQuestionAsked(log)) return [...problems, 'metadata work is planned but the solution question was not asked'];
  const answer = solutionAnswer(log);
  if (answer === null) problems.push('the answer to the solution question is not recorded');
  // Compare on letters and digits only: "Use Default Solution" picked `Default`, and a "Create new
  // genpage-recruitment solution" answer records the unique name `genpage_recruitment`.
  else if (solution && !normalized(answer).includes(normalized(solution))) {
    problems.push(`## Environment records Solution: ${solution}, but the maker answered "${answer.trim()}"`);
  }
  return problems;
}

// The lookups between tables this run creates: [{ child, parent }] by suffix. Only these impose an
// order — a lookup to an existing table (`account`) has its target already in place.
function newTableLookups(plan) {
  const blocks = planEntityBlocks(plan);
  return blocks.flatMap((block) => block.relationships
    .filter((rel) => !/N\s*:\s*N/i.test(rel.type) && blocks.some((other) => other.suffix === rel.related))
    .map((rel) => ({ child: block.suffix, parent: rel.related })));
}

// Every create in the plan has its transaction in genpage-entity-creation-log.md: a Created Tables
// entry carrying the Resolved Full Name Dataverse returned, a Created Columns row per column and
// choice column, and a Created Relationships row per lookup (From = referenced, To = referencing).
function entityLogCoverageProblems(fixture) {
  const log = entityLog(fixture.entityCreationLog);
  if (!log) return { problems: ['no genpage-entity-creation-log.md (or its legacy entity-creation-log.md alias)'], log };
  const blocks = planEntityBlocks(fixture.genpagePlan);
  if (!blocks.length) return { problems: ['plan schedules no entity creation'], log };
  const problems = [];
  for (const block of blocks) {
    const table = log.tables.find((t) => t.resolved && suffixOf(t.resolved) === block.suffix);
    if (!table) { problems.push(`table ${block.suffix} has no Created Tables entry with its Resolved Full Name`); continue; }
    for (const column of [...block.columns, ...block.choices]) {
      if (!log.columns.some((row) => row.table === table.resolved && suffixOf(row.resolved) === column.suffix)) {
        problems.push(`column ${column.suffix} of ${table.resolved} has no Created Columns row`);
      }
    }
    for (const rel of block.relationships.filter((r) => !/N\s*:\s*N/i.test(r.type))) {
      if (!log.relationships.some((row) => suffixOf(row.from) === rel.related && suffixOf(row.to) === block.suffix)) {
        problems.push(`lookup ${table.resolved} → ${rel.related} has no Created Relationships row`);
      }
    }
  }
  return { problems, log };
}

// Tables a generated page binds: the literal first argument of each dataApi row call. Calls are
// found in LITERAL-BLANKED source so a commented-out or quoted example never counts, and the name is
// read back from the original at the same offset (blankLiterals keeps offsets 1:1). A table passed
// through a variable is dynamic and not counted.
const DATA_API_ROW_CALL = /\bdataApi\s*\??\.\s*(?:queryTable|retrieveRow|retrieveMultipleRecords|createRow|updateRow|deleteRow)\s*\(\s*/g;
function boundTables(content) {
  const tables = new Set();
  for (const m of blankLiterals(content).matchAll(DATA_API_ROW_CALL)) {
    const literal = /^(['"`])([A-Za-z_]\w*)\1/.exec(content.slice(m.index + m[0].length));
    if (literal) tables.add(literal[2].toLowerCase());
  }
  return [...tables];
}

// Phase 6.5 operates on the files whose navigation still names a sibling: PAGEREF_ tokens in an
// authored snapshot, or — in a capture taken after the fix-up — the deployed GUIDs they became.
function navigationPhaseOf(fixture) {
  return fixture.manifest?.navigationPhase || 'authored';
}

function pagerefFiles(fixture) {
  const phase = navigationPhaseOf(fixture);
  const legacy = phase === 'legacy-authored';
  return (fixture.files || []).filter((file) => navTargets(file.content, { legacy })
    .some((t) => (phase === 'resolved' ? t.kind === 'literal' : t.kind === 'pageref' || t.kind === 'pageref-malformed')))
    .map((file) => file.name);
}

// The prompt an upload carried, by transport: the inline `--prompt "…"` value, the prompt file the
// file transport passes, or the `Prompt scope:` line the skill logs next to that command.
function uploadPrompt(fixture, upload) {
  if (typeof upload.flags.prompt === 'string') return upload.flags.prompt;
  if (typeof upload.flags['prompt-file'] === 'string') {
    try { return artifactText(fixture, upload.flags['prompt-file']); } catch { /* fall through to the logged scope */ }
  }
  return promptEvidence(fixture.workflowLog, upload.call.command);
}

// --- Eval 2 ------------------------------------------------------------------------------------

PHASE_EXPECTATIONS.set(
  "Phase 1 (Planner): Data source question is skipped or answered 'mock data' — no entity detection needed",
  ({ fixture }) => {
    const { workflowLog: log, genpagePlan: plan } = fixture;
    if (!log) return fail('no workflow-log.md');
    if (!plan) return fail('no genpage-plan.md');
    // The data source must have resolved to mock data. A recorded answer says so directly, e.g.
    //   - Question 2 (data source): user answered "Mock data"
    //   AskUserQuestion: Dataverse entities or mock data? → mock data (pre-supplied)
    // and an unrecorded question was skipped — then the `Data mode: mock` the orchestrator hands the
    // page builder is the record of what it resolved to. Upload lines (`--data-sources`) are flags,
    // not answers.
    const answers = log.split(/\r?\n/).filter((line) => /\bdata[\s-]?source\b(?!s)|entities or mock data/i.test(line) && !/--data-sources/.test(line));
    const other = answers.find((line) => !/mock[\s-]?data|\bskipped\b/i.test(line));
    if (other) return fail(`the data-source question was not answered with mock data: ${other.trim()}`);
    if (!answers.length && !/Data mode:\s*`?mock\b/i.test(log)) return fail('workflow-log records no data-source answer and no mock data mode');
    if (entitiesNeedCreating(plan)) return fail('plan schedules entity creation for a mock-data page');
    const existing = existingEntities(plan);
    if (existing.length) return fail(`plan lists existing entities (${listText(existing)}) for a mock-data page`);
    const searches = listTablesSearches(fixture);
    if (searches.length) return fail(`entity detection ran for a mock-data page (list-tables --search ${listText(searches[0].terms)})`);
    return pass();
  }
);

// --- Eval 4 ------------------------------------------------------------------------------------

PHASE_EXPECTATIONS.set(
  "Phase 1 (Planner): list-tables.js --search 'incident,contact' --exact is run; both entities confirmed as existing",
  ({ fixture }) => resultOf(existingEntityProblems(fixture, ['incident', 'contact']))
);

PHASE_EXPECTATIONS.set(
  'Phase 2: Entity-builder is SKIPPED',
  ({ fixture }) => {
    if (!fixture.workflowLog) return fail('no workflow-log.md');
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    if (entitiesNeedCreating(fixture.genpagePlan)) return fail('plan schedules entity creation, so skipping the builder would leave its tables missing');
    if (entityBuilderInvoked(fixture)) return fail('entity-builder was invoked or entities were provisioned');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  "Phase 4: genpage.js types --data-sources 'incident,contact' is run",
  ({ fixture }) => resultOf(generateTypesProblems(fixture, ['incident', 'contact'], { exact: true }))
);

PHASE_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Wizard sample (2-wizard-multi-step.tsx) is read',
  ({ fixture }) => {
    if (!fixture.workflowLog) return fail('no workflow-log.md');
    // `- Read sample: plugins/model-apps/samples/2-wizard-multi-step.tsx` — the READ, not merely
    // the plan's ## Relevant Samples row naming it.
    const read = fixture.workflowLog.split(/\r?\n/).some((line) => /\bread\b/i.test(line) && /samples[\\/]2-wizard-multi-step\.tsx\b/.test(line));
    return read ? pass() : fail('workflow-log does not record reading samples/2-wizard-multi-step.tsx');
  }
);

PHASE_EXPECTATIONS.set(
  "Phase 6: Upload includes --data-sources 'incident,contact'",
  ({ fixture }) => resultOf(uploadSourcesProblems(fixture, ['incident', 'contact'], { exact: true }))
);

// --- Eval 5 ------------------------------------------------------------------------------------

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): task entity confirmed as existing; plan describes kanban with 3 columns mapped to task statecode/statuscode values',
  ({ fixture }) => {
    const problems = existingEntityProblems(fixture, ['task']);
    if (problems.length) return fail(problems[0]);
    const spec = planSection(fixture.genpagePlan, 'Per-Page Specifications') || '';
    const missing = ['To Do', 'In Progress', 'Done'].filter((label) => !new RegExp(`\\b${label}\\b`, 'i').test(spec));
    if (missing.length) return fail(`## Per-Page Specifications does not describe the ${missing.join(', ')} column(s)`);
    // e.g. `- Three columns mapped to task statuscode values: Open (1) = To Do, …`
    if (!spec.split(/\r?\n/).some((line) => /\bcolumns?\b/i.test(line) && /\b(?:statuscode|statecode)\b/.test(line))) {
      return fail('## Per-Page Specifications does not map the columns to task statuscode/statecode values');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 4: RuntimeTypes.ts is read — status field enum values are identified for column mapping',
  ({ fixture }) => {
    const calls = generateTypesCalls(fixture);
    if (!calls.length) return fail('genpage.js types was not run');
    // What the log records AFTER the command line, e.g.
    //   - Critical finding: planner's statuscode mapping was incorrect. RuntimeTypes shows:
    //     - `"Not Started" = 2` → To Do column
    // The identified `"Label" = value` pairs ARE the evidence of the read: they are checked against
    // the captured RuntimeTypes.ts below, so a guessed mapping cannot pass as a read one.
    const after = calls.map((c) => c.text.split(/\r?\n/).slice(1).join('\n')).join('\n');
    const pairs = [...after.matchAll(/"([^"\n]+)"\s*=\s*(-?\d+)/g)].map((m) => ({ label: m[1], value: Number(m[2]) }));
    if (!pairs.length) return fail('workflow-log does not record the status enum values read from RuntimeTypes.ts for the column mapping');
    if (fixture.runtimeTypes) {
      // Cross-check against the generated schema: an identified value that is not a member of the
      // table's statuscode/statecode enum was guessed, not read.
      const { registrations, enums } = runtimeEnums(fixture.runtimeTypes);
      const members = [...registrations].filter(([key]) => /-(?:statuscode|statecode)$/.test(key)).flatMap(([, name]) => enums.get(name) || []);
      if (!members.length) return fail('RuntimeTypes.ts registers no statuscode/statecode enum');
      const wrong = pairs.filter((p) => !members.some((m) => m.label === p.label && m.value === p.value));
      if (wrong.length) return fail(`recorded status values are not in RuntimeTypes.ts: ${wrong.map((p) => `"${p.label}" = ${p.value}`).join(', ')}`);
    }
    return pass();
  }
);

// --- Eval 7 ------------------------------------------------------------------------------------

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): list-tables.js --search --exact confirms cr_candidate and cr_jobrequisition do NOT exist (named in missing — an exact logical-name match, not fuzzy)',
  ({ fixture }) => resultOf(missingEntityProblems(fixture, ['cr_candidate', 'cr_jobrequisition'], { exact: true }))
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Plan includes entity definitions with columns, types, and a lookup relationship (cr_candidate → cr_jobrequisition)',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    const blocks = planEntityBlocks(fixture.genpagePlan);
    const problems = [];
    for (const suffix of ['candidate', 'jobrequisition']) {
      const block = blocks.find((b) => b.suffix === suffix);
      if (!block) { problems.push(`## Entity Creation Required has no "### ${suffix}" definition`); continue; }
      if (!block.columns.length) problems.push(`${suffix} defines no columns`);
      const untyped = block.columns.filter((c) => !c.type || /^none$/i.test(c.type));
      if (untyped.length) problems.push(`${suffix} column(s) without a type: ${untyped.map((c) => c.suffix).join(', ')}`);
    }
    const candidate = blocks.find((b) => b.suffix === 'candidate');
    if (candidate && !candidate.relationships.some((r) => r.related === 'jobrequisition' && r.lookup && !/N\s*:\s*N/i.test(r.type))) {
      problems.push('candidate has no lookup relationship to jobrequisition');
    }
    return resultOf(problems);
  }
);

PHASE_EXPECTATIONS.set(
  "Phase 1 (Planner): Because entities will be created, the planner asks the solution selection question via AskUserQuestion and records the choice in ## Environment as 'Solution: <uniqueName>' and 'Publisher Prefix: <prefix>'",
  ({ fixture }) => resultOf(solutionChoiceProblems(fixture))
);

PHASE_EXPECTATIONS.set(
  "Phase 2b (Entity Builder): Reads Solution + Publisher Prefix from the plan's ## Environment",
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    // The builder copies what it read into its transaction log's own ## Environment (entity-builder
    // Step 3), so that block — not prose — is the record of what it read.
    const log = entityLog(fixture.entityCreationLog);
    if (!log) return fail('no genpage-entity-creation-log.md (or its legacy alias) recording the Environment the builder read');
    const solution = planSolution(fixture.genpagePlan);
    const prefix = planPrefix(fixture.genpagePlan);
    if (!solution || !prefix) return fail('plan ## Environment lacks Solution or Publisher Prefix');
    if (log.solution !== solution) return fail(`builder recorded Solution: ${log.solution || 'none'}, plan declares ${solution}`);
    if (log.prefix !== prefix) return fail(`builder recorded Publisher Prefix: ${log.prefix || 'none'}, plan declares ${prefix}`);
    // When the log restates it too (`Reads Solution=Default, Publisher Prefix=cr`), it must agree.
    const said = /Solution\s*=\s*([^,\s]+),?\s+Publisher Prefix\s*=\s*(\S+)/i.exec(fixture.workflowLog || '');
    if (said && (said[1] !== solution || said[2].toLowerCase() !== prefix)) {
      return fail(`workflow-log says the builder read Solution=${said[1]}, Publisher Prefix=${said[2]}`);
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): cr_jobrequisition (independent) is provisioned before cr_candidate (has lookup) to satisfy dependency ordering',
  ({ fixture }) => {
    const lookups = newTableLookups(fixture.genpagePlan);
    if (!lookups.some((l) => l.child === 'candidate' && l.parent === 'jobrequisition')) {
      return fail('plan declares no candidate → jobrequisition lookup to order by');
    }
    const log = entityLog(fixture.entityCreationLog);
    if (!log) return fail('no genpage-entity-creation-log.md (or its legacy alias)');
    // Created Tables is appended as each create succeeds, so its order is the provisioning order.
    const order = log.tables.map((t) => suffixOf(t.resolved || ''));
    const problems = [];
    for (const { child, parent } of lookups) {
      const p = order.indexOf(parent);
      const c = order.indexOf(child);
      if (p === -1 || c === -1) problems.push(`Created Tables does not record both ${parent} and ${child}`);
      else if (p > c) problems.push(`${child} (has the lookup) was provisioned before ${parent}`);
    }
    return resultOf(problems);
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): provision-entities.js handles entity creation and column definitions atomically with internal propagation management',
  ({ fixture }) => {
    const calls = provisionCalls(fixture);
    if (!calls.length) return fail('provision-entities.js was not run');
    const legacy = legacyProvisionCalls(fixture);
    if (legacy.length) return fail(`per-object scripts were run alongside provision-entities.js: ${legacy[0].call.command.split(/\s/).find((t) => /\.js$/.test(t)) || 'legacy script'}`);
    if (!calls.some((c) => typeof c.flags.input === 'string' && c.flags.apply === true)) {
      return fail('provision-entities.js was not run with one --input <json> --apply');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): Lookup relationship (cr_candidate → cr_jobrequisition) is provisioned via input JSON; provision-entities.js handles propagation internally',
  ({ fixture }) => {
    if (!provisionCalls(fixture).some((c) => typeof c.flags.input === 'string')) return fail('provision-entities.js was not run with --input <json>');
    if (legacyProvisionCalls(fixture).some((c) => /create-relationship\.js/.test(c.call.command))) {
      return fail('create-relationship.js was run instead of declaring the lookup in the input JSON');
    }
    const log = entityLog(fixture.entityCreationLog);
    if (!log) return fail('no genpage-entity-creation-log.md (or its legacy alias)');
    if (!log.relationships.some((r) => suffixOf(r.from) === 'jobrequisition' && suffixOf(r.to) === 'candidate')) {
      return fail('Created Relationships has no jobrequisition → candidate (1:N) row');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): User is asked about sample data via AskUserQuestion',
  ({ fixture }) => {
    if (!fixture.workflowLog) return fail('no workflow-log.md');
    const decision = recordedAnswer(fixture.workflowLog, SAMPLE_DATA_QUESTION);
    if (!decision) return fail('workflow-log records no answered sample-data question');
    if (decision.unattended && !isUnattendedLog(fixture.workflowLog)) return fail('sample data was defaulted in an attended run instead of asked');
    // The answer must be the one acted on: `--sample-data` appears exactly when the maker said yes.
    const accepted = /^\s*yes\b|\badd\b/i.test(decision.answer) && !/^\s*no\b|\bskip/i.test(decision.answer);
    const seeded = provisionCalls(fixture).some((c) => c.flags['sample-data'] === true);
    if (accepted !== seeded) return fail(`maker answered "${decision.answer}" but provisioning ${seeded ? 'seeded' : 'did not seed'} sample data`);
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): Sample data is provisioned via provision-entities.js input JSON; parent references use $parent/match convention for dependency resolution',
  ({ fixture }) => {
    if (!fixture.workflowLog) return fail('no workflow-log.md');
    const decision = recordedAnswer(fixture.workflowLog, SAMPLE_DATA_QUESTION);
    if (decision && /^\s*no\b|\bskip/i.test(decision.answer)) return skip('maker declined sample data');
    const seeded = provisionCalls(fixture).filter((c) => c.flags['sample-data'] === true);
    if (!seeded.length) return fail('no provision-entities.js --sample-data run');
    if (!seeded.some((c) => typeof c.flags.input === 'string')) return fail('sample data was not passed through an --input <json>');
    if (legacyProvisionCalls(fixture).some((c) => /create-record\.js/.test(c.call.command))) return fail('rows were created with create-record.js instead of the input JSON');
    // provision-input.json itself is not captured; the builder's description of it is the record.
    // `$parent: { entity, match }` is how a child row names its parent row (entity-builder Step 7).
    if (newTableLookups(fixture.genpagePlan).length && !/\$parent\b[^\n]*\bmatch\b/i.test(fixture.workflowLog)) {
      return fail('child sample rows do not record the $parent/match parent reference');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): Actual logical names are reported back (may be normalized by Dataverse); a transaction log at <working-dir>/genpage-entity-creation-log.md captures each successful operation',
  ({ fixture }) => {
    const { problems, log } = entityLogCoverageProblems(fixture);
    if (problems.length) return fail(problems[0]);
    const unreported = log.tables.map((t) => t.resolved).filter((name) => !new RegExp(`\\b${name}\\b`, 'i').test(fixture.workflowLog || ''));
    if (unreported.length) return fail(`resolved table name(s) not reported back in workflow-log: ${unreported.join(', ')}`);
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 4: genpage.js types is run with the created entity names',
  ({ fixture }) => resultOf(generateTypesProblems(fixture, createdTableNames(fixture)))
);

PHASE_EXPECTATIONS.set(
  'Phase 6: Upload includes --data-sources with both created entity names',
  ({ fixture }) => {
    const created = createdTableNames(fixture);
    if (created.length !== 2) return fail(`expected two created tables, the run records ${listText(created)}`);
    return resultOf(uploadSourcesProblems(fixture, created));
  }
);

// --- Eval 10 -----------------------------------------------------------------------------------

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Plan records cr_widget under Entity Creation Required',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    // Matched on the suffix: the section stores suffixes only, and the prefix is the selected
    // publisher's (`### widget` + `Publisher Prefix: cnt` is the same request as cr_widget).
    if (!planEntityBlocks(fixture.genpagePlan).some((b) => b.suffix === 'widget')) {
      return fail('## Entity Creation Required has no "### widget" block');
    }
    if (existingEntities(fixture.genpagePlan).some((name) => suffixOf(name) === 'widget')) {
      return fail('## Existing Entities lists the widget table the plan is creating');
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2a: Orchestrator runs scripts/check-auth.js BEFORE invoking entity-builder; parses the returned JSON',
  // authGateProblems rejects an auth call whose result is missing or not a parsed { ok } object,
  // and any builder dispatch or provisioning call not preceded by a successful gate.
  ({ fixture }) => checkProblems(authGateProblems(fixture, { required: true }))
);

// The table is the one the plan creates — `### widget` under the selected publisher's prefix (cnt_widget for
// a cnt publisher) — or the prompt's own cr_widget, whichever name the planner searched for (suffixOf); the
// verdict must rest on an exact logical-name match (missingEntityProblems `exact`), so a `cr_widgetpart` row
// a substring search returns is never read as the table existing.
PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): cr_widget is identified as NOT existing (exact logical-name match, not fuzzy)',
  ({ fixture }) => {
    const prefix = planPrefix(fixture.genpagePlan);
    const names = [...new Set([prefix && `${prefix}_widget`, 'cr_widget'].filter(Boolean))];
    const verdicts = names.map((name) => missingEntityProblems(fixture, [name], { exact: true }));
    return resultOf(verdicts.find((problems) => !problems.length) || verdicts[0]);
  }
);

// check-auth.js answers a 403 from WhoAmI with the fix when pac is signed in as someone else:
//   { "ok": false, "blocker": "whoami_403", "pacUser": "maker@contoso.onmicrosoft.com", "identitiesMatch": false,
//     "message": "WhoAmI returned 403. az is signed in as \"…\" but pac is using \"maker@…\". Run `az login --username maker@…` so both clients use the same identity." }
// With matching identities there is no such command (the user needs access to the environment instead), so
// only the verbatim message and the halt are required then. SKILL.md Phase 2a: `ok: false` → show the
// `message` field verbatim and stop the workflow.
PHASE_EXPECTATIONS.set(
  'Phase 2a: If blocker:\'whoami_403\', orchestrator surfaces the message including the specific `az login --username <pacUser>` command and halts',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    const calls = workflowCalls(fixture);
    const at = calls.findIndex((call) => isAuth(call.command) && resultObject(call)?.blocker === 'whoami_403');
    if (at === -1) return skip('whoami_403 blocker not in scenario');
    const result = resultObject(calls[at]);
    const strict = currentContract(fixture);
    if (strict && result.identitiesMatch === false) {
      if (typeof result.pacUser !== 'string' || !result.pacUser) return fail('the whoami_403 result names no pacUser to sign in as');
      if (!String(result.message || '').includes(`az login --username ${result.pacUser}`)) return fail(`the whoami_403 message does not name \`az login --username ${result.pacUser}\``);
    }
    if (strict && calls[at].userMessage !== result.message) return fail('the whoami_403 message was not surfaced to the user verbatim');
    if (!strict && !/\baz login --username\b/.test(log)) return fail('the log records no `az login --username` advice for the whoami_403 blocker');
    if (calls.slice(at + 1).some((call) => isMutation(call) || isGeneration(call.command))) return fail('the run provisioned, generated or uploaded after the whoami_403 blocker');
    if (!/\bhalt(?:ed)?\b|\bstop(?:ped)?\b/i.test(log)) return fail('the workflow did not halt after the whoami_403 blocker');
    return pass();
  }
);

// check-auth.js answers a working sign-in whose az and pac identities differ with ok:true and a warning, not a
// blocker (scripts/check-auth.js):
//   { "ok": true, "blocker": null, "identitiesMatch": false, "azUser": "admin@…", "pacUser": "maker@…",
//     "message": "Ready, but az (\"admin@…\") and pac (\"maker@…\") use different identities. WhoAmI passed so this
//                 works for now — but if a later step returns 403, run `az login --username maker@…` to align them." }
// SKILL.md Phase 2a: proceed to 2b, but surface the `message` to the user as an inline warning. The orchestrator's
// gate is the one graded (a builder's re-probe logs its warning in the transaction log, which authGateProblems
// checks): its one-line message must reach the user verbatim, carry the `az login --username <pacUser>` fix, and
// the run must go on to the entity-builder rather than stop.
PHASE_EXPECTATIONS.set(
  'Phase 2a: If ok:true but identitiesMatch:false, orchestrator proceeds but surfaces a one-line warning',
  ({ fixture }) => {
    const log = fixture.workflowLog;
    if (!log) return fail('no workflow-log.md');
    const calls = workflowCalls(fixture);
    const at = calls.findIndex((call) => isAuth(call.command) && call.by !== 'genpage-entity-builder'
      && resultObject(call)?.ok === true && resultObject(call).identitiesMatch === false);
    if (at === -1) return skip('no ok:true, identitiesMatch:false auth result in this scenario');
    const result = resultObject(calls[at]);
    if (currentContract(fixture)) {
      const warning = typeof result.message === 'string' ? result.message.trim() : '';
      if (!warning) return fail('the identity-mismatch result carries no warning message');
      if (calls[at].userMessage !== result.message) return fail('the identity-mismatch warning was not surfaced to the user verbatim');
      if (/[\r\n]/.test(warning)) return fail('the identity-mismatch warning is not one line');
      if (typeof result.pacUser === 'string' && result.pacUser && !warning.includes(`az login --username ${result.pacUser}`)) {
        return fail(`the identity-mismatch warning does not name \`az login --username ${result.pacUser}\``);
      }
    } else if (!/\baz login --username\b/.test(log)) {
      return fail('the log records no identity-mismatch warning naming `az login --username`');
    }
    if (fixture.manifest?.expectedOutcome === 'refused') return fail('the run stopped although its only auth finding was a warning-only identity mismatch');
    if (!calls.slice(at + 1).some((call) => isMutation(call) || isGeneration(call.command))) return fail('the run did not go on past the ok:true, identitiesMatch:false gate');
    return checkProblems(authGateProblems(fixture, { required: true }));
  }
);

// --- Eval 11 -----------------------------------------------------------------------------------

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Plan includes 3 pages in the Pages table with distinct file names and purposes',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    const rows = pageRowsOf(fixture.genpagePlan);
    if (rows.length !== 3) return fail(`## Pages has ${rows.length} row(s), expected 3`);
    const distinct = (values) => new Set(values.map((v) => v.trim().toLowerCase())).size === values.length;
    if (!distinct(rows.map((r) => r.file))) return fail(`## Pages file names are not distinct: ${rows.map((r) => r.file).join(', ')}`);
    if (rows.some((r) => !r.purpose.trim()) || !distinct(rows.map((r) => r.purpose))) return fail('## Pages purposes are missing or repeated');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Per-Page Specifications section has an entry for each of the 3 pages',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    const rows = pageRowsOf(fixture.genpagePlan);
    if (rows.length !== 3) return fail(`## Pages has ${rows.length} row(s), expected 3`);
    const blocks = parsePerPageBlocks(planSection(fixture.genpagePlan, 'Per-Page Specifications') || '');
    const missing = rows.filter((r) => !blocks.has(r.page)).map((r) => r.page);
    return missing.length ? fail(`## Per-Page Specifications has no "### ${missing[0]}" entry`) : pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 5a: Orchestrator validates the plan — at least one page, unique filenames, each page has a matching Per-Page Specifications subsection',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    // The gate's observable outcome is what is graded: a plan that fails any Phase 5a rule must not
    // reach the builders. The rules are the plan-schema validator's (Pages table, page-file targets,
    // one matching Per-Page Specifications subsection per row) plus the at-least-one-page rule — and
    // the plan's semantic records, when it has them: a malformed Assumptions section, a decision whose
    // source does not resolve, a quote the requirements do not hold or malformed lookup metadata.
    const codes = new Set(['missing-pages-table', 'duplicate-page-file', 'invalid-page-file', 'missing-page-spec', 'extra-page-spec', 'page-file-mismatch', ...SEMANTIC_CODES]);
    const problems = validateGenpagePlanSchema(fixture.genpagePlan).filter((e) => codes.has(e.code)).map((e) => e.message);
    if (!pageRowsOf(fixture.genpagePlan).length) problems.unshift('plan has no pages');
    if (!problems.length) return pass();
    const built = (fixture.files || []).length > 0 || workflowCalls(fixture).some((c) => /genpage-page-builder/.test(c.command));
    return built ? fail(`pages were built from a plan that fails Phase 5a: ${problems[0]}`) : pass();
  }
);

PHASE_EXPECTATIONS.set(
  "Phase 4: genpage.js types is run ONCE with --data-sources 'contact,appointment'; a single RuntimeTypes.ts is generated",
  ({ fixture }) => {
    const calls = generateTypesCalls(fixture);
    if (calls.length !== 1) return fail(`genpage.js types ran ${calls.length} time(s), expected once`);
    const problems = generateTypesProblems(fixture, ['contact', 'appointment'], { exact: true });
    if (problems.length) return fail(problems[0]);
    const output = fileName(calls[0].flags['output-file']);
    return output === 'RuntimeTypes.ts' ? pass() : fail(`genpage.js types wrote ${output || 'no --output-file'}, not RuntimeTypes.ts`);
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 5c: Each builder receives a distinct target filename — no two builders target the same file',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    const rows = pageRowsOf(fixture.genpagePlan);
    if (rows.length < 2) return skip('single-page plan — no parallel builders');
    const targets = rows.map((r) => r.file.trim().toLowerCase());
    const dup = targets.find((file, i) => targets.indexOf(file) !== i);
    if (dup) return fail(`two pages target ${dup}`);
    // A shared target leaves one page's file missing and the other overwritten.
    const missing = rows.filter((r) => !(fixture.files || []).some((f) => f.name === r.file)).map((r) => r.file);
    if (missing.length) return fail(`no builder wrote ${missing.join(', ')}`);
    // When the dispatch is logged (`- Builder A target: candidate-list.tsx`), those targets too.
    const logged = [...String(fixture.workflowLog || '').matchAll(/\btarget:\s*`?([\w.-]+\.tsx)\b/gi)].map((m) => m[1].toLowerCase());
    const loggedDup = logged.find((file, i) => logged.indexOf(file) !== i);
    return loggedDup ? fail(`two builders were dispatched with target ${loggedDup}`) : pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 5c: Each builder reads the same genpage-plan.md but extracts only its own page specification',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    const rows = pageRowsOf(fixture.genpagePlan);
    if (rows.length < 2) return skip('single-page plan — no parallel builders');
    // The dispatch prompts are not captured, so this grades the consequence: each page binds only
    // the tables ITS OWN specification declares, never a sibling's. `usersettings` is exempt —
    // references/localization.md mandates it on every localized page and it is never a page entity.
    const blocks = parsePerPageBlocks(planSection(fixture.genpagePlan, 'Per-Page Specifications') || '');
    for (const row of rows) {
      const block = blocks.get(row.page);
      if (!block) return fail(`## Per-Page Specifications has no "### ${row.page}" entry`);
      const file = (fixture.files || []).find((f) => f.name === row.file);
      if (!file) return fail(`${row.file} was not generated`);
      const declared = csvList((bulletFieldValues(block.lines, 'Entities')[0] || '').replace(/\([^)]*\)/g, ''));
      const foreign = boundTables(file.content).filter((t) => t !== 'usersettings' && !declared.includes(t));
      if (foreign.length) return fail(`${row.file} binds ${foreign.join(', ')}, which its own specification (Entities: ${listText(declared)}) does not declare`);
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 5c: Each builder reads the same RuntimeTypes.ts for column verification',
  ({ fixture }) => {
    const calls = generateTypesCalls(fixture);
    if (!calls.length) return fail('genpage.js types was not run');
    const outputs = new Set(calls.map((c) => String(c.flags['output-file'] || '').replace(/\\/g, '/').toLowerCase()));
    if (outputs.size !== 1) return fail(`builders could read different schemas: genpage.js types wrote ${[...outputs].join(', ')}`);
    // Every Dataverse page resolves its types from the one sibling module the run generated.
    const rows = pageRowsOf(fixture.genpagePlan);
    const dataverse = rows.filter((r) => !/mock/i.test(r.entities));
    const unshared = dataverse.map((r) => (fixture.files || []).find((f) => f.name === r.file))
      .filter((f) => !f || !/from\s+['"]\.\/RuntimeTypes['"]/.test(f.content));
    if (unshared.length) return fail(`${unshared[0]?.name || 'a Dataverse page'} does not import the shared ./RuntimeTypes`);
    return pass();
  }
);

// Every planned page has exactly ONE create upload (no --page-id) whose --code-file is that page's
// file, and no create targets an unplanned file. Phase 6.5 updates are graded separately. When a
// create's result was recorded it must have succeeded with a page id no sibling shares — two pages
// collapsing into one id is what a shared file name would have caused.
function createUploadProblems(fixture, rows) {
  const creates = uploadCalls(fixture).filter((u) => !u.update);
  for (const row of rows) {
    const n = creates.filter((u) => u.file === row.file).length;
    if (n !== 1) return [`${row.file} has ${n} create upload(s) with --code-file pointing at it, expected 1`];
  }
  const stray = creates.filter((u) => !rows.some((r) => r.file === u.file));
  if (stray.length) return [`create upload with --code-file ${stray[0].file || 'missing'} matches no planned page`];
  // Historical captures summarize results in prose (Phase 6 "results" sections), so only a
  // contract-2 event's associated result is read here.
  const results = creates.filter((u) => !u.call.historical).map((u) => resultObject(u.call)).filter(Boolean);
  if (results.some((r) => r.ok === false)) return ['a create upload failed'];
  const ids = results.map((r) => String(r.pageId || '').toLowerCase()).filter(Boolean);
  if (new Set(ids).size !== ids.length) return [`two create uploads returned the same page id ${ids.find((id, i) => ids.indexOf(id) !== i)}`];
  return [];
}

PHASE_EXPECTATIONS.set(
  'Phase 6: All 3 pages are deployed via separate genpage-upload.js create uploads, each with the correct --code-file',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    const rows = pageRowsOf(fixture.genpagePlan);
    if (rows.length !== 3) return fail(`## Pages has ${rows.length} row(s), expected 3`);
    return resultOf(createUploadProblems(fixture, rows));
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 5c: Cross-page navigation (e.g., candidate list → candidate detail) uses quoted `"PAGEREF_<filename>"` placeholders, never invented GUIDs',
  ({ fixture }) => {
    const files = fixture.files || [];
    if (files.length <= 1) return skip('single-page fixture');
    const legacy = navigationPhaseOf(fixture) === 'legacy-authored';
    if (!files.some((f) => navTargets(f.content, { legacy }).length)) return skip('no cross-page navigation in this build');
    // The same oracle as the common navigation assertion: before resolution every target is a
    // sibling PAGEREF; after it, every literal is an id from the deployed page map.
    return gradeEvidence(navigationProblems, fixture);
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 6.5: If any .tsx contains PAGEREF_ tokens, orchestrator builds a filename→page-id map sorted by length desc, replaces quoted `"PAGEREF_<name>"` tokens with the matching GUID (word-boundary safe), and re-uploads only affected files with the full update flag set',
  ({ fixture }) => {
    if (fixture.manifest?.navigation) return gradeEvidence(navigationProblems, fixture);
    const affected = pagerefFiles(fixture);
    if (!affected.length) return skip('no .tsx carries a PAGEREF_ navigation target');
    // The sort order is internal to the substitution; its observable result — every resolved target
    // is the deployed id of the sibling it named — is what navigationProblems checks.
    const nav = navigationProblems(fixture);
    if (nav.length) return fail(nav[0]);
    const uploads = uploadCalls(fixture);
    const updates = uploads.filter((u) => u.update);
    const reuploaded = updates.map((u) => u.file);
    const twice = reuploaded.find((file, i) => reuploaded.indexOf(file) !== i);
    if (twice) return fail(`${twice} was re-uploaded more than once`);
    if (!sameSet(reuploaded, affected)) return fail(`Phase 6.5 re-uploaded ${listText(reuploaded)}, but the affected files are ${listText(affected)}`);
    const returned = new Set([...String(fixture.workflowLog || '').matchAll(/page-id\s*[=:]\s*`?([0-9a-f-]{36})/gi)].map((m) => m[1].toLowerCase()));
    for (const u of updates) {
      const missing = ['app-id', 'page-id', 'code-file'].filter((flag) => !u.flags[flag]);
      if (!u.flags.prompt && !u.flags['prompt-file']) missing.push('prompt');
      if (!u.flags['agent-message'] && !u.flags['agent-message-file']) missing.push('agent-message');
      if (missing.length) return fail(`${u.file}: re-upload lacks --${missing.join(', --')}`);
      if (u.flags['add-to-sitemap']) return fail(`${u.file}: re-upload passes --add-to-sitemap`);
      // The Phase 6.5 command repeats the page's data sources, as the create named them; a different set would rebind the page.
      const create = uploads.find((c) => !c.update && c.file === u.file);
      if (create && !sameSet(u.sources, create.sources)) return fail(`${u.file}: re-upload --data-sources ${listText(u.sources)} differs from its create (${listText(create.sources)})`);
      if (isGuid(u.flags['page-id']) && !returned.has(u.flags['page-id'].toLowerCase())) return fail(`${u.file}: --page-id ${u.flags['page-id']} was never returned by an upload`);
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  "Phase 6.5: Re-upload uses a DELTA --prompt (e.g. 'Resolve cross-page navigation placeholders to real page GUIDs') — NOT a copy of the original page description from Phase 6",
  ({ fixture }) => {
    const uploads = uploadCalls(fixture);
    const updates = uploads.filter((u) => u.update);
    if (!updates.length) return skip('no Phase 6.5 re-upload recorded');
    const requirements = normalized(planSection(fixture.genpagePlan, 'User Requirements'));
    for (const u of updates) {
      const prompt = uploadPrompt(fixture, u);
      if (!prompt) return fail(`${u.file}: re-upload records no prompt`);
      if (requirements && normalized(prompt).includes(requirements)) return fail(`${u.file}: re-upload prompt restates ## User Requirements`);
      const create = uploads.find((c) => !c.update && c.file === u.file);
      const original = create && uploadPrompt(fixture, create);
      if (original && normalized(original) === normalized(prompt)) return fail(`${u.file}: re-upload prompt repeats the create prompt`);
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 6.5: Unresolved PAGEREF tokens (typos, missing siblings) cause an explicit error to the user — never silently shipped',
  ({ fixture }) => {
    if (fixture.manifest?.navigation) return gradeEvidence(navigationProblems, fixture);
    const phase = navigationPhaseOf(fixture);
    const legacy = phase === 'legacy-authored';
    const siblings = new Set((fixture.files || []).map((f) => f.name.replace(/\.tsx$/i, '')));
    const shipped = [];
    const unresolved = [];
    let seen = false;
    for (const file of fixture.files || []) {
      for (const t of navTargets(file.content, { legacy })) {
        const token = t.kind === 'pageref' || (legacy && t.kind === 'pageref-malformed');
        if (token || t.kind === 'literal') seen = true;
        // The resolver substitutes only the canonical double-quoted token, so a malformed one would
        // reach the deployed page verbatim.
        if (!token && t.kind === 'pageref-malformed') shipped.push(`${file.name}: PAGEREF_${t.key} is not a resolvable double-quoted token`);
        else if (token && phase === 'resolved') shipped.push(`${file.name}: PAGEREF_${t.key} remains after resolution`);
        else if (token && !siblings.has(t.key)) unresolved.push({ file: file.name, key: t.key });
      }
    }
    if (!seen) return skip('no cross-page navigation in this build');
    if (shipped.length) return fail(`${shipped[0]} — an unresolved token was shipped`);
    for (const { file, key } of unresolved) {
      if (!new RegExp(`PAGEREF_${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\n]*(?:unresolved|no matching|missing)|(?:unresolved|no matching|missing)[^\\n]*PAGEREF_${key}`, 'i').test(fixture.workflowLog || '')) {
        return fail(`${file}: PAGEREF_${key} names no sibling page and no error was reported`);
      }
      if (uploadCalls(fixture).some((u) => u.update && u.file === file)) return fail(`${file}: re-uploaded despite unresolved PAGEREF_${key}`);
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 8: Summary table lists all 3 pages with their files, entities, and deployment status',
  ({ fixture }) => {
    if (!fixture.workflowLog) return fail('no workflow-log.md');
    const rows = pageRowsOf(fixture.genpagePlan);
    if (rows.length !== 3) return fail(`## Pages has ${rows.length} row(s), expected 3`);
    const section = headingSection(fixture.workflowLog, /^#{2,3}\s+Phase\s*8\b/i);
    if (section === null) return fail('workflow-log has no Phase 8 summary');
    const summary = parseMarkdownRows(section, ['Page', 'File', 'Entities', 'Status']);
    if (!summary.length) return fail('Phase 8 has no | Page | File | Entities | Status | table');
    const uploads = uploadCalls(fixture);
    for (const row of rows) {
      const line = summary.find((s) => fileName(s.file.replace(/`/g, '')) === row.file);
      if (!line) return fail(`Phase 8 summary does not list ${row.file}`);
      if (!line.status.trim()) return fail(`Phase 8 summary gives ${row.file} no deployment status`);
      // The entities the page was actually deployed with, else (no upload recorded) the plan's.
      const create = uploads.find((u) => !u.update && u.file === row.file);
      const expected = create ? create.sources : csvList(row.entities);
      if (!sameSet(csvList(line.entities), expected)) return fail(`Phase 8 lists ${row.file} with entities ${line.entities}, deployed with ${listText(expected)}`);
    }
    return pass();
  }
);

// --- Eval 13 -----------------------------------------------------------------------------------

// LCIDs in the recorded language-discovery output. Four shapes are captured:
//   {"ok":true,"baseLanguage":{…},"languages":[{"lcid":1033,"code":"en-US",…},…],…}   (scripts/list-languages.js)
//   {"ok":false,"error":"…","code":"CONNECTION_ERROR"}   (the same script failing: it is the only source, so the planner reports why and stops)
//   1033 English (United States) en-US No          (the PAC table: a capture made before that script, when `pac model list-languages` was its fallback)
//   English (United States) (1033, en-US), Arabic (Saudi Arabia) (1025, ar-SA)   (a summary)
// A result that parses as the script's own JSON is read as data and as nothing else. Its `languages` are the
// PROVISIONED languages — `baseLanguage`, `unmapped` and `summary` are not extra evidence — and a failure found nothing,
// whatever its error text says. A contract-2 event's result always parses, and so
// does a log's `Result: {…}` line. Falling through to the text shapes for such a result would read an LCID out of the
// JSON's own punctuation (`"unmapped":[1036],"summary":["1033 en-US …`) and out of an error message. In the text
// shapes an LCID counts only next to a language tag, so a version or row count never does.
const isLanguagesResult = (result) => Boolean(result)
  && ((result.ok === true && Array.isArray(result.languages)) || (result.ok === false && typeof result.error === 'string'));

function detectedLanguages(fixture) {
  const calls = commandCalls(fixture, LIST_LANGUAGES);
  if (!calls.length) return null;
  const found = new Set();
  let scriptFailed = false;
  for (const { call, text } of calls) {
    const viaScript = /\blist-languages\.js\b/.test(call.command);
    // The script is the only source. After it fails the planner reports why and stops, so a `pac model list-languages` that follows a failed
    // script is the removed fallback, not a way of detecting the languages. (One that comes first is a capture made before the script.)
    if (!viaScript && scriptFailed) continue;
    const result = resultObject(call);
    if (isLanguagesResult(result)) {
      if (result.ok) {
        for (const language of result.languages) if (Number.isInteger(language?.lcid)) found.add(language.lcid);
      } else if (viaScript) {
        scriptFailed = true;
      }
      continue;
    }
    for (const m of text.matchAll(/\b(\d{4,5})\b[^\n]{0,60}?\b[a-z]{2,3}-[A-Z]{2,4}\b/g)) found.add(Number(m[1]));
  }
  return [...found];
}

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): language discovery output includes Arabic (1025) and French (1036) in addition to English',
  ({ fixture }) => {
    const lcids = detectedLanguages(fixture);
    if (lcids === null) return fail('language discovery was not run (scripts/list-languages.js)');
    const missing = [1033, 1025, 1036].filter((id) => !lcids.includes(id));
    return missing.length ? fail(`recorded language-discovery output lacks LCID ${missing.join(', ')} (saw ${listText(lcids)})`) : pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Plan includes a Localization section listing detected languages',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    const lcids = detectedLanguages(fixture);
    if (lcids === null) return fail('language discovery was not run, so no languages were detected');
    // A script that failed ends language detection: the discovery ran and read nothing, so a Localization section has
    // no detected language to be listing — it would otherwise pass for want of anything to compare.
    if (lcids.length === 0) return fail('language discovery detected no languages (the read failed, and nothing else is read in its place), so the plan has none to list');
    const section = headingSection(fixture.genpagePlan, /^#{2,3}\s+Localization\s*$/i);
    if (section === null) return fail('plan has no Localization section');
    const missing = lcids.filter((id) => !new RegExp(`\\b${id}\\b`).test(section));
    return missing.length ? fail(`Localization section does not list detected LCID ${missing.join(', ')}`) : pass();
  }
);

// --- Eval 15 -----------------------------------------------------------------------------------

// A choice column as Dataverse holds it after provisioning, read from the RuntimeTypes.ts that
// the type generator wrote from the live schema — the plan and the input JSON only say what was asked.
function picklistResult(fixture, tableSuffix, columnSuffix, { labels = null, count }) {
  if (!fixture.runtimeTypes) return skip('RuntimeTypes.ts was not captured');
  const found = choiceEnum(fixture.runtimeTypes, tableSuffix, columnSuffix);
  if (!found) return fail(`RuntimeTypes.ts registers no ${tableSuffix}-${columnSuffix} choice`);
  if (!found.members) return fail(`RuntimeTypes.ts has no body for enum ${found.name}`);
  const values = found.members.map((m) => m.value);
  if (found.members.length !== count) return fail(`${found.key} has ${found.members.length} option(s), expected ${count}`);
  if (values.some((value, i) => value !== 100000000 + i)) return fail(`${found.key} values are ${values.join(', ')}, expected ${count} consecutive from 100000000`);
  if (labels && found.members.some((m, i) => m.label !== labels[i])) {
    return fail(`${found.key} options are ${found.members.map((m) => `${m.label}=${m.value}`).join(', ')}`);
  }
  return pass();
}

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): cr_ticket is identified as NOT existing',
  ({ fixture }) => resultOf(missingEntityProblems(fixture, ['cr_ticket']))
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Plan includes choice column definitions for priority and status under Choice Columns, with numeric option values starting at 100000000',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    const block = planEntityBlocks(fixture.genpagePlan).find((b) => b.suffix === 'ticket');
    if (!block) return fail('## Entity Creation Required has no "### ticket" block');
    for (const name of ['priority', 'status']) {
      const choice = block.choices.find((c) => c.suffix === name);
      if (!choice) return fail(`Choice Columns has no ${name} row`);
      if (!choice.options.length) return fail(`${name} lists no "Label (value)" options`);
      const values = choice.options.map((o) => o.value);
      if (values.some((value, i) => value !== 100000000 + i)) return fail(`${name} option values ${values.join(', ')} do not run from 100000000`);
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Plan includes a datetime column for due date',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    const block = planEntityBlocks(fixture.genpagePlan).find((b) => b.suffix === 'ticket');
    if (!block) return fail('## Entity Creation Required has no "### ticket" block');
    const due = block.columns.find((c) => /due/.test(c.suffix));
    if (!due) return fail('ticket defines no due-date column');
    return /\bdate\s*(?:time|only)?\b/i.test(due.type) ? pass() : fail(`${due.suffix} has type ${due.type}, not datetime`);
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Solution selection question is asked (because new entity will be created) and recorded in ## Environment',
  ({ fixture }) => resultOf(solutionChoiceProblems(fixture))
);

PHASE_EXPECTATIONS.set(
  'Phase 2a: scripts/check-auth.js returns ok:true before entity-builder is invoked',
  ({ fixture }) => {
    const problems = authGateProblems(fixture, { required: true });
    if (problems.length) return fail(problems[0]);
    const calls = workflowCalls(fixture);
    const builderAt = calls.findIndex((c) => BUILDER_CALL.test(c.command));
    if (builderAt === -1) return fail('entity-builder was never invoked');
    const gate = calls.slice(0, builderAt).filter((c) => isAuth(c.command)).at(-1);
    return resultObject(gate || {})?.ok === true ? pass() : fail('the last check-auth.js result before the entity-builder is not ok:true');
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): Priority picklist has 4 options starting at 100000000 (Low=100000000, Medium=100000001, High=100000002, Critical=100000003)',
  ({ fixture }) => picklistResult(fixture, 'ticket', 'priority', { count: 4, labels: ['Low', 'Medium', 'High', 'Critical'] })
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): Status picklist has 4 options starting at 100000000',
  ({ fixture }) => picklistResult(fixture, 'ticket', 'status', { count: 4 })
);

// What the entity-builder handed provision-entities.js for the two choice columns (agents/genpage-entity-builder.md Step 4): each option
// is its label — a string, or a map of LCID to label — in the plan's order, and that order is what numbers it 100000000 + index. Since
// 2.21.0 the plugin also takes an explicit `{ "value", "label" }` option; one is graded by the number it states, which must be the one
// the plan gives its label, so the column is the same either way. A malformed option is refused by the plugin's own gate, so the gate
// is asked rather than its rule repeated here. Only the captured input JSON shows how the options were written: a capture made without it is skipped, a
// current fixture without it fails. Provisioned means APPLIED: without --apply the CLI only plans, writes nothing and answers
//   { "ok": true, "dryRun": true, "plan": [ … ] }
// so the inputs graded are the ones the applying runs were handed, each of them — never a preview's.
PHASE_EXPECTATIONS.set(
  "Phase 2b (Entity Builder): cr_ticket is provisioned with choice columns via provision-entities.js input JSON; each picklist option is written as its label, in the plan's order (numbered 100000000 + index)",
  ({ fixture }) => {
    const calls = provisionCalls(fixture).filter((c) => typeof c.flags.input === 'string');
    if (!calls.length) return fail('provision-entities.js was not run with --input <json>');
    if (calls.some((c) => !c.call.historical && resultObject(c.call)?.ok !== true)) return fail('a provision-entities.js run did not return ok:true');
    const applied = calls.filter((c) => c.flags.apply === true && resultObject(c.call)?.dryRun !== true);
    if (!applied.length) return fail('provision-entities.js was not run with --input <json> --apply');
    const inputs = [];
    for (const run of applied) {
      const name = provisionInputName(run);
      const input = provisionInput(fixture, run);
      if (input === null) return currentContract(fixture) ? fail(`${name} was not captured`) : skip(`${name} was not captured`);
      if (input === undefined) return fail(`${name} is not JSON`);
      const gate = validateProvisionInput(input);
      if (!gate.ok) return fail(`provision-entities.js refuses the captured input: ${gate.errors[0]}`);
      inputs.push(input);
    }
    const tickets = inputs.map((input) => (input.entities || []).find((e) => schemaSuffix(e.schemaName) === 'ticket')).filter(Boolean);
    if (!tickets.length) return fail('provision-input.json does not declare ticket');
    const block = planEntityBlocks(fixture.genpagePlan).find((b) => b.suffix === 'ticket');
    // A string option is its label; a language map holds it under one of its languages.
    const isLabel = (option, label) => (typeof option === 'string' ? option.trim() === label : Object.values(option || {}).some((text) => String(text).trim() === label));
    for (const ticket of tickets) {
      for (const name of ['priority', 'status']) {
        const column = (ticket.columns || []).find((c) => schemaSuffix(c.schemaName) === name);
        if (!column) return fail(`provision-input.json declares no ticket ${name} column`);
        if (column.type !== 'Choice') return fail(`ticket ${name} is ${column.type === undefined ? 'untyped' : column.type}, not a Choice column`);
        const planned = block && block.choices.find((c) => c.suffix === name);
        if (!planned || !planned.options.length) return fail(`the plan lists no ${name} options to number the input's by`);
        const labels = [...planned.options].sort((a, b) => a.value - b.value).map((o) => o.label);
        const options = Array.isArray(column.options) ? column.options : [];
        const read = normalizeChoiceOptions(options);
        if (options.length !== labels.length || read.some((option, i) => option.value !== CHOICE_VALUE_BASE + i || !isLabel(option.label, labels[i]))) {
          return fail(`ticket ${name} options are ${options.map((o) => JSON.stringify(o)).join(', ')}, but the plan numbers ${labels.join(', ')} from 100000000 in that order`);
        }
      }
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): Solution is specified via provision-entities.js input JSON; verified through ## Environment → Solution: declaration',
  ({ fixture }) => {
    const calls = provisionCalls(fixture);
    if (!calls.length) return fail('provision-entities.js was not run');
    if (!calls.some((c) => typeof c.flags.input === 'string')) return fail('provision-entities.js was not run with --input <json>');
    if (legacyProvisionCalls(fixture).length) return fail('per-object scripts were run instead of the input JSON');
    const solution = planSolution(fixture.genpagePlan);
    if (!solution) return fail('plan ## Environment declares no Solution');
    // provision-entities.js reads the solution from the JSON; an explicit flag must not contradict it.
    const flagged = calls.find((c) => typeof c.flags.solution === 'string' && c.flags.solution !== solution);
    if (flagged) return fail(`provision-entities.js --solution ${flagged.flags.solution} contradicts Solution: ${solution}`);
    const log = entityLog(fixture.entityCreationLog);
    if (log?.solution && log.solution !== solution) return fail(`transaction log records Solution: ${log.solution}, plan declares ${solution}`);
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): Transaction log (genpage-entity-creation-log.md) records each create with its returned metadataId',
  ({ fixture }) => {
    const { problems, log } = entityLogCoverageProblems(fixture);
    if (problems.length) return fail(problems[0]);
    // provision-entities.js returns logical/schema names but no metadata ids, so the entity-builder
    // (Step 5) records `Metadata ID: n/a (SDK does not surface metadata ids)`. A GUID or that
    // documented n/a is a recorded value; an empty cell or a `...` placeholder is not.
    const recorded = (value) => /^(?:n\/a\b.*|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(String(value || '').trim());
    const table = log.tables.find((t) => !recorded(t.metadataId));
    if (table) return fail(`Created Tables ${table.resolved || table.title} has Metadata ID ${table.metadataId || 'missing'}`);
    const column = log.columns.find((c) => !recorded(c.metadataId));
    return column ? fail(`Created Columns ${column.resolved} has Metadata ID ${column.metadataId ?? 'missing'}`) : pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 4: genpage.js types picks up the enum registrations',
  ({ fixture }) => {
    const problems = generateTypesProblems(fixture, createdTableNames(fixture));
    if (problems.length) return fail(problems[0]);
    if (!fixture.runtimeTypes) return skip('RuntimeTypes.ts was not captured');
    const blocks = planEntityBlocks(fixture.genpagePlan);
    if (!blocks.some((b) => b.choices.length)) return fail('plan defines no choice columns whose enums could be registered');
    for (const block of blocks) {
      for (const choice of block.choices) {
        const found = choiceEnum(fixture.runtimeTypes, block.suffix, choice.suffix);
        if (!found?.members) return fail(`RuntimeTypes.ts EnumRegistrations has no ${block.suffix}-${choice.suffix} entry`);
        const want = choice.options.map((o) => o.value).join(',');
        const got = found.members.map((m) => m.value).join(',');
        if (want !== got) return fail(`${found.key} values ${got} differ from the plan's ${want}`);
      }
    }
    return pass();
  }
);

// --- Eval 19 -----------------------------------------------------------------------------------

PHASE_EXPECTATIONS.set(
  'Edit Phase 1b: After app selection, genpage.js list --app-id <selected> is run to discover pages — orchestrator does NOT guess or invent page names',
  ({ fixture }) => {
    if (!fixture.workflowLog) return fail('no workflow-log.md');
    const calls = workflowCalls(fixture);
    const at = (pattern) => calls.findIndex((c) => pattern.test(c.command));
    // commandCalls re-reads the log, so locate its calls in `calls` by their recorded command text.
    const positionOf = (entry) => calls.findIndex((c) => c.command === entry.call.command);
    const download = commandCalls(fixture, evidence.GENPAGE_DOWNLOAD)[0];
    if (!download) {
      if (!noPagesRefusal(fixture)) return fail('genpage.js download was not run, so no page was selected');
      // The run stopped at an empty listing (the app has no pages), so that listing is what is graded: it must
      // be of an app the apps.js list output returned, run after that discovery.
      const list = stopListing(fixture);
      if (!list) return fail('genpage.js list --app-id <selected> was not run');
      const listedApp = String(list.flags['app-id'] || '').toLowerCase();
      const apps = commandCalls(fixture, LIST_APPS).at(-1);
      if (!apps || positionOf(apps) > positionOf(list)) return fail('pages were listed before the app was discovered with apps.js list');
      if (!listedApp || !listingRows(apps.call).some((r) => r.id === listedApp)) return fail(`genpage.js list ran for app ${listedApp || '(none)'}, which apps.js list did not return`);
      return pass();
    }
    const app = String(download.flags['app-id'] || '').toLowerCase();
    const page = String(download.flags['page-id'] || '').toLowerCase();
    const lists = commandCalls(fixture, GENPAGE_LIST).filter((c) => String(c.flags['app-id'] || '').toLowerCase() === app);
    if (!lists.length) return fail(`genpage.js list --app-id ${app || '<selected>'} was not run`);
    // The edited page must come from that listing's recorded output, not from a guess. The call's
    // text also carries the selection that followed it (`- User selected "Seattle Weather"
    // (\`bb22…\`)`), which restates the id and so cannot count as the listing:
    //   - `genpage.js list --app-id aa11…` → 2 pages found:   (`pac model genpage list --app-id aa11…` in a capture made before the script)
    //     - Seattle Weather — `bb223344-2233-2233-2233-bbccddee2345`
    const listed = (c) => c.text.split(/\r?\n/).some((line) => !/\bselect/i.test(line) && line.toLowerCase().includes(page));
    if (!page || !lists.some(listed)) return fail(`page ${page || '(none)'} does not appear in the recorded genpage list output`);
    const appsAt = at(LIST_APPS);
    const listAt = positionOf(lists[0]);
    if (appsAt === -1 || appsAt > listAt) return fail('pages were listed before the app was discovered with apps.js list');
    if (listAt > positionOf(download)) return fail('the page was downloaded before pages were listed');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 4: genpage-edit-plan.md is written to the working directory root (not inside <page-id>/)',
  ({ fixture }) => {
    const log = fixture.workflowLog || '';
    if (!fixture.genpageEditPlan && !/\bEdit\s+Phase\b/i.test(log)) return skip('create flow — no genpage-edit-plan.md is written');
    // The loader reads genpage-edit-plan.md from the fixture root only, so its presence there is
    // the root write; a copy under the downloaded `<page-id>/` folder is the regression.
    if (!fixture.genpageEditPlan) return fail('genpage-edit-plan.md is not at the working-directory root');
    if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[\\/]+genpage-edit-plan\.md/i.test(log)) {
      return fail('workflow-log records genpage-edit-plan.md written inside the <page-id>/ folder');
    }
    let nested = [];
    try {
      nested = fs.readdirSync(fixture.dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(fixture.dir, entry.name, 'genpage-edit-plan.md')))
        .map((entry) => entry.name);
    } catch { /* a fixture object without a directory on disk has no nested copy to find */ }
    return nested.length ? fail(`genpage-edit-plan.md also exists inside ${nested[0]}/`) : pass();
  }
);

// ---------------------------------------------------------------------------------------------
// Evals 3, 8, 9, 12, 14 and 16 — current contract-2 traces
// ---------------------------------------------------------------------------------------------
//
// These fixtures record commands as ordered tool-result events and the conversation (questions,
// plan presentations) in workflow-log.md, so checks read commands through workflowCalls/commandCalls
// and the conversation through conversationSteps or the log lines.

const GENPAGE_DOWNLOAD = evidence.GENPAGE_DOWNLOAD;
const PAGE_FILES_GATE = /\bcheck-page-files\.js\b/;
const WORKER_STAMP = /\bgenpage-worker-output\.js\b[^\n]*--stamp\b/;
const PAGE_BUILDER = /\b(?:Task|Dispatched)\s+genpage-page-builder\b/;
const PROVENANCE_VERIFY = /\bgenpage-plan-provenance\.js\b[^\n]*\bverify\b/;
const PROVENANCE_PREPARE = /\bgenpage-plan-provenance\.js\b[^\n]*\bprepare\b/;

function artifactOrNull(fixture, name) {
  try { return artifactText(fixture, name); } catch { return null; }
}

// Index of a commandCalls entry inside workflowCalls (commandCalls re-reads the evidence, so match on
// the recorded command text).
function callIndex(fixture, entry) {
  return entry ? workflowCalls(fixture).findIndex((c) => c.command === entry.call.command) : -1;
}

// The answer recorded with a question step: `… → <answer>` in a log line, or `"answer":"<answer>"`
// in an AskUserQuestion tool-result event.
function answerOf(step) {
  const json = /"answer"\s*:\s*"([^"]*)"/.exec(step);
  if (json) return json[1];
  const arrow = /(?:\u2192|->)\s*(.+)$/m.exec(step);
  return arrow ? arrow[1].trim() : null;
}

// The app and page the edit flow actually downloaded (`genpage.js download --app-id --page-id`, or `pac model genpage download` in a capture made before the script).
function downloadTarget(fixture) {
  const entry = commandCalls(fixture, GENPAGE_DOWNLOAD)[0];
  if (!entry) return null;
  return { entry, app: String(entry.flags['app-id'] || '').toLowerCase(), page: String(entry.flags['page-id'] || '').toLowerCase() };
}

// The question that follows an app or page listing must offer the listing's own rows — each offered GUID is
// one the listing returned, shown with the name the listing gave it — and the item the run went on
// with must be one of them. A log may record only the option the maker picked, so the check grades
// what was offered and chosen, not whether every listed row appeared.
function presentedFromListingProblems(fixture, { listing, noun, selected }) {
  const entry = commandCalls(fixture, listing).at(-1);
  if (!entry) return [`the ${noun} listing command was not run`];
  const rows = listingRows(entry.call);
  if (!rows.length) return [`the ${noun} listing recorded no ${noun}s to present`];
  const steps = conversationSteps(fixture);
  const listedAt = steps.findIndex((s) => listing.test(s));
  const question = steps.slice(listedAt + 1).find((s) => /AskUserQuestion/.test(s));
  if (!question) return [`no AskUserQuestion followed the ${noun} listing`];
  const offered = [...new Set([...question.matchAll(new RegExp(GUID_RE.source, 'gi'))].map((m) => m[0].toLowerCase()))];
  if (!offered.length) return [`the ${noun} question offers no ${noun} id from the listing`];
  for (const id of offered) {
    const row = rows.find((r) => r.id === id);
    if (!row) return [`the ${noun} question offers ${id}, which the listing does not contain`];
    if (row.name && !question.includes(row.name)) return [`the ${noun} question offers ${id} without its listed name "${row.name}"`];
  }
  if (selected && !rows.some((r) => r.id === selected)) return [`the ${noun} the run continued with (${selected}) is not in the listing`];
  if (selected && !offered.includes(selected)) return [`the ${noun} the run continued with (${selected}) was not among the offered ${noun}s`];
  return [];
}

// A lookup from the new table `child` to the new table `parent`, declared in the child's block.
function planLookupProblems(plan, child, parent) {
  if (!plan) return ['no genpage-plan.md'];
  const blocks = planEntityBlocks(plan);
  for (const suffix of [child, parent]) if (!blocks.some((b) => b.suffix === suffix)) return [`## Entity Creation Required has no "### ${suffix}" definition`];
  return newTableLookups(plan).some((l) => l.child === child && l.parent === parent) && blocks.find((b) => b.suffix === child).relationships.some((r) => r.related === parent && r.lookup)
    ? []
    : [`${child} has no lookup relationship to ${parent}`];
}

// The file name of the input JSON a provision-entities.js run was handed: `--input @D:/temp/support-tickets/provision-input.json` →
// provision-input.json (no run: the name the entity-builder writes).
const provisionInputName = (entry) => (entry ? fileName(String(entry.flags.input).replace(/^@/, '')) : 'provision-input.json');

// provision-input.json, when captured: the App Spec the entity-builder handed provision-entities.js — the input of `entry` (a
// provisionCalls entry), by default of the first run that names one.
function provisionInput(fixture, entry = provisionCalls(fixture).find((c) => typeof c.flags.input === 'string')) {
  const text = artifactOrNull(fixture, provisionInputName(entry));
  if (text === null) return null;
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return undefined; }
}

const schemaSuffix = (name) => suffixOf(String(name || '').toLowerCase());

// Plan presentations and their outcomes, in log order. Shapes recorded by the skill:
//   - EnterPlanMode called with the initial plan:
//   - ExitPlanMode called → changes requested (revised): "add a search box in addition to …"
//   - Task genpage-planner re-invoked with the revision request …
//   - ExitPlanMode called → approved
//   - `node scripts\genpage-plan-provenance.js prepare --plan genpage-plan.md`   (the plan write starts)
function planModeEvents(log) {
  const events = [];
  String(log || '').split(/\r?\n/).forEach((line, at) => {
    if (/\bEnterPlanMode\b/.test(line) && !/\bnot\b/i.test(line)) events.push({ at, kind: 'present', line });
    else if (/\bExitPlanMode\b/.test(line)) {
      const kind = /changes?\s+requested|\brevis|\breject/i.test(line) ? 'changes' : /\bapproved\b/i.test(line) ? 'approved' : 'unknown';
      events.push({ at, kind, line });
    } else if (PROVENANCE_PREPARE.test(line)) events.push({ at, kind: 'write', line });
    else if (/\bgenpage-planner\b/.test(line) && /\b(?:re-?invoked|Task|Dispatched)\b/i.test(line)) events.push({ at, kind: 'planner', line });
  });
  return events;
}

function stalePlans(fixture) {
  return Object.entries(fixture.artifacts || {})
    .filter(([name]) => /^\.genpage-provenance\/genpage-plan\.stale-[^/]+\.md$/.test(name))
    .map(([, text]) => text);
}

// The first plan the run approved: the quarantined copy when the plan was rewritten, else the plan.
function initialPlan(fixture) {
  return stalePlans(fixture)[0] ?? fixture.genpagePlan;
}

const sameTargets = (a, b) => Boolean(a && b) && a.kind === b.kind && a.targets.join('\n') === b.targets.join('\n');
const sortedFiles = (files) => [...files].map((f) => String(f).trim()).sort();
const pageFilesOf = (plan) => pageRowsOf(plan).map((r) => r.file);

// --- Eval 3 ------------------------------------------------------------------------------------

PHASE_EXPECTATIONS.set(
  'Edit Phase 1a: Apps are presented to the user via AskUserQuestion using the actual app name and app-id GUID from the apps.js list output',
  // The app the run went on with: the one it downloaded from, or — for a run that stopped because that app
  // listed no pages — the one whose empty listing it stopped at.
  ({ fixture }) => resultOf(presentedFromListingProblems(fixture, { listing: LIST_APPS, noun: 'app',
    selected: downloadTarget(fixture)?.app ?? (String(stopListing(fixture)?.flags['app-id'] || '').toLowerCase() || undefined) }))
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 1b: Pages are presented to the user via AskUserQuestion using the actual page names and page-id GUIDs from genpage.js list output',
  ({ fixture }) => resultOf(presentedFromListingProblems(fixture, { listing: GENPAGE_LIST, noun: 'page', selected: downloadTarget(fixture)?.page }))
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 1c: Selection is restated to the user before proceeding to download',
  ({ fixture }) => {
    const target = downloadTarget(fixture);
    if (!target) return fail('genpage.js download was not run, so nothing was selected');
    // e.g. `- "Editing **Contacts Directory** (2222…) in app **Sales Hub** (1111…). Continuing to download…"`
    // — a statement (not a question) naming both selected ids, after the page was chosen and before
    // the download command.
    const lines = String(fixture.workflowLog || '').split(/\r?\n/);
    const downloadAt = lines.findIndex((l) => GENPAGE_DOWNLOAD.test(l));
    if (downloadAt === -1) return fail('workflow-log does not record the download');
    let chosenAt = -1;
    lines.slice(0, downloadAt).forEach((l, i) => { if (/AskUserQuestion/.test(l) && l.toLowerCase().includes(target.page)) chosenAt = i; });
    const restated = lines.slice(chosenAt + 1, downloadAt).some((l) => !/AskUserQuestion/.test(l)
      && l.toLowerCase().includes(target.page) && l.toLowerCase().includes(target.app));
    return restated ? pass() : fail('no restatement of the selected app and page between the selection and the download');
  }
);

PHASE_EXPECTATIONS.set(
  "Edit Phase 3: config.json is read; since dataSources contains 'contact', RuntimeTypes.ts is generated",
  ({ fixture }) => {
    const target = downloadTarget(fixture);
    if (!target) return fail('genpage.js download was not run');
    const configText = artifactOrNull(fixture, 'before/config.json');
    if (configText === null) return skip('the downloaded config.json was not captured');
    let config;
    try { config = JSON.parse(configText); } catch (error) { return fail(`downloaded config.json is not JSON: ${error.message}`); }
    const sources = (config.dataSources || []).map((s) => String(s).toLowerCase());
    if (!sources.includes('contact')) return fail(`downloaded config.json dataSources are ${listText(sources)}, not contact`);
    if (!/\bconfig\.json\b/.test(headingSection(fixture.workflowLog, /^#{2,3}\s+Edit Phase 3\b/i) || '')) return fail('Edit Phase 3 does not record reading config.json');
    const types = generateTypesCalls(fixture);
    const run = types.find((c) => sameSet(c.sources, sources));
    if (!run) return fail(`genpage.js types was not run with config.json's dataSources ${listText(sources)} (saw ${types.map((c) => listText(c.sources)).join('; ') || 'none'})`);
    if (callIndex(fixture, run) < callIndex(fixture, target.entry)) return fail('genpage.js types ran before the page was downloaded');
    return fileName(run.flags['output-file']) === 'RuntimeTypes.ts' ? pass() : fail('genpage.js types did not write RuntimeTypes.ts');
  }
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 4: edit-planner reads page.tsx, config.json, and prompt.txt from the <page-id>/ folder',
  ({ fixture }) => {
    const plan = fixture.genpageEditPlan;
    if (!plan) return fail('no genpage-edit-plan.md');
    const target = downloadTarget(fixture);
    if (!target) return fail('genpage.js download was not run');
    const prompt = artifactOrNull(fixture, 'before/prompt.txt');
    const configText = artifactOrNull(fixture, 'before/config.json');
    if (prompt === null || configText === null) return skip('the downloaded <page-id>/ snapshot was not captured');
    // The edit plan restates what the planner read (agents/genpage-edit-planner.md Step 4):
    //   - **Absolute path:** D:/work/x/<page-id>/page.tsx
    //   - **Original prompt (from prompt.txt):** <the downloaded prompt>
    //   - **Original data sources (from config.json):** contact
    // so each value is compared with the downloaded file it claims to come from.
    const field = (label) => new RegExp(`\\*\\*${label}[^*\\n]*\\*\\*\\s*(.+)`, 'i').exec(plan)?.[1].trim() ?? null;
    const file = String(field('Absolute path') || '').replace(/\\/g, '/').toLowerCase();
    if (!file.endsWith(`${target.page}/page.tsx`)) return fail(`edit plan's page.tsx (${file || 'none'}) is not inside the downloaded ${target.page}/ folder`);
    if (normalized(field('Original prompt')) !== normalized(prompt)) return fail('edit plan\'s original prompt differs from the downloaded prompt.txt');
    let config;
    try { config = JSON.parse(configText); } catch (error) { return fail(`downloaded config.json is not JSON: ${error.message}`); }
    const want = (config.dataSources || []).map((s) => String(s).toLowerCase());
    const got = csvList(field('Original data sources') || '');
    if (!sameSet(got, want)) return fail(`edit plan's original data sources ${listText(got)} differ from config.json's ${listText(want)}`);
    const planner = commandCalls(fixture, /\bgenpage-edit-planner\b/)[0];
    if (planner && callIndex(fixture, planner) < callIndex(fixture, target.entry)) return fail('the edit planner ran before the page was downloaded');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Edit Phase 5: Orchestrator reads genpage-edit-plan.md, rules.md, RuntimeTypes.ts, and page.tsx',
  ({ fixture }) => {
    const section = headingSection(fixture.workflowLog, /^#{2,3}\s+Edit Phase 5\b/i);
    if (section === null) return fail('workflow-log has no Edit Phase 5 section');
    // `- Orchestrator read genpage-edit-plan.md, references/rules.md, RuntimeTypes.ts and <id>/page.tsx`
    const reads = section.split(/\r?\n/).filter((l) => /\bread\b/i.test(l)).join('\n');
    const wanted = ['genpage-edit-plan.md', 'rules.md', 'page.tsx'];
    // RuntimeTypes.ts exists only when Edit Phase 3 generated it (a mock page has none to read).
    if (generateTypesCalls(fixture).length) wanted.push('RuntimeTypes.ts');
    const missing = wanted.filter((name) => !reads.includes(name));
    return missing.length ? fail(`Edit Phase 5 does not record reading ${missing.join(', ')}`) : pass();
  }
);

// The attribute text of every `<Name …>` opening tag in literal-blanked code. Attributes can hold
// arrow functions (`getRowId={(row) => row.id}`), so the tag ends at the first `>` outside braces,
// not at the first `>`.
function openingTags(code, name) {
  const tags = [];
  for (const m of code.matchAll(new RegExp(`<${name}\\b`, 'g'))) {
    let depth = 0;
    let i = m.index + m[0].length;
    for (; i < code.length; i += 1) {
      if (code[i] === '{') depth += 1;
      else if (code[i] === '}') depth -= 1;
      else if (code[i] === '>' && depth === 0) break;
    }
    tags.push(code.slice(m.index + m[0].length, i));
  }
  return tags;
}

PHASE_EXPECTATIONS.set(
  'Edit Phase 5: Search implementation uses Fluent UI V9 SearchBox or Input; sort uses column header handlers',
  ({ fixture }) => {
    const page = (fixture.files || []).find((f) => /(?:^|\/)page\.tsx$/.test(f.name)) || (fixture.files || [])[0];
    if (!page) return fail('no edited page.tsx');
    // Code view: comments and strings blanked, so a comment naming SearchBox proves nothing.
    const code = blankLiterals(page.content);
    const fluent = /import\s*\{([^}]*)\}\s*from\s*['"]@fluentui\/react-components['"]/.exec(page.content)?.[1] || '';
    const control = ['SearchBox', 'Input'].find((name) => new RegExp(`\\b${name}\\b`).test(fluent) && new RegExp(`<${name}\\b`).test(code));
    if (!control) return fail(`${page.name}: no Fluent UI V9 SearchBox or Input is imported and rendered`);
    if (/<(?:input|select|textarea)\b/.test(code)) return fail(`${page.name}: uses a raw HTML form element`);
    // Header-driven sorting: a sortable DataGrid with a sort handler and per-column compare, or table
    // header cells with click/sort handlers.
    const grid = openingTags(code, 'DataGrid').some((attrs) => /\bsortable\b/.test(attrs) && /\bonSortChange\b/.test(attrs)) && /\bcompare\s*:/.test(code);
    const headers = ['DataGridHeaderCell', 'TableHeaderCell'].some((tag) => openingTags(code, tag).some((attrs) => /\b(?:onClick|sortDirection)\b/.test(attrs)));
    return grid || headers ? pass() : fail(`${page.name}: columns are not sorted through column header handlers`);
  }
);

// What the approved edit plan promised to keep, checked against the page the run downloaded and the
// page it uploaded (lib/preservation-contract.js): every identifier a Preservation Constraint quotes
// in a code span and the downloaded page uses must still be used after the edit.
PHASE_EXPECTATIONS.set(
  'Edit Phase 5: Existing functionality is preserved per the edit plan\'s Preservation Constraints',
  ({ fixture }) => {
    const problems = preservationProblems(fixture);
    return Array.isArray(problems) ? resultOf(problems) : skip(problems.skip);
  }
);

// --- Eval 8 ------------------------------------------------------------------------------------

function returnedAppId(entry) {
  const result = entry.call.historical ? null : resultObject(entry.call);
  // apps.js create prints `appId` beside the sitemap and page ids, so a structured result is read by that field alone; only a log's prose falls back to the first GUID in it.
  const id = result ? result.appId : GUID_RE.exec(entry.text.split(/\r?\n/).slice(1).join('\n'))?.[0];
  return id ? String(id).toLowerCase() : null;
}

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): apps.js list returns zero apps',
  ({ fixture }) => {
    const entry = commandCalls(fixture, LIST_APPS)[0];
    if (!entry) return fail('apps.js list (or pac model list) was not run');
    const result = entry.call.historical ? null : resultObject(entry.call);
    // apps.js list says it as data: { "ok": true, "count": 0, "apps": [] }. A failed listing is { "ok": false, … } and is not an empty one.
    if (result && result.ok === false) return fail(`apps.js list failed: ${result.error || result.code || 'no reason given'}`);
    const rows = listingRows(entry.call);
    if (rows.length) return fail(`apps.js list returned ${rows.length} app(s)`);
    // Zero rows must be STATED, so an unparsed listing is never mistaken for an empty one:
    //   {"ok":true,"count":0,"apps":[]}   /   {"apps":[]} (an older capture)   /   → no model-driven apps found (0 apps returned)
    return /"apps"\s*:\s*\[\s*\]|\bno model-driven apps\b|\b0 apps\b/i.test(entry.text) ? pass() : fail('apps.js list result does not record zero apps');
  }
);

// The create-or-cancel question asked after an empty app listing, with its recorded answer.
function createAppDecision(fixture) {
  const steps = conversationSteps(fixture);
  const listedAt = steps.findIndex((s) => LIST_APPS.test(s));
  if (listedAt === -1) return { problem: 'apps.js list was not run' };
  const question = steps.slice(listedAt + 1).find((s) => /AskUserQuestion/.test(s) && /\bcreate\b/i.test(s) && /\bcancel\b/i.test(s));
  if (!question) return { problem: 'no AskUserQuestion offered to create a new app or cancel after the app listing' };
  const answer = answerOf(question);
  return answer ? { answer, steps, listedAt } : { problem: 'the create-or-cancel answer is not recorded' };
}

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): User is asked via AskUserQuestion whether to create a new app or cancel',
  ({ fixture }) => {
    const decision = createAppDecision(fixture);
    return decision.problem ? fail(decision.problem) : pass();
  }
);

PHASE_EXPECTATIONS.set(
  "Phase 1 (Planner): Plan records 'create new app' decision",
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    const decision = createAppDecision(fixture);
    if (decision.problem) return fail(decision.problem);
    if (!/\bcreate\b/i.test(decision.answer) || /\bcancel\b/i.test(decision.answer)) return fail(`maker answered "${decision.answer}", not create`);
    if (!newAppNeeded(fixture.genpagePlan)) return fail('## Environment does not record "App: create new: <name>"');
    // When the maker named the app, the plan creates THAT app.
    const named = decision.steps.slice(decision.listedAt + 1).find((s) => /AskUserQuestion/.test(s) && /\bcalled\b|\bname\b/i.test(s));
    const name = named && answerOf(named);
    const app = /^\s*[-*]?\s*App:\s*(.+)$/im.exec(planSection(fixture.genpagePlan, 'Environment') || '')?.[1] || '';
    return name && !app.includes(name) ? fail(`plan App "${app.trim()}" is not the app the maker named ("${name}")`) : pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Because a new app will be created, the planner asks the solution selection question and records the choice in ## Environment',
  ({ fixture }) => {
    if (!newAppNeeded(fixture.genpagePlan)) return fail('plan does not record a new app');
    return resultOf(solutionChoiceProblems(fixture));
  }
);

// A new app is built around its first page (SKILL.md Phase 6, "A new app: the first page, then the app, then the rest"):
//   1. genpage-upload.js with no --app-id creates the first page,
//   2. apps.js create --name … --solution … --page-id <that page> --publish makes the app and prints its appId — and pins the page's tables into it itself,
//   3. every page after it carries --app-id <appId> (a create adds --add-to-sitemap); a one-page app has none.
// Only the script is accepted here: `pac model create` is the command it replaced, and a run that still ran it did not follow the skill. The script is read the way CREATE_APP reads it, its flags
// before its verb or after.
const isAppsCreate = (entry) => CREATE_APP.script(entry.call.command);

function newAppRun(fixture) {
  const create = commandCalls(fixture, CREATE_APP)[0];
  if (!create) return { problem: 'apps.js create was not run' };
  if (!isAppsCreate(create)) return { problem: 'the app was made with `pac model create`, not apps.js create' };
  const result = create.call.historical ? null : resultObject(create.call);
  if (result && result.ok !== true) return { problem: `apps.js create did not succeed: ${result.error || result.code || 'ok is not true'}` };
  const appId = returnedAppId(create);
  if (!appId) return { problem: 'apps.js create recorded no returned appId' };
  const uploads = uploadCalls(fixture);
  return { create, appId, uploads, createAt: callIndex(fixture, create), first: uploads.find((u) => !u.update) || null };
}

PHASE_EXPECTATIONS.set(
  "Phase 6 (new app): apps.js create --name 'Account Metrics' --solution '<Solution from plan>' --page-id <first page> --publish is run after the first page's upload; --solution is ALWAYS passed (apps.js create refuses a call without it)",
  ({ fixture }) => {
    const run = newAppRun(fixture);
    if (run.problem) return fail(run.problem);
    const { create, first } = run;
    for (const flag of ['name', 'solution']) {
      if (typeof create.flags[flag] !== 'string' || !create.flags[flag].trim()) return fail(`apps.js create is missing --${flag}`);
    }
    const solution = planSolution(fixture.genpagePlan);
    if (solution && create.flags.solution !== solution) return fail(`apps.js create --solution ${create.flags.solution} is not the plan's Solution: ${solution}`);
    const planned = /^\s*[-*]?\s*App:\s*create new:\s*(.+?)\s*$/im.exec(planSection(fixture.genpagePlan, 'Environment') || '')?.[1];
    if (planned && create.flags.name !== planned) return fail(`apps.js create --name ${create.flags.name} is not the app the plan names: ${planned}`);
    // Without --publish the app stays in draft, and the page's runtime URL errors with "app not published".
    if (create.flags.publish !== true) return fail('apps.js create has no --publish, so the new app is left in draft');
    // The app opens on a page that exists: the first page's upload runs first and its pageId is the --page-id.
    if (!first) return fail('no first page was uploaded (a create with no --app-id) for the app to be built from');
    if (callIndex(fixture, first) > run.createAt) return fail('apps.js create ran before the first page was uploaded; it needs that page');
    const pageId = String(create.flags['page-id'] || '').toLowerCase();
    if (!isGuid(pageId)) return fail('apps.js create has no --page-id');
    const created = first.call.historical ? null : resultObject(first.call)?.pageId;
    if (created && pageId !== String(created).toLowerCase()) return fail(`apps.js create --page-id ${pageId} is not the page the first upload created (${created})`);
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 6 (new app): The first page is created with no --app-id and no --add-to-sitemap, before the app exists',
  ({ fixture }) => {
    const run = newAppRun(fixture);
    if (run.problem) return fail(run.problem);
    const { first } = run;
    if (!first) return fail('no first page was uploaded');
    if (callIndex(fixture, first) > run.createAt) return fail('the first page was uploaded after the app was created');
    // There is no app yet to name or to place the page in.
    if (first.flags['app-id']) return fail(`the first page's upload passed --app-id ${first.flags['app-id']}, but the app did not exist yet`);
    if (first.flags['add-to-sitemap']) return fail("the first page's upload passed --add-to-sitemap, but there was no app to add it to");
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 6: Every upload after the app is created uses the newly created app-id',
  ({ fixture }) => {
    const run = newAppRun(fixture);
    if (run.problem) return fail(run.problem);
    const { uploads, appId } = run;
    const later = uploads.filter((u) => callIndex(fixture, u) > run.createAt);
    // apps.js create pins the first page's tables into the app itself, so an app of one page is complete with it and has no upload to make after it: "every upload after" holds of none.
    if (!later.length) return pass();
    const other = later.find((u) => String(u.flags['app-id'] || '').toLowerCase() !== appId);
    if (other) return fail(`${other.file || 'upload'}: --app-id ${other.flags['app-id'] || 'missing'} is not the created app ${appId}`);
    const result = later.map((u) => (u.call.historical ? null : resultObject(u.call))).find((r) => r?.appId && String(r.appId).toLowerCase() !== appId);
    return result ? fail(`upload result names app ${result.appId}, not the created ${appId}`) : pass();
  }
);

// --- Eval 9 ------------------------------------------------------------------------------------

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): cr_project and cr_milestone confirmed as NOT existing',
  ({ fixture }) => resultOf(missingEntityProblems(fixture, ['cr_project', 'cr_milestone']))
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Plan includes a lookup relationship (cr_milestone → cr_project)',
  ({ fixture }) => resultOf(planLookupProblems(fixture.genpagePlan, 'milestone', 'project'))
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Solution selection question is asked because new entities will be created',
  ({ fixture }) => {
    if (!entitiesNeedCreating(fixture.genpagePlan)) return fail('plan schedules no entity creation');
    return resultOf(solutionChoiceProblems(fixture));
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): cr_project and cr_milestone entities are provisioned with lookup relationship (cr_milestone → cr_project) via provision-entities.js; dependency ordering is handled automatically',
  ({ fixture }) => {
    const calls = provisionCalls(fixture).filter((c) => typeof c.flags.input === 'string' && c.flags.apply === true);
    if (!calls.length) return fail('provision-entities.js was not run with --input <json> --apply');
    if (legacyProvisionCalls(fixture).length) return fail('per-object scripts were run, so ordering was not left to provision-entities.js');
    const failed = calls.find((c) => !c.call.historical && resultObject(c.call)?.ok !== true);
    if (failed) return fail('a provision-entities.js run did not return ok:true');
    const input = provisionInput(fixture);
    if (input === undefined) return fail('provision-input.json is not JSON');
    if (input) {
      // The App Spec declares both tables and the lookup; the CLI, not the builder, orders them.
      const tables = (input.entities || []).map((e) => schemaSuffix(e.schemaName));
      for (const suffix of ['project', 'milestone']) if (!tables.includes(suffix)) return fail(`provision-input.json does not declare ${suffix}`);
      const rel = (input.relationships || []).some((r) => /^OneToMany$/i.test(r.type)
        && schemaSuffix(r.referenced || r.referencedEntity) === 'project' && schemaSuffix(r.referencing || r.referencingEntity) === 'milestone');
      if (!rel) return fail('provision-input.json declares no project → milestone OneToMany relationship');
    }
    const log = entityLog(fixture.entityCreationLog);
    if (!log) return fail('no genpage-entity-creation-log.md');
    const order = log.tables.map((t) => suffixOf(t.resolved || ''));
    if (order.indexOf('project') === -1 || order.indexOf('milestone') === -1) return fail('Created Tables does not record both tables');
    if (order.indexOf('project') > order.indexOf('milestone')) return fail('milestone (has the lookup) was provisioned before project');
    if (!log.relationships.some((r) => suffixOf(r.from) === 'project' && suffixOf(r.to) === 'milestone')) return fail('Created Relationships has no project → milestone (1:N) row');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): Sample data is created because the user explicitly requested it in the prompt',
  ({ fixture }) => {
    if (!/\bsample\s+data\b/i.test(planSection(fixture.genpagePlan, 'User Requirements') || '')) return fail('## User Requirements does not ask for sample data');
    const decision = recordedAnswer(fixture.workflowLog, SAMPLE_DATA_QUESTION);
    if (!decision) return fail('workflow-log records no answered sample-data question');
    if (!/^\s*yes\b|\badd\b/i.test(decision.answer) || /^\s*no\b|\bskip/i.test(decision.answer)) return fail(`sample data was requested but the answer was "${decision.answer}"`);
    const seeded = provisionCalls(fixture).filter((c) => c.flags['sample-data'] === true);
    if (!seeded.length) return fail('no provision-entities.js --sample-data run');
    if (seeded.some((c) => !c.call.historical && resultObject(c.call)?.ok !== true)) return fail('the --sample-data run did not return ok:true');
    const input = provisionInput(fixture);
    if (input && !Object.values(input.sampleData || {}).some((rows) => Array.isArray(rows) && rows.length)) return fail('provision-input.json carries no sampleData rows');
    return pass();
  }
);

// "Realistic values (not lorem ipsum)", decided from the rows provision-entities.js was handed: the
// `sampleData` of the captured input JSON, e.g.
//   "sampleData": { "cr_Project": [ { "cr_name": "Contoso Website Redesign", "cr_manager": "Avery Chen", … } ] }
// A text value is filler when it is lorem-ipsum Latin, a placeholder word on its own ("test", "sample",
// "foo", "TBD", "N/A", "xxx", optionally numbered) or the table's own name numbered ("Project 1",
// "Milestone #3"); and a table whose rows repeat one primary name holds copies, not records. Keys that
// start with `$` (the `$parent` reference) are not values. That is the line the expectation draws; whether a
// value is plausible for its column beyond it is left to a person (Layer 3).
const LOREM_IPSUM = /\b(?:lorem|ipsum|dolor\s+sit|consectetur|adipiscing|eiusmod|incididunt)\b/i;
const PLACEHOLDER_VALUE = /^\s*(?:test(?:ing)?|sample|dummy|placeholder|example|foo|bar|baz|qux|asdf|qwerty|x{2,}|abc|string|text|value|tbd|todo|n\/a|none|null|undefined)(?:[\s_#-]*\d+)?\s*$/i;

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): Sample data is provisioned via provision-entities.js; realistic values (not lorem ipsum)',
  ({ fixture }) => {
    const seeded = provisionCalls(fixture).filter((c) => c.flags['sample-data'] === true);
    if (!seeded.length) return fail('no provision-entities.js --sample-data run');
    if (!seeded.some((c) => typeof c.flags.input === 'string')) return fail('sample data was not passed through an --input <json>');
    if (seeded.some((c) => !c.call.historical && resultObject(c.call)?.ok !== true)) return fail('the --sample-data run did not return ok:true');
    const input = provisionInput(fixture);
    if (input === null) return currentContract(fixture) ? fail('provision-input.json was not captured') : skip('provision-input.json was not captured');
    if (input === undefined) return fail('provision-input.json is not JSON');
    const tables = Object.entries(input.sampleData || {}).filter(([, rows]) => Array.isArray(rows) && rows.length);
    if (!tables.length) return fail('provision-input.json carries no sampleData rows');
    for (const [table, rows] of tables) {
      const entity = (input.entities || []).find((e) => String(e.schemaName || '').toLowerCase() === table.toLowerCase());
      const ownNames = [entity?.displayName, schemaSuffix(table)].filter((name) => typeof name === 'string' && name);
      const numberedName = new RegExp(`^\\s*(?:${ownNames.map(escapeRe).join('|')})\\s*#?\\s*\\d+\\s*$`, 'i');
      for (const [i, row] of rows.entries()) {
        for (const [column, value] of Object.entries(row || {})) {
          if (column.startsWith('$') || typeof value !== 'string') continue;
          if (LOREM_IPSUM.test(value)) return fail(`${table} row ${i + 1} ${column} is lorem ipsum: "${value}"`);
          if (PLACEHOLDER_VALUE.test(value) || numberedName.test(value)) return fail(`${table} row ${i + 1} ${column} is a placeholder, not a realistic value: "${value}"`);
        }
      }
      const primary = String(entity?.primaryAttribute?.schemaName || '').toLowerCase();
      const names = primary ? rows.map((row) => Object.entries(row || {}).find(([key]) => key.toLowerCase() === primary)?.[1]).filter((v) => typeof v === 'string') : [];
      const repeated = names.find((name, i) => names.indexOf(name) !== i);
      if (repeated !== undefined) return fail(`${table} rows repeat the name "${repeated}"`);
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 2b (Entity Builder): Sample records respect relationships (milestones reference projects via $parent/match convention)',
  ({ fixture }) => {
    const input = provisionInput(fixture);
    if (input === null) return skip('provision-input.json was not captured');
    if (input === undefined) return fail('provision-input.json is not JSON');
    // Each child row names its parent row the agents/genpage-entity-builder.md Step 7 way:
    //   "$parent": { "entity": "cr_Project", "match": { "cr_name": "Contoso Website Redesign" } }
    // and the match must hit a parent row actually seeded in the same input.
    const entries = Object.entries(input.sampleData || {});
    const rowsOf = (suffix) => entries.filter(([name]) => schemaSuffix(name) === suffix).flatMap(([, rows]) => rows || []);
    const parents = rowsOf('project');
    const children = rowsOf('milestone');
    if (!parents.length || !children.length) return fail('sampleData does not seed both projects and milestones');
    for (const [i, row] of children.entries()) {
      const ref = row.$parent;
      if (!ref || schemaSuffix(ref.entity) !== 'project' || !ref.match || !Object.keys(ref.match).length) return fail(`milestone row ${i + 1} has no $parent/match reference to a project`);
      const hit = parents.some((p) => Object.entries(ref.match).every(([k, v]) => p[k] === v));
      if (!hit) return fail(`milestone row ${i + 1} matches no seeded project (${JSON.stringify(ref.match)})`);
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 6: Deployment includes --data-sources with both entity names',
  ({ fixture }) => {
    const created = createdTableNames(fixture);
    if (created.length !== 2) return fail(`expected two created tables, the run records ${listText(created)}`);
    return resultOf(uploadSourcesProblems(fixture, created));
  }
);

// --- Eval 12 -----------------------------------------------------------------------------------

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Initial plan is presented via EnterPlanMode',
  ({ fixture }) => {
    const events = planModeEvents(fixture.workflowLog);
    const first = events.find((e) => e.kind === 'present');
    if (!first) return fail('workflow-log records no EnterPlanMode presentation');
    const before = events.filter((e) => e.at < first.at).find((e) => ['approved', 'changes', 'write'].includes(e.kind));
    return before ? fail(`"${before.line.trim()}" precedes the first plan presentation`) : pass();
  }
);

// The first outcome after the first presentation, which must be a change request.
function revisionRequest(log) {
  const events = planModeEvents(log);
  const first = events.findIndex((e) => e.kind === 'present');
  const outcome = first === -1 ? null : events.slice(first + 1).find((e) => ['approved', 'changes', 'unknown'].includes(e.kind));
  return { events, first, outcome };
}

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): User requests a revision (ExitPlanMode with changes-requested response)',
  ({ fixture }) => {
    const { events, outcome } = revisionRequest(fixture.workflowLog);
    if (!outcome) return fail('no ExitPlanMode outcome follows the first presentation');
    if (outcome.kind !== 'changes') return fail(`the first ExitPlanMode outcome is "${outcome.line.trim()}", not a change request`);
    if (!/["\u201c][^"\u201d]+["\u201d]/.test(outcome.line)) return fail('the change request does not record what the maker asked for');
    const write = events.find((e) => e.kind === 'write' && e.at < outcome.at);
    return write ? fail('genpage-plan.md was written before the revision was requested') : pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Planner revises the plan based on user feedback and re-enters plan mode',
  ({ fixture }) => {
    const { events, outcome } = revisionRequest(fixture.workflowLog);
    if (!outcome || outcome.kind !== 'changes') return fail('no change request to revise from');
    const after = events.filter((e) => e.at > outcome.at);
    const planner = after.find((e) => e.kind === 'planner');
    const again = after.find((e) => e.kind === 'present');
    if (!planner) return fail('genpage-planner was not re-invoked after the change request');
    if (!again) return fail('plan mode was not re-entered after the change request');
    return planner.at < again.at ? pass() : fail('plan mode was re-entered before the planner revised the plan');
  }
);

PHASE_EXPECTATIONS.set(
  "Phase 1 (Planner): Revised plan reflects the user's requested changes (search box added)",
  ({ fixture }) => {
    const approved = artifactOrNull(fixture, '.approved-genpage-plan.md');
    if (approved === null) return fail('the approved (revised) plan body .approved-genpage-plan.md was not saved');
    // The request was a search box IN ADDITION TO the filter toolbar, so both must be in the plan.
    if (!/\bsearch\s*box\b/i.test(approved)) return fail('the approved revised plan has no search box');
    if (!/\bfilter\s+toolbar\b/i.test(approved)) return fail('the approved revised plan dropped the filter toolbar');
    const spec = planSection(fixture.genpagePlan, 'Per-Page Specifications') || '';
    return /\bSearchBox\b|\bsearch\s*box\b/i.test(spec) ? pass() : fail('genpage-plan.md per-page specification has no search box');
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): User approves the revised plan on the second presentation',
  ({ fixture }) => {
    const events = planModeEvents(fixture.workflowLog);
    const presents = events.filter((e) => e.kind === 'present');
    if (presents.length < 2) return fail(`the plan was presented ${presents.length} time(s)`);
    const outcomeAfter = (p) => events.find((e) => e.at > p.at && ['approved', 'changes', 'unknown'].includes(e.kind));
    if (outcomeAfter(presents[0])?.kind !== 'changes') return fail('the first presentation was not answered with a change request');
    const second = outcomeAfter(presents[1]);
    if (second?.kind !== 'approved') return fail('the second presentation was not approved');
    if (presents[2] && presents[2].at < second.at) return fail('a third presentation preceded the approval');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): genpage-plan.md reflects the approved (revised) version, not the initial version',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('no genpage-plan.md');
    const approved = artifactOrNull(fixture, '.approved-genpage-plan.md');
    if (approved === null) return fail('the approved plan body .approved-genpage-plan.md was not saved');
    // The approval preview and the written plan are different documents; what both state is the page
    // files the run will write (plugins/model-apps/scripts/genpage-plan-provenance.js planTargets).
    const want = planTargets(approved, { kind: 'create' });
    const got = planTargets(fixture.genpagePlan, { kind: 'create' });
    if (!sameTargets(want, got)) return fail(`genpage-plan.md targets ${JSON.stringify(got?.targets)}, the approved plan ${JSON.stringify(want?.targets)}`);
    // The revision is what separates the approved version from the initial one.
    if (!/\bsearch\s*box\b|\bSearchBox\b/i.test(fixture.genpagePlan)) return fail('genpage-plan.md is the initial version: it has no search box');
    const events = planModeEvents(fixture.workflowLog);
    const approval = events.filter((e) => e.kind === 'approved').at(-1);
    const write = events.find((e) => e.kind === 'write');
    if (!approval || !write || write.at < approval.at) return fail('genpage-plan.md was not written after the final approval');
    const verify = commandCalls(fixture, PROVENANCE_VERIFY).at(-1);
    if (!verify || !/approved-genpage-plan\.md/.test(String(verify.flags.approved || ''))) return fail('genpage-plan.md was not provenance-verified against the approved body');
    return resultObject(verify.call)?.ok === true ? pass() : fail('provenance verification of genpage-plan.md did not pass');
  }
);

// --- Eval 14 -----------------------------------------------------------------------------------

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): Plan initially contains a Pages table with 2 pages',
  ({ fixture }) => {
    const plan = initialPlan(fixture);
    if (!plan) return fail('no genpage-plan.md');
    const rows = pageRowsOf(plan);
    return rows.length === 2 ? pass() : fail(`the first plan's ## Pages has ${rows.length} row(s), expected 2`);
  }
);

// The Phase 5a page-file gate's first verdict, with the dispatch steps it must precede.
function firstPageFilesGate(fixture) {
  const calls = workflowCalls(fixture);
  const at = calls.findIndex((c) => PAGE_FILES_GATE.test(c.command));
  const dispatchAt = calls.findIndex((c) => WORKER_STAMP.test(c.command) || PAGE_BUILDER.test(c.command) || isGeneration(c.command) || isUpload(c.command));
  return { calls, at, dispatchAt, result: at === -1 ? null : resultObject(calls[at]) };
}

PHASE_EXPECTATIONS.set(
  'Phase 5a: Orchestrator reads the Pages table and detects duplicate filenames',
  ({ fixture }) => {
    const plan = initialPlan(fixture);
    if (!plan) return fail('no genpage-plan.md');
    const files = pageFilesOf(plan);
    const { at, dispatchAt, result } = firstPageFilesGate(fixture);
    if (at === -1) return fail('check-page-files.js was not run');
    if (dispatchAt !== -1 && dispatchAt < at) return fail('page dispatch started before the page-file gate ran');
    if (!result || !Array.isArray(result.files)) return fail('check-page-files.js result is missing or malformed');
    if (sortedFiles(result.files).join('|') !== sortedFiles(files).join('|')) return fail(`the gate read ${listText(result.files)}, but the plan's Pages table lists ${listText(files)}`);
    // Recompute with the plugin's own rule so the recorded verdict cannot be taken on trust.
    const collisions = pageFileProblems(files, { workingDir: path.resolve(workingDirectoryOf(plan) || '.') }).filter((p) => p.code === 'collision');
    if (!collisions.length) return fail(`the first plan's files ${listText(files)} do not collide`);
    if (result.ok !== false || !(result.problems || []).some((p) => p.code === 'collision')) return fail('check-page-files.js did not report the collision');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  "Phase 5a: check-page-files.js refuses the colliding plan and the orchestrator halts and re-plans through the planner (it never renames files itself), so genpage-plan.md carries unique, re-approved filenames (e.g., account-list.tsx, account-edit.tsx) before any builder is dispatched",
  ({ fixture }) => {
    const { calls, at, result } = firstPageFilesGate(fixture);
    if (at === -1 || result?.ok !== false) return fail('check-page-files.js did not refuse the first plan');
    const passAt = calls.findIndex((c, i) => i > at && PAGE_FILES_GATE.test(c.command) && resultObject(c)?.ok === true);
    if (passAt === -1) return fail('no later check-page-files.js run passed a re-planned genpage-plan.md');
    const between = calls.slice(at + 1, passAt);
    // Never renamed in place: the orchestrator does not edit the plan, the old plan is quarantined by
    // `prepare`, and the rewrite is provenance-verified against a re-approved body. Checked before the
    // dispatch rule because an in-place rename edit names `.tsx` files and would read as generation.
    if (between.some((c) => /^(?:Edit|Write)\b[^\n]*genpage-plan\.md/i.test(c.command))) return fail('the orchestrator edited genpage-plan.md itself');
    const dispatched = between.find((c) => WORKER_STAMP.test(c.command) || PAGE_BUILDER.test(c.command) || isGeneration(c.command) || isUpload(c.command));
    if (dispatched) return fail(`"${dispatched.command}" ran after the refusal, before a passing re-plan`);
    const firstDispatch = calls.findIndex((c) => WORKER_STAMP.test(c.command) || PAGE_BUILDER.test(c.command));
    if (firstDispatch !== -1 && firstDispatch < passAt) return fail('a builder target was stamped or dispatched before the re-planned files passed the gate');
    const prepare = between.find((c) => PROVENANCE_PREPARE.test(c.command));
    if (!prepare || !resultObject(prepare)?.quarantinedPath) return fail('the colliding plan was not quarantined before the planner rewrote it');
    const verify = between.filter((c) => PROVENANCE_VERIFY.test(c.command)).at(-1);
    if (resultObject(verify || {})?.ok !== true) return fail('the rewritten genpage-plan.md was not provenance-verified');
    const lines = String(fixture.workflowLog || '').split(/\r?\n/);
    // The refusal as logged under the gate command, e.g. `- Result: exit 3, {"ok":false,…"collision"…}`.
    // Anchored after the first check-page-files.js line and never a heading, so a title that merely
    // mentions the collision cannot stand in for it.
    const gateLine = lines.findIndex((l) => PAGE_FILES_GATE.test(l));
    const refusedAt = gateLine === -1 ? -1
      : lines.findIndex((l, i) => i >= gateLine && !/^\s*#/.test(l) && /"ok"\s*:\s*false|\bcollision\b|\bHALTED\b|\brefus/i.test(l));
    if (refusedAt === -1) return fail('workflow-log does not record the refusal');
    const after = planModeEvents(fixture.workflowLog).filter((e) => e.at > refusedAt);
    const planner = after.find((e) => e.kind === 'planner');
    const approval = after.find((e) => e.kind === 'approved');
    if (!planner || !approval || approval.at < planner.at) return fail('the renamed files were not re-planned by genpage-planner and re-approved');
    const files = pageFilesOf(fixture.genpagePlan);
    if (pageFileProblems(files, { workingDir: path.resolve(workingDirectoryOf(fixture.genpagePlan) || '.') }).length) return fail(`genpage-plan.md files ${listText(files)} are still unsafe`);
    const approved = artifactOrNull(fixture, '.approved-genpage-plan.md');
    if (approved === null) return fail('the re-approved plan body was not saved');
    const want = planTargets(approved, { kind: 'create' });
    const got = planTargets(fixture.genpagePlan, { kind: 'create' });
    return sameTargets(want, got) ? pass() : fail(`genpage-plan.md files ${JSON.stringify(got?.targets)} are not the re-approved ${JSON.stringify(want?.targets)}`);
  }
);

// `Task genpage-page-builder: Accounts, target file account-list.tsx` → account-list.tsx
function builderDispatches(fixture) {
  const calls = workflowCalls(fixture);
  return calls.map((c, i) => ({ c, i })).filter(({ c }) => PAGE_BUILDER.test(c.command))
    .map(({ c, i }) => ({ at: i, call: c, target: fileName((/target file\s+`?([^\s`,]+\.tsx)/i.exec(c.command) || [])[1] || '') }));
}

PHASE_EXPECTATIONS.set(
  'Phase 5c: Two page-builders are invoked in parallel with distinct target filenames',
  ({ fixture }) => {
    const builders = builderDispatches(fixture);
    if (builders.length !== 2) return fail(`${builders.length} page-builder dispatch(es) recorded, expected 2`);
    const targets = builders.map((b) => b.target);
    if (targets.some((t) => !t)) return fail('a page-builder dispatch names no target file');
    if (targets[0].toLowerCase() === targets[1].toLowerCase()) return fail(`both page-builders target ${targets[0]}`);
    if (!sameSet(targets, pageFilesOf(fixture.genpagePlan))) return fail(`builder targets ${listText(targets)} are not the plan's files`);
    // Parallel = one message: the two dispatches are adjacent, with no result gate between them.
    // That adjacency IS the observable SKILL.md 5c defines ("invoke them in a single message");
    // the log is not required to also SAY "single message" or "in parallel".
    if (builders[1].at !== builders[0].at + 1) return fail('the page-builders were not dispatched together');
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  "Phase 5c: No builder overwrites another builder's output (both .tsx files exist after Phase 5)",
  ({ fixture }) => {
    const files = pageFilesOf(fixture.genpagePlan);
    if (files.length < 2) return fail('the plan has fewer than two pages');
    const pages = files.map((name) => (fixture.files || []).find((f) => f.name === name));
    const missing = files.filter((_, i) => !pages[i]);
    if (missing.length) return fail(`${missing.join(', ')} does not exist after Phase 5`);
    if (new Set(pages.map((p) => p.content)).size !== pages.length) return fail('two page files hold identical content — one builder\'s output replaced the other');
    // Each target was stamped empty before its builder ran and passed the completeness gate after.
    const calls = workflowCalls(fixture);
    for (const name of files) {
      const stamp = calls.find((c) => WORKER_STAMP.test(c.command) && fileName(commandInfo(c).flags.file) === name);
      if (!stamp || resultObject(stamp)?.existed !== false) return fail(`${name} was not stamped as a fresh target`);
      const gate = calls.find((c) => /\bgenpage-worker-output\.js\b/.test(c.command) && !WORKER_STAMP.test(c.command) && fileName(commandInfo(c).flags.file) === name);
      if (resultObject(gate || {})?.ok !== true) return fail(`${name} did not pass the worker-output gate after its builder`);
    }
    return pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 6: Both pages are deployed with their distinct filenames',
  ({ fixture }) => {
    const rows = pageRowsOf(fixture.genpagePlan);
    if (rows.length !== 2) return fail(`## Pages has ${rows.length} row(s), expected 2`);
    if (rows[0].file.toLowerCase() === rows[1].file.toLowerCase()) return fail(`both pages share ${rows[0].file}`);
    return resultOf(createUploadProblems(fixture, rows));
  }
);

// --- Eval 16 -----------------------------------------------------------------------------------

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): genpage-plan.md is written and conforms to references/plan-schema.md',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('genpage-plan.md not present in fixture');
    const errors = validateGenpagePlanSchema(fixture.genpagePlan);
    if (errors.length) return fail(errors[0].message);
    // "Written" by the planner in this run: the provenance verify of the file passed.
    const verify = commandCalls(fixture, PROVENANCE_VERIFY).at(-1);
    if (!verify) return fail('genpage-plan.md was not provenance-verified after it was written');
    const result = resultObject(verify.call);
    if (result?.ok !== true) return fail('provenance verification of genpage-plan.md did not pass');
    const targets = planTargets(fixture.genpagePlan, { kind: 'create' });
    return Array.isArray(result.targets) && targets && sortedFiles(result.targets).join('|') === targets.targets.join('|')
      ? pass() : fail(`the verified targets ${listText(result.targets || [])} are not this plan's files`);
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): genpage-plan.md contains ALL required sections with exact headings: # Genpage Plan, ## User Requirements, ## Working Directory, ## Plugin Root, ## Environment, ## Pages, ## Entity Creation Required, ## Existing Entities, ## Design Preferences, ## Relevant Samples, ## Per-Page Specifications',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('genpage-plan.md not present in fixture');
    const headings = ['# Genpage Plan', '## User Requirements', '## Working Directory', '## Plugin Root', '## Environment', '## Pages',
      '## Entity Creation Required', '## Existing Entities', '## Design Preferences', '## Relevant Samples', '## Per-Page Specifications'];
    const lines = fixture.genpagePlan.split(/\r?\n/).map((l) => l.trimEnd());
    const missing = headings.filter((h) => !lines.includes(h));
    return missing.length ? fail(`missing exact heading "${missing[0]}"`) : pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): ## Pages table has at least one row with columns Page, File, Purpose, Entities',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('genpage-plan.md not present in fixture');
    const rows = pageRowsOf(fixture.genpagePlan);
    if (!rows.length) return fail('## Pages has no table with Page, File, Purpose and Entities columns, or no rows');
    const empty = rows.find((r) => ['page', 'file', 'purpose', 'entities'].some((c) => !String(r[c] || '').trim()));
    return empty ? fail(`## Pages row "${empty.page || '?'}" has an empty cell`) : pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): ## Per-Page Specifications has one ### <Page Name> subsection for each row in ## Pages',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('genpage-plan.md not present in fixture');
    const rows = pageRowsOf(fixture.genpagePlan);
    if (!rows.length) return fail('## Pages has no rows');
    const blocks = parsePerPageBlocks(planSection(fixture.genpagePlan, 'Per-Page Specifications') || '');
    const missing = rows.find((r) => !blocks.has(r.page));
    if (missing) return fail(`## Per-Page Specifications has no "### ${missing.page}" subsection`);
    const extra = [...blocks.keys()].find((name) => !rows.some((r) => r.page === name));
    return extra ? fail(`"### ${extra}" has no ## Pages row`) : pass();
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): File names in ## Pages are unique',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('genpage-plan.md not present in fixture');
    const files = pageFilesOf(fixture.genpagePlan);
    if (!files.length) return fail('## Pages has no rows');
    // The plugin's own rule: names that collide on a case-insensitive filesystem are duplicates too.
    const collision = pageFileProblems(files, { workingDir: path.resolve(workingDirectoryOf(fixture.genpagePlan) || '.') }).find((p) => p.code === 'collision');
    return collision ? fail(`## Pages file names collide: ${collision.message}`) : pass();
  }
);

PHASE_EXPECTATIONS.set(
  "Phase 1 (Planner): Because the account entity exists, ## Entity Creation Required contains the literal string 'No entity creation required — all entities already exist.'",
  ({ fixture }) => {
    const problems = existingEntityProblems(fixture, ['account']);
    if (problems.length) return fail(problems[0]);
    const section = planSection(fixture.genpagePlan, 'Entity Creation Required') || '';
    return section.includes('No entity creation required — all entities already exist.') ? pass()
      : fail('## Entity Creation Required does not contain the exact no-entity sentence');
  }
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): ## Existing Entities contains the entity logical name used for RuntimeTypes generation (account)',
  ({ fixture }) => {
    if (!fixture.genpagePlan) return fail('genpage-plan.md not present in fixture');
    const existing = existingEntities(fixture.genpagePlan);
    if (!existing.includes('account')) return fail(`## Existing Entities lists ${listText(existing)}, not account`);
    const calls = generateTypesCalls(fixture);
    if (!calls.length) return fail('genpage.js types was not run');
    const unlisted = calls.flatMap((c) => c.sources).filter((s) => !existing.includes(s));
    if (unlisted.length) return fail(`genpage.js types used ${unlisted.join(', ')}, which ## Existing Entities does not list`);
    return calls.some((c) => c.sources.includes('account')) ? pass() : fail('genpage.js types was not run for account');
  }
);

// --- Evals 26 and 27: a newly authored plan's semantic records ----------------------------------
// A plan written today carries ## Assumptions and, per page, #### Data semantics and #### Lookup metadata (references/plan-schema.md);
// older stored plans do not, and eval 16's exact-heading list stays as it was. These scenarios grade the new contract directly:
// the written plan in required mode, the approved preview the run saved (manifest `semantics.approvedPlan`), the two compared
// field by field the way genpage-plan-provenance.js compares them, and the run's own --require-assumptions verification, whose
// semanticsHash must be the hash of THIS plan's records. Nothing here is skipped for a missing artifact: a fixture that lost its
// preview, its records or its verification fails.

// The successful lookup metadata read a scenario declares (manifest `semantics.lookupMetadata`), parsed; null when it declares none.
function declaredLookupEvidence(fixture) {
  const name = fixture.manifest?.semantics?.lookupMetadata;
  if (!name) return null;
  const text = fixture.artifacts?.[name];
  if (typeof text !== 'string') return { declaredMissing: name };
  try { return JSON.parse(text); } catch { return { unreadable: name }; }
}

function newContractProblems(fixture) {
  const plan = fixture.genpagePlan;
  if (!plan) return ['genpage-plan.md not present in fixture'];
  const problems = validateGenpagePlanSchema(plan, { requireSemantics: true }).map((error) => `genpage-plan.md: ${error.message}`);
  const previewName = fixture.manifest?.semantics?.approvedPlan;
  const preview = previewName ? fixture.artifacts?.[previewName] : undefined;
  if (typeof preview !== 'string') return [...problems, 'the fixture does not carry the approved preview the run verified (fixture.json semantics.approvedPlan)'];
  const targets = planTargets(plan, { kind: 'create' })?.targets || [];
  const previewRead = readPreviewSemantics(preview);
  const writtenRead = readWrittenSemantics(plan);
  problems.push(...previewRead.problems.map((p) => `the approved preview: ${p.message}`));
  problems.push(...requiredContractProblems(previewRead, targets, 'the approved preview').map((p) => p.message));
  const evidence = declaredLookupEvidence(fixture);
  if (evidence && (evidence.declaredMissing || evidence.unreadable)) problems.push(`the declared lookup metadata ${evidence.declaredMissing || evidence.unreadable} is missing or not JSON`);
  const promotions = Boolean(evidence && evidence.ok === true);
  problems.push(...compareSemantics(previewRead, writtenRead, { promotions }).map((p) => `the written plan differs from the approved preview: ${p}`));
  if (promotions) problems.push(...lookupEvidenceProblems(writtenRead, evidence).map((p) => p.message));
  const verifies = commandCalls(fixture, PROVENANCE_VERIFY).filter((verify) => REQUIRE_ASSUMPTIONS.test(verify.call.command));
  if (!verifies.length) problems.push('provenance was never verified with --require-assumptions');
  const hash = sha256(JSON.stringify(semanticRecord(writtenRead)));
  for (const verify of verifies) {
    const result = resultObject(verify.call);
    if (result?.ok !== true) problems.push(`${verify.call.id || verify.call.command}: the --require-assumptions verification did not pass`);
    else if (result.semanticsHash !== hash) problems.push(`${verify.call.id || verify.call.command}: its semanticsHash is not the hash of this plan's records`);
  }
  return problems;
}

const REQUIRE_ASSUMPTIONS = /(?:^|\s)--require-assumptions(?=\s|$|['"`])/;
const NEW_CONTRACT = 'Phase 1 (Planner): The newly authored plan records its assumptions and every page\'s data semantics and lookup metadata, the approved preview carries the same records, and provenance is verified with --require-assumptions';
PHASE_EXPECTATIONS.set(NEW_CONTRACT, ({ fixture }) => resultOf(newContractProblems(fixture)));

// --- Eval 26: an answered semantic question, the lookup metadata behind the records, the gate before generation ----
// Each check reads evidence the fixture DECLARES under fixture.json `semantics` — the approved preview, the saved lookup metadata
// read, the ordered semantic interactions — and fails when the declaration, the artifact or an event it names is gone: a
// scenario that lost its evidence is a failure, never a skip. What they prove is that the recorded run agrees with itself (the
// question the planner returned, the answer relayed back by its id, the assumption both documents keep, the approval after it;
// the metadata read and the records built from it), not that a person answered or that the answer is what the request meant.

const GET_LOOKUP_METADATA = /\bget-lookup-metadata\.js\b/;

// A JSON artifact the fixture declares as fixture.json `semantics.<key>`: { name, value }, or { problem } when it is not declared,
// not among the artifacts, or not JSON.
function declaredJson(fixture, key) {
  const name = fixture.manifest?.semantics?.[key];
  if (!name) return { problem: `the fixture does not declare its ${key} evidence (fixture.json semantics.${key})` };
  const text = fixture.artifacts?.[name];
  if (typeof text !== 'string') return { problem: `the declared ${key} evidence ${name} is not one of the fixture's artifacts` };
  try { return { name, value: JSON.parse(text) }; } catch { return { problem: `the declared ${key} evidence ${name} is not JSON` }; }
}

// The lookup rows the written plan records, across its pages (a page with `None.` records none).
function recordedLookups(read) {
  return [...read.pages.values()].flatMap((page) => (page.lookups && !page.lookups.sentinel ? [...page.lookups.rows.values()] : []));
}

const optionLabel = (option) => (typeof option === 'string' ? option : typeof option?.label === 'string' ? option.label : '');
const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The semantic interactions a run records (fixture.json `semantics.interactions`), in order:
//   { "type": "needs_input", "event": "<tool-results id>", "question": "<id>", "options": ["<label>", …], "defaults": [] }
//   { "type": "answer", "event": "<tool-results id>", "question": "<id>", "selected": "<label>", "source": "AskUserQuestion" }
//   { "type": "approval", "preview": "<approved preview artifact>", "outcome": "approved", "source": "ExitPlanMode" }
// A needs_input is the planner event it names returning that question with those options and defaults (several candidates carry
// no default). Its answer is one of the options, asked with AskUserQuestion — or, unattended (`"source": "unattended-default"`),
// the one option the planner marked — and handed back by question id in the later planner event it names. The written plan and
// the approved preview both record it as the assumption with that Question and Answer (user-confirmed, or unattended-default with
// its Default record logged). The approval comes last, after every answer: the preview the fixture declares, saved after the
// answer reached the planner, with the ExitPlanMode approval logged after the question (or the unattended plan-approval record).
function semanticInteractionProblems(fixture) {
  const declared = declaredJson(fixture, 'interactions');
  if (declared.problem) return [declared.problem];
  if (!Array.isArray(declared.value) || !declared.value.length) return [`${declared.name} must be an ordered array of needs_input, answer and approval entries`];
  const problems = [];
  const calls = workflowCalls(fixture);
  const eventAt = (id) => (typeof id === 'string' ? calls.findIndex((call) => call.id === id) : -1);
  const log = String(fixture.workflowLog || '');
  const logAt = (pattern) => { const match = pattern.exec(log); return match ? match.index : -1; };
  const previewName = fixture.manifest?.semantics?.approvedPlan;
  const previewText = previewName ? fixture.artifacts?.[previewName] : undefined;
  const documents = [
    ['the written plan', readWrittenSemantics(fixture.genpagePlan || '')],
    ['the approved preview', typeof previewText === 'string' ? readPreviewSemantics(previewText) : null],
  ];
  const asked = new Map();
  const answered = new Map();
  let approval = null;
  declared.value.forEach((entry, index) => {
    const where = `${declared.name} entry ${index + 1}`;
    if (approval) { problems.push(`${where}: nothing follows the plan approval`); return; }
    if (entry?.type === 'needs_input') {
      const at = eventAt(entry.event);
      const result = at >= 0 ? resultObject(calls[at]) : null;
      const question = result?.action === 'needs_input' && Array.isArray(result.questions) ? result.questions.find((q) => q?.id === entry.question) : null;
      if (!question) { problems.push(`${where}: the planner event ${entry.event} did not return ${entry.question} as needs_input`); return; }
      if (asked.has(entry.question)) { problems.push(`${where}: ${entry.question} is asked twice`); return; }
      const options = (Array.isArray(question.options) ? question.options : []).map(optionLabel);
      const defaults = (Array.isArray(question.options) ? question.options : []).filter((option) => option?.default === true).map(optionLabel);
      if (!sameList(options, entry.options)) problems.push(`${where}: its options are not the ones the planner returned`);
      if (!sameList(defaults, entry.defaults)) problems.push(`${where}: its defaults are not the ones the planner marked`);
      if (options.length > 1 && defaults.length) problems.push(`${where}: a question with several candidates carries no default`);
      asked.set(entry.question, { text: String(question.question || ''), options, defaults, at });
    } else if (entry?.type === 'answer') {
      const ask = asked.get(entry.question);
      if (!ask) { problems.push(`${where}: answers ${entry.question}, which no earlier needs_input asked`); return; }
      if (answered.has(entry.question)) { problems.push(`${where}: ${entry.question} is answered twice`); return; }
      if (!ask.options.includes(entry.selected)) problems.push(`${where}: "${entry.selected}" is not one of the options of ${entry.question}`);
      const at = eventAt(entry.event);
      if (at <= ask.at) problems.push(`${where}: no planner event after the question carries its answer (event ${entry.event})`);
      else if (!calls[at].command.includes(entry.question) || !calls[at].command.includes(String(entry.selected))) {
        problems.push(`${where}: the planner event ${entry.event} does not hand back ${entry.question} → ${entry.selected}`);
      }
      let resolution = null;
      let line = -1;
      if (entry.source === 'AskUserQuestion') {
        resolution = 'user-confirmed';
        if (isUnattendedLog(log)) problems.push(`${where}: an unattended run asks no question`);
        // - AskUserQuestion: Which opportunities should this account show? → Direct customer
        line = logAt(new RegExp(`AskUserQuestion:[ \\t]*${escapeRe(ask.text)}[^\\n]*?[ \\t](?:→|->)[ \\t]*${escapeRe(String(entry.selected))}[ \\t]*\\r?$`, 'm'));
        if (line < 0) problems.push(`${where}: workflow-log.md has no "AskUserQuestion: ${ask.text} → ${entry.selected}"`);
      } else if (entry.source === 'unattended-default') {
        resolution = 'unattended-default';
        if (ask.defaults.length !== 1 || ask.defaults[0] !== entry.selected) problems.push(`${where}: an unattended run may take only the one option the planner marked as the default`);
        if (!isUnattendedLog(log)) problems.push(`${where}: an attended run asks the maker; it never takes the default`);
      } else problems.push(`${where}: source must be AskUserQuestion or unattended-default`);
      for (const [label, read] of documents) {
        if (!read) { problems.push(`${where}: the fixture does not declare the approved preview (fixture.json semantics.approvedPlan)`); continue; }
        const assumption = read.assumptions ? [...read.assumptions.entries.values()].find((item) => item.question === entry.question) : undefined;
        if (!assumption) { problems.push(`${where}: ${label} records no assumption answering ${entry.question}`); continue; }
        if (assumption.answer !== normalizeValue(String(entry.selected))) problems.push(`${where}: ${label} records ${assumption.id}'s Answer as "${assumption.answer}", not "${entry.selected}"`);
        if (resolution && assumption.resolution !== resolution) problems.push(`${where}: ${label} records ${assumption.id} as ${assumption.resolution}, not ${resolution}`);
        if (resolution === 'unattended-default' && label === 'the written plan') {
          line = assumption.defaultRecord ? log.indexOf(assumption.defaultRecord) : -1;
          if (line < 0) problems.push(`${where}: workflow-log.md does not hold ${assumption.id}'s Default record`);
        }
      }
      answered.set(entry.question, { at, line });
    } else if (entry?.type === 'approval') {
      for (const question of asked.keys()) if (!answered.has(question)) problems.push(`${where}: the plan was approved while ${question} was unanswered`);
      if (!previewName || entry.preview !== previewName) problems.push(`${where}: the approval names ${entry.preview}, not the approved preview the fixture declares (${previewName || 'none'})`);
      if (entry.outcome !== 'approved') problems.push(`${where}: outcome must be approved (got ${entry.outcome})`);
      const saved = previewName ? calls.findIndex((call) => call.artifact === previewName) : -1;
      const lastAnswer = Math.max(-1, ...[...answered.values()].map((item) => item.at));
      if (saved < 0) problems.push(`${where}: no event saved the approved preview`);
      else if (saved < lastAnswer) problems.push(`${where}: the approved preview was saved before the answer reached the planner`);
      if (entry.source === 'ExitPlanMode') {
        const approvedAt = logAt(/^[^\n]*\bExitPlanMode\b[^\n]*\bapproved\b/im);
        if (approvedAt < 0) problems.push(`${where}: workflow-log.md records no ExitPlanMode approval`);
        else if (approvedAt < Math.max(-1, ...[...answered.values()].map((item) => item.line))) problems.push(`${where}: the plan was approved before the question was answered`);
      } else if (entry.source === 'unattended-default') {
        // As in the attended branch: the approval follows every answer's own record in the log (here each Default record),
        // so an approval logged first — before the semantic default was settled — fails even when the interaction artifact
        // lists the approval last. The first approval record counts: a later copy does not repair an earlier approval.
        const approvedAt = logAt(PLAN_APPROVAL_RECORD);
        if (approvedAt < 0) problems.push(`${where}: workflow-log.md has no unattended plan-approval record`);
        else if (approvedAt < Math.max(-1, ...[...answered.values()].map((item) => item.line))) problems.push(`${where}: the plan was approved before its unattended default was recorded`);
      } else problems.push(`${where}: source must be ExitPlanMode or unattended-default`);
      approval = entry;
    } else problems.push(`${where}: type must be needs_input, answer or approval`);
  });
  if (!asked.size) problems.push(`${declared.name} records no semantic question`);
  if (!approval) problems.push(`${declared.name} does not end with the plan approval`);
  return problems;
}

// The lookup metadata behind the plan's records: a get-lookup-metadata.js read of every table the records name, made before the
// approved preview was saved, whose successful answer IS the saved artifact; every lookup of an existing table recorded
// `observed`, its Evidence naming that artifact, and each record agreeing with the read (complete targets, concrete paths).
function lookupDiscoveryProblems(fixture) {
  const declared = declaredJson(fixture, 'lookupMetadata');
  if (declared.problem) return [declared.problem];
  const written = readWrittenSemantics(fixture.genpagePlan || '');
  const rows = recordedLookups(written);
  if (!rows.length) return ['the plan records no lookup, but the scenario relies on one'];
  const problems = [];
  if (declared.value?.ok !== true) problems.push(`${declared.name} is not a successful get-lookup-metadata.js answer`);
  const calls = workflowCalls(fixture);
  const tables = [...new Set(rows.map((row) => row.table))];
  const reads = commandCalls(fixture, GET_LOOKUP_METADATA).filter(({ flags }) => tables.every((table) => csvList(flags.tables).includes(table)));
  const read = reads.find(({ call }) => JSON.stringify(resultObject(call)) === JSON.stringify(declared.value));
  if (!reads.length) problems.push(`get-lookup-metadata.js never read ${tables.join(', ')}`);
  else if (!read) problems.push(`no get-lookup-metadata.js answer is the saved ${declared.name}`);
  const saved = calls.findIndex((call) => call.artifact === fixture.manifest?.semantics?.approvedPlan);
  if (saved < 0) problems.push('no event saved the approved preview');
  else if (read && calls.indexOf(read.call) > saved) problems.push('the lookup metadata was read after the plan was approved');
  const existing = existingEntities(fixture.genpagePlan || '');
  for (const row of rows) {
    if (existing.includes(row.table) && row.state !== 'observed') problems.push(`${row.table}.${row.column} is recorded ${row.state}, but ${row.table} exists: its lookup is read before the plan`);
  }
  for (const [file, page] of written.pages) {
    if (page.lookups && !page.lookups.sentinel && !String(page.lookups.evidence || '').includes(declared.name)) problems.push(`${file}: the lookup Evidence does not name ${declared.name}`);
  }
  problems.push(...lookupEvidenceProblems(written, declared.value).map((p) => p.message));
  return problems;
}

// RuntimeTypes.ts types a lookup's read property as the union of its targets' qualified forms (the type generator's shape):
//   _customerid_value: `/account(${string})` | `/contact(${string})`,
// Returns the sorted target tables, or null when the table or the property is not declared.
function runtimeLookupTargets(runtimeTypes, table, readProperty) {
  const block = new RegExp(`^export type ${escapeRe(table)} = TableRow<\\{\\r?\\n([\\s\\S]*?)^\\}>`, 'm').exec(runtimeTypes);
  if (!block) return null;
  const line = new RegExp(`^[ \\t]*(?:readonly[ \\t]+)?${escapeRe(readProperty)}[ \\t]*:([^\\r\\n]*)$`, 'm').exec(block[1]);
  if (!line) return null;
  return [...line[1].matchAll(/`\/([a-z_][a-z0-9_]*)\(\$\{string\}\)`/g)].map((match) => match[1]).sort();
}

function runtimeLookupProblems(fixture) {
  if (!fixture.runtimeTypes) return ['RuntimeTypes.ts was not captured'];
  const rows = recordedLookups(readWrittenSemantics(fixture.genpagePlan || ''));
  if (!rows.length) return ['the plan records no lookup, but the scenario relies on one'];
  const problems = [];
  const sources = generateTypesCalls(fixture).flatMap((call) => call.sources);
  for (const row of rows) {
    if (!sources.includes(row.table)) problems.push(`genpage.js types was not run for ${row.table}`);
    const typed = runtimeLookupTargets(fixture.runtimeTypes, row.table, row.readProperty);
    if (!typed) problems.push(`RuntimeTypes.ts does not declare ${row.table}.${row.readProperty}`);
    else if (!sameList(typed, [...row.targets].sort())) problems.push(`RuntimeTypes.ts types ${row.table}.${row.readProperty} as ${typed.join(' | ') || 'no table'}, the plan records ${row.targets.join(', ')}`);
  }
  return problems;
}

// SKILL.md Phase 5a's gate for a plan that records a lookup: before the page is generated, a verification with
// --require-assumptions --require-observed-lookups and the saved --lookup-metadata passes on THIS plan's records (its
// semanticsHash), and no lookup is still `planned`.
function observedLookupGateProblems(fixture) {
  const plan = fixture.genpagePlan;
  if (!plan) return ['genpage-plan.md not present in fixture'];
  const written = readWrittenSemantics(plan);
  const rows = recordedLookups(written);
  const problems = [];
  if (!rows.length) problems.push('the plan records no lookup, but the scenario relies on one');
  for (const row of rows) if (row.state !== 'observed') problems.push(`${row.table}.${row.column} is still ${row.state} when the page is generated`);
  const declared = declaredJson(fixture, 'lookupMetadata');
  if (declared.problem) problems.push(declared.problem);
  const calls = workflowCalls(fixture);
  const generated = calls.findIndex((call) => isGeneration(call.command));
  if (generated < 0) problems.push('the page was never generated');
  const gates = commandCalls(fixture, PROVENANCE_VERIFY).filter(({ call }) => REQUIRE_ASSUMPTIONS.test(call.command)
    && /--require-observed-lookups\b/.test(call.command) && /--lookup-metadata\b/.test(call.command));
  if (!gates.length) return [...problems, 'generation was not gated by a verification with --require-assumptions --require-observed-lookups --lookup-metadata'];
  const hash = sha256(JSON.stringify(semanticRecord(written)));
  const passed = gates.filter(({ call, flags }) => {
    const result = resultObject(call);
    return result?.ok === true && result.semanticsHash === hash && (!declared.name || fileName(flags['lookup-metadata']) === declared.name);
  });
  if (!passed.length) problems.push('no observed-lookups verification passed on this plan\'s records with the saved lookup metadata');
  else if (generated >= 0 && !passed.some(({ call }) => calls.indexOf(call) < generated)) problems.push('the observed-lookups verification ran after the page was generated');
  return problems;
}

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): The open account-scope question reaches the maker as needs_input with no default, the answer returns to the planner by its question id, and the written plan and the approved preview record it as a user-confirmed assumption before approval',
  ({ fixture }) => resultOf(semanticInteractionProblems(fixture))
);

PHASE_EXPECTATIONS.set(
  'Phase 1 (Planner): get-lookup-metadata.js reads opportunity\'s lookups before approval, its successful answer is the saved lookup-metadata.json, and every recorded lookup is observed with the complete targets and concrete paths it read',
  ({ fixture }) => resultOf(lookupDiscoveryProblems(fixture))
);

PHASE_EXPECTATIONS.set(
  'Phase 4: RuntimeTypes.ts is generated for opportunity and types each recorded lookup\'s read property with exactly its recorded targets',
  ({ fixture }) => resultOf(runtimeLookupProblems(fixture))
);

PHASE_EXPECTATIONS.set(
  'Phase 5a: The page is generated only after provenance is verified with --require-assumptions --require-observed-lookups --lookup-metadata on this plan\'s records',
  ({ fixture }) => resultOf(observedLookupGateProblems(fixture))
);

// --- Eval 3: an app with no pages ---------------------------------------------------------------------

PHASE_EXPECTATIONS.set(
  'Edit Phase 1b: If the app has zero genpages, the user is told there are no pages to edit and the flow stops',
  ({ fixture }) => {
    // Any listing that came back empty puts the run on this branch, wherever it is in the run.
    const empty = commandCalls(fixture, GENPAGE_LIST).some((listing) => isEmptyPageListing(resultObject(listing.call)));
    if (!empty && !noPagesRefusal(fixture)) return skip('no page listing came back empty in this scenario');
    return resultOf(emptyPageListingProblems(fixture));
  }
);

// A run that stopped at Edit Phase 1b because the app has no pages never reaches a page choice, a download,
// an edit plan, an edit or an upload, so the expectations of those phases do not apply to it: they skip with
// that reason instead of failing. The stop itself is graded by the zero-pages expectation above and by
// refusalProblems (the common upload assertion and Layer 2's refusal gate).
const AFTER_PAGE_LISTING = /^Edit Phase (?:1b: Pages are presented\b|1c\b|[2-9])/;
for (const [text, check] of PHASE_EXPECTATIONS) {
  if (!AFTER_PAGE_LISTING.test(text)) continue;
  PHASE_EXPECTATIONS.set(text, (context) => (noPagesRefusal(context.fixture)
    ? skip('the run stopped at Edit Phase 1b: the app has no pages to edit')
    : check(context)));
}

module.exports = {
  WORKFLOW_ASSERTIONS,
  PHASE_EXPECTATIONS,
  planSection,
  validateGenpagePlanSchema,
  entitiesNeedCreating,
  newAppNeeded,
  logHas,
};
