'use strict';
// The read-back of a metadata create whose answer is uncertain (entity-provision.js provisionDataModelSteps): the create of a table, of a
// column on its own, of a Customer column, of a relationship, or the change set that creates a new table's ordinary columns. When a metadata
// create's answer is uncertain, the build reads the intended metadata. It continues only when the required identities match; otherwise it
// stops without sending that create again in this run. docs/architecture.md, "Metadata creates whose answer is uncertain", gives the rules.
const { mustNotResend, markLostWriteStopped, settledStop, ownSettled, invocationClaims, takeId, runStopped } = require('../../transport/write-outcome.js');
const { SQL_DEADLOCK_VICTIM } = require('../../transport/http-client.js');
const { writeNotDispatched, takeRefusedUnsent, SERVICE_PROTECTION_CODES } = require('../../transport/answer-evidence.js');
const { createProvedUnsent } = require('../../transport/unanswered-create.js');
const { refusal } = require('../../transport/retry-policy.js'); const { partIdentity } = require('../../transport/insert-outcome.js');
const { requestClientOf, ABSENT, isList, isRecord, ownString, answerStatus, answerBody, inspect, idOf, ownValue, nameIn, errorRecord, jsonOf, historyOf, snapshotOwn, summaryOf, keyedRead, failureChain, openRecorder, WriteEvidence, inventoryAnswer, readFailed } = require('../../transport/dataverse-requests.js');
const { odataLit } = require('../../contract/odata.js');
const { diagnosticText } = require('../../contract/token-shapes.js');
const { GUID_RE, DEPLOYED_TYPE_NAME, LOCAL_SET, CASTS, variantOf } = require('./schema-feature-contract.js');
const { castPath, holderFromCast, compareRelationship, describeRelationship, describeIncomplete } = require('./relationship-metadata.js');

// A lost table create the guard below does not classify: `readTable` (findExistingTable) again a second apart while missing, up to three reads (a
// new table can read as missing for a moment, #796). Answers what it found, or null: the caller stops, as missing is no proof the create did not run.
async function readBackLostTable(readTable, { sleep, attempts = 3 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await sleep(1000);
    let found;
    try { found = await readTable(); } catch { return null; }
    if (found) return found;
  }
  return null;
}

// What the maker is told when the read-back cannot find the table: the build stops rather than send the create a second time.
const lostTableStopNote = (schemaName) => `the answer to the create of table ${schemaName} was lost and the table cannot be read back yet, so the build stops here rather than send the create again \u2014 run the build again: it reads the table first and creates it only if it is not there`;

// The words of the one-by-one fallback after a refusal its own answer proved (afterRefusedBatch), as the build has always said them: the status
// and the platform's message when the failure's words carry one, else those words, each made safe to show (diagnosticText), e.g.
//   HTTP 400 from https://contoso.crm.dynamics.com/api/data/v9.0/$batch: {"error":{"code":"0x80040203","message":"Invalid argument."}}   ->   HTTP 400: Invalid argument.
// Only the fallback and an answer decideBatch found lost are said this way; every other diagnostic of a settlement is said in a closed form
// (decideBatch's `said`, transport/dataverse-requests.js summaryOf), which names no words of the failure at all.
function briefReason(err) {
  const text = String((err && err.message) || err);
  const status = /^HTTP (\d{3})\b/.exec(text);
  const platform = /"message"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text);
  let reason = text;
  if (platform) {
    try { reason = `${status ? `HTTP ${status[1]}: ` : ''}${JSON.parse(platform[1])}`; } catch { /* keep the whole text */ }
  }
  reason = diagnosticText(reason).replace(/\s+/g, ' ').trim();
  return reason.length > 300 ? `${reason.slice(0, 297)}...` : reason;
}

// The request client a read-back is made with, or null when there is none to read with (keyedRead then answers a failed read, and the build stops).
function readerOf(provision) {
  const raw = provision && requestClientOf(provision);
  return raw && typeof raw.get === 'function' ? raw : null;
}

// ---- What the create's own answer proves ----------------------------------------------------------------------------------------------------------
// Each create's path in the SDK's ConnectionError `url`, e.g. https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions(LogicalName='contoso_ticket')/Attributes.
// Only the create's own request counts: a later read or update the SDK makes in the same call fails under its own path, handled as it always was.
const CREATE_PATHS = Object.freeze({
  table: /\/EntityDefinitions$/,
  column: /\/EntityDefinitions\([^/]*\)\/Attributes$/,
  customer: /\/CreateCustomerRelationships$/,
  relationship: /\/RelationshipDefinitions$/,
  batch: /\/\$batch$/,
});
function pathOf(url) {
  const bare = url.split('?')[0];
  try { return decodeURIComponent(bare); } catch { return bare; }
}

// This invocation ended a handed-over request (no status): Node's abort, or e.g. `Transport failure reaching <url>: Request failed: The request was cancelled`.
// Read on the own-data links of failureChain (transport/dataverse-requests.js), by the call-exit adapter (cancelledAtExit) only.
const CANCELLED = /(?:^|: )Request failed: The request was cancel+ed$/;
const invocationEnded = (chain) => chain.some((l) => l.code === 'ABORT_ERR' || (typeof l.message === 'string' && CANCELLED.test(l.message)));
// The call-exit adapter: whether a value a call threw, or one of its own writes rejected with, is this invocation's cancellation. It is only ever
// a veto - it stops everything after it - and never proves a refusal, chooses words or lets anything be written.
const cancelledAtExit = (err) => invocationEnded(failureChain(err));

// A SQL deadlock victim's answer, which ran nothing - live-captured, an HTTP 500 whose body is
//   {"error":{"code":"0x80044150","message":" Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205"}}
const sqlDeadlock = (error) => !!error && error.code === '0x80044150' && SQL_DEADLOCK_VICTIM.test(error.message);

// What a write's own rejection states, read by the recorder when the write settles (transport/dataverse-requests.js openRecorder): `ended` when it
// is this invocation's cancellation, and its first code that is a code - read on failureChain's own-data links only, for the veto and the words.
// Whether it was sent is NOT read here, nor anywhere from the value thrown: only what the plugin's HTTP client told this dispatch's receipt says so.
function rejectionOf(e) {
  const chain = failureChain(e);
  const code = chain.map((l) => l.code).find((c) => typeof c === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(c) && c !== 'CONNECTION_ERROR');
  return { ended: cancelledAtExit(e), code: code || null };
}
// Sends the change set through `send(rec)` with a recorder of its own (the caller hands its options over with `rec.hand` and passes `rec.tap`),
// and answers `{ failed, evidence, veto?, keep? }`: the call's sealed WriteEvidence, sealed once after the call settled; for a failure, the
// call-exit veto and `keep`, the only holder of the value the call threw - for the words of the display and the cause of a stop, never read
// for a decision.
async function sendChangeSet(send) {
  const rec = openRecorder({ rejection: rejectionOf, unsent: takeRefusedUnsent });
  try {
    await send(rec);
    return { failed: false, evidence: rec.seal() };
  } catch (err) {
    return { failed: true, evidence: rec.seal(err), veto: cancelledAtExit(err), keep: () => err };
  }
}

// ---- What a single create's own answer proves ---------------------------------------------------------------------------------------------------
// A table's, a column's, a Customer column's or a relationship's create is answered by the SDK's ConnectionError of the create's own request
// (`url` under CREATE_PATHS): 'ended' (this invocation cancelled it after handover), 'uncertain' (a 5xx but a deadlock victim's 500 with no send
// in doubt, or no status from a write the transport may have made), or 'other' (anything else, which is handled as it always was). Read on
// failureChain's own-data links: no getter runs, no inherited field counts, and a status that is not a whole number proves nothing.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors
function singleKind(err, family) {
  const chain = failureChain(err);
  const sent = chain.find((l) => l.code === 'CONNECTION_ERROR' && typeof l.url === 'string');
  if (!sent || !CREATE_PATHS[family].test(pathOf(sent.url))) return 'other';
  if (sent.statusCode === undefined || sent.statusCode === 0) {
    if (createProvedUnsent(sent.err) || writeNotDispatched(sent.cause)) return 'other';
    return cancelledAtExit(err) ? 'ended' : chain.some((l) => mustNotResend(l.err)) ? 'uncertain' : 'other';
  }
  const status = answerStatus({ status: sent.statusCode });
  if (status === undefined || status < 500) return 'other';
  const history = historyOf(sent.cause);
  if (status === 500 && history !== 'doubt' && history !== 'malformed' && sqlDeadlock(errorRecord(typeof sent.cause === 'string' ? jsonOf(sent.cause) : sent.cause))) return 'other';
  return 'uncertain';
}
// Whether `err` leaves open whether the create ran. A cancellation after handover ends this invocation: it throws the stop (endedStop).
function uncertainCreate(err, family, claims) {
  const kind = singleKind(err, family);
  if (kind === 'ended') throw endedStop(err, family, claims);
  return kind === 'uncertain';
}

// ---- The one decision of a change set's failure ---------------------------------------------------------------------------------------------------
// decideBatch is the only judgement of what the failure of the change set that creates a new table's ordinary columns proves, and it is pure: the
// plan (`count` operations sent, `lagCodes` the platform's codes of the table's lag), the call's sealed WriteEvidence (dataverse-requests.js
// openRecorder) and the call-exit veto (cancelledAtExit) in, a frozen `{ kind, wording, said, lag }` out:
//   kind     'ended' (stop: nothing is read or written), 'keyed' (each column read by its key: settleBatch), 'readOnce' (one read of the table's
//            columns, then the fallback), 'refused' (the fallback, one column at a time - or the table's lag, when `lag` names its code);
//   wording  'base' (the failure's words, as the build always said them), 'throttled', 'lost' (the same words, after an answer that was lost),
//            'quiet' (no warning on a full match), or 'said' (`said` only);
//   said     the call's own answer in a closed form: `HTTP <status>`, with the platform's code when it states one; a rejection's code; or
//            'no HTTP status'.
// Evidence that is not a recorder's, or a call the session did not bind, proves nothing: each column is read by its key - but a call a lease refused
// before the transport (`refused`: the session never reached a client) sent nothing. Options never handed over, or a bound call that made no write,
// sent nothing: the fallback. Otherwise the call's one `$batch` write decides, by an allow-list in which nothing that lets a column be written
// again is given without a clean account of the call's sends that the plugin's own HTTP client gave this dispatch's receipt (dataverse-requests.js
// toldOf). And none of it is given at all unless the call's evidence is `granted` - sent, or refused by its lease, under the write permission of
// a stock apply composition (transport/write-outcome.js): otherwise everything but a cancellation is read by its key, whatever the answer says:
//   rejected       proved never dispatched, or a 401 whose fresh credential could not be had, by what the plugin's HTTP client told this
//                  dispatch's receipt alone with a clean account: 'refused' ('readOnce' for the 401, as before); else 'keyed';
//   500            a deadlock victim, plain or in its change set, with a clean account: 'readOnce'; any other 5xx, or no status: 'keyed';
//   2xx            an outer 200 whose change set names every operation sent, with a clean account of its sends, all of one kind: deadlock victims
//                  ('readOnce'), service protection refusals ('refused', throttled) or ordinary refusals ('refused'); else 'keyed' - quietly
//                  when every operation it names succeeded;
//   429            a service protection refusal, plain or of every operation it names, with a clean account of its sends: 'refused', throttled;
//   another 4xx    but 401, 408 and 425, with a clean account: the platform's error, or a change set of ordinary refusals: 'refused' - for a 400
//                  whose first operation states one of `lagCodes`, `lag` is that code;
// anything else 'keyed'. A change set is read by dataverse-requests.js changeSetOf alone, over its framing as received; an operation counts only
// with an id it sent.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/api-limits#retry-operations
function decideBatch(plan, evidence, veto) {
  const valid = WriteEvidence.is(evidence);
  const writes = valid ? evidence.writes : [];
  const slot = writes.length === 1 && writes[0].exact === true && writes[0].pending !== true ? writes[0] : null;
  const answer = slot && !slot.thrown ? slot : null;
  const code = answer && answer.error && /^0x[0-9a-f]{8}$/.test(answer.error.code || '') ? answer.error.code : null;
  const said = slot && slot.thrown ? slot.code || 'no HTTP status' : answer && answer.status !== null ? `HTTP ${answer.status}${code ? ` (${code})` : ''}` : 'no HTTP status';
  // A cancellation ends the run, and a keyed read is what every other failure gets: only those two need no permission - and options never
  // handed over, which the caller's own code knows before any SDK is called: the change set was never invoked, so no one sent any of it.
  const granted = valid && (evidence.granted === true || evidence.handed === false);
  const out = (kind, wording, lag = null) => Object.freeze(granted || kind === 'ended' || kind === 'keyed' ? { kind, wording, said, lag } : { kind: 'keyed', wording: 'said', said, lag: null });
  if (veto === true || writes.some((w) => w.ended === true)) return out('ended', 'said');
  if (!valid) return out('keyed', 'said');
  if (!evidence.handed) return out('refused', 'base');
  if (!evidence.bound) return evidence.refused === true ? out('refused', 'base') : out('keyed', 'said');
  if (!writes.length) return out('refused', 'base');
  if (!slot) return out('keyed', 'said');
  if (slot.thrown) return slot.unsent ? out('refused', 'base') : slot.unauthorized ? out('readOnce', 'base') : out('keyed', 'lost');
  const { status, history, error } = answer;
  const parts = answer.parts && answer.parts.every((p) => p.id <= plan.count) ? answer.parts : null;
  const kinds = (parts || []).map((p) => (!p.error ? null : p.status === 500 ? (sqlDeadlock(p.error) ? 'deadlock' : null)
    : p.status === 429 ? (SERVICE_PROTECTION_CODES.has(p.error.code) ? 'throttled' : null)
      : p.status >= 400 && p.status <= 499 && p.status !== 408 && p.status !== 425 ? 'refused' : null));
  const uniform = kinds.length > 0 && kinds[0] !== null && kinds.every((k) => k === kinds[0]) ? kinds[0] : null;
  const clean = history === 'clean';
  if (status === null) return out('keyed', 'lost');
  if (status === 500) return clean && (sqlDeadlock(error) || uniform === 'deadlock') ? out('readOnce', 'base') : out('keyed', 'lost');
  if (status > 500) return out('keyed', 'lost');
  if (status >= 200 && status < 300) {
    if (status === 200 && clean && uniform && parts.length === plan.count) return uniform === 'deadlock' ? out('readOnce', 'base') : out('refused', uniform === 'throttled' ? 'throttled' : 'base');
    return out('keyed', answer.succeeded === true ? 'quiet' : 'lost');
  }
  if (status < 400 || status === 401 || status === 408 || status === 425 || !clean) return out('keyed', 'said');
  if (status === 429) return (answer.multipart ? uniform === 'throttled' : !!error && SERVICE_PROTECTION_CODES.has(error.code)) ? out('refused', 'throttled') : out('keyed', 'said');
  if (answer.multipart ? uniform !== 'refused' : !error) return out('keyed', 'said');
  const lag = status === 400 && parts && plan.lagCodes.has(parts[0].error.code) ? parts[0].error.code : null;
  return out('refused', 'base', lag);
}
const FAMILY_WORDS = Object.freeze({ table: 'a table', column: 'a column', customer: 'a Customer column', relationship: 'a relationship', batch: 'the ordinary columns of a table' });
function endedStop(err, family, claims, said = summaryOf(err)) {
  const stop = new Error(`this run cancelled the create of ${FAMILY_WORDS[family]} after it was handed over (${said}). A cancellation after handover ends this invocation; it does not prove that the create did not run, so the build stops here and sends nothing more in this run`, { cause: err });
  return settledStop(markLostWriteStopped(stop), { createFailure: err }, claims);
}

// ---- The keyed reads ------------------------------------------------------------------------------------------------------------------------------
// Each answers a state - 'match' (with `id`, and the create's answer as `value`), 'absent' (a 404), 'conflict', 'unproved' or 'failed' - with `get`
// (the path, no query) and `why`. Each answer's fields are taken once, as own data, into a copy of the reader's own (snapshotOwn), and only the copy
// is read: a getter is never run, an inherited field is not the answer's, and no later reading sees a field change (transport/dataverse-requests.js).
const ROUNDS = 3;
const ROUND_MS = 1000;

// A table, by its logical name:
//   GET /EntityDefinitions(LogicalName='contoso_ticket')?$select=LogicalName,EntitySetName,SchemaName,MetadataId
//   -> { "LogicalName": "contoso_ticket", "EntitySetName": "contoso_tickets", "SchemaName": "contoso_ticket", "MetadataId": "<guid>" }
// The table GET is keyed by logical name and checks the exact sent schema name: another spelling is another table's.
async function readTable(raw, entity) {
  const logical = entity.schemaName.toLowerCase();
  const read = await keyedRead(raw, `/EntityDefinitions(LogicalName='${odataLit(logical)}')?$select=LogicalName,EntitySetName,SchemaName,MetadataId`);
  if (read.state !== 'found') return read;
  const { get } = read;
  const body = snapshotOwn(read.body, ['SchemaName', 'LogicalName', 'EntitySetName', 'MetadataId']);
  const [schema, logicalName, entitySet] = ['SchemaName', 'LogicalName', 'EntitySetName'].map((key) => nameIn(body, key));
  if (schema && schema !== entity.schemaName) return { state: 'conflict', get, why: `it reads back with schema name ${schema}` };
  if (logicalName && logicalName !== logical) return { state: 'conflict', get, why: `it reads back with logical name ${logicalName}` };
  const id = idOf(body);
  if (!schema || !logicalName || !id || !entitySet) return { state: 'unproved', get, why: 'the answer does not state its name, its id and its entity set name' };
  return { state: 'match', get, id, value: { logicalName: logical, entitySetName: entitySet } };
}

// A column, by its table's and its own logical name, and its type by name (DEPLOYED_TYPE_NAME):
//   GET /EntityDefinitions(LogicalName='contoso_ticket')/Attributes(LogicalName='contoso_size')?$select=MetadataId,LogicalName,SchemaName,AttributeTypeName,SourceType
//   -> { "MetadataId": "<guid>", "LogicalName": "contoso_size", "SchemaName": "contoso_Size", "AttributeTypeName": { "Value": "IntegerType" }, "SourceType": 0 }
// Only an ordinary column (SourceType 0, not 1 calculated or 2 rollup) is the one an ordinary create made. Text, email and auto-number share
// StringType, so kinds are told apart by the cast (readVariant). A Customer, Calculated, Rollup or global choice column is not proved, so each stops.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/attributemetadata
async function readColumn(raw, tableLogical, c) {
  const logical = c.schemaName.toLowerCase();
  const key = `/EntityDefinitions(LogicalName='${odataLit(tableLogical)}')/Attributes(LogicalName='${odataLit(logical)}')`;
  const read = await keyedRead(raw, `${key}?$select=MetadataId,LogicalName,SchemaName,AttributeTypeName,SourceType`);
  if (read.state !== 'found') return read;
  const { get } = read;
  const body = snapshotOwn(read.body, ['MetadataId', 'LogicalName', 'SchemaName', 'AttributeTypeName', 'SourceType']);
  const typeName = ownString(snapshotOwn(body.AttributeTypeName, ['Value']), 'Value');
  const [logicalName, schema] = [nameIn(body, 'LogicalName'), nameIn(body, 'SchemaName')];
  const want = DEPLOYED_TYPE_NAME[c.type || 'Text'];
  const source = body.SourceType;
  if (logicalName && logicalName !== logical) return { state: 'conflict', get, why: `it reads back with logical name ${logicalName}` };
  if (schema && schema !== c.schemaName) return { state: 'conflict', get, why: `it reads back with schema name ${schema}` };
  if (typeName !== undefined && typeName !== want) return { state: 'conflict', get, why: `it reads back as ${nameIn({ typeName }, 'typeName') || 'another type'}, not the ${want} declared` };
  if (source === 1 || source === 2) return { state: 'conflict', get, why: `it reads back as a ${source === 1 ? 'calculated' : 'rollup'} column` };
  const id = idOf(body);
  if (!id || !logicalName || !schema || !typeName || source !== 0) return { state: 'unproved', get, why: 'the answer does not state its name, its id, its type and that it is an ordinary column' };
  if (c.type === 'Customer') return { state: 'unproved', get, why: 'a Customer column is made with two relationships, which this read does not prove' };
  if (c.source === 'Calculated' || c.source === 'Rollup') return { state: 'unproved', get, why: `this read does not prove the column's ${c.source.toLowerCase()} definition` };
  if (c.globalChoice !== undefined) return { state: 'unproved', get, why: 'this read does not prove the column\'s global choice' };
  return (await readVariant(raw, key, id, c)) || { state: 'match', get, id, value: { logicalName: logical, metadataId: id } };
}

// A column's own cast, held to variantOf (schema-feature-contract.js) - its kind as stated by itself, a text or null, or `{ "Value": text }` for
// FormatName and DateTimeBehavior:
//   GET .../Attributes(LogicalName='contoso_title')/Microsoft.Dynamics.CRM.StringAttributeMetadata?$select=MetadataId,AutoNumberFormat,FormatName
//   -> { "MetadataId": "<guid>", "AutoNumberFormat": null, "FormatName": { "Value": "Text" } }
//   GET .../Attributes(LogicalName='contoso_status')/Microsoft.Dynamics.CRM.PicklistAttributeMetadata?$select=MetadataId&$expand=OptionSet($select=IsGlobal)
//   -> { "MetadataId": "<guid>", "OptionSet": { "IsGlobal": false, ... } }
// Null when it is the column declared, else the state to answer: no id or field proves nothing; another id or kind is another column. An
// auto-number column's fields are held exactly, case included; the other fields are the platform's names for a kind.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/stringattributemetadata
async function readVariant(raw, key, id, c) {
  const want = variantOf(c);
  if (want === null) return { state: 'unproved', get: key, why: 'the column declares no auto-number format a read can hold it to' };
  if (!want.length) return null;
  const select = ['MetadataId', ...want.map(([field]) => field).filter((field) => field !== 'OptionSet')].join(',');
  const read = await keyedRead(raw, `${key}/Microsoft.Dynamics.CRM.${CASTS[c.type || 'Text']}AttributeMetadata?$select=${select}${want[0][1] === LOCAL_SET ? '&$expand=OptionSet($select=IsGlobal)' : ''}`);
  if (read.state !== 'found') return read;
  const { get } = read;
  const body = snapshotOwn(read.body, ['MetadataId', ...want.map(([field]) => field)]);
  const castId = idOf(body);
  if (!castId) return { state: 'unproved', get, why: 'its typed details do not state its id' };
  if (castId.toLowerCase() !== id.toLowerCase()) return { state: 'conflict', get, why: `its typed details state another id (${castId})` };
  for (const [field, expected] of want) {
    if (expected === LOCAL_SET) {
      const global = ownValue(snapshotOwn(body.OptionSet, ['IsGlobal']), 'IsGlobal');
      if (global === true) return { state: 'conflict', get, why: 'its choice is a global one, not its own as declared' };
      if (global !== false) return { state: 'unproved', get, why: 'its typed details do not state that its choice is its own' };
      continue;
    }
    const held = body[field];
    // FormatName and DateTimeBehavior are the platform's records `{ "Value": text }` (StringFormatName, DateTimeBehavior); bare text there is no statement of either.
    const value = field === 'FormatName' || field === 'DateTimeBehavior' ? (isRecord(held) ? ownString(snapshotOwn(held, ['Value']), 'Value') : undefined) : held === null || typeof held === 'string' ? held : undefined;
    if (value === undefined) return { state: 'unproved', get, why: `its typed details do not state its ${field}` };
    const same = expected === null ? !value : c.type === 'AutoNumber' || field === 'AutoNumberFormat' ? value === expected
      : typeof value === 'string' && value.toLowerCase() === String(expected).toLowerCase();
    if (!same) return { state: 'conflict', get, why: `its ${field} reads back as ${!value ? 'none' : nameIn({ value }, 'value') || 'another value'}, not ${expected || 'none'} as declared` };
  }
  return null;
}
// What each kind of relationship's cast must state, as usable names (nameIn), for compareRelationship to be handed it.
const CAST_FIELDS = Object.freeze({
  OneToMany: Object.freeze(['ReferencedEntity', 'ReferencingEntity', 'ReferencingAttribute']),
  ManyToMany: Object.freeze(['Entity1LogicalName', 'Entity2LogicalName', 'IntersectEntityName', 'Entity1IntersectAttribute', 'Entity2IntersectAttribute']),
});
const KINDS = Object.freeze({ OneToManyRelationship: 'OneToMany', ManyToManyRelationship: 'ManyToMany' });

// A relationship by its schema name: type and id from the base read, then its cast (castPath), held to the declaration (compareRelationship):
//   GET /RelationshipDefinitions(SchemaName='contoso_parent_ticket')?$select=MetadataId,SchemaName,RelationshipType
//   -> { "MetadataId": "<guid>", "SchemaName": "contoso_parent_ticket", "RelationshipType": "OneToManyRelationship" }
//   GET /RelationshipDefinitions(SchemaName='contoso_parent_ticket')/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata?$select=SchemaName,ReferencedEntity,ReferencingEntity,ReferencingAttribute
// The key is case-sensitive, so a schema name that reads back in another case, in either answer, is another relationship's.
async function readRelationship(raw, schema, declared) {
  const key = `/RelationshipDefinitions(SchemaName='${odataLit(schema)}')`;
  const read = await keyedRead(raw, `${key}?$select=MetadataId,SchemaName,RelationshipType`);
  if (read.state !== 'found') return read;
  const body = snapshotOwn(read.body, ['MetadataId', 'SchemaName', 'RelationshipType']);
  const named = nameIn(body, 'SchemaName');
  const type = ownString(body, 'RelationshipType');
  const kind = type !== undefined && Object.prototype.hasOwnProperty.call(KINDS, type) ? KINDS[type] : null;
  if (named && named !== schema) return { state: 'conflict', get: read.get, why: `it reads back with schema name ${named}` };
  if (kind && kind !== declared.type) return { state: 'conflict', get: read.get, why: `it reads back as a ${kind} relationship` };
  const id = idOf(body);
  if (!named || !kind || !id) return { state: 'unproved', get: read.get, why: 'the answer does not state its name, its id and its type' };
  const read2 = await keyedRead(raw, castPath(schema, kind));
  if (read2.state !== 'found') return read2;
  const { get } = read2;
  const cast = snapshotOwn(read2.body, ['SchemaName', 'MetadataId', ...CAST_FIELDS[kind]]);
  const castSchema = nameIn(cast, 'SchemaName');
  if (castSchema && castSchema !== schema) return { state: 'conflict', get, why: `its details read back with schema name ${castSchema}` };
  // A cast that states an id is held to the base read's: one that is not a GUID, or is the nil one, proves nothing; another is another relationship.
  const castId = inspect(cast, 'MetadataId') === ABSENT ? undefined : idOf(cast);
  if (castId === null) return { state: 'unproved', get, why: 'its details state an id that is not one' };
  if (castId !== undefined && castId.toLowerCase() !== id.toLowerCase()) return { state: 'conflict', get, why: `its details state another id (${castId})` };
  const stated = { SchemaName: castSchema };
  for (const field of CAST_FIELDS[kind]) stated[field] = nameIn(cast, field);
  const unstated = ['SchemaName', ...CAST_FIELDS[kind]].filter((field) => !stated[field]);
  if (unstated.length) return { state: 'unproved', get, why: `its details do not state ${unstated.join(', ')} as usable names` };
  const holder = holderFromCast(stated, kind);
  const verdict = compareRelationship(declared, holder);
  if (verdict.state === 'different') return { state: 'conflict', get, why: `it reads back as ${describeRelationship(holder)}; the spec declares ${describeRelationship(declared)}` };
  if (verdict.state === 'incomplete') return { state: 'unproved', get, why: describeIncomplete(verdict.missing) };
  return { state: 'match', get, id, value: { metadataId: id, holder } };
}

// ---- Settling ---------------------------------------------------------------------------------------------------------------------------------------
//
// A stop here holds for the invocation: settledStop registers it on the invocation's claims (write-outcome.js runStopped). The create's failure is
// kept as cause / `createFailure`, the read's apart as `readFailure` and, when the GET threw, the value it threw as `readError` - each as it was, outside
// the words. Each diagnostic is said from closed forms only - the failure as summaryOf says it, the GET made, and the read's own `why`.

const readWords = (last) => (last.state === 'absent' ? `still reads as missing after ${ROUNDS} reads a second apart`
  : last.state === 'failed' ? `failed (${last.why})` : `does not prove it is the one declared (${last.why})`);
const uncertain = (original, target, said = summaryOf(original)) => `the answer to the create of ${target} was uncertain (${said})`;
const readFailureOf = (last) => ({ get: last.get, state: last.state, why: last.why });

// The stop of a read that did not match: a conflict is a refusal; anything else is also marked lost-write-stopped (write-outcome.js).
function stopped(original, target, last, warn, claims, said) {
  if (last.state === 'conflict') {
    return settledStop(refusal(`${uncertain(original, target, said)}, and GET ${last.get} found another one: ${last.why}. The build stops here and does not send the create again in this run`, { cause: original }), { createFailure: original }, claims);
  }
  const note = `${uncertain(original, target, said)}, and GET ${last.get} ${readWords(last)}, so the build stops here and does not send the create again in this run`;
  if (typeof warn === 'function') warn(note);
  return settledStop(markLostWriteStopped(refusal(note, { cause: original })), { createFailure: original, readFailure: readFailureOf(last), ...('error' in last ? { readError: last.error } : {}) }, claims);
}

// Takes `id`, as something read back states it, for `intent` ('table:<logical>', 'column:<table>.<column>', 'relationship:<schema>', the last
// case-sensitive as its key is) in the invocation's ledger (write-outcome.js takeId): answers null, or the stop of one that does not hold. `lead`
// says what was uncertain.
function takeRead(claims, id, intent, lead, original) {
  const clash = claims instanceof Map ? takeId(claims, id, intent) : null;
  if (!clash) return null;
  const why = clash.owner ? `is the one already found for ${clash.owner}` : `is not the one already found for it (${clash.had})`;
  return settledStop(refusal(`${lead}, and the id it reads back with (${id.toLowerCase()}) ${why}, so it is not used and the create is not sent again in this run`, { cause: original }), { createFailure: original }, claims);
}
// The same for a column refused with its new table's lag (HTTP 400 `code`) and then read on it (entity-provision.js recoverRefusedBatch,
// createInLagWindow): it is reused, and `warn` says so, once no other thing has its id. Answers null, or the stop.
function adoptInLag(id, { window, column, code, original, warn, claims }) {
  const refused = `column ${window.schemaName}.${column.schemaName} was refused (HTTP 400 ${code})`;
  const stop = takeRead(claims, id, `column:${window.logical}.${column.schemaName.toLowerCase()}`, refused, original);
  if (!stop && typeof warn === 'function') warn(`${refused} and then found on the table, so it is reused`);
  return stop;
}
// The same for what was adopted after an uncertain create: it is kept in the claims too, lower-case id -> intent and intent -> id, so that a later
// attempt reads it again by its key. Throws the stop.
function claim(claims, id, intent, lead, original) {
  const stop = takeRead(claims, id, intent, lead, original);
  if (stop) throw stop;
  if (claims instanceof Map) claims.set(id.toLowerCase(), intent).set(intent, id.toLowerCase());
}
// Every column of `map` claimed for `table`; answers the stop of a claim that does not hold, else null.
function claimColumns(claims, map, table, lead, original) {
  try {
    for (const [c, v] of map) claim(claims, v.metadataId, `column:${table.logicalName}.${c.schemaName.toLowerCase()}`, lead, original);
    return null;
  } catch (e) { return e; }
}

// Whether an earlier attempt of this invocation adopted the table after an uncertain create (settleTable).
const adoptedTable = (claims, entity) => claims instanceof Map && claims.has(`table:${entity.schemaName.toLowerCase()}`);

// Reads `read()` at once, then up to twice more a second apart while missing; answers the match's `value`, else throws (stopped).
async function settleCreate({ original, target, intent, read, sleep, warn, claims }) {
  let last;
  for (let round = 0; round < ROUNDS; round += 1) {
    if (round > 0) await sleep(ROUND_MS);
    last = await read();
    if (last.state === 'match') {
      claim(claims, last.id, intent, uncertain(original, target), original);
      if (typeof warn === 'function') warn(`${uncertain(original, target)}, and GET ${last.get} found it as declared, so it is used`);
      return last.value;
    }
    if (last.state !== 'absent') break;
  }
  throw stopped(original, target, last, warn, claims);
}

// A table: answers `{ logicalName, entitySetName }`. Also a table an earlier attempt adopted that the next attempt's lookup reads as missing.
const settleTable = (original, { provision, entity, sleep, warn, claims }) => settleCreate({
  original, target: `table ${entity.schemaName}`, intent: `table:${entity.schemaName.toLowerCase()}`, read: () => readTable(readerOf(provision), entity), sleep, warn, claims,
});
// A column on its own, or a Customer column: answers `{ logicalName, metadataId }`, as createColumn does.
const settleColumn = (original, { provision, tableLogical, tableSchemaName, column, sleep, warn, claims }) => settleCreate({
  original, target: `column ${tableSchemaName}.${column.schemaName}`, intent: `column:${tableLogical}.${column.schemaName.toLowerCase()}`,
  read: () => readColumn(readerOf(provision), tableLogical, column), sleep, warn, claims,
});
// A relationship: answers `{ metadataId, holder }`, the holder as its cast states it.
const settleRelationship = (original, { provision, schema, declared, sleep, warn, claims }) => settleCreate({
  original, target: `relationship ${schema}`, intent: `relationship:${schema}`, read: () => readRelationship(readerOf(provision), schema, declared), sleep, warn, claims,
});

// An uncertain change set: each column read by key over the shared rounds, adopted only when EVERY one matches; else `terminal` with an empty
// `map` (no column of it is narrated as created). `said` names the answer in the lead and the stops; `shown` in the warning of a full match,
// which a null `shown` leaves out (an answer every operation of which succeeded). `original`, the value the call threw, is the stop's cause.
async function settleBatch(original, { provision, table, tableSchemaName, columns, warn, sleep, claims, said = summaryOf(original), shown = said }) {
  const raw = readerOf(provision);
  const map = new Map();
  const lead = `the answer to the request that creates the ${columns.length} ordinary column(s) of table ${tableSchemaName} was uncertain (${said})`;
  for (let round = 0; round < ROUNDS; round += 1) {
    if (round > 0) await sleep(ROUND_MS);
    for (const c of columns) {
      if (map.has(c)) continue;
      const last = await readColumn(raw, table.logicalName, c);
      if (last.state === 'absent') continue;
      if (last.state !== 'match') return { map: new Map(), terminal: stopped(original, `column ${tableSchemaName}.${c.schemaName}`, last, warn, claims, said) };
      map.set(c, last.value);
    }
    if (map.size === columns.length) {
      const held = claimColumns(claims, map, table, lead, original);
      if (held) return { map: new Map(), terminal: held };
      if (shown !== null && typeof warn === 'function') warn(`the answer to the request that creates the ${columns.length} ordinary column(s) of table ${tableSchemaName} was lost or could not be read (${shown}), but the table has every one of them`);
      return { map };
    }
  }
  const missing = columns.filter((c) => !map.has(c)).map((c) => `GET /EntityDefinitions(LogicalName='${odataLit(table.logicalName)}')/Attributes(LogicalName='${odataLit(c.schemaName.toLowerCase())}')`);
  const note = `${lead}, and ${missing.join(', ')} still read(s) as missing after ${ROUNDS} reads a second apart, so the build stops here and does not create those columns again in this run`;
  if (typeof warn === 'function') warn(note);
  return { map: new Map(), terminal: settledStop(markLostWriteStopped(refusal(note, { cause: original })), { createFailure: original }, claims) };
}

// The path of a table's column collection: a created table by its id, or by its logical name when the SDK's answer carries no id.
const columnsPath = (table) => `/EntityDefinitions${GUID_RE.test(String(table && table.metadataId)) ? `(${table.metadataId})` : `(LogicalName='${odataLit(String(table && table.logicalName))}')`}/Attributes`;

// `{ value: [{ "MetadataId": "<guid>", "LogicalName": "contoso_size" }, ...] }`: `{ ids }` (lower-case name -> id) for a success whose every row
// states its own usable name (nameIn) and its own id (idOf); `{ conflict }`, a name, when two of its rows state one name or one id - a contradiction,
// not an absence; else null, which confirms no column.
function listedColumns(res) {
  const status = answerStatus(res);
  const value = status >= 200 && status < 300 ? ownValue(answerBody(res), 'value') : undefined;
  const count = isList(value) ? inspect(value, 'length') : ABSENT;
  if (count.kind !== 'data' || !Number.isInteger(count.value)) return null;
  const ids = new Map();
  const names = new Map();
  for (let i = 0; i < count.value; i += 1) {
    const held = inspect(value, String(i));
    const row = snapshotOwn(held.kind === 'data' ? held.value : undefined, ['LogicalName', 'MetadataId']);
    const name = nameIn(row, 'LogicalName');
    const id = name ? idOf(row) : null;
    if (!id) return null;
    if (ids.has(name.toLowerCase()) || names.has(id.toLowerCase())) return { conflict: name.toLowerCase() };
    ids.set(name.toLowerCase(), id);
    names.set(id.toLowerCase(), name.toLowerCase());
  }
  return { ids };
}

// Which change-set columns the table has (ids and names only: a label read strips non-base languages), read up to `attempts` times a second
// apart while short. A contradiction - in one read (listedColumns), or a name under two ids or an id under two names across reads - is a `conflict`,
// read no more, and confirms none; the same id read again for a name is no contradiction. Never throws.
async function confirmInlineColumns(provision, table, columns, { sleep, attempts = 3 } = {}) {
  const map = new Map();
  const raw = provision && requestClientOf(provision);
  if (!columns.length || !raw || typeof raw.get !== 'function' || (!GUID_RE.test(String(table && table.metadataId)) && !(table && table.logicalName))) return { map };
  const idByName = new Map();
  const nameById = new Map();
  for (let attempt = 0; attempt < attempts && columns.some((c) => !idByName.has(c.schemaName.toLowerCase())); attempt += 1) {
    if (attempt > 0) await sleep(1000);
    let listed = null;
    try { listed = listedColumns(await raw.get(`${columnsPath(table)}?$select=MetadataId,LogicalName`)); } catch { /* read again */ }
    if (listed && listed.conflict) return { map: new Map(), conflict: listed.conflict };
    for (const [name, id] of listed ? listed.ids : []) {
      const key = id.toLowerCase();
      if ((idByName.has(name) && idByName.get(name).toLowerCase() !== key) || (nameById.has(key) && nameById.get(key) !== name)) return { map: new Map(), conflict: name };
      idByName.set(name, id);
      nameById.set(key, name);
    }
  }
  for (const c of columns) {
    const logicalName = c.schemaName.toLowerCase();
    if (idByName.has(logicalName)) map.set(c, { logicalName, metadataId: idByName.get(logicalName) });
  }
  return { map };
}

// What each part of a committed change set's answer states its column's id to be, the part `Content-ID: 2` for the second column, as the SDK numbers
// them: column -> `{ id }`, `{ fault }` or, stating none, `{}` (insert-outcome.js partIdentity). Null when the call's evidence holds no parts - no recorder was bound, or the
// answer is one only the SDK could read - and then the table's own columns are all there is to confirm it by.
function statedIds(evidence, columns) {
  const made = evidence && evidence.bound && evidence.writes.length === 1 ? evidence.writes[0].made : null;
  return made ? new Map(columns.map((c, i) => [c, partIdentity(made.find((p) => p.id === i + 1))])) : null;
}
// A change set the platform answered as committed: adopted only when the table's collection confirms every column, consistently across its reads,
// under the id its part of the answer states - or, when that part states none, under the id the read gives - and each claim holds. Anything else stops the build, `terminal`, at the column loop's first column, naming the read it made.
async function confirmCommitted(provision, table, tableSchemaName, columns, { sleep, claims, evidence } = {}) {
  const lead = `the request that creates the ${columns.length} ordinary column(s) of table ${tableSchemaName} was answered as committed`;
  const get = `GET ${columnsPath(table)}?$select=MetadataId,LogicalName`;
  const ids = statedIds(evidence, columns);
  const stop = (why) => ({ map: new Map(), terminal: settledStop(markLostWriteStopped(refusal(`${lead}, ${why}, so the build stops here and does not create them again in this run`)), {}, claims) });
  const nameless = ids && columns.find((c) => ids.get(c).fault);
  if (nameless) return stop(`but the answer does not name column ${nameless.schemaName} (${ids.get(nameless).fault})`);
  const { map, conflict } = await confirmInlineColumns(provision, table, columns, { sleep });
  if (conflict) return stop(`but ${get} read column ${conflict} under two ids, or two columns under one id`);
  if (map.size !== columns.length) {
    const missing = columns.filter((c) => !map.has(c)).map((c) => c.schemaName.toLowerCase());
    return stop(`columns not confirmed: ${missing.join(', ')} ${readerOf(provision) ? `did not read back after ${ROUNDS} reads a second apart` : 'could not be read: there is no request client to read with'} (${get})`);
  }
  const other = ids && columns.find((c) => ids.get(c).id && ids.get(c).id !== map.get(c).metadataId.toLowerCase());
  if (other) return stop(`but the answer states id ${ids.get(other).id} for column ${other.schemaName} and ${get} read it under ${map.get(other).metadataId}`);
  const held = claimColumns(claims, map, table, lead);
  return held ? { map: new Map(), terminal: held } : { map };
}

// After the decision chose the fallback, or one read first (decideBatch): its columns one by one, `warn` saying why in the failure's own words, as the
// build always has (briefReason, the display of the value the call threw, `sent.keep`) - unless ONE read, after a deadlock victim, shows every
// column under its own id (adopted) or a contradiction (terminal: no column is created). A change set refused with the table's lag goes to `lag`
// (entity-provision.js recoverRefusedBatch). A decision to read each column by key goes to settleBatch, said in its own closed form, or with the
// failure's words when its answer was lost. Answers { map, terminal? }.
async function afterRefusedBatch(sent, { provision, table, tableSchemaName, columns, warn, sleep, claims }, decision, lag) {
  if (decision.kind === 'keyed') {
    const shown = decision.wording === 'lost' ? briefReason(sent.keep()) : decision.wording === 'quiet' ? null : decision.said;
    return settleBatch(sent.keep(), { provision, table, tableSchemaName, columns, warn, sleep, claims, said: decision.said, shown });
  }
  if (decision.lag && typeof lag === 'function') return lag(decision.lag);
  if (decision.kind === 'readOnce') {
    const { map, conflict } = await confirmInlineColumns(provision, table, columns, { sleep, attempts: 1 });
    const lead = `the request that creates the ${columns.length} ordinary column(s) of table ${tableSchemaName} was refused (${decision.said})`;
    if (conflict) return { map: new Map(), terminal: settledStop(markLostWriteStopped(refusal(`${lead}, but GET ${columnsPath(table)}?$select=MetadataId,LogicalName read column ${conflict} under two ids, or two columns under one id, so the build stops here and does not create them one by one in this run`, { cause: sent.keep() })), { createFailure: sent.keep() }, claims) };
    if (map.size === columns.length) {
      const held = claimColumns(claims, map, table, lead, sent.keep());
      if (held) return { map: new Map(), terminal: held };
      if (typeof warn === 'function') warn(`the answer to the request that creates the ${columns.length} ordinary column(s) of table ${tableSchemaName} was lost or could not be read (${briefReason(sent.keep())}), but the table has every one of them`);
      return { map };
    }
  }
  if (typeof warn === 'function') {
    warn(decision.wording === 'throttled'
      ? `table ${tableSchemaName} was throttled (${briefReason(sent.keep())}), so its ${columns.length} ordinary column(s) are created one by one instead of in one request`
      : `could not create the ${columns.length} ordinary column(s) of table ${tableSchemaName} in one request (${briefReason(sent.keep())}) \u2014 creating them one by one`);
  }
  return { map: new Map() };
}

// The failure of the change set that creates a new table's ordinary columns (entity-provision.js createColumnsInOneRequest, and its resend after
// the table's lag), `sent` as sendChangeSet answered it: decided once, by its own evidence (decideBatch) - a cancellation ends here, before any
// read or write - then the run's throttle budget (`stop`), then what the decision chose. `lag` answers the refusal of the table's lag.
const NO_LAG = Object.freeze(new Set());
async function batchFailure(sent, settle, { stop, lag } = {}) {
  const decision = decideBatch({ count: settle.columns.length, lagCodes: settle.lagCodes || NO_LAG }, sent.evidence, sent.veto);
  if (decision.kind === 'ended') return { map: new Map(), terminal: endedStop(sent.keep(), 'batch', settle.claims, decision.said) };
  if (typeof stop === 'function') stop();
  return afterRefusedBatch(sent, settle, decision, lag);
}

// A table's column list for the writer (findExistingColumns with `stop`), `{ rows: [{ logicalName, RequiredLevel? }] }` or `{ get, why }`:
//   GET /EntityDefinitions(LogicalName='contoso_ticket')/Attributes?$select=LogicalName,RequiredLevel
//   -> { "value": [ { "LogicalName": "contoso_title", "RequiredLevel": { "Value": "None", ... } }, ... ] }
// Read through the writer's one reader (transport/dataverse-requests.js inventoryAnswer): each row projected once, its level as text.
async function readColumnInventory(raw, logical) {
  const get = `/EntityDefinitions(LogicalName='${odataLit(logical)}')/Attributes?$select=LogicalName,RequiredLevel`;
  if (!raw) return { get, why: 'no request client to read with' };
  let res;
  try { res = await raw.get(get); } catch (e) { return { get, why: readFailed(e), cause: e }; }
  const { status, failure, isObject, rows } = inventoryAnswer(res, ['LogicalName']);
  if (status === undefined) return { get, why: 'the answer states no status' };
  if (status === 404) return { get, why: 'HTTP 404' };
  if (status < 200 || status >= 300) return { get, why: `HTTP ${status}${failure && /^0x[0-9a-f]{8}$/i.test(failure.code || '') ? ` (${failure.code})` : ''}` };
  if (!isObject) return { get, why: 'the answer is not an object' };
  return rows ? { rows } : { get, why: 'the answer is not a list of distinct usable column names, each with a level it states one way' };
}
// The SDK's discovery of a table's columns (no request client), for the writer: the same projection, when every row's usable logical and schema
// names agree; else null.
const discoveryRows = (rows) => inventoryAnswer({ status: 200, body: { value: rows } }, ['logicalName', 'schemaName']).rows;
module.exports = {
  readBackLostTable, lostTableStopNote, uncertainCreate, decideBatch, sendChangeSet, settledStop, ownSettled, runStopped, invocationClaims, adoptInLag, adoptedTable,
  settleTable, settleColumn, settleRelationship, settleBatch, confirmCommitted, batchFailure, readColumnInventory, discoveryRows,
};
