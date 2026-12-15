'use strict';
// A deliberately small checker for the JSON-schema-like `input` shape each operation declares. It covers only what the
// registry uses — an object with named properties, `required`, a primitive `type` (or 'any') and `enum` — so the shape stays
// readable as data (render-catalog.js prints it, and a tool definition could be generated from it) without a schema library.
// Unknown properties are refused: a misspelt option must not be dropped silently and the operation run without it.

/**
 * @typedef {object} PropertyShape
 * @property {'string'|'boolean'|'number'|'object'|'any'|Array<'string'|'boolean'|'number'|'object'>} type
 * @property {string} description
 * @property {string[]} [enum]
 */
/**
 * @typedef {object} InputShape
 * @property {'object'} type
 * @property {string[]} required
 * @property {Record<string, PropertyShape>} properties
 */

// An array is its own type here: where the shape declares an object (a plan's `options`), a list is the wrong shape, not an empty one.
function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Every way `input` does not fit `shape`, each twice over: as the text the command line has always printed (`problem`), and as a
 * structured finding of a fixed code and the path it is at (`finding`), which is what a safe answer carries (safe-envelope.js).
 * @param {InputShape} shape
 * @param {unknown} input
 * @returns {Array<{ problem: string, finding: { code: string, path: string[] } }>}
 */
function inputIssues(shape, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return [{ problem: 'input must be an object', finding: { code: 'not-an-object', path: [] } }];
  const issues = [];
  const issue = (problem, code, name) => issues.push({ problem, finding: { code, path: [name] } });
  for (const name of shape.required) {
    if (input[name] === undefined) issue(`'${name}' is required`, 'required', name);
  }
  for (const [name, value] of Object.entries(input)) {
    const property = Object.prototype.hasOwnProperty.call(shape.properties, name) ? shape.properties[name] : undefined;
    if (!property) {
      issue(`'${name}' is not an input of this operation (known: ${Object.keys(shape.properties).join(', ')})`, 'unknown-property', name);
      continue;
    }
    if (value === undefined || property.type === 'any') continue;
    // A list of types is any one of them (JSON Schema's `type: [...]`): a command-line switch is true, or the text after its '='.
    const types = Array.isArray(property.type) ? property.type : [property.type];
    if (!types.includes(typeOf(value))) {
      const named = types.join(' or ');
      issue(`'${name}' must be ${types.length === 1 && types[0] === 'object' ? 'an' : 'a'} ${named}, got ${typeOf(value)}`, 'wrong-type', name);
      continue;
    }
    if (property.enum && !property.enum.includes(value)) {
      issue(`'${name}' must be one of: ${property.enum.join(', ')}`, 'not-in-enum', name);
    }
  }
  return issues;
}

/**
 * @param {InputShape} shape
 * @param {unknown} input
 * @returns {string[]} problems, empty when the input fits
 */
function checkInput(shape, input) {
  return inputIssues(shape, input).map((i) => i.problem);
}

module.exports = { checkInput, inputIssues };
