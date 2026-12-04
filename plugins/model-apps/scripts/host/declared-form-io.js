'use strict';
// The Node binding of the read-only side of declared forms (forms[].reconcile "declared"): the store reader verify and the explicit
// managed download read (engine/managed/declared-store-read.js) and the form's own read and restore
// (engine/features/forms/declared-form-io.js). Both take their I/O as ports; this file hands them the Node ones so every caller keeps
// the API it had. What each reads, and why, is said there.
const path = require('node:path');
const { discoverManagedStore, managedManifestView, readManagedManifest, isStoreEnvironment, storeFileName, CODES } = require('../lib/managed-bindings.js');
const { environmentFingerprint } = require('../lib/page-ownership-records.js');
const { createDeclaredStoreRead } = require('../../engine/managed/declared-store-read.js');
const { readLiveForm, createDeclaredFormIo } = require('../../engine/features/forms/declared-form-io.js');

// Taken when this module loads and found when called, as the module took and found them before it moved: the store's readers, its
// codes object and the fingerprint are the ones read at load (a later replacement of managed-bindings.js's or
// page-ownership-records.js's export is not seen; a code read off CODES is read at the call); the `path` members are read at each
// call. Each is handed as an arrow that calls the function bare, as the module called it.
const { committedUnits, readVerifyManifest, readManagedFormFile } = createDeclaredStoreRead({
  bindings: {
    discoverManagedStore: (args) => discoverManagedStore(args),
    managedManifestView: (loaded) => managedManifestView(loaded),
    readManagedManifest: (args) => readManagedManifest(args),
    isStoreEnvironment: (environment) => isStoreEnvironment(environment),
    storeFileName: (fingerprint, appUniqueName, solutionUniqueName) => storeFileName(fingerprint, appUniqueName, solutionUniqueName),
  },
  codes: CODES,
  fingerprint: (environment) => environmentFingerprint(environment),
  files: {
    resolve: (file) => path.resolve(file),
    basename: (file) => path.basename(file),
    dirname: (file) => path.dirname(file),
  },
});

// The restore reads the store file through this module's own reader, as it did before it moved: a later replacement of this
// module's readManagedFormFile export is not seen by it.
const { restoreManagedForms } = createDeclaredFormIo({ store: { readManagedFormFile } });

// One object literal of names, in the order the module had before it moved: Node finds a CommonJS module's named exports for an
// ESM `import { name }` only in that shape.
module.exports = {
  readVerifyManifest,
  readManagedFormFile,
  readLiveForm,
  restoreManagedForms,
  committedUnits,
};
