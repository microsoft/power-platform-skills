'use strict'; // @test area=architecture layer=unit kind=guard
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { PLUGIN_ROOT, listSources, tokenize } = require('../helpers/architecture.js');
const EXCEPTIONS = require('../helpers/odata-filter-exceptions.js');
const engine = path.join(PLUGIN_ROOT, 'engine');
const { odataGuid } = require(path.join(engine, 'contract', 'odata-guid.js'));
const { readPublishedIds } = require(path.join(engine, 'features', 'app', 'app-list.js'));
const { rowsByIds } = require(path.join(engine, 'read', 'download-basics.js'));
const { readAppShellSettings } = require(path.join(engine, 'read', 'app-inventory.js'));
const { findPublisher } = require(path.join(engine, 'features', 'solution', 'provision.js'));

// The SDK encodes a complete filter passed as an option. A raw URL has no such layer.
function allowed(tokens, sdk, slot) {
  const name = tokens[0];
  if (!name || tokens[1]?.value !== '(' || !['odataGuid', 'odataFilterLiteral', ...(sdk ? ['odataLit'] : [])].includes(name.value)) return false;
  if (slot === 'quoted' ? name.value !== 'odataLit' : slot === 'bare' && name.value === 'odataLit') return false;
  const end = tokens.findIndex((token, i) => i > 1 && token.depth === name.depth && token.value === ')');
  if (end === tokens.length - 1) return true;
  return name.value === 'odataGuid' && tokens.slice(end + 1).map((token) => token.value).join('') === '.toLowerCase()';
}

function candidates(source) {
  const tokens = tokenize(source);
  const found = [];
  const inspected = new Set();
  const marker = /(?:\$filter|%24filter)=/i;
  const comparison = /\b(?:eq|ne|gt|ge|lt|le)(?:\s|%20)+((?:'|%27)?)$/i;
  // A literal starting a new option is not part of the filter, even when the URL is split across strings.
  const endsFilter = (token) => token?.type === 'string' && /^[&#]/.test(token.value);
  function nextChunk(pos) {
    for (let j = pos + 1; j < tokens.length; j++) if (tokens[j].depth === tokens[pos].depth && tokens[j].type.startsWith('template')) return j;
    return tokens.length;
  }
  function protectedValue(expr, sdk, left = '') {
    const match = comparison.exec(left);
    const slot = match ? (match[1] ? 'quoted' : 'bare') : null;
    if (allowed(expr, sdk, slot) || (slot !== 'quoted' && ['requireGuid', 'bareGuid'].includes(expr[0]?.value) && expr[1]?.value === '(' && closesCall(expr))) return true;
    if (sdk && ['keyLiteral', 'wholeNumber'].includes(expr[0]?.value) && expr[1]?.value === '(' && closesCall(expr)) return true;
    if (expr[0]?.value === 'encodeURIComponent' && expr[1]?.value === '(' && closesCall(expr)) {
      const body = expr.slice(2, -1);
      if (allowed(body, true, slot)) return true;
    }
    return false;
  }
  function closesCall(expr) {
    return expr.findIndex((token, i) => i > 1 && token.depth === expr[0].depth && token.value === ')') === expr.length - 1;
  }
  // Follow a nearby const used as a raw filter, e.g. `const filter = rows.map(...).join(' or '); get(${filter})`.
  // A whole-filter encoder is as valid here as encoding each text operand; SDK-only escaping is not.
  function initializer(expr, before) {
    const id = expr[0];
    if (expr.length !== 1 || id.type !== 'name') return expr;
    let depth = tokens[before].depth;
    for (let i = before - 1; i >= 0; i--) {
      const t = tokens[i];
      if (t.type === 'punct' && t.value === '{' && t.depth < depth) depth = t.depth;
      if (t.depth > depth || t.value !== 'const' || tokens[i + 1]?.value !== id.value || tokens[i + 2]?.value !== '=') continue;
      let end = i + 3;
      while (end < before && !(tokens[end].depth <= t.depth && [';', '}'].includes(tokens[end].value))) end++;
      return tokens.slice(i + 3, end);
    }
    return expr;
  }
  function unencodedFilterText(expr) {
    const quoted = (t) => t.type === 'template-head' && comparison.exec(t.value)?.[1];
    for (let i = 0; i < expr.length; i++) {
      const t = expr[i];
      if (t.value === 'encodeURIComponent' && expr[i + 1]?.value === '(') {
        const end = expr.findIndex((x, j) => j > i + 1 && x.depth === t.depth && x.value === ')');
        if (end > i) i = end;
      } else if (quoted(t) && expr[i + 1]?.value === 'odataLit') return t;
    }
    return null;
  }
  function inspectTemplate(index, sdk) {
    let active = sdk;
    let j = index;
    for (; tokens[j]?.type === 'template-head'; j = nextChunk(j)) {
      const chunk = tokens[j];
      inspected.add(j);
      const left = chunk.value.split(marker).at(-1);
      if (!sdk && marker.test(chunk.value)) active = true;
      if (!sdk && /[&#]/.test(left)) active = false;
      if (!active) continue;
      const expr = tokens.slice(j + 1, nextChunk(j));
      if (!sdk) {
        const unsafe = unencodedFilterText(initializer(expr, j));
        if (unsafe) found.push([unsafe.line, 'URL', unsafe.value, 'odataLit needs URL encoding']);
      }
      if (!protectedValue(expr, sdk, left)) found.push([chunk.line, sdk ? 'SDK' : 'URL', left, expr.map((t) => t.value).join('')]);
    }
    if (active && tokens[j]?.type === 'template' && (sdk || !(/[&#]/.test(tokens[j].value) || endsFilter(tokens[j + 2]))) && tokens[j + 1]?.value === '+') {
      found.push([tokens[j].line, sdk ? 'SDK' : 'URL', 'filter:', '+' + (tokens[j + 2]?.value || '')]);
    }
  }
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if ((t.type === 'name' || t.type === 'string') && ['filter', '$filter'].includes(t.value) && tokens[i + 1]?.value === ':') {
      const value = tokens[i + 2];
      if (value?.type === 'template-head') {
        inspectTemplate(i + 2, true);
      } else if (value && ['string', 'template'].includes(value.type) && tokens[i + 3]?.value === '+') {
        found.push([t.line, 'SDK', 'filter:', '+' + (tokens[i + 4]?.value || '')]);
      }
      else if (value && !['string', 'template'].includes(value.type) && !['null', 'undefined', 'true', 'false'].includes(value.value)) {
        let j = i + 2;
        while (j < tokens.length && !(tokens[j].depth <= value.depth && [',', '}', ';'].includes(tokens[j].value))) j++;
        const expr = tokens.slice(i + 2, j);
        if (!protectedValue(expr, true)) found.push([t.line, 'SDK', 'filter:', expr.map((x) => x.value).join('')]);
      }
    }
    if (t.type === 'template-head' && marker.test(t.value)) inspectTemplate(i, false);
    if ((t.type === 'string' || t.type === 'template') && marker.test(t.value) && tokens[i + 1]?.value === '+' && !endsFilter(tokens[i + 2])) {
      found.push([t.line, 'URL', t.value.split(marker).at(-1), '+' + (tokens[i + 2]?.value || '')]);
    }
  }
  // Also check operands of complete filters built separately from the sink, including nested OR clauses.
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'template-head' || inspected.has(i) || marker.test(t.value) || !comparison.test(t.value)) continue;
    if (t.value.startsWith('/') || t.value.includes('?')) continue;
    const expr = tokens.slice(i + 1, nextChunk(i));
    const value = expr.map((token) => token.value).join('');
    if (!protectedValue(expr, true, t.value) && !/^\d+$/.test(value)) found.push([t.line, 'SDK', t.value, value]);
  }
  return found;
}

test('GUID filters reject a non-ID before any lookup and preserve bare GUID spelling', async () => {
  const id = 'AbCd1234-1111-4222-8333-444455556666';
  const calls = [];
  const sdk = { queryRecords: async (set, options) => { calls.push([set, options.filter]); return []; } };
  for (const plain of [id, '{' + id + '}']) {
    assert.equal(odataGuid(plain), id);
    await rowsByIds(sdk, 'systemform', 'formid', [plain], ['formid'], (r) => r);
  }
  assert.deepEqual(calls.splice(0), [['systemform', 'formid eq ' + id], ['systemform', 'formid eq ' + id]]);
  await assert.rejects(rowsByIds(sdk, 'systemform', 'formid', [id, 'not an id'], ['formid'], (r) => r), /Expected a GUID/);
  assert.throws(() => odataGuid('{' + id), /Expected a GUID/);
  assert.deepEqual(calls, []);
});

test('raw app lookups encode query characters and keep ordinary request spelling', async () => {
  const calls = [];
  const reader = { get: async (p) => { calls.push(p); return { status: 200, body: { value: [] } }; } };
  for (const name of ['R&D', 'R#D', 'R+D', 'R%26D', "Maker's App"]) await readPublishedIds(reader, { uniqueName: name });
  const names = calls.map((p) => new URL(p, 'https://contoso.crm.dynamics.com').searchParams.get('$filter'));
  assert.deepEqual(names, ["uniquename eq 'R&D'", "uniquename eq 'R#D'", "uniquename eq 'R+D'", "uniquename eq 'R%26D'", "uniquename eq 'Maker''s App'"]);
  assert.equal(calls.at(-1), "/appmodules?$select=appmoduleid&$filter=uniquename eq 'Maker''s App'");
});

test('an invalid default publisher ID refuses the request rather than choosing an unrelated publisher', async () => {
  const calls = [];
  await assert.rejects(findPublisher(async (set) => {
    calls.push(set);
    return [{ _publisherid_value: 'not a GUID' }];
  }), /Expected a GUID/);
  assert.deepEqual(calls, ['solution']);
});

test('an invalid shell setting ID is not reported as an inherited setting', async () => {
  const calls = [];
  const sdk = { queryRecords: async (set) => {
    calls.push(set);
    return [{ settingdefinitionid: 'not a GUID', uniquename: 'NewLookAlwaysOn' }];
  } };
  await assert.rejects(readAppShellSettings(sdk, 'abcd1234-1111-4222-8333-444455556666'), /Expected a GUID/);
  assert.deepEqual(calls, ['settingdefinition']);
});

test('filter scan detects unproved values, including later members of the same URL filter', () => {
  assert.equal(candidates('query({ filter: `id eq ${id}` });').length, 1);
  assert.equal(candidates('get(`/?$filter=name eq ${odataFilterLiteral(name)} and id eq ${id}&$top=1`);').length, 1);
  assert.equal(candidates("get(`/?$filter=name eq '${odataLit(name)}'`);").length, 1);
  assert.equal(candidates('query({ filter: `id eq ${odataGuid(id)}` });').length, 0);
  assert.equal(candidates('query({ filter: `id eq ${odataLit(id)}` });').length, 1);
  assert.equal(candidates("query({ filter: `name eq '${odataGuid(id)}'` });").length, 1);
  assert.equal(candidates("get(`/?$filter=name eq '${odataFilterLiteral(name)}'`);").length, 1);
  assert.equal(candidates('query({ filter: `id eq ${odataGuid(id) + extra}` });').length, 1);
  assert.equal(candidates("query({ filter: 'id eq ' + id });").length, 1);
  assert.equal(candidates('query({ filter: `id eq ${odataGuid(id)}` + extra });').length, 1);
  assert.equal(candidates('get(`/?$filter=id eq ${odataGuid(id)}` + extra);').length, 1);
  assert.equal(candidates("get(`/?$filter=id eq ${odataGuid(id)}` + '&$top=1');").length, 0);
});

test('a separate raw URL filter builder still needs URL encoding', () => {
  const build = "const filter = names.map((name) => `name eq '${odataLit(name)}'`).join(' or ');";
  const raw = 'get(`/apps?$filter=${filter}`);';
  assert.ok(candidates(build + raw).some((row) => row[3] === 'odataLit needs URL encoding'));
  assert.ok(!candidates(build + "get(`/apps?$filter=${encodeURIComponent(filter)}`);").some((row) => row[3] === 'odataLit needs URL encoding'));
  assert.ok(!candidates(build + 'query({ filter });').some((row) => row[3] === 'odataLit needs URL encoding'));
  assert.ok(!candidates(build.replace("'${odataLit(name)}'", '${odataFilterLiteral(name)}') + raw).some((row) => row[3] === 'odataLit needs URL encoding'));
});

const skip = new Set(['vendor', '_vendor-build', 'node_modules', 'tests']);
const sources = ['engine', 'scripts'].flatMap((dir) => listSources(path.join(PLUGIN_ROOT, dir), skip));
const rows = () => sources.flatMap((file) => candidates(fs.readFileSync(file, 'utf8')).map(([line, kind, left, expr]) => ({
  file: path.relative(PLUGIN_ROOT, file).split(path.sep).join('/'), line, key: JSON.stringify([kind, left, expr]),
})));

function outstanding(sites, exceptions) {
  const remaining = new Map(Object.entries(exceptions).map(([file, { why, sites: known }]) => {
    assert.ok(typeof why === 'string' && why.length > 15, `${file}: explain the exception`);
    return [file, known.map((key) => JSON.stringify(key))];
  }));
  const faults = [];
  for (const { file, line, key } of sites) {
    const known = remaining.get(file);
    const at = known?.indexOf(key) ?? -1;
    if (at < 0) faults.push(`${file}:${line}: use odataGuid or an escaped literal: ${key}`);
    else known.splice(at, 1);
  }
  for (const [file, keys] of remaining) for (const key of keys) faults.push(`${file}: remove stale exception: ${key}`);
  return faults;
}

test('all dynamic filter values use a boundary helper or have an exact, explained exception', () => {
  const violations = outstanding(rows(), EXCEPTIONS);
  assert.deepEqual(violations, [], violations.join('\n'));
});

test('an exception does not admit a second occurrence or a changed expression', () => {
  const site = { file: 'engine/read.js', line: 10, key: JSON.stringify(['URL', 'id eq ', 'id']) };
  const exceptions = { [site.file]: { why: 'The earlier lookup checked this ID.', sites: [JSON.parse(site.key)] } };
  assert.deepEqual(outstanding([site], exceptions), []);
  assert.match(outstanding([site, { ...site, line: 20 }], exceptions)[0], /read\.js:20/);
  assert.equal(outstanding([{ ...site, key: JSON.stringify(['URL', 'id eq ', 'other']) }], exceptions).length, 2);
});
