import '../lib/log' // installs the [nomad] console prefix — keep first so all later logs are tagged
import { Stack } from 'expo-router'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { useTheme } from '../lib/theme'
import ToastHost from '../components/ToastHost'

export default function RootLayout () {
  const t = useTheme()
  return (
    <SafeAreaProvider>
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: t.bg }
        }}
      >
        <Stack.Screen name='index' />
        {/* The tab grid fades in over the browser, like Chrome's switcher, rather than sliding.
            It is a transparent modal so the browser screen stays attached under it: a plain push
            detaches the screen below (react-native-screens), and every WebView in it attached again
            on the way back painted its white background for a frame before its page, a flash on
            every switch from the grid that showed in dark mode (#314). The grid paints its own
            background (contentStyle). */}
        <Stack.Screen name='tabs' options={{ animation: 'fade', presentation: 'transparentModal' }} />
      </Stack>
      {/* Toasts (lib/toast.ts): every Modal has its own host too. */}
      <ToastHost />
    </SafeAreaProvider>
  )
}
