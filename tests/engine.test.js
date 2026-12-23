const test = require('node:test'), assert = require('node:assert');
const { Ride, RouteGuide, splits, metres } = require('../engine.js');
const LAT = 12.97, LON = 77.59, M = 1 / 111194.93; // degrees of latitude per metre
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);
let seed = 1; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647 - .5;
const fix = (m, s, o = {}) => ({ lat: LAT + m * M, lon: LON, acc: 5, speed: null, t: s * 1000, ...o });

test('steady hour at 20 km/h', () => {
  const r = new Ride(70, 0), v = 20 / 3.6;
  for (let s = 0; s <= 3600; s++) r.add(fix(v * s, s, { speed: v }));
  near(r.distance, 20000, 20); near(r.average() * 3.6, 20, .1); near(r.max * 3.6, 20, .1);
  near(r.kcal, 536, 15); assert.equal(r.elapsed(3600e3), 3600);
  const sp = splits(r.track, 1000); assert.ok(sp.length >= 19); near(sp[5], 180, 3);
});
test('noisy GPS stays within 4%', () => {
  const r = new Ride(70, 0), v = 6;
  for (let s = 0; s <= 1800; s++) r.add(fix(v * s + rnd() * 4, s, { lon: LON + rnd() * 4 * M, speed: v }));
  near(r.distance, 10800, 430);
});
test('standing still adds almost nothing', () => {
  const r = new Ride(70, 0);
  for (let s = 0; s <= 600; s++) r.add(fix(rnd() * 5, s, { lon: LON + rnd() * 5 * M, speed: 0.1, acc: 8 }));
  assert.ok(r.distance < 15, r.distance); assert.equal(r.speed, 0); assert.ok(r.kcal < 2);
});
test('pause leaves out time and distance', () => {
  const r = new Ride(70, 0);
  for (let s = 0; s <= 100; s++) r.add(fix(5 * s, s));
  r.pause(100e3);
  for (let s = 101; s <= 400; s++) r.add(fix(5 * s, s));
  near(r.elapsed(400e3), 100, 0); r.resume(400e3);
  for (let s = 401; s <= 500; s++) r.add(fix(5 * s, s));
  near(r.distance, 1000, 12); near(r.elapsed(500e3), 200, 0);
});
test('GPS jump and vague fixes ignored', () => {
  const r = new Ride(70, 0);
  for (let s = 0; s <= 100; s++) r.add(s === 50 ? fix(9000, s) : s === 60 ? fix(400, s, { acc: 200 }) : fix(5 * s, s));
  near(r.distance, 500, 6); assert.ok(r.max < 7);
});
test('signal gap is bridged', () => {
  const r = new Ride(70, 0);
  for (let s = 0; s <= 300; s++) if (s < 100 || s > 200) r.add(fix(5 * s, s));
  near(r.distance, 1500, 8);
});
test('saved ride restores', () => {
  const r = new Ride(70, 0);
  for (let s = 0; s <= 50; s++) r.add(fix(5 * s, s));
  r.pause(50e3); const b = Ride.restore(JSON.parse(JSON.stringify(r))); b.resume(90e3);
  near(b.elapsed(100e3), 60, 0); near(b.distance, 250, 6);
});
test('route: distance left, off route, out-and-back', () => {
  const g = new RouteGuide([[LAT, LON], [LAT + 5000 * M, LON], [LAT, LON]]);
  near(g.total, 10000, 1);
  near(g.locate(LAT + 1000 * M, LON).left, 9000, 2);
  near(g.locate(LAT + 1000 * M, LON + 200 * M).off, 195, 4);
  for (let m = 1000; m < 5000; m += 50) g.locate(LAT + m * M, LON);
  for (let m = 5000; m >= 3000; m -= 50) g.locate(LAT + m * M, LON);
  near(g.locate(LAT + 3000 * M, LON).left, 3000, 5);
});
