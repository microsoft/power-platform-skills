'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');

const {
  createTelemetryContext,
  emitLifecycle,
  lifecycle,
} = require('../lib/mobile-telemetry');
const { publishOwnedLock } = require('../lib/mobile-lifecycle');
const { sanitizeData } = require('../lib/mobile-telemetry-dispatcher');
const {
  readProjectTelemetryContext,
  recordVerifiedDataverseOrganization,
} = require('../lib/mobile-telemetry-context');
const { readProjectEnvironment } = require('../lib/environment-resolution');
const {
  captureSuccessfulDataverseRequest,
  runCommand,
} = require('../emit-telemetry-checkpoint');
const { ackEnv, removeAfterDispatchers, waitForDispatchers } = require('./helpers/mobile-telemetry-dispatchers');

const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const COMMAND_RUNNER = path.join(PLUGIN_ROOT, 'scripts', 'run-with-telemetry.sh');
const provisioned = {
  instrumentationKey: 'test-mobile-key',
  collector_url: 'https://example.invalid/OneCollector/1.0/',
  event_stream_name: 'MobileAppsTestEvent',
  disabled: false,
};

function tempProject(context) {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-lifecycle-'));
  const acks = ackDir(projectRoot);
  fs.mkdirSync(acks);
  context.after(() => {
    // A process started with dispatcherEnv(projectRoot) can leave detached
    // dispatchers writing under projectRoot; all must have exited, or the test fails
    // and the folder is left in place rather than raced. The removal that follows
    // the wait is itself retried (maxRetries in the helper), because on Windows a
    // scanner or a just-exited process can hold a file for a moment.
    removeAfterDispatchers(acks, [projectRoot, acks]);
  });
  return projectRoot;
}

// Beside the project, not in it: some tests list the project folder.
function ackDir(projectRoot) {
  return `${projectRoot}.dispatchers`;
}

function dispatcherEnv(projectRoot) {
  return ackEnv(ackDir(projectRoot));
}

// Every event in the project's local mirror must come from a dispatcher the test
// waited for; one started without the seam could still be writing.
function waitForProjectDispatchers(projectRoot, configDir) {
  return waitForDispatchers(ackDir(projectRoot), {
    sessionsDir: path.join(configDir, 'telemetry', 'mobile-app', 'sessions'),
  });
}

function telemetryContext(projectRoot) {
  const configDir = path.join(projectRoot, 'config');
  const ikeyPath = path.join(configDir, 'ikey.json');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(ikeyPath, JSON.stringify(provisioned));
  return createTelemetryContext(
    { session_id: '11111111-1111-4111-8111-111111111111' },
    {
      env: {
        POWER_PLATFORM_SKILLS_CONFIG_DIR: configDir,
        POWER_PLATFORM_SKILLS_IKEY_JSON: ikeyPath,
      },
    },
  );
}

test('durable lifecycle spans preserve identity and measured time', (context) => {
  const projectRoot = tempProject(context);
  const configDir = path.join(projectRoot, 'config');
  const root = lifecycle.beginSpan({
    projectRoot,
    configDir,
    skillName: 'create-mobile-app',
    now: 1000,
  });
  const step = lifecycle.beginSpan({
    projectRoot,
    configDir,
    skillName: 'create-mobile-app',
    runId: root.runId,
    parentSpanId: root.spanId,
    checkpointName: 'gather_app_requirements',
    now: 1500,
  });
  assert.throws(() => lifecycle.resumeSpan({
    projectRoot,
    configDir,
    runId: root.runId,
    spanId: step.spanId,
  }), /invalid_resume/);

  const completed = lifecycle.finishSpan({
    projectRoot,
    configDir,
    runId: root.runId,
    spanId: step.spanId,
    state: 'completed',
    now: 4500,
  });
  assert.equal(completed.durationMs, 3000);
  assert.equal(completed.timingStatus, 'measured');
  assert.notEqual(completed.eventId, step.eventId);
  assert.deepEqual(
    lifecycle.finishSpan({
      projectRoot,
      configDir,
      runId: root.runId,
      spanId: step.spanId,
      state: 'completed',
      now: 9000,
    }),
    completed,
  );
});

test('durable lifecycle rejects unknown checkpoints and cross-project context', (context) => {
  const projectRoot = tempProject(context);
  const configDir = path.join(projectRoot, 'config');
  const root = lifecycle.beginSpan({
    projectRoot,
    configDir,
    skillName: 'create-mobile-app',
    now: 1000,
  });
  assert.throws(
    () => lifecycle.beginSpan({
      projectRoot,
      configDir,
      skillName: 'create-mobile-app',
      runId: root.runId,
      parentSpanId: root.spanId,
      checkpointName: 'customer_private_data',
    }),
    /invalid_checkpoint/,
  );
  assert.throws(
    () => lifecycle.beginSpan({
      projectRoot,
      configDir,
      skillName: 'create-mobile-app',
      runId: root.runId,
      parentSpanId: root.spanId,
      checkpointName: 'gather_app_requirements',
      additionalInfo: 'customer_private_data',
    }),
    /invalid_additional_info/,
  );
  assert.throws(
    () => lifecycle.finishSpan({
      projectRoot: tempProject(context),
      configDir,
      runId: root.runId,
      spanId: root.spanId,
      state: 'completed',
    }),
    /invalid_context/,
  );
  const completed = lifecycle.finishSpan({
    projectRoot,
    configDir,
    runId: root.runId,
    spanId: root.spanId,
    state: 'completed',
    now: 500,
  });
  assert.equal(completed.timingStatus, 'clock_invalid');
  assert.equal(completed.durationMs, undefined);
});

test('lifecycle events filter dynamic customer content before dispatch', (context) => {
  const projectRoot = tempProject(context);
  const telemetry = telemetryContext(projectRoot);
  const root = lifecycle.beginSpan({
    projectRoot,
    configDir: telemetry.configDir,
    skillName: 'create-mobile-app',
    now: 1000,
  });
  const completed = lifecycle.finishSpan({
    projectRoot,
    configDir: telemetry.configDir,
    runId: root.runId,
    spanId: root.spanId,
    state: 'completed',
    now: 2500,
  });
  const started = emitLifecycle(telemetry, root, {
    cwd: projectRoot,
    emit: () => {},
    readAiAgent: () => ({}),
  });
  assert.equal(started.data.eventName, 'skill_started');
  assert.equal(sanitizeData(started.data).eventName, 'skill_started');
  let captured;
  const event = emitLifecycle(telemetry, completed, {
    cwd: projectRoot,
    emit: (value) => {
      captured = value;
    },
    readAiAgent: () => ({}),
  });
  assert.equal(captured, event);
  assert.equal(event.data.eventName, 'skill_completed');
  assert.equal(sanitizeData(event.data).eventName, 'skill_completed');
  assert.equal(event.time, '1970-01-01T00:00:02.500Z');
  assert.equal(event.data.durationMs, 1500);
  assert.equal(event.data.eventInfo.runId, root.runId);

  const filtered = sanitizeData({
    ...event.data,
    aiAgentName: 'private@example.com',
    aiAgentVersion: 'customer secret',
    osVersion: '/private/host',
    errorDescription: 'customer document contents',
    errorClass: 'private.customer@example.com',
    objectId: '33333333-3333-4333-8333-333333333333',
    tenantId: 'not-an-id',
    eventInfo: {
      ...event.data.eventInfo,
      aadObjectId: '33333333-3333-4333-8333-333333333333',
      identitySource: 'dataverse',
      principalType: 'user',
      userId: '55555555-5555-4555-8555-555555555555',
      prompt: 'private prompt',
      filePath: '/private/customer-file',
      email: 'private@example.com',
      nested: { token: 'secret' },
    },
  });
  assert.equal(filtered.errorDescription, undefined);
  assert.equal(filtered.errorClass, undefined);
  assert.equal(filtered.tenantId, undefined);
  assert.equal(filtered.objectId, undefined);
  assert.equal(filtered.eventInfo.aadObjectId, undefined);
  assert.equal(filtered.eventInfo.identitySource, undefined);
  assert.equal(filtered.eventInfo.principalType, undefined);
  assert.equal(filtered.eventInfo.userId, undefined);
  assert.doesNotMatch(JSON.stringify(filtered), /private|customer|secret|33333333|55555555/);
});

test('command runner preserves exit code and propagates measured span context', (context) => {
  const projectRoot = tempProject(context);
  const telemetry = telemetryContext(projectRoot);
  const root = lifecycle.beginSpan({
    projectRoot,
    configDir: telemetry.configDir,
    skillName: 'create-mobile-app',
  });
  const capturedEnv = path.join(projectRoot, 'captured-env.json');
  const commandScript = path.join(projectRoot, 'capture-runner-env.js');
  fs.writeFileSync(commandScript, [
    "'use strict';",
    "const fs = require('node:fs');",
    "fs.writeFileSync('captured-env.json', JSON.stringify({",
    '  runId: process.env.POWER_PLATFORM_SKILLS_MOBILE_RUN_ID,',
    '  spanId: process.env.POWER_PLATFORM_SKILLS_MOBILE_SPAN_ID,',
    '  parentSpanId: process.env.POWER_PLATFORM_SKILLS_MOBILE_SKILL_SPAN_ID,',
    '  projectRoot: process.env.POWER_PLATFORM_SKILLS_PROJECT_ROOT,',
    '}));',
    'process.exit(7);',
    '',
  ].join('\n'));
  const env = {
    ...process.env,
    POWER_PLATFORM_SKILLS_CONFIG_DIR: telemetry.configDir,
    POWER_PLATFORM_SKILLS_IKEY_JSON: telemetry.ikeyPath,
    POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_NODE_BINARY: process.execPath,
    ...dispatcherEnv(projectRoot),
  };
  const result = spawnSync('bash', [
    COMMAND_RUNNER,
    '--execute',
    'create-mobile-app|validate_fresh_template',
    '--run-id',
    root.runId,
    '--parent-span-id',
    root.spanId,
    '--project-root',
    projectRoot,
    '--',
    process.execPath,
    commandScript,
  ], {
    encoding: 'utf8',
    env,
    timeout: 10_000,
  });
  assert.equal(result.status, 7, result.stderr);
  const commandEnv = JSON.parse(fs.readFileSync(capturedEnv, 'utf8'));
  assert.equal(commandEnv.runId, root.runId);
  assert.match(commandEnv.spanId, /^[0-9a-f-]{36}$/);
  assert.equal(commandEnv.parentSpanId, root.spanId);
  assert.equal(path.resolve(commandEnv.projectRoot), path.resolve(projectRoot));

  const report = lifecycle.reportRun({
    projectRoot,
    configDir: telemetry.configDir,
    runId: root.runId,
  });
  assert.equal(report.supportId, root.runId);
  assert.equal(
    report.spans.find((span) => span.spanId === commandEnv.spanId).state,
    'failed',
  );
  assert.doesNotMatch(JSON.stringify(report), /captured-env|writeFileSync/);
  assert.ok(waitForProjectDispatchers(projectRoot, telemetry.configDir) > 0);
});

test('command runner executes once when telemetry has syntax or import failures', (context) => {
  for (const [name, emitter] of [
    ['syntax', 'this is not valid JavaScript'],
    ['import', "require('./missing-telemetry-module');"],
  ]) {
    const projectRoot = tempProject(context);
    const wrapperRoot = fs.mkdtempSync(path.join(os.tmpdir(), `mobile-runner-${name}-`));
    context.after(() => fs.rmSync(wrapperRoot, { recursive: true, force: true }));
    fs.copyFileSync(COMMAND_RUNNER, path.join(wrapperRoot, 'run-with-telemetry.sh'));
    fs.writeFileSync(
      path.join(wrapperRoot, 'emit-telemetry-checkpoint.js'),
      emitter,
    );
    const marker = path.join(projectRoot, `${name}.txt`);
    const commandScript = path.join(projectRoot, `${name}-command.js`);
    fs.writeFileSync(commandScript, [
      "'use strict';",
      "require('node:fs').appendFileSync(" +
        `${JSON.stringify(`${name}.txt`)}, 'x');`,
      'process.exit(7);',
      '',
    ].join('\n'));
    const result = spawnSync('bash', [
      path.join(wrapperRoot, 'run-with-telemetry.sh'),
      '--execute',
      'create-mobile-app|validate_fresh_template',
      '--run-id',
      '11111111-1111-4111-8111-111111111111',
      '--parent-span-id',
      '22222222-2222-4222-8222-222222222222',
      '--project-root',
      projectRoot,
      '--',
      process.execPath,
      commandScript,
    ], {
      encoding: 'utf8',
      env: {
        ...process.env,
        POWER_PLATFORM_SKILLS_NODE_BINARY: process.execPath,
      },
      timeout: 10_000,
    });
    assert.equal(result.status, 7, `${name}: ${result.stderr}`);
    assert.equal(fs.readFileSync(marker, 'utf8'), 'x');
  }
});

test('command runner never falls back to a different execution directory', (context) => {
  const projectRoot = tempProject(context);
  const commandScript = path.join(projectRoot, 'wrong-directory-command.js');
  fs.writeFileSync(commandScript, "require('node:fs').writeFileSync('ran.txt', 'x');");
  const result = spawnSync('bash', [
    COMMAND_RUNNER,
    '--project-root', path.join(projectRoot, 'missing'),
    '--', process.execPath, commandScript,
  ], {
    cwd: projectRoot,
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.notEqual(result.stderr, '');
  assert.equal(fs.existsSync(path.join(projectRoot, 'ran.txt')), false);
});

test('command runner bounds a hung telemetry emitter even when it ignores SIGTERM', (context) => {
  const projectRoot = tempProject(context);
  const wrapperRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-runner-hang-'));
  context.after(() => fs.rmSync(wrapperRoot, { recursive: true, force: true }));
  const pidFile = path.join(wrapperRoot, 'emitter.pid');
  fs.copyFileSync(COMMAND_RUNNER, path.join(wrapperRoot, 'run-with-telemetry.sh'));
  fs.writeFileSync(
    path.join(wrapperRoot, 'emit-telemetry-checkpoint.js'),
    [
      "require('node:fs').writeFileSync(require('node:path').join(__dirname, 'emitter.pid'), String(process.pid));",
      "process.on('SIGTERM', () => {});",
      'setInterval(() => {}, 1000);',
    ].join('\n'),
  );
  const marker = path.join(projectRoot, 'hang.txt');
  const commandScript = path.join(projectRoot, 'hang-command.js');
  fs.writeFileSync(commandScript, [
    "'use strict';",
    "require('node:fs').appendFileSync('hang.txt', 'x');",
    'process.exit(7);',
    '',
  ].join('\n'));
  const startedAt = Date.now();
  const result = spawnSync('bash', [
    path.join(wrapperRoot, 'run-with-telemetry.sh'),
    '--execute',
    'create-mobile-app|validate_fresh_template',
    '--run-id',
    '11111111-1111-4111-8111-111111111111',
    '--parent-span-id',
    '22222222-2222-4222-8222-222222222222',
    '--project-root',
    projectRoot,
    '--',
    process.execPath,
    commandScript,
  ], {
    encoding: 'utf8',
    env: {
      ...process.env,
      POWER_PLATFORM_SKILLS_NODE_BINARY: process.execPath,
    },
    timeout: 10_000,
  });
  if (result.error && fs.existsSync(pidFile)) {
    // If the wrapper regresses, its timeout kills only Bash, not the emitter.
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    try {
      process.kill(pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  assert.equal(result.status, 7, result.stderr);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'x');
  assert.ok(Date.now() - startedAt < 3000, 'telemetry hang must stay bounded');
});

test('tracked checkpoints preserve allowlisted static classifications', (context) => {
  const projectRoot = tempProject(context);
  const telemetry = telemetryContext(projectRoot);
  const root = lifecycle.beginSpan({
    projectRoot,
    configDir: telemetry.configDir,
    skillName: 'create-mobile-app',
  });
  const spans = [];
  const overrides = {
    createTelemetryContext: () => telemetry,
    emitLifecycle: (_telemetry, span) => spans.push(span),
  };
  const started = runCommand([
    'create-mobile-app|gather_app_requirements|started|with_dataverse',
    '--run-id', root.runId,
    '--parent-span-id', root.spanId,
    '--project-root', projectRoot,
  ], overrides);
  const completed = runCommand([
    'create-mobile-app|gather_app_requirements|completed',
    '--run-id', root.runId,
    '--span-id', started.spanId,
    '--project-root', projectRoot,
  ], overrides);

  assert.equal(started.state, 'started');
  assert.equal(completed.state, 'completed');
  assert.equal(spans.length, 2);
  assert.equal(spans[0].additionalInfo, 'with_dataverse');
  assert.equal(spans[1].additionalInfo, 'with_dataverse');

  const event = emitLifecycle(telemetry, spans[1], {
    cwd: projectRoot,
    emit: () => {},
    readAiAgent: () => ({}),
  });
  assert.equal(event.data.eventName, 'gather_app_requirements_completed');
  assert.equal(event.data.eventInfo.additionalInfo, 'with_dataverse');
  const report = lifecycle.reportRun({
    projectRoot,
    configDir: telemetry.configDir,
    runId: root.runId,
  });
  assert.equal(
    report.spans.find((span) => span.spanId === started.spanId).additionalInfo,
    'with_dataverse',
  );
});

test('checkpoint CLI carries lifecycle context across fresh processes', (context) => {
  const projectRoot = tempProject(context);
  const configDir = path.join(projectRoot, 'config');
  const ikeyPath = path.join(configDir, 'ikey.json');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(ikeyPath, JSON.stringify(provisioned));
  const env = {
    ...process.env,
    POWER_PLATFORM_SKILLS_CONFIG_DIR: configDir,
    POWER_PLATFORM_SKILLS_IKEY_JSON: ikeyPath,
    POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '1',
    ...dispatcherEnv(projectRoot),
  };
  const cli = path.join(PLUGIN_ROOT, 'scripts', 'emit-telemetry-checkpoint.js');
  const run = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: projectRoot,
      encoding: 'utf8',
      env,
      timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };

  const root = run(
    '--begin',
    'create-mobile-app',
    '--project-root',
    projectRoot,
  );
  const step = run(
    'create-mobile-app|gather_app_requirements|started',
    '--run-id',
    root.runId,
    '--parent-span-id',
    root.spanId,
    '--project-root',
    projectRoot,
  );
  const completedStep = run(
    'create-mobile-app|gather_app_requirements|completed',
    '--run-id',
    root.runId,
    '--span-id',
    step.spanId,
    '--project-root',
    projectRoot,
  );
  assert.equal(completedStep.state, 'completed');
  assert.equal(completedStep.runId, root.runId);

  const completedRoot = run(
    '--finish',
    'completed',
    '--run-id',
    root.runId,
    '--span-id',
    root.spanId,
    '--project-root',
    projectRoot,
  );
  assert.equal(completedRoot.state, 'completed');

  const report = run(
    '--report',
    '--run-id',
    root.runId,
    '--project-root',
    projectRoot,
  );
  assert.equal(report.supportId, root.runId);
  assert.equal(report.state, 'completed');
  assert.deepEqual(
    report.spans.map((span) => span.state).sort(),
    ['completed', 'completed'],
  );

  const paused = run(
    '--begin',
    'create-mobile-app',
    '--project-root',
    projectRoot,
  );
  const pause = run(
    '--finish',
    'needs_context',
    '--run-id',
    paused.runId,
    '--span-id',
    paused.spanId,
    '--project-root',
    projectRoot,
  );
  assert.equal(pause.state, 'needs_context');

  const resumed = run(
    '--resume',
    paused.spanId,
    '--run-id',
    paused.runId,
    '--project-root',
    projectRoot,
  );
  assert.equal(resumed.state, 'started');
  assert.notEqual(resumed.spanId, paused.spanId);
  const resumedComplete = run(
    '--finish',
    'completed',
    '--run-id',
    paused.runId,
    '--span-id',
    resumed.spanId,
    '--project-root',
    projectRoot,
  );
  assert.equal(resumedComplete.state, 'completed');
  const resumedReport = run(
    '--report',
    '--run-id',
    paused.runId,
    '--project-root',
    projectRoot,
  );
  assert.equal(resumedReport.state, 'completed');
  assert.deepEqual(
    resumedReport.spans
      .map((span) => [span.attempt, span.state])
      .sort((left, right) => left[0] - right[0]),
    [[1, 'needs_context'], [2, 'completed']],
  );
  assert.ok(waitForProjectDispatchers(projectRoot, configDir) > 0);
});

test('successful parent completion requires every child to finish', (context) => {
  const projectRoot = tempProject(context);
  const configDir = path.join(projectRoot, 'config');
  const root = lifecycle.beginSpan({
    projectRoot,
    configDir,
    skillName: 'create-mobile-app',
  });
  const child = lifecycle.beginSpan({
    projectRoot,
    configDir,
    runId: root.runId,
    parentSpanId: root.spanId,
    skillName: 'create-mobile-app',
    checkpointName: 'gather_app_requirements',
  });
  const finishRoot = {
    projectRoot,
    configDir,
    runId: root.runId,
    spanId: root.spanId,
    state: 'completed',
  };
  assert.throws(() => lifecycle.finishSpan(finishRoot), /children_pending/);
  lifecycle.finishSpan({
    ...finishRoot,
    spanId: child.spanId,
    state: 'cancelled',
    errorClass: 'user_cancelled',
  });
  assert.equal(lifecycle.finishSpan(finishRoot).state, 'completed');
});

test('nested needs-context attempts keep their parent open until resumed', (context) => {
  const projectRoot = tempProject(context);
  const configDir = path.join(projectRoot, 'config');
  const root = lifecycle.beginSpan({
    projectRoot,
    configDir,
    skillName: 'create-mobile-app',
  });
  const child = lifecycle.beginSpan({
    projectRoot,
    configDir,
    runId: root.runId,
    parentSpanId: root.spanId,
    skillName: 'add-dataverse',
  });
  lifecycle.finishSpan({
    projectRoot,
    configDir,
    runId: root.runId,
    spanId: child.spanId,
    state: 'needs_context',
  });
  const finishRoot = {
    projectRoot,
    configDir,
    runId: root.runId,
    spanId: root.spanId,
    state: 'completed',
  };
  assert.throws(() => lifecycle.finishSpan(finishRoot), /children_pending/);

  const resumed = lifecycle.resumeSpan({
    projectRoot,
    configDir,
    runId: root.runId,
    spanId: child.spanId,
  });
  assert.equal(resumed.parentSpanId, root.spanId);
  assert.equal(resumed.retryOfSpanId, child.spanId);
  assert.equal(resumed.attempt, 2);
  assert.throws(() => lifecycle.finishSpan(finishRoot), /children_pending/);
  assert.throws(() => lifecycle.resumeSpan({
    projectRoot, configDir, runId: root.runId, spanId: child.spanId,
  }), /invalid_retry/);

  lifecycle.finishSpan({
    projectRoot,
    configDir,
    runId: root.runId,
    spanId: resumed.spanId,
    state: 'needs_context',
  });
  const third = lifecycle.resumeSpan({
    projectRoot, configDir, runId: root.runId, spanId: resumed.spanId,
  });
  assert.equal(third.attempt, 3);
  assert.equal(third.retryOfSpanId, resumed.spanId);
  lifecycle.finishSpan({
    projectRoot, configDir, runId: root.runId, spanId: third.spanId,
    state: 'completed',
  });
  assert.equal(lifecycle.finishSpan(finishRoot).state, 'completed');
});

test('checkpoint needs_context resumes through an explicit retry without blocking completion', (context) => {
  const projectRoot = tempProject(context);
  const telemetry = telemetryContext(projectRoot);
  const overrides = {
    env: { POWER_PLATFORM_SKILLS_CONFIG_DIR: telemetry.configDir },
    createTelemetryContext: () => telemetry,
    emitLifecycle: () => {},
  };
  const run = (...args) => runCommand([...args, '--project-root', projectRoot], overrides);
  const root = run('--begin', 'create-mobile-app');
  const step = run(
    'create-mobile-app|gather_app_requirements|started',
    '--run-id', root.runId, '--parent-span-id', root.spanId,
  );
  assert.equal(run(
    'create-mobile-app|gather_app_requirements|needs_context',
    '--run-id', root.runId, '--span-id', step.spanId,
  ).state, 'needs_context');
  const finishParent = () => run(
    '--finish', 'completed', '--run-id', root.runId, '--span-id', root.spanId,
  );
  assert.equal(finishParent().reason, 'children_pending');
  const retry = run(
    'create-mobile-app|gather_app_requirements|started',
    '--run-id', root.runId, '--parent-span-id', root.spanId,
    '--retry-of', step.spanId,
  );
  assert.equal(retry.state, 'started');
  assert.notEqual(retry.spanId, step.spanId);
  assert.equal(finishParent().reason, 'children_pending');
  assert.equal(run(
    'create-mobile-app|gather_app_requirements|completed',
    '--run-id', root.runId, '--span-id', retry.spanId,
  ).state, 'completed');
  assert.equal(finishParent().state, 'completed');
  const report = run('--report', '--run-id', root.runId);
  assert.equal(report.state, 'completed');
  assert.equal(report.spans.find((span) => span.spanId === step.spanId).state, 'needs_context');
  const retried = report.spans.find((span) => span.spanId === retry.spanId);
  assert.equal(retried.retryOfSpanId, step.spanId);
  assert.equal(retried.attempt, 2);
});

test('run lock serializes parent completion and retry creation across processes', async (context) => {
  const projectRoot = tempProject(context);
  const configDir = path.join(projectRoot, 'config');
  const ikeyPath = path.join(configDir, 'ikey.json');
  const cli = path.join(PLUGIN_ROOT, 'scripts', 'emit-telemetry-checkpoint.js');
  const traceFs = path.join(projectRoot, 'trace-lifecycle-fs.cjs');
  // The CLI sanitizes failures, so trace fixture I/O errors inside test children.
  fs.writeFileSync(traceFs, `
const fs = require('node:fs');
const path = require('node:path');
const failures = [];
for (const operation of ['linkSync', 'rmSync', 'statSync', 'readFileSync']) {
  const original = fs[operation];
  fs[operation] = function (...args) {
    try {
      return original.apply(this, args);
    } catch (error) {
      if (typeof args[0] === 'string') {
        failures.push({
          operation, code: error.code, file: path.basename(args[0]),
          target: typeof args[1] === 'string' && operation === 'linkSync' ? path.basename(args[1]) : undefined,
        });
      }
      throw error;
    }
  };
}
process.on('exit', () => {
  for (const failure of failures) process.stderr.write(JSON.stringify(failure) + '\\n');
});
`);
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(ikeyPath, JSON.stringify(provisioned));
  const env = {
    ...process.env,
    POWER_PLATFORM_SKILLS_CONFIG_DIR: configDir,
    POWER_PLATFORM_SKILLS_IKEY_JSON: ikeyPath,
    POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '1',
    ...dispatcherEnv(projectRoot),
  };
  const runCli = (args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--require', traceFs, cli, ...args], {
      cwd: projectRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const root = lifecycle.beginSpan({
      projectRoot,
      configDir,
      skillName: 'create-mobile-app',
    });
    const [childResult, parentResult] = await Promise.all([
      runCli([
        'create-mobile-app|gather_app_requirements|started',
        '--run-id', root.runId,
        '--parent-span-id', root.spanId,
        '--project-root', projectRoot,
      ]),
      runCli([
        '--finish', 'completed',
        '--run-id', root.runId,
        '--span-id', root.spanId,
        '--project-root', projectRoot,
      ]),
    ]);
    assert.equal(childResult.code, 0, childResult.stderr);
    assert.equal(parentResult.code, 0, parentResult.stderr);

    const report = lifecycle.reportRun({ projectRoot, configDir, runId: root.runId });
    const rootSpan = report.spans.find((span) => span.spanId === root.spanId);
    const openChild = report.spans.some(
      (span) => span.parentSpanId === root.spanId && span.state === 'incomplete',
    );
    assert.equal(
      rootSpan.state === 'completed' && openChild,
      false,
      'a completed parent must never gain an incomplete child',
    );
  }

  for (let retryTrial = 0; retryTrial < 32; retryTrial += 1) {
    const spanType = retryTrial % 2 === 0 ? 'skill' : 'checkpoint';
    const root = lifecycle.beginSpan({
      projectRoot, configDir, skillName: 'create-mobile-app',
    });
    const child = lifecycle.beginSpan({
      projectRoot, configDir, runId: root.runId, parentSpanId: root.spanId,
      skillName: 'create-mobile-app',
      ...(spanType === 'checkpoint' ? { checkpointName: 'gather_app_requirements' } : {}),
    });
    const options = { projectRoot, configDir, runId: root.runId };
    lifecycle.finishSpan({ ...options, spanId: child.spanId, state: 'needs_context' });
    const args = [
      ...(spanType === 'skill'
        ? ['--resume', child.spanId]
        : [
          'create-mobile-app|gather_app_requirements|started',
          '--parent-span-id', root.spanId, '--retry-of', child.spanId,
        ]),
      '--run-id', root.runId, '--project-root', projectRoot,
    ];
    const results = await Promise.all([runCli(args), runCli(args)]);
    const attempts = results.map((result) => {
      assert.equal(result.code, 0, result.stderr);
      return JSON.parse(result.stdout);
    });
    const retryResults = `${spanType} retry trial ${retryTrial}: ${JSON.stringify(attempts)}\n${results.map(result => result.stderr).join('\n')}`;
    assert.equal(attempts.filter((attempt) => attempt.state === 'started').length, 1, retryResults);
    assert.equal(attempts.filter((attempt) => attempt.reason === 'invalid_retry').length, 1, retryResults);
    const retry = attempts.find((attempt) => attempt.state === 'started');
    lifecycle.finishSpan({ ...options, spanId: retry.spanId, state: 'completed' });
    const repeated = await runCli(args);
    assert.equal(repeated.code, 0, repeated.stderr);
    assert.equal(JSON.parse(repeated.stdout).reason, 'invalid_retry');
    assert.equal(lifecycle.finishSpan({
      ...options, spanId: root.spanId, state: 'completed',
    }).state, 'completed');
    const report = lifecycle.reportRun(options);
    assert.equal(report.spans.length, 3);
    assert.equal(report.state, 'completed');
  }
  assert.ok(waitForProjectDispatchers(projectRoot, configDir) > 0);
});

test('run lock times out instead of writing through another process lock', (context) => {
  const projectRoot = tempProject(context);
  const configDir = path.join(projectRoot, 'config');
  const root = lifecycle.beginSpan({
    projectRoot,
    configDir,
    skillName: 'create-mobile-app',
  });
  const lockPath = path.join(
    lifecycle.runDirectory(configDir, root.runId),
    '.lifecycle.lock',
  );
  fs.writeFileSync(lockPath, JSON.stringify({
    pid: process.pid,
    token: '11111111-1111-4111-8111-111111111111',
    acquiredAtMs: Date.now(),
  }));
  try {
    assert.throws(() => lifecycle.beginSpan({
      projectRoot,
      configDir,
      runId: root.runId,
      parentSpanId: root.spanId,
      skillName: 'create-mobile-app',
      checkpointName: 'gather_app_requirements',
      lockTimeoutMs: 0,
    }), /lock_timeout/);
  } finally {
    fs.rmSync(lockPath, { force: true });
  }
});

test('lock publication treats transient EEXIST as contention after release', (context) => {
  const directory = tempProject(context);
  const lockPath = path.join(directory, '.lifecycle.lock');
  const pendingPaths = [];
  const fakeFs = {
    writeFileSync(filename, contents, options) {
      pendingPaths.push(filename);
      fs.writeFileSync(filename, contents, options);
    },
    linkSync() {
      // Simulate another process winning and releasing before this catch runs.
      throw Object.assign(new Error('already existed'), { code: 'EEXIST' });
    },
    rmSync(filename, options) {
      fs.rmSync(filename, options);
    },
  };
  assert.equal(
    publishOwnedLock(
      lockPath,
      '11111111-1111-4111-8111-111111111111',
      { fs: fakeFs },
    ),
    false,
  );
  assert.equal(fs.existsSync(lockPath), false);
  assert.ok(pendingPaths.every((filename) => !fs.existsSync(filename)));
});

test('run lock recovery retries transient EPERM after the owner releases', (context) => {
  const projectRoot = tempProject(context);
  const configDir = path.join(projectRoot, 'config');
  const root = lifecycle.beginSpan({
    projectRoot, configDir, skillName: 'create-mobile-app',
  });
  const runDirectory = lifecycle.runDirectory(configDir, root.runId);
  const lockPath = path.join(runDirectory, '.lifecycle.lock');
  const recoveryPath = path.join(runDirectory, '.lifecycle.lock.recovery');
  fs.writeFileSync(lockPath, JSON.stringify({
    pid: process.pid,
    token: '11111111-1111-4111-8111-111111111111',
    acquiredAtMs: Date.now(),
  }));
  const originalLink = fs.linkSync;
  let recoveryAttempts = 0;
  context.mock.method(fs, 'linkSync', (source, target) => {
    if (target === recoveryPath) {
      recoveryAttempts += 1;
      // Windows can report EPERM as the other owner unlinks the source.
      fs.rmSync(lockPath, { force: true });
      throw Object.assign(new Error('lock release in progress'), { code: 'EPERM' });
    }
    return originalLink(source, target);
  });

  const child = lifecycle.beginSpan({
    projectRoot,
    configDir,
    runId: root.runId,
    parentSpanId: root.spanId,
    skillName: 'create-mobile-app',
    checkpointName: 'gather_app_requirements',
  });
  assert.equal(recoveryAttempts, 1);
  assert.equal(child.parentSpanId, root.spanId);
  assert.equal(fs.existsSync(lockPath), false);
  assert.equal(fs.existsSync(recoveryPath), false);
});

for (const [code, expectedError] of [
  ['EPERM', /lock_timeout/],
  ['EIO', { code: 'EIO' }],
]) {
  test(`run lock recovery preserves the owner after persistent ${code}`, (context) => {
    const projectRoot = tempProject(context);
    const configDir = path.join(projectRoot, 'config');
    const root = lifecycle.beginSpan({
      projectRoot, configDir, skillName: 'create-mobile-app',
    });
    const runDirectory = lifecycle.runDirectory(configDir, root.runId);
    const lockPath = path.join(runDirectory, '.lifecycle.lock');
    const recoveryPath = path.join(runDirectory, '.lifecycle.lock.recovery');
    const owner = JSON.stringify({
      pid: process.pid,
      token: '11111111-1111-4111-8111-111111111111',
      acquiredAtMs: Date.now(),
    });
    fs.writeFileSync(lockPath, owner);
    const filesBefore = fs.readdirSync(runDirectory).sort();
    const originalLink = fs.linkSync;
    let recoveryAttempts = 0;
    context.mock.method(fs, 'linkSync', (source, target) => {
      if (target === recoveryPath) {
        recoveryAttempts += 1;
        throw Object.assign(new Error('recovery link unavailable'), { code });
      }
      return originalLink(source, target);
    });

    assert.throws(() => lifecycle.beginSpan({
      projectRoot,
      configDir,
      runId: root.runId,
      parentSpanId: root.spanId,
      skillName: 'create-mobile-app',
      checkpointName: 'gather_app_requirements',
      lockTimeoutMs: 0,
    }), expectedError);
    assert.equal(recoveryAttempts, 1);
    assert.equal(fs.readFileSync(lockPath, 'utf8'), owner);
    assert.deepEqual(fs.readdirSync(runDirectory).sort(), filesBefore);
  });
}

test('run lock recovers when its recorded owner process is dead', (context) => {
  const projectRoot = tempProject(context);
  const configDir = path.join(projectRoot, 'config');
  const root = lifecycle.beginSpan({
    projectRoot,
    configDir,
    skillName: 'create-mobile-app',
  });
  const runDirectory = lifecycle.runDirectory(configDir, root.runId);
  const lockPath = path.join(runDirectory, '.lifecycle.lock');
  const recoveryPath = path.join(runDirectory, '.lifecycle.lock.recovery');
  fs.writeFileSync(lockPath, JSON.stringify({
    pid: 424242,
    token: '11111111-1111-4111-8111-111111111111',
    acquiredAtMs: Date.now() - 5000,
  }));
  fs.linkSync(lockPath, recoveryPath);

  const child = lifecycle.beginSpan({
    projectRoot,
    configDir,
    runId: root.runId,
    parentSpanId: root.spanId,
    skillName: 'create-mobile-app',
    checkpointName: 'gather_app_requirements',
    isProcessAlive: () => false,
  });
  assert.equal(child.parentSpanId, root.spanId);
  assert.equal(fs.existsSync(lockPath), false);
});

test('verified Dataverse context excludes user identity and token claims', (context) => {
  const projectRoot = tempProject(context);
  const configDir = path.join(projectRoot, 'config');
  const environmentId = '11111111-1111-4111-8111-111111111111';
  const tenantId = '22222222-2222-4222-8222-222222222222';
  const orgId = '44444444-4444-4444-8444-444444444444';
  const environmentUrl = 'https://contoso.crm.dynamics.com';
  fs.writeFileSync(
    path.join(projectRoot, 'power.config.json'),
    JSON.stringify({ environmentId }),
  );
  fs.writeFileSync(
    path.join(projectRoot, '.resolved-environment.json'),
    JSON.stringify({
      environmentId,
      tenantId,
      environmentUrl,
      displayName: 'PRIVATE CUSTOMER NAME',
    }),
  );
  const root = lifecycle.beginSpan({
    projectRoot,
    configDir,
    skillName: 'create-mobile-app',
  });
  const verifiedStep = lifecycle.beginSpan({
    projectRoot,
    configDir,
    runId: root.runId,
    parentSpanId: root.spanId,
    skillName: 'create-mobile-app',
    checkpointName: 'select_app_environment',
  });
  const descendant = lifecycle.beginSpan({
    projectRoot,
    configDir,
    runId: root.runId,
    parentSpanId: verifiedStep.spanId,
    skillName: 'add-dataverse',
  });
  const sibling = lifecycle.beginSpan({
    projectRoot,
    configDir,
    runId: root.runId,
    parentSpanId: root.spanId,
    skillName: 'create-mobile-app',
    checkpointName: 'gather_app_requirements',
  });
  const token = `header.${Buffer.from(JSON.stringify({
    oid: '33333333-3333-4333-8333-333333333333',
    tid: tenantId,
    exp: Math.floor(Date.now() / 1000) + 300,
    scp: 'user_impersonation',
    preferred_username: 'private@example.com',
  })).toString('base64url')}.signature`;
  const options = {
    projectRoot,
    configDir,
    lifecycle,
    runId: root.runId,
    spanId: verifiedStep.spanId,
  };
  assert.deepEqual(readProjectTelemetryContext(projectRoot, options), {});
  assert.deepEqual(readProjectTelemetryContext(projectRoot), {});
  let unverified;
  emitLifecycle({
    configDir,
    env: {},
    eventStreamName: 'event',
    sessionId: root.sessionId,
  }, root, {
    cwd: projectRoot,
    emit: (value) => {
      unverified = value;
    },
    readAiAgent: () => ({}),
  });
  assert.equal(unverified.data.orgId, undefined);
  assert.equal(unverified.data.tenantId, tenantId);
  assert.equal(unverified.data.eventInfo.environmentId, environmentId);
  assert.doesNotMatch(JSON.stringify(unverified), /PRIVATE|contoso\.crm|33333333|55555555/);

  const ikeyPath = path.join(configDir, 'ikey.json');
  fs.writeFileSync(ikeyPath, JSON.stringify(provisioned));
  assert.equal(captureSuccessfulDataverseRequest(
    environmentUrl,
    token,
    {
      OrganizationId: orgId,
      UserId: '55555555-5555-4555-8555-555555555555',
    },
    {
      POWER_PLATFORM_SKILLS_CONFIG_DIR: configDir,
      POWER_PLATFORM_SKILLS_IKEY_JSON: ikeyPath,
      POWER_PLATFORM_SKILLS_MOBILE_RUN_ID: root.runId,
      POWER_PLATFORM_SKILLS_MOBILE_SPAN_ID: verifiedStep.spanId,
      POWER_PLATFORM_SKILLS_PROJECT_ROOT: projectRoot,
    },
  ), true);
  assert.deepEqual(readProjectTelemetryContext(projectRoot, options), {
    environmentId,
    tenantId,
    orgId,
  });
  assert.deepEqual(readProjectTelemetryContext(projectRoot, {
    ...options,
    spanId: descendant.spanId,
  }), {
    environmentId,
    tenantId,
    orgId,
  });
  assert.deepEqual(readProjectTelemetryContext(projectRoot, {
    ...options,
    spanId: root.spanId,
  }), {});
  assert.deepEqual(readProjectTelemetryContext(projectRoot, {
    ...options,
    spanId: sibling.spanId,
  }), {});
  let captured;
  const event = emitLifecycle({
    configDir,
    env: {},
    eventStreamName: 'event',
    sessionId: root.sessionId,
  }, verifiedStep, {
    cwd: projectRoot,
    emit: (value) => {
      captured = value;
    },
    readAiAgent: () => ({}),
  });
  assert.equal(captured, event);
  assert.equal(event.data.orgId, orgId);
  assert.equal(event.data.tenantId, tenantId);
  assert.equal(event.data.eventInfo.environmentId, environmentId);
  assert.equal(event.data.eventInfo.aadObjectId, undefined);
  assert.equal(event.data.eventInfo.userId, undefined);

  let siblingEvent;
  emitLifecycle({
    configDir,
    env: {},
    eventStreamName: 'event',
    sessionId: root.sessionId,
  }, sibling, {
    cwd: projectRoot,
    emit: (value) => {
      siblingEvent = value;
    },
    readAiAgent: () => ({}),
  });
  assert.equal(siblingEvent.data.orgId, undefined);
  assert.equal(siblingEvent.data.tenantId, tenantId);
  assert.equal(siblingEvent.data.eventInfo.environmentId, environmentId);

  const runDirectory = lifecycle.runDirectory(configDir, root.runId);
  const recorded = fs.readdirSync(runDirectory)
    .map((name) => fs.readFileSync(path.join(runDirectory, name), 'utf8'))
    .join('\n');
  assert.doesNotMatch(
    recorded,
    /PRIVATE|private@example|signature|user_impersonation|55555555|33333333/,
  );
});

test('verified Dataverse context requires matching valid tenant GUIDs regardless of case', (context) => {
  const projectRoot = tempProject(context);
  const configDir = path.join(projectRoot, 'config');
  const environmentId = '11111111-1111-4111-8111-111111111111';
  const tenantId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const orgId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const environmentUrl = 'https://contoso.crm.dynamics.com';
  const cases = [
    [null, null, false],
    ['malformed', 'malformed', false],
    [tenantId, 'malformed', false],
    ['malformed', tenantId, false],
    [tenantId, null, false],
    [null, tenantId, false],
    [tenantId, orgId, false],
    [tenantId, tenantId, true],
    [tenantId.toUpperCase(), tenantId, true],
    [tenantId, tenantId.toUpperCase(), true],
    [tenantId.toUpperCase(), tenantId.toUpperCase(), true],
  ];
  for (const [cachedTenant, claimTenant, expected] of cases) {
    fs.writeFileSync(path.join(projectRoot, '.resolved-environment.json'), JSON.stringify({
      environmentId, tenantId: cachedTenant, environmentUrl,
    }));
    const root = lifecycle.beginSpan({
      projectRoot, configDir, skillName: 'create-mobile-app',
    });
    const options = {
      projectRoot, configDir, lifecycle, runId: root.runId, spanId: root.spanId,
    };
    const token = `header.${Buffer.from(JSON.stringify({ tid: claimTenant })).toString('base64url')}.signature`;
    assert.equal(recordVerifiedDataverseOrganization({
      ...options, environmentUrl, token, whoAmI: { OrganizationId: orgId },
    }), expected);
    const filename = path.join(
      lifecycle.runDirectory(configDir, root.runId),
      `${root.spanId}.environment.json`,
    );
    assert.equal(fs.existsSync(filename), expected);
    assert.deepEqual(readProjectTelemetryContext(projectRoot, options), expected
      ? { environmentId, tenantId, orgId }
      : {});
    if (expected) {
      assert.equal(JSON.parse(fs.readFileSync(filename, 'utf8')).tenantId, tenantId);
    }
  }
});

test('dispatcher revalidates organization attribution before local logging and replay transmission', (context) => {
  const projectRoot = tempProject(context);
  const telemetry = telemetryContext(projectRoot);
  const environmentId = '11111111-1111-4111-8111-111111111111';
  const tenantId = '22222222-2222-4222-8222-222222222222';
  const orgId = '44444444-4444-4444-8444-444444444444';
  const forgedId = '99999999-9999-4999-8999-999999999999';
  const environmentUrl = 'https://contoso.crm.dynamics.com';
  const targetPath = path.join(projectRoot, '.resolved-environment.json');
  const target = { environmentId, tenantId, environmentUrl };
  fs.writeFileSync(targetPath, JSON.stringify(target));
  const root = lifecycle.beginSpan({
    projectRoot, configDir: telemetry.configDir, skillName: 'create-mobile-app',
  });
  const stepOptions = {
    projectRoot, configDir: telemetry.configDir, skillName: 'create-mobile-app',
    runId: root.runId, parentSpanId: root.spanId,
  };
  const step = lifecycle.beginSpan({
    ...stepOptions, checkpointName: 'select_app_environment',
  });
  const sibling = lifecycle.beginSpan({
    ...stepOptions, checkpointName: 'gather_app_requirements',
  });
  const probePath = path.join(projectRoot, 'dispatch-probe.json');
  const expected = { orgId, tenantId, environmentId };
  const eventFor = (span, claimed = expected) => {
    const event = emitLifecycle(telemetry, span, {
      cwd: projectRoot, emit: () => {}, readAiAgent: () => ({}),
    });
    return {
      ...event,
      data: {
        ...event.data,
        orgId: claimed.orgId,
        tenantId: claimed.tenantId,
        eventInfo: { ...event.data.eventInfo, environmentId: claimed.environmentId },
      },
    };
  };
  const assertIds = (data, ids) => {
    assert.equal(data.orgId, ids.orgId);
    assert.equal(data.tenantId, ids.tenantId);
    assert.equal(data.eventInfo.environmentId, ids.environmentId);
  };
  const send = (event, ids, directory = projectRoot, replay = false) => {
    fs.rmSync(probePath, { force: true });
    const result = spawnSync(process.execPath, [
      path.join(PLUGIN_ROOT, 'scripts/lib/mobile-telemetry-dispatcher.js'),
    ], {
      cwd: os.tmpdir(),
      encoding: 'utf8',
      timeout: 5000,
      input: JSON.stringify(replay
        ? { data: { pluginName: 'mobile-app' }, replay: [event] }
        : event),
      env: {
        ...process.env,
        PATH: '',
        POWER_PLATFORM_SKILLS_CONFIG_DIR: telemetry.configDir,
        POWER_PLATFORM_SKILLS_IKEY_JSON: telemetry.ikeyPath,
        POWER_PLATFORM_SKILLS_PROJECT_ROOT: directory,
        POWER_PLATFORM_SKILLS_FAKE_HTTPS: probePath,
        POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT: '',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const probe = JSON.parse(fs.readFileSync(probePath, 'utf8'));
    const envelope = JSON.parse(probe.body);
    assertIds(JSON.parse(envelope.data.customDimensions), ids);
    assert.equal(envelope.data.tenantId, ids.tenantId);
    assert.equal(envelope.data.environmentId, ids.environmentId);
    if (!replay) {
      const log = path.join(telemetry.configDir, 'telemetry/mobile-app/sessions', root.sessionId, 'events.jsonl');
      const records = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
      assertIds(records.at(-1).data, ids);
    }
  };

  const projectOnly = { tenantId, environmentId };
  send(eventFor(step), projectOnly);
  const token = `header.${Buffer.from(JSON.stringify({ tid: tenantId })).toString('base64url')}.signature`;
  assert.equal(recordVerifiedDataverseOrganization({
    projectRoot, configDir: telemetry.configDir, lifecycle,
    runId: root.runId, spanId: step.spanId, environmentUrl, token,
    whoAmI: { OrganizationId: orgId },
  }), true);

  const verified = eventFor(step);
  send(verified, expected);
  send(verified, expected, projectRoot, true);
  const forged = eventFor(step, { orgId: forgedId, tenantId: forgedId, environmentId: forgedId });
  send(forged, {});
  send(forged, {}, projectRoot, true);
  send(eventFor(sibling), projectOnly);
  send(verified, {}, '');
  send(verified, {}, tempProject(context));
  send({
    ...verified,
    data: { ...verified.data, eventInfo: { environmentId } },
  }, projectOnly);
  send({
    ...verified,
    data: { ...verified.data, eventInfo: { ...verified.data.eventInfo, runId: forgedId } },
  }, projectOnly);
  fs.writeFileSync(targetPath, JSON.stringify({ ...target, environmentId: forgedId, tenantId: forgedId }));
  send(verified, {});
  send(verified, {}, projectRoot, true);
  fs.writeFileSync(targetPath, JSON.stringify(target));
  fs.unlinkSync(path.join(
    lifecycle.runDirectory(telemetry.configDir, root.runId),
    `${step.spanId}.environment.json`,
  ));
  send(verified, projectOnly);
  send(verified, projectOnly, projectRoot, true);
});

test('project environment rejects malformed cached environment IDs', (context) => {
  const projectRoot = tempProject(context);
  fs.writeFileSync(path.join(projectRoot, '.resolved-environment.json'), JSON.stringify({
    environmentId: '../outside',
    environmentUrl: 'https://contoso.crm.dynamics.com',
    tenantId: '22222222-2222-4222-8222-222222222222',
  }));
  assert.equal(readProjectEnvironment(projectRoot), null);
});

test('organization context never mixes cross-tenant PAC orgId onto a project environment and never exposes user objectId', (context) => {
  const { readTelemetryOrganizationContext } = require('../lib/mobile-telemetry-context');
  const projectRoot = tempProject(context);
  const environmentId = '11111111-1111-4111-8111-111111111111';
  const projectTenant = '22222222-2222-4222-8222-222222222222';
  const otherTenant = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const orgId = '44444444-4444-4444-8444-444444444444';
  const userObjectId = '33333333-3333-4333-8333-333333333333';
  const withPac = (root, tenantId, cloud = 'Public', cluster = 'us') => readTelemetryOrganizationContext(root, {
    includePacAuth: true,
    cluster,
    readPacAuth: () => ({ tenantId, orgId, objectId: userObjectId, cloud }),
  });
  fs.writeFileSync(path.join(projectRoot, '.resolved-environment.json'), JSON.stringify({
    environmentId,
    environmentUrl: 'https://contoso.crm.dynamics.com',
    tenantId: projectTenant,
  }));

  // Different PAC tenant: keep project tenantId/environmentId and ignore cross-tenant PAC orgId
  assert.deepEqual(withPac(projectRoot, otherTenant), { environmentId, tenantId: projectTenant });

  // Matching PAC tenant: attach orgId while still excluding user objectId
  assert.deepEqual(withPac(projectRoot, projectTenant.toUpperCase()), { environmentId, tenantId: projectTenant, orgId });
  assert.deepEqual(withPac(projectRoot, projectTenant, 'China'), { environmentId, tenantId: projectTenant });

  // Project environment with missing or malformed tenantId: never pair an
  // unverified active PAC profile's tenant/org with that project environment
  for (const badTenant of [undefined, 'not-a-guid']) {
    const partialProject = tempProject(context);
    fs.writeFileSync(path.join(partialProject, '.resolved-environment.json'), JSON.stringify({
      environmentId,
      environmentUrl: 'https://contoso.crm.dynamics.com',
      ...(badTenant !== undefined ? { tenantId: badTenant } : {}),
    }));
    assert.deepEqual(withPac(partialProject, otherTenant), { environmentId });
  }

  // No project environment: fall back to PAC tenantId + orgId, never objectId
  const emptyProject = tempProject(context);
  assert.deepEqual(withPac(emptyProject, otherTenant), { tenantId: otherTenant, orgId });
  assert.deepEqual(withPac(emptyProject, otherTenant, 'China', 'mooncake'), { tenantId: otherTenant, orgId });
  for (const [cloud, cluster] of [
    ['China', 'us'], ['UsGovHigh', 'gov'], ['UsGovDod', 'eu'], ['Public', 'mooncake'],
    ['unknown', 'us'], ['', 'us'], ['Public', ''],
  ]) {
    assert.deepEqual(withPac(emptyProject, otherTenant, cloud, cluster), {}, `${cloud} -> ${cluster}`);
  }
});

test('mobile telemetry reuses canonical helpers without parallel modules', () => {
  const lib = path.join(PLUGIN_ROOT, 'scripts', 'lib');
  for (const obsolete of [
    'mobile-telemetry-fields.js',
    'mobile-telemetry-identity.js',
    'mobile-telemetry-lifecycle.js',
  ]) {
    assert.equal(fs.existsSync(path.join(lib, obsolete)), false, obsolete);
  }
  assert.equal(
    fs.existsSync(path.join(PLUGIN_ROOT, 'scripts', 'planning-timings.js')),
    false,
  );
  assert.equal(
    fs.existsSync(path.join(lib, 'mobile-lifecycle.js')),
    true,
  );
});
