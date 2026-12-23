# Power Pages OOB Component Catalog

A curated catalog of React components consumed by the `create-site` skill. Two tiers, both **flat**:

| Tier | Folder | Files | Authored by |
|---|---|---|---|
| **shadcn** | `react/shadcn_components/` | 50 `<kebab>.tsx` primitives (button, card, dialog, …) | shadcn/ui (bundled verbatim) |
| **OOB** | `react/oob_components/` | 31 `<Pascal>.tsx` composites (Form, DataTable, FeatureCard, …) | This repo |

Plus:
- `react/shadcn_components/_docs/` — 59 `.txt` reference cards (shadcn/ui API + example code) the agent reads when answering "how do I use `<Primitive>`".
- `react/_runtime/` — always-needed scaffold files (`globals.css`, Tailwind/PostCSS/shadcn config, `lib/utils.ts`) plus hook sources installed on demand with selected OOB components.
- `react/OOB_INDEX.md` — the single-file index the `create-site` agent reads to bind shared components to composites.

> **Status:** React is the reference tier (31 composites). The **Angular tier** at `angular/` (spartan/ui) now has the **full set minus the vendored AI controls — 29 composites** + a playground; see `angular/README.md`. Vue / Astro mirrors are still deferred.

## Why this convention

Each composite has **rich props** (`Form` accepts `fields[]` / `steps[]` / `layout` / `sectionType` / `showProgress`, etc.) instead of a discrete variant list. Pages compose the props they need; there is no separate "variant picker" pass. Picking is **by name only**.

The catalog is intentionally **flat** — no `meta.json`, no `registry.json`, no per-component folders, no per-variant example files, no SHA-256 provenance. The agent inspects source imports to compute install closures, and `OOB_INDEX.md` is the human-readable index.

## Repo layout

```
components/
├── README.md                       (this file)
├── THEME_CONTRACT.md               shadcn HSL var contract + context-class contract
├── CHANGELOG.md                    rolling log of every catalog change
└── react/
    ├── _runtime/                   scaffold foundations + on-demand hook sources
    │   ├── globals.css             Tailwind layers + shadcn HSL vars + section-/input-/btn-context classes
    │   ├── tailwind.config.js      shadcn preset + basis-* safelist + custom fontFamily / borderColor.DEFAULT
    │   ├── postcss.config.js
    │   ├── components.json         shadcn CLI config
    │   ├── lib/utils.ts            cn() helper
    │   └── hooks/                  copied only when selected primitives import them
    │       ├── use-toast.ts        toast hook (also pulls the toast primitive)
    │       └── use-mobile.tsx      sm-breakpoint media query hook
    ├── OOB_INDEX.md                index of all 31 OOB composites (agent reference)
    ├── shadcn_components/
    │   ├── <kebab>.tsx             50 shadcn primitives (verbatim from shadcn/ui)
    │   └── _docs/<Name>.txt        59 shadcn API reference cards
    └── oob_components/
        └── <Pascal>.tsx            27 shadcn-based composites + NLSearchBar + SummaryControl (vendored, installed via the AI-controls step)
```

## How `create-site` consumes the catalog

1. **Phase 2.1.b — scaffold prereqs.** `scripts/components/install-scaffold-deps.js` runs against the freshly-scaffolded React+Vite project. It:
   - Computes the union of `BASE_DEPS` (the fixed shadcn + form/validation runtime) **plus** every npm package imported by any `.tsx` in this catalog or its on-demand hooks, then `npm install`s them.
   - Copies the always-needed runtime files into canonical project locations (Tailwind/PostCSS config at root, `lib/utils.ts` at `src/lib/`, and `globals.css` at `src/styles/`). Hooks are deferred until Phase 5.2.
   - Patches `tsconfig.json` / `vite.config.ts` with the `@/*` → `src/*` path alias and injects `import './styles/globals.css'` at the top of `src/main.tsx`. Every patch is idempotent.

2. **Phase 3 step 5 — component planning with OOB classification up front.** Agent reads `react/OOB_PICKER.md` once and classifies every candidate shared component into Category A (direct OOB — recorded on the page's `directOob`, no shared-component file authored), B (wrapper-with-extras — entry in `COMPONENTS_DATA` with `wrapsOob`), or C (generative — entry in `COMPONENTS_DATA` with `generativeReason`). The user-facing Shared Components count excludes Category A.

3. **Phase 3 plan HTML render.** The Pages & Components section of `create-site-plan.html` lists, per page, every shared component used and its OOB binding (or "generative" with a reason). The user sees exactly which composites the site will pull in **before** approval.

4. **Phase 5.2 step 3 — install picks.** A single `scripts/components/install-oob-composites.js --pick <Name> --pick <Name> ...` call:
   - Parses each picked composite's `.tsx` for `@/components/ui/<kebab>` and `@/components/oob/<Pascal>` imports.
   - Computes the transitive closure across OOB composites, shadcn primitives, and `@/hooks/*` imports, including hook-to-primitive dependencies.
   - Flat-copies primitives to `<projectRoot>/src/components/ui/<kebab>.tsx`, composites to `<projectRoot>/src/components/oob/<Pascal>.tsx`, and required hooks to `<projectRoot>/src/hooks/`.
   - Idempotent: re-runs are byte-compared no-ops.

## Authoring rules

- shadcn primitives were **lifted verbatim** from a standalone **reference PoC** (no longer in this repo) — specifically its `src/components/ui/` directory. Do not hand-edit them; replace by re-copying from upstream shadcn/ui if a primitive needs refreshing.
- OOB composites must:
  - Import `cn` from `@/lib/utils` (or use Tailwind classes only).
  - Import shadcn primitives via `@/components/ui/<kebab>` — never directly from `@radix-ui/*`.
  - Import sibling composites via `@/components/oob/<Pascal>`.
  - Consume the shadcn HSL var contract for colors (Tailwind utilities `bg-primary` etc.) and the context classes (`section-*`, `input-on-*`, `card-on-*`, `btn-on-*-*`) declared in `_runtime/globals.css`. Inline `style={{ color: "hsl(var(--token))" }}` is permitted when a token isn't expressible as a Tailwind utility.
- Adding a new OOB composite: drop `<Pascal>.tsx` into `react/oob_components/` and add a row to `react/OOB_INDEX.md`. No `meta.json`, no `examples/`.
- Adding a new shadcn primitive: drop `<kebab>.tsx` into `react/shadcn_components/`. Optionally add a `_docs/<Display>.txt` card. The installer scanner will pick its npm deps up automatically.
- **AI-controls composites (special install):** `NLSearchBar` and `SummaryControl` are **not** shadcn-based — they wrap prebuilt controls vendored into `src/vendor/sophia/`. Their wrapper `.tsx` lives in `react/oob_components/` but imports `@/vendor/sophia/*`; the compiled controls + their deps + the vite/tsconfig changes are installed **only when the composite is picked**, by `scripts/components/install-ai-controls.js` (needs the native-controls source via `POWERPAGES_NATIVE_CONTROLS_ROOT`; pins the site to React 18). Normal scaffolds are unaffected — the global dep scanner never sees these deps because the wrappers import only `react` + `@/vendor/sophia/*`. The installer also **recolors the vendored SVG icons** (`sophia/constants/*.js`, via `scripts/lib/recolor-ai-icons.js`): each hardcoded color is rewritten in place to `var(--ai-icon-*, <orig-hex>)` so the icons re-skin with the site theme (the wrappers declare those vars from their `theme` prop). Those icon files are therefore intentionally **not** byte-identical to the monorepo source; every other vendored file is an exact copy.

## Testing

```bash
# Catalog integrity + installer behaviour
node --test plugins/power-pages/scripts/tests/components/*.test.js
```

The integrity test verifies that every `@/components/ui/*` and `@/components/oob/*` import in the catalog resolves to a file on disk, that no shadcn primitive imports an OOB composite (cross-tier), and that all canonical `_runtime/` files exist.

## Compatibility note

This catalog is the post-pivot revision (migrated from a standalone reference PoC). Sites scaffolded before the pivot used a meta.json + registry.json layout with rich variant lists per composite. The new layout drops both — composite props subsume variants. New sites created with `create-site` after the pivot get the full catalog from scaffold time onwards.
