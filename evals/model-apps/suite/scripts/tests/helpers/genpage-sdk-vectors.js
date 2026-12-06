'use strict';
// The inputs genpage-sdk.js's pure helpers are pinned on (genpage-sdk-goldens.test.js). The function is turned into text and run in
// a bare V8 realm too, so it closes over nothing: every input is written inside it, and the answer is one JSON text, which crosses
// a realm boundary as a string.

function helperVectors(m) {
  const attempt = (fn) => {
    try {
      const value = fn();
      return value === undefined ? { undefined: true } : { value };
    } catch (error) {
      return { error: String(error && error.message), code: error && error.code };
    }
  };
  const bytes = (text) => {
    const out = [];
    for (let i = 0; i < text.length; i += 1) out.push(text.charCodeAt(i));
    return Uint8Array.from(out);
  };
  // The SHA-256 of the UTF-8 text PAGE, fixed here so the vectors need no hash of their own.
  const PAGE = 'export default () => null;\n';
  const PAGE_SHA = '0f4cb4d839bac55f41d2555b3166b085a217277cf3e8854182440077fa2f0fd0';
  const blanks = [undefined, null, '', ' ', '\n', '\r\n\t', '\ufeff', '\ufeff \n', 'x', ' x ', 0, false, [], {}, '\u00a0', '\u2028'];
  const sources = ['', 'abc', 'é漢😀', '\ufeffwith a bom', 'a\ud800b', bytes('plain'), Uint8Array.of(0xef, 0xbb, 0xbf, 0x61), Uint8Array.of(0xc3, 0x28), 42, null, undefined];
  const names = ['plain', 'say \\"hi\\"', '\\\\"', '"', '', 42, null];
  const pages = [
    null,
    {},
    { name: 'Home', source: 42 },
    { name: 'Home', source: PAGE },
    { name: 'Other', source: PAGE },
    { name: 'Home', source: 'something else' },
    { name: 'Other', source: 'something else' },
    { name: 'é漢😀', source: 'é漢😀' },
  ];
  const sents = [
    undefined,
    null,
    [],
    [null],
    [{ name: 'Home', sourceSha256: PAGE_SHA }],
    [{ name: 'Home', sourceSha256: 'not-a-digest' }, { name: 'Other', sourceSha256: PAGE_SHA }],
    [{ name: 'Home', sourceSha256: 'x' }, { name: 'Away', sourceSha256: 'y' }],
    [{ name: 'é漢😀', sourceSha256: 'x' }],
  ];
  const hashOfPage = attempt(() => m.holdsWhatWasSent([{ name: 'Home', sourceSha256: PAGE_SHA }], { name: 'Home', source: PAGE }));
  const sitemaps = [
    undefined,
    null,
    {},
    { areas: null },
    { areas: 'nope' },
    { areas: [{ groups: [{ subAreas: [null, { type: 'GenPage' }, { type: 'GenPage', genPageId: 'AAA', title: 'First' }, { type: 'GenPage', genPageId: 'aaa', title: 'Again' }, { type: 'Entity', entity: 'Contoso_Item', title: 'Items' }, { type: 'Entity', entity: '' }, { type: 'Entity', entity: 7 }, { type: 'Entity', entity: 'contoso_item' }, { type: 'Url', url: 'x' }] }] }] },
    { areas: [{ groups: [{ subAreas: [{ type: 'GenPage', genPageId: 12, title: undefined }] }, { subAreas: [{ type: 'Entity', entity: 'account' }] }] }, { groups: [] }, {}] },
  ];
  const errors = [
    null,
    {},
    { statusCode: 404, url: "https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='NoSuch')?$select=LogicalName" },
    { statusCode: 404, url: "https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='nosuch')" },
    { statusCode: 404, url: "https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='account')/Attributes" },
    { statusCode: 404, url: "https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='other')" },
    { statusCode: 500, url: "https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='nosuch')" },
    { statusCode: 404, url: 42 },
  ];
  return JSON.stringify({
    suppliedButBlank: blanks.map((value) => attempt(() => m.suppliedButBlank(value))),
    sourceText: sources.map((value) => attempt(() => m.sourceText(value))),
    unescapePacName: names.map((value) => attempt(() => m.unescapePacName(value))),
    hashOfPage,
    holdsWhatWasSent: sents.map((sent) => pages.map((page) => attempt(() => m.holdsWhatWasSent(sent, page)))),
    describeDivergence: sents.map((sent) => pages.map((page) => attempt(() => m.describeDivergence(sent, page)))),
    genPagesOfSiteMap: sitemaps.map((siteMap) => attempt(() => m.genPagesOfSiteMap(siteMap))),
    entityTablesOfSiteMap: sitemaps.map((siteMap) => attempt(() => m.entityTablesOfSiteMap(siteMap))),
    missingTableOf: errors.map((error) => [attempt(() => m.missingTableOf(error, ['nosuch', 'account'])), attempt(() => m.missingTableOf(error, []))]),
  });
}

module.exports = { helperVectors };
