'use strict';

// New apps are written in Tailwind classes and bare v3 token names. These cases cover problems the
// validators used to miss there, and correct screens they used to block.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { classNames } = require('../../hooks/validate-tailwind-classes');

const HOOKS = path.resolve(__dirname, '../../hooks');
const TAILWIND = "import { Text, View } from '@tamagui/tailwind';\n";

function run(validator, content, cwd = os.tmpdir()) {
  const result = spawnSync(process.execPath, [path.join(HOOKS, validator)], {
    cwd,
    encoding: 'utf8',
    input: JSON.stringify({ cwd, tool_name: 'Write', tool_input: { file_path: path.join(cwd, 'app', '(app)', 'home.tsx'), content } }),
  });
  return { status: result.status, stderr: result.stderr };
}

function verdicts(validator, cases) {
  for (const [name, content, blockedFor] of cases) {
    const { status, stderr } = run(validator, content);
    if (blockedFor) {
      assert.equal(status, 2, `${name} should be blocked`);
      assert.match(stderr, blockedFor, name);
    } else assert.equal(status, 0, `${name} should pass:\n${stderr}`);
  }
}

test('screen quality understands Tailwind apps', () => {
  verdicts('validate-screen-quality.js', [
    ['a fixed colour in a class', `${TAILWIND}<View className="p-4 bg-[#ffffff]" />`, /bg-\[#ffffff\]/],
    ['a stock palette fill', `${TAILWIND}<View className="bg-white p-4" />`, /bg-white/],
    ['white text on a photo', `${TAILWIND}<Text className="text-white">Pier 4</Text>`, null],
    ['theme classes', `${TAILWIND}<View className="bg-surface1 border border-surface3" />`, null],
    ['an unpainted safe area', `${TAILWIND}<SafeAreaView edges={['top']} style={{ flex: 1 }}><View /></SafeAreaView>`, /SafeAreaView has no background/],
    ['a painted safe area', `${TAILWIND}<SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: theme.surface0.val }}><View /></SafeAreaView>`, null],
    ['a 30pt button', `${TAILWIND}<Button size="sm" onPress={retry}><Button.Text>Retry</Button.Text></Button>`, /Small mobile touch/],
    ['a small button with room to press', `${TAILWIND}<Button size="sm" minH={44} onPress={retry}><Button.Text>Retry</Button.Text></Button>`, null],
    ['a pressable View with no role', `${TAILWIND}<View className="p-4" onPress={open}><Text>Open</Text></View>`, /missing accessibility roles/],
  ]);
});

test('buttons are read as a whole: labels after the icon, text inside, and nested rows', () => {
  verdicts('validate-screen-quality.js', [
    ['a label after the icon prop', '<Button minH={44} onPress={go} icon={<Ionicons name="person-outline" size={20} />} aria-label="Profile" />', null],
    ['an icon with no label', '<Button minH={44} onPress={go} icon={<Ionicons name="person-outline" size={20} />} />\n<Button minH={44} onPress={save}><Button.Text>Save</Button.Text></Button>', /Icon-only controls/],
    ['an icon beside text', '<Button minH={44} onPress={go} icon={<Ionicons name="add" size={20} />}><Button.Text>Add item</Button.Text></Button>', null],
    ['a fixed-width icon button without px={0}', '<Button width={44} height={44} rounded={22} onPress={add} icon={<Ionicons name="add" size={18} />} aria-label="Increase" />', /missing px=\{0\}/],
    ['a fixed-width icon-child button without px={0}', '<Button w={48} h={48} onPress={close} aria-label="Close"><Ionicons name="close" size={20} /></Button>', /missing px=\{0\}/],
    ['a fixed-width icon button with px={0}', '<Button width={44} height={44} px={0} rounded={22} onPress={add} icon={<Ionicons name="add" size={18} />} aria-label="Increase" />', null],
    ['a fixed-width circular icon button', '<Button width={44} height={44} circular onPress={add} icon={<Ionicons name="add" size={18} />} aria-label="Increase" />', null],
    ['a control nested below an inner View', '<View role="button" onPress={open}><View><Text>Title</Text></View><Pressable onPress={remove}><Text>Remove</Text></Pressable></View>', /Nested touch targets/],
    ['an apostrophe in a comment', "<Pressable\n  // The row's main action opens the order\n  onPress={open}\n>\n  <Button minH={44} onPress={remove}><Button.Text>Remove</Button.Text></Button>\n</Pressable>", /Nested touch targets/],
    ['siblings after a commented tag', "<XStack\n  // Header doesn't scroll\n>\n  <Text>You don't have any orders yet</Text>\n</XStack>\n<Button minH={44} onPress={add}><Button.Text>Add</Button.Text></Button>", null],
  ]);
});

test('faint text is caught in every spelling', () => {
  verdicts('validate-color-contrast.js', [
    ['a v2 token', '<Text color="$color8">Late</Text>', /low-contrast/],
    ['a bare v3 token', '<Text color="color8">Late</Text>', /low-contrast/],
    ['a class', '<Text className="text-3 text-text3">Late</Text>', /low-contrast/],
    ['readable classes', '<Text className="text-3 text-text1">Late</Text>', null],
    ['unannotated raw hex stays blocked', '<View bg="#123456" />', /hex-on-color-prop/],
    ['explicit brand-exception allows intentional hex', '<View bg="#123456" /> // brand-exception', null],
    ['unannotated low-alpha border stays blocked', '<View borderColor="rgba(255,255,255,0.2)" />', /low-alpha border/],
    ['explicit decorative-border allows subtle hairline', '<View borderColor="rgba(255,255,255,0.2)" /> // decorative-border', null],
    ['low-alpha text is never exempted by decorative-border', '<Text color="rgba(255,255,255,0.5)">Hi</Text> // decorative-border', /low-alpha text/],
  ]);
});

test('class names are read from real JSX attributes only, skipping conditions, comments, and ordinary strings', () => {
  const names = (source) => classNames(source).map(({ name }) => name);
  assert.deepEqual(names('<View className="p-4 gap-2" />'), ['p-4', 'gap-2']);
  assert.deepEqual(names("<View className={status === 'open' ? 'bg-a' : \"bg-b\"} />"), ['bg-a', 'bg-b']);
  assert.deepEqual(names("<View className={`p-4 ${late && 'border-x'} bg-${tone} flex-1`} />"), ['p-4', 'border-x', 'flex-1']);
  assert.deepEqual(names('<View style={{ flex: 1 }} title="not a class" />'), []);
  // Condition arguments (such as Array#includes) and unsupported helper calls are not class names.
  assert.deepEqual(
    names("<View className={['overdue', 'late'].includes(item.status) ? 'bg-surface1' : 'bg-surface0'} />"),
    ['bg-surface1', 'bg-surface0'],
  );
  assert.deepEqual(
    names("<View className={`p-4 ${['overdue', 'late'].includes(item.status) && 'border-x'}`} />"),
    ['p-4', 'border-x'],
  );
  assert.deepEqual(names("<View className={buildClasses('overdue', 'late')} />"), []);
  // Comments, ordinary strings, and JSX text are never JSX className attributes.
  assert.deepEqual(
    names(`
      // Removed className="shadow-sm"
      /* Old: className="bg-gray-100" */
      const doc = 'Example: className="shadow-sm"';
      const tpl = \`Use className="text-muted"\`;
      export const Screen = () => <Text>className="shadow-sm"</Text>;
    `),
    [],
  );
  // Comparisons with `<` before JSX still allow scanning subsequent real JSX tags.
  assert.deepEqual(names('if (a < b && c > 0) return <View className="p-4" />;'), ['p-4']);
});

test('a class the installed theme does not know is blocked, with its line', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tailwind-classes-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = {
    'package.json': '{}',
    'tamagui.config.ts': "exports.tamaguiConfig = { known: ['p-4', 'bg-surface1'] };",
    // Stand-ins for the installed packages, with the real resolver's behaviour for unknown names.
    'node_modules/@tamagui/tailwind/index.js': "exports.parseStaticStyle = (name, config) => (config.known.includes(name) ? { style: name } : { className: name });",
    'node_modules/typescript/index.js': 'exports.ModuleKind = {}; exports.ScriptTarget = {}; exports.transpileModule = (source) => ({ outputText: source });',
  };
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  assert.equal(run('validate-tailwind-classes.js', `${TAILWIND}<View className="p-4 bg-surface1" />`, root).status, 0);
  const dead = run('validate-tailwind-classes.js', `${TAILWIND}<View className="p-4 shadow-sm" />`, root);
  assert.equal(dead.status, 2);
  assert.match(dead.stderr, /shadow-sm \(line 2\)/);

  fs.rmSync(path.join(root, 'tamagui.config.ts'));
  const unchecked = run('validate-tailwind-classes.js', `${TAILWIND}<View className="shadow-sm" />`, root);
  assert.equal(unchecked.status, 0, 'a theme that will not load is not the screen\'s fault');
  assert.match(unchecked.stderr, /were not checked/);
});
