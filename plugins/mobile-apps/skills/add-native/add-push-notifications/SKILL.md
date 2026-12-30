---
name: add-push-notifications
description: Internal implementation skill invoked by /add-native for push notifications sent with Firebase Cloud Messaging, using the @react-native-firebase/messaging and expo-notifications in the app's verified release, with the app's Firebase client files in firebase/ for /deploy to publish and the wrap to inject.
user-invocable: false
disable-model-invocation: true
allowed-tools: Read, Edit, Write, Grep, Glob, Bash, AskUserQuestion
model: sonnet
---

**Shared instructions: [shared-instructions.md](${PLUGIN_ROOT}/shared/shared-instructions.md)** - read first.

**Working directory:** before any project read or command, execute
[native-artifact-compatibility.md Step 0](${PLUGIN_ROOT}/shared/references/native-artifact-compatibility.md#0-bind-every-operation-to-the-app-root).
Inherit `/add-native`'s resolved absolute `working_dir`; bind every shell call and
file tool to it, even when this helper starts from another directory.

# Add Push Notifications

Internal helper for `/add-native push-notifications`, `/add-native push`, `/add-native remote-notifications`, `/add-native fcm`, `/add-native firebase-messaging`, and `/add-native @react-native-firebase/messaging`.

How push notifications reach a wrapped app:

- Apps whose release includes push notifications (published template 0.1.3 and later) ship Firebase Cloud Messaging natively, with placeholder Firebase client files in `firebase/`. While a build has only placeholders, Firebase stays off and the app runs normally.
- The app's own `firebase/google-services.json` (Android) and `firebase/GoogleService-Info.plist` (iOS) replace the placeholders. `/deploy` publishes them with the app, and the Power Apps wrap injects them when push notifications are turned on for the platform in the wrap wizard. Makers can upload the files in the wrap wizard instead.
- Notifications are sent from Firebase — via the Firebase console (Messaging), a backend using the Firebase Admin SDK, or a **Power Automate flow authenticating through Google Cloud Workload Identity Federation (WIF)** (see [power-automate-wif-sender.md](references/power-automate-wif-sender.md)) — never by the mobile app. Every signed-in device subscribes to `ALL_USERS_TOPIC` (`allUsers`) by default, and apps can also sync device tokens via `onTokenChange` for per-user targeting.
- The OS shows notifications that arrive while the app is in the background. The app shows the ones that arrive while it is open.
- Push delivers only what a sender sends. A notification at a time the app defines (a due date, an appointment, a daily check-in) is `/add-native scheduled-notifications`, which the device schedules itself with no sender.

### Targeting & security rules (broadcast vs. per-user)

- **Broadcast announcements (non-sensitive):** Use `ALL_USERS_TOPIC` (`allUsers`). A topic subscription is not an authorization boundary — never put secrets or sensitive customer records in broadcast payloads.
- **Per-user targeting (recommended — Dataverse device-token table):** Pass `onTokenChange` to `usePushNotifications(...)` so the app upserts `(token, platform)` into a user-scoped Dataverse table via its generated service on registration and token refresh. Power Automate queries the intended user's active tokens and sends via FCM HTTP v1 (pruning `404 UNREGISTERED` tokens). This avoids topic hijacking and requires no changes to `@microsoft/power-apps-native-host`.
- **Per-user topics (only with opaque IDs + wake-up payloads):** Never pass a raw email address (FCM rejects `@` — valid topics match `^[a-zA-Z0-9-_.~%]+$`) or a guessable identifier such as a bare Entra OID or Dataverse Contact ID as a topic carrying sensitive data, because any client with the embedded Firebase client config can subscribe to a known topic name. If you use per-user topics for automatic multi-device fan-out, generate an unguessable per-user topic token stored in a user-scoped Dataverse row **and** send wake-up-only payloads (`recordId` only, fetching record details over authenticated Dataverse on open).
- **Offline sign-out safety:** Pending topic unsubscribes are persisted to `@react-native-async-storage/async-storage` before calling `unsubscribeFromTopic` and retried automatically on next mount, app resume, and token refresh (even before another user signs in), preventing stale topic leaks on shared or kiosk devices.

Hard rules:
- Do not install packages, patch `node_modules/@microsoft/power-apps-native-host`, or edit `app.config.js` or native config. The app's release ships `@react-native-firebase/app`, `@react-native-firebase/messaging`, `expo-notifications`, `@react-native-async-storage/async-storage`, and the placeholder files, and its `@microsoft/power-apps-native-host` configures them.
- Use Firebase and `expo-notifications` only through `src/native/pushNotifications.ts`, which loads them after checking for a Firebase app. Never import them anywhere else: `expo-notifications` loads its native modules on import, so a static import crashes host apps built without them (for example an older preview app or wrap base) at startup.
- The Firebase client files are the only Firebase files the app holds. They are not secrets (every app binary embeds them), but never add a service account key, server key, or other Firebase Admin credential to the app.
- Do not schedule local notifications for push messages, and never call `Notifications.setNotificationHandler` on iOS: there Firebase Messaging owns foreground presentation, so the wrapper shows open-app messages itself. An Android-only handler, such as the one scheduled notifications set, doesn't affect push: on Android, Firebase Messaging's own service handles push messages.

## 1. Verify the app, its release and packages

```bash
cd -- '<working_dir>' || { echo "BLOCKED: cannot enter working_dir" >&2; exit 1; }
test -f app.config.js && test -f power.config.json && test -f package.json && test -d src || { echo "BLOCKED: working_dir is not an initialized app" >&2; exit 1; }
node "${PLUGIN_ROOT}/scripts/resolve-mobile-release.js" --project-root '<working_dir>' --local-development || exit $?
node -e "const p=require('./package.json'); const missing=['@react-native-firebase/app','@react-native-firebase/messaging','expo-notifications'].filter(m=>!p.dependencies?.[m]); if (missing.length) { console.error('MISSING: ' + missing.join(', ')); process.exit(1); } console.log('OK: push notification packages present');"
```

Read [release lifecycle](../../../shared/references/mobile-release-lifecycle.md)
and use its local-development policy for installed APIs with unverified
compatibility. “Present” throughout this helper means verified in the app's
release, not just listed in `package.json` or available in the newest bundled
template.

If a package is missing, STOP: the app's release has no push notification support. Do not install packages or edit native config; tell the user that `/check-updates` can move the app to a verified release that includes them.

## 2. Validate the app's Firebase client files

The files must come from Firebase apps registered for the **bundle ID the app is wrapped with**, as the Android package name and the iOS bundle ID: the wrap signs the app with that ID and rejects files for any other. Ask for that bundle ID unless the plan or `memory-bank.md` records it.

Ask the user for the paths of the `google-services.json` and `GoogleService-Info.plist` they downloaded from the Firebase console (Project settings → Your apps). One file is fine when push notifications are only needed on one platform. If they don't have the files yet, point them to [firebase-setup.md](references/firebase-setup.md), skip Step 4a, and report push notifications as `NOT CONFIGURED`: the app works, and push notifications start working once the files are added and the app is redeployed.

Validate every file the user gives before anything is written. Pass the bundle ID, then each file's path:

```bash
cd -- '<working_dir>' || { echo "BLOCKED: cannot enter working_dir" >&2; exit 1; }
node "${PLUGIN_ROOT}/scripts/firebase-client-files.js" validate '<bundle-id>' '<firebase-file-path>' '<second-firebase-file-path>' --project-root '<working_dir>'
```

On `INVALID`, show the reason and ask for the right file; never edit a Firebase file's contents. A `google-services.json` may also list other Android apps (for example a development package); the wrap uses the one for the wrap bundle ID. Use files from one Firebase project for both platforms, so a notification sent to a topic or the app reaches both.

## 2a. Reconcile requested artifacts

Read and execute [native-artifact-compatibility.md](${PLUGIN_ROOT}/shared/references/native-artifact-compatibility.md)
Steps 1–3 for the push notifications row before any writes or reuse. Inherit the current
approval/mode from `/add-native`; do not repeat a valid scoped approval.
Inspect `src/native/pushNotifications.ts` for `isPushNotificationsAvailable`,
`isValidFcmTopic`, `registerForPushNotifications`, `showPushMessage`,
`usePushNotifications`, `ALL_USERS_TOPIC`, `PushMessage`, and `PushResult`, the
Firebase app check before the push modules load, FCM topic validation, foreground
and token-refresh handling (including optional `onTokenChange`), durable pending
topic unsubscribes persisted across offline sign-outs/restarts with topic updates
serialized at module scope (across remounts), and the permission-checked retry on
return to the app. Inspect `app/(app)/_layout.tsx` for one unconditional
`usePushNotifications` call. A wrapper that imports Firebase or `expo-notifications`
statically, or calls Firebase without the check, is not compatible. An incompatible
artifact outside approval returns `NEEDS_CONTEXT` to the owner, or asks standalone.

## 3. Write `src/native/pushNotifications.ts`

Apply Step 2a's decision for `src/native/pushNotifications.ts`: create when requested
and missing, reuse unchanged only if compatible, or make only the approved scoped
update. Preserve custom code, exports, and callers; do not overwrite from the
example. Screens and layouts import this wrapper, not Firebase directly.

```ts
// src/native/pushNotifications.ts
import { useEffect, useRef } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import type { Messaging, RemoteMessage } from '@react-native-firebase/messaging';

declare const require: (id: string) => unknown;

type FirebaseMessaging = typeof import('@react-native-firebase/messaging');
type ExpoNotifications = typeof import('expo-notifications');
type AsyncStorageLike = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

/** Every signed-in device subscribes to this topic, so a notification sent to it reaches all users. */
export const ALL_USERS_TOPIC = 'allUsers';

// FCM topic names may only contain these characters (for example raw email addresses with `@` fail).
// See: https://firebase.google.com/docs/cloud-messaging/send/topic-messaging
const FCM_TOPIC_PATTERN = /^[a-zA-Z0-9-_.~%]+$/;
const PENDING_UNSUBSCRIBES_KEY = 'powerapps.push.pendingUnsubscribes.v1';

export type PushMessage = RemoteMessage;

export type PushResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: 'UNAVAILABLE' | 'PERMISSION_DENIED' | 'PUSH_FAILED'; message?: string };

interface Push {
  fcm: FirebaseMessaging;
  messaging: Messaging;
  notifications: ExpoNotifications;
}

/** True when `topic` conforms to FCM's allowed topic character set. */
export function isValidFcmTopic(topic: string): boolean {
  return topic.length > 0 && FCM_TOPIC_PATTERN.test(topic);
}

/**
 * Firebase Messaging and the notification permission API, or null where push notifications can't
 * work: on web, in a host app without their native modules, in a wrap with push notifications turned
 * off, and with the template's placeholder Firebase files. The modules load only after the Firebase
 * app check, because expo-notifications fails on import in a host without its native modules.
 */
function loadPush(): Push | null {
  if (Platform.OS === 'web') return null;
  try {
    const { getApps } = require('@react-native-firebase/app') as typeof import('@react-native-firebase/app');
    if (getApps().length === 0) return null;
    const fcm = require('@react-native-firebase/messaging') as FirebaseMessaging;
    const notifications = require('expo-notifications') as ExpoNotifications;
    return { fcm, messaging: fcm.getMessaging(), notifications };
  } catch {
    return null;
  }
}

function loadStorage(): AsyncStorageLike | null {
  if (Platform.OS === 'web') return null;
  try {
    const mod = require('@react-native-async-storage/async-storage') as
      | AsyncStorageLike
      | { default?: AsyncStorageLike };
    const candidate = 'default' in mod && mod.default ? mod.default : (mod as AsyncStorageLike);
    return typeof candidate?.getItem === 'function'
      && typeof candidate?.setItem === 'function'
      && typeof candidate?.removeItem === 'function'
      ? candidate
      : null;
  } catch {
    return null;
  }
}

async function readPendingUnsubscribes(): Promise<string[]> {
  const storage = loadStorage();
  if (!storage) return [];
  try {
    const raw = await storage.getItem(PENDING_UNSUBSCRIBES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(new Set(parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)));
  } catch {
    return [];
  }
}

async function writePendingUnsubscribes(topics: readonly string[]): Promise<void> {
  const storage = loadStorage();
  if (!storage) return;
  try {
    const unique = Array.from(new Set(topics.filter((item) => item.length > 0)));
    if (unique.length === 0) {
      await storage.removeItem(PENDING_UNSUBSCRIBES_KEY);
    } else {
      await storage.setItem(PENDING_UNSUBSCRIBES_KEY, JSON.stringify(unique));
    }
  } catch {
    // Best-effort persistence: never block push lifecycle if storage is unavailable.
  }
}

async function addPendingUnsubscribe(topic: string): Promise<void> {
  const current = await readPendingUnsubscribes();
  if (!current.includes(topic)) {
    await writePendingUnsubscribes([...current, topic]);
  }
}

async function removePendingUnsubscribe(topic: string): Promise<void> {
  const current = await readPendingUnsubscribes();
  if (current.includes(topic)) {
    await writePendingUnsubscribes(current.filter((item) => item !== topic));
  }
}

/**
 * Retries any persisted topic unsubscribes that previously failed (for example when a user signed
 * out offline). Returns the number of topics still pending so callers know whether to keep
 * watching for connectivity / app resume.
 */
async function drainPendingUnsubscribes(
  fcm: FirebaseMessaging,
  messaging: Messaging,
  skipTopic?: string,
): Promise<number> {
  const pending = await readPendingUnsubscribes();
  if (pending.length === 0) return 0;
  const remaining: string[] = [];
  for (const pendingTopic of pending) {
    // Defer clearing `skipTopic` until the new registration actually succeeds, so a failed
    // re-registration or mid-launch crash never drops a pending offline unsubscribe.
    if (pendingTopic === skipTopic) {
      remaining.push(pendingTopic);
      continue;
    }
    try {
      await fcm.unsubscribeFromTopic(messaging, pendingTopic);
    } catch {
      remaining.push(pendingTopic);
    }
  }
  await writePendingUnsubscribes(remaining);
  return remaining.length;
}

export function isPushNotificationsAvailable(): boolean {
  return loadPush() !== null;
}

/**
 * Asks for notification permission, registers the device with Firebase Cloud Messaging, and
 * subscribes it to `topic`. Returns the device's registration token, to send to this device only.
 */
export async function registerForPushNotifications(
  topic: string = ALL_USERS_TOPIC,
): Promise<PushResult<string>> {
  const push = loadPush();
  return push ? registerWith(push, topic) : { ok: false, reason: 'UNAVAILABLE' };
}

/** Registration with loaded modules, so the hook registers with the instance it listens on. */
async function registerWith({ fcm, messaging, notifications }: Push, topic: string): Promise<PushResult<string>> {
  if (!isValidFcmTopic(topic)) {
    return {
      ok: false,
      reason: 'PUSH_FAILED',
      message: 'Invalid FCM topic name. Topics may only use letters, digits, -, _, ., ~, and %.',
    };
  }
  try {
    const { granted } = await notifications.requestPermissionsAsync();
    if (!granted) return { ok: false, reason: 'PERMISSION_DENIED' };
    if (!fcm.isDeviceRegisteredForRemoteMessages(messaging)) {
      await fcm.registerDeviceForRemoteMessages(messaging);
    }
    const token = await fcm.getToken(messaging);
    await fcm.subscribeToTopic(messaging, topic);
    return { ok: true, value: token };
  } catch (error) {
    return { ok: false, reason: 'PUSH_FAILED', message: error instanceof Error ? error.message : String(error) };
  }
}

/** Shows a notification that arrived while the app is open; the OS shows the others. */
export function showPushMessage({ notification }: PushMessage): void {
  if (notification) Alert.alert(notification.title ?? '', notification.body);
}

/**
 * Topic (un)subscriptions run one at a time, across effect runs and across mounts: signing out
 * unmounts the signed-in layout, so the next sign-in's registration must wait for the previous
 * session's unsubscribe, which in turn waits for any registration still in flight. A failed one
 * doesn't hold up the next, and is logged in development builds.
 */
let topicUpdates: Promise<void> = Promise.resolve();

function updateTopic(update: () => Promise<unknown>): void {
  topicUpdates = topicUpdates.then(update).then(
    () => undefined,
    (error: unknown) => {
      if (__DEV__) console.log('[push] topic update failed', error instanceof Error ? error.message : String(error));
    },
  );
}

/**
 * Registers the signed-in user's device for push notifications, hands notifications that arrive
 * while the app is open to `onForegroundMessage`, keeps the topic subscription across token
 * refreshes, and notifies `onTokenChange` (for apps syncing tokens to a Dataverse device table).
 * On sign-out or topic change, the unsubscribe is persisted to AsyncStorage before running so
 * offline sign-outs are retried on the next launch, app resume, or token refresh — preventing
 * stale pushes from leaking on shared devices. Mount once in the signed-in layout.
 */
export function usePushNotifications(
  enabled: boolean,
  onForegroundMessage: (message: PushMessage) => void = showPushMessage,
  topic: string = ALL_USERS_TOPIC,
  onTokenChange?: (token: string) => void | Promise<void>,
): void {
  const foregroundHandler = useRef(onForegroundMessage);
  const tokenChangeHandler = useRef(onTokenChange);

  useEffect(() => {
    foregroundHandler.current = onForegroundMessage;
  }, [onForegroundMessage]);

  useEffect(() => {
    tokenChangeHandler.current = onTokenChange;
  }, [onTokenChange]);

  useEffect(() => {
    let active = true;

    // When signed out, stay completely inert (no Firebase imports, no listeners) unless a prior
    // offline sign-out left persisted pending unsubscribes that must be drained once online.
    if (!enabled) {
      let retryAppState: { remove(): void } | null = null;
      const drainSignedOut = () => {
        updateTopic(async () => {
          if (!active) return;
          const pending = await readPendingUnsubscribes();
          if (pending.length === 0) {
            retryAppState?.remove();
            retryAppState = null;
            return;
          }
          const push = loadPush();
          if (!push) return;
          const remaining = await drainPendingUnsubscribes(push.fcm, push.messaging);
          if (remaining === 0) {
            retryAppState?.remove();
            retryAppState = null;
          } else if (active && !retryAppState) {
            retryAppState = AppState.addEventListener('change', (state) => {
              if (state === 'active') drainSignedOut();
            });
          }
        });
      };
      drainSignedOut();
      return () => {
        active = false;
        retryAppState?.remove();
        retryAppState = null;
      };
    }

    const push = loadPush();
    if (!push) return undefined;
    const { fcm, messaging, notifications } = push;
    let registered = false;

    const notifyToken = async (token: string) => {
      if (!active || !tokenChangeHandler.current) return;
      try {
        await tokenChangeHandler.current(token);
      } catch (error) {
        if (__DEV__) console.log('[push] token sync failed', error instanceof Error ? error.message : String(error));
      }
    };

    const register = () =>
      updateTopic(async () => {
        if (!active || registered) return;
        // Drain any stale topic unsubscribes from a prior offline sign-out before subscribing.
        await drainPendingUnsubscribes(fcm, messaging, topic);
        if (!active || registered) return;
        const result = await registerWith(push, topic);
        registered = result.ok;
        if (result.ok) {
          await removePendingUnsubscribe(topic);
          await notifyToken(result.value);
        }
        if (__DEV__) console.log('[push] registration', result.ok ? 'succeeded' : result.reason, result.ok ? '' : result.message ?? '');
      });
    register();

    const stopMessages = fcm.onMessage(messaging, (message) => foregroundHandler.current(message));
    const stopTokenRefresh = fcm.onTokenRefresh(messaging, (nextToken) => {
      updateTopic(async () => {
        if (!active) return;
        await drainPendingUnsubscribes(fcm, messaging, topic);
        if (!active || !isValidFcmTopic(topic)) return;
        await fcm.subscribeToTopic(messaging, topic);
        await removePendingUnsubscribe(topic);
        if (typeof nextToken === 'string' && nextToken.length > 0) {
          await notifyToken(nextToken);
        }
      });
    });

    // Retry a failed registration or pending unsubscribe on return to the app, without showing the
    // permission prompt again on every resume.
    const appState = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      if (!registered) {
        void notifications.getPermissionsAsync().then(
          ({ granted }) => {
            if (granted) register();
          },
          () => undefined,
        );
      } else {
        updateTopic(async () => {
          if (active) await drainPendingUnsubscribes(fcm, messaging, topic);
        });
      }
    });

    return () => {
      active = false;
      appState.remove();
      stopMessages();
      stopTokenRefresh();
      // Persist pending unsubscribe BEFORE the network call so an offline sign-out or sudden app
      // termination still unsubscribes this topic on the next launch or resume.
      updateTopic(async () => {
        if (!isValidFcmTopic(topic)) return;
        await addPendingUnsubscribe(topic);
        await fcm.unsubscribeFromTopic(messaging, topic);
        await removePendingUnsubscribe(topic);
      });
    };
  }, [enabled, topic]);
}
```

## 4. Mount it in the signed-in layout

Apply Step 2a's decision for `app/(app)/_layout.tsx`: add the call when missing,
reuse unchanged only if compatible, or make only the approved scoped update.
Call the hook once, unconditionally, right after `useAuth()` and before any early return:

```tsx
import { usePushNotifications } from '../../src/native/pushNotifications';

export default function AppLayout() {
  const { isSignedIn, isLoading } = useAuth();
  usePushNotifications(isSignedIn);
  // …existing redirect and return stay unchanged
}
```

Keep every other line of the layout unchanged. In an app with `src/hooks/data/`, this is one of the two native imports `check-data-layer.js` allows the signed-in layout. `/create-mobile-app` writes the layout's navigator before this helper runs (screens first), or later rewrites only its `return` (data model first, Step 10b), so the call stays. When the approved screens need a different foreground presentation (for example an in-app banner from the design system), pass a stable handler as the second argument instead of the default alert. When the app targets specific users via a Dataverse device-token table, pass an `onTokenChange` callback as the fourth argument to upsert the current FCM token for the signed-in user.

## 4a. Add the Firebase client files

Copy each file validated in Step 2 into `firebase/` (create the directory if needed), replacing the template's placeholder and keeping the names the template uses:
`firebase/google-services.json` for the Android file and `firebase/GoogleService-Info.plist` for the iOS file. Leave the placeholder in place for a platform without a file.

## 4b. Automated Power Automate sending (optional)

When the user wants Power Automate to send automated push notifications (for example on a Dataverse event or scheduled announcement), point them to [power-automate-wif-sender.md](references/power-automate-wif-sender.md) for the keyless Google Cloud Workload Identity Federation (WIF) → FCM HTTP v1 setup. Never embed a Google service-account private key or Firebase server credential in the mobile app or in plain flow inputs.

## 5. Type-check and summary

```bash
cd -- '<working_dir>' || { echo "BLOCKED: cannot enter working_dir" >&2; exit 1; }
npx --no-install tsc --noEmit
```

Execute the shared compatibility contract's Step 4 after type-checking. Recheck
the Firebase app check before the push modules load, every export, the foreground and token-refresh handling,
and the layout call. Type-check success alone is insufficient; do not fix
screen/generated files. Only after the requested artifact contract and
TypeScript both pass, return the shared compatibility result and actual
created/updated/reused paths before reporting:

```text
Push notifications : READY | NOT CONFIGURED (Firebase files not added yet)
Packages present   : @react-native-firebase/app, @react-native-firebase/messaging, expo-notifications
Wrapper            : src/native/pushNotifications.ts
Mounted in         : app/(app)/_layout.tsx
Firebase files     : firebase/google-services.json, firebase/GoogleService-Info.plist (<project id> | placeholders)
Native config      : not changed
Next steps         : /deploy publishes the Firebase files with the app; turn on push notifications per platform when wrapping the app with <bundle id>
```

Record the Firebase project ID and the wrap bundle ID in `memory-bank.md`.
