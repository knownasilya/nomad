// nomad.spaceChat: chat in a shared Space (ADR-0051). nomad:// pages only (internalOnly): no page
// API and no AI capability reads or writes it.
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
  watch: 'readable', // 'changed' { space }, 'typing' { space }
};
