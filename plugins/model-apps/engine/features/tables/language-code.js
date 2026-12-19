'use strict';
// The language a build writes its labels in: resolveLanguageCode, and the provisioned-language check it makes of an explicit choice.
// Moved unchanged out of entity-provision.js, which re-exports it, so that verify, which holds a deployment to the language its
// labels were written in, resolves that language without loading the provisioning engine.

const { normalizeLanguageCode } = require('../../contract/app-spec.js');
const { RETRY, refusal } = require('../../transport/retry-policy.js');
const { BuildHalt } = require('../../transport/halt.js');
const { lazyFunctions } = require('../../support/lazy-functions.js'); const { familiesOf } = lazyFunctions(() => require('../../support/sdk-families.js')); // the SDK's members where the SDK places them

// The refusal of resolveLanguageCode when no language is given and the organization's cannot be read.
const LANGUAGE_UNRESOLVED = 'LANGUAGE_UNRESOLVED';

// Halt on an EXPLICIT language choice the organization cannot serve, naming what it does have.
//
// Live-verified: Dataverse handles an unprovisioned label LCID INCONSISTENTLY, which is why doing
// nothing is not an option and why a warning is not enough. Against a 1033-only org, writing labels
// at LanguageCode 1036:
//   * EntityDefinitions create      -> HTTP 204, label silently stored at 1033
//   * GlobalOptionSetDefinitions    -> HTTP 204, label silently stored at 1033
//   * DateTime / Memo column create -> HTTP 400 "The language code 1036 is not a valid language
//                                      for this organization"
// So the build does not fail cleanly and it does not succeed either: the table is created with
// silently wrong labels, then it dies on the first DateTime or Memo column. That leaves a
// half-provisioned data model, and the error surfaces phases away from the flag that caused it -
// it reads like an environment fault.
//
// Warning instead of halting would not help: by the time a warning is read the table already exists
// and has to be torn down. Halting costs the user one flag before any LABEL is written. Note this is
// deliberately not "before any write at all" - `provisionSolution` runs first in `runSdkBuild` and
// may create the publisher and solution - but those carry no language, so nothing lands mislabelled.
//
// Only an explicit override is checked; the org's own base language is provisioned by definition, so
// probing it would cost a round trip to learn nothing.
//
// `provisionedLanguages` is injected rather than called directly so this module stays free of transport.
// Best-effort: an unavailable probe must NOT block a build, because it is a diagnostic - if it cannot
// answer, the build proceeds exactly as it did before.
async function checkProvisioned(lcid, source, provisionedLanguages) {
  if (typeof provisionedLanguages !== 'function') return lcid;
  let list;
  try {
    list = await provisionedLanguages();
  } catch {
    return lcid; // the probe is a nicety; never let it fail a build
  }
  if (!Array.isArray(list) || !list.length) return lcid;
  if (list.includes(lcid)) return lcid;
  throw new BuildHalt(
    `${source} ${lcid} is not provisioned in this organization, so the data model cannot be built in `
    + 'that language. Dataverse fails inconsistently here: table and choice labels are accepted and '
    + "silently stored under the organization's base language, while DateTime and Memo columns are "
    + `rejected outright \u2014 so the build would create the table, label it wrong, then stop partway `
    + `through the columns. Provisioned languages: ${list.join(', ')}. Pick one of those, provision `
    + `${lcid} in the organization first, or omit the override to use the base language.`,
    { phase: 'data-model', code: 'language-not-provisioned', recoverable: false, retry: RETRY.NEVER }
  );
}

// Dataverse label payloads must use an LCID the org actually has provisioned. Resolve an explicit
// CLI override first, then an App Spec override, then the org's base `organization.languagecode`,
// else refuse before anything is written (below).
//
// `undetermined(reason)` replaces that refusal for a caller that has to KNOW the language instead of
// choosing one - `--verify`, which holds an existing deployment to the language its labels were
// written in. For it a 1033 picked because the organization could not be read is an assumption about
// what was built, not evidence of it: it would pass a stale caption as readily as it fails a correct
// one. The hook is told why, and whatever it answers is what comes back; only a failure to determine
// reaches it, never a language the caller was given or the organization reported.
//
// `environment` names the environment in the refusal; `refusedFirst()` is asked, before it refuses, for a stop the caller would meet
// later (below).
async function resolveLanguageCode({ provision, spec, languageCode, warn, provisionedLanguages, undetermined, environment, refusedFirst }) {
  // A supplied-but-invalid value is DISCARDED, not honoured - but it must not be discarded in
  // silence. "You gave me nothing" and "you gave me something I could not use" are different facts,
  // and only the second means the caller believes they pinned a language and is wrong. The CLI flags
  // hard-error before reaching here; this covers the programmatic seam and any caller that skips the
  // validation gate. Nobody's build breaks by being told their explicit input was rejected.
  const rejected = (label, value) => {
    if (typeof warn === 'function') {
      warn(`ignoring ${label} '${value}' \u2014 not a valid LCID (expected a positive integer up to 65535); `
        + 'falling back to the next source.');
    }
  };

  const explicit = normalizeLanguageCode(languageCode);
  if (explicit) return await checkProvisioned(explicit, '--language-code', provisionedLanguages);
  if (languageCode !== undefined && languageCode !== null) rejected('--language-code', languageCode);

  const specLanguage = normalizeLanguageCode(spec?.languageCode);
  if (specLanguage) return await checkProvisioned(specLanguage, 'languageCode', provisionedLanguages);
  if (spec && spec.languageCode !== undefined && spec.languageCode !== null) rejected('languageCode', spec.languageCode);

  // When neither the caller nor the organization names a language, this FAILS CLOSED: it refuses (LANGUAGE_UNRESOLVED) before
  // anything is written. It used to warn and answer 1033, but 1033 is precisely the value that breaks a non-English organization
  // (#447): every label of the build was stamped in a language the maker did not choose, or failed deep in the data-model phase
  // with an opaque "The language code 1033 is not a valid language for this organization". The bundled SDK refuses a label with
  // no language for the same reason. A caller that can carry on without a language (verify reports such labels unverified) says
  // so with `undetermined`, and is answered by it.
  //
  // A read that FAILED (`unread`, the cause) is told apart from a row with no language: the environment was not reached (DNS, a refused or
  // timed-out connection, TLS) or answered with something other than its organization row (HTTP 401, 5xx). Its remedy is --env, the
  // sign-in or the network; a --language-code would only carry the build on to its next request to the same environment. A 403 (forbidden)
  // is told apart again: the sign-in reached the environment but may not read the organization table, and a --language-code gets past that
  // one read, so its stop names both remedies.
  //
  // `refusedFirst()`: the build's halt for a workspace folder of another environment comes when its SDK opens the folder, and the SDK is
  // made with the language, so after this read. Asked here, on the refusal's path only, so that halt is still the stop a build reports
  // (host/workspace-binding.js probeWorkspaceBindingError); an error it answers is thrown in place of the refusal.
  const fallback = (reason, unread, forbidden) => {
    if (typeof undetermined === 'function') return undetermined(reason);
    if (forbidden) {
      return refuse(`could not read the organization's base language from ${environment || 'the environment'}: read of organization refused (HTTP 403), `
        + 'so nothing was written. Grant the sign-in read on organization, or pass --language-code (or --languageCode) <lcid>.');
    }
    return refuse(unread === undefined
      ? `could not determine the organization's base language (${reason}); nothing was written. `
        + 'Pass --language-code (or --languageCode) <lcid>, or set "languageCode" in the App Spec.'
      : `could not read the organization's base language from ${environment || 'the environment'} (${unread}); the environment could not be reached `
        + 'or did not answer with its organization row, so nothing was written. Check --env, the sign-in and the network, then run again.');
  };
  const refuse = async (message) => {
    const first = typeof refusedFirst === 'function' ? await refusedFirst() : null;
    throw first || refusal(message, { code: LANGUAGE_UNRESOLVED });
  };

  if (!provision || typeof familiesOf(provision).records.queryRecords !== 'function') {
    return fallback('no Dataverse reader was supplied');
  }

  // Only the read is guarded: the refusal of an answer with no language must reach the caller as it is, not as a failed read.
  let rows;
  try {
    rows = await familiesOf(provision).records.queryRecords('organization', { select: ['languagecode'], top: 1 });
  } catch (err) {
    const unread = (err && err.message) || String(err);
    // The build's own read reports a status as its words (`HTTP 403`, engine/features/tables/org-language.js); the SDK's read throws an error
    // carrying `statusCode`.
    return fallback(`the organization read failed: ${unread}`, unread, (err && (err.statusCode === 403 || err.status === 403)) || /^HTTP 403\b/.test(unread));
  }
  const orgLanguage = normalizeLanguageCode(rows && rows[0] && rows[0].languagecode);
  if (orgLanguage) return orgLanguage;
  return fallback('organization.languagecode was missing or not a valid LCID');
}

module.exports = { resolveLanguageCode, checkProvisioned, LANGUAGE_UNRESOLVED };
