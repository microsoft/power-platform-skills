---
name: add-native
description: Public entry point for native device capabilities and native controls — camera, image picker, barcode/QR scanner, document picker, file picker, secure storage, file system, sharing, haptic feedback, PDF generation/viewing, pen/signature capture, background GPS/geolocation tracking, push notifications, scheduled notifications (due dates, appointments, daily or weekly times), or supported local file workflows — in a Power Apps mobile app. Also owns routing to internal camera/PDF/pen/geolocation/notification implementation helpers and the guidance boundary between native wrappers and Dataverse File/Image host controls.
user-invocable: true
allowed-tools: Read, Edit, Write, Grep, Glob, Bash, AskUserQuestion, Skill
model: sonnet
---

> **Plugin check**: Run `node "${PLUGIN_ROOT}/scripts/check-version.js"` - if it outputs a message, show it to the user before proceeding.

**📋 Shared instructions: [shared-instructions.md](${PLUGIN_ROOT}/shared/shared-instructions.md)** — read first.

**Working directory:** before any project read or command, execute
[native-artifact-compatibility.md Step 0](${PLUGIN_ROOT}/shared/references/native-artifact-compatibility.md#0-bind-every-operation-to-the-app-root).
Resolve `--working-dir` / owner context there; use the resolved absolute root for
every shell call and file tool, not a previous shell's cwd.

# Add Native Capability

**Entry routing:** use the shared [App feature entry points](../../shared/shared-instructions.md#app-feature-entry-points)
preflight before the workflow below.

Apply [library classification](../../shared/shared-instructions.md#custom-native-builds):
only additional native code/configuration routes to `/add-native-library`;
Host-managed runtime libraries continue below. For existing custom integrations,
verify and return their wrapper contracts without reinstalling or demanding
player support. The rules below govern built-in capabilities.

Generate a typed wrapper under `src/native/` using the app's
[release or unverified local context](../../shared/references/mobile-release-lifecycle.md).
Screens import the wrapper instead of touching native packages directly.
Read [native controls](references/native-controls.md) for conditional aggregate
adoption, legacy imports, permission boundaries, and location ownership.

## Hard rules — do NOT cross these lines

1. **Never run `npx expo install`, `npm install`, or `yarn add` for a native module.** Native support is fixed by the app-matched verified release and selected player/base, not the newest bundled template or the customer's manifest.
2. **Never edit `app.config.js`** — plugins, `ios.infoPlist`, `android.permissions`, or anything else. Native config belongs to the verified fixed-capability base; arbitrary additions cannot be honored at rewrap time.
3. **Never edit `package.json` `dependencies` for native modules.** Native means the package ships platform source/projects, a podspec, codegen, an Expo module/config plugin, or `react-native.config.js`; a package-name prefix alone is not proof. Pure-JavaScript dependencies are out of scope for `/add-native` and are installed from an approved `JavaScript Dependencies` plan by `/create-mobile-app` or `/edit-app`.
4. **Do not claim Player/base support from package presence.** Follow the shared [local-development policy](../../shared/references/mobile-release-lifecycle.md#local-installation-and-startup-are-not-release-admission-gates) for approved wrappers against installed APIs; missing packages/APIs still block that capability, not trying the rest of the app. Do not install the controls aggregate or newer leaf to repair an older binary.
5. **Keep inclusion, declarations, grants, and usage separate.** The base owns OS declarations. Dependency/config toggles do not remove unused default Android permissions; different declarations require another verified base. Optional permission wrapping is deferred.

## Routing — `/add-native` is the public entry point

Some capabilities have a dedicated implementation helper that does more than a plain wrapper (camera writes scanner/upload helpers; PDF report/viewer helpers enforce local-vs-HTTPS boundaries; pen has native-control-specific validation). Users should still call `/add-native <capability>` for native controls. When a dedicated implementation exists, **run it internally and do not ask the user to run that helper directly**.

**Lookup convention:** after normalizing the capability, first check the internal-helper map below. For `camera`, `image-picker`, `barcode-scanner`, and `qr-scanner`, read and execute `${PLUGIN_ROOT}/skills/add-native/add-camera/SKILL.md` inside this `/add-native` invocation. For `pdf-report`, read and execute `${PLUGIN_ROOT}/skills/add-native/add-pdf-report/SKILL.md`. For `pdf-viewer`, read and execute `${PLUGIN_ROOT}/skills/add-native/add-pdf-viewer/SKILL.md`. For `pen-input`, read and execute `${PLUGIN_ROOT}/skills/add-native/add-pen-input/SKILL.md`. For `geolocation`, read and execute `${PLUGIN_ROOT}/skills/add-native/add-geolocation/SKILL.md`. For `push-notifications`, read and execute `${PLUGIN_ROOT}/skills/add-native/add-push-notifications/SKILL.md`. For `scheduled-notifications`, read and execute `${PLUGIN_ROOT}/skills/add-native/add-scheduled-notifications/SKILL.md`. If no helper exists, fall through to this skill's inline wrapper flow.

Current dedicated implementations:

| Capability | Dedicated skill | Why dedicated |
|---|---|---|
| `camera`, `take-photo`, `photo`, `expo-camera`, `image-picker`, `gallery`, `expo-image-picker`, `barcode-scanner`, `qr-scanner`, `scanner` | [`add-camera`](add-camera/SKILL.md) internal helper | Owns photo capture, gallery image picking, and barcode/QR scanner controls backed by `expo-camera` / `expo-image-picker` |
| `pdf-report`, `pdf-export`, `generate-pdf`, `print-report`, `evidence-packet` | [`add-pdf-report`](add-pdf-report/SKILL.md) internal helper | Generates app-owned local PDFs with `expo-print` and shares them only when `expo-sharing` is present |
| `pdf-viewer`, `native-pdf-viewer`, `pdf-control`, `open-pdf`, `@microsoft/power-apps-native-pdf-viewer` | [`add-pdf-viewer`](add-pdf-viewer/SKILL.md) internal helper | Enforces `https://` / `file://` viewer inputs and native viewer result handling |
| `pen-input`, `signature`, `ink`, `draw`, `@microsoft/power-apps-native-pen-input` | [`add-pen-input`](add-pen-input/SKILL.md) internal helper | Captures PNG data URI and documents Dataverse Image/File persistence |
| `location`, `geolocation`, `location-tracking`, `background-location`, `gps-tracking`, `geo-tracking`, `@microsoft/power-apps-native-bglocation` | [`add-geolocation`](add-geolocation/SKILL.md) internal helper | Separate one-shot coordinate reads from continuous tracking and durable Dataverse sync |
| `push-notifications`, `push`, `remote-notifications`, `fcm`, `firebase-messaging`, `@react-native-firebase/messaging` | [`add-push-notifications`](add-push-notifications/SKILL.md) internal helper | Registers signed-in devices with Firebase Cloud Messaging and validates the app's Firebase client files, which `/deploy` publishes for the wrap to inject |
| `scheduled-notifications`, `local-notifications`, `recurring-notifications`, `reminder-notifications`, `reminders`, `due-date-reminders`, `expo-notifications` | [`add-scheduled-notifications`](add-scheduled-notifications/SKILL.md) internal helper | Schedules notifications on the device at times the app defines (once at a date-time from its data, or daily/weekly) and keeps each source's schedule in sync; no Firebase or backend |

For every other capability listed below, this skill writes the wrapper directly.

## Native capability gate

Before adding any native control or wrapper, verify the project and run the
package-contract resolver in Step 1.

Pass its sanitized context to helpers/planners/builders. Apply one branch:

- **Strict context:** require the exact installed package/version in the resolved
  published inventory with compatible native support.
- **Local context** (`validationScope: "local-development-only"`): no published
  inventory is required. Inspect the exact installed version, public exports,
  docs and types for the requested API, and preserve native compatibility as
  unverified. For example, installed `expo-haptics` APIs can support an approved
  local wrapper without claiming Player/base support.

In both branches, confirm the package is not runtime-banned and verify
input/output/storage constraints. Every “present” requirement below follows
this branch policy; manifest presence alone is insufficient. The newest bundled
template is never a runtime allowlist.

For controls, select aggregate subpaths or legacy leaves using the
[version-conditional import contract](references/native-controls.md).
`enableNativeControls` is permitted only on a verified supporting host release;
published host 0.4.0 lacks it. No root barrel or barcode subpath is available.

| User intent | Add/use | Required package or control | Do not use / fallback |
|---|---|---|---|
| Form field bound to a Dataverse File column | Host `<FilePicker>` in screen JSX | `@microsoft/power-apps-native-host` host control | Do not generate document-picker/file-system/sharing wrappers for this field |
| Form field bound to a Dataverse Image column | Host `<ImagePicker>` in screen JSX | `@microsoft/power-apps-native-host` host control | Do not use camera/image-picker wrappers for normal form-bound image fields |
| Dedicated photo/gallery/scanner workflow | `/add-native camera`, `image-picker`, or `barcode-scanner` | `expo-image-picker` for photo/gallery; `expo-camera` for scanner; both for combined requests | If packages are absent, stop with missing-package guidance |
| Pick/import/upload a user-selected PDF/document | `/add-native document-picker`, or host `<FilePicker>` for Dataverse File fields | `expo-document-picker` present, or host File control | Do not treat this as `pdf-report` or native PDF viewer |
| Generate/export/print an app-owned report PDF | `/add-native pdf-report` | `expo-print` present | If `expo-print` is absent, do not add PDF report capability |
| Share a generated local PDF | `pdfReport.ts` share helper | `expo-sharing` present | If `expo-sharing` is absent, do not render sharing UI |
| Open/preview an HTTPS or local file PDF | `/add-native pdf-viewer` | Resolved controls `/pdf` or matching legacy PDF leaf with file URI support (0.2.9+) | Do not pass `content://`, `blob:`, or `http://` URIs to the viewer |
| Capture signature, ink, drawing, or sign-off | `/add-native pen-input` | Resolved controls `/pen` or matching legacy pen leaf | If persisted, plan Dataverse Image/File/child Evidence target first |
| One-shot foreground coordinate | `/add-native location` | Resolved controls `/geolocation` or matching background-location leaf; `expo-location` only if independently verified | No `app_id`, data source, target table, or `startTracking` for `BgLocationClient.getCurrentLocation()` |
| Continuous/background GPS tracking with durable Dataverse upload | `/add-native geolocation` | Resolved controls `/geolocation` or matching legacy background-location leaf | Do not use a one-shot read for tracking; background-location 0.2.3 tracking uses background permissions even with `trackInBackground: false` |
| Notifications sent to users' devices from Firebase (console or a backend) | `/add-native push-notifications` | `@react-native-firebase/app`, `@react-native-firebase/messaging`, and `expo-notifications` present | The app registers devices only; it never sends notifications or holds Firebase server credentials |
| Notifications at times the app defines: a date-time in its data (a due date, an appointment, a shift start) or a repeating time (a daily check-in) | `/add-native scheduled-notifications` | `expo-notifications` present | Scheduled on the device, so a device announces only what it has loaded; for events that happen elsewhere, use `push-notifications` with a sender outside the app |
| Tactile feedback for presses, selections, and operation results | `/add-native haptics` | `expo-haptics` present | Use the typed wrapper and pair every haptic with visible UI feedback |
| Store generated PDF/signature artifact | Generated Dataverse services after parent row exists | File/Image column or child Evidence/Attachment table exists | Never put File bytes in create/update JSON |
| Native capability not listed in this table | Apply the strict/local branch above, then add an inline wrapper only when installed and not runtime-banned | Exact installed package/version and requested API; published inventory in strict context | If no relevant package exists, or the package is runtime-banned, add a transparency note and stop |

Handle multi-part requests row-by-row. Example: "capture signature and attach signed report PDF" requires `pen-input`, `pdf-report`, Dataverse artifact storage, and possibly `sharing`; do not add only the native capability while leaving storage or screen states undefined. The map is not closed: for new shipped packages, resolve by capability semantics, use the directly matching package when safe, and ask once only if multiple installed packages plausibly match.

## File/Image Picker Ownership

This skill owns native file capability mechanics. Screen builders own only the final JSX placement.

There are two different cases:

| Case | Correct implementation | Owner |
|---|---|---|
| Dataverse `File` column | Use `<FilePicker>` from `@microsoft/power-apps-native-host` | screen-builder JSX rule, documented here |
| Dataverse `Image` column | Use `<ImagePicker>` from `@microsoft/power-apps-native-host` | screen-builder JSX rule, documented here |
| Local device document/file workflow not bound to a Dataverse column | Generate/use `src/native/documentPicker.ts`, `src/native/fileSystem.ts`, and/or `src/native/sharing.ts` wrappers | `/add-native` |
| App-generated PDF report workflow | `/add-native` routes internally to `add-pdf-report`; uses `expo-print` and optionally `expo-sharing` only if present | `/add-native` |
| Camera capture, gallery image selection, barcode scanner, or QR scanner workflow | `/add-native` routes internally to `add-camera` | `/add-native` |

**Dataverse File/Image columns use host controls, not raw Expo modules and not app-specific native wrappers.** When a form field binds to a Dataverse **File** column (`FileAttributeMetadata`), render `<FilePicker>` from `@microsoft/power-apps-native-host`. When it binds to a Dataverse **Image** column (`ImageAttributeMetadata`), render `<ImagePicker>` from `@microsoft/power-apps-native-host`. These controls read accent, surface, and text colors from `PowerAppsProvider` / `ThemeProvider` and produce Dataverse-compatible payloads.

```tsx
import { FilePicker, ImagePicker } from '@microsoft/power-apps-native-host';
import type { PickedFileInfo, PickedImageInfo } from '@microsoft/power-apps-native-host';

// Image column — seed preview from Dataverse bytes/base64 and capture upload-ready payload.
<ImagePicker
  label="Site Photo"
  initialBase64={imageBase64}
  onImageChange={(image: PickedImageInfo | null) => { /* store image for upload */ }}
/>

// File column — edit-only pick/replace.
<FilePicker
  label="Specification Sheet"
  fileName={record.cr123_specsheet_name}
  onChange={(file: PickedFileInfo) => { /* store file for save */ }}
/>

// File column — view + replace.
<FilePicker
  label="Specification Sheet"
  fileName={record.cr123_specsheet_name}
  onDownload={() => Cr123_inspectionService.downloadFile(id, 'cr123_specsheet')}
  onChange={(file: PickedFileInfo) => { /* store file for save */ }}
/>
```

Save/read pattern for host picker-bound Dataverse columns:

```ts
// FILE/IMAGE columns: do not include picker bytes in the PATCH body.
// Save normal fields first, then upload through generated service helpers.
await Cr123_inspectionService.update(id, { cr123_name: name.trim() });
await Cr123_inspectionService.upload(id, 'cr123_specsheet', file.file, file.name);
await Cr123_inspectionService.upload(id, 'cr123_sitephoto', image.file, image.name);

// Download helpers are used for read/view scenarios.
const fileBytes = await Cr123_inspectionService.downloadFile(id, 'cr123_specsheet');
const imageBytes = await Cr123_inspectionService.downloadImage(id, 'cr123_sitephoto');
```

Use host `ImagePicker` / `FilePicker` with generated `upload(...)` for persistence and `downloadFile(...)` / `downloadImage(...)` for read/view. Do not use `Service.update(...{ <imageColumn>: base64 })` for picker-driven image/file persistence.

Do not use raw `expo-document-picker`, `expo-image-picker`, `expo-file-system`, or `expo-sharing` to build custom UI for Dataverse File/Image columns. Host `FilePicker` and `ImagePicker` already handle permissions, reading, sharing/download affordances, and Dataverse-compatible payload shape.

Use `/add-native` wrappers only when the workflow is not a Dataverse File/Image column, for example importing a local PDF for offline parsing, exporting a generated report, saving a local draft packet, or opening a share sheet for an app-generated summary.

## Supported capabilities

Apply the Native capability gate above. This is a capability map, not release
evidence. Select aggregate subpaths or legacy leaves through the
[strict/local import-selection rules](references/native-controls.md#public-imports-are-release-conditional).
Read installed public docs/types first.

| Capability | Module | Wrapper to generate | Notes |
|---|---|---|---|
| `camera`, `take-photo`, `photo`, `expo-camera` | `expo-image-picker` | `src/native/camera.ts` | `/add-native` routes internally to `add-camera` for the `photo` artifact; `expo-camera` is a capability alias, not its required package |
| `image-picker`, `gallery`, `expo-image-picker` | `expo-image-picker` | `src/native/camera.ts` (`pickImage`) | `/add-native` routes internally to `add-camera`; preserve compatible existing re-exports |
| `barcode-scanner`, `qr-scanner`, `scanner`, `barcode`, `qr` | `expo-camera` | `src/native/barcodeScanner.tsx` | `/add-native` routes internally to `add-camera` |
| `document-picker` | `expo-document-picker` | `src/native/documentPicker.ts` | Picks/imports user-selected files (PDF, docs, etc.) from the device |
| `pdf-viewer`, `native-pdf-viewer`, `pdf-control`, `open-pdf`, `@microsoft/power-apps-native-pdf-viewer` | Controls `/pdf` or matching installed legacy PDF leaf | `src/native/pdfViewer.ts` | `/add-native` routes internally to `add-pdf-viewer`; require the selected API's HTTPS/file URI support |
| `pdf-report`, `pdf-export`, `generate-pdf`, `print-report`, `evidence-packet` | `expo-print` (+ optional `expo-sharing`) | `src/native/pdfReport.ts` | `/add-native` routes internally to `add-pdf-report`; generated local files are shared only when `expo-sharing` is present, or uploaded to Dataverse |
| `pen-input`, `signature`, `ink`, `draw`, `@microsoft/power-apps-native-pen-input` | Controls `/pen` or matching installed legacy pen leaf | `src/native/penInput.ts` | `/add-native` routes internally to `add-pen-input`; captures PNG data URI |
| `geolocation`, `location-tracking`, `background-location`, `gps-tracking`, `geo-tracking`, `@microsoft/power-apps-native-bglocation` | Controls `/geolocation` or matching installed background-location leaf | `src/native/geolocation.ts` | `/add-native` routes internally to `add-geolocation`; tracking + durable Dataverse sync, distinct from one-shot `location` |
| `push-notifications`, `push`, `remote-notifications`, `fcm`, `firebase-messaging`, `@react-native-firebase/messaging` | `@react-native-firebase/messaging` (+ `@react-native-firebase/app`, `expo-notifications`) | `src/native/pushNotifications.ts` | `/add-native` routes internally to `add-push-notifications`; Firebase Cloud Messaging registration, mounted in `app/_layout.tsx` inside `<PowerAppsProvider>` |
| `scheduled-notifications`, `local-notifications`, `recurring-notifications`, `reminder-notifications`, `reminders`, `due-date-reminders`, `expo-notifications` | `expo-notifications` | `src/native/scheduledNotifications.ts` | `/add-native` routes internally to `add-scheduled-notifications`; one-off or daily/weekly notifications, each source synced by the screen that owns it |
| `secure-store` | `expo-secure-store` | `src/native/secureStore.ts` | |
| `file-system` | `expo-file-system` | `src/native/fileSystem.ts` | |
| `sharing` | `expo-sharing` | `src/native/sharing.ts` | |
| `location` | Resolved controls `/geolocation` or matching leaf; independently verified `expo-location` if applicable | `src/native/location.ts` | One-shot only; geolocation helper skips tracking/table setup |
| `biometrics`, `local-authentication` | `expo-local-authentication` | `src/native/biometrics.ts` | Apply the strict/local capability gate |
| `clipboard` | `expo-clipboard` | `src/native/clipboard.ts` | Apply the strict/local capability gate |
| `mail-composer`, `email-draft` | `expo-mail-composer` | `src/native/mailComposer.ts` | Opens native mail compose when the package is present; connectors still own server-side email sends |
| `audio` | `expo-audio` | `src/native/audio.ts` | Use for audio recording/playback only when package is present |
| `video` | `expo-video` | `src/native/video.ts` | Use for video playback only when package is present |
| `sensors` | `expo-sensors` | `src/native/sensors.ts` | Use only for sensor APIs exposed by the installed package |
| `screen-orientation` | `expo-screen-orientation` | `src/native/screenOrientation.ts` | Use only when package is present; do not edit native config |
| `haptics`, `vibration-feedback`, `impact-feedback`, `selection-feedback`, `notification-feedback` | `expo-haptics` | `src/native/haptics.ts` | Impact, selection, and success/warning/error notification feedback |
| `device-info` | `expo-device` / `expo-application` / `expo-cellular` | `src/native/deviceInfo.ts` | Read-only device/app/cellular metadata wrappers |
| `date-time-picker` | `@react-native-community/datetimepicker` | screen-level component usage | Use directly in form screens per screen-builder rules; no `/add-native` wrapper required |

For custom workflows outside Dataverse File/Image form fields, use the `image-picker` capability via `/add-native image-picker` for user-selected photos and videos, or the `document-picker` capability via `/add-native document-picker` for documents and other files. These wrappers use scoped system-picker flows. Dataverse File/Image form fields remain the exception: use host `<FilePicker>` / `<ImagePicker>` controls as described above, not `/add-native` wrappers or raw Expo module imports.

### PDF / pen routing rules

- Do not treat every PDF request as `document-picker`.
- Use `document-picker` when the user wants to pick, import, or upload a local PDF/document. This remains supported and should still be used for that use case.
- Use `pdf-report` when the app generates a PDF from records, evidence, inspection data, certificates, receipts, or reports, but only if `expo-print` is present in `package.json`.
- Use `native-pdf-viewer` / `pdf-control` for HTTPS or local `file://` PDFs using the resolved `/pdf` or matching legacy contract (PDF 0.2.9+ file support). `content://`, `blob:`, and `http://` URIs are unsupported.
- If a request says "view/open PDF" but the Power Apps viewer package is absent, fall back to `pdf-report` only when the app is generating its own report and `expo-print` is present. Do not claim generic PDF viewing support through `expo-print`; it generates local files, it does not view arbitrary PDFs.
- Use `pen-input` only for signatures, drawn approvals, ink notes, sketches, and handwritten sign-off through the resolved `/pen` or matching legacy contract.
- For other use cases, use the relevant Expo module or other dependency already present in `package.json`; do not force the Power Apps extensions into unrelated flows.
- For generated local PDFs from `expo-print`, use native PDF viewer 0.2.9+ for open/preview, `expo-sharing` for sharing, and Dataverse File storage for retention. Do not require `expo-sharing` merely to preview a local PDF.
- Host `FilePicker` and `ImagePicker` are still correct for user-selected Dataverse File/Image form fields. Generated PDFs and pen captures use native wrappers first, then Dataverse persistence helpers.

### Dataverse artifact persistence rules

- Pen input returns a PNG data URI like `data:image/png;base64,...`.
- For Dataverse Image columns, normalize the data URI to the generated service payload shape. If raw base64 is required, strip the `data:image/png;base64,` prefix.
- For Dataverse File columns, convert the generated PDF or signature PNG into upload bytes/File, save or update the parent row first, then upload through the generated service helper.
- Never put File column bytes in the create/update JSON body. File bytes are uploaded only after the parent row ID exists.
- Screens must handle unsupported, cancelled, upload failed, and viewer failed states explicitly. Pen cancellation is a non-error result that screens can ignore.

**Missing or gated packages:** apply the strict/local capability gate. Missing
installed APIs or runtime bans stop that capability; absent published inventory
alone does not stop local wrappers. Never claim native readiness from TypeScript.

## Workflow

1. Verify project → 2. Resolve context and capability → 3. Auto-route to dedicated skill if one exists → 4. Verify installed API in context → 5. Write wrapper → 6. Type-check → 7. Summary

---

### Step 1 — Verify project

```bash
cd -- '<working_dir>' || { echo "BLOCKED: cannot enter working_dir" >&2; exit 1; }
test -f app.config.js && test -f power.config.json && test -f package.json || { echo "BLOCKED: working_dir is not an initialized app" >&2; exit 1; }
```

After the project gate succeeds, resolve its native contract:

```bash
cd -- '<working_dir>' || { echo "BLOCKED: cannot enter working_dir" >&2; exit 1; }
node "${PLUGIN_ROOT}/scripts/resolve-mobile-release.js" --project-root '<working_dir>' --local-development
```

### Step 2 — Resolve capability

**Telemetry checkpoint: `resolve_native_capability`**

If `$ARGUMENTS` includes a capability name, package name, or control name, use it. Otherwise look for a `## Native Capabilities` section in `native-app-plan.md` and present the planned capabilities for confirmation. If neither exists, prompt the user with the supported-capabilities list above plus any relevant installed package from `package.json` that directly matches their request.

Normalize the capability name to lowercase, hyphenated form (e.g., `Camera` → `camera`, `ImagePicker` → `image-picker`, `SecureStore` → `secure-store`). Also normalize aliases: `take-photo` / `photo` / `camera-control` / `expo-camera` → `camera`; `gallery` / `pick-image` / `expo-image-picker` → `image-picker`; `scanner` / `barcode` / `qr` → `barcode-scanner`; `open-pdf` / `view-pdf` / `pdf-control` / `pdf-viewer-control` / `@microsoft/power-apps-native-pdf-viewer` → `pdf-viewer`; `native-pdf-viewer` → `pdf-viewer`; `generate-pdf` / `pdf-export` → `pdf-report`; `signature` / `sign-off` / `ink` / `draw` / `pen-control` / `@microsoft/power-apps-native-pen-input` → `pen-input`; `location-tracking` / `background-location` / `gps-tracking` / `geo-tracking` / `track-location` / `power-apps-native-bglocation` / `@microsoft/power-apps-native-bglocation` → `geolocation`; `vibration` / `vibration-feedback` / `impact-feedback` / `selection-feedback` / `notification-feedback` / `expo-haptics` → `haptics`; `push` / `push-notification` / `remote-notifications` / `fcm` / `firebase-messaging` / `@react-native-firebase/messaging` → `push-notifications`; `scheduled-notification` / `local-notifications` / `recurring-notifications` / `reminder-notifications` / `reminders` / `due-date-reminders` / `expo-notifications` → `scheduled-notifications`.

When the user asks for "location" or "GPS", disambiguate by intent:
continuous/background tracking or durable Dataverse upload → `geolocation`;
a single foreground coordinate read → `location`. Both route to the geolocation
helper with the mode preserved. The one-shot path has no `app_id`, data source,
table verification, or tracking startup. If the intent is unclear, ask once.
Normalize `@microsoft/power-apps-native-controls/pdf`, `/pen`, and `/geolocation`
to their matching capability; resolve location mode separately.

When the user asks for "notifications", disambiguate by intent: a notification at a time the app defines (a due date, an appointment, a shift start, a daily check-in), even when the request calls it a push notification → `scheduled-notifications`; messages sent to users' devices from Firebase or a backend, such as announcements or alerts about something that happened elsewhere → `push-notifications`; tactile feedback after an outcome → `haptics` (`notification-feedback`). A request can need both notification capabilities. If the intent is unclear, ask once before routing.

If the user names something not in the supported table, apply the Native capability gate: resolve the relevant package from `package.json`, continue only when present and not runtime-banned, otherwise stop with a transparency note.

### Step 3 — Route to nested helpers or inline wrappers

**Telemetry checkpoint: `dispatch_native_capability`**

For normalized `camera`, `image-picker`, `barcode-scanner`, `qr-scanner`, `pdf-report`, `pdf-viewer`, `pen-input`, `location`, `geolocation`, `push-notifications`, or `scheduled-notifications`, do not fall through to the generic wrapper flow and do not tell the user to run another slash command. Read the nested helper and follow its steps inside this `/add-native` invocation:

```bash
cd -- '<working_dir>' || { echo "BLOCKED: cannot enter working_dir" >&2; exit 1; }
case "<capability>" in
  camera|image-picker|barcode-scanner|qr-scanner) test -f "${PLUGIN_ROOT}/skills/add-native/add-camera/SKILL.md" && echo "INTERNAL_HELPER:add-camera" ;;
  pdf-report) test -f "${PLUGIN_ROOT}/skills/add-native/add-pdf-report/SKILL.md" && echo "INTERNAL_HELPER:add-pdf-report" ;;
  pdf-viewer) test -f "${PLUGIN_ROOT}/skills/add-native/add-pdf-viewer/SKILL.md" && echo "INTERNAL_HELPER:add-pdf-viewer" ;;
  pen-input) test -f "${PLUGIN_ROOT}/skills/add-native/add-pen-input/SKILL.md" && echo "INTERNAL_HELPER:add-pen-input" ;;
  location|geolocation) test -f "${PLUGIN_ROOT}/skills/add-native/add-geolocation/SKILL.md" && echo "INTERNAL_HELPER:add-geolocation" ;;
  push-notifications) test -f "${PLUGIN_ROOT}/skills/add-native/add-push-notifications/SKILL.md" && echo "INTERNAL_HELPER:add-push-notifications" ;;
  scheduled-notifications) test -f "${PLUGIN_ROOT}/skills/add-native/add-scheduled-notifications/SKILL.md" && echo "INTERNAL_HELPER:add-scheduled-notifications" ;;
  *) echo "INLINE" ;;
esac
```

- **INTERNAL_HELPER:** read the printed helper file and execute its workflow with
  the same absolute `working_dir`, arguments, supplied answers, mode flags, and
  current owner/phase/`approved_scope`. The helper must bind every operation to
  that root using Step 0, even if launched from another directory. Each helper must execute
  [native-artifact-compatibility.md](${PLUGIN_ROOT}/shared/references/native-artifact-compatibility.md)
  before its writes/reuse and before its success summary; outer Step 5 is not
  reached on this branch. Propagate `NEEDS_CONTEXT`/`BLOCKED` and the artifact
  result to the owner, then STOP this leaf, not the owning workflow. Do not
  fall through to inline generation or report success for a partial helper result.
  `/add-native` remains the only user-facing command for these controls.
- **INLINE:** continue to Step 4.

### Step 4 — Verify installed API in context

Apply the Native capability gate's strict/local branch before this manifest
check. In local context, inspect the installed version, exports and public
docs/types without requiring a resolved inventory. In strict context, also
confirm the exact version against the published inventory.

```bash
cd -- '<working_dir>' || { echo "BLOCKED: cannot enter working_dir" >&2; exit 1; }
node -e "const p = require('./package.json'); const m = '<resolved-package-name>'; if (!p.dependencies?.[m]) { console.error('MISSING: ' + m + '. Stop and reconcile the app with its verified release; do not install native packages or re-scaffold an existing app.'); process.exit(1); }"
```

If the check fails, STOP. Do not run `npx expo install`. Print the error verbatim.

### Step 5 — Write wrapper

**Telemetry checkpoint: `generate_native_wrapper`**

**Print before starting:**
> "→ Writing src/native/<wrapper>.ts (typed wrapper with discriminated-union result + iOS/Android platform guards)…"

Read and execute [native-artifact-compatibility.md](${PLUGIN_ROOT}/shared/references/native-artifact-compatibility.md)
Steps 1–3 for the inline capability row before writing or reusing output.
Create `src/native/<wrapper-filename>.ts` only when missing and in scope. If the
file already exists, inspect its exports against the approved capability
contract, including behavior and storage. Reuse it unchanged when compatible;
make a scoped update without re-asking when already approved. Otherwise return
`NEEDS_CONTEXT` to the owner (or ask standalone) before updating; never silently
skip the feature or overwrite custom code.

Each wrapper exports:

- `request<Capability>Permission(): Promise<boolean>` — only when the underlying API has a permission model (location, biometrics, notifications). Skip for capabilities without one (secure-store, file-system, sharing, clipboard).
- One or two domain methods returning typed results.

**The contract `screen-builder` agents rely on:**
- All wrappers return a discriminated-union result (`{ ok: true, ... } | { ok: false, reason, message? }`) — **never throw**
- Unsupported runtime/platform states gracefully degrade or return `{ ok: false, reason: 'unsupported' }` — **never crash**
- Native controls guard the native platform before a lazy import inside `try`/`catch`; never eagerly evaluate controls in web. Expo APIs with documented web implementations retain their supported platform behavior.
- Screens import these wrappers only for non-Dataverse native workflows. Dataverse File/Image fields use `@microsoft/power-apps-native-host` controls from the File/Image Picker Ownership section above.

#### Haptics wrapper

For normalized capability `haptics`, generate `src/native/haptics.ts` with this contract:

```ts
import { Platform } from 'react-native';

export type HapticImpactStyle = 'light' | 'medium' | 'heavy' | 'soft' | 'rigid';
export type HapticNotificationType = 'success' | 'warning' | 'error';
export type HapticResult =
  | { ok: true }
  | { ok: false; reason: 'unsupported' | 'error'; message: string };

async function runHaptic(
  effect: (haptics: typeof import('expo-haptics')) => Promise<void>,
): Promise<HapticResult> {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
    return {
      ok: false,
      reason: 'unsupported',
      message: 'Haptic feedback is available only on iOS and Android.',
    };
  }

  try {
    const Haptics = await import('expo-haptics');
    await effect(Haptics);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      reason: 'error',
      message: error instanceof Error ? error.message : 'The native haptic call failed.',
    };
  }
}

export function triggerImpact(style: HapticImpactStyle = 'medium'): Promise<HapticResult> {
  return runHaptic((Haptics) => {
    const impactStyles = {
      light: Haptics.ImpactFeedbackStyle.Light,
      medium: Haptics.ImpactFeedbackStyle.Medium,
      heavy: Haptics.ImpactFeedbackStyle.Heavy,
      soft: Haptics.ImpactFeedbackStyle.Soft,
      rigid: Haptics.ImpactFeedbackStyle.Rigid,
    };
    return Haptics.impactAsync(impactStyles[style]);
  });
}

export function triggerNotification(
  type: HapticNotificationType = 'success'
): Promise<HapticResult> {
  return runHaptic((Haptics) => {
    const notificationTypes = {
      success: Haptics.NotificationFeedbackType.Success,
      warning: Haptics.NotificationFeedbackType.Warning,
      error: Haptics.NotificationFeedbackType.Error,
    };
    return Haptics.notificationAsync(notificationTypes[type]);
  });
}

export function triggerSelection(): Promise<HapticResult> {
  return runHaptic((Haptics) => Haptics.selectionAsync());
}
```

Screens call the wrapper only when haptics appear in the approved native-capabilities and per-screen plan. Choose feedback by semantics:

- `triggerImpact('light' | 'medium' | 'heavy' | 'soft' | 'rigid')` for deliberate presses or physical-feeling actions.
- `triggerSelection()` when a picker, segmented control, or other selection changes.
- `triggerNotification('success' | 'warning' | 'error')` after the corresponding outcome is known.
- Keep visual feedback as the primary signal. Inspect non-OK results and log them, but do not turn an otherwise successful business operation into a failure because tactile feedback is unavailable.

Screen usage after a successful operation:

```ts
setSaveState({ kind: 'success', message: 'Saved' });
const hapticResult = await triggerNotification('success');
if (!hapticResult.ok) {
  console.warn('[haptics] success feedback unavailable', hapticResult);
}
```

No permission request or `app.config.js` change is required for `expo-haptics`.

#### Other inline wrappers

Consult the module's published API docs (linked from its npm page) for method signatures and permission patterns. Use the secure-store skeleton below as the canonical example of the discriminated-union shape, then translate it to the target module's API.

Secure-store canonical skeleton:

```ts
// src/native/secureStore.ts
import { Platform } from 'react-native';

export type SecureResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: 'unsupported' | 'not-found' | 'error'; message?: string };

export async function getSecret(key: string): Promise<SecureResult<string>> {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
    return { ok: false, reason: 'unsupported', message: 'SecureStore is not available on this platform.' };
  }
  try {
    const SecureStore = await import('expo-secure-store');
    const value = await SecureStore.getItemAsync(key);
    if (value === null) return { ok: false, reason: 'not-found' };
    return { ok: true, value };
  } catch (e: any) {
    return { ok: false, reason: 'error', message: e?.message };
  }
}

export async function setSecret(key: string, value: string): Promise<SecureResult<true>> {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
    return { ok: false, reason: 'unsupported', message: 'SecureStore is not available on this platform.' };
  }
  try {
    const SecureStore = await import('expo-secure-store');
    await SecureStore.setItemAsync(key, value);
    return { ok: true, value: true };
  } catch (e: any) {
    return { ok: false, reason: 'error', message: e?.message };
  }
}
```

### Step 6 — Type-check

**Telemetry checkpoint: `validate_native_wrapper`**

**Print before starting:**
> "→ Running tsc to verify wrapper compiles (~10–20 seconds)."

```bash
cd -- '<working_dir>' || { echo "BLOCKED: cannot enter working_dir" >&2; exit 1; }
npx --no-install tsc --noEmit
```

Fix only in-scope wrapper-side errors. Execute the shared compatibility contract's
Step 4 after type-checking: recheck all requested artifacts, API/behavior, and
storage obligations before returning success. Type-check success alone is
insufficient. Do not run platform-specific native build commands during normal
`/add-native` use because the module is already part of the current template binary.
When a template/base maintainer first adds `expo-haptics` or changes its version,
that release must rebuild the Android and iOS base binaries so Expo autolinking
includes the module.

Type-check success is not native device validation. Native package changes require a separately approved host migration and matching native binaries, not customer-side linking.

### Step 7 — Summary

Return the shared compatibility result before the summary; use the actual
created/updated/reused paths and do not claim completion for unresolved artifacts.

```
✅ Native wrapper generated: <capability>
─────────────────────────────────────────────
Module (installed)       : <package>@<installed-version>
Release context          : <verified-release-id or local-development-only; compatibility unverified>
Wrapper created           : src/native/<capability>.ts
package.json              : unchanged ✓
app.config.js             : unchanged ✓

Type-check: PASS

Sample usage:

  import { takePhoto } from '../../src/native/camera';

  const result = await takePhoto();
  if (result.ok) {
    setPhotoUri(result.uri);
  } else if (result.reason === 'permission-denied') {
    showPermissionBanner(
      result.canAskAgain === false
        ? { message: 'Camera access is turned off in Settings.', action: () => void Linking.openSettings() }
        : { message: 'Camera access is needed to attach inspection photos.', action: retryCapture },
    );
  }

⚠️  No local native build performed. Local context leaves Player/base support
    unverified; package changes require a verified release migration.
    Type-check alone does not prove native execution or permission grants.
─────────────────────────────────────────────
```

## Permission & recovery UX

Every permission-gated wrapper and its calling screen should follow the same three-step user journey:
1. **In-context rationale:** Trigger OS permission prompts from an explicit user action (button tap) alongside a short plain-language explanation of why the app needs access — never fire raw OS permission dialogs automatically on app launch.
2. **Permanent-denial recovery (`canAskAgain === false`):** Return `canAskAgain?: boolean` when the native permission API provides it (and preserve `canAskAgain` when adapting native failures into `DeviceResult<T>` in `src/hooks/data/device.ts`) so the screen offers an **`Open Settings`** CTA (`Linking.openSettings()`) and re-checks permission on `AppState` `'active'` resume instead of leaving the user stuck at a dead-end toast.
3. **Graceful partial/web fallbacks:** On iOS limited photo access (`accessPrivileges === 'limited'`), let the user keep using the selected photos or open Settings to expand access; on web preview (`Platform.OS === 'web'`), show a clean non-crashing fallback (such as manual entry or file upload) rather than throwing.

## Notes

- This skill never modifies `package.json`, `app.config.js`, `src/playerConfig.ts`, `src/generated/`, or any screen file. The exceptions are the notification helpers: `push-notifications` mounts a single `usePushNotifications` host component inside `<PowerAppsProvider>` in `app/_layout.tsx` (outside protected `(app)` routes so signed-out restarts and resumes still drain pending offline cleanups) and places the app's Firebase client files in `firebase/`, and `scheduled-notifications` adds a single `useScheduledNotificationSession` call to `app/(app)/_layout.tsx` and a `useScheduledNotifications` call to each screen that owns a source of scheduled notifications (in an app with `src/hooks/data/`, those screens call it from `@/hooks/data`, whose device action re-exports the wrapper's hook).
- For unlisted capabilities, apply the same strict/local capability gate.
  Do NOT install or configure native modules yourself.
- Pure-JavaScript libraries are out of scope for this skill. `/create-mobile-app` or `/edit-app` selects and installs them through [`shared/references/javascript-dependency-planning.md`](${PLUGIN_ROOT}/shared/references/javascript-dependency-planning.md); no native wrapper or Android/iOS rebuild is needed. The prohibition above applies only to packages with native source/config.
