'use strict';

const { mapLimit } = require('../../support/map-limit.js');
const { odataLit, odataFilterLiteral } = require('../../contract/odata.js');
const { INTEGER_FORMATS } = require('../../contract/app-spec.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { foldPages, foldPage, deferredFold, pagedReader } = require('../../managed/later-pages.js');
const { diagnosticText } = require('../../contract/token-shapes.js');

// These are the vendored SDK's create defaults, not Maker's defaults. A download leaves them
// implicit so an ordinary column does not acquire options its author never needed to write.
// The real-bundle round-trip tests compare the resulting definitions, including these defaults.
const DEFAULTS = {
  Text: { maxLength: 100, format: 'Text' },
  Memo: { maxLength: 2000 },
  Integer: { minValue: -2147483648, maxValue: 2147483647, integerFormat: 'None' },
  Decimal: { minValue: -1e11, maxValue: 1e11, precision: 2 },
  Double: { minValue: -1e11, maxValue: 1e11, precision: 2 },
  Money: { minValue: 0, maxValue: 1e9, precision: 2 },
  DateTime: { dateFormat: 'DateAndTime' },
  Boolean: { trueLabel: 'Yes', falseLabel: 'No' },
};

const TYPE_BY_NAME = {
  StringType: 'Text', MemoType: 'Memo', IntegerType: 'Integer', DecimalType: 'Decimal',
  DoubleType: 'Double', MoneyType: 'Money', DateTimeType: 'DateTime', BooleanType: 'Boolean',
};
const TYPE_BY_ATTRIBUTE = {
  String: 'Text', Memo: 'Memo', Integer: 'Integer', Decimal: 'Decimal', Double: 'Double',
  Money: 'Money', DateTime: 'DateTime', Boolean: 'Boolean',
};
const CASTS = [
  { type: 'Text', cast: 'String', select: 'LogicalName,MaxLength,FormatName,AutoNumberFormat' },
  { type: 'Memo', cast: 'Memo', select: 'LogicalName,MaxLength' },
  { type: 'Integer', cast: 'Integer', select: 'LogicalName,MinValue,MaxValue,Format' },
  { type: 'Decimal', cast: 'Decimal', select: 'LogicalName,MinValue,MaxValue,Precision' },
  { type: 'Double', cast: 'Double', select: 'LogicalName,MinValue,MaxValue,Precision' },
  { type: 'DateTime', cast: 'DateTime', select: 'LogicalName,Format' },
];

function columnType(attribute) {
  const name = attribute && ((attribute.AttributeTypeName && attribute.AttributeTypeName.Value) || attribute.attributeTypeName);
  const fallback = attribute && (attribute.attributeType || attribute.AttributeType);
  return Object.hasOwn(TYPE_BY_NAME, name) ? TYPE_BY_NAME[name]
    : Object.hasOwn(TYPE_BY_ATTRIBUTE, fallback) ? TYPE_BY_ATTRIBUTE[fallback] : undefined;
}

function logicalName(attribute) {
  return String((attribute && (attribute.logicalName || attribute.LogicalName)) || '').toLowerCase();
}

// How many columns one request asks for by name. The vendored SDK asks for this many of a table's columns in one $filter of the same
// collection, so it is a length the service is known to answer; 40 names of 128 characters are about 6 KB of URL, far under the
// service's 32 KB. A table with more authored columns of one type is read page by page.
const NAMED_COLUMNS_MAX = 40;
// A logical name as the service makes one: lower case, digits and underscores. A name of any other shape is not sent in a filter.
const PLAIN_LOGICAL_NAME = /^[a-z0-9_]{1,128}$/;

// The $filter that names exactly the columns of `wanted`, or null when they are not asked for by name: the names could not be read
// (null), one is not plain, or there are too many for one request.
//   Set { 'contoso_code', 'contoso_name' } -> LogicalName%20eq%20'contoso_code'%20or%20LogicalName%20eq%20'contoso_name'
function namedColumns(wanted) {
  if (!wanted || wanted.size === 0 || wanted.size > NAMED_COLUMNS_MAX) return null;
  const names = [...wanted];
  if (!names.every((name) => PLAIN_LOGICAL_NAME.test(name))) return null;
  return names.map((name) => `LogicalName%20eq%20${odataFilterLiteral(name)}`).join('%20or%20');
}

// Asks for the columns of `wanted` by name and folds their rows. True only when the answer is whole: one row for each name, no other row,
// no further page, no property nobody asked for, and every option this type's row carries readable (columnOptionFields leaves none out). False for anything else - a
// refusal, a cut connection, a body that is no list, a name missing or answered twice, a row with an option missing - with nothing folded,
// so the caller reads the list page by page and reports what THAT does not have. It is an OPTIONAL read
// (transport/read-only-session.js `chain`), on a chain of its own: the page the caller's chain was given stays that chain's to follow, each
// request is sent once, and nothing it is answered - a refused token, a body that is no data - ends the session or signs the run in anew.
// A session that has ended refuses the caller's next read as it refused this one.
async function foldNamedColumns(requests, path, select, wanted, type, fold) {
  let rows;
  let client;
  try {
    client = requests.chain({ optional: true });
    if (client === null) return false;
    if (typeof client.refusalOf === 'function' && client.refusalOf(client.apiUrl(path))) return false;
    const res = await client.get(path);
    if (!res || res.status < 200 || res.status >= 300 || res.body['@odata.nextLink'] !== undefined) return false;
    rows = res.body.value;
    if (!Array.isArray(rows) || rows.length !== wanted.size) return false;
    const names = new Set();
    const asked = new Set([...select.split(','), 'MetadataId']);
    for (const row of rows) {
      // Only what was asked for: the caller lays each row over its column, so another property (an `isCustomAttribute`) would change the
      // column itself. A definition's MetadataId and the protocol's `@odata.` annotations come with every answer.
      if (!Reflect.ownKeys(row).every((key) => typeof key === 'string' && (asked.has(key) || key.startsWith('@odata.')))) return false;
      const omitted = [];
      columnOptionFields(row, type, omitted);
      // By `LogicalName`, the one key a row is kept by (`fold`), as the text it is: any other spelling of the key names no column there.
      const name = typeof row.LogicalName === 'string' ? row.LogicalName.toLowerCase() : null;
      if (omitted.length || !wanted.has(name) || logicalName(row) !== name) return false;
      names.add(name);
    }
    if (names.size !== wanted.size) return false;
  } catch {
    return false;
  } finally {
    if (client && typeof client.release === 'function') client.release();
  }
  for (const row of rows) fold(row);
  return true;
}

// A heterogeneous Attributes collection cannot select MaxLength, FormatName, MinValue, etc.:
//   .../Attributes/Microsoft.Dynamics.CRM.IntegerAttributeMetadata?$select=LogicalName,MinValue,MaxValue,Format
//   -> { "value": [{ "LogicalName": "contoso_minutes", "MinValue": 0, "MaxValue": 60, "Format": "Duration" }] }
// Read only types this table actually declares, never its audit columns or lookup/choice shadows.
// Money's detail rides on the existing base-currency read; Boolean labels already ride on the
// SDK's choices projection. BigInt's range is deliberately not read: the SDK cannot create it.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query-metadata-web-api
async function readColumnOptions(sdk, logical, attributes, concurrency) {
  const authored = (attributes || []).filter((a) => a && a.isCustomAttribute !== false && a.IsCustomAttribute !== false
    && !a.AttributeOf && !a.attributeOf && a.IsLogical !== true && a.isLogical !== true && a.IsBaseCurrency !== true);
  const present = new Set(authored.map(columnType).filter(Boolean));
  const results = await mapLimit(CASTS.filter((c) => present.has(c.type)), concurrency, async ({ type, cast, select }) => {
    try {
      // The service pages a projection like any collection: a table with many columns of one type gets some of their rows on a later
      // page behind @odata.nextLink. Reading the first page alone dropped those columns' options with "its row was missing". The first
      // page is read and judged as before; foldPages reads the rest (inside the Web API root). A later page it cannot read keeps every
      // row already read - each column found keeps its options - and the type is reported as read short, as a failed type is (a
      // WARNING). One reader for every page: a read-only session's chain makes them one logical call.
      const requests = requestClientOf(sdk);
      const client = pagedReader(requests);
      const path = `/EntityDefinitions(LogicalName='${odataLit(logical)}')/Attributes/Microsoft.Dynamics.CRM.${cast}AttributeMetadata?$select=${select}`;
      // Only the rows of this type's authored columns are kept, each the LAST row of its name the service answered (a later page's
      // duplicate replaces an earlier one, as the whole list keyed by name did). Every page is read: a column whose row is not found
      // is reported missing, which only the end of the list can say. An authored column whose name cannot be read leaves `wanted`
      // unknown, and then every named row is kept, as the whole list was: that column fails the download below, where it always did.
      let wanted = null;
      try { wanted = new Set(authored.filter((a) => columnType(a) === type).map(logicalName)); } catch { wanted = null; }
      const byName = new Map();
      // Every named row's name is read, kept or not, so a row whose name cannot be read fails the download as it did when every row
      // was keyed by name (deferredFold keeps that error until the last page is read).
      const folder = deferredFold((a) => {
        if (!a || !a.LogicalName) return;
        const name = logicalName(a);
        if (!wanted || wanted.has(name)) byName.set(name, a);
      });
      let res = await client.get(path);
      if (!res || res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res && res.status}`);
      if (!res.body || !Array.isArray(res.body.value)) throw new Error('the response carried no value[] array');
      const link = foldPage(res.body, folder.fold);
      res = undefined; // the first page is let go before the next one is asked for
      // A list that goes on past its first page is mostly columns this read lets go (the platform's own are listed too), so the rest of
      // it is asked for by name: every authored column's row in one answer, those the first page had included, so the last row of a
      // name is still the one kept. An answer that is refused or not whole is dropped, and the pages are read as ever.
      const named = namedColumns(wanted);
      const incomplete = await foldPages(client, path, link, 'the column rows', folder.fold,
        named && typeof requests.chain === 'function' ? () => foldNamedColumns(requests, `${path}&$filter=${named}`, select, wanted, type, folder.fold) : null);
      return { type, byName, deferred: folder.failed, error: folder.error, ...(incomplete ? { incomplete } : {}) };
    } catch (err) {
      return { type, failed: (err && err.message) ? diagnosticText(err.message).slice(0, 200) : 'read failed' };
    }
  }, { firstInOrder: true });
  const rows = new Map();
  const failures = [];
  for (const r of results) {
    if (r.failed) { failures.push(`${r.type}: ${r.failed}`); continue; }
    if (r.incomplete) failures.push(`${r.type}: ${r.incomplete}`);
    if (r.deferred) throw r.error;
    const { byName } = r;
    for (const attribute of authored.filter((a) => columnType(a) === r.type)) {
      const name = logicalName(attribute);
      const row = byName.get(name);
      if (!row) { failures.push(`${r.type} ${name}: its row was missing`); continue; }
      rows.set(name, row);
      const missing = [];
      columnOptionFields(row, r.type, missing);
      failures.push(...missing.map((detail) => `${r.type} ${name}: ${detail}`));
    }
  }
  for (const attribute of authored.filter((a) => ['Money', 'Boolean'].includes(columnType(a)))) {
    const type = columnType(attribute);
    const missing = [];
    columnOptionFields(attribute, type, missing);
    failures.push(...missing.map((detail) => `${type} ${logicalName(attribute)}: ${detail}`));
  }
  return { rows, failures };
}

function columnOptionFields(attribute, type, omitted = []) {
  const a = attribute || {};
  const fields = {};
  const defaults = DEFAULTS[type] || {};
  const keep = (key, value) => {
    if (value !== undefined && value !== null && value !== defaults[key]) fields[key] = value;
  };
  if (type === 'Text' || type === 'Memo') {
    const length = a.MaxLength !== undefined ? a.MaxLength : a.maxLength;
    if (Number.isInteger(length) && length > 0) keep('maxLength', length);
    else omitted.push('maxLength was missing or not a positive whole number');
  }
  if (type === 'Text') {
    const format = a.FormatName && a.FormatName.Value;
    if (typeof a.AutoNumberFormat === 'string' && a.AutoNumberFormat.trim()) {
      // AutoNumber is a StringAttributeMetadata with AutoNumberFormat, not a distinct API type.
      // Its length/format cannot be authored through columnOptions, so do not pretend otherwise.
      return { type: 'AutoNumber', autoNumberFormat: a.AutoNumberFormat };
    }
    if (typeof format === 'string' && format.trim()) keep('format', format);
    else omitted.push('format was missing or not a format name');
    if (a.AutoNumberFormat === undefined || (a.AutoNumberFormat !== null && typeof a.AutoNumberFormat !== 'string')) {
      omitted.push('autoNumberFormat was missing or malformed');
    }
  }
  if (['Integer', 'Decimal', 'Double', 'Money'].includes(type)) {
    for (const [key, raw] of [['minValue', 'MinValue'], ['maxValue', 'MaxValue']]) {
      if (typeof a[raw] === 'number' && Number.isFinite(a[raw]) && (type !== 'Integer' || Number.isInteger(a[raw]))) keep(key, a[raw]);
      else omitted.push(`${key} was missing or not a finite ${type === 'Integer' ? 'whole ' : ''}number`);
    }
  }
  // Money PrecisionSource selects column (0), organization pricing (1) or transaction currency
  // (2). The SDK always creates 2, so carrying Precision alone for 0/1 would silently change
  // what controls the column. Source 2 keeps numeric metadata, not a promise that the target's
  // currencies have the same effective precision.
  // See: https://learn.microsoft.com/en-us/dotnet/api/microsoft.xrm.sdk.metadata.moneyattributemetadata.precisionsource
  if (type === 'Money' && a.PrecisionSource !== 2) {
    const source = a.PrecisionSource === 0 ? 'PrecisionSource 0 (column precision) is unsupported'
      : a.PrecisionSource === 1 ? 'PrecisionSource 1 (organization pricing precision) is unsupported'
        : 'PrecisionSource was missing, malformed or unknown';
    omitted.push(`${source}; the build always creates PrecisionSource 2 (transaction currency), so precision was omitted. Check and configure the required precision source in Power Apps on the target`);
  } else if (['Decimal', 'Double', 'Money'].includes(type)) {
    if (Number.isInteger(a.Precision) && a.Precision >= 0) keep('precision', a.Precision);
    else omitted.push('precision was missing or not a non-negative whole number');
  }
  if (type === 'Integer') {
    if (INTEGER_FORMATS.includes(a.Format)) keep('integerFormat', a.Format);
    else omitted.push('integerFormat was missing or is not supported by the build');
  }
  if (type === 'DateTime') {
    if (['DateOnly', 'DateAndTime'].includes(a.Format)) keep('dateFormat', a.Format);
    else omitted.push('dateFormat was missing or is not supported by the build');
  }
  if (type === 'Boolean') {
    for (const [key, value] of [['trueLabel', 1], ['falseLabel', 0]]) {
      const option = (Array.isArray(a.choices) ? a.choices : []).find((o) => o && o.value === value);
      if (option && typeof option.label === 'string' && option.label.trim()) keep(key, option.label);
      else omitted.push(`${key} could not be read`);
    }
  }
  return fields;
}

function primaryColumnOptionFields(attribute) {
  const length = attribute && (attribute.MaxLength !== undefined ? attribute.MaxLength : attribute.maxLength);
  const format = attribute && attribute.AutoNumberFormat;
  return {
    // A primary length must stay explicit even at 100: some environments ignore the create's
    // length, and the post-create correction runs only when primaryAttribute.maxLength is present.
    ...(Number.isInteger(length) && length > 0 ? { maxLength: length } : {}),
    ...(typeof format === 'string' && format.trim() ? { autoNumberFormat: format } : {}),
  };
}

module.exports = { readColumnOptions, columnOptionFields, primaryColumnOptionFields };
