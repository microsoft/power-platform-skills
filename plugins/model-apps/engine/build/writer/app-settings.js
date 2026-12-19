'use strict';
// The app settings the app shell phase sets after the pages: the new look and the header and navigation refresh.
// Moved from host/sdk-build.js unchanged.

// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');

// The per-app setting name that turns on the modern ("new look") shell. Verified live against a real
// organization: `settingdefinition` uniquename `NewLookAlwaysOn`, datatype 2 (boolean), default
// "false". See the app-shell phase for why this one rather than the other new-look definitions.
const NEW_LOOK_SETTING = 'NewLookAlwaysOn';
// The Wave 2 header/navigation refresh (public preview) - a DIFFERENT `settingdefinition` from
// NEW_LOOK_SETTING above. Named here only for the warning message; the value encoding (a Number
// tri-state where ON is '2', not '1') lives in the SDK's setHeaderAndNavigationRefresh, which is
// why the plugin does not write this row by hand.
const HEADER_NAV_SETTING = 'HeaderAndNavigationRefresh';

// app-shell, after pages: the app's new look.
async function appNewLookPhase(callInputs, attemptState) {
  const { spec, opts, provision } = callInputs;
  const { result } = attemptState;

  // 7b-ii. Modern ("new look") shell - opt-in via `app.newLook`.
  //
  // This is a per-app SETTING, not an appmodule column: `navigationtype` (the only nav-ish column the
  // SDK writes) is Single/Multi *session* and unrelated. Of the several new-look definitions Dataverse
  // ships, `NewLookAlwaysOn` is the one worth writing - its own description says it "enables the new
  // look and hides the user switch", and that when it is on the user-facing "New look for model driven
  // apps" preference "will have no effect". The alternatives (`NewLookOptOut`,
  // `NewLookModernExperienceOct2023`) both DEFAULT to true and are per-user toggles, so writing them
  // would give a result the app author cannot actually depend on.
  //
  // Runs in the app-shell phase, right after the app exists, and is scoped to the app + solution so it
  // travels on export/import. Best-effort by design: a tenant where the definition is absent (it is a
  // platform feature that rolls out) must not fail an otherwise-good build, so a failure is reported
  // and the build continues - the app is fully functional, just on the classic shell.
  {
    // Deliberately NOT inside runner.run: that helper turns any throw into a BuildHalt, and failing
    // an otherwise-good app build because a rolling-out preview setting is unavailable in this tenant
    // is the wrong trade. But a silent \u2713 would be worse - reporting success for something that did not
    // happen is the exact failure mode this build has had to fix elsewhere. So: warn, record the real
    // outcome, and let the caller see `newLook: false` rather than infer it.
    try {
      await provision.saveSettingValue(NEW_LOOK_SETTING, 'true', {
        appUniqueName: appUniqueName(spec),
        solutionUniqueName: spec.solution && spec.solution.uniqueName,
      });
      result.created.newLook = true;
    } catch (err) {
      result.created.newLook = false;
      const detail = (err && err.message) || String(err);
      if (typeof opts.warn === 'function') {
        opts.warn(`could not enable the new look (${NEW_LOOK_SETTING}): ${detail} \u2014 the app is fully built and functional, but stays on the classic shell. This setting is a platform feature that rolls out by tenant.`);
      }
    }
  }
}

// app-shell, after pages: the header navigation refresh.
async function appHeaderNavigationRefreshPhase(callInputs, attemptState) {
  const { spec, opts, provision } = callInputs;
  const { result } = attemptState;

  // 7b-iii. Wave 2 header + navigation refresh - stated via `app.headerNavigationRefresh`.
  // Deliberately not called "opt-in": the platform default is ON (see below), so this field exists
  // as much to turn the feature OFF as on. Absent means "no opinion" and touches nothing.
  //
  // DISTINCT from `newLook` above, and both can be set independently. `NewLookAlwaysOn` is the
  // new-look shell toggle; `HeaderAndNavigationRefresh` is the Wave 2 header/navigation redesign
  // (public preview). They are separate `settingdefinition` rows and enabling one does not enable
  // the other.
  //
  // Written through the SDK's dedicated `setHeaderAndNavigationRefresh` rather than a raw setting
  // write, because the encoding is a trap: this is a `datatype = 0` (Number) TRI-STATE where ON is
  // '2', not '1'. The SDK's own note records that of the nine Number settings with rows in a live
  // org, eight use '1' for on and only this one uses '2' - and that writing '1' is ACCEPTED by the
  // API and then silently fails to enable the feature. Hand-rolling this is how you ship a green
  // build with the feature off.
  //
  // Same best-effort contract as the new look: this is a rolling-out preview, so a tenant without
  // the definition gets a warning and the real outcome, never a silent success and never a failed
  // build. The SDK throws a plain Error (not an SdkError subclass) when the definition is absent, so
  // this catches broadly on purpose.
  //
  // BOTH values are honoured, and that is not symmetry for its own sake. Verified against the real
  // vendored bundle (offline, by capturing the writes a push issues): the SDK
  // defaults the app artifact's `headerAndNavigationRefresh` to TRUE, and pushing a new app writes
  // the setting to '2' (ON) unprompted. So the platform default is ON, not off - and treating
  // `false` as "do nothing" would silently leave it ON for an author who explicitly asked for it to
  // be off. `false` therefore has to be an active write of the OFF value, not a skip.
  {
    const wanted = spec.app.headerNavigationRefresh;
    try {
      const outcome = await provision.setHeaderAndNavigationRefresh(result.created.app, wanted);
      // AppSettingWriteOutcome is 'created' | 'updated' | 'unchanged' - all three mean the row now
      // holds the requested value, so all three are success. Recorded verbatim so a caller can tell
      // a fresh write from a no-op re-run.
      result.created.headerNavigationRefresh = wanted;
      result.created.headerNavigationRefreshOutcome = outcome;
    } catch (err) {
      // Report what actually happened, NOT what was asked for. On failure the row keeps whatever it
      // had - which for a newly created app is the SDK's ON default, so reporting `false` here would
      // be as wrong as reporting success.
      result.created.headerNavigationRefresh = 'unknown';
      const detail = (err && err.message) || String(err);
      if (typeof opts.warn === 'function') {
        opts.warn(`could not ${wanted ? 'enable' : 'disable'} the header and navigation refresh (${HEADER_NAV_SETTING}): ${detail} \u2014 the app is fully built and functional, but the header and navigation setting is whatever the platform defaulted it to. This setting is a public-preview feature that rolls out by tenant.`);
      }
    }
  }
}

module.exports = { appHeaderNavigationRefreshPhase, appNewLookPhase };
