"use strict";

const { spawn } = require("node:child_process");
const path = require("node:path");
const { telemetryOptOutEnvVarName } = require("./user-config");

const DISPATCHER = path.resolve(__dirname, "emit-dispatcher.js");

// The dispatcher outlives its caller by design, and a running process holds its working folder open: on Windows
// that folder cannot be removed until the process ends (rmdir answers EPERM / EBUSY). Inheriting the caller's
// folder kept a user's project folder, or a test's temporary folder, locked for as long as the dispatcher ran —
// seconds for the local mirror's retention sweep over many session folders, up to the POST timeout on a slow
// network. The root of the dispatcher's own drive always exists while the dispatcher does, and nothing removes it.
const DISPATCHER_CWD = path.parse(DISPATCHER).root;

// A path is handed to the dispatcher as the caller means it: it no longer shares the caller's working folder, so
// every one is resolved here, against the caller's. Testing path.isAbsolute first is not enough on Windows:
// "\tmp\probe.json" and "/tmp/probe.json" count as absolute there but name a folder on the CURRENT drive, and the
// dispatcher's current drive is its own (see DISPATCHER_CWD), not the caller's. path.resolve(callerCwd, p) handles
// every form: a fully qualified path ("C:\x", "\\server\share\x", POSIX "/x") comes back unchanged, a drive-less
// rooted one gains the caller's drive, and a relative one is joined to the caller's folder.
// See https://learn.microsoft.com/en-us/dotnet/standard/io/file-path-formats for the Windows forms.
// "" means "not set" to the dispatcher and stays "". `pathApi` lets tests check Windows rules on any OS.
// process.cwd() throws when the caller's folder has been deleted; telemetry must not break its caller, so the
// path is then passed on as given.
function callerPath(p, callerCwd, pathApi = path) {
  if (!p) return p;
  try {
    return pathApi.resolve(callerCwd === undefined ? process.cwd() : callerCwd, p);
  } catch {
    return p;
  }
}
const absolute = (p) => callerPath(p);

function fireAndForget(event, opts = {}) {
  const iKey = opts.iKey || "";
  const collectorUrl = opts.collectorUrl || "";
  const configDir = absolute(opts.configDir || "");
  const fakeProbe = absolute(opts.fakeProbe || "");
  const cloud = opts.cloud || "";
  const pluginName = event && event.data && event.data.pluginName;
  const optOutVarName = pluginName ? telemetryOptOutEnvVarName(pluginName) : "";
  const optOutValue =
    optOutVarName && process.env[optOutVarName] ? process.env[optOutVarName] : "";
  // Absolute path to the CALLING plugin's ikey.json. Tests and shared-source
  // development can execute this module from shared/telemetry/lib, whose default
  // __dirname-based ikey path is the shared placeholder, not the plugin's real
  // config. Passing the path explicitly makes the dispatcher read the right file
  // regardless of whether this library is running from shared/ or a plugin copy.
  const ikeyJsonPath = absolute(opts.ikeyJsonPath || "");

  try {
    const child = spawn(process.execPath, [DISPATCHER], {
      cwd: DISPATCHER_CWD,
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
      env: {
        // Pass only the minimum env the dispatcher needs. Avoid spreading
        // process.env so secrets (AZURE_CLIENT_SECRET, GITHUB_TOKEN, etc.)
        // never reach the telemetry child.
        PATH: process.env.PATH || "",
        SystemRoot: process.env.SystemRoot || "",
        HOME: process.env.HOME || "",
        USERPROFILE: process.env.USERPROFILE || "",
        APPDATA: process.env.APPDATA || "",
        POWER_PLATFORM_SKILLS_IKEY: iKey,
        POWER_PLATFORM_SKILLS_COLLECTOR: collectorUrl,
        POWER_PLATFORM_SKILLS_CONFIG_DIR: configDir,
        POWER_PLATFORM_SKILLS_FAKE_HTTPS: fakeProbe,
        POWER_PLATFORM_SKILLS_CLOUD: cloud,
        // ikey.json path: an explicit env override (test seam) wins; otherwise
        // the calling plugin's ikey.json path so the dispatcher reads the
        // plugin's real config rather than shared/'s placeholder.
        POWER_PLATFORM_SKILLS_IKEY_JSON:
          absolute(process.env.POWER_PLATFORM_SKILLS_IKEY_JSON || "") || ikeyJsonPath || "",
        // The opt-out is enforced in the detached dispatcher, which reads the
        // child's process.env — so the minimal allowlist must forward this var
        // explicitly or the highest-precedence opt-out never reaches it. Forward
        // only when actually set: an empty/unset value is a no-op for the
        // dispatcher's check (it trims and matches only "1"/"true"), so there's
        // no point planting an empty var in the child env.
        ...(optOutVarName && optOutValue
          ? { [optOutVarName]: optOutValue }
          : {}),
      },
    });
    // Spawn failures and a dispatcher that exits before reading can emit errors
    // after these try blocks return. Telemetry must not crash the caller.
    child.on("error", () => {});
    child.stdin?.on("error", () => {});
    try {
      child.stdin.write(JSON.stringify(event));
      child.stdin.end();
    } catch {
      // child may have already exited; swallow.
    }
    child.unref();
  } catch {
    // spawn failed — fail closed.
  }
}

module.exports = { fireAndForget, callerPath };
