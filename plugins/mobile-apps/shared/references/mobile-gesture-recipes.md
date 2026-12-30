# Mobile gestures

The one guide to which gestures a screen has, for every app and both build orders.
A gesture is a shortcut. Everything it does is also a visible control, because nobody can see a gesture and some people cannot make it.

## Which gestures to plan

| Gesture | Plan it when | Build it with | The visible way |
|---|---|---|---|
| Pull down | Every list of saved records | `RefreshControl` wired to the list hook's `refreshing` and `onRefresh` | `Try again` in the error state |
| Swipe a row left | People act on rows without opening them: approve, complete, archive, delete. One to three actions | `SwipeableRow` from `@/components`. A swipe reveals the actions and a tap runs one | The same actions as buttons on the screen the row opens |
| Swipe sideways | A row of counts, chips, or cards | `ScrollRow`, with `itemWidth` for cards so each swipe stops on a whole card. Part of the next card shows that there is more | A `See all` link when the row is a sample of a list |
| Long-press a row | People act on several rows at once | [Long-press](#long-press) | A `Select` button in the header |
| Drag a sheet down | Short choices, filters, or a quick add in a sheet | `BottomSheet` / `SelectSheet` from `@/components` (uses `react-native-reanimated` + `Gesture.Pan()` on native with a clean web fallback); legacy v2 apps use Tamagui `Sheet` with `Sheet.Handle` and `dismissOnSnapToBottom` | A close button |
| Swipe from the left edge | Every pushed screen; the native stack provides it | Nothing. Turn it off only while unsaved work would be lost, with `gestureEnabled: false` | A back button |
| Scroll a form | Every form | `keyboardDismissMode="on-drag"` and `keyboardShouldPersistTaps="handled"` on the scroll view | The keyboard's own Done key |
| Tap the current tab again | Every list or long screen that is a tab | `useScrollToTop(ref)` from `expo-router`, with the list's ref | The status bar on iPhone |
| Pinch a photo | People need to read detail in it: a receipt, a fault, a plan | [Zoom](#zoom) | An `Open photo` button |

Haptics confirm something that is already visible, such as a scan that matched or a task completed.
Plan them as the `haptics` capability when a moment like that is the point of the app, and never on every tap.

Dragging rows into a new order needs a package the app does not ship. Offer `Move up` and `Move down` instead.

## Rules

- A swipe or a long-press never saves, sends, or deletes by itself. It reveals the choice, and a tap makes it. Deleting still asks first, or can be undone.
- One gesture per direction. A row that swipes left does not also sit inside a row that scrolls sideways.
- Rows are at least 56pt tall where they swipe, and every revealed action is at least 44pt wide.
- When reduced motion is on (`useReducedMotion()` from `react-native-reanimated`), disable translation/scale/shimmer loops and settle state immediately. A cancelled animation must not run its action: check its completion `finished` flag.
- `PowerAppsProvider` already supplies `GestureHandlerRootView`. Do not add another in `app/_layout.tsx` or regular screens (only an independent React Native `<Modal>` window needs an inner `GestureHandlerRootView` on native, which `BottomSheet` already encapsulates).
- **Two-layer motion architecture (v3):** Use Tamagui's Host-wired `transition="quicker"` for simple pressables (`scale="press:0.97"` — CSS on web, native spring on iOS/Android), and `react-native-reanimated` UI-thread worklets (`useSharedValue`, `useAnimatedStyle`, `withSpring`/`withTiming`/`withRepeat`, `cancelAnimation`) for gestures, bottom sheets, sliding segment indicators, progress gauges, and shimmers — guarding pan gestures with `Platform.OS !== 'web'` and never adding `react-native-reanimated/plugin` manually to `babel.config.js` (Host's `createPowerAppsBabelConfig` already includes it).

## Long-press

```tsx
import { Pressable } from 'react-native';

<Pressable
  onPress={() => (selecting ? toggle(item.id) : open(item.id))}
  onLongPress={() => startSelecting(item.id)}
  delayLongPress={400}
  accessibilityRole="button"
  accessibilityState={{ selected: selectedIds.has(item.id) }}
>
  {/* the row */}
</Pressable>
```

Starting a selection changes the screen at once: the row shows a check, and a bar with the count, the bulk action, and `Cancel` replaces the header.
Never put a primary action such as Save or Continue behind a long-press.

## Zoom

```tsx
import { ScrollView } from 'react-native';

<ScrollView maximumZoomScale={4} minimumZoomScale={1} contentContainerStyle={{ flex: 1 }}>
  <Image source={{ uri: photoUri }} style={{ flex: 1 }} resizeMode="contain" />
</ScrollView>
```

This pinches on iPhone only, because Android's scroll view does not zoom. Show the photo full screen at its full width on both, so nothing depends on zooming.

## Swiping a row in a Tamagui v2 app

`SwipeableRow` comes with v3 apps. In a v2 app, build the same behaviour:

```tsx
import { Pressable } from 'react-native';
import { Swipeable } from 'react-native-gesture-handler';
import { Text, YStack } from 'tamagui';

<Swipeable
  rightThreshold={40}
  overshootRight={false}
  renderRightActions={() => (
    <Pressable onPress={() => confirmDelete(item)} accessibilityRole="button" accessibilityLabel={`Delete ${item.title}`}>
      <YStack bg="$red3" width={88} flex={1} items="center" justify="center">
        <Text color="$red11" fontWeight="600">Delete</Text>
      </YStack>
    </Pressable>
  )}
>
  {/* the row */}
</Swipeable>
```
