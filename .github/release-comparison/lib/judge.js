'use strict';
// What a cell's evidence means. Pure: it reads what a chain recorded and starts nothing, so every rule here has a control (controls.js).
//
//   WORKS     the command ended 0, its follow-ups did too, and nothing was lost, duplicated or touched that was not its own
//   REFUSES   the command ended non-zero in its own words, sent no write, and left the folder as it was (its own run log aside)
//   FAILS     anything else: a crash, a hang, a failure after something was written, a success that lost or doubled something
//   INVALID   the harness cannot say (a cut that never fired, a request the fake does not model): never read as a pass
//
// A refusal is not a pass by itself. Beside each cell stands its CONTROL, the same state made and read by the reader's own version: where the
// control works and the cell refuses, the version change took something away, and the cell is a GAP. Known, reviewed cells are listed in
// reviewed/cells.json, each with its reason; everything else that is not `ok` is red.
const { isReason } = require('./lists.js');

const GUID = /\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?|(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/gi;
const withoutIds = (text) => String(text).replace(GUID, '<id>');

// What a run may add to a folder even when it refuses or only reads: its own journal and status, which are diagnostics and no instruction.
const DIAGNOSTICS = [/(?:^|\/)\.maker-workspace\/build-log\.jsonl$/, /(?:^|\/)\.maker-workspace\/build-status\.json$/];
// The lock of a run that died, which the next run takes over and gives back: it may go, never appear.
const DEAD_LOCK = /(?:^|\/)(?:\.maker-workspace\/(?:app-(?:build|pages)\.[0-9a-f]+|pages-[a-z0-9_]+)|\.data-fix\/data-fix\.[0-9a-f]+)\.lock$/;
const undeclaredOf = (changes, mayWrite = DIAGNOSTICS) => changes.filter((c) => !matches(mayWrite, c.rel) && !(c.change === 'removed' && DEAD_LOCK.test(c.rel)));
// Files a maker writes. No command but a download may change one.
const AUTHORED = [/(?:^|\/)app-spec\.json$/, /(?:^|\/)[^/]+\.tsx$/, /(?:^|\/)pcf-intent\.json$/, /^app\/StarRating\//];
// A stack of the product, or Node's own report of an error nothing handled: a crash, whatever the exit code.
const CRASH = /^\s+at .+\(?(?:[A-Za-z]:\\|\/|node:|<[A-Za-z][\w ]*>).+:\d+:\d+\)?$/m;
const UNCAUGHT = /^Node\.js (?:v\d+\.\d+\.\d+|<node version>)$/m;

function folderChanges(before, after) {
  const out = [];
  for (const [rel, was] of before) {
    const now = after.get(rel);
    if (!now) out.push({ rel, change: 'removed' });
    else if (now.kind !== was.kind || now.raw !== was.raw || now.target !== was.target) out.push({ rel, change: 'changed' });
  }
  for (const rel of after.keys()) if (!before.has(rel)) out.push({ rel, change: 'created' });
  // A folder made or removed says nothing by itself; what is in it does.
  return out.filter(({ rel }) => (after.get(rel) || before.get(rel)).kind !== 'dir').sort((a, b) => (a.rel < b.rel ? -1 : 1));
}
const matches = (patterns, rel) => patterns.some((p) => p.test(rel));

// The row sets whose rows a maker knows by name, so two rows of one name on one table are a duplicate. (A type-0 form is a dashboard.)
const NAMED_SETS = new Set(['appmodules', 'sitemaps', 'savedqueries', 'savedqueryvisualizations', 'systemforms', 'webresourceset', 'roles', 'workflows', 'appactions', 'solutions', 'publishers', 'aiskillconfigs', 'msdyn_aimodels']);
// The solution's creation record, `<prefix>_buildrecord_<8 digits of its id>`: it lists what builds of a version that keeps one created, so an app the version before
// built has none, or a shorter one, and no command reads it. A cell is not held to it.
const isCreationRecord = (key, entry) => /^row webresourceset /.test(key) && /^\w+_buildrecord_[0-9a-f]{8}$/.test(((entry.content && entry.content.saved) || {}).name || '');
/** How many artifacts of each name the environment holds, by a key without ids: `systemforms contoso_project "Project"` -> 1. */
function census(state) {
  const out = {};
  const add = (key) => { out[key] = (out[key] || 0) + 1; };
  for (const table of state.inventory.tables) add(`table ${table}`);
  for (const [table, columns] of Object.entries(state.inventory.columns)) for (const c of columns) add(`column ${table}.${c}`);
  for (const [table, keys] of Object.entries(state.inventory.keys)) for (const k of keys) add(`key ${table}.${k}`);
  for (const r of state.inventory.relationships) add(`relationship ${r}`);
  for (const s of state.inventory.optionSets) add(`option set ${s}`);
  const records = new Set();
  for (const [key, entry] of Object.entries(state.contents || {})) {
    if (isCreationRecord(key, entry)) { records.add(key.split(' ')[2].toLowerCase()); continue; }
    const row = /^row (\S+) /.exec(key);
    if (row && NAMED_SETS.has(row[1])) {
      const saved = entry.content.saved || {};
      const table = saved.returnedtypecode || saved.objecttypecode || saved.primaryentitytypecode || saved.primaryentity || saved.contextvalue || '';
      add(`${row[1]}${table ? ` ${table}` : ''}${saved.type === undefined ? '' : ` type ${saved.type}`} "${withoutIds(saved.uniquename || saved.name || saved.sitemapnameunique || '')}"`);
    } else if (row && !/^(?:solutioncomponents|appmodulecomponents|roleprivilegescollection|appsettings)$/.test(row[1])) add(`${row[1]} rows`);
    else if (/^page /.test(key) && !/^page (?:file|message|published) /.test(key)) add(`page "${entry.content.name}"`);
    else if (/^page message /.test(key)) add('page messages');
  }
  const kinds = {};
  for (const line of state.inventory.solutionComponents) { const [, type, id] = line.split(' '); if (records.has(String(id).toLowerCase())) continue; kinds[type] = (kinds[type] || 0) + 1; }
  for (const [type, n] of Object.entries(kinds)) out[`solution components of type ${type}`] = n;
  for (const [i, ticket] of ((state.rows && state.rows.tickets) || []).entries()) add(`ticket ${i} note "${ticket[1].contoso_note}"`);
  return out;
}
function censusDifferences(cell, control) {
  const out = [];
  for (const key of new Set([...Object.keys(cell), ...Object.keys(control)])) {
    const [a, b] = [cell[key] || 0, control[key] || 0];
    if (a !== b) out.push(`${a > b ? (b ? 'more' : 'extra') : 'missing'}: ${key} (${a} here, ${b} in the control)`);
  }
  return out.sort();
}

// The artifacts a maker knows by name that a census holds more than once: a second copy is wrong whatever the control holds, which may have
// made the same one. (A command's name holds ids, which the census leaves out, so two commands can look alike.)
const COPIED = /^(?:appmodules|sitemaps|savedqueries|savedqueryvisualizations|systemforms|webresourceset|roles|workflows|solutions|page ")/;
const copiesIn = (counts) => Object.entries(counts).filter(([key, n]) => n > 1 && COPIED.test(key)).map(([key, n]) => `${key} x${n}`);

// What the other maker's work (lifecycle-harness.js seedForeignWork, and the platform's own rows) looks like, without ids and tokens.
const VOLATILE_FIELD = /^(?:versionnumber|modifiedon|createdon|publishedon|componentstate|overwritetime|@odata\.etag|solutionid|_.*_value)$/;
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([k]) => !VOLATILE_FIELD.test(k)).map(([k, v]) => [withoutIds(k), stable(v)]));
  return typeof value === 'string' ? withoutIds(value) : value;
}
const isForeign = (entry) => /fabrikam|Widget/i.test(entry.label);
function foreignChanges(before, after) {
  const out = [];
  for (const [key, was] of Object.entries(before.contents || {})) {
    if (!isForeign(was)) continue;
    const now = (after.contents || {})[key];
    if (!now) out.push(`another maker's ${withoutIds(was.label)} is gone`);
    else if (JSON.stringify(stable(was.content)) !== JSON.stringify(stable(now.content))) out.push(`another maker's ${withoutIds(was.label)} was changed`);
  }
  return out;
}

// The command's own words about why it stopped: a JSON result that says `ok: false`, or a line that starts with the plugin's mark.
function refusalOf(step) {
  for (const line of [...step.stdout.split('\n'), step.stdout]) {
    const text = line.trim();
    if (!text.startsWith('{')) continue;
    try {
      const said = JSON.parse(text);
      if (said && said.ok === false) return { code: said.code || null, text: String(said.error || (said.errors || []).join('; ') || '').slice(0, 600) };
    } catch { /* not one JSON line */ }
  }
  const marked = /(?:^|\n)\s*(?:✗|✖|\[x\]|Error:|refused|cannot)[^\n]*/i.exec(step.stderr);
  const code = /\b([A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+|[a-z]+(?:-[a-z]+){2,})\b/.exec(marked ? marked[0] : '');
  if (marked) return { code: code ? code[1] : null, text: marked[0].trim().slice(0, 600) };
  // A command can end with a plain sentence and no mark: "Workspace schema version 2 is newer than this SDK supports (v1). Upgrade the SDK, or …".
  const plain = step.stderr.trim().split('\n').pop().trim();
  return plain.split(/\s+/).length >= 4 && !/^at /.test(plain) ? { code: null, text: plain.slice(0, 600) } : null;
}

// How a step stopped without a decision of its own, as [kind, words]: never a refusal. The words name the error, so that one crash is not taken for another.
// A recording writes the version of Node as <node version>, and a path as <PLUGIN>\scripts\x.js, <RUN>\app or <NODE>.
const crashed = (step) => {
  const stderr = step.stderr.replace(/\r/g, '');
  if (step.timedOut) return ['timed out', 'it did not end in time'];
  if (UNCAUGHT.test(stderr) || CRASH.test(stderr)) return ['crashed', `it crashed: ${(/^(?!\s*at )(.*\S.*)\n\s+at /m.exec(stderr) || ['', 'a stack on stderr'])[1].trim().slice(0, 300)}`];
  // A script ends with a code of its own, up to 128; a signal gives none or more, and Windows a status such as 3221225477.
  return step.exit >= 0 && step.exit <= 128 && step.exit !== null ? null : ['crashed', `it ended with ${step.signal || step.exit}`];
};

/**
 * What the service does not hold of the edits, saved and published. The text of the app, the declared views and the page are those of the last edit that made one.
 *   row appmodules <id>    { saved: { name, description }, published: { … } }
 *   page file <id>         { projectId, filename: "src/pages/page.tsx", content: { base64 } }     page published <project>  { files: [the same] }
 */
function lostEdits(state, edits) {
  const entries = Object.entries(state.contents || {});
  const rows = (set, name) => entries.filter(([key, x]) => key.startsWith(`row ${set} `) && (x.content.saved || {}).name === name).map(([, x]) => x.content);
  const both = (what, held, truth) => ['saved', 'published'].filter((side) => !held.some((x) => x[side] && truth(x[side]))).map((side) => `${what}, ${side}`);
  const out = edits.filter((e) => e.column).flatMap((e) => [
    ...((state.inventory.columns[e.table] || []).includes(e.column) ? [] : [`the column ${e.table}.${e.column}`]),
    ...((state.unpublished || []).some((line) => line.includes(e.table)) ? [`the table ${e.table}, published`] : []),
  ]);
  const text = edits.filter((e) => e.description).pop();
  if (text) out.push(...both('the text of the app', rows('appmodules', text.app), (x) => x.description === text.description), ...text.views.flatMap((name) => both(`${text.column} in the view ${name}`, rows('savedqueries', name), (x) => String(x.layoutxml).includes(text.column))));
  const { page } = edits.filter((e) => e.page).pop() || {};
  const files = (at) => entries.filter(([key]) => key.startsWith(at)).flatMap(([, x]) => x.content.files || [x.content]).filter((f) => /page\.tsx$/.test(f.filename) && f.content);
  const holds = (at) => files(at).some((f) => Buffer.from(f.content.base64, 'base64').toString('utf8').includes(page));
  if (page) out.push(...[['page file ', 'saved'], ['page published ', 'published']].filter(([at]) => !holds(at)).map(([, side]) => `the source of the page, ${side}`));
  return out;
}

/**
 * One cell on its own. `reader` is the READERS entry, `steps` the reader's recorded steps, `edits` the edits that must now be in the
 * environment. Answers { result, reasons, refusal, changes, stopped: 'crashed', 'timed out' or null }.
 */
function judgeCell({ reader, steps, problems = [], edits = [] }) {
  if (problems.length) return { result: 'INVALID', reasons: problems, refusal: null, changes: [], stopped: null };
  const main = steps[reader.judged || 0];
  const reasons = [];
  const last = steps[steps.length - 1];
  const mayWrite = [...DIAGNOSTICS, ...(reader.mayWrite || [])];
  const changes = folderChanges(main.folderBefore, main.folderAfter);
  const all = folderChanges(steps[0].folderBefore, last.folderAfter);
  const undeclared = undeclaredOf(changes, mayWrite);
  const refusal = main.exit === 0 ? null : refusalOf(main);
  const crash = steps.map((s) => [s, crashed(s)]).find(([, why]) => why);
  const stopped = crash ? crash[1][0] : null;
  if (crash) reasons.push(`${crash[0].id}: ${crash[1][1]}`);
  // A download writes the spec and the pages of its own folder; nothing else writes what a maker wrote. (An edit this check makes for the
  // maker is made before a step's folder is read, so it is never taken for the command's.)
  const authored = all.filter((c) => matches(AUTHORED, c.rel) && !c.rel.includes('.maker-workspace/') && !(reader.downloads && c.rel.startsWith(`${reader.downloads}/`)));
  for (const c of authored) reasons.push(`a file the maker wrote was ${c.change}: ${c.rel}`);
  if (main.exit !== 0) {
    const partly = (s, left) => [
      ...(s.writes.length ? [`${s.id} failed after ${s.writes.length} write(s), the first ${s.writes[0].method} ${withoutIds(s.writes[0].where).slice(0, 160)}`] : []),
      ...(left.length ? [`${s.id} failed and changed the folder: ${left.slice(0, 6).map((c) => `${c.change} ${c.rel}`).join(', ')}`] : []),
    ];
    if (!refusal) reasons.push(`${main.id} ended ${main.exit} without saying why`);
    reasons.push(...partly(main, undeclared));
    // The reader goes on after a refusal, as a maker does who runs the command again: one that then stops part-way makes it no clean refusal.
    if (!reasons.length) for (const s of steps) if (s !== main && s.exit !== 0) reasons.push(...partly(s, undeclaredOf(folderChanges(s.folderBefore, s.folderAfter), mayWrite)));
    return { result: reasons.length ? 'FAILS' : 'REFUSES', reasons, refusal, changes, stopped };
  }
  if (reader.mustRefuse) reasons.push(`${main.id} was accepted, and must be refused`);
  if (reader.reads) {
    if (main.writes.length) reasons.push(`${main.id} only reads, and sent ${main.writes.length} write(s): ${main.writes.slice(0, 3).map((w) => `${w.method} ${withoutIds(w.where).slice(0, 100)}`).join(', ')}`);
    if (undeclared.length) reasons.push(`${main.id} only reads, and changed the folder: ${undeclared.slice(0, 6).map((c) => `${c.change} ${c.rel}`).join(', ')}`);
  }
  for (const s of steps) for (const fault of s.faults || []) reasons.push(`${s.id} ended well, and ${withoutIds(fault)}`);
  for (const s of steps) if (s !== main && s.exit !== 0) reasons.push(`${s.id} after it ended ${s.exit}: ${(refusalOf(s) || { text: s.stderr.slice(-300) }).text.slice(0, 300)}`);
  if (!reader.tearsDown && !reader.reads) for (const lost of lostEdits(last.after, edits)) reasons.push(`the maker's edit was lost: ${lost}`);
  if (!reader.reads) for (const copy of copiesIn(census(last.after))) reasons.push(`it left more than one ${copy}`);
  return { result: reasons.length ? 'FAILS' : 'WORKS', reasons, refusal, changes: all, stopped };
}

/** What the environment is left as, for the comparison of a cell with its control. */
function outcome(steps) {
  const [first, last] = [steps[0], steps[steps.length - 1]];
  return { census: census(last.after), foreign: foreignChanges(first.before, last.after), did: steps.flatMap((s) => [...s.writes.map((w) => `${s.id} ${w.method} ${withoutIds(w.where)}`), ...folderChanges(s.folderBefore, s.folderAfter).map((c) => `${s.id} ${c.change} ${withoutIds(c.rel)}`)]).sort() };
}

/**
 * A judged cell beside its judged control (null when the reader cannot make that state itself). Answers the cell with `verdict`:
 * 'ok', 'GAP' (the control works, this refuses), 'FAIL' or 'INVALID', and the differences that decide it.
 */
function besideControl(cell, control, reader) {
  const out = { ...cell, against: control ? control.result : 'none', differences: [] };
  if (cell.result === 'INVALID') return { ...out, verdict: 'INVALID' };
  if (control && control.result === 'INVALID') return { ...out, verdict: 'INVALID', reasons: [...cell.reasons, 'its control is INVALID, so there is nothing to hold it to'] };
  if (cell.result === 'REFUSES') return { ...out, verdict: reader.mustRefuse || !control || control.result === 'REFUSES' ? 'ok' : 'GAP' };
  if (cell.result === 'WORKS' && control && control.result === 'WORKS') {
    // A command that only reads leaves the environment as the writer left it, and two writers cut in the same place need not leave the same.
    out.differences = reader.reads ? [] : [
      ...censusDifferences(cell.outcome.census, control.outcome.census),
      ...cell.outcome.foreign.filter((line) => !control.outcome.foreign.includes(line)),
    ];
    if (out.differences.length) return { ...out, result: 'FAILS', verdict: 'FAIL', reasons: [...cell.reasons, `it ended well and left ${out.differences.length} thing(s) otherwise than its control`] };
  }
  if (cell.result === 'WORKS' && !control && cell.outcome.foreign.length) return { ...out, result: 'FAILS', verdict: 'FAIL', reasons: [...cell.reasons, ...cell.outcome.foreign] };
  return { ...out, verdict: cell.result === 'WORKS' ? 'ok' : 'FAIL' };
}

/** A cell of the version under test that is `ok` only because its control refuses or fails as well, where production works on the same state: a loss. */
function besideProduction(cell, twin) {
  if (cell.verdict !== 'ok' || cell.result !== 'REFUSES' || twin.result !== 'WORKS') return {};
  return { verdict: 'GAP', reasons: [...cell.reasons, 'production works on the same state with the same command'] };
}

/** All a cell that is not `ok` says, without ids: what a reviewed entry is bound to. */
const saysOf = (c) => withoutIds([c.result, ...(c.refusal ? [`${c.refusal.code}: ${c.refusal.text}`] : []), ...c.reasons, ...c.differences].join(' | '));

/**
 * Whether two failures are one: the same words, the same requests that write and the same files changed. `aside` names what is left out of a state in which some
 * of them are chance; how many there were, and the files the words name, are then not held to each other either.
 */
function alike(a, b, aside = null) {
  const words = (c) => (aside ? saysOf(c).replace(/after \d+ write\(s\)|changed the folder: [^|]*/g, '…').replace(aside.says, '…') : saysOf(c));
  const did = (c) => JSON.stringify(c.outcome.did.filter((line) => !aside || !aside.did.test(line)));
  return Boolean(a.outcome && b.outcome) && words(a) === words(b) && did(a) === did(b);
}

/** A judged cell as a verdict keeps it: [result, verdict, what explains it, how it stopped]. */
const told = (c) => [c.result, c.verdict, c.reviewed ? 'reviewed' : c.sameInProduction ? 'same in production' : '', c.stopped || null];
// A cell the version under test has a part in: as the reader, as the writer, or as a leg of a relay or a round trip.
const involved = (cell) => /^(?:(?:relay|trip) )?\S*T/.test(cell);
/** The results of a cell that was measured (judgeCell). `INVALID` is the one of a cell that was not, and anything else is none this tool gives. */
const MEASURED = Object.freeze(['WORKS', 'REFUSES', 'FAILS']);
const measured = (result) => MEASURED.includes(result);
/** Why a cell is red, or null. The one rule for the full verdict (merge.js) and for a run of some cells by itself (cross-version.js). */
function redOf(cell, [result, verdict, why, stopped]) {
  // Without a result nothing was measured, whatever else is said of it.
  if (!result) return 'not there';
  if (!measured(result) && result !== 'INVALID') return `its result is none this tool gives: ${JSON.stringify(result)}`;
  if (result === 'INVALID' || stopped) return stopped ? `${stopped.toUpperCase()}, no refusal` : result;
  return involved(cell) && verdict !== 'ok' && !why ? `${result === 'REFUSES' ? 'refuses cleanly' : result}, and not in the released version` : null;
}

/**
 * Takes the reviewed cells out of the red ones. An entry names one cell and the one clean refusal that is right there, word for word: { cell, says, why }.
 * Nothing else can be right: not a crash or a hang, and not a failure after something was written. An entry that matches nothing it should, or names no
 * reason, is itself red: a list may not outlive what it explains.
 */
function applyReviewed(cells, entries, ran, { whole = false } = {}) {
  const problems = [];
  const used = new Set();
  const seen = new Set();
  for (const e of entries) {
    if (!e.cell || !e.says || !isReason(e.why)) problems.push(`reviewed cell ${JSON.stringify(e).slice(0, 160)}: needs cell, says and why`);
    if (/[*?]/.test(e.cell || '')) problems.push(`reviewed cell ${e.cell}: a pattern would approve cells nobody looked at`);
    if (seen.has(e.cell)) problems.push(`reviewed cell ${e.cell} is listed twice`);
    seen.add(e.cell);
  }
  const judged = cells.map((c) => {
    if (c.verdict !== 'GAP' || c.result !== 'REFUSES' || c.stopped) return c;
    const entry = entries.find((e) => e.cell === c.cell && e.says === saysOf(c));
    if (!entry) return c;
    used.add(entry);
    return { ...c, reviewed: entry.why };
  });
  for (const e of entries) if (whole && !ran.has(e.cell)) problems.push(`reviewed cell ${e.cell} names a cell there is not`);
  for (const e of entries) if (!used.has(e) && ran.has(e.cell)) problems.push(`reviewed cell ${e.cell} explains nothing: the cell is ${judged.filter((c) => c.cell === e.cell).map((c) => (c.verdict === 'ok' ? 'ok' : `${c.verdict}, ${saysOf(c)}`.slice(0, 600)))}`);
  return { cells: judged, problems, red: judged.filter((c) => c.verdict !== 'ok' && !c.reviewed) };
}

module.exports = { measured, judgeCell, outcome, besideControl, besideProduction, saysOf, alike, crashed, told, redOf, applyReviewed, folderChanges, census, refusalOf, withoutIds };
