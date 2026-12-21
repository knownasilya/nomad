// suggestJob and suggestSecret (search-execute.mjs CAPABILITIES; rules app/lib/ai-suggestions.ts):
// the AI Sidebar's assistant suggests a Job or a secret, and the sidebar draws it as a card under
// the answer (a `suggest` tool event). Nothing is saved here and nothing asks: the user's click on
// the card does the rest (ai-shell.ts acceptSuggestion, or My Library → Secrets).
//
// What this reads to check a suggestion: the drives its `writes` name (names resolved, titles for
// the card) and, for a channel, the user's Space by name and the channel by name in its chat. A
// channel the user can't post in is refused here, so the card never offers it.

import { describeWrites } from '../../../shared/jobs.mjs';
import { jobSuggestion, secretSuggestion, suggestionResult, type Suggestion } from '../../lib/ai-suggestions';
import { resolveJobWrites, driveTitle } from '../web-apis/bg/job-source';
import * as vaultApps from '../web-apis/bg/vault-apps';
import * as spaceChat from '../hyper/space-chat';

export const SUGGEST_TOOLS = new Set(['suggestJob', 'suggestSecret']);

async function channelFor(input: any) {
  if (!input) return null;
  const spaceName = String(input.space || '').trim();
  const channelName = String(input.channel || '').trim().replace(/^#/, '');
  if (!spaceName || !channelName) throw new Error('`channel` is { space: "<Space name>", channel: "<channel name>" }');
  const space = await vaultApps.spaceNamed(spaceName);
  const ch = await spaceChat.channelNamed(space, channelName);
  if (!ch) {
    throw new Error(
      `No channel called “${channelName}” in the chat of ${vaultApps.spaceNameOf(space) || spaceName}, or that Space has no chat. ` +
        'Ask the user which channel, or suggest the Job without one.'
    );
  }
  if (!ch.writable) throw new Error('This computer can’t post in that Space’s chat yet. Suggest the Job without the channel.');
  return { space, id: ch.id, name: ch.name, spaceName: vaultApps.spaceNameOf(space) || spaceName };
}

// Checks the suggestion, sends the card to the sidebar on `emitter`, and resolves what the model
// is told. `space` is the turn's Space (drive names resolve there).
export async function runSuggestTool(
  name: string,
  args: any,
  { space = null, emitter = null }: { space?: string | null; emitter?: any }
) {
  let suggestion: Suggestion;
  if (name === 'suggestJob') {
    const writes = args?.writes ? await resolveJobWrites(args.writes, space) : null;
    const titles = new Map<string, string | null>();
    for (const d of writes?.drives || []) titles.set(d.url, await driveTitle(d.url).catch(() => null));
    const channel = await channelFor(args?.channel);
    const draft = { ...args, writes, channel };
    const checked = jobSuggestion(draft);
    suggestion = { ...checked, grants: describeWrites(checked.writes, (url) => titles.get(url) || null) };
  } else if (name === 'suggestSecret') {
    suggestion = secretSuggestion(args);
  } else {
    throw new Error(`${name} is not a suggestion`);
  }
  emitter?.emit('tool', { phase: 'suggest', suggestion });
  return suggestionResult(suggestion);
}
