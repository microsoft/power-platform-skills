'use strict';
// The typed values an unnamed `apps.js create` journals and compares on its rerun, and the one place their raw spellings are decoded.
//
// Pure: no Node built-in, no ambient read, no module-level mutable state. Every decoder either returns the typed value or throws a Stop:
// evidence that cannot be read as what it claims to be is a decision to stop, never a value to coerce (engine/features/app/create-reconcile.js
// says what a stop does). No business string is rewritten here: names, descriptions, titles and resource strings are compared exactly, and a
// GUID is folded to lower case only at a declared identity position (an entity id, a parsed URL key, a typed OData bind, a `GenPageId`).
//
// The closed list of serialization equivalents - nothing else is equal unless it is the same value:
//   1. GUID hexadecimal case (and the platform's optional braces), after validation as a primitive GUID string, at identity positions only.
//   2. The environment origin's spelling the command line already accepts (the caller passes the origin it resolved).
//   3. A null, omitted or empty app description, only where the submitted description was empty.
//   4. A solution unique name's case, for resolving the request only; the resolved platform spelling and GUID are what is kept and compared.
//   5. JSON key order; XML attribute order, quote style, entity encoding, insignificant whitespace between elements and empty-element syntax.
//   6. Localized titles in any order, keyed by unique LCID (a duplicate LCID stops). Navigation entry order is significant.
//   7. Unordered service collections only where the caller declares them sets (sortedSet).
//   8. Transport metadata outside the business projection: `@odata.*` annotations, ETags and continuation links, consumed not compared.
// In particular 2 !== "2", [guid] !== guid, [10372] !== 10372, and missing is not null except under item 3.

class Stop extends Error {
  /** `reason` is a sentence a person can act on; `where` names the evidence. */
  constructor(reason, where) {
    super(where ? `${where}: ${reason}` : reason);
    this.name = 'Stop';
    this.reason = reason;
    this.where = where || null;
  }
}

const GUID_RE = /^\{?([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\}?$/;

/** A GUID at a declared identity position, lower case. Anything but a primitive GUID string - a list, a number, a padded string - stops. */
function guidOf(value, where) {
  if (typeof value !== 'string') throw new Stop(`${describe(value)} is not an id`, where);
  const m = GUID_RE.exec(value);
  // Braces on one side only are not the platform's spelling: `{guid` and `guid}` stop.
  if (!m || value.startsWith('{') !== value.endsWith('}')) throw new Stop(`'${value}' is not an id`, where);
  return m[1].toLowerCase();
}

function intOf(value, where) {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new Stop(`${describe(value)} is not a whole number`, where);
  return value;
}

function textOf(value, where) {
  if (typeof value !== 'string') throw new Stop(`${describe(value)} is not text`, where);
  return value;
}

function objectOf(value, where) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Stop(`${describe(value)} is not a record`, where);
  return value;
}

// componentstate on the saved layer: 0 Published, 1 Unpublished (https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/appmodule).
function layerStateOf(value, where) {
  if (value !== 0 && value !== 1) throw new Stop(`${describe(value)} is not a layer state (0 or 1)`, where);
  return value;
}

function describe(value) {
  if (value === undefined) return 'nothing';
  if (Array.isArray(value)) return 'a list';
  if (value === null) return 'null';
  if (typeof value === 'string') return `'${value.length > 60 ? `${value.slice(0, 60)}\u2026` : value}'`;
  return typeof value === 'object' ? 'a record' : `${typeof value} ${String(value)}`;
}

/** A JSON body, parsed; a body that is not JSON stops. */
function jsonOf(text, where) {
  if (typeof text !== 'string') throw new Stop('the answer has no body', where);
  try { return JSON.parse(text); } catch { throw new Stop('the answer is not JSON', where); }
}

/**
 * The rows of a complete collection answer:
 *   { "@odata.context": "...", "value": [ { ... }, ... ] }
 * A continuation link means the answer is not the whole collection (item 8 consumes it; an unfollowed one is incomplete), so it stops, as does
 * a `value` that is not a list or a row that is not a record. `@odata.*` keys of a row are transport metadata and are dropped.
 */
function collectionOf(body, where) {
  const page = objectOf(body, where);
  if (Object.prototype.hasOwnProperty.call(page, '@odata.nextLink')) throw new Stop('the answer is only part of the collection', where);
  if (!Array.isArray(page.value)) throw new Stop('the answer holds no list of rows', where);
  return page.value.map((row, i) => withoutAnnotations(objectOf(row, `${where} row ${i}`)));
}

function withoutAnnotations(row) {
  return Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith('@odata.') && !k.includes('@OData.Community') && !k.includes('@Microsoft.Dynamics')));
}

/** Item 7: the rows of a collection the caller declares a set, by `key` (a GUID column); a duplicate key stops. */
function sortedSet(rows, key, where) {
  const seen = new Set();
  const out = rows.map((row) => {
    const id = guidOf(row[key], `${where} ${key}`);
    if (seen.has(id)) throw new Stop(`${id} is listed twice`, where);
    seen.add(id);
    return { ...row, [key]: id };
  });
  return out.sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0));
}

/**
 * The id an `OData-EntityId` header (or a typed bind) names in entity set `set`:
 *   OData-EntityId: https://contoso.crm.dynamics.com/api/data/v9.0/appmodules(9737a4fb-d1a4-4433-9508-95cee1fca096)
 *   parentappmoduleid@odata.bind: /appmodules(9737a4fb-d1a4-4433-9508-95cee1fca096)
 * `base` is the service root a full URL must start with; a bind is the relative form. Any other set, a key that is not one GUID, or a trailing
 * segment stops.
 */
function keyOf(value, set, where, { base } = {}) {
  const text = textOf(value, where);
  const prefix = base && text.startsWith(`${base}/`) ? `${base}/` : '/';
  if (!text.startsWith(prefix)) throw new Stop(`'${text}' is not a ${set} address`, where);
  const m = new RegExp(`^${set}\\(([^()]+)\\)$`).exec(text.slice(prefix.length));
  if (!m) throw new Stop(`'${text}' is not a ${set} address`, where);
  return guidOf(m[1], where);
}

/**
 * Whole-value equality under the closed list. `ids` lists the declared identity positions (dotted paths, `*` for any list index) where GUID case
 * is equivalent (item 1); `emptyDescription: true` applies item 3 at `description`. Object key order never matters (item 5); everything else
 * compares as the same type and value. Returns the first differing path, or null when equal.
 */
function firstDifference(expected, actual, { ids = [], emptyDescription = false } = {}, at = '') {
  const isId = ids.some((p) => pathMatches(p, at));
  if (isId && typeof expected === 'string' && typeof actual === 'string') {
    try { return guidOf(expected, at) === guidOf(actual, at) ? null : at || '(value)'; } catch { return at || '(value)'; }
  }
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual) || expected.length !== actual.length) return at || '(value)';
    for (let i = 0; i < expected.length; i += 1) {
      const d = firstDifference(expected[i], actual[i], { ids, emptyDescription }, at ? `${at}.${i}` : String(i));
      if (d) return d;
    }
    return null;
  }
  if (expected && actual && typeof expected === 'object' && typeof actual === 'object') {
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    for (const k of [...keys].sort()) {
      const path = at ? `${at}.${k}` : k;
      const has = [Object.prototype.hasOwnProperty.call(expected, k), Object.prototype.hasOwnProperty.call(actual, k)];
      if (emptyDescription && path === 'description' && isEmptyDescription(expected[k]) && isEmptyDescription(actual[k])) continue;
      if (!has[0] || !has[1]) return path;
      const d = firstDifference(expected[k], actual[k], { ids, emptyDescription }, path);
      if (d) return d;
    }
    return null;
  }
  return Object.is(expected, actual) ? null : at || '(value)';
}

const isEmptyDescription = (v) => v === undefined || v === null || v === '';
const pathMatches = (pattern, at) => {
  const p = pattern.split('.');
  const a = at.split('.');
  return p.length === a.length && p.every((s, i) => s === '*' || s === a[i]);
};

// ---- XML ------------------------------------------------------------------------------------------------------------------------------
// A site map as the create writes it, e.g.
//   <SiteMap IntroducedVersion="7.0.0.0"><Area Id="area_0" ...><Titles><Title LCID="1033" Title="Main" /></Titles><Group ...>
//     <SubArea Id="sub_0_0_0" GenPageId="0f8fad5b-..." ...><Titles><Title LCID="1033" Title="Overview" /></Titles></SubArea></Group></Area></SiteMap>
// Elements, attributes (either quote), the five named entities and numeric character references, and whitespace between elements (item 5).
// A declaration, comment, CDATA section, processing instruction or doctype is not what the create writes, so it stops rather than being skipped.
const NAME = '[A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?';
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(text, where) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);|&/g, (all, ref) => {
    if (!ref) throw new Stop('a bare & in the XML', where);
    if (ref[0] === '#') {
      const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!(code >= 0 && code <= 0x10ffff)) throw new Stop(`the character reference &${ref}; is not a character`, where);
      return String.fromCodePoint(code);
    }
    if (!ENTITIES[ref]) throw new Stop(`the entity &${ref}; is not one XML defines`, where);
    return ENTITIES[ref];
  });
}

/** The element tree of `text`: { name, attrs: { name: value }, children: [element | { text }] }. */
function parseXml(text, where) {
  const src = textOf(text, where);
  const tag = new RegExp(`<(/?)(${NAME})((?:\\s+${NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)\\s*(/?)>`, 'y');
  const attr = new RegExp(`(${NAME})\\s*=\\s*(?:"([^"<]*)"|'([^'<]*)')`, 'g');
  const root = { children: [] };
  const stack = [root];
  let at = 0;
  while (at < src.length) {
    const lt = src.indexOf('<', at);
    const chunk = src.slice(at, lt === -1 ? src.length : lt);
    if (chunk.trim()) {
      if (stack.length === 1) throw new Stop('text outside the root element', where);
      stack[stack.length - 1].children.push({ text: decodeEntities(chunk, where) });
    }
    if (lt === -1) break;
    tag.lastIndex = lt;
    const m = tag.exec(src);
    if (!m) throw new Stop(`markup the create does not write at character ${lt}`, where);
    const [, closing, name, rawAttrs, selfClosing] = m;
    if (closing) {
      if (rawAttrs.trim() || selfClosing) throw new Stop(`a malformed closing tag </${name}>`, where);
      const open = stack.pop();
      if (stack.length === 0 || open.name !== name) throw new Stop(`</${name}> closes ${open && open.name ? `<${open.name}>` : 'nothing'}`, where);
    } else {
      const attrs = {};
      for (const a of rawAttrs.matchAll(attr)) {
        if (Object.prototype.hasOwnProperty.call(attrs, a[1])) throw new Stop(`the attribute ${a[1]} is given twice on <${name}>`, where);
        attrs[a[1]] = decodeEntities(a[2] !== undefined ? a[2] : a[3], where);
      }
      const el = { name, attrs, children: [] };
      if (stack.length === 1 && root.children.length) throw new Stop('more than one root element', where);
      stack[stack.length - 1].children.push(el);
      if (!selfClosing) stack.push(el);
    }
    at = tag.lastIndex;
  }
  if (stack.length !== 1 || root.children.length !== 1) throw new Stop('the XML is incomplete', where);
  return root.children[0];
}

/**
 * The canonical form of a site map, a string two equal maps share: attributes in name order (item 5), `GenPageId` and the other declared
 * identity attributes folded as ids (item 1), and the `<Title>` children of each `<Titles>` in LCID order (item 6, a duplicate LCID stops).
 * Every other element, attribute, value and the order of navigation entries is kept exactly.
 */
function canonicalXml(text, where, { idAttrs = ['GenPageId'] } = {}) {
  const write = (el, path) => {
    if (el.text !== undefined) return `#${JSON.stringify(el.text)}`;
    let kids = el.children;
    if (el.name === 'Titles') {
      const lcids = new Set();
      kids = kids.map((t) => {
        if (t.name !== 'Title' || t.text !== undefined) throw new Stop('a <Titles> entry that is not a <Title>', where);
        const lcid = t.attrs.LCID;
        if (!/^[1-9]\d*$/.test(String(lcid))) throw new Stop(`a title language '${lcid}' that is no LCID`, where);
        if (lcids.has(lcid)) throw new Stop(`two titles in language ${lcid}`, where);
        lcids.add(lcid);
        return t;
      }).sort((a, b) => Number(a.attrs.LCID) - Number(b.attrs.LCID));
    }
    const attrs = Object.keys(el.attrs).sort().map((k) => {
      const v = idAttrs.includes(k) ? guidOf(el.attrs[k], `${where} ${path}@${k}`) : el.attrs[k];
      return `${k}=${JSON.stringify(v)}`;
    });
    return `<${el.name} ${attrs.join(' ')}>${kids.map((c, i) => write(c, `${path}/${i}`)).join('')}</${el.name}>`;
  };
  return write(parseXml(text, where), '');
}

// ---- page rows ------------------------------------------------------------------------------------------------------------------------
/**
 * The page `id` as the create names it in the navigation, from the RAW saved-layer rows the platform answered for it:
 *   GET /uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=uxagentprojectid,name,componentstate&$filter=...
 *   { "value": [ { "uxagentprojectid": "0f8f...", "name": "Overview", "componentstate": 0 } ] }
 * Every row is validated before one is chosen: its id is this page's, its state is the number 0 or 1, and its name is text, null or missing.
 * One row is the page; a published (0) and an authored (1) row are a pending edit, and the authored one is current. Any other set of rows -
 * two of one state, a row of another page - does not say which page this is, so it stops. A name that is null, missing or empty falls back to the
 * page's id (lower case), as the create has always titled such a page; `unescape` is the create's existing PAC-name decoding.
 */
function pageOf(id, rows, unescape) {
  const want = guidOf(id, 'page id');
  const where = `page ${want}`;
  if (!Array.isArray(rows) || rows.length === 0) throw new Stop('no row answers for the page', where);
  const checked = rows.map((raw, i) => {
    const row = objectOf(raw, `${where} row ${i}`);
    if (guidOf(row.uxagentprojectid, `${where} row ${i} id`) !== want) throw new Stop('a row of another page is among its rows', where);
    const state = layerStateOf(row.componentstate, `${where} row ${i} state`);
    const name = row.name;
    if (name !== undefined && name !== null && typeof name !== 'string') throw new Stop(`its name is ${describe(name)}`, `${where} row ${i}`);
    return { state, name };
  });
  let current;
  if (checked.length === 1) [current] = checked;
  else if (checked.length === 2 && checked.filter((r) => r.state === 1).length === 1) current = checked.find((r) => r.state === 1);
  else throw new Stop(`${checked.length} rows answer for the page and none of them is its one current row`, where);
  return { id: want, title: typeof current.name === 'string' && current.name ? unescape(current.name) : want, state: current.state };
}

module.exports = {
  Stop, guidOf, intOf, textOf, objectOf, layerStateOf, jsonOf, collectionOf, sortedSet, keyOf, firstDifference, parseXml, canonicalXml, pageOf, describe,
};
