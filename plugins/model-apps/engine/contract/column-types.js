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

module.exports = { SDK_COLUMN_TYPE, DEFAULT_MAX_SIZE_KB };
