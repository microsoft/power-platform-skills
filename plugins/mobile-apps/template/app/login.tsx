import {
  Button,
  Spinner,
  Text,
  XStack,
  YStack,
  useTheme,
} from 'tamagui';
import { Ionicons } from '@expo/vector-icons';
import { Redirect } from 'expo-router';
import { Linking } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@microsoft/power-apps-native-host';
// @ts-ignore - power.config.json is auto-generated at build time
import powerConfig from '../power.config.json';

export default function LoginScreen() {
  const { isLoading, isAuthReady, isSignedIn, signIn, error } = useAuth();
  const theme = useTheme();
  const busy = isLoading || !isAuthReady;
  const appName = powerConfig.appDisplayName || 'Power Apps Standalone';

  if (isSignedIn) {
    return <Redirect href="/(app)/home" />;
  }

  return (
    <SafeAreaView
      edges={['top', 'bottom']}
      style={{ flex: 1, backgroundColor: theme.surface0.val }}
    >
      <YStack
        flex={1}
        justify="space-between"
        px="$5"
        py="$6"
        bg="$surface0"
      >
        <YStack flex={1} items="center" justify="center" gap="$5">
          <YStack items="center" gap="$3" maxW={360} width="100%">
            <YStack
              width={80}
              height={80}
              rounded="$6"
              bg="$accentSoft"
              borderWidth={1}
              borderColor="$surface3"
              items="center"
              justify="center"
              aria-label="Power Apps sign in"
            >
              <YStack
                width={56}
                height={56}
                rounded="$5"
                bg="$accentBase"
                items="center"
                justify="center"
              >
                <Ionicons name="shield-checkmark" size={28} color={theme.accentOnAccent.val} />
              </YStack>
            </YStack>

            <YStack items="center" gap="$2">
              <Text
                fontSize="$8"
                fontWeight="700"
                letterSpacing={-0.6}
                color="$text0"
                text="center"
              >
                {appName}
              </Text>
              <Text fontSize="$4" color="$text2" text="center" lineHeight={22}>
                Sign in with your work or school Microsoft account to continue
              </Text>
            </YStack>
          </YStack>

          <YStack
            width="100%"
            maxW={360}
            bg="$surface1"
            borderWidth={1}
            borderColor="$surface3"
            rounded="$6"
            p="$5"
            gap="$4"
          >
            {error ? (
              <XStack
                bg="$surface0"
                borderWidth={1}
                borderColor="$statusOverdue"
                rounded="$4"
                px="$3.5"
                py="$3"
                gap="$2.5"
                items="center"
                role="alert"
              >
                <Ionicons name="alert-circle" size={18} color={theme.statusOverdue.val} />
                <Text color="$statusOverdue" fontSize="$3" flex={1} lineHeight={18}>
                  {error.message}
                </Text>
              </XStack>
            ) : null}

            <Button
              size="$5"
              minH={52}
              width="100%"
              rounded="$4"
              bg="$accentBase"
              color="$accentOnAccent"
              fontWeight="600"
              onPress={signIn}
              disabled={busy}
              icon={busy ? <Spinner size="small" color={theme.accentOnAccent.val} /> : <Ionicons name="log-in-outline" size={20} color={theme.accentOnAccent.val} />}
              pressStyle={{ opacity: 0.88, scale: 0.99 }}
            >
              {isLoading ? 'Signing in...' : !isAuthReady ? 'Preparing sign-in...' : 'Sign in with Microsoft'}
            </Button>

            <XStack items="center" justify="center" gap="$1.5">
              <Ionicons name="lock-closed-outline" size={14} color={theme.text2.val} />
              <Text fontSize="$2" color="$text2">
                Secured with Microsoft Entra ID
              </Text>
            </XStack>
          </YStack>
        </YStack>

        <YStack items="center" pt="$3">
          <Button
            chromeless
            minH={44}
            color="$accentDeep"
            iconAfter={<Ionicons name="open-outline" size={15} color={theme.accentDeep.val} />}
            accessibilityRole="link"
            accessibilityLabel="Open Microsoft Privacy Statement"
            onPress={() => void Linking.openURL('https://go.microsoft.com/fwlink/?LinkId=521839')}
          >
            Microsoft Privacy Statement
          </Button>
        </YStack>
      </YStack>
    </SafeAreaView>
  );
}
