'use strict';
// App Spec column type -> SDK ColumnType. Lookup is omitted (side effect of a OneToMany
// relationship); Customer is handled specially (createCustomerColumn).
const SDK_COLUMN_TYPE = {
  Text: 'string', Memo: 'memo', Choice: 'choice', MultiChoice: 'multiChoice',
  Boolean: 'boolean', Money: 'money', DateTime: 'dateTime',
  Integer: 'integer', BigInt: 'bigint', Decimal: 'decimal', Double: 'double',
  File: 'file', Image: 'image', AutoNumber: 'autonumber',
};

// The maximum size, in KB, of a File or Image column whose spec sets no `maxSizeKb`. The build sends no size for one (columnOptions
// in scripts/host/entity-provision.js), and the vendored SDK's createColumn then writes its own default, for both types:
//   { "@odata.type": "Microsoft.Dynamics.CRM.FileAttributeMetadata", ..., "MaxSizeInKB": 10240 }
// Named here because a download leaves out exactly this size (download-model-app.js), so that a column authored without one comes
// back as it was authored - which is right only while it is what the build really makes; download-file-image-columns-real-bundle.test.js
// reads it off the wire of a real build (the vendored bundle, through columnOptions) and fails the day the SDK's default moves. It is NOT
// the platform's default (32768 for a File column made in Maker), which is why a column made there downloads with its size.
const DEFAULT_MAX_SIZE_KB = 10240;

// Which columns of a table a build writes, and which settings of one: read by the writer (features/tables/entity-provision.js) and by what verify says a build
// would set back (verify/setting-checks.js), so the two cannot disagree.
// Every buildable column: all scalar types and Customer. A Lookup comes from its relationship, and no setting stated for it in `columns` is written.
const buildableColumns = (table) => (table.columns || []).filter((c) => SDK_COLUMN_TYPE[c.type || 'Text'] || c.type === 'Customer');
// The level a spec's `required` asks for: true, "recommended" or false (None). Those are the only values the spec gate lets through
// (requiredValueProblem, contract/app-spec.js) - it refuses the rest instead of having them read as None here.
const requiredLevelOf = (c) => (c.required === true ? 'ApplicationRequired' : c.required === 'recommended' ? 'Recommended' : 'None');
// The columns whose level the spec owns on a table that is there, the primary one included. `undefined` states nothing, like a missing key.
const columnsWithLevel = (table) => [table.primaryAttribute, ...buildableColumns(table)].filter((c) => c && c.schemaName && c.required !== undefined);
// What may be done with a column, as far as it is stated. Never for a Customer column: the SDK refuses any change to one.
const PERMISSIONS = ['isValidForCreate', 'isValidForUpdate', 'isValidForRead'];
const statedPermissions = (c) => Object.fromEntries((c.type === 'Customer' ? [] : PERMISSIONS).filter((flag) => c[flag] !== undefined).map((flag) => [flag, c[flag]]));

module.exports = { SDK_COLUMN_TYPE, DEFAULT_MAX_SIZE_KB, buildableColumns, requiredLevelOf, columnsWithLevel, statedPermissions };
