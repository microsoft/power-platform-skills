'use strict';
// What host/private-folder.js does on Windows where its PowerShell helper gives no usable answer: PowerShell is absent, blocked, held to the constrained language, or had no answer in time. Only the
// system's own `icacls` and `cacls` are used, as the releases before the helper used them, and what they leave is still certified by the exact text of the list. Loaded only then.
// See: https://learn.microsoft.com/windows-server/administration/windows-commands/icacls
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

// Made over the rules of host/private-folder.js, which hands them over: what a plain folder is, and how a list is written.
function createWithoutHelper({ failed, plainFolder, folderAt, win32Respells, folderList, fileList, TOOL_TIMEOUT_MS }) {
  // The list a parent hands down, whole and inherited, then all of it away and the user's grant in one call. TWO STEPS, so only for a folder of this run's that holds nothing: between them it has its
  // parent's list, which exposes nothing of an empty folder. (The three calls of 2.30.0 leave the same list; the last two are one here, so that no stop leaves a folder nobody can open.)
  const secure = (tools, sid, dir, still) => ['/reset', '/inheritance:r'].every((step) => still()
    && !failed(tools('icacls', [dir, step, ...(step === '/reset' ? [] : ['/grant:r', `*${sid}:(OI)(CI)F`]), '/L'])));

  // The folder this run has just made (`identity`), given the user's list. It must be that folder and hold nothing, before and after: a file another account put there in between was made under its
  // parent's list. A folder that cannot be looked at between the steps is not another one.
  function replaceMade(tools, sid, dir, identity, fsx) {
    const empty = () => plainFolder(fsx, dir) === identity && fsx.readdirSync(dir).length === 0;
    const same = () => [identity, null].includes(folderAt(fsx, dir));
    return empty() && secure(tools, sid, dir, same) && empty();
  }

  // Whether the list of `target` is exactly `expected` - null when that could not be read - for a path `cacls` cannot print. `icacls /save` writes a list only to a file, in UTF-16, the name as it was asked and the list:
  //   caf\u00e9\r\nD:PAI(A;OICI;FA;;;S-1-12-1-1111111111-2222222222-3333333333-4444444444)\r\n
  // The file is made in a folder of this run's own, private by its own list read the same way, so that nobody else can have written what is read; it is read through the handle it was made with.
  function reads(tools, sid, target, expected, fsx = fs) {
    let dir;
    let identity = null;
    const files = [];
    const listOf = (asked) => {
      const file = path.join(dir, `list-${files.length}`);
      const fd = fsx.openSync(file, 'wx+', 0o600);
      try {
        const { dev, ino } = fsx.fstatSync(fd, { bigint: true });
        files.push({ file, dev, ino });
        if (failed(tools('icacls', [asked, '/save', file, '/L']))) return null;
        const buffer = Buffer.alloc(64 * 1024);
        const text = buffer.toString('utf16le', 0, fsx.readSync(fd, buffer, 0, buffer.length, 0)).replace(/^\uFEFF/, '');
        const name = `${path.basename(asked)}\r\n`;
        return text.startsWith(name) && text.endsWith('\r\n') ? text.slice(name.length).replace(/(?:\r\n)+$/, '') : null;
      } finally {
        fsx.closeSync(fd);
      }
    };
    try {
      dir = fsx.mkdtempSync(path.resolve(os.tmpdir(), 'model-apps-list-'));
      identity = plainFolder(fsx, dir);
      if (win32Respells(dir) || !replaceMade(tools, sid, dir, identity, fsx)) return null;
      // How this machine writes the user is what `expected` says; it is made by the caller, from the SID.
      const account = /;;;([^;()]+)\)$/.exec(expected)[1];
      if (listOf(dir) !== folderList(account)) return false;
      const list = listOf(target);
      return list === null || plainFolder(fsx, dir) !== identity ? null : list === expected;
    } catch {
      return null;
    } finally {
      if (identity !== null && folderAt(fsx, dir) === identity) {
        try {
          for (const { file, dev, ino } of files) {
            const at = fsx.lstatSync(file, { bigint: true });
            if (at.isFile() && at.dev === dev && at.ino === ino) fsx.unlinkSync(file);
          }
          fsx.rmdirSync(dir);
        } catch { /* it holds access lists, and nothing of the maker's */ }
      }
    }
  }

  // Use icacls, as 2.30.0 did, but grant access on an empty disposable directory before creating the probe so no other user can get a write handle to it at birth.
  // Reset first so even legacy inherited entries can be removed, then strip inheritance and grant the numeric SID together: a refused grant cannot leave a probe without access.
  // The commands share one time budget and none is retried. Save into the same exclusively opened file and read through that handle, not a name substituted after /save.
  function probeSpelling(tools, sid, name, fsx) {
    // Unlike cacls stdout, the UTF-16 save does not depend on the console code page.
    const start = path.resolve(os.tmpdir(), 'model-apps-account-');
    if (win32Respells(start)) return null;
    const until = performance.now() + TOOL_TIMEOUT_MS;
    let dir;
    let identity;
    let probe;
    let fd;
    let opened;
    const sameDir = () => plainFolder(fsx, dir) === identity;
    const sameProbe = () => {
      const at = fsx.lstatSync(probe, { bigint: true });
      return at.isFile() && at.dev === opened.dev && at.ino === opened.ino && at.nlink === 1n;
    };
    try {
      dir = fsx.mkdtempSync(start);
      identity = plainFolder(fsx, dir);
      const icacls = (target, ...args) => {
        if (!sameDir() || (target === probe && !sameProbe())) return false;
        const remaining = Math.ceil(until - performance.now());
        return remaining > 0 && !failed(tools('icacls', [target, ...args, '/L'], remaining));
      };
      if (!icacls(dir, '/reset') || !icacls(dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`) || !sameDir()) return null;
      // Verify the directory from stdout before putting anything in it. cacls may re-encode the parent path, but the generated basename is ASCII.
      // Hold that spelling independently so a different answer from the saved file cannot prove the other spelling.
      const remaining = Math.ceil(until - performance.now());
      if (remaining <= 0) return null;
      const listed = tools('cacls', [dir, '/S', '/L'], remaining);
      if (failed(listed) || typeof listed.stdout !== 'string' || !sameDir()) return null;
      const printed = /^([^"\r\n]+) "([^"\r\n]+)"\r?\n(?:\r?\n)?$/.exec(listed.stdout);
      if (!printed || printed[0] !== listed.stdout || path.basename(printed[1]) !== path.basename(dir)) return null;
      const account = [sid, name].find((spelling) => printed[2] === folderList(spelling));
      if (account === undefined) return null;
      probe = path.join(dir, 'account');
      fd = fsx.openSync(probe, 'wx+', 0o600);
      opened = fsx.fstatSync(fd, { bigint: true });
      if (!icacls(probe, '/save', probe) || !sameDir() || !sameProbe()) return null;
      // The native save is UTF-16LE (with or without a BOM): `account\r\nD:AI(A;ID;FA;;;LA)\r\n`.
      const limit = 1024;
      const buffer = Buffer.alloc(limit);
      const size = fsx.fstatSync(fd).size;
      if (size >= limit || size % 2 !== 0 || fsx.readSync(fd, buffer, 0, size, 0) !== size || performance.now() >= until) return null;
      const text = buffer.toString('utf16le', 0, size).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
      const record = `account\n${fileList(account)}\n`;
      return text === record || text === `${record}\n` ? folderList(account) : null;
    } catch {
      return null;
    } finally {
      // Don't remove anything put in the probe's place, or change its list again to clean up.
      if (fd !== undefined) try { fsx.closeSync(fd); } catch { /* no maker data */ }
      if (identity !== undefined && folderAt(fsx, dir) === identity) {
        if (opened !== undefined) try { if (sameProbe()) fsx.unlinkSync(probe); } catch { /* no maker data */ }
        try { fsx.rmdirSync(dir); } catch { /* no maker data */ }
      }
    }
  }

  return { replaceMade, reads, probeSpelling };
}

module.exports = { createWithoutHelper };
