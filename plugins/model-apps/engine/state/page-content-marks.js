'use strict';
// What a page holds, as one hash per field: { source, name, dataSources, model, connectorBindings, actionBindings, runtime }, each the SHA-256 of the field's value or
// null for a field the page does not have. An upload that creates a page and does not finish it keeps the marks of what it SENT (the base marker's `sent`,
// state/genpage-base.js, and the record of the create, scripts/host/page-create-record.js), so the run that finishes the page can tell, field by field, whether
// someone changed it since - without keeping the page's own text, names or bindings on the disk.
// `runtime` is the compiled output, the bytes the page runs: it can be changed while every other field stays. It is null, and then not compared, in the marks of a
// page whose compiled output was not known when they were made.
// A field with nothing in it - absent, an empty text, an empty list - is one that is not there: a page made with no tables reads back with an empty list, or none.
const { canonicalJson } = require('../contract/canonical.js');
const { sha256Hex } = require('../support/sha256.js');
const { decodeBase64 } = require('../support/base64.js');

// Each field, and what a message calls it.
const FIELDS = Object.freeze({ source: 'source', name: 'name', dataSources: 'data sources', model: 'model', connectorBindings: 'connector bindings', actionBindings: 'Custom API bindings', runtime: 'compiled output' });
const SHA256 = /^[0-9a-f]{64}$/;
const nothingIn = (value) => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

// `fields` is a page as a create is given it (features/pages/content.js createdFieldsOf) or as the SDK reads it; `hash` a host's own SHA-256 of a text.
// The compiled output is `fields.runtimeSha256` where the reader has its hash (the published layer's), else what the SDK read with the page (`bag.output`: { status: 'available', data: '<base64>' }).
function contentMarks(fields, hash = sha256Hex) {
  const marks = Object.fromEntries(Object.keys(FIELDS).map((key) => [key, nothingIn(fields[key]) ? null : hash(key === 'source' ? fields[key] : canonicalJson(fields[key]))]));
  const output = fields.bag && fields.bag.output;
  marks.runtime = fields.runtimeSha256 || (output && output.status === 'available' ? hash(decodeBase64(output.data)) : null);
  return marks;
}

// The fields, of `among`, in which a page (`now`) differs from what was `sent`; `namesOf` gives them as a message names them.
const keysDiffering = (sent, now, among = Object.keys(FIELDS)) => among.filter((key) => sent[key] !== now[key] && !(key === 'runtime' && sent.runtime === null));
const namesOf = (keys) => keys.map((key) => FIELDS[key]);
const marksDiffering = (sent, now) => namesOf(keysDiffering(sent, now));

// Whether `value`, read from a file, is a full set of marks.
const areMarks = (value) => areSomeMarks(value) && Object.keys(value).length === Object.keys(FIELDS).length;
// Whether it is the marks of some of the fields: what an update sent, which gives only those it was given.
const areSomeMarks = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every((key) => Object.prototype.hasOwnProperty.call(FIELDS, key) && (value[key] === null || (typeof value[key] === 'string' && SHA256.test(value[key]))));

module.exports = { contentMarks, keysDiffering, namesOf, marksDiffering, areMarks, areSomeMarks };
