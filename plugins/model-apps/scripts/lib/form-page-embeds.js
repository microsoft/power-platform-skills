'use strict';
// Generative pages embedded in a Main form: engine/features/app/form-page-embeds.js, whose header says what the step plans, writes and
// checks. This old path is kept for any caller that still names it. The exports are as they were, written out by name: Node reads a
// CommonJS module's names from its source for an ES-module importer (`import { runFormPageEmbeds }`), and stops at the first value that
// is not a plain name (scripts/tests/old-path-esm-exports.test.js).
const {
  validateFormPageEmbeds, planFormPageEmbeds, applyFormPageEmbeds, requireEmbedsApplied, runFormPageEmbeds, hasFormPageEmbeds,
  pagesPhaseMissingForEmbeds, requirePagesPhaseForEmbeds, verifyFormPageEmbed, formEmbedsOfPage, sitemapPageRefs, EMBED_KEYS, PLACEMENTS,
  PAGE_ROWSPAN,
} = require('../../engine/features/app/form-page-embeds.js');

module.exports = { validateFormPageEmbeds, planFormPageEmbeds, applyFormPageEmbeds, requireEmbedsApplied, runFormPageEmbeds, hasFormPageEmbeds, pagesPhaseMissingForEmbeds, requirePagesPhaseForEmbeds, verifyFormPageEmbed, formEmbedsOfPage, sitemapPageRefs, EMBED_KEYS, PLACEMENTS, PAGE_ROWSPAN };
