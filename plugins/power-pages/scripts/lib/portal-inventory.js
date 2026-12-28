'use strict';

const { request } = require('./power-platform-api');
const { UUID_REGEX } = require('./validation-helpers');

const FIELDS = ['Id', 'Name', 'WebsiteUrl', 'WebsiteRecordId', 'Type', 'Status', 'CreatedOn'].join(',');
const MAX_PAGES = 500;

function nextSkipFrom(nextLink) {
  if (typeof nextLink !== 'string' || /[\s\u0000-\u001f\u007f\\#]/.test(nextLink)) return null;
  try {
    // Both "?skip=10" and absolute continuation URLs occur. Parse the query,
    // not text resembling a query inside a fragment or another parameter.
    const url = new URL(nextLink, 'https://pagination.invalid/websites');
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    const values = [...url.searchParams].filter(([key]) => key.toLowerCase() === 'skip');
    if (values.length !== 1 || !/^\d+$/.test(values[0][1])) return null;
    const value = Number(values[0][1]);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function canonicalWebsiteUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) ||
      /[\s\u0000-\u001f\u007f\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function normalize(site) {
  return {
    portalId: site.id ?? site.Id ?? null,
    name: site.name || site.Name || null,
    websiteUrl: site.websiteUrl ?? site.WebsiteUrl ?? null,
    websiteRecordId: site.websiteRecordId ?? site.WebsiteRecordId ?? null,
    type: site.type || site.Type || null,
    status: site.status || site.Status || null,
    createdOn: site.createdOn || site.CreatedOn || site.created || site.Created || null,
  };
}

function hasValidIdentity(site) {
  const isGuid = (value) => typeof value === 'string' && UUID_REGEX.test(value)
    && value !== '00000000-0000-0000-0000-000000000000';
  if (!isGuid(site.id ?? site.Id)) return false;
  // Validate both aliases before choosing one: valid but different GUIDs are
  // conflicting evidence too, not just malformed values such as Id: false.
  for (const [camel, pascal, canonical] of [
    ['id', 'Id', (value) => value.toLowerCase()],
    ['websiteRecordId', 'WebsiteRecordId', (value) => value.toLowerCase()],
    ['websiteUrl', 'WebsiteUrl', canonicalWebsiteUrl],
  ]) {
    const values = [site[camel], site[pascal]].filter((value) => value != null);
    const valid = camel === 'websiteUrl' ? canonicalWebsiteUrl : isGuid;
    if (values.some((value) => !valid(value))) return false;
    if (values.length === 2 && canonical(values[0]) !== canonical(values[1])) return false;
  }
  return true;
}

// An error means the inventory is incomplete. Earlier pages are diagnostic
// evidence only; callers must never resolve a target from a partial result.
async function fetchPortalsPaged(context, dependencies = {}, { strictIdentity = true } = {}) {
  const read = dependencies.request || request;
  const portals = [];
  const identities = new Map();
  let skip;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query = { select: FIELDS };
    if (skip !== undefined) query.skip = String(skip);
    const res = await read({ context, method: 'GET', path: '/websites', query });
    if (!res.ok) {
      return {
        portals, statusCode: res.statusCode,
        transient: res.error?.code !== 'ContextError' &&
          (res.statusCode === 0 || res.statusCode === 429 ||
            (res.statusCode >= 500 && res.statusCode <= 599 && res.statusCode !== 501)),
        error: `List portals failed (${res.statusCode}): ${res.error?.message || ''}`,
      };
    }
    // GET /websites: { value: [{ id: "<guid>", ... }], "@odata.nextLink": "..." }.
    const body = res.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.value)) {
      return { portals, error: 'List portals failed: malformed response; expected a value array. Inventory is incomplete.' };
    }
    const sites = body.value.map((site) =>
      site && typeof site === 'object' && !Array.isArray(site) &&
        (!strictIdentity || hasValidIdentity(site)) ? normalize(site) : null);
    if (sites.some((site) => !site)) {
      return { portals, error: 'List portals failed: malformed portal record or conflicting identity aliases. Inventory is incomplete.' };
    }
    // Normal activation checks historically tolerate empty or contradictory
    // metadata on unrelated records. Governance must reject that evidence.
    if (strictIdentity) {
      // Page boundaries may repeat a host. Stage matching identities so a
      // later conflict cannot expose a partially validated page.
      const uniqueSites = [];
      for (const site of sites) {
        const id = site.portalId.toLowerCase();
        const identity = JSON.stringify([site.websiteRecordId?.toLowerCase() ?? null, canonicalWebsiteUrl(site.websiteUrl)]);
        if (identities.has(id)) {
          if (identities.get(id) !== identity) {
            return { portals, error: 'List portals failed: conflicting records for the same runtime host. Inventory is incomplete.' };
          }
          continue;
        }
        identities.set(id, identity);
        uniqueSites.push(site);
      }
      portals.push(...uniqueSites);
    } else {
      portals.push(...sites);
    }
    const links = [body['@odata.nextLink'], body.nextLink].filter((value) => value != null);
    if (!links.length) return { portals };
    const advances = links.map(nextSkipFrom);
    if (advances.some((value) => value == null || value <= (skip ?? 0) || value !== advances[0])) {
      return { portals, error: 'List portals failed: invalid or non-advancing pagination link or conflicting cursors. Inventory is incomplete.' };
    }
    skip = advances[0];
  }
  return { portals, error: `List portals failed: reached the ${MAX_PAGES}-page limit with more pages remaining. Inventory is incomplete.` };
}

module.exports = { nextSkipFrom, normalize, canonicalWebsiteUrl, fetchPortalsPaged };
