'use strict';
// Whether a row version can carry a conditional write: an OData ETag a read answered, sent back as If-Match so the write goes
// through only while the row is still at that version (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api).
// Dataverse answers a row's version as a WEAK ETag, e.g.
//   "@odata.etag": "W/\"1234567\""
// so a weak tag is concrete unless the caller needs a strong one (`{ strong: true }`). Not concrete, and so never a version a
// delete may be conditioned on:
//   - `*` (or `W/*`, `"*"`, `W/"*"`): If-Match: * matches ANY version — the write it guards is unconditional;
//   - a missing, empty or non-string value: a number (a bare versionnumber) is no ETag, and nothing proves which tag it stands for.
// Returns the tag, trimmed, or null.
function concreteVersion(value, { strong = false } = {}) {
  if (typeof value !== 'string') return null;
  const tag = value.trim();
  // The tag's opaque part, without its weak prefix and quotes: `W/"*"`, `"*"` and `W/` are wildcards or empty, as `*` is.
  const opaque = tag.replace(/^W\//i, '').trim().replace(/^"(.*)"$/s, '$1').trim();
  if (!opaque || opaque === '*') return null;
  if (strong && /^W\//i.test(tag)) return null;
  return tag;
}

module.exports = { concreteVersion };
