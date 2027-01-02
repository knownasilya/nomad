#!/usr/bin/env bash
# Makes film.js and ../../film.wasm (committed): FFmpeg, unchanged, with only the readers and decoders ./film.c
# needs, as WebAssembly. LGPL-2.1+: no GPL or nonfree parts are turned on. About five minutes.
#
#   ./build.sh <work folder>     fetches Emscripten and FFmpeg there the first time
set -euo pipefail
FFMPEG=n7.1.6
EMSDK=7.0.5
here=$(cd "$(dirname "$0")" && pwd)
work=${1:?a work folder}
mkdir -p "$work" && cd "$work"
[ -d emsdk ] || git clone -q --depth 1 https://github.com/emscripten-core/emsdk
[ -d ffmpeg ] || git clone -q --depth 1 -b "$FFMPEG" https://github.com/FFmpeg/FFmpeg ffmpeg
./emsdk/emsdk install "$EMSDK" && ./emsdk/emsdk activate "$EMSDK"
source ./emsdk/emsdk_env.sh
cd ffmpeg
# The bare stream readers (mpegvideo, ac3, …) are how an MPEG file's own reader learns what it holds.
if [ ! -f libavformat/libavformat.a ]; then
  emconfigure ./configure --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib --nm=emnm \
    --enable-cross-compile --target-os=none --arch=x86_32 --cpu=generic \
    --disable-all --disable-everything --disable-asm --disable-x86asm --disable-inline-asm --disable-stripping \
    --disable-debug --disable-network --disable-pthreads --disable-autodetect --disable-runtime-cpudetect \
    --enable-avcodec --enable-avformat --enable-avutil \
    --enable-demuxer=avi,asf,mpegps,matroska,mov,mpegts \
    --enable-demuxer=mpegvideo,h264,m4v,vc1,mp3,aac,ac3,eac3,dts,truehd \
    --enable-decoder=mpeg4,msmpeg4v1,msmpeg4v2,msmpeg4v3,wmv1,wmv2,wmv3,vc1,h264,h263,mjpeg,mpeg1video,mpeg2video \
    --enable-decoder=dca,truehd,mlp,ac3,eac3,mp3float,mp2float,aac,wmav1,wmav2,wmapro,wmavoice,wmalossless \
    --enable-decoder=pcm_s16le,pcm_u8,pcm_s24le,pcm_s16be,pcm_bluray,pcm_dvd,adpcm_ms,adpcm_ima_wav \
    --enable-decoder=pgssub,dvdsub,dvbsub --enable-zlib \
    --enable-parser=mpeg4video,h264,h263,mjpeg,mpegvideo,vc1,dca,mlp,ac3,mpegaudio,aac \
    --extra-cflags="-O3 -msimd128 -flto=thin -sUSE_ZLIB=1" --extra-ldflags=-sUSE_ZLIB=1 --optflags=-O3
  emmake make -j"$(nproc)"
fi
emcc -O3 -msimd128 -flto=thin -sUSE_ZLIB=1 -I. "$here/film.c" \
  libavformat/libavformat.a libavcodec/libavcodec.a libavutil/libavutil.a \
  -sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=worker -sFILESYSTEM=0 -sALLOW_MEMORY_GROWTH -sINITIAL_MEMORY=64MB -sSTACK_SIZE=1MB \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF32,UTF8ToString -Wno-unused-command-line-argument -sINCOMING_MODULE_JS_API=wasmBinary \
  -o "$here/film.js"
# The worker is handed the wasm, so film.js never looks for it.
sed -i 's/new URL("film.wasm",import.meta.url).href/"film.wasm"/; s/import.meta.url/""/g' "$here/film.js"
mv "$here/film.wasm" "$here/../../film.wasm"
