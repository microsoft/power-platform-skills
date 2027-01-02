'use strict';
// The raw-leaf inventory of the unnamed `apps.js create` and its rerun (app-create-inventory.test.js): an enumeration of every leaf the real
// SDK, the real environment answers and the real record actually carried - walked from captured values (helpers/app-create-inventory-preload.js),
// never from the product's own field lists - and the pure replays the product's verdict on a mutated leaf is read from.
//
//   leavesOf(value)            every node of a captured value with its full path: object keys, concrete array indexes, and inside strings the
//                              JSON text ({json}), the URL ({url}: origin, path segments, query parameters), the site map XML ({xml}: each
//                              element by name and occurrence, each attribute) and a $batch body ({batch}: each part, its headers, and the
//                              request or response it carries) - no wildcard, no collapsing
//   opsOf(node)                the mutation classes that apply to it - substitute, retype, remove, null, wrap, duplicate, add - and `case`
//                              (a GUID's letters in upper case), which tells identity positions from text that merely looks like a GUID
//   mutate(value, path, op)    the value with that one leaf changed; everything else byte for byte as captured
//   replayFirst(capture, ...)  the first run again, in process: the REAL ledger (host/app-create-ledger.js) over a transport that answers what the
//                              captured run was answered - so a mutated call, answer or port note meets exactly the product's judgement
//   replayRecover(capture, ...) the rerun again, in process: the REAL create-resume.js over the captured reads and sends
// The verdicts compared are the observable outcome only: which calls reached the transport, which were refused, the record's lines, and what a
// rerun sent, appended and printed.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const GUID_IN = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;
const OTHER_GUID = '0badf00d-0000-4000-8000-00000000c0de';
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---- strings that hold structure ---------------------------------------------------------------------------------------------------
const jsonText = (s) => {
  if (typeof s !== 'string' || !/^\s*[{[]/.test(s)) return undefined;
  try { const v = JSON.parse(s); return v !== null && typeof v === 'object' && JSON.stringify(v) === s ? v : undefined; } catch { return undefined; }
};
const URL_SHAPE = /^(https:\/\/[^/?#]+)(\/[^?#]*)?(?:\?([^#]*))?$/;
// Only a whole URL is split; text that merely starts like one (an absolute link with a fragment, say) stays one opaque leaf.
const urlText = (s) => (typeof s === 'string' && /^https:\/\/[^/]+\//.test(s) && URL_SHAPE.test(s) ? s : undefined);

// A URL split where its parts are, kept as text (the SDK percent-encodes its filters; a part is mutated as it was written):
//   https://contoso.crm.dynamics.com/api/data/v9.2/appmodules(<id>)/appmoduleroles_association/$ref?$select=a%2Cb
//   -> origin 'https://contoso.crm.dynamics.com', path ['api','data','v9.2','appmodules(<id>)', ...], query [['$select','a%2Cb']]
function splitUrl(s) {
  const m = URL_SHAPE.exec(s);
  const segments = (m[2] || '/').slice(1).split('/');
  const query = m[3] === undefined ? null : m[3].split('&').map((p) => { const at = p.indexOf('='); return at < 0 ? [p, null] : [p.slice(0, at), p.slice(at + 1)]; });
  return { origin: m[1], segments, query };
}
const joinUrl = ({ origin, segments, query }) => `${origin}/${segments.join('/')}${query === null ? '' : `?${query.map(([k, v]) => (v === null ? k : `${k}=${v}`)).join('&')}`}`;

// The site map subset the create writes: elements and attributes only, no text, comments or CDATA (anything else is left an opaque string):
//   <SiteMap IntroducedVersion="7.0.0.0"><Area Id="area_0" ShowGroups="true"><Titles><Title LCID="1033" Title="Main" /></Titles>...</Area></SiteMap>
// Each element keeps its offsets in the text, so a mutation is a splice and every other byte stays as written.
function parseXml(s) {
  if (typeof s !== 'string' || !/^\s*<[A-Za-z]/.test(s)) return undefined;
  const TAG = /<(\/?)([A-Za-z_][\w.-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  const ATTR = /\s+([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  const root = { children: [] };
  const stack = [root];
  let at = 0;
  for (let m; (m = TAG.exec(s));) {
    if (s.slice(at, m.index).trim() !== '') return undefined;
    at = TAG.lastIndex;
    if (m[1]) {
      const open = stack.pop();
      if (!open || open.name !== m[2]) return undefined;
      open.end = TAG.lastIndex;
      continue;
    }
    const attrs = [];
    const base = m.index + 1 + m[2].length;
    for (let a; (a = ATTR.exec(m[3]));) {
      const valueStart = base + a.index + a[0].length - a[2].length + 1;
      attrs.push({ name: a[1], value: a[3] !== undefined ? a[3] : a[4], start: base + a.index, end: base + a.index + a[0].length, valueStart, valueEnd: valueStart + (a[3] !== undefined ? a[3] : a[4]).length });
    }
    const el = { name: m[2], start: m.index, openEnd: TAG.lastIndex - (m[4] ? 2 : 1), attrs, children: [] };
    const parent = stack[stack.length - 1];
    el.index = parent.children.filter((c) => c.name === el.name).length;
    parent.children.push(el);
    if (m[4]) el.end = TAG.lastIndex; else stack.push(el);
  }
  if (stack.length !== 1 || s.slice(at).trim() !== '' || root.children.length !== 1) return undefined;
  return root;
}
const xmlElement = (root, steps) => steps.reduce((node, step) => {
  const [, name, n] = /^(.+)\[(\d+)\]$/.exec(step);
  return node.children.filter((c) => c.name === name)[Number(n)];
}, root);

// A $batch body (OData JSON batch is not used: the SDK writes multipart/mixed), request or response, with a change set inside:
//   --batch_<b>\r\nContent-Type: multipart/mixed;boundary=changeset_<c>\r\n\r\n
//   --changeset_<c>\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\nContent-ID: 2\r\n\r\n
//   DELETE https://contoso.crm.dynamics.com/api/data/v9.0/sitemaps(<id>) HTTP/1.1\r\nIf-Match: W/"2001"\r\n\r\n
//   --changeset_<c>--\r\n--batch_<b>--\r\n
// and the answer's parts carry a status line instead (`HTTP/1.1 204 No Content\r\nOData-Version: 4.0\r\n\r\n\r\n`). Parsed into
// { boundary, parts: [{ headers, changeset } | { headers, http: { method, url, version } | { version, status, reason }, headers, body }] }, with
// every header in its order; a text that does not serialize back to itself byte for byte stays one opaque string.
const CRLF = '\r\n';
function parseMultipart(text) {
  const m = /^--([^\r\n]+)\r\n/.exec(text);
  if (!m) return undefined;
  const boundary = m[1];
  const close = `--${boundary}--${CRLF}`;
  if (!text.endsWith(close)) return undefined;
  const chunks = text.slice(0, -close.length).split(`--${boundary}${CRLF}`);
  if (chunks[0] !== '') return undefined;
  const parts = [];
  for (const chunk of chunks.slice(1)) {
    const end = chunk.indexOf(CRLF + CRLF);
    if (end < 0) return undefined;
    const headers = headerBlock(chunk.slice(0, end));
    if (!headers) return undefined;
    const rest = chunk.slice(end + 4);
    if (/^multipart\/mixed/i.test(String(Object.entries(headers).find(([k]) => /^content-type$/i.test(k))?.[1] || ''))) {
      const changeset = parseMultipart(rest);
      if (!changeset) return undefined;
      parts.push({ headers, changeset });
      continue;
    }
    const lineEnd = rest.indexOf(CRLF);
    if (lineEnd < 0) return undefined;
    const line = rest.slice(0, lineEnd);
    const req = /^([A-Z]+) (\S+) (HTTP\/\d\.\d)$/.exec(line);
    const res = /^(HTTP\/\d\.\d) (\d{3}) ?(.*)$/.exec(line);
    if (!req && !res) return undefined;
    const after = rest.slice(lineEnd + 2);
    const blank = after.startsWith(CRLF) ? 0 : after.indexOf(CRLF + CRLF);
    if (blank < 0) return undefined;
    const httpHeaders = blank === 0 ? {} : headerBlock(after.slice(0, blank));
    if (!httpHeaders) return undefined;
    const body = after.slice(blank === 0 ? 2 : blank + 4);
    parts.push({ headers, http: req ? { method: req[1], url: req[2], version: req[3] } : { version: res[1], status: Number(res[2]), reason: res[3] }, httpHeaders, body });
  }
  return { boundary, parts };
}
function headerBlock(text) {
  const out = {};
  for (const line of text.split(CRLF)) {
    const at = line.indexOf(': ');
    if (at <= 0 || Object.prototype.hasOwnProperty.call(out, line.slice(0, at))) return undefined;
    out[line.slice(0, at)] = line.slice(at + 2);
  }
  return out;
}
const headerText = (h) => (isObject(h) ? Object.entries(h).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}${CRLF}`).join('') : '');
function serializeMultipart(b) {
  if (!isObject(b) || !Array.isArray(b.parts)) return '';
  const part = (p) => {
    if (!isObject(p)) return '';
    const head = headerText(p.headers) + CRLF;
    if (p.changeset !== undefined) return head + serializeMultipart(p.changeset);
    const h = isObject(p.http) ? p.http : {};
    const line = h.method !== undefined || h.url !== undefined ? `${h.method} ${h.url} ${h.version}` : `${h.version} ${h.status}${h.reason === '' ? ' ' : ` ${h.reason}`}`;
    return `${head}${line}${CRLF}${headerText(p.httpHeaders)}${CRLF}${p.body === undefined ? '' : p.body}`;
  };
  return b.parts.map((p) => `--${b.boundary}${CRLF}${part(p)}`).join('') + `--${b.boundary}--${CRLF}`;
}
const batchText = (s) => {
  if (typeof s !== 'string' || !/^--(batch|batchresponse)_/.test(s)) return undefined;
  const b = parseMultipart(s);
  return b && serializeMultipart(b) === s ? b : undefined;
};

// ---- the walk ------------------------------------------------------------------------------------------------------------------------
/** Every node of `value`: { path, kind, value, parentKind } - kinds: leaf, object, array, json-text, batch-text, xml-element, xml-attr, url-part, url-query. */
function leavesOf(value, prefix = []) {
  const out = [];
  const walk = (v, p, parentKind) => {
    if (typeof v === 'string') {
      const b = batchText(v);
      if (b !== undefined) { out.push({ path: p, kind: 'batch-text', value: v, parentKind }); walk(b, [...p, '{batch}'], 'batch'); return; }
      const j = jsonText(v);
      if (j !== undefined) { out.push({ path: p, kind: 'json-text', value: v, parentKind }); walk(j, [...p, '{json}'], 'json'); return; }
      const x = parseXml(v);
      if (x) {
        const el = (node, steps) => {
          out.push({ path: [...p, '{xml}', ...steps], kind: 'xml-element', value: node.name, parentKind: 'xml' });
          for (const a of node.attrs) out.push({ path: [...p, '{xml}', ...steps, `@${a.name}`], kind: 'xml-attr', value: a.value, parentKind: 'xml' });
          for (const c of node.children) el(c, [...steps, `${c.name}[${c.index}]`]);
        };
        el(x.children[0], [`${x.children[0].name}[0]`]);
        return;
      }
      if (urlText(v)) {
        const u = splitUrl(v);
        out.push({ path: [...p, '{url}', 'origin'], kind: 'url-part', value: u.origin, parentKind: 'url' });
        u.segments.forEach((seg, i) => out.push({ path: [...p, '{url}', 'path', i], kind: 'url-part', value: seg, parentKind: 'url' }));
        (u.query || []).forEach(([k, val], i) => out.push({ path: [...p, '{url}', 'query', i], kind: 'url-query', value: `${k}=${val}`, parentKind: 'url' }));
        return;
      }
    }
    if (Array.isArray(v)) {
      out.push({ path: p, kind: 'array', value: v, parentKind });
      v.forEach((e, i) => walk(e, [...p, i], 'array'));
      return;
    }
    if (isObject(v)) {
      out.push({ path: p, kind: 'object', value: v, parentKind });
      for (const k of Object.keys(v)) walk(v[k], [...p, k], /^(headers|httpHeaders)$/.test(p[p.length - 1]) ? 'headers' : 'object');
      return;
    }
    out.push({ path: p, kind: 'leaf', value: v, parentKind });
  };
  walk(value, prefix, null);
  return out;
}

/** The mutation classes that apply to `node`: a value is changed, retyped, removed, nulled, wrapped, given twice or extended; plus `case` on a GUID-shaped string. */
function opsOf(node) {
  const { kind, value, parentKind, path: p } = node;
  const root = p.length === 0;
  if (kind === 'json-text') return [];
  // A $batch body is changed whole as it was before its parts were walked (the parts are nodes of their own below it).
  if (kind === 'batch-text') return ['substitute', 'retype', 'remove', 'wrap', 'null'];
  if (kind === 'xml-element') return p.length > 3 ? ['remove', 'duplicate', 'add'] : ['add'];
  if (kind === 'xml-attr') return ['substitute', 'remove', ...(GUID_IN.test(value) && /[a-f]/.test(value) ? ['case'] : [])];
  if (kind === 'url-part') return ['substitute', ...(p[p.length - 2] === 'path' ? ['remove'] : []), ...(GUID_IN.test(value) && /[a-f]/.test(value) ? ['case'] : [])];
  if (kind === 'url-query') return ['substitute', 'remove', 'duplicate', ...(GUID_IN.test(value) && /[a-f]/.test(value) ? ['case'] : [])];
  if (kind === 'object' || kind === 'array') {
    if (root) return [];
    // A $batch's parsed root is changed only whole, as the text above it.
    if (p[p.length - 1] === '{batch}') return [];
    // A JSON text's parsed root is extended (a member, a next page); removing it is changing the text itself.
    if (p[p.length - 1] === '{json}') return ['add', ...(kind === 'object' && Array.isArray(value.value) ? ['continuation'] : [])];
    return ['remove', 'null', 'add', ...(kind === 'object' && Array.isArray(value.value) ? ['continuation'] : []), ...(parentKind === 'array' ? ['duplicate'] : [])];
  }
  const ops = ['substitute', 'retype', 'remove', 'wrap'];
  if (value !== null) ops.push('null');
  if (parentKind === 'array' || parentKind === 'headers') ops.push('duplicate');
  if (typeof value === 'string' && GUID_IN.test(value) && /[a-f]/.test(value)) ops.push('case');
  return ops;
}

const substituteOf = (v) => {
  if (typeof v === 'string') {
    if (GUID.test(v)) return v.toLowerCase() === OTHER_GUID ? '0badf00d-0000-4000-8000-00000000beef' : OTHER_GUID;
    if (GUID_IN.test(v)) return v.replace(GUID_IN, OTHER_GUID);
    return v === '' ? 'x' : `${v}~`;
  }
  if (typeof v === 'number') return v + 1;
  if (typeof v === 'boolean') return !v;
  return 'x';
};
const retypeOf = (v) => {
  if (typeof v === 'string') return /^-?\d+$/.test(v) ? Number(v) : v === '' ? 0 : { value: v };
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return String(v);
  return false;
};
const upperGuids = (s) => s.replace(new RegExp(GUID_IN.source, 'g'), (g) => g.toUpperCase());

// One change inside a string's structure, `rest` the path below the {json} / {url} / {xml} marker.
function mutateText(text, marker, rest, op) {
  if (marker === '{json}') return JSON.stringify(mutate(JSON.parse(text), rest, op));
  if (marker === '{batch}') return serializeMultipart(mutate(batchText(text), rest, op));
  if (marker === '{url}') {
    const u = splitUrl(text);
    if (rest[0] === 'origin') u.origin = op === 'case' ? upperGuids(u.origin) : u.origin.replace('://', '://x');
    else if (rest[0] === 'path') {
      const i = rest[1];
      if (op === 'remove') u.segments.splice(i, 1);
      else u.segments[i] = op === 'case' ? upperGuids(u.segments[i]) : substituteOf(u.segments[i]);
    } else {
      const i = rest[1];
      if (op === 'remove') u.query.splice(i, 1);
      else if (op === 'duplicate') u.query.splice(i + 1, 0, [...u.query[i]]);
      else if (op === 'add') u.query.push(['inventoryAdded', 'x']);
      else u.query[i] = [u.query[i][0], op === 'case' ? upperGuids(String(u.query[i][1])) : substituteOf(String(u.query[i][1]))];
    }
    return joinUrl(u);
  }
  const root = parseXml(text);
  const last = rest[rest.length - 1];
  if (String(last).startsWith('@')) {
    const el = xmlElement(root, rest.slice(0, -1));
    const a = el.attrs.find((x) => x.name === last.slice(1));
    if (op === 'remove') return text.slice(0, a.start) + text.slice(a.end);
    const v = op === 'case' ? upperGuids(a.value) : substituteOf(a.value);
    return text.slice(0, a.valueStart) + v + text.slice(a.valueEnd);
  }
  const el = xmlElement(root, rest);
  if (op === 'remove') return text.slice(0, el.start) + text.slice(el.end);
  if (op === 'duplicate') return text.slice(0, el.end) + text.slice(el.start, el.end) + text.slice(el.end);
  return `${text.slice(0, el.openEnd)} InventoryAdded="x"${text.slice(el.openEnd)}`;
}

/** `value` with the node at `p` changed by `op`; the rest as captured. */
function mutate(value, p, op) {
  if (!p.length) {
    if (op === 'add') return isObject(value) ? { ...value, inventoryAdded: 'x' } : [...value, 'inventoryAdded'];
    if (op === 'continuation') return { ...value, '@odata.nextLink': `${OTHER_GUID}?$skiptoken=1` };
    throw new Error(`no ${op} at the root`);
  }
  const root = clone(value);
  let parent = root;
  for (let i = 0; i < p.length - 1; i++) {
    const seg = p[i];
    if (typeof seg === 'string' && /^\{(json|url|xml|batch)\}$/.test(seg)) throw new Error('a marker is never a parent');
    if (typeof p[i + 1] === 'string' && /^\{(json|url|xml|batch)\}$/.test(p[i + 1])) {
      parent[seg] = mutateText(parent[seg], p[i + 1], p.slice(i + 2), op);
      return root;
    }
    parent = parent[seg];
  }
  const key = p[p.length - 1];
  const v = parent[key];
  switch (op) {
    case 'substitute': parent[key] = substituteOf(v); break;
    case 'retype': parent[key] = retypeOf(v); break;
    case 'null': parent[key] = null; break;
    case 'wrap': parent[key] = [v]; break;
    case 'case': parent[key] = upperGuids(v); break;
    case 'remove': if (Array.isArray(parent)) parent.splice(key, 1); else delete parent[key]; break;
    case 'duplicate':
      if (Array.isArray(parent)) parent.splice(key + 1, 0, clone(v));
      else {
        // A header given twice: the same name in another case (an object cannot hold one name twice).
        const other = key === key.toUpperCase() ? key.toLowerCase() : key.toUpperCase();
        parent[other] = v;
      }
      break;
    case 'add': parent[key] = isObject(v) ? { ...v, inventoryAdded: 'x' } : [...v, Array.isArray(v) && v.length && isObject(v[0]) ? { inventoryAdded: 'x' } : 'inventoryAdded']; break;
    case 'continuation': parent[key] = { ...v, '@odata.nextLink': `https://contoso.crm.dynamics.com/api/data/v9.2/next?$skiptoken=1` }; break;
    default: throw new Error(`unknown op ${op}`);
  }
  return root;
}

const keyOf = (p) => p.map((s) => (typeof s === 'number' ? `[${s}]` : `/${s}`)).join('');
// The same path with every array index `n`: the form a declared rule names (the inventory itself keeps the concrete index).
const genericOf = (p) => p.map((s) => (typeof s === 'number' ? '/n' : `/${s}`)).join('');
// A request's address without the service root, each GUID `<id>`: the form a declared rule names a call by.
const siteOf = (url) => String(url).replace(/^https:\/\/[^/]+\/api\/data\/v9\.\d+/, '').replace(new RegExp(GUID_IN.source, 'g'), '<id>');
const WRITE_VERBS = new Set(['post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw']);

/**
 * Every mutation of a first run's steps, one leaf and one class at a time: { boundary, where, path, op, steps }. `boundary` is `request` (a
 * write's url / body / options), `read-request` (a GET's), `answer` (what the transport handed back) or `note`; `where` names the call.
 * A mutation that leaves the value byte for byte as it was (an upper-case GUID put in upper case) is no mutation and is not yielded.
 */
function* firstRunMutations(steps) {
  for (let s = 0; s < steps.length; s++) {
    const step = steps[s];
    const where = step.t === 'note' ? step.name : `${step.verb.toUpperCase()} ${siteOf(step.url)}`;
    const targets = step.t === 'note' ? [['value', step.value]]
      : [['url', step.url], ['body', step.body], ['options', step.options], ...(step.answered ? [['answered', step.answered]] : [])];
    for (const [root, v] of targets) {
      if (v === undefined) continue;
      // A call the transport failed (it threw) is answered by its error: its message and code are what the SDK reads, each changed alone.
      const nodes = root !== 'answered' ? leavesOf(v, [root]) : v.error ? leavesOf(v.error, ['answered', 'error']).filter((n) => n.path.length > 2) : leavesOf(v.answer, ['answered', 'answer']);
      const boundary = step.t === 'note' ? 'note' : root === 'answered' ? 'answer' : WRITE_VERBS.has(step.verb) ? 'request' : 'read-request';
      for (const node of nodes) for (const op of opsOf(node)) {
        let mutated = mutate(step, node.path, op);
        if (JSON.stringify(mutated) === JSON.stringify(step)) continue;
        const echoed = boundary === 'request' && op === 'substitute' ? echoOf(step, node, mutated) : null;
        if (echoed) mutated = { ...mutated, answered: echoed };
        const out = steps.slice();
        out[s] = mutated;
        yield { boundary, where, s, i: step.i, name: step.name, path: node.path, op, steps: out, echoed: Boolean(echoed) };
      }
    }
  }
}

// A create names the id of the row it makes (the app's `appmoduleid`, the navigation's `sitemapid`) and the platform answers with the id it
// was sent - in exactly two typed places: the `OData-EntityId` header's key (`.../appmodules(<id>)`) and the answer body's column of the same
// name. A request's own id substituted is carried into those two places of its answer, and nowhere else; any other answer keeps the captured
// id, so a mismatched answer still meets the product's comparison. Returns the changed `answered`, or null (no typed position names it).
function echoOf(step, node, mutated) {
  const a = step.answered && step.answered.answer;
  const column = node.path.length === 2 && node.path[0] === 'body' ? node.path[1] : null;
  if (!a || !column || !/id$/.test(column) || typeof node.value !== 'string' || !GUID.test(node.value)) return null;
  const now = mutated.body[column];
  const answer = clone(a);
  let hit = false;
  const headers = isObject(answer.headers) ? answer.headers : {};
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() !== 'odata-entityid' || typeof headers[k] !== 'string') continue;
    const tail = `(${node.value})`;
    if (headers[k].toLowerCase().endsWith(tail.toLowerCase())) { headers[k] = `${headers[k].slice(0, -tail.length)}(${now})`; hit = true; }
  }
  if (isObject(answer.body) && typeof answer.body[column] === 'string' && answer.body[column].toLowerCase() === node.value.toLowerCase()) { answer.body[column] = now; hit = true; }
  return hit ? { ...step.answered, answer } : null;
}

// The rows two answers give of the same platform row (the same GUID in the same id column), and the columns both carry: a projection of one
// fact made twice. Each such column is changed in every answer at once (`pair`), as well as in each alone (the walk). `entries` [{ k, answer }];
// returns [{ key, column, places: [{ k, path }] }], `key` naming the first place.
function rowPairsOf(entries) {
  const groups = new Map();
  entries.forEach(({ k, answer }) => {
    const visit = (v, p) => {
      if (Array.isArray(v)) { v.forEach((x, n) => visit(x, [...p, n])); return; }
      if (!isObject(v)) return;
      const ids = Object.entries(v).filter(([c, x]) => /id$/.test(c) && typeof x === 'string' && GUID.test(x));
      for (const [idc, idv] of ids) {
        for (const [c, x] of Object.entries(v)) {
          if (c === idc || isObject(x) || Array.isArray(x) || c.startsWith('@')) continue;
          const g = `${idc}=${idv.toLowerCase()} ${c}`;
          if (!groups.has(g)) groups.set(g, []);
          groups.get(g).push({ k, path: [...p, c] });
        }
      }
      for (const [c, x] of Object.entries(v)) if (isObject(x) || Array.isArray(x)) visit(x, [...p, c]);
    };
    visit(answer, []);
  });
  return [...groups].filter(([, places]) => new Set(places.map((x) => x.k)).size > 1).map(([g, places]) => ({ group: g, column: g.split(' ')[1], places }));
}

// The record's own projections of one fact: the open line's report titles and the navigation XML's page titles, its language and the XML's
// LCIDs, the app's and the navigation's names and unique names. Each is changed together (`pair`) as well as alone (the walk).
function linePairsOf(line) {
  const m = line && line.kind === 'open' && isObject(line.manifest) ? line.manifest : null;
  if (!m || !isObject(m.sitemap) || typeof m.sitemap.xml !== 'string' || !isObject(m.report)) return [];
  const out = [];
  const xmlTitles = [...m.sitemap.xml.matchAll(/<SubArea [^>]*>\s*<Titles>\s*<Title LCID="(\d+)" Title="([^"]*)" \/>/g)];
  (Array.isArray(m.report.titles) ? m.report.titles : []).forEach((t, n) => {
    if (!xmlTitles[n] || xmlTitles[n][2] !== t) return;
    out.push({ path: ['manifest', 'report', 'titles', n], apply: (l) => {
      const c = clone(l);
      c.manifest.report.titles[n] = `${t}~`;
      let seen = -1;
      c.manifest.sitemap.xml = c.manifest.sitemap.xml.replace(/(<SubArea [^>]*>\s*<Titles>\s*<Title LCID="\d+" Title=")([^"]*)(" \/>)/g, (all, a, v, b) => (++seen === n ? `${a}${t}~${b}` : all));
      return c;
    } });
  });
  if (typeof m.report.languageCode === 'number') {
    out.push({ path: ['manifest', 'report', 'languageCode'], apply: (l) => {
      const c = clone(l);
      c.manifest.report.languageCode = m.report.languageCode + 1;
      c.manifest.sitemap.xml = c.manifest.sitemap.xml.split(`LCID="${m.report.languageCode}"`).join(`LCID="${m.report.languageCode + 1}"`);
      return c;
    } });
  }
  if (isObject(m.app) && m.app.name === m.sitemap.name) out.push({ path: ['manifest', 'app', 'name'], apply: (l) => { const c = clone(l); c.manifest.app.name = `${m.app.name}~`; c.manifest.sitemap.name = `${m.app.name}~`; return c; } });
  if (isObject(m.app) && m.app.uniqueName === m.sitemap.uniqueName) out.push({ path: ['manifest', 'app', 'uniqueName'], apply: (l) => { const c = clone(l); c.manifest.app.uniqueName = `${m.app.uniqueName}~`; c.manifest.sitemap.uniqueName = `${m.app.uniqueName}~`; return c; } });
  return out;
}
const setAt = (root, p, v) => { const c = clone(root); let o = c; for (const k of p.slice(0, -1)) o = o[k]; o[p[p.length - 1]] = v; return c; };

/** The same row's column changed in every answer at once, for the first run's answers. Yields as firstRunMutations does, op `pair`. */
function* firstRunPairs(steps) {
  const entries = steps.flatMap((st, s) => (st.t === 'call' && st.answered && st.answered.answer ? [{ k: s, answer: st.answered.answer }] : []));
  for (const g of rowPairsOf(entries)) {
    const out = steps.slice();
    const first = g.places[0];
    for (const { k, path: p } of g.places) {
      const value = p.reduce((o, x) => o[x], out[k].answered.answer);
      out[k] = { ...out[k], answered: { ...out[k].answered, answer: setAt(out[k].answered.answer, p, substituteOf(value)) } };
    }
    const st = steps[first.k];
    yield { boundary: 'answer', where: `${st.verb.toUpperCase()} ${siteOf(st.url)}`, s: first.k, i: st.i, path: ['answered', 'answer', ...first.path], op: 'pair', steps: out, echoed: false,
      places: g.places.map(({ k, path: p }) => ({ i: steps[k].i, path: p })) };
  }
}

/** The page backend's raw reads: { i, verb, url, body, options, answered }. */
function rawsOf(events) {
  const answers = new Map(events.filter((e) => e.t === 'raw-answer').map((e) => [e.i, e]));
  return events.filter((e) => e.t === 'raw').map((e) => ({ ...e, answered: answers.get(e.i) || null }));
}
/** Every mutation of a raw read: its request (url, options) and its answer. Yields { boundary, where, s, i, path, op, raws }. */
function* rawMutations(raws) {
  for (let s = 0; s < raws.length; s++) {
    const r = raws[s];
    const where = `${r.verb.toUpperCase()} ${siteOf(r.url)}`;
    const targets = [['url', r.url], ['body', r.body], ['options', r.options], ...(r.answered ? [['answered', r.answered]] : [])];
    for (const [root, v] of targets) {
      if (v === undefined) continue;
      const nodes = root !== 'answered' ? leavesOf(v, [root]) : v.error ? leavesOf(v.error, ['answered', 'error']).filter((n) => n.path.length > 2) : leavesOf(v.answer, ['answered', 'answer']);
      for (const node of nodes) for (const op of opsOf(node)) {
        const mutated = mutate(r, node.path, op);
        if (JSON.stringify(mutated) === JSON.stringify(r)) continue;
        const out = raws.slice();
        out[s] = mutated;
        yield { boundary: root === 'answered' ? 'raw-answer' : 'raw-request', where, s, i: r.i, path: node.path, op, raws: out };
      }
    }
  }
}

/**
 * Every mutation of a rerun's inputs: the record's lines (`journal`, its integrity field aside - a semantic change is written with its
 * checksum recomputed), and each read and send answer. Yields { boundary, where, k, path, op, lines, reads, sends }.
 */
function* recoverMutations(lines, reads, sends) {
  const whole = (value, op) => mutate({ v: value }, ['v'], op).v;
  for (let k = 0; k < lines.length; k++) {
    const l = lines[k];
    for (const node of leavesOf(l, []).filter((n) => n.path.length && n.path[0] !== 'sha256')) for (const op of opsOf(node)) {
      const mutated = mutate(l, node.path, op);
      if (JSON.stringify(mutated) === JSON.stringify(l)) continue;
      const out = lines.slice();
      out[k] = mutated;
      yield { boundary: 'journal', where: `${l.kind}${l.key ? `:${l.key}` : ''}`, k, path: node.path, op, lines: out, reads, sends };
    }
    for (const pair of linePairsOf(l)) {
      const out = lines.slice();
      out[k] = pair.apply(l);
      yield { boundary: 'journal', where: `${l.kind}${l.key ? `:${l.key}` : ''}`, k, path: pair.path, op: 'pair', lines: out, reads, sends };
    }
  }
  for (const [boundary, list] of [['read', reads], ['send', sends]]) {
    for (let k = 0; k < list.length; k++) {
      const e = list[k];
      const where = boundary === 'read' ? siteOf(e.path) : `${e.req.method} ${siteOf(e.req.url)}`;
      if (e.error) {
        // A read or send the client failed: its error's message and code, each changed alone.
        for (const node of leavesOf(e.error, []).filter((n) => n.path.length)) for (const op of opsOf(node)) {
          const error = mutate(e.error, node.path, op);
          if (JSON.stringify(error) === JSON.stringify(e.error)) continue;
          const out = list.slice();
          out[k] = { ...e, error };
          yield { boundary, where, k, path: ['error', ...node.path], op, lines, reads: boundary === 'read' ? out : reads, sends: boundary === 'send' ? out : sends };
        }
        continue;
      }
      for (const node of leavesOf(e.answer, [])) {
        const ops = node.path.length ? opsOf(node) : ['remove', 'null', 'add'];
        for (const op of ops) {
          const answer = node.path.length ? mutate(e.answer, node.path, op) : whole(e.answer, op);
          if (JSON.stringify(answer) === JSON.stringify(e.answer)) continue;
          const out = list.slice();
          out[k] = { ...e, answer };
          yield { boundary, where, k, path: node.path, op, lines, reads: boundary === 'read' ? out : reads, sends: boundary === 'send' ? out : sends };
        }
      }
    }
  }
  // The rerun's reads giving the same row twice: its column changed in both at once.
  for (const g of rowPairsOf(reads.flatMap((e, k) => (e.answer ? [{ k, answer: e.answer }] : [])))) {
    const out = reads.slice();
    for (const { k, path: p } of g.places) out[k] = { ...out[k], answer: setAt(out[k].answer, p, substituteOf(p.reduce((o, x) => o[x], out[k].answer))) };
    const first = g.places[0];
    yield { boundary: 'read', where: siteOf(reads[first.k].path), k: first.k, path: first.path, op: 'pair', lines, reads: out, sends, places: g.places };
  }
  // Each request the rerun hands its client, changed before the client sends it: the executor's own construction (method, call, address, body,
  // options) - the host adds nothing to it but the send-once mark, and its client refuses only another origin.
  for (let k = 0; k < sends.length; k++) {
    const e = sends[k];
    for (const node of leavesOf(e.req, []).filter((n) => n.path.length)) for (const op of opsOf(node)) {
      const req = mutate(e.req, node.path, op);
      if (JSON.stringify(req) === JSON.stringify(e.req)) continue;
      yield { boundary: 'send-request', where: `${e.req.method} ${siteOf(e.req.url)}`, k, path: node.path, op, lines, reads, sends, sendRequest: { k, path: node.path, op } };
    }
  }
}

// ---- captures ------------------------------------------------------------------------------------------------------------------------
const readCapture = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** The first run's events in order, each call with its answer (none: the run died with it in flight). */
function firstRunOf(events) {
  const answers = new Map(events.filter((e) => e.t === 'answer').map((e) => [e.i, e]));
  return events.filter((e) => e.t === 'note' || e.t === 'call').map((e) => (e.t === 'note' ? e : { ...e, answered: answers.get(e.i) || null }));
}

const SEND_HISTORY = Symbol.for('power-platform-skills.http-send-history');
const RETRY_AFTER = Symbol.for('power-platform-skills.http-retry-after');
// A captured answer as the client hands it back: its marks non-enumerable again, where create-resume.js markOf looks for them.
function rebuild(answer) {
  if (!answer || 'value' in answer && Object.keys(answer).length === 1) return answer ? (answer.value === '<undefined>' ? undefined : answer.value) : answer;
  const bytes = (v) => (Array.isArray(v) ? v.map(bytes) : isObject(v) ? (Object.keys(v).length === 1 && typeof v.$bytes === 'string' ? Buffer.from(v.$bytes, 'utf8')
    : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, bytes(x)]))) : v);
  const { sendHistory, retryAfter, ...rest } = bytes(clone(answer));
  if (sendHistory) Object.defineProperty(rest, SEND_HISTORY, { value: sendHistory, enumerable: false });
  if (retryAfter) Object.defineProperty(rest, RETRY_AFTER, { value: retryAfter, enumerable: false });
  return rest;
}
const KILLED = Symbol('killed');

/**
 * The first run again through the real ledger. `steps` from firstRunOf (possibly mutated); `input` the create's request; `original` the
 * captured steps, when `steps` is a mutation of them. Returns the outcome: { forwarded: [i], refused: i|null, killed: i|null, mode, stopped,
 * recordFailed, why, lines, before: { i: the record's line count when call i was handed over }, sentAt: { i: ... when the ledger let it
 * through }, modeled }. `modeled` declares each answer the
 * replay gave that the capture did not give to that exact request: a call changed and still forwarded is answered as captured ('captured'), a
 * create's id echoed into its typed answer positions ('echoed').
 */
async function replayFirst(plugin, steps, input, original) {
  const { createLedger } = require(path.join(plugin, 'scripts', 'host', 'app-create-ledger.js'));
  const { dataverseOrigin } = require(path.join(plugin, 'engine', 'contract', 'dataverse-origin.js'));
  const appended = [];
  const createJournal = async (file, header) => ({ journal: { append: (p) => appended.push(p), close() {}, retire: () => ({ ok: true }) }, header });
  const ledger = createLedger({ input, file: 'inventory', createJournal, origin: dataverseOrigin(input.env) });
  let current = null;
  const forwarded = [];
  const expected = dataverseOrigin(input.env);
  const modeled = [];
  const byI = new Map((original || []).filter((x) => x.t === 'call').map((x) => [x.i, x]));
  const sentAt = {};
  const answerNow = () => {
    forwarded.push(current.i);
    sentAt[current.i] = ledger.state().lines.length;
    const was = byI.get(current.i);
    if (was) {
      const asked = (x) => JSON.stringify([x.verb, x.url, x.body, x.options]);
      if (asked(was) !== asked(current)) modeled.push({ i: current.i, answer: JSON.stringify(was.answered) === JSON.stringify(current.answered) ? 'captured' : 'echoed' });
    }
    // The transport under the ledger is the Dataverse client (engine/transport/http-client.js), which refuses a request to any origin but the
    // environment's before anything is sent: an address changed to another origin is answered as that client answers it, never as captured.
    let origin = null;
    try { origin = new URL(String(current.url)).origin; } catch { origin = null; }
    if (origin !== expected) throw new Error(`Refusing to send the Dataverse token for ${expected} to a different origin (${origin})`);
    const a = current.answered;
    if (!a) throw KILLED;
    if (a.error) throw Object.assign(new Error(a.error.message), { code: a.error.code });
    return rebuild(a.answer);
  };
  const transport = {};
  for (const verb of ['get', 'post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw']) transport[verb] = async () => answerNow();
  const sdk = ledger.wrap(transport);
  let refused = null;
  let killed = null;
  const before = {};
  for (const step of steps) {
    if (step.t === 'note') { ledger.note(step.name, clone(step.value)); continue; }
    current = step;
    before[step.i] = ledger.state().lines.length;
    const args = step.verb === 'get' ? [step.url, ...(step.body === undefined ? [] : [step.body])] : step.verb === 'delete' ? [step.url, step.options] : [step.url, step.body, step.options];
    try { await sdk[step.verb](...args); } catch (e) {
      if (e === KILLED) { killed = step.i; break; }
      if (!forwarded.includes(step.i)) { refused = step.i; break; }
    }
  }
  const st = ledger.state();
  return { forwarded, refused, killed, mode: st.mode, stopped: st.stopped, recordFailed: st.recordFailed, why: st.why || null, lines: st.lines, before, sentAt, modeled };
}

/**
 * The rerun again through the real create-resume.js: `lines` the record's lines, `reads` [{ path, answer|error }], `sends` [{ req, answer|error }]
 * as captured. Each send goes as the host's recovery sends it (scripts/host/app-create-record.js recover: `client[req.call]` with the
 * send-once mark) to a client that refuses another origin as engine/transport/http-client.js does. A read or send the capture never met (a
 * mutation sent the rerun elsewhere) is answered by a declared model, listed in `modeled`: a read of a collection 'empty', of a single row or
 * the metadata '404', a send '404' - each as the fake environment answers an address it does not hold. `sendRequest` { k, path, op } changes
 * the k-th request before the client is handed it. `env` and `input` are the invocation's. Returns { done, unresolved, result, appended, sent,
 * order, trace, at, modeled, read } (`trace`: 'read' / 'send' / 'append' as they were made; `at`: fold | ingress | resume, where it ended;
 * `read`: the address of every read, in order).
 */
async function replayRecover(plugin, lines, reads, sends, env, input, sendRequest = null) {
  const { markWriteOnce } = require(path.join(plugin, 'engine', 'transport', 'push-result.js'));
  const { dataverseOrigin } = require(path.join(plugin, 'engine', 'contract', 'dataverse-origin.js'));
  const { resumeCreate } = require(path.join(plugin, 'engine', 'features', 'app', 'create-resume.js'));
  const { fold } = require(path.join(plugin, 'engine', 'features', 'app', 'create-reconcile.js'));
  const { ingressConflict } = require(path.join(plugin, 'scripts', 'host', 'app-create-record.js'));
  // The host's recovery entry first (scripts/host/app-create-record.js recover): a record it cannot fold, or one that is not this command's in
  // this environment, is refused there before anything is read or sent.
  let m;
  const none = { result: null, appended: [], sent: [], order: [], trace: [], modeled: [], read: [] };
  try { m = fold(clone(lines)).manifest; } catch (e) { return { ...none, done: false, unresolved: `could not be read: ${(e && e.message) || e}`, at: 'fold' }; }
  const conflict = ingressConflict(m, env, input);
  if (conflict) return { ...none, done: false, unresolved: conflict, at: 'ingress' };
  const used = new Set();
  const take = (list, match) => {
    const hit = list.find((h) => match(h) && !used.has(h)) || null;
    if (hit) used.add(hit);
    return hit;
  };
  const appended = [];
  const sent = [];
  const trace = [];
  const modeled = [];
  const read = [];
  const expected = dataverseOrigin(env);
  const NOT_HELD = { status: 404, headers: { 'content-type': 'application/json' }, body: { error: { code: '0x80040217', message: 'Not found.' } } };
  const client = {};
  for (const verb of ['get', 'post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw']) {
    client[verb] = async (url, ...rest) => {
      let origin = null;
      try { origin = new URL(String(url)).origin; } catch { throw new Error(`Refusing to send the Dataverse token to a non-absolute URL: ${url}`); }
      if (origin !== expected) throw new Error(`Refusing to send the Dataverse token for ${expected} to a different origin (${origin}); the request URL must be under the --env org URL.`);
      const method = { postRaw: 'POST', patchRaw: 'PATCH' }[verb] || verb.toUpperCase();
      const [body, options] = verb === 'delete' ? [undefined, rest[0]] : rest;
      sent.push({ method, url, body: clone(body), headers: clone(options && options.headers) });
      const hit = take(sends, (x) => x.req.method === method && x.req.url === url);
      if (!hit) { modeled.push({ send: sent.length - 1, answer: '404' }); return clone(NOT_HELD); }
      if (hit.error) throw Object.assign(new Error(hit.error.message), { code: hit.error.code });
      if (JSON.stringify([hit.req.body, hit.req.options]) !== JSON.stringify([body, options])) modeled.push({ send: sent.length - 1, answer: 'captured' });
      return rebuild(hit.answer);
    };
  }
  let k = 0;
  const r = await resumeCreate({
    lines: clone(lines),
    append: (payload) => { trace.push('append'); appended.push(clone(payload)); },
    read: async (p) => {
      trace.push('read');
      read.push(p);
      const hit = take(reads, (x) => x.path === p);
      if (!hit) {
        const single = /EntityDefinitions|\([0-9a-f-]{36}\)(\?|$)/i.test(p);
        modeled.push({ read: p, answer: single ? '404' : 'empty' });
        return single ? { status: 404, body: { error: { code: '0x80040217', message: 'Not found.' } } } : { status: 200, body: { value: [] } };
      }
      if (hit.error) throw Object.assign(new Error(hit.error.message), { code: hit.error.code });
      return rebuild(hit.answer);
    },
    send: (given) => {
      trace.push('send');
      const req = sendRequest && sendRequest.k === k ? mutate(given, sendRequest.path, sendRequest.op) : given;
      k += 1;
      // The host's own send, as written there.
      return req.method === 'DELETE' ? client[req.call](req.url, markWriteOnce(req.options)) : client[req.call](req.url, req.body, markWriteOnce(req.options));
    },
  });
  const order = trace.filter((x) => x !== 'append');
  return { done: Boolean(r.done), unresolved: r.unresolved || null, result: r.result || null, appended, sent, order, trace, at: 'resume', modeled, read };
}

/**
 * The pins again from the page backend's raw reads, in process: the REAL pin reader (host/app-create-node.js, through its exported port) and the
 * REAL page backend (host/genpage-sdk.js) over a client that answers each read as the captured run was answered (by verb and address; a read the
 * capture never met is answered 404). `raws` [{ verb, url, answered }], `pages` [{ id, title }]. Returns { pins } or { failed: message }, each with
 * `modeled` and `requests` (every read the backend made, in order: { verb, url, body, options }).
 *
 * With `disk` the backend keeps its workspace on the disk, as a run does. Without it the workspace is kept in memory (the backend's own
 * `createStorage` seam): the inventory replays this once per mutation, and on Windows the workspace's files were most of what that took.
 */
async function replayPins(plugin, raws, env, pages, { disk = false } = {}) {
  const { appCreatePorts } = require(path.join(plugin, 'scripts', 'host', 'app-create-node.js'));
  const backend = require(path.join(plugin, 'scripts', 'host', 'genpage-sdk.js'));
  const { memoryStorage } = require('../../../engine/tests/helpers/strict-sdk-realms.js');
  const makeGenpageSdk = disk ? backend.makeGenpageSdk : (url, deps) => backend.makeGenpageSdk(url, { ...deps, createStorage: () => memoryStorage([]) });
  const used = new Set();
  const client = {};
  const modeled = [];
  const requests = [];
  for (const verb of ['get', 'post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw']) {
    client[verb] = async (url, ...rest) => {
      const options = verb === 'get' || verb === 'delete' ? rest[0] : rest[1];
      requests.push({ verb, url, body: verb === 'get' || verb === 'delete' ? undefined : clone(rest[0]), options: clone(options) });
      const hit = raws.find((r) => r.verb === verb && r.url === url && !used.has(r));
      if (!hit) { modeled.push({ raw: `${verb} ${url}`, answer: '404' }); return { status: 404, headers: {}, body: { error: { code: '0x80040217', message: 'not found' } } }; }
      used.add(hit);
      if (JSON.stringify(hit.options) !== JSON.stringify(options) || (verb !== 'get' && verb !== 'delete' && JSON.stringify(hit.body) !== JSON.stringify(rest[0]))) modeled.push({ raw: `${verb} ${url}`, answer: 'captured' });
      if (!hit.answered) throw new Error('the captured read had no answer');
      if (hit.answered.error) throw Object.assign(new Error(hit.answered.error.message), { code: hit.answered.error.code });
      return rebuild(hit.answered.answer);
    };
  }
  const ports = appCreatePorts(client, { makeGenpageSdk }, { writeStderr: () => {}, takePageBackend: () => makeGenpageSdk, nodeTransport: () => ({}) });
  try { return { pins: await ports.readViewPins(env, clone(pages)), modeled, requests }; } catch (e) { return { failed: String((e && e.message) || e), modeled, requests }; }
}

// ---- capture runs --------------------------------------------------------------------------------------------------------------------
/**
 * One run of the real script, as helpers/app-rerun-harness.js `run` makes one (same machine layout, environment and fake), with this file's
 * draw recorder ahead of the harness's preload and its capture preload after it. Returns { code, stdout, result, events, attempts, writes }.
 */
function captureRun(harnessPreload, plugin, m, args, { faults = [], org, mutation = null } = {}) {
  m.runs += 1;
  const n = m.runs;
  const cwd = path.join(m.dir, `run-${n}`);
  const tmp = path.join(m.dir, `tmp-${n}`);
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(tmp, { recursive: true });
  const out = (name) => path.join(m.dir, `run-${n}.${name}`);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(APP_RERUN_(?!PLUGIN_ROOT)|APP_INVENTORY_|FAKE_|WRITE_PIN_|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/i.test(key)) delete env[key];
  Object.assign(env, {
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_CONFIG_DIR: m.config,
    TMP: tmp, TEMP: tmp, TMPDIR: tmp,
    APP_RERUN_PLUGIN_ROOT: plugin,
    APP_RERUN_ORG: JSON.stringify(org || m.org),
    APP_RERUN_FAULTS: JSON.stringify(faults),
    APP_RERUN_JOURNAL: m.journal,
    APP_RERUN_ATTEMPTS: out('attempts.jsonl'),
    APP_RERUN_STATE: out('state.json'),
    APP_INVENTORY_CAPTURE: out('capture.jsonl'),
    ...(mutation ? { APP_INVENTORY_MUTATE: JSON.stringify(mutation) } : {}),
  });
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--require', harnessPreload, '--require', path.join(__dirname, 'app-create-inventory-preload.js'), path.join(plugin, 'scripts', 'apps.js'), ...args],
      { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => child.kill(), 90000);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      let result = null;
      try { result = JSON.parse(stdout.trim().split('\n').pop()); } catch { /* a killed run prints nothing */ }
      const attempts = readCapture(out('attempts.jsonl'));
      resolve({ code, stdout, stderr, result, events: readCapture(out('capture.jsonl')), attempts, writes: attempts.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${new URL(r.url).pathname}`) });
    });
  });
}

module.exports = {
  leavesOf, opsOf, mutate, keyOf, genericOf, siteOf, parseXml, firstRunOf, firstRunMutations, firstRunPairs, rawsOf, rawMutations, replayPins,
  recoverMutations, replayFirst, replayRecover, captureRun, readCapture, rebuild, batchText, OTHER_GUID,
};
