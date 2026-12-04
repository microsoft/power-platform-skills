'use strict';
// The explicit managed download's restore of protected configuration, at the path the released plugin loaded it from. Its rules live
// in engine/managed/declared-configuration-io.js, made here once, when this module loads, over what the module has always used on
// Node, each taken as this module took it when it loaded:
//   readManagedFormFile           declared-form-io.js's
//   bindings, protectedConfiguration   configuration-create-bindings.js and configuration-protected.js, the modules themselves (their
//                                 members are read off them at each use, as they were)
//   omission                      managed-restore-report.js's
//   compareVersions, isPluginVersion   app-spec.js's
//   namedByPages                  configuration-build.js's
//   connectionInventory           configuration-artifacts.js's
//   pagesStatingBindings          engine/features/pages/page-binding-targets.js's
// Each handed function is called as the module called it: with no receiver and the caller's arguments.
const { readManagedFormFile } = require('../lib/declared-form-io.js');
const B = require('../lib/configuration-create-bindings.js');
const P = require('../lib/configuration-protected.js');
const { omission } = require('../lib/managed-restore-report.js');
const { compareVersions, isPluginVersion } = require('./app-spec.js');
const { namedByPages } = require('../lib/configuration-build.js');
const { connectionInventory } = require('../lib/configuration-artifacts.js');
const { pagesStatingBindings } = require('../../engine/features/pages/page-binding-targets.js');
const { createDeclaredConfigurationIo } = require('../../engine/managed/declared-configuration-io.js');

const { restoreManagedConfiguration, CONFIGURATION_RESTORE_MIN_VERSION } = createDeclaredConfigurationIo({
  readManagedFormFile: (...args) => readManagedFormFile(...args),
  bindings: B,
  protectedConfiguration: P,
  omission: (...args) => omission(...args),
  compareVersions: (...args) => compareVersions(...args),
  isPluginVersion: (...args) => isPluginVersion(...args),
  namedByPages: (...args) => namedByPages(...args),
  connectionInventory: (...args) => connectionInventory(...args),
  pagesStatingBindings: (...args) => pagesStatingBindings(...args),
});

module.exports = { restoreManagedConfiguration, CONFIGURATION_RESTORE_MIN_VERSION };
