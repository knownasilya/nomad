// The sandbox a Nomad object's code runs in: shared/objects-sandbox.mjs, with desktop's QuickJS
// (the release-sync build, loaded from its .wasm file). The phone runs the same file with the same
// build inlined (mobile/backend/lib/objects.mjs).

import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import releaseSync from '@jitl/quickjs-wasmfile-release-sync';
import { sandboxFactory } from '../../../shared/objects-sandbox.mjs';

export { STEPS, CALL_MS, LOAD_MS, MEMORY_BYTES, STACK_BYTES } from '../../../shared/objects-sandbox.mjs';

export interface Sandbox {
  initial(): string;
  actions(): string[];
  apply(stateJson: string, msg: any, ctx: any): { state?: string; alarms?: any[]; error?: string };
  view(stateJson: string, ctx: any): string;
  dispose(): void;
}

let modulePromise: Promise<any> | null = null;
function quickjs() {
  if (!modulePromise) modulePromise = newQuickJSWASMModuleFromVariant((releaseSync as any).default || releaseSync);
  return modulePromise;
}

export const createSandbox: (source: string, filename?: string) => Promise<Sandbox> = sandboxFactory(quickjs);
