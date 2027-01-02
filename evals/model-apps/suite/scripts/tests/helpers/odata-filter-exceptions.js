'use strict';
// Complete filters checked at their builders, fixed selectors, and query pass-throughs that do not interpolate a value.
module.exports = {
  "engine/build/apply-run.js": { why: "Encodes the full filter supplied by the changed-only app lookup.", sites: [
    ["URL","","encodeURIComponent(filter).replace(/'/g,%27)"],
  ] },
  "engine/build/privilege-map.js": { why: "Whole filter encodes each logical-name literal and preserves the recorded query spelling.", sites: [
    ["URL","","encodeURIComponent(tables.map((t)=>LogicalName eq 'odataLit(t)').join( or ))"],
  ] },
  "engine/build/writer/business-process-flows.js": { why: "The process-flow builder quotes both names and supplies a complete SDK filter.", sites: [
    ["SDK","filter:","bpfFilter(flow.name,entityLogical)"],
  ] },
  "engine/build/writer/business-rule-values.js": { why: "The business-rule builder quotes both names for SDK encoding.", sites: [
    ["SDK","filter:","businessRuleFilter(rule.name,lower(rule.entity))"],
  ] },
  "engine/build/writer/business-rules.js": { why: "The business-rule builder quotes both names for SDK encoding.", sites: [
    ["SDK","filter:","businessRuleFilter(name,entityLogical)"],
    ["SDK","filter:","businessRuleFilter(rule.name,entityLogical)"],
    ["SDK","filter:","businessRuleFilter(rule.name,entityLogical)"],
    ["SDK","filter:","businessRuleFilter(rule.name,entityLogical)"],
  ] },
  "engine/build/writer/grant-flows.js": { why: "The complete process-flow filter comes from bpfFilter.", sites: [
    ["SDK","filter:","require(../../features/process-flows/bpf-def.js).bpfFilter(flow,entity)"],
  ] },
  "engine/build/writer/plan.js": { why: "artifactIdentityQuery builds the complete filter with escaped values.", sites: [
    ["SDK","filter:","q.filter"],
  ] },
  "engine/build/writer/security.js": { why: "roleBuClause builds the complete business-unit clause using a GUID.", sites: [
    ["SDK","'","roleBuClause(bu)"],
  ] },
  "engine/build/writer/view-defs.js": { why: "The optional form-type clause uses the numeric FORM_TYPE_CODE table.", sites: [
    ["SDK","'","t!=null? and type eq t:"],
    ["SDK"," and type eq ","t"],
  ] },
  "engine/build/writer/workflow-row-gone.js": { why: "The business-rule builder quotes both names, and the whole filter is encoded.", sites: [
    ["URL","","encodeURIComponent(businessRuleFilter(rule.name,String(rule.entity).toLowerCase()))"],
  ] },
  "engine/data/fix-runner.js": { why: "A reviewed data-fix selector is an entire filter, not a single interpolated literal.", sites: [
    ["SDK","filter:","request.filter"],
  ] },
  "engine/features/app/app-sitemap-dangling.js": { why: "SITEMAP_COMPONENT is the fixed numeric component type.", sites: [
    ["URL","componenttype eq ","SITEMAP_COMPONENT"],
  ] },
  "engine/features/app/app-theme-identity.js": { why: "THEME_SETTING is a fixed setting name.", sites: [
    ["SDK","uniquename eq '","THEME_SETTING"],
  ] },
  "engine/features/app/create-observe.js": { why: "Fixed role template and setting constants, or a numeric component type selected by the create observer.", sites: [
    ["URL"," and componenttype eq ","type"],
    ["URL","_roletemplateid_value eq ","K.ROLE_TEMPLATE"],
    ["URL","uniquename eq '","K.SETTING_NAME"],
    ["URL"," and componenttype eq ","type"],
  ] },
  "engine/features/app/create-resume.js": { why: "The fixed role template GUID and setting name are shared create constants.", sites: [
    ["URL","_roletemplateid_value%20eq%20","K.ROLE_TEMPLATE"],
    ["URL","uniquename%20eq%20'","K.SETTING_NAME"],
  ] },
  "engine/features/app/genpage-backend.js": { why: "Complete OR filters: IDs and names are escaped in the page or app builder before joining.", sites: [
    ["SDK","filter:","chunk.map((id)=>_uxagentprojectid_value eq odataGuid(id)).join( or )"],
    ["SDK","filter:","chunk.map((id)=>uxagentprojectid eq odataGuid(id)).join( or )"],
    ["URL","","filter"],
  ] },
  "engine/features/app/persona-restore.js": { why: "The privilege OR filter checks each GUID; roleBuClause builds the complete business-unit clause.", sites: [
    ["SDK","filter:","shown.map((id)=>privilegeid eq odataGuid(id)).join( or )"],
    ["SDK","'","roleBuClause(bu)"],
  ] },
  "engine/features/app/unfinished-app.js": { why: "The complete filters use the text and GUID helpers before joining the terms.", sites: [
    ["URL","","filter"],
    ["URL","","sent.declared.map((name)=>uniquename eq odataFilterLiteral(name,{preserveSpelling:true})).join( or )"],
    ["URL","","ids.map((id)=>column eq odataGuid(id)).join( or )"],
  ] },
  "engine/features/configuration/configuration-artifacts.js": { why: "A complete duplicate-rule filter is quoted and encoded before URL assembly.", sites: [
    ["URL","","filter"],
  ] },
  "engine/features/configuration/configuration-create-bindings.js": { why: "The field names come from the fixed collection map; the complete component clause uses numeric types.", sites: [
    ["URL","","k.name"],
    ["URL","","k.parentColumn"],
    ["URL","","filter"],
    ["URL","","k.parentColumn"],
    ["SDK","componenttype eq ","t"],
  ] },
  "engine/features/configuration/configuration-create-plan.js": { why: "The field name comes from the fixed collection map, not from an external value.", sites: [
    ["URL","","k.parentColumn"],
  ] },
  "engine/features/configuration/configuration-protected.js": { why: "The field name comes from the fixed collection map, not from an external value.", sites: [
    ["URL","","k.parentColumn"],
  ] },
  "engine/features/configuration/configuration-recovery-run.js": { why: "The field name comes from the fixed collection map, not from an external value.", sites: [
    ["URL","","k.parentColumn"],
  ] },
  "engine/features/dashboards/dashboard-lookup.js": { why: "The dashboard component type is numeric; its OR clause checks each GUID.", sites: [
    ["SDK"," and componenttype eq ","COMPONENT_TYPE.dashboard"],
    ["SDK"," and (","chunk.map((id)=>objectid eq odataGuid(id)).join( or )"],
  ] },
  "engine/features/forms/form-lookup.js": { why: "The optional filter clause uses the numeric form-type table.", sites: [
    ["SDK","'","typeFilter"],
    ["SDK"," and type eq ","typeCode"],
  ] },
  "engine/features/process-flows/bpf-settlement.js": { why: "bpfFilter and bpfBackingFilter escape names in the complete SDK filter.", sites: [
    ["SDK","filter:","bpfFilter(flow.name,table)"],
    ["SDK","filter:","bpfBackingFilter(backing)"],
  ] },
  "engine/features/process-flows/rule-settlement.js": { why: "businessRuleFilter escapes names in the complete SDK filter.", sites: [
    ["SDK","filter:","businessRuleFilter(rule.name,table)"],
    ["SDK","filter:","businessRuleFilter(rule.name,table)"],
  ] },
  "engine/features/tables/download-column-options.js": { why: "namedColumns builds the complete filter using odataFilterLiteral for each name.", sites: [
    ["URL","","named"],
  ] },
  "engine/features/tables/field-security.js": { why: "ASSIGNEES supplies the fixed principal column, not a value.", sites: [
    ["URL","","a.key"],
  ] },
  "engine/features/tables/lookup-labels.js": { why: "The complete filter uses odataFilterLiteral for each requested column.", sites: [
    ["URL","","filter"],
  ] },
  "engine/features/tables/keyed-sample-rows.js": { why: "A complete OR filter, which uses odataGuid for each id; and a pattern that recognises the SDK's own lookup by its key column, which constructs no request.", sites: [
    ["URL","","encodeURIComponent(ids.slice(from,from+IDS_TO_A_READ).map((id)=>own.id eq odataGuid(id)).join( or ))"],
      ["URL","","lower(group.matchOn)"],
  ] },
  "engine/features/tables/sample-row-reads.js": { why: "A complete OR filter, which encodes each sample key term using odataLit.", sites: [
    ["URL","","filter"],
  ] },
  "engine/features/tables/unkeyed-sample-rows.js": { why: "Complete OR filters: the key columns' uses odataFilterLiteral for each name; the sample rows' uses odataGuid for each id.", sites: [
    ["URL","","ids.slice(from,from+size).map((id)=>column eq odataGuid(id)).join( or )"],
    ["URL","","columns.map((c)=>LogicalName eq odataFilterLiteral(c,{preserveSpelling:true})).join( or )"],
  ] },
  "engine/gates/theme-read.js": { why: "Parsed filter metadata: this property does not construct a request.", sites: [
    ["SDK","filter:","filter||"],
  ] },
  "engine/managed/app-components.js": { why: "Complete filters prove component GUIDs first; the component type is a fixed numeric selector.", sites: [
    ["URL","","filter"],
    ["URL"," and componenttype eq ","componentType"],
    ["URL","","filter"],
    ["URL","","filter"],
    ["URL","","filter"],
    ["SDK"," and componenttype eq ","componentType"],
  ] },
  "engine/managed/membership.js": { why: "The OR clause only uses checked integer solution component types.", sites: [
    ["SDK"," and (","asked.map((type)=>componenttype eq type).join( or )"],
    ["SDK","componenttype eq ","type"],
  ] },
  "engine/managed/stable-view-refusal.js": { why: "Both names are quoted before encoding the complete filter once.", sites: [
    ["URL","","encodeURIComponent(returnedtypecode eq 'odataLit(intent.entity)' and name eq 'odataLit(intent.name)')"],
  ] },
  "engine/managed/table-publish.js": { why: "The filter builder URL-encodes each quoted table name before joining the terms.", sites: [
    ["URL","","filter"],
  ] },
  "engine/read/app-inventory.js": { why: "Complete table, column and shell-definition clauses use the boundary helpers; shell setting keys come from constants.", sites: [
    ["SDK","ismanaged eq false and (","onTables"],
    ["SDK","filter:","Object.keys(SHELL_SETTINGS).map((n)=>uniquename eq 'odataLit(n)').join( or )"],
    ["SDK"," and (","defFilter"],
    ["SDK","' and (","columns"],
  ] },
  "engine/read/custom-apis.js": { why: "The complete Custom API filter quotes binding names before URL assembly.", sites: [
    ["URL","","filter"],
  ] },
  "engine/teardown/apply.js": { why: "roleBuClause and bpfFilter build complete predicates with checked values.", sites: [
    ["SDK","'","roleBuClause(bu)"],
    ["SDK","filter:","bpfFilter(target.name,target.entity)"],
  ] },
  "engine/teardown/guarded.js": { why: "The ID column comes from the fixed teardown route.", sites: [
    ["URL","","idField"],
  ] },
  "engine/transport/app-find-reads.js": { why: "A display name is sent as it is spelled: quotes doubled and all of it encoded, without the trim of odataFilterLiteral.", sites: [
    ["URL","uniquename eq ","spelled(reference)"],
    ["URL","name eq ","spelled(reference)"],
  ] },
  "engine/transport/teardown-inventory-reads.js": { why: "One table of fixed lists makes every filter: a name goes quoted with its quotes doubled, an id through odataGuid, and the whole filter is encoded.", sites: [
    ["SDK","componenttype eq ","TYPE.sitemap"],
    ["SDK"," eq ","literal(value,ids)"],
    ["URL","","encodeURIComponent(filterOf(list,values,one))"],
    ["URL","","encodeURIComponent(ROLE_USEodataGuid(id)))"],
  ] },
  "engine/verify/dashboard-checks.js": { why: "The ID column is selected from the fixed dashboard records map.", sites: [
    ["SDK","","idColumn"],
  ] },
  "engine/verify/managed-checks.js": { why: "The ID column is selected from the fixed managed feature map.", sites: [
    ["SDK","","t[1]"],
  ] },
  "engine/verify/process-flow-checks.js": { why: "Complete filters from the shared flow and rule builders escape the names.", sites: [
    ["SDK","filter:","businessRuleFilter(rule.name,entityLogical)"],
    ["SDK","filter:","bpfFilter(flow.name,entityLogical)"],
  ] },
  "engine/verify/security-checks.js": { why: "roleBuClause and bpfFilter produce complete, checked clauses.", sites: [
    ["SDK","'","roleBuClause(bu)"],
    ["SDK","'","roleBuClause(bu)"],
    ["SDK","filter:","bpfFilter(f.name,String(f.entity).toLowerCase())"],
    ["SDK","'","roleBuClause(bu)"],
  ] },
  "scripts/data-fix.js": { why: "The operator's complete filter goes to the reviewed data-fix planner, not through a name slot.", sites: [
    ["SDK","filter:","flags.filter"],
  ] },
  "scripts/host/app-theme-reads.js": { why: "Parsed URL metadata for the theme gate; this property does not construct a request.", sites: [
    ["SDK","filter:","parsed.searchParams.get($filter)"],
  ] },
  "scripts/smoke-eval.js": { why: "The smoke read encodes the complete filter supplied by the SDK reader.", sites: [
    ["URL","","flt"],
  ] },
};
