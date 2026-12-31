'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createHookRuntime } = require('./helpers/hook-runtime');
const { loadTypescriptExample, typescriptBlock, typescriptSkipReason } = require('./helpers/typescript-example');

const example = typescriptBlock(
  path.resolve(__dirname, '../../skills/add-native/add-push-notifications/SKILL.md'),
  'src/native/pushNotifications.ts',
);

const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};
const count = (calls, name) => calls.filter((call) => call === name).length;
const topicCalls = (calls) => calls.filter((call) => /^(un)?subscribe:/.test(call));

/**
 * A fresh instance of the example. `apps` is what Firebase's getApps() returns: none while push
 * notifications are off for the wrap or the Firebase files are still placeholders.
 */
function scenario({
  os = 'android',
  apps = [{}],
  appModuleMissing = false,
  notificationsMissing = false,
  granted = true,
  deviceRegistered = true,
  tokenFailures = 0,
  subscribeError,
  unsubscribeFailures = 0,
  deleteTokenFailures = 0,
  tokens = ['token'],
  storageStore = new Map(),
} = {}) {
  const calls = [];
  const loaded = [];
  const alerts = [];
  const appState = [];
  const tokenRefresh = [];
  const messages = [];
  const heldTokens = [];
  const heldUnsubs = [];
  let tokenIndex = 0;
  let permission = granted;
  let failures = tokenFailures;
  let unsubFailures = unsubscribeFailures;
  let delFailures = deleteTokenFailures;
  const listen = (listeners, listener) => {
    listeners.push(listener);
    return () => listeners.splice(listeners.indexOf(listener), 1);
  };
  const messaging = {
    getMessaging: () => ({}),
    isDeviceRegisteredForRemoteMessages: () => deviceRegistered,
    registerDeviceForRemoteMessages: async () => { calls.push('registerDevice'); },
    getToken: async () => {
      calls.push('getToken');
      const held = heldTokens.shift();
      if (held) await held;
      if (failures > 0) {
        failures -= 1;
        throw new Error('SERVICE_NOT_AVAILABLE');
      }
      const next = tokens[Math.min(tokenIndex, tokens.length - 1)];
      tokenIndex += 1;
      return next;
    },
    deleteToken: async () => {
      calls.push('deleteToken');
      if (delFailures > 0) {
        delFailures -= 1;
        throw new Error('OFFLINE');
      }
    },
    subscribeToTopic: async (_messaging, topic) => {
      calls.push(`subscribe:${topic}`);
      if (subscribeError) throw new Error(subscribeError);
    },
    unsubscribeFromTopic: async (_messaging, topic) => {
      calls.push(`unsubscribe:${topic}`);
      const held = heldUnsubs.shift();
      if (held) await held;
      if (unsubFailures > 0) {
        unsubFailures -= 1;
        throw new Error('OFFLINE');
      }
    },
    onMessage: (_messaging, listener) => listen(messages, listener),
    onTokenRefresh: (_messaging, listener) => listen(tokenRefresh, listener),
  };
  const asyncStorage = {
    getItem: async (key) => (storageStore.has(key) ? storageStore.get(key) : null),
    setItem: async (key, value) => { storageStore.set(key, value); },
    removeItem: async (key) => { storageStore.delete(key); },
  };
  const hooks = createHookRuntime();
  const api = loadTypescriptExample(example, {
    modules: {
      react: hooks.react,
      'react-native': {
        Platform: { OS: os },
        Alert: { alert: (...args) => alerts.push(args) },
        AppState: { addEventListener: (_event, listener) => ({ remove: listen(appState, listener) }) },
      },
      '@react-native-async-storage/async-storage': { default: asyncStorage },
      '@react-native-firebase/app': () => {
        loaded.push('app');
        if (appModuleMissing) throw new Error('Native module RNFBAppModule not found');
        return {
          getApps: () => {
            if (apps === 'throw') throw new Error('getApps failed');
            return apps;
          },
        };
      },
      '@react-native-firebase/messaging': () => {
        loaded.push('messaging');
        return messaging;
      },
      'expo-notifications': () => {
        loaded.push('notifications');
        if (notificationsMissing) throw new Error("Cannot find native module 'ExpoNotificationsEmitter'");
        return {
          requestPermissionsAsync: async () => {
            calls.push('request');
            return { granted: permission };
          },
          getPermissionsAsync: async () => {
            calls.push('check');
            return { granted: permission };
          },
        };
      },
    },
    globals: { __DEV__: false },
  });
  return {
    api,
    hooks,
    calls,
    loaded,
    alerts,
    appState,
    tokenRefresh,
    messages,
    grant: () => { permission = true; },
    resume: () => appState.slice().forEach((listener) => listener('active')),
    /** Keeps the next getToken() in flight until the returned function is called. */
    holdNextToken: () => {
      let release;
      heldTokens.push(new Promise((resolve) => { release = resolve; }));
      return release;
    },
    /** Keeps the next unsubscribeFromTopic() in flight until the returned function is called. */
    holdNextUnsubscribe: () => {
      let release;
      heldUnsubs.push(new Promise((resolve) => { release = resolve; }));
      return release;
    },
    storageStore,
  };
}

const run = (name, fn) => test(`push notifications: ${name}`, { skip: typescriptSkipReason }, fn);
const pushModules = (loaded) => loaded.filter((name) => name !== 'app');

run('unavailable hosts return UNAVAILABLE without loading the push modules or throwing', async () => {
  for (const options of [{ os: 'web' }, { appModuleMissing: true }, { apps: 'throw' }, { apps: [] }]) {
    const s = scenario(options);
    assert.deepEqual(await s.api.registerForPushNotifications(), { ok: false, reason: 'UNAVAILABLE' }, JSON.stringify(options));
    assert.equal(s.api.isPushNotificationsAvailable(), false);
    assert.deepEqual(pushModules(s.loaded), [], JSON.stringify(options));
  }
  const noNotifications = scenario({ notificationsMissing: true });
  assert.deepEqual(await noNotifications.api.registerForPushNotifications(), { ok: false, reason: 'UNAVAILABLE' });
});

run('registration asks permission, registers the device, gets the token and subscribes the topic', async () => {
  const s = scenario({ deviceRegistered: false });
  assert.deepEqual(await s.api.registerForPushNotifications(), { ok: true, value: 'token' });
  assert.equal(s.api.isPushNotificationsAvailable(), true);
  assert.deepEqual(s.calls, ['request', 'registerDevice', 'getToken', 'subscribe:allUsers']);

  const registered = scenario();
  assert.deepEqual(await registered.api.registerForPushNotifications('crew-7'), { ok: true, value: 'token' });
  assert.deepEqual(registered.calls, ['request', 'getToken', 'subscribe:crew-7']);
});

run('a denied permission stops before Firebase; token and topic failures are PUSH_FAILED', async () => {
  const denied = scenario({ granted: false });
  assert.deepEqual(await denied.api.registerForPushNotifications(), { ok: false, reason: 'PERMISSION_DENIED' });
  assert.deepEqual(denied.calls, ['request']);

  const token = scenario({ tokenFailures: 1 });
  assert.deepEqual(await token.api.registerForPushNotifications(), { ok: false, reason: 'PUSH_FAILED', message: 'SERVICE_NOT_AVAILABLE' });
  const topic = scenario({ subscribeError: 'TOO_MANY_TOPICS' });
  assert.deepEqual(await topic.api.registerForPushNotifications(), { ok: false, reason: 'PUSH_FAILED', message: 'TOO_MANY_TOPICS' });
});

run('showPushMessage alerts notification messages only', () => {
  const s = scenario();
  s.api.showPushMessage({ notification: { title: 'Job assigned', body: 'Site 42' } });
  s.api.showPushMessage({ data: { only: 'data' } });
  assert.deepEqual(s.alerts, [['Job assigned', 'Site 42']]);
});

run('signed out or unavailable, the hook does nothing', async () => {
  const signedOut = scenario();
  signedOut.hooks.mount().render(() => signedOut.api.usePushNotifications(false));
  const off = scenario({ apps: [] });
  off.hooks.mount().render(() => off.api.usePushNotifications(true));
  await settle();
  assert.deepEqual([signedOut.loaded, signedOut.appState.length], [[], 0]);
  assert.deepEqual([pushModules(off.loaded), off.calls, off.appState.length], [[], [], 0]);
});

run('the hook registers once and hands open-app messages to the latest handler', async () => {
  const s = scenario();
  const seen = [];
  const layout = s.hooks.mount();
  layout.render(() => s.api.usePushNotifications(true, (message) => seen.push(['first', message.messageId])));
  layout.render(() => s.api.usePushNotifications(true, (message) => seen.push(['second', message.messageId])));
  await settle();
  s.messages.forEach((listener) => listener({ messageId: 'm1' }));
  assert.deepEqual(seen, [['second', 'm1']]);
  assert.equal(count(s.calls, 'subscribe:allUsers'), 1);
  s.resume();
  await settle();
  assert.equal(count(s.calls, 'subscribe:allUsers'), 1);
  assert.equal(count(s.calls, 'check'), 0);
});

run('a token refresh resubscribes while signed in, and stops with the session', async () => {
  const s = scenario();
  const layout = s.hooks.mount();
  layout.render(() => s.api.usePushNotifications(true));
  await settle();
  s.tokenRefresh.forEach((listener) => listener('token-2'));
  await settle();
  assert.equal(count(s.calls, 'subscribe:allUsers'), 2);
  layout.unmount();
  await settle();
  assert.deepEqual([s.tokenRefresh.length, s.messages.length, s.appState.length], [0, 0, 0]);
  assert.equal(topicCalls(s.calls).at(-1), 'unsubscribe:allUsers');
});

run('denied permission: a resume only checks it, and registers once it is granted in Settings', async () => {
  const s = scenario({ granted: false });
  s.hooks.mount().render(() => s.api.usePushNotifications(true));
  await settle();
  s.resume();
  await settle();
  assert.equal(count(s.calls, 'request'), 1);
  assert.equal(count(s.calls, 'check'), 1);
  assert.equal(count(s.calls, 'subscribe:allUsers'), 0);

  s.grant();
  s.resume();
  s.resume();
  await settle();
  assert.equal(count(s.calls, 'subscribe:allUsers'), 1);
  s.resume();
  await settle();
  assert.equal(count(s.calls, 'subscribe:allUsers'), 1);
});

run('a transient Firebase failure is retried on return to the app', async () => {
  const s = scenario({ tokenFailures: 1 });
  s.hooks.mount().render(() => s.api.usePushNotifications(true));
  await settle();
  assert.equal(count(s.calls, 'subscribe:allUsers'), 0);
  s.resume();
  await settle();
  assert.equal(count(s.calls, 'subscribe:allUsers'), 1);
});

run('signing out mid-registration unsubscribes after it completes, and a later resume does nothing', async () => {
  const s = scenario();
  const release = s.holdNextToken();
  const layout = s.hooks.mount();
  layout.render(() => s.api.usePushNotifications(true));
  await settle();
  layout.render(() => s.api.usePushNotifications(false));
  release();
  await settle();
  assert.deepEqual(topicCalls(s.calls), ['subscribe:allUsers', 'unsubscribe:allUsers']);
  assert.equal(s.appState.length, 0);
  const calls = s.calls.length;
  s.resume();
  await settle();
  assert.equal(s.calls.length, calls);
});

run('a topic change unsubscribes the old topic before subscribing the new one', async () => {
  const s = scenario();
  const layout = s.hooks.mount();
  layout.render(() => s.api.usePushNotifications(true, undefined, 'crew-1'));
  await settle();
  layout.render(() => s.api.usePushNotifications(true, undefined, 'crew-2'));
  await settle();
  assert.deepEqual(topicCalls(s.calls), ['subscribe:crew-1', 'unsubscribe:crew-1', 'subscribe:crew-2']);
  assert.equal(s.appState.length, 1);
});

run("signing back in after a sign-out that unmounted the layout: the old session's cleanup finishes first", async () => {
  const s = scenario();
  const release = s.holdNextToken();
  const first = s.hooks.mount();
  first.render(() => s.api.usePushNotifications(true));
  await settle();
  // Sign-out redirects to /login, unmounting the signed-in layout; signing in mounts a new one.
  first.unmount();
  const second = s.hooks.mount();
  second.render(() => s.api.usePushNotifications(true));
  await settle();
  release();
  await settle();
  assert.deepEqual(topicCalls(s.calls), ['subscribe:allUsers', 'unsubscribe:allUsers', 'subscribe:allUsers']);
  assert.equal(s.appState.length, 1);
});

run('isValidFcmTopic rejects raw emails and invalid topic characters before touching Firebase', async () => {
  const s = scenario();
  assert.equal(s.api.isValidFcmTopic('allUsers'), true);
  assert.equal(s.api.isValidFcmTopic('opaque_topic-1.a~%20'), true);
  assert.equal(s.api.isValidFcmTopic('alice@contoso.com'), false);
  assert.equal(s.api.isValidFcmTopic(''), false);
  assert.equal(s.api.isValidFcmTopic('team 7'), false);

  const rejected = await s.api.registerForPushNotifications('alice@contoso.com');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'PUSH_FAILED');
  assert.deepEqual(s.calls, []);
});

run('onTokenChange reports initial and refreshed tokens without re-subscribing or throwing on sync error', async () => {
  const s = scenario();
  const seen = [];
  const layout = s.hooks.mount();
  layout.render(() =>
    s.api.usePushNotifications(true, undefined, 'allUsers', async (token) => {
      seen.push(['first', token]);
      throw new Error('dataverse offline');
    }),
  );
  await settle();
  layout.render(() =>
    s.api.usePushNotifications(true, undefined, 'allUsers', (token) => {
      seen.push(['second', token]);
    }),
  );
  s.tokenRefresh.forEach((listener) => listener('token-2'));
  await settle();
  assert.deepEqual(seen, [['first', 'token'], ['second', 'token-2']]);
  assert.equal(count(s.calls, 'subscribe:allUsers'), 2);
});

run('offline sign-out persists pending unsubscribe and retries across restart/resume even while signed out', async () => {
  const storageStore = new Map();
  const firstSession = scenario({ unsubscribeFailures: 1, storageStore });
  const layout = firstSession.hooks.mount();
  layout.render(() => firstSession.api.usePushNotifications(true, undefined, 'opaque-user-a'));
  await settle();
  layout.unmount();
  await settle();
  assert.equal(storageStore.get('powerapps.push.pendingUnsubscribes.v1'), JSON.stringify(['opaque-user-a']));

  // App restarts while still signed out and still offline on the first attempt, then resumes online.
  const signedOutRestart = scenario({ unsubscribeFailures: 1, storageStore });
  const restarted = signedOutRestart.hooks.mount();
  restarted.render(() => signedOutRestart.api.usePushNotifications(false));
  await settle();
  assert.deepEqual(topicCalls(signedOutRestart.calls), ['unsubscribe:opaque-user-a']);
  assert.equal(signedOutRestart.appState.length, 1, 'should wait for resume while unsubscribe is still pending');
  assert.equal(count(signedOutRestart.calls, 'request'), 0, 'must never request permission while signed out');

  signedOutRestart.resume();
  await settle();
  assert.deepEqual(topicCalls(signedOutRestart.calls), ['unsubscribe:opaque-user-a', 'unsubscribe:opaque-user-a']);
  assert.equal(storageStore.has('powerapps.push.pendingUnsubscribes.v1'), false);
  assert.equal(signedOutRestart.appState.length, 0, 'must remove signed-out retry listener once drained');
});

run('shared device: next user sign-in drains previous user pending unsubscribe before subscribing new topic', async () => {
  const storageStore = new Map([
    ['powerapps.push.pendingUnsubscribes.v1', JSON.stringify(['opaque-user-a'])],
  ]);
  const s = scenario({ storageStore });
  s.hooks.mount().render(() => s.api.usePushNotifications(true, undefined, 'opaque-user-b'));
  await settle();
  assert.deepEqual(topicCalls(s.calls), ['unsubscribe:opaque-user-a', 'subscribe:opaque-user-b']);
  assert.equal(storageStore.has('powerapps.push.pendingUnsubscribes.v1'), false);
});

run('a hanging onTokenChange callback never blocks sign-out cleanup OR the next user session sync', async () => {
  const storageStore = new Map();
  // Offline for both the cleanup attempt and the immediate signed-out retry:
  const s = scenario({ unsubscribeFailures: 2, tokens: ['token-a', 'token-b'], storageStore });
  const layout = s.hooks.mount();
  // Never-resolving Dataverse callback during User A's registration:
  const neverResolves = new Promise(() => {});
  layout.render(() =>
    s.api.usePushNotifications(true, undefined, 'opaque-user-a', () => neverResolves),
  );
  await settle();
  // Sign out while User A's onTokenChange is still hanging forever:
  layout.render(() => s.api.usePushNotifications(false));
  await settle();
  assert.equal(storageStore.get('powerapps.push.pendingUnsubscribes.v1'), JSON.stringify(['opaque-user-a']));
  assert.equal(count(s.calls, 'unsubscribe:opaque-user-a'), 2);
  // Resuming online drains the pending unsubscribe even while User A's callback never resolved:
  s.resume();
  await settle();
  assert.equal(storageStore.has('powerapps.push.pendingUnsubscribes.v1'), false);

  // Now User B signs in while User A's promise is STILL pending forever: User B's sync must run immediately!
  const userBSynced = [];
  const userBRevoked = [];
  storageStore.set('powerapps.push.pendingTokenRevocations.v1', JSON.stringify(['stale-token-a']));
  layout.render(() =>
    s.api.usePushNotifications(
      true,
      undefined,
      'opaque-user-b',
      (tok) => { userBSynced.push(tok); },
      (tok) => { userBRevoked.push(tok); },
    ),
  );
  await settle();
  assert.deepEqual(userBRevoked, ['stale-token-a']);
  assert.deepEqual(userBSynced, ['token-b']);
  assert.equal(storageStore.has('powerapps.push.pendingTokenRevocations.v1'), false);
});

run('concurrent sign-out persistence during an in-flight drain is never overwritten by an older snapshot', async () => {
  const storageStore = new Map([
    ['powerapps.push.pendingUnsubscribes.v1', JSON.stringify(['old-topic'])],
  ]);
  // First unsubscribe ('old-topic') succeeds once released; second ('new-topic') fails offline.
  const s = scenario({ storageStore });
  const releaseOldUnsub = s.holdNextUnsubscribe();
  const host = s.hooks.mount();
  // Mount User B which starts draining 'old-topic' (held in flight):
  host.render(() => s.api.usePushNotifications(true, undefined, 'new-topic'));
  await settle();
  // While 'old-topic' drain is awaiting Firebase, User B signs out (persists 'new-topic'):
  host.unmount();
  await settle();
  // Release 'old-topic' drain: it must remove ONLY 'old-topic', leaving 'new-topic' persisted until its own unsub completes!
  const beforeRelease = JSON.parse(storageStore.get('powerapps.push.pendingUnsubscribes.v1'));
  assert.deepEqual(beforeRelease.sort(), ['new-topic', 'old-topic']);
  releaseOldUnsub();
  await settle();
  assert.equal(storageStore.has('powerapps.push.pendingUnsubscribes.v1'), false);
  assert.deepEqual(topicCalls(s.calls), ['unsubscribe:old-topic', 'unsubscribe:new-topic']);
});

run('signing out mid-registerWith never lets the resolving registration erase persisted cleanup intent', async () => {
  const storageStore = new Map();
  // Offline for the cleanup unsubscribe attempt so the persisted topic must survive for restart:
  const s = scenario({ unsubscribeFailures: 1, storageStore });
  const releaseToken = s.holdNextToken();
  const host = s.hooks.mount();
  host.render(() => s.api.usePushNotifications(true, undefined, 'opaque-user-a'));
  await settle();
  // Sign out while registerWith is still awaiting getToken():
  host.unmount();
  await settle();
  assert.equal(storageStore.get('powerapps.push.pendingUnsubscribes.v1'), JSON.stringify(['opaque-user-a']));
  // Now getToken() resolves and registerWith finishes subscribing, followed by failed unsubscribe:
  releaseToken();
  await settle();
  assert.equal(storageStore.get('powerapps.push.pendingUnsubscribes.v1'), JSON.stringify(['opaque-user-a']));
});

run('pending token deletion defers registration while offline, then registers a fresh token on resume', async () => {
  const storageStore = new Map([['powerapps.push.pendingTokenDelete.v1', '1']]);
  const s = scenario({ deleteTokenFailures: 1, tokens: ['fresh-token-b'], storageStore });
  const synced = [];
  const host = s.hooks.mount();
  host.render(() =>
    s.api.usePushNotifications(true, undefined, 'allUsers', (tok) => { synced.push(tok); }),
  );
  await settle();
  // deleteToken failed offline -> must NOT have synced any stale token or marked registered!
  assert.deepEqual(synced, []);
  assert.equal(count(s.calls, 'getToken'), 0);
  assert.equal(storageStore.get('powerapps.push.pendingTokenDelete.v1'), '1');

  // Resume once back online -> deleteToken succeeds and fresh registration runs automatically:
  s.resume();
  await settle();
  assert.equal(storageStore.has('powerapps.push.pendingTokenDelete.v1'), false);
  assert.equal(count(s.calls, 'deleteToken'), 2);
  assert.deepEqual(synced, ['fresh-token-b']);
});

run('onTokenRefresh after a pending deleteToken fetches the newly rotated token instead of syncing the revoked one', async () => {
  const storageStore = new Map([['powerapps.push.pendingTokenDelete.v1', '1']]);
  // Initial mount fails deleteToken once (deferred); next token refresh drains deleteToken and fetches rotated token:
  const s = scenario({ deleteTokenFailures: 1, tokens: ['rotated-fresh-token'], storageStore });
  const synced = [];
  const host = s.hooks.mount();
  host.render(() =>
    s.api.usePushNotifications(true, undefined, 'allUsers', (tok) => { synced.push(tok); }),
  );
  await settle();
  assert.deepEqual(synced, []);

  // A refresh event arrives with the old/pre-delete token; deleteToken runs and invalidates it,
  // so the wrapper must fetch via getToken() and sync 'rotated-fresh-token' instead of 'revoked-event-token'.
  s.tokenRefresh.forEach((listener) => listener('revoked-event-token'));
  await settle();
  assert.equal(storageStore.has('powerapps.push.pendingTokenDelete.v1'), false);
  assert.deepEqual(synced, ['rotated-fresh-token']);
});

run('out-of-order or post-sign-out token syncs are dropped by session and order guards', async () => {
  const s = scenario();
  const synced = [];
  let releaseFirst;
  const layout = s.hooks.mount();
  layout.render(() =>
    s.api.usePushNotifications(true, undefined, 'allUsers', async (tok) => {
      if (tok === 'token') {
        await new Promise((resolve) => { releaseFirst = resolve; });
      }
      synced.push(tok);
    }),
  );
  await settle();
  // Two refreshes happen while the first sync is still in flight; only the latest ('token-3') should run next.
  s.tokenRefresh.forEach((listener) => listener('token-2'));
  s.tokenRefresh.forEach((listener) => listener('token-3'));
  await settle();
  releaseFirst();
  await settle();
  assert.deepEqual(synced, ['token', 'token-3']);
});

run('permission-denied user still drains prior user pending unsubscribe on resume without re-prompting', async () => {
  const storageStore = new Map([
    ['powerapps.push.pendingUnsubscribes.v1', JSON.stringify(['opaque-user-a'])],
  ]);
  // First drain fails offline, AND User B denies notification permission:
  const s = scenario({ granted: false, unsubscribeFailures: 1, storageStore });
  s.hooks.mount().render(() => s.api.usePushNotifications(true, undefined, 'opaque-user-b'));
  await settle();
  assert.equal(storageStore.get('powerapps.push.pendingUnsubscribes.v1'), JSON.stringify(['opaque-user-a']));
  assert.equal(count(s.calls, 'subscribe:opaque-user-b'), 0);

  // Resume while permission is STILL denied: pending unsubscribe must drain anyway!
  s.resume();
  await settle();
  assert.equal(storageStore.has('powerapps.push.pendingUnsubscribes.v1'), false);
  assert.equal(count(s.calls, 'unsubscribe:opaque-user-a'), 2);
  assert.equal(count(s.calls, 'request'), 1, 'must not re-prompt permission on resume');
  assert.equal(count(s.calls, 'subscribe:opaque-user-b'), 0, 'registration stays gated by permission');
});

run('token-table sign-out revokes Dataverse binding and durably invalidates FCM token across offline restarts', async () => {
  const storageStore = new Map();
  const revoked = [];
  let revokeShouldFail = true;
  const onTokenRevoke = async (tok) => {
    if (revokeShouldFail) throw new Error('offline');
    revoked.push(tok);
  };

  // Offline for both the cleanup attempt and the immediate signed-out drain:
  const sessionA = scenario({ deleteTokenFailures: 2, storageStore });
  const rootHost = sessionA.hooks.mount();
  rootHost.render(() =>
    sessionA.api.usePushNotifications(true, undefined, 'allUsers', () => undefined, onTokenRevoke),
  );
  await settle();

  // Sign out offline while root host stays mounted (app/_layout.tsx):
  rootHost.render(() =>
    sessionA.api.usePushNotifications(false, undefined, 'allUsers', () => undefined, onTokenRevoke),
  );
  await settle();
  assert.equal(storageStore.get('powerapps.push.pendingTokenDelete.v1'), '1');
  assert.equal(storageStore.get('powerapps.push.pendingTokenRevocations.v1'), JSON.stringify(['token']));

  // Signed-out restart / resume once back online deletes the FCM token without prompting:
  const signedOutRestart = scenario({ storageStore });
  const restartedHost = signedOutRestart.hooks.mount();
  restartedHost.render(() => signedOutRestart.api.usePushNotifications(false));
  await settle();
  assert.equal(count(signedOutRestart.calls, 'deleteToken'), 1);
  assert.equal(storageStore.has('powerapps.push.pendingTokenDelete.v1'), false);
  assert.equal(count(signedOutRestart.calls, 'request'), 0);

  // Next signed-in session drains deferred Dataverse token revocation before syncing new token:
  revokeShouldFail = false;
  const synced = [];
  restartedHost.render(() =>
    signedOutRestart.api.usePushNotifications(true, undefined, 'allUsers', (t) => { synced.push(t); }, onTokenRevoke),
  );
  await settle();
  assert.deepEqual(revoked, ['token']);
  assert.deepEqual(synced, ['token']);
  assert.equal(storageStore.has('powerapps.push.pendingTokenRevocations.v1'), false);

  // Explicit pre-signOut helper revokes immediately while auth session is still active:
  const explicitRevoked = [];
  await signedOutRestart.api.revokePushRegistration((tok) => { explicitRevoked.push(tok); });
  assert.deepEqual(explicitRevoked, ['token']);
  assert.equal(count(signedOutRestart.calls, 'deleteToken'), 2);
});

test('push notifications: Power Automate WIF sender reference documents Entra v2 WIF -> FCM HTTP v1 and token revocation safely', () => {
  const refPath = path.resolve(
    __dirname,
    '../../skills/add-native/add-push-notifications/references/power-automate-wif-sender.md',
  );
  const content = fs.readFileSync(refPath, 'utf8');
  assert.match(content, /sts\.googleapis\.com\/v1\/token/);
  assert.match(content, /iamcredentials\.googleapis\.com/);
  assert.match(content, /firebase\.messaging/);
  assert.match(content, /900s/);
  assert.match(content, /Secure Inputs/);
  assert.match(content, /Secure Outputs/);
  assert.match(content, /requestedAccessTokenVersion":\s*2/);
  assert.match(content, /--allowed-audiences="<entra-app-client-id>"/);
  assert.doesNotMatch(content, /--allowed-audiences="api:\/\//);
  assert.match(content, /assertion\.azp == '<entra-app-client-id>'/);
  assert.doesNotMatch(content, /assertion\.appid/);
  assert.match(content, /revokePushRegistration/);
  assert.match(content, /UNREGISTERED/);
  assert.doesNotMatch(content, /BEGIN PRIVATE KEY|private_key_id|\.ghe\.com/i);
});
