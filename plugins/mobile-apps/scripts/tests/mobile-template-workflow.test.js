'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const { shellBlocks } = require('./helpers/markdown-shell-blocks');
const { createSkillEntry } = require('./helpers/create-skill');

const root = path.resolve(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const updates = read('skills/check-updates/SKILL.md');
// The router with the branches it includes (template acquisition, creation continuation).
const create = createSkillEntry();
// Each build order explains template preparation in its own flow: data model first in its Step 5,
// screens first in the reference its Step 3.2 points to.
const preparation = ['data-model-first.md', 'template-preparation.md']
  .map((file) => [file, read(`skills/create-mobile-app/references/${file}`)]);
const lifecycle = read('shared/references/mobile-release-lifecycle.md');

test('native updates are evaluated independently of outdated-host discovery', () => {
  assert.match(updates, /even when the host is absent from `outdated\.json`/);
  assert.match(updates, /The plan below reads the recorded source state and installed host identity/);
  assert.match(updates, /Equal supported targets are valid/);
  assert.match(updates, /Do not require or fabricate template advancement/);
  assert.match(updates, /even if `hostInstallRequired` is false/);
  assert.match(updates, /normal CLI apply even with an empty plan/);
  assert.doesNotMatch(updates, /Do not run `upgrade-template`/);
});

test('metadata-current apps still rehearse Host-owned installation health checks', () => {
  const row = updates.match(/^\| `current` \|.*$/m)?.[0];
  assert.ok(row);
  assert.match(row, /metadata only/);
  assert.match(row, /Always rehearse normal CLI apply even with an empty plan/);
  assert.match(row, /only the Host can declare installation\/validation unnecessary/);
  assert.doesNotMatch(row, /Otherwise continue|no install\/migration is needed/);
  assert.match(lifecycle, /always rehearse normal CLI apply/);
});

test('rehearsal, full-chain approval, drift checks and recovery are separate gates', () => {
  const rehearsal = updates.indexOf('Test the upgrade in a copy of my app');
  const transaction = updates.indexOf('clean full-chain plan');
  const approval = updates.indexOf('Apply the tested upgrade to my app');
  const apply = updates.indexOf('### Apply only the approved plan');
  assert.ok(rehearsal >= 0 && rehearsal < transaction && transaction < approval && approval < apply);
  assert.doesNotMatch(updates, /repeat dry-run and apply until/);
  assert.match(updates, /nonzero preview is never automatically a clean plan/);
  assert.match(updates, /`--no-install` to simulate state advancement/);
  assert.match(updates, /under `<working_dir>`/);
  assert.match(updates, /Changed inputs invalidate approval/);
  assert.match(updates, /restore only touched files/);
  assert.match(updates, /rollback or journal recovery cannot complete safely/);
  assert.match(updates, /Never report `DONE` for a partial migration/);
  assert.match(updates, /Skipping excludes all coupled packages/);
});

test('upgrade failures require actionable app-owned repairs without weakening validation', () => {
  assert.match(updates, /For every failed preparation, install, migration or validation check/);
  assert.match(updates, /Explain the failure, its impact and a concrete possible fix/);
  assert.match(updates, /minimal app-owned source\/configuration fixes in the test copy/);
  assert.match(updates, /Test-copy approval covers these\s+repairs, not original-app edits/);
  assert.match(updates, /never\s+weaken types\/checks, suppress diagnostics or disable offline/);
  assert.match(updates, /Rerun the failed check, then all mandatory checks and relevant existing app\s+tests/);
  assert.match(updates, /including the approved app-code fixes in their rehearsed order/);
  assert.match(updates, /After successful recovery, diagnose and repair the failure in the test copy/);
  assert.match(updates, /Existing plugin-restart, publication, approval and recovery gates still apply/);
  assert.match(updates, /Never patch npm packages via `node_modules`, `patch-package`/);
});

test('Expo recovery follows SDK documentation without bypassing the selected Host', () => {
  const start = updates.indexOf("### Follow Expo's upgrade and recovery steps");
  const recovery = updates.slice(start, updates.indexOf('## Step 1:', start));
  assert.ok(start >= 0);
  assert.match(recovery, /https:\/\/docs\.expo\.dev\/workflow\/upgrading-expo-sdk-walkthrough\//);
  assert.match(recovery, /changelogs for every SDK crossed/);
  assert.match(recovery, /one SDK at a time/);
  assert.match(recovery, /Host owns the exact Expo target/);
  assert.match(recovery, /Keep compatible managed ranges/);
  assert.match(recovery, /test copy's installed/);
  assert.match(recovery, /node "<preview-expo-cli>" install --fix --npm/);
  assert.match(recovery, /alignment is\s+covered by rehearsal approval/);
  assert.match(recovery, /ask again only for changes outside its scope/);
  assert.match(recovery, /Do not force offline\s+mode for repairs/);
  assert.match(recovery, /selected Host's Expo target, managed declarations and overrides/);
  assert.match(recovery, /restore only this repair's changes/);
  assert.match(recovery, /config --type introspect --json/);
  assert.match(recovery, /raw captured output private/);
  assert.match(recovery, /Host leaves `android`\/`ios` unchanged/);
  assert.match(recovery, /separate native\s+build workflow/);
  assert.match(recovery, /Preserve manually maintained native projects/);
  assert.match(recovery, /Do not substitute Expo repair for the Host transaction/);
});

test('Host owns native updates and lock resolution without additional skill gates', () => {
  assert.match(updates, /Host owns the exact Expo target, React Native and relevant\s+`@microsoft\/power-apps-native-\*` updates/);
  assert.match(updates, /missing or stale customer locks are not a skill-side blocker/);
  assert.match(updates, /Do not require template-lock equality, freeze old transitives or add lock validation/);
  assert.match(updates, /Host owns supported-input validation, npm resolution and lock updates/);
  assert.match(updates, /allow npm lock differences within approved declarations/);
  assert.match(updates, /Reuse successful Host Expo\/Doctor checks/);
  assert.doesNotMatch(updates, /Keep the copied manifest and lock unchanged|--package-lock=false/);
  const rehearsal = updates.slice(updates.indexOf('5. Apply the clean full-chain plan'),
    updates.indexOf('7. Present the'));
  assert.doesNotMatch(rehearsal, /app\/login\.tsx|LoginFooter/);
  assert.doesNotMatch(rehearsal, /then runs one strict `npm install`/);
});

test('Expo recovery after rollback cannot repair the app using its old SDK', () => {
  const start = updates.indexOf("### Follow Expo's upgrade and recovery steps");
  const recovery = updates.slice(start, updates.indexOf('## Step 1:', start));
  const guard = recovery.indexOf('installed Expo version matches the reviewed target');
  const fix = recovery.indexOf('node "<preview-expo-cli>" install --fix --npm');
  assert.ok(guard >= 0 && fix > guard);
  assert.match(recovery, /do\s+not run target-SDK repairs against that rolled-back tree/);
  assert.match(recovery, /acquire --destination "<repair_dir>" --host-version "<exact-host-version>"/);
  assert.match(recovery, /probe's Expo version\s+matches the target/);
  assert.match(recovery, /node "<probe-expo-cli>" install <affected-packages> --fix --npm/);
  assert.match(recovery, /from the probe's directory/);
  assert.match(recovery, /Never copy the probe's lock or\s+`node_modules` into the app/);
  assert.match(recovery, /test copy, then retry the Host transaction/);
  assert.match(recovery, /export --platform android/);
  assert.match(recovery, /export --platform ios/);
  assert.match(recovery, /separate `expo-doctor` package at\s+the Host's pinned version/);
});

test('upgrade commands are shell-portable and exclude native build tooling', () => {
  const commands = [
    ...shellBlocks(updates, 'text').filter(block => /^(?:node|npm) /m.test(block)),
    ...[...updates.matchAll(/`([^`\r\n]+)`/g)]
      .map(match => match[1]).filter(command => /^(?:node|npm|npx|copilot|claude) /.test(command)),
  ];
  assert.ok(commands.some(command => command.startsWith('npm outdated ')));
  assert.ok(commands.some(command => command.includes('snapshot-native')));
  for (const command of commands) {
    assert.doesNotMatch(command, /\$\{|\$\(|&&|\|\||\s[<>]\s|\\\s*$/m, command);
    assert.doesNotMatch(command, /(?:^|\s)(?:mkdir|cp|rm|sed|grep|cd|brew|pod|xcrun|xcodebuild|xattr|codesign|prebuild)(?:\s|$)/, command);
    assert.doesNotMatch(command, /'<[^>]+>'/, command);
    if (command.includes('.js')) assert.match(command, /^node "/);
  }
  assert.equal(shellBlocks(updates, 'bash').length, 0);
  assert.match(updates, /set each\s+process's working directory explicitly/);
  assert.match(updates, /UTF-8 output files and cleanup, not shell utilities or\s+redirection/);
  assert.match(updates, /Do not run native\s+prebuild, CocoaPods, Xcode or platform builds in this skill/);
  assert.match(updates, /Android\/iOS\s+JavaScript exports are portable and still required/);
});

test('local workflows carry unverified compatibility without gating installation or startup', () => {
  assert.match(create, /resolve-mobile-release\.js[^\n]*--local-development/);
  assert.match(create, /Compatibility warnings do not block installation, preparation or trying the app/);
  assert.match(create, /do not add a pre-start\s+repair gate/);
  assert.match(lifecycle, /packageCompatibility: "unverified"/);
  assert.match(lifecycle, /not a resolved release or evidence\s+of native support/);
  assert.match(lifecycle, /If Dev Player actually fails,\s+invoke `\/debug-app`/);
  assert.match(lifecycle, /Deployment still requires\s+strict project\/base validation/);
  const shared = read('shared/shared-instructions.md');
  const validation = shellBlocks(shared).find(block => block.includes('scripts/validate-mobile-files.js'));
  assert.match(validation, /--local-development/);
  assert.match(read('skills/edit-app/SKILL.md'), /resolve-mobile-release\.js[^\n]*--local-development/);
  assert.match(read('skills/debug-app/SKILL.md'), /compare the actual Player runtime and installed\s+package versions/);
  for (const file of [
    'agents/native-app-planner.md', 'agents/screen-planner.md', 'agents/screen-builder.md',
    'skills/create-mobile-app/references/requirements-discovery.md',
  ]) assert.match(read(file), /local-development-only/, file);
  for (const helper of ['add-camera', 'add-geolocation', 'add-pdf-report', 'add-pdf-viewer', 'add-pen-input']) {
    assert.match(read(`skills/add-native/${helper}/SKILL.md`), /resolve-mobile-release\.js[^\n]*--local-development/, helper);
  }
});

test('strict template discovery is limited to empty targets, not existing fresh starters', () => {
  const acquisition = create.slice(create.indexOf('**New/empty-directory acquisition only:**'),
    create.indexOf('**Existing fresh starters, installed or awaiting installation:**'));
  assert.match(acquisition, /discover published template versions through npm/);
  assert.match(acquisition, /resolve-mobile-release\.js --template-version/);
  assert.match(acquisition, /`BLOCKED` before scaffolding/);
  const existing = create.slice(create.indexOf('**Existing fresh starters, installed or awaiting installation:**'),
    create.indexOf('**Fresh template required for creation.**'));
  assert.match(existing, /skip npm template discovery and strict `--template-version` resolution/);
  assert.match(existing, /shipped-lock installation and local diagnostic/);
  assert.ok(create.indexOf('before any registry request') < create.indexOf('**New/empty-directory acquisition only:**'));
});

test('individual package failures allow approved repairs or safe skipping, not immediate abandonment', () => {
  const packageUpdates = updates.slice(updates.indexOf('For each approved JavaScript-only package update in Steps 3 and 4:'));
  assert.match(packageUpdates, /any approved app-code repair files \(including modes and absent-file state\)/);
  assert.match(updates, /obtain approval and back up additional\s+app-code repair files before editing them/);
  assert.match(packageUpdates, /If any command fails, follow the repair loop above/);
  assert.match(packageUpdates, /If the user declines the repair, restore safely, record the package as skipped and continue/);
  assert.match(packageUpdates, /stop mutations if restoration is unsafe/);
  assert.doesNotMatch(packageUpdates, /return `BLOCKED` with the failed command, and do not offer later packages/);
});

test('JavaScript updates retain approval and audit safeguards without native bumps', () => {
  assert.match(updates, /Skip package.*recommended default/);
  assert.match(updates, /validate-mobile-files\.js" --upgrade-only/);
  assert.equal((updates.match(/npm outdated --json --depth=0/g) || []).length, 1);
  assert.doesNotMatch(updates, /Run `npm install --ignore-scripts`/);
  assert.match(updates, /installed transitive closure adds native code/);
  assert.match(updates, /isDirect: true/);
  assert.match(updates, /Ignore string-only `via` rollups/);
  assert.match(updates, /SDK\/native alignment belongs to Step 2/);
  for (const checkpoint of [
    'check_mobile_app_plugin_version', 'update_native_host_dependency',
    'update_microsoft_dependencies', 'update_remaining_npm_dependencies',
  ]) assert.ok(updates.includes(`\`${checkpoint}\``), checkpoint);
});

test('JavaScript package updates check installed native drift before accepting changes and roll back failures', () => {
  const javascript = updates.slice(updates.indexOf('## Step 3:'));
  const snapshot = javascript.indexOf('snapshot-native');
  const install = javascript.indexOf('Install with `--ignore-scripts`');
  const check = javascript.indexOf(' check-native ');
  assert.ok(snapshot >= 0 && snapshot < install && install < check);
  const commands = shellBlocks(javascript, 'text');
  assert.equal(commands.length, 2);
  assert.match(commands[0], /snapshot-native[\s\S]*--project-root "<working_dir>"/);
  assert.match(commands[1], /check-native[\s\S]*--baseline "<working_dir>\/\.tmp\/dependency-maintenance\/native-before\.json"/);
  assert.match(javascript, /A failed snapshot blocks installation/);
  assert.match(javascript, /Do not recapture the\s+baseline after installation/);
  assert.match(javascript, /including `check-native`, restore that package's snapshot/);
  assert.match(javascript, /does\s+not replace `check-native`/);
  assert.doesNotMatch(updates.slice(0, updates.indexOf('## Step 3:')), /snapshot-native|check-native/);
  assert.match(lifecycle, /Host-owned native migration\/repair/);
});

test('registry authentication recovery preserves the reviewed feed and interrupted-install boundary', () => {
  assert.match(updates, /For `E401`, pause mutations/);
  assert.match(updates, /user-approved credential-provider command against its `\.npmrc`/);
  assert.match(updates, /do not replace the project `\.npmrc`/);
  assert.match(updates, /retry the same reviewed publication/);
  assert.match(updates, /project-scoped journal and recovery instructions before resuming/);
});

test('shared failure guidance cannot override release-owned dependency and Babel recovery', () => {
  const shared = read('shared/shared-instructions.md');
  const start = shared.indexOf('### Dependency installation / SDK validation failures');
  const end = shared.indexOf('### Native run or web run failures', start);
  assert.ok(start >= 0 && end > start);
  const failures = shared.slice(start, end);
  assert.match(failures, /existing configured registry/);
  assert.match(failures, /Do not switch registries/);
  assert.match(failures, /Expo `install --fix` recovery in the test copy/);
  assert.match(failures, /approved recovery/);
  assert.match(failures, /selected Host's dependency contract/);
  assert.match(failures, /Do not append `react-native-reanimated\/plugin`/);
  assert.doesNotMatch(failures, /Run `npx --no-install expo install --fix`|Likely an internal-feed-only package/);

  const customization = read('template/CUSTOMIZATION.md');
  assert.match(customization, /legacy test fixture/);
  assert.match(customization, /does not update the dependencies/);
  assert.match(customization, /Run `\/check-updates`/);
  assert.doesNotMatch(customization, /host@latest/);

  const quality = read('docs/base-template-quality-fixes.md');
  assert.match(quality, /telemetry may initialize a missing `expo\.extra\.telemetry\.appInstanceId`/);
  assert.doesNotMatch(quality, /identity is minted only after `proceed`/);

  const cli = read('shared/cli-binary.md');
  assert.match(cli, /exposes only `pa`/);
  assert.match(cli, /approved same-lock restoration/);
  assert.match(cli, /Re-supply `\$PA` and `PA_KIND` in every fresh shell/);
  assert.doesNotMatch(cli, /Both are installed together|mobile skills never bootstrap dependencies themselves/);
});

test('requested Metro smoke tests distinguish bundle compilation from runtime behavior', () => {
  assert.match(updates, /a responding `\/status` endpoint alone does not verify bundling/);
  assert.match(updates, /load the intended route and exercise the customer\s+workflow/);
  assert.match(updates, /Report bundle and\s+runtime results separately/);
  assert.match(updates, /do not fabricate\s+environment\/auth configuration/);
});

test('creation resolves immutable published package metadata before planning or data mutations', () => {
  assert.match(create, /Missing or incompatible published package metadata means `BLOCKED` before scaffolding or data-platform mutations/);
  assert.match(create, /mobile-template-lifecycle\.js acquire/);
  assert.match(create, /Separately approve dependency installation/);
  assert.match(create, /Never run acquisition over a non-empty directory/);
  assert.match(create, /Pass its sanitized compatibility context to every planner\/builder/);
  for (const [file, source] of preparation) {
    assert.match(source, /`app\.json` byte-for-byte/, file);
    assert.match(source, /project-rooted aliases/, file);
    assert.doesNotMatch(source, /Assume the upstream template ships it/, file);
  }
  assert.doesNotMatch(create, /npx degit|template#main/);
  assert.match(lifecycle, /no plugin-owned release catalogue/);
  assert.match(lifecycle, /host's `compatibility\/current\.json` owns/);
  assert.match(updates, /npm outdated --json --depth=0/);
  assert.match(updates, /--host-version "<exact-host-version>"/);
  assert.doesNotMatch(updates, /--release "<release-id>"|empty production catalogue/);
  assert.match(lifecycle, /Per-customer optional-permission selection during wrapping\s+is not part/);
  assert.match(create, /mobile-template-lifecycle\.js destination --destination/);
  assert.match(create, /does\s+not apply to an existing app or a creation continuation/);
  assert.match(create, /missing root remains `BLOCKED`/);
  assert.match(create, /Only after acquisition\s+approval may the package CLI create the destination/);
  const readme = read('README.md');
  assert.ok(readme.indexOf('copilot plugin install') < readme.indexOf('resolve-mobile-release.js'));
  assert.ok(readme.indexOf('export PLUGIN_ROOT=') < readme.indexOf('resolve-mobile-release.js'));
});

test('release workflow command extraction accepts LF and Windows CRLF checkouts', () => {
  for (const [file, language] of [['README.md', 'sh'], ['shared/references/mobile-release-lifecycle.md', 'bash']]) {
    const normalized = read(file).replace(/\r\n/g, '\n');
    const commands = shellBlocks(normalized, language);
    assert.ok(commands.length > 0);
    assert.deepEqual(shellBlocks(normalized.replace(/\n/g, '\r\n'), language), commands);
  }
});

test('README creation never installs after failed resolution, acquisition or directory entry', t => {
  const commands = shellBlocks(read('README.md'), 'sh').find(block => block.includes('--destination ./my-mobile-app'));
  assert.ok(commands);
  const bashPaths = process.platform === 'win32'
    ? (spawnSync('where.exe', ['bash'], { encoding: 'utf8' }).stdout || '').split(/\r?\n/)
    : [];
  const bash = bashPaths.find(entry => /[\\/]Git[\\/]/i.test(entry)) || 'bash';
  const stubs = `
node() {
  case "$1" in
    */resolve-mobile-release.js) [ "$FAILURE_STAGE" != resolution ] ;;
    */mobile-template-lifecycle.js)
      [ "$FAILURE_STAGE" != acquisition ] || return 1
      [ "$FAILURE_STAGE" != directory ] || return 0
      "$REAL_NODE" -e 'require("node:fs").mkdirSync("my-mobile-app")'
      ;;
    *) return 99 ;;
  esac
}
npm() {
  [ "$1" = ci ] || return 98
  "$REAL_NODE" -e 'const fs=require("node:fs"); fs.writeFileSync("install-ran.txt", fs.realpathSync.native(process.cwd()))'
}
`;
  for (const failure of ['resolution', 'acquisition', 'directory', 'none']) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mobile creation owner's "));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const destination = path.join(directory, 'my-mobile-app');
    if (failure === 'acquisition') {
      fs.mkdirSync(destination);
      fs.writeFileSync(path.join(destination, 'customer.txt'), 'preserve customer content');
    }
    const result = spawnSync(bash, ['-s'], {
      cwd: directory, input: `${stubs}\n${commands}`, encoding: 'utf8', timeout: 10000,
      env: {
        ...process.env, FAILURE_STAGE: failure, PLUGIN_ROOT: '/fixture plugin',
        REAL_NODE: process.execPath.replaceAll('\\', '/'),
      },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status === 0, failure === 'none', result.stderr);
    assert.equal(fs.existsSync(path.join(directory, 'install-ran.txt')), false);
    assert.equal(fs.existsSync(path.join(destination, 'install-ran.txt')), failure === 'none');
    if (failure === 'none') {
      assert.equal(fs.readFileSync(path.join(destination, 'install-ran.txt'), 'utf8'), fs.realpathSync.native(destination));
    }
    if (failure === 'acquisition') {
      assert.equal(fs.readFileSync(path.join(destination, 'customer.txt'), 'utf8'), 'preserve customer content');
    }
  }
});

test('developer quickstarts select latest or an exact version and keep installation in the created app', t => {
  const readme = read('README.md');
  const commands = shellBlocks(readme, 'sh').filter(block => block.startsWith('npx @microsoft/power-apps-native-template@'));
  assert.equal(commands.length, 2);
  assert.ok(readme.indexOf(commands[0]) < readme.indexOf('<details>'));
  assert.ok(readme.indexOf(commands[0]) < readme.indexOf('copilot plugin install'));
  assert.match(readme, /Agents keep the creation skill's verified release selection and separate/);
  const bashPaths = process.platform === 'win32'
    ? (spawnSync('where.exe', ['bash'], { encoding: 'utf8' }).stdout || '').split(/\r?\n/)
    : [];
  const bash = bashPaths.find(entry => /[\\/]Git[\\/]/i.test(entry)) || 'bash';
  const stubs = `
npx() {
  [ "$#" -eq 2 ] || return 98
  printf "%s" "$1" > selected-template.txt
  [ "$FAILURE_STAGE" != creation ] || return 23
  "$REAL_NODE" -e 'require("node:fs").mkdirSync(process.argv[1])' "$2"
}
npm() {
  [ "$#" -eq 3 ] && [ "$1" = ci ] && [ "$2" = --prefix ] || return 97
  "$REAL_NODE" -e 'const fs=require("node:fs"),path=require("node:path"),root=fs.realpathSync.native(process.argv[1]);fs.writeFileSync(path.join(root,"install-ran.txt"),root)' "$3" || return 96
  [ "$FAILURE_STAGE" != installation ] || return 29
}
`;
  for (const [index, command] of commands.entries()) {
    for (const failure of ['creation', 'installation', 'none']) {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mobile quickstart owner's "));
      t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
      const destination = path.join(directory, 'my-mobile-app');
      fs.writeFileSync(path.join(directory, 'customer.txt'), 'preserve parent files');
      const result = spawnSync(bash, ['-s'], {
        cwd: directory, input: `${stubs}\n${command}`, encoding: 'utf8', timeout: 10000,
        env: { ...process.env, FAILURE_STAGE: failure, REAL_NODE: process.execPath.replaceAll('\\', '/') },
      });
      assert.equal(result.status, failure === 'creation' ? 23 : failure === 'installation' ? 29 : 0, result.stderr);
      assert.equal(fs.readFileSync(path.join(directory, 'selected-template.txt'), 'utf8'),
        `@microsoft/power-apps-native-template@${index === 0 ? 'latest' : '0.1.4'}`);
      assert.equal(fs.existsSync(path.join(directory, 'install-ran.txt')), false);
      assert.equal(fs.existsSync(path.join(destination, 'install-ran.txt')), failure !== 'creation');
      if (failure !== 'creation') {
        assert.equal(fs.readFileSync(path.join(destination, 'install-ran.txt'), 'utf8'), fs.realpathSync.native(destination));
      }
      assert.equal(fs.readFileSync(path.join(directory, 'customer.txt'), 'utf8'), 'preserve parent files');
    }
  }
});

test('README uses the documented VS Code plugin install route for this marketplace and plugin', () => {
  const readme = read('README.md');
  const match = readme.match(/\[install mobile-app\]\((https:\/\/vscode\.dev\/redirect\?[^)]+)\)/);
  assert.ok(match, 'Provide an HTTPS install link that works in GitHub-rendered Markdown');
  const redirect = new URL(match[1]);
  const install = new URL(redirect.searchParams.get('url'));
  const { REPO } = require(path.resolve(root, '../../site/lib/install-links.js'));
  const manifest = JSON.parse(read('.plugin/plugin.json'));
  assert.equal(install.protocol, 'vscode:');
  assert.equal(install.hostname, 'chat-plugin');
  assert.equal(install.pathname, '/install');
  assert.equal(install.searchParams.get('source'), REPO);
  assert.equal(install.searchParams.get('plugin'), manifest.name);
  assert.match(readme, /https:\/\/code\.visualstudio\.com\/docs\/agent-customization\/agent-plugins/);
  assert.doesNotMatch(readme, /@agentPlugins/);
});

test('deployment instructions require all three actual selected-base values', () => {
  const commands = shellBlocks(lifecycle).find(block => block.includes('--base-version'));
  assert.ok(commands);
  for (const option of ['version', 'fingerprint', 'runtime-version']) {
    assert.ok(commands.includes(`--base-${option} "<actual-base-${option}>"`));
  }
  assert.match(lifecycle, /Obtain all three values[\s\S]*from the selected deployment target/);
  assert.match(lifecycle, /not by copying expected policy values just to pass/);
});
