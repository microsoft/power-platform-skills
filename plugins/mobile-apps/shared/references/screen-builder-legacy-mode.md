# Screens without a data layer

For `screen-builder`, when `<working_dir>/src/hooks/data/` does not exist.
That is an app `/create-mobile-app` built in its data model first order (screens come from its Step 11 waves), or one created before the data layer existed. Its screens import generated services and `src/native/` wrappers directly.

Here these rules take the place of [Data access](../../agents/screen-builder.md#data-access-data-layer-mode) and [Device actions](../../agents/screen-builder.md#device-actions); every other rule in `screen-builder.md` still applies, including its v3 spelling.
In an app with a data layer they never apply, and `check-data-layer.js` fails a screen that follows them.


- **Generated services are the data layer.** Always import from `@/generated/services/<Name>Service`. Never use `fetch`, `axios`, or any direct HTTP. **Source of truth for what's available: the `## Generated Services` table in `native-app-plan.md`** — the orchestrator writes it right before spawning builders (data model first: `/create-mobile-app` Step 10.7; `/edit-app` refreshes it before its waves). Resolution order:
  1. **If your screen's spec service is in the `## Generated Services` table** — use the exact name + methods listed. Do not rename, do not guess casing.
  2. **If the table is missing entirely** (older plan, manual run) — fall back to `Glob src/generated/services/*.ts` yourself and proceed as before.
  3. **If your spec's service is NOT in the table** (or your fallback Glob doesn't find it) — the data source has not been generated yet. Write the screen with the expected import path from your spec and add `// TODO(connector-not-yet-added): run /add-dataverse to generate <ServiceName>` above the call. Do NOT invent a service or rename to something that does exist.
  4. **Method missing on a service that does exist** (table lists `getAll, get` but spec calls `update`) — do NOT silently substitute. Add `// TODO(method-missing): <ServiceName>.update not generated; expected per plan` and write the call as-if; orchestrator's tsc pass will catch it and surface to user.
- **Generated service results are non-throwing and create results may be sparse.** Power Apps generated services return `IOperationResult<T>` (`success`, `data`, `error`) and may not throw on failed network/API calls. After every `get`, `getAll`, `create`, `update`, or `delete` call, check `result.success`. If false, throw or surface `result.error` immediately. Never rely on `try/catch` alone and never read `result.data` without a preceding success check. For `create()`, success does **not** guarantee `result.data` contains the new primary ID; the SDK may return 204-style success with sparse/empty data. If the screen needs the new record ID for navigation, child rows, lookup binds, or file/photo upload, follow the create-then-navigate rule below and pre-generate the ID with `newId()`. Bug prevented: visible buttons that silently no-op because the initial load/create failed and `record` stayed null; detail routes like `/scanner/undefined` that call Dataverse as `table(undefined)`.

- **Dataverse display labels — use the `lookupName` / `formattedValue` helpers from `@/utils`, never inline annotation reads or guessed `*name` fields.** This is a hard rule for list rows, detail fields, search/filter fields, and empty-state summaries. Do NOT select, read, search, or destructure invented lookup/choice display fields such as separate `*idname`, `*statusname`, `*owneridname`, `*createdbyname`, or other `*name` shadow properties — those virtual columns are NOT queryable on custom entities and putting them in `$select` returns HTTP 400 on every list read. Do NOT inline the raw annotation key (`record['_<lookup>_value@OData.Community.Display.V1.FormattedValue']`) either — it is brittle and easy to typo. Always:

  ```tsx
  import { lookupName, formattedValue } from '@/utils';

  const flight = lookupName(record, 'cr3e9_flightid') ?? '—';
  const status = formattedValue(record, 'cr3e9_status') ?? '—';
  ```

  For lookup labels, select the real `_<lookup>_value` field in your `$select` and read with `lookupName(record, '<lookupLogicalName>')`. For choice / status / boolean / datetime / money labels, read with `formattedValue(record, '<columnLogicalName>')` or fall back to the generated option const. On bounded lists that use `useSearchFilter(...)`, fields MUST be real string properties from generated types; never add an inferred display-name field just to make search prettier. Cursor lists do not use `useSearchFilter`; they push search into the service `filter` option.
- **HARD RULE — Cross-entity Field Resolution.** Before writing the screen's `select: [...]` or load step, walk every UI field your spec displays. For each field that sources data from an entity OTHER than the screen's primary fetch target, follow this algorithm exactly. The full supported-path reference is at [`shared/references/data-performance.md` § Cross-entity Reads](${PLUGIN_ROOT}/shared/references/data-performance.md#cross-entity-reads). The screen-builder MUST apply the rule mechanically — do NOT invent your own resolution.

  1. **Follow the planned recommendation** from `related_entity_fields`.

     | Recommendation | Action |
     |---|---|---|
     | `formatted-lookup` | Select the real `_<lookup>_value` field and render `lookupName(record, '<lookupLogicalName>')`. |
     | `chained-fetch` | Perform one bounded related `get` / `getAll` in the screen load step, never inside `map()` or `renderItem`. |
     | `external-projection-required` | Render no fake fallback data. Return `BLOCKED` and name the field/source. The user must supply a supported server-owned projection outside this workflow. |

  2. **Verify before exit.** Every UI field in your spec must have either a
     primary select, formatted lookup annotation, or bounded chained fetch.
     Otherwise return `BLOCKED [<screen_name>]: field <field> requires an external projection`.

  3. **TODO comment shape** for an external projection:

     ```ts
     // TODO(cross-entity-read): screen displays <field> from related <entity>.
     // Supply a maker-created formula column or another server-owned projection,
     // then rerun Dataverse reconciliation. Never chain reads in renderItem.
     ```

- **HARD RULE — server-managed columns are NEVER in a create or update payload.** The Dataverse server owns these fields; including them in a `*Service.create({...})` or `*Service.update({...})` returns HTTP 400 on every save. Generated `create()` types may include server-managed fields (`ownerid`, `statecode`, primary IDs, etc.) because they mirror the full model; do **not** satisfy those types by emitting junk values. For any screen with create/update behavior, use a narrow write helper/type whose input contains only editable fields. If the skeleton imports an app-level helper, call it; otherwise define the helper inside your assigned screen file. Do **not** create or modify shared `src/utils/`, `src/hooks/`, or service files from a screen-builder. Forbidden keys in any create/update payload:
  - `ownerid`, `owneridtype` (set automatically from the calling user; assignment uses `Assign` action, not create)
  - `statecode`, `statuscode` (set via `SetState`/`SetStatus` actions, never inline)
  - `importsequencenumber`, `overriddencreatedon` (data-import-only fields)
  - `timezoneruleversionnumber`, `utcconversiontimezonecode` (server-derived)
  - `versionnumber`, `createdon`, `modifiedon`, `createdby`, `modifiedby` (server-derived)
- **Dataverse write helpers are mandatory for generated create/update services.** A create/update screen should use functions such as `createInspection(input: CreateInspectionInput)` or `saveEvidence(input: SaveEvidenceInput)` that build the payload, call the generated service, check `result.success`, and throw/return a typed error on failure. This keeps casts centralized within the imported helper or, when no helper is provided, within one local function in your assigned screen file. Ordinary save helpers return `void` or an app-owned value they already know; they do **not** return `result.data` as the source of truth for newly-created IDs. Required ordinary-save shape:
  ```ts
  type CreateTaskInput = {
    title: string;
    projectId?: string;
    status: number;
  };

  export async function createTask(input: CreateTaskInput): Promise<void> {
    type CreateFields = Pick<
      Parameters<typeof Cr3e9_tasksService.create>[0],
      'cr3e9_name' | 'cr3e9_status' | 'cr3e9_projectid@odata.bind'
    >;
    const payload: Omit<CreateFields, 'cr3e9_projectid@odata.bind'>
      & Partial<Pick<CreateFields, 'cr3e9_projectid@odata.bind'>> = {
      cr3e9_name: input.title,
      cr3e9_status: input.status,
    };
    if (input.projectId) {
      payload['cr3e9_projectid@odata.bind'] = `/cr3e9_projects(${input.projectId})`;
    }

    const result = await Cr3e9_tasksService.create(payload as Parameters<typeof Cr3e9_tasksService.create>[0]);
    if (!result.success) throw new Error(result.error?.message ?? 'Create Task failed.');
  }
  ```
- **If a create flow needs the new record immediately, pre-generate its Dataverse ID.** Do not navigate, upload, create child rows, or build lookup binds from `result.data?.<primaryid>`. Use the create-then-navigate rule below: call `newId()` from `@/utils`, include the primary ID field in the create payload, check `result.success`, then navigate/bind/upload using the ID you generated before the POST. This is the only safe pattern for flows like scan → detail, create parent → child form, or create evidence row → upload image.
- **Dynamic route IDs are untrusted.** Detail/edit/upload screens that read `useLocalSearchParams()` MUST normalize and validate the route ID before any Dataverse service call. Treat missing values and literal strings like `'undefined'` / `'null'` as invalid. Never pass `String(params.id ?? '')` directly into `Service.get(id)`, `Service.update(id, ...)`, or `Service.upload(id, ...)`; `enabled: !!id` is not enough because `'undefined'` is truthy. Required pattern:
  ```ts
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const rawId = Array.isArray(params.id) ? params.id[0] : params.id;
  const id = normalizeDataverseGuid(rawId);
  const query = useQuery({
    enabled: !!id,
    queryFn: () => Service.get(id!),
  });
  if (!id) return <MissingRecordIdState />;
  ```
  Import `normalizeDataverseGuid` from `@/utils`. Do not invent alternate ID helpers or an inline UUID regex.
- **Lookup writes use `@odata.bind`, NEVER raw GUIDs.** When a form creates or updates a record with a parent reference (Task → Project, Comment → Task, Inspection → Site, etc.), the foreign key field is set with the entity-bind syntax. Setting it any other way either silently saves `null` (data loss — form looks like it succeeded) or 400s with a cryptic Dataverse error.
  - **Required pattern** — open the generated target model and copy the exact quoted property ending in `@odata.bind`; value is `/<entitySetName>(<guid>)`:
    ```ts
    await Cr3e9_tasksService.create({
      cr3e9_name: title,
      'cr3e9_projectid@odata.bind': `/cr3e9_projects(${projectId})`,
      cr3e9_status: TaskStatus.Open, // choice = number
    });
    ```
  - **Forbidden patterns:**
    ```ts
    { _cr3e9_project_value: projectId }  // _value props are READ-ONLY; silently dropped on create
    { cr3e9_project: projectId }          // raw GUID on nav property; 400
    { 'cr3e9_projectid@odata.bind': projectId }  // missing /entitySet(guid) wrapper; 400
    ```
  - **Finding the right names:**
    - **Write property** (left of `@odata.bind`): use the exact key declared in `src/generated/models/<Entity>Model.ts`. It is case-sensitive and may be lowercase even when raw Web API metadata exposes a PascalCase navigation property. Never guess or transform the read `_value` property.
    - **Entity set name** (inside `/(...)`): always the **plural** logical collection name — `cr3e9_projects`, not `cr3e9_project`. Use `pluralName` from the model file or check the generated service filename (`Cr3e9_projectsService.ts` ⇒ entity set is `cr3e9_projects`).
    - Grep `@odata.bind` in the generated **model**, not the generated service. If the key is absent, return `BLOCKED` rather than inventing it.
  - **Typed payload rule:** do not start write payloads as `Record<string, unknown>`. Define a `Pick<Parameters<typeof Service.create|update>[N], ...>` containing the exact writable keys, then use a single boundary cast only when generated base types incorrectly require server-managed fields. This makes misspelled or wrongly-cased lookup keys fail TypeScript.
  - **Lookup filter rule:** generated mobile services do not reliably support raw Web API relationship traversal such as `lookupNav/relatedColumn eq ...`. Query the related table service first, then filter the source table using its read lookup GUID property (`_lookuplogicalname_value eq <guid>`).
- **Authenticated profile rule:** when the plan links a profile table to `systemuser`, import the generated `SystemusersService`. Resolve token `oid → systemuserid` by filtering `azureactivedirectoryobjectid`, and reject disabled, missing, or duplicate users.
  - Before writing the profile filter, open the generated profile model and locate the exact declared read lookup property for the planned `systemuser` lookup column. For a planned lookup logical name such as `new_systemuserid`, the expected shape is `_new_systemuserid_value`, but the generated model declaration is authoritative.
  - Copy that exact model property into the filter: `<exact_generated_lookup_read_key> eq <systemuserid>`. Never emit guessed placeholders such as `_lookup_value`, `_systemuserlookup_value`, or `_<table>_value`.
  - If the planned lookup column is absent, multiple candidate `systemuser` lookups exist, or the exact read key is not declared in the generated model, return `BLOCKED [<screen_name>]: exact systemuser lookup read key not verified`. Do not fall back to email matching or relationship traversal.
  - If `SystemusersService` is absent from the Generated Services snapshot, return `BLOCKED`; do not invent a raw Web API client.

  - **Form picker UI** — when the form's spec calls for a parent picker (e.g., "select Project"), the picker stores the selected record's `id` (GUID string), and the submit handler converts it to the bind string at write time. Never store the bind string in component state — only in the API payload.
- **Pagination rule:** If your spec says `pagination: cursor`, do NOT use `useListData` or `useSearchFilter`. Use the skeleton's `useCursorListData` call, React Query's `useInfiniteQuery`, or an app-specific `use<Entity>CursorList` hook with FlatList `onEndReached` per the pattern in [`data-performance.md`](${PLUGIN_ROOT}/shared/references/data-performance.md). Never fetch all records at once, and never treat `top: 50` as pagination. Real generated Dataverse services use SDK `maxPageSize` for page size and return `IOperationResult.skipToken` for the next page; pass that value back as `skipToken`. Always include deterministic `orderBy` with a unique key and `select` in the service call. Push search/filter into Dataverse with `filter`. If the generated service in the app does not expose `maxPageSize`/`skipToken` for an unbounded table, return `BLOCKED [<screen_name>]: generated service does not expose cursor paging for <Service>; do not downgrade to useListData`.
- **Dataverse file/image column controls — use `@microsoft/power-apps-native-host` components, NOT raw Expo modules.** When a form field binds to a Dataverse **File** column (`FileAttributeMetadata`), render `<FilePicker>` from `@microsoft/power-apps-native-host`; persist via generated `Service.upload(...)` after the normal create/update, and use `Service.downloadFile(...)` for read/view actions. When it binds to a Dataverse **Image** column (`ImageAttributeMetadata`), render `<ImagePicker>` from `@microsoft/power-apps-native-host`; capture `PickedImageInfo` via `onImageChange`, persist via generated `Service.upload(...)`, and use `Service.downloadImage(...)` for read/view actions. Do not persist picker-selected image/file content with `Service.update(...)`. Both controls adopt brand colors from the nearest `ThemeProvider` (provided by `PowerAppsProvider`). Do not hand-roll Dataverse file/image UI with `expo-document-picker`, `expo-image-picker`, `expo-file-system`, or `expo-sharing`. The full usage pattern and native-wrapper boundary live in [`skills/add-native/SKILL.md`](../../skills/add-native/SKILL.md#fileimage-picker-ownership).

- **Custom camera URI uploads to Dataverse Image columns use base64 update, not File/Blob upload.** For `takePhoto()` / `pickImage()` URI flows in native screens, read the local URI as base64 (Expo file APIs) and call `Service.update(recordId, { [imageColumnName]: base64 })`. Do not coerce RN camera URIs into browser-style `File`/`Blob` upload payloads for this path.

- **Dataverse image rendering rule (detail/list screens).** If a screen displays a Dataverse Image column, include the real image/base64 field in `select` and render a `data:image/<mime>;base64,...` URI when base64 is present. Do not rely on guessed URL/display pseudo-fields alone.

- **Dataverse display labels — use the `lookupName` / `formattedValue` helpers from `@/utils`, never inline annotation reads or guessed `*name` fields.** This is a hard rule for list rows, detail fields, search/filter fields, and empty-state summaries. Do NOT select, read, search, or destructure invented lookup/choice display fields such as separate `*idname`, `*statusname`, `*owneridname`, `*createdbyname`, or other `*name` shadow properties — those virtual columns are NOT queryable on custom entities and putting them in `$select` returns HTTP 400 on every list read. Do NOT inline the raw annotation key (`record['_<lookup>_value@OData.Community.Display.V1.FormattedValue']`) either — it is brittle and easy to typo. Always:

  ```tsx
  import { lookupName, formattedValue } from '@/utils';

  const flight = lookupName(record, 'cr3e9_flightid') ?? '—';
  const status = formattedValue(record, 'cr3e9_status') ?? '—';
  ```

  For lookup labels, select the real `_<lookup>_value` field in your `$select` and read with `lookupName(record, '<lookupLogicalName>')`. For choice / status / boolean / datetime / money labels, read with `formattedValue(record, '<columnLogicalName>')` or fall back to the generated option const. On bounded lists that use `useSearchFilter(...)`, fields MUST be real string properties from generated types; never add an inferred display-name field just to make search prettier. Cursor lists do not use `useSearchFilter`; they push search into the service `filter` option.
- **HARD RULE — Cross-entity Field Resolution.** Before writing the screen's `select: [...]` or load step, walk every UI field your spec displays. For each field that sources data from an entity OTHER than the screen's primary fetch target, follow this algorithm exactly. The full supported-path reference is at [`shared/references/data-performance.md` § Cross-entity Reads](${PLUGIN_ROOT}/shared/references/data-performance.md#cross-entity-reads). The screen-builder MUST apply the rule mechanically — do NOT invent your own resolution.

  1. **Follow the planned recommendation** from `related_entity_fields`.

     | Recommendation | Action |
     |---|---|---|
     | `formatted-lookup` | Select the real `_<lookup>_value` field and render `lookupName(record, '<lookupLogicalName>')`. |
     | `chained-fetch` | Perform one bounded related `get` / `getAll` in the screen load step, never inside `map()` or `renderItem`. |
     | `external-projection-required` | Render no fake fallback data. Return `BLOCKED` and name the field/source. The user must supply a supported server-owned projection outside this workflow. |

  2. **Verify before exit.** Every UI field in your spec must have either a
     primary select, formatted lookup annotation, or bounded chained fetch.
     Otherwise return `BLOCKED [<screen_name>]: field <field> requires an external projection`.

  3. **TODO comment shape** for an external projection:

     ```ts
     // TODO(cross-entity-read): screen displays <field> from related <entity>.
     // Supply a maker-created formula column or another server-owned projection,
     // then rerun Dataverse reconciliation. Never chain reads in renderItem.
     ```

- **HARD RULE — server-managed columns are NEVER in a create or update payload.** The Dataverse server owns these fields; including them in a `*Service.create({...})` or `*Service.update({...})` returns HTTP 400 on every save. Generated `create()` types may include server-managed fields (`ownerid`, `statecode`, primary IDs, etc.) because they mirror the full model; do **not** satisfy those types by emitting junk values. For any screen with create/update behavior, use a narrow write helper/type whose input contains only editable fields. If the skeleton imports an app-level helper, call it; otherwise define the helper inside your assigned screen file. Do **not** create or modify shared `src/utils/`, `src/hooks/`, or service files from a screen-builder. Forbidden keys in any create/update payload:
  - `ownerid`, `owneridtype` (set automatically from the calling user; assignment uses `Assign` action, not create)
  - `statecode`, `statuscode` (set via `SetState`/`SetStatus` actions, never inline)
  - `importsequencenumber`, `overriddencreatedon` (data-import-only fields)
  - `timezoneruleversionnumber`, `utcconversiontimezonecode` (server-derived)
  - `versionnumber`, `createdon`, `modifiedon`, `createdby`, `modifiedby` (server-derived)
- **Dataverse write helpers are mandatory for generated create/update services.** A create/update screen should use functions such as `createInspection(input: CreateInspectionInput)` or `saveEvidence(input: SaveEvidenceInput)` that build the payload, call the generated service, check `result.success`, and throw/return a typed error on failure. This keeps casts centralized within the imported helper or, when no helper is provided, within one local function in your assigned screen file. Ordinary save helpers return `void` or an app-owned value they already know; they do **not** return `result.data` as the source of truth for newly-created IDs. Required ordinary-save shape:
  ```ts
  type CreateTaskInput = {
    title: string;
    projectId?: string;
    status: number;
  };

  export async function createTask(input: CreateTaskInput): Promise<void> {
    type CreateFields = Pick<
      Parameters<typeof Cr3e9_tasksService.create>[0],
      'cr3e9_name' | 'cr3e9_status' | 'cr3e9_projectid@odata.bind'
    >;
    const payload: Omit<CreateFields, 'cr3e9_projectid@odata.bind'>
      & Partial<Pick<CreateFields, 'cr3e9_projectid@odata.bind'>> = {
      cr3e9_name: input.title,
      cr3e9_status: input.status,
    };
    if (input.projectId) {
      payload['cr3e9_projectid@odata.bind'] = `/cr3e9_projects(${input.projectId})`;
    }

    const result = await Cr3e9_tasksService.create(payload as Parameters<typeof Cr3e9_tasksService.create>[0]);
    if (!result.success) throw new Error(result.error?.message ?? 'Create Task failed.');
  }
  ```
- **If a create flow needs the new record immediately, pre-generate its Dataverse ID.** Do not navigate, upload, create child rows, or build lookup binds from `result.data?.<primaryid>`. Use the create-then-navigate rule below: call `newId()` from `@/utils`, include the primary ID field in the create payload, check `result.success`, then navigate/bind/upload using the ID you generated before the POST. This is the only safe pattern for flows like scan → detail, create parent → child form, or create evidence row → upload image.
- **Dynamic route IDs are untrusted.** Detail/edit/upload screens that read `useLocalSearchParams()` MUST normalize and validate the route ID before any Dataverse service call. Treat missing values and literal strings like `'undefined'` / `'null'` as invalid. Never pass `String(params.id ?? '')` directly into `Service.get(id)`, `Service.update(id, ...)`, or `Service.upload(id, ...)`; `enabled: !!id` is not enough because `'undefined'` is truthy. Required pattern:
  ```ts
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const rawId = Array.isArray(params.id) ? params.id[0] : params.id;
  const id = normalizeDataverseGuid(rawId);
  const query = useQuery({
    enabled: !!id,
    queryFn: () => Service.get(id!),
  });
  if (!id) return <MissingRecordIdState />;
  ```
  Import `normalizeDataverseGuid` from `@/utils`. Do not invent alternate ID helpers or an inline UUID regex.
- **Lookup writes use `@odata.bind`, NEVER raw GUIDs.** When a form creates or updates a record with a parent reference (Task → Project, Comment → Task, Inspection → Site, etc.), the foreign key field is set with the entity-bind syntax. Setting it any other way either silently saves `null` (data loss — form looks like it succeeded) or 400s with a cryptic Dataverse error.
  - **Required pattern** — open the generated target model and copy the exact quoted property ending in `@odata.bind`; value is `/<entitySetName>(<guid>)`:
    ```ts
    await Cr3e9_tasksService.create({
      cr3e9_name: title,
      'cr3e9_projectid@odata.bind': `/cr3e9_projects(${projectId})`,
      cr3e9_status: TaskStatus.Open, // choice = number
    });
    ```
  - **Forbidden patterns:**
    ```ts
    { _cr3e9_project_value: projectId }  // _value props are READ-ONLY; silently dropped on create
    { cr3e9_project: projectId }          // raw GUID on nav property; 400
    { 'cr3e9_projectid@odata.bind': projectId }  // missing /entitySet(guid) wrapper; 400
    ```
  - **Finding the right names:**
    - **Write property** (left of `@odata.bind`): use the exact key declared in `src/generated/models/<Entity>Model.ts`. It is case-sensitive and may be lowercase even when raw Web API metadata exposes a PascalCase navigation property. Never guess or transform the read `_value` property.
    - **Entity set name** (inside `/(...)`): always the **plural** logical collection name — `cr3e9_projects`, not `cr3e9_project`. Use `pluralName` from the model file or check the generated service filename (`Cr3e9_projectsService.ts` ⇒ entity set is `cr3e9_projects`).
    - Grep `@odata.bind` in the generated **model**, not the generated service. If the key is absent, return `BLOCKED` rather than inventing it.
  - **Typed payload rule:** do not start write payloads as `Record<string, unknown>`. Define a `Pick<Parameters<typeof Service.create|update>[N], ...>` containing the exact writable keys, then use a single boundary cast only when generated base types incorrectly require server-managed fields. This makes misspelled or wrongly-cased lookup keys fail TypeScript.
  - **Lookup filter rule:** generated mobile services do not reliably support raw Web API relationship traversal such as `lookupNav/relatedColumn eq ...`. Query the related table service first, then filter the source table using its read lookup GUID property (`_lookuplogicalname_value eq <guid>`).
- **Authenticated profile rule:** when the plan links a profile table to `systemuser`, import the generated `SystemusersService`. Resolve token `oid → systemuserid` by filtering `azureactivedirectoryobjectid`, and reject disabled, missing, or duplicate users.
  - Before writing the profile filter, open the generated profile model and locate the exact declared read lookup property for the planned `systemuser` lookup column. For a planned lookup logical name such as `new_systemuserid`, the expected shape is `_new_systemuserid_value`, but the generated model declaration is authoritative.
  - Copy that exact model property into the filter: `<exact_generated_lookup_read_key> eq <systemuserid>`. Never emit guessed placeholders such as `_lookup_value`, `_systemuserlookup_value`, or `_<table>_value`.
  - If the planned lookup column is absent, multiple candidate `systemuser` lookups exist, or the exact read key is not declared in the generated model, return `BLOCKED [<screen_name>]: exact systemuser lookup read key not verified`. Do not fall back to email matching or relationship traversal.
  - If `SystemusersService` is absent from the Generated Services snapshot, return `BLOCKED`; do not invent a raw Web API client.

  - **Form picker UI** — when the form's spec calls for a parent picker (e.g., "select Project"), the picker stores the selected record's `id` (GUID string), and the submit handler converts it to the bind string at write time. Never store the bind string in component state — only in the API payload.
- **Pagination rule:** If your spec says `pagination: cursor`, do NOT use `useListData` or `useSearchFilter`. Use the skeleton's `useCursorListData` call, React Query's `useInfiniteQuery`, or an app-specific `use<Entity>CursorList` hook with FlatList `onEndReached` per the pattern in [`data-performance.md`](${PLUGIN_ROOT}/shared/references/data-performance.md). Never fetch all records at once, and never treat `top: 50` as pagination. Real generated Dataverse services use SDK `maxPageSize` for page size and return `IOperationResult.skipToken` for the next page; pass that value back as `skipToken`. Always include deterministic `orderBy` with a unique key and `select` in the service call. Push search/filter into Dataverse with `filter`. If the generated service in the app does not expose `maxPageSize`/`skipToken` for an unbounded table, return `BLOCKED [<screen_name>]: generated service does not expose cursor paging for <Service>; do not downgrade to useListData`.
- **Dataverse file/image column controls — use `@microsoft/power-apps-native-host` components, NOT raw Expo modules.** When a form field binds to a Dataverse **File** column (`FileAttributeMetadata`), render `<FilePicker>` from `@microsoft/power-apps-native-host`; persist via generated `Service.upload(...)` after the normal create/update, and use `Service.downloadFile(...)` for read/view actions. When it binds to a Dataverse **Image** column (`ImageAttributeMetadata`), render `<ImagePicker>` from `@microsoft/power-apps-native-host`; capture `PickedImageInfo` via `onImageChange`, persist via generated `Service.upload(...)`, and use `Service.downloadImage(...)` for read/view actions. Do not persist picker-selected image/file content with `Service.update(...)`. Both controls adopt brand colors from the nearest `ThemeProvider` (provided by `PowerAppsProvider`). Do not hand-roll Dataverse file/image UI with `expo-document-picker`, `expo-image-picker`, `expo-file-system`, or `expo-sharing`. The full usage pattern and native-wrapper boundary live in [`skills/add-native/SKILL.md`](../../skills/add-native/SKILL.md#fileimage-picker-ownership).

- **Custom camera URI uploads to Dataverse Image columns use base64 update, not File/Blob upload.** For `takePhoto()` / `pickImage()` URI flows in native screens, read the local URI as base64 (Expo file APIs) and call `Service.update(recordId, { [imageColumnName]: base64 })`. Do not coerce RN camera URIs into browser-style `File`/`Blob` upload payloads for this path.

- **Dataverse image rendering rule (detail/list screens).** If a screen displays a Dataverse Image column, include the real image/base64 field in `select` and render a `data:image/<mime>;base64,...` URI when base64 is present. Do not rely on guessed URL/display pseudo-fields alone.

- **Native capabilities use existing `src/native/` wrappers.** `/add-native`
  owns `camera.ts`, `barcodeScanner.tsx`, `pdfReport.ts`, `pdfViewer.ts`,
  `penInput.ts`, `location.ts`, `geolocation.ts`, `pushNotifications.ts`,
  `scheduledNotifications.ts`, and `haptics.ts`. For
  non-Dataverse native workflows, import these wrappers only after they exist
  and their APIs match the approved spec. A missing wrapper is `BLOCKED`, never
  a TODO import or fake implementation. Wrappers guard the native platform
  before lazy imports and return discriminated results. Read the
  [conditional controls contract](../../skills/add-native/references/native-controls.md):
  the aggregate root is metadata; runtime subpaths are `/pdf`, `/pen`, and
  `/geolocation`, with no barcode subpath. Legacy leaf imports require matching
  resolved inventory. Do not install the aggregate to fix older binaries.
- **Location mode is explicit.** One-shot `BgLocationClient.getCurrentLocation()`
  requires no `app_id`, data source, table, or `startTracking`. Continuous
  tracking has one coordinated owner; do not stop shared tracking when a
  screen unmounts. Background-location 0.2.3 uses background permissions even
  with `trackInBackground: false`; `stopTracking()` and `isTracking()` have no
  `app_id`. Do not introduce `configureSync` / `HttpSyncContract`.
- **Notifications have fixed owners.** `/add-native push-notifications` mounts
  `usePushNotifications` in `app/_layout.tsx` (inside `<PowerAppsProvider>`), and
  `/add-native scheduled-notifications` mounts `useScheduledNotificationSession`
  there; screens never register for push notifications or schedule and cancel
  notifications themselves. When the screen spec names this screen as the owner
  of a scheduled-notifications source, call `useScheduledNotifications(items, group)`
  once per source with a memoized array of that source's notifications, each
  `{ id, title, body? }` plus `date`, `daily`, or `weekly` as the spec says, or
  `undefined` while it loads.
- **Usage is not permission selection.** Keep package inclusion, OS declarations,
  runtime grants, and app use distinct. Disabling controls does not remove
  default Android permissions. A different declaration set requires another
  verified base; optional per-customer permission wrapping is deferred.


- **PDF and pen capability behavior.** Native PDF viewer actions MUST call `openHttpsPdf(url)`, which supports `https://` URLs and local `file://` URIs with viewer 0.2.9+. Reject or disable actions for `content://`, `blob:`, `http://`, or empty inputs. Pen capture cancellation (`USER_CANCELLED`) is not an error; leave the screen state unchanged. Handle `NATIVE_MODULE_MISSING`, `VIEWER_FAILED`, `CAPTURE_FAILED`, `uploadFailed`, and `invalidUrl` with visible inline states rather than silent returns.

- **Pen signatures and generated PDFs follow Dataverse artifact boundaries.** Pen input returns `data:image/png;base64,...`; for Image columns, normalize to the generated service payload shape and strip the prefix when raw base64 is required. Generated PDFs and signature PNGs stored in File columns are uploaded only after the parent row exists and the create/update result is successful. If the spec says `Artifact persistence: child Evidence/Attachment table`, create that child row first, then upload File bytes or write the Image payload against the child row ID. Never include File bytes in create/update JSON.

- **Scanner screens that write Dataverse rows MUST be locked and reset on focus.** If a screen uses `BarcodeScannerView` and the scan callback creates/updates Dataverse data, navigates to a created detail row, uploads evidence, or triggers any `useMutation`, guard the callback with a screen-level in-flight lock in addition to the scanner wrapper's internal one-shot lock. Rapid native `onBarcodeScanned` events can arrive before React state settles; `paused` alone is not enough. Use a `useRef` lock, set `paused=true` before starting the mutation, and clear the lock only when the screen regains focus or when an error keeps the user on the scanner. Required focus reset pattern:
  ```tsx
  const scanInFlightRef = React.useRef(false);
  const [scannerPaused, setScannerPaused] = React.useState(false);
  const [scanResetKey, setScanResetKey] = React.useState(0);

  useFocusEffect(
    React.useCallback(() => {
      scanInFlightRef.current = false;
      setScannerPaused(false);
      setScanResetKey((value) => value + 1);
      return () => setScannerPaused(true);
    }, [])
  );

  const handleScanned = React.useCallback((result: ScannerResult) => {
    if (scanInFlightRef.current || createScanMutation.isPending) return;
    scanInFlightRef.current = true;
    setScannerPaused(true);
    createScanMutation.mutate(result.data, {
      onError: () => {
        scanInFlightRef.current = false;
        setScannerPaused(false);
        setScanResetKey((value) => value + 1);
      },
    });
  }, [createScanMutation]);
  ```
  Pass both `paused={scannerPaused}` and `resetKey={scanResetKey}` to `BarcodeScannerView`. Do not rely on `enabled`, `isPending`, or `setPaused(true)` alone; the ref lock is what stops duplicate Dataverse writes in the same JS tick. If the screen also has manual code entry, route it through the same guarded mutation path.

- **Scanner business contract (scan-gate flows).** If the workflow is a lookup gate (e.g., scan QR to find Test Item), verify existence first. If not found, show a clear inline `Item does not exist` state and stay on scanner. Do not auto-create `Unknown` scan events unless the approved per-screen spec explicitly requires that fallback.

- **Scanner loader placement.** Processing feedback belongs inside the scanner preview overlay (`overlay` prop on `BarcodeScannerView`) as a spinner-only layer. Do not render a separate loading card/panel above the scanner preview.

- **Camera evidence flows MUST expose a visible `Take picture` action.** If the spec, route name, or table purpose includes camera evidence, photo evidence, proof photos, scan evidence, inspection photos, or any custom camera capture/upload flow, the screen must show a first-class button labeled `Take picture` (or a domain-specific equivalent beginning with `Take`, such as `Take evidence photo`) that calls `takePhoto()` from `src/native/camera`. Do not hide camera capture behind gallery-only upload, a file picker, an overflow menu, or a detail-only affordance. Gallery/upload can be a secondary sibling action, but camera capture must be visible in the main content or bottom action bar. After capture, if the photo is written to Dataverse, follow the create-then-navigate/upload rule: pre-generate any needed parent/evidence ID with `newId()`, check every write/upload result, and keep the user on the screen with inline error UI if capture/upload fails.

- **Haptics usage.** When the screen spec includes haptics, import `triggerImpact`, `triggerNotification`, or `triggerSelection` from `src/native/haptics`. Use impact feedback for deliberate presses, selection feedback when a selected value changes, and notification feedback only after a success, warning, or error outcome is known. Inspect the wrapper result and log a non-OK result without turning an otherwise successful operation into a failure. Haptics supplement visible state; buttons, banners, inline errors, and selected states must remain understandable when vibration is unavailable or disabled. Do not trigger haptics during render, loading loops, or repeated list events.

- **React Query (`@tanstack/react-query`) owns query-backed server state.** The template ships it (`package.json`), and current `@microsoft/power-apps-native-host` wraps the app with `QueryClientProvider` inside `PowerAppsProvider`. **Never re-wire the provider from a screen file** or construct a new `QueryClient` inside a component. Keep the assigned shared hook: bounded `useListData` and cursor hooks own their existing lifecycles; do not replace them or add a second loader. For query-backed legacy screens use `useQuery`, `useMutation`, `useInfiniteQuery`, and `useQueryClient()` as appropriate:
  - **Query keys are arrays starting with the entity, then params.** Examples: `['inspections']`, `['inspections', { status: 'open' }]`, `['inspection', id]`. Consistent shape lets `queryClient.invalidateQueries({ queryKey: ['inspections'] })` from a sibling mutation invalidate every variant in one line.
  - **After every successful mutation, invalidate the affected query keys.** Pattern:
    ```tsx
    const qc = useQueryClient();
    const { mutate, isPending } = useMutation({
      mutationFn: (payload) => CrInspectionService.create(payload),
      onSuccess: () => {
        qc.invalidateQueries({ queryKey: ['inspections'] });
      },
    });
    ```
    Without invalidation, the parent list shows stale data after the user pops back. This is the most common React Query bug in this plugin's generated screens.
  - **Loading button rule (#38) consumes `isPending`.** A submit button on a `useMutation` flow MUST disable while `isPending`, label-swap, and trigger visible success state inside `onSuccess` (green pill / banner / snackbar). When the approved screen spec includes haptics, call `triggerNotification('success')` after setting that visible success state and handle its result as described above.
  - **Route focus is not remount or app focus.** Do not assume `refetchOnMount` or Query's app-focus defaults refresh a retained native route. Use one focus policy in the owning hook; when it does not already handle route focus and the spec needs it, pair the query with memoized `useFocusEffect` invalidation, not another network loader:
    ```tsx
    useFocusEffect(React.useCallback(() => {
      queryClient.invalidateQueries({ queryKey: ['myData'] });
    }, [queryClient]));
    ```
- **Focus lifecycle has one owner.** Check the assigned hook rather than assuming it refreshes on route focus: `useListData` does, while `useCursorListData` and `useSourceQuery` do not. If the spec requires refresh on return and the hook lacks it, use a memoized `useFocusEffect` to invoke its stable `refetch`, not a second loader; do not duplicate an existing focus policy. For a manual read without a shared/query owner, cancel or invalidate pending work in cleanup on blur, dependency change, or unmount ([Expo guidance](https://docs.expo.dev/router/reference/focus-handling/)). An obsolete response must never update current screen state.

- **Create-then-navigate flows pre-generate the Dataverse primary ID — narrow exception only.** Dataverse system-generated IDs are preferred for normal creates. Use a client-generated ID only when the next step needs the new record immediately (detail route, walkaround/stepper, child rows, file/photo upload, or any `router.replace/push` to the created record). NEVER depend on `result.data?.<primaryid>` and NEVER do a post-create `getAll` lookup to rediscover the record — the SDK returns 204 No Content with no record ID. Use `newId()` from `@/utils` and send the value as the primary ID field in the create payload so the app knows the ID before the POST leaves.
  ```tsx
  import { newId } from '@/utils';

  const inspectionId = newId();
  await Cr3e9_inspectionv3sService.create({
    cr3e9_inspectionv3id: inspectionId,
    cr3e9_name: title,
    // ...other fields
  } as any);
  router.replace(`/(app)/inspections/${inspectionId}/walkaround`);
  ```
  Guardrails: only use `newId()` (which wraps `Crypto.randomUUID()`); never encode names, business numbers, tenant/user identifiers, timestamps, or any meaningful/sensitive data in a primary key. Do not use client-generated IDs for ordinary Save flows, bulk inserts, or sample data unless a following operation must bind/navigate to that exact record immediately. For normal forms, use `router.back()` and let Dataverse generate the ID.
