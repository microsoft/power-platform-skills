'use strict';
// What every part of the build writer shares: the halt type, the SDK column types, the control class ids the form
// and plan code compare with, and whether a declared family's flag is on. Moved from lib/sdk-build.js unchanged.

const { BuildHalt: _BuildHalt } = require('../../../engine/transport/halt.js');
const { SDK_COLUMN_TYPE: _SDK_COLUMN_TYPE } = require('../../../engine/contract/column-types.js');
// Declared forms (forms[].reconcile "declared", lib/form-layout-reconcile.js) are dispatched only while their enable flag is on
// (engine/contract/declared-features.js). With it off, no form is declared here — validation refuses `reconcile` on a form — so every form
// takes the build's own path and every spec sends the requests it always sent.
const { declaredFeatureOn } = require('../../../engine/contract/declared-features.js');
// Declared dashboards (dashboards[].reconcile "declared", lib/dashboard-reconcile.js) the same way: only while their flag is on. With it
// off, validation refuses `reconcile` on a dashboard, and every dashboard takes the build's own create-or-reuse path below.
const isDeclaredDashboardOn = (d) => declaredFeatureOn('dashboards') && !!d && d.reconcile === 'declared';
// The create identity each retired declared key takes when it is declared again (managed-bindings.js incarnations()), handed to
// every declared family's create catalog: a key whose root was proved gone and retired is created again under a fresh id, never
// under the retired one. No store (a dry run, no app) has none.
const storeIncarnations = (store) => (store && typeof store.incarnations === 'function' ? store.incarnations() : []);
// Declared business rules (businessRules[].reconcile "declared", lib/rule-settlement.js) the same way: only while their flag is on.
// The helper is required at first use, not here: it pulls in the stable-identity modules (creates-catalog.js), which a build with
// no declared rule must not load (tests/creates-port.test.js).
const isDeclaredRuleOn = (r) => declaredFeatureOn('rules') && !!r && r.reconcile === 'declared';
// Declared business process flows (businessProcessFlows[].reconcile "declared", lib/bpf-settlement.js) likewise, and for the same
// reason the helper is required at first use.
const isDeclaredBpfOn = (f) => declaredFeatureOn('bpf') && !!f && f.reconcile === 'declared';

// Re-export from entity-provision so the export surface stays unchanged
const BuildHalt = _BuildHalt;
const SDK_COLUMN_TYPE = _SDK_COLUMN_TYPE;

// Dataverse control class ids. The vendored bundle does NOT export the SDK's ControlClassId enum, so
// these stable platform GUIDs are pinned here (matching the SDK's
// @maker-studio/cds-designer-models ControlClassIds) and passed as intent to the generic addElement
// surface — the SDK adapter derives a BOUND FIELD's classId from its attribute type, but a
// notes/subgrid/quick-view control's classId IS the intent, so the caller supplies it.
const NOTES_CLASS_ID = '06375649-C143-495E-A496-C962E5B4488E'; // ControlClassId.TimelineControl
const SUBGRID_CLASS_ID = 'E7A81278-8635-4D9E-8D4D-59480B391C5B'; // ControlClassId.SubgridControl
const QUICK_VIEW_CLASS_ID = '5C5600E0-1D6E-4205-A272-BE80DA87FD42'; // ControlClassId.QuickViewControl

// Web-resource kinds (App Spec `type`) -> SDK createWebResource `type` token. The SDK maps
// the token to the Dataverse webresourcetype code (js=3, html=1, css=2, …).
const WEB_RESOURCE_KINDS = new Set(['js', 'html', 'css', 'xml', 'png', 'jpg', 'gif', 'xsl', 'ico', 'svg', 'resx']);
// Form-event kinds the engine can wire (onload/onsave/onchange) via the /bag/c <events> region.
const FORM_EVENTS = new Set(['onload', 'onsave', 'onchange']);

module.exports = { BuildHalt, FORM_EVENTS, NOTES_CLASS_ID, QUICK_VIEW_CLASS_ID, SDK_COLUMN_TYPE, SUBGRID_CLASS_ID, WEB_RESOURCE_KINDS, isDeclaredBpfOn, isDeclaredDashboardOn, isDeclaredRuleOn, storeIncarnations };
