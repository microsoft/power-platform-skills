'use strict';
// The intent-page promotion of /app-builder Phase 1.5: validate every generated page, then flip `source: intent -> tsx` in ONE atomic spec
// write (the entry is scripts/promote-intent-pages.js).
//
// WHY all-or-nothing: Phase 1.5 dispatches N headless workers and any subset of them can fail. If the orchestrator flipped each page's
// `source` as that page came back, a partial failure would leave `app-spec.json` half-promoted - some pages claiming a `.tsx` that was
// never written, or a page that WAS written still `intent`. Phase 2 then validates under the `deploy` profile and fails, with the spec on
// disk already corrupted and no clean state to retry from. So every page is validated first, and the spec file is only touched if EVERY
// page passes.
//
// Pure: the folder is the `files` port and the page readers the `pageViews` (the structural gate's) and `navigationViews` (the navigation
// checks') ports (engine/contract/intent-promotion-ports.js), taken once
// before anything is read; the Node host is scripts/host/intent-promotion-node.js. The structural gate (empty, truncated, prose, elided)
// is shared with the worker-output gate (worker-output.js), so a page one gate refuses the other refuses too.

const { takePorts } = require('../../support/required-ports.js');
const { pageKey, pageFile } = require('./page-plan.js');
const { navReferencedKeys, navMalformedRefs, navTargetParity, strayPageRefs, describePageRefLocations, pageRefAdvice, frontierNote, PAGEREF_RULE } = require('./pageref-resolver.js');
const { pageStructure } = require('./page-structure.js');
const { typescriptProviderOptions } = require('./typescript-provider.js');
const { INTENT_PROMOTION_PORTS } = require('../../contract/intent-promotion-ports.js');

function checkPage(files, pageViews, navigationViews, page, absWorkingDir, typescript) {
  const key = pageKey(page);
  const file = pageFile(page);

  // Containment check BEFORE any read. `codeFile` is author-editable and, on an edit round-trip, download-derived - so a `../` prefix or
  // an absolute path would make this read (and then record) a file outside the app folder. The spec is only ever allowed to reference
  // pages inside its own working folder.
  const abs = files.resolveIn(absWorkingDir, file);
  const rel = files.relative(absWorkingDir, abs);
  if (files.isAbsolute(file) || rel.startsWith('..') || files.isAbsolute(rel)) {
    return { key, file, problems: [`codeFile escapes the working directory (resolved to ${abs})`] };
  }
  if (!files.exists(abs)) return { key, file, problems: ['file was never written'] };

  const code = files.readText(abs);
  // `typescript`: a caller's provider (typescript-provider.js) - the parser is handed the resolved namespace, never the provider as given.
  const { ts = null } = typescriptProviderOptions(typescript).parse;
  const { problems, code: refusalCode } = pageStructure(code, { pageViews, ts });
  // A valid page nested too deeply for the parser is refused with the compile's own code and the page's name, and nothing else is said of
  // it: what the navigation checks below would find is read from the lexer's wrong view of it.
  if (refusalCode) return { key, file, code: refusalCode, problems: problems.map((p) => `page "${page.name || key}" (${file}): ${p}`) };

  // Cross-page nav must be exactly what the spec declares, checked BEFORE promotion. The build HALTs on a malformed PAGEREF or a nav
  // parity mismatch, so catching it here keeps the failure in Phase 1.5 where the page can simply be regenerated.
  const views = { pageViews: navigationViews };
  const malformed = navMalformedRefs(code, views);
  if (malformed.length) problems.push(`malformed nav pageref(s): ${malformed.join(', ')} (must be a double-quoted "PAGEREF_<key>" literal; ${PAGEREF_RULE})`);

  const declared = (page.navigatesTo || []).map((n) => (typeof n === 'string' ? n : n && n.targetKey)).filter(Boolean);
  const { declaredNotReferenced, referencedNotDeclared } = navTargetParity(declared, navReferencedKeys(code, views));
  // A PAGEREF_ token that is not the pageId of a recognised call is never rewritten, so the page would ship it as literal text. The build
  // refuses it too; here it can be fixed by regenerating the page, and the report says where it is.
  const stray = strayPageRefs(code, views);
  // A call the lexer cannot see is "absent" here, which sends the author looking for a call that is plainly there. A hidden call's token
  // lies after the guess, and the report of the token below names it; only when no token does is the guess named on this line.
  const hidden = declaredNotReferenced.length && !stray.some((r) => r.frontier) ? frontierNote(code, views) : '';
  if (declaredNotReferenced.length) problems.push(`navigatesTo declares ${declaredNotReferenced.join(', ')} but the code never navigates there${hidden ? ` \u2014 ${hidden}` : ''}`);
  if (referencedNotDeclared.length) problems.push(`code navigates to ${referencedNotDeclared.join(', ')} which is not in navigatesTo`);

  if (stray.length) problems.push(`PAGEREF_ token(s) no navigation rewrite will resolve: ${describePageRefLocations(stray)} (${pageRefAdvice(stray)})`);

  return { key, file, problems };
}

function validatePage(page, absWorkingDir, { typescript } = {}, ports) {
  const { files, pageViews, navigationViews } = takePorts('validatePage', ports, INTENT_PROMOTION_PORTS.validate);
  return checkPage(files, pageViews, navigationViews, page, absWorkingDir, typescript);
}

// `input`: the spec as read (`raw`, mutated here and written back, so unrelated fields and legacy shapes survive the round-trip), its text
// (`originalText`, for the compare-before-write), its migrated copy (`spec`, to reason about the current shape), the working folder, the
// spec's path and the staging path beside it. The outcome says what the entry prints and how it exits:
//   nothing / promoted - `result` for the result line; failed - the report on both streams, exit 3; changed / write-failed - `stderr`, exit 3.
function promoteIntentPages(input, ports) {
  const { files, pageViews, navigationViews } = takePorts('promoteIntentPages', ports, INTENT_PROMOTION_PORTS.promote);
  const { raw, originalText, spec, workingDir, specPath, tmpPath } = input;

  const pages = spec.pages || [];
  const intentIdx = pages.map((p, i) => [p, i]).filter(([p]) => p && (!p.source || p.source.kind === 'intent'));
  if (!intentIdx.length) return { outcome: 'nothing', result: { ok: true, promoted: [], message: 'no intent pages to promote' } };

  const results = intentIdx.map(([p, i]) => ({ index: i, ...checkPage(files, pageViews, navigationViews, p, workingDir, undefined) }));

  // Two pages resolving to the same file means one worker overwrote the other's output, so both rows would be promoted to identical code.
  // Compare case-insensitively: NTFS and macOS are case-insensitive, so `Overview.tsx` and `overview.tsx` are the SAME file there.
  const byFile = new Map();
  for (const r of results) {
    const k = files.resolveIn(workingDir, r.file).toLowerCase();
    if (byFile.has(k)) {
      r.problems.push(`resolves to the same file as page "${byFile.get(k)}" \u2014 one page overwrote the other`);
    } else byFile.set(k, r.key);
  }

  const failed = results.filter((r) => r.problems.length);
  if (failed.length) {
    // Fail-closed: the spec on disk is untouched, so the caller can regenerate just the bad pages and re-run this command.
    return {
      outcome: 'failed',
      stdout: JSON.stringify({ ok: false, promoted: [], failed }, null, 2) + '\n',
      stderr: `promotion aborted \u2014 ${failed.length} of ${results.length} page(s) failed validation; app-spec.json was NOT modified\n`
        + failed.map((f) => `  - ${f.file}: ${f.problems.join('; ')}`).join('\n') + '\n',
    };
  }

  // All pages passed -> single write. Pages are matched by POSITION, not by key: `key` is optional in an authored spec (migrateAppSpec
  // derives it by slugifying `name`), so a key lookup against the raw pages would throw on the very specs that need promoting most.
  // migrateAppSpec never reorders or filters `pages[]`, so index i is the same page in both.
  for (const r of results) {
    const target = (raw.pages || [])[r.index];
    if (!target) continue;
    target.source = { kind: 'tsx', codeFile: r.file };
  }
  // Written through a staging file + rename so a crash mid-write cannot truncate the user's spec (a rename replaces an existing
  // destination on POSIX and Windows alike). Compare-and-swap: validating N pages involves N file reads, so a user editing app-spec.json
  // meanwhile would have their change silently overwritten by this stale copy. STAGE FIRST, then re-read and compare in the last instant
  // before the rename - comparing before the staging write leaves the whole serialize+write window unguarded, the larger of the two. A
  // narrow-window check, not a lock: a write landing between the compare and the rename is still possible. That residual is acceptable
  // because promotion is operator-driven and rerunnable, and the check closes the window that is actually long (page validation).
  try {
    files.writeText(tmpPath, JSON.stringify(raw, null, 2) + '\n');
    if (files.readText(specPath) !== originalText) {
      files.remove(tmpPath);
      return { outcome: 'changed', stderr: 'app spec changed while pages were being validated; nothing was written \u2014 re-run promotion\n' };
    }
    files.rename(tmpPath, specPath);
  } catch (e) {
    try { files.remove(tmpPath); } catch { /* nothing to clean up */ }
    return { outcome: 'write-failed', stderr: `failed to write ${specPath}: ${e.message}\n` };
  }

  return { outcome: 'promoted', result: { ok: true, promoted: results.map((r) => ({ key: r.key, codeFile: r.file })), specPath } };
}

module.exports = { validatePage, promoteIntentPages };
