'use strict';
// The page-plan scenarios (page-plan-vectors.js) on the engine's own page plan and lexical page-file rule inside the bare-V8 realm
// (helpers/hosted-realm.js): every spec is made in the realm, so nothing of Node is handed in.
const pagePlan = require('../../../../../../plugins/model-apps/engine/features/pages/page-plan.js');
const { pageTargetProblems } = require('../../../../../../plugins/model-apps/engine/features/pages/page-file-rules.js');
const { pagePlanAnswers } = require('./page-plan-vectors.js');

function hostedPagePlan() {
  return pagePlanAnswers(pagePlan, pageTargetProblems);
}

module.exports = { hostedPagePlan };
