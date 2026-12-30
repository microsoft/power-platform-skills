'use strict';
// Where a credential, a request address or a private folder may not stand, read from a recording the command-line differential made with its
// texts (cli-differential.js): both output streams, the arguments of every program that was started, every file that was written - one that was
// removed again before the end included - and the telemetry the run left. Nothing is run for it: the differential's own scenarios have a
// service that puts synthetic credentials (MARKERS) and the access token itself into its answers.
//
// In a recording an access token the run was given reads `<token g2>` and the run's folder `<RUN>`, so those names are looked for.
const path = require('node:path');

const HELPERS = path.join(__dirname, '..', '..', '..', 'evals', 'model-apps', 'suite', 'scripts', 'tests', 'helpers');
const { MARKERS } = require(path.join(HELPERS, 'cli-differential.js'));
const { viewsOf } = require(path.join(HELPERS, 'token-leaks.js'));

// "Bearer <jwt> client_secret=<...> sig=<...> AccountKey=<...>". The two in the middle stand in prose, where they are not a parameter by the rule
// of engine/contract/token-shapes.js, and are printed as they are: they are not looked for.
const [, JWT, KEY] = /^Bearer (\S+) .*AccountKey=(\S+)$/.exec(MARKERS);
const CREDENTIALS = [['a bearer token', JWT], ['the payload of a bearer token', JWT.split('.')[1]], ['a storage account key', KEY]];
const TOKEN = /<token g\d+>/;
const ADDRESS = /https:\/\/contoso\.crm\.dynamics\.com[^\s"'<>`)\]]*[?#][^\s"'<>`)\]]+/;
const PRIVATE = /<RUN>(?:\\\\|\\|\/)(?:home|tmp)\b/;
const TELEMETRY = /^home\/\.power-platform-skills\/telemetry\//;
// Files that hold the maker's own app: a text in it is kept as the service has it, or a later build would write another one back.
const OF_THE_APP = /(?:^|\/)(?:\.?app-spec\.json|last-applied\.json|apply-snapshot\.json|(?:\.metadata\/)?apps\/\.?[^/]*\.json)(?:\.[^/]*)?$/;
// A content digest of a text the recording keeps, in a marked part: `\uE002<16 hex: the key of the text>.<16 hex>\uE003`.
const KEPT = /\uE002([0-9a-f]{16})\.[0-9a-f]{16}\uE003/;

/** The texts one recorded scenario put anywhere: [{ sink, text }], `sink` being stdout, stderr, argv, file:<path> or telemetry. */
function sinksOf(scenario) {
  const { marked, texts } = scenario.origins;
  const out = [{ sink: 'stdout', text: scenario.stdout.join('\n') }, { sink: 'stderr', text: scenario.stderr.join('\n') }, ...scenario.spawns.map((text) => ({ sink: 'argv', text }))];
  const file = (name, line) => {
    const kept = KEPT.exec(line);
    if (!kept || texts[kept[1]] === undefined) return;
    const at = name.replace(/[\uE000\uE001]/g, '').replace(/\\/g, '/').replace(/^(?:fd:|handle:)?<RUN>\//, '');
    out.push({ sink: TELEMETRY.test(at) ? 'telemetry' : `file:${at}`, text: String(texts[kept[1]]).replace(/[\uE000\uE001]/g, '') });
  };
  for (const [name, line] of Object.entries(marked.files)) file(name, line);
  // `writeFile <RUN>\app\x.json flags wx data <digest> -> ok`, `write fd:<RUN>\app\x.json data <digest> -> ok`
  for (const line of marked.fileOps) { const [, name] = /^\S+ (.*?)(?: flags \S+| mode \S+)* data /.exec(line) || []; if (name) file(name, line); }
  return out;
}

/** What `recording` lets out, as `<scenario> <sink>: <what>`. */
function leaksOf(recording) {
  const out = new Set();
  for (const [id, scenario] of Object.entries(recording.scenarios)) {
    if (scenario.absent) continue;
    for (const { sink, text } of sinksOf(scenario)) {
      const say = (what) => out.add(`${id} ${sink}: ${what}`);
      const views = viewsOf(text);
      if (TOKEN.test(text)) say('the access token');
      if (!OF_THE_APP.test(sink)) for (const [what, value] of CREDENTIALS) if (views.some((view) => view.includes(value))) say(what);
      if (/^(?:stdout|stderr|telemetry)$/.test(sink)) {
        if (ADDRESS.test(text)) say('a request address with its query');
        if (PRIVATE.test(text)) say('a private folder');
      }
      if (sink === 'telemetry') for (const [what, value] of [['the environment', 'contoso.crm.dynamics.com'], ['the account', 'maker@contoso.onmicrosoft.com'], ['the app folder', '<RUN>']]) if (text.includes(value)) say(what);
    }
  }
  return [...out].sort();
}

/** What the version under test lets out and the released version does not. */
function newLeaksOf(base, head) {
  const before = new Set(leaksOf(base));
  return leaksOf(head).filter((line) => !before.has(line));
}

module.exports = { leaksOf, newLeaksOf };