'use strict';
// The pure App Spec contract half of engine/contract/declared-reconcile.js, which re-exports these names.

// canonicalJson and normalizeGuid have one implementation, in canonical.js, because engine code outside the contract
// (the write gates) hashes and compares with them too and must agree with the contract byte for byte.
const { canonicalJson, normalizeGuid } = require('./canonical.js');

// An adopt: or overwrite: approval (`--authorize`, build-model-app.js authorizationKeys) is stored under its artifact's
// family-typed key, `<family>:<id>`, the same text the CLI flag carries after its verb:
//   view:<table>/<name>    a declared view          (adopt, overwrite)
//   chart:<table>/<name>   a declared chart         (adopt, overwrite)
//   quickfind:<table>      a table's Quick Find view (overwrite)
// A view, a chart and a table's Quick Find view can share one `<table>/<name>` (a view may be named "quickFind"), so an
// untyped key would approve all of them at once. A guard asks only for its own family's key, so an approval given for one
// artifact can never reach an artifact of another family.
function approvalKey(family, id) {
  return `${family}:${id}`;
}

/**
 * The `--authorize` grammar of the build's command line (scripts/build-model-app.js authorizationKeys), pure: every key form, how it is
 * classified against the spec, and every refusal's text. One grammar for every composition: engine/build/apply-authorize.js makes it over
 * the reconcile modules an apply holds.
 * It is made over what it calls, so this module requires none of it: `portsOnUse` (engine/support/required-ports.js), the view and chart
 * rules, `declaredFeatureOn`, and `checkGrantTokens(spec, tokens)`, called only when a grant key was passed. Answers
 * createAuthorizationKeys(host), whose text is the entry's as it was, kept at its indent. It takes the members of the host it calls first,
 * before it reads its arguments (portsOnUse), each the Node entry's own binding: commandStateAuthorizationKeys(tokens, spec),
 * configurationAuthorizationKeys(tokens, spec), isDeclaredForm(form), formLayoutKey(form), isDeclaredDashboard(dashboard),
 * dashboardKey(dashboard), isDeclaredWebResource(resource) and publicationRiskApproval(scope, dispatch).
 */
function authorizationKeysOver({ portsOnUse, isDeclaredView, compileViewIntent, isDeclaredChart, compileChartIntent, declaredFeatureOn, checkGrantTokens }) {
const HOST = Object.freeze({ commandStateAuthorizationKeys: null, configurationAuthorizationKeys: null, isDeclaredForm: null, formLayoutKey: null, isDeclaredDashboard: null, dashboardKey: null, isDeclaredWebResource: null, publicationRiskApproval: null });

function createAuthorizationKeys(host) {
const take = portsOnUse('createAuthorizationKeys', host, HOST);

// `--authorize <key>`, repeatable, consents to ONE destructive schema change the spec declares, and to nothing else:
//   dateTimeBehavior:<table>.<column>   a one-way Date and Time behaviour change of a column the table already has
//   isSecured:<table>.<column>          unsecuring a secured column, which deletes every permission any profile holds on it
//   tableFlags:<table>                  turning duplicate detection off, which unpublishes the table's duplicate rules
// and to ONE approval a declared view, chart or Quick Find view asks for, named by the artifact's family and id:
//   adopt:view:<table>/<name>           taking over an existing view of that name the spec (reconcile: "declared") has not managed
//   adopt:chart:<table>/<name>          the same for a declared chart (engine/managed/view-reconcile.js, engine/managed/chart-reconcile.js)
//   overwrite:view:<table>/<name>       replacing the changes made on the server since the build last wrote it, or a local copy
//   overwrite:chart:<table>/<name>      that differs from the server's (sdk-build.js, refuseUnsentCopy)
//   overwrite:quickfind:<table>         replacing a local copy of a table's Quick Find view (entities[].quickFind) that differs
//                                       from the server's; a Quick Find view is never adopted and has no server drift
//   overwrite:<kind>:<declared key>     replacing a protected configuration item's local copy (configurationIdentity "stable-v1";
//                                       kind customApi, environmentVariable, connectionReference or duplicateRule) that differs
//                                       from the server's (host/configuration-protected.js; read by configurationAuthorizationKeys)
//   adopt:<kind>:<declared key>         binding the row of a protected configuration item that an earlier, unfinished build may have
//   adopt:<child kind>:<key>/<child>    created and whose answer was lost (child kind environmentVariableValue, customApiRequestParameter,
//                                       customApiResponseProperty or duplicateRuleCondition; both parts percent-encoded), exactly as
//                                       the stop printed it; one row each, a root's never covers its children (configurationApprovals)
//   adopt:<kind>:<key>@<row id>[+<digest>]  binding a protected configuration item's namesake, a row a maker made before the
//   adopt:<child kind>:<key>/<child>@<row id>  opt-in at an id the plugin did not derive, at its own id, sending nothing; exactly
//                                       as the create-identity-conflict stop printed them, one per row (the digest pins the
//                                       fields the build would then change; host/configuration-protected.js adoptionOf). Kept as
//                                       adopt-row:..., apart from every plain approval; a token whose two readings both name a
//                                       declared item is refused (CONFIGURATION_ADOPT_AMBIGUOUS). Environment variables,
//                                       connection references and Custom APIs only: a duplicate rule is never adopted, so its
//                                       and its conditions' tokens keep only the plain reading above, as in 2.24.0
//   retire:<kind>:<key>@<attempt token>  letting the binding store stop tracking ONE unfinished protected configuration attempt of an
//                                       item the spec no longer declares, which may have been sent, exactly as the managed-settlement-
//                                       pending stop printed it (host/configuration-protected.js pendingSweep); rows it may have created
//                                       stay in the environment, unmanaged, and nothing is deleted. Read with or without the opt-in;
//                                       a key the spec declares is refused (CONFIGURATION_RETIRE_DECLARED) (configurationRetirements)
// The family is part of the key because ids collide across families: a view and a chart may share <table>/<name>, and a view
// may be named "quickFind". Each approval is stored under its family-typed id (reconcile-common.js approvalKey, the flag minus
// its verb) and each guard asks only for its own family, so consent to one artifact never reaches another. The untyped form
// adopt:<table>/<name> / overwrite:<table>/<name> is still read when it names exactly one declared artifact - a view, a chart, or
// (overwrite:<table>/quickFind) a table's Quick Find view; one that could mean several, such as a view and a chart of one name or a
// view named "quickFind" on a table that declares quickFind, is refused, before any write, with the typed keys it could mean. Every refusal prints its artifact's typed key.
// The two approvals are separate Sets (opts.authorizedAdoption, opts.authorizedOverwrite), so consent to one is never consent to the
// other or to a destructive schema change.
// A declared business rule (businessRules[].reconcile "declared", host/rule-settlement.js) takes adopt only, by its table and name:
//   adopt:rule:<table>/<name>           binding an existing rule of that name whole, or re-adopting one changed outside the spec
// (the untyped adopt:<table>/<name> reads it too when it names nothing else). A rule is never overwritten by an approval.
// A declared business process flow (businessProcessFlows[].reconcile "declared", host/bpf-settlement.js) likewise, adopt only:
//   adopt:bpf:<table>/<name>            binding an existing flow of that name whole, or re-adopting one changed outside the spec
// and to ONE approval a declared web resource (reconcile: "declared", engine/features/web-resources/web-resource-reconcile.js) asks for, by its whole name:
//   adopt:webresource:<name>            writing the spec's content to an existing web resource the spec has not managed before
//   overwrite:webresource:<name>        replacing content changed on the server since the build last wrote it
// A web resource's approvals are typed too and kept in Sets of their own (opts.authorizedWebResourceAdoption,
// opts.authorizedWebResourceOverwrite): its name may hold '/', so `contoso_case/script` can be both a view's id and a web resource's
// name, and no view, chart or untyped key ever approves a web resource.
// and to the unpublished changes of ONE form, dashboard, view or chart going live with this build (engine/build/writer/others-work.js):
//   publish:form:<form id>@<version>            kept with the adoptions under a family of its own, `unpublished`, so it adopts nothing; the spec need not
//   publish:dashboard:<dashboard id>@<version>  name the row. Id and version are the ones the stop printed: the approval is for the changes it
//   publish:view:<view id>@<version>            showed, and a later save of the row is another version (`versionnumber`)
//   publish:chart:<chart id>@<version>
// and to the maker's acceptance of ONE managed publish whose answer was lost and that no fresh read can settle:
//   publication-risk:table:<table>/<dispatch>    accepting that the lost publish <dispatch> of the table may still complete
//   publication-risk:dashboard:<id>/<dispatch>  (managed-bindings.js acceptUncertainPublication); the same for a dashboard
// The dispatch is part of the key, exactly as the stop printed it, so a key printed for one lost publish never accepts a later
// one of the same scope. It is recorded only as the run's store opens, before any write, for the unconfirmed publication the
// store then holds under exactly that scope and dispatch (acceptPublicationRiskAtStart); that run still stops, and the next run
// publishes after the usual checks. A key that matches none is reported unused and grants nothing later in the run (a stop of
// the same run only prints the key for the next one, offerPublicationRisk). No other key implies it.
// It is deliberately not implied by --allow-destructive: that flag approves the form and sitemap removals the build lists, and a
// consent to delete security or to convert stored dates must name the column it is for. The build's refusal of such a change names
// the exact key, so the maker reads what will happen, then runs the build again with it. A key is refused unless the spec declares
// the change it consents to, so a stale or mistyped key cannot authorize something else later. Table and column names are matched
// case-insensitively, as the build matches them; a view or chart name is matched exactly, as the reconcile keys it.
// parseArgs keeps only the last value of a repeated flag, so the keys are read from argv.
function authorizationKeys(argv, spec) {
  const { commandStateAuthorizationKeys, configurationAuthorizationKeys, isDeclaredForm, formLayoutKey, isDeclaredDashboard, dashboardKey, isDeclaredWebResource, publicationRiskApproval } = take('commandStateAuthorizationKeys', 'configurationAuthorizationKeys', 'isDeclaredForm', 'formLayoutKey', 'isDeclaredDashboard', 'dashboardKey', 'isDeclaredWebResource', 'publicationRiskApproval');
  const raw = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--authorize') { raw.push(argv[i + 1]); i += 1; } else if (typeof a === 'string' && a.startsWith('--authorize=')) raw.push(a.slice('--authorize='.length));
  }
  const lower = (s) => String(s || '').toLowerCase();
  // The configuration kinds' tokens, <kind>:<declared key>:<field> (e.g. connectionReference:contoso_sp:connectionId, environmentVariableValue:contoso_ApiKey:value),
  // are claimed first and checked against the spec by their own grammar (host/configuration-artifacts.js); every other token is read below exactly as before.
  // No operating system can pass NUL in a process argument (Node's spawnSync throws ERR_INVALID_ARG_VALUE), so a key holding one can never be pasted
  // back as the one argument a hint asks for; it is refused by name here rather than read as a view or chart name by the patterns below.
  const hasNul = (k) => typeof k === 'string' && k.includes('\u0000');
  const nulKeys = raw.filter(hasNul);
  // commandStates' tokens (overwrite:command-state:..., publish:command-state-table:...) are claimed before them, and a token in either
  // family that names no declared row or table is refused (host/command-state-contract.js); the rest go on exactly as before.
  const commandStates = commandStateAuthorizationKeys(raw.filter((k) => !hasNul(k)), spec);
  const configuration = configurationAuthorizationKeys(commandStates.rest, spec);
  const keys = new Set(configuration.keys);
  const adopt = new Set();
  // overwrite:<configuration kind>:<declared key> (a protected item's local copy, host/configuration-protected.js) is claimed and checked
  // there and stored as <kind>:<key>, a family no view, chart or other approval spells.
  const overwrite = new Set(configuration.overwrite || []);
  const problems = nulKeys.map((key) => `'${key.replace(/\u0000/g, '\\u0000')}' holds a NUL character (U+0000), which a command-line argument cannot carry; give the item a name without it`).concat(configuration.problems.map(({ token, code }) => (code === 'CONFIGURATION_AUTHORIZATION_UNKNOWN_ITEM'
    ? `'${token}' names a configuration item the spec does not declare`
    : code === 'CONFIGURATION_OVERWRITE_UNPROTECTED'
      ? `'${token}' replaces a protected configuration item's local copy, and the spec does not set configurationIdentity "stable-v1", so there is no such copy to replace`
      : code === 'CONFIGURATION_ADOPT_UNPROTECTED'
        ? `'${token}' binds a row of a protected configuration item, and the spec does not set configurationIdentity "stable-v1", so there is no such row to bind`
        : code === 'CONFIGURATION_ADOPT_INVALID'
          ? `'${token}' is not adopt:<kind>:<declared key> or adopt:<child kind>:<declared key>/<declared child>, as a configuration stop prints it (ending @<row id> when it adopts a namesake)`
          : code === 'CONFIGURATION_ADOPT_AMBIGUOUS'
            ? `'${token}' reads both as the approval of one declared configuration item and, ending @<row id>, as the adoption of another's namesake; it approves neither. Rename one of the two keys`
            : code === 'CONFIGURATION_RETIRE_DECLARED'
              ? `'${token}' stops tracking a configuration item the spec still declares; a build of its declaration settles it instead. Remove the declaration first, or drop the approval`
              : code === 'CONFIGURATION_RETIRE_INVALID'
                ? `'${token}' is not retire:<kind>:<key>@<attempt token>, as the managed-settlement-pending stop prints it`
                : `'${token}' is not <kind>:<declared key>:<field> for a field a configuration change can consent to`)));
  problems.push(...commandStates.problems);
  // The ids each approval family's artifacts carry in this spec. A view's or chart's is the reconcile's intent key, `<table>/<name>`
  // with the table in lower case (a spec whose declared artifact does not compile fails validation before any key is used); a Quick
  // Find view's (entities[].quickFind, engine/features/views/quick-find.js) is its table, in lower case.
  // A declared form's (forms[].reconcile "declared", engine/features/forms/form-layout-reconcile.js) is its layout key, `<table>/<form type>/<name>`,
  // all in lower case (formLayoutKey); only while the declared form build is on (engine/contract/declared-features.js), as validation allows it.
  const declared = { view: new Set(), chart: new Set(), quickfind: new Set(), form: new Set() };
  if (declaredFeatureOn('forms')) {
    for (const f of (spec && Array.isArray(spec.forms) ? spec.forms : [])) if (isDeclaredForm(f)) declared.form.add(formLayoutKey(f));
  }
  // A declared dashboard's (dashboards[].reconcile "declared", host/dashboard-reconcile.js) is its key as the helper spells it
  // (dashboardKey: its `key`, or its name in lower case), and each of its tiles' is `<key>/<tile key>`; only while the declared
  // dashboard build is on. The helper matches approvals exactly, so a key typed in any case is mapped back to that spelling here
  // (validation refuses two declared dashboards whose keys differ only in case, and two tiles of one dashboard alike).
  //   dashboards: Map(lower key -> { key, tiles: Map(lower tile key -> '<key>/<tile key>') })
  const dashboards = new Map();
  if (declaredFeatureOn('dashboards')) {
    for (const d of (spec && Array.isArray(spec.dashboards) ? spec.dashboards : [])) {
      if (!isDeclaredDashboard(d)) continue;
      const key = dashboardKey(d);
      const tiles = new Map();
      for (const t of (Array.isArray(d.tiles) ? d.tiles : [])) if (t && typeof t.key === 'string' && t.key) tiles.set(lower(t.key), `${key}/${t.key}`);
      if (key) dashboards.set(lower(key), { key, tiles });
    }
  }
  // The declared dashboard or tile `text` names: { root: true, id } for a dashboard, { root: false, id } for one tile, or null.
  // A dashboard key never holds '/' (validation), so only the last '/' can split a tile key off; both readings are still tried,
  // and a text that could be either is refused by the caller as ambiguous.
  const dashboardTargets = (text) => {
    const out = [];
    const root = dashboards.get(lower(text));
    if (root) out.push({ root: true, id: root.key });
    const cut = String(text).lastIndexOf('/');
    if (cut > 0) {
      const owner = dashboards.get(lower(String(text).slice(0, cut)));
      const tile = owner && owner.tiles.get(lower(String(text).slice(cut + 1)));
      if (tile) out.push({ root: false, id: tile });
    }
    return out;
  };
  // A declared business rule's (businessRules[].reconcile "declared", host/rule-settlement.js) and a declared business process flow's
  // (businessProcessFlows[].reconcile "declared", host/bpf-settlement.js bpfKey) approval id is `<table>/<name>`, the
  // table in lower case and the name as written: the helper's approval id, whatever `key` the rule or flow has. Only while that
  // feature's declared build is on. The helpers match approvals exactly, so a key typed in any case is mapped back to that spelling here
  // (validation refuses two declared rules, or two flows, on one table whose names differ only in case). A rule or flow is adopted whole
  // and never overwritten by an approval, so it takes adopt only. `reconcile === 'declared'` is isDeclaredRule / isDeclaredBpf, inlined:
  // those helpers load the creates catalog, which a default build must not reach (tests/creates-port.test.js).
  //   workflows.rule, workflows.bpf: Map(lower id -> id)
  const workflows = { rule: new Map(), bpf: new Map() };
  const workflowNoun = { rule: 'business rule', bpf: 'business process flow' };
  if (declaredFeatureOn('rules')) {
    for (const r of (spec && Array.isArray(spec.businessRules) ? spec.businessRules : [])) {
      if (r && r.reconcile === 'declared' && typeof r.entity === 'string' && typeof r.name === 'string') workflows.rule.set(lower(`${r.entity}/${r.name}`), `${lower(r.entity)}/${r.name}`);
    }
  }
  if (declaredFeatureOn('bpf')) {
    for (const f of (spec && Array.isArray(spec.businessProcessFlows) ? spec.businessProcessFlows : [])) {
      if (f && f.reconcile === 'declared' && typeof f.entity === 'string' && typeof f.name === 'string') workflows.bpf.set(lower(`${f.entity}/${f.name}`), `${lower(f.entity)}/${f.name}`);
    }
  }
  // Why `verb` cannot approve the declared workflow `id` of `family`, or null when it can: only adopt binds one.
  const workflowVerbProblem = (key, verb, family, id) => (verb === 'adopt' ? null
    : `'${key}' is not an approval a declared ${workflowNoun[family]} takes: it is adopted whole, never overwritten by an approval (use adopt:${approvalKey(family, id)} with a declaration that names its whole current body)`);
  for (const v of (spec && Array.isArray(spec.views) ? spec.views : [])) {
    if (isDeclaredView(v)) { const { intent } = compileViewIntent(v); if (intent) declared.view.add(intent.key); }
  }
  for (const ch of (spec && Array.isArray(spec.charts) ? spec.charts : [])) {
    if (isDeclaredChart(ch)) { const { intent } = compileChartIntent(ch); if (intent) declared.chart.add(intent.key); }
  }
  // A view or chart that is not declared takes one approval too: to change it although it is another maker's (engine/build/writer/others-work.js). Only the typed form, and only adopt:
  // `<table>/<name>`, as a declared one's key is.
  const plain = { view: new Set(), chart: new Set() };
  for (const [family, list] of [['view', spec && spec.views], ['chart', spec && spec.charts]]) {
    for (const item of (Array.isArray(list) ? list : [])) if (item && typeof item.entity === 'string' && typeof item.name === 'string') plain[family].add(`${lower(item.entity)}/${item.name}`);
  }
  for (const e of (spec && Array.isArray(spec.entities) ? spec.entities : [])) {
    if (e && e.quickFind && typeof e.schemaName === 'string') declared.quickfind.add(lower(e.schemaName));
  }
  // A declared web resource's key is its name, lower-cased, as engine/features/web-resources/web-resource-reconcile.js keys it. Validation refuses a declared
  // web resource whose name another entry shares, letter case aside (app-spec.js); each key still counts the declared resources it
  // would name, so this parser is safe on its own.
  const webResourceAdopt = new Set();
  const webResourceOverwrite = new Set();
  const declaredWebResources = new Map();
  for (const wr of (spec && Array.isArray(spec.webResources) ? spec.webResources : [])) {
    if (isDeclaredWebResource(wr) && typeof wr.name === 'string') declaredWebResources.set(lower(wr.name), (declaredWebResources.get(lower(wr.name)) || 0) + 1);
  }
  // An untyped key that spells a declared web resource's name is not that resource's approval. Its own branch below refuses it or
  // keeps it for the view or chart it names; when it is refused, the refusal also says which typed key the maker meant.
  const webResourceHints = [];
  // One entry per approval family: the verbs it takes, how its id is read from the key (null: not an id of this family), and what
  // the spec must declare for the key to approve anything. A new family is one more entry (a web resource's approvals are read in the
  // loop first, into Sets of their own).
  // <table>/<name>: the name may hold spaces, ':' and '/', so only the first '/' splits.
  const tableAndName = (text) => { const m = /^([A-Za-z0-9_]+)\/(.+)$/.exec(text); return m ? `${lower(m[1])}/${m[2]}` : null; };
  const families = {
    view: { verbs: ['adopt', 'overwrite'], id: tableAndName, needs: 'a view with reconcile: "declared"' },
    chart: { verbs: ['adopt', 'overwrite'], id: tableAndName, needs: 'a chart with reconcile: "declared"' },
    quickfind: { verbs: ['overwrite'], id: (text) => (/^[A-Za-z0-9_]+$/.test(text) ? lower(text) : null), needs: 'a table that declares quickFind' },
    // <table>/<form type>/<name>, matched in any case: the form's key is lower case throughout (formLayoutKey), as the build matches forms.
    form: { verbs: ['adopt', 'overwrite'], id: (text) => (/^[A-Za-z0-9_]+\/[A-Za-z]+\/.+$/.test(text) ? lower(text) : null), needs: 'a form with reconcile: "declared"' },
  };
  const approve = (verb, family, id) => (verb === 'adopt' ? adopt : overwrite).add(approvalKey(family, id));
  // publication-risk:table:<table>/<dispatch> | publication-risk:dashboard:<id>/<dispatch> - the maker accepts the risk of the managed publish whose
  // answer was lost and that no fresh read can settle (managed-bindings.js acceptUncertainPublication). Kept in a Set of its
  // own, in the store's spelling (publicationRiskApproval), and never implied by any other key: the build accepts only the
  // approval an unconfirmed publication the store holds as the run starts carries, with its own scope and dispatch token
  // (acceptPublicationRiskAtStart). The scope is matched in any case, as the build names tables and dashboards; the dispatch
  // token is taken exactly as the stop printed it (a UUID; no white space, no '/'). A key with no dispatch is refused: a
  // decision about a scope alone could reach a publish of it the maker never saw.
  const publicationRisk = new Set();
  // A grant:role:<role>@<business unit>/<table>/<access>=<depth>,... key is the maker's approval of one declared privilege grant on a table the build may not
  // have created (engine/features/security/grant-approval.js). Collected here and checked whole against the spec's own keys below: a
  // token is never normalized, so only the exact key a plan or refusal printed approves its grant.
  const grantTokens = [];
  for (const key of configuration.unclaimed) {
    if (String(key).startsWith('grant:')) { grantTokens.push(String(key)); continue; }
    const risk = /^publication-risk:(table|dashboard):(.+)$/.exec(String(key));
    if (risk) {
      const parts = /^([^/]+)\/([^\s/]{1,128})$/.exec(risk[2]);
      const scope = !parts ? null : risk[1] === 'table' ? { type: 'table', table: lower(parts[1]) } : { type: 'dashboard', id: lower(parts[1]).replace(/^\{|\}$/g, '') };
      const ok = !!scope && (scope.type === 'table' ? /^[a-z0-9_]+$/.test(scope.table) : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(scope.id));
      if (ok) publicationRisk.add(publicationRiskApproval(scope, parts[2]));
      else problems.push(`'${key}' is not publication-risk:table:<table>/<dispatch> or publication-risk:dashboard:<dashboard id>/<dispatch> (give the whole approval the stop printed: it names the lost publish it accepts)`);
      continue;
    }
    // publish:form:<id>@<version> | publish:dashboard:... | publish:view:... | publish:chart:... - the unpublished changes of a row the spec need not name may go live with this build
    // (engine/build/writer/others-work.js). By its id, as the stop printed it: a new name can be the very change. And by its version: the changes the stop showed, not a later save.
    const pending = /^publish:(form|dashboard|view|chart):(.*)$/.exec(String(key));
    if (pending) {
      const row = /^\{?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}?@(\d{1,20})$/.exec(lower(pending[2]));
      if (row) adopt.add(approvalKey('unpublished', `${row[1]}@${row[2]}`));
      else problems.push(`'${key}' is not publish:${pending[1]}:<${pending[1]} id>@<version> (give the whole approval the stop printed: it names the changes it was shown for)`);
      continue;
    }
    // adopt:webresource:new_/scripts/case.js | overwrite:webresource:new_casebanner - a declared web resource, by its whole name (any case).
    const resource = /^(adopt|overwrite):webresource:(.+)$/.exec(String(key));
    if (resource) {
      const named = declaredWebResources.get(lower(resource[2])) || 0;
      if (named === 1) (resource[1] === 'adopt' ? webResourceAdopt : webResourceOverwrite).add(lower(resource[2]));
      else if (named > 1) problems.push(`'${key}' names ${named} declared web resources that differ only in case, so it cannot say which one it approves (rename one of them)`);
      else problems.push(`'${key}' approves a web resource the spec does not declare with reconcile: "declared" (${lower(resource[2])})`);
      continue;
    }
    const spelled = /^(adopt|overwrite):(.+)$/.exec(String(key));
    if (spelled && declaredWebResources.has(lower(spelled[2]))) webResourceHints.push({ key: String(key), hint: `use ${spelled[1]}:webresource:${spelled[2]} for the declared web resource of that name` });
    const text = String(key);
    // adopt:dashboard:operations | overwrite:dashboard:operations | overwrite:dashboard:operations/open-orders - a declared
    // dashboard by its key, or one of its tiles by `<key>/<tile key>`, in any case. Only the dashboard takes adopt: the
    // dashboard is bound whole, so a tile has nothing to adopt on its own.
    const typedDashboard = /^(adopt|overwrite):dashboard:(.+)$/.exec(text);
    if (typedDashboard) {
      const [, verb, idText] = typedDashboard;
      const targets = dashboardTargets(idText);
      if (targets.length > 1) problems.push(`'${key}' could name the declared dashboard ${targets[0].id} or the tile ${targets[1].id}; give that dashboard a key without '/'`);
      else if (!targets.length) problems.push(`'${key}' approves an artifact the spec does not declare (it would need a dashboard with reconcile: "declared" keyed ${idText}, or a tile <key>/<tile key> of one)`);
      else if (verb === 'adopt' && !targets[0].root) problems.push(`'${key}' is not an approval a dashboard tile takes (a tile takes only overwrite:dashboard:<key>/<tile key>; adopt:dashboard:<key> binds the whole dashboard)`);
      else approve(verb, 'dashboard', targets[0].id);
      continue;
    }
    // adopt:rule:account/Require Email | adopt:bpf:account/Onboarding - a declared business rule or process flow by its table and
    // name, in any case.
    const typedWorkflow = /^(adopt|overwrite):(rule|bpf):(.+)$/.exec(text);
    if (typedWorkflow) {
      const [, verb, family, idText] = typedWorkflow;
      const id = workflows[family].get(lower(idText));
      if (!id) problems.push(`'${key}' approves an artifact the spec does not declare (it would need a ${workflowNoun[family]} with reconcile: "declared" named ${idText}, as <table>/<name>)`);
      else if (workflowVerbProblem(key, verb, family, id)) problems.push(workflowVerbProblem(key, verb, family, id));
      else approve(verb, family, id);
      continue;
    }
    // overwrite:quickfind:contoso_item | adopt:view:account/My Accounts | overwrite:chart:new_ticket/By Status
    const typed = /^(adopt|overwrite):([a-z]+):(.*)$/.exec(text);
    if (typed && Object.prototype.hasOwnProperty.call(families, typed[2])) {
      const [, verb, family, idText] = typed;
      const fam = families[family];
      const id = fam.id(idText);
      if (!fam.verbs.includes(verb)) problems.push(`'${key}' is not an approval a ${family} takes (it takes only ${fam.verbs.map((v) => `${v}:${family}:<id>`).join(' or ')})`);
      else if (verb === 'adopt' && plain[family] && id !== null && plain[family].has(id)) approve(verb, family, id);
      else if (id === null || !declared[family].has(id)) problems.push(`'${key}' approves an artifact the spec does not declare (it would need ${fam.needs}${id === null ? '' : ` with the id ${id}`})`);
      else approve(verb, family, id);
      continue;
    }
    // The untyped form, adopt:account/My Accounts | overwrite:new_ticket/Open Tickets: whichever single declared view, chart or form it
    // names. Candidates are found case-folded on both table and name, so two artifacts whose names differ only in case are both
    // candidates and the key is refused as ambiguous; a single view or chart candidate is still approved only on an exact name match,
    // as before (a form's key is lower case throughout, so it has no other spelling to match exactly).
    const untyped = /^(adopt|overwrite):([A-Za-z0-9_]+)\/(.+)$/.exec(text);
    if (untyped) {
      const verb = untyped[1];
      const wanted = `${lower(untyped[2])}/${untyped[3]}`;
      const candidates = [];
      for (const family of ['view', 'chart']) {
        for (const id of declared[family]) if (lower(id) === lower(wanted)) candidates.push({ family, id });
      }
      // A declared form's key has the same <table>/... shape (`<table>/<form type>/<name>`), so an untyped key may name one; its
      // key is lower case, so it matches in any case. It is one more candidate: a key that could also be a view or chart is refused.
      for (const id of declared.form) if (id === lower(wanted)) candidates.push({ family: 'form', id });
      // A declared dashboard's tile key, `<key>/<tile key>`, has the same shape too (a dashboard key may be a bare word): one more
      // candidate, matched in any case and approved in the helper's own spelling.
      for (const t of dashboardTargets(`${untyped[2]}/${untyped[3]}`)) candidates.push({ family: 'dashboard', id: t.id, root: t.root });
      // A declared business rule's or process flow's id is `<table>/<name>` too: one more candidate each, matched in any case and approved
    // in the helper's spelling.
      for (const family of Object.keys(workflows)) {
        const id = workflows[family].get(lower(`${untyped[2]}/${untyped[3]}`));
        if (id) candidates.push({ family, id });
      }
      // A table's Quick Find view is a view too, and takes an overwrite: an overwrite whose name is "quickFind" on a table that
      // declares quickFind might mean it. It is one more candidate: alone, overwrite:<table>/quickFind (that exact name) means it.
      const table = lower(untyped[2]);
      const quickFindToo = verb === 'overwrite' && lower(untyped[3]) === 'quickfind' && declared.quickfind.has(table);
      if (candidates.length + (quickFindToo ? 1 : 0) > 1) {
        const typedKeys = candidates.map((c) => `${verb}:${approvalKey(c.family, c.id)}`);
        if (quickFindToo) typedKeys.push(`overwrite:${approvalKey('quickfind', table)}`);
        problems.push(`'${key}' could approve more than one declared artifact; name the one you mean with its typed key: ${typedKeys.join(' or ')}`);
      } else if (candidates.length === 1 && candidates[0].family === 'dashboard' && !candidates[0].root && verb === 'adopt') {
        problems.push(`'${key}' names the tile ${candidates[0].id} of a declared dashboard, which takes only overwrite:dashboard:${candidates[0].id} (adopt:dashboard:<key> binds the whole dashboard)`);
      } else if (candidates.length === 1 && workflows[candidates[0].family] && workflowVerbProblem(key, verb, candidates[0].family, candidates[0].id)) {
        problems.push(workflowVerbProblem(key, verb, candidates[0].family, candidates[0].id));
      } else if (candidates.length === 1 && (candidates[0].family === 'form' || candidates[0].family === 'dashboard' || workflows[candidates[0].family] || candidates[0].id === wanted)) {
        approve(verb, candidates[0].family, candidates[0].id);
      } else if (quickFindToo && candidates.length === 0 && untyped[3] === 'quickFind') {
        approve(verb, 'quickfind', table);
      } else if (quickFindToo) {
        problems.push(`'${key}' does not name a declared view or chart; to replace the local copy of ${table}'s Quick Find view use overwrite:${approvalKey('quickfind', table)}`);
      } else {
        const others = [declared.form.size ? 'a form' : '', dashboards.size ? 'a dashboard tile' : '', ...Object.keys(workflows).map((f) => (workflows[f].size ? `a ${workflowNoun[f]}` : ''))].filter(Boolean);
        problems.push(`'${key}' approves an artifact the spec does not declare (it would need a view or chart${others.length ? `, or ${others.join(' or ')},` : ''} with reconcile: "declared" keyed ${wanted})`);
      }
      continue;
    }
    // The untyped dashboard, adopt:operations | overwrite:operations | overwrite:ops-board/map: a declared dashboard's key alone, or
    // a tile key the branch above could not read (a dashboard key may hold '.' or '-'), in any case. A declared web resource of the
    // same name makes it ambiguous.
    const bareDashboard = /^(adopt|overwrite):(.+)$/.exec(text);
    const bareTargets = bareDashboard ? dashboardTargets(bareDashboard[2]) : [];
    if (bareTargets.length) {
      const [, verb, idText] = bareDashboard;
      if (bareTargets.length > 1) problems.push(`'${key}' could name the declared dashboard ${bareTargets[0].id} or the tile ${bareTargets[1].id}; give that dashboard a key without '/'`);
      else if (declaredWebResources.has(lower(idText))) problems.push(`'${key}' could approve more than one declared artifact; name the one you mean with its typed key: ${verb}:dashboard:${bareTargets[0].id} or ${verb}:webresource:${idText}`);
      else if (verb === 'adopt' && !bareTargets[0].root) problems.push(`'${key}' names the tile ${bareTargets[0].id} of a declared dashboard, which takes only overwrite:dashboard:${bareTargets[0].id} (adopt:dashboard:<key> binds the whole dashboard)`);
      else approve(verb, 'dashboard', bareTargets[0].id);
      continue;
    }
    // dateTimeBehavior:new_ticket.new_due | isSecured:new_ticket.new_salary | tableFlags:new_ticket
    const m = /^(dateTimeBehavior|isSecured):([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$|^(tableFlags):([A-Za-z0-9_]+)$/.exec(String(key));
    if (!m) { problems.push(`'${key}' is not dateTimeBehavior:<table>.<column>, isSecured:<table>.<column> or tableFlags:<table> (nor adopt:view:<table>/<name>, overwrite:view:<table>/<name>, the same for chart:, adopt:form:<table>/<form type>/<name>, overwrite:form:<table>/<form type>/<name>, adopt:dashboard:<key>, overwrite:dashboard:<key>, overwrite:dashboard:<key>/<tile>, adopt:rule:<table>/<name>, adopt:bpf:<table>/<name>, overwrite:quickfind:<table>, adopt:webresource:<name>, overwrite:webresource:<name>, publish:form:<form id>@<version>, publish:dashboard:<dashboard id>@<version>, publish:view:<view id>@<version>, publish:chart:<chart id>@<version>, publication-risk:table:<table>/<dispatch> or publication-risk:dashboard:<dashboard id>/<dispatch>)`); continue; }
    const kind = m[1] || m[4];
    const table = lower(m[2] || m[5]);
    const entity = ((spec && spec.entities) || []).find((e) => lower(e && e.schemaName) === table);
    const column = m[3] ? (((entity && entity.columns) || []).find((c) => lower(c && c.schemaName) === lower(m[3]))) : null;
    const declares = kind === 'tableFlags' ? !!entity && entity.duplicateDetectionEnabled === false
      : kind === 'isSecured' ? !!column && column.isSecured === false
        : !!column && column.type === 'DateTime' && column.dateTimeBehavior !== undefined;
    if (!declares) {
      const what = kind === 'tableFlags' ? `duplicateDetectionEnabled: false on table ${table}` : kind === 'isSecured' ? `isSecured: false on column ${table}.${lower(m[3])}` : `a dateTimeBehavior on the DateTime column ${table}.${lower(m[3])}`;
      problems.push(`'${key}' consents to a change the spec does not declare (it would need ${what})`);
      continue;
    }
    keys.add(kind === 'tableFlags' ? `tableFlags:${table}` : `${kind}:${table}.${lower(m[3])}`);
  }
  // The grant family is loaded only when a grant key was passed, so an apply that passes none loads exactly the modules it always did,
  // and its answer has no `roleGrants` at all: the answer for a command line without a grant key stays what it was before grant keys.
  const grants = grantTokens.length ? checkGrantTokens(spec, grantTokens) : null;
  if (grants) problems.push(...grants.problems);
  for (const { key, hint } of webResourceHints) {
    const i = problems.findIndex((p) => p.startsWith(`'${key}' `));
    if (i >= 0) problems[i] += ` \u2014 ${hint}`;
  }
  return { keys, adopt, overwrite, webResourceAdopt, webResourceOverwrite, publicationRisk, configurationApprovals: configuration.rowApprovals || new Set(), configurationRetirements: configuration.retire || new Set(), commandStateRows: commandStates.rows, commandStateTables: commandStates.tables, ...(grants ? { roleGrants: grants.approved } : {}), error: problems.length ? `--authorize: ${problems.join('; ')}` : null };
}

return authorizationKeys;
}

return createAuthorizationKeys;
}

/**
 * The caption-sharing note a stop carries (engine/managed/form-caption-sharing.js attachFormCaptionSharing): looked up by that property
 * along the cause chain only - a declared-form or table-publisher halt keeps the managed publication stop as its `cause`, and a retry halt
 * wraps that - never recovered from a message, and at most eight errors deep. Answers the text or null; never throws.
 */
function captionSharingNoteOf(cause) {
  let error = cause;
  for (let depth = 0; depth < 8 && error && typeof error === 'object'; depth += 1) {
    let note;
    try { note = Object.prototype.hasOwnProperty.call(error, 'formCaptionSharingNote') ? error.formCaptionSharingNote : undefined; } catch { note = undefined; }
    if (typeof note === 'string' && note) return note;
    try { error = error.cause; } catch { return null; }
  }
  return null;
}

// What the CLI prints for a failure: the error's message and then, for a halt that carries one, the display-only caption-sharing note
// (a non-enumerable property on the halt or an error it wraps). The note may quote maker form names and
// captions, so it is never part of the message - the message is what buildModelApp's journal persists (build-log.jsonl and
// build-status.json) - and is joined to it here, for the console only, after everything the message says.
const PRINTED_CODES = new Set(['app-name-taken', 'publish-owed', 'pages-publish-failed']);
function haltDisplay(err) {
  const note = captionSharingNoteOf(err);
  const shown = note && err instanceof Error ? new Error(`${err.message}\n${note}`) : err;
  return err && PRINTED_CODES.has(err.code) ? { ok: false, code: err.code, error: shown.message } : shown;
}
// Handed on in a set of its own, as engine/build/apply-rules.js hands on its outcomeRules.
const outcomeWords = Object.freeze({ haltDisplay });

module.exports = {
  canonicalJson,
  approvalKey,
  normalizeGuid,
  authorizationKeysOver,
  captionSharingNoteOf,
  outcomeWords,
};
