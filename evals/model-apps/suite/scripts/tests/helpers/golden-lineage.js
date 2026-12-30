'use strict';
// Golden lineage: the goldens the move onto the newer SDK bundle changed, derived from the goldens as they were before it plus a short
// list of named differences, so a regenerated golden is never its own oracle. golden-lineage.test.js pins each earlier golden by the
// sha256 of its canonical text (below), walks today's golden BACK through the named differences and requires that hash, then walks the
// result FORWARD again and requires today's golden byte for byte. Any difference not named here fails one of the two. The earlier
// goldens are not copied into the repository (the download ones alone are about 3 MB); each pinned hash can be checked against the
// repository's history by hashing the canonical text of the file at the commit named in golden-lineage.test.js.
//
// The named differences, each in plain words:
// - IDS: the fake environment and the build take GUIDs from one seeded stream (helpers/download-oracle.js seededUUID). The newer SDK
//   derives a dashboard tile's cell id instead of minting one, so a build reaches every later row three GUIDs earlier: a seeded id at
//   or above SEEDED_FROM moves down by SEEDED_SHIFT, and each page file's id, which the SDK derives from its page's id, moves with it.
// - DERIVED HASHES: a hash in a record that is the sha256 of a file the record holds (a page's `__contentSha` is the hash of its
//   page.tsx, which names the page id), and a page ownership receipt's name (the hash of its identity, page id included), are
//   re-derived from the remapped bytes. Nothing else about them changes.
// - FORM GUARD READS (download): the newer SDK confirms a form still exists before and after reading its unpublished copy by id
//   (`systemforms(<id>)?$select=formid` on each side), so a form deleted during the read is seen rather than read as empty.
// - BPF PRIVILEGE READ (download): after reading a business process flow by id the newer SDK reads its backing table's definition
//   (`IsBPFEntity` and `Privileges`), which it uses to tell that table from an ordinary one.
// - BPF ROLE PRIVILEGES READ (download, the managed persona cases): their flow's backing table reads back as a process-flow table
//   (`IsBPFEntity: true`, as the platform marks every such table and the download fake now does), so right after that read the SDK
//   reads which roles hold the table's four privileges (`roleprivilegescollection` by privilege id), as it does on a real environment.
// - FORM MODEL HASHES (download, the managed form cases): the saved form XML is byte-identical on both bundles, but the build's proof
//   hashes the SDK's PARSED form model (engine/features/forms/form-layout-reconcile.js savedShaOf) and the layer read from it, and the newer SDK's model
//   of the same XML carries other members, so those two hashes have new values. The exact pairs are pinned.
// - SOCKETS: each added read is one more dispatch on the download's one GET socket.
// - OLDER READ: the older read is gone and cannot be re-recorded, so its golden holds only file HASHES. Its page id moves (the same
//   seeded-stream shift, through a stream this file does not model), and the two files that carry the id get new hashes; the pairs are
//   pinned here and download-theme-route.test.js checks each against the bytes it downloads (put the old id back, hash, get the old
//   hash). Its `source.remapped` note says so.

const crypto = require('node:crypto');

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const canonical = (record) => `${JSON.stringify(record, null, 2)}\n`;

// ---- ids ------------------------------------------------------------------------------------------------------------------------------

// A seeded GUID: 00000000-0000-4000-8000-<12 hex of a counter> (download-oracle.js seededUUID).
const SEEDED = /00000000-0000-4000-8000-0000000([0-9a-f]{5})/g;
const SEEDED_FROM = 0xb26;
const SEEDED_SHIFT = 3;
const seeded = (n) => `00000000-0000-4000-8000-0000000${n.toString(16).padStart(5, '0')}`;
// Forward (+1) an earlier id at or above SEEDED_FROM moves down; back (-1) today's id at or above SEEDED_FROM - SEEDED_SHIFT moves up.
const moves = (n, dir) => (dir > 0 ? n >= SEEDED_FROM : n >= SEEDED_FROM - SEEDED_SHIFT);

// A page file's id as the SDK derives it from its page's: in the recordings it is a fixed GUID per file name whose last three hex
// digits are the page id's counter XOR a fixed mask. E.g. the page …0b43's page.tsx is 6f1c2a4e-9b3d-47a1-b85c-0e2f7d914120
// (0xb43 ^ 0xa63 = 0x120), and the page …0b40's is …914123.
const PAGE_FILES = [
  ['6f1c2a4e-9b3d-47a1-b85c-0e2f7d914', 0xa63],
  ['3b97f0c6-4e2a-4d8f-95b1-c7a0e6d3f', 0x814],
  ['a8e53d17-c2f6-4b09-a1d7-e4b8c3f20', 0x69d],
  ['d24e8b51-f7a3-4c6e-8b09-d5f1a2c7e', 0x3b6],
].map(([prefix, mask]) => ({ re: new RegExp(`${prefix.replace(/-/g, '\\-')}([0-9a-f]{3})`, 'g'), prefix, mask }));

function remapIds(text, dir) {
  let out = text.replace(SEEDED, (m, hex) => { const n = parseInt(hex, 16); return moves(n, dir) ? seeded(n - dir * SEEDED_SHIFT) : m; });
  for (const { re, prefix, mask } of PAGE_FILES) {
    out = out.replace(re, (m, hex) => {
      const n = parseInt(hex, 16) ^ mask;
      return moves(n, dir) ? `${prefix}${((n - dir * SEEDED_SHIFT) ^ mask).toString(16).padStart(3, '0')}` : m;
    });
  }
  return out;
}

// ---- derived hashes -------------------------------------------------------------------------------------------------------------------

// A page ownership receipt is named page-ownership.<kind>.<sha256 of its identity>.json (host/page-ownership-records.js recordName); an
// editor backup or a temporary file beside it keeps that name with a suffix. The identity is mirrored here, and the forward walk must
// reproduce the names the real recordName gave today's goldens, so a drift between the two fails.
// The prefix is matched in any case: a receipt under another case (PAGE-OWNERSHIP.…) is one of the teardown oracle's cases.
const RECEIPT = /page-ownership\.([a-z]+)\.([0-9a-f]{64})((?:\.backup)?\.json(?:\.tmp)?)$/i;
function receiptHash(text) {
  let r;
  try { r = JSON.parse(text); } catch { return null; }
  if (!r || typeof r !== 'object') return null;
  return sha256(JSON.stringify([r.environmentFingerprint, r.appUniqueName, r.key, r.pageId, ...(r.kind === 'pending' ? [r.name, r.sourceSha256] : [])]));
}

const replaceAll = (text, pairs) => { let out = text; for (const [from, to] of pairs) if (from !== to) out = out.split(from).join(to); return out; };
const textOf = (record, file) => (record.files && record.files[file] && typeof record.files[file].text === 'string' ? record.files[file].text : null);

// The order a record lists its files in: the oracle's walk (download-oracle.js filesOf) lists each folder's names sorted, a folder
// (`name/`) before what it holds. A renamed receipt can move in that order, so the remapped record is listed again the same way.
function walkOrder(a, b) {
  const x = a.replace(/\/$/, '').split('/');
  const y = b.replace(/\/$/, '').split('/');
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    if (x[i] === y[i]) continue;
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}
function inWalkOrder(files) {
  const keys = Object.keys(files);
  const sorted = [...keys].sort(walkOrder);
  if (keys.join('\n') !== sorted.join('\n')) throw new Error('a record\'s files are not in the oracle\'s walk order');
  return Object.fromEntries(sorted.map((k) => [k, files[k]]));
}

// Remap the ids of a record's canonical text, then re-derive every file hash and receipt name the record held from the remapped bytes.
function remapRecord(record, dir) {
  if (record.files) inWalkOrder(record.files);
  const before = canonical(record);
  const fileHashes = [];
  const receipts = [];
  for (const file of Object.keys(record.files || {})) {
    const text = textOf(record, file);
    if (text === null) continue;
    fileHashes.push([sha256(text), remapIds(file, dir)]);
    const m = RECEIPT.exec(file);
    if (m && receiptHash(text) === m[2]) receipts.push([m[2], remapIds(file, dir)]);
  }
  let text = remapIds(before, dir);
  let moved = JSON.parse(text);
  const held = fileHashes.filter(([hash]) => before.includes(`"${hash}`) || before.includes(`\\"${hash}`));
  text = replaceAll(text, held.map(([hash, file]) => [hash, sha256(textOf(moved, file))]));
  moved = JSON.parse(text);
  // A receipt is renamed after the file hashes it may carry (a pending receipt's identity holds its page source's hash) are re-derived.
  text = replaceAll(text, receipts.map(([hash, file]) => [hash, receiptHash(textOf(moved, file))]));
  const out = JSON.parse(text);
  if (!out.files) return out;
  const files = Object.fromEntries(Object.entries(out.files).sort(([a], [b]) => walkOrder(a, b)));
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, k === 'files' ? files : v]));
}

// ---- download: the reads the newer SDK adds ------------------------------------------------------------------------------------------

const BY_ID_FORM = /^GET (https:\/\/[^/]+\/api\/data\/v9\.0\/)systemforms\(([0-9a-f-]{36})\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)/;
const BY_ID_FLOW = /^GET (https:\/\/[^/]+\/api\/data\/v9\.0\/)workflows\([0-9a-f-]{36}\)\?\$select=workflowid%2C/;
const formCheck = (base, id) => `GET ${base}systemforms(${id})?$select=formid [h1]`;
// The flow's backing table is the managed cases' one declared flow's (download-oracle.js MANAGED: new_itemflow).
const BPF_TABLE = 'new_itemflow';
const privilegeRead = (base) => `GET ${base}EntityDefinitions(LogicalName='${BPF_TABLE}')?$select=LogicalName,IsBPFEntity,Privileges [h2]`;
const GET_SOCKET = /^(\d+) × adapter GET /;
// The managed persona cases' backing table (IsBPFEntity: true) and its four privilege ids, in the order the SDK names them.
const ROLE_PRIVILEGE_CASES = new Set(['managed-persona', 'managed-persona-refused']);
const BPF_PRIVILEGE_IDS = ['8e9', '8ea', '8eb', '8ec'].map((n) => `00000000-0000-4000-8000-000000000${n}`);
const rolePrivilegeRead = (base) => `GET ${base}roleprivilegescollection?$select=roleid%2Cprivilegeid%2Cprivilegedepthmask&$filter=${BPF_PRIVILEGE_IDS.map((id) => `privilegeid%20eq%20${id}`).join('%20or%20')} [h1]`;

function addReads(requests, name) {
  const out = [];
  for (const r of requests) {
    const form = BY_ID_FORM.exec(r);
    if (form) out.push(formCheck(form[1], form[2]));
    out.push(r);
    if (form) out.push(formCheck(form[1], form[2]));
    const flow = BY_ID_FLOW.exec(r);
    if (flow) out.push(privilegeRead(flow[1]));
    if (flow && ROLE_PRIVILEGE_CASES.has(name)) out.push(rolePrivilegeRead(flow[1]));
  }
  return out;
}

function removeReads(requests, at) {
  const out = [];
  for (let i = 0; i < requests.length; i += 1) {
    const r = requests[i];
    const form = BY_ID_FORM.exec(r);
    if (form) {
      const check = formCheck(form[1], form[2]);
      if (out[out.length - 1] !== check || requests[i + 1] !== check) throw new Error(`${at}: request ${i} reads a form by id without the newer SDK's check on each side`);
      out[out.length - 1] = r;
      i += 1;
      continue;
    }
    out.push(r);
    const flow = BY_ID_FLOW.exec(r);
    if (flow) {
      if (requests[i + 1] !== privilegeRead(flow[1])) throw new Error(`${at}: request ${i} reads a flow by id without the backing table's privilege read after it`);
      i += 1;
      if (ROLE_PRIVILEGE_CASES.has(at)) {
        if (requests[i + 1] !== rolePrivilegeRead(flow[1])) throw new Error(`${at}: request ${i} reads a process-flow table without the role-privilege read after it`);
        i += 1;
      }
    }
  }
  return out;
}

function withSockets(sockets, by, at) {
  const gets = sockets.filter((s) => GET_SOCKET.test(s));
  if (by !== 0 && gets.length !== 1) throw new Error(`${at}: expected one GET socket line, found ${gets.length}`);
  return sockets.map((s) => s.replace(GET_SOCKET, (m, n) => `${Number(n) + by} × adapter GET `));
}

// The managed form cases' proof hashes over the SDK's parsed form model: earlier → today (savedSha256, then the publication's
// desiredSha256). managed-fragments builds the same form with a handler, so its pair differs.
const FORM_MODEL_HASHES = {
  'managed-form': [['33f6322c6e47b34b3d271dd8be2c0dee39958cf73d0003f6d049fc73259bdf6c', '703c9f9bcb1ad079142950c65fb1cd69cfbca1379a3c8ca2b89fc2cb8d2b7b50'], ['ac9e81e2c24233d66217ce9b63e37debe987159ce3b12f9daeea610cca4aacbf', 'bd8fc041676dca5e5dba3fb11df224be493334f521d69c8a67b15bf9c65895ca']],
  'managed-stale-form': null,
  'managed-fragments': [['6b4f6a3d9c80b3f08ed04239e853fbaf0f00564c8ce2d387a8b519323241f9c8', 'b7c099638c65e225cfb639a593e9af378372aa0e242277acac0b961d37295c64'], ['59c1e8caf1b3a99ba3504fd1afb4d77f6ad7afc9cf517e384c2f43d93455e651', 'ba0f58692b794b0636715058ce2c0ed8a9457153841dec6903be5864da4cb3bc']],
};
FORM_MODEL_HASHES['managed-stale-form'] = FORM_MODEL_HASHES['managed-form'];
const formModelPairs = (name, dir) => (FORM_MODEL_HASHES[name] || []).map(([was, is]) => (dir > 0 ? [was, is] : [is, was]));

// The id shift comes from the kitchen-sink spec's dashboard (download-oracle.js kitchenSinkSpec), which every download case builds
// except the managed ones (managedSpec): their recorded ids are the same on both bundles, though some sit above SEEDED_FROM, so the walk
// leaves them alone. A managed case whose ids did move would then fail its pin.
const idsMove = (name) => !name.startsWith('managed-');

function downloadForward(name, earlier) {
  const moved = idsMove(name) ? remapRecord(earlier, +1) : earlier;
  const requests = addReads(moved.requests, name);
  const out = { ...moved, requests, sockets: withSockets(moved.sockets, requests.length - moved.requests.length, name) };
  return JSON.parse(replaceAll(canonical(out), formModelPairs(name, +1)));
}

function downloadBack(name, today) {
  const unhashed = JSON.parse(replaceAll(canonical(today), formModelPairs(name, -1)));
  const requests = removeReads(unhashed.requests, name);
  const fewer = { ...unhashed, requests, sockets: withSockets(unhashed.sockets, requests.length - unhashed.requests.length, name) };
  return idsMove(name) ? remapRecord(fewer, -1) : fewer;
}

// ---- teardown plan: ids and the names derived from them only ------------------------------------------------------------------------

const teardownForward = (name, earlier) => remapRecord(earlier, +1);
const teardownBack = (name, today) => remapRecord(today, -1);

// ---- the older read ------------------------------------------------------------------------------------------------------------------

const OLDER_PAGE = ['8d47c5a6-b91c-45c5-9112-031a985051f2', 'c3e9de34-2865-461c-885a-0ebde28b3891'];
// app-spec.json and .maker-workspace/last-applied.json, earlier → today, for the three spec shapes the histories give.
const OLDER_HASHES = [
  ['e2b3a51e6226f24affd057e4779806facd4bb17ca8add76bf9065e3aa13aeddb', 'e1360cc32b01db39de6e95dece0595c14c50fee9bc17183f7924297959b4523a'],
  ['d43e1c3aa40aa71510d0a11bb99371ed118ec711ce9c0ae82a694670a8200b97', '28e3166a1b51ec36a5912b0f67aed0a18051ac0197336e3748f4175bc518764e'],
  ['1d15d97c508201453189bac08892eccbe2d2d1346e24a514a2f3d40477901d03', '88c9401c13912b2f5feadfe02decfc2f75fe93a898a60e1a47552c457d9df428'],
  ['cb9952ea5643118ea25f523ba3097df558b836501cd41363e382df9b2bb03bec', 'e95665472648d711ebc04a794f041edc1eeb1348cf52f26859db29d05f8ddff4'],
  ['7e4c6ec93bada90e85e2dbce90036198c3b74715767e88a685e5a637ec13bdad', '9d83ed65744c01ef79828ecc39dce37b4d331351db91fbbb52b69e500a22b52e'],
  ['2e0a6f221120a688e67a8ab50be2d90b099598f51e77995188b0afd6aa7b15cb', '866616430f6cf15e347cb79a946c45450ae8f237ea2699f6d673db2184d80850'],
];
const OLDER_NOTE = 'remapped';

function olderForward(earlier, note) {
  const text = replaceAll(canonical(earlier), [OLDER_PAGE, ...OLDER_HASHES]);
  const out = JSON.parse(text);
  if (Object.prototype.hasOwnProperty.call(out.source, OLDER_NOTE)) throw new Error('the earlier older-read golden already has a remap note');
  return { ...out, source: { ...out.source, [OLDER_NOTE]: note } };
}

function olderBack(today) {
  const { [OLDER_NOTE]: note, ...source } = today.source;
  if (typeof note !== 'string' || !note) throw new Error('today\'s older-read golden says what was remapped');
  const back = JSON.parse(replaceAll(canonical({ ...today, source }), [[OLDER_PAGE[1], OLDER_PAGE[0]], ...OLDER_HASHES.map(([was, is]) => [is, was])]));
  return { back, note };
}

// A file the download wrote today, hashed as the older read would have written it: today's page id put back to the earlier one.
const olderIdHash = (bytes) => sha256(Buffer.from(bytes.toString('utf8').split(OLDER_PAGE[1]).join(OLDER_PAGE[0]), 'utf8'));
const earlierHashOf = (hash) => { const pair = OLDER_HASHES.find(([, is]) => is === hash); return pair ? pair[0] : hash; };

module.exports = {
  sha256, canonical, remapIds, remapRecord, receiptHash,
  downloadForward, downloadBack, teardownForward, teardownBack, olderForward, olderBack, olderIdHash, earlierHashOf,
  OLDER_PAGE, SEEDED_FROM, SEEDED_SHIFT,
};
