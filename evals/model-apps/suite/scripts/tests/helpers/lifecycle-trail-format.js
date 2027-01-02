'use strict';
// How the lifecycle trail is written (lifecycle-trail-golden-real-bundle.test.js), and the lifecycle it is written for, shared with the
// schedule replays (schedule-replay-in-order.test.js): a replay that answers every request in the order it was asked must match the
// trail the golden pins — compared as that test compares it, per span between publishes (trailOf below) — and that comparison needs
// the same formatting and the same phases, not a copy of them.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { kitchenSinkSpec, appUniqueName } = require('./lifecycle-harness.js');

const PHASES = ['build', 'rebuild', 'edit', 'download', 'verify', 'teardown'];

// The fake mints GUIDs for every row it creates, and the SDK mints some of its own (a page's conversation messages): masked, so the
// golden pins what is asked for and not which id it was given. A timestamp in a query (a modifiedon filter) likewise.
const GUID = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;
const TIMESTAMP = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z?/g;
// The content of a solution's creation record (engine/build/writer/creation-record.js) as it reads: in base64 the times the run put in it can not be told from the rest.
// It begins with {"format": "model-apps-creation-record", which in base64 is the text below.
const openRecords = (text) => text.replace(/ewogImZvcm1hdCI6ICJtb2RlbC1hcHBzLWNyZWF0aW9uLXJlY29yZCIs[A-Za-z0-9+/]*={0,2}/g, (content) => Buffer.from(content, 'base64').toString('utf8'));
const mask = (text) => String(text).replace(GUID, '<id>').replace(TIMESTAMP, '<time>');

// A body's shape: member names and value types, recursively — `{AttributeType:string,MaxLength:number,DateTimeBehavior:{Value:string}}`.
// An array is its elements' shapes COUNTED, in sorted order — `Attributes:[1x{…DateTimeBehavior…}|11x{…}]` — so one element more of the
// same shape (a column more in one table create) changes it, while the order the elements were listed in does not. A raw body (a page
// file's content) is `string`/`bytes`.
function shape(value) {
  if (value === null) return 'null';
  if (Buffer.isBuffer(value)) return 'bytes';
  if (Array.isArray(value)) {
    const counts = new Map();
    for (const element of value.map(shape)) counts.set(element, (counts.get(element) || 0) + 1);
    return `[${[...counts.keys()].sort().map((element) => `${counts.get(element)}x${element}`).join('|')}]`;
  }
  if (typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${mask(key)}:${shape(value[key])}`).join(',')}}`;
  return typeof value;
}

// What a publish names, WHOLE: the PublishXml's ParameterXml as a tree, every element kept, children in sorted order (the order a build
// lists tables in is not what it publishes), GUIDs masked —
//   <importexportxml><entities><entity>contoso_task</entity><entity>contoso_project</entity></entities><appmodules><appmodule>{id}</appmodule></appmodules></importexportxml>
//   -> importexportxml(appmodules(appmodule=#id) entities(entity=contoso_project entity=contoso_task))
// so a publish that names one more table, one more kind of component (an option set, a site map) or one fewer is a difference. A
// ParameterXml this reader cannot take apart (an attribute, a self-closing element, text outside the one document element or beside child
// elements, a second root) is kept as it was sent, masked: never dropped, never mistaken for a valid envelope.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/publishxml
function publishTargetsOf(parameterXml) {
  // A GUID (braced or not) is written #id here, not <id>, which would read as an element.
  const xml = String(parameterXml).replace(/\{?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}?/g, '#id').replace(TIMESTAMP, '#time');
  const token = /<(\/?)([A-Za-z_][\w.-]*)>|([^<]+)/g;
  const root = { children: [] };
  const stack = [root];
  for (const m of xml.matchAll(token)) {
    const top = stack[stack.length - 1];
    if (m[3] !== undefined) { if (m[3].trim()) top.text = (top.text || '') + m[3].trim(); continue; }
    if (m[1]) {
      if (stack.length < 2 || top.tag !== m[2]) return `raw:${xml}`;
      stack.pop();
    } else {
      const node = { tag: m[2], children: [] };
      top.children.push(node);
      stack.push(node);
    }
  }
  if (stack.length !== 1 || xml.replace(token, '') !== '') return `raw:${xml}`;
  // Only ONE element-only document is taken apart: exactly one root, no text outside it, and no element that holds both text and
  // elements. Anything else — `undefined<importexportxml>…`, a trailing word, `<appmodules>unexpected<appmodule>…`, two roots — is
  // kept raw, so it can never read as the valid envelope it resembles.
  const mixed = (node) => (node.children.length > 0 && node.text !== undefined) || node.children.some(mixed);
  if (root.text !== undefined || root.children.length !== 1 || mixed(root.children[0])) return `raw:${xml}`;
  const render = (node) => (node.children.length ? `${node.tag}(${node.children.map(render).sort().join(' ')})` : `${node.tag}=${node.text || ''}`);
  return render(root.children[0]);
}
// One phase's golden text, and the shapes its lines refer to by hash (a hash, not a running number, so one new shape does not renumber
// every later line of the diff).
function trailOf(org, step) {
  const legend = new Map();
  const ref = (body) => {
    if (body === undefined) return '';
    const s = shape(body);
    const hash = crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);
    legend.set(hash, s);
    return ` #${hash}`;
  };
  const publishes = org.requests.slice(step.mark, step.end).filter((r) => r.path === '/PublishXml').map((r) => publishTargetsOf(r.body && r.body.ParameterXml));
  const segments = [[]];
  for (const r of org.requests.slice(step.mark, step.end)) {
    const unit = [`${r.method} ${mask(r.path)}${r.operations ? '' : ref(r.body)} -> ${r.status}`];
    for (const op of r.operations || []) unit.push(`      > ${op.method} ${mask(op.path)}${ref(op.body)}`);
    segments[segments.length - 1].push(unit.join('\n'));
    if (r.path === '/PublishXml') segments.push([]);
  }
  const lines = [`# ${step.end - step.mark} requests, ${publishes.length} publishes`];
  segments.forEach((units, i) => {
    if (i === segments.length - 1 && !units.length) return;
    lines.push(i < publishes.length ? `## up to publish ${i + 1}: ${publishes[i]}` : '## after the last publish');
    const counts = new Map();
    for (const unit of units) counts.set(unit, (counts.get(unit) || 0) + 1);
    for (const unit of [...counts.keys()].sort()) lines.push(`${String(counts.get(unit)).padStart(3)}x ${unit}`);
  });
  const legendLines = [...legend].sort(([a], [b]) => a.localeCompare(b)).map(([hash, s]) => `#${hash} ${s}`);
  return [...lines, '# shapes', ...legendLines].join('\n') + '\n';
}

// The edits of the `edit` phase: one of each kind a maker makes most, each an existing artifact the build changes in place.
function editedSpec() {
  const spec = kitchenSinkSpec();
  spec.app.description = 'One app that uses every feature, edited.';
  spec.entities.find((e) => e.schemaName === 'contoso_tag').columns.push({ schemaName: 'contoso_color', displayName: 'Color', type: 'Text', maxLength: 50 });
  spec.entities.find((e) => e.schemaName === 'contoso_task').columns.push({ schemaName: 'contoso_start', displayName: 'Start', type: 'DateTime' });
  spec.views.find((v) => v.name === 'Open Tasks').columns.push('contoso_done');
  spec.views.find((v) => v.name === 'Open Projects').description = 'Projects still running, edited.';
  return spec;
}
const EDITED_PAGE_SOURCE = "import * as React from 'react';\nexport default function KitchenPage() { return <div>Kitchen, edited</div>; }\n";

// The phases of the lifecycle over one harness, in order: each { phase, before, run }. `before` is what the maker does between two
// phases (the edit of the page's source), which is not part of the phase's trail. The rebuild and the edit pass no grant key: their
// roles hold what the first build gave them.
function lifecycleSteps(harness) {
  const spec = kitchenSinkSpec();
  const edited = editedSpec();
  return [
    { phase: 'build', run: () => harness.build(spec) },
    { phase: 'rebuild', run: () => harness.build(spec) },
    { phase: 'edit', before: () => fs.writeFileSync(path.join(harness.appDir, 'KitchenPage.tsx'), EDITED_PAGE_SOURCE), run: () => harness.build(edited) },
    { phase: 'download', run: () => harness.download(appUniqueName(edited), path.join(harness.appDir, '..', 'download')) },
    { phase: 'verify', run: () => harness.verify(edited) },
    { phase: 'teardown', run: () => harness.teardown(edited) },
  ];
}

module.exports = { PHASES, GUID, TIMESTAMP, openRecords, mask, shape, publishTargetsOf, trailOf, editedSpec, EDITED_PAGE_SOURCE, lifecycleSteps };
