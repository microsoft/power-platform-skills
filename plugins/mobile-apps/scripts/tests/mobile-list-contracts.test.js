'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { findCursorViolations } = require('../../hooks/validate-dataverse-heavy-lists');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n?/g, '\n');

test('cursor calls accept type arguments but still reject bounded hooks and missing page triggers', () => {
  for (const call of ['useCursorListData<Item>', 'useInfiniteQuery<Array<Item>>', 'useCursorListData']) {
    assert.deepEqual(findCursorViolations(`${call}({}); <FlatList onEndReached={loadMore} />`), []);
  }
  assert.ok(findCursorViolations('useListData<Item>(() => service.getAll());')
    .some(message => message.includes('must not use `useListData`')));
  assert.ok(findCursorViolations('useCursorListData<Item>({}); <FlatList />')
    .some(message => message.includes('onEndReached')));
});

test('cursor screens validate the called entity list hook through the real barrel', t => {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-cursor-'));
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  const data = path.join(projectRoot, 'src/hooks/data');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'index.ts'), "export * from './items';");
  fs.writeFileSync(path.join(data, 'items.ts'), `
export function useItemList() { return useCursorListData<Item>({}); }
export function useOtherList() { return useListData<Item>(() => source.list()); }
`);
  const screen = `import { useItemList as useItems } from '@/hooks/data';
const { loadMore } = useItems(); <FlatList onEndReached={loadMore} />`;
  assert.deepEqual(findCursorViolations(screen, { projectRoot }), []);
  const bounded = findCursorViolations(screen.replaceAll('useItemList', 'useOtherList'), { projectRoot });
  assert.ok(bounded.some(message => message.includes('must not use `useListData`')));
  assert.ok(bounded.some(message => message.includes('must use `useCursorListData`')));
  assert.ok(findCursorViolations(screen.replaceAll('useItemList', 'useMissingList'), { projectRoot }).length);

  fs.mkdirSync(path.join(projectRoot, 'app'));
  const file = path.join(projectRoot, 'app/items.tsx');
  fs.writeFileSync(file, screen);
  fs.writeFileSync(path.join(projectRoot, 'native-app-plan.md'), '### Items\nFile: app/items.tsx\nPagination: cursor\n');
  const result = spawnSync(process.execPath, [path.join(root, 'hooks/validate-dataverse-heavy-lists.js')], {
    cwd: projectRoot,
    encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: file, content: screen } }),
  });
  assert.equal(result.status, 0, result.stderr);
});

function listHarness(fetchFn, opts) {
  const source = read('shared/samples/src/hooks/useListData.ts');
  // Execute the actual hook body with only its TS annotations removed, using
  // a small hook scheduler so this regression runs on Node 20 without React.
  const match = /\): UseListDataReturn<T> \{([\s\S]*)\n\}/.exec(source);
  assert.ok(match);
  const body = match[1]
    .replace(/useState<[^;]*?>/g, 'useState')
    .replace(/\(result\.error as \{ message: string \}\)/g, 'result.error');
  const states = [];
  const refs = [];
  let stateIndex = 0;
  let refIndex = 0;
  let focus;
  const useListData = vm.runInNewContext(`(function(fetchFn, opts) {${body}\n})`, {
    Error,
    useState(initial) {
      const index = stateIndex++;
      if (!(index in states)) states[index] = initial;
      return [states[index], value => {
        states[index] = typeof value === 'function' ? value(states[index]) : value;
      }];
    },
    useRef(initial) {
      const index = refIndex++;
      if (!(index in refs)) refs[index] = { current: initial };
      return refs[index];
    },
    useCallback: callback => callback,
    useFocusEffect: callback => { focus = callback; },
  });
  const render = () => {
    stateIndex = refIndex = 0;
    return useListData(fetchFn, opts);
  };
  render();
  return { render, focus: () => focus() };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('obsolete list completions cannot overwrite newer rows or clear their progress', async () => {
  const pending = [];
  const h = listHarness(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
  h.focus();
  h.render().onRefresh();
  pending[0].resolve({ data: [{ id: 'old' }] });
  await settle();
  assert.equal(h.render().items.length, 0);
  assert.equal(h.render().refreshing, true);
  pending[1].resolve({ data: [{ id: 'new' }] });
  await settle();
  assert.equal(h.render().items[0].id, 'new');
  h.render().refetch();
  h.render().refetch();
  pending[3].resolve({ data: [{ id: 'newest' }] });
  await settle();
  pending[2].reject(new Error('obsolete failure'));
  await settle();
  assert.equal(h.render().items[0].id, 'newest');
  assert.equal(h.render().error, null);
});

test('blur invalidates pending list work and a current refresh failure preserves rows', async () => {
  const pending = [];
  const h = listHarness(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
  const blur = h.focus();
  blur();
  pending[0].resolve({ data: [{ id: 'ignored' }] });
  await settle();
  assert.equal(h.render().items.length, 0);
  h.focus();
  pending[1].resolve({ data: [{ id: 'kept' }] });
  await settle();
  h.render().onRefresh();
  pending[2].reject(new Error('refresh failed'));
  await settle();
  assert.equal(h.render().items[0].id, 'kept');
  assert.equal(h.render().error, 'refresh failed');
  assert.equal(h.render().refreshing, false);
});

test('manual list requests clear busy flags on blur and ignore stale results', async () => {
  for (const action of ['refetch', 'onRefresh']) {
    let resolve;
    const h = listHarness(() => new Promise(done => { resolve = done; }), { manual: true });
    const blur = h.focus();
    assert.equal(h.render().loading, false);
    h.render()[action]();
    assert.equal(h.render()[action === 'refetch' ? 'loading' : 'refreshing'], true);
    blur();
    assert.equal(h.render().loading, false);
    assert.equal(h.render().refreshing, false);
    h.render().onRefresh();
    assert.equal(h.render().refreshing, false);
    h.focus();
    resolve({ data: [{ id: 'stale' }] });
    await settle();
    assert.equal(h.render().items.length, 0);
    assert.equal(h.render().loading, false);
    assert.equal(h.render().refreshing, false);
  }
});

test('list errors retain loaded rows instead of replacing them with fallback data', async () => {
  for (const fail of [
    () => Promise.resolve({ error: { message: 'service error' } }),
    () => Promise.reject(new Error('service error')),
  ]) {
    let fetch = () => Promise.resolve({ data: [{ id: 'loaded' }] });
    const h = listHarness(() => fetch(), { mockData: [{ id: 'fallback' }] });
    h.focus();
    await settle();
    fetch = fail;
    h.render().onRefresh();
    await settle();
    assert.equal(h.render().items[0].id, 'loaded');
    assert.equal(h.render().error, 'service error');
    assert.equal(h.render().refreshing, false);

    const empty = listHarness(fail, { mockData: [{ id: 'fallback' }] });
    empty.focus();
    await settle();
    assert.equal(empty.render().items[0].id, 'fallback');
    assert.equal(empty.render().error, 'service error');
  }
});

test('cursor refetch remains stable across query result changes', () => {
  const source = read('shared/samples/src/hooks/useCursorListData.ts');
  assert.match(source, /const \{ refetch: refetchQuery \} = cursorQuery/);
  assert.match(source, /void refetchQuery\(\);\s*\}, \[refetchQuery\]\)/);
});

test('list examples retain loaded rows on refresh failure', () => {
  const list = read('shared/samples/screen-list.tsx');
  assert.match(list, /loading && items\.length === 0 \?/);
  assert.match(list, /error && items\.length === 0 \?/);
  assert.match(list, /error && items\.length > 0/);
  const field = read('shared/samples/screen-industry-field.tsx');
  assert.match(field, /\{items\.length > 0 && \(\s*<FlatList/);
});
