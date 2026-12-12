'use strict';
// THE ROUTE ORACLE'S TRAIL: what reached a fake Dataverse, one line per request, in the form both recordings of the oracle hold
// (fixtures/sdk-route-trail.recorded.json, fixtures/sdk-read-trail.recorded.json). Used by sdk-routes.test.js and the read trail's
// recorder (record-sdk-read-trail.js, through helpers/sdk-read-slice.js).

// The headers that change what Dataverse does with a request. Transport bookkeeping (authorization, user agent, request ids, accept,
// content-length) is the host's and identical by construction.
const MEANINGFUL_HEADERS = ['mscrm.solutionuniquename', 'if-match', 'if-none-match', 'consistency', 'prefer', 'mscrm.suppressduplicatedetection', 'mscrm.mergelabels', 'content-type'];

// GUIDs numbered in order of first appearance across everything one masker sees (so the same id in two places reads the same, and an
// id sent in a different place is a difference), timestamps masked.
function makeMask() {
  const ids = new Map();
  return (text) => String(text)
    .replace(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g, (g) => {
      const k = g.toLowerCase();
      if (!ids.has(k)) ids.set(k, `#${ids.size + 1}`);
      return ids.get(k);
    })
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z?/g, '<time>');
}

// The trail, one line per request: `METHOD path {headers} body`. GUIDs are numbered in order of first appearance across the WHOLE
// trail, timestamps masked (makeMask; a caller that masks more than the trail hands its own masker in).
// A `$batch` is one line for the envelope and one `    > ` line for each operation in it, e.g.
//   POST /$batch {"content-type":"multipart/mixed;boundary=batch_#3"} -> 200
//       > POST /EntityDefinitions(LogicalName='mapoc_item')/Attributes {"content-type":"application/json;type=entry",...} {...}
function trailOf(requests, mask = makeMask()) {
  const headersOf = (headers) => {
    const kept = Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]).filter(([k]) => MEANINGFUL_HEADERS.includes(k)).sort(([a], [b]) => a.localeCompare(b));
    return kept.length ? ` ${mask(JSON.stringify(Object.fromEntries(kept)))}` : '';
  };
  const bodyOf = (body) => (body === undefined ? '' : ` ${mask(Buffer.isBuffer(body) ? `<${body.length} bytes>` : JSON.stringify(body))}`);
  return requests.map((r) => {
    const head = `${r.method} ${mask(r.path)}${headersOf(r.headers)}${r.operations ? '' : bodyOf(r.body)} -> ${r.status}`;
    return [head, ...(r.operations || []).map((op) => `    > ${op.method} ${mask(op.path)}${headersOf(op.headers)}${bodyOf(op.body)}`)].join('\n');
  });
}

module.exports = { MEANINGFUL_HEADERS, makeMask, trailOf };
