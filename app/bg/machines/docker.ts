// `docker` in the Linux machine (ADR-0050 amendment 6), on the main process's side: where unoci
// keeps its images, volumes and running projects, what the machine's process needs to run it, and
// stopping the containers it started when the machine is turned off or Nomad quits.
//
// The command itself is docker-command.ts (in the machine's process); the rules are docker-rules.ts.

import { app } from 'electron';
import { promises as fs } from 'fs';
import os from 'os';
import { join } from 'path';
import { diskBytes, machinesDir } from './runtime';
import { cacheDirFor, portList } from './docker-rules';
import { isAlive, readStates } from './docker-command';

// scripts/build.js bundles unoci's CLI here, with its package.json and unoci.wasm beside it.
export const CLI = 'bg/machines/unoci/bin/unoci.build.mjs';

export function cacheDir(): string {
  return cacheDirFor(machinesDir(), os.homedir(), app.getPath('userData'));
}

export function cliPath(): string {
  return join(app.getAppPath(), CLI);
}

async function version(): Promise<string> {
  try {
    const pkg = JSON.parse(await fs.readFile(join(app.getAppPath(), 'bg/machines/unoci/package.json'), 'utf8'));
    return String(pkg.version || '');
  } catch {
    return '';
  }
}

// What the machine's process needs to give the guest `docker`, or null in a build without unoci.
export async function bootOptions(): Promise<{ nodePath: string; cli: string; cacheDir: string; version: string } | null> {
  try {
    await fs.access(cliPath());
  } catch {
    return null;
  }
  const dir = cacheDir();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  return { nodePath: process.execPath, cli: cliPath(), cacheDir: dir, version: await version() };
}

// What its images and volumes take where the machine's own count (runtime.diskBytes) misses them:
// only when they are kept under the home folder (cacheDirFor).
export async function outsideBytes(): Promise<number> {
  const dir = cacheDir();
  if (dir.startsWith(machinesDir() + '/')) return 0;
  return diskBytes(dir);
}

export interface PublishedPort {
  // The Compose service or container, the port the command asked for (host.docker.internal:<asked> in
  // the machine), the free loopback port it listens on, and the port inside the container.
  service: string;
  asked: number;
  port: number;
  container: number;
}

// What unoci runs now: a row for each Compose project and each single container still running,
// with how many containers it has up and the ports they published.
export function running(): { project?: string; name?: string; pid: number; containers: number; ports: PublishedPort[] }[] {
  return readStates(cacheDir())
    .filter((s) => s && isAlive(Number(s.pid)) && s.status !== 'exited')
    .map((s) => {
      const rows = Array.isArray(s.services) ? s.services.filter((r: any) => r && r.status !== 'exited') : [s];
      return {
        project: s.project,
        name: s.name,
        pid: Number(s.pid),
        containers: rows.length,
        ports: rows.flatMap((r: any) =>
          portList(r).map((p) => ({ service: String(r.name || s.name || s.project || ''), ...p })),
        ),
      };
    });
}

// Stops every container unoci started: each project's and container's supervisor takes SIGTERM,
// stops its machines and flushes their volumes.
export function stopAll(): number {
  let n = 0;
  for (const s of running()) {
    try {
      process.kill(s.pid, 'SIGTERM');
      n++;
    } catch {
      /* gone */
    }
  }
  return n;
}

// Stops them and deletes the images and volumes (the machine's "Delete its files").
export async function removeAll(): Promise<void> {
  stopAll();
  await new Promise((r) => setTimeout(r, 500));
  await fs.rm(cacheDir(), { recursive: true, force: true });
}
