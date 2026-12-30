'use strict';
// The one normalization of an id before it goes into a Dataverse request (a $filter comparand, a key segment). Its own module,
// not engine/contract/odata.js: the PCF plugin ships a byte-identical copy of that file, and has no use for this.

// Local joins still accept opaque keys, including old fixtures' IDs and absent fields. Never use this value as a request literal.
function idComparisonKey(id) {
  return String(id === undefined || id === null ? '' : id).replace(/[{}]/g, '');
}

/**
 * Normalize a GUID before it is interpolated into a Dataverse request. Dataverse returns bare GUIDs,
 * but a caller-supplied id can arrive `{braced}` (the form `normalizeGuid` also accepts).
 *
 * This previously documented itself as the thing that keeps the `$filter` valid - that a braced
 * comparand "400s". MEASURED against a live environment, that is not what the server does: a braced
 * GUID in a `$filter` comparand is ACCEPTED and returns the right row (200), quoted or unquoted, on
 * both a primary-key column and a lookup `_value` column. The shape that genuinely rejects braces is
 * the URL KEY SEGMENT - `workflows({0000...})` returns 400 where `workflows(0000...)` succeeds.
 *
 * Preserve case for existing requests. Unlike comparison keys, an unquoted request value must
 * be a GUID: https://docs.oasis-open.org/odata/odata/v4.01/os/part2-url-conventions/odata-v4.01-os-part2-url-conventions.html#sec_PrimitiveLiterals
 */
function odataGuid(id) {
  const value = typeof id === 'string' ? id.replace(/^\{(.*)\}$/, '$1') : '';
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    throw new InvalidODataGuid();
  }
  return value;
}

class InvalidODataGuid extends TypeError {
  constructor() { super('Expected a GUID for the Dataverse request; the invalid value was not sent.'); }
}

module.exports = { odataGuid, idComparisonKey, InvalidODataGuid };
