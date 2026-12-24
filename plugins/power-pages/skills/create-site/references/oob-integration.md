# OOB component integration (React SPA built from scratch)

Read this file when `create-site` reaches OOB-1 for a React SPA built from
scratch, and follow each checkpoint at the phase the skill names. Never apply it to
the template customization path, Angular, Vue, or Astro SPAs, or non-SPA sites.

The OOB catalog provides Power Pages composites plus their transitive shadcn
primitives and hooks. It is not bundled with the plugin; OOB-1 fetches it from the
Power Pages OOB components repo.

## OOB-1: Fetch the catalog and prepare the SPA runtime

Run this checkpoint for React SPA sites built from scratch only, in Phase 2.4,
after the template files are copied and before the normal dependency install. Do
not run it on the template customization path.

The OOB catalog is not bundled with the plugin. Fetch it first:

```bash
node "${PLUGIN_ROOT}/scripts/fetch-oob-catalog.js" --framework react
```

The script prints one JSON object and always exits 0. It pins the catalog ref
to a commit and sparse-downloads only that framework's folders into a shared
per-user cache (`~/.power-platform-skills/oob-cache/<sha>/react/`), reusing
the cache when the commit is already present.

- On `"ok": true` with `"available": true`, record `OOB_CATALOG_ROOT` (the
  `root` field) and `OOB_CATALOG_SHA` (`sha`). Every later OOB checkpoint uses
  them. If they are lost later in the session, rerun the fetch command; a cached
  commit is reused without downloading again.
- On `"ok": false` or `"available": false`, tell the user the OOB catalog could
  not be loaded (include `error`), then build the site generatively and skip
  every remaining OOB checkpoint, as for Angular, Vue, and Astro.

Then prepare the runtime with the fetched CLI:

```bash
node "<OOB_CATALOG_ROOT>/bin/powerpages-oob.mjs" init "<PROJECT_ROOT>"
```

This idempotently configures the `@/*` alias, writes `components.json`, imports
the OOB/shadcn global styles, and installs the runtime item and its npm
dependencies. Preserve the current `theme.css` design architecture: map the
approved site tokens into the OOB/shadcn token contract
(`<OOB_CATALOG_ROOT>/react/THEME_CONTRACT.md`) instead of replacing the newer
design system.

Skip OOB-1 for Angular, Vue, and Astro.

## OOB-2: Classify planned UI against the catalog (OOB first)

Run this checkpoint for React SPA sites in Phase 3 step 7, while deciding each page's
sections and shared components, **before** the component table is presented to the
user. Never decide a component list first and reconcile it with the catalog
afterwards.

Read `<OOB_CATALOG_ROOT>/react/OOB_PICKER.md` once and use
`node "${PLUGIN_ROOT}/scripts/get-oob-detail.js" --catalog "<OOB_CATALOG_ROOT>" --list`
to validate names. For an individual composite contract, run:

```bash
node "${PLUGIN_ROOT}/scripts/get-oob-detail.js" --catalog "<OOB_CATALOG_ROOT>" "<Composite>"
```

Do not inspect or modify copied OOB implementation files.

**OOB components have first priority.** Never build a component from scratch when an
OOB composite covers the same purpose. This applies to every UI region on every page,
not only shared components: site chrome (header, footer, side navigation), page
sections (hero, page header, feature cards, stats, FAQ, timeline, tabs, carousel,
comparison, banners), data views (tables, lists, grids, catalogs, list-detail,
detail views, query/filter bars, charts, calendars), forms and sign-in pages, and
empty/error states.

Classify every region in this order and stop at the first that applies:

1. **A - direct OOB**: an OOB composite covers the region's purpose through its
   props. The page imports the composite directly; do not create a pass-through
   wrapper.
2. **B - OOB wrapper with real behavior**: an OOB composite covers the region's core
   UI but the region needs behavior, composition, or a domain data layer the
   composite does not provide. Create a shared wrapper that renders the composite and
   adds only that missing behavior.
3. **C - generative**: only when no OOB composite covers the region's purpose, even
   with a wrapper.

A category-C `generativeReason` must name the closest OOB composite that was
considered and the specific capability it lacks (for example, "Timeline: no support
for interactive drag-to-reschedule"). These are **not** valid reasons to build from
scratch:

- Visual style, branding, or the design thesis. The approved theme tokens restyle
  OOB composites; distinctive design comes from tokens, page composition, imagery,
  and copy, not from rebuilding a covered component.
- Different copy, content, item counts, or data. Pass them through props.
- A layout or variant the composite already supports through props.
- Small additions such as an extra button, badge, or link. Use category B, or place
  them next to the composite on the page.

Every OOB composite in the plan must be relevant to the page's purpose. Never add
irrelevant UI just to increase catalog usage. A copied OOB composite remains
byte-identical to its catalog source; custom behavior belongs in a wrapper or page.

## OOB-3: Persist the approved binding contract

For React SPA plan data:

- Add `directOob: string[]` to each `PAGES_DATA` entry that directly imports OOB
  composites.
- Add either `wrapsOob: { name, additionalFunctionality }` or
  `generativeReason: string` to each `COMPONENTS_DATA` entry.
- Never include a category-A pass-through wrapper in `COMPONENTS_DATA`.

Before each React OOB plan render, write the exact candidate JSON to
`docs/plan-data.json` with the `Write` tool and render from that file. Overwrite it
with each revision so it always matches the plan being reviewed. After the user
approves the plan, generate:

```bash
node "${PLUGIN_ROOT}/scripts/generate-oob-binding-map.js" --project "<PROJECT_ROOT>" \
  --catalog "<OOB_CATALOG_ROOT>"
```

`docs/oob-binding-map.json` is the authoritative implementation contract. Do not
hand-edit it.

## OOB-4: Install and implement approved bindings

Before any write under `src/components/**` or `src/pages/**`, require the map
and query the target file's binding:

```bash
node "${PLUGIN_ROOT}/scripts/get-oob-binding.js" --require-map --project "<PROJECT_ROOT>"
node "${PLUGIN_ROOT}/scripts/get-oob-binding.js" "<Name>" --project "<PROJECT_ROOT>"
```

Use the printed import, composite, primitive, and page binding as context for that
file. If a delegated writer will change the file, pass the lookup output verbatim.
When the map is missing, regenerate it before writing.

Install all approved composites in one deterministic invocation:

```bash
node "<OOB_CATALOG_ROOT>/bin/powerpages-oob.mjs" add Form DataTable FeatureCard \
  --cwd "<PROJECT_ROOT>"
```

The picks are the union of every page `directOob` value and every
`wrapsOob.name`, excluding `NLSearchBar` and `SummaryControl` (installed below).
The CLI copies the selected composites and their transitive shadcn
primitive/hook closure from the cached catalog, and npm-installs only missing
packages. Do not edit the installed OOB files.

## OOB AI controls and reserved AI placements

`NLSearchBar` and `SummaryControl` are compiled React controls. They may be
selected only when `POWERPAGES_NATIVE_CONTROLS_ROOT` resolves to a valid source.
When either is selected:

```bash
node "${PLUGIN_ROOT}/scripts/components/install-ai-controls.js" "<PROJECT_ROOT>" \
  --native-controls-root "<POWERPAGES_NATIVE_CONTROLS_ROOT>" \
  --catalog "<OOB_CATALOG_ROOT>" --composites NLSearchBar,SummaryControl
```

Pass only the selected AI controls to `--composites`. The script copies their
wrappers into `src/components/oob/` along with the compiled controls.

This switches the site to React 18 compatibility mode. Restart the dev server and do
not use React 19-only APIs.

Integrate these controls with the existing Phase 3 AI readiness data:

- `NLSearchBar` reserves the later Search Summary `/add-ai-webapi` surface.
- `SummaryControl` reserves the later Data Summarization `/add-ai-webapi` surface.
- If an OOB AI control is selected for an `AI_SUMMARY_PLACEMENTS` entry, use that
  control as the reserved surface. Do not add a duplicate AI card or comment marker.
- If no OOB AI control is selected, keep the existing comment-marker approach.
- Creation must not claim live AI behavior. Label the surface as reserved for later
  wiring, and keep the site functional without an AI backend.

## OOB-5: Verify and report

Before final review:

1. Confirm every page/component binding matches `docs/oob-binding-map.json`.
2. Confirm every copied OOB file is unchanged from the catalog at
   `<OOB_CATALOG_ROOT>` (commit `OOB_CATALOG_SHA`).
3. Build and browser-test every affected route and state.
4. Report direct OOB composites, wrappers, installed primitives/hooks, AI controls,
   React 18 mode when applicable, and any category-C generative exceptions.
