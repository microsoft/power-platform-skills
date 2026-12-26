'use strict';
// What a kept run did to the service, judged from the service's own side (helpers/strict-page-boundaries.js keeps the world the fake service
// is made of and notes each request, its raw answer and the service's state around it, before the child digests, kills or loses anything),
// and the page-create record judged against what was really sent. The child's own summary is never the evidence here: it cannot see an
// update, a turn or a publish, and a 200 batch can still roll back.
//
// Service notes (main process, main thread), joined by the service's own request number - overlapping requests are never matched by time:
//   ["o","svc","request",24,"postRaw","https://contoso.crm.dynamics.com/api/data/v9.0/$batch","{\"Content-Type\":\"multipart/mixed;boundary=batch_…\"}",{"text":"…"}]
//   ["o","svc","state",24,"{\"projects\":[[id,name,version]…],\"files\":[…],\"messages\":[…],\"published\":[…],\"publishedPages\":[…],\"app\":{…}}"]
//   ["o","svc","answer",24,200,"{}",{"text":"--batchresponse_…"}]          ["o","svc","error",24,"<message>"]
// The state note right after a request is the state before the service handled it; the one after its answer or error is the state after.
// A process that is killed or interrupted writes no exit state, so the run's end state is its last state note.
//
// A $batch request (OData JSON batch over multipart/mixed; https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api)
// holds one change set of `application/http` parts, each with its Content-ID, request line, headers, a blank line and a body:
//   --changeset_…\r?\nContent-Type: application/http\nContent-Transfer-Encoding: binary\nContent-ID: 1\n\n
//   POST https://contoso.crm.dynamics.com/api/data/v9.0/uxagentprojects HTTP/1.1\n<headers>\n\n{"name":"Accounts","uxagentprojectid":"07e3…"}
// and its answer one part per request, by the same Content-ID, with its own status line (`HTTP/1.1 204 No Content`). A failed part rolls the
// whole change set back, so the outer 200 alone says nothing.
const fs = require('node:fs');
const path = require('node:path');

const WRITE = (method) => method !== 'GET';
const methodOf = (fn) => String(fn).replace(/Raw$/, '').toUpperCase();
const textOf = (body) => (!body ? null : typeof body.text === 'string' ? body.text : typeof body.base64 === 'string' ? Buffer.from(body.base64, 'base64').toString('utf8') : typeof body.json === 'string' ? body.json : null);
const parseState = (s) => { try { return JSON.parse(s); } catch { return null; } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The service's side of one run: its requests by number, each with its state before and after, and its start, exit and end states. */
function serviceOf(run) {
  const seq = (run.observe && run.observe.main && run.observe.main['0']) || [];
  const requests = new Map();
  const order = [];
  let start = null;
  let exit = null;
  let last = null;
  for (const e of seq) {
    if (e[0] !== 'o' || e[1] !== 'svc') continue;
    const [, , what, id] = e;
    if (what === 'state') {
      const state = parseState(e[4]);
      last = state;
      if (id === 'start') start = state;
      else if (id === 'exit') exit = state;
      else if (requests.has(id)) { const r = requests.get(id); if (r.before === undefined) r.before = state; else r.after = state; }
      continue;
    }
    if (what === 'request') {
      const r = { id, fn: e[4], method: methodOf(e[4]), url: e[5], headers: e[6], body: e[7], answer: null, error: null, before: undefined, after: undefined };
      requests.set(id, r);
      order.push(r);
    } else if (what === 'answer' && requests.has(id)) requests.get(id).answer = { status: e[4], headers: e[5], body: e[6] };
    else if (what === 'error' && requests.has(id)) requests.get(id).error = e[4];
  }
  return { requests, order, start, exit, end: exit || last, present: start !== null };
}

// The parts of a multipart batch text, each { contentId, method, url, json } (json: the parsed body, or null when it is not JSON).
function batchParts(text) {
  if (typeof text !== 'string') return [];
  const parts = [];
  for (const chunk of text.split(/\r?\n--changeset[^\r\n]*/).slice(1)) {
    const lines = chunk.split(/\r?\n/);
    const id = lines.find((l) => /^Content-ID:/i.test(l));
    const at = lines.findIndex((l) => /^(GET|POST|PATCH|PUT|DELETE) \S+ HTTP\/1\.1$/.test(l));
    if (at < 0) continue;
    const [method, url] = lines[at].split(' ');
    const blank = lines.indexOf('', at);
    const body = blank < 0 ? '' : lines.slice(blank + 1).join('\n').trim();
    let json = null;
    try { json = body ? JSON.parse(body) : null; } catch { json = null; }
    parts.push({ contentId: id ? id.split(':')[1].trim() : null, method, url, json });
  }
  return parts;
}
// The ids of the pages one batch creates: every `POST …/uxagentprojects` part's own `uxagentprojectid`.
const createsOf = (parts) => parts.filter((p) => p.method === 'POST' && /\/uxagentprojects$/.test(new URL(p.url).pathname)).map((p) => (p.json && typeof p.json.uxagentprojectid === 'string' ? p.json.uxagentprojectid.toLowerCase() : null));
// A batch answer's inner parts, each { contentId, status }.
function answerParts(text) {
  if (typeof text !== 'string') return [];
  return text.split(/\r?\n--changesetresponse[^\r\n]*/).slice(1).map((chunk) => {
    const id = /^Content-ID:\s*(\S+)/im.exec(chunk);
    const status = /^HTTP\/1\.1 (\d{3})/m.exec(chunk);
    return { contentId: id ? id[1] : null, status: status ? Number(status[1]) : null };
  }).filter((p) => p.status !== null);
}
const isBatch = (r) => r.method === 'POST' && /\/\$batch$/.test(new URL(r.url).pathname);
const ok2xx = (s) => typeof s === 'number' && s >= 200 && s < 300;

// What a write must change in the service, by what it is: a batch that creates a page adds that project; any other batch changes a file
// or a project; a publish publishes; a site map or app-component change changes the app; a turn adds a message.
function effectOf(r, before, after) {
  if (!before || !after) return 'no state around the request';
  const path_ = new URL(r.url).pathname;
  if (isBatch(r)) {
    const creates = createsOf(batchParts(textOf(r.body)));
    if (creates.length) {
      const had = new Set(before.projects.map((p) => String(p[0]).toLowerCase()));
      const has = new Set(after.projects.map((p) => String(p[0]).toLowerCase()));
      return creates.every((id) => id && !had.has(id) && has.has(id)) ? null : 'the page the batch creates is not in the service after it';
    }
    return same(before.files, after.files) && same(before.projects, after.projects) ? 'the batch changed no file and no project' : null;
  }
  if (/\/PublishXml$/.test(path_)) return same([before.published, before.publishedPages, before.app], [after.published, after.publishedPages, after.app]) ? 'the publish published nothing' : null;
  if (/\/sitemaps\(/.test(path_) || /\/AddAppComponents$/.test(path_) || /\/appmodules/.test(path_)) return same(before.app, after.app) ? 'the app is unchanged' : null;
  if (/\/agentconversationmessages/.test(path_)) return after.messages.length > before.messages.length ? null : 'no message was added';
  return same(before, after) ? 'the service is unchanged' : null;
}

const traced = (run) => run.traces.main || [];

// The body of a request as the ordered trace writes it (page-upload-rerun-child.js asText), rebuilt from the attempt the child appended:
//   { "method": "POST", "url": "...", "headers": {...}, "body": "<text>" | { "base64": "..." } | <JSON value> | null }
function asText(body) {
  if (body === null || body === undefined) return { none: true };
  if (typeof body === 'string') return { text: body };
  if (body && typeof body === 'object' && Object.keys(body).length === 1 && typeof body.base64 === 'string') {
    const raw = Buffer.from(body.base64, 'base64');
    const text = raw.toString('utf8');
    return Buffer.from(text, 'utf8').equals(raw) ? { text } : { base64: body.base64 };
  }
  return { json: JSON.stringify(body) };
}

/** The requests a run made, three ways and the service's fourth: the same, in order; and each answer the trace saw is the service's. */
function prefix(sc, run, { P, side }) {
  const out = [];
  const R = (id, event, why) => out.push(P.reject(id, { event, side, why }));
  const svc = serviceOf(run);
  const sent = traced(run).filter((e) => e[2] === 'dispatch');
  const attempts = run.attempts || [];
  const logged = (run.log && run.log.requests) || [];
  // A run interrupted at its first write is stopped as it hands the write over (page-upload-rerun-child.js), so the service never sees that
  // one request: it is dispatched, attempted and logged, and served one fewer.
  const unserved = sc.sigintAtWrite ? 1 : 0;
  if (P.on('prefix.counts') && !(sent.length === attempts.length && attempts.length === logged.length && (!svc.present || logged.length === svc.order.length + unserved))) {
    R('prefix.counts', JSON.stringify([sent.length, attempts.length, logged.length, svc.order.length]), 'dispatched, attempted, logged and served differ in number');
  }
  if (P.on('prefix.bytes')) {
    for (let i = 0; i < Math.min(sent.length, attempts.length); i += 1) {
      const [, , , method, url, headers, body] = sent[i];
      const a = attempts[i];
      const pathOf = new URL(a.url).pathname.replace(/^\/api\/data\/v[0-9.]+/, '');
      if (method !== a.method || url !== a.url || headers !== JSON.stringify(a.headers) || body !== JSON.stringify(asText(a.body)) || logged[i] !== `${a.method} ${pathOf}`) {
        R('prefix.bytes', JSON.stringify(sent[i]).slice(0, 400), `request ${i + 1} differs between the trace, the attempts and the log`); break;
      }
    }
  }
  if (P.on('prefix.join')) {
    // Each dispatch is the service's next request (same method and URL), and each answer the trace saw is that request's own answer.
    const t = traced(run);
    let k = 0;
    const joined = [];
    for (const e of t) {
      if (e[2] === 'dispatch') {
        const r = svc.order[k];
        k += 1;
        const interrupted = !r && unserved && k === svc.order.length + 1 && t[t.indexOf(e) + 1] && t[t.indexOf(e) + 1][2] === 'sigint';
        if (interrupted) continue;
        if (!r || r.method !== e[3] || r.url !== e[4]) { R('prefix.join', JSON.stringify(e).slice(0, 400), `dispatch ${k} is not the service's request ${k}`); return out; }
        joined.push(r);
      } else if (e[2] === 'answer') {
        const r = joined.find((x) => !x.seen && x.answer && x.answer.status === e[3]);
        if (!r) { R('prefix.join', JSON.stringify(e).slice(0, 400), 'an answer the service never gave to a request of this run'); return out; }
        r.seen = true;
      }
    }
  }
  return out;
}

/**
 * The run ended as its case says, and its cut is what the service shows: killed right after the declared write was answered and applied,
 * its answer lost after it was applied, interrupted at an unsent write, or a normal end. `run.result.exit` is the process's own exit.
 */
function terminal(sc, run, { P, side }) {
  const out = [];
  const R = (id, event, why) => out.push(P.reject(id, { event, side, why }));
  const t = traced(run);
  const at = (kind) => t.findIndex((e) => e[2] === kind);
  const writesBefore = (k) => t.slice(0, k).filter((e) => e[2] === 'dispatch' && WRITE(e[3])).length;
  const last = (k) => t.slice(0, k).reverse().find((e) => e[2] === 'dispatch' || e[2] === 'answer');
  const terminals = t.filter((e) => ['kill', 'lost', 'sigint'].includes(e[2]));
  const svc = serviceOf(run);
  const writes = svc.order.filter((r) => WRITE(r.method));
  const cutAt = sc.killAfterWrite || sc.loseAnswerAtWrite || 0;
  if (P.on('term.cut')) {
    let bad = null;
    if (sc.killAfterWrite) {
      const k = at('kill');
      if (k < 0 || t[k][3] !== sc.killAfterWrite || writesBefore(k) !== sc.killAfterWrite || !last(k) || last(k)[2] !== 'answer' || at('end') >= 0) bad = `not killed right after write ${sc.killAfterWrite} was answered`;
    } else if (sc.sigintAtWrite) {
      const k = at('sigint');
      if (k < 0 || writesBefore(k) !== 1 || !last(k) || last(k)[2] !== 'dispatch' || t.slice(k + 1).some((e) => e[2] === 'dispatch' || e[2] === 'answer')) bad = 'not interrupted at the first write, unsent';
    } else if (sc.loseAnswerAtWrite) {
      const k = at('lost');
      if (k < 0 || t[k][3] !== sc.loseAnswerAtWrite || writesBefore(k) !== sc.loseAnswerAtWrite || !last(k) || last(k)[2] !== 'answer' || at('end') < 0) bad = `the answer of write ${sc.loseAnswerAtWrite} not lost after it was applied`;
    } else if (terminals.length || at('end') < 0 || at('exit') < 0) bad = 'no normal end';
    if (!bad && terminals.length > 1) bad = 'more than one cut';
    if (bad) R('term.cut', JSON.stringify(terminals[0] || t[t.length - 1] || null), bad);
  }
  if (cutAt) {
    const w = writes[cutAt - 1];
    const event = w ? `svc request ${w.id} ${w.method} ${w.url}` : `write ${cutAt}`;
    if (P.on('term.outer') && !(w && w.answer && ok2xx(w.answer.status))) R('term.outer', event, `write ${cutAt} was not answered with success by the service`);
    else if (P.on('term.inner') && w && isBatch(w) && !(() => { const parts = answerParts(textOf(w.answer && w.answer.body)); return parts.length > 0 && parts.every((p) => ok2xx(p.status)); })()) R('term.inner', event, `a part of batch write ${cutAt} failed, so the change set rolled back`);
    else if (P.on('term.effect') && w) { const why = effectOf(w, w.before, w.after); if (why) R('term.effect', event, `write ${cutAt}: ${why}`); }
  }
  if (sc.sigintAtWrite && P.on('term.unsent')) {
    // The interrupted write was attempted and never applied: the service served no write at all, and ends in the state it started in.
    const w = writes[0];
    if (w || !svc.present || !same(svc.end, svc.start)) R('term.unsent', w ? `svc request ${w.id} ${w.method} ${w.url}` : 'svc end', 'the interrupted write reached the service or the service changed');
  }
  if (P.on('term.exit')) {
    const end = t.find((e) => e[2] === 'end');
    if (end && run.result.exit.signal === null && end[3] !== run.result.exit.status) R('term.exit', JSON.stringify(end), `ended ${end[3]} and exited ${run.result.exit.status}`);
  }
  return out;
}

const fileOf = (run, rel) => { const f = path.join(run.dir, 'snapshot', ...rel.split('/')); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null; };
const recordFiles = (run) => run.result.files.filter((f) => f.startsWith('config/model-apps/page-create/') && f !== 'config/model-apps/page-create/');

/**
 * The record a candidate made, byte for byte, against what was really sent: the page id the batch's own create part carries (one, the same
 * in every retry of the batch), the one beforeSend the create made with that id, the record at the first batch with exactly the expected
 * bytes, and at the end the same bytes kept - unless the page was then placed by that id, or the service refused the batch before applying
 * any of it. A run with no create, or a route that keeps no record, leaves none. `ledger`: the run's strict-page-attribution.js ledger.
 */
function recordContents(sc, run, { P, side, eligible, ledger, record }) {
  const out = [];
  const R = (id, why, extra) => out.push(P.reject(id, { event: extra && extra.event ? extra.event : 'record', side, why, ...extra }));
  const svc = serviceOf(run);
  // What was sent is what the run handed over (page-upload-rerun-child.js appends each attempt: { method, url, headers, body: "<text>" |
  // { base64 } | <JSON> | null }), the interrupted write included; each is joined to the service's request at its place (prefix.join holds).
  const attemptText = (b) => (typeof b === 'string' ? b : b && typeof b.base64 === 'string' ? Buffer.from(b.base64, 'base64').toString('utf8') : null);
  const batches = (run.attempts || []).map((a, i) => ({ method: a.method, url: a.url, text: attemptText(a.body), served: svc.order[i] || null })).filter(isBatch);
  const creates = batches.map((b) => createsOf(batchParts(b.text)));
  const created = [...new Set(creates.flat())];
  const callbacks = eligible ? ledger.callbacks : [];
  const first = run.result.recordsAtFirstBatch;
  const files = recordFiles(run);
  const fresh = eligible && created.length > 0;
  if (!fresh) {
    if (P.on('rec.none') && (callbacks.length || (first && first.length) || files.length)) R('rec.none', 'a record made, kept or called for where no fresh eligible create was sent', { files });
    return out;
  }
  if (P.on('rec.presence') && (callbacks.length === 0 || !first || first.length === 0)) { R('rec.presence', 'a fresh eligible create was sent with no beforeSend or no record at its first batch', { event: 'batch 1' }); return out; }
  if (P.on('rec.cardinality') && !(created.length === 1 && created[0] && creates.every((c) => c.length === 1) && callbacks.length === 1)) {
    R('rec.cardinality', `${created.length} created id(s) over ${batches.length} batch(es), ${callbacks.length} beforeSend call(s)`, { event: 'batch 1' });
    return out;
  }
  const pageId = created[0];
  const [id, sent] = callbacks[0] || [];
  const given = id && id[0] === 's' ? id[1].toLowerCase() : null;
  const firstText = first && first[0] ? first[0].text : null;
  let firstId = null;
  try { firstId = firstText ? String(JSON.parse(firstText).pageId).toLowerCase() : null; } catch { firstId = null; }
  if (P.on('rec.mime-id') && !(given === pageId && (firstId === null || firstId === pageId))) { R('rec.mime-id', `the record names ${given || firstId}, the batch creates ${pageId}`, { event: 'batch 1' }); return out; }
  const text = record.text(pageId);
  if (P.on('rec.first-batch')) {
    const hash = ((sent && sent[0] === 'o' && sent[3]) || []).find((k) => k[0] === 'sourceSha256');
    const codeHash = /"sourceSha256": "([0-9a-f]{64})"/.exec(text);
    if (!hash || !codeHash || hash[2][1] !== codeHash[1] || !same(first, [{ name: `${record.key}.json`, text }])) { R('rec.first-batch', 'the record at the first batch is not the one minted from what was sent', { event: 'recordsAtFirstBatch' }); return out; }
  }
  const app = (svc.end && svc.end.app) || null;
  const placed = Boolean(app && String(app.xml || '').toLowerCase().includes(`genpageid="${pageId}"`));
  const refused = batches.every((b) => b.served && b.served.answer && b.served.answer.status === 400) && svc.end && batches[0].served.before && same(svc.end.projects, batches[0].served.before.projects);
  const retained = !(placed || refused);
  const left = fileOf(run, `config/model-apps/page-create/${record.key}.json`);
  if (P.on('rec.retained')) {
    if (files.some((f) => !f.startsWith(`config/model-apps/page-create/${record.key}.json `))) R('rec.retained', 'another file in the record folder', { files, event: 'snapshot' });
    else if (retained && left !== text) R('rec.retained', left === null ? 'the record of a page sent and not placed was not kept' : 'the kept record is not the one minted', { event: 'snapshot' });
    else if (!retained && left !== null) R('rec.retained', 'a record kept after its page was placed or refused', { event: 'snapshot' });
  }
  return out;
}

module.exports = { serviceOf, batchParts, createsOf, answerParts, effectOf, prefix, terminal, recordContents, asText, isBatch };
