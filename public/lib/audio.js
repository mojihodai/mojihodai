// 音声・動画ファイルを 16 kHz モノラルの Int16Array にする。
// WebCodecs で少しずつ読むので、長い録音でも全体を展開したデータを持たない。使えない形式は decodeAudioData に回す。
export const RATE = 16000;

/** 履歴に付けた音声の長さ。再生用の情報で分からなければ復号してから比べる。 */
export function durationMatch(saved, seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.abs(saved - seconds) <= 3;
}

/** 窓付き sinc による逐次リサンプラー。push() に Float32Array を順に渡す。 */
export class Resampler {
  constructor(rate, emit) {
    const gcd = (a, b) => (b ? gcd(b, a % b) : a), g = gcd(rate, RATE);
    this.up = RATE / g; this.down = rate / g; this.emit = emit; this.pass = rate === RATE;
    const cutoff = Math.min(1, RATE / rate) * 0.94, half = Math.ceil(16 / cutoff);
    this.half = half; this.taps = 2 * half;
    this.table = new Float32Array(this.up * this.taps);
    for (let p = 0; p < this.up; p++) {
      let sum = 0; const o = p * this.taps;
      for (let k = 0; k < this.taps; k++) {
        const t = k - half + 1 - p / this.up, x = Math.PI * t * cutoff;
        const v = Math.abs(t) >= half ? 0 : (x ? Math.sin(x) / x : 1) * (0.5 + 0.5 * Math.cos((Math.PI * t) / half));
        this.table[o + k] = v; sum += v;
      }
      for (let k = 0; k < this.taps; k++) this.table[o + k] /= sum;
    }
    this.buf = new Float32Array(half - 1); // 先頭の無音
    this.pos = 0; this.phase = 0; this.seen = 0; this.made = 0; this.rate = rate;
  }
  push(x) {
    this.seen += x.length;
    if (this.pass) { this.made += x.length; this.emit(x); return; }
    const b = new Float32Array(this.buf.length + x.length); b.set(this.buf); b.set(x, this.buf.length);
    const out = new Float32Array(Math.ceil(((b.length - this.pos) * this.up) / this.down) + 1); let n = 0;
    const { taps, table, up, down } = this; let { pos, phase } = this;
    while (pos + taps <= b.length) {
      let s = 0; const o = phase * taps;
      for (let k = 0; k < taps; k++) s += b[pos + k] * table[o + k];
      out[n++] = s; phase += down; pos += Math.floor(phase / up); phase %= up;
    }
    const cut = Math.min(pos, b.length);
    this.buf = b.slice(cut); this.pos = pos - cut; this.phase = phase; this.made += n;
    if (n) this.emit(out.subarray(0, n));
  }
  flush() {
    if (this.pass) return;
    const want = Math.round((this.seen * RATE) / this.rate), emit = this.emit;
    this.emit = x => { const left = want - this.made + x.length; if (left > 0) emit(x.subarray(0, left)); };
    this.push(new Float32Array(this.taps + this.down));
  }
}

const shared = () => self.crossOriginIsolated && typeof SharedArrayBuffer === "function";
const alloc = n => new Int16Array(shared() ? new SharedArrayBuffer(n * 2) : n);

/** 伸びる Int16 バッファ */
class Pcm {
  constructor(n) { this.a = alloc(Math.max(n, RATE)); this.n = 0; }
  need(n) { if (n > this.a.length) { const b = alloc(Math.ceil(n * 1.5)); b.set(this.a.subarray(0, this.n)); this.a = b; } }
  add(x) { this.need(this.n + x.length); const a = this.a; let n = this.n; for (let i = 0; i < x.length; i++) a[n++] = Math.max(-1, Math.min(1, x[i])) * 32767; this.n = n; }
  silence(n) { if (n > 0) { this.need(this.n + n); this.n += n; } }
  done() { return this.a.subarray(0, this.n); }
}

async function stream(file, onProgress) {
  const { Input, BlobSource, ALL_FORMATS, AudioSampleSink, EncodedPacketSink } = await import("../vendor/mediabunny.min.mjs");
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw Object.assign(new Error("このファイルには音声が入っていません。"), { final: true });
    if (!(await track.canDecode())) return null;
    const total = (await track.getDurationFromMetadata().catch(() => null)) || (await track.computeDuration());
    const pcm = new Pcm(Math.ceil((total + 1) * RATE)); let rs = null, rate = 0, plane;
    // 復号後の時刻は、途中でデータが欠けていても詰めて付けられることがある。元のデータの時刻と見比べて欠けた長さを求める
    let packets = new EncodedPacketSink(track).packets(undefined, undefined, { metadataOnly: true }), first = null, heard = 0, base = 0, filled = 0, pos = 0, i = 0;
    for await (const s of new AudioSampleSink(track).samples()) {
      if (s.sampleRate !== rate) { rs?.flush(); rate = s.sampleRate; rs = new Resampler(rate, x => pcm.add(x)); }
      const n = s.numberOfFrames; let skip = 0; const ch = s.numberOfChannels, mix = new Float32Array(n);
      if (!plane || plane.length < n) plane = new Float32Array(n);
      for (let c = 0; c < ch; c++) { const p = plane.subarray(0, n); s.copyTo(p, { planeIndex: c, format: "f32-planar" }); for (let i = 0; i < n; i++) mix[i] += p[i] / ch; }
      if (s.timestamp < 0) skip = Math.min(n, Math.round(-s.timestamp * rate));
      // 映像より遅れて始まる音声や途中の欠落は無音で埋め、再生位置と時刻を合わせる
      const p = packets && (await packets.next().catch(() => ({ done: true }))).value; let lost = 0;
      if (!p || (i === 1 && p.duration > (1.5 * n) / rate)) packets = null; // 1 対 1 に対応しないなら使わない
      else { first ??= p.timestamp; lost = p.timestamp - first - heard; if (i <= 2) base = lost; lost -= base + filled; }
      const gap = Math.max(s.timestamp - pos, lost);
      if (gap > 0.05) { rs.push(new Float32Array(Math.round(gap * rate))); pos += gap; if (i) filled += gap; }
      rs.push(mix.subarray(skip)); pos += (n - skip) / rate; heard += n / rate; i++; s.close();
      onProgress(Math.min(1, pos / total));
    }
    rs?.flush();
    return pcm.done();
  } finally { input.dispose?.(); }
}

async function whole(file) {
  const ctx = new OfflineAudioContext(1, 1, RATE), d = await ctx.decodeAudioData(await file.arrayBuffer());
  const pcm = new Pcm(d.length), N = 1 << 16, ch = d.numberOfChannels;
  for (let o = 0; o < d.length; o += N) {
    const n = Math.min(N, d.length - o), mix = new Float32Array(n), p = new Float32Array(n);
    for (let c = 0; c < ch; c++) { d.copyFromChannel(p, c, o); for (let i = 0; i < n; i++) mix[i] += p[i] / ch; }
    pcm.add(mix);
  }
  return pcm.done();
}

export async function decode(file, onProgress = () => {}) {
  if (!file.size) throw new Error("ファイルが空です。");
  let pcm = null;
  try { pcm = await stream(file, onProgress); } catch (e) { if (e.final || e.aborted) throw e; console.warn("逐次デコード不可。一括デコードに切り替えます:", e); }
  if (!pcm) { onProgress(null); try { pcm = await whole(file); } catch { throw new Error("この形式の音声は、このブラウザでは読み込めません。MP3・M4A・WAVに変換してお試しください。"); } }
  if (pcm.length < RATE / 10) throw new Error("音声が短すぎるか、中身が空です。");
  return pcm;
}
