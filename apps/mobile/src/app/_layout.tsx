import { useEffect, useRef, useState } from 'react';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { AppState, Platform, StyleSheet, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { unlock } from '../lib/device';
import { SessionProvider, useSession } from '../lib/session';
import { Icon } from '../ui/icon';
import { Button, FONT, T } from '../ui/kit';
import { ThemeProvider, useTheme } from '../ui/theme';

const LOCK_AFTER = 15 * 60_000;
void SplashScreen.preventAutoHideAsync();

/** Covers the app until the phone's owner has shown who they are: at start, and after 15 minutes in the background. */
function Lock() {
  const theme = useTheme();
  const [locked, setLocked] = useState(Platform.OS !== 'web');
  const left = useRef(0);
  const open = () => unlock().then((ok) => ok && setLocked(false));
  useEffect(() => {
    if (Platform.OS === 'web') return;
    void open();
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'background') left.current = Date.now();
      else if (state === 'active' && left.current && Date.now() - left.current > LOCK_AFTER) {
        left.current = 0;
        setLocked(true);
        void open();
      }
    });
    return () => listener.remove();
  }, []);
  if (!locked) return null;
  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        { backgroundColor: theme.ground, justifyContent: 'center', padding: 32, gap: 20 },
      ]}
    >
      <View style={{ alignItems: 'center', gap: 12 }}>
        <Icon name="lock" size={48} color={theme.ink} />
        <T as="title">Locked</T>
      </View>
      <Button kind="primary" onPress={open}>
        Unlock
      </Button>
    </View>
  );
}

function Screens() {
  const { loading, work } = useSession();
  const theme = useTheme();
  useEffect(() => {
    if (!loading) void SplashScreen.hideAsync();
  }, [loading]);
  if (loading) return null;
  return (
    <>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.ground } }}>
        <Stack.Protected guard={work !== null}>
          <Stack.Screen name="index" />
        </Stack.Protected>
        <Stack.Protected guard={work === null}>
          <Stack.Screen name="sign-in" />
        </Stack.Protected>
        <Stack.Protected guard={work !== null}>
          <Stack.Screen name="visit/[id]" />
          <Stack.Screen name="visit/sign" />
          <Stack.Screen name="unit/[id]" />
          <Stack.Screen name="unit/form" />
          <Stack.Screen name="unit/tag" />
          <Stack.Screen name="inspect" />
          <Stack.Screen name="deficiency/new" />
          <Stack.Screen name="deficiency/fix" />
          <Stack.Screen name="scan" />
          <Stack.Screen name="sync" />
          <Stack.Screen name="settings" />
          <Stack.Screen name="sign-in-again" />
        </Stack.Protected>
      </Stack>
      {work && <Lock />}
    </>
  );
}

export default function Layout() {
  const [ready, failed] = useFonts({
    [FONT.regular]: require('@expo-google-fonts/archivo/400Regular/Archivo_400Regular.ttf'),
    [FONT.semibold]: require('@expo-google-fonts/archivo/600SemiBold/Archivo_600SemiBold.ttf'),
    [FONT.bold]: require('@expo-google-fonts/archivo/700Bold/Archivo_700Bold.ttf'),
    [FONT.code]: require('@expo-google-fonts/archivo-narrow/700Bold/ArchivoNarrow_700Bold.ttf'),
  });
  if (!ready && !failed) return null;
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <StatusBar style="dark" />
        <SessionProvider>
          <Screens />
        </SessionProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
