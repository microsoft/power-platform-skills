'use strict';
// The register of request kinds: which writes may ride in a fenced change set (`transactional`), which follow their
// own rule (`publish`), and which are sent only behind a permit (`permit`). A kind is data, not code, so the evidence
// behind each class sits next to it and a reviewer reads one table.
//
// The rule: a kind is transactional only after live rounds in which a part placed AFTER the write in the same change
// set failed, and the write was undone (the set rolled back). `undone` records those rounds: `{ rounds, of }`, where
// `rounds` were undone out of `of` valid rounds, each with a positive control (the same set without the failing part
// showed the effect). A kind with fewer than MIN_UNDONE_ROUNDS, or with one round that was not undone, is `permit`
// whatever the table says. A kind whose set can run for minutes is never transactional either: a set holds the guard
// row for as long as its write runs, and a takeover's barrier waits that long (`longestMs`: the longest set measured).
//
// A create names how a lost answer is answered after its receipt proved it committed: `clientId` — the platform takes
// an id the caller chose (the entry must carry it; `'*'` for a row, whose id column is the entry's `idField`) — or
// `naturalKey` — a unique name the row is found by (the entry must carry it). A create with neither could only be
// answered by a person, so no transactional create is registered without one.
//
// `path` matches the request path after the API root (any Web API version), lower-cased, no query, e.g. `/savedqueries`,
// `/savedqueries(<guid>)`, `/entitydefinitions(logicalname='cr0f_item')/attributes`.
//
// A row kind (`rowSet`) is not recognised by its set name: a publisher prefix does not make a set a custom table
// (`msdyn_richtextfiles` is a system table's set) and a standard table (`accounts`) has none. Its entry names the set
// it writes (`request.set`); the path must be that set, and never a set another kind of this register names.
//
// `component`: a kind whose target belongs to no table holds a scope of its own, `<component>:<id or name>`, so two
// runs from different solutions that change one choice, web resource, app, site map or publisher exclude each other.
// An action names its target in its payload: `componentField` (AddAppComponents changes the app its `AppId` names) or
// `solutionField` (AddSolutionComponent changes the solution its `SolutionUniqueName` names).
// `ends`: an association changes the rows at both of its ends, so it holds both tables: the entry names the table of
// its own set (`request.table`) and of the related row (`request.relatedTable`); both are checked at admission.

const MIN_UNDONE_ROUNDS = 3;
// A set that may run this long is never transactional: a takeover would wait for it.
const MINUTES_MS = 60000;
// The takeover timeout must exceed the longest admitted set by this factor (the service's own variance).
const TAKEOVER_MARGIN = 2;

const ID = String.raw`\([^)/]+\)`;
const SET = String.raw`[a-z][a-z0-9_]*`;
const re = (s) => new RegExp(`^${s}$`);

// Every kind below was run 3 times with a failing part after the write; each time the write was undone and its
// positive control showed the effect. `longestMs`: the longest such set, or of the same kind in a live build slice.
const undone = (longestMs, extra = '') => ({ undone: { rounds: 3, of: 3 }, longestMs, note: `live: undone 3 of 3 with a failing part after it${extra}` });

const KINDS = Object.freeze([
  // Rows of a table the entry names by its set (`request.set`). Measured on custom tables only.
  { kind: 'row.create', rowSet: true, subject: 'table', op: 'create', method: 'POST', path: re(`/${SET}`), clientId: '*', class: 'transactional', evidence: { undone: { rounds: 28, of: 28 }, longestMs: 1500, note: 'live: undone 28 of 28 (a stale guard or a failing part after it)' } },
  { kind: 'row.update', rowSet: true, subject: 'table', op: 'update', method: 'PATCH', path: re(`/${SET}${ID}`), class: 'transactional', evidence: undone(1500) },
  { kind: 'row.delete', rowSet: true, subject: 'table', op: 'delete', method: 'DELETE', path: re(`/${SET}${ID}`), class: 'transactional', evidence: undone(1500) },

  { kind: 'table.create', subject: 'table', op: 'create', method: 'POST', path: re('/entitydefinitions'), clientId: 'MetadataId', class: 'transactional', evidence: undone(16330, '; the client-chosen MetadataId is kept') },
  { kind: 'column.create', subject: 'table', op: 'create', method: 'POST', path: re(`/entitydefinitions${ID}/attributes`), naturalKey: 'SchemaName', class: 'transactional', evidence: undone(4407) },
  { kind: 'relationship.create', subject: 'table', tables: ['ReferencedEntity', 'ReferencingEntity'], op: 'create', method: 'POST', path: re('/relationshipdefinitions'), naturalKey: 'SchemaName', class: 'transactional', evidence: undone(8155) },
  { kind: 'choice.create', subject: 'none', component: 'choice', op: 'create', method: 'POST', path: re('/globaloptionsetdefinitions'), naturalKey: 'Name', class: 'transactional', evidence: undone(5000) },
  { kind: 'view.create', subject: 'table', op: 'create', method: 'POST', path: re('/savedqueries'), clientId: 'savedqueryid', class: 'transactional', evidence: undone(1624) },
  { kind: 'form.create', subject: 'table', op: 'create', method: 'POST', path: re('/systemforms'), clientId: 'formid', class: 'transactional', evidence: undone(3569) },
  { kind: 'chart.create', subject: 'table', op: 'create', method: 'POST', path: re('/savedqueryvisualizations'), clientId: 'savedqueryvisualizationid', class: 'transactional', evidence: undone(3000) },
  { kind: 'webresource.create', subject: 'none', component: 'webresource', op: 'create', method: 'POST', path: re('/webresourceset'), clientId: 'webresourceid', class: 'transactional', evidence: undone(3000) },
  { kind: 'app.create', subject: 'none', component: 'app', op: 'create', method: 'POST', path: re('/appmodules'), clientId: 'appmoduleid', class: 'transactional', evidence: undone(4260) },
  { kind: 'sitemap.create', subject: 'none', component: 'sitemap', op: 'create', method: 'POST', path: re('/sitemaps'), clientId: 'sitemapid', class: 'transactional', evidence: undone(1396) },
  { kind: 'publisher.create', subject: 'none', component: 'publisher', op: 'create', method: 'POST', path: re('/publishers'), clientId: 'publisherid', class: 'transactional', evidence: undone(2205) },
  { kind: 'solution.create', subject: 'solution', op: 'create', method: 'POST', path: re('/solutions'), clientId: 'solutionid', class: 'transactional', evidence: undone(1067) },
  { kind: 'view.update', subject: 'table', op: 'update', method: 'PATCH', path: re(`/savedqueries${ID}`), class: 'transactional', evidence: undone(3649) },
  { kind: 'form.update', subject: 'table', op: 'update', method: 'PATCH', path: re(`/systemforms${ID}`), class: 'transactional', evidence: undone(1500) },
  // An app setting is written by the SaveSettingValue action, as the SDK writes it.
  { kind: 'appsetting.save', subject: 'none', component: 'setting', componentField: 'SettingName', op: 'action', method: 'POST', path: re('/savesettingvalue'), class: 'transactional', evidence: undone(1335) },
  { kind: 'solution.component.add', subject: 'solution', solutionField: 'SolutionUniqueName', op: 'action', method: 'POST', path: re('/addsolutioncomponent'), class: 'transactional', evidence: undone(2000) },
  { kind: 'app.components.add', subject: 'none', component: 'app', componentField: 'AppId', op: 'action', method: 'POST', path: re('/addappcomponents'), class: 'transactional', evidence: undone(1716) },
  { kind: 'association', rowSet: true, ends: true, subject: 'table', op: 'action', method: 'POST', path: re(`/${SET}${ID}/[a-z0-9_]+/\\$ref`), class: 'transactional', evidence: undone(4057) },
  { kind: 'view.delete', subject: 'table', op: 'delete', method: 'DELETE', path: re(`/savedqueries${ID}`), class: 'transactional', evidence: undone(1452) },
  { kind: 'form.delete', subject: 'table', op: 'delete', method: 'DELETE', path: re(`/systemforms${ID}`), class: 'transactional', evidence: undone(15966) },
  { kind: 'table.delete', subject: 'table', op: 'delete', method: 'DELETE', path: re(`/entitydefinitions${ID}`), class: 'transactional', evidence: undone(32833) },
  { kind: 'app.delete', subject: 'none', component: 'app', op: 'delete', method: 'DELETE', path: re(`/appmodules${ID}`), class: 'transactional', evidence: undone(5833) },
  { kind: 'sitemap.delete', subject: 'none', component: 'sitemap', op: 'delete', method: 'DELETE', path: re(`/sitemaps${ID}`), class: 'transactional', evidence: undone(5833) },
  { kind: 'publisher.delete', subject: 'none', component: 'publisher', op: 'delete', method: 'DELETE', path: re(`/publishers${ID}`), class: 'transactional', evidence: undone(1361) },

  // Publish: the receipt before it and the publish last in its set; a set that did not answer success leaves the
  // published layer suspect and is followed by a plain re-publish (fenced-transport.js).
  { kind: 'publish', subject: 'publish', op: 'publish', method: 'POST', path: re('/publishxml'), class: 'publish', evidence: { undone: null, longestMs: 14000, note: 'live: a stale guard never started it; after a barrier no earlier publish landed; a set that failed after the publish ran tore the published layer, and a re-publish repaired it' } },

  // A publish of everything: exclusive of every other run in the environment (run-rows.js, the environment coordinator).
  { kind: 'publish.all', subject: 'environment', op: 'publish', method: 'POST', path: re('/publishallxml'), class: 'publish', evidence: { undone: null, longestMs: 14000, note: 'as publish; its scope is the whole environment' } },

  // The permit class, listed one by one: a kind that is not in this register is refused at admission, never sent.
  // `terminalOn`: the answers that are this request's own terminal evidence (a synchronous write answered as done);
  // any other answer — a 500, a 202, a lost answer — is an observation and leaves the permit outstanding.
  // Not transactional, on evidence: inside a set it answered 400 after about 92 s, the set rolled back, and the
  // solution was deleted anyway (3 of 3 live rounds, 6 of 6 in all).
  { kind: 'solution.delete', subject: 'solution', op: 'delete', method: 'DELETE', path: re(`/solutions${ID}`), class: 'permit', terminalOn: [204], evidence: { undone: { rounds: 0, of: 3 }, longestMs: 92000, note: 'live: escaped the rollback 3 of 3' } },
  // A solution's own row (its version, its name): never shown undone with its set.
  { kind: 'solution.update', subject: 'solution', op: 'update', method: 'PATCH', path: re(`/solutions${ID}`), class: 'permit', terminalOn: [204], evidence: { undone: null, longestMs: null, note: 'not proven' } },
  // An app setting ROW create (the definition, not its value): never shown undone with its set.
  { kind: 'appsetting.create', subject: 'none', op: 'create', method: 'POST', path: re('/appsettings'), class: 'permit', terminalOn: [201, 204], evidence: { undone: null, longestMs: null, note: 'not proven' } },
  // A file or image column upload: a call of its own (raw bytes), it cannot ride in a change set.
  { kind: 'file.upload', rowSet: true, subject: 'table', op: 'update', method: 'PATCH', path: re(`/${SET}${ID}/[a-z0-9_]+`), class: 'permit', terminalOn: [204], evidence: { undone: null, longestMs: null, note: 'not a change-set request' } },
  // Removing an association: only its create was shown undone.
  { kind: 'association.delete', rowSet: true, ends: true, subject: 'table', op: 'delete', method: 'DELETE', path: re(`/${SET}${ID}/[a-z0-9_]+/\\$ref`), class: 'permit', terminalOn: [204], evidence: { undone: null, longestMs: null, note: 'not proven' } },
].map((k) => Object.freeze({ ...k, evidence: Object.freeze({ ...k.evidence }) })));

/** The register's record of `kind`, or null (an unknown kind: the caller holds). */
const kindOf = (kind, register = KINDS) => register.find((k) => k.kind === kind) || null;

/**
 * The class a kind has on its evidence, or null for an unknown kind. `transactional` needs MIN_UNDONE_ROUNDS undone
 * rounds and none that was not; any kind whose set can run for minutes is `permit`.
 */
function classOf(kind, register = KINDS) {
  const k = kindOf(kind, register);
  if (!k) return null;
  if (k.class === 'permit') return 'permit';
  if (k.evidence.longestMs !== null && k.evidence.longestMs >= MINUTES_MS) return 'permit';
  if (k.class === 'publish') return 'publish';
  const u = k.evidence.undone;
  return u && u.rounds >= MIN_UNDONE_ROUNDS && u.rounds === u.of ? 'transactional' : 'permit';
}

/** The request path the register matches: no origin or API root, no query, lower-cased. */
const barePathOf = (path) => String(path).replace(/^https?:\/\/[^/]+\/api\/data\/v\d+\.\d+/i, '').split('?')[0].toLowerCase();

// Sets this register names for kinds of their own (the literal start of each pattern: `savedqueries` from the
// pattern of `/savedqueries(<id>)`), and system sets this engine writes only through such kinds. A row kind takes none.
const SYSTEM_SETS = ['appmodulecomponents', 'solutioncomponents', 'settingdefinitions', 'roles', 'workflows', 'organizations', 'systemusers'];
const namedSets = (register) => new Set([...SYSTEM_SETS, ...register.filter((k) => !k.rowSet).map((k) => (/^\^\\?\/([a-z0-9_]+)/.exec(k.path.source) || [])[1]).filter(Boolean)]);

/**
 * Does `method path` fit the kind's pattern? A row kind fits only the set its entry names (`request.set`), and only
 * when that set is not one this register names for another kind.
 */
function fits(kind, method, path, request = null, register = KINDS) {
  const k = kindOf(kind, register);
  if (!k) return false;
  const bare = barePathOf(path);
  if (k.method !== String(method).toUpperCase() || !k.path.test(bare)) return false;
  if (!k.rowSet) return true;
  const set = request && typeof request.set === 'string' ? request.set.toLowerCase() : null;
  const first = bare.split('/')[1].split('(')[0];
  return Boolean(set) && first === set && !namedSets(register).has(set);
}

/**
 * The first registered kind a request fits, or null: a request no kind fits is not admitted. For planners. A row kind
 * is never named here: only an entry that names its set is a row write.
 */
function kindFor(method, path, register = KINDS) {
  const k = register.find((x) => !x.rowSet && fits(x.kind, method, path, null, register));
  return k ? k.kind : null;
}

/** The longest set of the given kinds, measured (0 when none is known). */
function longestSetMs(kinds, register = KINDS) {
  return Math.max(0, ...kinds.map((k) => (kindOf(k, register) && kindOf(k, register).evidence.longestMs) || 0));
}

module.exports = { KINDS, kindOf, classOf, fits, kindFor, longestSetMs, MIN_UNDONE_ROUNDS, MINUTES_MS, TAKEOVER_MARGIN };
