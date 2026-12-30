'use strict';
// OData v4 string-literal escaping, in exactly one place. A single quote inside a string literal
// is escaped by doubling it (OData convention). null/undefined collapse to an empty literal so
// callers never emit `null`/`undefined` into a $filter. Shared by every script that builds an
// OData filter (provision-solution, verify-model-app, verify-spec, sdk-teardown) to prevent the
// escaping rule from drifting across copies.
function odataLit(v) {
  return String(v == null ? '' : v).replace(/'/g, "''");
}

// The one form a requested name is sent in and compared in: the padding a command line trims taken off both ends (String.prototype.trim,
// which also takes a no-break space), and the text in Unicode NFC, so a decomposed spelling (`e` + U+0301) is the composed name it
// spells (`\u00e9`). No logical, unique or web resource name holds a space at either end, so the padding is never part of a name. A caller that
// refuses control characters checks the raw text first (engine/operations/solution-add-page.js), as a tab or line break at either end
// would otherwise be trimmed away here. A value that is not a string is handed back as it is.
// See https://unicode.org/reports/tr15/#Norm_Forms
function canonicalODataString(v) {
  return typeof v === 'string' ? v.trim().normalize('NFC') : v;
}

// An OData string literal as it is written into a URL query value, quotes included: the name in its canonical form
// (canonicalODataString), the quote doubled (odataLit), then the text between the quotes percent-encoded, because the query has a syntax
// of its own that OData quoting does not reach - `&` starts another query option, `#` ends the query, `+` is read as a space and `%41`
// as an escape. The rest of a filter is the code's own text. encodeURIComponent leaves letters, digits and `-_.!~*'()` as they are, so
// a literal of letters, digits and `_` is the text it always was, and the quote that closes it cannot be forged (a quote in the value is
// doubled first, and stays a quote). A `/` is put back as it was: a query may carry it as itself (RFC 3986 section 3.4), it neither ends the
// query nor separates its options, and a web resource is named like a path (`contoso_/scripts/form.js`), so those names reach the wire
// exactly as they always did.
//   odataFilterLiteral("contoso_ref")  -> 'contoso_ref'
//   odataFilterLiteral("new_a&b")      -> 'new_a%26b'
//   odataFilterLiteral("o'brien 50%")  -> 'o''brien%2050%25'
//   odataFilterLiteral("contoso_/a#b") -> 'contoso_/a%23b'
//   odataFilterLiteral(" contoso_ref ") -> 'contoso_ref'
// Throws a URIError for text that is not well-formed (an unpaired surrogate): such text is never sent.
// See https://docs.oasis-open.org/odata/odata/v4.01/os/part2-url-conventions/odata-v4.01-os-part2-url-conventions.html#sec_URLComponents
// and https://www.rfc-editor.org/rfc/rfc3986#section-3.4
function odataFilterLiteral(v, { preserveSpelling = false } = {}) {
  // Existing raw URLs are recorded before the URL layer encodes spaces and Unicode. Preserve those bytes, and
  // the doubled quotes, while escaping characters that alter query parsing (RFC 3986, section 3.4).
  if (preserveSpelling) return `'${odataLit(v).replace(/[&#%+\u0000-\u001f\u007f]/g, encodeURIComponent)}'`;
  return `'${encodeURIComponent(odataLit(canonicalODataString(v))).replace(/%2F/g, '/')}'`;
}

// Whether the string a row answered names the one a filter asked for: both in their canonical form (canonicalODataString, the form the
// filter sent), then compared without regard to letter case, as Dataverse compares string values (`eq 'Contoso_Ref'` finds
// `contoso_ref`). Anything that is not a string names nothing, and a blank request names nothing either. A row the service matched on a
// looser rule (an accent-insensitive collation: `cafe` for `caf\u00e9`) is not the same here: such a row is refused, never used.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/filter-rows#comparison-operators
function sameODataString(answered, requested) {
  if (typeof answered !== 'string' || typeof requested !== 'string') return false;
  const asked = canonicalODataString(requested);
  return asked !== '' && canonicalODataString(answered).toLowerCase() === asked.toLowerCase();
}

module.exports = { odataLit, canonicalODataString, odataFilterLiteral, sameODataString };