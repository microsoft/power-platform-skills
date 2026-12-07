'use strict';

// The organization's base language (LCID): the one row of `organizations` that names it, read fail-soft. Pure over the request it is
// handed. The download's navigation language (engine/read/navigation-language.js) and verify's dashboard captions
// (engine/verify/verify-reader.js) both read it, so it sits below both.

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

module.exports = { ORG_LANGUAGE_QUERY, orgLanguageCode, orgLanguageOnce };
