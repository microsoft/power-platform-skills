'use strict';
// What Dataverse writes into a row it stores beyond what the create sent, mapped back out so that a read can be
// compared with the declared content. Without this, an engine that proves a create or a publish by comparing the
// row it reads with the body it sent can never prove a view: every view would hold forever.
//
// Observed live: a savedquery created with
//   fetchxml: <fetch version="1.0" mapping="logical"><entity name="x_item">…</entity></fetch>
// reads back, in the saved and the published layer alike, as
//   fetchxml: <fetch version="1.0" mapping="logical" savedqueryid="<the row's own id>"><entity name="x_item">…</entity></fetch>
// (lower-case GUID, no braces). layoutxml and the other fields read back as sent.
//
// Only the platform's stamp of the row's OWN id is removed, and only from the root element: a stamp naming another
// id, or the attribute anywhere else, is content and stays, so it still fails the comparison.

const { normalizeGuid } = require('./canonical.js');

// kind -> the fields the platform stamps, the root element and the attribute it adds there.
const STAMPS = Object.freeze({
  savedquery: Object.freeze([Object.freeze({ field: 'fetchxml', element: 'fetch', attribute: 'savedqueryid' })]),
});

/**
 * The row as it was declared: a shallow copy with the platform's own-id stamps removed. A row of a kind with no
 * known stamps, or a value that is not a string, is returned unchanged.
 * @param {string} kind     e.g. 'savedquery'
 * @param {object|null} row  the row as read from the environment
 * @param {string} id        the row's own id
 * @returns {object|null}
 */
function withoutPlatformStamps(kind, row, id) {
  const stamps = STAMPS[kind];
  const own = normalizeGuid(id);
  if (!row || !stamps || !own) return row;
  const out = { ...row };
  for (const { field, element, attribute } of stamps) {
    if (typeof out[field] !== 'string') continue;
    // The root element's opening tag only: `<fetch` then attributes up to the first `>`.
    out[field] = out[field].replace(new RegExp(`^(\\s*<${element}\\b[^>]*?)\\s${attribute}="([^"]*)"`), (whole, head, value) =>
      (normalizeGuid(value) === own ? head : whole));
  }
  return out;
}

module.exports = { withoutPlatformStamps, STAMPS };
