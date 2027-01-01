'use strict';
// The command bar, command states and web resources.
// A family of the verify pass (verify-spec.js): its register functions add the checks to the pass's plan, in the order the
// report lists them, and answer what later families read.

const { usesCommandStates, normalizeCommandStates } = require('../contract/command-state-contract.js');

/**
 * The command bar, command states and web resources.
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerCommands(ctx) {
  const { spec, read, opts, plan, ranPhases, seen } = ctx;
  const { contentState: webResourceContentState } = ctx.ports.webResources;

  // Commands (existence) - a spec can declare a command bar that didn't build and still pass verify
  // (commands weren't checked). The SDK models one command bar per entity, so verify per entity. Best-
  // effort: only when the reader can resolve a command bar (`commandBar(entity)` -> truthy when present).
  if (typeof read.commandBar === 'function') {
    const cmdEntities = new Set((spec.commands || []).map((c) => String(c.entity).toLowerCase()));
    plan.each([...cmdEntities], async ({ add }, entities) => {
    for (const entity of entities) {
      let present = false;
      try { const rows = await read.commandBar(entity); present = !!rows; if (present) seen.bars.set(entity, rows); } catch { present = false; }
      add('command', `${entity} command bar`, present);
    }
    });
  }

  // Command states: each declared commandStates[] entry's row holds the flags it declares (verifyCommandStates, engine/features/commands/command-state-read.js). Unlike
  // the existence check above this is not best-effort: a spec that declares states asked for them to be checked, so a reader that cannot read
  // command rows, or a read that fails, fails every entry - never a pass and never left out. Only stored flags are checked, not how the button renders.
  // A verify of a run that did not run the commands phase (exactly --stage data, which leaves command states alone) reports each entry as
  // phase-skipped and reads no row: that run never applied them. A verify with no phase list is unrestricted and still checks every entry.
  const commandsPhaseRan = !ranPhases || ranPhases.has('commands');
  if (usesCommandStates(spec)) {
    plan.each([spec], async ({ add, phaseSkipped }) => {
      const label = (s) => `${s.entity} ${s.bar} row ${s.rowId}`;
      if (!commandsPhaseRan) {
        for (const s of normalizeCommandStates(spec)) phaseSkipped.push(`command-state:${label(s)}`);
        return;
      }
      let checks;
      if (typeof read.commandStates !== 'function') {
        checks = normalizeCommandStates(spec).map((s) => ({ name: label(s), present: false, detail: 'this reader cannot read command rows' }));
      } else {
        try {
          checks = await read.commandStates(spec);
        } catch (error) {
          // Said as the feature says a failed read (engine/features/commands/command-state-read.js readFailureText): a status and a code, never the service's text.
          const { readFailureText } = require('../features/commands/command-state-read.js');
          checks = normalizeCommandStates(spec).map((s) => ({ name: label(s), present: false, detail: `could not be read: ${readFailureText(error)}` }));
        }
      }
      for (const c of checks) add('command-state', c.name, c.present, c.detail);
    });
  }

  // Web resources: each declared one exists and - unless it is `external`, a shared web resource the build reuses as it finds it and never
  // writes - holds the content the spec gives it, compared exactly as the build compares it (webResourceContentState, web-resource-content.js). A
  // rebuild never writes the content of a web resource that exists (references/app-spec-schema-advanced.md), so a content edit that was not
  // recreated would otherwise verify PASS while the old script runs. Best-effort like the command check: only when the reader can read a web
  // resource (`webResource(name)` -> { id, content } or null). A read that fails is a failed check, as there; a spec content this machine
  // cannot read (a contentPath that is not there) decides nothing, so it is unverified; and a web resource whose phase the build did not
  // run is reported as phase-skipped, as a business rule is.
  if (typeof read.webResource === 'function') {
    const webResourcesPhaseRan = !ranPhases || ranPhases.has('web-resources');
    plan.each(spec.webResources || [], async ({ add, phaseSkipped, unverified }, resources) => {
    for (const wr of resources) {
      if (!wr || typeof wr.name !== 'string' || !wr.name) continue;
      if (!webResourcesPhaseRan) { phaseSkipped.push(`web-resource:${wr.name}`); continue; }
      let row;
      try {
        row = await read.webResource(wr.name);
      } catch (err) {
        add('web-resource', wr.name, false, `could not be read: ${(err && err.message) || err}`);
        continue;
      }
      if (!row) { add('web-resource', wr.name, false, 'not found'); continue; }
      if (wr.external === true) { add('web-resource', wr.name, true); continue; }
      const compared = webResourceContentState(wr, opts.appDir, row.content);
      if (compared.state === 'unknown') { unverified.push(`web-resource:${wr.name} (its content was not compared: ${compared.reason})`); continue; }
      add('web-resource', wr.name, compared.state === 'same', compared.state === 'same' ? '' : (wr.reconcile === 'declared' ? "its deployed content differs from the spec's \u2014 run the build again (with the approval it names if it stops at this web resource)" : "its deployed content differs from the spec's \u2014 a rebuild does not write the content of a web resource that exists; delete it (or tear the app down) and build again to deploy it"));
    }
    });
  }
}

module.exports = { registerCommands };
