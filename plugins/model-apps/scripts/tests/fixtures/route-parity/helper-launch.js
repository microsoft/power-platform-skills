'use strict';

// THE COLD HELPER LAUNCH'S MEMBERSHIP (helpers/route-parity.js helperLaunchOrder): the six configuration fixtures whose one
// cold Power Apps token helper starts, on today's route, in the inventory's preflight before its private workspace is made, and on the
// engine's at the first validated compat GET, after that workspace and the authenticated org lookup; both after the same reference
// lookup and before the first BAP send. Frozen from engine-route runs: the launch, and the steps it crosses in each fixture: the
// inventory's parent mkdir, its sdk-first- workspace, the owner file's write and install, and the org lookup's offer, GET, answer and
// settle, eight crossed pairs a fixture. Six of them are pairs of the raw order (the comparator's count without this rule): the
// lookup's GET and its answer are compared through the apostrophe alias. Only in these scenarios is the move compared away, and only
// with exactly these steps. configuration-reads-retried is the sixth and last: its injected 401, 429, 503 and 500 are on earlier
// configuration reads (fixtures/route-oracle/build/scenarios.js), settled before the launch, so its tuple is the others'; no launch or
// crossing repeats per retry. Membership is by exact name only: no prefix, no other scenario that happens to show the same move.
module.exports = Object.freeze({
  'configuration-create-401': Object.freeze({
    moved: Object.freeze([
      'spawn az account get-access-token --resource https://service.powerapps.com/ --query accessToken -o tsv',
    ]),
    crossed: Object.freeze([
      'mkdirSync <private-temp>',
      'mkdtempSync <private-temp>/sdk-first-<pid>-<tempdir-2>',
      'writeFileSync <private-temp>/sdk-first-<pid>-<tempdir-2>/.owner.json.<pid>.<nonce:whole>.tmp',
      'renameSync <private-temp>/sdk-first-<pid>-<tempdir-2>/.owner.json',
      'offer get https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'',
      'send GET https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27',
      'answer GET https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27',
      'settle get https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'',
    ]),
    pairs: 8,
  }),
  'configuration-create-429': Object.freeze({
    moved: Object.freeze([
      'spawn az account get-access-token --resource https://service.powerapps.com/ --query accessToken -o tsv',
    ]),
    crossed: Object.freeze([
      'mkdirSync <private-temp>',
      'mkdtempSync <private-temp>/sdk-first-<pid>-<tempdir-2>',
      'writeFileSync <private-temp>/sdk-first-<pid>-<tempdir-2>/.owner.json.<pid>.<nonce:whole>.tmp',
      'renameSync <private-temp>/sdk-first-<pid>-<tempdir-2>/.owner.json',
      'offer get https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'',
      'send GET https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27',
      'answer GET https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27',
      'settle get https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'',
    ]),
    pairs: 8,
  }),
  'configuration-create-500': Object.freeze({
    moved: Object.freeze([
      'spawn az account get-access-token --resource https://service.powerapps.com/ --query accessToken -o tsv',
    ]),
    crossed: Object.freeze([
      'mkdirSync <private-temp>',
      'mkdtempSync <private-temp>/sdk-first-<pid>-<tempdir-2>',
      'writeFileSync <private-temp>/sdk-first-<pid>-<tempdir-2>/.owner.json.<pid>.<nonce:whole>.tmp',
      'renameSync <private-temp>/sdk-first-<pid>-<tempdir-2>/.owner.json',
      'offer get https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'',
      'send GET https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27',
      'answer GET https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27',
      'settle get https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'',
    ]),
    pairs: 8,
  }),
  'configuration-create-503': Object.freeze({
    moved: Object.freeze([
      'spawn az account get-access-token --resource https://service.powerapps.com/ --query accessToken -o tsv',
    ]),
    crossed: Object.freeze([
      'mkdirSync <private-temp>',
      'mkdtempSync <private-temp>/sdk-first-<pid>-<tempdir-2>',
      'writeFileSync <private-temp>/sdk-first-<pid>-<tempdir-2>/.owner.json.<pid>.<nonce:whole>.tmp',
      'renameSync <private-temp>/sdk-first-<pid>-<tempdir-2>/.owner.json',
      'offer get https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'',
      'send GET https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27',
      'answer GET https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27',
      'settle get https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'',
    ]),
    pairs: 8,
  }),
  'configuration-adopt-membership': Object.freeze({
    moved: Object.freeze([
      'spawn az account get-access-token --resource https://service.powerapps.com/ --query accessToken -o tsv',
    ]),
    crossed: Object.freeze([
      'mkdirSync <private-temp>',
      'mkdtempSync <private-temp>/sdk-first-<pid>-<tempdir-2>',
      'writeFileSync <private-temp>/sdk-first-<pid>-<tempdir-2>/.owner.json.<pid>.<nonce:whole>.tmp',
      'renameSync <private-temp>/sdk-first-<pid>-<tempdir-2>/.owner.json',
      'offer get https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'',
      'send GET https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27',
      'answer GET https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27',
      'settle get https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'',
    ]),
    pairs: 8,
  }),
  'configuration-reads-retried': Object.freeze({
    moved: Object.freeze([
      'spawn az account get-access-token --resource https://service.powerapps.com/ --query accessToken -o tsv',
    ]),
    crossed: Object.freeze([
      'mkdirSync <private-temp>',
      'mkdtempSync <private-temp>/sdk-first-<pid>-<tempdir-2>',
      'writeFileSync <private-temp>/sdk-first-<pid>-<tempdir-2>/.owner.json.<pid>.<nonce:whole>.tmp',
      'renameSync <private-temp>/sdk-first-<pid>-<tempdir-2>/.owner.json',
      'offer get https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'',
      'send GET https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27',
      'answer GET https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27',
      'settle get https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'',
    ]),
    pairs: 8,
  }),
});
