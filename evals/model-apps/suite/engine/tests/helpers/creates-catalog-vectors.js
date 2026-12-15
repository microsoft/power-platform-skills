'use strict';
// Scenarios for the catalog of declared creates (createIntentCatalog and the functions beside it), the registry of create kinds it
// reads (DESCRIPTORS, capabilityFor, allocates, intentFor, the aliases) and one create's pin scope:
//   - which intents a catalog admits, for every kind a declared form, dashboard, business rule, process flow, view or chart asks
//     for, with the ids it derives, and every refusal with its code and words;
//   - what the catalog answers once made (has, get, identityFor, incarnationOf, reserveChildren, routeIntent), including the
//     incarnations a binding store hands it;
//   - the brands: a catalog entry or a catalog is recognised by identity, never by shape, so a look-alike (a copy, a spread, an
//     object made with the same fields or methods) is refused or routed to the plain path exactly as before, and an entry of one
//     catalog is not routed through another;
//   - what the pin scope releases, records and fences.
// Plain JavaScript with no host API, so the same scenarios run on Node and inside the bare-V8 realm (helpers/hosted-realm.js).
// Every input is made here, in the realm the scenarios run in.

const SOL = 'contoso_core';
const tableScope = (table) => ({ kind: 'table', solution: SOL, table });
const SOLUTION = { kind: 'solution', solution: SOL };
const ACTUAL = '{A1B2C3D4-0000-4000-8000-0000000000AA}';
const STAGE = 'B1B2C3D4-0000-4000-8000-0000000000BB';

// One answer, as plain data: the value as JSON keeps it, or what was thrown. A coded error keeps its code, its words and what it
// carries (`create`, `detail`); an uncoded one (a TypeError from a malformed input) keeps only its name, since an engine's own
// wording of a TypeError is not this code's and differs between V8 versions.
function outcome(fn) {
  try {
    return { value: plain(fn()) };
  } catch (e) {
    return { threw: thrown(e) };
  }
}
function thrown(e) {
  if (!e || e.code === undefined) return { name: e && e.name, code: null };
  const out = { name: e.name, code: e.code, message: e.message };
  for (const k of ['create', 'detail', 'transient']) if (e[k] !== undefined) out[k] = plain(e[k]);
  return out;
}
const plain = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

// --- the intents each declared kind registers ------------------------------------------------------------------------------------

// As the writer's parts build them (forms: form-layout-reconcile.js formCatalogIntent; dashboards, business rules and process flows
// in their parts; views and charts: creates-stable-build.js), two per kind: one keyed by its name, one by an explicit key.
function writerIntents() {
  return [
    { catalogKind: 'form', key: 'contoso_item|main|item main', scope: tableScope('contoso_item'), declaration: { formType: 'main', name: 'item main' } },
    { catalogKind: 'form', key: 'contoso_item|quick|quick', scope: tableScope('contoso_item'), declaration: { formType: 7, key: 'item-quick' } },
    { catalogKind: 'dashboard', key: 'sales board', scope: SOLUTION, declaration: { scopeType: 'Standard', name: 'Sales Board' } },
    { catalogKind: 'dashboard', key: 'ops', scope: SOLUTION, declaration: { scopeType: 'Standard', name: 'Ops', key: 'ops-board', entity: 'contoso_item' } },
    { catalogKind: 'businessRule', key: 'require-phone', scope: tableScope('contoso_item'), declaration: { name: 'Require Phone', entity: 'contoso_item' } },
    { catalogKind: 'businessRule', key: 'rule-x', scope: tableScope('contoso_order'), declaration: { key: 'rule-x', name: 'Rule X' } },
    { catalogKind: 'bpf', key: 'lead-flow', scope: tableScope('contoso_lead'), declaration: { name: 'Lead Flow' } },
    { catalogKind: 'bpf', key: 'order-flow', scope: tableScope('contoso_order'), declaration: { key: 'order-flow', name: 'Order Flow' } },
    { catalogKind: 'view', key: 'contoso_item|0|active items', scope: tableScope('contoso_item'), declaration: { queryType: 0, name: 'Active Items' } },
    { catalogKind: 'view', key: 'contoso_item|64|lookup', scope: tableScope('contoso_item'), declaration: { queryType: 64, key: 'item-lookup' } },
    { catalogKind: 'chart', key: 'contoso_item|by owner', scope: tableScope('contoso_item'), declaration: { name: 'Items by Owner' } },
    { catalogKind: 'chart', key: 'contoso_item|by-state', scope: tableScope('contoso_item'), declaration: { key: 'by-state' } },
  ];
}

// Intents a catalog refuses, each alone.
function refusedIntentLists() {
  const form = (over) => ({ catalogKind: 'form', key: 'k', scope: tableScope('contoso_item'), declaration: { formType: 'main', name: 'Item' }, ...over });
  return [
    ['not an array (a string)', 'form'],
    ['not an array (an object)', {}],
    ['a null intent', [null]],
    ['a string intent', ['form']],
    ['an unknown kind', [form({ catalogKind: 'chrat' })]],
    ['an alias kind (formPageEmbed)', [form({ catalogKind: 'formPageEmbed' })]],
    ['an alias kind (form-layout)', [form({ catalogKind: 'form-layout' })]],
    ['an alias kind (business-rule)', [form({ catalogKind: 'business-rule' })]],
    ['an alias kind (web-resource)', [form({ catalogKind: 'web-resource' })]],
    ['a descriptor the composite port does not protect (appaction)', [form({ catalogKind: 'appaction' })]],
    ['a gated descriptor (fieldSecurityProfile)', [form({ catalogKind: 'fieldSecurityProfile' })]],
    ['an inherited name (toString)', [form({ catalogKind: 'toString' })]],
    ['an inherited name (__proto__)', [form({ catalogKind: '__proto__' })]],
    ['no kind', [form({ catalogKind: undefined })]],
    ['no key', [form({ key: undefined })]],
    ['an empty key', [form({ key: '' })]],
    ['a number key', [form({ key: 7 })]],
    ['no scope', [form({ scope: undefined })]],
    ['a solution scope for a form', [form({ scope: SOLUTION })]],
    ['a table scope for a dashboard', [{ catalogKind: 'dashboard', key: 'd', scope: tableScope('contoso_item'), declaration: { scopeType: 'Standard', name: 'D' } }]],
    ['a scope with no solution', [form({ scope: { kind: 'table', solution: undefined, table: 'contoso_item' } })]],
    ['a scope with no table', [form({ scope: { kind: 'table', solution: SOL } })]],
    ['a malformed table name', [form({ scope: tableScope('contoso item') })]],
    ['a form type that is no subtype', [form({ declaration: { formType: 'main form', name: 'Item' } })]],
    ['a form with no name and no key', [form({ declaration: { formType: 'main' } })]],
    ['a form with no declaration', [form({ declaration: undefined })]],
    ['a form named only spaces', [form({ declaration: { formType: 'main', name: '   ' } })]],
    ['a form with an empty explicit key', [form({ declaration: { formType: 'main', key: '' } })]],
    ['a dashboard with a malformed entity', [{ catalogKind: 'dashboard', key: 'd', scope: SOLUTION, declaration: { scopeType: 'Standard', name: 'D', entity: 'bad table' } }]],
    ['a view with a negative query type', [{ catalogKind: 'view', key: 'v', scope: tableScope('contoso_item'), declaration: { queryType: -1, name: 'V' } }]],
    ['the same kind and key twice', [form(), form({ declaration: { formType: 'main', name: 'Other' } })]],
    ['two names Dataverse treats as one form', [form({ key: 'a', declaration: { formType: 'main', name: 'Item Main' } }), form({ key: 'b', declaration: { formType: 'main', name: 'item main ' } })]],
    ['two rules whose name and key agree', [
      { catalogKind: 'businessRule', key: 'r1', scope: tableScope('contoso_item'), declaration: { name: 'Same' } },
      { catalogKind: 'businessRule', key: 'r2', scope: tableScope('contoso_item'), declaration: { name: 'SAME' } },
    ]],
  ];
}

// The incarnations option, each list alone, refused before any intent is read.
function refusedIncarnations(stableOf) {
  const one = (over) => ({ family: 'form', key: 'contoso_item|main|item main', identity: stableOf, rootId: 'C1B2C3D4-0000-4000-8000-0000000000CC', epoch: 1, ...over });
  return [
    ['not an array', 'x'],
    ['an object', {}],
    ['a null entry', [null]],
    ['no family', [one({ family: undefined })]],
    ['no key', [one({ key: '' })]],
    ['a root id that is no GUID', [one({ rootId: 'not-a-guid' })]],
    ['an identity that is no GUID', [one({ identity: 7 })]],
    ['epoch 0', [one({ epoch: 0 })]],
    ['a fractional epoch', [one({ epoch: 1.5 })]],
    ['an epoch as text', [one({ epoch: '1' })]],
    ['one key twice', [one(), one({ identity: 'D1B2C3D4-0000-4000-8000-0000000000DD', rootId: 'E1B2C3D4-0000-4000-8000-0000000000EE' })]],
    ['one identity twice', [one(), one({ key: 'other', rootId: 'E1B2C3D4-0000-4000-8000-0000000000EE' })]],
  ];
}

// --- a catalog's children ------------------------------------------------------------------------------------------------------

function admittedChildren() {
  return [
    ['form', 'contoso_item|main|item main', [
      { locator: 'tab:general', childKind: 'formTab', keyParts: ['general'] },
      { locator: 'section:general/details', childKind: 'formSection', keyParts: ['general', 'details'] },
      { locator: 'cell:name', childKind: 'formCell', keyParts: ['contoso_item|main|item main', 'Contoso_Name'] },
      { locator: 'control:name', childKind: 'formControl', keyParts: ['contoso_item|main|item main', 'contoso_name'] },
      { locator: 'section:subgrid:rel', childKind: 'formHostSection', keyParts: ['subgrid', 'Contoso_Item_Orders'] },
      { locator: 'cell:subgrid:rel', childKind: 'formHostCell', keyParts: ['subgrid', 'contoso_item_orders'] },
      { locator: 'control:subgrid:rel', childKind: 'formHostControl', keyParts: ['subgrid', 'contoso_item_orders'] },
      { locator: 'cell:quickview:parent', childKind: 'formHostCell', keyParts: ['quickView', 'contoso_parentid'] },
      { locator: 'control:quickview:parent', childKind: 'formHostControl', keyParts: ['quickView', 'contoso_parentid'] },
      { locator: 'section:timeline', childKind: 'formHostSection', keyParts: ['timeline', 'timeline'] },
      { locator: 'cell:timeline', childKind: 'formHostCell', keyParts: ['timeline', 'timeline'] },
      { locator: 'spacer:1', childKind: 'formSpacer', keyParts: ['spacer-1'] },
    ]],
    ['dashboard', 'sales board', [
      { locator: 'seed-tab', childKind: 'dashboardSeedTab', keyParts: ['seed-tab'] },
      { locator: 'seed-section', childKind: 'dashboardSeedSection', keyParts: ['seed-section'] },
      { locator: 'tile:a:cell', childKind: 'dashboardCell', keyParts: ['a', 'cell'] },
      { locator: 'tile:a:control', childKind: 'dashboardControl', keyParts: ['a', 'control'] },
    ]],
    // A step listed before its stage, under a stage this reservation derives, and one under an actual stage id.
    ['bpf', 'lead-flow', [
      { locator: 'step:qualify/phone', childKind: 'bpfStep', keyParts: ['qualify', 'phone'], parentLocator: 'stage:qualify' },
      { locator: 'stage:qualify', childKind: 'bpfStage', keyParts: ['qualify'] },
      { locator: 'step:close/won', childKind: 'bpfStep', keyParts: ['close', 'won'], actualParentId: `{${STAGE.toUpperCase()}}` },
    ]],
    ['businessRule', 'require-phone', []],
    ['view', 'contoso_item|0|active items', []],
    ['chart', 'contoso_item|by owner', []],
  ];
}

function refusedChildren() {
  const F = 'contoso_item|main|item main';
  return [
    ['children not an array', 'form', F, 'tab'],
    ['a child with no locator', 'form', F, [{ childKind: 'formTab', keyParts: ['t'] }]],
    ['a null child', 'form', F, [null]],
    ['one locator twice', 'form', F, [{ locator: 'x', childKind: 'formTab', keyParts: ['a'] }, { locator: 'x', childKind: 'formTab', keyParts: ['b'] }]],
    ['a child kind of another root', 'form', F, [{ locator: 'x', childKind: 'dashboardSeedTab', keyParts: ['seed-tab'] }]],
    ['an unknown child kind', 'form', F, [{ locator: 'x', childKind: 'formRow', keyParts: ['a'] }]],
    ['a business rule child', 'businessRule', 'require-phone', [{ locator: 'x', childKind: 'formTab', keyParts: ['a'] }]],
    ['key parts not an array', 'form', F, [{ locator: 'x', childKind: 'formTab', keyParts: 'general' }]],
    ['too few parts', 'form', F, [{ locator: 'x', childKind: 'formSection', keyParts: ['general'] }]],
    ['too many parts', 'form', F, [{ locator: 'x', childKind: 'formTab', keyParts: ['a', 'b'] }]],
    ['a one-part step', 'bpf', 'lead-flow', [{ locator: 'x', childKind: 'bpfStep', keyParts: ['qualify'], parentLocator: 's' }]],
    ['an empty tab key', 'form', F, [{ locator: 'x', childKind: 'formTab', keyParts: [''] }]],
    ['a malformed field', 'form', F, [{ locator: 'x', childKind: 'formCell', keyParts: [F, 'bad field'] }]],
    ['a host the form keeps no ids for', 'form', F, [{ locator: 'x', childKind: 'formHostCell', keyParts: ['chart', 'c'] }]],
    ['a quick view section slot', 'form', F, [{ locator: 'x', childKind: 'formHostSection', keyParts: ['quickView', 'contoso_parentid'] }]],
    ['a timeline control slot', 'form', F, [{ locator: 'x', childKind: 'formHostControl', keyParts: ['timeline', 'timeline'] }]],
    ['a timeline host key that is not the literal', 'form', F, [{ locator: 'x', childKind: 'formHostCell', keyParts: ['timeline', 'notes'] }]],
    ['a seed tab slot that is not the literal', 'dashboard', 'sales board', [{ locator: 'x', childKind: 'dashboardSeedTab', keyParts: ['tab'] }]],
    ['a dashboard cell slot that is not the literal', 'dashboard', 'sales board', [{ locator: 'x', childKind: 'dashboardCell', keyParts: ['a', 'control'] }]],
    ['two children that are one row', 'form', F, [{ locator: 'a', childKind: 'formCell', keyParts: [F, 'Contoso_Name'] }, { locator: 'b', childKind: 'formCell', keyParts: [F, 'contoso_name'] }]],
    ['a step with no parent', 'bpf', 'lead-flow', [{ locator: 'x', childKind: 'bpfStep', keyParts: ['s', 't'] }]],
    ['a step with both parents', 'bpf', 'lead-flow', [{ locator: 's', childKind: 'bpfStage', keyParts: ['s'] }, { locator: 'x', childKind: 'bpfStep', keyParts: ['s', 't'], parentLocator: 's', actualParentId: STAGE }]],
    ['a stage with a parent', 'bpf', 'lead-flow', [{ locator: 's', childKind: 'bpfStage', keyParts: ['s'], actualParentId: STAGE }]],
    ['a step under a step', 'bpf', 'lead-flow', [{ locator: 's', childKind: 'bpfStage', keyParts: ['s'] }, { locator: 'x', childKind: 'bpfStep', keyParts: ['s', 't'], parentLocator: 's' }, { locator: 'y', childKind: 'bpfStep', keyParts: ['s', 'u'], parentLocator: 'x' }]],
    ['a step under a missing stage', 'bpf', 'lead-flow', [{ locator: 'x', childKind: 'bpfStep', keyParts: ['s', 't'], parentLocator: 'nowhere' }]],
    ['a step whose stage key is not its stage', 'bpf', 'lead-flow', [{ locator: 's', childKind: 'bpfStage', keyParts: ['s'] }, { locator: 'x', childKind: 'bpfStep', keyParts: ['other', 't'], parentLocator: 's' }]],
    ['an actual stage id that is no GUID', 'bpf', 'lead-flow', [{ locator: 'x', childKind: 'bpfStep', keyParts: ['s', 't'], actualParentId: 'stage-1' }]],
    ['a key the plan does not declare', 'form', 'contoso_item|main|undeclared', []],
    ['a kind the composite port does not protect', 'formPageEmbed', F, []],
  ];
}

// --- the catalog ---------------------------------------------------------------------------------------------------------------

function catalogAnswers(C) {
  const out = {};
  out.kinds = plain(C.COMPOSITE_KINDS);
  out.hostSlots = plain(C.HOST_SLOTS);
  out.capabilities = ['form', 'dashboard', 'businessRule', 'bpf', 'view', 'chart', 'formPageEmbed', 'form-layout', 'dashboard-tile', 'web-resource',
    'business-rule', 'business-process-flow', 'command', 'appaction', 'fieldSecurityProfile', 'genPage', 'table', 'formTab', 'toString', '__proto__',
    'constructor', 'hasOwnProperty', 'Form', '', undefined, null, 7].map((k) => [String(k), outcome(() => C.compositeCapability(k))]);

  const intents = writerIntents();
  const catalog = C.createIntentCatalog(intents);
  out.admitted = {
    size: catalog.size,
    frozen: Object.isFrozen(catalog),
    entries: plain(catalog.entries()),
    entriesFrozen: catalog.entries().every((e) => Object.isFrozen(e) && Object.isFrozen(e.scope) && Object.isFrozen(e.keyParts) && Object.isFrozen(e.incarnation)),
    // The entries list is a fresh array each time; its members are the catalog's own.
    entriesFresh: catalog.entries() !== catalog.entries() && catalog.entries()[0] === catalog.entries()[0],
    isCatalog: C.isIntentCatalog(catalog),
  };
  out.lookups = [];
  for (const [kind, key] of [...intents.map((i) => [i.catalogKind, i.key]), ['form', 'contoso_item|main|other'], ['dashboard', 'contoso_item|main|item main'],
    ['formPageEmbed', 'contoso_item|main|item main'], ['form', undefined], [undefined, 'k']]) {
    out.lookups.push({
      kind: String(kind),
      key: String(key),
      has: catalog.has(kind, key),
      get: plain(catalog.get(kind, key)),
      getIsEntry: catalog.get(kind, key) !== null && catalog.get(kind, key) === catalog.entries().find((e) => e.catalogKind === kind && e.key === key),
      identity: outcome(() => catalog.identityFor(kind, key)),
      identityActual: outcome(() => catalog.identityFor(kind, key, { actualRootId: ACTUAL })),
      identityBadActual: outcome(() => catalog.identityFor(kind, key, { actualRootId: 'not-a-guid' })),
      identityNullActual: outcome(() => catalog.identityFor(kind, key, { actualRootId: null })),
      incarnation: plain(catalog.incarnationOf(kind, key)),
      route: catalog.routeIntent({ kind, key }),
      routeCatalogKind: catalog.routeIntent({ catalogKind: kind, key }),
    });
  }
  out.children = admittedChildren().map(([kind, key, children]) => [kind, key,
    outcome(() => catalog.reserveChildren(kind, key, { children })),
    outcome(() => catalog.reserveChildren(kind, key, { children, actualRootId: ACTUAL })),
    outcome(() => C.reserveChildren(kind, catalog.get(kind, key), { children })),
    outcome(() => catalog.reserveChildren(kind, key))]);
  out.refusedChildren = refusedChildren().map(([name, kind, key, children]) => [name, outcome(() => catalog.reserveChildren(kind, key, { children }))]);

  // The functions on their own, with a catalog, an entry, or neither.
  const entry = catalog.get('form', 'contoso_item|main|item main');
  out.free = {
    identityOfEntry: outcome(() => C.identityFor('form', entry)),
    identityOfEntryAsAnotherKind: outcome(() => C.identityFor('dashboard', entry)),
    identityOfEntryAsAnAlias: outcome(() => C.identityFor('formPageEmbed', entry)),
    identityOfKeyWithoutCatalog: outcome(() => C.identityFor('form', 'contoso_item|main|item main')),
    identityOfKeyWithCatalog: outcome(() => C.identityFor('form', 'contoso_item|main|item main', { catalog })),
    identityOfKeyWithNoOptions: outcome(() => C.identityFor('form', 'contoso_item|main|item main', undefined)),
    reserveOfEntryWithoutCatalog: outcome(() => C.reserveChildren('form', entry, { children: [{ locator: 'tab:x', childKind: 'formTab', keyParts: ['x'] }] })),
    reserveOfKeyWithoutCatalog: outcome(() => C.reserveChildren('form', 'contoso_item|main|item main')),
    routeOfEntry: C.routeIntent(entry),
    routeOfEntryWithItsCatalog: C.routeIntent(entry, { catalog }),
    routeOfEntryWithNoCatalog: C.routeIntent(entry, { catalog: undefined }),
    routeOfEntryWithNull: C.routeIntent(entry, { catalog: null }),
    routeOfKeyWithoutCatalog: C.routeIntent({ kind: 'form', key: 'contoso_item|main|item main' }),
    routeMalformed: [null, undefined, 'form', 7, [], {}, { kind: 1, key: 'k' }, { kind: 'form', key: 1 }, { kind: 'form' }].map((i) => C.routeIntent(i, { catalog })),
    routeOfThrowingGetter: C.routeIntent({ get catalogKind() { throw new Error('boom'); }, key: 'k' }, { catalog }),
    // A null options bag throws as its destructuring does, before the route question is asked.
    routeWithNullOptions: outcome(() => C.routeIntent({ kind: 'form', key: 'k' }, null)),
    isCatalog: [null, undefined, 0, 'catalog', {}, entry].map((v) => C.isIntentCatalog(v)),
  };

  // The brands: a look-alike is told by identity, never by shape.
  const forged = Object.freeze({ ...entry });
  const hostile = Object.freeze({ ...entry, derivedId: 'f0000000-0000-4000-8000-0000000000ff' });
  const inherited = Object.create(entry);
  const spreadCatalog = { ...catalog };
  const protoCatalog = Object.create(catalog);
  const madeCatalog = Object.freeze({ size: catalog.size, has: catalog.has, get: catalog.get, entries: catalog.entries, identityFor: catalog.identityFor, incarnationOf: catalog.incarnationOf, reserveChildren: catalog.reserveChildren, routeIntent: catalog.routeIntent });
  out.forged = {
    entryIdentityWithoutCatalog: outcome(() => C.identityFor('form', forged)),
    entryIdentityWithCatalog: outcome(() => C.identityFor('form', forged, { catalog })),
    entryIdentityThroughCatalog: outcome(() => catalog.identityFor('form', forged)),
    hostileIdentityThroughCatalog: outcome(() => catalog.identityFor('form', hostile)),
    hostileIdentityWithoutCatalog: outcome(() => C.identityFor('form', hostile)),
    inheritedIdentity: outcome(() => C.identityFor('form', inherited)),
    entryReserve: outcome(() => catalog.reserveChildren('form', forged, { children: [] })),
    entryRoute: C.routeIntent(forged),
    entryRouteWithCatalog: C.routeIntent(forged, { catalog }),
    entryRouteThroughCatalog: catalog.routeIntent(forged),
    hostileRouteThroughCatalog: catalog.routeIntent(hostile),
    inheritedRoute: C.routeIntent(inherited),
    inheritedRouteThroughCatalog: catalog.routeIntent(inherited),
    catalogs: [spreadCatalog, protoCatalog, madeCatalog].map((c) => ({
      isCatalog: C.isIntentCatalog(c),
      identity: outcome(() => C.identityFor('form', 'contoso_item|main|item main', { catalog: c })),
      reserve: outcome(() => C.reserveChildren('form', 'contoso_item|main|item main', { catalog: c })),
      route: C.routeIntent({ kind: 'form', key: 'contoso_item|main|item main' }, { catalog: c }),
      routeEntry: C.routeIntent(entry, { catalog: c }),
    })),
    // A look-alike catalog's own methods are the real catalog's closures: they answer for the real catalog.
    madeCatalogOwnMethod: outcome(() => madeCatalog.identityFor('form', 'contoso_item|main|item main')),
  };

  // Two catalogs of the same intents, as two builds in one process make them: equal entries, distinct identities.
  const second = C.createIntentCatalog(writerIntents());
  const other = second.get('form', 'contoso_item|main|item main');
  out.twoCatalogs = {
    equalEntries: JSON.stringify(second.entries()) === JSON.stringify(catalog.entries()),
    sameEntryObject: other === entry,
    entryOfOneThroughTheOther: outcome(() => second.identityFor('form', entry)),
    routeOfOneThroughTheOther: second.routeIntent(entry),
    routeOfOneWithTheOther: C.routeIntent(entry, { catalog: second }),
    routeOfTheOtherWithItsOwn: C.routeIntent(other, { catalog: second }),
    reserveOfOneThroughTheOther: outcome(() => second.reserveChildren('form', entry, { children: [{ locator: 'tab:x', childKind: 'formTab', keyParts: ['x'] }] })),
    empty: (() => { const e = C.createIntentCatalog(); return { size: e.size, entries: plain(e.entries()), isCatalog: C.isIntentCatalog(e) }; })(),
    emptyWithOptions: (() => { const e = C.createIntentCatalog([], { incarnations: null }); return { size: e.size, isCatalog: C.isIntentCatalog(e) }; })(),
  };

  out.refusedIntents = refusedIntentLists().map(([name, list]) => [name, outcome(() => C.createIntentCatalog(list).entries())]);
  out.refusedOptions = [['options null', () => C.createIntentCatalog([], null)], ['options a string', () => C.createIntentCatalog([], 'x')]]
    .map(([name, fn]) => [name, outcome(() => fn().size)]);

  // Incarnations: a retired root's fresh id replaces the stable one, selected by key first, then by identity.
  const stableForm = entry.stableId;
  const stableRule = catalog.get('businessRule', 'require-phone').stableId;
  out.refusedIncarnations = refusedIncarnations(stableForm).map(([name, list]) => [name, outcome(() => C.createIntentCatalog(writerIntents(), { incarnations: list }).size)]);
  const reborn = C.createIntentCatalog(writerIntents(), {
    incarnations: [
      { family: 'form', key: 'contoso_item|main|item main', identity: `{${stableForm.toUpperCase()}}`, rootId: '{C1B2C3D4-0000-4000-8000-0000000000CC}', epoch: 2 },
      // By identity: the rule's key changed, its stable id did not.
      { family: 'rule', key: 'renamed-rule', identity: stableRule, rootId: 'D1B2C3D4-0000-4000-8000-0000000000DD', epoch: 1 },
      // A family and key no declaration has.
      { family: 'dashboard', key: 'gone', identity: 'E1B2C3D4-0000-4000-8000-0000000000EE', rootId: 'F1B2C3D4-0000-4000-8000-0000000000FF', epoch: 3 },
    ],
  });
  out.incarnations = {
    entries: plain(reborn.entries()),
    incarnationOf: [['form', 'contoso_item|main|item main'], ['businessRule', 'require-phone'], ['dashboard', 'gone'], ['view', 'contoso_item|0|active items']].map(([k, key]) => plain(reborn.incarnationOf(k, key))),
    identity: outcome(() => reborn.identityFor('form', 'contoso_item|main|item main')),
    children: outcome(() => reborn.reserveChildren('form', 'contoso_item|main|item main', { children: [{ locator: 'tab:general', childKind: 'formTab', keyParts: ['general'] }] })),
    // A fresh id that is another declaration's stable id makes them one artifact.
    collision: outcome(() => C.createIntentCatalog(writerIntents(), { incarnations: [{ family: 'form', key: 'contoso_item|main|item main', identity: stableForm, rootId: catalog.get('view', 'contoso_item|0|active items').stableId, epoch: 1 }] }).size),
  };
  return out;
}

// --- the registry of create kinds ----------------------------------------------------------------------------------------------

function capabilityAnswers(K) {
  const kinds = [...Object.keys(K.DESCRIPTORS), ...Object.keys(K.NON_ROW_EXCEPTIONS), ...Object.keys(K.KIND_ALIASES),
    'formTab', 'bpfStage', 'fieldPermission', 'customApiRequestParameter', 'sitemap', 'chrat', 'toString', '__proto__', 'constructor', '', undefined, null, 7];
  const sample = {
    view: [{ key: 'v', scope: tableScope('contoso_item'), declaration: { queryType: 0, name: 'V' } }],
    chart: [{ key: 'c', scope: tableScope('contoso_item'), declaration: { name: 'C' } }],
    form: [{ key: 'f', scope: tableScope('contoso_item'), declaration: { formType: 'main', name: 'F' } }],
    dashboard: [{ key: 'd', scope: SOLUTION, declaration: { scopeType: 'Standard', name: 'D' } }],
    fieldSecurityProfile: [{ key: 'p', scope: SOLUTION, declaration: { key: 'p' }, children: [{ locator: 'perm', childKind: 'fieldPermission', declaration: { table: 'Contoso_Item', column: 'contoso_secret' } }] }],
    environmentVariable: [{ key: 'e', scope: SOLUTION, declaration: { schemaName: 'contoso_Var' }, children: [{ locator: 'value', childKind: 'environmentVariableValue' }] }],
    connectionReference: [{ key: 'cr', scope: SOLUTION, declaration: { logicalName: 'contoso_conn' }, boundId: 'A0000000-0000-4000-8000-000000000001' }],
    customApi: [{ key: 'api', scope: SOLUTION, declaration: { uniqueName: 'contoso_Do' }, children: [{ locator: 'in', childKind: 'customApiRequestParameter', declaration: { uniqueName: 'Input' } }] }],
    duplicateRule: [{ key: 'dr', scope: SOLUTION, declaration: { key: 'dr' }, children: [{ locator: 'c1', childKind: 'duplicateRuleCondition', declaration: { key: 'c1' } }] }],
    app: [{ key: 'app', scope: { kind: 'app', solution: SOL, app: 'contoso_app' }, declaration: {} }],
    appaction: [
      { key: 'cmd', scope: tableScope('contoso_item'), declaration: { context: 'Form', location: 'Main', ancestorKeys: ['grp'], controlKey: 'save' } },
      { key: 'cmd-app', scope: { kind: 'app', solution: SOL, app: 'contoso_app' }, declaration: { context: 'Form', location: 'Main', controlKey: 'save' } },
    ],
    businessRule: [{ key: 'r', scope: tableScope('contoso_item'), declaration: { name: 'R' } }],
    bpf: [{ key: 'b', scope: tableScope('contoso_item'), declaration: { name: 'B' }, children: [{ locator: 's', childKind: 'bpfStage', declaration: { stageKey: 's' } }, { locator: 't', childKind: 'bpfStep', declaration: { stageKey: 's', stepKey: 't' } }] }],
    genPage: [{ key: 'page', scope: { kind: 'app', solution: SOL, app: 'contoso_app' }, declaration: { key: 'page' } }],
  };
  const refused = [
    ['a U kind', 'table', { key: 't', scope: SOLUTION }],
    ['an N kind', 'securityRole', { key: 's', scope: SOLUTION }],
    ['an alias', 'command', { key: 'c', scope: tableScope('contoso_item') }],
    ['no options', 'view', undefined],
    ['no key', 'view', { scope: tableScope('contoso_item'), declaration: { queryType: 0, name: 'V' } }],
    ['a wrong scope', 'view', { key: 'v', scope: SOLUTION, declaration: { queryType: 0, name: 'V' } }],
    ['an app-scoped chart', 'chart', { key: 'c', scope: { kind: 'app', solution: SOL, app: 'contoso_app' }, declaration: { name: 'C' } }],
    ['a solution-scoped command', 'appaction', { key: 'c', scope: SOLUTION, declaration: { context: 'Form', location: 'Main', controlKey: 's' } }],
    ['a child with no locator', 'bpf', { key: 'b', scope: tableScope('contoso_item'), declaration: { name: 'B' }, children: [{ childKind: 'bpfStage' }] }],
    ['a null child', 'bpf', { key: 'b', scope: tableScope('contoso_item'), declaration: { name: 'B' }, children: [null] }],
    ['one child locator twice', 'bpf', { key: 'b', scope: tableScope('contoso_item'), declaration: { name: 'B' }, children: [{ locator: 's', childKind: 'bpfStage', declaration: { stageKey: 's' } }, { locator: 's', childKind: 'bpfStage', declaration: { stageKey: 't' } }] }],
    ['a child kind of another root', 'bpf', { key: 'b', scope: tableScope('contoso_item'), declaration: { name: 'B' }, children: [{ locator: 'x', childKind: 'formTab' }] }],
    ['a child kind on a root with none', 'view', { key: 'v', scope: tableScope('contoso_item'), declaration: { queryType: 0, name: 'V' }, children: [{ locator: 'x', childKind: 'formTab' }] }],
    ['an inherited child kind', 'bpf', { key: 'b', scope: tableScope('contoso_item'), declaration: { name: 'B' }, children: [{ locator: 'x', childKind: 'toString' }] }],
    ['a malformed key part', 'connectionReference', { key: 'cr', scope: SOLUTION, declaration: { logicalName: 'bad name' } }],
  ];
  return {
    descriptors: plain(K.DESCRIPTORS),
    nonRow: plain(K.NON_ROW_EXCEPTIONS),
    aliases: plain(K.KIND_ALIASES),
    frozen: [K.DESCRIPTORS, K.NON_ROW_EXCEPTIONS, K.KIND_ALIASES, K.DESCRIPTORS.view, K.DESCRIPTORS.bpf.children].every((o) => Object.isFrozen(o)),
    kinds: kinds.map((k) => ({
      kind: String(k),
      alias: K.kindAliasOf(k),
      known: K.isKnownCreateKind(k),
      capability: outcome(() => { const d = K.capabilityFor(k); return { class: d.class, scope: d.scope === undefined ? null : d.scope, rootKind: d.rootKind === undefined ? null : d.rootKind, gated: !!d.gate, aggregate: d.aggregate, children: d.children ? Object.keys(d.children) : null }; }),
      allocates: outcome(() => K.allocates(k)),
    })),
    intents: Object.entries(sample).flatMap(([kind, list]) => list.map((options) => [kind, outcome(() => K.intentFor(kind, options))])),
    refusedIntents: refused.map(([name, kind, options]) => [name, outcome(() => K.intentFor(kind, options))]),
  };
}

// --- one create's pin scope ----------------------------------------------------------------------------------------------------

async function pinScopeAnswers(P) {
  const log = [];
  const pin = (name, refused) => ({ refused, release: () => log.push(`release ${name}`) });
  const own = P.openPins();
  const fresh = { pins: own.pins.size, wants: own.wants.size, ended: own.ended, keys: Object.keys(own) };
  own.pins.set('view\u0000v1', pin('v1', false));
  own.pins.set('chart\u0000c1', pin('c1', true));
  own.pins.set('view\u0000v2', pin('v2', true));
  own.wants.set('view\u0000v1', '{}');
  const refusals = new Map([['view\u0000v2', 'kept']]);
  P.releasePins(own, refusals);
  const released = {
    log: log.splice(0),
    ended: own.ended,
    pins: own.pins.size,
    wants: own.wants.size,
    refusals: [...refusals].map(([k, v]) => [k, typeof v === 'string' ? v : thrown(v)]),
  };

  // Pushes in flight when the create ends are fenced, and the fences released once the last of them settles.
  const scoped = P.openPins();
  const answers = {
    notAPromise: P.trackPush(scoped, 'view', 'id-0', 'sent') === 'sent',
    noFlyingYet: scoped.flying === undefined,
  };
  let settleA;
  let failB;
  const a = new Promise((resolve) => { settleA = resolve; });
  const b = new Promise((resolve, reject) => { failB = reject; });
  b.catch(() => {});
  answers.samePush = P.trackPush(scoped, 'view', 'A0000000-0000-4000-8000-00000000000A', a) === a;
  P.trackPush(scoped, 'chart', 'B0000000-0000-4000-8000-00000000000B', b);
  P.trackPush(scoped, 'appTheme', 'C0000000-0000-4000-8000-00000000000C', b);
  answers.flying = scoped.flying.size;
  const barrier = {
    pinCreate: ({ collection, idField, id, matches }) => {
      if (id.startsWith('C')) throw new Error('not a row id');
      log.push(`pin ${collection} ${idField} ${id} ${matches({})}`);
      return { release: () => log.push(`unfence ${id}`) };
    },
  };
  const family = { view: { collection: 'savedqueries', idField: 'savedqueryid' }, chart: { collection: 'savedqueryvisualizations', idField: 'savedqueryvisualizationid' } };
  P.fenceLate(scoped, barrier, family);
  answers.fenced = log.splice(0);
  answers.fences = scoped.fences.length;
  settleA('a');
  await a;
  await Promise.resolve();
  answers.afterOne = { flying: scoped.flying.size, log: log.splice(0), fences: scoped.fences === null ? null : scoped.fences.length };
  failB(new Error('lost'));
  await b.catch(() => {});
  await Promise.resolve();
  answers.afterAll = { flying: scoped.flying.size, log: log.splice(0), fences: scoped.fences };

  const idle = P.openPins();
  P.fenceLate(idle, barrier, family);
  const noBarrier = P.openPins();
  P.trackPush(noBarrier, 'view', 'A0000000-0000-4000-8000-00000000000A', new Promise(() => {}));
  P.fenceLate(noBarrier, undefined, family);
  P.fenceLate(noBarrier, {}, family);
  answers.idle = { fences: idle.fences === undefined ? 'none' : idle.fences, log: log.splice(0), noBarrier: noBarrier.fences === undefined ? 'none' : noBarrier.fences };
  return { fresh, released, answers };
}

module.exports = { catalogAnswers, capabilityAnswers, pinScopeAnswers, writerIntents, outcome, plain };
