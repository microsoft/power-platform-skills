'use strict';

// Test-only: wait for every detached telemetry dispatcher a test started before the
// test removes its folders.
//
// Byte-identical copies live in plugins/mobile-apps/scripts/tests/helpers/ (the
// source) and plugins/power-pages/scripts/tests/; scripts/validate-plugin-copies.js
// fails until both match. Plugin-specific parts come from the caller (`dispatcher`).
//
// The telemetry scripts hand each event to a DETACHED dispatcher and return at once.
// The dispatcher appends the event to the local mirror, sweeps old session folders
// and only then exits, so a test that removes its folder as soon as the event is
// visible races it: on Windows the removal fails with ENOTEMPTY while the dispatcher
// is still creating files there. Nothing the dispatcher writes proves it is done (a
// retention marker proves only that one sweep finished), so each one acknowledges
// its own exit instead, and a test that cannot collect every acknowledgement in time
// FAILS rather than removing a folder still in use.
//
// The product is unchanged. This file is a preload, the same shape as pcf's
// telemetry-offline-preload.js: `ackEnv` puts it in NODE_OPTIONS of the process a
// test starts. There it wraps child_process.spawn: before a dispatcher starts, its
// random id is reserved as `started-<id>`, and the dispatcher gets this file as an
// explicit --require (its allow-listed env drops NODE_OPTIONS). In the dispatcher it
// writes `exited-<id>` from its 'exit' handler, after its last write to the folder.
// The id is random, not the pid: Windows reuses a pid as soon as its process has
// exited, so two dispatchers of one test can share one, and the first one's
// acknowledgement would then stand for the second.

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ACK_DIR_VAR = 'TELEMETRY_TEST_DISPATCHER_ACKS';
const NAME_VAR = 'TELEMETRY_TEST_DISPATCHER_NAME';
const ACK_ID_VAR = 'TELEMETRY_TEST_DISPATCHER_ACK_ID';
const DEFAULT_TIMEOUT_MS = 15_000;

function install(ackDir, dispatcher) {
  const spawn = childProcess.spawn;
  childProcess.spawn = function spawnWithExitAck(command, args, options = {}) {
    const isDispatcher = Boolean(dispatcher) && Array.isArray(args) &&
      args.some((arg) => path.basename(String(arg)) === dispatcher);
    if (!isDispatcher) return spawn.apply(this, arguments);
    const id = crypto.randomUUID();
    // Reserved BEFORE the child starts: if this process is killed right after the
    // spawn (a bounded command runner stopping it), the test still knows a
    // dispatcher may be running, and its wait fails instead of letting the folder
    // go. A record that cannot be written throws here, before anything starts, so a
    // caller that swallows the error leaves no untracked dispatcher behind.
    fs.writeFileSync(path.join(ackDir, `started-${id}`), '');
    const failed = () => fs.writeFileSync(path.join(ackDir, `spawn-failed-${id}`), '');
    let child;
    try {
      child = spawn.call(this, command, ['--require', __filename, ...args], {
        ...options,
        env: {
          ...(options.env || process.env),
          [ACK_DIR_VAR]: ackDir, [NAME_VAR]: dispatcher, [ACK_ID_VAR]: id,
        },
      });
    } catch (error) {
      failed();
      throw error;
    }
    // A spawn that fails asynchronously (ENOENT, EACCES) reports it here and has no pid.
    if (!child.pid) failed();
    return child;
  };

  const id = process.env[ACK_ID_VAR];
  if (id && path.basename(process.argv[1] || '') === dispatcher) {
    process.on('exit', () => {
      // Written under a temporary name and renamed after it is closed: a test that
      // sees the final name may remove the folder at once.
      const temporary = path.join(ackDir, `.exited-${id}.tmp`);
      fs.writeFileSync(temporary, '');
      fs.renameSync(temporary, path.join(ackDir, `exited-${id}`));
    });
  }
}

if (process.env[ACK_DIR_VAR]) install(process.env[ACK_DIR_VAR], process.env[NAME_VAR]);

// Env to merge into a process a test starts so its dispatchers acknowledge their
// exit. `dispatcher` is the file name of the plugin's dispatcher script.
function ackEnv(ackDir, { dispatcher, base = process.env }) {
  assert.ok(dispatcher, 'ackEnv needs the dispatcher script name');
  // NODE_OPTIONS takes a quoted path; forward slashes avoid its backslash escapes.
  const preload = `--require ${JSON.stringify(__filename.replace(/\\/g, '/'))}`;
  return {
    NODE_OPTIONS: [base.NODE_OPTIONS, preload].filter(Boolean).join(' '),
    [ACK_DIR_VAR]: ackDir,
    [NAME_VAR]: dispatcher,
  };
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function mirroredEvents(sessionsDir) {
  let sessions;
  try {
    sessions = fs.readdirSync(sessionsDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
  let count = 0;
  for (const entry of sessions) {
    if (!entry.isDirectory()) continue;
    try {
      count += fs.readFileSync(path.join(sessionsDir, entry.name, 'events.jsonl'), 'utf8')
        .split('\n').filter(Boolean).length;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return count;
}

// Waits until every dispatcher recorded in `ackDir` has acknowledged its exit and
// returns how many there were. Throws (failing the test) on a timeout, on a spawn
// that failed, or when the folder cannot be read. With `sessionsDir`, also fails
// when the local mirror holds more events than dispatchers were recorded: one of
// them was started without this seam, so the test could not wait for it.
function waitForDispatchers(ackDir, { sessionsDir, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const names = fs.readdirSync(ackDir);
    assert.deepEqual(names.filter((name) => name.startsWith('spawn-failed-')), [],
      'a telemetry dispatcher failed to start');
    const started = names.filter((name) => name.startsWith('started-'))
      .map((name) => name.slice('started-'.length));
    const pending = started.filter((id) => !names.includes(`exited-${id}`));
    if (pending.length === 0) {
      if (sessionsDir) {
        const events = mirroredEvents(sessionsDir);
        assert.ok(events <= started.length,
          `${events} mirrored events but only ${started.length} dispatchers were tracked`);
      }
      return started.length;
    }
    if (Date.now() >= deadline) {
      assert.fail(`${pending.length} of ${started.length} telemetry dispatchers did not exit within ${timeoutMs} ms`);
    }
    sleep(25);
  }
}

// Removes `targets` once every dispatcher recorded in `ackDir` has exited. The wait
// is mandatory: it throws first, leaving the folders in place, so the retries can
// never make a test pass on their own. They cover only what follows a successful
// wait: the acknowledgement is written from the dispatcher's 'exit' listener, an
// instant before the operating system releases its handles, and a virus scanner or
// indexer can briefly hold a file.
function removeAfterDispatchers(ackDir, targets, options) {
  waitForDispatchers(ackDir, options);
  for (const target of targets) {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

module.exports = { ackEnv, waitForDispatchers, removeAfterDispatchers };
