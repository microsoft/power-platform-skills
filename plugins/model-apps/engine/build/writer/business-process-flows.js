'use strict';
const odataGuid = (value) => require('../../contract/odata-guid.js').odataGuid(value);
// The business process flows phase and the edit of a flow's stages. Moved from host/sdk-build.js unchanged.

const { unreadableAnswer } = require('../../transport/collection-answers.js');
// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { bpfUniqueName } = require('../../contract/app-spec.js');
const { requireSuccessfulPush } = require('../../features/tables/entity-provision.js');
const { diffBpfStages, deployedBpfStages, desiredBpfStages, describeBpfEdit, describeBpfRefusals } = require('../../features/process-flows/stages.js');
const { odataLit } = require('../../contract/odata.js');
const { mayHaveWritten } = require('../../support/push-facts.js');
const { noteCreation } = require('../../transport/write-outcome.js');
const { ensureSolutionComponent } = require('../../managed/membership.js');
const { RETRY, refusal, serviceFailure } = require('../../transport/retry-policy.js');
const envelopeOf = (body) => require('../../transport/governed-answer.js').envelopeOf(body); // only a refused activation needs the envelope
// Declared forms (forms[].reconcile "declared", host/form-layout-reconcile.js) are dispatched only while their enable flag is on
// (engine/contract/declared-features.js). With it off, no form is declared here - validation refuses `reconcile` on a form - so every form
// takes the build's own path and every spec sends the requests it always sent.
const { declaredFeatureOn } = require('../../contract/declared-features.js');
const { boundRunner } = require('../../managed/bound-runner.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { bpfDef, bpfFilter } = require('../../features/process-flows/bpf-def.js');
const { BuildHalt, isDeclaredBpfOn, storeIncarnations } = require('./common.js');
const { declaresGrants } = require('../../support/stages.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { diagnosticText } = require('../../contract/token-shapes.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// --- Stage edits to a flow a rebuild reuses ---------------------------------------------------------
// engine/features/process-flows/stages.js decides WHICH edits a rebuild applies and which it refuses, and why (it is pure,
// and the change classifier asks it the same question of two specs). These read the deployed flow and
// write the edits.

// Read the deployed flow and compare its stages with the spec's. Resolves { kind, plan?, reason? }:
//   'same' | 'edit' | 'refused' - diffBpfStages' verdict, with its `plan`;
//   'unchecked'                 - the flow could not be read, or came back with no stages: `reason` says why;
//   'unavailable'               - the SDK handle cannot fetch a flow (a test double), so nothing is compared.
// It NEVER throws: a flow that cannot be compared is left as it is - as every flow was before stage
// edits were applied - and the build goes on; one unreadable flow must not stop an otherwise good app.
//
// The flow is fetched with `overwrite: true` so the plan is made on what is DEPLOYED. A plain fetch
// keeps a workspace copy still holding edits an earlier run never pushed (a build interrupted between
// an edit and its push, or one whose push was refused), and the plan would then call the flow "already
// as the spec says" while the environment holds none of it: the edit would be lost and the flow
// reported as reused. Nothing else edits a flow's copy, and applyBpfStages pushes or abandons every
// edit it makes, so there is no other writer's change for the overwrite to lose - unlike the app's
// copy, which several phases edit (see refuseUnpushedAppCopy).
async function inspectBpfStages(provision, flow, flowId) {
  if (typeof familiesOf(provision).session.fetchArtifact !== 'function') return { kind: 'unavailable' };
  let artifact;
  try {
    artifact = await familiesOf(provision).session.fetchArtifact('bpf', flowId, { overwrite: true });
  } catch (e) {
    return { kind: 'unchecked', reason: diagnosticText((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 300) };
  }
  if (!artifact || !Array.isArray(artifact.stages)) return { kind: 'unavailable' };
  if (!artifact.stages.length) return { kind: 'unchecked', reason: 'the SDK read the flow with no stages' };
  const plan = diffBpfStages(deployedBpfStages(artifact.stages), desiredBpfStages(flow), { entity: flow.entity });
  return { kind: plan.verdict, plan };
}

// Write the edits of an applicable plan (inspectBpfStages' `edit`) onto the workspace copy it just
// read, then push ONCE. Throws what the SDK throws; a push that comes back refused halts through
// requireSuccessfulPush.
//
// The order keeps the flow valid after EVERY element operation, because the SDK validates after each
// one - a stage with no step, or an id used twice, is refused on the spot. So a stage only ever GAINS
// steps (added first, in the spec's order; nothing is removed, the plan refuses any removal), and a
// stage or step is found again by its id before each operation, since an insert shifts every index
// after it. A stage is renamed by id, never recreated: the id is what a record's stage refers to.
//
// What a stage or step this ADDS carries is bpfDef's own mapping, so it is written exactly as the
// create path writes it. What goes over the wire is the SDK's: a Draft flow takes one PATCH of its
// definition; an Active flow takes ONE `$batch` change set (the header under the row's token, then
// the XAML) when the transport has `postRaw`, as this plugin's has - otherwise the SDK deactivates the
// flow, patches it and reactivates it (BPF_LEFT_DEACTIVATED if the reactivation fails, which halts
// the build). Both are pinned against the vendored bundle in bpf-stage-edits.test.js.
async function applyBpfStages(provision, flow, flowId, plan, opts = {}) {
  const wanted = bpfDef(flow).stages;
  const stageOf = async (stageId) => {
    const stages = ((await familiesOf(provision).session.getArtifact('bpf', flowId)) || {}).stages || [];
    const index = stages.findIndex((s) => s && s.id === stageId);
    if (index < 0) throw refusal(`stage ${stageId} is not in the flow the SDK holds`, { code: 'PATH_NOT_FOUND' });
    return { index, stage: stages[index] };
  };
  for (let j = 0; j < plan.target.length; j += 1) {
    const target = plan.target[j];
    if (target.isNew) {
      // Existing stages never move, so when stage j is reached the flow holds exactly the first j
      // stages of the target followed by the deployed ones still to come: index j is its place.
      await provision.addElement('bpf', flowId, '/stages', wanted[j], { position: { index: j } });
      continue;
    }
    const { index } = await stageOf(target.stageId);
    if (target.renamedFrom) await provision.updateElement('bpf', flowId, `/stages/${index}/name`, target.name);
    if (!target.stepsChanged) continue;
    const stepsPointer = `/stages/${index}/steps`;
    for (let k = 0; k < target.steps.length; k += 1) {
      const step = target.steps[k];
      if (!step.stepId) {
        await provision.addElement('bpf', flowId, stepsPointer, wanted[j].steps[k], { position: { index: k } });
        continue;
      }
      const steps = (await stageOf(target.stageId)).stage.steps || [];
      const at = steps.findIndex((s) => s && s.id === step.stepId);
      // Steps 0..k-1 are already final, so the one wanted at k is at or after k: this only ever
      // moves a step EARLIER, which keeps `index` unambiguous (it is the place after the removal).
      if (at !== k) await provision.moveElement('bpf', flowId, `${stepsPointer}/${at}`, stepsPointer, { index: k });
      const live = steps[at];
      // Only what differs, as a merge patch of the step: the SDK throws PATH_NOT_FOUND for a leaf
      // such as `/required` that the step does not carry yet.
      const patch = {};
      if (live.name !== step.name) patch.name = step.name;
      if (String(live.fieldName || '').toLowerCase() !== step.field) patch.fieldName = step.field;
      if ((live.required === true) !== step.required) patch.required = step.required;
      if (Object.keys(patch).length) await provision.updateElement('bpf', flowId, `${stepsPointer}/${k}`, patch);
    }
  }
  return requireSuccessfulPush(await provision.pushArtifact('bpf', flowId), `business process flow ${flow.name}`, opts.warn);
}

// The codes with which the SDK refuses a stage edit BEFORE it writes anything to the environment: an
// edit it cannot author (NOT_IMPLEMENTED - adding, removing or reordering the stages of a flow whose
// primary composite holds something that is not a stage, or the steps of a stage that holds something
// that is not a step, is thrown at push with no request sent; a rename or a rebind is not refused), or one that
// does not validate (INVALID_ARGUMENT, VALIDATION_ERROR, PATH_NOT_FOUND). An element operation only
// edits the workspace copy, so for any of them the environment's flow DEFINITION is exactly as it was
// (its Active/Draft state is converged on its own) and the build goes on with it. Only the error's
// OWN code is read, never its cause chain:
// BPF_LEFT_DEACTIVATED - a flow the SDK deactivated and could not reactivate - carries the failure
// that started it as its cause, and following the chain would make a half-applied live flow look
// untouched.
const BPF_EDIT_NOT_WRITTEN = new Set(['NOT_IMPLEMENTED', 'INVALID_ARGUMENT', 'VALIDATION_ERROR', 'PATH_NOT_FOUND']);

// What the build says about a flow whose stage edit the plan refused: the reason, why a build never
// goes ahead, and the ways forward. No stage or step edit is applied - not even the ones that would
// have been safe - but that is NOT "nothing is written to the flow": the Active/Draft state the spec
// asks for is converged by a step of its own (a flow left in the wrong one is invisible or running),
// so the warning says what was not done and that the state is handled independently.
function bpfRefusalWarning(flow, refusals) {
  return `business process flow "${flow.name}" on ${flow.entity}: NOT changed \u2014 ${describeBpfRefusals(refusals).join('; ')}. A build never removes or moves a stage or a step: a record that is partway through the flow sits on one of its stages, and the platform does not document what becomes of a record whose stage is removed or moved. No stage or step edits were applied; the requested Active/Draft state is handled independently. That includes the edits that would have been safe. To keep the flow as it is, list in the spec what it has (a stage or step added in Maker, say). To make the flow match the spec, make the change in Maker (move or finish the records on a stage before removing it); the next build then finds the flow as the spec says. If the flow's process records can be lost, delete the flow (which deletes its backing table and the records in it) and run the build again, which creates it afresh.`;
}

// The business-process-flows phase.
async function businessProcessFlowsPhase(callInputs, attemptState) {
  const { spec, opts, provision, bound, defaults: { workflowSettlement: { settleDeclaredBpf } } } = callInputs;
  const { workflow, sol, createdTables, retryFreshRead, owed, runner, result, featureCtx, bindingGroups, ensureInSolution, declaredWorkflowStop, readFresh, holdRemovedWorkflowAttempts } = attemptState;

  // The decision on the grants, read only for a spec that has any: a build that grants nothing reads no new option.
  const admitted = () => (declaresGrants(spec) ? opts.grantAdmission : undefined);
  // The table activation makes is this build's own, as one it created is, when this run sent the activating write and the service answered it as
  // made (created-table-identities.js). Each place below that sends one calls this then, and in no other case.
  const activatedHere = async (table) => {
    if (admitted()) await require('../../features/tables/created-table-identities.js').rememberFlowTable({ createdTables, verdict: admitted(), sdk: provision, table, sleep: callInputs.ports.lag.sleep });
  };

  // Activate an existing draft so that the answer says whose activation it was: held to the row's version, the service refuses the write (412)
  // once anyone else has changed or activated the row. Asked for only when a grant needs to know (created-table-identities.js grantedUnseen),
  // so any other build sends the plain write it always sent. Answers true for this run's own activation, false when the row had moved on or
  // was read active, which leaves the plain write to the caller; a failure is thrown, as the plain write's is.
  const activateOwn = async (flowId) => {
    const rows = await familiesOf(provision).records.queryRecords('workflow', { select: ['workflowid', 'statecode'], filter: `workflowid eq ${odataGuid(flowId)}`, top: 1 });
    const row = (rows || [])[0];
    if (!row || row.statecode !== 0 || !row['@odata.etag']) return false;
    const { status, body } = await requestClientOf(provision).patch(`/workflows(${flowId})`, { statecode: 1, statuscode: 2 }, { headers: { 'If-Match': row['@odata.etag'] } });
    if (status === 412) return false;
    if (!(status >= 200 && status < 300)) {
      const answered = envelopeOf(body);
      throw serviceFailure((answered && answered.message) || `HTTP ${status}`, { status, answered });
    }
    return true;
  };

  // 6b-post. Business process flows. Additive discover-reconcile, exactly like business rules and for
  // the same reasons: a flow is identified by (entity, name), and pushing unconditionally on every
  // rebuild would stack duplicate processes on the table. Unlike a rule, a BPF goes through the SDK's
  // GENERIC artifact surface (createArtifact -> pushArtifact) - there is no bound member and no
  // fallback path, so there is no double-write hazard to sweep up after. A flow that EXISTS has its
  // Active/Draft state converged and its stages and steps compared with the spec's: an edit that
  // leaves every deployed stage where it is in the process is applied in place, and one that would
  // remove or move a stage or a step is refused (see engine/features/process-flows/stages.js for which, and why).
  {
    // A declared flow (businessProcessFlows[].reconcile "declared", its flag on) is one managed workflow, settled whole by
    // host/bpf-settlement.js settleDeclaredBpf: its workflow, stage and step ids come from one create catalog before anything is
    // sent, so a retry in a fresh workspace derives the same ids; a new flow is created Draft, proved by a fresh read, then
    // activated by its own conditional state write; an existing flow's body or state is never edited while conditional writes are
    // off (they are off in the build). Built at first use, with the helper, so a build with no declared flow loads neither
    // (tests/creates-port.test.js).
    let bpfCatalog = null;
    const settleDeclaredBpfOf = async (flow) => {
      const { bpfKey } = require('../../features/process-flows/bpf-settlement.js');
      const entityLogical = String(flow.entity).toLowerCase();
      const key = `${entityLogical}|${flow.name}`;
      const approvalId = `${entityLogical}/${flow.name}`;
      const label = `declared business process flow "${flow.name}" on ${entityLogical}`;
      const halt = declaredWorkflowStop('bpf', approvalId);
      await runner.run('business-process-flows', label, async () => {
        const store = bindingGroups && bindingGroups.store;
        // As for a declared rule: every write of the flow is screened by the gate of THIS store, so a build whose client has no
        // gate bound to it stops here, before any request for the flow.
        if (!store || (workflow ? !require('../../managed/workflow-port-bind.js').workflowPortBound(workflow) : !opts.workflowEffectGate || !opts.workflowEffectGate.boundTo(store))) {
          throw halt('business-process-flows', label, 'workflow-state-path-unavailable', {
            cause: refusal(`${label}: the build's client has no workflow effect gate bound to its managed binding store, so the flow's writes cannot be held to their persisted effects; nothing was sent for it`, { code: 'workflow-state-path-unavailable' }),
          });
        }
        if (!bpfCatalog) {
          const { createIntentCatalog } = require('../../contract/creates-catalog.js');
          bpfCatalog = createIntentCatalog((spec.businessProcessFlows || []).filter(isDeclaredBpfOn).map((f) => ({
            catalogKind: 'bpf',
            key: bpfKey(f),
            scope: { kind: 'table', solution: sol && sol.uniqueName, table: String(f.entity).toLowerCase() },
            declaration: f,
          })), { incarnations: storeIncarnations(store) });
        }
        let out;
        let activatedNow = false;
        try {
          out = await settleDeclaredBpf({
            flow,
            onActivated: () => { activatedNow = true; },
            sdk: provision,
            store,
            catalog: bpfCatalog,
            // The run's typed approvals: only `bpf:<table>/<name>` (adopt) approves binding a flow this build did not create.
            approvals: featureCtx.authorizedAdoption,
            // The edit switch stays off: an existing flow's body or state is never changed by the build.
            opts: {},
            halt,
            ensureMembership: async ({ root }, membership) => { if (root && root.id) await (membership ? ensureSolutionComponent(membership, attemptState.solutionMembers, { componentId: root.id, componentType: COMPONENT_TYPE.workflow, solutionUniqueName: sol.uniqueName }) : ensureInSolution(root.id, COMPONENT_TYPE.workflow)); },
            phase: 'business-process-flows',
            label,
            barrier: owed.barrier,
            // The raw conditional state write (If-Match) goes through the same gated client the SDK sends through.
            httpClient: requestClientOf(provision) && requestClientOf(provision).httpClient,
            instanceUrl: opts.env,
            sendObserver: opts.sendObserver || null, ...(workflow && { workflowEffect: workflow.effect }),
            // #796: as for a declared rule, the flow's table when this invocation created it (an identity read that meets its
            // metadata-cache lag is read again in place within the build's one retry allowance).
            freshTable: createdTables.has(String(flow.entity).toLowerCase()) ? String(flow.entity).toLowerCase() : null,
            retryFreshRead,
          }, bound ? boundRunner(bound, 'provision') : undefined);
        } catch (err) {
          // Every stop of a declared flow is final for this run (bpf-structure-refused, workflow-edit-refused, bpf-drift, a held
          // attempt, ...): never retried by the runner and never read as a match - save the identity read that met the metadata-cache
          // lag of a table this invocation created (managedStop: RETRY.SERVICE). The helper's own halts already are.
          if (err instanceof BuildHalt) throw err;
          throw halt('business-process-flows', label, (err && typeof err.code === 'string' && err.code) || 'managed-not-settled', { cause: err });
        }
        if (!out || typeof out.id !== 'string') {
          throw halt('business-process-flows', label, 'managed-not-settled', { cause: refusal(`${label}: the settlement answered no workflow id, so nothing is granted or mapped for it`, { code: 'managed-not-settled' }) });
        }
        // The backing table is the name the platform STORED for the flow, which the helper proved and kept; it is never derived from
        // the display name (a flow adopted from Maker, or renamed, keeps another). Should the helper answer none (or anything that is
        // not a table's logical name), it is read here by the flow's id, and a flow whose stored name cannot be read stops the run
        // before any grant is made on a guessed table.
        const TABLE_NAME = /^[a-z][a-z0-9_]{0,127}$/;
        let backing = out.uniqueName && TABLE_NAME.test(String(out.uniqueName).toLowerCase()) ? String(out.uniqueName).toLowerCase() : null;
        if (!backing) {
          const rows = await familiesOf(provision).records.queryRecords('workflow', { select: ['workflowid', 'uniquename'], filter: `workflowid eq ${odataGuid(out.id)}`, top: 1 });
          const row = (rows || []).find((w) => w && String(w.workflowid).toLowerCase() === out.id.toLowerCase());
          if (row && typeof row.uniquename === 'string' && TABLE_NAME.test(row.uniquename.toLowerCase())) backing = row.uniquename.toLowerCase();
          else {
            throw halt('business-process-flows', label, 'bpf-backing-unproved', {
              cause: refusal(`${label}: the flow ${out.id} is settled, but the name of its backing table could not be read, so no role is granted on it and nothing refers to it; run the build again`, { code: 'bpf-backing-unproved' }),
            });
          }
        }
        result.created.businessProcessFlows[key] = out.id;
        result.created.bpfBackingTables[key] = backing;
        if (activatedNow) await activatedHere(backing);
      });
    };
    // A declared flow's attempt still waiting to be proved after its declaration left the spec: the same hold as a declared rule's
    // (holdRemovedWorkflowAttempts). The legacy path below neither reads nor creates a flow of the table and name it declared, and
    // does not write the row it holds.
    const bpfHold = declaredFeatureOn('bpf')
      ? await holdRemovedWorkflowAttempts('bpf', new Set((spec.businessProcessFlows || []).filter(isDeclaredBpfOn).map((f) => require('../../features/process-flows/bpf-settlement.js').bpfKey(f))), {
        phase: 'business-process-flows', noun: 'business process flow', short: 'flow', entries: 'businessProcessFlows[]',
      })
      : { heldName: () => undefined, heldRow: () => undefined };
    for (const flow of spec.businessProcessFlows || []) {
      if (isDeclaredBpfOn(flow)) {
        await settleDeclaredBpfOf(flow);
        continue;
      }
      const entityLogical = String(flow.entity).toLowerCase();
      const key = `${entityLogical}|${flow.name}`;
      const fencedBy = bpfHold.heldName(entityLogical, flow.name);
      if (fencedBy) {
        runner.skip('business-process-flows', `business process flow "${flow.name}" on ${flow.entity} (not read, created or changed: declared flow "${fencedBy}" still has a change waiting to be proved under this table and name, and its row may not be visible yet)`);
        continue;
      }
      // Through readFresh (#796): on a table this invocation created the read can meet its metadata-cache lag.
      const existing = await readFresh(entityLogical, () => familiesOf(provision).records.queryRecords('workflow', {
        // `uniquename` is selected, not derived. Activation creates the flow's backing TABLE with
        // exactly this name, and the security phase grants privileges on that table. For a flow this
        // build created, `bpfUniqueName(flow.name)` IS the deployed value - but a REUSED flow may
        // have been authored in Maker or by another tool under any unique name at all, and a
        // later display-name rename does not follow it. Deriving instead of reading would then grant
        // on a table that either does not exist or, worse, belongs to something else entirely.
        // See https://learn.microsoft.com/en-us/power-automate/developer/business-process-flows-code
        select: ['workflowid', 'statecode', 'createdon', 'uniquename'],
        // Definition rows only, and BusinessFlow only - see bpfFilter.
        filter: bpfFilter(flow.name, entityLogical),
        // Ordered and > 1 for the same reason as business rules: `top: 1` unordered adopts an
        // ARBITRARY row, and seeing more than one is the only way to report a pre-existing duplicate.
        orderBy: 'createdon asc',
        top: 50,
      }));
      const existingId = existing && existing[0] && existing[0].workflowid;
      const heldBpfBy = existingId ? bpfHold.heldRow((existing || []).map((w) => w.workflowid)) : undefined;
      if (heldBpfBy) {
        runner.skip('business-process-flows', `business process flow "${flow.name}" on ${flow.entity} (not changed: declared flow "${heldBpfBy}" still has a change waiting to be proved on it)`);
        continue;
      }
      if (existingId) {
        if ((existing || []).length > 1 && typeof opts.warn === 'function') {
          opts.warn(`business process flow "${flow.name}" on ${flow.entity}: ${existing.length} definitions exist with this name \u2014 the oldest is being reused. Remove the extras in Maker so users are not offered the same process twice.`);
        }
        // Exists, but a flow left in Draft is invisible on the form - "exists, so skip" would report
        // success over a process nobody can run. Converge the one property that is cheap and safe to
        // reconcile, in BOTH directions, exactly as the business-rule phase does.
        const flowLabel = `business process flow "${flow.name}" on ${flow.entity}`;
        const warnFlow = (message) => { if (typeof opts.warn === 'function') opts.warn(message); };
        const wantActive = (flow.status || 'Active') === 'Active';
        const isActive = existing[0].statecode === 1;
        const verb = wantActive ? 'activated' : 'deactivated';
        // Resolves true (converged), false (the platform refused, and it was warned about) or null
        // (nothing to do). statecode 1 / statuscode 2 = Activated; 0 / 1 = Draft. Best-effort, NOT a
        // build halt: a process the platform refuses to toggle should not block an otherwise-good
        // app, and `--verify` reports the real deployed state.
        const backingTable = String(existing[0].uniquename || bpfUniqueName(flow.name)).toLowerCase();
        const convergeState = async () => {
          if (wantActive === isActive) return null;
          try {
            if (wantActive && admitted() && require('../../features/tables/created-table-identities.js').grantedUnseen(admitted(), backingTable) && await activateOwn(existingId)) {
              await activatedHere(backingTable);
              return true;
            }
            await provision.updateRecord('workflow', existingId, wantActive ? { statecode: 1, statuscode: 2 } : { statecode: 0, statuscode: 1 });
            return true;
          } catch (e) {
            warnFlow(`${flowLabel} exists but could not be ${verb} (${e && e.message}). It is ${isActive ? 'still running' : 'inert'}. Delete it and rebuild to recreate it cleanly.`);
            return false;
          }
        };
        // Its stages and steps (engine/features/process-flows/stages.js): an edit that leaves every deployed stage where it
        // is in the process is applied in place, in one push; one that removes or moves a stage or a
        // step is refused, and no stage or step edit of the flow is then applied (its Active/Draft
        // state is still converged below, on its own).
        const stageCheck = await inspectBpfStages(provision, flow, existingId);
        if (stageCheck.kind === 'edit') {
          // The state follows the edit and never precedes it: the SDK conditions the push on the
          // row's version, and a state change in between would move that version (a 412).
          await runner.run('business-process-flows', `${flowLabel} (exists \u2014 applying ${describeBpfEdit(stageCheck.plan)} in place${wantActive === isActive ? '' : `, then ${wantActive ? 'activating' : 'deactivating'}`})`, async () => {
            await applyBpfStages(provision, flow, existingId, stageCheck.plan, opts);
          }, {
            // An edit the SDK refuses before it writes anything leaves the flow's definition as it was: say so and
            // go on, as for a flow that cannot be compared. Anything else may have half-applied a live
            // flow and halts the build.
            skipIf: (err) => {
              if (!BPF_EDIT_NOT_WRITTEN.has(err && err.code) || mayHaveWritten(err)) return false; // a typed error whose edit may stand
              warnFlow(`${flowLabel}: its stage edits were NOT applied \u2014 ${diagnosticText((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 300)}. No stage or step edits were applied; the requested Active/Draft state is handled independently. Make the change in Maker (the SDK cannot make this edit to a flow with branches or other advanced constructs), or put the spec back in line with the flow.`);
              return 'NOT applied: the SDK cannot edit this flow \u2014 see the warning';
            },
          });
          await convergeState();
        } else {
          let note = '';
          if (stageCheck.kind === 'refused') {
            warnFlow(bpfRefusalWarning(flow, stageCheck.plan.refusals));
            note = 'its stages and steps were NOT changed: see the warning';
          } else if (stageCheck.kind === 'unchecked') {
            warnFlow(`${flowLabel}: its stages could not be compared with the spec (${stageCheck.reason}); it was left as it is.`);
            note = 'its stages could not be compared: see the warning';
          }
          const converged = await convergeState();
          const state = converged === true ? `existed in the wrong state \u2014 ${verb}` : converged === false ? `exists but could not be ${verb}` : 'exists \u2014 reuse';
          runner.skip('business-process-flows', `${flowLabel} (${state}${note ? `; ${note}` : ''})`);
        }
        result.created.businessProcessFlows[key] = existingId;
        // The DEPLOYED backing-table name, read back rather than derived (see the select above). A
        // row with no `uniquename` (an older projection, or a double that does not model the field)
        // falls back to the derivation, which is still the right answer for anything this tool made.
        result.created.bpfBackingTables[key] = backingTable;
        // Reconcile solution membership on the REUSE path too. `addSolutionComponent` is otherwise
        // only reached by the create branch, so a run where the flow was created but the component
        // add failed (or a flow created by an earlier build of a different solution) would be reused
        // forever and never join this solution - leaving it out of export/import with nothing in the
        // output saying so. The SDK treats an already-present component as success, so this is safe
        // to re-issue every build, and the membership read (solution-membership.js) spares the write when the
        // solution is proven to hold the flow. A failure here is a warning, not a halt, because the flow itself
        // is correct and blocking the build over solution bookkeeping would be worse than reporting it.
        try {
          await ensureInSolution(existingId, COMPONENT_TYPE.workflow);
        } catch (e) {
          if (typeof opts.warn === 'function') {
            opts.warn(`business process flow "${flow.name}" on ${flow.entity} exists but could not be added to solution '${sol.uniqueName}' (${e && e.message}). The flow works, but it will not travel on solution export until it is added.`);
          }
        }
        continue;
      }
      const stageCount = (flow.stages || []).length;
      await runner.run('business-process-flows', `business process flow "${flow.name}" on ${flow.entity} (${stageCount} stage${stageCount === 1 ? '' : 's'})`, async () => {
        // The reuse query above keys on (name, entity). The SERVER key does not: it is the DERIVED
        // unique name, which strips case and punctuation and ignores the table entirely. So two
        // situations are invisible to that query and fail inside the create instead:
        //   * a RENAME that preserves the derived name - "Ticket Handling" -> "ticket-handling";
        //   * a flow with the same derived name on a DIFFERENT table, including one this spec did
        //     not author.
        // Both then fail with a platform error about a backing TABLE the author never mentioned,
        // because activation creates an org-owned table with that logical name. Naming the real
        // conflict here is the difference between a two-minute rename and an afternoon.
        //
        // The in-spec cases (two flows colliding, or a flow colliding with a declared table) are
        // rejected at the plan gate; this covers only what the spec cannot see.
        //
        // Best-effort: a DIAGNOSTIC must never be the thing that breaks a build, so a query that
        // fails or is unsupported proceeds and lets the platform speak for itself.
        const unique = bpfUniqueName(flow.name);
        let clash = null;
        try {
          const rows = await familiesOf(provision).records.queryRecords('workflow', {
            select: ['workflowid', 'name', 'primaryentity'],
            filter: `uniquename eq '${odataLit(unique)}'`,
            top: 5,
          });
          const row = (rows || [])[0];
          if (row) clash = `the flow "${row.name}"${row.primaryentity ? ` on ${row.primaryentity}` : ''}`;
        } catch { /* diagnostic only - fall through to the create */ }
        // A flow is only ONE of the things that can own that name. Activation creates a real TABLE
        // called `unique`, so an unrelated table already holding that logical name blocks the flow
        // just as surely - and that table need not have come from any flow at all. Checking only
        // `workflows` left the commonest environment-side collision undetected.
        //
        // `findTables` is the SDK's only table-existence surface and takes no server-side filter, so
        // the match is made here. It runs ONLY on the create path (never on reuse), and the SDK
        // caches the metadata read, so this does not add a per-build enumeration.
        //
        // The list is read through host/maker-sdk.js, which refuses an answer that is no list of tables (a sign-in or proxy
        // page, `{}`, `null`) instead of reading it as "no table owns this name" - the one answer of the three ("owns it",
        // "owns nothing", "could not be asked") the check must not draw a conclusion from. The check stays a diagnostic: the
        // create below goes ahead, and the platform rejects a real collision itself. What changes is that it says so when it
        // could not be made.
        if (!clash && typeof familiesOf(provision).discovery.findTables === 'function') {
          try {
            const tables = await familiesOf(provision).discovery.findTables();
            const owner = (tables || []).find((t) => t && String(t.logicalName || '').toLowerCase() === unique);
            if (owner) clash = `the table '${owner.logicalName}'`;
          } catch (e) {
            // The first sentence of the failure says what was read; the rest advises a script that stopped, and this build goes on.
            if (unreadableAnswer(e) && typeof opts.warn === 'function') {
              opts.warn(`business process flow "${flow.name}" on ${flow.entity}: could not check whether a table already holds the name '${unique}' it derives \u2014 ${String(e.message).split('. ')[0]}. The flow is created anyway; if the create fails over a name already in use, rename the flow.`);
            }
          }
        }
        if (clash) {
          throw new BuildHalt(
            `business process flow "${flow.name}" on ${flow.entity} cannot be created: the Dataverse unique name it derives ('${unique}') is already used by ${clash}. The derivation lower-cases the name, strips punctuation and always uses the 'new_' prefix, so two differently-spelled names can collide \u2014 and activation creates a backing TABLE with that name, so only one owner can exist. Rename this flow, or remove the existing one.`,
            { phase: 'business-process-flows', code: 'bpf-unique-name-conflict', recoverable: false, retry: RETRY.NEVER });
        }
        // The whole flow - including its stages and steps - is carried on the CREATE payload. The
        // adapter normalizes and id-stamps the stage/step tree there, so unlike a business rule's
        // condition tree there is no element-surface follow-up to make.
        const art = await provision.createArtifact('bpf', bpfDef(flow));
        const pushed = requireSuccessfulPush(await provision.pushArtifact('bpf', art.id), `business process flow ${flow.name}`, opts.warn);
        result.created.businessProcessFlows[key] = pushed.id;
        noteCreation(attemptState.createdTables, 'flow', pushed.id, unique);
        // On the CREATE path the derivation is authoritative: the build supplied `flow.name`, the
        // adapter derived `uniquename` from it, and `unique` above is that same derivation - already
        // proven collision-free by the clash checks. Recorded explicitly so the security phase reads
        // ONE map regardless of which branch produced the flow.
        result.created.bpfBackingTables[key] = unique;
        // The push made the row by a create of its own and activated it held to that create's version, or it would have failed.
        if ((flow.status || 'Active') === 'Active') await activatedHere(unique);
        // componentType 29 (workflow) - a BPF is a workflow row, so it ships in the solution the same
        // way a business rule does. Without this the process is left out of the solution and does not
        // travel on export/import.
        await provision.addSolutionComponent({ componentId: pushed.id, componentType: COMPONENT_TYPE.workflow, solutionUniqueName: sol.uniqueName });
      });
    }
  }
}

module.exports = { applyBpfStages, businessProcessFlowsPhase, inspectBpfStages };
