// 調音器回歸測試：node test.js
// 從部署的 index.html 抽出實際程式碼 (detectPitch、pickTarget、INSTRUMENTS 設定)，用合成訊號驗證
const fs = require('fs');
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
// 從 marker 之後第一個 open 字元起，依大括號/中括號平衡抽出一段原始碼。
// 平衡計數不懂字串/註解 → 每段都用已知內容驗證抽取完整，避免抽錯而「假通過」
function extract(marker, open, close, mustInclude) {
  const start = html.indexOf(marker);
  if (start < 0) { console.log(`✗ 找不到 ${marker}`); process.exit(1); }
  let depth = 0, end = -1;
  for (let i = html.indexOf(open, start); i < html.length; i++) {
    if (html[i] === open) depth++;
    if (html[i] === close) { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  const src = html.slice(start, end);
  if (end < 0 || !mustInclude.every(m => src.includes(m))) { console.log(`✗ ${marker} 抽取不完整`); process.exit(1); }
  return src;
}
let lastRms = 0;   // detectPitch 會寫入的外部變數 (頁面中供音量條使用)
const detectPitch = eval('(' + extract('function detectPitch', '{', '}', ['return p.f;']) + ')');
const pickTarget = eval('(' + extract('function pickTarget', '{', '}', ['return { target: near, held: false };']) + ')');
const UKE_TIPS = '', COMMON_HINT = '';   // INSTRUMENTS 內引用的字串常數
const INSTRUMENTS = eval('(' + extract('const INSTRUMENTS', '{', '}', ['kalimba17', 'ukeLowG']).replace(/^const INSTRUMENTS\s*=\s*/, '') + ')');

// 固定種子的亂數 (mulberry32)：雜訊可重現，失敗能重播
let seed = 12345;
Math.random = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

function synth(freq, sr, harmonics, noise = 0, len = 4096) {
  const buf = new Float32Array(len);
  for (let i = 0; i < buf.length; i++) {
    let v = 0;
    for (const [m, a] of harmonics) v += a * Math.sin(2 * Math.PI * freq * m * i / sr);
    buf[i] = 0.3 * v + noise * (Math.random() * 2 - 1);
  }
  return buf;
}
const cents = (f, t) => 1200 * Math.log2(f / t);
// 直接用 index.html 的 INSTRUMENTS 設定呼叫，設定改了測試自動跟著改
const call = key => { const I = INSTRUMENTS[key]; return (b, sr) => detectPitch(b, sr, I.fmin, I.fmax, I.refine, I.octaveGuard); };
const UKE = call('uke'), UKEL = call('ukeLowG'), KAL = call('kalimba17');
const FFT = { uke: INSTRUMENTS.uke.fft, kal: INSTRUMENTS.kalimba17.fft };
const STRINGS = [["g", 392.00], ["C", 261.63], ["E", 329.63], ["A", 440.00]];
let pass = 0, fail = 0;
const T = (name, got, expect, tol) => {
  const err = got ? cents(got, expect) : NaN;
  const ok = got && Math.abs(err) <= tol;
  console.log(`${ok ? '✓' : '✗'} ${name}: ${got?.toFixed(2)} Hz (${err.toFixed(2)} 音分)`);
  ok ? pass++ : fail++;
};

for (const sr of [48000, 44100]) {
  console.log(`--- 取樣率 ${sr} ---`);
  for (const [n, f] of STRINGS) {
    T(`${n} 純正弦`, UKE(synth(f, sr, [[1,1]], 0, FFT.uke), sr), f, 1);
    T(`${n} 撥弦音色`, UKE(synth(f, sr, [[1,1],[2,.5],[3,.3],[4,.15]], .01, FFT.uke), sr), f, 2);
    T(`${n} 強泛音陷阱`, UKE(synth(f, sr, [[1,.6],[2,1],[3,.3]], .005, FFT.uke), sr), f, 3);
    T(`${n} 弱基頻`, UKE(synth(f, sr, [[1,.2],[2,1],[3,.6],[4,.3]], .01, FFT.uke), sr), f, 3);
    T(`${n} 極弱基頻 (0.1)`, UKE(synth(f, sr, [[1,.1],[2,1],[3,.5]], .005, FFT.uke), sr), f, 3);
  }
}
// ---- 卡林巴 17 音 (200–1500 Hz 偵測範圍) ----
const KALIMBA = [["D6",1174.66],["B5",987.77],["G5",783.99],["E5",659.25],["C5",523.25],["A4",440.00],
  ["F4",349.23],["D4",293.66],["C4",261.63],["E4",329.63],["G4",392.00],["B4",493.88],["D5",587.33],
  ["F5",698.46],["A5",880.00],["C6",1046.50],["E6",1318.51]];
// 彈片音色：基頻 + 非諧波泛音 (5.4 倍、6.3 倍) + 指數衰減
function tine(freq, sr, amp = 0.3, noise = 0.005) {
  const buf = new Float32Array(4096);
  for (let i = 0; i < buf.length; i++) {
    const t = i / sr, env = Math.exp(-t * 4);
    buf[i] = amp * env * (Math.sin(2*Math.PI*freq*t) + .25*Math.sin(2*Math.PI*freq*5.4*t) + .1*Math.sin(2*Math.PI*freq*6.3*t))
      + noise * (Math.random() * 2 - 1);
  }
  return buf;
}
for (const sr of [48000, 44100]) {
  console.log(`--- 卡林巴 取樣率 ${sr} ---`);
  for (const [n, f] of KALIMBA) {
    T(`${n} 彈片音色`, KAL(tine(f, sr), sr), f, 2);
    T(`${n} 小音量`, KAL(tine(f, sr, 0.012, 0.001), sr), f, 3);
    T(`${n} 強二倍泛音`, KAL(synth(f, sr, [[1,.6],[2,1],[3,.2]], .005), sr), f, 3);
    T(`${n} 偏低 20 音分`, KAL(tine(f * 2 ** (-20/1200), sr), sr), f * 2 ** (-20/1200), 2);
  }
}
// 「回傳 null 或正確」皆可接受 (調音器寧可不顯示也不能顯示錯的音)
const TN = (name, got, expect, tol) => {
  const ok = got === null || Math.abs(cents(got, expect)) <= tol;
  console.log(`${ok ? '✓' : '✗'} ${name}: ${got === null ? 'null' : got.toFixed(2) + ' Hz (' + cents(got, expect).toFixed(1) + ' 音分)'}`);
  ok ? pass++ : fail++;
};
const NULL = (name, got) => { const ok = got === null;
  console.log(`${ok ? '✓' : '✗'} ${name}: ${got === null ? 'null' : got.toFixed(2) + ' Hz'}`); ok ? pass++ : fail++; };

console.log('--- 卡林巴 實際情境 (48k) ---');
for (const [n, f] of [["C4",261.63],["A4",440],["C5",523.25],["E6",1318.51]]) {
  // 撥擊瞬間：前 5ms 強烈寬頻雜訊，之後才是琴聲
  const b = tine(f, 48000); for (let i = 0; i < 240; i++) b[i] += 0.5 * (Math.random() * 2 - 1);
  TN(`${n} 撥擊雜訊起音`, KAL(b, 48000), f, 5);
  // 起音延遲：視窗前 1/4 還沒有聲音
  const d = new Float32Array(4096); d.set(tine(f, 48000).subarray(0, 3072), 1024);
  TN(`${n} 延遲起音`, KAL(d, 48000), f, 5);
}
// 相鄰琴鍵共振：主音 + 0.3 倍的另一鍵
for (const [n, f, g] of [["C4+E4",261.63,329.63],["D4+C4",293.66,261.63],["G5+E5",783.99,659.25]]) {
  const a = tine(f, 48000), b = tine(g, 48000, 0.09, 0);
  for (let i = 0; i < a.length; i++) a[i] += b[i];
  T(`${n} 共振干擾`, KAL(a, 48000), f, 5);
}
NULL('60 Hz 電源嗡聲 (範圍外)', KAL(synth(60, 48000, [[1,1]]), 48000));
NULL('白雜訊', KAL(Float32Array.from({length: 4096}, () => 0.2 * (Math.random() * 2 - 1)), 48000));
NULL('靜音 (烏克)', UKE(new Float32Array(FFT.uke), 48000));

// ---- 烏克麗麗 實際情境 (8192 點，與 App 相同) ----
function pluck(freq, sr, h = [1, .5, .3, .15], amp = 0.2, decay = 1.5) {
  const b = new Float32Array(FFT.uke);
  for (let i = 0; i < b.length; i++) { const t = i / sr; let v = 0;
    h.forEach((a, k) => v += a * Math.sin(2 * Math.PI * freq * (k + 1) * t)); b[i] = amp * Math.exp(-decay * t) * v + .003 * (Math.random() * 2 - 1); }
  return b;
}
for (const sr of [48000, 44100]) {
  console.log(`--- 烏克 實際情境 ${sr} ---`);
  for (const [n, f] of STRINGS) {
    const b = pluck(f, sr); for (let i = 0; i < 300; i++) b[i] += 0.4 * (Math.random() * 2 - 1);
    T(`${n} 撥擊雜訊`, UKE(b, sr), f, 3);
    for (const dc of [-100, -45, 45]) T(`${n} 走音 ${dc} 音分`, UKE(pluck(f * 2 ** (dc / 1200), sr), sr), f * 2 ** (dc / 1200), 2);
    T(`${n} 小音量`, UKE(pluck(f, sr, [1, .5, .3], 0.01), sr), f, 3);
  }
  // 空弦共振：撥一弦，另一條空弦以 0.2 倍跟著響
  for (const [n, f, g] of [["C+E", 261.63, 329.63], ["E+g", 329.63, 392], ["A+E", 440, 329.63], ["g+C", 392, 261.63]]) {
    const a = pluck(f, sr), b = pluck(g, sr, [1, .5, .3], 0.04);
    for (let i = 0; i < a.length; i++) a[i] += b[i];
    T(`${n} 空弦共振`, UKE(a, sr), f, 3);
  }
}
NULL('靜音 (卡林巴)', KAL(new Float32Array(FFT.kal), 48000));
// ---- 設定契約：測試呼叫方式與 App 一致 ----
const C = (name, ok) => { console.log(`${ok ? '✓' : '✗'} ${name}`); ok ? pass++ : fail++; };
console.log('--- 設定契約 ---');
for (const k of ['uke', 'ukeLowG']) {
  const I = INSTRUMENTS[k];
  C(`${k}: refine 開、倍頻翻轉關 (烏克 C 弦基頻常弱於二倍頻)`, I.refine === true && !I.octaveGuard);
  C(`${k}: 偵測範圍涵蓋所有弦 ±300 音分`, I.notes.every(n => n.freq * 2 ** (-300/1200) >= I.fmin && n.freq * 2 ** (300/1200) <= I.fmax));
  C(`${k}: stickyCents < 相鄰弦最小間距`, (() => { const c = I.notes.map(n => 1200 * Math.log2(n.freq)).sort((a, b) => a - b);
    return c.slice(1).every((v, i) => v - c[i] > I.stickyCents); })());
}
C('kalimba17: 倍頻翻轉開、不使用 sticky (相鄰鍵僅 100 音分)', INSTRUMENTS.kalimba17.octaveGuard === true && !INSTRUMENTS.kalimba17.stickyCents);

// ---- Low-G 與 96 kHz ----
console.log('--- Low-G G3 / 96 kHz ---');
for (const sr of [44100, 48000, 96000]) {
  const len = FFT.uke, mk = (f, h, burst = 0) => { const b = new Float32Array(len);
    for (let i = 0; i < len; i++) { const t = i / sr; let v = 0; h.forEach((a, k) => v += a * Math.sin(2 * Math.PI * f * (k + 1) * t));
      b[i] = 0.2 * Math.exp(-1.5 * t) * v + .003 * (Math.random() * 2 - 1); }
    for (let i = 0; i < burst; i++) b[i] += 0.4 * (Math.random() * 2 - 1); return b; };
  T(`G3 撥弦 ${sr}`, UKEL(mk(196, [1, .5, .3]), sr), 196, 2);
  T(`G3 強二倍泛音 ${sr}`, UKEL(mk(196, [.4, 1, .3]), sr), 196, 3);
  T(`G3 走音 -80 ${sr}`, UKEL(mk(196 * 2 ** (-80/1200), [1, .5, .3]), sr), 196 * 2 ** (-80/1200), 2);
  TN(`G3 撥擊雜訊 ${sr}`, UKEL(mk(196, [1, .5, .3], Math.round(300 * sr / 48000)), sr), 196, 3);
  if (sr === 96000) for (const [n, f] of STRINGS) {
    T(`${n} 撥弦 96k`, UKE(mk(f, [1, .5, .3, .15]), sr), f, 2);
    TN(`${n} 撥擊雜訊 96k`, UKE(mk(f, [1, .5, .3], 600), sr), f, 3);
  }
}

// ---- 安全失敗：基頻弱到無法可靠判斷時，只能回 null 或正確，絕不能回二倍頻 ----
console.log('--- 極弱基頻 安全失敗 ---');
for (const db of [-30, -36, -40]) for (const [n, f] of STRINGS) {
  const a = 10 ** (db / 20);
  TN(`${n} 基頻 ${db} dB`, UKE(synth(f, 48000, [[1, a], [2, 1], [3, .5]], .003, FFT.uke), 48000), f, 3);
}

// ---- 多種子 + 隨機相位/各泛音不同衰減：每個 seed 都要「正確或 null」 ----
console.log('--- 多種子 撥弦 (隨機相位/衰減/撥擊雜訊) ---');
{ let bad = 0, nul = 0, tot = 0;
  for (let sd = 1; sd <= 8; sd++) { seed = sd * 7919;
    for (const [n, f0] of STRINGS) { const f = f0 * 2 ** ((Math.random() * 120 - 60) / 1200);
      const H = [1, .2 + Math.random() * .7, Math.random() * .5, Math.random() * .3].map(a => [a, Math.random() * 6.28, 1 + Math.random() * 4]);
      const b = new Float32Array(FFT.uke);
      for (let i = 0; i < b.length; i++) { const t = i / 48000; let v = 0;
        H.forEach(([a, ph, dc], k) => v += a * Math.exp(-dc * t) * Math.sin(2 * Math.PI * f * (k + 1) * t + ph));
        b[i] = 0.2 * v + .003 * (Math.random() * 2 - 1); }
      if (Math.random() < .5) for (let i = 0; i < 300; i++) b[i] += Math.random() * .5 * (Math.random() * 2 - 1);
      const g = UKE(b, 48000); tot++;
      if (g === null) nul++; else if (Math.abs(cents(g, f)) > 3) { bad++; console.log(`  ✗ seed ${sd} ${n}: ${g.toFixed(2)} vs ${f.toFixed(2)}`); } } }
  C(`多種子 ${tot} 組：0 判錯 (null ${nul})`, bad === 0); }

// ---- 回歸案例：撥擊雜訊把 YIN 帶到沒有聲音的頻率 (靠「峰值能量佔比」檢查擋下) ----
// 由蒙地卡羅 600 組找出的案例，產生方式與統計腳本完全相同 (同一個 mulberry32 序列)
console.log('--- 雜訊誤導回歸案例 ---');
for (const run of [22, 116, 149, 214]) {
  seed = run * 7919; const R = Math.random, S = [392, 261.63, 329.63, 440], sr = 48000;
  const f = S[Math.floor(R() * 4)] * 2 ** ((R() * 200 - 100) / 1200), amp = 0.01 + R() * 0.3;
  const h = [0.1 + R() * 0.9, R() * 0.8 + 0.2, R() * 0.5, R() * 0.3, R() * 0.2], ph = h.map(() => R() * 6.28);
  const b = new Float32Array(FFT.uke);
  for (let i = 0; i < b.length; i++) { const t = i / sr; let v = 0;
    h.forEach((a, k) => v += a * Math.sin(2 * Math.PI * f * (k + 1) * t + ph[k])); b[i] = amp * Math.exp(-1.5 * t) * v + 0.004 * (R() * 2 - 1); }
  if (R() < 0.3) for (let i = 0; i < 300; i++) b[i] += R() * 0.5 * (R() * 2 - 1);
  TN(`run ${run} (${f.toFixed(1)} Hz)`, UKE(b, sr), f, 3);
}

// ---- pickTarget：自動選弦與 sticky ----
console.log('--- pickTarget (自動選弦 / 聲音持續時沿用原弦) ---');
{ const N = INSTRUMENTS.uke.notes, S = INSTRUMENTS.uke.stickyCents, idx = note => N.findIndex(x => x.note === note);
  const P = (f, last) => { const r = pickTarget(f, N, last, S); return r.target.note + (r.held ? '(held)' : ''); };
  C('新撥 G4+20c → G4', P(392 * 2 ** (20/1200), -1) === 'G4');
  C('新撥 425 Hz (無歷史) → 最近的 A4', P(425, -1) === 'A4');
  C('G 持續中轉過頭到 425 Hz → 仍是 G4 (held)', P(425, idx('G4')) === 'G4(held)');
  C('G 持續中到 +160c (超過 sticky) → 換成 A4', P(392 * 2 ** (160/1200), idx('G4')) === 'A4');
  C('G 持續中改撥 A 弦 440 → A4', P(440, idx('G4')) === 'A4');
  C('G 持續中改撥 C 弦 → C4', P(261.63, idx('G4')) === 'C4');
  { const D = [{ note: 'X', freq: 300 }, { note: 'Y', freq: 300 }, { note: 'Z', freq: 400 }];
    const r = pickTarget(300 * 2 ** (10/1200), D, 1, 150);
    C('重複頻率：不產生假的 held', r.held === false && r.target.freq === 300); }
    C('卡林巴 (無 sticky) 不沿用', pickTarget(349.23, INSTRUMENTS.kalimba17.notes, 0, INSTRUMENTS.kalimba17.stickyCents).target.note === 'F4');
}
console.log(`===== ${pass} 通過 / ${fail} 失敗 =====`);
process.exit(fail ? 1 : 0);
