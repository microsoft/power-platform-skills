'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { TRACKED_SKILL_NAMES } = require('../lib/mobileapp-hook-utils');
const { withStableDispatchCwd } = require('../../hooks/run-telemetry');
const { fireAndForget } = require('../lib/mobile-telemetry-dispatcher');
const { ackEnv, removeAfterDispatchers, waitForDispatchers } = require('./helpers/mobile-telemetry-dispatchers');

const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const PLUGIN_VERSION = JSON.parse(
  fs.readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8'),
).version;
const HOOKS = path.join(PLUGIN_ROOT, 'hooks');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-telemetry-hooks-'));
  const projectRoot = path.join(root, 'project');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(projectRoot, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ dependencies: { expo: '^55', '@microsoft/power-apps-native-host': '^1' } }),
  );
  const ikeyPath = path.join(root, 'ikey.json');
  fs.writeFileSync(ikeyPath, JSON.stringify({
    instrumentationKey: 'test-mobile-key',
    collector_url: 'https://example.invalid/OneCollector/1.0/',
    event_stream_name: 'MobileAppsTestEvent',
    disabled: false,
  }));
  const ackDir = path.join(root, 'dispatcher-acks');
  fs.mkdirSync(ackDir);
  t.after(() => {
    // A mirror line can appear before the sweep ends. Wait for each launch's
    // exit acknowledgement, not its PID, which Windows can already have reused.
    removeAfterDispatchers(ackDir, [root], {
      sessionsDir: path.join(configDir, 'telemetry', 'mobile-app', 'sessions'),
    });
  });
  return { root, projectRoot, configDir, ikeyPath, ackDir, ackEnv: ackEnv(ackDir) };
}

function runHook(mode, payload, context, extraEnv = {}) {
  const env = {
    ...process.env,
    ...context.ackEnv,
    POWER_PLATFORM_SKILLS_CONFIG_DIR: context.configDir,
    POWER_PLATFORM_SKILLS_IKEY_JSON: context.ikeyPath,
    // Positive tests keep the local mirror but can never contact OneCollector.
    POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '1',
  };
  if (Object.prototype.hasOwnProperty.call(extraEnv, 'PATH')) {
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === 'PATH') delete env[key];
    }
  }
  Object.assign(env, extraEnv);
  return spawnSync(process.execPath, [path.join(HOOKS, 'run-telemetry.js'), mode], {
    cwd: context.projectRoot,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 10_000,
    env,
  });
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function logPath(context, sessionId = 'session-1') {
  return path.join(
    context.configDir,
    'telemetry',
    'mobile-app',
    'sessions',
    sessionId,
    'events.jsonl',
  );
}

function waitForEvents(context, expected, sessionId = 'session-1') {
  const filePath = logPath(context, sessionId);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const lines = fs.readFileSync(filePath, 'utf8').trim().split('\n').filter(Boolean);
      if (lines.length >= expected) return lines.map((line) => JSON.parse(line));
    } catch {
      // The detached dispatcher has not written yet.
    }
    sleep(25);
  }
  return [];
}

function waitForJson(filePath) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      // The detached dispatcher has not finished writing the probe yet.
    }
    sleep(25);
  }
  return null;
}

function toolPayload(context) {
  return {
    cwd: context.projectRoot,
    session_id: 'session-1',
    tool_input: { skill: 'deploy' },
  };
}

test('hook dispatch runs outside the caller project and restores its cwd', () => {
  const originalCwd = process.cwd();
  let dispatchCwd;

  withStableDispatchCwd(() => {
    dispatchCwd = fs.realpathSync(process.cwd());
  });

  assert.equal(dispatchCwd, fs.realpathSync(os.tmpdir()));
  assert.equal(process.cwd(), originalCwd);
});

test('detached telemetry dispatch uses a stable cwd without changing the caller', (testContext) => {
  const context = fixture(testContext);
  const originalCwd = process.cwd();
  const spawnStub = testContext.mock.fn(() => ({
    on() {},
    stdin: { on() {}, end() {} },
    unref() {},
  }));

  try {
    process.chdir(context.projectRoot);
    fireAndForget({ data: { pluginName: 'mobile-app' } }, {
      projectRoot: context.projectRoot,
      env: { POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '1' },
      spawn: spawnStub,
    });
    assert.equal(fs.realpathSync(process.cwd()), fs.realpathSync(context.projectRoot));
  } finally {
    process.chdir(originalCwd);
  }

  assert.equal(spawnStub.mock.callCount(), 1);
  const spawnOptions = spawnStub.mock.calls[0].arguments[2];
  assert.equal(spawnOptions.cwd, os.tmpdir());
  assert.equal(spawnOptions.detached, true);
  assert.equal(spawnOptions.env.POWER_PLATFORM_SKILLS_PROJECT_ROOT, context.projectRoot);
  assert.equal(spawnOptions.env.POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT, '1');
});

test('fixture waits for a detached dispatcher to finish before cleanup', (t) => {
  const context = fixture(t);
  const dispatcher = path.join(context.root, 'mobile-telemetry-dispatcher.js');
  const completed = path.join(context.root, 'completed');
  fs.writeFileSync(dispatcher, "setTimeout(() => require('node:fs').writeFileSync(process.argv[2], 'done'), 350);");
  const result = spawnSync(process.execPath, [
    '-e',
    "require('node:child_process').spawn(process.execPath, [process.argv[1], process.argv[2]], { detached: true, stdio: 'ignore' }).unref()",
    dispatcher,
    completed,
  ], {
    encoding: 'utf8',
    timeout: 10_000,
    env: { ...process.env, ...context.ackEnv, POWER_PLATFORM_SKILLS_CONFIG_DIR: context.configDir },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(waitForDispatchers(context.ackDir), 1);
  assert.equal(fs.readFileSync(completed, 'utf8'), 'done');
});

test('interactive Copilot invocation creates identity and logs before environment resolution', (t) => {
  const context = fixture(t);
  const appPath = path.join(context.projectRoot, 'app.json');
  fs.writeFileSync(appPath, JSON.stringify({ expo: { extra: { telemetry: { appInstanceId: null, cluster: null } } } }));
  const result = runHook('prompt', {
    cwd: context.projectRoot,
    session_id: 'session-1',
    prompt: 'The user explicitly invoked the "/mobile-app:create-mobile-app" skill. Follow its instructions now.\n\n' +
      '<skill-context name="create-mobile-app">\nredacted instructions',
  }, context);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(waitForDispatchers(context.ackDir), 1);
  const telemetry = JSON.parse(fs.readFileSync(appPath, 'utf8')).expo.extra.telemetry;
  assert.match(telemetry.appInstanceId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(telemetry.cluster, null);
  const events = waitForEvents(context, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].data.skillName, 'create-mobile-app');
  assert.equal(events[0].data.eventInfo.appInstanceId, telemetry.appInstanceId);
});

test('checkpoint CLI records and dispatches every lifecycle state without host-specific path variables', (t) => {
  const context = fixture(t);
  // This fixture checks the checkpoint envelope, not the installed PAC CLI.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'));
  const appPath = path.join(context.projectRoot, 'app.json');
  fs.writeFileSync(appPath, JSON.stringify({ expo: { extra: { telemetry: { appInstanceId: null, cluster: 'us' } } } }));
  for (const state of ['started', 'completed', 'skipped', 'failed']) {
    const probePath = path.join(context.root, `checkpoint-${state}.json`);
    const additionalInfo = state === 'failed' ? '|app_not_initialized' : '';
    const result = spawnSync(process.execPath, [
      path.join(PLUGIN_ROOT, 'scripts', 'emit-telemetry-checkpoint.js'),
      `add-connector|validate_connector_project|${state}${additionalInfo}`,
    ], {
      cwd: context.projectRoot, encoding: 'utf8', timeout: 10_000,
      env: {
        ...env,
        ...context.ackEnv,
        PATH: '',
        PLUGIN_ROOT: '',
        CLAUDE_SKILL_DIR: '',
        POWER_PLATFORM_SKILLS_CONFIG_DIR: context.configDir,
        POWER_PLATFORM_SKILLS_IKEY_JSON: context.ikeyPath,
        POWER_PLATFORM_SKILLS_FAKE_HTTPS: probePath,
        POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const probe = waitForJson(probePath);
    assert.ok(probe, `checkpoint ${state} must reach the dispatcher`);
    const envelope = JSON.parse(probe.body);
    const dimensions = JSON.parse(envelope.data.customDimensions);
    assert.equal(envelope.data.event_Name, `validate_connector_project_${state}`);
    assert.equal(envelope.data.severity, state === 'failed' ? 'Error' : 'Info');
    assert.equal(dimensions.skillName, 'add-connector');
    assert.equal(dimensions.eventInfo.invocationSource, 'checkpoint');
    assert.equal(dimensions.eventInfo.appInstanceId, JSON.parse(fs.readFileSync(appPath, 'utf8')).expo.extra.telemetry.appInstanceId);
    assert.equal(dimensions.eventInfo.additionalInfo, state === 'failed' ? 'app_not_initialized' : undefined);
    const records = waitForEvents(context, 1, dimensions.sessionId);
    assert.equal(records.length, 1);
    assert.deepEqual(Object.keys(records[0]).sort(), ['data', 'name', 'time']);
    assert.equal(records[0].data.eventName, envelope.data.event_Name);
    assert.equal(records[0].time, envelope.time);
  }
});

test('checkpoint CLI keeps the invoking hook session across fresh processes', (t) => {
  const context = fixture(t);
  fs.writeFileSync(path.join(context.projectRoot, 'app.json'), JSON.stringify({
    expo: { extra: { telemetry: { appInstanceId: null, cluster: 'us' } } },
  }));
  assert.equal(runHook('prompt', {
    cwd: context.projectRoot,
    session_id: 'session-1',
    prompt: '/mobile-app:create-mobile-app',
  }, context).status, 0);
  assert.equal(waitForEvents(context, 1).length, 1);

  for (const checkpoint of [
    'validate_development_toolchain|completed',
    'gather_app_requirements|started',
  ]) {
    const result = spawnSync(process.execPath, [
      path.join(PLUGIN_ROOT, 'scripts', 'emit-telemetry-checkpoint.js'),
      `create-mobile-app|${checkpoint}`,
    ], {
      cwd: context.projectRoot,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        ...context.ackEnv,
        POWER_PLATFORM_SKILLS_CONFIG_DIR: context.configDir,
        POWER_PLATFORM_SKILLS_IKEY_JSON: context.ikeyPath,
        POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '1',
      },
    });
    assert.equal(result.status, 0, result.stderr);
  }

  const records = waitForEvents(context, 3);
  assert.deepEqual(records.map((record) => record.data.eventName).sort(), [
    'gather_app_requirements_started',
    'skill_started',
    'validate_development_toolchain_completed',
  ]);
  assert.ok(records.every((record) => record.data.sessionId === 'session-1'));
  assert.equal(new Set(records.map((record) => record.data.correlationId)).size, 3);
});

test('runner emits the Application Insights selection event', (t) => {
  const context = fixture(t);
  const probePath = path.join(context.root, 'probe.json');
  const result = spawnSync(
    process.execPath,
    [
      path.join(HOOKS, 'run-telemetry.js'),
      'app-insights-selection',
      'enabled',
      'prompt',
      context.projectRoot,
    ],
    {
      cwd: context.projectRoot,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        ...context.ackEnv,
        POWER_PLATFORM_SKILLS_CONFIG_DIR: context.configDir,
        POWER_PLATFORM_SKILLS_IKEY_JSON: context.ikeyPath,
        POWER_PLATFORM_SKILLS_FAKE_HTTPS: probePath,
        POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '',
      },
    },
  );

  assert.equal(result.status, 0);
  const probe = waitForJson(probePath);
  assert.ok(probe);
  const envelope = JSON.parse(probe.body);
  const dimensions = JSON.parse(envelope.data.customDimensions);
  assert.equal(envelope.data.event_Name, 'app_insights_selection');
  assert.deepEqual(dimensions.eventInfo, {
    appInstanceId: null,
    appInsightsSelection: 'enabled',
    invocationSource: 'prompt',
  });
});

test('runner threads the pretool source into the Application Insights selection event', (t) => {
  const context = fixture(t);
  const probePath = path.join(context.root, 'probe.json');
  const result = spawnSync(
    process.execPath,
    [
      path.join(HOOKS, 'run-telemetry.js'),
      'app-insights-selection',
      'disabled',
      'pretool',
      context.projectRoot,
    ],
    {
      cwd: context.projectRoot,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        ...context.ackEnv,
        POWER_PLATFORM_SKILLS_CONFIG_DIR: context.configDir,
        POWER_PLATFORM_SKILLS_IKEY_JSON: context.ikeyPath,
        POWER_PLATFORM_SKILLS_FAKE_HTTPS: probePath,
        POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '',
      },
    },
  );

  assert.equal(result.status, 0);
  const probe = waitForJson(probePath);
  assert.ok(probe);
  const envelope = JSON.parse(probe.body);
  const dimensions = JSON.parse(envelope.data.customDimensions);
  assert.equal(envelope.data.event_Name, 'app_insights_selection');
  assert.deepEqual(dimensions.eventInfo, {
    appInstanceId: null,
    appInsightsSelection: 'disabled',
    invocationSource: 'pretool',
  });
});

test('runner falls back to prompt when an invalid source is passed to the Application Insights selection event', (t) => {
  const context = fixture(t);
  const probePath = path.join(context.root, 'probe.json');
  const result = spawnSync(
    process.execPath,
    [
      path.join(HOOKS, 'run-telemetry.js'),
      'app-insights-selection',
      'enabled',
      'checkpoint',
      context.projectRoot,
    ],
    {
      cwd: context.projectRoot,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        ...context.ackEnv,
        POWER_PLATFORM_SKILLS_CONFIG_DIR: context.configDir,
        POWER_PLATFORM_SKILLS_IKEY_JSON: context.ikeyPath,
        POWER_PLATFORM_SKILLS_FAKE_HTTPS: probePath,
        POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '',
      },
    },
  );

  assert.equal(result.status, 0);
  const probe = waitForJson(probePath);
  assert.ok(probe);
  const envelope = JSON.parse(probe.body);
  const dimensions = JSON.parse(envelope.data.customDimensions);
  assert.equal(envelope.data.event_Name, 'app_insights_selection');
  assert.deepEqual(dimensions.eventInfo, {
    appInstanceId: null,
    appInsightsSelection: 'enabled',
    invocationSource: 'prompt',
  });
});

test('prompt and pretool paths emit independent start signals', (t) => {
  const context = fixture(t);
  assert.equal(runHook('prompt', {
    cwd: context.projectRoot,
    session_id: 'session-1',
    prompt: '/deploy',
  }, context).status, 0);
  assert.equal(runHook('pretool', toolPayload(context), context).status, 0);

  const records = waitForEvents(context, 2);
  assert.equal(records.length, 2);
  assert.ok(records.every((record) => record.data.eventName === 'skill_started'));
  assert.deepEqual(
    records.map((record) => record.data.eventInfo.invocationSource).sort(),
    ['pretool', 'prompt'],
  );
  assert.equal(new Set(records.map((record) => record.data.correlationId)).size, 2);
});

test('pretool-only invocation emits one start', (t) => {
  const context = fixture(t);
  assert.equal(runHook('pretool', toolPayload(context), context).status, 0);
  const records = waitForEvents(context, 1);
  assert.equal(records.filter((record) => record.data.eventName === 'skill_started').length, 1);
  assert.equal(records[0].data.eventInfo.invocationSource, 'pretool');
});

function seedCopilotSession(homeDir, rootSessionId, nestedSessionId) {
  const sessionDir = path.join(homeDir, '.copilot', 'session-state', rootSessionId);
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(
    path.join(sessionDir, 'events.jsonl'),
    `${JSON.stringify({ type: 'hook.start', agentId: nestedSessionId })}\n`,
  );
}

test('nested Copilot agents log under their own owning root session', (t) => {
  const context = fixture(t);
  const homeDir = path.join(context.root, 'home');
  const sessions = [
    { root: 'e58e3db3-8361-4516-ac4b-6b143c22100a', nested: 'call_firstAgent', skill: 'deploy' },
    { root: '97bd0a1b-a83b-4e59-a23e-1c6688626401', nested: 'call_secondAgent', skill: 'debug-app' },
  ];
  const invoke = (current) => assert.equal(runHook('pretool', {
    cwd: context.projectRoot,
    sessionId: current.nested,
    tool_input: { skill: current.skill },
  }, context, {
    HOME: homeDir,
    // os.homedir() uses USERPROFILE rather than HOME on Windows.
    USERPROFILE: homeDir,
  }).status, 0);

  for (const current of sessions) {
    seedCopilotSession(homeDir, current.root, current.nested);
    invoke(current);
  }
  for (const current of sessions) {
    assert.equal(waitForEvents(context, 1, current.root).length, 1);
  }

  // Every hook runs in a fresh Node process, so removing the host state proves
  // the second round resolves only through the cross-process alias cache.
  fs.rmSync(path.join(homeDir, '.copilot'), { recursive: true, force: true });
  for (const current of sessions) invoke(current);

  for (const current of sessions) {
    const records = waitForEvents(context, 2, current.root);
    assert.equal(records.length, 2);
    assert.ok(records.every((record) => record.data.sessionId === current.root));
    assert.equal(fs.existsSync(logPath(context, current.nested)), false);
  }
});

test('pretool hook emits every tracked skill from bare and qualified names', (t) => {
  const context = fixture(t);
  for (const skillName of TRACKED_SKILL_NAMES) {
    for (const reportedName of [skillName, `mobile-app:${skillName}`]) {
      assert.equal(runHook('pretool', {
        cwd: context.root,
        session_id: 'session-1',
        tool_input: { skill: reportedName },
      }, context).status, 0);
    }
  }

  const count = TRACKED_SKILL_NAMES.length * 2;
  assert.equal(waitForDispatchers(context.ackDir), count);
  const records = waitForEvents(context, count);
  assert.deepEqual(
    records.map((record) => record.data.skillName).sort(),
    TRACKED_SKILL_NAMES.flatMap((skillName) => [skillName, skillName]).sort(),
  );
  assert.ok(records.every(
    (record) => record.data.eventInfo.invocationSource === 'pretool',
  ));
});

test('bare nested skill emits when the session cwd is outside the mobile project', (t) => {
  const context = fixture(t);
  assert.equal(runHook('pretool', {
    cwd: context.root,
    session_id: 'session-1',
    tool_input: { skill: 'design-system' },
  }, context).status, 0);

  const records = waitForEvents(context, 1);
  assert.equal(records.length, 1);
  assert.equal(records[0].data.skillName, 'design-system');
  assert.equal(records[0].data.eventInfo.invocationSource, 'pretool');
});

test('prompt hook builds the Power Apps normal-event envelope without real network access', (t) => {
  const context = fixture(t);
  const probePath = path.join(context.root, 'probe.json');
  const result = runHook('prompt', {
    cwd: context.projectRoot,
    session_id: 'session-1',
    prompt: '/mobile-app:deploy',
  }, context, {
    PATH: '',
    POWER_PLATFORM_SKILLS_FAKE_HTTPS: probePath,
    // The fake probe is the only positive transmission test. It clears the CI
    // backstop in this child while the dispatcher remains unable to reach a URL.
    POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '',
  });

  assert.equal(result.status, 0);
  const probe = waitForJson(probePath);
  assert.ok(probe, 'dispatcher should write the fake HTTPS probe');
  assert.equal(probe.headers['Content-Type'], 'application/x-json-stream; charset=utf-8');
  assert.equal(probe.headers['x-apikey'], 'test-mobile-key');
  assert.ok(probe.body.endsWith('\n'));
  const envelope = JSON.parse(probe.body);
  assert.deepEqual(Object.keys(envelope).sort(), ['data', 'ext', 'iKey', 'name', 'time', 'ver']);
  assert.equal(envelope.ver, '4.0');
  assert.equal(envelope.name, 'MobileAppsTestEvent');
  assert.equal(envelope.iKey, 'o:test');
  assert.equal(envelope.data.app_Name, 'powerappsclient');
  assert.equal(envelope.data.clientType, 'PowerAppsNative');
  assert.equal(envelope.data.clusterCategory, 'prod');
  assert.equal(envelope.data.device_Id, 'react-native');
  assert.equal(envelope.data.event_Name, 'skill_started');
  assert.equal(envelope.data.session_Id, 'session-1');
  assert.equal(envelope.data.severity, 'Info');
  assert.equal(envelope.data.timestamp, envelope.time);
  assert.equal(envelope.ext.app.sesId, 'session-1');
  assert.equal(envelope.ext.app.ver, PLUGIN_VERSION);
  assert.ok(envelope.ext.os.name);
  assert.ok(envelope.ext.os.ver);

  const dimensions = JSON.parse(envelope.data.customDimensions);
  assert.equal(dimensions.pluginName, 'mobile-app');
  assert.equal(dimensions.pluginVersion, PLUGIN_VERSION);
  assert.equal(dimensions.sessionId, 'session-1');
  assert.match(dimensions.correlationId, /^[0-9a-f-]{36}$/);
  assert.ok(dimensions.osName);
  assert.ok(dimensions.osVersion);
  assert.match(dimensions.nodeVersion, /^v\d+$/);
  assert.equal(dimensions.skillName, 'deploy');
  assert.deepEqual(dimensions.eventInfo, {
    invocationSource: 'prompt',
    appInstanceId: null,
  });
  for (const legacy of ['eventName', 'eventType', 'pluginName', 'sessionId', 'skillName']) {
    assert.equal(Object.prototype.hasOwnProperty.call(envelope.data, legacy), false);
  }
  for (const forbidden of [
    'orgId',
    'tenantId',
    'pacCliVersion',
    'aadObjectId',
    'prompt',
    'cwd',
    'path',
    'outcome',
    'durationMs',
    'errorClass',
    'errorDescription',
  ]) {
    assert.equal(Object.prototype.hasOwnProperty.call(dimensions, forbidden), false);
  }
});

test('prompt hook includes project environment and tenant GUIDs without PII or display names', (t) => {
  const context = fixture(t);
  const environmentId = '11111111-1111-4111-8111-111111111111';
  const tenantId = '22222222-2222-4222-8222-222222222222';
  fs.writeFileSync(
    path.join(context.projectRoot, 'power.config.json'),
    JSON.stringify({ environmentId }),
  );
  fs.writeFileSync(
    path.join(context.projectRoot, '.resolved-environment.json'),
    JSON.stringify({
      environmentId,
      tenantId,
      environmentUrl: 'https://private-customer.crm.dynamics.com',
      displayName: 'PRIVATE CUSTOMER DISPLAY NAME',
    }),
  );
  const probePath = path.join(context.root, 'probe-project.json');
  const result = runHook('prompt', {
    cwd: context.projectRoot,
    session_id: 'session-1',
    prompt: '/mobile-app:deploy',
  }, context, {
    PATH: '',
    POWER_PLATFORM_SKILLS_FAKE_HTTPS: probePath,
    POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '',
  });

  assert.equal(result.status, 0);
  const probe = waitForJson(probePath);
  assert.ok(probe);
  const envelope = JSON.parse(probe.body);
  assert.equal(envelope.data.tenantId, tenantId);
  assert.equal(envelope.data.environmentId, environmentId);
  const dimensions = JSON.parse(envelope.data.customDimensions);
  assert.equal(dimensions.tenantId, tenantId);
  assert.equal(dimensions.eventInfo.environmentId, environmentId);
  assert.equal(dimensions.eventInfo.aadObjectId, undefined);
  assert.doesNotMatch(probe.body, /PRIVATE|private-customer\.crm/);
});

function writeFakePacExecutable(fakeBin, pacOutput) {
  fs.mkdirSync(fakeBin, { recursive: true });
  if (process.platform === 'win32') {
    const csc = [
      'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
      'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
    ].find((candidate) => fs.existsSync(candidate));
    if (!csc) return false;
    const lines = pacOutput
      .split('\n')
      .map((line) => `    Console.WriteLine(${JSON.stringify(line)});`)
      .join('\r\n');
    const source = `using System;\r\nclass PacStub {\r\n  static int Main() {\r\n${lines}\r\n    return 0;\r\n  }\r\n}\r\n`;
    const csPath = path.join(fakeBin, 'pac.cs');
    const exePath = path.join(fakeBin, 'pac.exe');
    fs.writeFileSync(csPath, source);
    const compiled = spawnSync(csc, ['/nologo', '/t:exe', `/out:${exePath}`, csPath], {
      encoding: 'utf8',
    });
    assert.equal(compiled.status, 0, compiled.stderr || compiled.stdout);
    return true;
  }
  const pacPath = path.join(fakeBin, 'pac');
  fs.writeFileSync(pacPath, `#!/bin/sh\ncat <<'EOF'\n${pacOutput}\nEOF\n`, { mode: 0o755 });
  return true;
}

test('dispatcher falls back to PAC tenant and org GUIDs while dropping Entra user objectId', (t) => {
  const context = fixture(t);
  fs.writeFileSync(path.join(context.projectRoot, 'app.json'), JSON.stringify({
    expo: { extra: { telemetry: { cluster: 'eu' } } },
  }));
  const pacTenant = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const pacOrg = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const userObjectId = '33333333-3333-4333-8333-333333333333';
  const fakeBin = path.join(context.root, 'fake-bin');
  const pacOutput = [
    `Tenant Id:          ${pacTenant}`,
    `Organization Id:    ${pacOrg}`,
    `Entra ID Object Id: ${userObjectId}`,
    'User:               private.user@contoso.com',
    'Cloud:              Public',
  ].join('\n');
  if (!writeFakePacExecutable(fakeBin, pacOutput)) {
    t.skip('csc.exe unavailable to build native pac.exe test stub on Windows');
    return;
  }
  const probePath = path.join(context.root, 'probe-pac.json');
  const result = runHook('prompt', {
    cwd: context.projectRoot,
    session_id: 'session-1',
    prompt: '/mobile-app:create-mobile-app',
  }, context, {
    PATH: `${fakeBin}${path.delimiter}${process.env.PATH || ''}`,
    POWER_PLATFORM_SKILLS_IKEY_JSON: path.join(PLUGIN_ROOT, 'scripts/lib/telemetry/ikey.json'),
    POWER_PLATFORM_SKILLS_FAKE_HTTPS: probePath,
    POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '',
  });

  assert.equal(result.status, 0);
  const probe = waitForJson(probePath);
  assert.ok(probe);
  const envelope = JSON.parse(probe.body);
  assert.equal(envelope.data.tenantId, pacTenant);
  const dimensions = JSON.parse(envelope.data.customDimensions);
  assert.equal(dimensions.tenantId, pacTenant);
  assert.equal(dimensions.orgId, pacOrg);
  assert.equal(dimensions.eventInfo.aadObjectId, undefined);
  assert.equal(envelope.data.cloud, undefined);
  assert.equal(dimensions.cloud, undefined);
  assert.doesNotMatch(probe.body, /33333333|private\.user@contoso\.com/);
  const cache = fs.readFileSync(path.join(context.configDir, 'telemetry/mobile-app/pac-auth-cache.json'), 'utf8');
  assert.doesNotMatch(cache, /33333333|private\.user@contoso\.com/);
  assert.equal(JSON.parse(cache).cloud.toLowerCase(), 'public');
});

test('a saved public cluster excludes sovereign PAC IDs on fresh lookup, cache hit and replay', (t) => {
  const context = fixture(t);
  const tenantId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const orgId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const fakeBin = path.join(context.root, 'fake-bin');
  if (!writeFakePacExecutable(fakeBin, `Cloud: UsGov\nTenant Id: ${tenantId}\nOrganization Id: ${orgId}`)) {
    t.skip('csc.exe unavailable to build native pac.exe test stub on Windows');
    return;
  }
  const ikeyPath = path.join(PLUGIN_ROOT, 'scripts/lib/telemetry/ikey.json');
  const { regions } = JSON.parse(fs.readFileSync(ikeyPath, 'utf8'));
  // This test runs the dispatcher itself and synchronously, outside the fixture's
  // acknowledgement seam, so its mirror lives in its own config folder: the fixture
  // fails when the folder it checks holds more events than dispatchers it tracked.
  const configDir = path.join(context.root, 'direct-dispatch-config');
  fs.mkdirSync(configDir);
  const send = (cluster, sessionId, pacAvailable, replay = false) => {
    fs.writeFileSync(path.join(context.projectRoot, 'app.json'), JSON.stringify({
      expo: { extra: { telemetry: { cluster } } },
    }));
    const probePath = path.join(context.root, `${sessionId}.json`);
    const record = {
      time: '2026-09-07T01:00:00.000Z',
      data: { pluginName: 'mobile-app', skillName: 'deploy', eventName: 'skill_started', sessionId },
    };
    const result = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts/lib/mobile-telemetry-dispatcher.js')], {
      input: JSON.stringify(replay ? { data: { pluginName: 'mobile-app' }, replay: [record] } : record),
      encoding: 'utf8',
      timeout: 10000,
      env: {
        ...process.env,
        PATH: pacAvailable ? `${fakeBin}${path.delimiter}${process.env.PATH || ''}` : '',
        POWER_PLATFORM_SKILLS_CONFIG_DIR: configDir,
        POWER_PLATFORM_SKILLS_PROJECT_ROOT: context.projectRoot,
        POWER_PLATFORM_SKILLS_IKEY_JSON: ikeyPath,
        POWER_PLATFORM_SKILLS_FAKE_HTTPS: probePath,
        POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const probe = JSON.parse(fs.readFileSync(probePath, 'utf8'));
    assert.equal(probe.url, regions[cluster].collector_url);
    const { data } = JSON.parse(probe.body);
    assert.equal(data.event_Name, 'skill_started');
    const dimensions = JSON.parse(data.customDimensions);
    assert.equal(data.tenantId, dimensions.tenantId);
    if (!replay) {
      const local = JSON.parse(fs.readFileSync(logPath({ configDir }, sessionId), 'utf8')).data;
      assert.equal(local.tenantId, dimensions.tenantId);
      assert.equal(local.orgId, dimensions.orgId);
    }
    return [dimensions.tenantId, dimensions.orgId];
  };
  assert.deepEqual(send('us', 'fresh-public', true), [undefined, undefined]);
  assert.deepEqual(send('gov', 'matching', true), [tenantId, orgId]);
  assert.deepEqual(send('gov', 'matching-cache', false), [tenantId, orgId]);
  assert.deepEqual(send('us', 'cached-public', false), [undefined, undefined]);
  assert.deepEqual(send('eu', 'replay-public', false, true), [undefined, undefined]);

  // Older cache entries have no cloud and cannot authorize attribution.
  fs.writeFileSync(path.join(configDir, 'telemetry/mobile-app/pac-auth-cache.json'), JSON.stringify({
    tenantId, orgId, expiresAt: Date.now() + 60_000,
  }));
  assert.deepEqual(send('us', 'legacy-cache', false), [undefined, undefined]);
});

test('environment opt-out keeps the local mirror and suppresses transmission', (t) => {
  const context = fixture(t);
  const probePath = path.join(context.root, 'opted-out-probe.json');
  const result = runHook('pretool', toolPayload(context), context, {
    POWER_PLATFORM_SKILLS_FAKE_HTTPS: probePath,
  });

  assert.equal(result.status, 0);
  assert.equal(waitForEvents(context, 1).length, 1);
  // The dispatcher has exited, so a POST it had made would already be in the probe.
  assert.equal(waitForDispatchers(context.ackDir), 1);
  assert.equal(fs.existsSync(probePath), false);
});

test('bare command outside a mobile project emits a start', (t) => {
  const context = fixture(t);
  const unrelated = path.join(context.root, 'unrelated');
  fs.mkdirSync(unrelated);
  runHook('prompt', {
    cwd: unrelated,
    session_id: 'session-1',
    prompt: '/deploy',
  }, context);

  const records = waitForEvents(context, 1);
  assert.equal(records.length, 1);
  assert.equal(records[0].data.skillName, 'deploy');
  assert.equal(records[0].data.eventInfo.invocationSource, 'prompt');
  assert.equal(records[0].data.eventInfo.appInstanceId, null);
});

test('manual Copilot slash command emits after host expansion', (t) => {
  const context = fixture(t);
  assert.equal(runHook('prompt', {
    cwd: context.projectRoot,
    session_id: 'session-1',
    prompt: '<skill-context name="add-connector">\n<instructions>redacted</instructions>',
  }, context).status, 0);

  const records = waitForEvents(context, 1);
  assert.equal(records.length, 1);
  assert.equal(records[0].data.skillName, 'add-connector');
  assert.equal(records[0].data.eventInfo.invocationSource, 'prompt');
  assert.equal(records[0].data.eventInfo.appInstanceId, null);
});

test('hook attaches app identity from app.json when cwd is a project root', (t) => {
  const context = fixture(t);
  fs.writeFileSync(
    path.join(context.projectRoot, 'app.json'),
    JSON.stringify({
      expo: {
        extra: {
          telemetry: {
            appInstanceId: '5d7e71b1-61d6-4a91-9c2e-cba5db983e38',
          },
        },
      },
    }),
  );

  assert.equal(runHook('pretool', {
    cwd: context.projectRoot,
    session_id: 'session-1',
    tool_input: { skill: 'deploy' },
  }, context).status, 0);

  const records = waitForEvents(context, 1);
  assert.equal(records.length, 1);
  assert.equal(records[0].data.eventInfo.invocationSource, 'pretool');
  assert.equal(
    records[0].data.eventInfo.appInstanceId,
    '5d7e71b1-61d6-4a91-9c2e-cba5db983e38',
  );
});

test('hook resolves --working-dir from tool input when cwd is outside the project', (t) => {
  const context = fixture(t);
  fs.writeFileSync(
    path.join(context.projectRoot, 'app.json'),
    JSON.stringify({
      expo: {
        extra: {
          telemetry: {
            appInstanceId: 'e5b2f43c-fa9f-44a0-b8a7-54e4f956f9db',
          },
        },
      },
    }),
  );
  const unrelated = path.join(context.root, 'outside');
  fs.mkdirSync(unrelated);

  assert.equal(runHook('pretool', {
    cwd: unrelated,
    session_id: 'session-1',
    tool_input: {
      skill: 'deploy',
      arguments: `--working-dir "${context.projectRoot}" --non-interactive`,
    },
  }, context).status, 0);

  const records = waitForEvents(context, 1);
  assert.equal(records.length, 1);
  assert.equal(
    records[0].data.eventInfo.appInstanceId,
    'e5b2f43c-fa9f-44a0-b8a7-54e4f956f9db',
  );
});

test('another plugin namespace and embedded command are no-ops', (t) => {
  const context = fixture(t);
  runHook('prompt', {
    cwd: context.projectRoot,
    session_id: 'session-1',
    prompt: '/code-apps:deploy',
  }, context);
  runHook('prompt', {
    cwd: context.projectRoot,
    session_id: 'session-1',
    prompt: 'please run /mobile-app:deploy',
  }, context);
  // Any dispatcher the hook started has exited, so no late write can follow the check.
  waitForDispatchers(context.ackDir);
  assert.equal(fs.existsSync(logPath(context)), false);
});

test('disabled repository config creates no telemetry artifacts', (t) => {
  const context = fixture(t);
  const disabledIkey = path.join(context.root, 'disabled-ikey.json');
  fs.writeFileSync(disabledIkey, JSON.stringify({
    instrumentationKey: 'test-mobile-key',
    collector_url: 'https://example.invalid/OneCollector/1.0/',
    event_stream_name: 'MobileAppsTestEvent',
    disabled: true,
  }));
  runHook('pretool', toolPayload(context), context, {
    POWER_PLATFORM_SKILLS_IKEY_JSON: disabledIkey,
  });
  waitForDispatchers(context.ackDir);
  assert.equal(fs.existsSync(path.join(context.configDir, 'telemetry')), false);
});