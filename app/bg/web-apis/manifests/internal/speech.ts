// Reading aloud (bg/speech): text as speech, made on this computer. nomad:// pages only.
export default {
  status: 'promise', // -> { supported, ready, needBytes, downloading, voice, speed, voices, speeds }
  setVoice: 'promise', // (id)
  setSpeed: 'promise', // (number)
  prepare: 'promise', // download the engine and the voice; resolves when it can read
  stopDownload: 'promise',
  remove: 'promise', // take the voice off this computer
  warm: 'promise', // get the voice ready, if it's here: the first sentence then comes sooner
  say: 'promise', // ({ text, lang? }) -> { pcm (16-bit samples), sampleRate }
  hush: 'promise', // drop what this page asked for and hasn't got yet
  watch: 'readable', // 'changed', 'download' { received, total, unpacking }
};
