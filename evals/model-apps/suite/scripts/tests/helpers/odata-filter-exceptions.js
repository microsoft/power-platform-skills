'use strict';
// Existing filter expressions with their reason. Match shape and occurrences, not a whole file or a movable line number.
module.exports = {
  "engine/build/apply-run.js": { why: "Encodes a complete code-built filter before appending it to the URL.", sites: [
    ["URL","","encodeURIComponent(filter).replace(/'/g,%27)"],
  ] },
  "engine/build/privilege-map.js": { why: "Logical names are checked before the existing whole-filter encoder runs.", sites: [
    ["URL","","encodeURIComponent(tables.map((t)=>LogicalName eq 't').join( or ))"],
  ] },
  "engine/build/writer/business-process-flows.js": { why: "Flow IDs come from the app's resolved or saved flow; bpfFilter composes a complete SDK filter.", sites: [
    ["SDK","workflowid eq ","flowId"],
    ["SDK","workflowid eq ","out.id"],
    ["SDK","filter:","bpfFilter(flow.name,entityLogical)"],
  ] },
  "engine/build/writer/business-rules.js": { why: "The shared business-rule builder quotes the names for SDK encoding.", sites: [
    ["SDK","filter:","businessRuleFilter(name,entityLogical)"],
    ["SDK","filter:","businessRuleFilter(rule.name,entityLogical)"],
    ["SDK","filter:","businessRuleFilter(rule.name,entityLogical)"],
    ["SDK","filter:","businessRuleFilter(rule.name,entityLogical)"],
  ] },
  "engine/build/writer/grant-flows.js": { why: "The flow builder and lookup use existing flow-identity and SDK filter conventions.", sites: [
    ["SDK","filter:","require(../../features/process-flows/bpf-def.js).bpfFilter(flow,entity)"],
    ["SDK","workflowid eq ","lower(workflowId)"],
  ] },
  "engine/build/writer/plan.js": { why: "Passes through the SDK's already constructed plan-query options.", sites: [
    ["SDK","filter:","q.filter"],
  ] },
  "engine/build/writer/run-form-reconcile.js": { why: "A saved-form sibling identity, emitted by the existing form reconciliation path.", sites: [
    ["SDK","formid eq ","siblingId"],
  ] },
  "engine/build/writer/security.js": { why: "App Spec checks the pinned role ID; the name is OData-escaped and the business-unit clause is built separately.", sites: [
    ["SDK","roleid eq ","grant.roleId"],
    ["SDK","name eq '","String(name).replace(/'/g,'')"],
    ["SDK","'","roleBuClause(bu)"],
  ] },
  "engine/build/writer/view-defs.js": { why: "The existing verify route constructs these SDK options from selected table/view/chart/form definitions and constant types.", sites: [
    ["SDK","returnedtypecode eq '","entity"],
    ["SDK","' and name eq '","name"],
    ["SDK","primaryentitytypecode eq '","entity"],
    ["SDK","' and name eq '","name"],
    ["SDK","objecttypecode eq '","entity"],
    ["SDK","' and name eq '","name"],
    ["SDK","'","t!=null? and type eq t:"],
  ] },
  "engine/data/fix-runner.js": { why: "The reviewed data-fix selector is an entire filter, not a single interpolated literal.", sites: [
    ["SDK","filter:","request.filter"],
  ] },
  "engine/features/app/app-pin-recovery.js": { why: "The layer reader already proves the app-layer GUID.", sites: [
    ["URL","_appmoduleidunique_value eq ","layer.appModuleIdUnique"],
  ] },
  "engine/features/app/app-sitemap-dangling.js": { why: "App and sitemap identities are checked on the dangling-sitemap route; the component type is constant.", sites: [
    ["URL","sitemapid eq ","id"],
    ["URL","sitemapid eq ","id"],
    ["URL","componenttype eq ","SITEMAP_COMPONENT"],
    ["URL"," and objectid eq ","sitemapId"],
    ["URL","appmoduleidunique eq ","layer"],
    ["URL","appmoduleid eq ","appId"],
    ["URL","appmoduleid eq ","appId"],
  ] },
  "engine/features/app/create-observe.js": { why: "The create record and its answer readers check its IDs; other pieces are fixed setting and component constants.", sites: [
    ["URL","appmoduleid eq ","m.app.id"],
    ["URL","sitemapid eq ","m.sitemap.id"],
    ["URL","_appmoduleidunique_value eq ","layer"],
    ["URL"," and componenttype eq ","type"],
    ["URL","_roletemplateid_value eq ","K.ROLE_TEMPLATE"],
    ["URL","uniquename eq '","K.SETTING_NAME"],
    ["URL","_parentappmoduleid_value eq ","m.app.id"],
    ["URL"," and _settingdefinitionid_value eq ","definitionId"],
    ["URL","_solutionid_value eq ","m.solution.id"],
    ["URL"," and componenttype eq ","type"],
    ["URL"," and objectid eq ","id"],
  ] },
  "engine/features/app/create-resume.js": { why: "The recovery record and binding checks own the IDs; the setting and role-template names are constants.", sites: [
    ["URL","_roletemplateid_value%20eq%20","K.ROLE_TEMPLATE"],
    ["URL","uniquename%20eq%20'","K.SETTING_NAME"],
    ["URL","_parentappmoduleid_value%20eq%20","m.app.id"],
    ["URL","%20and%20_settingdefinitionid_value%20eq%20","b.definitionId"],
  ] },
  "engine/features/app/genpage-backend.js": { why: "Existing page and app readers compose filters from selected IDs; some in-process readers also use synthetic IDs.", sites: [
    ["SDK","_uxagentprojectid_value eq ","id"],
    ["URL","_uxagentprojectid_value eq ","id"],
    ["SDK","appmoduleid eq ","String(appId).toLowerCase()"],
    ["SDK","filter:","chunk.map((id)=>_uxagentprojectid_value eq id).join( or )"],
    ["SDK","filter:","chunk.map((id)=>uxagentprojectid eq id).join( or )"],
    ["URL","appmoduleid eq ","id"],
    ["URL","","filter"],
  ] },
  "engine/features/app/persona-restore.js": { why: "Privilege and role reads use resolved IDs, and roleBuClause emits the complete business-unit clause.", sites: [
    ["SDK","filter:","shown.map((id)=>privilegeid eq id).join( or )"],
    ["SDK","'","roleBuClause(bu)"],
    ["SDK","roleid eq ","roleId"],
  ] },
  "engine/features/app/sitemap-pages.js": { why: "The sitemap ID is checked once before branching between the saved and published reads.", sites: [
    ["URL","sitemapid eq ","id"],
    ["SDK","sitemapid eq ","id"],
    ["SDK","sitemapid eq ","id"],
  ] },
  "engine/features/app/unfinished-app.js": { why: "The saved-layer helper receives a complete filter from its callers, including the proved navigation IDs.", sites: [
    ["URL","","filter"],
  ] },
  "engine/features/app/unpublished-views.js": { why: "The published-layer reader receives an app ID selected by the page finishing route.", sites: [
    ["SDK","appmoduleid eq ","appId"],
  ] },
  "engine/features/configuration/configuration-artifacts.js": { why: "The builder constructs the full duplicate-rule filter before the request.", sites: [
    ["URL","","filter"],
  ] },
  "engine/features/configuration/configuration-create-bindings.js": { why: "The binding recorder composes its filters from known collection columns, existing quoted helpers and bound IDs.", sites: [
    ["URL","","k.name"],
    ["URL"," eq ","lit(name)"],
    ["URL","","k.parentColumn"],
    ["URL"," eq ","row.parentId"],
    ["URL","uniquename eq ","lit(planned.solution)"],
    ["URL","","filter"],
    ["URL","","k.parentColumn"],
    ["URL"," eq ","rootId"],
  ] },
  "engine/features/configuration/configuration-create-plan.js": { why: "The reviewed create plan selects fixed columns and its recorded root identity.", sites: [
    ["URL","","k.parentColumn"],
    ["URL"," eq ","id"],
  ] },
  "engine/features/configuration/configuration-protected.js": { why: "The protected record reader selects fixed columns and its recorded root identity.", sites: [
    ["URL","","k.parentColumn"],
    ["URL"," eq ","id"],
  ] },
  "engine/features/configuration/configuration-recovery-run.js": { why: "The recovery reader selects fixed columns and its journaled root identity.", sites: [
    ["URL","","k.parentColumn"],
    ["URL"," eq ","rootId"],
  ] },
  "engine/features/dashboards/dashboard-lookup.js": { why: "Solution and chunk IDs are checked before the first membership query, the pin has its own check, and the dashboard type is constant.", sites: [
    ["SDK","_solutionid_value eq ","solutionId"],
    ["SDK"," and componenttype eq ","COMPONENT_TYPE.dashboard"],
    ["SDK"," and (","chunk.map((id)=>objectid eq id).join( or )"],
    ["SDK","formid eq ","id"],
  ] },
  "engine/features/forms/declared-form-io.js": { why: "The existing form reader doubles quotes and the SDK encodes the complete filter.", sites: [
    ["SDK","name eq '","String(name).replace(/'/g,'')"],
  ] },
  "engine/features/forms/form-lookup.js": { why: "The pinned form ID is validated by the App Spec; the remainder is a fixed form-type clause.", sites: [
    ["SDK","formid eq ","def.formId"],
    ["SDK","'","typeFilter"],
  ] },
  "engine/features/process-flows/bpf-settlement.js": { why: "The shared process-flow builders quote the names for SDK encoding.", sites: [
    ["SDK","filter:","bpfFilter(flow.name,table)"],
    ["SDK","filter:","bpfBackingFilter(backing)"],
  ] },
  "engine/features/process-flows/rule-settlement.js": { why: "The shared business-rule builder quotes the names for SDK encoding.", sites: [
    ["SDK","filter:","businessRuleFilter(rule.name,table)"],
    ["SDK","filter:","businessRuleFilter(rule.name,table)"],
  ] },
  "engine/features/process-flows/workflow-drive.js": { why: "The workflow writer supplies its own workflow ID to the existing SDK lookup.", sites: [
    ["SDK","workflowid eq ","id"],
  ] },
  "engine/features/solution/provision.js": { why: "The solution flow uses the default publisher ID from the organization read.", sites: [
    ["SDK","publisherid eq ","defaultPublisherId"],
  ] },
  "engine/features/tables/download-column-options.js": { why: "The typed-column reader builds and encodes its complete name filter upstream.", sites: [
    ["URL","","named"],
  ] },
  "engine/features/tables/field-security.js": { why: "The permissions reader uses the selected profile ID; ASSIGNEES supplies the fixed principal column.", sites: [
    ["URL","_fieldsecurityprofileid_value eq ","id"],
    ["URL","","a.key"],
  ] },
  "engine/features/tables/lookup-labels.js": { why: "The label reader builds the complete logical-name filter upstream.", sites: [
    ["URL","","filter"],
  ] },
  "engine/features/tables/unkeyed-sample-rows.js": { why: "The sample-row reader constructs its key filter before URL assembly.", sites: [
    ["URL","","filter"],
  ] },
  "engine/features/views/ordinary-view-proof.js": { why: "The view read-back uses the identity already bound to the view create.", sites: [
    ["URL","savedqueryid%20eq%20","id"],
    ["URL","savedqueryid%20eq%20","id"],
  ] },
  "engine/gates/theme-read.js": { why: "Parsed filter metadata for the read gate; this property does not construct a request.", sites: [
    ["SDK","filter:","filter||"],
  ] },
  "engine/managed/app-components.js": { why: "The component readers rely on requireGuid and build their OR predicates upstream; the component type is selected from the code's table.", sites: [
    ["URL","","filter"],
    ["URL","appmoduleid eq ","requireGuid(appId,app id)"],
    ["URL","_appmoduleidunique_value eq ","requireGuid(parent,app layer id)"],
    ["URL"," and componenttype eq ","componentType"],
    ["URL","","filter"],
    ["URL","","filter"],
    ["URL","","filter"],
  ] },
  "engine/managed/membership.js": { why: "The membership reader receives the resolved solution identity and filters component types from its supported list.", sites: [
    ["SDK","_solutionid_value eq ","solutionId"],
    ["SDK"," and (","asked.map((type)=>componenttype eq type).join( or )"],
  ] },
  "engine/managed/stable-view-refusal.js": { why: "Quotes both names and encodes the entire filter before assembling the URL.", sites: [
    ["URL","","encodeURIComponent(returnedtypecode eq q(intent.entity) and name eq q(intent.name))"],
  ] },
  "engine/managed/table-publish.js": { why: "The publication reader constructs its complete artifact-identity filter upstream.", sites: [
    ["URL","","filter"],
  ] },
  "engine/operations/app-read.js": { why: "The CLI and operation contracts check the chosen app identity before the SDK lookup.", sites: [
    ["SDK","appmoduleid eq ","appId"],
  ] },
  "engine/read/app-assets.js": { why: "The web resource reader quotes the name for SDK encoding; the membership reader passes the selected app identity.", sites: [
    ["SDK","name eq '","String(name).replace(/'/g,'')"],
    ["SDK","objectid eq ","appId"],
  ] },
  "engine/read/app-identity.js": { why: "These app identity options already double quotes before SDK query encoding.", sites: [
    ["SDK","uniquename eq '","esc"],
    ["SDK","name eq '","esc"],
  ] },
  "engine/read/app-inventory.js": { why: "The inventory combines established table/solution predicates; shell setting keys come from constants and its definition IDs are checked upstream.", sites: [
    ["SDK","ismanaged eq false and (","onTables"],
    ["SDK","filter:","Object.keys(SHELL_SETTINGS).map((n)=>uniquename eq 'n').join( or )"],
    ["SDK"," and (","defFilter"],
    ["SDK","uniquename eq '","esc"],
    ["SDK","_solutionid_value eq ","solId"],
    ["SDK","_solutionid_value eq ","solId"],
    ["SDK","_solutionid_value eq ","solId"],
    ["SDK","entityname eq '","esc(table)"],
    ["SDK","' and (","columns"],
  ] },
  "engine/read/app-pages.js": { why: "The page manifest name is quoted for SDK encoding.", sites: [
    ["SDK","name eq '","manifestResourceName(appUnique).replace(/'/g,'')"],
  ] },
  "engine/read/custom-apis.js": { why: "The Custom API reader builds the full filter from eligible binding names upstream.", sites: [
    ["URL","","filter"],
  ] },
  "engine/read/dashboards.js": { why: "The download reader uses the IDs from the selected dashboard rows.", sites: [
    ["SDK","formid eq ","id"],
  ] },
  "engine/teardown/apply.js": { why: "The role clause and flow filter are built separately; teardown uses resolved artifact identities.", sites: [
    ["SDK","name eq '","odataStr(target.name)"],
    ["SDK","'","roleBuClause(bu)"],
    ["SDK","appmoduleroles_association/any(x:x/roleid eq ","id"],
    ["SDK","appmoduleroles_association/any(x:x/roleid eq ","id"],
    ["SDK","filter:","bpfFilter(target.name,target.entity)"],
    ["SDK","workflowid eq ","item.id"],
  ] },
  "engine/teardown/guarded.js": { why: "The guarded teardown selects its own fixed ID columns and bound item identity.", sites: [
    ["URL","","idField"],
    ["URL"," eq ","item.id"],
    ["SDK","roleid eq ","item.id"],
  ] },
  "engine/verify/binding-identity.js": { why: "The binding reader uses the form ID held by its resolved identity.", sites: [
    ["SDK","formid eq ","who.id"],
  ] },
  "engine/verify/chart-checks.js": { why: "The verify path uses its bound chart ID and lower-case App Spec entity name.", sites: [
    ["SDK","savedqueryvisualizationid eq ","bound.id"],
    ["SDK","primaryentitytypecode eq '","entity"],
  ] },
  "engine/verify/dashboard-checks.js": { why: "The lookup column is chosen from known dashboard kinds; this SDK lookup uses the ID from the dashboard item.", sites: [
    ["SDK","","idColumn"],
    ["SDK"," eq ","id"],
  ] },
  "engine/verify/managed-checks.js": { why: "The managed check selects its own fixed ID column and the resolved item's root identity.", sites: [
    ["SDK","","t[1]"],
    ["SDK"," eq ","g.root.id"],
  ] },
  "engine/verify/process-flow-checks.js": { why: "The process-flow checks use the bound ID and the shared complete filter builders.", sites: [
    ["SDK","workflowid eq ","bound.id"],
    ["SDK","filter:","businessRuleFilter(rule.name,entityLogical)"],
    ["SDK","filter:","bpfFilter(flow.name,entityLogical)"],
  ] },
  "engine/verify/security-checks.js": { why: "The role and process-flow checks use bound identities and the existing complete filter builders.", sites: [
    ["SDK","'","roleBuClause(bu)"],
    ["SDK","roleid eq ","g.roleId"],
    ["SDK","'","roleBuClause(bu)"],
    ["SDK","workflowid eq ","boundFlow.id"],
    ["SDK","filter:","bpfFilter(f.name,String(f.entity).toLowerCase())"],
    ["SDK","'","roleBuClause(bu)"],
  ] },
  "engine/verify/subgrid-checks.js": { why: "The named subgrid view has already been resolved to an identity.", sites: [
    ["SDK","savedqueryid eq ","who.id"],
  ] },
  "engine/verify/verify-reader.js": { why: "Verify readers use resolved app, role, form and dashboard identities; old in-process test seams also supply synthetic IDs.", sites: [
    ["SDK","sitemapid eq ","smId"],
    ["SDK","roleid eq ","roleId"],
    ["SDK","formid eq ","formId"],
    ["SDK","formid eq ","formId"],
    ["SDK","formid eq ","formId"],
    ["SDK","formid eq ","dashboardId"],
  ] },
  "engine/verify/view-checks.js": { why: "The SDK receives the resolved view identity or App Spec entity name before encoding.", sites: [
    ["SDK","savedqueryid eq ","who.id"],
    ["SDK","returnedtypecode eq '","String(v.entity).toLowerCase()"],
    ["SDK","savedqueryid eq ","mem.preferred"],
  ] },
  "scripts/data-fix.js": { why: "Passes the operator's complete filter to the reviewed data-fix planner, not one literal.", sites: [
    ["SDK","filter:","flags.filter"],
  ] },
  "scripts/host/app-theme-reads.js": { why: "Parsed filter metadata for the theme gate; this property does not construct a request.", sites: [
    ["SDK","filter:","parsed.searchParams.get($filter)"],
  ] },
  "scripts/smoke-eval.js": { why: "The smoke script uses its own test selectors and passes a complete filter to the legacy raw reader.", sites: [
    ["SDK","returnedtypecode eq '","ent"],
    ["URL","","flt"],
    ["URL","_appmoduleidunique_value eq ","unique"],
  ] },
};
