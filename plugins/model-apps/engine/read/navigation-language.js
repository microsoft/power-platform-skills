'use strict';

// The language a download reads an app's navigation in, and the environment's base language it falls back on.
//
// The SDK projects a sitemap in ONE language, the one it is constructed with: a node's title is the `<Title LCID="...">` whose LCID
// is that language, and "" when the node has none. It is the language a rebuild of the spec the download writes will resolve, in
// the order the build resolves it: `--language-code` (`flag`), else the `languageCode` an author pinned in the spec already on disk
// (`authored`), else the environment's base language. There is NO fallback: a language that cannot be established is returned as
// `unresolved` - the reason - and whoever asked refuses (a guessed 1033 on a bilingual environment writes the wrong titles).

const { ORG_LANGUAGE_QUERY, orgLanguageCode, orgLanguageOnce } = require('../features/tables/org-language.js');

/**
 * The navigation language: `{ languageCode, source: 'flag' | 'spec' | 'environment' }` or `{ unresolved }`, the reason.
 * `get(query)` reads `query` under the environment's Web API root and answers `{ status, headers, body }` (a non-2xx resolves).
 * The reason a read fails is kept, because orgLanguageCode answers only null for every one of them and the operator needs to know
 * which: a refusal (HTTP 403) is not the service being down (HTTP 503).
 */
async function readNavigationLanguage(get, { flag, authored } = {}) {
  if (flag) return { languageCode: flag, source: 'flag' };
  if (authored) return { languageCode: authored, source: 'spec' };
  let why = 'the answer named no language';
  const viaClient = async () => {
    let res;
    try {
      res = await get(ORG_LANGUAGE_QUERY);
    } catch (err) {
      why = (err && err.message) || String(err);
      throw err;
    }
    if (res.status < 200 || res.status >= 300) why = `HTTP ${res.status}`;
    return { status: res.status, data: res.body };
  };
  const base = await orgLanguageCode(viaClient);
  return base ? { languageCode: base, source: 'environment' } : { unresolved: why };
}

// What the download says when no language is known, and how to go on: run it again (the read may only have failed for a moment),
// name the language, or pin it in the spec.
function navigationLanguageRefusal(why, specPath) {
  return `the environment's base language could not be read (${why}), so the language the app's navigation titles are written in is not known, and a spec written with the titles of a guessed language `
    + 'could overwrite the right ones on the next rebuild. Nothing was written. Run the download again; or name the language with --language-code <lcid> (the flag the build and verify take): '
    + `the environment's base language, for example 1033 or 3082; or pin "languageCode" in ${specPath}.`;
}

module.exports = { ORG_LANGUAGE_QUERY, orgLanguageCode, orgLanguageOnce, readNavigationLanguage, navigationLanguageRefusal };
