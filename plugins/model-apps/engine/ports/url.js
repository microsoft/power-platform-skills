'use strict';
// The `url` port: the host's URL parser, as a service. The engine may not use the URL global; a host hands it a parser, its own or
// the engine's (support/url-parse.js, for a host with none). `parse(text, base?)` is SYNCHRONOUS and answers the facts
// engine/support/url-facts.js defines, or null where the URL Standard says parsing fails. Conformance is
// engine/support/url-facts.corpus.json; this module checks the port's shape and holds one answer to the facts contract.

const { PORT_PROBLEMS, problem, portObject, takeMethod, attempt, taking, takingPort } = require('./shape.js');
const { checkUrlFacts } = require('../support/url-facts.js');

/**
 * @typedef {{ parse(text: string, base?: string): object | null }} UrlPort answers the facts engine/support/url-facts.js defines
 */

/**
 * Take a `url` port: `parse` read once and bound. Calls nothing.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<UrlPort> | null }>}
 */
function takeUrl(port) {
  return takingPort('url', (problems) => {
    if (!portObject(port, 'url', problems)) return null;
    return Object.freeze({ parse: takeMethod(port, 'parse', 'url', problems) });
  });
}

/** Check a `url` port's shape. */
const checkUrl = (port) => takeUrl(port).problems;

/**
 * Take what `parse()` answered: null (answered as value null with no problem), or eleven consistent URL facts, as the frozen copy
 * the facts checker makes. A promise is a problem: the parse is synchronous.
 * @param {unknown} value
 */
function takeUrlAnswer(value) {
  return taking('parse', (problems) => {
    if (value === null) return null;
    const facts = attempt(() => checkUrlFacts(value));
    if (!facts.ok) {
      problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'parse'));
      return null;
    }
    return facts.value;
  });
}

/** Check what `parse()` answered. */
const checkUrlAnswer = (value) => takeUrlAnswer(value).problems;

/**
 * The parser as the App Spec contract takes it (engine/contract/app-spec.js `facts.parseUrl`): text in, the checked facts out, and
 * a THROW where the text is no URL - the shape of `new URL(text)`, which the contract was written against and catches to refuse.
 * A taken port's answer goes through takeUrlAnswer, so the facts the contract reads are the frozen copy that was checked; an
 * answer that is not consistent facts throws the same as no URL, so a host whose parser misbehaves has every URL refused (fail
 * closed) rather than one accepted on facts that do not agree.
 * @param {Readonly<UrlPort>} port a port takeUrl answered
 * @returns {(text: string) => object}
 */
// This is the validator's adapter only: absolute text in, facts out, nothing resolved against a base. It is deliberately distinct
// from the full checked URL service (checkUrl/takeUrl, which takes a base too): relative resolution is for the units that need it.
function contractParse(port) {
  return (text) => {
    const { problems, value } = takeUrlAnswer(port.parse(text));
    if (problems.length || value === null) throw new TypeError('not a URL');
    return value;
  };
}

module.exports = { checkUrl, takeUrl, checkUrlAnswer, takeUrlAnswer, contractParse };
