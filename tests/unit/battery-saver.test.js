// Reading the computer's battery saver mode (app/lib/battery-saver.ts): what each system prints,
// when it's worth asking, and the watch that says when it changes (hosting pauses on it:
// app/bg/hyper/hosting-pause.ts).

import { describe, it, expect } from 'vitest';
import {
  CHECK_EVERY,
  createWatch,
  parseEnergySaver,
  parseLinuxProfile,
  parsePmset,
  pausesHosting,
  worthAsking,
} from '../../app/lib/battery-saver.ts';

// `pmset -g` on a MacBook, trimmed.
const PMSET = (low) => `System-wide power settings:
Currently in use:
 standby              1
 Sleep On Power Button 1
 hibernatefile        /var/vm/sleepimage
 powernap             1
 networkoversleep     0
 disksleep            10
 sleep                1 (sleep prevented by coreaudiod)
 hibernatemode        3
 ttyskeepawake        1
 displaysleep         2
 tcpkeepalive         1
 lowpowermode         ${low}
 womp                 0
`;

describe('parsePmset', () => {
  it('reads Low Power Mode', () => {
    expect(parsePmset(PMSET(1))).toBe(true);
    expect(parsePmset(PMSET(0))).toBe(false);
  });

  it('reads powermode on Macs that print it instead', () => {
    expect(parsePmset(' powermode            1\n')).toBe(true);
    expect(parsePmset(' powermode            0\n')).toBe(false);
    expect(parsePmset(' powermode            2\n')).toBe(false); // High Power
  });

  it("doesn't know when neither line is there", () => {
    expect(parsePmset(PMSET(1).replace(/ lowpowermode.*\n/, ''))).toBe(null);
    expect(parsePmset('')).toBe(null);
  });

  it("doesn't take a setting that only contains the word", () => {
    expect(parsePmset(' notlowpowermode 1\n')).toBe(null);
  });
});

describe('parseEnergySaver', () => {
  it("reads Windows' EnergySaverStatus", () => {
    expect(parseEnergySaver('On\r\n')).toBe(true);
    expect(parseEnergySaver('Off\r\n')).toBe(false);
    expect(parseEnergySaver('Disabled\r\n')).toBe(false);
    expect(parseEnergySaver('')).toBe(null);
    expect(
      parseEnergySaver(
        'Unable to find type [Windows.System.Power.PowerManager].',
      ),
    ).toBe(null);
  });
});

describe('parseLinuxProfile', () => {
  it("reads the firmware's profile and power-profiles-daemon's", () => {
    expect(parseLinuxProfile('low-power\n')).toBe(true);
    expect(parseLinuxProfile('power-saver\n')).toBe(true);
    expect(parseLinuxProfile('balanced\n')).toBe(false);
    expect(parseLinuxProfile('balanced-performance\n')).toBe(false);
    expect(parseLinuxProfile('performance\n')).toBe(false);
    expect(parseLinuxProfile('quiet\n')).toBe(false);
    expect(parseLinuxProfile('')).toBe(null);
    expect(parseLinuxProfile('something-new')).toBe(null);
  });
});

describe('worthAsking', () => {
  it('asks Windows only on battery, a Mac and Linux always', () => {
    expect(worthAsking('win32', false)).toBe(false);
    expect(worthAsking('win32', true)).toBe(true);
    expect(worthAsking('darwin', false)).toBe(true);
    expect(worthAsking('linux', false)).toBe(true);
    expect(worthAsking('freebsd', true)).toBe(false);
  });
});

// A computer to watch: `out` is what the system says now.
function machine(
  platform,
  { out = '', file = null, onBattery = true, ctl = 'balanced' } = {},
) {
  const m = {
    out,
    file,
    onBattery,
    ctl,
    runs: [],
    reads: 0,
    powerEvent: null,
    tick: null,
    changes: [],
  };
  const watch = createWatch({
    platform,
    run: async (file, args) => {
      m.runs.push([file, ...args].join(' '));
      if (file === 'powerprofilesctl') {
        if (m.ctl === null)
          throw Object.assign(new Error('not found'), { code: 'ENOENT' });
        return m.ctl;
      }
      return m.out;
    },
    read: async () => {
      m.reads++;
      if (m.file === null)
        throw Object.assign(new Error('no file'), { code: 'ENOENT' });
      return m.file;
    },
    onBattery: () => m.onBattery,
    onPowerEvent: (fn) => (m.powerEvent = fn),
    setInterval: (fn, ms) => {
      m.every = ms;
      m.tick = fn;
    },
  });
  watch.events.on('change', (on) => m.changes.push(on));
  m.watch = watch;
  return m;
}

describe('the watch', () => {
  it('looks at start, every minute and on a power event, and says when it changes', async () => {
    const m = machine('darwin', { out: PMSET(0) });
    expect(m.every).toBe(CHECK_EVERY);
    expect(await m.watch.check()).toBe(false);
    expect(m.changes).toEqual([]);

    m.out = PMSET(1);
    m.tick();
    await m.watch.check();
    expect(m.watch.isOn()).toBe(true);
    expect(m.changes).toEqual([true]);

    m.out = PMSET(0);
    m.powerEvent();
    await m.watch.check();
    expect(m.changes).toEqual([true, false]);
    expect(m.runs.every((r) => r === 'pmset -g')).toBe(true);
  });

  it('takes a failing or unknown answer as off', async () => {
    const m = machine('darwin', { out: PMSET(1) });
    await m.watch.check();
    expect(m.watch.isOn()).toBe(true);
    m.out = 'garbage';
    await m.watch.check();
    expect(m.watch.isOn()).toBe(false);
  });

  it("doesn't start PowerShell on a Windows computer on AC power", async () => {
    const m = machine('win32', { out: 'On', onBattery: false });
    await m.watch.check();
    expect(m.watch.isOn()).toBe(false);
    expect(m.runs).toEqual([]);
    m.onBattery = true;
    m.powerEvent();
    await m.watch.check();
    expect(m.watch.isOn()).toBe(true);
    expect(m.runs[0]).toMatch(
      /^powershell\.exe -NoProfile -NonInteractive -Command .*EnergySaverStatus$/,
    );
  });

  it("reads Linux's profile file, else powerprofilesctl, and stops asking one that isn't there", async () => {
    const m = machine('linux', { file: 'low-power\n' });
    expect(await m.watch.check()).toBe(true);
    expect(m.runs).toEqual([]);

    m.file = null;
    m.ctl = 'power-saver\n';
    expect(await m.watch.check()).toBe(true);
    expect(m.runs).toEqual(['powerprofilesctl get']);

    m.ctl = null; // not installed
    expect(await m.watch.check()).toBe(false);
    await m.watch.check();
    expect(m.runs).toEqual(['powerprofilesctl get', 'powerprofilesctl get']);
  });

  it('asks once when looks overlap', async () => {
    const m = machine('darwin', { out: PMSET(1) });
    await m.watch.check();
    const before = m.runs.length;
    await Promise.all([m.watch.check(), m.watch.check(), m.watch.check()]);
    expect(m.runs.length).toBe(before + 1);
  });
});

describe('pausesHosting', () => {
  it('pauses only in battery saver mode', () => {
    expect(pausesHosting(false, 1)).toBe(false);
    expect(pausesHosting(true, 1)).toBe(true);
  });

  it('counts an unset setting as on, its default', () => {
    expect(pausesHosting(true, undefined)).toBe(true);
    expect(pausesHosting(true, null)).toBe(true);
    expect(pausesHosting(true, '1')).toBe(true);
  });

  it('keeps hosting when the setting is off, however it is stored', () => {
    expect(pausesHosting(true, 0)).toBe(false);
    expect(pausesHosting(true, '0')).toBe(false);
    expect(pausesHosting(true, false)).toBe(false);
  });
});
