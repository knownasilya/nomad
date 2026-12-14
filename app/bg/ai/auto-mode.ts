// Auto mode for the user's own assistant (ADR-0055): the AI Sidebar and the phone's AI panel can
// let the assistant work without asking for what stays on the user's Devices, and ask only before
// something could carry the user's data off them. And every prompt the assistant raises says, in
// the model's own few words, what it is doing (`doing`). The rules, with no I/O; ai.ts runChat
// wraps the turn's permission function with them. Tests: tests/unit/auto-mode.test.js.

/** The stages that may turn auto mode on: the user's own assistant, where the user is watching. */
const AUTO_STAGES = new Set(['sidebar', 'phone']);

/** Whether a turn runs in auto mode: the caller asked for it, on a stage that may. */
export function autoModeFor(opts: { auto?: unknown; stage?: unknown } | null | undefined): boolean {
  return opts?.auto === true && AUTO_STAGES.has(String(opts?.stage || ''));
}

/**
 * The permissions auto mode answers yes to without asking: what the assistant does with the user's
 * own things on their own Devices (their Notes, Reader, calendar, contacts, Assets, home page,
 * memories and drives, and the page in their tab). Every other permission still asks, so one added
 * later asks until it is put here on purpose. Asked in auto mode, among others:
 * - aiSendData: a request that could carry the private data this chat read to a site (ADR-0037).
 * - aiSecretUse: a request that sends one of the user's secrets to a site (ADR-0033).
 * - aiPageAction, aiPagePlan: a click on a page that buys, sends, posts or deletes (ADR-0028).
 * - aiLinuxRun while the Linux machine reaches the internet (below).
 * - jobsWrite, jobWrites: a Job runs later with nobody watching, and can reach the sites its prompt
 *   names after it reads private data (ADR-0030): a yes outlives the chat.
 * - modsWrite: a Mod's script runs on every page of its site, and can send what is there anywhere.
 * - assetsDelete: removing files from the user's Assets, which nothing can undo.
 */
const AUTO_ALLOWS = new Set([
  'notesRead',
  'notesWrite',
  'readerRead',
  'readerWrite',
  'calendarRead',
  'contactsRead',
  'assetsRead',
  'assetsWrite',
  // Renaming, moving and tagging a file, or changing its content, like writing a Note. Removing one
  // (assetsDelete) still asks.
  'assetsEdit',
  'dashboardRead',
  'dashboardWrite',
  'modsRead',
  'jobsRead',
  'memoryWrite',
  'aiCreateDrive',
  'modifyDrive',
  // Clicking, typing and scrolling on the page in the tab. Only for this chat: auto mode keeps no
  // 30-day grant (bg/ui/page-control.js). Clicks that buy, send, post or delete still ask.
  'aiPageControl',
  'aiLinuxGrow',
]);

/** The answer auto mode gives: a yes that no caller keeps past the turn. */
export const AUTO_YES = 'auto';

/** A permission token's id: `modifyDrive:<key>` is modifyDrive. */
function permId(permission: string): string {
  return String(permission).split(':')[0];
}

/**
 * Whether auto mode answers this ask by itself. A Linux command runs without asking only while the
 * machine has no internet: a command could send anything on its disk or in a mounted drive.
 */
export function autoAllows(permission: string, opts?: Record<string, any> | null): boolean {
  const id = permId(permission);
  if (id === 'aiLinuxRun') return opts?.net === false;
  return AUTO_ALLOWS.has(id);
}

type Permit = ((permission: string, sender: any, opts?: any) => any) & { allow?: (permission: string) => void };

/**
 * The turn's permission function in auto mode: a yes (AUTO_YES) to what auto mode allows, unless the
 * user said no to it for good on this site (`denied`, desktop's site settings); the rest goes to
 * `permit`, which asks.
 */
export function autoPermit(
  permit: Permit,
  { denied = null }: { denied?: ((permission: string, sender: any) => Promise<boolean> | boolean) | null } = {}
): Permit {
  return async (permission, sender, opts) => {
    if (!autoAllows(permission, opts)) return permit(permission, sender, opts);
    if (denied && (await Promise.resolve(denied(permission, sender)).catch(() => false))) return false;
    return AUTO_YES;
  };
}

// The model's `doing` for an execute call, made safe to show (tool-summary.mjs doingOf).
export { doingOf as cleanDoing, DOING_MAX } from './tool-summary.mjs';

/** What the assistant is doing now, for its prompts: the execute call that runs (ai.ts). */
export interface Activity {
  doing: string;
}

/**
 * `permit` with what the assistant is doing (`activity.doing`) added to every prompt's options, as
 * `doing`, unless the asker set its own. Keeps `allow` (askOncePerTurn's) if `permit` has one.
 */
export function withDoing(permit: Permit, activity: Activity): Permit {
  const wrapped: Permit = (permission, sender, opts) => {
    const doing = activity.doing;
    if (!doing || (opts && typeof opts.doing === 'string')) return permit(permission, sender, opts);
    return permit(permission, sender, { ...(opts || {}), doing });
  };
  if (typeof permit.allow === 'function') wrapped.allow = permit.allow;
  return wrapped;
}

/** Runs `fn` while `activity` says `doing`, then puts back what it said before. */
export async function whileDoing<T>(activity: Activity | null | undefined, doing: string, fn: () => Promise<T>): Promise<T> {
  if (!activity || !doing) return fn();
  const before = activity.doing;
  activity.doing = doing;
  try {
    return await fn();
  } finally {
    activity.doing = before;
  }
}
