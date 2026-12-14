// `unkernel/node` inside the unoci bundle (scripts/build.js aliases it here; ADR-0050 amendment 6).
//
// unoci imports the unkernel SDK by name. Nomad doesn't ship it (its kernel is GPL-2.0): the Linux
// machine downloads one pinned release into <userData>, and docker-command.ts passes that file's
// path when it runs unoci. The containers' network follows the machine's: none while the user's
// `linux_machine_net` setting is off, else public addresses only (rules.ts netVerdict), and the same
// switch decides whether unoci may download images.

import { pathToFileURL } from 'url';
import { netVerdict } from './rules';

const entry = process.env.NOMAD_UNKERNEL_ENTRY;
if (!entry) throw new Error('docker runs only from Nomad’s Linux machine');
const sdk: any = await import(/* @vite-ignore */ pathToFileURL(entry).href);
const netOn = process.env.NOMAD_DOCKER_NET === '1';

export const NET_OFF =
  'The Linux machine’s internet is off, so docker can’t download images or reach the internet. Turn on “Linux machine can reach the internet” in Settings, under Experimental.';

if (!netOn) {
  const blocked = async () => {
    throw new Error(NET_OFF);
  };
  (globalThis as any).fetch = blocked;
}

export const {
  BaseDisk,
  bundledBoot,
  bundledKernelUrl,
  createImageFromKwsparse,
  createKernel,
  loadKernelModule,
  nodeFs,
} = sdk;

function refused(ev: any, message: string) {
  queueMicrotask(() => ev.onClose(Object.assign(new Error(message), { code: 'ECONNREFUSED' })));
  return { write() {}, end() {}, destroy() {}, pause() {}, resume() {}, buffered: 0 };
}

// A container's network: the machine's policy over unkernel's direct one, or nothing at all.
export function directBackend() {
  if (netOn) return sdk.policyBackend(sdk.directBackend(), (info: any) => netVerdict(info));
  return {
    async lookup(name: string) {
      throw Object.assign(new Error(`${name}: the Linux machine’s internet is off`), { code: 'ENOTFOUND' });
    },
    connect(info: any, ev: any) {
      return refused(ev, `${info && info.host}: the Linux machine’s internet is off`);
    },
    close() {},
  };
}
