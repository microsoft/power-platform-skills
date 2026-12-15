'use strict';
// Runs the binding-facts scenarios (binding-facts-vectors.js) on the engine modules alone, inside the bare-V8 realm
// (helpers/hosted-realm.js): every input, and the redaction the declaration check is handed, is made here, in the realm.
const facts = require('../../../../../../plugins/model-apps/engine/managed/binding-facts.js');
const { publishAnswerProvesPublication } = require('../../../../../../plugins/model-apps/engine/managed/publish-answer.js');
const { boundRunner } = require('../../../../../../plugins/model-apps/engine/managed/bound-runner.js');
const workflowPort = require('../../../../../../plugins/model-apps/engine/managed/workflow-port-bind.js');
const { renderFormCaptionSharing } = require('../../../../../../plugins/model-apps/engine/managed/form-caption-sharing.js');
const V = require('./binding-facts-vectors.js');

// The library binds the declaration check to the process's output redaction; here a host that obtained only V.TOKEN hands in its own.
async function hostedAnswers() {
  return {
    facts: V.factsAnswers({ ...facts, checkDeclaration: facts.declarationChecker(V.redactToken) }),
    publish: V.publishAnswers(publishAnswerProvesPublication),
    boundRunner: await V.boundRunnerAnswers(boundRunner),
    workflowPort: V.workflowPortAnswers(workflowPort),
    captionSharing: V.captionSharingAnswers(renderFormCaptionSharing),
  };
}

module.exports = { hostedAnswers };
