# Preview data layer

`/create-mobile-app` shows the user a running app before any Dataverse table, connector, or native wrapper exists.
Screens are built against the **data layer** in `src/hooks/data/` and run on **sample data** in a web preview.
Once the data model, connectors, and device capabilities are applied, only the data layer is rewired.
Screen files stay untouched when the data becomes real.

This reference is the single source of truth for the data layer.
The orchestrator, `screen-planner`, `screen-builder`, `data-model-architect`, and `/edit-app` point here.

## The boundary

Screens and shared components import data and device behaviour from `@/hooks/data` only.
The data layer is the one place that imports generated services (`@/generated/...`), native wrappers (`@/native/...`), and fixtures.
The host layouts (`app/_layout.tsx` for `src/native/pushNotifications.ts` inside `<PowerAppsProvider>` so signed-out resumes still drain pending cleanups, and `app/(app)/_layout.tsx` for `src/native/scheduledNotifications.ts` or legacy push mounts) are host wiring, not screens: they may import those notification session wrappers, which screens and components still may not.
[`scripts/check-data-layer.js`](../../scripts/check-data-layer.js) enforces this and reports what is still on sample data:

```bash
node "${PLUGIN_ROOT}/scripts/check-data-layer.js" --project-root '<working_dir>'                  # preview: boundary only
node "${PLUGIN_ROOT}/scripts/check-data-layer.js" --project-root '<working_dir>' --require-wired  # after wiring
```

Every module in the layer other than `core.ts`, `index.ts`, and `fixtures/` declares its binding with the markers shown below.
A module with no marker fails the check in either mode, because nothing could report what it is bound to.

An app created before the data layer existed has no `src/hooks/data/`.
The checker reports `status: absent` and its screens keep importing generated services directly; keep that shape when editing such an app.

There is no `@/data` path alias.
The host TypeScript config owns the alias map, and a local `paths` entry would replace it rather than extend it, so the layer lives under the existing `@/hooks` alias.

## Layout

| File | Owner | Contents |
|---|---|---|
| `src/hooks/data/core.ts` | Template preparation (shared sample) | `EntitySource`, `createMockSource`, `useSourceQuery`, `useSourceMutation`, `unwrapResult`, `DeviceResult`, `MutationResult`, `daysFromToday`. Never edited per app. |
| `src/hooks/data/<entity>.ts` | Orchestrator | One module per Data Contract entity: domain type, draft type, the source, and the entity's hooks. |
| `src/hooks/data/device.ts` | Orchestrator | One function per Data Contract device action. Only when the contract lists device actions. |
| `src/hooks/data/fixtures/<entity>.ts` | Orchestrator | Sample records. Deleted once nothing imports them. |
| `src/hooks/data/index.ts` | Orchestrator | Barrel: `export *` from every entity module and `device.ts`, plus `export type { DeviceResult, MutationResult } from './core'`. |

## Data Contract

`screen-planner` writes `### Data Contract` into `## Screens` during the graph phase, and the user approves it with the screen graph.
It describes data in the app's own words: camelCase fields, plain types, and the operations screens need.
It names no table, column, publisher prefix, connector, or service; the data model gate maps it to those later.

```markdown
### Data Contract

#### Inspection
- **Purpose:** One scheduled safety inspection at a site.
- **Fields:** `title: string` · `status: 'scheduled' | 'inProgress' | 'complete'` · `scheduledFor: date` · `site: Site` · `siteName: string (from Site)` · `notes?: text` · `photo?: image`
- **Operations:** list (cursor; search: title, siteName; order: scheduledFor asc) · get · create · update
- **Queries:** `stats(today)` → `{ open: number; overdue: number }` (Home)
- **Sample records:** 24

#### Device actions
- `capturePhoto()` → `{ uri: string }` - Inspection detail "Take picture"; capability: camera
```

Field types are `string`, `text`, `number`, `integer`, `decimal`, `currency`, `boolean`, `date`, `datetime`, `email`, `phone`, `url`, `image`, `file`, a quoted literal union for a fixed choice, or another entity's name for a reference.
`?` marks an optional field, and `(from <Entity>)` marks a read-only display value derived from a reference.
Every entity has an implicit `id: string`.
Operations are `list` (with `cursor` or `bounded`, search fields, and default order), `get`, `create`, `update`, and `remove`; list only what some screen uses.
**Queries** are named reads beyond those operations, such as dashboard counts, with the screen that uses them.
Each device action names its result shape, the screen and control that trigger it, and the native capability it will need.
A source of scheduled notifications is the one hook-shaped action: its line names the owner screen and what it keeps scheduled instead (see [Device actions](#device-actions)).

## Entity module

Every entity module has the same four parts, in this order.
This is the complete pattern for a cursor list, a record read, a dashboard query, and mutations:

```ts
import { useCursorListData } from '@/hooks';
import { createMockSource, useSourceMutation, useSourceQuery, type EntitySource } from './core';
import { inspectionFixtures } from './fixtures/inspections';
import { siteFixtures } from './fixtures/sites';

// 1. Domain types - the Data Contract fields, verbatim. Dates are ISO strings; image/file are URIs.
export type InspectionStatus = 'scheduled' | 'inProgress' | 'complete';
export interface Inspection {
  id: string;
  title: string;
  status: InspectionStatus;
  scheduledFor: string;
  siteId: string;
  siteName: string;
  notes?: string;
  photoUri?: string;
}
export type InspectionDraft = Omit<Inspection, 'id' | 'siteName'>;
export interface InspectionStats { open: number; overdue: number }

// 2. Source type - exactly the contract's operations, plus its named queries.
interface InspectionSource
  extends EntitySource<Inspection, InspectionDraft, 'list' | 'get' | 'create' | 'update'> {
  stats(today: string): Promise<InspectionStats>;
}

// 3. The source, between markers. Only this block changes at wiring time.
// DATA SOURCE START - preview
const sample = createMockSource<Inspection, InspectionDraft>(inspectionFixtures, {
  searchFields: ['title', 'siteName'],
  sort: (a, b) => a.scheduledFor.localeCompare(b.scheduledFor),
  derive: (record) => ({
    ...record,
    siteName: siteFixtures.find((site) => site.id === record.siteId)?.name ?? '',
  }),
});
const inspectionSource: InspectionSource = {
  list: sample.list,
  get: sample.get,
  create: sample.create,
  update: sample.update,
  async stats(today) {
    const { items } = await sample.list({ pageSize: 1000, search: '' });
    const open = items.filter((item) => item.status !== 'complete');
    return { open: open.length, overdue: open.filter((item) => item.scheduledFor < today).length };
  },
};
// DATA SOURCE END

// 4. Hooks - the only exports screens call. Their names and return shapes never change.
const KEY = ['inspections'] as const;

export function useInspectionList() {
  return useCursorListData<Inspection>({
    queryKey: KEY,
    fetchPage: ({ pageSize, search, skipToken }) => inspectionSource.list({ pageSize, search, skipToken }),
  });
}

export function useInspection(id: string | undefined) {
  const query = useSourceQuery([...KEY, 'item', id], () => inspectionSource.get(id ?? ''), { enabled: Boolean(id) });
  return { ...query, item: query.data ?? null };
}

export function useInspectionStats(today: string) {
  return useSourceQuery([...KEY, 'stats', today], () => inspectionSource.stats(today));
}

export function useInspectionMutations() {
  const { saving, run } = useSourceMutation(KEY);
  return {
    saving,
    create: (draft: InspectionDraft) => run(() => inspectionSource.create(draft)),
    update: (id: string, patch: Partial<InspectionDraft>) => run(() => inspectionSource.update(id, patch)),
  };
}
```

Hook names follow the contract: `use<Entity>List` (wrapping `useCursorListData` for `cursor` lists or `useListData` for `bounded` ones), `use<Entity>(id)`, `use<Entity><Query>`, and `use<Entity>Mutations`.
For a **bounded** list, `useListData<T>` takes a single `() => Promise<{ data?: T[] | null; error?: unknown }>` fetcher (not `{ queryKey, fetchPage }`):

```ts
export function useCategoryList() {
  return useListData<Category>(() =>
    categorySource.list({ pageSize: 200, search: '' }).then(({ items }) => ({ data: items })),
  );
}
```

`useListData` refreshes on screen focus (`useFocusEffect`) rather than React Query cache invalidation, so after a mutation on the *same* screen call `list.refetch()` (or use `useSourceQuery` when a small lookup needs instant invalidation).
Cursor validation follows the called exported list function through this barrel; keep that function's cursor call explicit and retain screen `onEndReached` wiring.
Every mutation returns a `MutationResult`, so a screen branches on `result.ok` and renders `result.message` inline.
Mutations invalidate the entity's query key, so a `useCursorListData` / `useSourceQuery` hook already shows the new record.
A reference field is stored as `<name>Id` beside its `(from <Entity>)` display value, as `siteId` and `siteName` are above.
Compute every `(from <Entity>)` value in the mock source's `derive`, which runs on create and on every update, so an edit that changes the reference also changes the name the screens show and search.
`fromDraft` runs on create only and has signature `(draft: Draft, id: string) => Entity`; use it for create-time defaults (if an entity also updates `status` via `update(id, patch: Partial<Draft>)`, keep `status?: Status` optional on `Draft`).
Re-export `daysFromToday` from `src/hooks/data/index.ts` whenever a screen passes `today` to a query hook so screens never need to import `core.ts`.

## Device actions

`device.ts` holds one exported function per contract device action, each between markers:

```ts
import { previewDeviceResult, type DeviceResult } from './core';

export interface CapturedPhoto { uri: string }

// An inline image keeps the preview offline and lets the capture flow run end to end. It is a
// PNG, not an SVG: React Native's Image cannot draw SVG on a device, and react-native-web
// re-encodes any `data:image/svg+xml;utf8,` URI, so an already-encoded SVG never loads on web.
const SAMPLE_PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAKCAIAAAAy3EnLAAAAFElEQVR42mO4cP0eSYhhVMPQ1AAA3VmTMIic8vEAAAAASUVORK5CYII=';

// DEVICE ACTION START - preview capturePhoto
export function capturePhoto(): Promise<DeviceResult<CapturedPhoto>> {
  return previewDeviceResult({ uri: SAMPLE_PHOTO });
}
// DEVICE ACTION END
```

When `/add-native` has already wired a preview-safe local capability during Phase A (Step 6.2), write the block with `// DEVICE ACTION START - native <capability> <name>` calling the `src/native/` wrapper on native platforms. On `Platform.OS === 'web'`, return `previewDeviceResult(...)` **only while `Constants.expoConfig?.extra?.powerappsNative?.samplePreviewMode === true`**; once `samplePreviewMode` is `false` (or unset after Step 11), the web branch must run a real web implementation or return `{ ok: false, reason: 'unavailable', message: '...' }` so wired apps never save fake captures or scans.
Use `// DEVICE ACTION START - preview <name>` when a device action is deferred (including auth- or Dataverse-dependent capabilities such as continuous `geolocation` tracking or `push-notifications` during Phase A) or not installed in the current host.

For an approved custom native view, the orchestrator adds a named export to
`src/hooks/data/index.ts`, e.g. `export { MapView } from '@/native/vendor-map';`.
Use the verified platform wrapper with a web fallback, never the raw SDK or
a wildcard export. Screens import the component from `@/hooks/data`; imperative
operations still use device actions.

The built-in barcode scanner (`src/native/barcodeScanner.tsx`) renders an embedded native camera view component rather than a pure async function.
Once `/add-native` creates `src/native/barcodeScanner.tsx`, the screen that needs it can embed that view on iOS/Android with a browser fallback on web (returning sample scans only while `samplePreviewMode === true`); `check-data-layer.js` allows only that exact native view module.
Async native wrappers such as `src/native/pdfViewer.ts` (`openHttpsPdf`) and `src/native/penInput.ts` (`captureSignature`) are functions, not React components — always call them through `device.ts` device actions rather than importing them in screens.
If a view capability was deferred during preview, show a clearly labelled placeholder with a **Use sample** button backed by a device action until it is wired.

A source of scheduled notifications is a hook, not a function: the screen that loads the source keeps the device's schedule in step with what it shows, rather than triggering an action.
Its contract line names the hook, the owner screen, each group, and what produces a notification and when:

```markdown
- `useScheduledNotifications(items, group)` - Task list keeps `tasks`: one per open task, at `dueDate`; capability: scheduled-notifications
```

In the preview it schedules nothing, because the browser has no notification scheduler. Its type matches the wrapper's `ScheduledNotification`:

```ts
// DEVICE ACTION START - preview useScheduledNotifications
export type ScheduledNotification = { id: string; title: string; body?: string } & (
  | { date: string | Date }
  | { daily: { hour: number; minute: number } }
  | { weekly: { weekday: number; hour: number; minute: number } }
);

export function useScheduledNotifications(
  _items: readonly ScheduledNotification[] | undefined,
  _group?: string,
): void {}
// DEVICE ACTION END
```

Wiring replaces the block with the wrapper's own hook and type, so the owner screens compile unchanged:

```ts
// DEVICE ACTION START - native scheduled-notifications useScheduledNotifications
export { useScheduledNotifications, type ScheduledNotification } from '@/native/scheduledNotifications';
// DEVICE ACTION END
```

## Sample data

Fixtures read like the real app: domain-specific names, plausible values, and every status and edge the screens style (an overdue item, an empty optional field, a long title — never generic `Item 1` placeholders).
Use `daysFromToday(n)` from `core.ts` for dates, so "upcoming" and "overdue" stay true whenever the preview runs.
It returns the device's local calendar date; for a time on that day, build a local date-time such as ``new Date(`${daysFromToday(0)}T08:00:00`)``, never a UTC one.

**Visual realism checklist:**
- **Weighted status & value spread:** avoid flat uniform counts; mix active, upcoming, completed, and 1–2 urgent/overdue items with authentic domain names, SKUs, prices, or locations.
- **Live today schedules:** for booking, agenda, delivery, or shift apps, cluster 4–6 records on `daysFromToday(0)` across realistic local clock hours (`08:30`, `10:15`, `13:00`, `15:30`, `17:00`) so Today views and `TimelineItem` agendas are populated on first open.
- **Visualizers & trends:** whenever screens render `ProgressRing`, `ProgressBar`, `Sparkline`, or `BarStrip`, seed meaningful partial completion ratios (`0.55–0.85`) and 7-point fluctuating numeric arrays so charts show real movement rather than flat zeros or 100%.
- **Populated featured details:** give the first 2–3 featured records rich related child items (3–4 timeline/activity events, 2–4 participants for `AvatarGroup`, or realistic line items) so tapping the top card opens a vivid detail screen.

**Photos.** Fill an `image` field with a picture the maker supplied in `assets/`, or with one you have looked at yourself — prioritize fetching and verifying photos for the **4–6 first-viewport featured items first** so visual shelves and cards never collapse into empty icon boxes under time pressure:

1. Download a photo whose licence allows free commercial use, about 640px wide, to `src/hooks/data/fixtures/photos/<item>.jpg`.
2. Open the file. Keep it only when it clearly shows that item, with no recognisable person and no other company's name. Otherwise delete it and try once more.
3. Point the record at the file, so the preview needs no network and calls no other site:

   ```ts
   import { Asset } from 'expo-asset';
   const photo = (file: number) => Asset.fromModule(file).uri;
   // photoUri: photo(require('./photos/rowing-machine.jpg')),
   ```

With no network, or nothing that matches, leave the field unset and `MediaCard` shows the item's own icon on a brand tint. A wrong photo is worse than none.
Never put a picture beside a named person or patient, and leave `image` off records nobody recognises by sight, such as requests, claims, and accounts.

Match the contract's **Sample records** count, defaulting to 12 for cursor lists and 6 for bounded ones; enough to scroll and paginate, few enough to read.
Reference fields point at ids that exist in the referenced entity's fixtures.

## Wiring

Wiring replaces each `preview` block once its real source exists.
Its inputs are the approved data model mapping (`## Data Model` → `### Data Contract Mapping`), the generated models and services, the approved connectors, and the `src/native/` wrappers.

For each entity module:

1. Replace the `DATA SOURCE START - preview` block with an adapter that implements the same `InspectionSource` type, and change the marker to the real binding: `dataverse <table logical name>`, `connector <connector API name>`, or `local` for data that intentionally stays on the device.
2. Map records both ways in the adapter (`toInspection(record)`, `toRecord(draft)`), using exactly the column, choice, and lookup names from the mapping and the generated model.
3. Call `unwrapResult(result)` on every service result, so a failed call throws and the screen's existing error UI shows it.
4. **Never rely on `@odata.count` / `count: true` for visible totals.** Generated Dataverse services (`Service.getAll`) and the Mobile Offline local SQLite runtime do not reliably populate `@odata.count`, so reading `(result as any).count ?? 0` renders `0` badges even when lists are full. Implement named count/stats queries by fetching matching rows with a minimal `select` (primary key plus only the status/date/severity columns needed for grouping, with a generous `maxPageSize`, e.g. `500`, following `skipToken` when present) and counting `unwrapResult(result).length` or grouping in JS using the **exact same filter predicates** as the list beneath them so badges never contradict the visible rows.
5. **Keep offline record completion atomic — never fail a status write on an online-only file/PDF upload.** When a workflow completes/signs off a record and uploads a generated PDF or evidence photo through an online-only file endpoint: commit the record fields and local file URI first (persisting any pending upload metadata locally), attempt the file upload in a best-effort step, and if offline or the upload fails, return the saved entity marked with `uploadPending: true` (`{ ...saved, uploadPending: true }` — do **not** double-wrap in `{ ok: true, value }`, because `useSourceMutation` adds that envelope) and retry pending uploads automatically when connectivity returns.
6. Remove the fixture import, and delete fixture files nothing imports.

```ts
// DATA SOURCE START - dataverse cr123_inspection
function toInspection(record: Cr123_inspections): Inspection {
  return {
    id: record.cr123_inspectionid,
    title: record.cr123_name ?? '',
    status: STATUS_BY_VALUE[record.cr123_status ?? VALUE_BY_STATUS.scheduled] ?? 'scheduled',
    scheduledFor: (record.cr123_scheduledfor ?? '').slice(0, 10),
    siteId: record._cr123_siteid_value ?? '',
    siteName: record['_cr123_siteid_value@OData.Community.Display.V1.FormattedValue'] ?? '',
    notes: record.cr123_notes ?? undefined,
  };
}

const inspectionSource: InspectionSource = {
  async list({ pageSize, search, skipToken }) {
    const result = await Cr123_inspectionsService.getAll({
      maxPageSize: pageSize,
      select: SELECT,
      orderBy: ['cr123_scheduledfor asc', 'cr123_inspectionid asc'],
      ...(search ? { filter: containsFilter('cr123_name', search) } : {}),
      ...(skipToken ? { skipToken } : {}),
    });
    return { items: unwrapResult(result).map(toInspection), nextSkipToken: result.skipToken };
  },
  // get, create, update, stats ...
};
// DATA SOURCE END
```

Domain types, hook names, and hook return shapes stay exactly as they were; that is what keeps every screen compiling unchanged.
When the real source genuinely needs a different shape, change the type and fix each failing screen, and record why in `memory-bank.md`.

Device actions are wired the same way: the block calls the `src/native/` wrapper, maps its result to the action's `DeviceResult` (preserving optional `canAskAgain` when adapting `permission-denied` → `reason: 'denied'` so screens can offer an `Open Settings` CTA), and the marker becomes `native <capability> <action name>`.
The scheduled-notifications hook re-exports the wrapper's hook and type instead of mapping a result, as [Device actions](#device-actions) shows.
A device action whose capability was declined at the architecture gate is removed together with the control that triggers it; that is a screen change, so it goes through `screen-builder`.

An entity or action whose source the user deferred keeps its sample data, and its marker says so: `// DATA SOURCE START - preview deferred`, or `// DEVICE ACTION START - preview deferred <action name>`.
The marker is the record of that choice, so `check-data-layer.js --require-wired` accepts the block and lists it under `deferred`, during creation and in every later edit.
Only the run that connects real data writes it, for an entity the user chose to defer.
It is reported in the run summary and `memory-bank.md` as still on sample data, by name, so the user never mistakes it for real data.

Wiring is complete when `npx --no-install tsc --noEmit` is clean and `check-data-layer.js --require-wired` exits `0`.
