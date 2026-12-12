'use strict';
// Freeze watchdog. Records, with timestamps, whenever
//  - the main process's UI thread was blocked (a timer fired late) — while it is blocked,
//    Windows can't hand mouse clicks or key presses to the window, and
//  - the window's page stopped answering (its 1-second heartbeat stopped), with the
//    JavaScript call stack it was stuck in when Chromium can provide it.
// The records go to photobot.log and into the diagnostics report.
const TICK_MS = 200;
const MAIN_STALL_MS = 700;
const PAGE_SILENT_MS = 5000;

class Watchdog {
  constructor({ log, context, getWindow }) {
    this.log = log;
    this.context = context; // () => short string of what was going on
    this.getWindow = getWindow;
    this.events = [];
    this.lastAlive = 0;
    this.pageHung = false;
    this.worstMainMs = 0;
  }

  start() {
    let last = Date.now();
    this.timer = setInterval(() => {
      const now = Date.now();
      const late = now - last - TICK_MS;
      last = now;
      if (late > MAIN_STALL_MS) {
        this.worstMainMs = Math.max(this.worstMainMs, late);
        this.record(`main thread blocked for ${late} ms (clicks wait meanwhile) — ${this.context()}`);
      }
      this.checkPage(now);
    }, TICK_MS);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
  }

  record(text) {
    const line = `${new Date().toISOString()} ${text}`;
    this.events.push(line);
    if (this.events.length > 40) this.events.shift();
    this.log(text);
  }

  /** The page sends this every second while its JavaScript thread is free. */
  alive() {
    const now = Date.now();
    if (this.pageHung) {
      this.pageHung = false;
      this.record(`window answering again after ${Math.round((now - this.lastAlive) / 1000)} s`);
    }
    this.lastAlive = now;
  }

  checkPage(now) {
    const win = this.getWindow();
    if (!win || win.isDestroyed() || !this.lastAlive || this.pageHung) return;
    // Hidden or minimised windows may slow their timers down; only judge a visible, focused one.
    if (!win.isVisible() || win.isMinimized() || !win.isFocused()) {
      this.lastAlive = now;
      return;
    }
    if (now - this.lastAlive < PAGE_SILENT_MS) return;
    this.pageHung = true;
    this.record(`window not answering for ${Math.round((now - this.lastAlive) / 1000)} s — ${this.context()}`);
    const frame = win.webContents.mainFrame;
    if (typeof frame?.collectJavaScriptCallStack === 'function') {
      frame.collectJavaScriptCallStack().then((stack) => {
        if (stack) this.record(`window was busy in:\n${String(stack).slice(0, 3000)}`);
      }, () => {});
    }
  }

  summary() {
    return [
      `Worst main-thread block: ${this.worstMainMs} ms; window answering: ${this.pageHung ? 'NO' : 'yes'} (last heartbeat ${this.lastAlive ? `${Math.round((Date.now() - this.lastAlive) / 1000)} s ago` : 'never'})`,
      ...(this.events.length ? this.events : ['(no freezes recorded)']),
    ].join('\n');
  }
}

module.exports = { Watchdog };
