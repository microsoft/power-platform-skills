'use strict';
// The Dataverse environment origin: a pure check of text, so it needs nothing of the host. Moved unchanged out of
// scripts/host/dataverse-origin.js, which re-exports it beside the Web API URL check (that one reads the path with Node's URL
// parser). pcf ships a byte copy of both files (scripts/validate-plugin-copies.js).

// Dataverse environment hosts, one family per cloud (the same families power-pages accepts in
// scripts/lib/validation-helpers.js, plus the non-numbered `crm<ring>` labels such as crmtest):
//   Commercial/GCC: <org>[.api].crm<region>.dynamics.com   e.g. contoso.crm.dynamics.com, contoso.crm4.dynamics.com
//   GCC High:       <org>[.api].crm.microsoftdynamics.us
//   DoD:            <org>[.api].crm.appsplatform.us
//   China:          <org>[.api].crm.dynamics.cn
// See: https://learn.microsoft.com/power-apps/developer/data-platform/discovery-service#global-discovery-service
const DATAVERSE_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:api\.)?(?:crm[a-z0-9]*\.dynamics\.com|crm\.microsoftdynamics\.us|crm\.appsplatform\.us|crm\.dynamics\.cn)$/;

/**
 * The canonical origin of a Dataverse environment URL, or null when the value is anything else.
 *
 * Every Dataverse call starts here: the result is the `--resource` a token is requested for, the base
 * every request URL is built on, and the only origin a token is ever sent to. So the RAW text is
 * checked, not a parsed-and-reserialised URL: it must be literally `https://` + a host of letters,
 * digits, dots and hyphens, optionally followed by slashes. Parsing first would not do: the URL
 * parser accepts characters in a path, and in some hosts, that must never reach a command line.
 * @returns {string|null} e.g. "https://contoso.crm.dynamics.com"
 */
function dataverseOrigin(value) {
  if (typeof value !== 'string') return null;
  const m = /^https:\/\/([A-Za-z0-9.-]+)\/*$/i.exec(value.trim());
  if (!m) return null;
  const host = m[1].toLowerCase();
  return DATAVERSE_HOST.test(host) ? `https://${host}` : null;
}

function requireDataverseOrigin(value) {
  const origin = dataverseOrigin(value);
  if (!origin) {
    throw new Error(
      `'${value}' is not a Dataverse environment URL. Pass the environment's https origin only, `
        + 'for example https://contoso.crm.dynamics.com (no path, query, port or credentials).'
    );
  }
  return origin;
}

module.exports = { dataverseOrigin, requireDataverseOrigin };
