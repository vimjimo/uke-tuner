// 端對端測試：node e2e.js   (需要 Google Chrome；Node 20 會自動加 --experimental-websocket)
// 以 Chrome 假麥克風 (--use-file-for-fake-audio-capture) 餵合成音檔，驗證整頁行為：
// 偵測→顯示、開始/停止、播參考音暫停偵測、切到背景釋放麥克風、烏克 sticky 目標、Low-G、網址同步。
if (typeof WebSocket === 'undefined' && !process.execArgv.includes('--experimental-websocket')) {
  const r = require('child_process').spawnSync(process.execPath, ['--experimental-websocket', '--no-warnings', __filename], { stdio: 'inherit' });
  process.exit(r.status);
}
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), { spawn } = require('child_process');
const CHROME = process.env.CHROME || ['google-chrome', 'chromium', 'chromium-browser'].find(c =>
  require('child_process').spawnSync('which', [c]).status === 0);
if (process.env.SKIP_E2E === '1') { console.log('SKIP_E2E=1：明確略過端對端測試'); process.exit(0); }
// 找不到 Chrome 一律失敗 (避免 CI 在沒跑任何測試時顯示通過)；要略過請明確設 SKIP_E2E=1
if (!CHROME || (process.env.CHROME && !fs.existsSync(CHROME))) {
  console.log(`✗ 找不到 Chrome${CHROME ? '：' + CHROME : ''} (可設 CHROME=路徑，或 SKIP_E2E=1 明確略過)`); process.exit(1);
}
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tuner-e2e-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- 合成音檔 (16-bit mono 48k) ----
function wav(name, secs, fn) {
  const sr = 48000, n = Math.round(sr * secs), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  const st = { ph: 0 };
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, fn(i / sr, st, sr))) * 32767), 44 + i * 2);
  const p = path.join(TMP, name); fs.writeFileSync(p, b); return p;
}
let rs = 7; const rnd = () => (rs = (rs * 16807) % 2147483647) / 2147483647;
const W = {
  // 卡林巴 A4 偏低 20 音分 (含 5.4 倍非諧波泛音)
  kalA4: wav('kalA4.wav', 2, t => { const f = 440 * 2 ** (-20 / 1200);
    return 0.4 * Math.exp(-3 * t) * (Math.sin(2 * Math.PI * f * t) + .25 * Math.exp(-20 * t) * Math.sin(2 * Math.PI * f * 5.4 * t)); }),
  // 烏克 G 弦持續轉緊 392→425 Hz (越過 G-A 中點)，每 0.4 秒一段強雜訊造成偶發漏判
  glide: wav('glide.wav', 3.5, (t, st, sr) => { const f = 392 * (425 / 392) ** Math.min(1, t / 2.5); st.ph += 2 * Math.PI * f / sr;
    return 0.25 * (Math.sin(st.ph) + .4 * Math.sin(2 * st.ph)) + ((t % 0.4) < 0.04 ? 0.6 * (rnd() * 2 - 1) : 0); }),
  // Low-G 第 4 弦 G3 偏低 15 音分
  g3: wav('g3.wav', 2, t => { const f = 196 * 2 ** (-15 / 1200);
    return 0.25 * Math.exp(-1.2 * t) * (Math.sin(2 * Math.PI * f * t) + .5 * Math.sin(4 * Math.PI * f * t)); }),
};

// ---- 靜態伺服器 ----
const server = http.createServer((req, res) => {
  const p = path.join(__dirname, decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  if (!p.startsWith(__dirname) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': p.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain', 'Cache-Control': 'no-store' });
  fs.createReadStream(p).pipe(res);
});

// ---- Chrome + CDP ----
// 輪詢直到 check() 回傳真值，逾時丟錯 (取代固定 sleep，慢機器不會 flaky)
async function waitFor(check, what, timeout = 10000) {
  const t0 = Date.now();
  for (;;) { const v = await check(); if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error('等待逾時：' + what); await sleep(100); }
}
// 斷言用：在期限內等到條件成立 → true，逾時 → false (逾時本身就是斷言失敗，不會被吞掉)
const until = (check, timeout = 5000) => waitFor(check, '', timeout).then(() => true, () => false);
// 結束整個 Chrome 程序樹，確認真的結束後才回傳 (否則暫存 profile 刪不掉)
async function killTree(ch) {
  const exited = new Promise(r => ch.once('exit', r));
  if (ch.exitCode !== null || ch.signalCode !== null) return;
  if (process.platform === 'win32') require('child_process').spawnSync('taskkill', ['/pid', String(ch.pid), '/T', '/F']);
  else { try { process.kill(-ch.pid, 'SIGTERM'); } catch (e) { ch.kill('SIGTERM'); } }
  if (await Promise.race([exited.then(() => true), sleep(5000).then(() => false)])) return;
  try { process.kill(process.platform === 'win32' ? ch.pid : -ch.pid, 'SIGKILL'); } catch (e) { ch.kill('SIGKILL'); }
  await Promise.race([exited, sleep(5000)]);
}
async function withPage(audioFile, fn) {
  const prof = fs.mkdtempSync(path.join(TMP, 'prof-'));
  // 偵錯埠 0 = 由 Chrome 自選空閒埠，再從 DevToolsActivePort 檔讀出 (可平行執行、不怕埠被占用)
  const ch = spawn(CHROME, ['--headless=new', '--no-sandbox', `--user-data-dir=${prof}`, '--remote-debugging-port=0',
    '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${audioFile}`, 'about:blank'], { stdio: 'ignore', detached: true });   // 自成程序群組，結束時連子程序一起關
  try {
    const portFile = path.join(prof, 'DevToolsActivePort');
    const dbg = await waitFor(() => fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').split('\n')[0].trim(), 'Chrome 啟動');
    const list = await waitFor(async () => { try { return await (await fetch(`http://127.0.0.1:${dbg}/json`)).json(); } catch (e) { return null; } }, 'CDP');
    const ws = new WebSocket(list.find(t => t.type === 'page').webSocketDebuggerUrl);
    let id = 0; const pend = {}, errs = [];
    ws.onmessage = e => { const m = JSON.parse(e.data);
      if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      if (pend[m.id]) { pend[m.id](m.result); delete pend[m.id]; } };
    await new Promise(r => ws.onopen = r);
    const send = (method, params = {}) => new Promise(r => { pend[++id] = r; ws.send(JSON.stringify({ id, method, params })); });
    await send('Runtime.enable'); await send('Page.enable');
    // 攔截 getUserMedia 以檢查麥克風軌狀態
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__tracks=[];const __g=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia=async c=>{const s=await __g(c);window.__tracks.push(...s.getAudioTracks());return s;};` });
    const ev = async x => (await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true })).result.value;
    const ready = () => waitFor(() => ev(`document.readyState === "complete" && !!document.getElementById("inst") && !!document.title`), '頁面載入');
    const go = async url => { await send('Page.navigate', { url: `http://localhost:${server.address().port}${url}` }); await sleep(100); await ready(); };
    // 按開始後等到畫面出現偵測結果 (音分或「差很多」提示)
    const started = () => waitFor(() => ev(`/音分|差很多/.test(document.getElementById("cents").textContent + document.getElementById("status").textContent)`), '開始偵測');
    await fn({ ev, go, send, ready, started });
    ws.close();
    return errs;
  } finally { await killTree(ch); await sleep(300); }
}
const txt = id => `document.getElementById("${id}").textContent`;
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => { console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : '  → ' + detail}`); cond ? pass++ : fail++; };

(async () => {
  await new Promise(r => server.listen(0, r));
  try {
    console.log('--- 卡林巴：偵測、播參考音、停止、背景 ---');
    let errs = await withPage(W.kalA4, async ({ ev, go, started }) => {
      await go('/?i=kalimba17');
      await ev(`document.getElementById("start").click()`); await started();
      const conv = await until(() => ev(`/目標 440\\.0 Hz\\s+-(19|20|21) 音分/.test(${txt('cents')})`));
      const c = await ev(txt('cents')), s = await ev(txt('status'));
      ok('A4 偏低 20 音分', conv, c);
      ok('提示往琴橋敲', s.includes('往琴橋'), s);
      await ev(`document.querySelectorAll(".tine")[5].click()`);
      ok('播參考音時暫停偵測', await until(() => ev(`${txt('cents')}.includes("播放標準音")`), 3000), await ev(txt('cents')));
      await ev(`document.getElementById("start").click()`);
      ok('停止後釋放麥克風', await until(() => ev(`__tracks.length>0 && __tracks.every(t=>t.readyState==="ended")`), 3000),
        await ev(`__tracks.map(t=>t.readyState)+""`));
      await ev(`document.getElementById("start").click()`);
      await waitFor(() => ev(`__tracks.some(t=>t.readyState==="live")`), '重新開始');
      await ev(`Object.defineProperty(document,"hidden",{configurable:true,get:()=>true});document.dispatchEvent(new Event("visibilitychange"))`);
      ok('切到背景自動停止', await until(() => ev(`__tracks.every(t=>t.readyState==="ended") && ${txt('start')} === "開始調音"`), 3000));
    });
    ok('卡林巴頁無 JS 例外', errs.length === 0, errs.join('; '));

    console.log('--- 烏克：轉過頭越過鄰弦中點，含偶發漏判 ---');
    errs = await withPage(W.glide, async ({ ev, go }) => {
      await go('/?i=uke');   // 這段刻意依時間取樣 (音檔本身是時間序列)，只等記錄結束
      await ev(`window.__log=[];document.getElementById("start").click();const t0=performance.now();const iv=setInterval(()=>{
        window.__log.push([performance.now()-t0, document.getElementById("note").textContent, document.getElementById("status").textContent]);
        if(performance.now()-t0>3400)clearInterval(iv);},20)`);
      await waitFor(() => ev('window.__log.length > 0 && window.__log[window.__log.length-1][0] > 3400'), '記錄完成', 15000);
      const after = (await ev('window.__log')).filter(x => x[0] > 2400);   // 已過 +100 音分
      const wrong = after.filter(([, n, s]) => !(n.startsWith('g') && s.startsWith('太高')));
      ok(`過中點後全程顯示 G4「太高」(${after.length} 幀)`, after.length > 20 && wrong.length === 0, JSON.stringify(wrong.slice(0, 3)));
    });
    ok('烏克頁無 JS 例外', errs.length === 0, errs.join('; '));

    console.log('--- Low-G 與網址同步 ---');
    errs = await withPage(W.g3, async ({ ev, go, send, ready, started }) => {
      await go('/?i=ukeLowG');
      await ev(`document.getElementById("start").click()`); await started();
      const conv = await until(() => ev(`${txt('note')}.includes("G3") && /-1[3-7] 音分/.test(${txt('cents')})`));
      ok('Low-G 認出 G3', conv, await ev(txt('note')) + ' ' + await ev(txt('cents')));
      await go('/?i=uke');
      await ev(`document.getElementById("start").click()`); await started();
      ok('High-G 收到 G3 → 提示差很多', (await ev(txt('status'))).startsWith('差很多'), await ev(txt('status')));
      await ev(`{const s=document.getElementById("inst");s.value="ukeLowG";s.dispatchEvent(new Event("change"))}`);
      ok('切換樂器同步網址', (await ev('location.search')) === '?i=ukeLowG', await ev('location.search'));
      await send('Page.reload'); await sleep(100); await ready();
      ok('重新整理後保持 Low-G', (await ev('document.getElementById("inst").value')) === 'ukeLowG');
    });
    ok('Low-G 頁無 JS 例外', errs.length === 0, errs.join('; '));
  } catch (e) { fail++; console.log('✗ 情境中斷：' + e.message);
  } finally {
    server.close();
    try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { console.log('(暫存目錄未能刪除：' + TMP + ')'); }
  }
  console.log(`===== ${pass} 通過 / ${fail} 失敗 =====`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('✗ 端對端測試中斷：' + e.message); process.exit(1); });
