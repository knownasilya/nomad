// The part of FFmpeg that films in Assets need, as one WebAssembly file: it opens AVI, WMV and MPEG
// files and hands back their pictures and sound one at a time, and it reads DTS and TrueHD sound out of
// an MKV, MP4 or TS. ./worker.ts runs it; ./build.sh makes film.js and film.wasm.
//
// The file's bytes come from js_read, a blocking read in the worker. Nothing here writes a file or


#include <emscripten.h>
#include <string.h>
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/display.h>
#include <libavutil/opt.h>
#include <libavutil/pixdesc.h>

EM_JS(int, js_read, (uint8_t *to, int length, double at), { return Module.readAt(to, length, at); });

enum { VIDEO, AUDIO };
#define IO_BYTES (256 * 1024)

static AVFormatContext *fmt;
static AVIOContext *io;
static AVCodecContext *dec[2];
static AVStream *st[2];
static AVPacket *pkt;
static AVFrame *frame;
static double size, at;
static int draining, done[2];
static double next_time[2];
static double late; // an AVI names when a picture is read, not shown: with B pictures that is this much later
static float *sound; // planes one after the other
static int sound_cap;

static int on_read(void *o, uint8_t *buf, int n) {
  if (at >= size) return AVERROR_EOF;
  int got = js_read(buf, n, at);
  if (got < 0) return AVERROR(EIO);
  if (!got) return AVERROR_EOF;
  at += got;
  return got;
}

static int64_t on_seek(void *o, int64_t to, int whence) {
  if (whence == AVSEEK_SIZE) return (int64_t)size;
  double p = whence == SEEK_CUR ? at + to : whence == SEEK_END ? size + to : to;
  if (p < 0) return AVERROR(EINVAL);
  return (int64_t)(at = p);
}

EMSCRIPTEN_KEEPALIVE double film_fps(void);

static int open_decoder(int kind, enum AVMediaType type) {
  const AVCodec *codec = 0;
  int i = av_find_best_stream(fmt, type, -1, -1, 0, 0);
  if (i < 0) return 0;
  st[kind] = fmt->streams[i];
  codec = avcodec_find_decoder(st[kind]->codecpar->codec_id);
  if (!codec) return 0;
  AVCodecContext *c = avcodec_alloc_context3(codec);
  avcodec_parameters_to_context(c, st[kind]->codecpar);
  c->pkt_timebase = st[kind]->time_base;
  if (codec->id == AV_CODEC_ID_DTS) av_opt_set_int(c, "core_only", 1, AV_OPT_SEARCH_CHILDREN);
  if (avcodec_open2(c, codec, 0) < 0) {
    avcodec_free_context(&c);
    return 0;
  }
  dec[kind] = c;
  return 1;
}

// want: 1 the picture, 2 the sound, 3 both, 4 the subtitles alone. -> 0, or FFmpeg's error.
EMSCRIPTEN_KEEPALIVE int film_open(double bytes, int want) {
  av_log_set_level(AV_LOG_QUIET);
  size = bytes;
  at = 0;
  pkt = av_packet_alloc();
  frame = av_frame_alloc();
  io = avio_alloc_context(av_malloc(IO_BYTES), IO_BYTES, 0, 0, on_read, 0, on_seek);
  fmt = avformat_alloc_context();
  fmt->pb = io;
  fmt->probesize = 8 * 1024 * 1024;
  fmt->max_analyze_duration = 5 * AV_TIME_BASE;
  int err = avformat_open_input(&fmt, 0, 0, 0);
  if (err < 0) return err;
  if (want == 4) return 0; // the header says which there are
  if ((err = avformat_find_stream_info(fmt, 0)) < 0) return err;
  if (want & 1) open_decoder(VIDEO, AVMEDIA_TYPE_VIDEO);
  if (want & 2) open_decoder(AUDIO, AVMEDIA_TYPE_AUDIO);
  late = dec[VIDEO] && !strcmp(fmt->iformat->name, "avi") ? st[VIDEO]->codecpar->video_delay / film_fps() : 0;
  for (unsigned i = 0; i < fmt->nb_streams; i++)
    fmt->streams[i]->discard = (dec[VIDEO] && fmt->streams[i] == st[VIDEO]) || (dec[AUDIO] && fmt->streams[i] == st[AUDIO]) ? AVDISCARD_DEFAULT : AVDISCARD_ALL;
  return 0;
}

static double start_of(void) { return fmt->start_time == AV_NOPTS_VALUE ? 0 : fmt->start_time / (double)AV_TIME_BASE; }

EMSCRIPTEN_KEEPALIVE double film_start(void) { return start_of(); }
EMSCRIPTEN_KEEPALIVE double film_duration(void) { return fmt->duration == AV_NOPTS_VALUE ? 0 : fmt->duration / (double)AV_TIME_BASE; }
// What a stream is, even one it can't decode: '' when the file has none.
EMSCRIPTEN_KEEPALIVE const char *film_codec(int kind) { return st[kind] ? avcodec_get_name(st[kind]->codecpar->codec_id) : ""; }
EMSCRIPTEN_KEEPALIVE int film_plays(int kind) { return !!dec[kind]; }
EMSCRIPTEN_KEEPALIVE int film_width(void) { return dec[VIDEO] ? dec[VIDEO]->width : 0; }
EMSCRIPTEN_KEEPALIVE int film_height(void) { return dec[VIDEO] ? dec[VIDEO]->height : 0; }
EMSCRIPTEN_KEEPALIVE double film_pixel_shape(void) {
  if (!dec[VIDEO]) return 1;
  AVRational r = av_guess_sample_aspect_ratio(fmt, st[VIDEO], 0);
  return r.num > 0 && r.den > 0 ? av_q2d(r) : 1;
}
double film_fps(void) {
  AVRational r = dec[VIDEO] ? av_guess_frame_rate(fmt, st[VIDEO], 0) : (AVRational){0, 1};
  return r.num > 0 && r.den > 0 ? av_q2d(r) : 25;
}

// To the last key picture (or sound) at or before `t`.
EMSCRIPTEN_KEEPALIVE int film_seek(double t) {
  int kind = dec[VIDEO] ? VIDEO : AUDIO;
  int64_t ts = (int64_t)(t / av_q2d(st[kind]->time_base));
  int err = av_seek_frame(fmt, st[kind]->index, ts, AVSEEK_FLAG_BACKWARD);
  if (err < 0) err = avformat_seek_file(fmt, -1, INT64_MIN, (int64_t)(t * AV_TIME_BASE), INT64_MAX, 0);
  for (int k = 0; k < 2; k++) {
    if (dec[k]) avcodec_flush_buffers(dec[k]);
    done[k] = !dec[k];
    next_time[k] = -1;
  }
  av_packet_unref(pkt);
  draining = 0;
  return err;
}

static double time_of(int kind) {
  int64_t ts = frame->best_effort_timestamp;
  double t = ts == AV_NOPTS_VALUE ? next_time[kind] : ts * av_q2d(st[kind]->time_base);
  double length = kind == AUDIO ? frame->nb_samples / (double)frame->sample_rate : frame->duration > 0 ? frame->duration * av_q2d(st[kind]->time_base) : 1 / film_fps();
  if (t < 0 && ts == AV_NOPTS_VALUE) t = 0;
  next_time[kind] = t + length;
  return kind == VIDEO ? t - late : t;
}

static double frame_time;
EMSCRIPTEN_KEEPALIVE double film_time(void) { return frame_time; }

// The next picture or sound: 1 a picture, 2 sound, 0 the end, or FFmpeg's error.
EMSCRIPTEN_KEEPALIVE int film_next(void) {
  int bad = 0;
  for (;;) {
    for (int k = 0; k < 2; k++) {
      if (done[k]) continue;
      int r = avcodec_receive_frame(dec[k], frame);
      if (!r) {
        frame_time = time_of(k);
        return k + 1;
      }
      if (r == AVERROR_EOF) done[k] = 1;
    }
    if (done[VIDEO] && done[AUDIO]) return 0;
    if (draining) return 0;
    int r = av_read_frame(fmt, pkt);
    if (r == AVERROR(EIO)) return r;
    if (r < 0) {
      if (r != AVERROR_EOF && ++bad < 20) continue;
      draining = 1;
      for (int k = 0; k < 2; k++) if (dec[k]) avcodec_send_packet(dec[k], 0);
      // What the decoders still hold comes out on the calls that follow.
      for (int k = 0; k < 2; k++) {
        if (done[k]) continue;
        if (!avcodec_receive_frame(dec[k], frame)) {
          frame_time = time_of(k);
          draining = 0; // look again, and end on the next read
          return k + 1;
        }
        done[k] = 1;
      }
      return 0;
    }
    // A damaged piece is skipped, as any player does.
    for (int k = 0; k < 2; k++) if (dec[k] && pkt->stream_index == st[k]->index) avcodec_send_packet(dec[k], pkt);
    av_packet_unref(pkt);
  }
}

// The picture just given. 0 I420, 1 I422, 2 I444, or -1 for a shape the browser has no name for.
EMSCRIPTEN_KEEPALIVE int film_shape(void) {
  switch (frame->format) {
    case AV_PIX_FMT_YUV420P: case AV_PIX_FMT_YUVJ420P: return 0;
    case AV_PIX_FMT_YUV422P: case AV_PIX_FMT_YUVJ422P: return 1;
    case AV_PIX_FMT_YUV444P: case AV_PIX_FMT_YUVJ444P: return 2;
    default: return -1;
  }
}
EMSCRIPTEN_KEEPALIVE int film_full_range(void) { return frame->color_range == AVCOL_RANGE_JPEG || frame->format == AV_PIX_FMT_YUVJ420P || frame->format == AV_PIX_FMT_YUVJ422P || frame->format == AV_PIX_FMT_YUVJ444P; }
EMSCRIPTEN_KEEPALIVE int film_frame_width(void) { return frame->width; }
EMSCRIPTEN_KEEPALIVE int film_frame_height(void) { return frame->height; }
EMSCRIPTEN_KEEPALIVE uint8_t *film_plane(int i) { return frame->data[i]; }
EMSCRIPTEN_KEEPALIVE int film_stride(int i) { return frame->linesize[i]; }

// The sound just given, as 32-bit floats, a channel at a time.
EMSCRIPTEN_KEEPALIVE int film_rate(void) { return frame->sample_rate; }
EMSCRIPTEN_KEEPALIVE int film_samples(void) { return frame->nb_samples; }
EMSCRIPTEN_KEEPALIVE int film_channels(void) { return frame->ch_layout.nb_channels; }
EMSCRIPTEN_KEEPALIVE float *film_sound(void) {
  int ch = frame->ch_layout.nb_channels, n = frame->nb_samples;
  if (ch * n > sound_cap) {
    sound_cap = ch * n;
    sound = av_realloc(sound, sound_cap * sizeof(float));
  }
  int planar = av_sample_fmt_is_planar(frame->format);
  enum AVSampleFormat f = av_get_packed_sample_fmt(frame->format);
  for (int c = 0; c < ch; c++) {
    float *out = sound + c * n;
    const uint8_t *in = frame->extended_data[planar ? c : 0];
    int step = planar ? 1 : ch, from = planar ? 0 : c;
#define TAKE(type, expr) for (int i = 0; i < n; i++) { type v = ((const type *)in)[i * step + from]; out[i] = expr; } break
    switch (f) {
      case AV_SAMPLE_FMT_FLT: TAKE(float, v);
      case AV_SAMPLE_FMT_DBL: TAKE(double, (float)v);
      case AV_SAMPLE_FMT_S16: TAKE(int16_t, v / 32768.f);
      case AV_SAMPLE_FMT_S32: TAKE(int32_t, v / 2147483648.f);
      case AV_SAMPLE_FMT_U8: TAKE(uint8_t, (v - 128) / 128.f);
      default: for (int i = 0; i < n; i++) out[i] = 0;
    }
  }
  return sound;
}

// Subtitles
// =

static int sub_at = -1, clock_at = -1;
static double sub_from, sub_length, told;
static AVSubtitle picture;
static uint8_t *rgba;
static unsigned rgba_cap;

static AVStream *sub_stream(int n) {
  for (unsigned i = 0; i < fmt->nb_streams; i++)
    if (fmt->streams[i]->codecpar->codec_type == AVMEDIA_TYPE_SUBTITLE && !n--) return fmt->streams[i];
  return 0;
}
static const char *tag(int n, const char *name) {
  AVStream *s = sub_stream(n);
  AVDictionaryEntry *e = s ? av_dict_get(s->metadata, name, 0, 0) : 0;
  return e ? e->value : "";
}
// The nth subtitles' codec, or '' past the last.
EMSCRIPTEN_KEEPALIVE const char *film_sub_codec(int n) { AVStream *s = sub_stream(n); return s ? avcodec_get_name(s->codecpar->codec_id) : ""; }
EMSCRIPTEN_KEEPALIVE const char *film_sub_language(int n) { return tag(n, "language"); }
EMSCRIPTEN_KEEPALIVE const char *film_sub_title(int n) { return tag(n, "title"); }
EMSCRIPTEN_KEEPALIVE int film_sub_forced(int n) { AVStream *s = sub_stream(n); return s && (s->disposition & AV_DISPOSITION_FORCED); }

// Read the nth subtitles from `t` on. Another stream is read with them, to know how far along it is.
EMSCRIPTEN_KEEPALIVE int film_sub_start(int n, double t) {
  AVStream *s = sub_stream(n);
  if (!s) return -1;
  if (s->index != sub_at) {
    avcodec_free_context(&dec[VIDEO]);
    const AVCodec *codec = avcodec_find_decoder(s->codecpar->codec_id); // only picture ones have one here
    if (codec) {
      dec[VIDEO] = avcodec_alloc_context3(codec);
      avcodec_parameters_to_context(dec[VIDEO], s->codecpar);
      dec[VIDEO]->pkt_timebase = s->time_base;
      if (avcodec_open2(dec[VIDEO], codec, 0) < 0) return -1;
    }
    sub_at = s->index;
    clock_at = av_find_best_stream(fmt, AVMEDIA_TYPE_AUDIO, -1, -1, 0, 0);
    if (clock_at < 0) clock_at = av_find_best_stream(fmt, AVMEDIA_TYPE_VIDEO, -1, -1, 0, 0);
    for (unsigned i = 0; i < fmt->nb_streams; i++)
      fmt->streams[i]->discard = (int)i == sub_at || (int)i == clock_at || fmt->streams[i]->codecpar->codec_type == AVMEDIA_TYPE_VIDEO ? AVDISCARD_DEFAULT : AVDISCARD_ALL;
  } else if (dec[VIDEO]) avcodec_flush_buffers(dec[VIDEO]);
  told = -1;
  return av_seek_frame(fmt, -1, (int64_t)(t * AV_TIME_BASE), AVSEEK_FLAG_BACKWARD);
}

// 1 words (film_sub_bytes), 2 pictures (film_sub_pictures; none takes away what shows), 3 nothing but
// a later time, 0 the end.
EMSCRIPTEN_KEEPALIVE int film_sub_next(void) {
  for (int bad = 0;;) {
    av_packet_unref(pkt);
    avsubtitle_free(&picture);
    int r = av_read_frame(fmt, pkt);
    if (r == AVERROR(EIO)) return r;
    if (r < 0) {
      if (r != AVERROR_EOF && ++bad < 20) continue;
      return 0;
    }
    AVRational tb = fmt->streams[pkt->stream_index]->time_base;
    int64_t ts = pkt->pts == AV_NOPTS_VALUE ? pkt->dts : pkt->pts;
    if (ts == AV_NOPTS_VALUE) continue;
    sub_from = ts * av_q2d(tb);
    sub_length = pkt->duration * av_q2d(tb);
    if (pkt->stream_index != sub_at) {
      if (pkt->stream_index != clock_at || sub_from < told + 2) continue;
      told = sub_from;
      return 3;
    }
    if (!dec[VIDEO]) return 1;
    int got = 0;
    if (avcodec_decode_subtitle2(dec[VIDEO], &picture, &got, pkt) < 0 || !got) continue;
    sub_from += picture.start_display_time / 1000.;
    if (picture.end_display_time && picture.end_display_time != UINT32_MAX) sub_length = (picture.end_display_time - picture.start_display_time) / 1000.;
    return 2;
  }
}
EMSCRIPTEN_KEEPALIVE double film_sub_from(void) { return sub_from; }
EMSCRIPTEN_KEEPALIVE double film_sub_length(void) { return sub_length; }
EMSCRIPTEN_KEEPALIVE uint8_t *film_sub_bytes(void) { return pkt->data; }
EMSCRIPTEN_KEEPALIVE int film_sub_size(void) { return pkt->size; }
// The size of the screen the pictures are placed on.
EMSCRIPTEN_KEEPALIVE int film_sub_width(void) { return dec[VIDEO] ? dec[VIDEO]->width : 0; }
EMSCRIPTEN_KEEPALIVE int film_sub_height(void) { return dec[VIDEO] ? dec[VIDEO]->height : 0; }
EMSCRIPTEN_KEEPALIVE int film_sub_pictures(void) { return picture.num_rects; }
// what: 0 x, 1 y, 2 width, 3 height
EMSCRIPTEN_KEEPALIVE int film_sub_box(int i, int what) {
  AVSubtitleRect *r = picture.rects[i];
  return what == 0 ? r->x : what == 1 ? r->y : what == 2 ? r->w : r->h;
}
EMSCRIPTEN_KEEPALIVE uint8_t *film_sub_rgba(int i) {
  AVSubtitleRect *r = picture.rects[i];
  av_fast_malloc(&rgba, &rgba_cap, r->w * r->h * 4 + 4);
  const uint32_t *colors = (const uint32_t *)r->data[1];
  uint8_t *to = rgba;
  for (int y = 0; y < r->h; y++)
    for (int x = 0; x < r->w; x++, to += 4) {
      uint32_t c = colors[r->data[0][y * r->linesize[0] + x]]; // ARGB
      to[0] = c >> 16;
      to[1] = c >> 8;
      to[2] = c;
      to[3] = c >> 24;
    }
  return rgba;
}
