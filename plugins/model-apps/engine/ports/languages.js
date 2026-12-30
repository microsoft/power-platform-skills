'use strict';
// The `languages` port: the two reads of an environment's languages that a run needs BEFORE the maker SDK exists. The SDK takes its
// authoring language as a construction-time option, so the reads that find that language cannot go through the SDK
// (host/entity-provision.js resolveAuthoringLanguage):
//   orgLanguageCode(envUrl, failed?) -> Promise<LCID | null>: the organization's base language
//     (`GET organizations?$select=languagecode&$top=1`, engine/features/tables/org-language.js orgLanguageCode);
//   provisionedLanguages(envUrl) -> Promise<LCID[] | null>: every language the organization has provisioned
//     (`GET RetrieveProvisionedLanguages`, https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrieveprovisionedlanguages).
// An LCID is a whole number 1-65535, the range engine/contract/app-spec.js normalizeLanguageCode accepts.
//
// Both FAIL SOFT, and never reject: a read that could not be made, or whose answer is not understood, answers null ("unknown").
// A null base language is refused by the caller before anything is written; a null provisioned list turns off a diagnostic, and
// a build never breaks because a diagnostic could not run. `failed(why)`, when the caller gives it, is told - once, before the
// read settles - why no organization row was read (the transport's error, `HTTP <status>`): a refusal is not the service being
// down, and a caller says which. A row that was read, whatever it holds, is no failed read and is not reported.
// A provisioned list is all-or-nothing: a list with one entry the host could not read as an LCID is null, not the subset it could,
// because the caller treats a list as COMPLETE and would refuse a language the organization has.

const { PORT_PROBLEMS, problem, portObject, takeMethod, taking, takingPort } = require('./shape.js');

/**
 * @typedef {{
 *   orgLanguageCode(envUrl: string, failed?: (why: string) => void): Promise<number | null>,
 *   provisionedLanguages(envUrl: string): Promise<number[] | null>,
 * }} LanguagesPort
 */

const MAX_LCID = 0xFFFF;
const isLcid = (value) => Number.isInteger(value) && value > 0 && value <= MAX_LCID;

/**
 * Take a `languages` port: `orgLanguageCode` and `provisionedLanguages`, each read once and bound. Calls nothing.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<LanguagesPort> | null }>}
 */
function takeLanguages(port) {
  return takingPort('languages', (problems) => {
    if (!portObject(port, 'languages', problems)) return null;
    const orgLanguageCode = takeMethod(port, 'orgLanguageCode', 'languages', problems);
    const provisionedLanguages = takeMethod(port, 'provisionedLanguages', 'languages', problems);
    return Object.freeze({ orgLanguageCode, provisionedLanguages });
  });
}

/** Check a `languages` port's shape. */
const checkLanguages = (port) => takeLanguages(port).problems;

/** Take what `orgLanguageCode()` settled on: an LCID, or null. */
function takeOrgLanguageCode(value) {
  return taking('orgLanguageCode', (problems) => {
    if (value === null) return null;
    if (!isLcid(value)) {
      problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'orgLanguageCode'));
      return null;
    }
    return value;
  });
}

/** Check what `orgLanguageCode()` settled on. */
const checkOrgLanguageCode = (value) => takeOrgLanguageCode(value).problems;

/** Take what `provisionedLanguages()` settled on: a non-empty list of LCIDs, copied and frozen, or null. */
function takeProvisionedLanguages(value) {
  return taking('provisionedLanguages', (problems) => {
    if (value === null) return null;
    if (!Array.isArray(value) || value.length === 0 || !value.every(isLcid)) {
      problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'provisionedLanguages'));
      return null;
    }
    return Object.freeze(value.slice());
  });
}

/** Check what `provisionedLanguages()` settled on. */
const checkProvisionedLanguages = (value) => takeProvisionedLanguages(value).problems;

module.exports = { checkLanguages, takeLanguages, checkOrgLanguageCode, takeOrgLanguageCode, checkProvisionedLanguages, takeProvisionedLanguages };
