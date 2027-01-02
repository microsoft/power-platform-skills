'use strict'; // @test area=download layer=root kind=guard
// A paged read lets each page go before it asks for the next (engine/managed/later-pages.js): while page n is being requested, no
// earlier page of the same read — its answer body, its value[] list, or a row the caller does not keep — is reachable. A memory limit
// cannot show this (a small page fits under any limit whether it is held or not), so each page answered here is watched through weak
// references, and during every later request the heap is collected and each earlier page's references are asked whether they are
// still alive. A row the caller KEEPS (a column it looks up) is never watched: keeping it is the caller's answer.
// Each reader that folds pages is driven over the same fake client, its pages fresh objects per request: the reader itself, verify's
// role associations (app-roles.js appRoleIdsFor), the typed-column, choice, and file and image projections of a download, and the
// column labels read of a table (tables.js readEntityWithDescriptions).

const test = require('node:test');
const assert = require('node:assert/strict');
const v8 = require('node:v8');
const vm = require('node:vm');

// A collector this process may call: the flag is set now, and a NEW context gets the `gc` function the flag installs.
v8.setFlagsFromString('--expose-gc');
const collect = vm.runInNewContext('gc');

const ROOT = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const PAGES = 6;
const SKIP = /&\$skiptoken=(\d+)$/;

// A client in the SDK's shape (`get` below the API root, `getAbsolute` for the service's absolute link, `apiUrl` the URL `get` sends)
// that answers a read `rowsOf(path, n)` names as PAGES pages, and any other read as one empty page. Each page is built when it is
// asked for and carries one more row no caller keeps (no name, no role). `held` lists every earlier page found alive during a later
// request of the same read.
function watchedClient(rowsOf) {
  const watched = [];
  const held = [];
  let sent = 0;
  const answer = (path, n) => {
    const rows = rowsOf(path, n);
    if (!rows) return { status: 200, headers: {}, body: { value: [] } };
    const value = rows.concat([{ LogicalName: null, roleid: null }]);
    const body = { value, ...(n < PAGES ? { '@odata.nextLink': `${ROOT}${path}&$skiptoken=${n + 1}` } : {}) };
    watched.push({ path, n, refs: [new WeakRef(body), new WeakRef(value), new WeakRef(value[value.length - 1])] });
    return { status: 200, headers: {}, body };
  };
  // A WeakRef keeps its target alive until the end of the job that made or read it, so the collection runs in a LATER turn
  // (setImmediate), with nothing of this request's own making on the stack.
  const during = async (path, n) => {
    await new Promise((resolve) => setImmediate(resolve));
    collect();
    for (const w of watched) {
      if (w.path === path && w.n < n && w.refs.some((r) => r.deref() !== undefined)) held.push(`page ${w.n} during the request for page ${n}`);
    }
  };
  return { held, sent: () => sent, client: {
    apiUrl: (p) => `${ROOT}${p}`,
    get: async (p) => { sent += 1; return answer(p, 1); },
    getAbsolute: async (url) => {
      sent += 1;
      const at = SKIP.exec(url);
      const path = url.slice(ROOT.length, at.index);
      await during(path, Number(at[1]));
      return answer(path, Number(at[1]));
    },
  } };
}

const column = (name, extra = {}) => ({ LogicalName: name, MaxLength: 100, FormatName: { Value: 'Text' }, AutoNumberFormat: null, MaxSizeInKB: 10, IsPrimaryImage: false, AttributeTypeName: { Value: 'StringType' }, OptionSet: { Name: name, IsGlobal: false, Options: [] }, ...extra });
// Rows of other names on every page, and the one the caller looks up on the LAST page, so every page is read and the answer is whole.
const projection = (name) => (path, n) => Array.from({ length: 50 }, (_, i) => column(`contoso_other_${n}_${i}`)).concat(n === PAGES ? [column(name)] : []);

test('the paged reader holds no earlier page while it asks for the next, the first page included', async () => {
  const { foldPages, foldPage } = require('../../../../../../plugins/model-apps/engine/managed/later-pages.js');
  const path = '/appmodules(app)/appmoduleroles_association?$select=roleid';
  const watched = watchedClient((p, n) => Array.from({ length: 50 }, (_, i) => ({ roleid: `p${n}-${i}` })));
  let rows = 0;
  const fold = () => { rows += 1; };
  // The first page read as every caller reads it: folded, and the answer let go before foldPages asks for the next.
  let res = await watched.client.get(path);
  const link = foldPage(res.body, fold);
  res = undefined;
  const incomplete = await foldPages(watched.client, path, link, 'roles', fold);
  assert.equal(incomplete, null);
  assert.equal(rows, PAGES * 51);
  assert.equal(watched.sent(), PAGES);
  assert.deepEqual(watched.held, []);
});

test('verify\'s role associations hold no earlier page while the next is asked for', async () => {
  const { appRoleIdsFor } = require('../../../../../../plugins/model-apps/engine/features/app/app-roles.js');
  const watched = watchedClient((p, n) => Array.from({ length: 50 }, (_, i) => ({ roleid: `00000000-0000-4000-8000-${String(n * 1000 + i).padStart(12, '0')}` })));
  const got = await appRoleIdsFor({ queryRecords: async () => [{ appmoduleid: 'app' }], dataverse: watched.client }, 'contoso_app');
  assert.equal(got.ok, true);
  assert.equal(got.roleIds.length, PAGES * 50);
  assert.equal(watched.sent(), PAGES);
  assert.deepEqual(watched.held, []);
});

test('a download\'s typed-column projection holds no earlier page while the next is asked for', async () => {
  const { readColumnOptions } = require('../../../../../../plugins/model-apps/engine/features/tables/download-column-options.js');
  const client = watchedClient((p, n) => (/StringAttribute/.test(p) ? projection('contoso_a')(p, n) : null));
  const got = await readColumnOptions({ dataverse: client.client }, 'contoso_item', [{ logicalName: 'contoso_a', attributeType: 'String', isCustomAttribute: true }], 1);
  assert.deepEqual(got.failures, []);
  assert.ok(got.rows.get('contoso_a'));
  assert.equal(client.sent(), PAGES);
  assert.deepEqual(client.held, []);
});

test('a download\'s choice and file and image projections hold no earlier page while the next is asked for', async () => {
  const { readOptionSets, readMediaColumns } = require('../../../../../../plugins/model-apps/engine/read/table-columns.js');
  const choices = watchedClient((p, n) => projection(/MultiSelect/.test(p) ? 'contoso_m' : 'contoso_c')(p, n));
  const sets = await readOptionSets({ dataverse: choices.client }, 'contoso_item', new Set(['contoso_c', 'contoso_m']));
  assert.equal(sets.failed, null);
  assert.deepEqual([...sets.byLogical.keys()].sort(), ['contoso_c', 'contoso_m']);
  assert.equal(choices.sent(), 2 * PAGES);
  assert.deepEqual(choices.held, []);
  const media = watchedClient((p, n) => projection(/FileAttribute/.test(p) ? 'contoso_f' : 'contoso_i')(p, n));
  const typed = (n, t) => ({ logicalName: n, AttributeTypeName: { Value: t } });
  const got = await readMediaColumns({ dataverse: media.client }, 'contoso_item', [typed('contoso_f', 'FileType'), typed('contoso_i', 'ImageType')], 1);
  assert.deepEqual(got.failed, {});
  assert.equal(got.rows.File.get('contoso_f').MaxSizeInKB, 10);
  assert.equal(media.sent(), 2 * PAGES);
  assert.deepEqual(media.held, []);
});

test('a table\'s column labels read holds no earlier page while the next is asked for', async () => {
  const { readEntityWithDescriptions } = require('../../../../../../plugins/model-apps/engine/read/tables.js');
  const watched = watchedClient((p, n) => (/\/Attributes\?\$select=/.test(p) ? projection('contoso_a')(p, n) : null));
  const sdk = {
    fetchEntityMetadata: async (logical) => ({ logicalName: logical, schemaName: 'contoso_Item', attributes: [{ logicalName: 'contoso_a', attributeType: 'String', isCustomAttribute: true }] }),
    dataverse: watched.client,
  };
  const meta = await readEntityWithDescriptions(sdk, 'contoso_item', { concurrency: 1 });
  assert.equal(meta.attributeReadFailed, undefined);
  assert.deepEqual(meta.attributes.find((a) => a.logicalName === 'contoso_a').AttributeTypeName, { Value: 'StringType' });
  assert.deepEqual(watched.held, []);
});

// Letting a page go must not move a request. A download reads its typed-column projections several at a time (four by default), and
// the turn a read sends its next page on decides which read's request goes first, so a read that took one more turn per page would
// reorder them although each sent the same. Here the String projection is four pages, a row on its second that names no readable
// column, and four other projections one page each, over a client that answers at once: every request in the order the read that
// gathered every page sent it, and the same failure.
test('a download\'s typed-column reads send every request in the order they always did, under the default concurrency', async () => {
  const { readColumnOptions } = require('../../../../../../plugins/model-apps/engine/features/tables/download-column-options.js');
  const casts = ['String', 'Memo', 'Integer', 'Decimal', 'Double'];
  const sent = [];
  const answer = (path, n) => {
    const cast = /CRM\.(\w+?)AttributeMetadata/.exec(path)[1];
    sent.push(`${cast} ${n}`);
    const pages = cast === 'String' ? 4 : 1;
    const value = [column(`contoso_${cast.toLowerCase()}_${n}`)].concat(cast === 'String' && n === 2 ? [JSON.parse('{"LogicalName":{"toString":null}}')] : []);
    return { status: 200, headers: {}, body: { value, ...(n < pages ? { '@odata.nextLink': `${ROOT}${path}&$skiptoken=${n + 1}` } : {}) } };
  };
  const client = {
    apiUrl: (p) => `${ROOT}${p}`,
    get: async (p) => answer(p, 1),
    getAbsolute: async (url) => {
      const at = SKIP.exec(url);
      return answer(url.slice(ROOT.length, at.index), Number(at[1]));
    },
  };
  const attributes = casts.map((cast) => ({ logicalName: `contoso_${cast.toLowerCase()}_1`, attributeType: cast, isCustomAttribute: true }));
  await assert.rejects(readColumnOptions({ dataverse: client }, 'contoso_item', attributes, 4), /Cannot convert object to primitive value/);
  assert.deepEqual(sent, ['String 1', 'Memo 1', 'Integer 1', 'Decimal 1', 'String 2', 'String 3', 'String 4', 'Double 1']);
});
