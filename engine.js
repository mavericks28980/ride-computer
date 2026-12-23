// Ride maths only: no screen, no GPS calls. Used by app.js and by tests/engine.test.js.
(function (root) {
  const R = 6371000, rad = Math.PI / 180;

  function metres(aLat, aLon, bLat, bLon) {
    const dLat = (bLat - aLat) * rad, dLon = (bLon - aLon) * rad;
    const h = Math.sin(dLat / 2) ** 2 +
      Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  // Effort (MET) by cycling speed in km/h, joined up smoothly between published bands.
  const EFFORT = [[0, 3], [9, 3.5], [15, 5.8], [17.5, 6.8], [21, 8], [24, 10], [28, 12], [34, 15.8]];
  function met(kmh) {
    for (let i = 1; i < EFFORT.length; i++) {
      const [x0, y0] = EFFORT[i - 1], [x1, y1] = EFFORT[i];
      if (kmh <= x1) return y0 + (y1 - y0) * (kmh - x0) / (x1 - x0);
    }
    return 15.8;
  }

  const MAX_ACCURACY = 35;  // metres: ignore vaguer fixes
  const MAX_SPEED = 28;     // m/s (100 km/h): faster than this is a GPS jump
  const MIN_MOVING = 0.8;   // m/s: slower than this counts as standing still

  class Ride {
    constructor(weightKg, now) {
      Object.assign(this, {
        weight: weightKg, startedAt: now, state: 'riding', banked: 0, resumedAt: now,
        distance: 0, moving: 0, kcal: 0, max: 0, speed: 0, track: [],
      });
      this.forget();
    }
    static restore(saved) {
      const r = Object.assign(Object.create(Ride.prototype), saved);
      r.forget();
      return r;
    }
    forget() { this.anchor = null; this.jumps = 0; this.recent = []; this.speed = 0; }

    elapsed(now) { // seconds, pauses left out
      return (this.banked + (this.state === 'riding' ? Math.max(0, now - this.resumedAt) : 0)) / 1000;
    }
    pause(now) {
      if (this.state !== 'riding') return;
      this.banked = this.elapsed(now) * 1000;
      this.state = 'paused';
      this.forget();
    }
    resume(now) {
      if (this.state !== 'paused') return;
      this.resumedAt = now;
      this.state = 'riding';
    }
    average() { return this.moving ? this.distance / this.moving : 0; }

    // fix: {lat, lon, acc, speed (m/s or null), t (ms)}
    add(fix) {
      if (this.state !== 'riding' || fix.t < this.resumedAt || fix.acc > MAX_ACCURACY) return;
      const a = this.anchor;
      if (!a) { this.setAnchor(fix); this.mark(fix); return; }
      const dt = (fix.t - a.t) / 1000;
      if (dt <= 0) return;
      const d = metres(a.lat, a.lon, fix.lat, fix.lon);
      const v = d / dt;
      if (v > MAX_SPEED) {
        // One wild fix is dropped. Several in a row mean the old point was the wrong one.
        if (++this.jumps >= 3) this.setAnchor(fix);
        return;
      }
      this.jumps = 0;
      const known = fix.speed != null && fix.speed >= 0;
      // Movement smaller than the GPS error is drift, so wait until it adds up.
      const moved = d >= Math.max(4, Math.min(fix.acc, 25) * 0.8);
      if (known) this.setSpeed(fix.speed);
      else if (moved) this.setSpeed(v);
      else if (dt > 4) this.setSpeed(0);
      if (!moved) return;

      this.distance += d;
      if (v >= MIN_MOVING) {
        this.moving += dt;
        this.kcal += met(v * 3.6) * this.weight * dt / 3600;
      }
      this.setAnchor(fix);
      this.mark(fix);
    }
    setAnchor(f) { this.anchor = { lat: f.lat, lon: f.lon, t: f.t }; this.jumps = 0; }
    setSpeed(v) {
      if (v < 0.5) v = 0;
      if (v > MAX_SPEED) return;
      this.recent.push(v);
      if (this.recent.length > 3) this.recent.shift();
      this.speed = v;
      // Top speed uses the middle of three readings so one spike cannot set it.
      if (this.recent.length === 3) this.max = Math.max(this.max, [...this.recent].sort((x, y) => x - y)[1]);
    }
    mark(f) { // track point: lat, lon, ride seconds, metres
      const last = this.track[this.track.length - 1];
      if (last && this.distance - last[3] < 10 && this.distance > last[3]) return;
      this.track.push([+f.lat.toFixed(5), +f.lon.toFixed(5), Math.round(this.elapsed(f.t)), Math.round(this.distance)]);
    }
  }

  // Seconds taken for each full unit (1000 m or 1609.344 m) of the track.
  function splits(track, unit) {
    const out = [];
    let next = unit, from = 0;
    for (let i = 1; i < track.length; i++) {
      const [, , t0, d0] = track[i - 1], [, , t1, d1] = track[i];
      while (d1 >= next && d1 > d0) {
        const t = t0 + (t1 - t0) * (next - d0) / (d1 - d0);
        out.push(t - from); from = t; next += unit;
      }
    }
    return out;
  }

  // Follows progress along a planned route: metres left, and metres away from the line.
  class RouteGuide {
    constructor(path) {
      this.path = path; this.cum = [0]; this.at = 0;
      for (let i = 1; i < path.length; i++) this.cum.push(this.cum[i - 1] + metres(...path[i - 1], ...path[i]));
      this.total = this.cum[this.cum.length - 1];
    }
    nearest(lat, lon, lo, hi) {
      let best = { off: Infinity, along: 0 };
      const kx = R * rad * Math.cos(lat * rad), ky = R * rad;
      for (let i = 1; i < this.path.length; i++) {
        if (this.cum[i] < lo || this.cum[i - 1] > hi) continue;
        const ax = (this.path[i - 1][1] - lon) * kx, ay = (this.path[i - 1][0] - lat) * ky;
        const dx = (this.path[i][1] - lon) * kx - ax, dy = (this.path[i][0] - lat) * ky - ay;
        const len = dx * dx + dy * dy;
        const k = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
        const off = Math.hypot(ax + k * dx, ay + k * dy);
        if (off < best.off) best = { off, along: this.cum[i - 1] + k * (this.cum[i] - this.cum[i - 1]) };
      }
      return best;
    }
    locate(lat, lon) {
      // Look near the last position first, so out-and-back routes do not jump ahead.
      let n = this.nearest(lat, lon, this.at - 200, this.at + 1000);
      if (n.off > 60) n = this.nearest(lat, lon, 0, Infinity);
      if (n.off <= 60) this.at = n.along;
      return { left: this.total - n.along, off: n.off };
    }
  }

  const api = { metres, met, Ride, splits, RouteGuide };
  if (typeof module !== 'undefined') module.exports = api; else root.Engine = api;
})(this);
