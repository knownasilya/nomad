// A bzip2 decoder (Node has none): the voice model (lib/speech.ts) comes as a .tar.bz2. It gives the
// output a block at a time (at most 900 kB), so a big archive is never held unpacked. Each block's
// CRC is checked. Tests: tests/unit/speech.test.js.

const CRC = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 24;
    for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
    t[i] = c;
  }
  return t;
})();

const BAD = 'The archive is damaged';

/** The unpacked bytes of a .bz2, block by block. */
export function* bunzip2(src: Uint8Array): Generator<Uint8Array> {
  let pos = 0;
  let acc = 0; // up to 32 bits waiting, newest at the bottom
  let have = 0;
  const bits = (n: number): number => {
    if (n > 24) return bits(n - 16) * 65536 + bits(16);
    while (have < n) {
      if (pos >= src.length) throw new Error(BAD);
      acc = ((acc & 0xffffff) << 8) | src[pos++];
      have += 8;
    }
    have -= n;
    return (acc >>> have) & ((1 << n) - 1);
  };

  while (pos < src.length) {
    if (bits(8) !== 0x42 || bits(8) !== 0x5a || bits(8) !== 0x68) throw new Error(BAD);
    const level = bits(8) - 0x30;
    if (level < 1 || level > 9) throw new Error(BAD);
    const tt = new Uint32Array(level * 100000);

    for (;;) {
      const a = bits(24);
      const b = bits(24);
      if (a === 0x177245 && b === 0x385090) {
        bits(32); // the whole stream's CRC: every block's was checked
        have -= have % 8;
        break;
      }
      if (a !== 0x314159 || b !== 0x265359) throw new Error(BAD);
      yield block(tt);
    }
  }

  function block(tt: Uint32Array): Uint8Array {
    const want = bits(32) | 0;
    if (bits(1)) throw new Error(BAD); // randomised blocks: a format no one has written since 1999
    const orig = bits(24);

    // The bytes this block uses.
    const used: number[] = [];
    const groups16 = bits(16);
    for (let i = 0; i < 16; i++) {
      if (!(groups16 & (0x8000 >> i))) continue;
      const m = bits(16);
      for (let k = 0; k < 16; k++) if (m & (0x8000 >> k)) used.push(i * 16 + k);
    }
    const alpha = used.length + 2;
    const tables = bits(3);
    const count = bits(15);
    if (!used.length || tables < 2 || tables > 6 || !count) throw new Error(BAD);

    // Which Huffman table each run of 50 symbols uses.
    const order = Array.from({ length: tables }, (_, i) => i);
    const selectors = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
      let j = 0;
      while (bits(1)) if (++j >= tables) throw new Error(BAD);
      const t = order.splice(j, 1)[0];
      order.unshift(t);
      selectors[i] = t;
    }

    // Each table: for a code length, the last code of it, and where its symbols start.
    const codes = Array.from({ length: tables }, () => {
      const len = new Uint8Array(alpha);
      let n = bits(5);
      for (let i = 0; i < alpha; i++) {
        for (;;) {
          if (n < 1 || n > 20) throw new Error(BAD);
          if (!bits(1)) break;
          n += bits(1) ? -1 : 1;
        }
        len[i] = n;
      }
      const limit = new Int32Array(22).fill(-1);
      const base = new Int32Array(22);
      const perm = new Uint16Array(alpha);
      let at = 0;
      let code = 0;
      for (let l = 1; l <= 20; l++) {
        const first = at;
        for (let i = 0; i < alpha; i++) if (len[i] === l) perm[at++] = i;
        base[l] = first - code;
        code += at - first;
        limit[l] = code - 1;
        code <<= 1;
      }
      return { limit, base, perm };
    });

    // Huffman codes → move-to-front → the sorted column.
    const mtf = Uint8Array.from(used);
    const freq = new Uint32Array(256);
    let n = 0;
    let run = 0;
    let unit = 1;
    let group = -1;
    let left = 0;
    let table = codes[0];
    for (;;) {
      if (!left) {
        if (++group >= count) throw new Error(BAD);
        table = codes[selectors[group]];
        left = 50;
      }
      left--;
      let l = 1;
      let code = bits(1);
      while (code > table.limit[l]) {
        if (++l > 20) throw new Error(BAD);
        code = (code << 1) | bits(1);
      }
      const sym = table.perm[code + table.base[l]];
      if (sym < 2) {
        run += unit << sym;
        unit <<= 1;
        if (run > tt.length) throw new Error(BAD);
        continue;
      }
      if (run) {
        const c = mtf[0];
        if (n + run > tt.length) throw new Error(BAD);
        freq[c] += run;
        while (run) {
          tt[n++] = c;
          run--;
        }
        unit = 1;
      }
      if (sym === alpha - 1) break;
      const c = mtf[sym - 1];
      mtf.copyWithin(1, 0, sym - 1);
      mtf[0] = c;
      if (n >= tt.length) throw new Error(BAD);
      tt[n++] = c;
      freq[c]++;
    }
    if (orig >= n) throw new Error(BAD);

    // Undo the sort: the high 24 bits of each entry become the next one's place.
    let sum = 0;
    for (let i = 0; i < 256; i++) {
      const f = freq[i];
      freq[i] = sum;
      sum += f;
    }
    for (let i = 0; i < n; i++) tt[freq[tt[i] & 255]++] |= i << 8;

    // Four equal bytes are followed by how many more there are.
    let out = new Uint8Array(Math.max(n * 2, 1024));
    let o = 0;
    let crc = -1;
    let at = tt[orig] >>> 8;
    let same = 0;
    let prev = -1;
    for (let i = 0; i < n; i++) {
      const e = tt[at];
      const c = e & 255;
      at = e >>> 8;
      const times = same === 4 ? c : 1;
      const v = same === 4 ? prev : c;
      if (o + times > out.length) {
        const more = new Uint8Array(out.length * 2 + 256);
        more.set(out);
        out = more;
      }
      for (let k = 0; k < times; k++) {
        out[o++] = v;
        crc = (crc << 8) ^ CRC[((crc >>> 24) ^ v) & 255];
      }
      if (same === 4) {
        same = 0;
        prev = -1;
      } else if (c === prev) same++;
      else {
        prev = c;
        same = 1;
      }
    }
    if (~crc !== want) throw new Error(BAD);
    return out.subarray(0, o);
  }
}
