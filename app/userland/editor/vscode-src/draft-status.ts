// What the VS Code editor's Draft Mode status bar item and its questions say (ADR-0012).
// Tests: tests/unit/editor-vscode.test.js.

export type DraftState = { mode: boolean; count: number; conflicts: number; approval: boolean };

const changes = (n: number) => `${n} change${n === 1 ? '' : 's'}`;

/** The status bar item: `$(edit) Draft · 3 changes`, or `$(circle-slash) Draft off`. */
export function draftLabel(s: DraftState): string {
  if (!s.mode) return s.count ? `$(circle-slash) Draft off · ${changes(s.count)} staged` : '$(circle-slash) Draft off';
  const warn = s.conflicts ? ` $(warning) ${s.conflicts}` : '';
  return s.count ? `$(edit) Draft · ${changes(s.count)}${warn}` : '$(edit) Draft';
}

export function draftTooltip(s: DraftState): string {
  if (s.approval) return 'Your saves stay in a Draft until you send them for approval';
  if (!s.mode) return 'Draft Mode is off: saves go straight to the drive';
  const conflicts = s.conflicts ? ` ${s.conflicts} changed on the drive since you staged them.` : '';
  return `Draft Mode is on: saves stay on your devices until you publish.${conflicts}`;
}

export function publishQuestion(s: DraftState): string {
  return s.approval
    ? `Send ${changes(s.count)} for approval? Someone who can edit this drive publishes them.`
    : `Publish ${changes(s.count)} to the drive? Everyone who has it gets them.`;
}
