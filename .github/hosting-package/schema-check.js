'use strict';
// A small JSON Schema checker for the two schemas of this folder and the tests that use them: exactly the keywords they use, and a throw for
// any other, so a keyword nobody checks can not get into a schema and look checked. This repository installs nothing for its checks, so it can
// not use a library.
// Keyword meanings: https://json-schema.org/draft/2020-12/json-schema-validation

const NOTES = ['$schema', '$id', '$comment', '$defs', 'title', 'description'];
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const isType = (v, type) => (type === 'integer' ? Number.isInteger(v) : type === 'number' ? Number.isFinite(v) : typeOf(v) === type);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const KEYWORDS = {
  type: (v, type, at) => ([type].flat().some((t) => isType(v, t)) ? [] : [`${at}: is ${typeOf(v)}, not ${[type].flat().join(' or ')}`]),
  const: (v, wanted, at) => (v === wanted ? [] : [`${at}: is ${JSON.stringify(v)}, not ${JSON.stringify(wanted)}`]),
  enum: (v, list, at) => (list.includes(v) ? [] : [`${at}: ${JSON.stringify(v)} is not in the list`]),
  minimum: (v, least, at) => (typeof v !== 'number' || v >= least ? [] : [`${at}: ${v} is under ${least}`]),
  exclusiveMinimum: (v, least, at) => (typeof v !== 'number' || v > least ? [] : [`${at}: ${v} is not over ${least}`]),
  minLength: (v, least, at) => (typeof v !== 'string' || [...v].length >= least ? [] : [`${at}: is shorter than ${least}`]),
  maxLength: (v, most, at) => (typeof v !== 'string' || [...v].length <= most ? [] : [`${at}: is longer than ${most}`]),
  pattern: (v, form, at) => (typeof v !== 'string' || new RegExp(form, 'u').test(v) ? [] : [`${at}: ${JSON.stringify(v)} is not of the form ${form}`]),
  maxProperties: (v, most, at) => (!isObject(v) || Object.keys(v).length <= most ? [] : [`${at}: has more than ${most} members`]),
  propertyNames: (v, shape, at, root) => (isObject(v) ? Object.keys(v).flatMap((name) => problems(shape, name, root, `${at}: the name '${name}'`)) : []),
  maximum: (v, most, at) => (typeof v !== 'number' || v <= most ? [] : [`${at}: ${v} is over ${most}`]),
  minItems: (v, least, at) => (!Array.isArray(v) || v.length >= least ? [] : [`${at}: has ${v.length} entries, under ${least}`]),
  maxItems: (v, most, at) => (!Array.isArray(v) || v.length <= most ? [] : [`${at}: has ${v.length} entries, over ${most}`]),
  required: (v, names, at) => (isObject(v) ? names.filter((name) => !own(v, name)).map((name) => `${at}.${name}: is missing`) : []),
  properties: (v, shapes, at, root) => (isObject(v) ? Object.keys(shapes).filter((name) => own(v, name)).flatMap((name) => problems(shapes[name], v[name], root, `${at}.${name}`)) : []),
  additionalProperties: (v, allowed, at, root, schema) => {
    const others = isObject(v) ? Object.keys(v).filter((name) => !own(schema.properties || {}, name)) : [];
    return others.flatMap((name) => (allowed === false ? [`${at}.${name}: is not declared`] : problems(allowed, v[name], root, `${at}.${name}`)));
  },
  items: (v, shape, at, root) => (Array.isArray(v) ? v.flatMap((entry, i) => problems(shape, entry, root, `${at}[${i}]`)) : []),
  contains: (v, shape, at, root, schema) => {
    if (!Array.isArray(v)) return [];
    const n = v.filter((entry) => problems(shape, entry, root, at).length === 0).length;
    return n > 0 && n <= (schema.maxContains === undefined ? n : schema.maxContains) ? [] : [`${at}: has ${n} entries of the form ${JSON.stringify(shape)}`];
  },
  maxContains: () => [],
  uniqueItems: (v, wanted, at) => (!wanted || !Array.isArray(v) || new Set(v.map((entry) => JSON.stringify(entry))).size === v.length ? [] : [`${at}: has an entry twice`]),
  minProperties: (v, least, at) => (!isObject(v) || Object.keys(v).length >= least ? [] : [`${at}: has under ${least} members`]),
  dependentRequired: (v, needs, at) => (isObject(v) ? Object.entries(needs).flatMap(([name, others]) => (own(v, name) ? others.filter((other) => !own(v, other)).map((other) => `${at}.${other}: is missing beside ${name}`) : [])) : []),
  allOf: (v, shapes, at, root) => shapes.flatMap((shape) => problems(shape, v, root, at)),
  if: (v, shape, at, root, schema) => {
    const branch = problems(shape, v, root, at).length === 0 ? schema.then : schema.else;
    return branch === undefined ? [] : problems(branch, v, root, at);
  },
  then: () => [],
  else: () => [],
  // The two keywords the port shapes add (.github/hosting-package/port-shapes.js), for what is no JSON value.
  'x-method': (v, _, at) => (typeof v === 'function' ? [] : [`${at}: is no function`]),
  'x-javascript': (v, kind, at) => ((kind === 'Uint8Array' ? v instanceof Uint8Array : kind === 'object' ? v !== null && ['object', 'function'].includes(typeof v) : typeof v === kind) ? [] : [`${at}: is no ${kind}`]),
  oneOf: (v, shapes, at, root) => {
    const each = shapes.map((shape) => problems(shape, v, root, at));
    const fits = each.filter((found) => found.length === 0).length;
    // The nearest shape's problems, so that a failure names the member and not only the choice.
    return fits === 1 ? [] : [`${at}: fits ${fits} of ${shapes.length} shapes; ${[...each].sort((a, b) => a.length - b.length)[0].join('; ')}`];
  },
  $ref: (v, name, at, root) => {
    const at$ = /^#\/\$defs\/(.+)$/.exec(name);
    if (!at$ || !own(root.$defs, at$[1])) throw new Error(`schema-check: no definition ${name}`);
    return problems(root.$defs[at$[1]], v, root, at);
  },
};

/** What is wrong with `value` under `schema`, each with its place; `root` holds the definitions. */
function problems(schema, value, root = schema, at = '$') {
  if (schema === false) return [`${at}: is not taken here`];
  return Object.entries(schema).flatMap(([keyword, wanted]) => {
    if (NOTES.includes(keyword) || keyword === 'x-operations') return [];
    if (!own(KEYWORDS, keyword)) throw new Error(`schema-check: the keyword '${keyword}' is not checked here`);
    return KEYWORDS[keyword](value, wanted, at, root, schema);
  });
}

module.exports = { problems };
