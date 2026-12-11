'use strict';
// FROZEN ORACLE — do not edit. The $batch body reader of engine/context/workflow-effect-gate.js (REQUEST_LINE and
// parseBatchText), byte for byte as it was before its delimiter test stopped trimming a line with /\s+$/, which is quadratic
// in a run of white space inside the line. scripts/tests/workflow-effect-batch-reading.test.js pins its SHA-256 and reads the
// live reader against it: the same answer for every body, in less work. Kept as a file (not read from Git at test time)
// because CI clones are shallow. Remove it with that test once the old reading is no longer worth comparing with.

const REQUEST_LINE = /^(GET|HEAD|POST|PATCH|PUT|DELETE)\s+(\S+)\s+HTTP\/1\.[01]$/i;

function parseBatchText(rawBody, headerBoundary = null) {
  const text = String(rawBody == null ? '' : rawBody);
  const lines = text.split(/\r?\n/);
  const parts = [];
  const fail = (error) => ({ parts: [], error });
  const blank = (l) => l.trim() === '';

  // Read the multipart body in lines[from, to) whose boundary is `boundary`; answers an error string or null.
  function readMultipart(from, to, boundary, outer) {
    let i = from;
    while (i < to && blank(lines[i])) i += 1;
    if (i >= to) return 'the batch has no part';
    const open = /^--(\S+?)\s*$/.exec(lines[i]);
    if (!open || open[1].endsWith('--')) return 'the batch does not open with a boundary line';
    if (boundary !== null && open[1] !== boundary) return 'the batch opens with another boundary than its content type names';
    const b = open[1];
    const delim = `--${b}`;
    const close = `--${b}--`;
    let start = i + 1;
    let closedAt = -1;
    const segments = [];
    for (let j = start; j < to; j += 1) {
      const l = lines[j].replace(/\s+$/, '');
      if (l === delim) { segments.push([start, j]); start = j + 1; } else if (l === close) { segments.push([start, j]); closedAt = j; break; }
    }
    if (closedAt < 0) return 'the batch has no close delimiter';
    for (let j = closedAt + 1; j < to; j += 1) if (!blank(lines[j])) return outer ? 'text follows the close delimiter' : 'a change set holds more than its parts';
    for (const [s, e] of segments) {
      const headers = {};
      let k = s;
      for (; k < e && !blank(lines[k]); k += 1) {
        const c = lines[k].indexOf(':');
        if (c <= 0) return 'a part header is not a header';
        headers[lines[k].slice(0, c).trim().toLowerCase()] = lines[k].slice(c + 1).trim();
      }
      const type = (headers['content-type'] || '').toLowerCase();
      if (/^multipart\/mixed\b/.test(type)) {
        const nested = /boundary="?([^";]+)"?/i.exec(headers['content-type']);
        if (!nested) return 'a change set names no boundary';
        const err = readMultipart(k + 1, e, nested[1].trim(), false);
        if (err) return err;
        continue;
      }
      if (!/^application\/http\b/.test(type)) return `a part is ${type || 'untyped'}, not a request or a change set`;
      let r = k + 1;
      while (r < e && blank(lines[r])) r += 1;
      if (r >= e) return 'a part holds no request';
      const m = REQUEST_LINE.exec(lines[r].trim());
      if (!m) return 'a part\'s request line is not one the gate reads';
      const reqHeaders = {};
      let h = r + 1;
      for (; h < e && !blank(lines[h]); h += 1) {
        const c = lines[h].indexOf(':');
        if (c <= 0) return 'a request header is not a header';
        reqHeaders[lines[h].slice(0, c).trim()] = lines[h].slice(c + 1).trim();
      }
      parts.push({ method: m[1].toUpperCase(), url: m[2], headers: reqHeaders, body: lines.slice(h + 1, e).join('\n').trim() || null });
    }
    return null;
  }

  const error = readMultipart(0, lines.length, headerBoundary, true);
  if (error) return fail(error);
  if (parts.length === 0) return fail('the batch has no request');
  return { parts, error: null };
}

module.exports = { parseBatchText };
