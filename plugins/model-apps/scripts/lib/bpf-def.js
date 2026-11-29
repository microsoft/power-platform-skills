'use strict';
// A spec business process flow as the SDK's BpfArtifact, and the query that finds a flow's definition row (pure).
// Kept out of sdk-build.js so verify, teardown and the settlement modules can read it without loading the build engine.
const { odataLit } = require('../../engine/contract/odata.js');

// Map one App Spec `businessProcessFlows[]` entry to the vendored SDK's BpfArtifact shape.
//
// Pure: spec shape -> SDK shape. Three normalizations that are easy to get wrong:
//   1. `entity` (a spec schemaName) becomes `entityLogicalName`, lower-cased — Dataverse logical
//      names are lower-case and the XAML binds on them.
//   2. Each stage repeats the entity. The SDK models a per-stage entity (that is how a cross-entity
//      flow is expressed); v1 validates them equal, and stamping it here keeps the artifact valid
//      rather than relying on the adapter's `''` default.
//   3. The step's column key is `fieldName`, NOT `fieldLogicalName`. The adapter's step normalizer
//      copies exactly `id`/`name`/`fieldName`/`required` and DROPS anything else, so a mis-named key
//      is silently discarded and the step deploys bound to nothing. Measured against the real bundle
//      and pinned in bpf-real-bundle.test.js.
//
// Ids are deliberately NOT minted here: the adapter assigns any missing stage/step id itself. The
// edit-in-place path (applyBpfStages) works on the ids the SDK minted and the build read back from the
// deployed flow, so nothing here needs a stable one — and a stage or step it adds is written from this
// same mapping, exactly as a create writes it.
function bpfDef(flow) {
  const entityLogicalName = String(flow.entity).toLowerCase();
  const def = {
    name: flow.name,
    entityLogicalName,
    // Active unless the author asks for Draft. A BPF is not merely inert when inactive — the stage
    // bar does not render at all — so Active is the only useful default.
    status: flow.status || 'Active',
    stages: (flow.stages || []).map((st) => ({
      name: st.name,
      entityLogicalName,
      steps: (st.steps || []).map((step) => ({
        name: step.name,
        ...(step.field !== undefined ? { fieldName: String(step.field).toLowerCase() } : {}),
        ...(step.required !== undefined ? { required: step.required } : {}),
      })),
    })),
  };
  if (flow.description !== undefined) def.description = flow.description;
  if (flow.order !== undefined) def.order = flow.order;
  return def;
}

// A BPF is a `workflows` row like a business rule, but a DIFFERENT category, so it needs its own
// filter rather than a parameterized one — sharing it would invite passing the wrong category.
//
// category 4 = BusinessProcessFlow; type 1 = definition (activating a process creates a `type 2`
// activated copy the platform owns and refuses to delete directly — see businessRuleFilter for the
// full story, which cost real time there). `businessprocesstype eq 0` excludes TASK FLOWS, which are
// also category 4; without it a task flow with the same name would be adopted as this flow.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/workflow
const BPF_DEFINITION = 'category eq 4 and type eq 1';
function bpfFilter(name, entityLogical) {
  return `${BPF_DEFINITION} and businessprocesstype eq 0 and name eq '${odataLit(name)}' and primaryentity eq '${odataLit(String(entityLogical).toLowerCase())}'`;
}

// The flow definitions — process flows and task flows alike, on any table — whose backing table is `uniqueName`: the one name a
// new flow may not share (lib/bpf-settlement.js refuseHeldBacking; engine/contract/app-spec.js bpfUniqueName).
function bpfBackingFilter(uniqueName) {
  return `${BPF_DEFINITION} and uniquename eq '${odataLit(uniqueName)}'`;
}

module.exports = { bpfDef, bpfFilter, bpfBackingFilter };
