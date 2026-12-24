// Dart detection. Works on small greyscale frames; knows nothing about the page or the game.
// Board coordinates are millimetres from the bull: x to the right, y down.
(function (root) {
  const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  const R = { bull: 6.35, outer: 15.9, t0: 99, t1: 107, d0: 162, d1: 170 };
  // The four calibration points: outer edge of the double ring at 20, 6, 3 and 11.
  const ANCHORS = [[0, -170], [170, 0], [0, 170], [-170, 0]];

  function scoreAt(x, y) {
    const r = Math.hypot(x, y);
    if (r <= R.bull) return { n: 25, m: 2 };
    if (r <= R.outer) return { n: 25, m: 1 };
    if (r > R.d1) return { n: 0, m: 0 };
    const a = (Math.atan2(x, -y) * 180 / Math.PI + 369) % 360;
    return { n: ORDER[Math.floor(a / 18)], m: r >= R.d0 ? 2 : r >= R.t0 && r <= R.t1 ? 3 : 1 };
  }

  // 3x3 homography (row major) taking the 4 src points to the 4 dst points.
  function homography(src, dst) {
    const A = [];
    src.forEach(([x, y], i) => {
      const [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    });
    for (let c = 0; c < 8; c++) {
      let p = c;
      for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      if (Math.abs(A[p][c]) < 1e-9) return null;
      [A[c], A[p]] = [A[p], A[c]];
      for (let r = 0; r < 8; r++) if (r !== c) {
        const f = A[r][c] / A[c][c];
        for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
      }
    }
    return [...A.map((row, i) => row[8] / row[i]), 1];
  }
  function apply(h, x, y) {
    const w = h[6] * x + h[7] * y + h[8];
    return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
  }

  // Where a point `up` mm out from the board surface lands in the image.
  // Needs a rough focal length; phone main cameras are close enough to one value.
  function lift(h, cam) {
    const col = i => {
      const c = h[6 + i];
      return [(h[i] - cam.cx * c) / cam.f, (h[3 + i] - cam.cy * c) / cam.f, c];
    };
    const len = v => Math.hypot(...v);
    let a = col(0), b = col(1), t = col(2);
    const s = (t[2] < 0 ? -1 : 1) / Math.sqrt(len(a) * len(b));
    [a, b, t] = [a, b, t].map(v => v.map(q => q * s));
    const n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    return (x, y, up) => {
      const p = [0, 1, 2].map(i => a[i] * x + b[i] * y + t[i] - n[i] * up);
      return [cam.cx + cam.f * p[0] / p[2], cam.cy + cam.f * p[1] / p[2]];
    };
  }

  function smooth(g, w, h) {
    const o = new Float32Array(g);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      o[i] = (g[i - w - 1] + g[i - w] + g[i - w + 1] + g[i - 1] + g[i] + g[i + 1] + g[i + w - 1] + g[i + w] + g[i + w + 1]) / 9;
    }
    return o;
  }

  const THR = 20, STILL = 4;

  class Watcher {
    // toImage: board mm -> frame px. cam: {f, cx, cy} in frame px.
    constructor(w, h, toImage, cam) {
      Object.assign(this, { w, h, cam });
      this.toBoard = homography(ANCHORS.map(p => apply(toImage, ...p)), ANCHORS);
      this.lift = lift(toImage, cam);
      const l = apply(toImage, -170, 0), r = apply(toImage, 170, 0);
      const u = apply(toImage, 0, -170), d = apply(toImage, 0, 170);
      this.ppm = (Math.hypot(l[0] - r[0], l[1] - r[1]) + Math.hypot(u[0] - d[0], u[1] - d[1])) / 680;
      this.reset();
    }
    // Take the next still view as it is; assume no darts are in the board.
    reset() { this.prev = this.ref = this.empty = null; this.still = this.inBoard = this.peak = 0; }

    compare(g, ref) {
      const { w, h } = this, ds = [];
      for (let i = 0; i < g.length; i += 37) ds.push(g[i] - ref[i]);
      ds.sort((a, b) => a - b);
      const mid = ds[ds.length >> 1], mask = new Uint8Array(w * h); // mid: overall exposure shift
      let n = 0;
      for (let i = 0; i < g.length; i++) if (Math.abs(g[i] - ref[i] - mid) > THR) { mask[i] = 1; n++; }
      return { mask, n, mid, frac: n / g.length };
    }

    // Largest group of changed pixels, joining gaps of a few pixels.
    blob(mask) {
      const { w, h } = this, seen = new Uint8Array(w * h);
      let best = [];
      for (let s = 0; s < mask.length; s++) {
        if (!mask[s] || seen[s]) continue;
        const q = [s]; seen[s] = 1;
        for (let k = 0; k < q.length; k++) {
          const x = q[k] % w, y = (q[k] / w) | 0;
          for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
            const X = x + dx, Y = y + dy, j = Y * w + X;
            if (X >= 0 && Y >= 0 && X < w && Y < h && mask[j] && !seen[j]) { seen[j] = 1; q.push(j); }
          }
        }
        if (q.length > best.length) best = q;
      }
      return best;
    }

    // The largest change is usually the flight. The shaft and point are thin and can be close to
    // the board's own colour, so look for them with a finer threshold along the line towards the board.
    dart(px, g, ref, mid, blue, refBlue) {
      const { w, h, ppm } = this;
      const mean = l => { let x = 0, y = 0; for (const i of l) { x += i % w; y += (i / w) | 0; } return [x / l.length, y / l.length]; };
      const c = mean(px), B = apply(this.toBoard, ...c), p = this.lift(...B, 0), q = this.lift(...B, 150);
      const reach = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (reach < 45 * ppm) return px; // looking almost straight on: nothing to follow
      let ux = (p[0] - q[0]) / reach, uy = (p[1] - q[1]) / reach, all = px;
      for (const [slope, pad] of [[.3, 5], [.04, 6]]) { // a wide cone first, then a narrow strip on the fitted line
        const bins = new Map();
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const i = y * w + x, a = (x - c[0]) * ux + (y - c[1]) * uy;
          if (a < 0 || a > reach * 1.25 || (Math.abs(g[i] - ref[i] - mid) < 8 && Math.abs(blue[i] - refBlue[i] - mid) < 11)) continue;
          if (Math.abs((y - c[1]) * ux - (x - c[0]) * uy) > pad * ppm + a * slope) continue;
          const k = Math.floor(a); bins.has(k) ? bins.get(k).push(i) : bins.set(k, [i]);
        }
        // Join neighbouring slices into runs; a run too short to be part of a dart is noise.
        const runs = [];
        for (const k of [...bins.keys()].sort((m, n) => m - n)) {
          const l = runs[runs.length - 1];
          if (l && k - l[1] <= 2) l[1] = k; else runs.push([k, k]);
        }
        const add = []; let end = 0;
        for (const [k0, k1] of runs) {
          if (k0 - end > 30 * ppm) break;
          if (k1 - k0 < 7 * ppm) continue;
          end = k1; for (let k = k0; k <= k1; k++) add.push(...(bins.get(k) || []));
        }
        all = [...new Set([...px, ...add])];
        if (add.length > 8) { // aim the strip at the far part of what was found
          const t = mean(add.filter(i => ((i % w) - c[0]) * ux + (((i / w) | 0) - c[1]) * uy > end * .6));
          const l = Math.hypot(t[0] - c[0], t[1] - c[1]);
          if (l > 5) { ux = (t[0] - c[0]) / l; uy = (t[1] - c[1]) / l; }
        }
      }
      return all;
    }

    // The end of the blob that is stuck in the board.
    tip(px) {
      const { w } = this, n = px.length;
      let mx = 0, my = 0, a = 0, b = 0, c = 0;
      for (const i of px) { mx += i % w; my += (i / w) | 0; }
      mx /= n; my /= n;
      for (const i of px) { const x = i % w - mx, y = ((i / w) | 0) - my; a += x * x; b += x * y; c += y * y; }
      const th = Math.atan2(2 * b, a - c) / 2;
      let ux = Math.cos(th), uy = Math.sin(th);
      const along = px.map(i => (i % w - mx) * ux + (((i / w) | 0) - my) * uy);
      let lo = Infinity, hi = -Infinity;
      for (const v of along) { if (v < lo) lo = v; if (v > hi) hi = v; }
      const len = hi - lo;
      if (len < 18 * this.ppm || n < 40 * this.ppm * this.ppm) return null;

      // A dart points out of the board, so the camera angle says which end is the flight...
      const B = apply(this.toBoard, mx, my), p = this.lift(B[0], B[1], 0), q = this.lift(B[0], B[1], 130);
      const out = (q[0] - p[0]) * ux + (q[1] - p[1]) * uy;
      let tipLow;
      if (Math.abs(out) > 30 * this.ppm) tipLow = out > 0;
      else { // ...and when looking almost straight on, the tip is the thinner end.
        let e0 = 0, e1 = 0;
        for (const v of along) { if (v < lo + len * .25) e0++; if (v > hi - len * .25) e1++; }
        tipLow = e0 < e1;
      }
      let x = 0, y = 0, k = 0;
      px.forEach((i, j) => {
        if (tipLow ? along[j] <= lo + 3 : along[j] >= hi - 3) { x += i % w; y += (i / w) | 0; k++; }
      });
      return apply(this.toBoard, x / k, y / k);
    }

    // One frame in (brightness, and blue for telling steel from cream); returns {state, event?, x?, y?}.
    // state: 'learning' | 'moving' | 'ready' | 'blocked'; event: 'dart' | 'clear' | 'fell'.
    feed(raw, rawBlue) {
      let g = smooth(raw, this.w, this.h); const prev = this.prev;
      this.prev = g;
      this.last = [...(this.last || []).slice(-2), [g, rawBlue]];
      if (!prev) return { state: 'learning' };
      let mv = 0, tot = 0;
      for (let i = 0; i < g.length; i += 5) { tot++; if (Math.abs(g[i] - prev[i]) > 15) mv++; }
      mv /= tot;
      this.peak = Math.max(this.peak, mv);
      if (mv > .0006) { this.still = 0; return { state: this.ref ? 'moving' : 'learning' }; }
      if (++this.still < STILL) return { state: this.ref ? 'moving' : 'learning' };
      // The view has been still for a few frames: average them to cut camera noise.
      const L = this.last, mean = j => { const o = new Float32Array(g.length); for (const f of L) for (let i = 0; i < o.length; i++) o[i] += f[j][i] / L.length; return o; };
      const blue = smooth(mean(1), this.w, this.h); g = mean(0);
      if (!this.ref) { this.ref = this.empty = g; this.refBlue = blue; this.peak = 0; return { state: 'ready' }; }

      const minPx = 40 * this.ppm * this.ppm;
      const d = this.compare(g, this.ref);
      if (d.n < minPx) { // nothing new: follow slow light changes
        const f = this.inBoard ? [this.ref] : [this.ref, this.empty];
        this.refBlue = blue;
        for (const a of new Set(f)) for (let i = 0; i < a.length; i++) a[i] += (g[i] - a[i]) * .05;
        return { state: 'ready' };
      }
      if (this.inBoard && this.blob(this.compare(g, this.empty).mask).length < minPx) {
        const hand = this.peak > .02;
        this.ref = this.empty = g; this.refBlue = blue; this.inBoard = 0; this.peak = 0;
        return { state: 'ready', event: hand ? 'clear' : 'fell' };
      }
      if (d.frac > .12) return { state: 'blocked' };
      let px = this.blob(d.mask);
      if (px.length < minPx) return { state: 'ready' };
      if (px.length > 7000 * this.ppm * this.ppm) return { state: 'blocked' }; // far bigger than a dart
      let now = 0, was = 0;
      for (const i of px) { now += Math.abs(g[i] - this.empty[i]); was += Math.abs(this.ref[i] - this.empty[i]); }
      const removed = this.inBoard && now < was * .4;
      if (!removed) px = this.dart(px, g, this.ref, d.mid, blue, this.refBlue);
      const p = removed ? null : this.tip(px);
      this.ref = g; this.refBlue = blue;
      if (removed) return { state: 'ready' };
      if (!p) return { state: 'ready' };
      this.inBoard++; this.peak = 0;
      return { state: 'ready', event: 'dart', x: p[0], y: p[1] };
    }
  }

  const api = { ORDER, R, ANCHORS, scoreAt, homography, apply, lift, Watcher };
  if (typeof module !== 'undefined') module.exports = api; else root.Vision = api;
})(this);
