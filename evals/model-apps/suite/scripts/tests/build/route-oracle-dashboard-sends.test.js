'use strict'; // @test area=build layer=recorded kind=guard

// What every route recording's traffic must show about the plain dashboard publication, as a structure rather than a frozen catalogue:
// the build publishes or adds only a dashboard it created in that run, only once its create was answered with success and its saved layer
// was read back, sends that create exactly once (every physical attempt counts, answered or not), and never deletes it. A dashboard publish
// naming a dashboard the run did not create (a declared one) follows that dashboard's full read. `--check` proves each recording is
// reproducible; this proves what it may contain.
//
// A recording is JSONL: a header line, then events. A request is a `send` event and its answer the `answer` event with the same `call` and
// `attempt`; a body the recorder kept is { text, bytes, sha256 }, e.g.
//   {"ev":"send","call":12,"attempt":1,"method":"POST","url":"https://contoso.crm.dynamics.com/api/data/v9.0/systemforms?$select=formid","body":{"text":"{...\"type\":\"0\",...\"formid\":\"<id>\"}",...}}
//   {"ev":"answer","call":12,"attempt":1,"status":204,...}
// A send with no answer is a reset connection: it still counts as a physical send.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { recordingsDir, recordingsSkip } = require('../helpers/recordings-dir.js');

const skip = recordingsSkip('route-oracle');
const ORACLE = recordingsDir('route-oracle');

const lower = (s) => String(s || '').toLowerCase();
const textOf = (e) => (e.body && typeof e.body === 'object' ? e.body.text : e.body);
const pathOf = (e) => decodeURIComponent(String(e.url).replace(/^https?:\/\/[^/]+/, ''));

function exchanges(file) {
  const events = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(1).map((line) => JSON.parse(line));
  const sends = [];
  const byCall = new Map();
  for (const e of events) {
    if (e.ev === 'send') { const s = { method: e.method, path: pathOf(e), text: textOf(e), status: undefined }; sends.push(s); byCall.set(`${e.call}/${e.attempt}`, s); }
    else if (e.ev === 'answer' && byCall.has(`${e.call}/${e.attempt}`)) byCall.get(`${e.call}/${e.attempt}`).status = e.status;
  }
  return sends;
}

const dashboardCreateId = (s) => {
  if (s.method !== 'POST' || !/^\/api\/data\/v9\.0\/systemforms(\?|$)/i.test(s.path) || typeof s.text !== 'string') return null;
  let body;
  try { body = JSON.parse(s.text); } catch { return null; }
  return String(body.type) === '0' && body.formid ? lower(body.formid) : null;
};
const publishedDashboards = (s) => (s.method === 'POST' && /\/PublishXml$/.test(s.path) && typeof s.text === 'string'
  ? [...s.text.matchAll(/<dashboard>([^<]+)<\/dashboard>/g)].map((m) => lower(m[1])) : []);
const addedComponent = (s) => {
  if (s.method !== 'POST' || !/\/AddSolutionComponent$/.test(s.path) || typeof s.text !== 'string') return null;
  try { const b = JSON.parse(s.text); return b.ComponentType === 60 ? lower(b.ComponentId) : null; } catch { return null; }
};
const reads = (s, id, re) => s.method === 'GET' && lower(s.path).startsWith(`/api/data/v9.0/systemforms(${id})`) && re.test(s.path);
const SAVED = /\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)/;
const FULL = /\$select=formid,name,description,formxml,type,objecttypecode/;

function recordings() {
  const out = [];
  for (const op of fs.readdirSync(ORACLE).sort()) {
    if (!fs.statSync(path.join(ORACLE, op)).isDirectory()) continue;
    for (const f of fs.readdirSync(path.join(ORACLE, op)).filter((n) => n.endsWith('.jsonl')).sort()) out.push([`${op}/${f.replace(/\.jsonl$/, '')}`, exchanges(path.join(ORACLE, op, f))]);
  }
  return out;
}

test('every route recording publishes or adds only a dashboard it created and proved, creates it once and never deletes it', { skip }, () => {
  let settled = 0;
  for (const [name, sends] of recordings()) {
    const created = new Map();
    sends.forEach((s, i) => {
      const id = dashboardCreateId(s);
      if (!id) return;
      assert.ok(!created.has(id), `${name}: dashboard ${id} is created by one physical send`);
      created.set(id, i);
    });
    for (const [id, at] of created) {
      const ok = sends[at].status >= 200 && sends[at].status < 300;
      const touched = sends.map((s, i) => (publishedDashboards(s).includes(id) || addedComponent(s) === id ? i : -1)).filter((i) => i >= 0);
      assert.ok(touched.every((i) => i > at), `${name}: dashboard ${id} is published or added only after its create`);
      if (touched.length) {
        assert.ok(ok, `${name}: dashboard ${id} is published or added only when its create was answered with success`);
        assert.ok(sends.slice(at + 1, touched[0]).some((s) => reads(s, id, SAVED)), `${name}: dashboard ${id}'s saved layer is read back before its publish or add`);
        if (touched.some((i) => addedComponent(sends[i]) === id) && touched.some((i) => publishedDashboards(sends[i]).includes(id))) settled += 1;
      }
      assert.ok(!sends.some((s) => s.method === 'DELETE' && lower(s.path).startsWith(`/api/data/v9.0/systemforms(${id})`)), `${name}: dashboard ${id} is never deleted by the run that created it`);
    }
    sends.forEach((s, i) => {
      for (const id of publishedDashboards(s)) {
        if (created.has(id)) continue;
        assert.ok(sends.slice(0, i).some((r) => reads(r, id, FULL)), `${name}: dashboard ${id}, which the run did not create, is published only after its full read`);
      }
    });
  }
  // Not vacuous: some recording creates a plain dashboard and settles it (publish and add).
  assert.ok(settled > 0, 'no recording creates and settles a plain dashboard');
});
