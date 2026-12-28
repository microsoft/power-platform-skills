'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const script = path.resolve(__dirname, '..', 'check-routes.js');

function makeProject(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-routes-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [relativePath, content] of Object.entries(files)) {
    const file = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return root;
}

function run(projectRoot) {
  return spawnSync(process.execPath, [script, '--json'], {
    cwd: projectRoot,
    encoding: 'utf8',
  });
}

test('does not require useLocalSearchParams when navigation sends zero params', (t) => {
  const root = makeProject(t, {
    'app/index.tsx': `
      import { useRouter } from 'expo-router';
      export default function Index() {
        const router = useRouter();
        return <Button onPress={() => router.push('/home')} />;
      }
    `,
    'app/home.tsx': 'export default function Home() { return null; }',
  });

  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).findings, []);
});

test('reports a route file that conflicts with its same-name child folder', (t) => {
  const root = makeProject(t, {
    'app/incidents/[id].tsx': 'export default function Detail() { return null; }',
    'app/incidents/[id]/review.tsx': 'export default function Review() { return null; }',
  });

  const result = run(root);
  assert.equal(result.status, 1);
  const findings = JSON.parse(result.stdout).findings;
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, 'file-folder-route-collision');
  assert.equal(findings[0].route, '/incidents/[id]');
});

test('matches a static sibling route ahead of a dynamic [id] route', (t) => {
  const root = makeProject(t, {
    'app/(app)/opportunities/[id].tsx': `
      import { useLocalSearchParams } from 'expo-router';
      export default function Detail() {
        const { id } = useLocalSearchParams<{ id: string }>();
        return null;
      }
    `,
    'app/(app)/opportunities/form.tsx': `
      import { useLocalSearchParams } from 'expo-router';
      export default function Form() {
        const { editId } = useLocalSearchParams<{ editId?: string }>();
        return null;
      }
    `,
    'app/(app)/home.tsx': `
      import { useRouter } from 'expo-router';
      export default function Home() {
        const router = useRouter();
        return <Button onPress={() => router.push({ pathname: '/(app)/opportunities/form', params: { editId: 'opp-1' } })} />;
      }
    `,
  });

  const result = run(root);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).findings, []);
});

test('reads parameter names, not their values, and matches the route Expo Router would open', (t) => {
  const screen = (params) => `import { useLocalSearchParams } from 'expo-router';
export default function Screen() { useLocalSearchParams<{ ${params} }>(); return null; }`;
  const root = makeProject(t, {
    'app/(app)/items/form.tsx': screen('editId?: string; mode?: string'),
    'app/(app)/items/[id]/photos.tsx': screen('id: string'),
    'app/(app)/items/new/[step].tsx': screen('step: string; draftId?: string'),
    'app/(app)/docs/[...slug].tsx': screen('slug: string[]'),
    'app/(app)/home.tsx': `import { useRouter } from 'expo-router';
export default function Home() {
  const router = useRouter();
  router.navigate({ pathname: '/(app)/items/form', params: { editId: item.id, mode: open ? 'edit' : 'new' } });
  router.push('/items/new/photos?draftId=d1');
  router.push('/docs/intro');
  return null;
}`,
  });
  const clean = run(root);
  assert.equal(clean.status, 0, clean.stdout);

  fs.writeFileSync(path.join(root, 'app/(app)/home.tsx'), `import { useRouter } from 'expo-router';
export default function Home() { const router = useRouter(); router.push({ pathname: '/(app)/items/form', params: { editId, zone } }); return null; }`);
  const dropped = run(root);
  assert.equal(dropped.status, 1, 'the last shorthand name counts too');
  assert.deepEqual(JSON.parse(dropped.stdout).findings[0].missingParams, { zone: 'query' });

  // Escaped quotes inside string values must not terminate the string early and hide following params.
  fs.writeFileSync(path.join(root, 'app/(app)/items/form.tsx'), screen('title?: string'));
  fs.writeFileSync(path.join(root, 'app/(app)/home.tsx'), `import { useRouter } from 'expo-router';
export default function Home() { const router = useRouter(); router.push({ pathname: '/(app)/items/form', params: { title: 'Don\\'t forget', zone: 'north' } }); return null; }`);
  const escaped = run(root);
  assert.equal(escaped.status, 1, 'params after an escaped quote must still be checked');
  assert.deepEqual(JSON.parse(escaped.stdout).findings[0].missingParams, { zone: 'query' });
});
