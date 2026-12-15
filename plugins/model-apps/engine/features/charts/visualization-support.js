'use strict';
// Whether a failed read of the grid data-visualization setting means the environment has no such preview. Moved unchanged out of
// entity-provision.js, which re-exports it: the data-model phase skips on it, and verify reads the same answer the same way.

// The grid data-visualization preview is not provisioned on every environment. When it is absent,
// Dataverse answers the `controlconfigurations` set with a raw 404 naming the segment — the SDK
// deliberately propagates that rather than reporting 'None', so "cannot inspect here" is never
// confused with "plain text on purpose" (see getColumnVisualization in the SDK's SchemaApi).
// Treat it as a SKIP, not a build failure: the table, its columns and every other artifact are
// fine, and failing the whole data-model phase over an optional rendering flourish would strand
// an otherwise-complete app. Anything else (403, 500, a bad column name) still halts.
function isVisualizationUnsupported(err) {
  if (!err) return false;
  const status = err.statusCode || err.status || (err.cause && (err.cause.statusCode || err.cause.status));
  if (status !== 404) return false;
  const msg = String((err && err.message) || '');
  // Match the SEGMENT-missing phrasing specifically, not merely the word "controlconfigurations".
  // The SDK's message embeds the full request URL, which ALWAYS contains that word — so a plain
  // substring test would also swallow a row-level 404 (e.g. `controlconfigurations(<id>)` deleted
  // concurrently), silently reporting "preview unavailable" and leaving the renderer unset on an
  // org that supports it. The server's actual response when the table is absent is:
  //   {"error":{"code":"0x80060888","message":"Resource not found for the segment
  //    'controlconfigurations'."}}
  return /not found for the segment\s+'?controlconfigurations/i.test(msg);
}

module.exports = { isVisualizationUnsupported };
