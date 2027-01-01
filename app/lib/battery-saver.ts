// Whether the computer is in its battery saver mode (macOS Low Power Mode, Windows Energy Saver or
// Battery saver, Linux's power-saver profile), read from what each system prints. Electron has no
// API for it: powerMonitor knows only battery vs AC. The reading is app/bg/lib/battery-saver.ts;
// what pauses while it's on is app/bg/hyper/hosting-pause.ts.
// Tests: tests/unit/battery-saver.test.js.

import { EventEmitter } from 'events';

export type SaverPlatform = 'darwin' | 'win32' | 'linux';

// How often to look again, in ms. A power source change and waking from sleep look at once too.
export const CHECK_EVERY = 60_000;

/**
 * `pmset -g` on a Mac lists the settings in force now, with `lowpowermode 1` while Low Power Mode
 * is on (set to Always, or Only on battery and on battery now). Some Macs print `powermode 1`
 * instead (1 is low power; 2 is High Power). null: the line isn't there (a Mac too old for it).
 */
export function parsePmset(out: string): boolean | null {
  const low = /^\s*lowpowermode\s+(\d+)\s*$/m.exec(out);
  if (low) return low[1] === '1';
  const mode = /^\s*powermode\s+(\d+)\s*$/m.exec(out);
  if (mode) return mode[1] === '1';
  return null;
}

/**
 * Windows' PowerManager.EnergySaverStatus, as PowerShell prints it: On, Off or Disabled (no
 * battery, or the setting is off). null for anything else (PowerShell failed).
 */
export function parseEnergySaver(out: string): boolean | null {
  const word = out.trim().toLowerCase();
  if (word === 'on') return true;
  if (word === 'off' || word === 'disabled') return false;
  return null;
}

/**
 * Linux: /sys/firmware/acpi/platform_profile says `low-power` under the power-saver profile on
 * laptops whose firmware has profiles; `powerprofilesctl get` says `power-saver` wherever
 * power-profiles-daemon (or tuned-ppd) runs. null: neither said anything we know.
 */
export function parseLinuxProfile(out: string): boolean | null {
  const word = out.trim().toLowerCase();
  if (word === 'low-power' || word === 'power-saver') return true;
  // The firmware's other profiles, and power-profiles-daemon's.
  if (/^(balanced(-performance)?|performance|quiet|cool|custom)$/.test(word))
    return false;
  return null;
}

/**
 * Whether it's worth asking the system at all. Windows turns Energy Saver on by itself only on
 * battery, and asking costs a PowerShell start, so a Windows computer on AC power is taken as off.
 * A Mac (`pmset`) and Linux (a file) cost next to nothing to ask, and both can be in their saver
 * mode on AC power.
 */
export function worthAsking(platform: string, onBattery: boolean): boolean {
  if (platform === 'win32') return onBattery;
  return platform === 'darwin' || platform === 'linux';
}

// The watch: looks every CHECK_EVERY, and at once when the power source changes or the computer
// wakes, and emits `change` when the state does. Its dependencies are passed in (app/bg/lib/battery-saver.ts
// gives it Electron's), so the tests run it with fakes.

export interface SaverDeps {
  platform: string;
  /** Runs a program and gives what it printed; rejects when it fails or isn't there. */
  run: (file: string, args: string[]) => Promise<string>;
  /** Reads a file; rejects when it isn't there. */
  read: (file: string) => Promise<string>;
  onBattery: () => boolean;
  /** Registers for the power source changing and the computer waking. */
  onPowerEvent: (fn: () => void) => void;
  setInterval: (fn: () => void, ms: number) => unknown;
  log?: (msg: string, data?: object) => void;
}

const PLATFORM_PROFILE = '/sys/firmware/acpi/platform_profile';
// PowerShell 5, in every Windows 10 and 11, reaches WinRT's PowerManager without compiling anything.
const ENERGY_SAVER_PS =
  '[void][Windows.System.Power.PowerManager,Windows.System.Power,ContentType=WindowsRuntime];' +
  '[Windows.System.Power.PowerManager]::EnergySaverStatus';

export interface SaverWatch {
  events: EventEmitter;
  /** True while battery saver is on, as last seen. */
  isOn: () => boolean;
  /** Look now; resolves once the state is known (and `change` was emitted, if it changed). */
  check: () => Promise<boolean>;
}

export function createWatch(deps: SaverDeps): SaverWatch {
  const events = new EventEmitter();
  let on = false;
  let running: Promise<boolean> | null = null;
  // A reader that isn't on this computer (no powerprofilesctl) isn't tried again.
  let noCtl = false;

  async function ask(): Promise<boolean | null> {
    const { platform } = deps;
    if (!worthAsking(platform, deps.onBattery())) return false;
    if (platform === 'darwin')
      return parsePmset(await deps.run('pmset', ['-g']));
    if (platform === 'win32') {
      return parseEnergySaver(
        await deps.run('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          ENERGY_SAVER_PS,
        ]),
      );
    }
    const fromFile = await deps
      .read(PLATFORM_PROFILE)
      .then(parseLinuxProfile, () => null);
    if (fromFile !== null || noCtl) return fromFile;
    return deps
      .run('powerprofilesctl', ['get'])
      .then(parseLinuxProfile, (e: any) => {
        if (e?.code === 'ENOENT') noCtl = true;
        return null;
      });
  }

  function check(): Promise<boolean> {
    if (running) return running;
    running = ask()
      .catch(() => null)
      .then((next) => {
        // Not knowing is taken as off: hosting goes on as it always has.
        const now = next === true;
        if (now !== on) {
          on = now;
          deps.log?.('battery saver changed', { on });
          events.emit('change', on);
        }
        return on;
      })
      .finally(() => {
        running = null;
      });
    return running;
  }

  deps.onPowerEvent(() => void check());
  deps.setInterval(() => void check(), CHECK_EVERY);
  void check();
  return { events, isOn: () => on, check };
}

/**
 * Whether hosting pauses: battery saver is on and the `hosting_pause_battery_saver` setting isn't
 * off. The setting is stored as 1/0 (or "1"/"0"); anything unset counts as on, its default.
 */
export function pausesHosting(saverOn: boolean, setting: unknown): boolean {
  if (!saverOn) return false;
  return !(setting === 0 || setting === '0' || setting === false);
}
