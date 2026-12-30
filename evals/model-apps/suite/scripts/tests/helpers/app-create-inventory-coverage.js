'use strict';
// The independent coverage list of the app create's inventory (app-create-inventory.test.js): from the captured runs alone, every concrete
// applicable path - per history, boundary and call - a mutation can change, and every fact the captures give twice (listed once more with
// `pair`). It is written without the inventory's walker (helpers/app-create-inventory.js): its own readers for a JSON text, an XML text, a URL
// and a `$batch` multipart body (each part's headers, request or status line, HTTP headers and body), so a path the walker does not reach is
// named here and fails the reconciliation.
//
// Each entry: `<history>\t<boundary>\t<call>\t<path>` (+ `\tpair`), where <call> is the call's name with its occurrence, as the inventory
// names it (`POST /AddSolutionComponent#2`, `open#0`), the random unique-name suffix written `<suffix>`.
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const WHOLE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const site = (u) => String(u).replace(/^https:\/\/[^/]+\/api\/data\/v9\.\d+/, '').replace(UUID, '<id>');
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const seg = (s) => (typeof s === 'number' ? `[${s}]` : `/${s}`);
const WRITE = /^(post|patch|put|delete|postRaw|patchRaw)$/;

function multipart(s) {
  const nl = s.indexOf('\r\n');
  if (!s.startsWith('--') || nl < 0) return null;
  const b = s.slice(2, nl);
  const end = `--${b}--\r\n`;
  if (!s.endsWith(end)) return null;
  const pieces = s.slice(0, s.length - end.length).split(`--${b}\r\n`);
  if (pieces.shift() !== '') return null;
  const parts = [];
  for (const piece of pieces) {
    const [head, ...more] = piece.split('\r\n\r\n');
    const rest = more.join('\r\n\r\n');
    const headers = {};
    for (const h of head.split('\r\n')) { const at = h.indexOf(': '); if (at <= 0) return null; headers[h.slice(0, at)] = h.slice(at + 2); }
    const ct = Object.keys(headers).find((k) => k.toLowerCase() === 'content-type');
    if (ct && /^multipart\/mixed/i.test(headers[ct])) { const inner = multipart(rest); if (!inner) return null; parts.push({ headers, changeset: inner }); continue; }
    const lines = rest.split('\r\n');
    const first = lines.shift();
    const rq = first.match(/^([A-Z]+) (\S+) (HTTP\/\d\.\d)$/);
    const rs = first.match(/^(HTTP\/\d\.\d) (\d{3}) ?(.*)$/);
    if (!rq && !rs) return null;
    const httpHeaders = {};
    while (lines.length && lines[0] !== '') { const h = lines.shift(); const at = h.indexOf(': '); if (at <= 0) return null; httpHeaders[h.slice(0, at)] = h.slice(at + 2); }
    lines.shift();
    parts.push({ headers, http: rq ? { method: rq[1], url: rq[2], version: rq[3] } : { version: rs[1], status: Number(rs[2]), reason: rs[3] }, httpHeaders, body: lines.join('\r\n') });
  }
  return { boundary: b, parts };
}
const asBatch = (s) => (/^--batch(response)?_/.test(s) ? multipart(s) : null);
function asJson(s) {
  if (!/^\s*[[{]/.test(s)) return null;
  try { const v = JSON.parse(s); return JSON.stringify(v) === s ? v : null; } catch { return null; }
}
// XML: element steps `Name[n]` (n = occurrence among same-name siblings) and attributes `@Name`.
function xmlPaths(s) {
  if (!/^\s*<[A-Za-z]/.test(s)) return null;
  const out = [];
  const stack = [{ steps: [], counts: {} }];
  const re = /<(\/?)([A-Za-z_][\w.-]*)([^>]*?)(\/?)>/g;
  let m;
  let last = 0;
  while ((m = re.exec(s))) {
    if (s.slice(last, m.index).trim()) return null;
    last = re.lastIndex;
    if (m[1]) { stack.pop(); continue; }
    const top = stack[stack.length - 1];
    const n = top.counts[m[2]] = (top.counts[m[2]] === undefined ? 0 : top.counts[m[2]] + 1);
    const steps = [...top.steps, `${m[2]}[${n}]`];
    out.push(steps);
    for (const a of m[3].matchAll(/([^\s=/>]+)\s*=\s*("[^"]*"|'[^']*')/g)) out.push([...steps, `@${a[1]}`]);
    if (!m[4]) stack.push({ steps, counts: {} });
  }
  return stack.length === 1 && !s.slice(last).trim() ? out : null;
}
function urlPaths(s) {
  const m = /^https:\/\/[^/?#]+(\/[^?#]*)\??([^#]*)$/.exec(s);
  if (!m || !/^https:\/\/[^/]+\//.test(s)) return null;
  const out = [['{url}', 'origin']];
  m[1].slice(1).split('/').forEach((_, i) => out.push(['{url}', 'path', i]));
  if (s.includes('?')) m[2].split('&').forEach((_, i) => out.push(['{url}', 'query', i]));
  return out;
}

// Every applicable node below `prefix`: the containers and leaves a mutation can change. Not applicable: a JSON text itself (its parsed
// document is the node), a batch's parsed document (the text is the node), a URL or an XML text itself (their parts are the nodes).
function paths(v, prefix, out = []) {
  if (typeof v === 'string') {
    const b = asBatch(v);
    if (b) {
      out.push(prefix);
      const inner = paths(b, [...prefix, '{batch}']);
      out.push(...inner.filter((p) => p.length > prefix.length + 1));
      return out;
    }
    const j = asJson(v);
    if (j !== null) { paths(j, [...prefix, '{json}'], out); return out; }
    const x = xmlPaths(v);
    if (x) { for (const p of x) out.push([...prefix, '{xml}', ...p]); return out; }
    const u = urlPaths(v);
    if (u) { for (const p of u) out.push([...prefix, ...p]); return out; }
  }
  out.push(prefix);
  if (Array.isArray(v)) v.forEach((x, i) => paths(x, [...prefix, i], out));
  else if (plain(v)) for (const k of Object.keys(v)) paths(v[k], [...prefix, k], out);
  return out;
}
const keyOf = (p) => p.map(seg).join('');
function counted(names) { const seen = {}; return names.map((w) => { seen[w] = seen[w] === undefined ? 0 : seen[w] + 1; return `${w}#${seen[w]}`; }); }
// A call the transport failed hands its caller an error, not an answer: what the caller can read of it is its message and its code (when
// the transport gave one), each a value of its own. The error as a whole is not a value a caller is handed otherwise.
const thrown = (error, prefix) => ['message', 'code'].filter((k) => error[k] !== undefined).map((k) => keyOf([...prefix, k]));

// Facts given twice: a column of one platform row (the same id column and GUID) in more than one answer, and the record's own projections of
// one fact (report titles and the navigation's titles, the language and the LCIDs, the app's and the navigation's equal names). Each is listed
// once more with `pair`, at its first place.
function rowPairs(answers) {
  const groups = new Map();
  answers.forEach(({ n, answer }) => {
    const visit = (v, at) => {
      if (Array.isArray(v)) { v.forEach((x, i) => visit(x, [...at, i])); return; }
      if (!plain(v)) return;
      for (const [idc, idv] of Object.entries(v)) {
        if (!/id$/.test(idc) || typeof idv !== 'string' || !WHOLE_UUID.test(idv)) continue;
        for (const [c, x] of Object.entries(v)) {
          if (c === idc || c.startsWith('@') || (x !== null && typeof x === 'object')) continue;
          const g = `${idc}=${idv.toLowerCase()} ${c}`;
          if (!groups.has(g)) groups.set(g, []);
          groups.get(g).push({ n, at: [...at, c] });
        }
      }
      for (const [c, x] of Object.entries(v)) if (x !== null && typeof x === 'object') visit(x, [...at, c]);
    };
    visit(answer, []);
  });
  return [...groups.values()].filter((places) => new Set(places.map((x) => x.n)).size > 1).map((places) => places[0]);
}
function recordPairs(line) {
  const m = line.kind === 'open' ? line.manifest : null;
  if (!m) return [];
  const out = [];
  const xt = [...String(m.sitemap.xml).matchAll(/<SubArea [^>]*>\s*<Titles>\s*<Title LCID="\d+" Title="([^"]*)" \/>/g)].map((x) => x[1]);
  (m.report.titles || []).forEach((tt, i) => { if (xt[i] === tt) out.push(['manifest', 'report', 'titles', i]); });
  if (typeof m.report.languageCode === 'number') out.push(['manifest', 'report', 'languageCode']);
  if (m.app.name === m.sitemap.name) out.push(['manifest', 'app', 'name']);
  if (m.app.uniqueName === m.sitemap.uniqueName) out.push(['manifest', 'app', 'uniqueName']);
  return out;
}

/** Every applicable path of the captured runs: `caps` are `{ key, record, firstEvents, rerunEvents }`, one per history. */
function coverageList(caps) {
  const all = [];
  const put = (h, boundary, call, keys, tag = '') => { for (const k of keys) all.push(`${h}\t${boundary}\t${call}\t${k}${tag}`); };
  for (const cap of caps) {
    const h = cap.key;
    const sfx = cap.record[0].manifest.app.uniqueName.slice(-8);
    const norm = (s) => String(s).split(sfx).join('<suffix>');
    const fe = cap.firstEvents;
    const answers = new Map(fe.filter((e) => e.t === 'answer').map((e) => [e.i, e]));
    const steps = fe.filter((e) => e.t === 'call' || e.t === 'note');
    const names = counted(steps.map((e) => norm(e.t === 'note' ? e.name : `${e.verb.toUpperCase()} ${site(e.url)}`)));
    steps.forEach((e, n) => {
      if (e.t === 'note') { put(h, 'note', names[n], paths(e.value, ['value']).map(keyOf)); return; }
      const b = WRITE.test(e.verb) ? 'request' : 'read-request';
      for (const root of ['url', 'body', 'options']) if (e[root] !== undefined) put(h, b, names[n], paths(e[root], [root]).map(keyOf));
      const a = answers.get(e.i);
      if (a && a.answer !== undefined) put(h, 'answer', names[n], paths(a.answer, ['answered', 'answer']).map(keyOf));
      if (a && a.error) put(h, 'answer', names[n], thrown(a.error, ['answered', 'error']));
    });
    const fa = steps.map((e, n) => ({ n, a: e.t === 'call' ? answers.get(e.i) : null })).filter((x) => x.a && x.a.answer).map((x) => ({ n: x.n, answer: x.a.answer }));
    for (const f of rowPairs(fa)) put(h, 'answer', names[f.n], [keyOf(['answered', 'answer', ...f.at])], '\tpair');
    if (h === 'h1') {
      const ra = new Map(fe.filter((e) => e.t === 'raw-answer').map((e) => [e.i, e]));
      const raws = fe.filter((e) => e.t === 'raw');
      const rn = counted(raws.map((e) => `${e.verb.toUpperCase()} ${site(e.url)}`));
      raws.forEach((e, n) => {
        for (const root of ['url', 'body', 'options']) if (e[root] !== undefined) put(h, 'raw-request', rn[n], paths(e[root], [root]).map(keyOf));
        const a = ra.get(e.i);
        if (a && a.answer !== undefined) put(h, 'raw-answer', rn[n], paths(a.answer, ['answered', 'answer']).map(keyOf));
      });
    }
    const re = cap.rerunEvents;
    const lines = re.find((e) => e.t === 'recover-lines').lines;
    const ln = counted(lines.map((l) => `${l.kind}${l.key ? `:${l.key}` : ''}`));
    lines.forEach((l, n) => {
      put(h, 'journal', ln[n], Object.keys(l).filter((k) => k !== 'sha256').flatMap((k) => paths(l[k], [k])).map(keyOf));
      put(h, 'journal', ln[n], recordPairs(l).map(keyOf), '\tpair');
    });
    const reads = re.filter((e) => e.t === 'read');
    const rdn = counted(reads.map((e) => norm(site(e.path))));
    reads.forEach((e, n) => put(h, 'read', rdn[n], e.error ? thrown(e.error, ['error']) : paths(e.answer, []).map(keyOf)));
    for (const f of rowPairs(reads.map((e, n) => ({ n, answer: e.answer })).filter((x) => x.answer))) put(h, 'read', rdn[f.n], [keyOf(f.at)], '\tpair');
    const sends = re.filter((e) => e.t === 'send');
    const sn = counted(sends.map((e) => norm(`${e.req.method} ${site(e.req.url)}`)));
    sends.forEach((e, n) => {
      put(h, 'send', sn[n], e.error ? thrown(e.error, ['error']) : paths(e.answer, []).map(keyOf));
      put(h, 'send-request', sn[n], Object.keys(e.req).flatMap((k) => paths(e.req[k], [k])).map(keyOf));
    });
  }
  return all;
}
/** The entry an executed cell covers. */
const coveredBy = (x) => `${x.h}\t${x.boundary}\t${x.call}\t${x.key}${x.op === 'pair' ? '\tpair' : ''}`;

module.exports = { coverageList, coveredBy };
