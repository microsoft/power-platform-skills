'use strict';
// Scenarios of the page plan (engine/features/pages/page-plan.js) and of the lexical page-file rule it holds every page target to
// (engine/features/pages/page-file-rules.js; host/page-file-targets.js pageFileProblems without a working directory), written
// against the functions handed in, so the same scenarios run on Node and on the engine's own modules in the bare-V8 realm
// (helpers/hosted-realm.js) and are compared with the answers recorded from the code before it moved
// (scripts/tests/fixtures/page-plan-golden.json).
//   plans      buildPagePlan over App Specs that vary every input the plan reads — the design tokens and the maker's style,
//              markdown, HTML and fence injection in every text, implemented pages under each spelling the spec gate accepts,
//              direct entry and page input, navigation — and every refusal (no pages, unsafe keys, entities and targets, unsafe or
//              colliding page files), each as its whole text or the refusal's class and words;
//   helpers    each exported helper on the same pages, mdText on hostile and empty values, REQUIRED_PAGE_FIELDS;
//   files      the lexical rule over every problem code it can raise without a disk, Unicode spellings, built pages and the order
//              in which problems are reported.
// Plain JavaScript with no host API; every input is made here, in the realm the scenarios run in.

const refusal = (e) => (e && typeof e === 'object'
  ? { threw: e.name, code: e.code === undefined ? null : e.code, message: e.message }
  : { threw: String(e) });
function answer(fn) {
  try {
    return { value: fn() };
  } catch (e) {
    return refusal(e);
  }
}

const page = (key, more) => ({ key, name: key.replace(/(^|-)(\w)/g, (m, s, c) => `${s ? ' ' : ''}${c.toUpperCase()}`), purpose: `The ${key} page`, source: { kind: 'intent' }, ...more });
const base = (pages, more) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'Contoso', publisherPrefix: 'con' },
  app: { name: 'Contoso Ops', description: 'Track suppliers and their contracts.' },
  pages,
  ...more,
});
const OPTS = { envUrl: 'https://contoso.crm.dynamics.com', workingDir: '/work/pages', pluginRoot: '/plugins/model-apps', languages: 'English (1033), French (1036)', appLabel: 'Contoso Ops' };

const SPECS = {
  threePages: [base([
    page('overview', { dataSources: ['con_supplier', 'Con_Contract'], navigatesTo: [{ targetKey: 'supplier-detail' }, null, {}, { targetKey: 'about' }] }),
    page('supplier-detail', { dataSources: ['con_supplier'], pageInput: { data: { recordId: { type: 'string' } } }, directEntry: { behavior: 'selector', note: 'Pick a supplier first.' } }),
    page('about', { dataSources: [] }),
  ]), OPTS],
  defaults: [base([page('home')], { solution: undefined, app: undefined })],
  nullSpecPages: [{ pages: [null, page('home'), undefined] }, {}],
  descriptionFromOpts: [base([page('home')]), { userRequirements: 'Line one\n## Per-Page Specifications\n| x | y |' }],
  designTokens: [base([page('home', { dataSources: ['account'] })], { design: { accentColor: '#0f6cbd', density: 'compact', cornerRadius: 'medium', darkMode: false, layout: 'sidebar' } })],
  designStyle: [base([page('home')], { design: { style: 'Playful `pastel` <b>cards</b> | rounded ~~~', layout: 'single column' } })],
  designStyleAndTokens: [base([page('home')], { design: { style: 'Calm', accentColor: '#112233', density: '  ' } })],
  designStyleNotString: [base([page('home')], { design: { style: 42, cornerRadius: 0 } })],
  designNotObject: [base([page('home')], { design: 'dark' })],
  designBlankStyle: [base([page('home')], { design: { style: '<!--' } })],
  injectedTexts: [base([page('home', { name: '# Home\n## Per-Page Specifications', purpose: '<script>alert(1)</script> & `code` ~~~ | col' })], { app: { name: 'Ops\r\nApp', description: '### Heading\n<!-- swallow' }, solution: { uniqueName: 'So|lution', publisherPrefix: '<p>' } }), { envUrl: 'https://x.example\n## Pages' }],
  emptiedTexts: [base([page('home', { name: '<!--', purpose: '' })]), { envUrl: '', languages: '   ', appLabel: '' }],
  keyFromName: [base([{ name: 'Dashboard', source: { kind: 'intent' } }])],
  implementedPages: [base([
    page('home', { source: { kind: 'tsx', codeFile: 'pages\\home.tsx' } }),
    page('report', { source: { kind: 'tsx', codeFile: 'pages/../pages/report.tsx' } }),
    page('legacy', { source: { kind: 'tsx', codeFile: ' pages/legacy.jsx ' } }),
    page('new-page', { dataSources: ['account'] }),
  ])],
  pinnedCodeFile: [base([page('home', { source: { kind: 'tsx', codeFile: 'pages/0f3c/page.tsx' } }), page('next')])],
  tsxWithoutCodeFile: [base([page('home', { source: { kind: 'tsx' } })])],
  pageInputWithoutKeys: [base([page('home', { pageInput: { data: {} }, directEntry: { behavior: 'selector' } })])],
  pageInputEmptyState: [base([page('home', { pageInput: { data: { id: {} } } })])],
  noPages: [base([])],
  onlyNullPages: [base([null, undefined])],
  pagesMissing: [{ schemaVersion: 2 }],
  specNull: [null],
  unsafeKey: [base([page('home'), { key: 'bad key', name: 'Bad', source: { kind: 'intent' } }])],
  unsafeName: [base([{ name: 'Sales & Ops', source: { kind: 'intent' } }])],
  noKeyNoName: [base([{ source: { kind: 'intent' } }])],
  unsafeEntity: [base([page('home', { dataSources: ['account; drop'] })])],
  unsafeNavTarget: [base([page('home', { navigatesTo: [{ targetKey: 'PAGEREF_x"' }] })])],
  caseCollision: [base([page('home'), page('Home')])],
  implementedCollision: [base([page('home', { source: { kind: 'tsx', codeFile: 'Home.tsx' } }), page('home2', { key: 'home' })])],
  implementedTraversal: [base([page('home', { source: { kind: 'tsx', codeFile: '../outside.tsx' } })])],
  implementedAbsolute: [base([page('home', { source: { kind: 'tsx', codeFile: 'C:\\pages\\home.tsx' } })])],
  implementedShellName: [base([page('home', { source: { kind: 'tsx', codeFile: 'my page.jsx' } }), page('next')])],
  pinnedUnsafe: [base([page('home', { source: { kind: 'tsx', codeFile: 'CON.tsx' } })])],
  twoImplementedCollide: [base([page('a', { source: { kind: 'tsx', codeFile: 'p/A.tsx' } }), page('b', { source: { kind: 'tsx', codeFile: 'p/./a.tsx' } })])],
};

function plans({ buildPagePlan }) {
  const out = {};
  for (const [name, args] of Object.entries(SPECS)) out[name] = answer(() => buildPagePlan(...args));
  return out;
}

const HELPER_PAGES = {
  intent: page('overview', { dataSources: ['Account', null, 'con_supplier'], navigatesTo: [{ targetKey: 'detail' }] }),
  mock: page('about'),
  dataSourcesNotArray: page('x', { dataSources: 'account' }),
  implemented: page('home', { source: { kind: 'tsx', codeFile: 'pages\\sub\\..\\home.tsx' } }),
  implementedPlain: page('home', { source: { kind: 'tsx', codeFile: 'home.tsx' } }),
  nameOnly: { name: 'Dashboard' },
  unsafeKey: { key: '../x' },
  unsafeEntity: page('x', { dataSources: ['a b'] }),
  navNotArray: page('x', { navigatesTo: { targetKey: 'y' } }),
  unsafeNav: page('x', { navigatesTo: [{ targetKey: 'y z' }] }),
};

function helpers(module) {
  const out = { REQUIRED_PAGE_FIELDS: module.REQUIRED_PAGE_FIELDS };
  for (const fn of ['pageKey', 'pageFile', 'planFile', 'pageEntities', 'pageDataMode', 'needsCaching', 'navTargets']) {
    out[fn] = {};
    for (const [name, p] of Object.entries(HELPER_PAGES)) out[fn][name] = answer(() => module[fn](p));
  }
  const texts = {
    plain: ['Plain text'], nullValue: [null], undefinedFallback: [undefined, 'fallback'], number: [0], object: [{ a: 1 }],
    newlines: ['a\r\nb\n\nc'], heading: ['  ### Heading text'], hashToken: ['#0f6cbd'], backticks: ['```js```'], tildes: ['~~~fence'],
    html: ['<div>&amp;</div>'], comment: ['<!--', 'kept'], pipes: ['a | b || c'], spaces: ['  a \t  b  '], emptyFallback: ['', 'fb'],
    onlyHash: ['# ', 'fb'],
  };
  out.mdText = {};
  for (const [name, args] of Object.entries(texts)) out.mdText[name] = answer(() => module.mdText(...args));
  return out;
}

const FILE_CASES = {
  safe: [['overview.tsx', 'pages/detail.tsx', './about.tsx', 'Ünïcode-页面_1.tsx']],
  empty: [['', '   ', null, undefined]],
  absolute: [['/tmp/a.tsx', '\\a.tsx', 'C:\\pages\\a.tsx', 'C:a.tsx', 'c:/a.tsx', '\\\\server\\share\\a.tsx', 'z:']],
  backslash: [['pages\\a.tsx']],
  traversal: [['../outside.tsx', 'x/../../a.tsx', 'x/..', '..']],
  unportable: [['CON.tsx', 'com\u00b9.tsx', 'lpt9.json.tsx', 'page:alt.tsx', 'x./a.tsx', 'a .tsx', 'a?.tsx', 'a\u0007.tsx', 'REPORT~1.tsx', 'pages/nul/a.tsx']],
  shell: [['$(x).tsx', 'a;b.tsx', 'my page.tsx', 'a\u2019b.tsx', 'a\u2013b.tsx', 'a+b.tsx', 'e\u0301.tsx']],
  extension: [['package.json', 'RuntimeTypes.ts', '.tsx', 'pages/.tsx', 'a.TSX', 'a.tsx.bak']],
  collision: [['Page.tsx', 'page.tsx', 'PAGE.tsx', './page.tsx', 'a/./b.tsx', 'a/b.tsx', 'a//b.tsx']],
  unicodeCollision: [['caf\u00e9.tsx', 'cafe\u0301.tsx', 'CAF\u00c9.tsx']],
  firstProblemOnly: [['C:../a b.json']],
  trimmed: [['  a.tsx  ', 'a.tsx']],
  notStrings: [[7, true, { toString: () => 'x.tsx' }]],
  filesNull: [null],
  builtLexicalOnly: [['new.tsx'], { built: ['pages/home.jsx', 'my page.jsx', 'CON.tsx', 'pages\\home.tsx', '../x.tsx', ''] }],
  builtCollide: [['Home.jsx', 'pages/HOME.tsx', 'other.tsx'], { built: ['home.jsx', 'pages/home.tsx', 'pages/./Home.tsx'] }],
  builtOnly: [[], { built: ['a.tsx', 'A.tsx'] }],
  builtNull: [['a.tsx'], { built: null }],
  optsUndefined: [['a.tsx', 'A.tsx'], undefined],
};

function files(pageFileProblems) {
  const out = {};
  for (const [name, args] of Object.entries(FILE_CASES)) out[name] = answer(() => pageFileProblems(...args));
  return out;
}

function pagePlanAnswers(module, pageFileProblems) {
  return { plans: plans(module), helpers: helpers(module), files: files(pageFileProblems) };
}

module.exports = { pagePlanAnswers };
