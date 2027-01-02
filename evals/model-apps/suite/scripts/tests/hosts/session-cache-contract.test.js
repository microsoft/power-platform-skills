'use strict'; // @test area=hosts layer=unit kind=behaviour
// WORKSPACE-CACHE ORDERING INVARIANT — the guard for the plugin's persistent workspace.
//
// HISTORY, because the rationale changed under us and the old one is misleading. The bundle this
// test was written against ENFORCED the workspace as an ephemeral session cache: `MakerSdk`
// recorded `sessionStartedAt` and refused a cached artifact whose `meta.fetchedAt` predated the
// instance, throwing `ARTIFACT_CACHE_PREDATES_SESSION` (issue #469).
//
// That enforcement is GONE from the SDK the plugin now vendors. Upstream replaced it with a 300s
// TIME-based staleness window: a read whose cached copy is older than the window revalidates
// against the server instead of failing, and the error no longer exists in the bundle at all.
// So #469's hard-failure hazard — a user's SECOND build throwing — is closed by the SDK, not here.
//
// The invariant below is kept anyway, because the replacement has its own sharp edge. Reads inside
// the 300s window are served from the local copy, and a mutation applied after a revalidation
// refreshed that copy can now raise `StaleArtifactError` ("any pointer derived from the old copy
// may now identify a different node"). Both hazards have the same root cause and the same fix:
// never READ or PUSH an artifact kind this run did not itself FETCH or CREATE, and re-derive a
// pointer from a fresh read rather than carrying one across a mutation.
//
// This asserts the invariant the PLUGIN owns, by source scan, rather than re-probing SDK internals
// (brittle, and it would assert the SDK's behaviour rather than the plugin's).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const { writerSource } = require('../helpers/fresh-writer.js');
// The provision SDK's reads, by name (`provision.getArtifact(`) or where the SDK places them (`familiesOf(provision).session.getArtifact(`,
// engine/support/sdk-families.js): the writer reads through the families, and both spell the same call on the same SDK.
const ON_PROVISION = String.raw`(?:provision|familiesOf\(provision\)\.session)\.`;

test('the build engine never reads an artifact kind it does not also fetch or create', () => {
  // A kind that is only ever READ from the workspace is, by construction, reading a cache entry it
  // did not put there — a copy of unknown age from an earlier run.
  // The engine is the build writer: the facade and the parts it was cut into (lib/build-writer/).
  const src = writerSource().text;
  const reads = [...src.matchAll(new RegExp(`${ON_PROVISION}getArtifact\\(\\s*'(\\w+)'`, 'g'))].map((m) => m[1]);
  assert.ok(reads.length > 0, 'the scan found the getArtifact reads it is meant to guard');

  for (const kind of new Set(reads)) {
    const fetched = new RegExp(`${ON_PROVISION}fetchArtifact\\(\\s*'${kind}'`).test(src);
    const created = new RegExp(`provision\\.createArtifact\\(\\s*'${kind}'`).test(src)
      // Forms are built through createFormShell rather than a direct createArtifact, because the
      // adapter's createDefault serializes authored tabs before minting ids and throws.
      || (kind === 'form' && /createFormShell\(/.test(src));
    assert.ok(fetched || created,
      `'${kind}' is read from the workspace but never fetched or created in the same engine — `
      + "on a user's SECOND build that serves a previous run's copy, silently while it is inside "
      + 'the SDK 300s staleness window (see issue #469)');
  }
});

test('the changed-only flow does not read SDK artifacts across runs', () => {
  // --changed-only is the one flow built around state that OUTLIVES a run, so it is the obvious
  // place for a cross-run SDK read to appear. It must keep reading only its OWN snapshot metadata
  // and delegate all artifact work to a fresh buildModelApp (and therefore a fresh SDK session).
  // The flow's rules (engine/build/changed-only/flow.js) and the Node binding at its old path, which composes them.
  const src = [path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'changed-only-flow.js'), path.resolve(PLUGIN_ROOT, 'engine', 'build', 'changed-only', 'flow.js')]
    .map((file) => fs.readFileSync(file, 'utf8')).join('\n');
  for (const banned of ['getArtifact', 'fetchArtifact', 'pushArtifact', 'listArtifacts', 'queryTree', 'findElements']) {
    assert.ok(!new RegExp(`\\.${banned}\\(`).test(src),
      `changed-only-flow.js must not call ${banned} directly — it spans runs, so an SDK artifact `
      + 'read there would read a previous session\'s cache (issue #469). Delegate to buildModelApp instead.');
  }
});

test('the build engine never PUSHES an artifact kind it does not also fetch or create', () => {
  // The residual half of #469, and the one the read-side guard above does not cover.
  //
  // `pushArtifact` reads the artifact from the workspace before serializing it, so a push of
  // something cached by an EARLIER run pushes that earlier copy. Note it does NOT go through the
  // same revalidating seam `getArtifact` uses — in this bundle the push path reads locally without
  // revalidating — so a push is if anything MORE exposed to a stale copy than a read is, not less.
  // Separately it trips ARTIFACT_LANGUAGE_MISMATCH once the plugin passes `languageCode`, because
  // the stored artifact language would disagree with the pushing SDK.
  //
  // Both are currently unreachable only because every push is preceded, in the same run, by a fetch
  // or a create. A future batch optimisation that pushed "known clean" artifacts without re-fetching
  // would make both reachable, and no other test would notice: the whole suite runs in one session,
  // so the failure appears on a user's SECOND build, not in CI.
  //
  // LIMIT OF THIS CHECK, stated so it is not mistaken for more than it is: it matches at the level
  // of artifact KIND across the whole file, not per call site or per code path. A new branch that
  // reads before fetching is NOT caught if any other code in the file fetches that same kind, and
  // a fully dynamic `pushArtifact(type, id)` is invisible to it. It is a cheap tripwire for the
  // obvious regression, not a proof of the invariant.
  const src = writerSource().text;
  const pushes = [...src.matchAll(/provision\.pushArtifact\(\s*'(\w+)'/g)].map((m) => m[1]);
  assert.ok(pushes.length > 0, 'the scan found the pushArtifact calls it is meant to guard');

  for (const kind of new Set(pushes)) {
    const fetched = new RegExp(`${ON_PROVISION}fetchArtifact\\(\\s*'${kind}'`).test(src);
    const created = new RegExp(`provision\\.createArtifact\\(\\s*'${kind}'`).test(src)
      // Forms are built through createFormShell rather than a direct createArtifact, because the
      // adapter's createDefault serializes authored tabs before minting ids and throws.
      || (kind === 'form' && /createFormShell\(/.test(src));
    assert.ok(fetched || created,
      `'${kind}' is PUSHED but never fetched or created in the same engine — a second build would `
      + 'push a previous run\'s cached copy, and a non-default --language-code would additionally '
      + 'hit ARTIFACT_LANGUAGE_MISMATCH (see issue #469)');
  }
});
