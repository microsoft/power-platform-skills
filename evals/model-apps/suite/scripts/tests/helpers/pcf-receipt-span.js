'use strict';
// How the pcf route trace (helpers/pcf-trace-preload.js) digests the bytes a pcf command writes, so the same command traced on two Node
// versions is the same trace and nothing else is hidden. A push records the Node that ran it in its receipt, as the one direct `tool.node`
// member (pcf-push.js writeReceipt), staged in `.pcf-receipt-<pid>-<time>-<random>.tmp` and renamed to the project's `pcf-receipt.json`:
//   {
//     "schemaVersion": 1,
//     …
//     "tool": {
//       "pac": "pac pcf push",
//       "node": "v26.13.0"
//     },
//     …
//   }
// Only that value's span is digested as `"<node-version>"`, and only in the project's actual `pcf-receipt.json` and in the staged file
// proven renamed to it. It is first verified on the complete bytes: `tool` and `node` written literally (no escape in either key), neither
// repeated nor present a second time under an escaped spelling, and the value a string written exactly as `JSON.stringify(process.version)`.
// The document is scanned, never parsed and written again, so every other byte (key order, escapes, spaces, newlines) is digested as
// written. A staged file written in chunks is assembled per descriptor before it is verified, and each chunk keeps its own digest, so the
// chunk boundaries stay in the trace. Every other file and field, an orphaned staged file, and any text that holds the runtime's version
// or the literal `"<node-version>"` is digested as raw bytes. A receipt that fails verification is listed as unverified, which is itself a
// difference: it never licenses a broader substitution.
const crypto = require('node:crypto');

const PLACEHOLDER = '"<node-version>"';
const RECEIPT = 'pcf-receipt.json';
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const partsOf = (file) => String(file).split(/[\\/]/);
const baseName = (file) => partsOf(file).pop();
const dirOf = (file) => partsOf(file).slice(0, -1).join('/');

// The end (exclusive) of the JSON value or string that starts at `i`, with each object's direct members as raw key and value spans.
function skip(text, i) {
  while (i < text.length && ' \t\n\r'.includes(text[i])) i += 1;
  return i;
}
function stringEnd(text, i) {
  if (text[i] !== '"') throw new Error(`a string expected at ${i}`);
  for (let j = i + 1; j < text.length; j += 1) {
    if (text[j] === '\\') j += 1;
    else if (text[j] === '"') return j + 1;
  }
  throw new Error('an unterminated string');
}
const SCALAR = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
function valueAt(text, i) {
  const start = skip(text, i);
  const c = text[start];
  if (c === '"') return { start, end: stringEnd(text, start), type: 'string' };
  if (c === '{' || c === '[') {
    const members = [];
    let j = skip(text, start + 1);
    if (text[j] === (c === '{' ? '}' : ']')) return { start, end: j + 1, type: c === '{' ? 'object' : 'array', members };
    for (;;) {
      if (c === '{') {
        const keyStart = skip(text, j);
        const keyEnd = stringEnd(text, keyStart);
        j = skip(text, keyEnd);
        if (text[j] !== ':') throw new Error(`a colon expected at ${j}`);
        const value = valueAt(text, j + 1);
        members.push({ raw: text.slice(keyStart, keyEnd), key: JSON.parse(text.slice(keyStart, keyEnd)), value });
        j = skip(text, value.end);
      } else {
        j = skip(text, valueAt(text, j).end);
      }
      if (text[j] === ',') { j += 1; continue; }
      if (text[j] === (c === '{' ? '}' : ']')) return { start, end: j + 1, type: c === '{' ? 'object' : 'array', members };
      throw new Error(`a separator expected at ${j}`);
    }
  }
  SCALAR.lastIndex = start;
  const m = SCALAR.exec(text);
  if (!m) throw new Error(`a value expected at ${start}`);
  return { start, end: start + m[0].length, type: 'scalar' };
}

// The one direct member `name` of an object, written literally: none, two, or one spelled with an escape is a failure.
function onlyMember(object, name) {
  const found = object.members.filter((member) => member.key === name);
  if (found.length !== 1) throw new Error(`${found.length} "${name}" members`);
  if (found[0].raw !== JSON.stringify(name)) throw new Error(`the "${name}" key is written ${found[0].raw}`);
  return found[0].value;
}

// The verified span of the receipt's `tool.node` value in `bytes`, or the reason there is none.
function receiptSpan(bytes, version) {
  try {
    const buffer = Buffer.from(bytes);
    const text = buffer.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(buffer)) throw new Error('not UTF-8');
    JSON.parse(text);
    const root = valueAt(text, 0);
    if (skip(text, root.end) !== text.length || root.type !== 'object') throw new Error('not one JSON object');
    const tool = onlyMember(root, 'tool');
    if (tool.type !== 'object') throw new Error('"tool" is not an object');
    const node = onlyMember(tool, 'node');
    const written = text.slice(node.start, node.end);
    if (node.type !== 'string' || written !== JSON.stringify(version)) throw new Error(`"tool.node" is ${written}, not ${JSON.stringify(version)}`);
    return { text, start: Buffer.byteLength(text.slice(0, node.start)), end: Buffer.byteLength(text.slice(0, node.end)) };
  } catch (e) {
    return { reason: e.message };
  }
}

// `bytes` with the verified span as the placeholder, digested as a receipt (never equal to a raw digest of the same bytes).
const receiptDigest = (bytes, span) => `receipt:${sha(Buffer.concat([bytes.subarray(0, span.start), Buffer.from(PLACEHOLDER), bytes.subarray(span.end)]))}`;

// The trace's stream with each write's held bytes as its digest. Writes are held as:
//   ['write', file, bytes]   ['append', file, bytes]   ['write-fd', file, bytes, descriptor]   (descriptor: which open it was made through)
// and renames as ['rename', from, to]; `receipt` is the project's actual receipt as the stream writes its path.
function digestStream(stream, { version, receipt, pid = '<pid>' }) {
  const staged = new RegExp(`^\\.pcf-receipt-${pid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d+-[0-9a-f]+\\.tmp$`);
  const unverified = [];
  const digests = new Map();
  const proven = [];
  stream.forEach((event, at) => {
    if (event[0] !== 'rename' || event[2] !== receipt) return;
    const from = event[1];
    if (!staged.test(baseName(from)) || dirOf(from) !== dirOf(receipt)) { unverified.push([receipt, `renamed from ${from}, not a staged receipt`]); return; }
    // Every write made to the staged file before its rename: exactly one write by name, or the chunks of exactly one descriptor.
    const writes = stream.slice(0, at).map((e, i) => [e, i]).filter(([e]) => ['write', 'append', 'write-fd'].includes(e[0]) && e[1] === from);
    const documents = new Set(writes.map(([e, i]) => (e[0] === 'write-fd' ? `fd:${e[3]}` : `${e[0]}:${i}`)));
    if (documents.size !== 1 || writes[0][0][0] === 'append') { unverified.push([from, `${documents.size} documents written before its rename`]); return; }
    const bytes = Buffer.concat(writes.map(([e]) => e[2]));
    const span = receiptSpan(bytes, version);
    if (span.reason) { unverified.push([from, span.reason]); return; }
    let offset = 0;
    const chunks = [];
    for (const [e, i] of writes) {
      const end = offset + e[2].length;
      if ((offset > span.start && offset < span.end) || (end > span.start && end < span.end)) { unverified.push([from, 'a chunk boundary inside "tool.node"']); return; }
      const inside = span.start >= offset && span.end <= end;
      chunks.push([i, inside ? receiptDigest(e[2], { start: span.start - offset, end: span.end - offset }) : sha(e[2])]);
      offset = end;
    }
    for (const [i, digest] of chunks) digests.set(i, digest);
    proven.push(receipt);
  });
  const out = stream.map((event, i) => {
    if (!['write', 'append', 'write-fd'].includes(event[0])) return event;
    return [event[0], event[1], digests.has(i) ? digests.get(i) : sha(event[2])];
  });
  return { stream: out, unverified, proven: [...new Set(proven)] };
}

// A file left at the end of the run: the proven receipt's bytes with its verified span replaced, every other file as raw bytes.
function digestFile(file, bytes, { version, proven, unverified }) {
  const same = (a) => partsOf(a).join('/') === partsOf(file).join('/');
  if (baseName(file) !== RECEIPT || !proven.some(same)) return sha(bytes);
  const span = receiptSpan(bytes, version);
  if (span.reason) { unverified.push([file, span.reason]); return sha(bytes); }
  return receiptDigest(Buffer.from(bytes), span);
}

module.exports = { PLACEHOLDER, receiptSpan, digestStream, digestFile, sha };
