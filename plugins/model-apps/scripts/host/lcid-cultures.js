'use strict';
// The culture table (engine/support/lcid-cultures.js) as Node callers use it: the same exports, with this host's English names
// handed in where a caller hands none. The engine reads no Intl of its own (a hosting worker's V8 has none), so the one ambient
// read the table used to make lives here: a caller that passes no `names` gets Node's Intl.DisplayNames, exactly as before, and a
// caller that passes null still gets no names.
const engine = require('../../engine/support/lcid-cultures.js');

// Where Intl has no DisplayNames (a Node without ICU) there is no name — the name is a courtesy and the
// code and direction never depend on it. `languageDisplay: 'standard'` gives "English (United States)", the form
// PAC's Language column had, where the default 'dialect' gives "American English".
// See: https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Intl/DisplayNames/DisplayNames
// Made on each use and kept nowhere, as the table always did: making one costs microseconds, against a plan's handful of languages.
function englishNames() {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none', languageDisplay: 'standard' });
  } catch {
    return null;
  }
}

// `undefined` is "no names handed" (Node's own, as before); anything else, null included, is the caller's and goes through as it is.
const namesOr = (names) => (names === undefined ? englishNames() : names);

module.exports = {
  cultureForLcid: engine.cultureForLcid,
  languageName: (code, names = englishNames()) => engine.languageName(code, names),
  describeLanguage: (lcid, names) => engine.describeLanguage(lcid, namesOr(names)),
  languageLine: engine.languageLine,
  describeEnvironmentLanguages: (reads, names) => engine.describeEnvironmentLanguages(reads, namesOr(names)),
  CODES: engine.CODES,
  RTL_LCIDS: engine.RTL_LCIDS,
};
