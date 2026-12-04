'use strict';
// MODEL_APPS_LEXER_ALONE=1 reads pages with the lexer alone (host/typescript-views.js says who sets it and why). The variable is read
// ONCE, when this module first loads, and kept: an entry script that loads the page readers only when it reads a page requires this
// module at its own top, so the value is still the one the process had when the entry loaded, as it was when the entry loaded the
// readers themselves. `process` is read through typeof: the injected preparation path (prepare-genpage.js) may run where there is
// no Node process object.
const LEXER_ALONE = (typeof process !== 'undefined' && process.env && process.env.MODEL_APPS_LEXER_ALONE === '1') === true;

module.exports = { LEXER_ALONE };