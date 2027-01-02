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
const { isPlainJson } = require('../contract/page-content.js');

// Each field, and what a message calls it.
const FIELDS = Object.freeze({ source: 'source', name: 'name', dataSources: 'data sources', model: 'model', connectorBindings: 'connector bindings', actionBindings: 'Custom API bindings', runtime: 'compiled output' });
const SHA256 = /^[0-9a-f]{64}$/;
// The mark of a value no page is ever taken to hold, for no SHA-256 is it: a field that held someone else's value, or a record that cannot be read.
const NO_PAGES_VALUE = '0'.repeat(64);
// The fields a command sets beside the source.
const SETTINGS = Object.freeze(['name', 'dataSources', 'model', 'connectorBindings', 'actionBindings']);
// The flags of an upload that give each of them.
const GIVEN_BY = Object.freeze({ name: ['name', 'name-file'], dataSources: ['data-sources', 'clear-data-sources'], model: ['model'], connectorBindings: ['connectors'], actionBindings: ['actions'] });
// What keeps a setting as the page has it, in a later upload: its flag left out, as the end of a sentence; '' for none of them.
const leftOut = (keys, given = {}) => {
  const flags = keys.filter((key) => GIVEN_BY[key]).map((key) => `--${GIVEN_BY[key].find((flag) => given[flag] !== undefined) || GIVEN_BY[key][0]}`);
  return flags.length ? `${flags.join(' and ')} left out` : '';
};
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
const areMarks = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === Object.keys(FIELDS).length
  && Object.keys(FIELDS).every((key) => Object.prototype.hasOwnProperty.call(value, key) && (value[key] === null || (typeof value[key] === 'string' && SHA256.test(value[key]))));

// The marks of the settings `keys` of a page's `fields` - those that have a value there, unless named. The ONE place that says when two values of a setting are the same.
const settingsMarks = (fields, keys = SETTINGS.filter((key) => fields[key] !== undefined), hash = sha256Hex) => {
  const marks = contentMarks(fields, hash);
  return Object.fromEntries(keys.map((key) => [key, marks[key]]));
};

// The same as a file holds them. A field that is not there is one nothing is known of; null is a field known to be empty; and anything else that is no hash, or
// marks that are no object at all, is a record that cannot be read: it is kept as a value no page holds, never taken for "nothing known", which would let any value pass.
function readSettings(value) {
  const readable = value && typeof value === 'object' && !Array.isArray(value);
  const known = readable ? SETTINGS.filter((key) => Object.prototype.hasOwnProperty.call(value, key)) : SETTINGS;
  return Object.fromEntries(known.map((key) => [key, readable && (value[key] === null || (typeof value[key] === 'string' && SHA256.test(value[key]))) ? value[key] : NO_PAGES_VALUE]));
}

// The settings in the `config.json` a download writes (features/pages/page-folder.js), as marks; `text` is the file's. It holds every setting but the page's name:
//   {"dataSources":["account"],"model":"","actionBindings":[{...}]}      a key it does not have is a setting the page does not have
function settingsOfConfig(text) {
  let config;
  try { config = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (error) { throw new Error(`it is not JSON (${error.message})`); }
  if (!config || typeof config !== 'object' || Array.isArray(config) || !isPlainJson(config)) throw new Error('it is not a JSON object');
  if ('dataSources' in config && !(Array.isArray(config.dataSources) && config.dataSources.every((name) => typeof name === 'string'))) throw new Error('its dataSources are not a list of names');
  if ('model' in config && typeof config.model !== 'string') throw new Error('its model is not a text');
  for (const key of ['connectorBindings', 'actionBindings']) if (key in config && !Array.isArray(config[key])) throw new Error(`its ${key} are not a list`);
  return settingsMarks(config, SETTINGS.filter((key) => key !== 'name'));
}

// The base marker `marker` with the page as it is now (`page`, `source` its hash) known as this maker's own, or null. An ordinary update that got no answer is on record there (`settingsSent`): a page that
// holds that write's source, its compiled output and every setting known of it is the page that write left, so it arrived (`arrived`). With one of them otherwise, or a compiled output that is not on
// record, someone may have changed the page after it, or alone.
function ownLostWrite(marker, page, source) {
  const { runtime } = contentMarks(page);
  const write = (marker.settingsSent || []).find((sent) => sent.source === source && sent.runtime !== undefined && sent.runtime === runtime && Object.entries(settingsMarks(page, Object.keys(sent.settings))).every(([key, mark]) => mark === sent.settings[key]));
  return write ? { ...marker, deployedSha256: source, settings: write.settings, arrived: true } : null;
}

// The compiled outputs the base marker `marker` has on record as this maker's uploads' own: what the last answered one left (`runtime`; of an unfinished page or an owed publish of an earlier
// release, what it sent), and those of writes without an answer. None when that first one is not on record: nothing can then be said of the page's.
function outputsOf({ runtime, sent, later = [], settingsSent = [] }) {
  const last = runtime || (sent && sent.runtime);
  return last ? [last, ...[...later, ...settingsSent].map((write) => write.runtime).filter(Boolean)] : [];
}

// What an upload's marker keeps of the compiled output of the page as it left it (`marks`), by whether that run compiled it (`made`, undefined when that is not known): its hash where it is this maker's,
// and the one on record (`ours`, outputsOf) where the page was merely found with another (`theirs`), so that one is never taken for theirs later.
function outputLeft({ made }, marks, ours) {
  if (!marks) return {};
  if (made || ours.includes(marks.runtime)) return { runtime: marks.runtime };
  return made === false && ours.length ? { runtime: ours[0], theirs: true } : {};
}

// A list of marks and one more, which is not added twice.
const withOne = (list = [], marks) => (list.some((one) => JSON.stringify(one) === JSON.stringify(marks)) ? list : [...list, marks]);

module.exports = { ownLostWrite, outputsOf, outputLeft, withOne, contentMarks, keysDiffering, namesOf, marksDiffering, areMarks, NO_PAGES_VALUE, SETTINGS, GIVEN_BY, leftOut, settingsMarks, readSettings, settingsOfConfig };
