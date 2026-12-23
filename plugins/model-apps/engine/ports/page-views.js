'use strict';
// The `pageViews` port: the page readers a module that reads a page's navigation or structure asks where the lexer guessed
// (engine/features/pages/typescript-views.js createPageViews makes a set). The engine holds no parser and keeps no parse: the
// TypeScript compiler that settles a guess is large and is loaded from the host's files, so it is the host's to hand in, with
// the cache of what it parsed. A host without it is refused by name, before anything is read (requirePageViews).
//
//   pageViews.guessedPageViews(src, { ts?, loadParser? }) -> { keep, frontier, views, tooDeep }
//     keep      the lexer's executable view of `src` (source-literals.js blankNonCodePreservingTemplateExpressions): a string of the
//               same length, every character that is not code blanked to a space (a line terminator stays)
//     frontier  the lexer's earliest guess, { at, kind } (`onAmbiguity`), or null where it guessed nowhere
//     views     where it guessed (and the guess is not a JSX attribute string after trivia, which no parser settles): the parser's
//               views of the page, { literal, keep, comments, regexEnds, jsxTagEnds }, in the lexer's own format, or null where the
//               parser reports a diagnostic, its parse cannot be walked, or another reader reads the page differently. Null
//               wherever the lexer did not guess - and then no parser is loaded at all
//     tooDeep   true where that parse ran out of stack space (the page nests too deeply: engine/support/page-nesting.js)
//   pageViews.parser -> boolean, a plain value (not a method, and not part of the shape a host is refused for): whether the set has a
//     parser of its own to give a call that names neither `ts` nor `loadParser` (createPageViews sets it). False says, without a page being
//     read, that a page needing the parser will be refused - which a host can check before it writes anything.
//   A call that names `ts` parses with that compiler; one that names `loadParser` calls it only where a parse is needed; one that
//   names neither uses the set's own loader. A set with no parser to give throws an error whose `code` is PAGE_PARSER_UNAVAILABLE
//   where a parse is needed (and only there), and keeps nothing for the text: that is the caller's to answer, not a page the parser
//   vouches nothing for.
//
// Implementations: the Node host's one set per process (scripts/host/typescript-views.js: the vendored compiler, read and checked
// from the plugin's files, and the lexer-alone switch), a read's own set over the parser its host hands it
// (engine/read/model-app.js), and the in-memory set over a compiler handed in (scripts/tests/helpers/memory-page-views.js). The
// contract cases are scripts/tests/helpers/page-views-contract.js, run on both by scripts/tests/page-views-port.test.js.

const { requirePorts } = require('../support/required-ports.js');

const PAGE_VIEWS_METHODS = Object.freeze(['guessedPageViews']);

/**
 * Refuse a reader's options that hand in no page readers: a TypeError coded PORT_MISSING naming `pageViews.guessedPageViews`.
 * @param {string} where - the reader that checks, for the message
 * @param {{ pageViews?: { guessedPageViews: Function } } | undefined} options
 */
function requirePageViews(where, options) {
  requirePorts(where, options, { pageViews: PAGE_VIEWS_METHODS });
}

module.exports = { PAGE_VIEWS_METHODS, requirePageViews };
