'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { readTelemetryCluster } = require('./app-identity');
const { readProjectEnvironment } = require('./environment-resolution');
const { readPacAuth: defaultReadPacAuth } = require('./telemetry/lib/pac-auth');
const { deriveRegion } = require('./telemetry/region/region-resolver');

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function guid(value) {
  return typeof value === 'string' && GUID.test(value) ? value.toLowerCase() : undefined;
}

const PAC_AUTH_CACHE_TTL_MS = 5 * 60 * 1000;

// The five-minute cache is shared across projects. Keep the PAC cloud locally
// so a cache hit cannot move organizational IDs across cloud boundaries.
function readPacOrganizationContext(options = {}) {
  if (!options.includePacAuth) return {};
  const cluster = options.cluster ?? readTelemetryCluster(options.projectRoot || '');
  if (!cluster) return {};
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const useCustomReader = typeof options.readPacAuth === 'function';
  const cachePath = !useCustomReader && options.configDir
    ? path.join(options.configDir, 'telemetry', 'mobile-app', 'pac-auth-cache.json')
    : '';

  const cached = cachePath ? readJsonFile(cachePath) : null;
  const cacheHit = typeof cached?.cloud === 'string' &&
    Number.isFinite(cached.expiresAt) && cached.expiresAt > now;
  let auth = cached;
  if (!cacheHit) {
    try {
      const reader = useCustomReader ? options.readPacAuth : defaultReadPacAuth;
      auth = reader();
    } catch {
      auth = null;
    }
  }

  // PAC must explicitly identify its cloud. Public profiles can use either
  // public geo; sovereign and internal stamps must match the exact destination.
  const cloud = typeof auth?.cloud === 'string' ? auth.cloud.trim().toLowerCase() : '';
  if (auth && (!cloud || deriveRegion(cloud, cluster) !== cluster)) return {};

  const result = {};
  const tenantId = guid(auth?.tenantId);
  const orgId = guid(auth?.orgId);
  if (tenantId) result.tenantId = tenantId;
  if (orgId) result.orgId = orgId;

  if (cachePath && !cacheHit) {
    try {
      fs.mkdirSync(path.dirname(cachePath), { recursive: true, mode: 0o700 });
      writeAtomic(cachePath, {
        ...result,
        cloud,
        expiresAt: now + PAC_AUTH_CACHE_TTL_MS,
      });
    } catch {
      // Cache persistence is best-effort and must never affect telemetry.
    }
  }

  return result;
}

// Resolves strictly GUID-validated organizational telemetry context:
//   1. Verified Dataverse span/ancestor record (environmentId, tenantId, orgId)
//   2. Resolved project environment cache (.resolved-environment.json / auth.config.json)
//      (environmentId, tenantId; plus PAC orgId only when its tenant matches)
//   3. Signed-in PAC CLI fallback when includePacAuth is true and no project
//      environment is present (tenantId, orgId)
// Never returns display names, URLs, usernames, emails, or Entra/Dataverse user IDs.
function readTelemetryOrganizationContext(projectRoot, options = {}) {
  const verified = readProjectTelemetryContext(projectRoot, options);
  if (verified.tenantId && verified.environmentId && verified.orgId) {
    return verified;
  }

  let projectContext = {};
  if (projectRoot) {
    try {
      const target = readProjectEnvironment(projectRoot);
      const environmentId = guid(target?.environmentId);
      const tenantId = guid(target?.tenantId);
      if (environmentId && tenantId) {
        projectContext = { environmentId, tenantId };
      } else if (tenantId) {
        projectContext = { tenantId };
      } else if (environmentId) {
        projectContext = { environmentId };
      }
    } catch {
      projectContext = {};
    }
  }

  const base = {
    ...projectContext,
    ...verified,
  };

  // Only fall back to standalone PAC tenant/org when no project environment is
  // present so an active PAC profile from tenant B is never paired with a
  // project environment from tenant A whose cached tenantId is missing/invalid.
  if (
    options.includePacAuth &&
    ((!base.tenantId && !base.environmentId) ||
      (base.tenantId && !base.orgId && typeof options.readPacAuth === 'function'))
  ) {
    const pac = readPacOrganizationContext({ ...options, projectRoot });
    if (base.tenantId) {
      if (!base.orgId && pac.orgId && pac.tenantId === base.tenantId) {
        base.orgId = pac.orgId;
      }
    } else if (!base.environmentId && (pac.tenantId || pac.orgId)) {
      if (pac.tenantId) base.tenantId = pac.tenantId;
      if (pac.orgId) base.orgId = pac.orgId;
    }
  }

  return base;
}

function readProjectTelemetryContext(projectRoot, options = {}) {
  try {
    const target = readProjectEnvironment(projectRoot);
    const tenantId = guid(target?.tenantId);
    if (
      !options.lifecycle ||
      !options.runId ||
      !GUID.test(options.spanId || '') ||
      !options.configDir ||
      !target?.environmentId ||
      !tenantId
    ) {
      return {};
    }

    const lifecycleOptions = { ...options, projectRoot };
    let current = options.lifecycle.readSpan(lifecycleOptions);
    const visited = new Set();
    while (current.record && !visited.has(current.record.spanId)) {
      visited.add(current.record.spanId);
      const organization = readJsonFile(
        path.join(current.directory, `${current.record.spanId}.environment.json`),
      );
      if (
        organization?.spanId === current.record.spanId &&
        organization.environmentId === target.environmentId &&
        guid(organization.tenantId) === tenantId &&
        guid(organization.orgId)
      ) {
        return {
          environmentId: target.environmentId,
          tenantId,
          orgId: organization.orgId,
        };
      }
      if (!current.record.parentSpanId) break;
      current = options.lifecycle.readSpan({
        ...lifecycleOptions,
        spanId: current.record.parentSpanId,
      });
    }
    return {};
  } catch {
    return {};
  }
}

function writeAtomic(filename, value) {
  if (JSON.stringify(readJsonFile(filename)) === JSON.stringify(value)) return;
  const temporary = `${filename}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    fs.renameSync(temporary, filename);
  } finally {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      // Best-effort cleanup cannot alter a successful Dataverse operation.
    }
  }
}

function recordVerifiedDataverseOrganization(options) {
  try {
    const {
      projectRoot,
      environmentUrl,
      lifecycle,
      spanId,
      token,
      whoAmI,
    } = options;
    const target = readProjectEnvironment(projectRoot);
    const tenantId = guid(target?.tenantId);
    // WhoAmI supplies the organization ID while the token proves the selected
    // tenant. User claims and the Dataverse UserId are never persisted.
    if (
      !target?.environmentId ||
      !tenantId ||
      !GUID.test(spanId || '') ||
      typeof target.environmentUrl !== 'string' ||
      target.environmentUrl.replace(/\/+$/, '').toLowerCase() !==
        environmentUrl.replace(/\/+$/, '').toLowerCase()
    ) {
      return false;
    }

    const { directory, record: span } = lifecycle.readSpan(options);
    const claims = JSON.parse(
      Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'),
    );
    if (guid(claims.tid) !== tenantId) return false;

    const orgId = guid(whoAmI?.OrganizationId);
    if (orgId) {
      writeAtomic(path.join(directory, `${span.spanId}.environment.json`), {
        spanId: span.spanId,
        environmentId: target.environmentId,
        tenantId,
        orgId,
      });
    }
    return Boolean(orgId);
  } catch {
    return false;
  }
}

module.exports = {
  GUID,
  readPacOrganizationContext,
  readProjectTelemetryContext,
  readTelemetryOrganizationContext,
  recordVerifiedDataverseOrganization,
};
