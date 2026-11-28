'use strict';

// The language a download reads an app's navigation in, and the environment's base language it falls back on.
//
// The SDK projects a sitemap in ONE language, the one it is constructed with: a node's title is the `<Title LCID="…">` whose LCID
// is that language, and "" when the node has none. It is the language a rebuild of the spec the download writes will resolve, in
// the order the build resolves it: `--language-code` (`flag`), else the `languageCode` an author pinned in the spec already on disk
// (`authored`), else the environment's base language. There is NO fallback: a language that cannot be established is returned as
// `unresolved` — the reason — and whoever asked refuses (a guessed 1033 on a bilingual environment writes the wrong titles).

// The row that names it: `GET organizations?$select=languagecode&$top=1` ->
//   { "@odata.context": "...", "value": [ { "organizationid": "...", "languagecode": 1033 } ] }
// NOTE the plural entity SET name: the singular 'organization' 404s on the Web API.
const ORG_LANGUAGE_QUERY = 'organizations?$select=languagecode&$top=1';

/**
 * The organization's base language (LCID) from `request()`, which answers `{ status, data }` for every HTTP response; null when
 * it could not be determined. Fail-soft: a thrown request, a non-2xx (an error envelope would otherwise read as "no rows"), or an
 * answer with no valid LCID is null. `failed(why)`, when given, is told why no row could be read — the transport's error,
 * `HTTP <status>`, or a 2xx that is not the organization rows — so its caller can say the environment was not reached or did not
 * answer, rather than that it names no language. A row that was read, whatever it holds, is no failed read and is not reported.
 */
async function orgLanguageCode(request, { strict = false, failed } = {}) {
  const fail = (why) => { if (typeof failed === 'function') failed(why); return null; };
  try {
    const res = await request();
    if (!res || res.status < 200 || res.status >= 300) return fail(res ? `HTTP ${res.status}` : 'no answer');
    if (!res.data || !Array.isArray(res.data.value)) return fail(`HTTP ${res.status} without the organization rows`);
    const row = res.data.value[0] || null;
    // `strict`: only the JSON number the Web API answers for an Edm.Int32 — Number() would read `true` as 1 and "0x409" as 1033.
    const lcid = row && (strict && typeof row.languagecode !== 'number' ? NaN : Number(row.languagecode));
    return Number.isInteger(lcid) && lcid > 0 && lcid <= 65535 ? lcid : null;
  } catch (err) {
    return fail((err && err.message) || String(err));
  }
}

// orgLanguageCode through an SDK-style `get(path)`, which RESOLVES every HTTP answer as `{ status, body }`: read on the first call and kept for the
// rest, as a promise, so callers that ask at once share one request (verify reads it only for the dashboards whose two reads need it). Strict, because
// a base read wrongly excuses every other caption: a malformed answer is no base.
function orgLanguageOnce(get) {
  let read = null;
  return () => (read = read || orgLanguageCode(async () => {
    const res = await get(`/${ORG_LANGUAGE_QUERY}`);
    return { status: res && res.status, data: res && res.body };
  }, { strict: true }));
}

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
