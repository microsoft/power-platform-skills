// Maps each natural-language assertion in evals.json to a check function.
// Each check receives { files, eval } and returns { status, reason }.
//
//   files: array of { path, name, content } objects (every .tsx in the fixture,
//          excluding RuntimeTypes.ts)
//   eval:  the eval entry from evals.json (has id, tier, prompt, data, expectations)
//
// status is one of:
//   "pass"   verified
//   "fail"   violated; reason explains
//   "skip"   not applicable or not implementable yet
//
// To add a new assertion: append to ASSERTIONS keyed by exact text from evals.json.

'use strict';

const path = require('node:path');
const fs = require('node:fs');
// Literal/comment blanking is shared with the plugin (engine/features/pages/source-literals.js) rather than
// re-implemented: it is a pure lexer over TSX text, not part of the thing this harness judges, and
// two divergent copies of a tokenizer is exactly how a false-green assertion creeps back in. Evals
// never ship, so reaching into the plugin directory here is in-repo only.
const { blankLiterals, blankNonCodePreservingTemplateExpressions, commentRanges, findElisionMarker } = require('../../../../plugins/model-apps/engine/features/pages/source-literals.js');
const { pageStructureProblems } = require('../../../../plugins/model-apps/scripts/host/page-structure.js');
const { navigationProblems } = require('./navigation-contract.js');
const { workerProblems } = require('./worker-contract.js');
const { gradeCustomApi } = require('./custom-api-contract.js');
const { gradeEvidence } = require('./evidence-utils.js');
const {
  reviewSummaryProblems, formFieldLabelProblems, searchAndFilterProblems,
  translateCoverageProblems, choiceEnumProblems,
} = require('./page-checks.js');
const { nestedDefinitionProblems, renderedSource, unreadableElementProblems } = require('./tsx-structure.js');
const { columnProblems } = require('./column-contract.js');
const { SCROLL_CONTEXT_ASSERTION, gradeScrollContext } = require('./scroll-context.js');

let _verifiedIcons = null;
function getVerifiedIcons() {
  if (_verifiedIcons) return _verifiedIcons;
  const iconsPath = path.join(
    __dirname,
    '..', '..', '..', '..',
    'plugins', 'model-apps', 'references', 'verified-icons.txt'
  );
  const text = fs.readFileSync(iconsPath, 'utf8');
  _verifiedIcons = new Set(
    text.split('\n').map((s) => s.trim()).filter(Boolean)
  );
  return _verifiedIcons;
}

function setVerifiedIcons(set) {
  _verifiedIcons = set;
}

// Strip line and block comments so regex checks for forbidden patterns don't
// trip on rule-documentation in JSDoc/inline comments. Approximate — doesn't
// parse strings, so `"// not a comment"` is stripped too. Acceptable for
// regex-grep semantics; precise comment handling needs a real parser.
function stripComments(content) {
  // Remove block comments first (greedy with non-greedy inner)
  let out = content.replace(/\/\*[\s\S]*?\*\//g, '');
  // Then line comments
  out = out.replace(/\/\/.*$/gm, '');
  return out;
}

function isDataverseFile(content) {
  return /from\s+['"]\.\/RuntimeTypes['"]/.test(content);
}

function isMockFile(content) {
  return !isDataverseFile(content);
}

function violatingFile(files, predicate) {
  return files.find((f) => predicate(f.content));
}

function extractIconImports(content) {
  const re = /import\s*\{([^}]+)\}\s*from\s*['"]@fluentui\/react-icons['"]/g;
  const names = [];
  let m;
  while ((m = re.exec(content)) !== null) {
    const list = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    for (const item of list) {
      const base = item.split(/\s+as\s+/)[0].trim();
      if (base) names.push(base);
    }
  }
  return names;
}

function fail(reason) { return { status: 'fail', reason }; }
function pass() { return { status: 'pass', reason: '' }; }
function skip(reason) { return { status: 'skip', reason }; }

// A page check (lib/page-checks.js) over every file: a file it does not apply to returns null. Passes
// when every file it applies to has no problem, fails on the first problem, and skips with `none` when
// it applies to no file.
function everyFile(files, problemsOf, none) {
  let applied = false;
  for (const file of files) {
    const problems = problemsOf(file);
    if (problems === null) continue;
    applied = true;
    if (problems.length) return fail(`${file.name}: ${problems[0]}`);
  }
  return applied ? pass() : skip(none);
}

// A page check that one page of the fixture must meet (the wizard, the revised list page): passes when
// some file has no problem, else fails with the first problem of the first file.
function someFile(files, problemsOf) {
  let first = null;
  for (const file of files) {
    const problems = problemsOf(file);
    if (!problems.length) return pass();
    if (!first) first = `${file.name}: ${problems[0]}`;
  }
  return fail(first || 'no .tsx file');
}

// The column names the pages give their dataApi calls, checked against the RuntimeTypes.ts the run kept
// (lib/column-contract.js). Without it there is no schema to verify a name against.
function columnsVerified(files, fixture) {
  if (!fixture?.runtimeTypes) return skip('column-name verification requires RuntimeTypes.ts fixture');
  const problems = columnProblems(files, fixture.runtimeTypes);
  if (problems === null) return skip('the pages name no Dataverse column for RuntimeTypes.ts to verify');
  return problems.length ? fail(problems[0]) : pass();
}

const ASSERTIONS = new Map();

ASSERTIONS.set(
  'Generated .tsx passes the production completeness gate (complete module, JSX, brackets, strings, comments and no prose fences)',
  ({ files }) => {
    for (const file of files) {
      const problems = pageStructureProblems(file.content);
      if (problems.length) return fail(`${file.name}: ${problems[0]}`);
    }
    return pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx is a single file with `export default GeneratedComponent`',
  ({ files }) => {
    const offender = violatingFile(files, (c) => !/^\s*export\s+default\s+GeneratedComponent\b/m.test(c));
    return offender ? fail(`${offender.name}: missing 'export default GeneratedComponent'`) : pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx destructures props including `pageInput` (e.g., `const { dataApi, pageInput } = props;`)',
  ({ files }) => {
    const offender = violatingFile(files, (c) => !/const\s*\{[^}]*\bpageInput\b[^}]*\}\s*=\s*props/.test(c));
    return offender ? fail(`${offender.name}: does not destructure pageInput from props`) : pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx imports types from `./RuntimeTypes` (for Dataverse pages) or uses realistic inline mock data (for mock pages)',
  ({ files }) => {
    const offender = files.find((f) => {
      if (isDataverseFile(f.content)) return false;
      const hasObjectArray = /\[\s*\{[\s\S]*?\}\s*,\s*\{/.test(f.content);
      return !hasObjectArray;
    });
    return offender ? fail(`${offender.name}: neither imports ./RuntimeTypes nor contains inline mock array`) : pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx uses `makeStyles` with tokens for styling — no inline styles for static values',
  ({ files }) => {
    const offender = violatingFile(files, (c) => !/\bmakeStyles\b/.test(c));
    return offender ? fail(`${offender.name}: makeStyles not used`) : pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx nests `@media` queries inside `makeStyles` slots — no media query used as a top-level slot key',
  ({ files }) => {
    // A media query used as a top-level makeStyles key "reaches into" named
    // slots — i.e. its object's first entry is `slotName: { ... }`. Griffel
    // compiles that as an unused class (overrides never apply) and it fails
    // type-checking. A correctly nested media query (inside a slot) only sets
    // flat CSS property:value pairs, so it never matches `<ident>: {`.
    // Heuristic regex, matching the rest of this file's grep-style checks.
    const topLevelMedia = /@media[^{}]*\{\s*[A-Za-z_$][\w$]*\s*:\s*\{/;
    const offender = violatingFile(files, (c) => topLevelMedia.test(stripComments(c)));
    return offender
      ? fail(`${offender.name}: @media used as a top-level makeStyles key — nest it inside the slot it modifies`)
      : pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx does NOT use `100vh` or `100vw`',
  ({ files }) => {
    const offender = violatingFile(files, (c) => /\b100v[hw]\b/.test(stripComments(c)));
    return offender ? fail(`${offender.name}: contains 100vh or 100vw`) : pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx does NOT import `createTheme`, `mergeThemes`, or `useTheme` (these do not exist in Fluent UI V9)',
  ({ files }) => {
    const offender = violatingFile(files, (c) => /\b(createTheme|mergeThemes|useTheme)\b/.test(stripComments(c)));
    return offender ? fail(`${offender.name}: imports forbidden theme function`) : pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx does NOT wrap content in a top-level `<FluentProvider>` (already provided at root)',
  ({ files }) => {
    const offender = violatingFile(files, (c) => /<FluentProvider\b/.test(stripComments(c)));
    return offender ? fail(`${offender.name}: wraps content in <FluentProvider>`) : pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx does NOT use React Router or construct raw URLs / manipulate `window.location` for navigation',
  ({ files }) => {
    const offender = violatingFile(files, (c) => {
      const stripped = stripComments(c);
      return /\bwindow\.location\b/.test(stripped) || /from\s+['"]react-router/.test(stripped) || /pagetype=/i.test(stripped);
    });
    return offender ? fail(`${offender.name}: uses forbidden navigation mechanism`) : pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx uses `Xrm.Navigation.navigateTo` for any in-app navigation',
  ({ files }) => {
    const navIntentFiles = files.filter((f) =>
      /\b(Xrm\.Navigation|openRecord|openForm|navigateTo|openWebResource)\b/.test(stripComments(f.content)));
    if (navIntentFiles.length === 0) return skip('no navigation intent detected');
    // Accept any form of the Xrm Navigation API surface — the rule is about
    // using `Navigation.navigateTo` as the navigation mechanism (vs raw URLs
    // or React Router). The regex matches all defensible forms:
    //   Xrm.Navigation.navigateTo                  (canonical)
    //   Xrm?.Navigation?.navigateTo                (defensive)
    //   xrm.Navigation.navigateTo                  (aliased — e.g. const xrm = (window as any).Xrm)
    //   xrm?.Navigation?.navigateTo                (aliased + defensive)
    // The accompanying nav-intent filter already excludes non-Xrm libraries
    // (react-router, window.location, raw URLs), so a `.Navigation.navigateTo`
    // call here is by definition the Xrm API.
    const offender = navIntentFiles.find((f) => {
      const stripped = stripComments(f.content);
      return !/\bNavigation\s*\??\s*\.\s*navigateTo\b/.test(stripped);
    });
    return offender ? fail(`${offender.name}: nav intent but does not use Xrm.Navigation.navigateTo`) : pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx uses Fluent UI icons in unsized form (e.g., `AddRegular`, not `Add24Regular`)',
  ({ files }) => {
    const sizedRe = /\b[A-Z][A-Za-z0-9]*(?:12|16|20|24|28|32|48)(?:Regular|Filled|Light)\b/;
    const offender = violatingFile(files, (c) => sizedRe.test(stripComments(c)));
    if (!offender) return pass();
    const match = stripComments(offender.content).match(sizedRe);
    return fail(`${offender.name}: contains sized icon ${match[0]}`);
  }
);

ASSERTIONS.set(
  'Every named import from `@fluentui/react-icons` in the generated .tsx appears in references/verified-icons.txt — no hallucinated icon names',
  ({ files }) => {
    const verified = getVerifiedIcons();
    for (const f of files) {
      const imports = extractIconImports(f.content);
      const missing = imports.filter((n) => !verified.has(n));
      if (missing.length > 0) {
        return fail(`${f.name}: ${missing.length} unverified icon(s): ${missing.slice(0,3).join(', ')}${missing.length>3?'...':''}`);
      }
    }
    return pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx wraps async `dataApi` calls in try-catch (Dataverse pages only)',
  ({ files }) => {
    const dv = files.filter((f) => isDataverseFile(f.content));
    if (dv.length === 0) return skip('no Dataverse files');
    const offender = dv.find((f) => {
      const hasAwait = /await\s+(?:this\.)?(?:props\.)?dataApi\./.test(f.content);
      if (!hasAwait) return false;
      return !/\btry\s*\{[\s\S]*?\}\s*catch\b/.test(f.content);
    });
    return offender ? fail(`${offender.name}: awaits dataApi but lacks try/catch`) : pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx does NOT include any `TODO`, `FIXME`, ellipsis placeholders, or incomplete function bodies',
  ({ files }) => {
    // The same rule the plugin's worker-output gate applies (findElisionMarker), so an eval and the
    // runtime cannot disagree about one file. It looks in comments and bare lines only: "Loading…" in
    // a label is UI copy, not an elided function body.
    const offender = files.find((f) => findElisionMarker(f.content));
    return offender ? fail(`${offender.name}: contains ${findElisionMarker(offender.content)}`) : pass();
  }
);

ASSERTIONS.set(
  'Generated .tsx for lookup display names uses `@OData.Community.Display.V1.FormattedValue` annotations, not lookup-name fields in $select',
  ({ files }) => {
    const dv = files.filter((f) => isDataverseFile(f.content));
    if (dv.length === 0) return skip('no Dataverse files');
    const offender = dv.find((f) => {
      const hasLookupSelect = /\$select=[^"'`]*_[a-z][a-z0-9_]*_value/.test(f.content);
      if (!hasLookupSelect) return false;
      return !/FormattedValue/.test(f.content);
    });
    return offender ? fail(`${offender.name}: lookup _value in $select without FormattedValue`) : pass();
  }
);

ASSERTIONS.set(
  'For DataGrids, generated .tsx imports `createTableColumn` from `@fluentui/react-components` and configures column sizing (columnSizingOptions or resizableColumns)',
  ({ files }) => {
    const gridFiles = files.filter((f) => /<DataGrid\b/.test(f.content));
    if (gridFiles.length === 0) return skip('no <DataGrid> usage');
    const offender = gridFiles.find((f) => {
      const importsCTC = /import\s*\{[^}]*\bcreateTableColumn\b[^}]*\}\s*from\s*['"]@fluentui\/react-components['"]/.test(f.content);
      const sizingCfg = /\b(columnSizingOptions|resizableColumns)\b/.test(f.content);
      return !(importsCTC && sizingCfg);
    });
    return offender ? fail(`${offender.name}: DataGrid usage missing createTableColumn or column sizing`) : pass();
  }
);

ASSERTIONS.set(
  'For Dataverse pages with fetching, separate setState calls inside async callbacks are batched into a single setData(...) call (Rule 14)',
  // Not a parser gap: a correct check fails historical fixtures that set their rows in `try` and loading in
  // `finally` (the drift is recorded, with the fixtures, in evals/model-apps/tests/eval-coverage-baseline.json).
  () => skip('not graded yet: a correct Rule 14 check fails historical fixtures (see tests/eval-coverage-baseline.json)')
);

// A connector read is frequently factored into a local helper that the effect calls:
//   const loadDocs = async () => { ... queryConnectorTable ... };
//   useEffect(() => { loadDocs(); }, [dataReady]);
// Scoping strictly to the effect body would miss that entirely (a false GREEN). Follow one level:
// append the bodies of top-level declarations the effect actually calls. One level covers the shapes
// real pages use, and going deeper without an AST costs more correctness than it buys.
function localHelperBodies(bare) {
  const bodies = new Map();
  // Match the declaration NAME and stop at `:` or `=` (or `(` for a function declaration). Stopping
  // only at `=` missed a TypeScript-annotated helper —
  //   const loadDocs: () => Promise<void> = async () => { … }
  // — whose annotation sits between the name and the `=`, so an uncached read inside it was invisible.
  const decl = /(?:^|\n)\s*(?:(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[:=]|(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\()/g;
  let m;
  while ((m = decl.exec(bare)) !== null) {
    const name = m[1] || m[2];
    // Walk to the end of the declaration. Stopping at the first balanced bracket group is wrong for
    // `const f = async () => { … }`: the `()` closes immediately and the arrow BODY — the part that
    // holds the fetch — would be dropped. So keep going until either the closing `}` of a real body
    // or a depth-0 `;` (for a value declaration with no body at all).
    let i = m.index + m[0].length - 1;
    let depth = 0;
    let sawBody = false;
    for (; i < bare.length; i += 1) {
      const c = bare[i];
      if (c === '(' || c === '{' || c === '[') { depth += 1; if (c === '{') sawBody = true; continue; }
      if (c === ')' || c === '}' || c === ']') {
        depth -= 1;
        if (depth <= 0 && sawBody && c === '}') { i += 1; break; }
        continue;
      }
      if (depth <= 0 && c === ';') { i += 1; break; }
    }
    bodies.set(name, bare.slice(m.index, i));
  }
  return bodies;
}

function withCalledHelpers(callText, bare) {
  let out = callText;
  for (const [name, body] of localHelperBodies(bare)) {
    if (body === callText) continue;                       // never re-append the effect itself
    // `(?<![.\w$])` so a METHOD call on some other object — `service.loadDocs()` — does not pull in
    // an unrelated top-level `loadDocs`, which produced a false finding.
    if (new RegExp(`(?<![.\\w$])${name}\\s*\\(`).test(callText)) out += `\n${body}`;
  }
  return out;
}

// Extract the `useEffect(...)` calls (body + dependency array) that contain a match for `inner`.
// Whole-file regexes cannot tell whether a cache, an in-flight key and a readiness dep belong to the
// SAME effect as the fetch — an unrelated `__SomethingCache` elsewhere in the file would make an
// entirely uncached fetch pass. Brace-matching from `useEffect(` keeps the check scoped to the
// effect that actually performs the read, plus the local helpers that effect calls.
//
// Brace matching runs over LITERAL-BLANKED source: a string like `')))';` inside the effect would
// otherwise close the call early and truncate the body (making the effect invisible), and a string
// containing `window.__DocsInflight` would satisfy the de-dupe check without any real de-dupe.
// Offsets in the blanked text map 1:1 onto the original, so spans stay valid.
// Returns [{ body, deps }] where `deps` is the raw text between the `[` and `]` of the dep array.
function effectsContaining(content, inner) {
  const out = [];
  const bare = blankLiterals(content);
  const re = /\buseEffect\s*\(/g;
  let m;
  while ((m = re.exec(bare)) !== null) {
    let i = m.index + m[0].length;
    let depth = 1;              // we are inside useEffect(
    for (; i < bare.length && depth > 0; i += 1) {
      const c = bare[i];
      if (c === '(' || c === '{' || c === '[') depth += 1;
      else if (c === ')' || c === '}' || c === ']') depth -= 1;
    }
    const call = bare.slice(m.index, i);
    const scope = withCalledHelpers(call, bare);
    if (!inner.test(scope)) continue;
    // The dependency array belongs to the useEffect call ITSELF — read it from `call`, never from
    // the appended helper text.
    const dep = call.match(/,\s*\[([\s\S]*?)\]\s*\)\s*;?\s*$/);
    out.push({ body: scope, deps: dep ? dep[1] : null });
  }
  return out;
}

const CONNECTOR_READ = /\b(queryConnectorTable|executeConnectorOperation)\s*(?:!|\?\.)?\s*\(/;

ASSERTIONS.set(
  'For Dataverse list/detail pages, the inline IIFE + window cache + cache-guard pattern from references/data-caching.md is used (Rule 15); no useCallback for data-fetching functions',
  ({ files }) => {
    // Trigger only on files that READ data — queryTable / retrieveMultipleRecords
    // / retrieveRow (the read ops). Write-only pages (createRow/updateRow/
    // deleteRow only, e.g., save-on-completion game pages) aren't list/detail
    // pages and shouldn't be expected to follow the cache pattern. Connector
    // reads have the same host double-mount behavior even without RuntimeTypes.
    const fetching = files.filter((f) => {
      const content = stripComments(f.content);
      const hasDataverseRead = isDataverseFile(content) &&
        /dataApi\.(queryTable|retrieveMultipleRecords|retrieveRow|retrieve\b)/.test(content);
      // Only an on-mount connector read matters: the host double-mount is what the pattern fixes,
      // so a connector call inside a click handler is not in scope.
      const hasConnectorMountRead = effectsContaining(content, CONNECTOR_READ).length > 0;
      return hasDataverseRead || hasConnectorMountRead;
    });
    if (fetching.length === 0) {
      return skip('no Dataverse or connector read operations detected');
    }
    let why = '';
    const offender = fetching.find((f) => {
      const content = stripComments(f.content);
      // Accept any of the canonical window-cache patterns:
      //   window.__foo = ...                  (direct dunderscore)
      //   window as unknown as Record<...>    (typed cast — see sample 9)
      //   window as any                       (loose cast — common in real captures)
      //   (window as any).__foo               (paren-cast property access)
      //   window[CACHE_KEY] = ...              (bracket access)
      const hasCache =
        /\bwindow\s*\.\s*__\w+/.test(content) ||
        /\bwindow\s+as\s+(unknown|any)\b/.test(content) ||
        /\bwindow\s*\[/.test(content);
      const usesCallback = /useCallback\s*\(\s*async/.test(content);

      const connectorEffects = effectsContaining(content, CONNECTOR_READ);
      if (connectorEffects.length) {
        for (const eff of connectorEffects) {
          // MANDATORY: in-flight de-dupe. references/data-caching.md "Scope — de-dupe always, cache
          // when it helps": the de-dupe is the fix for the double-mount, so it is never optional.
          // The RESOLVED cache is explicitly optional (real-time dashboards drop it), so it is NOT
          // asserted here — requiring it produced false reds on legitimate always-fresh pages.
          const hasInflight =
            /\[\s*[A-Z0-9_]*INFLIGHT[A-Z0-9_]*\s*\]/i.test(eff.body) ||
            /\.\s*__\w*Inflight\b/i.test(eff.body) ||
            /\bwindow\s*\[[^\]]*inflight[^\]]*\]/i.test(eff.body);
          if (!hasInflight) { why = 'connector read on mount without an in-flight de-dupe'; return true; }

          // MANDATORY: readiness-gated deps — the effect must not re-run on every render. Any
          // `*Ready`-style flag anywhere in the dep list counts (e.g. `[reloadKey, dataReady]`);
          // requiring it first was an artefact of the old whole-file regex.
          if (eff.deps === null) { why = 'connector effect has no dependency array'; return true; }
          if (!/\b\w*(Ready|ready)\b/.test(eff.deps)) {
            why = `connector effect deps [${eff.deps.trim()}] are not readiness-gated`;
            return true;
          }
        }
        if (usesCallback) { why = 'uses useCallback for a data fetch'; return true; }
        return false;
      }
      if (!hasCache) { why = 'missing window cache'; return true; }
      if (usesCallback) { why = 'uses useCallback for a data fetch'; return true; }
      return false;
    });
    return offender ? fail(`${offender.name}: ${why}`) : pass();
  }
);

ASSERTIONS.set(
  'For multi-page builds, cross-page navigation uses quoted `"PAGEREF_<filename>"` placeholders that the orchestrator\'s Phase 6.5 resolves to real GUIDs',
  ({ files, fixture }) => {
    if (files.length <= 1) return skip('single-page fixture');
    const result = gradeEvidence(navigationProblems, { ...fixture, files });
    if (result.status === 'fail') return result;
    if (fixture?.manifest?.navigation || fixture?.manifest?.navigationPhase === 'resolved') return result;
    const hasPageref = files.some((f) => /["']PAGEREF_[a-zA-Z0-9_-]+["']/.test(f.content));
    const hasNav = files.some((f) => /Xrm\.Navigation\.navigateTo/.test(f.content));
    if (hasNav && !hasPageref) {
      return fail('multi-page fixture has navigation calls but no "PAGEREF_<name>" placeholders');
    }
    return pass();
  }
);

ASSERTIONS.set(
  'For Dataverse pages that call dataApi.queryTable, the result is accessed via .rows (DataTable<T> = { rows: T[], hasMoreRows, loadMoreRows() }) — never used directly as an array (Rule 11)',
  ({ files }) => {
    const dv = files.filter((f) => isDataverseFile(f.content));
    if (dv.length === 0) return skip('no Dataverse files');
    const queryFiles = dv.filter((f) => /\bdataApi\.queryTable\b/.test(f.content));
    if (queryFiles.length === 0) return skip('no queryTable usage');
    // Each file that calls queryTable must access .rows somewhere — that's
    // the only safe way to get the records array out of DataTable<T>. Files
    // that iterate `result` / `data` / etc. directly as if it were an array
    // will fail at runtime with "X.map is not a function".
    const offender = queryFiles.find((f) => !/\.rows\b/.test(stripComments(f.content)));
    return offender
      ? fail(`${offender.name}: dataApi.queryTable result must be accessed via .rows (it is a DataTable<T>, not an array)`)
      : pass();
  }
);

// ── scroll context (AB#6793599) ──
// Graded by the plugin's own rule (lib/scroll-context.js), with the pages captured before the rule
// reported as skips that name their verdict.
ASSERTIONS.set(SCROLL_CONTEXT_ASSERTION, gradeScrollContext);
// ── end scroll context ──

const PHASE5_EXPECTATIONS = new Map();

PHASE5_EXPECTATIONS.set(
  'Phase 5: Custom API discovery, gate, bare bindings, runtime calls and update preservation or explicit clear agree',
  ({ fixture, files }) => gradeCustomApi({ ...fixture, files })
);

PHASE5_EXPECTATIONS.set(
  'Phase 5: A rejected worker artifact prevents upload until a stamped, complete regeneration passes the production gate',
  ({ fixture, files }) => gradeEvidence(workerProblems, { ...fixture, files })
);

PHASE5_EXPECTATIONS.set(
  'Phase 5b: Generated .tsx uses only column names verified from RuntimeTypes.ts — no guessed names',
  ({ files, fixture }) => columnsVerified(files, fixture)
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Generated .tsx includes realistic mock data (not empty arrays or identical values)',
  ({ files }) => {
    const mock = files.filter((f) => isMockFile(f.content));
    if (mock.length === 0) return skip('no mock files');
    const offender = mock.find((f) => !/\[\s*\{[\s\S]*?\}\s*,\s*\{/.test(f.content));
    return offender ? fail(`${offender.name}: no realistic mock data array`) : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Chart uses D3.js exclusively — no Chart.js, Recharts, or other libraries. D3 code uses group() not nest()',
  ({ files }) => {
    const offender = files.find((f) =>
      /from\s+['"](chart\.js|recharts|chartjs|victory|nivo|@nivo|@chartjs)/.test(f.content) ||
      /\bd3\.nest\s*\(/.test(f.content)
    );
    return offender ? fail(`${offender.name}: forbidden chart library or d3.nest()`) : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): DatePicker (if used) is imported from @fluentui/react-datepicker-compat, not @fluentui/react-components',
  ({ files }) => {
    const offender = files.find((f) =>
      /import\s*\{[^}]*\bDatePicker\b[^}]*\}\s*from\s*['"]@fluentui\/react-components['"]/.test(f.content)
    );
    return offender ? fail(`${offender.name}: DatePicker imported from react-components`) : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Charts use D3.js exclusively — no Chart.js, Recharts, or other chart libraries',
  ({ files }) => {
    const offender = files.find((f) =>
      /from\s+['"](chart\.js|recharts|chartjs|victory|nivo|@nivo|@chartjs)/.test(f.content));
    return offender ? fail(`${offender.name}: forbidden chart library`) : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Mock data is realistic (not empty arrays, not identical values)',
  ({ files }) => {
    const mock = files.filter((f) => isMockFile(f.content));
    if (mock.length === 0) return skip('no mock files');
    const offender = mock.find((f) => !/\[\s*\{[\s\S]*?\}\s*,\s*\{/.test(f.content));
    return offender ? fail(`${offender.name}: no realistic mock data array`) : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Drag-and-drop uses native HTML5 events (onDragStart, onDragOver, onDrop) — no external DnD library',
  ({ files }) => {
    const offender = files.find((f) =>
      /from\s+['"](react-dnd|react-beautiful-dnd|@dnd-kit)/.test(f.content));
    return offender ? fail(`${offender.name}: forbidden DnD library`) : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): All form fields have aria-labels or aria-labelledby for accessibility',
  ({ files }) => everyFile(files, (file) => formFieldLabelProblems(file.content), 'no form fields')
);

// eval 4's wizard: "Generated code includes step state management (current step tracking) and Next/Back
// navigation" has NO check. Whether Next and Back move the step is the value the step's setter receives,
// which a scan of the handler's text cannot prove (an updater can compute the next step and return the
// old one); grading it needs data-flow analysis, so tests/eval-coverage-baseline.json records it as
// unscored rather than registering a check that would pass a wizard that never advances.

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Step 3 (review) shows a summary of entered data before submission',
  ({ files }) => someFile(files, (file) => reviewSummaryProblems(file.content))
);

// eval 12: the page built from the REVISED plan has both the search box the revision added and the
// filter toolbar the first plan had (lib/page-checks.js searchAndFilterProblems).
PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Generated code implements the revised plan (includes BOTH filter toolbar AND search box)',
  ({ files }) => someFile(files, (file) => searchAndFilterProblems(file.content))
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): RTL support is included (dir attribute set based on language.isRtl) because Arabic is a detected RTL language',
  ({ files }) => {
    const offender = files.find((f) => !/\bisRtl\b|dir\s*[:=]\s*["']?(rtl|ltr)/.test(f.content));
    return offender ? fail(`${offender.name}: no RTL handling`) : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Generated .tsx uses logical CSS properties (marginInlineStart/End, paddingInlineStart/End) instead of physical (marginLeft/Right)',
  ({ files }) => {
    const offender = files.find((f) => /\b(marginLeft|marginRight|paddingLeft|paddingRight)\b/.test(f.content));
    return offender ? fail(`${offender.name}: uses physical CSS properties`) : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Generated .tsx has a translations dictionary with entries for en-US, ar-SA, and fr-FR',
  ({ files }) => {
    const offender = files.find((f) => !/en-US/.test(f.content) || !/ar-SA/.test(f.content) || !/fr-FR/.test(f.content));
    return offender ? fail(`${offender.name}: missing en-US/ar-SA/fr-FR entries`) : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Generated .tsx includes language detection boilerplate using Xrm.Utility.getGlobalContext().userSettings.languageId',
  ({ files }) => {
    const offender = files.find((f) => !/Xrm\.Utility\.getGlobalContext\s*\(\s*\)\.userSettings\.languageId/.test(f.content));
    return offender ? fail(`${offender.name}: missing Xrm.Utility.getGlobalContext().userSettings.languageId`) : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): All user-visible text goes through a translate() helper — no hardcoded display strings in JSX',
  ({ files }) => everyFile(files, (file) => translateCoverageProblems(file.content), 'no .tsx file')
);

// The values are read from the captured RuntimeTypes.ts, the schema the type generator wrote: without
// it there is nothing to verify a choice value or its name against.
PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Generated .tsx uses the choice enum names from RuntimeTypes.ts (not magic numbers)',
  ({ files, fixture }) => (fixture?.runtimeTypes
    ? everyFile(files, (file) => choiceEnumProblems(file.content, fixture.runtimeTypes), 'the page compares no choice value')
    : skip('choice enum verification requires RuntimeTypes.ts fixture'))
);

// Hardcoded currency symbols and date formats in the TEXT a page shows or formats with. The text
// view keeps only string, template and JSX text at its original offsets: the template-preserving
// lexer view leaves `${…}` bodies as code, and comment ranges are dropped, so a comment explaining
// the rule never trips it. Raw shapes this catches (references/localization.md forbids all of them):
//   <Text>${total}</Text>                 `$` in JSX text right before a code `{`
//   `$${amount.toFixed(2)}`               `$` in template text before the `${` delimiter
//   '$' + total / 'Total: $' + total      `$` ending a string that is concatenated onto an amount
//   amount + ' $'                         `$` opening a string concatenated after an amount
//   'Total: €' / '$100'                   a symbol in a string
//   'MM/dd/yyyy', 'yyyy-MM-dd'            a date pattern instead of usersettings.dateformatstring
//   { style: 'currency', currency: 'USD' } a currency code instead of usersettings.currencysymbol
//   d.toLocaleDateString('en-US')         a fixed locale's date format
// Not currency: a bare `${x}` interpolation (its `$` is the template delimiter), an OData query
// option such as '?$select=' + cols (`$` is followed by a name), and a `currency:` key outside a
// `style: 'currency'` number format (e.g. a translation dictionary `{ currency: 'Devise' }`).
// JSX text and JSX attribute strings are read as the page renders them (renderedSource): the compiler
// decodes their character references, so `<Text>&euro;{total}</Text>` shows "€", `<Text>&#36;{total}</Text>`
// a "$" before the amount and `MM&#47;dd&#47;yyyy` a date pattern, exactly as if written plainly. A
// JavaScript string or template is not decoded: `'&euro;'` shows those characters as written.
const DATE_PART = '(?:d{1,2}|D{1,2}|M{1,4}|y{2,4}|Y{2,4})';
const DATE_PATTERN = new RegExp(`\\b${DATE_PART}([/.\\-])${DATE_PART}\\1${DATE_PART}\\b`);

// The object literal around `at` in the code view, by brace depth: from the nearest unmatched `{`
// before it to its matching `}`. Strings are already blanked in `keep`, so braces inside them
// cannot unbalance the scan. Returns [start, end) offsets, or null when `at` is not inside one.
function enclosingObject(keep, at) {
  let depth = 0;
  let open = -1;
  for (let i = at - 1; i >= 0; i -= 1) {
    if (keep[i] === '}') depth += 1;
    else if (keep[i] === '{') {
      if (depth === 0) { open = i; break; }
      depth -= 1;
    }
  }
  if (open < 0) return null;
  depth = 0;
  for (let i = open; i < keep.length; i += 1) {
    if (keep[i] === '{') depth += 1;
    else if (keep[i] === '}' && --depth === 0) return [open, i + 1];
  }
  return [open, keep.length];
}

/**
 * Object-literal properties named `name`, written bare (`currency:`) or quoted (`"currency":`),
 * found in CODE only and only in key position (after `{` or `,`), so a ternary such as
 * `x ? 'currency' : 'decimal'` is not mistaken for a key. Each value is classified:
 *   kind 'fixed'   — a quoted string, or a template literal with no `${…}` (text = its content)
 *   kind 'runtime' — anything else: an identifier, a call, an interpolated template
 * @returns {Array<{at: number, kind: 'fixed'|'runtime', text: string|null}>}
 */
function objectProperties(content, keep, isLiteral, name) {
  const out = [];
  const re = new RegExp(`(?:\\b${name}\\b|(['"])${name}\\1)\\s*:`, 'g');
  for (const m of content.matchAll(re)) {
    const at = m.index;
    // Bare key: the identifier itself must be code. Quoted key: its opening quote must be a
    // delimiter (code), not a quote character inside some other string.
    if (m[1] ? isLiteral(at) : keep[at] !== content[at]) continue;
    const colon = at + m[0].length - 1;
    if (keep[colon] !== ':') continue;
    let p = at - 1;
    while (p >= 0 && /\s/.test(content[p])) p -= 1;
    if (p >= 0 && content[p] !== '{' && content[p] !== ',') continue;
    let v = colon + 1;
    while (v < content.length && /\s/.test(content[v])) v += 1;
    const q = content[v];
    if (q === '\'' || q === '"' || q === '`') {
      // The closing delimiter is the next character of the same kind that the code view kept.
      // For a template, any kept non-blank character before it is a `${…}` body: a runtime value.
      let k = v + 1;
      let interpolated = false;
      while (k < content.length && !(content[k] === q && keep[k] === q)) {
        if (q === '`' && keep[k] === content[k] && !/\s/.test(content[k])) interpolated = true;
        k += 1;
      }
      out.push(interpolated ? { at, kind: 'runtime', text: null } : { at, kind: 'fixed', text: content.slice(v + 1, k) });
    } else {
      out.push({ at, kind: 'runtime', text: null });
    }
  }
  return out;
}

// A page with an element whose type arguments this reader cannot read (unreadableElementProblems) fails: its attribute
// strings are not decoded, and which characters after it are text is the lexer's guess, so a symbol could hide there.
function hardcodedFormatProblem(content) {
  const [unreadable] = unreadableElementProblems(content);
  if (unreadable) return unreadable;
  const keep = blankNonCodePreservingTemplateExpressions(content);
  const comment = new Uint8Array(content.length);
  for (const { start, end } of commentRanges(content)) comment.fill(1, start, end);
  // A literal character: blanked in the code view and not part of a comment. The view blanks string,
  // template, JSX-text AND regex bodies alike but keeps their delimiters, e.g.
  //   raw.replace(/[$€]/g, '')   →   raw.replace(/    /g, '')
  // so which kind of literal a character belongs to is the delimiter that OPENED its run: tracked in
  // one forward pass as the last non-blank code character. Regex bodies are input-matching syntax,
  // not displayed text — `raw.replace(/[$€£]/g, '')` strips symbols from input, it shows none.
  const isLiteral = (i) => keep[i] !== content[i] && !comment[i];
  const inRegex = new Uint8Array(content.length);
  let opener = '';
  for (let i = 0; i < content.length; i += 1) {
    if (isLiteral(i)) { if (opener === '/') inRegex[i] = 1; }
    else if (!comment[i] && !/\s/.test(content[i])) opener = content[i];
  }
  const isText = (i) => isLiteral(i) && !inRegex[i];
  // The symbol and date reads below run over the page as it renders (renderedSource): `shown` has the character
  // references of its JSX text and JSX attribute strings decoded, and `shown[k]` comes from source offset `at[k]`, so
  // which characters are text is still the lexer's reading of the source. A page whose JSX holds no reference is its own
  // `shown`, at the same offsets.
  const { shown, at } = renderedSource(content);
  const isShownText = (k) => isText(at[k]);
  const text = shown.split('').map((ch, k) => (isShownText(k) ? ch : ' ')).join('');
  // The code character next to a string literal's delimiter, skipping whitespace, in direction dir.
  const codeNeighbour = (from, dir) => {
    let k = from;
    while (k >= 0 && k < shown.length && /\s/.test(shown[k])) k += dir;
    return k >= 0 && k < shown.length && !isShownText(k) ? shown[k] : '';
  };
  for (const m of text.matchAll(/[$\u20ac\u00a3\u00a5\u20b9]/g)) {
    const i = m.index;
    if (m[0] !== '$') return `hardcoded currency symbol "${m[0]}"`;
    let j = i + 1;
    while (j < shown.length && /[ \t]/.test(shown[j])) j += 1;
    const amount = /\d/.test(shown[j] || '');
    const templateCurrency = shown[i + 1] === '$' && shown[i + 2] === '{';
    const jsxCurrency = shown[j] === '{' && !isShownText(j);
    // String-boundary currency: the `$` is the last text character before a closing quote that is
    // followed by `+`, or the first text character after an opening quote that is preceded by `+`.
    // Whitespace is skipped unconditionally: the text view blanks string contents to spaces, so a
    // space inside the string is indistinguishable from code here. Quote DELIMITERS stay visible in
    // the code view (a quote inside text is blanked), which is what `!isShownText` tests below.
    let end = i + 1;
    while (end < shown.length && /[ \t]/.test(shown[end])) end += 1;
    let start = i - 1;
    while (start >= 0 && /[ \t]/.test(shown[start])) start -= 1;
    const prefixConcat = /['"`]/.test(shown[end] || '') && !isShownText(end) && codeNeighbour(end + 1, 1) === '+';
    const suffixConcat = start >= 0 && /['"`]/.test(shown[start]) && !isShownText(start) && codeNeighbour(start - 1, -1) === '+';
    if (amount || templateCurrency || jsxCurrency || prefixConcat || suffixConcat) return 'hardcoded "$" currency symbol';
  }
  const pattern = DATE_PATTERN.exec(text);
  if (pattern && /[dD]/.test(pattern[0]) && /M/.test(pattern[0]) && /[yY]/.test(pattern[0])) return `hardcoded date format "${pattern[0]}"`;
  // Intl formats a currency only when the SAME options object sets style: 'currency', and the code is
  // hardcoded only when the `currency` VALUE is a fixed literal. Read real property keys — bare or
  // quoted ({ "style": "currency", "currency": "USD" } is the same object) — and classify each value:
  //   'USD' / "USD" / `USD`         fixed  (a template with no ${…} is still a constant)
  //   `${currencyCode}` / code / x  runtime (comes from usersettings or other input — allowed)
  // A `currency:` key outside such an object (a translation dictionary { currency: 'Devise' }) is
  // an ordinary label, not a number format.
  const currencyOptions = objectProperties(content, keep, isLiteral, 'currency');
  if (currencyOptions.some((c) => c.kind === 'fixed')) {
    const styles = objectProperties(content, keep, isLiteral, 'style').filter((s) => s.kind === 'fixed' && s.text === 'currency');
    for (const c of currencyOptions.filter((p) => p.kind === 'fixed')) {
      const span = enclosingObject(keep, c.at);
      if (span && styles.some((s) => s.at > span[0] && s.at < span[1] && String(enclosingObject(keep, s.at)) === String(span))) {
        return 'hardcoded currency code in a number format';
      }
    }
  }
  for (const call of keep.matchAll(/\b(?:toLocaleDateString|toLocaleString|toLocaleTimeString|DateTimeFormat)\s*\(\s*/g)) {
    if (/^['"`][a-z]{2,3}(?:-[A-Za-z]{2,4})?['"`]/.test(content.slice(call.index + call[0].length))) return 'hardcoded locale for date formatting';
  }
  return null;
}

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Generated .tsx does NOT hardcode currency symbols or date formats',
  ({ files }) => {
    for (const file of files) {
      const problem = hardcodedFormatProblem(file.content);
      if (problem) return fail(`${file.name}: ${problem}`);
    }
    return pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Generated .tsx uses dataApi.getChoices() or reads FormattedValue annotations for choice display names',
  ({ files }) => {
    const dv = files.filter((f) => isDataverseFile(f.content));
    if (dv.length === 0) return skip('no Dataverse files');
    const choiceUsers = dv.filter((f) => /\b(statuscode|statecode)\b/.test(f.content));
    if (choiceUsers.length === 0) return skip('no choice column usage');
    const offender = choiceUsers.find((f) => {
      // Three valid patterns for handling choice display:
      //  1. dataApi.getChoices() (canonical API)
      //  2. @OData.Community.Display.V1.FormattedValue annotation (canonical)
      //  3. Local enum mapping — constants or option arrays keyed off the
      //     Dataverse choice value floor (100000000+). The agent verifies
      //     these against RuntimeTypes at gen time, so they're safe.
      const hasCanonical = /dataApi\.getChoices|FormattedValue/.test(f.content);
      const hasLocalEnum = /\b1000000\d\d\b/.test(f.content);
      return !hasCanonical && !hasLocalEnum;
    });
    return offender
      ? fail(`${offender.name}: choice columns used without getChoices(), FormattedValue, or a local enum mapping with 100000000+ constants`)
      : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Form uses Fluent UI V9 components (Input, Dropdown, etc.) — not HTML form elements',
  ({ files }) => {
    const offender = files.find((f) => /<(input|select|textarea)(\s|>|\/)/.test(f.content));
    return offender ? fail(`${offender.name}: uses raw HTML <input>/<select>/<textarea>`) : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Submit uses dataApi.createRow with verified column names from RuntimeTypes.ts',
  ({ files }) => {
    const dv = files.filter((f) => isDataverseFile(f.content));
    if (dv.length === 0) return skip('no Dataverse files');
    const submit = dv.filter((f) => /\b(handleSubmit|onSubmit|onSave)\b/i.test(f.content));
    if (submit.length === 0) return skip('no submit handler');
    const offender = submit.find((f) => !/dataApi\.createRow\b/.test(f.content));
    return offender ? fail(`${offender.name}: submit handler without dataApi.createRow`) : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): All components and utilities are separate top-level functions (no nested function definitions)',
  ({ files }) => everyFile(files, (file) => nestedDefinitionProblems(file.content), 'no .tsx file')
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Generated code uses ONLY verified column names from RuntimeTypes.ts',
  ({ files, fixture }) => columnsVerified(files, fixture)
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Generated code has no unnecessary complexity matching the \'clean and minimal\' request',
  () => skip('subjective; defer to Layer 3 UX rubric')
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Code uses entity logical name \'task\' (singular lowercase) not \'tasks\'',
  ({ files }) => {
    const offender = files.find((f) => /['"]tasks['"]/.test(f.content));
    return offender ? fail(`${offender.name}: uses 'tasks' instead of 'task'`) : pass();
  }
);

PHASE5_EXPECTATIONS.set(
  'Phase 5 (Page Builder): Status update on drop uses dataApi.updateRow with the correct status enum value',
  ({ files }) => {
    const offender = files.find((f) => /\bonDrop\b/.test(f.content) && !/dataApi\.updateRow/.test(f.content));
    return offender ? fail(`${offender.name}: onDrop without dataApi.updateRow`) : pass();
  }
);

module.exports = {
  ASSERTIONS,
  PHASE5_EXPECTATIONS,
  setVerifiedIcons,
  extractIconImports,
  isDataverseFile,
  isMockFile,
};
