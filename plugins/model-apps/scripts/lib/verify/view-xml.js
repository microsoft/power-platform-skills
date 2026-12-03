'use strict';
// Readers of a view's FetchXML and LayoutXML, and the quick-find check: what a deployed view holds, compared with what the spec declares.

const { odataLit } = require('../../../engine/contract/odata.js');
const { viewDef } = require('../../../engine/features/views/view-def.js');
const { isDeclaredView, compileViewIntent } = require('../../../engine/managed/view-reconcile.js');
const { expectedQuickFindProjection } = require('../../../engine/features/views/quick-find.js');
const { readXmlElements, XML_PREDEFINED } = require('../../../engine/codec/strict-xml.js');

function expectedViewFetchParts(spec, view, resolution) {
  const def = viewDef(spec, view, resolution);
  const conditions = [];
  const walk = (group) => {
    for (const c of (group && group.conditions) || []) {
      conditions.push({
        attribute: String(c.attribute || '').toLowerCase(),
        operator: String(c.operator || 'eq').toLowerCase(),
        value: c.value === undefined ? undefined : String(c.value),
      });
    }
    for (const child of (group && group.groups) || []) walk(child);
  };
  walk(def.filters);
  const orders = (def.sort || []).map((s) => ({
    attribute: String(s.attribute || '').toLowerCase(),
    descending: s.descending === true,
  }));
  // A label the environment could not resolve stays in `def` as the text it was written with; it is no
  // expectation of what is deployed, and the caller reports it as a problem of its own.
  const unresolved = new Set(((resolution && resolution.problems) || []).map((p) => `${p.attr}|${p.label}`));
  return { conditions: conditions.filter((c) => c.attribute && c.operator && !unresolved.has(`${c.attribute}|${c.value}`)), orders };
}
function xmlDecode(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
function tagAttrs(tag) {
  const attrs = {};
  const re = /\b([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(String(tag || ''))) !== null) attrs[String(m[1]).toLowerCase()] = xmlDecode(m[2] != null ? m[2] : m[3]);
  return attrs;
}
// Parse only the FetchXML facts the App Spec authors and the verifier must prove. Raw deployed
// shape, with the platform quirks that matter:
//   <fetch><entity name="new_ticket">
//     <filter type="and">
//       <condition attribute="ownerid" operator="eq-userid" />
//       <condition attribute="modifiedon" operator="this-week"></condition>
//       <condition attribute="new_priority" operator="ne" value="100000000" />
//     </filter>
//     <order attribute="createdon" descending="true" />
//   </entity></fetch>
// Current-user and relative-date operators serialize with NO `value` attribute; that is a correct
// deployed condition, not malformed XML. Attribute order and quote style vary, and Dataverse may add
// extra filters, so callers compare for presence rather than byte equality.
// Strip every `<link-entity>` subtree, leaving only what belongs to the view's ROOT `<entity>`.
//
// FetchXML puts a joined table's own predicates and ordering inside `<link-entity>`:
//   <entity name="account">
//     <filter><condition attribute="statecode" operator="eq" value="0" /></filter>
//     <link-entity name="contact" from="parentcustomerid" to="accountid">
//       <filter><condition attribute="statecode" operator="eq" value="0" /></filter>
//     </link-entity>
//   </entity>
// Both conditions read `statecode eq 0`, but only the first is a predicate on `account`. Scanning the
// whole document let the linked one satisfy an authored base-entity condition by coincidence — a
// verifier reporting PASS on a view that does not filter the way the spec says, which is the one
// outcome an oracle must never produce.
//
// Written as a depth scanner rather than a regex because link-entities NEST, and `<link-entity ... />`
// may also be self-closing (a join used only for its column projection) — a non-greedy regex would
// stop at the first `</link-entity>` and let an outer subtree leak back in.
function baseEntityFetchXml(xml) {
  const s = String(xml || '');
  const re = /<(\/?)link-entity\b([^>]*)>/gi;
  let out = '';
  let last = 0;
  let depth = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (m[1] === '/') {
      if (depth > 0) depth -= 1;
      if (depth === 0) last = re.lastIndex;
      continue;
    }
    if (depth === 0) out += s.slice(last, m.index);
    // A self-closing start tag opens nothing, so only its own text is dropped.
    if (!/\/\s*$/.test(m[2])) depth += 1;
    last = re.lastIndex;
  }
  // An unbalanced document (depth still open) contributes no trailing text rather than guessing.
  if (depth === 0) out += s.slice(last);
  return out;
}
function parseFetchXml(xml) {
  // Both scans are scoped to the root entity — see baseEntityFetchXml. Orders are scoped for the
  // same reason as conditions: an `<order>` inside a link-entity sorts the joined table, and letting
  // it into this list would satisfy — or break — the authored sort precedence with a foreign order.
  const scoped = baseEntityFetchXml(xml);
  const conditions = [];
  const conditionRe = /<condition\b[^>]*?(?:\/>|>[\s\S]*?<\/condition>)/gi;
  let m;
  while ((m = conditionRe.exec(scoped)) !== null) {
    const tag = m[0];
    const attrs = tagAttrs(tag);
    if (!attrs.attribute || !attrs.operator) continue;
    // `in`/`not-in`/`between` serialize their operands as SIBLING <value> elements:
    //   <condition attribute="statuscode" operator="in"><value>1</value><value>2</value></condition>
    // Reading only the first made an authored `in 2` unprovable against a view that really does
    // filter on it. Single-operand conditions use the `value` ATTRIBUTE instead, which wins when
    // present; an operator with no operand at all (`eq-userid`, `last-x-days`) yields [undefined],
    // which conditionMatches treats as "attribute+operator is the whole claim".
    const inner = [];
    const valueRe = /<value\b[^>]*>([\s\S]*?)<\/value>/gi;
    let vm;
    while ((vm = valueRe.exec(tag)) !== null) inner.push(xmlDecode(vm[1].trim()));
    const values = attrs.value !== undefined ? [attrs.value] : (inner.length ? inner : [undefined]);
    for (const value of values) {
      conditions.push({
        attribute: String(attrs.attribute).toLowerCase(),
        operator: String(attrs.operator).toLowerCase(),
        value: value === undefined ? undefined : String(value),
      });
    }
  }
  const orders = [];
  const orderRe = /<order\b[^>]*>/gi;
  while ((m = orderRe.exec(scoped)) !== null) {
    const attrs = tagAttrs(m[0]);
    if (!attrs.attribute) continue;
    orders.push({
      attribute: String(attrs.attribute).toLowerCase(),
      descending: String(attrs.descending || 'false').toLowerCase() === 'true',
    });
  }
  return { conditions, orders };
}
function conditionMatches(want, got) {
  if (want.attribute !== got.attribute || want.operator !== got.operator) return false;
  return want.value === undefined || String(want.value) === String(got.value);
}
function orderMatches(want, got) {
  return want.attribute === got.attribute && want.descending === got.descending;
}
function formatCondition(c) {
  return `${c.attribute} ${c.operator}${c.value === undefined ? '' : ` ${c.value}`}`;
}
function formatOrder(o) {
  return `${o.attribute} ${o.descending ? 'desc' : 'asc'}`;
}
// Extract the deployed column logical names from a saved view's layoutxml. Shape (Dataverse grid
// layout), e.g.:
//   <grid name='resultset' ...><row ...><cell name='new_name' width='200' /><cell name='new_status' /></row></grid>
// Only <cell name="…"> carries a column; attribute order varies and quotes may be single or double, so
// match the `name` attribute on a `<cell` start-tag specifically (a `name` on <grid>/<row> is not a
// column). Returned lower-cased for case-insensitive comparison with spec column logical names.
function layoutColumnNames(xml) {
  const out = [];
  const re = /<cell\b[^>]*?\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let m;
  while ((m = re.exec(String(xml || ''))) !== null) out.push(String(m[1] != null ? m[1] : m[2]).toLowerCase());
  return out;
}
// The column names a spec view's layout must carry, lower-cased as layoutColumnNames returns them. A legacy view lists
// names; a declared view (engine/managed/view-reconcile.js) may list `{ name, width }` objects and joined-table columns, whose cell is
// named `<join alias or table>.<column>`, so its names come from the build's own compile of the view rather than from
// String(c), which made every object column "[object object]" and failed a correctly built view. A declared view that
// does not compile keeps each entry's own name: validation reports it, and this check only says what is missing.
function specViewColumnNames(v) {
  const listed = v.columns || [];
  if (isDeclaredView(v) && listed.length) {
    const { errors, intent } = compileViewIntent(v);
    if (!errors.length && intent) return intent.columns.map((c) => c.name);
  }
  return listed.map((c) => (typeof c === 'string' ? c : c && c.name)).filter((n) => typeof n === 'string' && n).map((n) => n.toLowerCase());
}
// The find columns a Quick Find view's FetchXML stores, in order, or `{ problem }` when it holds no list the spec could
// have declared. The list is the view's one find filter, a direct child of the root's table, e.g.:
//   <fetch><entity name="contoso_item">
//     <filter type="and"><condition attribute="statecode" operator="eq" value="0"/></filter>
//     <filter type="or" isquickfindfields="1">
//       <condition attribute="contoso_name" operator="like" value="{0}%"/>
//       <condition attribute="contoso_code" operator="like" value="{0}"/>
//     </filter>
//   </entity></fetch>
// It is read with the constraints the bundled SDK reads it with (its classifyFindFilter), so the check passes exactly the
// lists the build could have written and fails every filter the build refuses (quick-find-filter-unsupported):
//   - exactly one element below the root carries `isquickfindfields`; it is a <filter>, the value is "1", and its parent
//     is the root's first <entity> — a marked filter nested in another filter or in a <link-entity> is not the list;
//   - the filter holds conditions and white space only (no text, comment, CDATA or processing instruction), and each
//     condition holds nothing and carries exactly `attribute`, `operator` and `value`;
//   - `attribute` is a column of the table itself (non-empty, no "."), named once (case-insensitively);
//   - `value` holds a search placeholder {0}..{4} anywhere, so a retained template such as "{0}%" is a find column, and a
//     condition with a literal value or none at all ("not-null") is a constraint, not a find column.
// A self-closed <filter .../> is an empty list.
const FIND_PLACEHOLDER = /\{[0-4]\}/;
const FIND_CONDITION_ATTRS = Object.freeze(['attribute', 'operator', 'value']);
// The text directly inside `el` (its start and end tags and its child elements cut out), references decoded — what an XML
// parser would hand over as its text, comment, CDATA and processing-instruction nodes, the markup of the last three kept.
function ownContent(xml, el, children) {
  let p = el.start;
  for (let quote = 0; p < el.end; p += 1) {
    const c = xml.charCodeAt(p);
    if (quote) { if (c === quote) quote = 0; } else if (c === 0x22 || c === 0x27) quote = c; else if (c === 0x3e) break;
  }
  if (xml.charCodeAt(p - 1) === 0x2f) return '';
  const close = xml.lastIndexOf('</', el.end - 1);
  let text = '';
  let from = p + 1;
  for (const child of children) {
    text += xml.slice(from, child.start);
    from = child.end;
  }
  text += xml.slice(from, close);
  return text.replace(/&#x([0-9a-fA-F]+);|&#([0-9]+);|&(lt|gt|amp|apos|quot);/g, (m, hex, dec, name) => (name ? XML_PREDEFINED[name] : String.fromCodePoint(parseInt(hex || dec, hex ? 16 : 10))));
}
function quickFindColumnsOf(fetchxml) {
  const read = readXmlElements(fetchxml, () => true, { spans: true });
  if (!read.ok) return { problem: "the view's FetchXML could not be read as XML" };
  const elements = read.elements.slice().sort((a, b) => a.start - b.start);
  const childrenOf = (el) => {
    const path = el.path === '' ? el.name : `${el.path}/${el.name}`;
    return elements.filter((c) => c.path === path && c.start > el.start && c.end <= el.end);
  };
  const root = elements.find((e) => e.path === '');
  const marked = elements.filter((e) => e.path !== '' && Object.prototype.hasOwnProperty.call(e.attrs, 'isquickfindfields'));
  if (marked.length === 0) return { problem: 'the view has no find filter' };
  if (marked.length > 1) return { problem: 'the view has more than one find filter' };
  const filter = marked[0];
  if (filter.name !== 'filter') return { problem: `the view marks a <${filter.name}> as its find filter` };
  if (filter.attrs.isquickfindfields !== '1') return { problem: `the view's find filter is marked isquickfindfields="${filter.attrs.isquickfindfields}", not "1"` };
  const table = childrenOf(root).find((e) => e.name === 'entity');
  if (!table || !childrenOf(table).includes(filter)) return { problem: "the view has no find filter on its table: the marked filter is not a direct child of the view's table" };
  const conditions = childrenOf(filter);
  if (ownContent(fetchxml, filter, conditions).trim() !== '') return { problem: 'the find filter holds more than conditions' };
  const columns = [];
  const seen = new Set();
  for (const c of conditions) {
    const inner = childrenOf(c);
    if (c.name !== 'condition' || inner.length > 0 || ownContent(fetchxml, c, inner).trim() !== '') return { problem: 'the find filter holds more than conditions' };
    const names = Object.keys(c.attrs);
    const attribute = c.attrs.attribute || '';
    if (names.length !== FIND_CONDITION_ATTRS.length || !FIND_CONDITION_ATTRS.every((n) => names.includes(n))
      || attribute === '' || attribute.includes('.') || !FIND_PLACEHOLDER.test(c.attrs.value)) {
      return { problem: 'the find filter has a condition that is not a find column' };
    }
    const column = attribute.toLowerCase();
    if (seen.has(column)) return { problem: `the find filter names a column twice (${column})` };
    seen.add(column);
    columns.push(column);
  }
  return { columns };
}
// The Quick Find check of one table that declares `quickFind` (engine/features/views/quick-find.js): the table's ONE default Quick Find view
// (querytype 4, isdefault — the build's exact-one rule) must store exactly the declared list, in order. No view, several, a
// read that fails or a find filter that is not a list all fail the check with the reason: the build would not have written
// the list there either. The rows are also filtered here, as a reader may answer the whole set.
// querytype 4 = Quick Find: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/savedquery
async function quickFindCheck(read, logical, entity) {
  const expected = expectedQuickFindProjection(logical, entity).findColumns;
  let rows;
  try {
    rows = (await read.queryRecords('savedquery', { select: ['savedqueryid', 'fetchxml', 'querytype', 'isdefault', 'returnedtypecode'], filter: `returnedtypecode eq '${odataLit(logical)}' and querytype eq 4 and isdefault eq true` })) || [];
  } catch (error) {
    return { present: false, detail: `the Quick Find view could not be read: ${String((error && error.message) || error)}` };
  }
  // A reader that answers with rows carrying none of the selected fields, e.g. [{ savedqueryid: 'x' }], has not read the
  // view's content, so the list is reported as not verified rather than passed or failed — as the view column check does
  // for a row without layoutxml.
  const fields = ['fetchxml', 'querytype', 'isdefault', 'returnedtypecode'];
  if (rows.length && rows.every((r) => r && fields.every((f) => r[f] === undefined))) return { unverified: 'the reader returned the view without its content' };
  const views = rows.filter((r) => r && Number(r.querytype) === 4 && r.isdefault === true && String(r.returnedtypecode || '').toLowerCase() === logical);
  if (views.length === 0) return { present: false, detail: 'the table has no default Quick Find view' };
  if (views.length > 1) return { present: false, detail: `the table has ${views.length} default Quick Find views, so which one searches is ambiguous` };
  const stored = quickFindColumnsOf(views[0].fetchxml);
  if (stored.problem) return { present: false, detail: `${stored.problem}, so its find columns cannot be compared` };
  const same = stored.columns.length === expected.length && stored.columns.every((c, i) => c === expected[i]);
  return { present: same, detail: same ? '' : `expected find columns [${expected.join(', ')}], stored [${stored.columns.join(', ')}]` };
}

module.exports = { expectedViewFetchParts, parseFetchXml, conditionMatches, orderMatches, formatCondition, formatOrder, layoutColumnNames, specViewColumnNames, quickFindCheck };
