// Runs practice sessions against a simulated camera: a 3D dartboard, darts and a hand, drawn to a canvas stream.
// Run: node tests/e2e.js [folder for screenshots]
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path');
const assert = require('assert'), V = require('../vision.js'), root = path.join(__dirname, '..'), shots = process.argv[2];
assert.deepEqual([[0, -103], [0, 0], [10, 0], [166, 0], [0, 180], [-50, 0], [0, 130]].map(p => { const s = V.scoreAt(...p); return s.n * s.m; }), [60, 50, 25, 12, 0, 11, 3]);

function fakeCamera(yaw) {
  const V = window.Vision, c = document.createElement('canvas'); c.width = 1080; c.height = 1920;
  const x = c.getContext('2d'), F = 1500, D = 900, cs = Math.cos(yaw), sn = Math.sin(yaw);
  // camera to the side of the board, looking at the bull. z = mm out from the board.
  const P = (X, Y, z = 0) => { const a = X * cs + z * sn, d = D + X * sn - z * cs; return [540 + F * a / d, 800 + F * Y / d]; };
  const poly = (pts, col) => { x.fillStyle = col; x.beginPath(); pts.forEach(p => x.lineTo(...P(...p))); x.fill(); };
  const base = document.createElement('canvas'); base.width = 1080; base.height = 1920;
  const pol = (r, a) => [r * Math.sin(a), -r * Math.cos(a)];
  x.fillStyle = '#8b8378'; x.fillRect(0, 0, 1080, 1920);
  const ring = (r0, r1, i, col) => { const a = (i * 18 - 9) * Math.PI / 180, s = [], t = []; for (let k = 0; k <= 6; k++) { s.push(pol(r0, a + k * Math.PI / 60)); t.unshift(pol(r1, a + k * Math.PI / 60)); } poly([...s, ...t], col); };
  for (let i = 0; i < 20; i++) { ring(0, 225, i, '#181818'); const [b, r] = i % 2 ? ['#d9cba6', '#1d6b45'] : ['#222', '#a5242c']; ring(0, 99, i, b); ring(99, 107, i, r); ring(107, 162, i, b); ring(162, 170, i, r); }
  for (const [r, col] of [[15.9, '#1d6b45'], [6.35, '#a5242c']]) poly(Array.from({ length: 40 }, (_, i) => pol(r, i * Math.PI / 20)), col);
  base.getContext('2d').drawImage(c, 0, 0);
  window.sim = { darts: [], hand: false, anchors: V.ANCHORS.map(p => { const q = P(...p); return [q[0] / 1080, q[1] / 1920]; }) };
  const seg = (d, a, b, w, col) => { const at = z => P(d[0] + z * .08, d[1] + z * -.06, z), p = at(a), q = at(b); x.strokeStyle = col; x.lineWidth = w; x.beginPath(); x.moveTo(...p); x.lineTo(...q); x.stroke(); };
  setInterval(() => {
    x.drawImage(base, 0, 0);
    for (const d of sim.darts) { seg(d, 0, 30, 4, '#c8c8c8'); seg(d, 30, 80, 11, '#8d8f94'); seg(d, 80, 115, 7, '#303236'); seg(d, 115, 150, 45, '#2f6fd0'); }
    if (sim.hand) { x.fillStyle = '#c99a7c'; x.fillRect(250 + Math.random() * 200, 500, 420, 1400); }
    x.fillStyle = '#fff'; for (let i = 0; i < 300; i++) { x.globalAlpha = .05; x.fillRect(Math.random() * 1080, Math.random() * 1920, 4, 4); } x.globalAlpha = 1;
  }, 60);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => c.captureStream(15) } });
}
(async () => {
  const srv = http.createServer((q, r) => { const f = path.join(root, q.url === '/' ? 'index.html' : path.basename(q.url)); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.setHeader('content-type', f.endsWith('js') ? 'text/javascript' : 'text/html'); r.end(fs.readFileSync(f)); });
  await new Promise(r => srv.listen(0, r));
  const b = await chromium.launch(), errs = [], url = `http://localhost:${srv.address().port}/`, KEY = 'darts-practice-1';
  const page = async (w, h) => { const c = await b.newContext({ viewport: { width: w, height: h } }), pg = await c.newPage(); await pg.route(/googleapis|gstatic/, r => r.abort()); pg.on('pageerror', e => errs.push(e.message)); return pg; };
  const cur = pg => pg.evaluate(k => JSON.parse(localStorage[k]).cur, KEY);
  const errsMm = []; let right = 0;

  async function camera(yaw, first) {
    const pg = await page(390, 780), shot = async n => shots && first && pg.screenshot({ path: `${shots}/${n}.png` });
    await pg.goto(url); await pg.fill('#target', '20'); await pg.click('#start');
    await pg.evaluate(fakeCamera, yaw);
    await pg.click('#cam'); await pg.waitForSelector('#calbar:not([hidden])'); await pg.waitForTimeout(500);
    const box = await pg.locator('#cv').boundingBox(), bar = await pg.evaluate(() => calbar.offsetHeight);
    const k = Math.min(box.width / 1080, (box.height - bar) / 1920), ox = (box.width - 1080 * k) / 2, oy = (box.height - bar - 1920 * k) / 2;
    const want = await pg.evaluate(() => sim.anchors), have = await pg.evaluate(k => JSON.parse(localStorage[k]).pts, KEY);
    for (let i = 0; i < 4; i++) { // real drags
      const at = p => [box.x + ox + p[0] * 1080 * k, box.y + oy + p[1] * 1920 * k];
      await pg.mouse.move(...at(have[i])); await pg.mouse.down(); await pg.mouse.move(...at(want[i]), { steps: 4 });
      if (i === 1) { await pg.waitForTimeout(250); await shot('2-align'); }
      await pg.mouse.up();
    }
    await pg.click('#caldone');
    await pg.waitForFunction(() => /throw/.test(msg.textContent), null, { timeout: 8000 });
    const visits = {
      0.75: [[[5, -103], [-6, -60], [60, 40]], [[2, 1], [-130, 8], [38, 118]], [[-70, -75], [100, -20]]],
      '-0.6': [[[-4, -104], [8, -130], [-60, 60]], [[100, -20], [-130, 8], [38, 118]], [[-70, -75], [3, -2]]],
      0.35: [[[5, -103], [-6, -60], [100, -20]], [[2, 1], [-130, 8], [38, 118]], [[60, 40], [-103, 4]]],
    }[yaw];
    let total = 0;
    for (const [vi, v] of visits.entries()) {
      for (const d of v) {
        await pg.evaluate(d => sim.darts.push(d), d); total++;
        await pg.waitForFunction(([k, n]) => JSON.parse(localStorage[k]).cur.darts.length >= n, [KEY, total], { timeout: 6000 });
        const g = (await cur(pg)).darts[total - 1], w = V.scoreAt(...d), mm = Math.hypot(g.x - d[0], g.y - d[1]);
        errsMm.push(mm); if (g.n === w.n && g.m === w.m) right++; else console.log('  wrong bed: yaw', yaw, d, w, g);
      }
      if (!vi) await shot('3-watching');
      await pg.evaluate(() => { sim.hand = true; }); await pg.waitForTimeout(900);
      await pg.evaluate(() => { sim.darts = []; }); await pg.waitForTimeout(300);
      await pg.evaluate(() => { sim.hand = false; });
      await pg.waitForFunction(([k, n]) => JSON.parse(localStorage[k]).visit === n, [KEY, vi + 1], { timeout: 8000 });
    }
    assert.equal((await cur(pg)).darts.length, 9); // the third visit's unseen dart counts as a miss
    await pg.click('#swap'); await shot('4-map'); await pg.click('#finish');
    await shot('5-result');
    if (shots && first) await pg.screenshot({ path: shots + '/6-result-full.png', fullPage: true });
    assert.match(await pg.textContent('#rscore'), /22%.*2 of 9 hit/);
  }

  async function byHand() {
    const pg = await page(360, 640); await pg.goto(url);
    await pg.fill('#target', '21'); await pg.click('#start'); assert.match(await pg.textContent('#bad'), /1 to 20/);
    await pg.fill('#target', 'bull'); assert.equal(await pg.locator('#aims button').count(), 2);
    await pg.fill('#target', '20'); await pg.click('[data-a="triple"]'); if (shots) await pg.screenshot({ path: shots + '/1-setup.png' });
    await pg.click('#start');
    const tap = async (x, y) => { const p = await pg.evaluate(([x, y]) => { const q = new DOMPoint(x, y).matrixTransform(art.firstChild.getScreenCTM()); return [q.x, q.y]; }, [x, y]); await pg.mouse.click(...p); };
    const score = () => pg.textContent('#score');
    await tap(0, -103); await tap(20, -103); await tap(20, -60); assert.match(await score(), /33%.*1 of 3 hit/);
    await tap(20, -130); assert.equal(await pg.locator('#slots button:enabled').count(), 1);
    await pg.click('#slots button'); await tap(0, -103); assert.match(await score(), /50%.*2 of 4/); // corrected
    await pg.click('#miss'); assert.match(await score(), /2 of 5/); await pg.click('#undo'); assert.match(await score(), /2 of 4/);
    assert.match(await pg.textContent('#hint'), /right/);
    await pg.reload(); assert.match(await score(), /2 of 4/);
    if (shots) { await pg.setViewportSize({ width: 780, height: 360 }); await pg.screenshot({ path: shots + '/7-land.png' }); await pg.setViewportSize({ width: 360, height: 640 }); }
    await pg.click('#finish'); await pg.click('#home'); assert.equal(await pg.locator('#past .sess').count(), 1);
    assert(await pg.evaluate(() => document.documentElement.scrollWidth <= 360));
    await pg.click('#past .sess'); await pg.click('#del'); await pg.click('#del'); assert.equal(await pg.locator('#past .sess').count(), 0);
  }
  // Independent parts, run side by side.
  const res = await Promise.allSettled([camera(.75, true), camera(-.6), camera(.35), byHand()]);
  await b.close(); srv.close();
  const bad = res.filter(r => r.status === 'rejected'); bad.forEach(r => console.error(r.reason));
  errsMm.sort((a, b) => a - b);
  console.log(`simulated darts: ${right}/${errsMm.length} in the right bed; error median ${errsMm[errsMm.length >> 1]?.toFixed(1)} mm, worst ${errsMm.at(-1)?.toFixed(1)} mm`);
  assert.deepEqual(errs, []); assert(!bad.length && right === errsMm.length);
})().catch(e => { console.error(e); process.exit(1); });
