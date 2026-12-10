#!/usr/bin/env node

// Checks whether a Power Pages site is already activated (provisioned) in the environment.
// Used by deploy-site and activate-site skills to avoid unnecessary activation prompts
// or redundant activation attempts.
//
// Usage:
//   node check-activation-status.js --projectRoot "<path>"
//
// Output (JSON to stdout):
//   { "activated": true,  "siteName": "...", "websiteRecordId": "...", "websiteUrl": "..." }
//   { "activated": false, "siteName": "...", "websiteRecordId": "..." }
//   { "error": "..." }   — when prerequisites are missing (PAC CLI, Azure CLI, config, etc.)

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { findPath, getPacAuthInfo, getEnvironmentUrl, getAuthToken, UUID_REGEX, CLOUD_TO_API } = require('./lib/validation-helpers');
const { readWebsiteYml } = require('./lib/detect-project-context');
const { resolveContext, parseCliArgs } = require('./lib/power-platform-api');
const { fetchPortalsPaged, canonicalWebsiteUrl } = require('./lib/portal-inventory');
const { contextProblem } = require('./lib/auth-governance-context');
const { almPath } = require('./lib/alm-paths');
const { runNative } = require('./lib/telemetry/lib/native-exec');

function output(obj) {
  process.stdout.write(JSON.stringify(obj));
  process.exit(0);
}

// Resolve site identity (siteName + websiteRecordId) from the project root.
//
// Resolution order:
//   1. powerpages.config.json (SPA sites) — siteName + (optional) websiteRecordId.
//   2. .powerpages-site/website.yml (non-SPA sites — Standard or Enhanced data
//      model — which have no powerpages.config.json) —
//      `name` -> siteName,
//      `id` -> websiteRecordId.
//   3. `pac pages list` — ONLY when the GUID is still unknown (e.g. a SPA site whose
//      config omitted websiteRecordId). Non-SPA sites already have it from
//      website.yml, so they skip this exec entirely (`usedPacList` reports whether it ran).
//
// Returns `{ siteName, websiteRecordId, source, usedPacList }` on success, or
// `{ error }` when no site identity can be resolved. Dependencies are injectable so
// the resolution (incl. the skip-exec optimization) is unit-testable without PAC CLI.
function resolveSiteIdentity(projectRoot, deps = {}, { strictIdentity = false } = {}) {
  const _findPath = deps.findPath || findPath;
  const _readWebsiteYml = deps.readWebsiteYml || readWebsiteYml;
  const _execSync = deps.execSync || execSync;
  const _readFileSync = deps.readFileSync || fs.readFileSync;

  let siteName = null;
  let websiteRecordId = null;
  let source = null;

  const configPath = _findPath(projectRoot, 'powerpages.config.json');
  if (configPath) {
    try {
      const config = JSON.parse(_readFileSync(configPath, 'utf8'));
      siteName = config.siteName;
      websiteRecordId = config.websiteRecordId || null;
      source = 'config';
    } catch {
      return { error: 'Failed to parse powerpages.config.json' };
    }
  } else {
    const websiteYmlPath = _findPath(projectRoot, path.join('.powerpages-site', 'website.yml'));
    const site = websiteYmlPath ? _readWebsiteYml(websiteYmlPath) : null;
    if (site) {
      siteName = site.name;
      websiteRecordId = site.id || null;
      source = 'website.yml';
    }
  }

  if (!siteName) {
    return { error: 'Site name not found — looked in powerpages.config.json and .powerpages-site/website.yml' };
  }

  // Governance needs corroborated local identity. Normal activation callers
  // retain config precedence, even when downloaded metadata describes another site.
  if (source === 'config' && strictIdentity) {
    const metadataPath = _findPath(projectRoot, path.join('.powerpages-site', 'website.yml'));
    const metadata = metadataPath ? _readWebsiteYml(metadataPath) : null;
    if (metadata?.id) {
      if (websiteRecordId && (typeof websiteRecordId !== 'string' ||
          websiteRecordId.toLowerCase() !== metadata.id.toLowerCase())) {
        return { error: 'The config and website.yml identify different website records' };
      }
      websiteRecordId = metadata.id;
    }
  }

  // Only hit `pac pages list` when the GUID isn't already known. Non-SPA sites (and SPA
  // sites whose config included websiteRecordId) skip this entirely.
  let usedPacList = false;
  if (!websiteRecordId) {
    usedPacList = true;
    try {
      const pacOutput = _execSync('pac pages list', { encoding: 'utf8', timeout: 15000 });
      // pac pages list outputs a table with columns. Find the row matching siteName.
      // Column headers vary but Website Record ID is always a GUID column.
      const lines = pacOutput.split(/\r?\n/).filter((l) => l.trim());
      for (const line of lines) {
        // Skip header/separator lines
        if (line.includes('----') || line.toLowerCase().includes('website name')) continue;
        // Check if this line contains our site name (case-insensitive)
        if (line.toLowerCase().includes(siteName.toLowerCase())) {
          // Extract GUID from the line
          const guidMatch = line.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
          if (guidMatch) {
            websiteRecordId = guidMatch[0];
          }
          break;
        }
      }
    } catch {
      // pac pages list failed — continue without websiteRecordId
    }
  }

  return { siteName, websiteRecordId, source, usedPacList };
}

async function getWebsites(ppApiBaseUrl, token, environmentId, dependencies = {}) {
  try {
    const result = await fetchPortalsPaged({
      baseUrl: `${ppApiBaseUrl}/powerpages/environments/${environmentId}`, token,
    }, dependencies, { strictIdentity: false });
    if (result.error) return null;
    // Keep the existing camelCase API contract for activation/deployment callers.
    return result.portals.map(({ portalId, ...site }) => ({ id: portalId, ...site }));
  } catch {
    // Legacy callers turn null into an explicit, sanitized API failure result.
    return null;
  }
}

function readActivationReceipt(projectRoot) {
  const receiptPath = almPath(projectRoot, 'lastActivate');
  return fs.existsSync(receiptPath) ? JSON.parse(fs.readFileSync(receiptPath, 'utf8')) : null;
}

function verifyDestination(websiteRecordId) {
  const text = runNative('pac', ['pages', 'list'], {
    encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  // PAC prints rows such as "1  <website-record-guid>  Contoso". Match the
  // record GUID, not a site-name substring, and never echo the CLI transcript.
  return text.split(/\r?\n/).some((line) => {
    const id = line.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
    return id?.toLowerCase() === websiteRecordId.toLowerCase();
  });
}

async function resolveGovernanceTarget(options, dependencies = {}) {
  const { projectRoot, envId, tenantId } = options;
  const result = (outcome, reason, message) => ({
    outcome, reason, message, envId, tenantId,
    allowed: false, status: 'unverified', canContinue: outcome === 'unavailable',
    ...(outcome === 'unavailable' ? { continuation: 'local-only' } : {}),
  });
  const conflict = (message) => result('conflict', 'TargetConflict', message);
  const unavailable = (message, reason = 'HostLookupUnavailable') => result('unavailable', reason, message);
  const validId = (value) => typeof value === 'string' && UUID_REGEX.test(value) &&
    value !== '00000000-0000-0000-0000-000000000000';
  if (!projectRoot || !validId(envId) || !validId(tenantId)) {
    return conflict('Supply the project root and independently confirmed non-zero environment and owning-tenant GUIDs.');
  }
  if ((options.environmentUrl != null && !canonicalWebsiteUrl(options.environmentUrl)) ||
      (options.websiteUrl != null && !canonicalWebsiteUrl(options.websiteUrl))) {
    return conflict('The confirmed environment or website URL is malformed.');
  }
  let context;
  try {
    context = options.context || await (dependencies.resolveContext || resolveContext)();
  } catch {
    return unavailable('CLI authentication could not be resolved. Sign in with PAC and Azure CLI, then retry.');
  }
  const problem = contextProblem(context, envId, tenantId);
  if (problem && !['AuthenticationUnavailable', 'AuthenticationTenantMismatch'].includes(problem.code)) {
    return conflict(problem.message);
  }
  if (options.environmentUrl != null) {
    let pac;
    let activeUrl;
    try {
      pac = (dependencies.getPacAuthInfo || getPacAuthInfo)();
      // PAC commands use ambient context. Keep an observed ID/cloud mismatch
      // authoritative even if the subsequent URL lookup would be unavailable.
      if (pac && (typeof pac.environmentId !== 'string' ||
          pac.environmentId.toLowerCase() !== envId.toLowerCase() ||
          !CLOUD_TO_API[pac.cloud] ||
          (context?.apiHost && CLOUD_TO_API[pac.cloud] !== context.apiHost))) {
        return conflict('The active PAC environment or cloud does not match the confirmed destination.');
      }
      activeUrl = (dependencies.getEnvironmentUrl || getEnvironmentUrl)();
    } catch {
      return unavailable('The active PAC destination could not be verified. Check PAC sign-in and retry.');
    }
    if (!pac || !canonicalWebsiteUrl(activeUrl)) {
      return unavailable('The active PAC destination could not be verified. Check PAC sign-in and retry.');
    }
    if (canonicalWebsiteUrl(activeUrl) !== canonicalWebsiteUrl(options.environmentUrl)) {
      return conflict('The confirmed environment URL does not match the active PAC environment.');
    }
  }
  // Verify ambient PAC destination first so an Azure tenant mismatch cannot
  // hide a real target conflict. Both auth outcomes permit local preparation only.
  if (problem) return unavailable(problem.message, problem.code);
  const identity = (dependencies.resolveSiteIdentity || resolveSiteIdentity)(
    projectRoot, {}, { strictIdentity: true });
  if (identity.error) return conflict('The local website identity could not be read. Correct the project metadata and retry.');
  // The legacy activation fallback picks a name substring from `pac pages list`;
  // even a GUID from that row is not independently confirmed project identity.
  if (identity.usedPacList || !validId(identity.websiteRecordId)) {
    return unavailable('Confirm the project website record ID in local metadata before retrying; a PAC site-name match is not sufficient.', 'HostIdentityUnresolved');
  }
  const websiteRecordId = identity.websiteRecordId;
  let receipt;
  try {
    receipt = (dependencies.readReceipt || readActivationReceipt)(projectRoot);
  } catch {
    return conflict('The activation receipt is malformed. Reconcile it with the confirmed target before retrying.');
  }
  if (receipt != null && (typeof receipt !== 'object' || Array.isArray(receipt))) {
    return conflict('The activation receipt is malformed. Reconcile it with the confirmed target before retrying.');
  }
  const successfulReceipt = receipt && ['Activated', 'AlreadyActivated'].includes(receipt.status);
  if (successfulReceipt && (!validId(receipt.environmentId) || !validId(receipt.websiteRecordId) ||
      (receipt.siteUrl != null && !canonicalWebsiteUrl(receipt.siteUrl)))) {
    return conflict('The activation receipt is malformed. Reconcile it with the confirmed target before retrying.');
  }
  // last-activate.json is project-wide, not per environment. A successful receipt
  // from a previous destination supplies no host, URL, or activation evidence here.
  const activated = successfulReceipt && receipt.environmentId.toLowerCase() === envId.toLowerCase();
  if (activated && (receipt.websiteRecordId.toLowerCase() !== websiteRecordId.toLowerCase() ||
      (options.environmentUrl && canonicalWebsiteUrl(receipt.environmentUrl) !== canonicalWebsiteUrl(options.environmentUrl)))) {
    return conflict('The activation receipt does not match the confirmed website and environment.');
  }
  const expectedUrl = options.websiteUrl ?? (activated ? receipt.siteUrl : null);
  if (expectedUrl && !canonicalWebsiteUrl(expectedUrl)) return conflict('The expected website URL is malformed.');
  if (activated && options.websiteUrl && canonicalWebsiteUrl(receipt.siteUrl) !== canonicalWebsiteUrl(options.websiteUrl)) {
    return conflict('The activation receipt and expected website URL disagree.');
  }
  const resolved = (scope, portalId = null, websiteUrl = null) => ({
    outcome: scope, scope, envId, tenantId, websiteRecordId, portalId,
    siteName: identity.siteName, websiteUrl,
  });
  const destinationPresent = () => (dependencies.verifyDestination || verifyDestination)(websiteRecordId);
  if (activated && receipt.websiteHostId != null) {
    if (!validId(receipt.websiteHostId) || receipt.websiteHostId.toLowerCase() === websiteRecordId.toLowerCase()) {
      return conflict('The activation receipt has an invalid runtime host ID.');
    }
    try {
      if (!destinationPresent()) return conflict('The website record is absent from the confirmed destination.');
    } catch {
      return unavailable('The destination website record could not be verified. Check PAC sign-in and retry.');
    }
    return resolved('portal', receipt.websiteHostId, receipt.siteUrl);
  }
  let inventory;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      inventory = await (dependencies.fetchPortalsPaged || fetchPortalsPaged)(context);
    } catch (error) {
      inventory = { error: true, transient: ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED',
        'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT'].includes(error?.code) };
    }
    if (!inventory.error || !inventory.transient || attempt === 3) break;
    await (dependencies.sleep || sleep)(500 * attempt);
  }
  if (inventory.error) {
    return unavailable('Complete website inventory could not be read. Check sign-in, permissions, or service availability and retry.');
  }
  const matches = inventory.portals.filter((site) => site.websiteRecordId?.toLowerCase() === websiteRecordId.toLowerCase());
  if (matches.length > 1) return conflict('Multiple runtime hosts match the website record. Resolve the target before retrying.');
  if (expectedUrl && inventory.portals.some((site) =>
    canonicalWebsiteUrl(site.websiteUrl) === canonicalWebsiteUrl(expectedUrl) &&
    site.websiteRecordId?.toLowerCase() !== websiteRecordId.toLowerCase())) {
    return conflict('The expected website URL belongs to a different or unresolved website record.');
  }
  if (matches.length === 1) {
    const match = matches[0];
    if (match.portalId.toLowerCase() === websiteRecordId.toLowerCase() ||
        (expectedUrl && canonicalWebsiteUrl(match.websiteUrl) !== canonicalWebsiteUrl(expectedUrl))) {
      return conflict('The runtime host identity conflicts with the expected website record or URL.');
    }
    return resolved('portal', match.portalId, match.websiteUrl);
  }
  if (activated) return conflict('A successful activation receipt exists but no matching runtime host was found.');
  if (inventory.portals.some((site) => !site.websiteRecordId)) {
    return unavailable('Inventory records lack website IDs, so absence of this host cannot be established.', 'HostIdentityUnresolved');
  }
  try {
    if (!destinationPresent()) return conflict('The website record is absent from the confirmed destination.');
  } catch {
    return unavailable('The destination website record could not be verified. Check PAC sign-in and retry.');
  }
  return resolved('environment');
}

async function main() {
  // --- Parse --projectRoot argument ---
  const args = process.argv.slice(2);
  const rootIdx = args.indexOf('--projectRoot');
  const projectRoot = rootIdx !== -1 ? args[rootIdx + 1] : process.cwd();

  if (args.includes('--governance')) {
    const parsed = parseCliArgs(process.argv);
    const result = await resolveGovernanceTarget({ ...parsed, projectRoot });
    process.stdout.write(JSON.stringify(result) + '\n');
    process.exitCode = result.outcome === 'unavailable' ? 2 : result.outcome === 'conflict' ? 1 : 0;
    return;
  }

  // --- Resolve site identity (config -> website.yml -> pac pages list) ---
  const identity = resolveSiteIdentity(projectRoot);
  if (identity.error) {
    output({ error: identity.error });
  }
  const { siteName } = identity;
  let { websiteRecordId } = identity;

  // --- Get PAC auth info ---
  const pacInfo = getPacAuthInfo();
  if (!pacInfo) {
    output({ error: 'PAC CLI not authenticated' });
  }

  const ppApiBaseUrl = CLOUD_TO_API[pacInfo.cloud] || CLOUD_TO_API['Public'];

  // --- Get Azure CLI token ---
  const token = getAuthToken(ppApiBaseUrl);
  if (!token) {
    output({ error: 'Azure CLI token not available' });
  }

  // --- Query websites API ---
  const websites = await getWebsites(ppApiBaseUrl, token, pacInfo.environmentId);
  if (websites === null) {
    output({ error: 'Websites API call failed' });
  }

  // --- Match by websiteRecordId or siteName ---
  const match = websites.find((w) => {
    if (websiteRecordId && w.websiteRecordId && w.websiteRecordId.toLowerCase() === websiteRecordId.toLowerCase()) {
      return true;
    }
    if (siteName && w.name && w.name.toLowerCase() === siteName.toLowerCase()) {
      return true;
    }
    return false;
  });

  if (match) {
    output({
      activated: true,
      siteName: match.name || siteName,
      websiteRecordId: match.websiteRecordId || websiteRecordId,
      websiteUrl: match.websiteUrl || null,
      websiteHostId: match.id,
    });
  } else {
    output({
      activated: false,
      siteName,
      websiteRecordId,
    });
  }
}

if (require.main === module) {
  main();
}

module.exports = { resolveSiteIdentity, getWebsites, resolveGovernanceTarget };
