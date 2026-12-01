'use strict';
// A test's stand-in for one SDK member (a failing `pushPrepared`, a hook before `pushArtifact`) must reach the SDK views the
// build derives from that SDK: a run sends through `view(sdk)` (lib/run-scope-gates.js scopedView, `sdk.withTransport`),
// a new SDK object that does not see an own property put on the one it was made from. `install(target)` is applied to the
// SDK and to every SDK later derived from it with `withTransport` (a view's own views too); state the stand-in keeps (a
// "failed once" flag) lives in the caller's closure, so it is shared by all of them, as it was by the one shared SDK.
function carryToViews(sdk, install) {
  install(sdk);
  const derive = sdk.withTransport;
  if (typeof derive === 'function') sdk.withTransport = (...args) => carryToViews(derive.apply(sdk, args), install);
  return sdk;
}

// `configure(sdk)` stands in for members of the SDK by assigning them (a stub that throws before transport, a fixed answer);
// each member it replaced is put on every SDK later derived from it too, so the run's view answers as the SDK does.
async function configureWithViews(sdk, configure) {
  const values = () => new Map(Object.getOwnPropertyNames(sdk).map((k) => [k, Object.getOwnPropertyDescriptor(sdk, k).value]));
  const before = values();
  await configure(sdk);
  const replaced = [...values()].filter(([k, v]) => before.get(k) !== v);
  carryToViews(sdk, (target) => { if (target !== sdk) for (const [k, v] of replaced) target[k] = v; });
}

module.exports = { carryToViews, configureWithViews };
