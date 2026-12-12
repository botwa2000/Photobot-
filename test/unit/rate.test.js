'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { RateMeter } = require('../../src/main/rate');

test('rate meter: steady 3 photos/s over the window', () => {
  const m = new RateMeter();
  const t0 = 1_000_000;
  for (let i = 0; i < 3 * 600; i++) m.tick(t0 + Math.round(i * (1000 / 3))); // 10 minutes
  const now = t0 + 600_000;
  const r = m.perSec(now);
  assert.ok(r > 2.8 && r < 3.2, `rate ${r}`);
  // 121,000 photos left at ~3/s is about 11 hours, not "less than 2 min".
  const hours = 121_000 / r / 3600;
  assert.ok(hours > 10 && hours < 12.5, `${hours} h`);
});

test('rate meter: says nothing until it has enough to go on', () => {
  const m = new RateMeter();
  const t0 = 5_000_000;
  for (let i = 0; i < 4; i++) m.tick(t0 + i * 300);
  assert.equal(m.perSec(t0 + 1500), 0, 'too few photos');
  for (let i = 0; i < 20; i++) m.tick(t0 + 1500 + i * 100);
  assert.equal(m.perSec(t0 + 3600), 0, 'too short a time');
});

test('rate meter: a pause lowers the rate, old work drops out of the window', () => {
  const m = new RateMeter({ windowMs: 60_000, minSpanMs: 10_000 });
  const t0 = 9_000_000;
  for (let i = 0; i < 60; i++) m.tick(t0 + i * 1000); // 1/s for a minute
  assert.ok(Math.abs(m.perSec(t0 + 60_000) - 1) < 0.1);
  // 30 s of nothing: the same work now spreads over the window.
  assert.ok(m.perSec(t0 + 90_000) < 0.6);
  m.reset();
  assert.equal(m.perSec(t0 + 90_000), 0);
});
