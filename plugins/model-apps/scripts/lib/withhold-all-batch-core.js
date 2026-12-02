'use strict';
// How a withhold-all publication barrier (scripts/lib/publication-barrier.js `createWithholdAllBarrier`) reads a publish before it
// lets it go: ONE bounded reading, of a lone PublishXml and of each part of a `$batch` alike. It answers with what the publish
// names only when it is a publish this reads WHOLE; anything else is answered unread, and the barrier refuses it unsent with
// the kind's existing 409. Never a guess: a spelling a regular expression would miss (`<entity >name</entity>`, a CDATA name)
// is not a smaller set of names, it is a publish this cannot read.
//
// A ParameterXml is read by the gate's strict reader (engine/gates/publish-request.js `parameterTargets`, the subset the
// plugin's own writers send, its comment lists every refusal), within the gate's budget (`withinBudget`: 262,144 UTF-16 code
// units, 1,024 `<entity`/`<dashboard` openings), three elements deep and MAX_XML_ELEMENTS elements per screen, so no
// document is read past what that subset needs:
//   <importexportxml><entities><entity>contoso_task</entity></entities></importexportxml>   -> ['contoso_task']
//   <importexportxml><nodes/></importexportxml>                                             -> []  (publishes nothing)
//   <importexportxml><entities><entity >contoso_task</entity></entities></importexportxml>  -> null (unread)
//
// A teardown's default-view reset batch is PATCH parts only, and passes:
//   --batch_<id>
//   Content-Type: application/http
//
//   PATCH /api/data/v9.2/savedqueries(<id>) HTTP/1.1
// A batch is read whole or not at all (engine/codec/batch.js), within MAX_BATCH_TEXT and MAX_BATCH_PARTS. A part that is not a
// POST publishes nothing. A POST part is read by its address: another `$batch` inside, an address that cannot be read or a
// PublishAllXml (`$1/PublishAllXml` included) is unread; a PublishXml is read as above, its body the part's JSON.

const { readBatchRequest } = require('../../engine/codec/batch.js');
const { parameterTargets, withinBudget, textOf } = require('../../engine/gates/publish-request.js');
const { withheldAnswer } = require('../../engine/gates/publication-answers.js');
const { pinPathReader, isBatchPath, headerValue } = require('./publication-pin-screen-core.js');
const { takePorts } = require('../../engine/support/required-ports.js');

// The most text a withhold-all barrier reads as a batch, in UTF-16 code units, checked before the text is split into lines.
// A budget for the batches a teardown sends (the largest in the committed teardown recordings is under 20,000), not a limit
// the service sets.
const MAX_BATCH_TEXT = 8 * 1024 * 1024;
// The most requests one batch may carry: the SDK's own bound on a change set (scripts/lib/managed-create-batch.js MAX_BATCH_PARTS),
// which is the service's limit of 1,000 requests per batch
// (https://learn.microsoft.com/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api).
const MAX_BATCH_PARTS = 1000;
// The most XML elements one screen walks — a lone PublishXml, or every PublishXml part of one batch together — counted as
// openings (a `<` not followed by `/`: comments, CDATA and declarations count too) in one linear pass BEFORE the strict reader
// walks any of them, so the work a screen may spend is bounded by its input's element count, not only by its length. A
// teardown's reset publish names a few tables (two openings in the committed recordings); 2,048 is room for the 1,024 names
// a screen may carry (withinBudget).
const MAX_XML_ELEMENTS = 2048;

// The openings of `xml` (see MAX_XML_ELEMENTS), counted only up to `limit`: past it, Infinity.
function openingsOf(xml, limit) {
  let n = 0;
  for (let at = xml.indexOf('<'); at !== -1; at = xml.indexOf('<', at + 1)) {
    if (xml.charCodeAt(at + 1) !== 0x2F && (n += 1) > limit) return Infinity;
  }
  return n;
}

/**
 * The complete target set of one PublishXml body (`account`, `dashboard <id>`), or null when it is not read whole.
 * @param {*} body the request body as text
 * @param {{ left: number }} budget the XML elements this screen may still walk (MAX_XML_ELEMENTS), spent here
 * @returns {string[]|null}
 */
function publishTargetsOf(body, budget) {
  if (typeof body !== 'string' || !withinBudget(body)) return null;
  let xml;
  try {
    xml = JSON.parse(body).ParameterXml;
  } catch {
    return null;
  }
  if (typeof xml !== 'string' || !withinBudget(xml)) return null;
  const n = openingsOf(xml, budget.left);
  if (n > budget.left) return null;
  budget.left -= n;
  return parameterTargets(xml);
}

/**
 * One withhold-all screen over a taken `url` port (engine/ports/url.js): the parser a batch part's address is read with, as the
 * create pin reads one (engine/gates/publication-pin-screen.js pinPathReader). A screen holds no record; it is made once per host
 * so that the port is read once, here, before anything else.
 * @param {{ url: { parse(text: string, base?: string): object | null } }} ports
 * @throws {TypeError & { code: 'PORT_MISSING' }} when the port is absent, before anything is read
 */
function makeWithholdAllBatch(ports) {
  const { url } = takePorts('makeWithholdAllBatch', ports, { url: ['parse'] });
  const pinPathOf = pinPathReader(url);

  /**
   * @param {string|null} text the batch body, or null when it could not be read as text
   * @param {string|undefined} contentType the request's Content-Type header, which declares the batch's boundary
   * @param {{ isPublishAll(path: string): boolean, isPublishXml(path: string): boolean, withhold(targets: string[]): string[] }} kinds
   *   the barrier's own reading of a publish address, and its withholding of the targets one part names (it records each as
   *   skipped and answers the names it withholds)
   * @returns {{ pass: true } | { named: string[] }} send it as it came, or refuse it as a batch that publishes `named` — none
   *   named when the batch publishes everything or could not be read, so the refusal's slot stays empty (the gate admits a batch
   *   refusal in that one template only: engine/gates/leave-loop.js WITHHELD)
   */
  function readWithheldAllBatch(text, contentType, { isPublishAll, isPublishXml, withhold }) {
    const unknown = { named: [] };
    if (typeof text !== 'string' || text.length > MAX_BATCH_TEXT) return unknown;
    const batch = readBatchRequest(text, contentType);
    if (batch.problem || batch.operations.length > MAX_BATCH_PARTS) return unknown;
    const named = [];
    const budget = { left: MAX_XML_ELEMENTS };
    for (const op of batch.operations) {
      if (String(op.method || '').toUpperCase() !== 'POST') continue;
      const target = pinPathOf(op.target);
      if (target === undefined || isBatchPath(target) || isPublishAll(target)) return unknown;
      if (!isPublishXml(target)) continue;
      const targets = publishTargetsOf(op.body, budget);
      if (targets === null) return unknown;
      for (const name of withhold(targets)) if (!named.includes(name)) named.push(name);
    }
    return named.length ? { named } : { pass: true };
  }

  /**
   * The withhold-all barrier's screen of a PublishXml or a `$batch` (its body read as the gate reads it, publish-request.js
   * `textOf`): { req } to send it as it came, or { answer } — the kind's own 409, the same text the gate reconstructs
   * (engine/gates/leave-loop.js WITHHELD) — and, for a PublishXml that names targets, the evidenced whole cut with `hit`.
   * @param {{ body?: *, headers?: object }} req
   * @param {boolean} batch whether the request is a `$batch` (else a PublishXml)
   * @param {() => string[]} all the barrier's names of what it withholds now, each recorded as skipped (an unread PublishXml's slot)
   * @param {object} kinds as readWithheldAllBatch takes them
   */
  function screenWithheldAll(req, batch, all, kinds) {
    const text = textOf(req && req.body);
    if (batch) {
      const read = readWithheldAllBatch(text, headerValue(req && req.headers, 'content-type'), kinds);
      if (read.pass) return { req };
      return { answer: withheldAnswer(false, `a batch that publishes ${read.named.join(', ')} was not sent: the publish of those tables is withheld in this run`) };
    }
    const targets = publishTargetsOf(text, { left: MAX_XML_ELEMENTS });
    if (targets === null) return { answer: withheldAnswer(false, `a publish request that could not be read was not sent: the publish of ${all().join(', ')} is withheld in this run`) };
    return targets.length ? { answer: withheldAnswer(true), hit: kinds.withhold(targets) } : { req };
  }

  return Object.freeze({ screenWithheldAll });
}

module.exports = { makeWithholdAllBatch, MAX_BATCH_TEXT, MAX_BATCH_PARTS, MAX_XML_ELEMENTS };