// Where a Job's runs are posted (shared/jobs.mjs postTo, ADR-0030 amendment): one of the user's AI
// chats, a channel of a shared Space's chat, or both. jobs.js calls post() once a run is saved;
// what posts is shared/jobs.mjs postsRun.
//
// - An AI chat: the answer is added to the chat's file in its Space's Root Drive
//   (chat-store.js addPost), and every window's AI Sidebar is told (`posted`), so one showing that
//   chat adds it too and its next save keeps it.
// - A Space Chat channel: the answer is the user's message there, marked as the Job's
//   (space-chat.ts postFromJob). Only the user picks the channel.
//
// A post that fails (the chat is gone, the channel archived, this Device can't write the Space's
// chat) is logged and never fails the run: its answer is in the Job's history either way.

import * as logLib from '../logger';
import * as chatStore from './chat-store';
import * as spaceChat from '../hyper/space-chat';
import { emitAiChatsChanged } from '../ui/tabs/manager';
import { postsRun, postText } from '../../../shared/jobs.mjs';
import { jobPostMessage } from '../../../shared/ai-chats.mjs';

const logger = logLib.get().child({ category: 'ai', subcategory: 'job-posts' });

export type PostResult = { chat?: 'posted' | 'gone' | 'failed'; channel?: 'posted' | 'failed' };

export async function post(job: any, run: any, prevRun: any = null): Promise<PostResult> {
  const out: PostResult = {};
  if (!postsRun(job, run, prevRun)) return out;
  const text = postText(job, run);
  const { chat, channel } = job.postTo || {};
  if (chat?.id && chat.space) {
    try {
      const msg = jobPostMessage(job, run, text);
      const ok = msg ? await chatStore.addPost(chat.space, chat.id, msg) : false;
      out.chat = ok ? 'posted' : 'gone';
      if (ok) emitAiChatsChanged({ posted: chat.id, space: chat.space, message: msg });
      else logger.info('A Job’s AI chat is gone', { id: job.id, chat: chat.id });
    } catch (err) {
      out.chat = 'failed';
      logger.warn('Could not post a Job’s run in its AI chat', { id: job.id, error: err?.message });
    }
  }
  if (channel?.space && channel.id) {
    try {
      await spaceChat.postFromJob(channel.space, { channel: channel.id, text, job });
      out.channel = 'posted';
    } catch (err) {
      out.channel = 'failed';
      logger.warn('Could not post a Job’s run in its channel', { id: job.id, error: err?.message });
    }
  }
  return out;
}
