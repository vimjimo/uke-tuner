// 調音器音高偵測回歸測試：node test.js
// 從部署的 index.html 抽出 detectPitch 實際程式碼，用合成訊號驗證
const fs = require('fs');
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
const start = html.indexOf('function detectPitch');
let depth = 0, end = start;
for (let i = html.indexOf('{', start); i < html.length; i++) {
  if (html[i] === '{') depth++;
  if (html[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
}
const detectPitch = eval('(' + html.slice(start, end) + ')');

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
console.log(detectPitch(new Float32Array(4096), 48000) === null ? "✓ 靜音→null" : "✗ 靜音誤判");
console.log(`===== ${pass} 通過 / ${fail} 失敗 =====`);
process.exit(fail ? 1 : 0);
