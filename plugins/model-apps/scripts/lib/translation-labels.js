'use strict';
// The Node binding of the translation export's reader (`--verify`'s captions in every language): its logic is engine/verify/translation-labels.js,
// which takes the URL parser and the archive codec as ports; this file hands it the Node ones (the `url` key's module, and zlib as the
// codec: lib/zip-read.js ZLIB_CODEC), so every caller keeps the API it had. What is read, refused and sent once, and why, is said there.
const { urlPort } = require('../host/node/ports/url.js');
const { ZLIB_CODEC } = require('./zip-read.js');
const { parseTranslationWorkbook, settleCaption, createTranslationLabels, WORKBOOK_ENTRY, LABELS_SHEET, CAPTION_COLUMN } = require('../../engine/verify/translation-labels.js');

const { readTranslationLabels, isTranslationExport } = createTranslationLabels({ url: urlPort(), codec: ZLIB_CODEC });

module.exports = { parseTranslationWorkbook, readTranslationLabels, settleCaption, isTranslationExport, WORKBOOK_ENTRY, LABELS_SHEET, CAPTION_COLUMN };
