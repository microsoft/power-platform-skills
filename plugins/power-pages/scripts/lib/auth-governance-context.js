'use strict';

const { UUID_REGEX, CLOUD_TO_API } = require('./validation-helpers');
const { tenantIdFromToken } = require('./cli-tenant-alignment');

function contextProblem(context, envId, tenantId) {
  const conflict = (message) => ({ code: 'ContextError', message });
  // Destination conflicts take precedence over credentials that can be corrected
  // while preparing locally; neither case may send governance requests.
  if (context?.environmentId != null && (typeof context.environmentId !== 'string' ||
      context.environmentId.toLowerCase() !== envId.toLowerCase())) {
    return conflict('The signed-in environment does not match the requested environment. Select the target environment, then retry.');
  }
  if (context?.apiHost && (!Object.values(CLOUD_TO_API).includes(context.apiHost) ||
      typeof context.baseUrl !== 'string' ||
      context.baseUrl.toLowerCase() !== `${context.apiHost}/powerpages/environments/${envId}`.toLowerCase())) {
    return conflict('The API context does not match the target environment and cloud. Resolve the CLI context again.');
  }
  if (context?.tenantId != null && (typeof context.tenantId !== 'string' ||
      !UUID_REGEX.test(context.tenantId))) {
    return conflict('The authenticated tenant could not be determined. Sign in to the confirmed portal tenant and retry. No governance requests were sent.');
  }
  if (!context || context.error || typeof context.token !== 'string' || !context.token.trim()) {
    return { code: 'AuthenticationUnavailable', message: 'CLI authentication could not be resolved. Sign in with PAC and Azure CLI, then retry.' };
  }
  if (typeof context.tenantId !== 'string' || !UUID_REGEX.test(context.tenantId)) {
    return conflict('The authenticated tenant could not be determined. Sign in to the confirmed portal tenant and retry. No governance requests were sent.');
  }
  // This is a local routing guard, not signature validation. The API authenticates
  // the bearer; compare its tid separately to detect an intervening account switch.
  const tokenTenantId = tenantIdFromToken(context.token);
  if (!tokenTenantId) {
    return conflict('The bearer token tenant could not be determined. Sign in to the confirmed portal tenant and retry. No governance requests were sent.');
  }
  if (typeof context.environmentId !== 'string') {
    return conflict('The signed-in environment does not match the requested environment. Select the target environment, then retry.');
  }
  if (!context.apiHost) {
    return conflict('The API context does not match the target environment and cloud. Resolve the CLI context again.');
  }
  if (context.tenantId.toLowerCase() !== tenantId.toLowerCase()) {
    return { code: 'AuthenticationTenantMismatch', message: 'Authentication tenant mismatch. The signed-in Azure CLI tenant does not match the portal owning tenant. Sign in to the expected tenant and retry. No governance requests were sent.' };
  }
  if (tokenTenantId !== tenantId.toLowerCase()) {
    return { code: 'AuthenticationTenantMismatch', message: 'Authentication tenant mismatch. The bearer token does not belong to the portal owning tenant. Sign in to the expected tenant and retry. No governance requests were sent.' };
  }
  return null;
}

module.exports = { contextProblem };
