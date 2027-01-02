'use strict';
// The commands phase and a command's definition. Moved from host/sdk-build.js unchanged.

const { requireSuccessfulPush } = require('../../managed/push-outcome.js');
const { RETRY, refusal } = require('../../transport/retry-policy.js');
const { isManagedEntity, planCommandReconcile, applyCommandReconcile } = require('../../features/commands/reconcile.js');
const { CODES: COMMAND_STATE_CODES, REMEDY: COMMAND_STATE_REMEDY } = require('../../features/commands/command-state-run.js');
const { commandsByEntity, callsScript, childrenMade } = require('../../features/commands/commands-by-entity.js');
const { BuildHalt } = require('./common.js');
const { takePorts } = require('../../support/required-ports.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them
const { unconfirmedWork } = require('../../support/unsynced-edits.js');

// Command-bar locations (CommandBarJson.location). MainTab = the entity's form/grid command bar.
const COMMAND_LOCATIONS = new Set(['MainTab', 'HomeTab', 'ContextualTab']);

// What a JS command must be handed so its function can do anything.
//
// `onclickeventjavascriptparameters` is a JSON array of `{type,value}` CrmParameter descriptors. When
// it is null the function is invoked with NO arguments - so the near-universal handler shape
// `function doThing(primaryControl) { primaryControl.getAttribute(...) }` throws on its first
// property access and the button silently does nothing. The error surfaces only in the browser
// console, which is exactly how this shipped unnoticed: the build, the server-side state and
// `--verify` all look perfect.
//
// LIVE-MEASURED from the platform's own maker-authored commands on a real org (the numeric codes are
// not documented in the SDK, which passes the string through verbatim):
//   location 0 (form)   -> [{"type":5}]              e.g. AppCommon.KnowledgeArticle...markInternalOpenDialog
//                                                         ...discard, ...translateArticle - all type 5
//   location 1 (grid)   -> [{"type":12},{"type":24}] e.g. AppCommon.KnowledgeArticle.GridCommandActions.markInternal
//   location 2 (subgrid)-> [{"type":12}]             e.g. ...relateCategoryFromSubGridStandard
// So 5 = PrimaryControl, 12 = SelectedControl, 24 = SelectedControlSelectedItemIds.
//
// MainTab is the form command bar (live-verified: our MainTab buttons deploy with `location` 0).
// HomeTab/ContextualTab are mapped to the grid/subgrid shapes by the same correspondence; those two
// are inferred from the classic ribbon meanings rather than live-verified, so an author who needs
// something else can still override with an explicit `parameters` string.
const COMMAND_DEFAULT_PARAMETERS = {
  MainTab: '[{"type":5,"value":null}]',
  ContextualTab: '[{"type":12,"value":null}]',
  HomeTab: '[{"type":12,"value":null},{"type":24,"value":null}]',
};

// control gets a GUID `id` with `command` set to the same id (the appactionid). A button with a
// `library` + `function` gets a functional JS on-click action bound to the created web resource;
// `hidden`/`disabled` set static visibility. A flyout/split container (type FlyoutAnchor|SplitButton)
// carries `children` instead of an action - the SDK's CommandAdapter synthesizes the required
// intervening Group between a flyout and its buttons (Dataverse forbids a button parented directly
// to a flyout). Throws if a referenced web resource wasn't created.
// `uuid` is the entropy port's uuid(): one id is drawn per control, before its web resource is looked up, and an anchor's before its
// children's - a replay that answers ids from a fixed sequence gives each control the id it gave before.
function buildCommandControl(c, webResources, location, uuid) {
  const id = uuid();
  const type = c.type || 'Button';
  const control = { id, type, label: c.label, command: id };
  if (c.icon) control.icon = c.icon;
  if (callsScript(c)) {
    const wrId = webResources[c.library];
    if (!wrId) throw refusal(`command "${c.label}" references web resource '${c.library}' which wasn't created \u2014 declare it in webResources[] and don't skip the web-resources phase`);
    control.action = { type: 'javascript', webResourceId: wrId, functionName: c.function };
    // Default the parameters when the author did not say. A JS command with none is handed nothing
    // and cannot act on the record - see COMMAND_DEFAULT_PARAMETERS. An explicit value (including
    // an empty string, for a genuinely argument-less function) always wins.
    control.action.parameters = c.parameters !== undefined
      ? c.parameters
      : (COMMAND_DEFAULT_PARAMETERS[location] || COMMAND_DEFAULT_PARAMETERS.MainTab);
  }
  if (c.hidden) control.hidden = true;
  if (c.disabled) control.disabled = true;
  if (childrenMade(c)) {
    // Children live on the same command bar as their anchor, so they inherit its location.
    control.children = c.children.map((ch) => buildCommandControl(ch, webResources, location, uuid));
  }
  return control;
}

// Build a command (modern command-bar) artifact for one entity's buttons. Controls are emitted as
// LOOSE controls in a single empty-title group per location (id '' - not a real appaction, so the
// adapter emits its controls directly). A control may be a flyout/split button carrying `children`:
// that works because the adapter parents the synthesized intervening group to the flyout control.
// TITLED groups are intentionally NOT emitted - a from-scratch titled group is a Group appaction
// that needs a parent command-bar row the adapter doesn't synthesize (Dataverse 400 "Group button
// must have parentappactionid", confirmed live on a fresh entity), so grouping stays deferred.
// `ports` holds the entropy port (`{ entropy: { uuid } }`, the writer's ports or what its phase took of them), taken before any id is
// drawn; without a callable entropy.uuid it is refused (PORT_MISSING) with nothing drawn. A caller outside the build hands it the
// Node host's entropy (scripts/host/node/entropy.js).
function commandDef(entityLogical, cmds, webResources, ports) {
  const { uuid } = takePorts('commandDef', ports, { entropy: ['uuid'] }).entropy;
  const byLocation = new Map(); // location -> controls[]
  for (const c of cmds) {
    const location = c.location || 'MainTab';
    if (!byLocation.has(location)) byLocation.set(location, []);
    byLocation.get(location).push(buildCommandControl(c, webResources, location, uuid));
  }
  const commandBars = [...byLocation.entries()].map(([location, controls]) => ({
    location,
    groups: [{ id: '', title: '', controls }],
  }));
  return { entityLogicalName: entityLogical, commandBars };
}

// The table has no button, but the workspace still holds the command bar an earlier build made there: its buttons were deleted outside the build. The new bar
// written over that copy would be pushed as an edit that deletes the old rows, which are gone, and the SDK refuses that (COMMAND_ROW_NOT_IN_BAR). Without the
// copy the push is a first create: it knows no row it could delete, so a button somebody adds meanwhile stays too. A local change only, and no edit of a
// maker is lost by it: the new bar always took the place of the copy. A create that was never confirmed (`draft`) is no such bar.
async function forgetGoneBar(provision, table, warn) {
  const held = (await familiesOf(provision).session.listArtifacts?.('command') || []).some((c) => c && String(c.id).toLowerCase() === table.toLowerCase());
  if (!held || (await unconfirmedWork(provision, 'command', table)).draft) return;
  await provision.deleteArtifact('command', table);
  if (typeof warn === 'function') warn(`the command bar that an earlier build made for ${table} is gone: its buttons were deleted outside the build. It is made again as the App Spec has it. If you do not want it: 1. take its entries out of commands[]; 2. then delete its buttons in Power Apps, because a build removes none.`);
}

// The commands phase.
async function commandsPhase(callInputs, attemptState) {
  const { spec, opts, provision } = callInputs;
  // Taken once, before the first request: every command bar of the phase draws from this, never from callInputs.ports again.
  const entropyPorts = takePorts('commandsPhase', callInputs.ports, { entropy: ['uuid'] });
  const { runner, result, featureCtx, settleFeatureResult, commandStateRun } = attemptState;

  {
    // commandStates: everything read again before the first row write; a row that changed since its approval stops the build here.
    if (commandStateRun) await commandStateRun.recheckAll();
    const commandStateTables = new Set(commandStateRun ? commandStateRun.requiredTables() : []);
    for (const [entityLogical, cmds] of Object.entries(commandsByEntity(spec))) {
      if (isManagedEntity(cmds)) {
        // A keyed command bar (commands[].key, engine/features/commands/reconcile.js): one fetch, a push only when something changed.
        await runner.run('commands', `managed command bar for ${entityLogical}`, async () => {
          const plan = await planCommandReconcile({ entity: entityLogical, commands: cmds, sdk: provision, webResources: result.created.webResources, defaultParameters: COMMAND_DEFAULT_PARAMETERS }, featureCtx);
          const r = await applyCommandReconcile(plan, { sdk: provision }, featureCtx);
          const { ok } = settleFeatureResult('commands', `command bar ${entityLogical}`, r);
          if (ok && plan.live) result.created.commands[entityLogical] = plan.live.id;
        });
        continue;
      }
      // Additive discover-reconcile (design section 14): one command artifact per entity (identity = entity).
      // Re-pushing the appaction on every rebuild risks a duplicate command bar on the entity, so
      // discover-then-skip like charts/dashboards. Discovery is `resolveArtifact('command', { entity })`
      // (findArtifact has no command kind; the vendored resolveArtifact - what teardown uses to find a
      // per-entity command - does). Button EDITS are not reapplied on a rebuild - recreate to change.
      // Never removes buttons (additive only).
      const existing = await familiesOf(provision).discovery.resolveArtifact('command', { entity: entityLogical });
      const existingId = existing && existing[0] && existing[0].id;
      if (existingId) {
        runner.skip('commands', `command bar for ${entityLogical} (exists \u2014 reuse; button edits aren't applied on rebuild, recreate to change)`);
        result.created.commands[entityLogical] = existingId;
        continue;
      }
      // A new command bar on a table whose existing buttons commandStates edits in the same build: refused before it is created, so one build
      // never both creates buttons on a table and edits that table's rows (the state rows were judged before the bar existed).
      if (commandStateTables.has(String(entityLogical).toLowerCase())) {
        throw new BuildHalt(`${COMMAND_STATE_CODES.legacyCreateConflict}: commands[] for ${entityLogical}: ${COMMAND_STATE_REMEDY[COMMAND_STATE_CODES.legacyCreateConflict]}`,
          { phase: 'commands', code: COMMAND_STATE_CODES.legacyCreateConflict, recoverable: false, retry: RETRY.NEVER });
      }
      await runner.run('commands', `command bar for ${entityLogical} (${cmds.length} button(s))`, async () => {
        const def = commandDef(entityLogical, cmds, result.created.webResources, entropyPorts);
        await forgetGoneBar(provision, entityLogical, opts.warn);
        const art = await provision.createArtifact('command', def);
        const pushed = requireSuccessfulPush(await provision.pushArtifact('command', art.id), `command ${entityLogical}`, opts.warn);
        result.created.commands[entityLogical] = pushed.id;
      });
    }
    // Then the rows, one at a time, before the commands phase ends: the before-app table publication that follows covers them.
    if (commandStateRun) await commandStateRun.applyRows();
  }
}

module.exports = { COMMAND_DEFAULT_PARAMETERS, commandDef, commandsPhase };
