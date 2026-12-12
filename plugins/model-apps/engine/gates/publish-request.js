'use strict';
// The gate's own reading of a request as a publish: whether it is one, whether it is the one kind the publication barrier
// may trim (a PublishXml), and the complete target set it publishes. The explicit dispatch facets
// (engine/gates/dispatch-facets.js) decide a permit and check what leaves with THIS reading, never with a reader the host
// hands in: a host reader runs host code, and a publish started from inside it could reach the permit first, or answer
// for bytes other than the ones that leave.
//
// The patterns and parameterTargets are copied from host/publication-barrier.js (isPublish, permitTargets, parameterTargets),
// so the gate reads a publish as the ambient barrier does; scripts/tests/gate-pairs-dispatch.test.js checks that the
// barrier's source still spells them so and that, over a corpus, every request the barrier reads as a publish this reads
// as one with the same targets. Where the two could differ this is the stricter: a URL it cannot read as one absolute
// path, or a body of bytes that is not UTF-8, is a publish whose targets are unknown (null), so a permit refuses it.
//
// The publish actions (see https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/publishxml):
//   POST https://contoso.crm.dynamics.com/api/data/v9.2/PublishXml                            { "ParameterXml": "<importexportxml>...</importexportxml>" }
//   POST https://contoso.crm.dynamics.com/api/data/v9.2/Microsoft.Dynamics.CRM.PublishAllXml  {}
//   POST https://contoso.crm.dynamics.com/api/data/v9.2/$batch                                 a change set whose text names PublishXml

const { readXmlElements } = require('../codec/strict-xml.js');
const { decodeUtf8, UTF8_MODES } = require('../support/utf8.js');
const { tableKey, dashboardKey } = require('./publication-answers.js');

const PUBLISH_XML = /\/(?:Microsoft\.Dynamics\.CRM\.)?PublishXml$/i;
const PUBLISH_ALL_XML = /\/(?:Microsoft\.Dynamics\.CRM\.)?PublishAllXml$/i;
const BATCH = /\/\$batch$/i;
// The two target lists of a ParameterXml and the one kind of leaf each holds (names compared lowercased).
const TARGET_LISTS = Object.freeze({ entities: 'entity', dashboards: 'dashboard' });

// The complete publish target set of one ParameterXml, or null when it is not one read whole: host/publication-barrier.js
// parameterTargets, copied as it is (its comment there lists the subset read and every refusal).
function parameterTargets(xml) {
  // A ParameterXml nests three deep at most (importexportxml / entities / entity): anything deeper is not read.
  const read = readXmlElements(xml, () => true, { spans: true, maxDepth: 3 });
  if (!read.ok) return null;
  const els = read.elements.slice().sort((a, b) => a.start - b.start);
  const root = els[0];
  if (!root || root.path !== '' || xml.slice(0, root.start).trim() || xml.slice(root.end).trim()) return null;
  const childPath = (e) => (e.path ? `${e.path}/${e.name}` : e.name);
  const selfClosing = (e) => xml.charCodeAt(e.end - 2) === 0x2F && xml.charCodeAt(e.end - 1) === 0x3E;
  // A paired element's content, between `<name>` and `</name>` written exactly so; null for any other spelling.
  const inner = (e) => {
    const open = `<${e.name}>`;
    const close = `</${e.name}>`;
    if (!xml.startsWith(open, e.start) || xml.slice(e.end - close.length, e.end) !== close) return null;
    return { from: e.start + open.length, to: e.end - close.length };
  };
  // The text directly in `e` (its children cut out) is white space only: no text, comment, CDATA or reference.
  const onlySpaceAround = (e, kids) => {
    const box = inner(e);
    if (!box) return false;
    let at = box.from;
    for (const k of kids) {
      if (xml.slice(at, k.start).trim()) return false;
      at = k.end;
    }
    return !xml.slice(at, box.to).trim();
  };
  // Only elements from `e` (in start order) to its end can pass this test, so only they are read: reading all for each list was quadratic.
  const index = new Map(els.map((k, i) => [k, i]));
  const within = (e) => { let to = index.get(e) + 1; while (to < els.length && els[to].start < e.end) to += 1; return els.slice(index.get(e) + 1, to); };
  const childrenOf = (e) => within(e).filter((k) => k.path === childPath(e) && k.start > e.start && k.end <= e.end);
  for (const e of els) {
    if (e.name.includes(':') || Object.keys(e.attrs).length) return null;
  }
  if (root.name.toLowerCase() !== 'importexportxml') return null;
  const targets = new Set();
  if (selfClosing(root)) return els.length === 1 ? [...targets] : null;
  const top = childrenOf(root);
  if (!onlySpaceAround(root, top)) return null;
  for (const list of top) {
    const leafName = TARGET_LISTS[list.name.toLowerCase()];
    // A target leaf straight under the root, outside its list, is not read - in any spelling, empty or not.
    if (Object.values(TARGET_LISTS).includes(list.name.toLowerCase())) return null;
    const leaves = childrenOf(list);
    if (selfClosing(list)) continue;
    if (!onlySpaceAround(list, leaves)) return null;
    if (!leaves.length) continue;
    // A leaf in a container that is not its list (`<appmodules><appmodule>...`), or in the other list.
    if (!leafName) return null;
    for (const leaf of leaves) {
      if (leaf.name.toLowerCase() !== leafName || selfClosing(leaf)) return null;
      const box = inner(leaf);
      if (!box) return null;
      const text = xml.slice(box.from, box.to);
      // A leaf's text is a name or an id and nothing else: a comment, CDATA section or reference inside it is not read.
      if (/[<&]/.test(text)) return null;
      if (leafName === 'entity') {
        const t = tableKey(text);
        if (!t) return null;
        targets.add(t);
      } else {
        const d = dashboardKey(text);
        if (!d) return null;
        targets.add(`dashboard ${d}`);
      }
    }
  }
  return [...targets];
}

// The path of an absolute URL, cut at its query or fragment:
//   https://contoso.crm.dynamics.com/api/data/v9.2/PublishXml?x=1  ->  /api/data/v9.2/PublishXml
// Null for anything this does not read as exactly one path: not text, not absolute (a scheme and an authority), or a path
// holding a backslash, a percent escape, white space, a control character or a dot segment - each a spelling a URL
// parser could resolve to another path than the text shows (`/api/x/../PublishXml`, `/PublishXml%2F`).
function pathOf(url) {
  if (typeof url !== 'string') return null;
  const origin = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#\\]*/.exec(url);
  if (!origin) return null;
  const rest = url.slice(origin[0].length);
  const cut = rest.search(/[?#]/);
  const path = cut === -1 ? rest : rest.slice(0, cut);
  if (/[\\%\s\u0000-\u001f\u007f]/.test(path)) return null;
  if (path.split('/').some((s) => s === '.' || s === '..')) return null;
  return path || '/';
}

// A body as text: text as it is, bytes as UTF-8 (null when they are not UTF-8), no body as '', anything else null. A
// leading byte order mark is kept (U+FEFF), as the barrier's Buffer#toString keeps it, so a body with one reads as it
// reads there - not as JSON.
function textOf(body) {
  if (typeof body === 'string') return body;
  if (body === null || body === undefined) return '';
  if (typeof body === 'object' && ArrayBuffer.isView(body)) return decodeUtf8(body, UTF8_MODES.FATAL_KEEP_BOM);
  return null;
}

// The budget the explicit route reads a PublishXml within, checked on the body's text BEFORE anything parses it - this
// module's classify, the barrier's screen (host/publication-barrier.js screenPublish) and a trim (publish-trim.js trimCut)
// - and again on the ParameterXml it carries, before the barrier is asked. Past it the facets refuse the publish, held or
// not, nothing sent, rather than let a parser or the barrier's expressions run over input of any size. What counts:
//   - size: the text's length in UTF-16 code units (JavaScript's String#length), at most 262,144; for bytes, their
//     UTF-8 reading. The whole body counts - the JSON wrapper, its other keys and white space - not only the XML;
//   - openings: each case-insensitive match of the prefix `<entity` or `<dashboard`, at most 1,024 - so the list element
//     `<dashboards>` counts too (`<entities>` does not match), and so does an element whose text is not a name. On the raw
//     body a JSON escape (`\u003centity>`) is not a match; it is once the ParameterXml is parsed, so it is counted then.
// These are budgets for the publishes a build generates, not a limit the service sets: the largest PublishXml body in the
// committed recordings (evals/model-apps/engine/recordings/route-oracle/teardown) is 138 code units with two openings, and 1,024 is
// the most names a screen's decision may carry (leave-loop.js MAX_HIT).
const PUBLISH_TEXT_BUDGET = 262144;
const PUBLISH_OPENING_BUDGET = 1024;
function withinBudget(text) {
  if (typeof text !== 'string' || text.length > PUBLISH_TEXT_BUDGET) return false;
  const lower = text.toLowerCase();
  let n = 0;
  for (const open of ['<entity', '<dashboard']) {
    for (let at = lower.indexOf(open); at !== -1; at = lower.indexOf(open, at + open.length)) if ((n += 1) > PUBLISH_OPENING_BUDGET) return false;
  }
  return true;
}

/**
 * The gate's reading of a request (its method as admitted, uppercased; its URL; its body as it leaves): { publish, xml,
 * targets }, frozen. `publish`: it is a publish (host/publication-barrier.js isPublish, with an unreadable URL a publish too);
 * `xml`: it is a POST to PublishXml, the one request the barrier may trim; `targets`: its complete target set
 * (`account`, `dashboard <id>`) when it is a PublishXml read whole, otherwise null. A PublishXml past the budget
 * (withinBudget) is not parsed at all: it reads { publish, xml, targets: null, over: true }, which the facets refuse.
 */
function classify(method, url, body) {
  if (method !== 'POST') return Object.freeze({ publish: false, xml: false, targets: null });
  const path = pathOf(url);
  if (path === null) return Object.freeze({ publish: true, xml: false, targets: null });
  if (PUBLISH_XML.test(path)) {
    const text = textOf(body);
    const over = Object.freeze({ publish: true, xml: true, targets: null, over: true });
    if (typeof text === 'string' && !withinBudget(text)) return over;
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
    if (payload && typeof payload.ParameterXml === 'string' && !withinBudget(payload.ParameterXml)) return over;
    const targets = payload && typeof payload.ParameterXml === 'string' ? parameterTargets(payload.ParameterXml) : null;
    return Object.freeze({ publish: true, xml: true, targets: targets ? Object.freeze(targets) : null });
  }
  if (PUBLISH_ALL_XML.test(path)) return Object.freeze({ publish: true, xml: false, targets: null });
  if (!BATCH.test(path)) return Object.freeze({ publish: false, xml: false, targets: null });
  const text = textOf(body);
  return Object.freeze({ publish: text === null || /Publish(?:All)?Xml/i.test(text), xml: false, targets: null });
}

/**
 * Which publish action a request is, by its method and the one path the gate reads in its URL: 'xml' (PublishXml), 'all'
 * (PublishAllXml) or 'batch' (a $batch POST); null for anything else, a URL it cannot read as one path included. The
 * gate ties the barrier's answers to it: each local answer the barrier gives is the answer of one of these kinds.
 */
function kindOf(method, url) {
  if (method !== 'POST') return null;
  const path = pathOf(url);
  if (path === null) return null;
  if (PUBLISH_XML.test(path)) return 'xml';
  if (PUBLISH_ALL_XML.test(path)) return 'all';
  return BATCH.test(path) ? 'batch' : null;
}

module.exports = { classify, kindOf, pathOf, textOf, parameterTargets, withinBudget, PUBLISH_TEXT_BUDGET };
