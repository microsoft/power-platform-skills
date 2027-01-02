'use strict'; // @test area=teardown layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The teardown preview's read policy (engine/transport/teardown-read-shapes.js through read-policy.js, operation app.teardown.plan):
// every request the command line's preview was recorded sending (golden/teardown-plan-oracle), as it left the HTTP client, is
// admitted before signing and as it leaves; a read of a listed target is admitted whatever its columns, filter, expansion or paging
// (a recording is not the list of what the code may send); and nothing else is — another resource, an unlisted or unbound Function,
// a navigation, `$batch`, another API root, an option that is not a read option, a header a read does not send. The list itself is
// held to the code by teardown-plan-read-inventory.test.js. The download's policy (app.read) is unchanged by it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createReadPolicy, readShapeRefusal, READ_ONLY_SESSION_WRITE_REFUSED } = require('../../../../../../plugins/model-apps/engine/transport/read-policy.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const API = `${ORIGIN}/api/data/v9.0`;
const G = '00000000-0000-0000-0000-0000000000a1';
const G2 = '00000000-0000-0000-0000-0000000000b2';
const BASE = Object.freeze({ Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' });
const PAGED = Object.freeze({ ...BASE, Prefer: 'odata.maxpagesize=100' });
const META = Object.freeze({ ...BASE, Consistency: 'Strong' });
const GOLDEN = path.join(SORTED_TESTS_DIR, 'golden', 'teardown-plan-oracle');
const refusal = (code, message) => Object.assign(new Error(message), { code });
const teardown = { origin: ORIGIN, operation: 'app.teardown.plan' };
const judge = (url, headers, { signed = true, operation = 'app.teardown.plan' } = {}) => readShapeRefusal(
  { method: 'GET', url, headers: signed ? { Authorization: 'Bearer t', ...headers } : { ...headers }, body: undefined },
  { origin: ORIGIN, signed, operation },
);

// The recorded requests: `GET <url> [hN]`, hN naming a header set of `Name: value` lines as the stub server received them. Host and
// Connection are framed by Node's HTTP stack below the final send, so the send check never sees them.
function recordedRequests() {
  const out = [];
  for (const name of fs.readdirSync(GOLDEN).filter((n) => n.endsWith('.json')).sort()) {
    const record = JSON.parse(fs.readFileSync(path.join(GOLDEN, name), 'utf8'));
    for (const line of record.requests || []) {
      const m = /^(\S+) (\S.*) \[(h\d+)\]$/.exec(line);
      assert.ok(m, `${name}: ${line}`);
      const headers = {};
      for (const h of record.headerSets[m[3]]) {
        const at = h.indexOf(': ');
        const key = h.slice(0, at);
        if (!['host', 'connection'].includes(key.toLowerCase())) headers[key] = h.slice(at + 2);
      }
      out.push({ name, method: m[1], url: m[2], headers });
    }
  }
  return out;
}

test('every request of the recorded preview is admitted, signed as it left and unsigned as the caller framed it', () => {
  const requests = recordedRequests();
  assert.ok(requests.length >= 120, `the recordings hold the preview's reads (${requests.length})`);
  for (const r of requests) {
    assert.equal(r.method, 'GET');
    assert.equal(judge(r.url, r.headers), null, `${r.name}: ${r.url}`);
    const unsigned = { ...r.headers };
    delete unsigned.Authorization;
    assert.equal(judge(r.url, unsigned, { signed: false }), null, `${r.name} (unsigned): ${r.url}`);
  }
  // The forms are read with the page size, and the download's policy never admits that header: the two policies differ on the wire.
  const forms = requests.find((r) => /\/systemforms\?/.test(r.url));
  assert.match(judge(forms.url, forms.headers, { operation: 'app.read' }), /Prefer is not a header a read sends/);
});

test('a read of a listed target is admitted whatever its query: the options shape what it answers, and are not pinned', () => {
  const admitted = [
    // resolveArtifact('app'): the SDK's lookup of an app in its saved layer (sitemap-pages.js neverPublishedNavigation).
    [`${API}/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name,appmoduleidunique&$filter=uniquename%20eq%20'contoso_kitchensink'&$top=1`, BASE],
    // Every saved sitemap, for an app with no sitemap component, and its continuation (sitemap-pages.js savedSitemaps).
    [`${API}/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=sitemapid,sitemapxml,componentstate,sitemapnameunique&$skiptoken=%3Ccookie%20page%3D%222%22%2F%3E`, BASE],
    // A form layer's continuation, the set's name in another case as the service may frame it.
    [`${API}/SystemForms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=formid,objecttypecode,name,type,formxml&$skiptoken=%3Ccookie%20page%3D%222%22%2F%3E`, PAGED],
    // Columns, clauses, an expansion, an order and a page size no recording holds: a read the code may send in an environment the
    // recordings never saw is not refused for its query.
    [`${API}/webresourceset?$select=content,name,webresourcetype&$filter=name%20eq%20'x'%20or%20name%20eq%20'y'&$top=5&$orderby=name`, BASE],
    [`${API}/appmodules?$select=appmoduleid&$expand=appmodule_appmodulecomponent($select=objectid)&$filter=uniquename eq 'x'`, BASE],
    [`${API}/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=uxagentprojectid,name,componentstate&$filter=${Array(51).fill(`uxagentprojectid eq ${G}`).join(' or ')}`, BASE],
    [`${API}/sitemaps?$select=sitemapxml&$filter=sitemapid eq ${G} or sitemapid eq ${G2}`, PAGED],
    [`${API}/systemforms?$select=formid&$filter=objecttypecode eq 'account'`, BASE],
    // One row of a listed set, and the metadata the SDK reads an entity set's name from, by name or by id.
    [`${API}/appmodules(${G})?$select=appmoduleidunique`, BASE],
    [`${API}/EntityDefinitions(LogicalName='systemuser')?$select=EntitySetName,LogicalName`, META],
    [`${API}/EntityDefinitions(${G})?$select=LogicalName,IsCustomEntity`, META],
    [`${API}/EntityDefinitions?$select=LogicalName&$filter=LogicalName eq 'contoso_task'`, BASE],
    [`${API}/webresourceset?$select=content&$filter=name%20eq%20'x'&$top=1`, { ...BASE, 'MSCRM.IncludeUnpublished': 'true' }],
  ];
  for (const [url, headers] of admitted) {
    assert.equal(judge(url, headers), null, url);
    assert.equal(judge(url, headers, { signed: false }), null, `${url} (unsigned)`);
  }
});

test('anything else is refused: an unlisted target or Function, a navigation, a batch, another root, a non-read option or header', () => {
  const refused = [
    // A set the preview does not read, and data-changing or unlisted Functions, bound or unbound — never admitted by pattern.
    [`${API}/publishers?$select=uniquename`, BASE, /'publishers' is not a target the teardown preview reads/],
    // The pages' set is read only through its saved layer's Function, so a plain read of it is not a target.
    [`${API}/uxagentprojects?$select=name`, BASE, /'uxagentprojects' is not a target/],
    [`${API}/CalculateRollupField(Target=@t,FieldName='x')`, BASE, /not a target the teardown preview reads/],
    [`${API}/WhoAmI`, BASE, /'WhoAmI' is not a target/],
    [`${API}/RetrieveUnpublishedMultiple()`, BASE, /not a target/],
    [`${API}/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=appmoduleid`, BASE, /not a target the teardown preview reads/],
    [`${API}/systemforms(${G})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formxml`, PAGED, /not a target/],
    [`${API}/systemforms(${G})/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()`, PAGED, /not a target/],
    [`${API}/webresourceset/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()`, BASE, /not a target/],
    [`${API}/sitemaps/microsoft.dynamics.crm.retrieveunpublishedmultiple()`, BASE, /not a target/],
    [`${API}/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()`, BASE, /not a target/],
    [`${API}/$batch`, BASE, /not a target/],
    // A navigation past the set, a file's bytes, metadata past the table, another metadata set.
    [`${API}/appmodules(${G})/appmodule_appmodulecomponent`, BASE, /not a target/],
    [`${API}/webresourceset(${G})/content/$value`, BASE, /not a target/],
    [`${API}/EntityDefinitions(LogicalName='account')/Attributes`, META, /not a target/],
    [`${API}/GlobalOptionSetDefinitions`, META, /not a target/],
    [`${API}/EntityDefinitions()`, META, /not a target/],
    [`${API}/EntityDefinitions/Attributes`, META, /not a target/],
    // Another API root than the SDK's.
    [`${ORIGIN}/api/data/v9.2/sitemaps?$select=sitemapxml`, BASE, /not under the API root the preview reads/],
    // An option that is not a read option, a repeated one, an encoded name.
    [`${API}/webresourceset?$select=content&$apply=groupby((name))`, BASE, /'\$apply' is not a read query option/],
    [`${API}/webresourceset?$select=content&$select=name`, BASE, /given twice/],
    [`${API}/webresourceset?%24select=content`, BASE, /'%24select' is not a read query option/],
    // A header a read does not send, or with a value it does not send; a tunnelled method, a credential of the caller's, framing.
    [`${API}/systemforms?$select=formid`, { ...BASE, Prefer: 'odata.maxpagesize=5000' }, /not a value a read sends/],
    [`${API}/systemforms?$select=formid`, { ...BASE, 'If-None-Match': '*' }, /not a header a read sends/],
    [`${API}/sitemaps?$select=sitemapxml`, { ...BASE, 'X-HTTP-Method': 'DELETE' }, /tunnels a method/],
    [`${API}/sitemaps?$select=sitemapxml`, { ...BASE, CallerObjectId: G }, /credential or impersonation/],
    [`${API}/sitemaps?$select=sitemapxml`, { ...BASE, 'Content-Length': '0' }, /only the transport frames/],
    // Another environment, or off the Web API root.
    [`https://fabrikam.crm.dynamics.com/api/data/v9.0/sitemaps?$select=sitemapxml`, BASE, /this session's environment/],
    [`${ORIGIN}/XRMServices/2011/Organization.svc/web`, BASE, /Web API root/],
  ];
  for (const [url, headers, why] of refused) assert.match(String(judge(url, headers)), why, url);
  const sitemap = `${API}/sitemaps?$select=sitemapxml&$filter=sitemapid eq ${G}&$top=1`;
  for (const [request, why] of [
    [{ method: 'DELETE', url: sitemap, headers: { Authorization: 'Bearer t', ...BASE } }, /DELETE is not a read/],
    [{ method: 'POST', url: `${API}/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()`, headers: { Authorization: 'Bearer t', ...BASE } }, /POST is not a read/],
    [{ method: 'GET', url: sitemap, headers: { Authorization: 'Bearer t', ...BASE }, body: '{}' }, /carries no body/],
    [{ method: 'GET', url: sitemap, headers: { ...BASE } }, /not signed/],
    [{ method: 'GET', url: sitemap, headers: { Authorization: 'Bearer t', authorization: 'Bearer u', ...BASE } }, /signed twice/],
  ]) assert.match(String(readShapeRefusal(request, { ...teardown, signed: true })), why);
  assert.match(String(judge(sitemap, { Authorization: 'Bearer mine', ...BASE }, { signed: false })), /only the engine signs/);
});

test('each operation is held to its own shapes: the download\'s reads are not the preview\'s, and an unknown operation has no policy', () => {
  // A read the download sends (read-policy.js) and the preview does not, and the preview's form scan, which the download never sends.
  const downloadRead = `${API}/publishers?$select=uniquename&$filter=publisherid%20eq%20${G}`;
  assert.equal(judge(downloadRead, BASE, { operation: 'app.read' }), null);
  assert.match(String(judge(downloadRead, BASE)), /'publishers' is not a target the teardown preview reads/);
  // No operation is no policy (fail-closed): a session is always made for one, and none is assumed for it.
  assert.match(String(readShapeRefusal({ method: 'GET', url: downloadRead, headers: {} }, { origin: ORIGIN, signed: false })), /no read policy is made for undefined/);
  assert.match(String(judge(downloadRead, BASE, { operation: 'app.teardown' })), /no read policy is made for app.teardown/);
  assert.throws(() => createReadPolicy({ origin: ORIGIN, makeError: refusal, operation: 'app.build' }), /operation is app.read or app.teardown.plan/);
  const policy = createReadPolicy({ origin: ORIGIN, makeError: refusal, operation: 'app.teardown.plan' });
  assert.equal(policy.operation, 'app.teardown.plan');
  assert.throws(() => policy.admitSend(null, { method: 'GET', url: downloadRead, headers: { Authorization: 'Bearer t', ...BASE } }),
    (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED && /nothing|refused before it was sent/.test(e.message));
  assert.doesNotThrow(() => policy.admitCall(null, { method: 'GET', url: `${API}/systemforms?$select=formid,objecttypecode,name,type,formxml`, headers: { Prefer: 'odata.maxpagesize=100' } }));
});
