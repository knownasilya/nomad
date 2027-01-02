`formats.build.js` holds two libraries with licenses of their own:

- **mediabunny** 1.66.8, Mozilla Public License 2.0. Unchanged. Source: https://github.com/Vanilagy/mediabunny
- **@mediabunny/ac3** 1.66.8, Mozilla Public License 2.0, which carries **FFmpeg**'s AC-3 and E-AC-3 decoder
  compiled to WebAssembly, GNU Lesser General Public License 2.1 or later. Unchanged. Its source, build steps and
  license text are in the npm package (`licenses/ffmpeg`, `patches/`) and at the address above. To use another
  build of it, replace the package and run `node scripts/build.js`.

This software uses libraries from the FFmpeg project under the LGPLv2.1.
