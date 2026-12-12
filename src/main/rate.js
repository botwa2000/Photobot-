'use strict';

/**
 * Measures a work rate (items per second) over a sliding time window, from timestamps
 * taken where the work happens. Used for "about 3 h left" estimates: the renderer must
 * not time progress messages itself, because a page in the background is throttled and
 * receives queued messages in a burst, which once made 8,745 of 129,741 photos read as
 * "less than 2 min left".
 */
class RateMeter {
  constructor({ windowMs = 5 * 60 * 1000, minSpanMs = 20 * 1000, minItems = 5 } = {}) {
    this.windowMs = windowMs;
    this.minSpanMs = minSpanMs;
    this.minItems = minItems;
    this.times = [];
  }

  reset() {
    this.times = [];
  }

  /** One item finished at time `t` (ms). */
  tick(t = Date.now()) {
    this.times.push(t);
    this.trim(t);
  }

  trim(now) {
    const from = now - this.windowMs;
    let i = 0;
    while (i < this.times.length && this.times[i] < from) i++;
    if (i) this.times.splice(0, i);
  }

  /** Items per second over the window, or 0 while there is too little to go on. */
  perSec(now = Date.now()) {
    this.trim(now);
    const n = this.times.length;
    if (n < this.minItems) return 0;
    const span = now - this.times[0];
    if (span < this.minSpanMs) return 0;
    return n / (span / 1000);
  }
}

module.exports = { RateMeter };
