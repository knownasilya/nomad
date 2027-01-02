import { requireOptionalNativeModule, type NativeModule } from 'expo'

// The phone's motor for the controller on the Remote screen (lib/haptics.ts): a short, crisp click for
// a press, and a shake as strong as a game asks for. React Native's Vibration only turns the motor on
// for some milliseconds, which blurs fast presses. null on iOS and in Expo Go.

export type Feel = 'press' | 'release' | 'edge'

declare class NomadHapticsModule extends NativeModule {
  // Whether this phone has a motor, and whether it can shake softly as well as hard.
  motor (): { has: boolean; strengths: boolean }
  feel (kind: Feel): void
  // `strong` is 0 to 1.
  rumble (ms: number, strong: number): void
  stop (): void
}

export default requireOptionalNativeModule<NomadHapticsModule>('NomadHaptics')
