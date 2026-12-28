'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const tracker = process.env.MOBILE_TELEMETRY_TEST_TRACKER;
if (tracker) {
  const spawn = childProcess.spawn;
  childProcess.spawn = (...args) => {
    const child = spawn(...args);
    if (path.basename(args[1]?.[0] || '') === 'mobile-telemetry-dispatcher.js' && child.pid) {
      fs.appendFileSync(tracker, `${child.pid}\n`);
    }
    return child;
  };
}

function spawnTrackedNodeSync(command, args, options) {
  const configDir = options.env?.POWER_PLATFORM_SKILLS_CONFIG_DIR;
  if (command !== process.execPath || !configDir) return childProcess.spawnSync(command, args, options);
  return childProcess.spawnSync(command, ['--require', __filename, ...args], {
    ...options,
    env: { ...options.env, MOBILE_TELEMETRY_TEST_TRACKER: path.join(configDir, 'dispatcher-pids') },
  });
}

function waitForTelemetryDispatchers(configDir) {
  const trackerPath = path.join(configDir, 'dispatcher-pids');
  if (!fs.existsSync(trackerPath)) return;
  const pids = fs.readFileSync(trackerPath, 'utf8').trim().split('\n').filter(Boolean).map(Number);
  const deadline = Date.now() + 20_000;
  for (const pid of pids) {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`Invalid dispatcher PID: ${pid}`);
    for (;;) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        // ESRCH means the dispatcher exited; EPERM on a PID we spawned means
        // the OS recycled that PID to a protected/other-user process after exit.
        if (error.code === 'ESRCH' || error.code === 'EPERM') break;
        throw error;
      }
      if (Date.now() >= deadline) throw new Error(`Telemetry dispatcher ${pid} did not exit`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

module.exports = { spawnTrackedNodeSync, waitForTelemetryDispatchers };
