'use strict';
// A version that behaves badly with sample rows, for the controls of rows.js: the real command, with ONE of its requests, answers or words made another one in
// its own process, so the fault is the command's and not the service's.
//
//   node row-fault.js <fault> <script> <its arguments...>
const https = require('node:https');
const { Module } = require('node:module');
const { Readable } = require('node:stream');

const [fault, script, ...args] = process.argv.slice(2);
const INSERT = /\/contoso_(\w+)\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/;

// `sends`: what goes out instead of a body, null to leave it. `reads`: what the command reads instead of an answer.
const targets = (change) => (path, body) => { if (!INSERT.test(path)) return null; const sent = JSON.parse(body); return JSON.stringify({ ...sent, Targets: change(sent.Targets) }); };
const listsOf = (change) => (path, body) => { if (!/\/contoso_\w+s\?/.test(path)) return null; const read = JSON.parse(body); return Array.isArray(read.value) ? JSON.stringify(change(read)) : null; };
const withoutIds = (rows) => rows.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => !/^contoso_\w+id$/.test(k))));
const BLIND = listsOf((read) => ({ ...read, value: [], ...(read['@odata.count'] === undefined ? {} : { '@odata.count': 0 }) }));
const FAULTS = {
  none: {},
  // Rows are not looked for before they are added, and go out without the ids that let the service refuse them.
  blind: { sends: targets(withoutIds), reads: BLIND },
  // Rows are added without the ids that let the service refuse a second insert, as 2.31.1 added them.
  'without-ids': { sends: targets(withoutIds) },
  // A row that somebody gave another sample row's name is added again, and nothing is said of it.
  'added-unsaid': { unsaid: /have another sample row's/ },
  // Rows are added a second time, and told as if somebody had given one of them another sample row's name.
  'tells-of-a-name': { sends: targets(withoutIds), reads: BLIND, says: "WARNING: row(s) that a build added to contoso_entry have another sample row's contoso_name now: the one added as 'E1' is now 'E2'. Each counts as the sample row it is named like, and 'E1' was added again.\n" },
  // Every row of an insert is put under the parent of the first one that has one.
  'one-parent': { sends: targets((rows) => { const bind = rows.flatMap((row) => Object.entries(row).filter(([k]) => k.endsWith('@odata.bind')))[0]; return bind ? rows.map((row) => (row[bind[0]] ? { ...row, [bind[0]]: bind[1] } : row)) : rows; }) },
  // A value of a row is another one than the App Spec has.
  'another-quantity': { sends: targets((rows) => rows.map((row) => ({ ...row, contoso_qty: 0 }))) },
  'another-code': { sends: targets((rows) => rows.map((row) => (row.contoso_code ? { ...row, contoso_code: `${row.contoso_code}-x` } : row))) },
  // A write goes out first, and then the command does, and says, what it always did.
  'writes-first': { before: () => new Promise((resolve, reject) => { const r = https.request(new URL('/api/data/v9.0/PublishXml', args[args.indexOf('--env') + 1]), { method: 'POST', headers: { 'content-type': 'application/json' } }, (answer) => { answer.resume(); answer.on('end', resolve); }); r.on('error', reject); r.end(JSON.stringify({ ParameterXml: '<importexportxml><entities/></importexportxml>' })); }) },
  // One line is said twice.
  'says-twice': { twice: /Operation completed with/ },
  'no-parent': { sends: targets((rows) => rows.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => !k.endsWith('@odata.bind'))))) },
  // One row of an insert is not sent, and counted all the same.
  'one-less': { sends: targets((rows) => rows.slice(1)), reads: (path, body) => { if (!INSERT.test(path)) return null; const read = JSON.parse(body); return read.Ids ? JSON.stringify({ ...read, Ids: ['00000000-0000-4000-8000-000000000000', ...read.Ids] }) : null; } },
  // The state of a key's index is not looked at.
  'key-is-fine': { reads: (path, body) => (/\/Keys(?:\?|$)/i.test(path) ? body.replace(/"EntityKeyIndexStatus":"\w+"/g, '"EntityKeyIndexStatus":"Active"') : null) },
  // A page somebody else saved in between is written over, and nobody asked for that.
  'writes-over': { adds: /genpage-upload/.test(script) ? ['--overwrite-deployed'] : [] },
  // What was done before it stopped is not said.
  silent: { quiet: true },
  crashes: { throws: true },
};
const { sends = () => null, reads = () => null, adds = [], quiet = false, throws = false, twice = null, before = null, unsaid = null, says = '' } = FAULTS[fault] || (() => { throw new Error(`no fault is named ${fault}`); })();

const real = https.request;
https.request = function altered(...given) {
  const callback = typeof given[given.length - 1] === 'function' ? given.pop() : null;
  const options = given.find((x) => x && typeof x === 'object' && !(x instanceof URL)) || {};
  const url = given.find((x) => typeof x === 'string' || x instanceof URL);
  const path = decodeURIComponent(options.path || (url ? new URL(url).pathname + new URL(url).search : ''));
  const request = real.apply(this, given);
  const written = [];
  const [write, end] = [request.write.bind(request), request.end.bind(request)];
  if (INSERT.test(path)) {
    request.write = (chunk) => { written.push(Buffer.from(chunk)); return true; };
    request.end = (chunk, ...more) => {
      if (chunk && typeof chunk !== 'function') written.push(Buffer.from(chunk));
      const body = Buffer.concat(written).toString('utf8');
      const out = sends(path, body) || body;
      request.setHeader('content-length', Buffer.byteLength(out));
      write(out);
      return end(...more.filter((x) => typeof x === 'function'));
    };
  }
  if (callback) request.on('response', callback);
  // An answer is read whole and given again, so that what is read of it can be another one.
  const emit = request.emit.bind(request);
  request.emit = (event, ...values) => {
    if (event !== 'response') return emit(event, ...values);
    const [answer] = values;
    const chunks = [];
    answer.on('data', (c) => chunks.push(c));
    answer.on('end', () => {
      const body = Buffer.concat(chunks);
      let text = null;
      try { text = reads(path, body.toString('utf8')); } catch { /* no JSON: nothing of a list */ }
      const again = Readable.from(body.length ? [text === null ? body : Buffer.from(text)] : []);
      Object.assign(again, { statusCode: answer.statusCode, statusMessage: answer.statusMessage, headers: { ...answer.headers }, rawHeaders: answer.rawHeaders, httpVersion: answer.httpVersion, socket: answer.socket, complete: true });
      if (text !== null) again.headers['content-length'] = String(Buffer.byteLength(text));
      emit('response', again);
    });
    answer.on('error', (error) => emit('error', error));
    return true;
  };
  return request;
};
if (quiet) for (const stream of [process.stdout, process.stderr]) { const write = stream.write.bind(stream); stream.write = (chunk, ...more) => write(String(chunk).split('\n').filter((line) => !/WARNING|"added"/.test(line)).join('\n'), ...more); }
if (twice) for (const stream of [process.stdout, process.stderr]) { const write = stream.write.bind(stream); stream.write = (chunk, ...more) => write(String(chunk).replace(/[^\n]+\n/g, (line) => (twice.test(line) ? line + line : line)), ...more); }
if (unsaid) { const write = process.stderr.write.bind(process.stderr); process.stderr.write = (chunk, ...more) => write(String(chunk).split('\n').filter((line) => !unsaid.test(line)).join('\n'), ...more); }
if (says) process.stderr.write(says);
if (throws) throw new TypeError('planted');

process.argv = [process.argv[0], script, ...args, ...adds.filter((x) => !args.includes(x))];
if (before) before().then(() => Module.runMain(), (error) => { throw error; });
else Module.runMain();
