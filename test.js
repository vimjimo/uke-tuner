// 調音器音高偵測回歸測試：node test.js
// 從部署的 index.html 抽出 detectPitch 實際程式碼，用合成訊號驗證
const fs = require('fs');
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
const start = html.indexOf('function detectPitch');
if (start < 0) { console.log('✗ 找不到 detectPitch'); process.exit(1); }
let depth = 0, end = -1;
for (let i = html.indexOf('{', start); i < html.length; i++) {
  if (html[i] === '{') depth++;
  if (html[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
}
const src = html.slice(start, end);
// 大括號計數不懂字串/註解；用已知結尾驗證抽取完整，避免抽錯而「假通過」
if (end < 0 || !src.includes('return p.f;') || !/\}\s*$/.test(src)) { console.log('✗ detectPitch 抽取不完整'); process.exit(1); }
let lastRms = 0;   // detectPitch 會寫入的外部變數 (頁面中供音量條使用)
const detectPitch = eval('(' + src + ')');

// 固定種子的亂數 (mulberry32)：雜訊可重現，失敗能重播
let seed = 12345;
Math.random = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

function synth(freq, sr, harmonics, noise = 0) {
  const buf = new Float32Array(4096);
  for (let i = 0; i < buf.length; i++) {
    let v = 0;
    for (const [m, a] of harmonics) v += a * Math.sin(2 * Math.PI * freq * m * i / sr);
    buf[i] = 0.3 * v + noise * (Math.random() * 2 - 1);
  }
  return buf;
}
const cents = (f, t) => 1200 * Math.log2(f / t);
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
    T(`${n} 純正弦`, detectPitch(synth(f, sr, [[1,1]]), sr), f, 1);
    T(`${n} 撥弦音色`, detectPitch(synth(f, sr, [[1,1],[2,.5],[3,.3],[4,.15]], .01), sr), f, 2);
    T(`${n} 強泛音陷阱`, detectPitch(synth(f, sr, [[1,.6],[2,1],[3,.3]], .005), sr), f, 3);
    T(`${n} 弱基頻`, detectPitch(synth(f, sr, [[1,.2],[2,1],[3,.6],[4,.3]], .01), sr), f, 3);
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
    T(`${n} 彈片音色`, detectPitch(tine(f, sr), sr, 200, 1500, true), f, 2);
    T(`${n} 小音量`, detectPitch(tine(f, sr, 0.012, 0.001), sr, 200, 1500, true), f, 3);
    T(`${n} 強二倍泛音`, detectPitch(synth(f, sr, [[1,.6],[2,1],[3,.2]], .005), sr, 200, 1500, true), f, 3);
    T(`${n} 偏低 20 音分`, detectPitch(tine(f * 2 ** (-20/1200), sr), sr, 200, 1500, true), f * 2 ** (-20/1200), 2);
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
  TN(`${n} 撥擊雜訊起音`, detectPitch(b, 48000, 200, 1500, true), f, 5);
  // 起音延遲：視窗前 1/4 還沒有聲音
  const d = new Float32Array(4096); d.set(tine(f, 48000).subarray(0, 3072), 1024);
  TN(`${n} 延遲起音`, detectPitch(d, 48000, 200, 1500, true), f, 5);
}
// 相鄰琴鍵共振：主音 + 0.3 倍的另一鍵
for (const [n, f, g] of [["C4+E4",261.63,329.63],["D4+C4",293.66,261.63],["G5+E5",783.99,659.25]]) {
  const a = tine(f, 48000), b = tine(g, 48000, 0.09, 0);
  for (let i = 0; i < a.length; i++) a[i] += b[i];
  T(`${n} 共振干擾`, detectPitch(a, 48000, 200, 1500, true), f, 5);
}
NULL('60 Hz 電源嗡聲 (範圍外)', detectPitch(synth(60, 48000, [[1,1]]), 48000, 200, 1500, true));
NULL('白雜訊', detectPitch(Float32Array.from({length: 4096}, () => 0.2 * (Math.random() * 2 - 1)), 48000, 200, 1500, true));
NULL('靜音 (烏克)', detectPitch(new Float32Array(4096), 48000));
NULL('靜音 (卡林巴)', detectPitch(new Float32Array(4096), 48000, 200, 1500, true));
console.log(`===== ${pass} 通過 / ${fail} 失敗 =====`);
process.exit(fail ? 1 : 0);
