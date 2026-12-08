// nomad.spaceChat: chat in a shared Space (ADR-0051). nomad:// pages only (internalOnly): no page
// API and no AI capability reads or writes it. The user's own assistant reads a channel only when
// they ask it there (`ask` in fg/internal.ts, through ai-shell), and never posts.
export default {
  spaces: 'promise', // -> [{ space, name, color, role, hasChat, unread }]
  currentSpace: 'promise', // -> the caller's Space key (its Root Drive key), or null
  overview: 'promise', // (space) -> { state, name, role, canPost, canStart, persona, channels, people, … }
  start: 'promise', // (space) -> start the Space's chat (someone who can edit the Space)
  messages: 'promise', // (space, channel, { before?, limit? }) -> { messages, more }
  thread: 'promise', // (space, channel, rootId) -> { root, replies } | null
  post: 'promise', // (space, { channel, text, thread? }) -> message
  edit: 'promise', // (space, { channel, id, text }) -> message
  remove: 'promise', // (space, { channel, id }) -> message
  react: 'promise', // (space, { channel, id, emoji, on? }) -> [emoji]
  createChannel: 'promise', // (space, { name, topic? }) -> channel
  updateChannel: 'promise', // (space, { id, name?, topic?, archived? }) -> channel
  markRead: 'promise', // (space, channel, messageId)
  typing: 'promise', // (space, channel | null, thread?) — this person is typing (null: stopped)
  typingNow: 'promise', // (space, channel, thread?) -> { names, line, online }
  assistantThreads: 'promise', // (space, channel) -> this person's private Assistant Threads there
  saveAssistant: 'promise', // (space, { id, channel, thread?, turns }) -> the thread
  deleteAssistant: 'promise', // (space, channel, id)
  shareAssistant: 'promise', // (space, channel, id) -> { thread }: post it for everyone (unlock)
  watch: 'readable', // 'changed' { space }, 'typing' { space }
};
