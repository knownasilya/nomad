// The main process's battery saver watch (rules and the watch itself: app/lib/battery-saver.ts),
// over Electron's power monitor. Started from main.js; app/bg/hyper/hosting-pause.ts listens.

import { execFile } from 'child_process';
import fs from 'fs';
import { powerMonitor } from 'electron';
import * as logLib from '../logger';
import { createWatch, type SaverWatch } from '../../lib/battery-saver';

let watch: SaverWatch | null = null;

/** The one watch for the main process, made on first use with Electron's power monitor. */
export function start(): SaverWatch {
  if (watch) return watch;
  const logger = logLib
    .get()
    .child({ category: 'power', subcategory: 'battery-saver' });
  watch = createWatch({
    platform: process.platform,
    run: (file, args) =>
      new Promise((resolve, reject) => {
        execFile(
          file,
          args,
          { timeout: 10_000, windowsHide: true },
          (err, stdout) => (err ? reject(err) : resolve(String(stdout))),
        );
      }),
    read: (file) => fs.promises.readFile(file, 'utf8'),
    onBattery: () => {
      try {
        return !!powerMonitor.isOnBatteryPower();
      } catch {
        return false;
      }
    },
    onPowerEvent: (fn) => {
      for (const ev of [
        'on-battery',
        'on-ac',
        'resume',
        'unlock-screen',
      ] as const) {
        powerMonitor.on(ev as any, fn);
      }
    },
    setInterval: (fn, ms) => setInterval(fn, ms).unref(),
    log: (msg, data) => logger.info(msg, data),
  });
  return watch;
}

/** True while battery saver is on (false before `start`). */
export function isOn(): boolean {
  return !!watch?.isOn();
}
