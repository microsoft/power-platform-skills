'use strict';
// The attempt state of one call of runSdkBuildPhases (sdk-build.js): what the steps of its table share, made for this call after the
// dry run's return. It lives in a module of its own, which requires nothing, and the build takes the factory from here as it loads.
//
// A member read from an option or an earlier phase (createdTables, retryFreshRead, entitySetFor, orderSpec, and what a phase writes for
// a later one) is set by the step that runs that statement, at that point of the build; the rest are made in the prologue of
// runSdkBuildPhases, before the first step - including the closures and plain values that used to be declared between phases (see the
// call of createAttemptState there). A member marked "the caller's" is, when the caller passes it, the very object it handed the
// attempt before; every other member is new for this call.
/**
 * @typedef {object} AttemptState
 * @property {Function|undefined} publication the lease's publication (ops.publication on the engine route, else undefined): it answers the producer half of a dashboard workspace selection
 * @property {object|undefined} workflow the lease's workflow port (ops.workflow on the engine route, else undefined): its effect opens each declared rule's or flow's write, its bindStore binds the latched store
 * @property {object} sol spec.solution, read in the prologue after the changed-only app id
 * @property {object|null} managedArtifacts the managed artifacts the caller read (opts.managedArtifacts), read in the prologue
 * @property {object} owed what the attempt owes out of a halt (runSdkBuildAttempt): tables, paid, lengths, carriedIn (how many length
 *   debts it was handed), and two of the caller's: barrier (opts.publicationBarrier, else one of this call) and commandStateObserver
 *   (opts.commandStateObserver, else one of this call)
 * @property {object} runner the attempt's runner: steps, labels, totals, throttle checkpoint
 * @property {object} bindingReadsOfAttempt the page binding reads the preflight made, for the pages phase
 * @property {boolean} checkLabelLanguagesEarly whether the preflight checked the localized label languages
 * @property {object} result the build result the attempt fills
 * @property {object} featureCtx the context the feature settlements and stable creates are given
 * @property {Function} resetUnsettledCopy resets an unsettled copy of a view or chart
 * @property {Function} refuseUnsentCopy refuses a copy that was never sent
 * @property {Function} warnUnadopted warns of a copy the build did not adopt
 * @property {Function} settleFeatureResult settles a feature step's result (createFeatureSettlement)
 * @property {object|null} bindingGroups the managed binding groups: the caller's (opts.bindingGroups), else opened for this call
 * @property {Function} managedStop stops the build on a managed-binding refusal
 * @property {object|null} stable the stable-create runtime, when the build has one
 * @property {object} stableCtx featureCtx with the stable port
 * @property {object|null} managedTables the tables routed to managed publication
 * @property {object} tablePublication the table publication (createTablePublication)
 * @property {Function} isRouted whether a table's publication is routed to the managed store
 * @property {Function|null} settleStableResult settles a stable-create result
 * @property {Function} planStable plans a stable create
 * @property {object|null} configurationRun the configuration runtime when the spec declares configuration
 * @property {object|null} commandStateRun the command-state run, in apply mode
 * @property {object} unconfirmedWebResources the web resources whose create a previous run did not confirm
 * @property {Function} sayViewLabel says a view-label warning once
 * @property {object|undefined} preflightResolved the view-label resolution the preflight read
 * @property {object} solutionMembers the app solution's membership (createSolutionMembership)
 * @property {Function} ensureInSolution adds a component to the app's solution once
 * @property {Function} declaredWorkflowStop the managed stop of a declared rule or flow family
 * @property {Function} settleManagedResult settles a managed-binding result of a step
 * @property {boolean} publishInPhase8 has('publish') && publish, decided once before the first step: the publish step runs on it
 * @property {Function} publishReconciled publishes a reconciled view or form, or defers it
 * @property {Function} commitSettledPublishes commits the publishes the settlements deferred
 * @property {Function} publishTablesBeforeApp publishes the tables an existing app needs before it
 * @property {object} appWriters the app module and sitemap writers
 * @property {object} appPublication the app publication (createAppPublication)
 * @property {object} saveConflicts the saves that can meet a change made meanwhile (writer/run-save-conflicts.js)
 * @property {Function} markIncomplete adds an entry to the run's incomplete list
 * @property {Function} ensureThemeApplied applies the declared theme once
 * @property {Map} savedOnTable the artifacts saved per table
 * @property {Function} noteSaved notes an artifact saved on a table
 * @property {Function} noteDescribed notes a chart described on a table
 * @property {Function} viewAsksForTable whether a view needs its table published
 * @property {Function} readFresh reads, retrying a read a fresh table lags
 * @property {Function} planFresh plans an artifact, retrying a read a fresh table lags
 * @property {Function} throwFreshLag throws for a read a fresh table still lags
 * @property {Map} fieldSecurityIds field security profile key -> id, from data-model, for security
 * @property {Function} hasQuickView whether a form holds a quick view for a lookup
 * @property {Function} wireFormEvents wires a form's event handlers
 * @property {Function} fetchFormForWiring fetches a form for wiring
 * @property {Function} reportLayoutSkip reports a form layout skip
 * @property {Function} firstFieldSectionRowsPointer the rows pointer of a form's first field section
 * @property {Function} promoteDefaultForm makes a form the default
 * @property {Function} applyMainFormOrder applies the main form order of a table
 * @property {Function} buildArtifact builds one view or form step
 * @property {boolean} deferDefaultViewPublish whether default-view publishes wait for the publish phase
 * @property {Function} recordOwed records the default-view publishes a table owes
 * @property {Map} chartsToPublish the charts the publish phase publishes
 * @property {Function} holdRemovedWorkflowAttempts holds the removed rules or flows whose attempts are unsettled
 * @property {Function} resolvedMainForms the app's main forms, read once
 * @property {object[]} pendingAiReconfirm AI features to re-issue after the publish
 * @property {object} dataModel what data-model built (provisionDataModel); written by that phase
 * @property {boolean} appWasExisting whether the app step found the app (false for one this invocation created and finished, left as its create leaves it); written by app-shell, read by pages
 * @property {object|null} createAppWithPages the create app-shell left to pages; written by app-shell, read by pages
 * @property {boolean} appPublishedByPublishPhase whether the publish phase published the app; written by it, read after the steps
 * @property {Map<string, object>|null} unkeyedSampleRows what the preflight decided for the sample rows without a key, for the sample data phase
 * @property {Set<string>|undefined} settledInactiveRows the tables the preflight found to hold every sample row of theirs in an inactive status, which the sample data phase does not look at again
 * @property {Map<string, object>} tablesThere the tables the look at the sample rows before the first write found, by logical name, so the data-model phase does not ask for them again
 * @property {Set<string>|undefined} createdTables the tables the build created: the caller's (opts.createdTables), else a set of this
 *   call; set by the fresh-table-reads step
 * @property {Function|null|undefined} retryFreshRead the caller's retry of a read a freshly created table lags (opts.retryFreshRead); set
 *   by the fresh-table-reads step
 * @property {Function|null} entitySetFor the entity-set resolver over dataModel, set by the entity-sets step
 * @property {object|undefined} orderSpec the spec's main form order (formOrderSpecOf), set by the form-order-spec step
 */
/** @returns {AttemptState} */
function createAttemptState(members) {
  const { publication, workflow, sol, managedArtifacts, owed, runner, bindingReadsOfAttempt, checkLabelLanguagesEarly, result, featureCtx, resetUnsettledCopy, refuseUnsentCopy, warnUnadopted, settleFeatureResult, bindingGroups, managedStop, stable, stableCtx, managedTables, tablePublication, isRouted, settleStableResult, planStable, configurationRun, commandStateRun, unconfirmedWebResources, sayViewLabel, preflightResolved, solutionMembers, ensureInSolution, declaredWorkflowStop, settleManagedResult, publishInPhase8, publishReconciled, commitSettledPublishes, publishTablesBeforeApp, appWriters, appPublication, saveConflicts, markIncomplete, ensureThemeApplied, savedOnTable, noteSaved, noteDescribed, viewAsksForTable, readFresh, planFresh, throwFreshLag, fieldSecurityIds, hasQuickView, wireFormEvents, fetchFormForWiring, reportLayoutSkip, firstFieldSectionRowsPointer, promoteDefaultForm, applyMainFormOrder, buildArtifact, deferDefaultViewPublish, recordOwed, chartsToPublish, holdRemovedWorkflowAttempts, resolvedMainForms, pendingAiReconfirm, dataModel, appWasExisting, createAppWithPages, appPublishedByPublishPhase, unkeyedSampleRows, settledInactiveRows, tablesThere, createdTables, retryFreshRead, entitySetFor, orderSpec } = members;
  return { publication, workflow, sol, managedArtifacts, owed, runner, bindingReadsOfAttempt, checkLabelLanguagesEarly, result, featureCtx, resetUnsettledCopy, refuseUnsentCopy, warnUnadopted, settleFeatureResult, bindingGroups, managedStop, stable, stableCtx, managedTables, tablePublication, isRouted, settleStableResult, planStable, configurationRun, commandStateRun, unconfirmedWebResources, sayViewLabel, preflightResolved, solutionMembers, ensureInSolution, declaredWorkflowStop, settleManagedResult, publishInPhase8, publishReconciled, commitSettledPublishes, publishTablesBeforeApp, appWriters, appPublication, saveConflicts, markIncomplete, ensureThemeApplied, savedOnTable, noteSaved, noteDescribed, viewAsksForTable, readFresh, planFresh, throwFreshLag, fieldSecurityIds, hasQuickView, wireFormEvents, fetchFormForWiring, reportLayoutSkip, firstFieldSectionRowsPointer, promoteDefaultForm, applyMainFormOrder, buildArtifact, deferDefaultViewPublish, recordOwed, chartsToPublish, holdRemovedWorkflowAttempts, resolvedMainForms, pendingAiReconfirm, dataModel, appWasExisting, createAppWithPages, appPublishedByPublishPhase, unkeyedSampleRows, settledInactiveRows, tablesThere, createdTables, retryFreshRead, entitySetFor, orderSpec };
}

module.exports = { createAttemptState };
