/**
 * Drawer layout sample for Expo Router.
 * Use when: 5+ destinations, admin-style apps, or deep navigation.
 *
 * Requires: expo-router (Drawer is re-exported from @react-navigation/drawer).
 * The upstream template already ships @react-navigation/drawer — do NOT add it manually.
 *
 * File placement: app/(app)/_layout.tsx (replaces the default Stack layout).
 */
import { Drawer } from 'expo-router/drawer';
import { Ionicons } from '@expo/vector-icons';
import { useThemeTokens } from '@microsoft/power-apps-native-host';

export default function DrawerLayout() {
  const theme = useThemeTokens();
  return (
    <Drawer
      screenOptions={{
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
        name="home"
        options={{
          title: 'Home',
          drawerIcon: ({ color, focused }) => (
            <Ionicons name={focused ? 'home' : 'home-outline'} size={22} color={color} />
          ),
        }}
      />
      <Drawer.Screen
        name="inspections"
        options={{
          title: 'Inspections',
          drawerIcon: ({ color, focused }) => (
            <Ionicons name={focused ? 'clipboard' : 'clipboard-outline'} size={22} color={color} />
          ),
        }}
      />
      {/* Detail/form screens pushed onto the stack are NOT registered as drawer items.
          They navigate via router.push() from list screens. */}
    </Drawer>
  );
}
