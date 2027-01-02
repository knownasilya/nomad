The film formats hold three libraries with licenses of their own:

- **mediabunny** 1.66.8, Mozilla Public License 2.0. Unchanged. Source: https://github.com/Vanilagy/mediabunny
- **@mediabunny/ac3** 1.66.8, Mozilla Public License 2.0, which carries **FFmpeg**'s AC-3 and E-AC-3 decoder
  compiled to WebAssembly, GNU Lesser General Public License 2.1 or later. Unchanged. Its source, build steps and
  license text are in the npm package (`licenses/ffmpeg`, `patches/`) and at the address above. To use another
  build of it, replace the package and run `node scripts/build.js`.
- **FFmpeg** n7.1.6's readers and decoders for old films and DTS sound, as `../film.wasm` with `engine/film.js`, GNU Lesser
  General Public License 2.1 or later. Unchanged, built with no GPL or nonfree parts. Source:
  https://github.com/FFmpeg/FFmpeg (tag `n7.1.6`), with its license in `COPYING.LGPLv2.1`. `engine/build.sh` is how it was
  built, and `engine/film.c` (MIT, like the rest of Nomad) is what calls it: to use another build of FFmpeg, change the
  tag there and run it. The app only loads the two files, so replacing them is enough.

This software uses libraries from the FFmpeg project under the LGPLv2.1.
