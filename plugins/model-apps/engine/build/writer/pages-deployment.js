'use strict';
// The pages phase, part: what follows each page write - solution membership, the deployment map, the publish receipts and the row-version proofs. Cut
// from pagesPhase (engine/build/writer/pages.js) unchanged; it awaits nothing while it runs (the async functions it declares run when the phase calls them), so what the
// phase sends, and in what order, is the same.

const { pageComponent } = require('../../features/pages/solution.js');
const { retryFrom, RETRY } = require('../../transport/retry-policy.js');
const { BuildHalt } = require('./common.js');

// `pagesRun` is the pages phase's one shared state object (pagesPhase in engine/build/writer/pages.js): what this reads from it was set before the call, and what a later part needs
// is put back on it as soon as it is declared.
function setupPageDeployment(pagesRun) {
  const { opts, provision, sol, genpage, appUnique, keyToId, pagesJoinSolution, pagesInSolution } = pagesRun;
  // The publish receipts come from the writer's ports (engine/ports/writer.js stores.pagePublish).
  const { pagePublish } = pagesRun.callInputs.ports.stores;
      // `created`: a page this run has just made cannot already be a member, so it is added without the membership read.
      const pageIntoSolution = async (pageId, { created }) => {
        if (!pagesJoinSolution) return;
        const id = String(pageId).toLowerCase();
        if (pagesInSolution.has(id)) return;
        if (created || !(await pagesRun.pageMembers.has(id, pagesRun.pageComponentType))) {
          await provision.addSolutionComponent(pageComponent(id, pagesRun.pageComponentType, sol.uniqueName));
          pagesRun.pageMembers.note(id, pagesRun.pageComponentType);
        }
        pagesInSolution.add(id);
      };
      pagesRun.pageIntoSolution = pageIntoSolution;

      const mintedKeys = new Set();
      pagesRun.mintedKeys = mintedKeys;
      const deployment = new Map(); // key -> resolved code (nav sources only)
      pagesRun.deployment = deployment;
      // What a page write answered. The SDK's warnings, and a publish it could not prove, go to the build's log; a page that was SAVED but could not be
      // published is a halt - the page exists (the caller has recorded it by now), the runtime still serves the copy it had, and a re-run reuses the page
      // and publishes it (a page that already holds its content is published, not written again - unless this workspace recorded that this very content was
      // published, below, and that record is only ever written after a publish that was seen to take effect).
      const afterWrite = async (p, verb, written, fields) => {
        if (typeof opts.warn === 'function') for (const w of written.warnings || []) opts.warn(`page "${p.name}": ${w}`);
        const { publish } = written;
        // An answer that does not account for the publish is no publish (managed/publish-answer.js); `skipped` is the backend's own word for a page not published again.
        if (publish && (publish.kind === 'failed' || (publish.kind !== 'skipped' && require('../../managed/publish-answer.js').publishAnswerUnaccounted(written)))) {
          // A publish the customization lock refused (HTTP 429 and a lock code, under either envelope casing: transport/governed-answer.js lockHeld,
          // loaded only for a failed publish) is never sent again in this build, whatever its Retry-After: the lock is not service protection, and
          // a wait would give another customization time to replace the compiled page the next publish would put live unseen. The page stays
          // saved and owed, with the advice every governed publish the lock refuses gives (LOCK_ADVICE).
          const answer = require('../../transport/governed-answer.js');
          if (answer.lockHeld(written.publish.cause)) throw new BuildHalt(`page "${p.name}" was ${verb} as ${written.pageId} and saved, but its publish was refused by the customization lock (HTTP 429) and was not sent again \u2014 whether it was published is not confirmed. ${answer.LOCK_ADVICE} Re-running the build publishes it: the page is reused, not created again`, { phase: 'pages', code: 'publish-owed', recoverable: true, cause: written.publish.cause, retry: RETRY.NEVER });
          // Any other failure that does not prove the publish was not applied - no answer, a cut one, a 5xx from a gateway in front of a publish that ran - is
          // never answered with another publish: it would put live whatever the page's draft holds by then, another maker's save included. The published
          // copy is read back instead (publishedAsSent). It is this build's: the publish took effect, and the build goes on. It is not, or that cannot be
          // told: the page stays owed, and the build stops for good; the next one, started by the maker, publishes the page.
          if (publish.code === 'publish-owed' || require('../../transport/retry-policy.js').maybeApplied(publish.cause)) {
            const versions = await publishedAsSent(written, fields);
            if (versions === null) {
              const halt = new BuildHalt(`page "${p.name}" was ${verb} as ${written.pageId} and saved, but its publish was sent and failed (${publish.detail}), so it may still take effect. Its published copy was not seen to hold what this build saved, and it was not sent again. Check the page once the cause is cleared, then re-run the build, which finishes it: the page is reused, not created again, and published`, { phase: 'pages', code: 'publish-owed', recoverable: true, cause: publish.cause, retry: RETRY.NEVER });
              // An answer that contradicts itself stops the invocation's publishes too, as every owed publish does - in the page's own words.
              throw publish.code === 'publish-owed' ? pagesRun.attemptState.tablePublication.stopped(halt) : halt;
            }
            if (typeof opts.warn === 'function') opts.warn(`the answer to publishing page "${p.name}" was lost (${publish.detail}), but its published copy, read back, holds what this build saved \u2014 so it was not published again`);
            return rememberPublished({ ...written, publish: { kind: 'verified', detail: '' } }, p, fields, versions);
          }
          // The halt quotes the page's name, and in the parentheses the service's own words. What decides whether a run again can help is the FAILURE the backend caught - its status, its type, whether it
          // is a file error on the maker's machine - so the backend passes that error on (`publish.cause`) and the halt wraps it: a service protection 429 or a deadlock victim is run again, a file error, a refusal or an error that
          // says it must never be retried is not, and a page called "SQL Timeout Report" has no say. A backend that reports only the words (`detail`) gets those words read as the service's.
          throw new BuildHalt(`page "${p.name}" was ${verb} as ${written.pageId} and saved, but publishing it failed (${written.publish.detail}) \u2014 ${answer.deadlocked(written.publish.cause) ? 'whether it was published is not confirmed' : 'the runtime still serves the previously published copy'}. Re-run the build once the cause is cleared: the page is reused, not created again`, { phase: 'pages', code: 'pages-publish-failed', recoverable: true, ...retryFrom(written.publish.cause, String(written.publish.detail || '')) });
        }
        await rememberPublished(written, p, fields);
      };
      pagesRun.afterWrite = afterWrite;
      // A page's PUBLISHED copy, read back and compared with the content and the compiled output the draft held at the publish - or null when that cannot be told (no evidence of the compiled output, a backend that cannot
      // read the copy, a read that failed, an answer about other content).
      const publishedCopy = async (pageId, fields, fingerprint, runtimeSha256) => {
        if (!fields || typeof fingerprint !== 'string' || typeof runtimeSha256 !== 'string' || typeof genpage.publishedDiffers !== 'function') return null;
        const copy = await genpage.publishedDiffers(pageId, { ...fields, specBindings: true }, { runtimeSha256 });
        // `fingerprint` is the hash of the content the copy was compared with: it must be the hash the write answered, or the answer is about other content.
        return copy.ok && copy.fingerprint === fingerprint ? copy : null;
      };
      // That copy, read between two reads of the versions of the page's rows (readRowVersions), and - when it holds the content and, since the source does not say what runs, the compiled output, and nothing moved meanwhile -
      // `versions`, the versions it was read at: the copy is read in parts (its name, then its files), so without them parts of two publishes could read as one page. Null when nothing could be told.
      const steadyCopy = async (pageId, fields, fingerprint, runtimeSha256) => {
        if (!fields || typeof runtimeSha256 !== 'string' || typeof genpage.publishedDiffers !== 'function') return null;
        const first = await readRowVersions([pageId]);
        const before = first.ok ? first.versions.get(pageId) : null;
        const copy = before ? await publishedCopy(pageId, fields, fingerprint, runtimeSha256) : null;
        if (copy === null) return null;
        // The answer must carry the compiled output it read, and it must be the one the draft held: an answer that says nothing of it - a backend that did not compare the runtime - certifies nothing.
        if (copy.differing.length || copy.runtimeSha256 !== runtimeSha256) return { copy, versions: null };
        const second = await readRowVersions([pageId]);
        return { copy, versions: second.ok && pagePublish.sameFileVersions(before, second.versions.get(pageId)) ? before : null };
      };
      // The versions of the published copy when it is the one this write saved, or null: it is not, or that cannot be told.
      const publishedAsSent = async (written, fields) => {
        try {
          const steady = await steadyCopy(String(written.pageId).toLowerCase(), fields, written.fingerprint, written.runtimeSha256);
          return steady && steady.versions;
        } catch { return null; }
      };

      // WHICH PAGES ARE KNOWN TO BE PUBLISHED. A page that already holds what the spec asks for is not written, but the backend publishes it unless it is told that exactly this content was
      // published already (`publishedFingerprint`, genpage.update): the server cannot say whether an earlier run's publish of a page finished, and a page whose publish did not finish has to be
      // published by the next run. Without a record of its own that would publish EVERY unchanged page on EVERY rebuild - one PublishXml of several seconds each, ten pages ten publishes. So the build keeps the
      // record (host/page-publish-records.js), written once a publish was SEEN to take effect (`verified`) and never otherwise: per page the hash of the content it was published with, and the versionnumber
      // of each of its file rows and of its own row, taken only from a published copy that was read back and found to hold that content and the compiled output the draft held at the publish (`provedVersions`, below).
      // The hash says what this workspace SENT; it cannot say that nobody has published anything else since - another workspace, another machine or Maker publishing other content and then leaving the
      // draft equal to the file would match it. The rows' versions are what moves (measured: publishing new content, or a draft-only save, moves the version of each file row it changes; an unchanged row
      // keeps its own; the page's own row moves with a write to it, a rename), so the hash is handed to `update` only while the versions read NOW are exactly the recorded ones (`publishesStillStanding`, below). A page that is not in the record, is there with
      // other content, has no versions (an earlier record, or a read that failed), or whose rows were added, removed or moved - new, changed since, saved by a run whose publish failed or was not proven,
      // changed from elsewhere, renamed, or a workspace that is new or cleared - is "not known to be published", and is published. A page a changed-only run leaves alone keeps its entry; the entry of a page the spec
      // no longer binds is dropped when the next is written. A full rebuild of the release before pages went through the SDK re-uploaded and re-published every page; this is what spares an unchanged
      // page that, and what it cannot see is spelled out in the record's header.
      const publishedPages = pagePublish.readPublishedPages(opts.workspaceDir, appUnique, opts.env);
      let publishRecordWarned = false;
      // The versions of every row a page's record vouches for, as one Map<row id, version> per page: its file rows (genpage.fileVersions) and its OWN row, keyed by the page's id (genpage.projectVersions). The name is in the
      // page's row and in none of its files, so a page renamed from elsewhere moves no file's version - the row's has to be read beside them. Map<page id, Map<row id, version> | null>: a page whose files or row could not be taken
      // as one known set is `null`. A backend that cannot read the row's version at all, or a read that fails, is `{ ok: false }`: nothing is certified, or found to stand, on rows that could not be read.
      const readRowVersions = async (ids) => {
        if (typeof genpage.fileVersions !== 'function' || typeof genpage.projectVersions !== 'function') return { ok: false, error: 'the page backend cannot read them' };
        const files = await genpage.fileVersions(ids);
        if (!files.ok) return files;
        const rows = await genpage.projectVersions(ids);
        if (!rows.ok) return rows;
        const versions = new Map();
        for (const id of ids) {
          const own = files.versions.get(id);
          const row = rows.versions.get(id);
          versions.set(id, own instanceof Map && typeof row === 'string' ? new Map([...own, [id, row]]) : null);
        }
        return { ok: true, versions };
      };
      // The versions of a page's rows that may go into the record: Map<row id, version>, or null - "no versions", which costs the next build a publish and nothing else. The versions only mean "the published
      // copy held this content while the files read so" when they belong to such a copy, and a read of them taken AFTER the SDK saw the publish take effect does not say that: a writer that published other content and
      // put this content back as a draft in between left the versions of ITS publication, with this build's hash beside them, and every rebuild then trusted the pair. So they are proved, in the order that proves them: the
      // versions, then the page's PUBLISHED copy read back and compared with the content that was sent (`publishedDiffers`) AND with the compiled output the draft held when it was published (`runtimeSha256`: the runtime is
      // what is certified, and the source does not say what runs), then the versions again. They are recorded only when both reads of the versions are one
      // consistent set and the same set - nothing moved while the copy was read, the page's own row (its name) included - and the copy held the content: the versions are then those of a published copy that holds it, whoever published it. A copy that differs
      // was published over from elsewhere and is said so; a read that fails, a set that moved, a publish that gave no evidence of the compiled output, or a backend that cannot read the copy or the row back says nothing and records none, as a failed read of the versions never said anything.
      const provedVersions = async (p, pageId, fields, fingerprint, runtimeSha256) => {
        try {
          const steady = await steadyCopy(pageId, fields, fingerprint, runtimeSha256);
          if (steady === null) return null;
          const { copy, versions } = steady;
          if (copy.differing.length) {
            if (typeof opts.warn === 'function') opts.warn(`page "${p.name}": its published copy, read back right after the publish, differs from what this build sent in its ${copy.differing.join(', ')} \u2014 it was published again from elsewhere \u2014 so it is not recorded as published, and the next build publishes it again`);
            return null;
          }
          return versions;
        } catch { return null; }
      };
      const rememberPublished = async (written, p, fields, proved) => { // `proved`: the versions a lost publish was just proved at (publishedAsSent)
        if (!opts.workspaceDir || typeof written.fingerprint !== 'string') return;
        const pageId = String(written.pageId).toLowerCase();
        if (written.receiptUpgraded) {
          // The record of an earlier publish was made before the spec stated the page's binding lists, and the update found that it stands for them too (it read the published copy and it holds them): the page was not written
          // and not published, so there is nothing new to prove - the record is renewed to the hash of what the spec states now, with the versions it already holds, which `publishesStillStanding` has just found to be the page's.
          const standing = publishedPages.get(pageId);
          if (!standing || !standing.files) return;
          publishedPages.set(pageId, { fingerprint: written.fingerprint, files: standing.files });
        } else {
          if (!written.publish || written.publish.kind !== 'verified') return;
          const files = proved || await provedVersions(p, pageId, fields, written.fingerprint, written.runtimeSha256);
          publishedPages.set(pageId, { fingerprint: written.fingerprint, files });
        }
        const bound = new Set(Array.from(keyToId.values(), (id) => String(id).toLowerCase()));
        try {
          pagePublish.writePublishedPages(opts.workspaceDir, appUnique, opts.env, new Map([...publishedPages].filter(([id]) => bound.has(id))));
        } catch (e) {
          // Only a cache: the next build publishes the pages again, which is what it did before there was one. Said once, not once per page.
          if (!publishRecordWarned && typeof opts.warn === 'function') {
            publishRecordWarned = true;
            opts.warn(`could not save which pages this build published (${(e && e.message) || e}), so the next build publishes them again`);
          }
        }
      };
      // The recorded publishes that still stand: Map<page id, fingerprint> for each page whose rows read now - its files' and its own - are exactly the recorded set with the recorded versions. ONE read for all of the pages
      // that have a record with versions. Anything else is absent from the map and costs the page a publish: a page with no versions in its record, a read that fails (said once), a page whose rows
      // cannot be read as one consistent set, a row added, removed or moved, a page renamed. The read is the plain one both here and when the versions were recorded (readRowVersions): see the record's header.
      const publishesStillStanding = async () => {
        const standing = new Map();
        const recorded = Array.from(keyToId.values(), (id) => String(id).toLowerCase()).filter((id) => publishedPages.has(id) && publishedPages.get(id).files);
        if (!recorded.length) return standing;
        let read;
        try {
          read = await readRowVersions(recorded);
        } catch (e) {
          read = { ok: false, error: String((e && e.message) || e) };
        }
        if (!read.ok) {
          if (typeof opts.warn === 'function') opts.warn(`could not read the versions of the pages' files and rows (${read.error}), so the pages are published again, as they are when nothing is recorded`);
          return standing;
        }
        for (const id of recorded) {
          const entry = publishedPages.get(id);
          if (pagePublish.sameFileVersions(entry.files, read.versions.get(id))) standing.set(id, entry.fingerprint);
        }
        return standing;
      };
      pagesRun.publishesStillStanding = publishesStillStanding;
}

module.exports = { setupPageDeployment };
