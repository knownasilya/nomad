// Dictation (bg/dictation): the AI Sidebar's microphone, recognized on this computer by TinyASR.
// nomad:// pages only. The shell window records and starts sessions; nomad://ai/setup picks the
// language and removes speech models.
export default {
  status: 'promise', // -> { language, languageName, picked, auto, languages, packs, ready, needBytes, downloading }
  setLanguage: 'promise', // (code) '' is the computer's own language
  prepare: 'promise', // (lang?) download what the language needs; resolves when it's all here
  stopDownload: 'promise',
  removePack: 'promise', // (id) a speech model
  microphone: 'promise', // -> true once macOS lets Nomad use the microphone
  watch: 'readable', // 'changed', 'download' { lang, received, total }
  start: 'readable', // (id, lang?) -> 'started', 'words' { events }, 'error' { message }, 'end' { reason }
  push: 'promise', // (id, Float32Array of 16 kHz samples, at most 1.5 s)
  stop: 'promise', // (id) finish: the last words come, then 'end' stopped
  cancel: 'promise', // (id)
};
