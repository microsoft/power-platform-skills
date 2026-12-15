# Mobile UI Patterns

Build screens that feel native and polished. This internal reference enforces screen archetypes, required states, and accessibility for Tamagui + Expo apps.

## When to use

- Building any new screen from the plan.md screen inventory
- Reviewing an existing screen for missing states (empty, loading, error)
- Adding accessibility labels, roles, and hit targets
- Choosing between `Sheet`, `Dialog`, and full-screen modal

Not this reference: Tamagui config/theme setup (use `skills/design-system/references/tamagui-integration.md`), overall project planning (use app planner/orchestrator).

## Screen archetypes

Every screen in the plan.md maps to one of these. Pick the right one first, then fill in the archetype's required elements.

### List archetype

Shows many of one entity.

Required:
- Header with contextual title plus count/status/meta when useful; create actions are labeled and bottom-reachable unless this is a single obvious list FAB with an accessibility label
- Search/filter bar if list can exceed ~15 items
- `FlatList` (React Native built-in) for dynamic data; never `.map()` in `ScrollView`
- Empty state (illustration + message + CTA)
- Loading state (skeleton rows, not spinner)
- Error state (message + retry)
- Pull-to-refresh
- Tap item to detail screen

Reference implementation: `shared/samples/screen-list.tsx`.

### Detail archetype

Shows one item with actions.

Required:
- Back button (leftmost in header)
- Hero section (image/title)
- Body sections spaced with `$6` separators or `<Separator />`
- Action buttons (edit, delete, share); destructive actions need confirm via `<AlertDialog>`
- Loading + error states for the single fetch

### Form archetype (create / edit)

Input-heavy.

Required:
- `react-hook-form` + `zod` schema
- Labels above inputs (never placeholder-as-label)
- Inline validation on blur, not every keystroke
- Error text below field, red, with icon
- Submit button disabled until valid
- Loading state on submit (button spinner, inputs disabled)
- `KeyboardAvoidingView` wrapping
- Dismiss-on-tap-outside
- Confirm-on-cancel if form is dirty

Reference: `shared/samples/screen-form.tsx`.

### Auth archetype

Sign-in, sign-up, reset password.

Required:
- Minimal branding (logo + tagline)
- One primary CTA, one secondary link
- Social buttons above email form if enabled
- Errors inline, never in native `Alert`
- Loading state on submit

### Tab-root archetype

Top-level tab destination. Usually wraps a list or home screen.

### Home dashboard pattern (ops / maintenance / inspection)

First screen after sign-in when the app tracks operational state, maintenance/audit queues, approvals, schedules, inspections, dispatch, or alerts.

Required shape:
- Compact context header (with site/location switcher for multi-site orgs and optional `Aa` + light/dark toggles)
- Primary workflow hero CTA card (e.g., **Scan Equipment QR** when QR/barcode scanning is core) + inline search bar
- **Compact single-row interactive metric/filter pill strip** (e.g., `4 Issues` · `2 In Repair` · `6 Due Soon` · `4 Warranty` using `MetricPill`) — saves ~180px vertically vs. giant KPI boxes and acts as a live filter (if a secondary analytics screen uses `StatTile`, cap at 2 columns per row)
- **Horizontal "Needs Attention" photo spotlight carousel** (`MediaCard`) visible above the fold for physical equipment/assets, followed by 3–5 actionable rows with visual thumbnails and clear status pills

Avoid duplicating the first List tab. Home summarizes and routes; the List tab browses everything.

### Visual catalog / showcase home pattern (retail / boutique / storefront)

First screen after sign-in for passenger- or customer-facing shopping, retail catalogs, duty-free boutiques, menus, or visual merchandise apps (`direction-showcase`).

Required shape:
- Compact brand + context header (with optional `Aa` + light/dark toggles)
- Concise editorial value-proposition banner + inline search + currency/category pills
- Horizontal **Featured Highlights** carousel of photo-first `MediaCard` / `media-showcase-card` items visible above the fold with direct primary CTAs (`Add to Bag`), browsable collection below, and floating bag/order bar — **zero** operational KPI boxes above the fold.

### Modal / Sheet archetype

Short, focused interactions (filter, quick-add, confirm).

Rule: if it could be a `Sheet`, it should be a `Sheet`. Full-screen modals only for multi-step flows.

```tsx
import { Sheet } from 'tamagui'

<Sheet modal open={open} onOpenChange={setOpen} snapPointsMode="fit">
  <Sheet.Overlay />
  <Sheet.Handle />
  <Sheet.Frame p="$4">
    {/* content */}
  </Sheet.Frame>
</Sheet>
```

Requires `PortalProvider`; if missing, see `skills/design-system/references/tamagui-integration.md`.

### Empty / onboarding archetype

First-run or empty-account state. Elements: illustration, 1-sentence value prop, primary CTA.

## Universal checklist (every screen)

- [ ] Each safe-area edge has one owner (native chrome/scroll adjustment or explicit `SafeAreaView` from `react-native-safe-area-context`, never both: `edges={['top']}` inside bottom `<Tabs>` navigators; `edges={['top', 'bottom']}` on standalone non-tab screens)
- [ ] Layout matches the app's Tamagui major: `View`/`Text` from `@tamagui/tailwind` with `className` for v3/Tailwind apps (`text-left` on `<Text>` inside `<Pressable>` on web), or Tamagui `YStack`/`XStack` for v2 apps
- [ ] Spacing and colors use verified theme tokens (bare names or Tailwind utilities such as `p-4 bg-surface0 text-text0` in v3/Tailwind; `$1`-`$10` and `$background`/`$color12` in v2), never raw hex
- [ ] Pixel `lineHeight` on Tamagui v3 text uses explicit `"px"` strings or `leading-[Npx]` (never bare numbers `>= 4`, which multiply font size on Android/iOS)
- [ ] WAI-ARIA props (`aria-label`, `role`, `aria-live`) on Tamagui v3 elements so Expo Web renders with zero React DOM prop warnings
- [ ] Has loading, empty, and error state components
- [ ] Works in light AND dark mode (test by toggling)
- [ ] `aria-label` on every icon-only Tamagui Pressable
- [ ] `role` on interactive Tamagui elements
- [ ] Min touch target 44x44 (use `hitSlop` if visual is smaller)
- [ ] No nested touch targets: do not put a `Button`, `Pressable`, `Touchable*`, `Link`, or tappable custom stack inside another `onPress` parent. Decorative children/overlays inside a tappable parent use `pointerEvents="none"`.
- [ ] No visible no-op buttons: if a handler would early-return because required state is missing, disable the button and show a short reason, or do not render it until the state exists.
- [ ] Keyboard doesn't obscure focused input
- [ ] Dynamic type supported (don't disable `allowFontScaling`)

## State patterns (must-have)

Every data-driven screen needs these three components with no exceptions:

```tsx
const theme = useTheme()

// EmptyState
<YStack flex={1} items="center" justify="center" p="$6" gap="$3">
  <Image source={emptyIllustration} contentFit="contain" />
  <H4>No recipes yet</H4>
  <Paragraph text="center" color="$color10">
    Add your first recipe to get started.
  </Paragraph>
  <Button bg="$blue10" onPress={onAdd}>
    <Button.Text color="$color1">Add a recipe</Button.Text>
  </Button>
</YStack>

// LoadingState - use skeletons, not spinners
<YStack gap="$3" p="$4">
  {Array.from({ length: 6 }).map((_, i) => (
    <XStack key={i} height={60} bg="$color4" rounded="$3" />
  ))}
</YStack>

// ErrorState
<YStack flex={1} items="center" justify="center" p="$6" gap="$3">
  <Ionicons name="alert-circle" size={48} color={theme.red10.val} />
  <H4>Something went wrong</H4>
  <Paragraph text="center" color="$color10">{error.message}</Paragraph>
  <Button onPress={onRetry}>Try again</Button>
</YStack>
```

## Data fetching pairing

- TanStack Query (`useQuery`) for server state; use `isLoading`, `isError`, `data`
- Map to the three states above

```tsx
const { data, isLoading, isError, error, refetch } = useQuery(...)

if (isLoading) return <LoadingState />
if (isError) return <ErrorState error={error} onRetry={refetch} />
if (!data?.length) return <EmptyState onAdd={handleAdd} />
return <RecipeList recipes={data} />
```

## Navigation patterns (Expo Router)

```text
app/
  (tabs)/                  # tab group (no URL segment)
    _layout.tsx            # Tab bar config
    index.tsx              # first tab
    profile.tsx
  (auth)/                  # auth group, shown when unauthenticated
    _layout.tsx
    login.tsx
    signup.tsx
  recipe/
    [id].tsx               # dynamic detail
    new.tsx                # create form
    [id]/edit.tsx          # edit form
  _layout.tsx              # root layout with providers
  +not-found.tsx
```

Rules:
- Back button only hidden with good reason
- Never nest tabs within tabs
- Modals via `presentation: 'modal'` in `Stack.Screen` options
- Sheets for anything ephemeral (filter, quick-add), not route-based modals

### Navigation and submit idempotency guardrails

- Route intent matrix:
  - Singleton destinations (`/(app)/workout/form`, `/(app)/recovery/form`, `/login`, and planner-marked singleton routes) use `router.navigate(...)`
  - Detail drill-down routes use `router.push(...)`
  - Auth/guard redirects use `router.replace(...)`
- Primary navigation uses a synchronous ref lock; state alone does not guard taps before re-render. [Router methods return `void`](https://docs.expo.dev/versions/v57.0.0/sdk/router/#imperativerouter), so do not clear the lock in `finally`. Reset on returning focus or a synchronous failure; handle cancelled/no-op navigation so the lock cannot stick.

```tsx
const navigatingRef = React.useRef(false);
useFocusEffect(React.useCallback(() => {
  navigatingRef.current = false;
}, []));

function openRecord(id: string) {
  if (navigatingRef.current) return;
  navigatingRef.current = true;
  try {
    router.push({ pathname: '/(app)/inspections/[id]', params: { id } });
  } catch (error) {
    navigatingRef.current = false;
    throw error;
  }
}
```

- Every async submit/save action is idempotent with `isSubmitting` or React Query `isPending` lock.
- Busy submit CTA behavior is mandatory: disabled while pending + label swap (`Save` -> `Saving...`).
- Error path is mandatory: failed submits stay on-screen with user input preserved; never auto-pop/replace on error.
- Success exit rule: normal edit/create uses `router.back()`; only explicit redirect flows in the screen spec may use `replace`.

## Lists: critical rules

1. Never `.map()` a dynamic array inside `ScrollView`. Use `FlatList`.
2. Always set `keyExtractor`.
3. Memoize list items if they have any non-trivial render.
4. Use `getItemLayout` when row height is fixed.
5. Pull-to-refresh via `refreshing` + `onRefresh` props on FlatList.
6. Pagination rule: if the list queries a Dataverse table with no natural record ceiling, always paginate with a cursor/next-page path. In the Power Apps data SDK this is `maxPageSize` + returned `skipToken`; `top: 50` by itself is only a capped first page. Use deterministic `orderBy` with a unique key, include `select`, and push search into the service `filter`.
7. Search rule: never filter a large list client-side. Push `$filter` to Dataverse.

## References

- `shared/references/screen-templates.md`
- `shared/references/accessibility-checklist.md`
- `shared/references/data-performance.md`
- `shared/samples/screen-list.tsx`
- `shared/samples/screen-detail.tsx`
- `shared/samples/screen-form.tsx`
