'use strict';
// An in-memory `leases` port (engine/ports/leases.js): the same refusals as the Node one (scripts/host/app-operation-lease.js), held in
// this object instead of in files, so it holds within one port only — what a test host needs, and all it can promise. Workspaces are
// '/'-joined strings: no path module, so it loads in a bare engine.

const { BuildHalt } = require('../../../../../../plugins/model-apps/engine/transport/halt.js');
const { LEASE_CODES } = require('../../../../../../plugins/model-apps/engine/ports/leases.js');

// A key per app per workspace; app names compare without case, as the Node port's lease files do.
const keyOf = (workspaceDir, appUniqueName) => `${String(workspaceDir)}\u0000${String(appUniqueName).toLowerCase()}`;

function createMemoryLeases({ cwd = '/work' } = {}) {
  const builds = new Map(); // key -> capability, while held
  const pages = new Set(); // key, while held
  const held = new WeakMap(); // capability -> key; a capability let go keeps its key but is no longer in `builds`

  function workspaceOf(opts) {
    if (opts.workspaceDir) return opts.workspaceDir;
    const appDir = opts.appDir || cwd;
    return `${appDir.replace(/\/+$/, '')}/.maker-workspace`;
  }

  function isBuildActive(capability, workspaceDir, appUniqueName) {
    if (capability === null || typeof capability !== 'object' || !held.has(capability)) return false;
    const key = keyOf(workspaceDir, appUniqueName);
    return held.get(capability) === key && builds.get(key) === capability;
  }

  async function withBuild({ workspaceDir, appUniqueName, buildLease }, operation) {
    if (buildLease !== undefined && buildLease !== null) {
      if (!isBuildActive(buildLease, workspaceDir, appUniqueName)) {
        throw new BuildHalt('the supplied build lease is not active for this app and workspace — refusing to apply without its own lease', { phase: 'preflight', code: LEASE_CODES.BUILD_LEASE_INVALID });
      }
      return operation(buildLease);
    }
    const key = keyOf(workspaceDir, appUniqueName);
    if (builds.has(key)) {
      throw new BuildHalt(`another build may be applying '${appUniqueName}' in this workspace — refusing a second concurrent apply`, { phase: 'preflight', code: LEASE_CODES.BUILD_LOCKED });
    }
    const capability = Object.freeze({});
    held.set(capability, key);
    builds.set(key, capability);
    try {
      return await operation(capability);
    } finally {
      builds.delete(key);
    }
  }

  function acquirePages(workspaceDir, appUniqueName) {
    const key = keyOf(workspaceDir, appUniqueName);
    if (pages.has(key)) {
      throw new BuildHalt(`another build is deploying pages for '${appUniqueName}' — refusing a second concurrent pages deploy`, { phase: 'pages', code: LEASE_CODES.PAGES_LOCKED });
    }
    pages.add(key);
    let released = false;
    return Object.freeze({ release() { if (!released) { released = true; pages.delete(key); } } });
  }

  return Object.freeze({ workspaceOf, withBuild, acquirePages, isBuildActive });
}

module.exports = { createMemoryLeases };
