'use strict';
// What a download of the kitchen-sink app (lifecycle-harness.js kitchenSinkSpec) writes. Read by the lifecycle matrix and by the comparison with the released version.
// ====================================================================================================================================
// THE ROUND TRIP. The spec a download writes is the authored spec, but for these differences — each one the step below makes. Where
// the round trip is documented to differ, the comment says where; the rest are what it does today and are reported as gaps.
//   documented  forms[], views[], charts[] and commands[] are not reconstructed; the download names them (notRoundTripped)
//               (docs/app-builder-capabilities.md, "Round-trip scope")
//   documented  a table, relationship and global choice read back is marked `existing: true`, so a teardown of the downloaded spec never
//               deletes it; the app's immutable `uniqueName` and each page's `pageId` are written; a page's source is stored under
//               pages/<pageId>/ and its prompt is written (references/app-spec-schema.md, app.uniqueName and pages[])
//   documented  a dashboard comes back pinned by `dashboardId`, its tiles bound to the deployed view and chart ids
//   documented  column options equal to the SDK's create defaults are left implicit; AutoNumber masks and non-default options are kept
//   documented  primary name lengths stay explicit even at 100, so a fresh build corrects an environment that overrides the create's length
//   documented  a lookup label that is the referenced table's display name is left out (it is the default)
//   documented  a File or Image column comes back typed, with the size it was made with unless that is the size a build gives a column
//               that sets none (docs/app-builder-capabilities.md, "Round-trip scope")
//   documented  a table's first Image column comes back with `isPrimaryImage: true`: the platform makes it the table's primary image
//               whatever the create sent (MEASURED on a live environment; helpers/fake-lifecycle-metadata.js models it)
//   documented  a table's plural comes back when it is not the display name plus "s", the one a rebuild would derive
//               (references/app-spec-schema.md, "Round-trip")
//   documented  personas[] are not carried (references/app-spec-schema.md: "a download carries none")
//   warned      a Customer column is left out: its two relationships have no relationships[] form (the download warns)
//   documented  custom Active/Inactive status reasons, alternate keys, solution/global-choice display names and tile sizes are kept;
//               a table's own unmanaged SVG is carried as external:true, so teardown cannot delete a shared icon
//   gap         script resources, raster/foreign/managed table icons, roleGrants[] and sampleData are not carried; Boolean defaults,
//               column capabilities, BigInt ranges and unsupported status states are not reconstructed
function expectedDownload(authored, ids) {
  const byName = (a, b) => (a.schemaName < b.schemaName ? -1 : a.schemaName > b.schemaName ? 1 : 0);
  const column = (c, primaryImage) => ({
    schemaName: c.schemaName,
    displayName: c.displayName,
    type: c.type,
    ...(c.options ? { options: c.options } : {}),
    ...(c.globalChoice ? { globalChoice: c.globalChoice } : {}),
    ...Object.fromEntries(['format', 'maxLength', 'minValue', 'maxValue', 'precision', 'integerFormat', 'trueLabel', 'falseLabel', 'dateFormat', 'autoNumberFormat']
      .filter((key) => c[key] !== undefined && c[key] !== ({ precision: 2, trueLabel: 'Yes', falseLabel: 'No' })[key])
      .map((key) => [key, c[key]])), // documented default normalization
    ...((c.type === 'File' || c.type === 'Image') && c.maxSizeKb !== undefined ? { maxSizeKb: c.maxSizeKb } : {}), // documented
    ...(c === primaryImage ? { isPrimaryImage: true } : {}), // documented
  });
  const entity = (e) => ({
    schemaName: e.schemaName,
    displayName: e.displayName,
    ...(e.pluralName !== `${e.displayName}s` ? { pluralName: e.pluralName } : {}), // documented
    primaryAttribute: { schemaName: e.primaryAttribute.schemaName, displayName: e.primaryAttribute.displayName, maxLength: e.primaryAttribute.maxLength || 100 },
    columns: e.columns
      .filter((c) => c.type !== 'Customer') // warned
      .map((c) => column(c, e.columns.find((x) => x.type === 'Image'))).sort(byName),
    existing: true,
    description: e.description,
    ...(e.statusReasons ? { statusReasons: e.statusReasons } : {}),
    ...(e.alternateKeys ? { alternateKeys: e.alternateKeys } : {}),
    ...(e.vectorIcon ? { vectorIcon: e.vectorIcon } : {}),
  });
  const tableName = new Map(authored.entities.map((e) => [e.schemaName, e.displayName]));
  const relationship = (r) => (r.type === 'ManyToMany'
    ? { type: r.type, entity1: r.entity1, entity2: r.entity2, existing: true }
    : { type: r.type, referenced: r.referenced, referencing: r.referencing, lookup: { schemaName: r.lookup.schemaName, ...(r.lookup.displayName !== tableName.get(r.referenced) ? { displayName: r.lookup.displayName } : {}) }, existing: true });
  const dashboard = authored.dashboards[0];
  const page = authored.pages[0];
  return {
    schemaVersion: authored.schemaVersion,
    minimumPluginVersion: authored.minimumPluginVersion,
    solution: { uniqueName: authored.solution.uniqueName, displayName: authored.solution.displayName, publisherPrefix: authored.solution.publisherPrefix, description: authored.solution.description },
    app: { ...authored.app, uniqueName: 'contoso_kitchensink' },
    entities: authored.entities.map(entity),
    relationships: authored.relationships.map(relationship),
    globalChoices: authored.globalChoices.map((g) => ({ name: g.name, displayName: g.displayName, options: g.options, existing: true })),
    webResources: authored.webResources.filter((wr) => wr.type === 'svg' && authored.entities.some((e) => e.vectorIcon === wr.name))
      .map((wr) => ({ name: wr.name, displayName: wr.displayName, type: wr.type, contentBase64: Buffer.from(wr.content).toString('base64'), external: true })),
    views: [],
    charts: [],
    forms: [],
    commands: [],
    dashboards: [{
      name: dashboard.name,
      dashboardId: ids.dashboard,
      description: dashboard.description,
      tiles: [
        { type: 'chart', name: 'Projects by Priority', entity: 'contoso_project', viewId: ids.openProjects, visualizationId: ids.chart },
        { type: 'list', name: 'Open', entity: 'contoso_project', viewId: ids.openProjects },
        { type: 'iframe', name: 'Status', url: 'https://contoso.example/status', colspan: 2, rowspan: 8 },
      ],
    }],
    pages: [{ key: page.key, name: page.name, pageId: ids.page, purpose: page.purpose, dataSources: page.dataSources, prompt: `Generative page ${page.name}`, source: { kind: 'tsx', codeFile: `pages/${ids.page}/page.tsx` } }],
    // The page's navigation entry comes back with the icon the build gave it.
    appShell: { areas: authored.appShell.areas.map((a) => ({ ...a, groups: a.groups.map((g) => ({ ...g, subAreas: g.subAreas.map((sa) => (sa.page ? { ...sa, vectorIcon: '/_imgs/TableIconsFluentV9/document_one_page_sparkle.svg' } : sa)) })) })) },
  };
}
// Relationships come back in an order the reads decide; the comparison is of the set.
const relationshipKey = (r) => `${r.type} ${r.referenced || r.entity1} ${r.referencing || r.entity2} ${r.lookup ? r.lookup.schemaName : ''}`;
const sortRelationships = (spec) => ({ ...spec, relationships: [...(spec.relationships || [])].sort((a, b) => (relationshipKey(a) < relationshipKey(b) ? -1 : 1)) });
/** The ids `expectedDownload` writes back, of the one app `org` holds. */
function downloadIds(org) {
  const one = (set, predicate) => { const rows = org.find(set, predicate); return rows.length === 1 ? rows[0] : null; };
  return {
    dashboard: (one('systemforms', (f) => f.type === 0 && f.name === 'Kitchen Overview') || {}).formid,
    openProjects: (one('savedqueries', (v) => v.returnedtypecode === 'contoso_project' && v.name === 'Open Projects') || {}).savedqueryid,
    chart: (one('savedqueryvisualizations', (c) => c.name === 'Projects by Priority') || {}).savedqueryvisualizationid,
    page: ([...org.pageServer.state.projects.values()].find((p) => p.name === 'Kitchen Page') || {}).id,
  };
}

module.exports = { expectedDownload, downloadIds, sortRelationships };
