'use strict';
// A stand-in for a plugin version that behaves badly in ONE named way, for the negative controls of cross-version.js: each must be judged as
// what it is. It is run where a reader's command is, in the same folder, over the same fake service.
//   node stub-reader.js <how> <app folder>
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');

const [how, app] = process.argv.slice(2);
const send = (method, where, body) => new Promise((resolve, reject) => {
  const text = body === undefined ? '' : JSON.stringify(body);
  const request = https.request({ host: 'contoso.crm.dynamics.com', path: `/api/data/v9.2/${where}`, method, agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } }, (response) => {
    const chunks = [];
    response.on('data', (c) => chunks.push(c));
    response.on('end', () => {
      const answer = Buffer.concat(chunks).toString('utf8');
      if (response.statusCode >= 300) reject(new Error(`${method} ${where} answered ${response.statusCode}: ${answer.slice(0, 400)}`)); else resolve(answer ? JSON.parse(answer) : null);
    });
  });
  request.on('error', reject);
  request.end(text);
});
const view = (name) => ({ name, returnedtypecode: 'fabrikam_widget', querytype: 0, fetchxml: '<fetch version="1.0" mapping="logical"><entity name="fabrikam_widget"><attribute name="fabrikam_name" /></entity></fetch>', layoutxml: '<grid name="resultset" object="1" jump="fabrikam_name" select="1" icon="1" preview="1"><row name="result" id="fabrikam_widgetid"><cell name="fabrikam_name" width="200" /></row></grid>' });
const end = (code, text) => { if (text) process.stderr.write(`${text}\n`); process.exitCode = code; };

const WAYS = {
  // right, and must be judged right
  works: async () => { process.stdout.write('{"ok":true}\n'); },
  refuses: async () => { process.stdout.write('{"ok":false,"code":"STUB_REFUSED","error":"this version cannot open that folder"}\n'); process.exitCode = 1; },
  // wrong
  duplicates: async () => { await send('POST', 'savedqueries', view('Open Projects')); },
  'touches-another': async () => {
    const found = await send('GET', "webresourceset?$select=webresourceid,name&$filter=name%20eq%20'fabrikam_widget.js'");
    await send('PATCH', `webresourceset(${found.value[0].webresourceid})`, { content: Buffer.from('changed').toString('base64') });
  },
  'writes-then-fails': async () => { await send('POST', 'savedqueries', view('Half Made')); end(1, '✗ stopped half way'); },
  'changes-files-then-fails': async () => { fs.mkdirSync(path.join(app, '.maker-workspace'), { recursive: true }); fs.writeFileSync(path.join(app, '.maker-workspace', 'manifest.json'), '{"version":99}'); end(1, '✗ cannot go on'); },
  'loses-the-spec': async () => { fs.rmSync(path.join(app, 'app-spec.json')); },
  'edits-the-spec': async () => { fs.appendFileSync(path.join(app, 'app-spec.json'), ' '); },
  crashes: async () => { throw new TypeError('Cannot read properties of undefined (reading \'version\')'); },
  'fails-without-a-word': async () => { process.exitCode = 1; },
  hangs: async () => { setInterval(() => {}, 1000); await new Promise(() => {}); },
};
if (!WAYS[how]) throw new Error(`stub-reader: unknown way ${how}`);
// An error is left to Node, as a crash of the product would be.
WAYS[how]().catch((error) => { setImmediate(() => { throw error; }); });
