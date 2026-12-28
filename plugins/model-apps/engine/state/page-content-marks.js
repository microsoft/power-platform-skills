'use strict';
// What a page holds, as one hash per field: { source, name, dataSources, model, connectorBindings, actionBindings }, each the SHA-256 of the field's value or
// null for a field the page does not have. An upload that creates a page and does not finish it keeps the marks of what it SENT (the base marker's `sent`,
// state/genpage-base.js, and the record of the create, scripts/host/page-create-record.js), so the run that finishes the page can tell, field by field, whether
// someone changed it since - without keeping the page's own text, names or bindings on the disk.
// A field with nothing in it - absent, an empty text, an empty list - is one that is not there: a page made with no tables reads back with an empty list, or none.
const { canonicalJson } = require('../contract/canonical.js');
const { sha256Hex } = require('../support/sha256.js');

// Each field, and what a message calls it.
const FIELDS = Object.freeze({ source: 'source', name: 'name', dataSources: 'data sources', model: 'model', connectorBindings: 'connector bindings', actionBindings: 'Custom API bindings' });
const SHA256 = /^[0-9a-f]{64}$/;
const nothingIn = (value) => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

// `fields` is a page as a create is given it (features/pages/content.js createdFieldsOf) or as the SDK reads it; `hash` a host's own SHA-256 of a text.
function contentMarks(fields, hash = sha256Hex) {
  return Object.fromEntries(Object.keys(FIELDS).map((key) => [key, nothingIn(fields[key]) ? null : hash(key === 'source' ? fields[key] : canonicalJson(fields[key]))]));
}

// The fields in which two pages' marks differ, as a message names them.
const marksDiffering = (one, other) => Object.keys(FIELDS).filter((key) => one[key] !== other[key]).map((key) => FIELDS[key]);

// Whether `value`, read from a file, is a full set of marks.
const areMarks = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === Object.keys(FIELDS).length
  && Object.keys(FIELDS).every((key) => Object.prototype.hasOwnProperty.call(value, key) && (value[key] === null || (typeof value[key] === 'string' && SHA256.test(value[key]))));

module.exports = { contentMarks, marksDiffering, areMarks };
