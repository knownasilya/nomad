// nomad.fs manifest — the shared canonical source, so desktop and mobile agree on the API surface by
// construction (ADR-0010). Edit the method list in shared/fs-manifest.mjs.
import fsManifest from '../../../../../shared/fs-manifest.mjs';

export default {
  ...fsManifest,
  // How put/writeFile send a big File or Blob in pieces (fg/fs.ts write()). Not on nomad.fs itself.
  beginUpload: 'promise',
  uploadPiece: 'promise',
  finishUpload: 'promise',
  abortUpload: 'promise',
} as const;
