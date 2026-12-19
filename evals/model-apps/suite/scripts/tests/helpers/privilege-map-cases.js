'use strict';
// TEST CODE: the answers to the all-tables privilege read (GET EntityDefinitions?$select=LogicalName,Privileges, engine/build/privilege-map.js)
// that grant admission and the write boundary must refuse or accept, written once and run at both sites: admission
// (engine/tests/app-build-grant-admission.test.js) and the send (privilege-map-both-sites.test.js). Each case rewrites the answer a site's
// fake environment gives, parsed (`{ "value": [ { "LogicalName", "MetadataId", "Privileges": [ ... ] }, ... ] }`), and says what must follow:
//   'incomplete'  the map is not used: "The tables the privilege '<name>' applies to could not be read completely, ..."
//   'mismatch'    the granted table's row does not describe it: "The privilege '<name>' of '<table>' does not read back as applying to ..."
//   'accept'      the map is used, and the grant is admitted and sent as it would be over the unrewritten answer.
// `ctx` names the rows: `granted`, the table the site grants read on; `unrelated`, a row of the answer that no grant touches.
//
// The list annotations are the terms privilege-map.js recognizes, on the answer (the `value` list) and on one unrelated row (its `Privileges`
// list), under each of the spellings it reads: `@term`, a bare `term`, and the list-qualified `<list>@term`.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/page-results
//      https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/count-rows
//      https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/privilegetype

const lc = (v) => String(v).toLowerCase();
const synthetic = (head, n) => `${head}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SYN = (n) => synthetic('0a0a0a0a', n);
const SYN_TABLE = (n) => synthetic('0b0b0b0b', n);
const TYPES = ['None', 'Create', 'Read', 'Write', 'Delete', 'Assign', 'Share', 'Append', 'AppendTo'];
const COOKIE = '<cookie page="1" pagingcookie="%253ccookie%253e" />';
const NEXT = 'https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions?$skiptoken=2';
const DELTA = 'https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions?$deltatoken=2';

const rowOf = (b, name) => b.value.find((r) => r && typeof r === 'object' && lc(r.LogicalName) === name);
const onRow = (name, fn) => (b) => ({ ...b, value: b.value.map((r) => (r && typeof r === 'object' && lc(r.LogicalName) === name ? fn(r) : r)) });
const addRows = (...rows) => (b) => ({ ...b, value: [...b.value, ...rows] });
// One privilege of the unrelated row, appended, as `entry` rewrites it.
const unrelatedPrivilege = (entry) => (b, ctx) => onRow(ctx.unrelated, (r) => ({ ...r, Privileges: [...(Array.isArray(r.Privileges) ? r.Privileges : []), entry({ PrivilegeId: SYN(1), PrivilegeType: 'Read', Name: 'prvReadcontoso_unrelated', CanBeBasic: true, CanBeLocal: true, CanBeDeep: true, CanBeGlobal: true })] }))(b);
const readOf = (b, table) => rowOf(b, table).Privileges.find((p) => p.PrivilegeType === 'Read');

// The annotations `terms(n, list)` (n the list's length) set on the answer itself, or on the unrelated row; keys keep their order.
const LEVELS = [
  ['the answer', (terms) => (b) => ({ ...b, ...terms(b.value.length, 'value') })],
  ['an unrelated row', (terms) => (b, ctx) => onRow(ctx.unrelated, (r) => ({ ...r, ...terms(r.Privileges.length, 'Privileges') }))(b)],
];
const M = 'Microsoft.Dynamics.CRM.';

// Incomplete collections and annotation values. Each `[control, what, terms, expect]`.
const LIST_TERMS = [
  ['incomplete collection', 'a count above its list', (n) => ({ '@odata.count': n + 1 }), 'incomplete'],
  ['incomplete collection', 'a bare count above its list', (n) => ({ 'odata.count': n + 1 }), 'incomplete'],
  ['incomplete collection', 'a list-qualified count above its list', (n, list) => ({ [`${list}@odata.count`]: n + 1 }), 'incomplete'],
  ['incomplete collection', 'two counts that disagree, the larger first', (n) => ({ '@odata.count': n + 1, '@ODATA.COUNT': n }), 'incomplete'],
  ['incomplete collection', 'two counts that disagree, the larger last', (n) => ({ '@ODATA.COUNT': n, '@odata.count': n + 1 }), 'incomplete'],
  ['incomplete collection', 'a next link', () => ({ '@odata.nextLink': NEXT }), 'incomplete'],
  ['incomplete collection', 'a next link without its @', () => ({ 'odata.nextLink': NEXT }), 'incomplete'],
  ['incomplete collection', 'a list-qualified next link in capitals', (n, list) => ({ [`${list}@ODATA.NEXTLINK`]: NEXT }), 'incomplete'],
  ['incomplete collection', 'a next link whose value is null', () => ({ '@odata.nextLink': null }), 'incomplete'],
  ['incomplete collection', 'a delta link', () => ({ '@odata.deltaLink': DELTA }), 'incomplete'],
  ['incomplete collection', 'more records', () => ({ [`@${M}morerecords`]: true }), 'incomplete'],
  ['incomplete collection', 'more records false under one spelling and true under another', (n, list) => ({ [`@${M}morerecords`]: false, [`${list}@${M}morerecords`]: true }), 'incomplete'],
  ['incomplete collection', 'a paging cookie alone', () => ({ [`@${M}fetchxmlpagingcookie`]: COOKIE }), 'incomplete'],
  ['incomplete collection', 'a paging cookie beside more records', () => ({ [`@${M}morerecords`]: true, [`@${M}fetchxmlpagingcookie`]: COOKIE }), 'incomplete'],
  ['incomplete collection', 'a total record count over its limit', (n) => ({ [`@${M}totalrecordcount`]: n, [`@${M}totalrecordcountlimitexceeded`]: true }), 'incomplete'],
  ['incomplete collection', 'a total record count above its list', (n) => ({ [`@${M}totalrecordcount`]: n + 1 }), 'incomplete'],
  ['annotation values', 'a count below its list', (n) => ({ '@odata.count': n - 1 }), 'incomplete'],
  ['annotation values', 'a count as a string', (n) => ({ '@odata.count': String(n) }), 'incomplete'],
  ['annotation values', 'a fractional count', (n) => ({ '@odata.count': n + 0.5 }), 'incomplete'],
  ['annotation values', 'more records as the string "false"', () => ({ [`@${M}morerecords`]: 'false' }), 'incomplete'],
  ['annotation values', 'a limit exceeded as the string "false"', () => ({ [`@${M}totalrecordcountlimitexceeded`]: 'false' }), 'incomplete'],
  ['annotation values', 'a paging cookie that is not text beside terminal more records', () => ({ [`@${M}morerecords`]: false, [`@${M}fetchxmlpagingcookie`]: 7 }), 'incomplete'],
  ['annotation values', 'two total record counts that disagree', (n, list) => ({ [`@${M}totalrecordcount`]: -1, [`${list}@${M}totalrecordcount`]: n }), 'incomplete'],
  ['annotation values', 'a count equal to its list', (n) => ({ '@odata.count': n }), 'accept'],
  ['annotation values', 'agreeing counts under every spelling', (n, list) => ({ '@odata.count': n, '@ODATA.COUNT': n, 'odata.count': n, [`${list}@odata.count`]: n }), 'accept'],
  ['annotation values', 'a total record count not counted, within its limit', () => ({ [`@${M}totalrecordcount`]: -1, [`@${M}totalrecordcountlimitexceeded`]: false }), 'accept'],
  ['annotation values', 'a total record count equal to its list', (n) => ({ [`@${M}totalrecordcount`]: n }), 'accept'],
  ['annotation values', 'terminal more records', () => ({ [`@${M}morerecords`]: false }), 'accept'],
  ['annotation values', 'terminal more records with a paging cookie', () => ({ [`@${M}morerecords`]: false, [`@${M}fetchxmlpagingcookie`]: COOKIE }), 'accept'],
  ['annotation values', 'terminal more records with a null paging cookie', (n, list) => ({ [`${list}@${M}morerecords`]: false, [`@${M}fetchxmlpagingcookie`]: null }), 'accept'],
  ['annotation values', 'unrelated custom terms that mention a count or a next link', (n, list) => ({ '@Contoso.AccountingPeriod': 'FY26', '@Contoso.RowCount': n + 5, '@Contoso.odata.count': n + 5, [`${list}@Contoso.NextLinkLabel`]: 'see the next page', 'Contoso.nextLink': NEXT }), 'accept'],
];

// Field grammar on a row unrelated to the grant.
const GRAMMAR = [
  ['field grammar', 'a table name with spaces', onRow2((r) => ({ ...r, LogicalName: 'not a table name' })), 'incomplete'],
  ['field grammar', 'a table name with a leading space', (b, ctx) => onRow(ctx.unrelated, (r) => ({ ...r, LogicalName: ` ${r.LogicalName}` }))(b), 'incomplete'],
  ['field grammar', 'a table name that starts with a digit', onRow2((r) => ({ ...r, LogicalName: '1contoso_table' })), 'incomplete'],
  ['field grammar', 'a table name outside ASCII', onRow2((r) => ({ ...r, LogicalName: 'contoso_tabl\u00e9' })), 'incomplete'],
  ['field grammar', 'no table name', onRow2(({ LogicalName, ...r }) => r), 'incomplete'],
  ['field grammar', 'a MetadataId that is not an id', onRow2((r) => ({ ...r, MetadataId: 'not-an-id' })), 'incomplete'],
  ['field grammar', 'a MetadataId in braces', onRow2((r) => ({ ...r, MetadataId: `{${r.MetadataId}}` })), 'incomplete'],
  ['field grammar', 'a MetadataId with a trailing space', onRow2((r) => ({ ...r, MetadataId: `${r.MetadataId} ` })), 'incomplete'],
  ['field grammar', 'no Privileges', onRow2(({ Privileges, ...r }) => r), 'incomplete'],
  ['field grammar', 'Privileges that are null', onRow2((r) => ({ ...r, Privileges: null })), 'incomplete'],
  ['field grammar', 'Privileges that are not a list', onRow2((r) => ({ ...r, Privileges: {} })), 'incomplete'],
  ['field grammar', 'a privilege type not in the documented list', unrelatedPrivilege((p) => ({ ...p, PrivilegeType: 'Bogus' })), 'incomplete'],
  ['field grammar', 'a privilege type in lower case', unrelatedPrivilege((p) => ({ ...p, PrivilegeType: 'read' })), 'incomplete'],
  ['field grammar', 'a privilege type with a leading space', unrelatedPrivilege((p) => ({ ...p, PrivilegeType: ' Read' })), 'incomplete'],
  ['field grammar', 'a privilege with no type', unrelatedPrivilege(({ PrivilegeType, ...p }) => p), 'incomplete'],
  ['field grammar', 'a privilege id that is not an id', unrelatedPrivilege((p) => ({ ...p, PrivilegeId: 'not-an-id' })), 'incomplete'],
  ['field grammar', 'a privilege id in braces', unrelatedPrivilege((p) => ({ ...p, PrivilegeId: `{${p.PrivilegeId}}` })), 'incomplete'],
  ['field grammar', 'a privilege with no id', unrelatedPrivilege(({ PrivilegeId, ...p }) => p), 'incomplete'],
  ['field grammar', 'a privilege that is null', unrelatedPrivilege(() => null), 'incomplete'],
  ['field grammar', 'a privilege that is a list', unrelatedPrivilege((p) => [p]), 'incomplete'],
  ['field grammar', 'a row that is null', addRows(null), 'incomplete'],
  ['field grammar', 'a mixed-case table name', addRows({ LogicalName: 'Contoso_MixedCase01', MetadataId: SYN_TABLE(1), Privileges: [] }), 'accept'],
  ['field grammar', 'a privilege of type None', unrelatedPrivilege((p) => ({ ...p, PrivilegeType: 'None', Name: 'prvContosoMiscellaneous' })), 'accept'],
  ['field grammar', 'a privilege with neither a name nor depth flags', unrelatedPrivilege((p) => ({ PrivilegeId: p.PrivilegeId, PrivilegeType: p.PrivilegeType })), 'accept'],
  ['field grammar', 'ids in upper case', (b, ctx) => onRow(ctx.unrelated, (r) => ({ ...r, MetadataId: r.MetadataId.toUpperCase(), Privileges: [{ PrivilegeId: SYN(2).toUpperCase(), PrivilegeType: 'Read' }] }))(b), 'accept'],
  ['field grammar', 'an empty unrelated privilege list', onRow2((r) => ({ ...r, Privileges: [] })), 'accept'],
  ['field grammar', 'every documented privilege type', onRow2((r) => ({ ...r, Privileges: TYPES.map((type, i) => ({ PrivilegeId: SYN(10 + i), PrivilegeType: type })) })), 'accept'],
];
function onRow2(fn) { return (b, ctx) => onRow(ctx.unrelated, fn)(b); }

// Identity across rows and agreement with the source table definition.
const IDENTITY = [
  ['identity', 'two rows of one name in different case', (b, ctx) => addRows({ LogicalName: ctx.unrelated.toUpperCase(), MetadataId: SYN_TABLE(2), Privileges: [] })(b), 'incomplete'],
  ['identity', 'one MetadataId on two rows', (b, ctx) => addRows({ LogicalName: 'contoso_twin01', MetadataId: rowOf(b, ctx.unrelated).MetadataId, Privileges: [] })(b), 'incomplete'],
  ['identity', 'one MetadataId on two rows in different case', (b, ctx) => addRows({ LogicalName: 'contoso_twin02', MetadataId: rowOf(b, ctx.unrelated).MetadataId.toUpperCase(), Privileges: [] })(b), 'incomplete'],
  ['identity', 'one privilege twice in a row, once in capitals', (b, ctx) => onRow(ctx.unrelated, (r) => ({ ...r, Privileges: [...r.Privileges, { PrivilegeId: SYN(5), PrivilegeType: 'Read' }, { PrivilegeId: SYN(5).toUpperCase(), PrivilegeType: 'Read' }] }))(b), 'incomplete'],
  ['identity', 'one privilege of two types on two unrelated rows', addRows({ LogicalName: 'contoso_left01', MetadataId: SYN_TABLE(3), Privileges: [{ PrivilegeId: SYN(3), PrivilegeType: 'Read' }] }, { LogicalName: 'contoso_right01', MetadataId: SYN_TABLE(4), Privileges: [{ PrivilegeId: SYN(3), PrivilegeType: 'Write' }] }), 'incomplete'],
  ['identity', 'the granted read privilege listed under no table', (b, ctx) => onRow(ctx.granted, (r) => ({ ...r, Privileges: r.Privileges.filter((p) => p.PrivilegeType !== 'Read') }))(b), 'incomplete'],
  ['identity', 'one privilege of one type shared by two unrelated rows', addRows({ LogicalName: 'contoso_left02', MetadataId: SYN_TABLE(5), Privileges: [{ PrivilegeId: SYN(4), PrivilegeType: 'Read' }] }, { LogicalName: 'contoso_right02', MetadataId: SYN_TABLE(6), Privileges: [{ PrivilegeId: SYN(4), PrivilegeType: 'Read' }] }), 'accept'],
  ['source agreement', 'the granted table under another MetadataId', (b, ctx) => onRow(ctx.granted, (r) => ({ ...r, MetadataId: SYN_TABLE(9) }))(b), 'mismatch'],
  ['source agreement', 'the granted table\'s read and write ids swapped', (b, ctx) => onRow(ctx.granted, (r) => {
    const read = r.Privileges.find((p) => p.PrivilegeType === 'Read');
    const write = r.Privileges.find((p) => p.PrivilegeType === 'Write');
    return { ...r, Privileges: r.Privileges.map((p) => (p === read ? { ...p, PrivilegeId: write.PrivilegeId } : p === write ? { ...p, PrivilegeId: read.PrivilegeId } : p)) };
  })(b), 'mismatch'],
];

// A real-shaped response (the live answer was 2,022 tables, 11,918 privilege entries, about 3.6 MB decoded), built
// from the site's own rows and synthetic ones: tables with no privileges, user-owned tables with eight, organization-owned ones with six, a
// group of activity-like tables that all list one set of privileges, pairs that share a read privilege, a privilege of each documented type,
// and annotations nothing reads. Every id and name is synthetic; the order is fixed, so the body is the same on every run.
const SHAPES = ['contoso_serviceagreementitem', 'cr4f2_maintenanceworkorder', 'genericentityrelationshiprole', 'contoso_customer_line_item', 'new_samplequalityinspection'];
function realShaped(b) {
  const rows = [];
  const privilege = (id, type, name, flags = true) => ({
    CanBeBasic: flags, CanBeDeep: flags, CanBeGlobal: true, CanBeLocal: flags, CanBeEntityReference: false, CanBeParentEntityReference: false,
    Name: name, PrivilegeId: id, PrivilegeType: type,
  });
  const USER_OWNED = ['Create', 'Read', 'Write', 'Delete', 'Assign', 'Share', 'Append', 'AppendTo'];
  const ORG_OWNED = ['Create', 'Read', 'Write', 'Delete', 'Append', 'AppendTo'];
  const activity = USER_OWNED.map((type, i) => privilege(synthetic('0c0c0c0c', i + 1), type, `prv${type}Activity`));
  let next = 1;
  const total = 2022 - b.value.length;
  for (let i = 0; i < total; i += 1) {
    const name = `${SHAPES[i % SHAPES.length]}${String(i).padStart(4, '0')}`;
    const at = i % 20;
    let privileges;
    if (i < 29) privileges = activity.map((p) => ({ ...p }));
    else if (at < 3) privileges = [];
    else privileges = (at < 9 ? ORG_OWNED : USER_OWNED).map((type) => privilege(synthetic('0d0d0d0d', next++), type, `prv${type}${name}`, at >= 9));
    // A read privilege shared by a pair of tables, as one table's read covers a child table's.
    if (i % 97 === 50 && rows.length) {
      const prior = rows[rows.length - 1].Privileges.find((p) => p.PrivilegeType === 'Read');
      if (prior) privileges = privileges.map((p) => (p.PrivilegeType === 'Read' ? { ...prior } : p));
    }
    if (i % 211 === 7) privileges.push(privilege(synthetic('0d0d0d0d', next++), 'None', `prvMiscellaneous${i}`, false));
    rows.push({ LogicalName: name, MetadataId: synthetic('0e0e0e0e', i + 1), Privileges: privileges });
  }
  rows[40]['Privileges@Contoso.NextLinkLabel'] = 'see the next page';
  rows[41]['@Contoso.RowCount'] = 99;
  // The site's own rows, spread through the synthetic ones.
  const value = [];
  const step = Math.floor(rows.length / (b.value.length + 1));
  b.value.forEach((own, i) => { value.push(...rows.slice(i * step, (i + 1) * step), own); });
  value.push(...rows.slice(b.value.length * step));
  return { '@odata.context': 'https://contoso.crm.dynamics.com/api/data/v9.2/$metadata#EntityDefinitions(LogicalName,Privileges)', '@Contoso.AccountingPeriod': 'FY26', value };
}

const CASES = [
  ...LEVELS.flatMap(([level, at]) => LIST_TERMS.map(([control, what, terms, expect]) => ({ control, what: `${level} with ${what}`, rewrite: at(terms), expect }))),
  ...[...GRAMMAR, ...IDENTITY].map(([control, what, rewrite, expect]) => ({ control, what: `a map with ${what}`, rewrite, expect })),
  { control: 'real-shaped response', what: 'a real-shaped answer of about 3.6 MB', rewrite: realShaped, expect: 'accept' },
];

// A table's own definition (GET EntityDefinitions(LogicalName='<t>')?$select=LogicalName,MetadataId,Privileges, the source a privilege
// is compiled from) giving its read privilege's id with surrounding spaces. That read is not held to the map's grammar: the compiled id is
// trimmed, so the source is compared trimmed too, and a map row that disagrees with it still reads as a mismatch.
const padOwnRead = (definition) => ({ ...definition, Privileges: definition.Privileges.map((p) => (p.PrivilegeType === 'Read' ? { ...p, PrivilegeId: `  ${p.PrivilegeId} ` } : p)) });
// Repeat the source-agreement cases and the unchanged response with a padded source ID.
const PADDED_SOURCE_CASES = [...CASES.filter((c) => c.control === 'source agreement'), { control: 'source agreement', what: 'the answer unrewritten', rewrite: (b) => b, expect: 'accept' }];

module.exports = { CASES, PADDED_SOURCE_CASES, padOwnRead, realShaped, readOf, rowOf, TYPES };
