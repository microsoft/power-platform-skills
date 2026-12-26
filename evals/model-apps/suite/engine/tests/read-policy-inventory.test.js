'use strict'; // @test area=architecture layer=unit kind=guard
// The read policy's target list is the code's, not the recordings': every target this walk recognises in app.read's code is listed
// in read-policy.js READ_TARGETS['app.read'], and every target listed there is one the walk finds requested. The code is read from
// its SOURCE (helpers/read-targets.js): the engine modules app.read and the session root reach, and the SDK members the read facade
// exposes (a walk of their literals). So a new read in a form the walk recognises — a literal or resolvable URL argument at a
// recognised read call: a step that reads another table, an SDK update that reads another set or casts another attribute — fails
// here, in CI, instead of in a maker's download. This is a check on the forms it reads, not a proof over all code: CI may miss a read
// through an aliased receiver, an element access or a computed target with no path text; at run time any UNLISTED TARGET such a read
// sends is refused by the session's admission (read-policy.js), which is the guarantee — it judges requests, not source syntax, so
// the session refuses that request and faults the run. The engine's code is
// read only in what the operation REACHES (helpers/read-reach.js), so a module's write half does not keep a target on the list.
//
// Two readings meet: every path-shaped literal in the reached code, and every read CALL (a client's `get` / `getAbsolute`) with its
// URL argument followed back to the literals that make it. A call whose URL resolves to none — a concatenation, an absolute URL, a
// name bound to nothing the reading follows — fails, unless UNRESOLVED_READS names it and says what it reads. Planted controls (an
// unlisted set, a publisher-prefixed set, a computed and an absolute URL, an unrequested listed target) keep each check honest.
//
// What the source cannot say is accounted for by name:
//   COMPUTED     a hole that is a path segment (`/${source.collection}/…`, `…/Microsoft.Dynamics.CRM.${cast}AttributeMetadata`),
//                each answered from the source that computes it (a table of the module, a list in the SDK function, the callers
//                of a helper) — never from a hand-kept list;
//   NOT_A_READ   a literal shaped like a path that is not a request the read path sends (a JSON pointer of a validation message,
//                a write's action, a path the theme gate compares) — each must still be REFUSED by the policy, so naming one here
//                can never admit it;
//   ENTITY_SET_OF  the entity set of each logical name the code passes to queryRecords (the SDK resolves it from the table's
//                metadata at run time, so the source cannot say it); an unknown logical name fails.

const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./helpers/read-targets.js');
const { sinkArguments } = require('./helpers/read-reach.js');
const { readShapeRefusal, READ_TARGETS, API_VERSIONS, READ_QUERY_OPTIONS } = require('../../../../../plugins/model-apps/engine/transport/read-policy.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const TARGETS = READ_TARGETS['app.read'];
const refusalOf = (path) => readShapeRefusal(
  { method: 'GET', url: `${ORIGIN}/api/data/v9.2/${path}`, headers: { Authorization: 'Bearer x' }, body: undefined },
  { origin: ORIGIN, signed: true, operation: 'app.read' },
);

// The logical names the code passes to queryRecords, and the entity set the service names each by (EntityDefinitions EntitySetName).
const ENTITY_SET_OF = Object.freeze({
  appaction: 'appactions', appmodule: 'appmodules', appmodulecomponent: 'appmodulecomponents', appsetting: 'appsettings',
  fieldpermission: 'fieldpermissions', fieldsecurityprofile: 'fieldsecurityprofiles', savedquery: 'savedqueries',
  savedqueryvisualization: 'savedqueryvisualizations', settingdefinition: 'settingdefinitions', sitemap: 'sitemaps',
  solution: 'solutions', solutioncomponent: 'solutioncomponents', systemform: 'systemforms', webresource: 'webresourceset',
  workflow: 'workflows',
});

// Literals shaped like a path that the read path does not send, by where and text (a RegExp on the candidate's text), with why.
const NOT_A_READ = Object.freeze([
  { where: /^sdk$/, text: /^\/(?:additionalAttributes|appHeader|basePaletteColor|font|lockPrimary|logo|palette)\b/, why: 'JSON pointers of the SDK\'s theme validation messages' },
  { where: /^sdk$/, text: /^\/(?:components|conversation|content|dataSources|files|name|newTurn|published|siteMap|sitemapId|source)\b/, why: 'JSON pointers of the SDK\'s artifact validation messages' },
  { where: /^sdk$/, text: /^\/headerAndNavigationRefresh$/, why: 'a JSON pointer of the SDK\'s app validation messages' },
  { where: /^sdk$/, text: /^\$\{[cfls]\}\/(?:groups\/|subAreas\/|position$)/, why: 'JSON pointers of the SDK\'s sitemap and dashboard validation messages (the letters are the minifier\'s names)' },
  { where: /^sdk$/, text: /^\$\{o\}\/id$/, why: 'the JSON pointer of the SDK\'s duplicate sitemap id message' },
  { where: /^sdk$/, text: /^(?:fetchArtifact|listArtifacts)\('genPage'\)$/, why: 'the SDK\'s error-message text naming a member' },
  { where: /^sdk$/, text: /^(?:Attributes|OptionSet|publisherid)\(\$select=/, why: '$expand values, not paths' },
  { where: /page-tree\.js$/, text: /^\/memory\/download$/, why: 'a page-tree path in the workspace, not the Web API' },
  { where: /session-root\.js$/, text: /^\/api\/data\/v9\.2\/$/, why: 'the Web API root itself, prefixed to the prepared reads' },
  { where: /session-root\.js$/, text: /^\$\{transport\.origin\}\/api\/data\/v9\.2\/\$\{query\}$/, why: 'the URL of a prepared read: the Web API root before a query the run names' },
  { where: /theme-read\.js$/, text: /retrieveunpublishedmultiple\(\)$/, why: 'the theme gate compares the SDK\'s paths in lower case; it sends none' },
  { where: /theme-read\.js$/, text: /^\/solutioncomponentdefinitions$/, why: 'the theme gate names the theme WRITE\'s component-type lookup; the download never sends it' },
  { where: /token-shapes\.js$/, text: /^\$\{START\}/, why: 'regular-expression sources of the credential shapes a read\'s error text is masked by; no request' },
]);
const notARead = (candidate) => NOT_A_READ.find((n) => n.where.test(candidate.where) && n.text.test(candidate.text)) || null;

// A `.get(` is every Map's too, so a call is taken for a read when its receiver is one of the names the engine gives an HTTP
// client, it is a `getAbsolute`, or its argument holds text shaped like a path or a URL. A read through a receiver named otherwise
// with an argument holding no such text is not seen here; the session still refuses whatever it does not list, at run time.
const CLIENT_RECEIVERS = Object.freeze(['dataverse', 'client', 'raw', 'http', 'transport', 'session']);
const isClientRead = ({ receiver, method, text }) => method === 'getAbsolute' || CLIENT_RECEIVERS.includes(receiver)
  || /['"`][^'"`]*(?:\/|https?:)/.test(text);
// The read arguments the source cannot resolve to a listed path, by where and what is unresolved (a RegExp on each reason), with why.
const UNRESOLVED_READS = Object.freeze([
  { where: /app-components\.js$/, reason: /: body\['@odata\.nextLink'\]$/, why: 'collectionRows follows the service\'s own next link; the session\'s continuation chain admits only a link that continues the read it answered' },
  { where: /later-pages\.js$/, reason: /: (?:foldPage\((?:res\.body, folder\.fold|body, fold)\)|reader\.apiUrl\(narrower\))$/, why: 'foldPages sends in place of the pages after the first the path its caller names for them (`narrower`: the typed-column read\'s own path with a $filter, listed as that read is), and otherwise follows the service\'s own next link — each page\'s `@odata.nextLink`, answered by foldPage as it folds the page (the caller\'s first page, then each later one) so the page itself is let go — each checked first to name the collection its first page was read from, under the same Web API root, and not to repeat; the session\'s continuation chain admits only one that continues the read it answered' },
  { where: /session-root\.js$/, reason: /: `\$\{transport\.origin\}\$\{WEB_API_ROOT\}\$\{query\}`$/, why: 'a prepared read: the run names the query, and the session holds it to the policy when it is sent' },
]);
// The holes read as a query (glued after a path): each a call of a query builder — the SDK's (`R`, then `S`; T.sdkQueryBuilder), its
// queryRecords options builder (which only calls that one; found by what it does, sdkNames below), the theme module's `query`.
const queryHoles = (sdk) => {
  const names = sdkNames(sdk);
  return new RegExp(`^(?:${[names.queryBuilder, names.queryOptions].map((n) => n.replace(/\$/g, '\\$')).join('|')}|query)\\(`);
};
// The minifier renames the SDK's helpers with every SDK update (`ar`/`gme` became `kr`/`zye`), so the ones the walk must know are
// found by their bodies, not their names: the resolver of a logical name to its entity set (it asks EntityDefinitions for
// EntitySetName, directly or through the connection's entity-set cache: `function pn(t,e){return rx(t,e,PA,n=>_z(t,e,n))}`,
// `_z` sending the read), queryRecords' options builder (fetchXml, else the query builder over $select/$filter/…) and that query
// builder. A body that changes fails here.
function sdkNames(sdk) {
  const reader = /function ([\w$]+)\([\w$,]*\)\{(?:(?!function ).){0,200}?\["\$select","EntitySetName"\]/.exec(sdk.src);
  const cached = reader && new RegExp(`function ([\\w$]+)\\(t,e\\)\\{return [\\w$]+\\(t,e,[\\w$]+,n=>${reader[1].replace(/\$/g, '\\$')}\\(t,e,n\\)\\)\\}`).exec(sdk.src);
  const entitySet = cached || reader;
  const queryOptions = /function ([\w$]+)\(t\)\{return t\?\.fetchXml\?[\w$]+\(/.exec(sdk.src);
  const queryBuilder = T.sdkQueryBuilder(sdk);
  assert.ok(entitySet && queryOptions && queryBuilder, 'the SDK\'s entity-set resolver, queryRecords options builder and query builder are found by their bodies');
  return { entitySet: entitySet[1], queryOptions: queryOptions[1], queryBuilder };
}

let cachedSdk = null;
function inventory({ plant = null } = {}) {
  // The policy's own modules list targets; they request none: read-policy.js app.read's, teardown-read-shapes.js the teardown
  // preview's (reached through read-policy.js, which holds each operation's list beside the other's).
  const POLICY_UNITS = ['engine/transport/read-policy.js', 'engine/transport/teardown-read-shapes.js'];
  const engine = T.engineUnits(undefined, { plant }).filter((unit) => !POLICY_UNITS.includes(unit.name));
  const unitNamed = (name) => engine.find((unit) => unit.name === name);
  const typesOf = (member) => T.callArguments(engine, member, 0, { member: true });
  const artifactCalls = typesOf('fetchArtifact');
  const listCalls = typesOf('fetchArtifactList');
  const sdk = plant && cachedSdk ? cachedSdk : (cachedSdk = T.sdkUnit({ artifacts: artifactCalls.map((a) => a.value), lists: listCalls.map((a) => a.value) }));
  return { engine, unitNamed, sdk, artifactCalls, listCalls };
}

// The values a table of a module gives one key: `{ …, key: 'value', … }` rows.
const tableValues = (unit, key) => [...unit.src.matchAll(new RegExp(`\\b${key}: '([\\w.]+)'`, 'g'))].map((m) => m[1]);

// The logical names the code passes to queryRecords: literals, and the computed ones from the source that computes them.
function queryRecordsNames({ engine, unitNamed }) {
  const names = [];
  for (const call of T.callArguments(engine, 'queryRecords', 0, { member: true })) {
    if (call.value !== null) { names.push({ name: call.value, where: call.where }); continue; }
    if (call.where === 'engine/read/download-basics.js' && call.text === 'set') {
      // rowsByIds(sdk, set, …) forwards its caller's set: every caller passes a literal.
      for (const caller of T.callArguments(engine, 'rowsByIds', 1)) {
        if (caller.value === null && caller.where === call.where) continue;
        assert.notEqual(caller.value, null, `${caller.where}: rowsByIds is called with a computed set (${caller.text}); account for it here`);
        names.push({ name: caller.value, where: caller.where });
      }
      continue;
    }
    if (call.where === 'engine/managed/app-components.js' && call.text === 'source.set') {
      // The component sources table (componentType → set, collection, …).
      for (const name of tableValues(unitNamed(call.where), 'set')) names.push({ name, where: call.where });
      continue;
    }
    assert.fail(`${call.where}: queryRecords is called with a computed table (${call.text}); account for it here`);
  }
  return names;
}

// What a COMPUTED hole of a candidate stands for, from the source; null for a hole the test does not account for.
function computedOf(inv, candidate, names) {
  const { sdk, unitNamed } = inv;
  return (hole, before) => {
    const at = `${candidate.where}|${hole}`;
    if (at === 'engine/managed/app-components.js|source.collection') return tableValues(unitNamed(candidate.where), 'collection');
    if (at === 'engine/features/tables/download-column-options.js|cast') return tableValues(unitNamed(candidate.where), 'cast');
    if (at === 'engine/read/table-columns.js|cast') return tableValues(unitNamed(candidate.where), 'cast');
    if (candidate.where !== 'sdk') return null;
    const declaration = T.declarationAt(sdk, candidate.at);
    const strings = declaration
      ? sdk.literals.filter((l) => l.kind === 'string' && l.start >= declaration.start && l.end <= declaration.end).map((l) => l.value)
      : [];
    // The option-set casts the SDK reads one by one (`["MultiSelectPicklistAttributeMetadata",…].map(d => `…CRM.${d}…`)`).
    if (/Microsoft\.Dynamics\.CRM\.$/.test(before)) return strings.filter((s) => /^[A-Z]\w*AttributeMetadata$/.test(s));
    // queryRecords: `/${await kr(t,e)}${…}` — the entity-set resolver (sdkNames) turns the logical name into its entity set.
    if (before === '/' && hole.startsWith(`await ${sdkNames(sdk).entitySet}(`)) return [...new Set(names.map((n) => ENTITY_SET_OF[n.name]))];
    // A path under an entity's metadata (`${e}/OneToManyRelationships…`): the helper's callers pass the entity path (`$r(e)`).
    if (before === '' && declaration) {
      const index = T.parametersOf(sdk, declaration).indexOf(hole);
      if (index < 0) return null;
      const stands = [];
      for (const call of T.callArguments([sdk], declaration.name, index)) {
        const result = T.pathsOf(T.resolvedText([sdk], sdk, call.text));
        if (!result.paths) return null;
        stands.push(...result.paths.map((p) => `/${p}`));
      }
      return stands.length ? [...new Set(stands)] : null;
    }
    // A row by id (`/${e}(${n})`): the helper's callers name the set.
    if (before === '/' && declaration) {
      return T.callArguments([sdk], declaration.name, 1).map((call) => call.value ?? T.boundString(sdk, call.text));
    }
    // RetrieveSetting(${r.join(",")}): its parameters, built in order, the later ones optional.
    if (/RetrieveSetting\($/.test(before)) {
      const parameters = sdk.literals
        .filter((l) => l.kind === 'template' && l.start >= declaration.start && l.end <= declaration.end)
        .map((l) => /^(\w+)='$/.exec(l.parts[0]))
        .filter(Boolean)
        .map((m) => `${m[1]}='x'`);
      return parameters.map((_, i) => parameters.slice(0, i + 1).join(','));
    }
    return null;
  };
}

let cachedInventory = null;
const shared = () => (cachedInventory ??= inventory());

function requestedPaths(inv) {
  const names = queryRecordsNames(inv);
  const candidates = T.pathCandidates([...inv.engine, inv.sdk]);
  const reads = [];
  const notReads = [];
  for (const candidate of candidates) {
    const excluded = notARead(candidate);
    const result = T.pathsOf(candidate.pattern, computedOf(inv, candidate, names));
    if (excluded) { notReads.push({ candidate, result, excluded }); continue; }
    reads.push({ candidate, result });
  }
  for (const n of names) reads.push({ candidate: { where: n.where, text: `queryRecords('${n.name}')` }, result: { paths: [ENTITY_SET_OF[n.name] ?? `<no entity set for ${n.name}>`] } });
  return { names, reads, notReads };
}

let cachedReads = null;
const sharedReads = () => (cachedReads ??= requestedPaths(shared()));

// What the code can request that the policy refuses, and the holes the test does not account for: a computed segment, a query
// hole that is no query builder's.
function readProblems(reads) {
  const QUERY_HOLES = queryHoles(shared().sdk);
  const holes = reads.filter((r) => !r.result.paths).map((r) => `${r.candidate.where}: ${r.candidate.text} (hole ${r.result.computed})`);
  const queries = reads.flatMap((r) => (r.result.queries || []).filter((q) => !QUERY_HOLES.test(q)).map((q) => `${r.candidate.where}: ${r.candidate.text} (query ${q})`));
  const refused = reads.flatMap((r) => (r.result.paths || []).map((p) => [r, p, refusalOf(p)])).filter(([, , why]) => why !== null)
    .map(([r, p, why]) => `${r.candidate.where}: ${p} — ${why}`);
  return { holes, queries, refused };
}

// Every read call's argument resolved to the listed paths (sinkArguments): what does not resolve and is not accounted for, and
// the accounted entries that no longer match.
function sinkProblems(inv, reads) {
  const paths = new Set(reads.filter((r) => r.candidate.at !== undefined).map((r) => `${r.candidate.where}|${r.candidate.at}`));
  const builder = (unit, name) => inv.engine.some((u) => T.returnedLiteral(u, name));
  const sinks = sinkArguments(inv.engine, (unit, at) => paths.has(`${unit.name}|${at}`), builder, isClientRead);
  const used = new Set();
  const unresolved = [];
  for (const sink of sinks) {
    if (!sink.unresolved.length) continue;
    const accounted = UNRESOLVED_READS.find((a) => a.where.test(sink.where) && sink.unresolved.every((r) => a.reason.test(r)));
    if (accounted) { used.add(accounted); continue; }
    unresolved.push(`${sink.where}: ${sink.receiver}.get(${sink.text.replace(/\s+/g, ' ')}) — ${sink.unresolved.join('; ')}`);
  }
  return { sinks, unresolved, unused: UNRESOLVED_READS.filter((a) => !used.has(a)).map((a) => String(a.reason)) };
}

// The listed targets nothing requests, and the requested ones not listed.
function listDrift(reads, targets) {
  const requested = new Set(reads.flatMap((r) => (r.result.paths || []).flatMap(targetKey)));
  const listed = targetKeysOf(targets);
  return {
    unrequested: [...listed].filter((k) => !requested.has(k)).sort(),
    unlisted: [...requested].filter((k) => !listed.has(k)).sort(),
  };
}

// The target a path reads, as a key comparable with the list's (targetKeysOf).
function targetKey(path) {
  const [first, ...rest] = path.split('/');
  if (first === 'GlobalOptionSetDefinitions') return ['globalOptionSets'];
  if (first.startsWith('EntityDefinitions')) {
    const keys = ['entityDefinitions'];
    if (rest[0]) keys.push(`navigation:${rest[0].replace(/\(.*$/, '')}`);
    if (rest[1]) keys.push(`cast:${rest[1]}`);
    return keys;
  }
  const set = first.replace(/\(.*$/, '').toLowerCase();
  if (rest.length === 0 && TARGETS.entitySets.includes(set)) return [`set:${set}`];
  if (rest.length === 0) return [`unbound:${first.replace(/\(.*$/, '')}`];
  if (rest.length === 1) return [`set:${set}`, `bound:${rest[0].replace(/\(\)$/, '')}:${set}`];
  return [`set:${set}`, `value:${set}:${rest[0]}`];
}

function targetKeysOf(targets) {
  return new Set([
    ...targets.entitySets.map((set) => `set:${set}`),
    ...Object.entries(targets.rowValues).flatMap(([set, props]) => props.map((p) => `value:${set}:${p}`)),
    ...Object.entries(targets.boundFunctions).flatMap(([fn, { sets }]) => sets.map((set) => `bound:${fn}:${set}`)),
    ...Object.keys(targets.unboundFunctions).map((fn) => `unbound:${fn}`),
    'entityDefinitions',
    ...targets.metadata.entityNavigations.map((n) => `navigation:${n}`),
    ...targets.metadata.attributeCasts.map((c) => `cast:${c}`),
    ...(targets.metadata.globalOptionSets ? ['globalOptionSets'] : []),
  ]);
}

test('the inventory walks the recognised read path: the SDK facade wiring resolves and every artifact type is a literal', () => {
  const inv = shared();
  assert.deepEqual(inv.sdk.problems, []);
  for (const call of [...inv.artifactCalls, ...inv.listCalls]) assert.notEqual(call.value, null, `${call.where}: an artifact type is computed (${call.text})`);
  assert.ok(inv.artifactCalls.length >= 3 && inv.listCalls.length >= 1);
  // The engine never asks queryRecords for FetchXML: the SDK would send it as a `fetchXml` option, which is no read option here.
  assert.deepEqual(inv.engine.filter((unit) => /\bfetchXml\b/.test(unit.code)).map((unit) => unit.name), []);
});

test('every target the walk recognises in app.read\'s code is one its read policy admits', () => {
  const { holes, queries, refused } = readProblems(sharedReads().reads);
  assert.deepEqual(holes, [], 'a computed path segment the test does not account for');
  assert.deepEqual(queries, [], 'a hole read as a query that is no query builder\'s (it could extend the path)');
  assert.deepEqual(refused, [], 'the code can request a target the read policy does not list');
});

test('every read call the walk recognises in app.read\'s code is handed a listed path, or is accounted for by name', () => {
  const { sinks, unresolved, unused } = sinkProblems(shared(), sharedReads().reads);
  assert.ok(sinks.length >= 15, `the reading found ${sinks.length} read calls; it no longer sees the read path`);
  assert.deepEqual(unresolved, [], 'a read whose URL the source does not resolve to a listed path');
  assert.deepEqual(unused, [], 'an accounted read that no longer matches anything');
});

test('every target the read policy lists is one the walk finds app.read\'s code requesting (the list is derived, not grown)', () => {
  const { unrequested, unlisted } = listDrift(sharedReads().reads, TARGETS);
  assert.deepEqual(unrequested, [], 'listed, but nothing requests it');
  assert.deepEqual(unlisted, [], 'requested, but not listed');
});

// The checks above catch each kind of drift: a read is planted in the theme module's row read (which the download reaches), and an
// unrequested target is added to a copy of the list.
test('planted controls: an unlisted, a publisher-prefixed, a computed and an absolute read, and an unrequested target, each fail', () => {
  const ANCHOR = 'const response = await client.get(path);';
  const planted = [
    "await client.get('/unlistedwidgets?$top=1');",
    "await client.get('/contoso_widgets');",
    "await client.get('/' + what + '?$top=1');",
    "await client.getAbsolute('https://contoso.crm.dynamics.com/api/data/v9.2/unlistedwidgets?$top=1');",
  ];
  const plant = (name, src) => {
    if (name !== 'engine/features/app/app-theme.js') return src;
    assert.ok(src.includes(ANCHOR), 'the planted reads\' anchor moved; plant them in the row read again');
    return src.replace(ANCHOR, `${planted.join(' ')} ${ANCHOR}`);
  };
  const inv = inventory({ plant });
  const { reads } = requestedPaths(inv);
  const { refused } = readProblems(reads);
  assert.ok(refused.some((r) => r.includes('unlistedwidgets')), 'an unlisted set is refused');
  assert.ok(refused.some((r) => r.includes('contoso_widgets')), 'a publisher-prefixed set is refused');
  const { unresolved } = sinkProblems(inv, reads);
  assert.ok(unresolved.some((r) => r.includes("'/' + what + '?$top=1'")), 'a computed URL is unresolved');
  assert.ok(unresolved.some((r) => r.includes("'https://contoso.crm.dynamics.com/api/data/v9.2/unlistedwidgets?$top=1'")), 'an absolute URL is unresolved');
  const grown = { ...TARGETS, entitySets: [...TARGETS.entitySets, 'contoso_unrequested'] };
  assert.deepEqual(listDrift(sharedReads().reads, grown).unrequested, ['set:contoso_unrequested']);
});

test('every path-shaped literal named NOT a read is one the policy refuses, and each exclusion still matches something', () => {
  const { notReads } = sharedReads();
  for (const { candidate, result, excluded } of notReads) {
    const paths = result.paths || [];
    for (const p of paths) assert.notEqual(refusalOf(p), null, `${candidate.where}: ${candidate.text} is named not a read (${excluded.why}) but would be admitted`);
  }
  const used = new Set(notReads.map((n) => n.excluded));
  assert.deepEqual(NOT_A_READ.filter((n) => !used.has(n)).map((n) => String(n.text)), [], 'an exclusion that no longer matches anything');
});

test('the query options and API versions the read path writes are the ones the policy admits', () => {
  const inv = shared();
  const units = [...inv.engine, inv.sdk];
  // Not query options of a read: $batch is the write gates' batch resource, $ref the SDK's association write (both refused as
  // paths), $parent/$parents are the app spec's own placeholder words.
  const NOT_OPTIONS = ['$batch', '$ref', '$parent', '$parents'];
  const written = [...T.queryOptionNames(units)].filter((name) => !NOT_OPTIONS.includes(name)).sort();
  // $skiptoken is written too: the continuation chain and the theme gate recognise it in the service's links.
  assert.deepEqual(written, [...READ_QUERY_OPTIONS].sort());
  // The SDK's API root (its whole source: the client that frames every URL is not one of the read members) and the engine's.
  const versions = new Set();
  for (const unit of [...inv.engine, { ...inv.sdk, ranges: [[0, inv.sdk.src.length]] }]) {
    for (const literal of unit.literals) {
      const texts = literal.kind === 'string' ? [literal.value] : literal.parts.filter((p) => typeof p === 'string');
      for (const text of texts) for (const m of text.matchAll(/\bapi\/data\/(v\d+\.\d+)\b/g)) versions.add(m[1]);
    }
  }
  assert.deepEqual([...versions].sort(), [...API_VERSIONS].sort());
  // The refusals the API root is held to.
  for (const p of ['/api/data/v8.2/solutions', '/api/data/v10.0/solutions', '/api/data/v9.1/solutions']) {
    assert.notEqual(readShapeRefusal({ method: 'GET', url: `${ORIGIN}${p}`, headers: { Authorization: 'Bearer x' } }, { origin: ORIGIN, signed: true, operation: 'app.read' }), null);
  }
});

test('ENTITY_SET_OF names every logical name the code passes to queryRecords, and nothing else', () => {
  const names = new Set(queryRecordsNames(shared()).map((n) => n.name));
  assert.deepEqual([...names].filter((n) => !Object.hasOwn(ENTITY_SET_OF, n)).sort(), [], 'a logical name with no entity set here');
  assert.deepEqual(Object.keys(ENTITY_SET_OF).filter((n) => !names.has(n)).sort(), [], 'an entity set no code reads');
});
