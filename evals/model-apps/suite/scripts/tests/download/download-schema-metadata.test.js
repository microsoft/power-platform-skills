'use strict'; // @test area=download layer=root kind=behaviour

const test = require('node:test');
const assert = require('node:assert/strict');
const { readColumnOptions, columnOptionFields, primaryColumnOptionFields } = require('../../../../../../plugins/model-apps/engine/features/tables/download-column-options.js');
const { readStatusOptions, statusReasonsFromOptions, alternateKeysFromMetadata, alternateKeyMatches } = require('../../../../../../plugins/model-apps/engine/features/tables/schema-metadata.js');
const { iconWebResources, labelFromDataverse, entityFromMetadata } = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');
const { makeRunner, provisionDataModel } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');

const label = (text, lcid = 1033) => ({ LocalizedLabels: [{ Label: text, LanguageCode: lcid }] });
const attr = (name, type, extra = {}) => ({ logicalName: name, attributeType: type, isCustomAttribute: true, ...extra });

test('a primary AutoNumber keeps both its independently authored length and its number mask', () => {
  assert.deepEqual(primaryColumnOptionFields({
    MaxLength: 120, FormatName: { Value: 'Text' }, AutoNumberFormat: 'I-{SEQNUM:6}',
  }), { maxLength: 120, autoNumberFormat: 'I-{SEQNUM:6}' });
});

test('typed detail reads scale by declared type, not by columns, and ignore synthetic and system attributes', async () => {
  const calls = [];
  const attrs = [
    attr('contoso_a', 'String'), attr('contoso_b', 'String'),
    attr('contoso_shadow', 'Integer', { AttributeOf: 'contoso_parent' }),
    attr('createdon', 'DateTime', { isCustomAttribute: false }),
    attr('contoso_logical', 'Memo', { IsLogical: true }),
  ];
  const got = await readColumnOptions({ dataverse: { get: async (url) => {
    calls.push(url);
    return { status: 200, body: { value: ['contoso_a', 'contoso_b'].map((LogicalName) => ({
      LogicalName, MaxLength: 100, FormatName: { Value: 'Text' }, AutoNumberFormat: null,
    })) } };
  } } }, "contoso_o'brien", attrs, 3);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /LogicalName='contoso_o''brien'/);
  assert.match(calls[0], /StringAttributeMetadata/);
  assert.equal(got.rows.size, 2);
  assert.deepEqual(got.failures, []);
});

test('a typed-column projection the service answers a page at a time is read to its end, and a link outside the Web API root is a failure, not a missing row', async () => {
  const ORIGIN = 'https://contoso.crm.dynamics.com/api/data/v9.0';
  const rowOf = (LogicalName) => (/count/.test(LogicalName)
    ? { LogicalName, MinValue: 0, MaxValue: 60, Format: 'Duration' }
    : { LogicalName, MaxLength: 160, FormatName: { Value: 'Email' }, AutoNumberFormat: null });
  const paged = (linkOf) => {
    const calls = [];
    const pageOf = (url, n) => {
      const names = /StringAttribute/.test(url) ? ['contoso_a', 'contoso_b'] : ['contoso_count', 'contoso_count2'];
      return { status: 200, body: n === 1 ? { value: [rowOf(names[0])], '@odata.nextLink': linkOf(url) } : { value: [rowOf(names[1])] } };
    };
    return { calls, sdk: { dataverse: {
      apiUrl: (p) => `${ORIGIN}${p}`,
      get: async (url) => { calls.push(['get', url]); return pageOf(url, 1); },
      getAbsolute: async (url) => { calls.push(['getAbsolute', url]); return pageOf(url, 2); },
    } } };
  };
  const attrs = [attr('contoso_a', 'String'), attr('contoso_b', 'String'), attr('contoso_count', 'Integer'), attr('contoso_count2', 'Integer')];
  const whole = paged((url) => `${ORIGIN}${url}&$skiptoken=2`);
  const got = await readColumnOptions(whole.sdk, 'contoso_item', attrs, 1);
  assert.deepEqual(got.failures, [], 'no column on the second page is reported missing');
  assert.deepEqual([...got.rows.keys()].sort(), ['contoso_a', 'contoso_b', 'contoso_count', 'contoso_count2']);
  assert.deepEqual(columnOptionFields(got.rows.get('contoso_b'), 'Text'), { maxLength: 160, format: 'Email' });
  assert.deepEqual(columnOptionFields(got.rows.get('contoso_count2'), 'Integer'), { minValue: 0, maxValue: 60, integerFormat: 'Duration' });
  assert.deepEqual(whole.calls.map(([m]) => m), ['get', 'getAbsolute', 'get', 'getAbsolute'], 'each projection: its first page as before, then its link');
  const outside = paged(() => 'https://fabrikam.crm.dynamics.com/api/data/v9.0/x?$skiptoken=2');
  const refused = await readColumnOptions(outside.sdk, 'contoso_item', attrs, 1);
  // The first page's rows are kept — their options are written — and the column only a later page holds is still named missing.
  assert.deepEqual(refused.failures, [
    'Text: the column rows: @odata.nextLink is outside the Web API root', 'Text contoso_b: its row was missing',
    'Integer: the column rows: @odata.nextLink is outside the Web API root', 'Integer contoso_count2: its row was missing',
  ]);
  assert.deepEqual(columnOptionFields(refused.rows.get('contoso_a'), 'Text'), { maxLength: 160, format: 'Email' });
  assert.deepEqual(outside.calls.map(([m]) => m), ['get', 'get'], 'nothing is sent for a link outside the root');
});

// A service whose text columns are `count` rows, two to a page, read through a session's reader (`chain`, whose `release` lets an unread
// link go). Asked for columns by name it answers those rows alone, or what `named` makes of them. Every request is in `sent`, below the API root.
function longTextList(count, named = (body) => ({ status: 200, body })) {
  const API_ROOT = 'https://contoso.crm.dynamics.com/api/data/v9.0';
  const rows = Array.from({ length: count }, (_, i) => ({ LogicalName: `contoso_c${i}`, MaxLength: 200 + i, FormatName: { Value: 'Text' }, AutoNumberFormat: null }));
  const sent = [];
  const answer = (path) => {
    sent.push(path);
    const filter = /&\$filter=([^&]*)$/.exec(path);
    if (filter) {
      const names = [...decodeURIComponent(filter[1]).matchAll(/LogicalName eq '([^']*)'/g)].map((m) => m[1]);
      return named({ value: rows.filter((r) => names.includes(r.LogicalName)) }, `${API_ROOT}${path}`);
    }
    const skip = /&\$skiptoken=(\d+)$/.exec(path);
    const from = skip ? Number(skip[1]) : 0;
    const next = `${API_ROOT}${path.replace(/&\$skiptoken=\d+$/, '')}&$skiptoken=${from + 2}`;
    return { status: 200, body: { value: rows.slice(from, from + 2), ...(from + 2 < count ? { '@odata.nextLink': next } : {}) } };
  };
  const reader = { apiUrl: (p) => `${API_ROOT}${p}`, get: async (path) => answer(path), getAbsolute: async (url) => answer(url.slice(API_ROOT.length)), release() {} };
  return { sent, sdk: { dataverse: { apiUrl: reader.apiUrl, get: reader.get, getAbsolute: reader.getAbsolute, chain: () => reader } } };
}
const lengths = (got) => Object.fromEntries([...got.rows].map(([name, row]) => [name, row.MaxLength]));
const TEXT_LIST = "/EntityDefinitions(LogicalName='contoso_item')/Attributes/Microsoft.Dynamics.CRM.StringAttributeMetadata?$select=LogicalName,MaxLength,FormatName,AutoNumberFormat";

test('a typed-column list of 40 pages is read in two requests: its first page, then the authored columns by name', async () => {
  const authored = [attr('contoso_c79', 'String'), attr('contoso_c0', 'String')];
  const { sdk, sent } = longTextList(80);
  const got = await readColumnOptions(sdk, 'contoso_item', authored, 1);
  assert.deepEqual(sent, [TEXT_LIST, `${TEXT_LIST}&$filter=LogicalName%20eq%20'contoso_c79'%20or%20LogicalName%20eq%20'contoso_c0'`]);
  assert.deepEqual(got.failures, []);
  assert.deepEqual(lengths(got), { contoso_c79: 279, contoso_c0: 200 });
  // A column the service does not have is still named, as it is at the end of the whole list.
  const absent = await readColumnOptions(longTextList(80).sdk, 'contoso_item', [...authored, attr('contoso_gone', 'String')], 1);
  assert.deepEqual([absent.failures, lengths(absent)], [['Text contoso_gone: its row was missing'], lengths(got)]);
  // One page: the request it always was.
  const short = longTextList(2);
  await readColumnOptions(short.sdk, 'contoso_item', [attr('contoso_c0', 'String')], 1);
  assert.deepEqual(short.sent, [TEXT_LIST]);
});

// The read by name is a shorter way and never the last word. Refused, or with anything wrong in its answer, it is dropped and every page is
// read from the link the first page gave: the same options and the same reports as a client that never asks by name.
test('an answer by name that is refused or not whole is dropped, and the pages are read from the first page\'s link: the same options, nothing reported', async () => {
  const authored = [attr('contoso_c5', 'String'), attr('contoso_c0', 'String'), attr('contoso_c3', 'String')];
  const row = (body, change) => ({ value: [change({ ...body.value[0] }), ...body.value.slice(1)] });
  const ok = (body) => ({ status: 200, body });
  const wrong = {
    'refused with 400': () => ({ status: 400, body: { error: { code: '0x80060888', message: 'The filter is not supported.' } } }),
    'refused with 403': () => ({ status: 403, body: {} }),
    'a connection that is cut': () => { throw new Error('socket hang up'); },
    'no answer': () => undefined,
    'one column missing': (body) => ok({ value: body.value.slice(1) }),
    'no column': () => ok({ value: [] }),
    'one column twice, another not at all': (body) => ok({ value: [body.value[0], ...body.value.slice(0, -1)] }),
    'one row too many': (body) => ok({ value: [...body.value, body.value[0]] }),
    'a column nobody asked for': (body) => ok(row(body, (r) => ({ ...r, LogicalName: 'contoso_other' }))),
    'an option missing': (body) => ok(row(body, ({ MaxLength: _MaxLength, ...r }) => r)),
    'an option of another shape': (body) => ok(row(body, (r) => ({ ...r, FormatName: 'Text' }))),
    'a name that is no string': (body) => ok(row(body, (r) => ({ ...r, LogicalName: { toString: null, valueOf: null } }))),
    'a name under another key alone': (body) => ok(row(body, ({ LogicalName, ...r }) => ({ ...r, logicalName: LogicalName }))),
    'two names that differ': (body) => ok(row(body, (r) => ({ ...r, logicalName: 'contoso_other' }))),
    'a property nobody asked for': (body) => ok(row(body, (r) => ({ ...r, isCustomAttribute: false }))),
    'a name in a list': (body) => ok(row(body, (r) => ({ ...r, LogicalName: [r.LogicalName] }))),
    'a row that is no row': (body) => ok(row(body, () => null)),
    'no list': () => ok({ value: 'none' }),
    'no body': () => ok(null),
    'text': () => ok('<html></html>'),
    'a link of its own': (body, url) => ok({ ...body, '@odata.nextLink': `${url}&$skiptoken=2` }),
  };
  for (const [name, named] of Object.entries(wrong)) {
    const { sdk, sent } = longTextList(6, named);
    const got = await readColumnOptions(sdk, 'contoso_item', authored, 1);
    assert.deepEqual([got.failures, lengths(got)], [[], { contoso_c5: 205, contoso_c0: 200, contoso_c3: 203 }], name);
    assert.deepEqual(sent.map((path) => path.slice(TEXT_LIST.length).replace(/^&\$filter=.*$/, 'by name')), ['', 'by name', '&$skiptoken=2', '&$skiptoken=4'], name);
  }
  // What the pages do not have either is reported, in the words it always was.
  const absent = await readColumnOptions(longTextList(6, wrong['refused with 400']).sdk, 'contoso_item', [...authored, attr('contoso_gone', 'String')], 1);
  assert.deepEqual([absent.failures, absent.rows.size], [['Text contoso_gone: its row was missing'], 3]);
  // A session's client says first which reads it refuses, as such a read would end the session: nothing is sent for one of those.
  const { sdk, sent } = longTextList(6);
  const reader = sdk.dataverse.chain();
  sdk.dataverse.chain = () => ({ ...reader, refusalOf: (url) => (/filter/.test(url) ? 'a query option it does not send' : null) });
  assert.deepEqual([lengths(await readColumnOptions(sdk, 'contoso_item', authored, 1)), sent.length], [{ contoso_c5: 205, contoso_c0: 200, contoso_c3: 203 }, 3]);
  // Nor by a client that can promise no optional read.
  const none = longTextList(6);
  const plain = none.sdk.dataverse.chain();
  none.sdk.dataverse.chain = (options) => (options && options.optional ? null : plain);
  assert.deepEqual([lengths(await readColumnOptions(none.sdk, 'contoso_item', authored, 1)), none.sent.length], [{ contoso_c5: 205, contoso_c0: 200, contoso_c3: 203 }, 3]);
});
test('more authored columns than one request names, or a name that is not a plain logical name: every page is read, with the same rows', async () => {
  const names = (count) => Array.from({ length: count }, (_, i) => attr(`contoso_c${i}`, 'String'));
  const most = longTextList(80);
  assert.equal((await readColumnOptions(most.sdk, 'contoso_item', names(40), 1)).rows.size, 40);
  assert.equal(most.sent.length, 2, '40 names are asked for in one request');
  const over = longTextList(80);
  const got = await readColumnOptions(over.sdk, 'contoso_item', names(41), 1);
  assert.deepEqual([got.rows.size, got.failures, over.sent.length], [41, [], 40]);
  const odd = longTextList(6);
  const withOdd = await readColumnOptions(odd.sdk, 'contoso_item', [attr('contoso_c5', 'String'), attr("contoso_o'dd", 'String')], 1);
  assert.deepEqual([withOdd.failures, lengths(withOdd), odd.sent.length], [["Text contoso_o'dd: its row was missing"], { contoso_c5: 205 }, 3]);
  for (const path of [...over.sent, ...odd.sent]) assert.doesNotMatch(path, /\$filter=/);
});

test('a DateTime column whose settings are on a later page keeps them: DateOnly is written, not the default', async () => {
  const ORIGIN = 'https://contoso.crm.dynamics.com/api/data/v9.0';
  const sdk = { dataverse: {
    apiUrl: (p) => `${ORIGIN}${p}`,
    get: async (url) => ({ status: 200, body: { value: [{ LogicalName: 'contoso_starts', Format: 'DateAndTime' }], '@odata.nextLink': `${ORIGIN}${url}&$skiptoken=2` } }),
    getAbsolute: async () => ({ status: 200, body: { value: [{ LogicalName: 'contoso_due', Format: 'DateOnly' }] } }),
  } };
  const got = await readColumnOptions(sdk, 'contoso_item', [attr('contoso_starts', 'DateTime'), attr('contoso_due', 'DateTime')], 1);
  assert.deepEqual(got.failures, []);
  assert.deepEqual(columnOptionFields(got.rows.get('contoso_due'), 'DateTime'), { dateFormat: 'DateOnly' });
  assert.deepEqual(columnOptionFields(got.rows.get('contoso_starts'), 'DateTime'), {});
});

// Every projection's needed rows are on page one, and its later page cannot be read: nothing known from page one may be lost (a
// download that read page one alone wrote all of it), and the type is reported as read short — the existing WARNING, never an error.
const ROOT = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const LATER_PAGE_FAILURES = [
  ['a link outside the Web API root', { link: () => 'https://contoso.crm.dynamics.com/api/other/x?$skiptoken=2' }, /outside the Web API root/, 0],
  ['page one links to itself', { link: (url) => `${ROOT}${url}` }, /repeated @odata\.nextLink/, 0],
  ['page two links to itself', { later: (url) => ({ status: 200, body: { value: [], '@odata.nextLink': url } }) }, /repeated @odata\.nextLink/, 1],
  ['403', { later: () => ({ status: 403, body: { error: { code: '0x80040220', message: 'denied' } } }) }, /HTTP 403: denied/, 1],
  ['persistent 503', { later: () => ({ status: 503, body: {} }) }, /HTTP 503$/, 1],
  ['a cut connection', { later: () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); } }, /socket hang up/, 1],
];
function pageOneThenFailure(rowsOf, { link = (url) => `${ROOT}${url}&$skiptoken=2`, later } = {}) {
  const sent = [];
  return { sent, sdk: { dataverse: {
    apiUrl: (p) => `${ROOT}${p}`,
    get: async (url) => { sent.push('get'); return { status: 200, body: { value: rowsOf(url), '@odata.nextLink': link(url) } }; },
    getAbsolute: async (url) => { sent.push('getAbsolute'); return later(url); },
  } } };
}

test('a later page that cannot be read keeps every typed-column option the first page had: Email stays Email, AutoNumber stays AutoNumber', async () => {
  const rowsOf = (url) => (/StringAttribute/.test(url)
    ? [{ LogicalName: 'contoso_mail', MaxLength: 160, FormatName: { Value: 'Email' }, AutoNumberFormat: null }, { LogicalName: 'contoso_ref', MaxLength: 100, FormatName: { Value: 'Text' }, AutoNumberFormat: 'R-{SEQNUM:4}' }]
    : /IntegerAttribute/.test(url) ? [{ LogicalName: 'contoso_minutes', MinValue: 0, MaxValue: 60, Format: 'Duration' }]
      : [{ LogicalName: 'contoso_due', Format: 'DateOnly' }]);
  const attrs = [attr('contoso_mail', 'String'), attr('contoso_ref', 'String'), attr('contoso_minutes', 'Integer'), attr('contoso_due', 'DateTime')];
  for (const [name, options, pattern, follows] of LATER_PAGE_FAILURES) {
    const { sdk, sent } = pageOneThenFailure(rowsOf, options);
    const got = await readColumnOptions(sdk, 'contoso_item', attrs, 1);
    assert.deepEqual(columnOptionFields(got.rows.get('contoso_mail'), 'Text'), { maxLength: 160, format: 'Email' }, name);
    assert.deepEqual(columnOptionFields(got.rows.get('contoso_ref'), 'Text'), { type: 'AutoNumber', autoNumberFormat: 'R-{SEQNUM:4}' }, name);
    assert.deepEqual(columnOptionFields(got.rows.get('contoso_minutes'), 'Integer'), { minValue: 0, maxValue: 60, integerFormat: 'Duration' }, name);
    assert.deepEqual(columnOptionFields(got.rows.get('contoso_due'), 'DateTime'), { dateFormat: 'DateOnly' }, name);
    assert.deepEqual(got.failures.map((f) => f.split(':')[0]), ['Text', 'Integer', 'DateTime'], `${name}: one line a type, no column missing`);
    for (const failure of got.failures) assert.match(failure, pattern, name);
    assert.equal(sent.filter((m) => m === 'getAbsolute').length, 3 * follows, `${name}: the later pages sent`);
  }
});

test('a later page that cannot be read keeps every choice, file and image row the first page had, and says the list was read in part', async () => {
  const { readOptionSets, readMediaColumns } = require('../../../../../../plugins/model-apps/engine/read/table-columns.js');
  const rowsOf = (url) => (/Picklist/.test(url) ? [`${/MultiSelect/.test(url) ? 'm' : 'c'}1`] : /FileAttribute/.test(url) ? ['f1'] : ['i1'])
    .map((n) => ({ LogicalName: `contoso_${n}`, MaxSizeInKB: 10, IsPrimaryImage: false, OptionSet: { Name: `contoso_${n}`, IsGlobal: false, Options: [] } }));
  const typed = (n, t) => ({ logicalName: `contoso_${n}`, AttributeTypeName: { Value: t } });
  for (const [name, options, pattern] of LATER_PAGE_FAILURES) {
    const choices = await readOptionSets(pageOneThenFailure(rowsOf, options).sdk, 'contoso_item');
    assert.deepEqual([...choices.byLogical.keys()].sort(), ['contoso_c1', 'contoso_m1'], name);
    assert.equal(choices.byLogical.get('contoso_m1').type, 'MultiChoice', name);
    // Read in part, not failed: the failure's warning says every choice column of the table lost its type, which is not so here.
    assert.equal(choices.failed, null, name);
    assert.match(choices.partial, pattern, name);
    const media = await readMediaColumns(pageOneThenFailure(rowsOf, options).sdk, 'contoso_item', [typed('f1', 'FileType'), typed('i1', 'ImageType')], 1);
    assert.equal(media.rows.File.get('contoso_f1').MaxSizeInKB, 10, name);
    assert.equal(media.rows.Image.get('contoso_i1').IsPrimaryImage, false, name);
    // An answer its columns are checked against, so a column whose row was on a page not read is named (missingMediaDetail).
    assert.deepEqual(media.answered, { File: true, Image: true }, name);
    assert.deepEqual(media.failed, {}, name);
    assert.deepEqual(Object.keys(media.partial).sort(), ['File', 'Image'], name);
    assert.match(media.partial.File, pattern, name);
  }
});

test('the choice and the file and image column reads are read to their end when the service pages them', async () => {
  const { readOptionSets, readMediaColumns } = require('../../../../../../plugins/model-apps/engine/read/table-columns.js');
  const ORIGIN = 'https://contoso.crm.dynamics.com/api/data/v9.0';
  // Every projection answered as two pages: its first row, then a link to the rest.
  const rowsOf = (url) => (/Picklist/.test(url) ? [`${/MultiSelect/.test(url) ? 'm' : 'c'}1`, `${/MultiSelect/.test(url) ? 'm' : 'c'}2`]
    : /FileAttribute/.test(url) ? ['f1', 'f2'] : ['i1', 'i2'])
    .map((n) => ({ LogicalName: `contoso_${n}`, MaxSizeInKB: 10, IsPrimaryImage: false, OptionSet: { Name: `contoso_${n}`, IsGlobal: false, Options: [] } }));
  const sent = [];
  const sdk = { dataverse: {
    apiUrl: (p) => `${ORIGIN}${p}`,
    get: async (url) => { sent.push('get'); return { status: 200, body: { value: rowsOf(url).slice(0, 1), '@odata.nextLink': `${ORIGIN}${url}&$skiptoken=2` } }; },
    getAbsolute: async (url) => { sent.push('getAbsolute'); return { status: 200, body: { value: rowsOf(url).slice(1) } }; },
  } };
  const choices = await readOptionSets(sdk, 'contoso_item');
  assert.equal(choices.failed, null);
  assert.deepEqual([...choices.byLogical.keys()].sort(), ['contoso_c1', 'contoso_c2', 'contoso_m1', 'contoso_m2']);
  assert.deepEqual([...choices.byLogical.entries()].filter(([, v]) => v.type === 'MultiChoice').map(([k]) => k).sort(), ['contoso_m1', 'contoso_m2']);
  const typed = (n, t) => ({ logicalName: `contoso_${n}`, AttributeTypeName: { Value: t } });
  const media = await readMediaColumns(sdk, 'contoso_item', [typed('f1', 'FileType'), typed('f2', 'FileType'), typed('i1', 'ImageType'), typed('i2', 'ImageType')], 2);
  assert.deepEqual(media.failed, {});
  assert.deepEqual({ File: [...media.rows.File.keys()].sort(), Image: [...media.rows.Image.keys()].sort() }, { File: ['contoso_f1', 'contoso_f2'], Image: ['contoso_i1', 'contoso_i2'] });
  assert.equal(sent.length, 8, 'four projections, each its first page and its second');
});

// Each page is folded into the rows the download looks up — a table's own columns — and dropped before the next is read. What the
// whole list keyed by name gave, the fold gives: the LAST row of a name wins (a later page's duplicate replaces the earlier row), a
// column on the last page is found, and every page is read even when page one already holds every column (a column's row can still
// be replaced, so only the end of the list says what it is).
test('the download\'s column reads fold their pages: a later duplicate replaces the earlier row, and every page is read', async () => {
  const { readOptionSets, readMediaColumns } = require('../../../../../../plugins/model-apps/engine/read/table-columns.js');
  const ORIGIN = 'https://contoso.crm.dynamics.com/api/data/v9.0';
  const option = (n, size, label) => ({ LogicalName: `contoso_${n}`, MaxSizeInKB: size, IsPrimaryImage: false, OptionSet: { Name: label, IsGlobal: false, Options: [{ Value: 1, Label: { LocalizedLabels: [{ Label: 'One', LanguageCode: 1033 }] } }] } });
  const pagesOf = (url) => {
    if (/StringAttribute/.test(url)) {
      const text = (n, MaxLength) => ({ LogicalName: `contoso_${n}`, MaxLength, FormatName: { Value: 'Text' }, AutoNumberFormat: null });
      return [[text('a', 120), text('other', 50)], [text('other2', 60)], [text('a', 140), text('b', 160)]];
    }
    const kind = /MultiSelect/.test(url) ? 'm' : /Picklist/.test(url) ? 'c' : /FileAttribute/.test(url) ? 'f' : 'i';
    return [[option(`${kind}1`, 10, 'first'), option('elsewhere', 1, 'x')], [], [option(`${kind}1`, 20, 'last'), option(`${kind}2`, 30, 'only')]];
  };
  const sent = [];
  const sdk = { dataverse: {
    apiUrl: (p) => `${ORIGIN}${p}`,
    get: async (url) => { sent.push(url); return { status: 200, body: { value: pagesOf(url)[0], '@odata.nextLink': `${ORIGIN}${url}&$skiptoken=1` } }; },
    getAbsolute: async (url) => {
      sent.push(url);
      const n = Number(/skiptoken=(\d+)$/.exec(url)[1]);
      const pages = pagesOf(url);
      return { status: 200, body: n + 1 < pages.length ? { value: pages[n], '@odata.nextLink': url.replace(/\d+$/, String(n + 1)) } : { value: pages[n] } };
    },
  } };
  const columns = await readColumnOptions(sdk, 'contoso_item', [attr('contoso_a', 'String'), attr('contoso_b', 'String')], 1);
  assert.deepEqual(columns.failures, []);
  assert.deepEqual(columnOptionFields(columns.rows.get('contoso_a'), 'Text'), { maxLength: 140 }, 'the last row of the name');
  assert.deepEqual(columnOptionFields(columns.rows.get('contoso_b'), 'Text'), { maxLength: 160 }, 'a column on the last page');
  assert.equal(sent.length, 3, 'every page of the projection');
  sent.length = 0;
  const choices = await readOptionSets(sdk, 'contoso_item', new Set(['contoso_c1', 'contoso_c2', 'contoso_m2']));
  assert.equal(choices.failed, null);
  assert.deepEqual([...choices.byLogical.keys()].sort(), ['contoso_c1', 'contoso_c2', 'contoso_m2'], 'only the table\'s own columns are kept');
  assert.equal(choices.byLogical.get('contoso_c1').name, 'last', JSON.stringify(choices.byLogical.get('contoso_c1')));
  assert.equal(sent.length, 6, 'both choice projections, every page');
  sent.length = 0;
  const typed = (n, t) => ({ logicalName: `contoso_${n}`, AttributeTypeName: { Value: t } });
  const media = await readMediaColumns(sdk, 'contoso_item', [typed('f1', 'FileType'), typed('i1', 'ImageType'), typed('i2', 'ImageType')], 1);
  assert.deepEqual(media.failed, {});
  assert.deepEqual({ File: [...media.rows.File.keys()].sort(), Image: [...media.rows.Image.keys()].sort() }, { File: ['contoso_f1'], Image: ['contoso_i1', 'contoso_i2'] });
  assert.equal(media.rows.File.get('contoso_f1').MaxSizeInKB, 20, 'the last row of the name');
  assert.equal(sent.length, 6, 'both media projections, every page');
});

// A row whose name cannot be made a string, as JSON can answer it ({ "LogicalName": { "toString": null } }), on page TWO of three: each
// read fails as it did when it gathered every page before it looked at a row — after the same requests, all of every page, and with
// the same outcome: the typed-column and the file and image reads reject, the choice read records the failure per cast and keeps
// the rows before the bad one, and the table read rejects after its four auxiliary reads.
const MALFORMED = '{"LogicalName":{"toString":null}}';
function malformedOnPageTwo(rowsOf) {
  const sent = [];
  const answer = (url, n) => {
    const rows = rowsOf(url);
    if (!rows) return { status: 200, body: { value: [] } };
    const pages = [[rows[0]], [JSON.parse(MALFORMED), rows[1]], [rows[2]]];
    const path = url.startsWith(ROOT) ? url.slice(ROOT.length).replace(/&\$skiptoken=\d+$/, '') : url;
    return { status: 200, body: { value: pages[n], ...(n < 2 ? { '@odata.nextLink': `${ROOT}${path}&$skiptoken=${n + 1}` } : {}) } };
  };
  return { sent, dataverse: {
    apiUrl: (p) => `${ROOT}${p}`,
    get: async (url) => { sent.push(url); return answer(url, 0); },
    getAbsolute: async (url) => { sent.push(url); return answer(url, Number(/skiptoken=(\d+)$/.exec(url)[1])); },
  } };
}
const pagesSent = (sent) => sent.map((u) => u.replace(/^https:\/\/[^/]+\/api\/data\/v9\.0/, '').replace(/^\/EntityDefinitions\(LogicalName='contoso_item'\)/, ''));

test('a malformed row on a later page fails each column read after every page was read, with the outcome it always had', async () => {
  const { readOptionSets, readMediaColumns } = require('../../../../../../plugins/model-apps/engine/read/table-columns.js');
  const three = (kind) => [1, 2, 3].map((i) => ({ LogicalName: `contoso_${kind}${i}`, MaxLength: 100, FormatName: { Value: 'Text' }, AutoNumberFormat: null, MinValue: 0, MaxValue: 9, Format: 'None', MaxSizeInKB: 10, IsPrimaryImage: false, OptionSet: { Name: `contoso_${kind}${i}`, IsGlobal: false, Options: [] } }));
  const kindOf = (url) => (/StringAttribute/.test(url) ? 's' : /IntegerAttribute/.test(url) ? 'n' : /MultiSelect/.test(url) ? 'm' : /Picklist/.test(url) ? 'c' : /FileAttribute/.test(url) ? 'f' : 'i');
  const byPage = (cast) => [cast, `${ROOT}${cast}&$skiptoken=1`, `${ROOT}${cast}&$skiptoken=2`].map((u) => pagesSent([u])[0]);

  const columns = malformedOnPageTwo((url) => three(kindOf(url)));
  await assert.rejects(readColumnOptions({ dataverse: columns.dataverse }, 'contoso_item', [attr('contoso_s1', 'String'), attr('contoso_n1', 'Integer')], 1), { name: 'TypeError', message: 'Cannot convert object to primitive value' });
  assert.deepEqual(pagesSent(columns.sent), [
    ...byPage('/Attributes/Microsoft.Dynamics.CRM.StringAttributeMetadata?$select=LogicalName,MaxLength,FormatName,AutoNumberFormat'),
    ...byPage('/Attributes/Microsoft.Dynamics.CRM.IntegerAttributeMetadata?$select=LogicalName,MinValue,MaxValue,Format'),
  ]);

  const choices = malformedOnPageTwo((url) => three(kindOf(url)));
  const read = await readOptionSets({ dataverse: choices.dataverse }, 'contoso_item');
  assert.equal(read.failed, 'Cannot convert object to primitive value');
  assert.equal(read.partial, null);
  assert.deepEqual([...read.byLogical.keys()], ['contoso_c1', 'contoso_m1'], 'each cast keeps the rows before the bad one');
  assert.equal(choices.sent.length, 6, 'both casts, every page');

  const media = malformedOnPageTwo((url) => three(kindOf(url)));
  const typed = (n, t) => ({ logicalName: `contoso_${n}`, AttributeTypeName: { Value: t } });
  await assert.rejects(readMediaColumns({ dataverse: media.dataverse }, 'contoso_item', [typed('f1', 'FileType'), typed('i1', 'ImageType')], 1), { name: 'TypeError', message: 'Cannot convert object to primitive value' });
  assert.equal(media.sent.length, 6, 'both casts, every page');
});

test('a malformed row on a later page of a table\'s column labels fails the table read after the same requests as before', async () => {
  const { readEntityWithDescriptions } = require('../../../../../../plugins/model-apps/engine/read/tables.js');
  const labels = (i) => ({ LogicalName: `contoso_a${i}`, Description: label(`Column ${i}`), DisplayName: label(`A${i}`), IsLogical: false, AttributeOf: null, AttributeTypeName: { Value: 'StringType' } });
  const table = malformedOnPageTwo((url) => (/\/Attributes\?\$select=/.test(url) ? [labels(1), labels(2), labels(3)] : null));
  const sdk = {
    fetchEntityMetadata: async (logical) => ({ logicalName: logical, schemaName: 'contoso_Item', attributes: [{ logicalName: 'contoso_a1', attributeType: 'String', isCustomAttribute: true }] }),
    dataverse: table.dataverse,
  };
  await assert.rejects(readEntityWithDescriptions(sdk, 'contoso_item', { concurrency: 1 }), { name: 'TypeError', message: 'Cannot convert object to primitive value' });
  assert.deepEqual(pagesSent(table.sent), [
    '?$select=LogicalName,Description,DisplayName,DisplayCollectionName,IconVectorName&$expand=Keys($select=SchemaName,DisplayName,KeyAttributes,IsManaged)',
    '/Attributes?$select=LogicalName,Description,DisplayName,IsLogical,AttributeOf,AttributeTypeName',
    '/Attributes?$select=LogicalName,Description,DisplayName,IsLogical,AttributeOf,AttributeTypeName&$skiptoken=1',
    '/Attributes?$select=LogicalName,Description,DisplayName,IsLogical,AttributeOf,AttributeTypeName&$skiptoken=2',
    '/Attributes/Microsoft.Dynamics.CRM.MoneyAttributeMetadata?$select=LogicalName,IsBaseCurrency,MinValue,MaxValue,Precision,PrecisionSource',
    '/Attributes/Microsoft.Dynamics.CRM.PicklistAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Name,DisplayName,IsGlobal,Options)',
    '/Attributes/Microsoft.Dynamics.CRM.MultiSelectPicklistAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Name,DisplayName,IsGlobal,Options)',
  ]);
});

test('an absent row and a malformed selected property are named, never represented as known defaults', async () => {
  const sdk = { dataverse: { get: async () => ({ status: 200, body: { value: [
    { LogicalName: 'contoso_a', MaxLength: '160', FormatName: { Value: 'Email' }, AutoNumberFormat: null },
  ] } }) } };
  const got = await readColumnOptions(sdk, 'contoso_item', [attr('contoso_a', 'String'), attr('contoso_b', 'String')], 2);
  assert.ok(got.failures.some((f) => /contoso_a.*maxLength/i.test(f)), JSON.stringify(got.failures));
  assert.ok(got.failures.some((f) => /contoso_b.*missing/i.test(f)));
  assert.deepEqual(columnOptionFields(got.rows.get('contoso_a'), 'Text'), { format: 'Email' });
});

test('a missing selected property and an unsupported Whole Number format are reported without making the spec invalid', async () => {
  const sdk = { dataverse: { get: async () => ({ status: 200, body: { value: [
    { LogicalName: 'contoso_count', MinValue: 0, Format: 'NotAnSdkFormat' },
  ] } }) } };
  const got = await readColumnOptions(sdk, 'contoso_item', [attr('contoso_count', 'Integer')], 2);
  assert.ok(got.failures.some((f) => /maxValue/.test(f)), JSON.stringify(got.failures));
  assert.ok(got.failures.some((f) => /integerFormat/.test(f)), JSON.stringify(got.failures));
  assert.deepEqual(columnOptionFields(got.rows.get('contoso_count'), 'Integer'), { minValue: 0 });
});

test('fractional precision and a non-array Boolean projection cannot invent options or abort a download', () => {
  assert.deepEqual(columnOptionFields({ MinValue: 0, MaxValue: 500, Precision: 0.25 }, 'Decimal'), { minValue: 0, maxValue: 500 });
  assert.deepEqual(columnOptionFields({ choices: {} }, 'Boolean'), {});
});

test('currency-controlled Money keeps numeric precision metadata, including zero, and canonical defaults', () => {
  for (const precision of [0, 2, 3]) {
    const omitted = [];
    assert.deepEqual(columnOptionFields({ MinValue: 0, MaxValue: 1e9, Precision: precision, PrecisionSource: 2 }, 'Money', omitted),
      precision === 2 ? {} : { precision });
    assert.deepEqual(omitted, []);
  }
});

test('missing Money detail and incomplete Boolean labels are reported even though neither needs a new cast', async () => {
  const got = await readColumnOptions({ dataverse: { get: async () => { throw new Error('must not query'); } } }, 'contoso_item', [
    attr('contoso_cost', 'Money'),
    attr('contoso_cost_base', 'Money', { IsBaseCurrency: true }),
    attr('contoso_flag', 'Boolean', { choices: [{ value: 1, label: 'Chargeable' }] }),
  ], 2);
  assert.ok(got.failures.some((f) => /Money contoso_cost/.test(f)), JSON.stringify(got.failures));
  assert.ok(got.failures.some((f) => /Boolean contoso_flag.*falseLabel/.test(f)), JSON.stringify(got.failures));
  assert.ok(got.failures.every((f) => !f.includes('contoso_cost_base')));
});

for (const [name, answer] of [
  ['HTTP failure', async () => ({ status: 403, body: {} })],
  ['transport failure', async () => { throw new Error('connection closed'); }],
  ['malformed collection', async () => ({ status: 200, body: { value: {} } })],
]) {
  test(`a column ${name} is unknown, not an empty successful snapshot`, async () => {
    const got = await readColumnOptions({ dataverse: { get: answer } }, 'contoso_item', [attr('contoso_text', 'String')], 2);
    assert.equal(got.rows.size, 0);
    assert.equal(got.failures.length, 1);
    assert.match(got.failures[0], /^Text:/);
  });
}

for (const [name, body] of [
  ['missing statuscode', { value: [] }],
  ['missing options', { value: [{ LogicalName: 'statuscode', OptionSet: {} }] }],
  ['malformed options', { value: [{ LogicalName: 'statuscode', OptionSet: { Options: {} } }] }],
]) {
  test(`status reasons with ${name} are unknown, not proof of absence`, async () => {
    const got = await readStatusOptions({ get: async () => ({ status: 200, body }) }, 'contoso_item');
    assert.equal(got.options, undefined);
    assert.match(got.failed, /no statuscode options/);
  });
}

test('status hydration excludes stock and managed reasons, keeps explicit values and reports unexpressible states', () => {
  const omitted = [];
  const got = statusReasonsFromOptions([
    { Value: 1, State: 0, Label: label('Active') },
    { Value: 2, State: 1, Label: label('Inactive') },
    { Value: 100000000, State: 0, Label: label('Review') },
    { Value: 100000042, State: 1, Label: label('Archived'), Color: '#336699' },
    { Value: 100000010, State: 0, Label: label('From a managed solution'), IsManaged: true },
    { Value: 100000011, State: 3, Label: label('Cannot express this state') },
  ], { omitted, languageCode: 1033 });
  assert.deepEqual(got, [
    { label: 'Review', state: 'Active' },
    { label: 'Archived', state: 'Inactive', value: 100000042, color: '#336699' },
  ]);
  assert.equal(omitted.length, 1);
  assert.match(omitted[0], /100000011.*state/);
  assert.deepEqual(statusReasonsFromOptions([{ Value: 5, State: 0, Label: label('A stock reason') }], { customTable: false }), []);
});

test('status hydration with an unresolved language or user-only label cannot claim authoring-language fidelity', () => {
  for (const [languageCode, Label, expected] of [
    [undefined, label('Review'), /\(unresolved\)/],
    [1033, { UserLocalizedLabel: { Label: 'Review', LanguageCode: 1033 } }, /1033/],
  ]) {
    const omitted = [];
    assert.deepEqual(statusReasonsFromOptions([{ Value: 100000042, State: 0, Label }], { languageCode, omitted }), []);
    assert.equal(omitted.length, 1);
    assert.match(omitted[0], expected);
  }
});

test('non-array alternate-key collections recover no keys without throwing or reading a label', () => {
  for (const keys of [{}, 7, null, undefined, 'not an array']) {
    assert.deepEqual(alternateKeysFromMetadata(keys, () => assert.fail('no key label is read')), []);
  }
});

test('alternate keys keep all read languages, exclude managed keys and name malformed ones', () => {
  const omitted = [];
  const got = alternateKeysFromMetadata([
    { SchemaName: 'contoso_email', KeyAttributes: ['contoso_email'], DisplayName: { LocalizedLabels: [
      { Label: 'Email', LanguageCode: 1033 }, { Label: 'Courriel', LanguageCode: 1036 },
    ] } },
    { SchemaName: 'contoso_managed', KeyAttributes: ['contoso_name'], IsManaged: true },
    { SchemaName: 'contoso_broken', KeyAttributes: [] },
  ], labelFromDataverse, omitted);
  assert.deepEqual(got, [{ schemaName: 'contoso_email', displayName: { 1033: 'Email', 1036: 'Courriel' }, columns: ['contoso_email'] }]);
  assert.equal(omitted.length, 1);
  assert.match(omitted[0], /contoso_broken/);
});

test('an alternate key with only a UserLocalizedLabel keeps its deployed display name', () => {
  const entity = entityFromMetadata({
    schemaName: 'contoso_item', attributes: [],
    Keys: [{
      SchemaName: 'contoso_email', KeyAttributes: ['contoso_email'],
      DisplayName: { UserLocalizedLabel: { Label: 'Email', LanguageCode: 1033 } },
    }],
  }, 'contoso_item');
  assert.deepEqual(entity.alternateKeys, [{
    schemaName: 'contoso_email', columns: ['contoso_email'], displayName: 'Email',
  }]);
});

test('only a conclusive alternate-key identity skips its write, ignoring case and column order', () => {
  const key = { schemaName: 'contoso_nameemail', columns: ['contoso_name', 'contoso_email'] };
  assert.equal(alternateKeyMatches([{ SchemaName: 'Contoso_NameEmail', KeyAttributes: ['CONTOSO_EMAIL', 'contoso_name'] }], key), true);
  for (const keys of [undefined, [], [{ SchemaName: key.schemaName }], [{ SchemaName: 'contoso_other', KeyAttributes: key.columns }],
    [{ SchemaName: key.schemaName, KeyAttributes: ['contoso_name'] }]]) {
    assert.equal(alternateKeyMatches(keys, key), false);
  }
});

for (const [name, row, queried] of [
  ['another publisher', { name: 'fabrikam_icon.svg', webresourcetype: 11, content: 'c3Zn', ismanaged: false }, false],
  ['a managed SVG', { name: 'contoso_icon.svg', webresourcetype: 11, content: 'c3Zn', ismanaged: true }, true],
  ['unknown management', { name: 'contoso_icon.svg', webresourcetype: 11, content: 'c3Zn' }, true],
  ['a non-SVG resource', { name: 'contoso_icon.svg', webresourcetype: 5, content: 'cG5n', ismanaged: false }, true],
  ['missing content', { name: 'contoso_icon.svg', webresourcetype: 11, ismanaged: false }, true],
]) {
  test(`a table vector icon does not capture ${name}`, async () => {
    const calls = [];
    const sdk = { queryRecords: async (...args) => { calls.push(args); return [row]; } };
    const got = await iconWebResources(sdk, [], [], 'contoso', true, [], [row.name]);
    assert.deepEqual(got.webResources, []);
    assert.equal(calls.length, queried ? 1 : 0);
  });
}

test('a table icon shared by navigation is captured once, with teardown protection and no type broadening', async () => {
  const calls = [];
  const sdk = { queryRecords: async (...args) => {
    calls.push(args);
    return [{ name: 'contoso_icon.svg', displayname: 'Item Icon', webresourcetype: 11, content: 'c3Zn', ismanaged: false }];
  } };
  const got = await iconWebResources(sdk, [], ['contoso_icon.svg'], 'contoso', true, [], ['contoso_icon.svg']);
  assert.deepEqual(got.webResources, [{ name: 'contoso_icon.svg', displayName: 'Item Icon', type: 'svg', contentBase64: 'c3Zn', external: true }]);
  assert.equal(calls.length, 1);
});

test('a table icon also named as a bare nav icon cannot bypass the unmanaged SVG gates', async () => {
  const sdk = { queryRecords: async () => [
    { name: 'contoso_icon.svg', webresourcetype: 11, content: 'c3Zn', ismanaged: true },
  ] };
  const got = await iconWebResources(sdk, ['contoso_icon.svg'], [], 'contoso', true, [], ['contoso_icon.svg']);
  assert.deepEqual(got.webResources, []);
});

async function provisionWithProof({ statusAnswer, keys, laterTable = false }) {
  const calls = [];
  const warnings = [];
  const sdk = {
    insertStatusValue: async (name, options) => { calls.push(['insert-status', name, options]); return options.value; },
    createAlternateKey: async (...args) => { calls.push(['create-key', ...args]); return {}; },
    createTable: async (options) => { calls.push(['create-table', options.schemaName]); return { logicalName: options.schemaName, entitySetName: `${options.schemaName}s` }; },
    createColumn: async (name, options) => { calls.push(['create-column', name, options.schemaName]); return { logicalName: options.schemaName }; },
  };
  const provision = { dataverse: { get: async (url) => {
    if (url.includes('StatusAttributeMetadata')) { calls.push(['read-status']); return statusAnswer; }
    if (url.includes('/Attributes?')) return { status: 200, body: { value: [{ LogicalName: 'contoso_name' }] } };
    if (url.includes("LogicalName='contoso_later'")) return { status: 404 };
    return { status: 200, body: { LogicalName: 'contoso_item', EntitySetName: 'contoso_items', Keys: keys } };
  } } };
  const entities = [{
    schemaName: 'contoso_item', primaryAttribute: { schemaName: 'contoso_name' }, columns: [],
    statusReasons: [{ label: 'Review', state: 'Active' }],
    alternateKeys: [{ schemaName: 'contoso_namekey', columns: ['contoso_name'] }],
  }];
  if (laterTable) entities.push({
    schemaName: 'contoso_later', displayName: { 1033: 'Later', 1036: 'Suivant' },
    primaryAttribute: { schemaName: 'contoso_name' }, columns: [{ schemaName: 'contoso_text', type: 'Text' }],
  });
  const result = await provisionDataModel({
    sdk, provision, spec: { solution: { uniqueName: 'ContosoSchema', publisherPrefix: 'contoso' }, entities },
    runner: makeRunner({ emit: () => {}, total: 20 }), apply: true, preResolvedLanguageCode: 1033,
    inlineColumns: false, warn: (m) => warnings.push(m),
  });
  return { calls, warnings, result };
}

test('unknown status and key proof keeps the existing duplicate-protected insert path', async () => {
  const { calls, warnings, result } = await provisionWithProof({ statusAnswer: { status: 403, body: {} } });
  assert.equal(calls.filter(([name]) => name === 'insert-status').length, 1);
  assert.equal(calls.filter(([name]) => name === 'create-key').length, 1);
  assert.ok(warnings.some((w) => /could not read status reasons.*HTTP 403/.test(w)));
  assert.deepEqual(result.statusReasonValues.contoso_item.Review, { value: 100000000, stateCode: 0 });
});

test('a matching status label in the wrong language is not a no-op proof', async () => {
  const { calls } = await provisionWithProof({
    statusAnswer: { status: 200, body: { value: [{ LogicalName: 'statuscode', OptionSet: { Options: [
      { Value: 100000000, State: 0, Label: label('Review', 1036) },
    ] } }] } },
    keys: [{ SchemaName: 'contoso_namekey', KeyAttributes: ['contoso_name'] }],
  });
  assert.equal(calls.filter(([name]) => name === 'insert-status').length, 1);
  assert.equal(calls.filter(([name]) => name === 'create-key').length, 0);
});

test('label-bearing status proofs run after every table and column create, preserving later localized labels', async () => {
  const { calls } = await provisionWithProof({
    statusAnswer: { status: 200, body: { value: [{ LogicalName: 'statuscode', OptionSet: { Options: [
      { Value: 100000000, State: 0, Label: label('Review') },
    ] } }] } },
    keys: [{ SchemaName: 'contoso_namekey', KeyAttributes: ['contoso_name'] }], laterTable: true,
  });
  const read = calls.findIndex(([name]) => name === 'read-status');
  for (const name of ['create-table', 'create-column']) {
    const create = calls.findIndex(([kind]) => kind === name);
    assert.ok(create >= 0 && read > create, `${name} must precede a status-label read: ${JSON.stringify(calls)}`);
  }
  assert.equal(calls.filter(([name]) => name === 'insert-status').length, 0);
});
