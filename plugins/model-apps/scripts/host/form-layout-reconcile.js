'use strict';
// Declared form layout (`forms[].reconcile: "declared"`): what it plans, proves, settles and publishes is the engine's
// (engine/features/forms/form-layout-reconcile.js, which says how). This file is the Node host's binding: it hands the settlement the
// library's managed feature contract (lib/managed-feature-contract.js), the ONE instance every other managed settlement of
// this process runs on, so a halt or an attempt one of them met is met by the forms too. The contract's exports are read
// when this file loads, as the module read them before it was split.

const { runManagedFeature, publishManagedScope } = require('../lib/managed-feature-contract.js');
const {
  FAMILY, PROOF_SCHEMA, isDeclaredForm, formLayoutKey, formCatalogIntent, declaredOptions, declaredLayoutOf, packDeclaredLayout, declaredSlotRows,
  formProjection, projectFormComposite, proveFormComposite, planDeclaredFormLayout, declaredHostsOf, createFormLayoutSettlement, verifyDeclaredForm,
  hydrateDeclaredForm,
} = require('../../engine/features/forms/form-layout-reconcile.js');

const { reconcileDeclaredForm, publishDeclaredFormTable } = createFormLayoutSettlement({ runManagedFeature, publishManagedScope });

// A plain, writable exports object in the order it always had, each name written out, so an ES-module importer finds every one
// (old-path-esm-exports.test.js).
module.exports = {
  FAMILY,
  PROOF_SCHEMA,
  isDeclaredForm,
  formLayoutKey,
  formCatalogIntent,
  declaredOptions,
  declaredLayoutOf,
  packDeclaredLayout,
  declaredSlotRows,
  formProjection,
  projectFormComposite,
  proveFormComposite,
  planDeclaredFormLayout,
  declaredHostsOf,
  reconcileDeclaredForm,
  publishDeclaredFormTable,
  verifyDeclaredForm,
  hydrateDeclaredForm,
};
