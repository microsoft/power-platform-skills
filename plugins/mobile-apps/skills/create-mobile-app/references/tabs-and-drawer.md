# Tabs and drawer

The step that turns the app's inner layout into tabs or a drawer, the same in both build orders. Each flow computes the **Outer entries** just before it: one per top-level file or folder under `app/(app)/`.

<!-- The step starts here; everything above is about the file. -->

Rewrite only the `return` statement in `app/(app)/_layout.tsx`. Keep every line above it untouched: the auth guard, the imports, and any notification hook call such as `usePushNotifications` or `useScheduledNotificationSession`.
A `Stack` app keeps the template's return.

Give each entry a title people recognise and the `Ionicons` name that shows what it holds in this app: `medkit-outline` for medication, `school-outline` for courses, `receipt-outline` for expense claims.
Use the `-outline` set and a different icon for every destination, never `apps-outline` as a stand-in. `tsc` rejects a name that does not exist.

Add the imports that are missing: `Ionicons` from `@expo/vector-icons`, `useThemeTokens` from `@microsoft/power-apps-native-host`, and, for tabs, `Platform, Text` from `react-native` plus `useSegments` from `expo-router`. After the auth state is read, add `const theme = useThemeTokens();` (and for tabs, `const segments = useSegments() as readonly string[];` plus `const hideTabBar = segments.length > 2 && segments[2] !== 'index';` so pushed detail/form routes hide the tab bar and never stack a sticky footer above it).
Every colour below comes from the theme, because React Navigation's own defaults stay white in dark mode.

**Tabs** (`import { Tabs, useSegments } from 'expo-router'`):

```tsx
return (
  <Tabs
    screenOptions={{
      headerShown: false,
      popToTopOnBlur: true,
      tabBarActiveTintColor: theme.accentDeep,
      tabBarInactiveTintColor: theme.text1,
      // A browser has no bottom inset, and react-native-web clips the label to a 10px line.
      // Hide the tab bar on pushed child routes so sticky detail actions sit directly above
      // the home indicator instead of stacking over the bottom tabs.
      tabBarStyle: {
        backgroundColor: theme.surface1,
        borderTopColor: theme.surface3,
        ...(Platform.OS === 'web' ? { height: 56 } : null),
        display: hideTabBar ? 'none' : 'flex',
      },
      tabBarLabelStyle: {
        fontSize: 11,
        fontWeight: '600',
        ...(Platform.OS === 'web' ? { lineHeight: 13 } : null),
      },
      // Cap bottom tab label growth at 1.35x (Apple HIG / Material 3 chrome cap) so AX5
      // keeps navigation chrome usable while screen body, lists, and forms scale uncapped.
      tabBarLabel: ({ color, children }) => (
        <Text
          maxFontSizeMultiplier={1.35}
          numberOfLines={1}
          style={{ color, fontSize: 11, fontWeight: '600', ...(Platform.OS === 'web' ? { lineHeight: 13 } : null) }}
        >
          {children}
        </Text>
      ),
      sceneStyle: { backgroundColor: theme.surface0 },
    }}
  >
    <Tabs.Screen
      name="<file or folder name, without .tsx>"
      options={{
        title: '<Screen Title>',
        tabBarIcon: ({ color, focused }) => (
          <Ionicons name={focused ? '<icon-filled>' : '<icon>-outline'} size={22} color={color} />
        ),
      }}
    />
    {/* one Tabs.Screen per outer entry */}
  </Tabs>
);
```

**Drawer** (`import { Drawer } from 'expo-router/drawer'`, not from `expo-router`):

```tsx
return (
  <Drawer
    screenOptions={{
      // The header holds the only button that opens the drawer.
      headerShown: true,
      headerStyle: { backgroundColor: theme.surface1 },
      headerTintColor: theme.text0,
      drawerType: 'front',
      drawerActiveTintColor: theme.accentDeep,
      drawerActiveBackgroundColor: theme.accentSoft,
      drawerInactiveTintColor: theme.text1,
      drawerItemStyle: { borderRadius: 10 },
      drawerStyle: { width: 280, backgroundColor: theme.surface1 },
      sceneStyle: { backgroundColor: theme.surface0 },
    }}
  >
    <Drawer.Screen
      name="<file or folder name, without .tsx>"
      options={{
        title: '<Screen Title>',
        drawerIcon: ({ color, focused }) => (
          <Ionicons name={focused ? '<icon-filled>' : '<icon>-outline'} size={22} color={color} />
        ),
      }}
    />
    {/* one Drawer.Screen per outer entry */}
  </Drawer>
);
```

Detail, modal, and nested routes live in their folder's own stack, so they are never tabs or drawer items.

Then run `npx --no-install tsc --noEmit`, and check that every `name` is exactly a file or folder under `app/(app)/`.
