'use strict';
// The `--authorize` grammar of the build's command line (scripts/build-model-app.js authorizationKeys), pure: every key form, how
// it is classified against the spec, and every refusal's text. The Node entry reads its argv and re-exports this by identity.
//
// Made over a host (createAuthorizationKeys(host)), whose members engine/contract/reconcile-common.js authorizationKeysOver names. The
// view and chart rules are this engine's own.

const { portsOnUse } = require('../support/required-ports.js');
const { isDeclaredView, compileViewIntent } = require('../managed/view-reconcile.js');
const { authorizationKeysOver } = require('../contract/reconcile-common.js');
const { isDeclaredChart, compileChartIntent } = require('../managed/chart-reconcile.js');
const { declaredFeatureOn } = require('../contract/declared-features.js');

// The grammar itself is the contract's (engine/contract/reconcile-common.js authorizationKeysOver), made here over the modules an apply
// holds. The grant family is loaded only when a grant key was passed, so a command line without one loads exactly what it always did.
const createAuthorizationKeys = authorizationKeysOver({
  portsOnUse, isDeclaredView, compileViewIntent, isDeclaredChart, compileChartIntent, declaredFeatureOn,
  checkGrantTokens: (spec, tokens) => require('../features/security/grant-approval.js').checkGrantTokens(spec, tokens),
});

module.exports = { createAuthorizationKeys };
