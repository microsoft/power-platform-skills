'use strict';
// The claim a writer makes before it takes a stale lock over, and the line of claims it goes along when the claim before it was left by a writer that is gone.
//
// WHY A CLAIM. A lock whose holder is gone is replaced by the next writer (host/apply-snapshot-store.js acquireLease). Replacing it is a look and then a write, and two writers that both look first would
// each read their own token back: both would hold the lock. So a writer first makes a CLAIM, `<lock>.reclaim`, by an exclusive create - of several writers one wins - and replaces the lock only while it
// holds the claim and the lock still holds exactly what was judged stale. Only the writer that made a claim removes it.
//
// WHY A LINE OF THEM. A writer stopped between making its claim and removing it - a kill, a crash, a process that ran out of memory - leaves the claim behind. It cannot simply be removed by the next
// writer: removing it is a read and then a delete, and nothing in the file system makes "delete it only while it is still that one" a single step - so two writers could both judge it abandoned, the
// second delete it, make its own claim and pause before it writes the lock, and the first's delete would then take the SECOND writer's live claim; the first would claim again, and both would hold the
// lock. So an abandoned claim used to stay, naming itself as the file to delete, and every later writer was refused until a person deleted it.
//
// A lock that asks for it (`passDead`) is taken over anyway, with nothing removed until it is safe. The writer goes PAST a claim whose maker is gone and makes the next claim in line by the same exclusive
// create:
//   <lock>.reclaim      a writer that is gone        (gone past)
//   <lock>.reclaim.1    a writer that is gone too    (gone past)
//   <lock>.reclaim.2    this writer's own
// Of the writers that find the same dead claims exactly one makes the next one; the others find a live writer's claim there and are refused, as before. The winner replaces the lock under its claim, and
// only THEN removes its own claim and, after it, the dead claims it went past, from the last in line down. No live writer's claim is ever taken away, because no name in the line is freed before the lock has changed: a writer that is given a
// name a moment after it was freed finds, under its claim, a lock that no longer holds what it judged stale, and stops there. A writer that dies in turn leaves one more dead claim, which the next
// writer goes past the same way; the line is short (MAX_DEAD_CLAIMS), and past its end the refusal names the file to delete, as it always did.
//
// MIXED VERSIONS. A lock that names its owner in full (machine, kind of system, pid space: host/process-owner.js) is still read by an earlier version of the plugin as a pid and a time, which is all that
// version looks at. Where every process that uses the folder shares ONE process-id space that is right. Where they do not - two machines that share the folder, or two containers on one machine that
// share a volume, each with its own process ids - it is not: the earlier version sees a pid that no process of ITS OWN space has, or one that another process there has, and takes over a lock whose holder
// is running. So such a folder is upgraded on every host AND in every process-id namespace that shares it, together; this version, for its part, never takes over a lock it cannot judge.
// (What publishWhole says below still holds: on a file system that cannot give a file a second name a lock is not made whole, and one left without a token is released by its age, as before.)
//
// WHAT STILL NEEDS A PERSON. More dead writers in a row than the line is long (four); a claim that names nobody (one an earlier version's writer was stopped in the middle of creating: a claim made
// whole, publishWhole below, always names its maker); and a claim whose maker cannot be judged from here (another machine's). Each is refused with the name of the file.
//
// WHO IS "GONE". A claim holds the token of the writer that made it - what that writer would have put in the lock. Its maker is gone by the rule the lock itself is judged by: the caller's own rule
// (`isStale`: a build's locks are taken only from a process proven gone, host/process-owner.js), else a token that names a pid that does not run. A claim that names nobody - one whose maker was stopped
// before it wrote its token, or a file that is not a claim at all - is never gone past, whatever its age: nothing shows whose it is.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// What giving a file a second name answers where it cannot be done at all: a file system with no hard links (FAT, exFAT, some network shares).
// https://man7.org/linux/man-pages/man2/link.2.html - https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-createhardlinka
const NO_SECOND_NAME = new Set(['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EMLINK']);

/**
 * Makes the lock or claim `file` WHOLE: holding `text` from the moment it has its name. An exclusive create makes the file first and writes it after, so a writer stopped between the two - or
 * only paused there - leaves a lock that names nobody: one that could be judged by its age alone, and was taken from under a creator that was still running. Here the text is written under a staged
 * name of this call's own (`<file>.<12 random hex digits>.tmp`) and the file is given its name by a LINK, which is refused when the name is taken (EEXIST, as the exclusive create is) and otherwise
 * makes the name appear with the text in it. The staged name is removed either way; a writer stopped between the link and that removal leaves the staged file, which nothing reads.
 * @returns {boolean} false where the file system cannot give a file a second name (NO_SECOND_NAME): nothing was made, and the caller creates the file as it always did
 */
function publishWhole(file, text) {
  const staged = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(staged, text, { flag: 'wx' });
    try {
      fs.linkSync(staged, file);
    } catch (e) {
      if (e && NO_SECOND_NAME.has(e.code)) return false;
      throw e;
    }
    return true;
  } finally {
    try { fs.rmSync(staged, { force: true }); } catch { /* best-effort: it holds a token and has a name nothing reads */ }
  }
}

// How many dead writers' claims one take goes past. Each is a writer that was stopped inside the few file operations a take-over is, so two in a row are already rare; a longer line says something else
// is wrong, and a person should look.
const MAX_DEAD_CLAIMS = 3;

// A claim's token names its maker when it holds a pid and a time, as every token the lease writes does:  {"pid":4242,"at":1760483934512,"rnd":"k3j9x"}  (an owner stamp of process-owner.js holds more).
const namesItsMaker = (owner) => !!owner && typeof owner.pid === 'number' && typeof owner.at === 'number';

/**
 * Makes this writer's claim on the stale lock whose claim file is `claim` (`<lock>.reclaim`).
 * @param {string} claim - the first name in the line
 * @param {string} token - what the claim holds: the token this writer will put in the lock
 * @param {object} rules
 * @param {(file: string, text: string) => void} rules.createExclusive - makes a file that must not exist (EEXIST when it does), and removes it again when its text could not be written
 * @param {(pid: number) => boolean} rules.isAlive - whether a pid runs
 * @param {number} rules.staleMs - the age past which a claim that names nobody is called abandoned in the refusal's words (it is still not gone past)
 * @param {(held: object|null, raw: string) => boolean} [rules.isStale] - the caller's own rule for a maker that is gone
 * @param {boolean} rules.passDead - whether a claim whose maker is gone is gone past
 * @returns {{ own: string, passed: Array<{ file: string, raw: string }> } | { refusal: { ok: false, reason: string, stale: true } }} the claim that was made and the dead ones before it, or why none was
 */
function takeClaim(claim, token, { createExclusive, isAlive, staleMs, isStale, passDead }) {
  const gone = (owner, raw) => (typeof isStale === 'function' ? !!isStale(owner, raw) : namesItsMaker(owner) && !isAlive(owner.pid));
  const passed = [];
  for (let level = 0; ; level += 1) {
    const name = level === 0 ? claim : `${claim}.${level}`;
    try {
      createExclusive(name, token);
      return { own: name, passed };
    } catch (e) {
      if (!(e && e.code === 'EEXIST')) return { refusal: { ok: false, reason: `stale lease reclaim failed: ${e && e.message}`, stale: true } };
    }
    // Another writer is reclaiming right now - or was stopped doing so. What the refusal says of it: a claim is called abandoned once its claimer's pid is dead, or, for one with no readable token, once it
    // is older than the staleness window (age alone let a claimer paused mid-reclaim lose its claim to a second reclaimer, and both then held the lease - so age only words the refusal, it decides nothing).
    let hint = '';
    let raw = null;
    let owner = null;
    try {
      raw = fs.readFileSync(name, 'utf8');
      try { owner = JSON.parse(raw); } catch { owner = null; }
      const claimAge = Date.now() - fs.statSync(name).mtimeMs;
      const named = namesItsMaker(owner);
      // Under a rule of the caller's own a claim is called abandoned only when that rule says its maker is gone: a pid that does not run HERE says nothing of a claim another machine made.
      const judged = typeof isStale === 'function';
      const abandoned = judged ? gone(owner, raw) : (named ? !isAlive(owner.pid) : claimAge > staleMs);
      const remedy = `if no build or teardown of this workspace is running, delete ${name} and re-run`;
      if (abandoned) hint = ` \u2014 the reclaim was abandoned (${named ? `its claimer, pid ${owner.pid}, is gone` : judged ? 'its claimer is gone' : 'its claim is older than the staleness window'}); ${remedy}`;
      else if (claimAge > staleMs) hint = ` \u2014 claimed for ${Math.round(claimAge / 60000)} min; ${remedy}`;
    } catch { /* best-effort: a claim that vanished meanwhile needs no hint */ }
    if (!passDead || level >= MAX_DEAD_CLAIMS || !raw || !gone(owner, raw)) return { refusal: { ok: false, reason: `lease being reclaimed by another writer${hint}`, stale: true } };
    passed.push({ file: name, raw });
  }
}

/**
 * Removes the dead writers' claims a take went past (takeClaim's `passed`). Called by the writer that holds the last claim in the line, once the lock holds its token - never before: see the top of this
 * file. Each is removed only while it still holds exactly what was judged; one that cannot be removed stays, and the next writer to find the lock stale goes past it again.
 * They go from the LAST in line down, after the writer's own claim (which the caller removes first): a writer stopped part-way then leaves a line that still starts at the first name, which the
 * next writer goes past. Removed from the first name up, a stop would leave the higher ones behind a free first name, where no later writer looks.
 */
function removePassedClaims(passed) {
  for (const dead of [...passed].reverse()) {
    try {
      if (fs.readFileSync(dead.file, 'utf8') === dead.raw) fs.rmSync(dead.file, { force: true });
    } catch { /* best-effort */ }
  }
}

/**
 * The token a take-over gives a stale lock, written under a staged name of this call's own, for the caller to RENAME over the lock: a rename puts the whole file in the lock's place in one step, so
 * the lock holds the old owner record or the new one and never less. Written into the lock in place - truncate, then write - it was empty in between, and a writer stopped there left a lock that
 * names nobody, which only its age could release. Answers the staged file's path; the caller removes it when the rename fails.
 */
function stageToken(lock, token) {
  const staged = `${lock}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(staged, token, { flag: 'wx' });
  return staged;
}

/**
 * Removes the staged files (publishWhole) that writers of the lock `lock` left when they were stopped between giving a lock or a claim its name and removing the staged one:
 *   data-fix.25e7f9102f5f81b4.lock.be393a4ccf48.tmp            data-fix.25e7f9102f5f81b4.lock.reclaim.1.0a1b2c3d4e5f.tmp
 * Each holds its writer's token, and goes only when `gone(token, text)` says that writer is gone: a writer that runs is between its write and its link, and needs the file. Called by a writer that has
 * just taken the lock. Best-effort: a file that cannot be read or removed stays, and nothing reads it.
 */
function removeStagedLeftovers(lock, gone) {
  const dir = path.dirname(lock);
  const staged = new RegExp(`^${path.basename(lock).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.reclaim(?:\\.\\d+)?)?\\.[0-9a-f]{12}\\.tmp$`);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { /* best-effort */ }
  for (const name of names.filter((n) => staged.test(n))) {
    try {
      const raw = fs.readFileSync(path.join(dir, name), 'utf8');
      let owner = null;
      try { owner = JSON.parse(raw); } catch { owner = null; }
      if (gone(owner, raw)) fs.rmSync(path.join(dir, name), { force: true });
    } catch { /* best-effort */ }
  }
}

module.exports = { takeClaim, removePassedClaims, publishWhole, stageToken, removeStagedLeftovers };
