'use strict';
// Scenarios of the lookup discovery (engine/read/lookup-metadata.js: tableLookups and readLookupMetadata), written against the
// module handed in, so the same scenarios run on Node and on the engine's own module in the bare-V8 realm (helpers/hosted-realm.js)
// and are compared with the answers recorded from the code before it moved (scripts/tests/fixtures/lookup-metadata-golden.json).
//   tableLookups     well-formed and malformed metadata and relationship rows: each answer, or the refusal's class, code and words;
//   readLookupMetadata  an in-memory SDK (fetchEntityMetadata, and a `dataverse` client with get, getAbsolute and apiUrl) whose every
//                    call is logged in order: a complete read of two tables, a paged relationship collection, each failure of the
//                    metadata read (a 404 of the table's own read, another status, no token, a malformed answer the SDK refused) and
//                    of the relationship read (a missing table, a refusal, a malformed page), and the input refusals.
// Plain JavaScript with no host API; every input is made here, in the realm the scenarios run in.

const ENV = 'https://contoso.crm.dynamics.com';
const attribute = (logicalName, attributeType, targets) => ({ logicalName, attributeType, ...(targets ? { targets } : {}) });
const OPPORTUNITY = {
  logicalName: 'opportunity',
  primaryIdAttribute: 'opportunityid',
  primaryNameAttribute: 'name',
  attributes: [
    attribute('opportunityid', 'Uniqueidentifier'),
    attribute('name', 'String'),
    attribute('customerid', 'Customer', ['account', 'contact']),
    attribute('parentaccountid', 'Lookup', ['account']),
    attribute('ownerid', 'Owner', ['systemuser', 'team']),
    attribute('owneridtype', 'EntityName'),
  ],
};
const QUOTE = {
  logicalName: 'quote',
  primaryIdAttribute: 'quoteid',
  attributes: [attribute('quoteid', 'Uniqueidentifier'), attribute('opportunityid', 'Lookup', ['Opportunity'])],
};
const relationship = (schemaName, referencedEntity, referencingAttribute, referencedAttribute, navigationProperty) => (
  { schemaName, type: 'OneToMany', referencedEntity, referencingEntity: 'opportunity', referencingAttribute, referencedAttribute, navigationProperty });
const ROWS = [
  relationship('opportunity_customer_accounts', 'account', 'customerid', 'accountid', 'customerid_account'),
  relationship('opportunity_customer_contacts', 'contact', 'customerid', 'contactid', 'customerid_contact'),
  relationship('opportunity_parent_account', 'account', 'parentaccountid', 'accountid', 'parentaccountid'),
  relationship('owner_opportunitys', 'owner', 'ownerid', 'ownerid', 'ownerid'),
];
const withAttribute = (name, change) => ({ ...OPPORTUNITY, attributes: OPPORTUNITY.attributes.map((entry) => (entry.logicalName === name ? change(entry) : entry)) });

const refusal = (e) => (e && typeof e === 'object'
  ? { threw: e.name, code: e.code === undefined ? null : e.code, message: e.message }
  : { threw: String(e) });
function answer(fn) {
  try {
    return { value: fn() };
  } catch (e) {
    return refusal(e);
  }
}

function tableLookupsAnswers({ tableLookups }) {
  const cases = {
    complete: [OPPORTUNITY, ROWS],
    sharedNavigation: [OPPORTUNITY, [relationship('a', 'account', 'customerid', 'accountid', 'customerid'), relationship('b', 'contact', 'customerid', 'contactid', 'customerid')]],
    targetTwice: [OPPORTUNITY, [relationship('a', 'account', 'customerid', 'accountid', 'customerid_account'), relationship('a2', 'account', 'customerid', 'accountid', 'customerid_account2'), relationship('b', 'contact', 'customerid', 'contactid', 'customerid_contact')]],
    upperCaseTargets: [withAttribute('customerid', (e) => ({ ...e, targets: ['ACCOUNT', 'Contact'] })), ROWS],
    noLookups: [{ ...OPPORTUNITY, attributes: [attribute('opportunityid', 'Uniqueidentifier'), attribute('name', 'String')] }, []],
    noPrimaryName: [{ ...OPPORTUNITY, primaryNameAttribute: undefined }, ROWS],
    holesInAttributes: [{ ...OPPORTUNITY, attributes: [null, ...OPPORTUNITY.attributes, undefined] }, ROWS],
    attributesNotArray: [{ ...OPPORTUNITY, attributes: 'opportunityid' }, []],
    rowWithoutSchemaName: [OPPORTUNITY, [{ ...ROWS[0], schemaName: undefined }]],
    rowUpperCase: [OPPORTUNITY, [{ ...ROWS[0], referencingAttribute: 'CustomerId', referencedEntity: 'Account', referencedAttribute: 'AccountId' }]],
    tableNameNotString: [{ ...OPPORTUNITY, logicalName: ['opportunity'] }, ROWS],
    tableNameUpper: [{ ...OPPORTUNITY, logicalName: 'Opportunity' }, ROWS],
    noPrimaryId: [{ ...OPPORTUNITY, primaryIdAttribute: '' }, ROWS],
    primaryIdNotListed: [{ ...OPPORTUNITY, primaryIdAttribute: 'missingid' }, ROWS],
    primaryIdNotString: [{ ...OPPORTUNITY, primaryIdAttribute: 7, attributes: [...OPPORTUNITY.attributes, attribute('7', 'Uniqueidentifier')] }, ROWS],
    relationshipColumnUnlisted: [OPPORTUNITY, [...ROWS, relationship('x', 'account', 'regardingid', 'accountid', 'regardingid')]],
    relationshipColumnEmpty: [OPPORTUNITY, [{ ...ROWS[0], referencingAttribute: undefined, schemaName: undefined }]],
    unknownType: [withAttribute('parentaccountid', (e) => ({ ...e, attributeType: 'Unknown' })), ROWS],
    missingType: [withAttribute('parentaccountid', (e) => ({ logicalName: e.logicalName, targets: e.targets })), ROWS],
    objectType: [withAttribute('parentaccountid', (e) => ({ ...e, attributeType: { name: 'Lookup' } })), ROWS],
    targetsOnString: [{ ...OPPORTUNITY, attributes: [...OPPORTUNITY.attributes, attribute('regardingid', 'String', ['account'])] }, [...ROWS, relationship('r', 'account', 'regardingid', 'accountid', 'regardingid')]],
    partyListTargets: [{ ...OPPORTUNITY, attributes: [...OPPORTUNITY.attributes, attribute('to', 'PartyList', ['account'])] }, [...ROWS, relationship('r', 'account', 'to', 'accountid', 'to')]],
    targetsAbsent: [withAttribute('customerid', (e) => attribute(e.logicalName, e.attributeType)), ROWS],
    targetsEmpty: [withAttribute('customerid', (e) => ({ ...e, targets: [] })), ROWS],
    targetBlank: [withAttribute('customerid', (e) => ({ ...e, targets: [''] })), ROWS],
    targetNumber: [withAttribute('customerid', (e) => ({ ...e, targets: [7] })), ROWS],
    targetSpaced: [withAttribute('customerid', (e) => ({ ...e, targets: ['sales orders'] })), ROWS],
    targetNull: [withAttribute('customerid', (e) => ({ ...e, targets: ['account', null] })), ROWS],
    targetArray: [withAttribute('customerid', (e) => ({ ...e, targets: ['account', ['contact']] })), ROWS],
    columnNotString: [withAttribute('customerid', (e) => ({ ...e, logicalName: true })), ROWS],
    extraLookupNotString: [{ ...OPPORTUNITY, attributes: [...OPPORTUNITY.attributes, attribute(null, 'Lookup', ['account'])] }, ROWS],
    extraLookupBadName: [{ ...OPPORTUNITY, attributes: [...OPPORTUNITY.attributes, attribute('Bad Name', 'Lookup', ['account'])] }, ROWS],
    metadataNull: [null, ROWS],
    rowsNull: [OPPORTUNITY, null],
  };
  const out = {};
  for (const [name, [metadata, rows]] of Object.entries(cases)) out[name] = answer(() => tableLookups(metadata, rows));
  return out;
}

// The lookup-details read of `table`, as the SDK's Dataverse client is asked for it (engine/features/tables/relationship-metadata.js).
const detailPath = (table) => `/EntityDefinitions(LogicalName='${table}')/ManyToOneRelationships?$select=SchemaName,ReferencedEntity,ReferencingAttribute,ReferencedAttribute,ReferencingEntityNavigationPropertyName`;
const raw = (row) => ({ SchemaName: row.schemaName, ReferencedEntity: row.referencedEntity, ReferencingAttribute: row.referencingAttribute, ReferencedAttribute: row.referencedAttribute, ReferencingEntityNavigationPropertyName: row.navigationProperty });
const QUOTE_ROWS = [{ schemaName: 'opportunity_quotes', referencedEntity: 'opportunity', referencingAttribute: 'opportunityid', referencedAttribute: 'opportunityid', navigationProperty: 'opportunityid' }];
const tableRead = (table) => `${ENV}/api/data/v9.0/EntityDefinitions(LogicalName='${table}')?$select=LogicalName,PrimaryIdAttribute&$expand=Attributes($select=LogicalName)`;
// The SDK's ConnectionError as its own read of a table throws it: code CONNECTION_ERROR, statusCode (0 when nothing was answered), url.
const sdkHttpError = (statusCode, url, words) => Object.assign(new Error(statusCode ? `HTTP ${statusCode} from ${url}: ${words}` : `Transport failure reaching ${url}: ${words}`), { code: 'CONNECTION_ERROR', statusCode, url });
const NEXT = `${ENV}/api/data/v9.0/EntityDefinitions(LogicalName='opportunity')/ManyToOneRelationships?$skiptoken=2`;

function memorySdk({ metadata = { opportunity: OPPORTUNITY, quote: QUOTE }, pages } = {}) {
  const log = [];
  const answers = pages || {
    [detailPath('opportunity')]: { status: 200, body: { value: ROWS.map(raw) } },
    [detailPath('quote')]: { status: 200, body: { value: QUOTE_ROWS.map(raw) } },
  };
  const sdk = {
    log,
    async fetchEntityMetadata(table) {
      log.push(`metadata ${table} this=${this === sdk}`);
      const found = metadata[table];
      if (found && found.thrown) throw found.thrown;
      return found;
    },
    dataverse: {
      async get(p) {
        log.push(`GET ${p}`);
        const found = answers[p];
        if (found && found.thrown) throw found.thrown;
        return found || { status: 404, body: { error: { code: '0x80060888', message: `EntityMetadata With Id = LogicalName='${p}' does not exist.` } } };
      },
      async getAbsolute(url) {
        log.push(`GET absolute ${url}`);
        return answers[url] || { status: 404, body: null };
      },
      apiUrl(p) {
        return `${ENV}/api/data/v9.2${p}`;
      },
    },
  };
  return sdk;
}

async function readLookupMetadataAnswers({ readLookupMetadata }) {
  const thrown = (e) => ({ thrown: e });
  const missing = sdkHttpError(404, tableRead('nosuch'), "EntityMetadata With Id = LogicalName='nosuch' does not exist.");
  const sdkError = Object.assign(new Error('Could not find entity nosuch'), { code: 'NOT_FOUND' });
  const malformed = Object.assign(new Error("The metadata of table 'opportunity' answered a value at attributes[0].targets[1] that is not well formed, so it was not used."), { code: 'TABLE_METADATA_MALFORMED' });
  const cases = {
    twoTables: [{}, ['Opportunity', 'quote']],
    oneTableTwice: [{}, ['opportunity', 'opportunity']],
    paged: [{ pages: {
      [detailPath('opportunity')]: { status: 200, body: { value: ROWS.slice(0, 2).map(raw), '@odata.nextLink': NEXT } },
      [NEXT]: { status: 200, body: { value: ROWS.slice(2).map(raw) } },
    } }, ['opportunity']],
    pageRepeated: [{ pages: {
      [detailPath('opportunity')]: { status: 200, body: { value: ROWS.map(raw), '@odata.nextLink': NEXT } },
      [NEXT]: { status: 200, body: { value: [], '@odata.nextLink': NEXT } },
    } }, ['opportunity']],
    noTables: [{}, []],
    tablesNotArray: [{}, 'opportunity'],
    tablesNull: [{}, null],
    nameInvalid: [{}, ['Opportunities!']],
    nameInvalidSecond: [{}, ['opportunity', 'sales order']],
    nameNumber: [{}, [7]],
    tableMissing404: [{ metadata: { nosuch: thrown(missing) } }, ['nosuch']],
    secondTableMissing: [{ metadata: { opportunity: OPPORTUNITY, nosuch: thrown(missing) } }, ['opportunity', 'nosuch']],
    otherStatus: [{ metadata: { opportunity: thrown(sdkHttpError(403, tableRead('opportunity'), 'Refused.')) } }, ['opportunity']],
    noToken: [{ metadata: { opportunity: thrown(sdkHttpError(0, tableRead('opportunity'), "Failed to get Azure CLI token. Run 'az login' first.")) } }, ['opportunity']],
    notFoundBelowTable: [{ metadata: { opportunity: thrown(sdkHttpError(404, `${ENV}/api/data/v9.0/EntityDefinitions(LogicalName='opportunity')/Attributes/Microsoft.Dynamics.CRM.LookupAttributeMetadata?$select=LogicalName,Targets`, 'Not found.')) } }, ['opportunity']],
    notFoundOtherTable: [{ metadata: { opportunity: thrown(sdkHttpError(404, tableRead('account'), 'Not found.')) } }, ['opportunity']],
    sdkOwnCode: [{ metadata: { nosuch: thrown(sdkError) } }, ['nosuch']],
    sdkMalformed: [{ metadata: { opportunity: thrown(malformed) } }, ['opportunity']],
    sdkThrowsText: [{ metadata: { opportunity: thrown('the SDK gave up') } }, ['opportunity']],
    metadataOfAnotherTable: [{ metadata: { opportunity: { ...OPPORTUNITY, logicalName: 'quote' } } }, ['opportunity']],
    metadataNull: [{ metadata: { opportunity: null } }, ['opportunity']],
    metadataWithoutAttributes: [{ metadata: { opportunity: { ...OPPORTUNITY, attributes: undefined } } }, ['opportunity']],
    relationshipTableMissing: [{ pages: {} }, ['opportunity']],
    relationshipRefused: [{ pages: { [detailPath('opportunity')]: { status: 429, body: { error: { code: '0x80072322', message: 'Too many requests.' } } } } }, ['opportunity']],
    relationshipNoValue: [{ pages: { [detailPath('opportunity')]: { status: 200, body: { rows: [] } } } }, ['opportunity']],
    relationshipThrows: [{ pages: { [detailPath('opportunity')]: { thrown: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) } } }, ['opportunity']],
    incompleteAfterRead: [{ metadata: { opportunity: withAttribute('customerid', (e) => ({ ...e, targets: [] })) } }, ['opportunity']],
  };
  const out = {};
  for (const [name, [world, tables]] of Object.entries(cases)) {
    const sdk = memorySdk(world);
    let result;
    try {
      result = { value: await readLookupMetadata(sdk, tables) };
    } catch (e) {
      // The SDK's own error comes back as itself, not a copy: say so, rather than compare an identity across realms.
      result = { ...refusal(e), sdkErrorItself: [missing, sdkError, malformed].includes(e) || e === 'the SDK gave up' };
    }
    out[name] = { ...result, log: sdk.log };
  }
  return out;
}

async function lookupMetadataAnswers(module) {
  return { tableLookups: tableLookupsAnswers(module), readLookupMetadata: await readLookupMetadataAnswers(module) };
}

// The SDK's `dataverse` client as a port: its `get` is required and refused by name before anything is read, and its methods (`get`,
// and the optional `getAbsolute` and `apiUrl`) are read once however many tables and pages are read. Each case answers plain data:
//   stable      the in-memory SDK as it is, two tables, the first one's relationships on two pages (so getAbsolute is called);
//   onceThenNull the same, with a client whose three methods are getters that answer once and then null, counting their reads, and
//               whose `get` records whether it was called with the client as `this` (as `client.get(path)` called it);
//   onlyGet     a client with `get` alone (no paging needed for the one table): read as before, without the optional methods;
//   noGet / getNotCallable  a client without a callable `get`, for one table and for none.
async function clientPortAnswers({ readLookupMetadata }) {
  const pages = {
    [detailPath('opportunity')]: { status: 200, body: { value: ROWS.slice(0, 2).map(raw), '@odata.nextLink': NEXT } },
    [NEXT]: { status: 200, body: { value: ROWS.slice(2).map(raw) } },
    [detailPath('quote')]: { status: 200, body: { value: QUOTE_ROWS.map(raw) } },
  };
  const run = async (sdk, tables) => {
    try {
      return { value: await readLookupMetadata(sdk, tables) };
    } catch (e) {
      return { ...refusal(e), ports: e && Array.isArray(e.ports) ? [...e.ports] : null };
    }
  };
  const withClient = (make) => {
    const sdk = memorySdk({ pages });
    return { sdk, reads: make(sdk.dataverse, sdk) };
  };
  const out = {};
  const stable = memorySdk({ pages });
  out.stable = { ...(await run(stable, ['opportunity', 'quote'])), log: stable.log };

  const flaky = withClient((held, sdk) => {
    const reads = { get: 0, getAbsolute: 0, apiUrl: 0, receiver: [] };
    const once = (name, value) => () => { reads[name] += 1; return reads[name] === 1 ? value : null; };
    const client = {};
    const get = function get(p) { reads.receiver.push(this === client); return held.get(p); };
    Object.defineProperty(client, 'get', { get: once('get', get), enumerable: true });
    Object.defineProperty(client, 'getAbsolute', { get: once('getAbsolute', held.getAbsolute), enumerable: true });
    Object.defineProperty(client, 'apiUrl', { get: once('apiUrl', held.apiUrl), enumerable: true });
    sdk.dataverse = client;
    return reads;
  });
  out.onceThenNull = { ...(await run(flaky.sdk, ['opportunity', 'quote'])), log: flaky.sdk.log, reads: flaky.reads };

  const onlyGet = withClient((held, sdk) => { sdk.dataverse = { get: held.get }; });
  out.onlyGet = { ...(await run(onlyGet.sdk, ['quote'])), log: onlyGet.sdk.log };

  for (const [name, client] of [['noGet', () => ({})], ['getNotCallable', (held) => ({ get: 'read', getAbsolute: held.getAbsolute })]]) {
    for (const tables of [['opportunity'], []]) {
      const world = withClient((held, sdk) => { sdk.dataverse = client(held); });
      out[`${name}${tables.length ? 'OneTable' : 'NoTable'}`] = { ...(await run(world.sdk, tables)), log: world.sdk.log };
    }
  }
  return out;
}

module.exports = { lookupMetadataAnswers, clientPortAnswers, memorySdk, OPPORTUNITY };
