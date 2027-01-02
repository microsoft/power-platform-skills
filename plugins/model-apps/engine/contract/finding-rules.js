'use strict';
// What a hosted engine says of each rule a finding of the spec's gates names (spec-shape.js tag): what is wrong, and what to do about it. The gates' own
// words quote the spec, so they stay in the engine; these are fixed, and the finding's `path` says where. A rule both gates check has one text here.
//
// The rules the gates do not name yet are answered with GENERAL and the entry they are about; the evaluation suite lists them (finding-text.test.js).

const { createFindingTrace } = require('./finding-trace.js');

const KEY_UNKNOWN = 'The build does not read this property, so what it says would be lost. Correct its spelling, or take it out.';
const version = (what, number) => `Older plugin versions ignore ${what}. Set minimumPluginVersion to "${number}" or a later version, so that such a version refuses the spec.`;
const COLUMN_NAME = 'the column\'s schemaName, in the table\'s columns[] or its primaryAttribute';
const SAMPLE_KEY = 'Give every row its own value in the primary name column, or in a single-column alternate key on a text column. Values that differ only in letter case, accents or trailing spaces count as the same.';
const RELATIONSHIP = 'Add a relationship of type "OneToMany" to relationships[], with the parent table as referenced, the child table as referencing, and a lookup';

const RULES = Object.freeze({
  'document.form': 'The App Spec is not an object. Write it as one JSON object, with solution, app and entities.',
  'shape.list': 'This has to be a list. Write it as an array, with one entry or none if need be.',
  'shape.entry': 'This entry is empty or null. Write it as an object, or take it out of the list.',

  'plugin-version.form': 'minimumPluginVersion is not a version number. Write it as text of three numbers with dots, such as "2.21.0".',
  'plugin-version.unreadable': 'The spec asks for a minimum plugin version, and this engine\'s own version is not known. This is no fault of the spec: leave it as it is, and tell the operator of the service.',
  'plugin-version.too-old': 'The spec asks for a later plugin version than this engine has. Do not lower minimumPluginVersion while the spec uses what that version added: take those parts out first, or use an engine of that version.',
  'plugin-version.app-membership': version('app.tables and app.mainForms', '2.13.0'),
  'plugin-version.app-membership-update': version('app.mainFormsOnUpdate and app.pinDeclaredArtifacts', '2.21.0'),
  'plugin-version.app-theme': version('app.theme', '2.21.0'),
  'plugin-version.create-identity': version('createIdentity', '2.21.0'),
  'plugin-version.configuration-identity': version('configurationIdentity', '2.23.0'),
  'plugin-version.managed': version('reconcile: "declared", a view\'s viewId or linkEntities, a chart\'s title, a command\'s key or rowId, and quickFind', '2.21.0'),
  'identity.value': 'This takes one value only. Write "stable-v1", or leave the property out.',

  'solution.name-missing': 'The solution has no unique name. Give solution.uniqueName: letters, digits and underscores, starting with a letter.',
  'solution.prefix-missing': 'The solution has no publisher prefix. Give solution.publisherPrefix: 2 to 8 lower-case letters or digits, starting with a letter.',
  'app.name-missing': 'The app has no name. Give app.name, the name people see.',
  'app.flag': 'This switch has to be true or false, without quotes. Correct it, or leave it out.',
  'app-tables.value': 'app.tables has to be a list of table names. Write each as the table\'s logical name in quotes, and leave no blank entry.',
  'main-forms.table-unknown': 'app.mainForms lists forms for a table that is not in the app\'s navigation. Add an entry for the table to appShell, or take the table out of app.mainForms.',
  'main-forms.value': 'This has to be a list with at least one name of a Main form. Name the forms, or take the table out of app.mainForms so that the app offers all its forms.',

  'label.missing': 'A label that is required is missing here. Give it a text, or a text for each language.',
  'label.form': 'A label here is neither a text nor a set of texts by language. Write plain text, or an object whose keys are language codes, such as { "1033": "Name" }.',
  'label.language-code': 'This language code is out of range. Use a Windows language code (LCID), such as 1033 for English.',
  'label.empty': 'The label for this language is empty. Give it a text, or take the language out.',
  'label.base-language-missing': 'The label has no text for the spec\'s own language (languageCode), which is what most people would see. Add one for that language.',
  'description.text': 'A description has to be text. Put it in quotes, or leave it out.',
  'choice-label.repeated': 'Two options of this choice have the same label in some language, so a row or a filter that names it means the first of them. Give each option labels of its own.',
  'icon-description.text': 'The icon\'s description is empty or not text. Say in words what the picture shows, such as "a briefcase".',
  'icon-description.token': 'The icon\'s description looks like the name of an icon. Say in words what the picture is to show, such as "a clipboard with a check mark".',
  'icon-description.missing': 'The table has an icon and nothing that says what it shows. Add iconDescription, such as "a briefcase", so that the maker can agree to it.',
  'icon.web-resource-undeclared': 'The icon is a web resource that the spec does not declare, so it shows only where that is there already. Declare it in webResources[], or use a built-in icon.',
  'reference.table-form': 'The name of a table is missing here, or is not text. Write the table\'s schemaName in quotes.',

  'entities.none': 'The spec has no table and nothing in its navigation. Add a table to entities[], or an entry to appShell for a page, a dashboard or a web address.',
  'entity.key-unknown': KEY_UNKNOWN,
  'entity.name': 'The table has no valid schemaName. Give it one as text: the publisher prefix, an underscore and a name of letters and digits.',
  'entity.name-repeated': 'Two tables have the same schemaName. Rename one, or make them one table.',
  'entity.prefix': 'The table\'s schemaName does not start with the solution\'s publisher prefix. Start it with the prefix and an underscore, unless the table is there already (existing: true).',
  'entity.primary-name': 'The table has no complete primaryAttribute, the column its rows are named by. Give it a schemaName and a displayName.',
  'entity.primary-name-length': 'The length of the primary name column is not valid. Set maxLength to a whole number from 1 to 850, or leave it out.',
  'entity.plural-missing': 'The table\'s name is given by language and its plural is missing. Add pluralName, with a text for the same languages.',
  'entity.no-access': 'One or more of the new tables here have no access declared, so people with an existing role cannot use them. Add a roleGrants[] entry for each role that needs a table, or give a persona\'s job the privileges.',
  'column.name-missing': 'The column has no schemaName. Give it one: the publisher prefix, an underscore and a name of letters and digits.',
  'column.type-unknown': 'The type of the column is not one the build knows. Use Text, Memo, Integer, BigInt, Decimal, Double, Money, Boolean, DateTime, Choice, MultiChoice, Customer, AutoNumber, File or Image. For a lookup, declare a relationship.',
  'column.auto-number-format': 'The format of the auto-number column is not usable. Give autoNumberFormat a text with a number in it, such as "TASK-{SEQNUM:5}", or make it a Text column.',
  'column.required-value': 'The value of "required" is not one the build knows. Write true (required), false (not required), both without quotes, or "recommended".',
  'column.options-missing': 'The choice column has no options. List them in options[], or name a shared choice in globalChoice.',
  'column.options-many': 'The choice column has very many options. A table of their own with a relationship to it is easier to keep.',
  'column.formula-missing': 'The column is calculated and has no formula, so it stays empty. Give it a formula, or make it an ordinary column.',
  'key.name-missing': 'The alternate key has no schemaName. Give it one that starts with the publisher prefix and an underscore.',
  'key.column-unknown': `The alternate key names a column the table does not have. Name ${COLUMN_NAME}, or add the column.`,

  'relationship.table-unknown': 'The relationship is with a table that entities[] does not declare. Name a declared table, or add the table.',
  'relationship.parent-undeclared': 'The parent table of the relationship is not in entities[]. That is right for a table that is there already, such as account or systemuser; else correct the name, or add the table.',
  'relationship.lookup-missing': 'The relationship has no lookup column. Add lookup with a schemaName and a displayName: it is the column the child table gets.',
  'relationship.prefix': 'The relationship\'s schemaName does not start with the solution\'s publisher prefix, which Dataverse refuses. Correct it, or leave it out to have one made.',
  'relationship.prefix-existing': 'The relationship has another publisher\'s prefix, so a build can use it only where it is there already. For a new environment, leave schemaName and "existing" out.',

  'web-resource.name-missing': 'The web resource has no name. Give it one that starts with the publisher prefix and an underscore.',
  'web-resource.type': 'The type of the web resource is not one the build knows. Use js, html, css, xml, png, jpg, gif, xsl, ico, svg or resx.',
  'web-resource.content-missing': 'The web resource has no content. Give it as content (text) or contentBase64 (binary).',
  'web-resource.content-path': 'contentPath has to be a path inside the app\'s folder, with no "..", drive or leading slash. Correct it, or give the content itself as content or contentBase64.',
  'web-resource.script-name': 'The web resource is a script and its name does not end in ".js". Add that to the name, and wherever the name is used.',

  'form.table-unknown': 'The form is of a table that entities[] does not declare. Name a declared table\'s schemaName as it is written there, or add the table.',
  'form.type': 'The type of the form is not known. Set formType to "Main", "QuickCreate" or "QuickView", or leave it out for a Main form.',
  'form.layout': 'The form\'s layout has to be "auto" or "explicit". Correct it, or leave it out.',
  'form.id': 'formId is not a valid id. Leave it out, unless it was taken from the deployed form.',
  'form.subgrids-place': 'Only a Main form can hold sub-grids. Move them to a Main form of the table, or change this form\'s type.',
  'form.quick-view-unplaced': 'No form shows this quick view form. Add an entry to quickViews[] of a form of the related table, with its lookup and this form\'s name.',
  'form.no-tabs': 'The form has an explicit layout and no tabs. Add a tab with a section that lists fields, or set layout to "auto".',
  'form.key-unknown': KEY_UNKNOWN,
  'form.part-name-repeated': 'Two tabs or two sections of the form have the same name, and a build finds them by it. Give each a name of its own; one without a name is given one by its position.',
  'form.tab-empty': 'The tab has no section, so nothing in it is shown. Add a section that lists fields, or take the tab out.',
  'form.section-fields': 'The fields of the section have to be a list of column names. Write them as an array.',
  'form.field-option-unknown': `${KEY_UNKNOWN} A field takes readOnly, hidden, after, colspan and rowspan.`,
  'form.field-option-refused': 'The options are of a column Dataverse does not take on a Quick Create form, so the automatic layout leaves it out and they do nothing. Put them on the Main form.',
  'form.field-flag': 'This switch of a field has to be true or false, without quotes. Correct it, or leave it out.',
  'form.field-flag-false': 'A build only ever turns this on, so false would do nothing. Leave it out; to turn it off on a form that is there, change the form in the maker portal.',
  'form.anchor-cycle': 'Fields of the form are each placed after another in a circle, so there is no order. Take "after" out of one of them.',
  'form.file-column-left-out': 'Dataverse does not take a File column on a Quick Create form, so the automatic layout leaves it out. Nothing to do: users add the file on the Main form, once the row is saved.',
  'form.file-column': 'The field is a File column, and Dataverse does not take one on a Quick Create form, so a build would stop at this form, after the tables. Take it out of this form and put it on the Main form.',
  'form.prune': 'prune has to be true or false, without quotes. Correct it, or leave it out.',
  'form.prune-auto': 'prune: false does nothing on a form with an automatic layout, which never removes a field. Leave it out.',
  'form-order.value': 'mainFormOrder has to be a list with at least one name of a Main form in forms[]. Correct it, or leave it out.',
  'subgrid.table-unknown': 'The sub-grid shows a table that entities[] does not declare. Name a declared table, or add the table.',
  'subgrid.no-relationship': `The sub-grid shows a table that has no relationship to the form's own. ${RELATIONSHIP}, or take the sub-grid out.`,

  'view.table-unknown': 'The view is of a table that entities[] does not declare. Name a declared table\'s schemaName as it is written there, or add the table.',
  'view.column-form': `The name of a column is missing here, or is not text. Write ${COLUMN_NAME}, in quotes.`,
  'view.default-merged': 'The view has the name of the table\'s own default view, so it changes that one and adds none. Give it another name if it is to be a view of its own.',
  'view.default-managed': 'The view has the name of the table\'s own default view, which every table has, so a build finds that one in its way. Give it another name.',
  'filter.column-missing': `The filter names no column. Set attr to ${COLUMN_NAME}.`,
  'filter.value-missing': 'The filter compares with nothing. Give it a value, or use an operator that takes none, such as "not-null".',
  'filter.values-unused': 'The filter\'s operator takes no value, so values[] is dropped. Take it out, or use "in" or "not-in".',
  'chart.table-unknown': 'The chart is of a table that entities[] does not declare. Name a declared table, or add the table.',
  'chart.name-missing': 'The chart has no name. Give it one, the text people see.',
  'chart.type': 'The type of the chart is not known. Set chartType to "Column", "Bar", "Pie" or "Line".',
  'chart.group-by': 'The chart has to be grouped by a choice column of its table. Set groupBy to the schemaName of a column of type Choice, or add such a column.',
  'component.key-repeated': 'Two managed components of one kind have the same key, so one approval would stand for both. Give each its own key.',
  'component.name-repeated': 'Two components of one kind and table have the same name, and a build finds them by it. Rename one, or take one out.',

  'command.library-missing': 'The command names no script. Set library to the name of a script in webResources[].',
  'command.library-unknown': 'The command\'s script is not declared. Add it to webResources[], or correct the name in library.',
  'command.function-missing': 'The command names no function. Set function to the name of the function in the script it is to call.',

  'rule.name': 'The business rule has no name. Give it one.',
  'rule.table-unknown': 'The business rule is of a table that entities[] does not declare. Name a declared table, or add the table.',
  'rule.conditions-missing': 'The business rule has no condition, so it would never run. Add at least one to conditions[].',
  'rule.actions-missing': 'The business rule does nothing. Add at least one action to actions[], or take the rule out.',
  'rule.value': 'A value, a comparison or a recommendation of the business rule is not written as its column needs it, so a build may leave the rule out, or the rule may do nothing. Use a value of the column\'s type and a comparison that type takes, and give a recommendation its acceptanceText.',
  'flow.name': 'The business process flow has no name. Give it one, as text.',
  'flow.name-is-table': 'Dataverse makes a table for the flow, and the name it derives for it is that of a table of this spec. Give the flow another name.',
  'flow.table-unknown': 'The business process flow is of a table that entities[] does not declare. Name a declared table, or add the table.',
  'flow.reconcile': 'reconcile takes one value only. Write "declared", or leave it out.',
  'flow.key-unknown': 'The build does not support this property of a business process flow. Take it out; branching and process actions are added in the maker portal.',
  'flow.stages-missing': 'The business process flow has no stage. Add at least one to stages[], with a name and its steps.',
  'stage.key-unknown': 'The build does not support this property of a stage. Take it out; branching and stage actions are added in the maker portal.',
  'step.key-unknown': 'The build does not support this property of a step. The column goes in "field"; take the rest out.',
  'step.field-missing': `The step has no column to fill in. Set field to ${COLUMN_NAME}.`,
  'step.field-unknown': `The step's column is not one of the flow's table. Set field to ${COLUMN_NAME}, or add the column.`,

  'dashboard.name-missing': 'The dashboard has no name. Give it one, the text people see.',
  'dashboard.key-needed': 'The name of a managed dashboard has a "/" in it. Give the dashboard a key of letters, digits, "_", "." or "-", or take the "/" out of the name.',
  'dashboard.id': 'dashboardId is not a valid id. Leave it out, unless it was taken from the deployed dashboard.',
  'dashboard.tiles-missing': 'The dashboard is empty. Add a tile to tiles[]: a chart with its view, or a list with its view.',
  'tile.chart-missing': 'The chart tile names no chart. Set chart to the name of a chart in charts[].',
  'tile.chart-unknown': 'The tile shows a chart that charts[] does not declare. Use the name of a declared chart, or add the chart.',
  'tile.view-missing': 'The tile names no view for its rows. Set view to the name of a view in views[].',
  'tile.view-unknown': 'The tile\'s view is not one views[] declares. Use the name of a declared view, or add the view.',
  'tile.visualization-missing': 'The tile has the id of a view and none of a chart. Add visualizationId, or use the names of a declared chart and view.',
  'tile.table-missing': 'The tile is given by ids and does not say of which table. Set entity to the table\'s logical name.',
  'tile.url-missing': 'The tile shows a web page and has no address. Set url to a full address that starts with https://.',
  'tile.url-form': 'The tile\'s address is not one that can be shown. Set url to a full address that starts with https://.',
  'tile.name-missing': 'The tile has no name. Give it one.',

  'page.id': 'pageId is not a valid id. Leave it out, unless it was taken from the deployed page.',
  'page.model': 'The page\'s model is not a valid model id. Use one such as "gpt-4.1", or leave it out.',
  'page.source-missing': 'The page has no source. Set source to { "kind": "intent" } while it is still to be written, or to { "kind": "tsx" } with its codeFile.',
  'page.code-file': 'codeFile has to be a path inside the app\'s folder, with no "..", drive or leading slash. Correct it.',
  'page.key-missing': 'The page has no key. Give it one, such as "order-detail", and use it wherever the page is named.',
  'page.key-form': 'The page\'s key is not valid. Use lower-case letters, digits and single hyphens, such as "order-detail", and change it wherever the page is named.',
  'page.key-repeated': 'Two pages have the same key. Give each its own, and correct what names the page that is changed.',
  'page.binding-unnamed': 'The binding has no name, and the page\'s code finds it by that. Give it one, or take the binding out.',
  'page.not-in-navigation': 'The page is not in the app\'s navigation, so the app does not hold it. Add an entry with the page\'s key to a group of appShell; a page that is only shown on a form has placement: "form".',
  'page.data-source-undeclared': 'The page reads a table that entities[] does not declare. That is right for a table that is there already, such as account; else correct the name, or add the table.',
  'pages.none': 'The app has no generated page. If it needs more than lists and forms, such as an overview or a guided flow, add one to pages[]; else leave it so.',

  'app-shell.key-unknown': `${KEY_UNKNOWN} An area and a group have a label; only an entry in subAreas has a title.`,
  'navigation.none': 'The app has no navigation, and a new app cannot be made without one. Add an area with a group to appShell.areas, and an entry in it for a table, a page, a dashboard or a web address.',
  'subarea.target-missing': 'The navigation entry leads nowhere. Give it one of entity, dashboard, page or url.',
  'subarea.targets-several': 'The navigation entry leads to more than one thing. Keep one of entity, dashboard, page and url, and add an entry for each other.',
  'subarea.table-unknown': 'The navigation entry is of a table that entities[] does not declare. Name a declared table, or add the table.',
  'subarea.dashboard-unknown': 'The navigation entry is of a dashboard that dashboards[] does not declare. Use the name of a declared dashboard, or add it.',
  'subarea.page-unknown': 'The navigation entry is of a page that pages[] does not declare. Use the key of a declared page, or add the page.',
  'subarea.url-form': 'The navigation entry\'s address is not valid. Set url to a full address that starts with https://, or to "$webresource:" and the name of a web resource.',

  'sample.table-unknown': 'These sample rows are for a table that entities[] does not declare. Put them under a declared table\'s schemaName, or add the table.',
  'sample.rows-form': 'The sample rows of a table have to be a list. Write them as an array of objects.',
  'sample.row-form': 'A sample row has to be an object with a value for each column. Correct it, or take it out.',
  'sample.choice-unknown': 'The value is not an option of this choice column. Write the label of an option as the column has it, or its number; or add the option.',
  'sample.status-reason-undeclared': 'The row names a status reason the table does not declare. Use the label of one in the table\'s statusReasons[], or add it there.',
  'sample.seed-key': '_seedKey is no column, and Dataverse would refuse the row. Take it out; to have rows found again, give the table an alternate key.',
  'sample.parents-form': '$parents has to be a list. Write it as an array of { "entity", "match" }, or use $parent for a single one.',
  'sample.parent-table-unknown': 'The row\'s parent is of a table that entities[] does not declare. Set entity to a declared table\'s schemaName.',
  'sample.parent-match-form': 'match is empty or no object. Name at least one column and its value there, by which the parent row is found, such as { "<primary name column>": "<its value>" }.',
  'sample.parent-no-relationship': `The two tables have no relationship, so the row cannot have this parent. ${RELATIONSHIP}; or take the parent out of the row.`,
  'sample.parent-row-unknown': 'No sample row of the parent table has these values. Correct match so that it is the very value of a row there, or add that row.',
  'sample.parent-row-several': 'More than one sample row of the parent table has these values. Add another column to match, so that it means one.',
  'sample.parent-cycle': 'Rows of this table are each other\'s parents in a circle, so none can be added first. Take $parent out of one of them.',
  'sample.auto-number': 'The table\'s primary name is numbered by Dataverse, so a later build cannot find these rows, and adds them only while the table is empty. Add an alternate key on a text column, and give every row its own value in it.',
  'sample.key-unkeyed': `Nothing tells these sample rows apart for a later build, so they are added only while the table is empty. ${SAMPLE_KEY}`,
  'sample.key-duplicate': `Two sample rows of this table have the same key value, so a build would take them for one. ${SAMPLE_KEY}`,
  'sample.key-same-text': `Two sample rows of this table have key values Dataverse takes for the same. ${SAMPLE_KEY}`,
  'sample.key-key-duplicate': `Two sample rows of this table have values in an alternate key that Dataverse takes for the same, so it would refuse the second. ${SAMPLE_KEY}`,
  'sample.key-key-repeat': 'Two sample rows of this table have the same values in every column of an alternate key, so Dataverse would refuse the second. Change one of the values, or take a row out.',
  'sample.key-mixed-types': 'The column these rows are found by has text in some rows and a number in others. Write every value of it as text, in quotes.',
  'sample.status-inactive': 'The row has a status of the Inactive state, and Dataverse adds rows only as active ones. Give it an Active status reason or none, and deactivate the row in the app after the build.',
  'sample.state-passed-over': 'Dataverse passes over this statecode when it adds a row, so the row is added as an active one. Take statecode out, and deactivate the row in the app after the build.',
  'sample.value': 'A sample row of this table has a value its column does not take, or names a lookup in a way Dataverse does not take. Write numbers without quotes, set a lookup with $parent, and leave a column out where there is no value.',

  'personas.none': 'The spec does not say who uses the app. Add personas[] with what each of them does, so that they get a role; for a role that is there already, use roleGrants[].',
  'personas.no-jobs': 'The personas have no jobs, so they get no access. Give each at least one job, with the privileges it needs.',
  'persona.jobs-missing': 'The persona has no job. Add at least one to jobs[], with a name and the privileges it needs.',
  'persona.business-unit': 'businessUnitId is not a valid id. Correct it, or leave it out for the main business unit.',
  'job.no-surface': 'Nothing in the app is named for this job. List in surfaces[] the views, forms, dashboards or pages it is done with.',
  'role-grant.repeated': 'Two entries are for the same role. Make them one, with the privileges of both.',

  'ai.feature-value': 'This AI feature takes true, false or a small whole number. Correct it, or leave it out for the platform\'s own setting.',
  'ai.summary-column-form': 'A column of the row summary has to be named as text. Write its schemaName in quotes.',
  'ai.summary-column-unknown': `The row summary uses a column the table does not have. Name ${COLUMN_NAME}, or take it out.`,
  'design.key-unknown': KEY_UNKNOWN,
  'design.style': 'design.style has to be text: the look the maker asked for, in words. Write it, or leave it out.',
});

// Of a rule no gate names yet: the place is still right, the entry that was checked. OUTSIDE is of a text no gate of the run made - a build's, or a look at the
// app's files - which may be no fault of the spec at all, so it does not say that it is one, and has no place.
const GENERAL = Object.freeze({
  ERROR: 'This part of the App Spec breaks a rule this answer has no words for. Hold it against the App Spec format: the properties it needs, the values each takes, and that every table, column or component it names is declared.',
  WARNING: 'This part of the App Spec is accepted, and something about it may not do what was meant. Hold it against the App Spec format before the build.',
  OUTSIDE: 'Something other than the checks of the App Spec said this, such as the planning of the build or a look at the app\'s files, and this answer has no words for it. The App Spec may be right. Do not change it for this alone: ask the operator of the service what was said.',
});

/** What a finding says: { rule?, path, related?, message }. `known`: what is beside its text (finding-trace.js), null when no gate of the run made it. */
function explain(known, severity) {
  if (!known) return { path: [], message: GENERAL.OUTSIDE };
  const { rule, path, related } = known;
  const message = rule !== null && Object.hasOwn(RULES, rule) ? RULES[rule] : null;
  return { ...(message ? { rule } : {}), path, ...(related.length ? { related } : {}), message: message || GENERAL[severity] };
}

module.exports = { createFindingTrace, explain, RULES, GENERAL };
