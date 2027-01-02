'use strict'; // @test area=build layer=entry kind=behaviour
// The name of a navigation entry without a title (navigation-entry-names.test.js), through the build command: it keeps the App Spec it applied in the app folder
// (last-applied.json) and hands the next build only what that needs of it (engine/state/deployed-baseline.js baselineForBuild).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mainRun, ok, RESUME_ARGV } = require('../helpers/engine-entry-route.js');
const { makeOrg, spec: orgSpec } = require('../helpers/route-oracle-org.js');

const WORK = { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] };
const command = (change = () => {}) => {
  const spec = orgSpec({ entities: [structuredClone(WORK)], dashboards: [{ name: 'Status board', tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Plan', subAreas: [{ entity: 'contoso_project' }, { dashboard: 'Status board' }] }] }] } });
  change(spec);
  return spec;
};
// What 2.32.0 left in <app>/.maker-workspace/last-applied.json for that spec, but for the dashboard's id, which is another one in every environment.
const LEFT_BY_2_32_0 = '{"schemaVersion":2,"solution":{"uniqueName":"ContosoOracleBuild","displayName":"Contoso Oracle Build","publisherPrefix":"contoso"},"app":{"name":"Oracle Build","uniqueName":"contoso_oraclebuild","description":"Projects"},"entities":[{"schemaName":"contoso_project","displayName":"Project","pluralName":"Projects","primaryAttribute":{"schemaName":"contoso_name","displayName":"Name"},"columns":[]}],"appShell":{"areas":[{"label":"Work","groups":[{"label":"Plan","subAreas":[{"entity":"contoso_project"},{"dashboard":"Status board"}]}]}]},"dashboards":[{"name":"Status board","tiles":[{"type":"iframe","url":"https://contoso.example/status","name":"Status"}]}],"__environment":"https://contoso.crm.dynamics.com","__appUniqueName":"contoso_oraclebuild","__deployedIds":{"dashboards":{"Status board":"<id>"},"pages":{}}}';
async function commandApp(t) {
  const orgOf = makeOrg();
  const first = await mainRun(t, command(), { orgOf });
  ok(first);
  const { folder } = first;
  const file = path.join(folder.workspaceDir, 'last-applied.json');
  const row = () => [...orgOf.rowsOf('sitemaps').values()][0];
  return {
    file,
    names: () => [...row().data.sitemapxml.matchAll(/<Title LCID="1033" Title="([^"]*)"/g)].map((m) => m[1]).slice(2), // after the area's and the group's
    edit: (change) => { for (const layer of [row().data, row().published].filter(Boolean)) layer.sitemapxml = change(layer.sitemapxml); },
    build: async (spec) => {
      fs.writeFileSync(folder.specPath, JSON.stringify(spec));
      const next = await mainRun(t, spec, { orgOf, folder, argv: RESUME_ARGV });
      ok(next);
      return next.run.cli.stderrText().split('\n').filter((line) => /nav entry|New Subarea/.test(line)).map((line) => line.trim());
    },
  };
}
const plural = (name) => (spec) => { spec.entities[0].pluralName = name; };

for (const left of ['this version', '2.32.0']) {
  test(`through the command, with the record of the last build as ${left} left it: a name the build gave follows the table's new plural, without a word, and a name somebody typed stays`, { timeout: 240000 }, async (t) => {
    const app = await commandApp(t);
    assert.deepEqual(app.names(), ['Projects', 'Status board']);
    if (left === '2.32.0') {
      const { __deployedIds: ids } = JSON.parse(fs.readFileSync(app.file, 'utf8'));
      fs.writeFileSync(app.file, LEFT_BY_2_32_0.replace('<id>', ids.dashboards['Status board']));
    }
    assert.deepEqual([await app.build(command(plural('Initiatives'))), app.names()], [[], ['Initiatives', 'Status board']]);
    assert.deepEqual([await app.build(command(plural('Initiatives'))), app.names()], [[], ['Initiatives', 'Status board']]);
    app.edit((xml) => xml.replace('Title="Initiatives"', 'Title="Our work"'));
    const said = await app.build(command(plural('Jobs')));
    assert.deepEqual(app.names(), ['Our work', 'Status board']);
    assert.equal(said.length, 1);
    assert.match(said[0], /nav entry "Our work": kept the environment's title 'Our work'/);
  });
}

test('through the command, in an app 2.32.0 built: the lines say what was named as a maker knows it, never by an id', { timeout: 240000 }, async (t) => {
  const app = await commandApp(t);
  const { __deployedIds: ids } = JSON.parse(fs.readFileSync(app.file, 'utf8'));
  fs.writeFileSync(app.file, LEFT_BY_2_32_0.replace('<id>', ids.dashboards['Status board']));
  app.edit((xml) => xml.replace(/<SubArea\b[^>]*>[\s\S]*?<\/SubArea>/g, (one) => one.replace(/<Titles>[\s\S]*?<\/Titles>/, '')));
  assert.deepEqual(app.names(), []);
  const said = await app.build(command(plural('Jobs')));
  assert.deepEqual(app.names(), ['Jobs', 'Status board']);
  assert.deepEqual(said.map((line) => /nav entry to (.*?): had no title/.exec(line)?.[1]), ['the table contoso_project', "the dashboard 'Status board'"]);
  assert.deepEqual(await app.build(command(plural('Jobs'))), []);
});
