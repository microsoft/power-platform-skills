'use strict';
// The inputs of the translation-label golden (tests/translation-labels-golden.test.js), as plain data, so the same cases can be handed to
// the module in Node and to the engine module inside a hosted realm (engine/tests/helpers/translation-label-vectors.js runs them).
// They are made here, with Node's zlib and Buffers, because a bare realm has neither: an archive is carried as the base64 text the
// platform answers with, a client as a description of what its `post` does, and every URL the cases ask about with the facts Node's
// parser gives it (`urlFacts`), so a url port in the realm answers from that table.
//
// What is pinned: every reason an export is not read (no client, a request that fails or throws, an HTTP error with or without the
// platform's message, no file, a file that is not base64 — and base64 Node reads leniently but the check refuses —, an archive that is
// no zip, a damaged or oversized one, a workbook that is not UTF-8, a BOM, two BOMs, a declared encoding); what a read export answers
// (its languages, every lookup and a settled caption); and which request is the export that is sent once, over odd URLs.
const { workbookXml, zipOf, exportZip, exportAnswer } = require('./translation-export.js');
const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');

const TAB = '0a0a0a0a-0000-4000-8000-000000000001';
const SECTION = '0a0a0a0a-0000-4000-8000-000000000002';
const OTHER = '0a0a0a0a-0000-4000-8000-000000000003';
const CELL = '0a0a0a0a-0000-4000-8000-000000000004';
const captions = [
  { entity: 'new_ticket', id: TAB, texts: { 1033: 'Tab One', 3082: 'Pestana Uno' } },
  { entity: 'new_ticket', id: SECTION, texts: { 1033: 'Details', 3082: 'Detalles' } },
  { entity: 'new_ticket', id: OTHER, texts: { 1033: 'Notes' } },
  { entity: 'new_ticket', id: CELL, column: 'DisplayName', texts: { 1033: 'Name', 3082: 'Nombre' } },
];
const workbook = () => workbookXml({ captions });

// The workbook with the bytes of the Spanish caption 'Detalles' replaced by `bytes` (a malformed UTF-8 sequence, a mark, a character).
function workbookWith(bytes, { before = [] } = {}) {
  const [head, tail] = workbook().split('Detalles');
  return Buffer.concat([Buffer.from(before), Buffer.from(head, 'utf8'), Buffer.from(bytes), Buffer.from(tail, 'utf8')]);
}
const entry = (data) => [{ name: 'CrmTranslations.xml', data }];
const file = (archive) => archive.toString('base64');
const answering = (answer) => ({ kind: 'answers', answer });
const withFile = (text) => answering({ status: 200, headers: {}, body: { ExportTranslationFile: text } });
const archiveAnswer = (archive) => answering(exportAnswer(archive));

// An archive whose length leaves `rest` bytes over a multiple of three, so its base64 ends in '==' (1) or '=' (2); the last character
// before the padding then carries bits Node ignores, which the case below sets.
function archiveOfRest(rest) {
  for (let pad = 0; pad < 3; pad += 1) {
    const archive = exportZip(workbook(), { comment: 'x'.repeat(pad) });
    if (archive.length % 3 === rest) return archive;
  }
  throw new Error('no archive of that length');
}
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function withTrailingBits(text) {
  const padding = text.endsWith('==') ? 2 : 1;
  const at = text.length - padding - 1;
  const value = ALPHABET.indexOf(text[at]) | (padding === 2 ? 0x0f : 0x03);
  return text.slice(0, at) + ALPHABET[value] + text.slice(at + 1);
}

function damaged(change) {
  const archive = exportZip(workbook());
  change(archive);
  return archive;
}

function translationLabelCases() {
  const good = exportZip(workbook());
  const reads = [
    ['a read export', archiveAnswer(good)],
    ['a solution name with spaces around it', archiveAnswer(good), '  Contoso_Tickets  '],
    ['no solution name', archiveAnswer(good), ''],
    ['a solution name of spaces', archiveAnswer(good), '   '],
    ['a solution name that is no text', archiveAnswer(good), 42],
    ['no client', { kind: 'none' }],
    ['a client that is null', { kind: 'value', value: null }],
    ['a client that cannot post', { kind: 'value', value: { post: 'no' } }],
    ['a request that fails', { kind: 'rejects', thrown: { error: 'socket hang up' } }],
    ['a request that throws before it returns', { kind: 'throws', thrown: { error: 'refused to send' } }],
    ['a request that fails with a long message', { kind: 'rejects', thrown: { error: `gateway ${'z'.repeat(400)}` } }],
    ['a request that fails with a text', { kind: 'rejects', thrown: { value: 'plain text thrown' } }],
    ['a request that fails with null', { kind: 'rejects', thrown: { value: null } }],
    ['no answer', answering(undefined)],
    ['an answer that is text', answering('ok')],
    ['a 403 with the platform message', answering({ status: 403, headers: {}, body: { error: { code: '0x80040220', message: 'Principal user is missing prvExportTranslation privilege' } } })],
    ['a 404 with a long message', answering({ status: 404, headers: {}, body: { error: { message: `Resource not found ${'q'.repeat(400)}` } } })],
    ['a 429 with an empty message', answering({ status: 429, headers: {}, body: { error: { message: '' } } })],
    ['a 500 with a message that is no text', answering({ status: 500, headers: {}, body: { error: { message: 42 } } })],
    ['a 502 with no body', answering({ status: 502, headers: {} })],
    ['a status that is no number', answering({ headers: {}, body: {} })],
    ['a status of text', answering({ status: '200', headers: {}, body: { ExportTranslationFile: file(good) } })],
    ['a 204', answering({ status: 204, headers: {}, body: { ExportTranslationFile: file(good) } })],
    ['a 300', answering({ status: 300, headers: {}, body: { ExportTranslationFile: file(good) } })],
    ['a 200 with no file', answering({ status: 200, headers: {}, body: { '@odata.context': 'x' } })],
    ['a 200 with a body that is text', answering({ status: 200, headers: {}, body: '<html>sign in</html>' })],
    ['a file that is a number', withFile(42)],
    ['an empty file', withFile('')],
    ['a file that is not base64', withFile('not base64 !!')],
    ['a file with a bad length', withFile('QUJD=')],
    ['a file of padding only', withFile('====')],
    ['a file in base64url', withFile('ab-_')],
    ['a file with a line break', withFile(`${file(good).slice(0, 76)}\n${file(good).slice(76)}`)],
    ['a file of four zero characters', withFile('AAAA')],
    ['a file with bits after its last byte (==)', withFile(withTrailingBits(file(archiveOfRest(1))))],
    ['a file with bits after its last byte (=)', withFile(withTrailingBits(file(archiveOfRest(2))))],
    ['bytes that are no zip', withFile(Buffer.from('not a zip file at all, only text that goes on').toString('base64'))],
    ['a zip without the workbook', archiveAnswer(zipOf([{ name: 'Other.xml', data: '<a/>' }]))],
    ['a zip with the workbook twice', archiveAnswer(zipOf([...entry(workbook()), ...entry(workbook())]))],
    ['a stored workbook', archiveAnswer(exportZip(workbook(), { method: 0 }))],
    ['a workbook with a signed data descriptor', archiveAnswer(exportZip(workbook(), { descriptor: 'signed' }))],
    ['a workbook with an unsigned data descriptor', archiveAnswer(exportZip(workbook(), { descriptor: 'unsigned' }))],
    ['a workbook with a missing data descriptor', archiveAnswer(exportZip(workbook(), { descriptor: 'missing' }))],
    ['an archive with a wrong checksum', archiveAnswer(damaged((a) => a.writeUInt32LE((a.readUInt32LE(14) ^ 1) >>> 0, 14)))],
    ['an archive cut short', archiveAnswer(good.subarray(0, good.length - 30))],
    ['an archive with a byte of its deflate stream changed', archiveAnswer(damaged((a) => { a[30 + 'CrmTranslations.xml'.length + 28 + 4] ^= 0xff; }))],
    ['an archive larger than it reads', archiveAnswer(damaged((a) => {
      const directory = a.readUInt32LE(a.length - 22 + 16);
      a.writeUInt32LE(32 * 1024 * 1024 + 1, directory + 24);
      a.writeUInt32LE(32 * 1024 * 1024 + 1, 22);
    }))],
    ['a workbook that is not XML', archiveAnswer(zipOf(entry('plain text')))],
    ['a workbook with a mark', archiveAnswer(zipOf(entry(workbookWith(Buffer.from('Detalles'), { before: [0xef, 0xbb, 0xbf] }))))],
    ['a workbook with two marks', archiveAnswer(zipOf(entry(workbookWith(Buffer.from('Detalles'), { before: [0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf] }))))],
    ['a workbook with half a mark', archiveAnswer(zipOf(entry(workbookWith(Buffer.from('Detalles'), { before: [0xef, 0xbb] }))))],
    ['a workbook with a UTF-16 mark', archiveAnswer(zipOf(entry(workbookWith(Buffer.from('Detalles'), { before: [0xff, 0xfe] }))))],
    ['a workbook in UTF-16LE', archiveAnswer(zipOf(entry(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(workbook(), 'utf16le')]))))],
    ['a caption with a mark inside it', archiveAnswer(zipOf(entry(workbookWith([0xef, 0xbb, 0xbf, 0x44]))))],
    ['a caption of four-byte characters', archiveAnswer(zipOf(entry(workbookWith([0xf0, 0x9f, 0x98, 0x80, 0xf4, 0x8f, 0xbf, 0xbf]))))],
    ['a caption with a noncharacter', archiveAnswer(zipOf(entry(workbookWith([0xef, 0xbf, 0xbe]))))],
    ['a caption with an overlong form', archiveAnswer(zipOf(entry(workbookWith([0xc0, 0xaf]))))],
    ['a caption with a surrogate', archiveAnswer(zipOf(entry(workbookWith([0xed, 0xa0, 0x80]))))],
    ['a caption past U+10FFFF', archiveAnswer(zipOf(entry(workbookWith([0xf4, 0x90, 0x80, 0x80]))))],
    ['a caption with a lone continuation byte', archiveAnswer(zipOf(entry(workbookWith([0x80]))))],
    ['a caption with a sequence cut short', archiveAnswer(zipOf(entry(workbookWith([0xe2, 0x82]))))],
    ['a caption with the byte 0xFF', archiveAnswer(zipOf(entry(workbookWith([0xff]))))],
    ['a workbook that ends inside a sequence', archiveAnswer(zipOf(entry(Buffer.concat([Buffer.from(workbook(), 'utf8'), Buffer.from([0xe2, 0x82])]))))],
    ['a workbook declaring UTF-8', archiveAnswer(exportZip(workbook().replace('<?xml version="1.0"?>', '<?xml version="1.0" encoding="UTF-8"?>')))],
    ['a workbook declaring utf8', archiveAnswer(exportZip(workbook().replace('<?xml version="1.0"?>', '<?xml version="1.0" encoding=\'utf8\'?>')))],
    ['a workbook declaring UTF-16', archiveAnswer(exportZip(workbook().replace('<?xml version="1.0"?>', '<?xml version="1.0" encoding="utf-16"?>')))],
    ['a workbook declaring an encoding after white space', archiveAnswer(exportZip(` \n${workbook().replace('<?xml version="1.0"?>', '<?xml version="1.0" encoding="latin1"?>')}`))],
    ['a workbook whose caption is ambiguous', archiveAnswer(exportZip(workbookXml({ captions: [...captions, captions[1]] })))],
    ['a workbook of one language', archiveAnswer(exportZip(workbookXml({ languages: [1033], captions })))],
  ].map(([what, client, solution = 'Contoso_Tickets']) => ({ what, client, solution }));

  const base = 'https://contoso.crm.dynamics.com/api/data/v9.2';
  const urls = [
    ['POST', `${base}/solutions/Microsoft.Dynamics.CRM.ExportTranslation`],
    ['post', 'https://contoso.crm.dynamics.com/api/data/v9.0/solutions/Microsoft.Dynamics.CRM.ExportTranslation'],
    ['Post', `${base}/solutions/Microsoft.Dynamics.CRM.ExportTranslation?x=1`],
    ['POST', `${base}/solutions/Microsoft.Dynamics.CRM.ExportTranslation#frag`],
    ['POST', `${base}/solutions/Microsoft.Dynamics.CRM.ExportTranslation/`],
    ['POST', `${base}/Solutions/Microsoft.Dynamics.CRM.ExportTranslation`],
    ['POST', `${base}/solutions/Microsoft.Dynamics.CRM.%45xportTranslation`],
    ['POST', `${base}/x/../solutions/Microsoft.Dynamics.CRM.ExportTranslation`],
    ['POST', `${base}/x/%2e%2E/solutions/Microsoft.Dynamics.CRM.ExportTranslation`],
    ['POST', 'https:\\\\contoso.crm.dynamics.com\\api\\solutions\\Microsoft.Dynamics.CRM.ExportTranslation'],
    ['POST', `  ${base}/solutions/Microsoft.Dynamics.CRM.Export\tTrans\nlation  `],
    ['POST', 'HTTPS://CONTOSO.CRM.DYNAMICS.COM/solutions/Microsoft.Dynamics.CRM.ExportTranslation'],
    ['POST', 'contoso:/solutions/Microsoft.Dynamics.CRM.ExportTranslation'],
    ['POST', 'file:///solutions/Microsoft.Dynamics.CRM.ExportTranslation'],
    ['POST', 'https://[::1]/solutions/Microsoft.Dynamics.CRM.ExportTranslation'],
    ['POST', 'https://[::1/solutions/Microsoft.Dynamics.CRM.ExportTranslation'],
    ['POST', 'https://xn--nxasmq6b.example/solutions/Microsoft.Dynamics.CRM.ExportTranslation'],
    ['POST', 'https://user:pw@contoso.example:8443/solutions/Microsoft.Dynamics.CRM.ExportTranslation'],
    ['POST', '/solutions/Microsoft.Dynamics.CRM.ExportTranslation'],
    ['POST', 'https://contoso.example:99999/solutions/Microsoft.Dynamics.CRM.ExportTranslation'],
    ['POST', ''],
    ['POST', 'not a url'],
    ['POST', null],
    ['POST', 42],
    ['POST'],
    ['GET', `${base}/solutions/Microsoft.Dynamics.CRM.ExportTranslation`],
    [' POST', `${base}/solutions/Microsoft.Dynamics.CRM.ExportTranslation`],
    [null, `${base}/solutions/Microsoft.Dynamics.CRM.ExportTranslation`],
    [undefined, `${base}/solutions/Microsoft.Dynamics.CRM.ExportTranslation`],
    ['POST', `${base}/ExportTranslation`],
    ['POST', `${base}/solutions/Microsoft.Dynamics.CRM.ImportTranslation`],
    ['POST', `${base}/solutions/Microsoft.Dynamics.CRM.ExportTranslationX`],
    ['POST', `${base}/$batch`],
  ].map(([method, url]) => ({ method, url }));
  const urlFacts = Object.fromEntries(urls.filter((u) => typeof u.url === 'string').map((u) => [u.url, nodeUrlFacts(u.url)]));

  const probes = [['new_ticket', TAB], ['NEW_TICKET', `{${TAB.toUpperCase()}}`], ['new_ticket', SECTION], ['new_ticket', OTHER], ['new_ticket', CELL], ['account', TAB], ['new_ticket', 'not-a-guid'], ['new_ticket', null]];
  const settles = [
    { entity: 'new_ticket', id: SECTION, lcid: 3082, text: 'Detalles' },
    { entity: 'new_ticket', id: SECTION, lcid: 3082, text: 'Otro', what: "section 'details'" },
    { entity: 'new_ticket', id: OTHER, lcid: 3082, text: 'Notas' },
    { entity: 'new_ticket', id: TAB, lcid: 1036, text: 'Onglet' },
    { entity: 'new_ticket', id: 'none', lcid: 1033, text: 'Tab One' },
    { entity: 'account', id: TAB, lcid: 1033, text: 'Tab One' },
  ];
  return { reads, urls, urlFacts, probes, settles };
}

module.exports = { translationLabelCases };
