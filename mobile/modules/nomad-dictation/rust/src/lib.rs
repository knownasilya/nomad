//! JNI bridge from the phone's dictation module (`expo.modules.nomaddictation.TinyAsr`) to tinyasr.
//!
//! One handle holds the loaded models and at most one live session. Audio is 16 kHz mono float in [-1, 1].
//! push / finish answer a JSON array of events, the shapes tinyasr's C API uses:
//!   {"type":"commit","words":[{"text":"Hello,","start":0.52,"end":0.9,"join":false}]}
//!   {"type":"partial","open":[...],"tail":[...]}
//!   {"type":"replace","words":[...]}   {"type":"language","lang":"en"}   {"type":"eou","at":3.1,"p":0.93}
//! Every call runs on the caller's thread; the module keeps them all on one thread of its own.

use jni::JNIEnv;
use jni::objects::{JClass, JFloatArray, JString};
use jni::sys::{jint, jlong, jstring};
use tinyasr::{Event, Files, Models, Options, Session, Word};

struct Handle {
    models: *mut Models,
    session: Option<Session<'static>>,
    pinned: bool,
    threads: usize,
}

impl Drop for Handle {
    fn drop(&mut self) {
        // The session borrows the models: it goes first.
        self.session = None;
        if !self.models.is_null() {
            drop(unsafe { Box::from_raw(self.models) });
        }
    }
}

fn throw(env: &mut JNIEnv, msg: &str) {
    let _ = env.throw_new("java/lang/IllegalStateException", msg);
}

fn handle<'a>(h: jlong) -> Option<&'a mut Handle> {
    if h == 0 { None } else { Some(unsafe { &mut *(h as *mut Handle) }) }
}

fn string(env: &mut JNIEnv, s: &JString) -> String {
    env.get_string(s).map(|s| s.into()).unwrap_or_default()
}

fn out(env: &mut JNIEnv, s: &str) -> jstring {
    match env.new_string(s) {
        Ok(j) => j.into_raw(),
        Err(_) => std::ptr::null_mut(),
    }
}

fn esc(s: &str, o: &mut String) {
    o.push('"');
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
}

fn num(x: f32) -> String {
    if x.is_finite() { format!("{:.3}", x) } else { "0".into() }
}

fn words(ws: &[Word], o: &mut String) {
    o.push('[');
    for (i, w) in ws.iter().enumerate() {
        if i > 0 {
            o.push(',');
        }
        o.push_str("{\"text\":");
        esc(&w.text, o);
        o.push_str(&format!(",\"start\":{},\"end\":{},\"join\":{}}}", num(w.start), num(w.end), w.join));
    }
    o.push(']');
}

/// Events as JSON (see the top of this file).
pub fn events_json(evs: &[Event]) -> String {
    let mut o = String::from("[");
    for (i, e) in evs.iter().enumerate() {
        if i > 0 {
            o.push(',');
        }
        match e {
            Event::Commit(ws) => {
                o.push_str("{\"type\":\"commit\",\"words\":");
                words(ws, &mut o);
                o.push('}');
            }
            Event::Replace(ws) => {
                o.push_str("{\"type\":\"replace\",\"words\":");
                words(ws, &mut o);
                o.push('}');
            }
            Event::Partial { open, tail } => {
                o.push_str("{\"type\":\"partial\",\"open\":");
                words(open, &mut o);
                o.push_str(",\"tail\":");
                words(tail, &mut o);
                o.push('}');
            }
            Event::Language(code) => {
                o.push_str("{\"type\":\"language\",\"lang\":");
                esc(code, &mut o);
                o.push('}');
            }
            Event::Eou { at, p } => {
                o.push_str(&format!("{{\"type\":\"eou\",\"at\":{},\"p\":{}}}", num(*at), num(*p)));
            }
        }
    }
    o.push(']');
    o
}

/// Pins the calling thread to the biggest cores (cpu_capacity within 90% of the largest), as tinyasr's header
/// advises on Android; tinyasr's extra threads start from this one and inherit it. The number of those cores, or 0.
#[cfg(any(target_os = "android", target_os = "linux"))]
fn pin_to_big_cores() -> usize {
    let mut caps = Vec::new();
    for n in 0..libc::CPU_SETSIZE as usize {
        match std::fs::read_to_string(format!("/sys/devices/system/cpu/cpu{n}/cpu_capacity")) {
            Ok(s) => caps.push(s.trim().parse::<u32>().unwrap_or(0)),
            Err(_) => break,
        }
    }
    let max = caps.iter().copied().max().unwrap_or(0);
    if max == 0 {
        return 0;
    }
    unsafe {
        let mut set: libc::cpu_set_t = std::mem::zeroed();
        let mut big = 0;
        for (i, &c) in caps.iter().enumerate() {
            if c * 10 >= max * 9 {
                libc::CPU_SET(i, &mut set);
                big += 1;
            }
        }
        if big > 0 && libc::sched_setaffinity(0, std::mem::size_of::<libc::cpu_set_t>(), &set) != 0 {
            return 0;
        }
        big
    }
}

#[cfg(not(any(target_os = "android", target_os = "linux")))]
fn pin_to_big_cores() -> usize {
    0
}

fn monotonic() -> f64 {
    use std::sync::OnceLock;
    use std::time::Instant;
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_secs_f64()
}

/// Loads the recognizer (.tzf, uncompressed) and silero_vad.onnx from files. A handle, or 0 with an exception.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_nomaddictation_TinyAsr_nativeLoad<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    asr_path: JString<'l>,
    vad_path: JString<'l>,
) -> jlong {
    let asr_path = string(&mut env, &asr_path);
    let vad_path = string(&mut env, &vad_path);
    let asr = match std::fs::read(&asr_path) {
        Ok(b) => b,
        Err(e) => {
            throw(&mut env, &format!("Can't read the speech model: {e}"));
            return 0;
        }
    };
    let vad = match std::fs::read(&vad_path) {
        Ok(b) => b,
        Err(e) => {
            throw(&mut env, &format!("Can't read the voice detector: {e}"));
            return 0;
        }
    };
    let models = match Models::load(Files { asr: &asr, vad: &vad }) {
        Ok(m) => m,
        Err(e) => {
            throw(&mut env, &format!("The speech model didn't load: {e}"));
            return 0;
        }
    };
    let h = Box::new(Handle { models: Box::into_raw(Box::new(models)), session: None, pinned: false, threads: 1 });
    Box::into_raw(h) as jlong
}

/// The model's language codes, comma-separated, in its order.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_nomaddictation_TinyAsr_nativeLangs<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    h: jlong,
) -> jstring {
    let Some(h) = handle(h) else { return out(&mut env, "") };
    let models = unsafe { &*h.models };
    let langs = models.langs().join(",");
    out(&mut env, &langs)
}

/// Starts a live session in one language (ending any open one): a code of the model's, or none (its first). tinyasr
/// recognizes one language per session (its next version takes only one), so a session never guesses. On the first
/// call it pins this thread to the big cores and uses that many threads. Answers the thread count.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_nomaddictation_TinyAsr_nativeStart<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    h: jlong,
    lang: JString<'l>,
    low_cpu: jni::sys::jboolean,
) -> jint {
    let lang = string(&mut env, &lang);
    let Some(h) = handle(h) else { return 0 };
    h.session = None;
    if !h.pinned {
        h.pinned = true;
        let big = pin_to_big_cores();
        let threads = if big > 0 { big.min(4) } else { 1 };
        if threads > 1 {
            unsafe { &mut *h.models }.set_threads(threads);
        }
        h.threads = threads;
    }
    let models: &'static Models = unsafe { &*h.models };
    let list: Vec<&str> = if lang.trim().is_empty() { Vec::new() } else { vec![lang.trim()] };
    let opt = Options { clock: Some(Box::new(monotonic)), low_cpu: low_cpu != 0, ..Options::default() };
    h.session = Some(Session::new(models, &list, opt));
    h.threads as jint
}

/// Feeds audio to the live session; its events as JSON.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_nomaddictation_TinyAsr_nativePush<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    h: jlong,
    pcm: JFloatArray<'l>,
    n: jint,
) -> jstring {
    let Some(h) = handle(h) else { return out(&mut env, "[]") };
    let Some(s) = h.session.as_mut() else { return out(&mut env, "[]") };
    let len = env.get_array_length(&pcm).unwrap_or(0).min(n.max(0));
    let mut buf = vec![0f32; len as usize];
    if len > 0 && env.get_float_array_region(&pcm, 0, &mut buf).is_err() {
        return out(&mut env, "[]");
    }
    let evs = s.push(&buf);
    let json = events_json(&evs);
    out(&mut env, &json)
}

/// Ends the live session: the last words as JSON events.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_nomaddictation_TinyAsr_nativeFinish<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    h: jlong,
) -> jstring {
    let Some(h) = handle(h) else { return out(&mut env, "[]") };
    let json = match h.session.as_mut() {
        Some(s) => events_json(&s.finish()),
        None => "[]".into(),
    };
    h.session = None;
    out(&mut env, &json)
}

/// Drops the session without its last words.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_nomaddictation_TinyAsr_nativeCancel<'l>(_env: JNIEnv<'l>, _class: JClass<'l>, h: jlong) {
    if let Some(h) = handle(h) {
        h.session = None;
    }
}

/// Frees the handle (and its session).
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_nomaddictation_TinyAsr_nativeFree<'l>(_env: JNIEnv<'l>, _class: JClass<'l>, h: jlong) {
    if h != 0 {
        drop(unsafe { Box::from_raw(h as *mut Handle) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_shapes() {
        let w = |t: &str, j| Word { text: t.into(), start: 0.5, end: 1.0, join: j };
        let j = events_json(&[
            Event::Commit(vec![w("Hi \"you\",", false)]),
            Event::Partial { open: vec![w("there", false)], tail: vec![] },
            Event::Eou { at: 3.1, p: 0.93 },
        ]);
        assert_eq!(
            j,
            "[{\"type\":\"commit\",\"words\":[{\"text\":\"Hi \\\"you\\\",\",\"start\":0.500,\"end\":1.000,\"join\":false}]},\
             {\"type\":\"partial\",\"open\":[{\"text\":\"there\",\"start\":0.500,\"end\":1.000,\"join\":false}],\"tail\":[]},\
             {\"type\":\"eou\",\"at\":3.100,\"p\":0.930}]"
        );
    }
}
