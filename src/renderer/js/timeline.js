// Timeline scrubber (right rail) and the floating date bar with a calendar picker.
//  - At rest the rail shows only years, placed where they fall in the library.
//  - Hovering reveals a tick per month and a label with the date under the pointer
//    (month, or exact day in Days view); click or drag to jump.
//  - The date bar at the top shows where you are; clicking it opens a calendar
//    with the days that have photos highlighted.
import { icon } from './icons.js';
import { esc, parseStamp } from './util.js';

const fmtMonth = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const fmtDay = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
const fmtMonthShort = new Intl.DateTimeFormat(undefined, { month: 'short' });
const weekdayNames = [...Array(7)].map((_, i) => new Intl.DateTimeFormat(undefined, { weekday: 'narrow' }).format(new Date(2024, 0, 1 + i)));

export class Timeline {
  constructor(rail, dateBar, grid, getGroup) {
    this.rail = rail;
    this.bar = dateBar;
    this.grid = grid;
    this.getGroup = getGroup;
    this.dragging = false;
    this.rail.innerHTML = '<div class="tl-track"><div class="tl-pos"></div><div class="tl-marks"></div><div class="tl-bubble" hidden></div></div>';
    this.track = this.rail.querySelector('.tl-track');
    this.marksEl = this.rail.querySelector('.tl-marks');
    this.bubble = this.rail.querySelector('.tl-bubble');
    this.pos = this.rail.querySelector('.tl-pos');
    this.bindRail();
    this.bindBar();
    grid.scroller.addEventListener('scroll', () => this.onScroll(), { passive: true });
    new ResizeObserver(() => this.render()).observe(this.track);
  }

  get total() {
    return Math.max(1, this.grid.total || 1);
  }

  label(it) {
    if (!it) return '';
    const d = parseStamp(it.taken);
    return this.getGroup() === 'day' ? fmtDay.format(d) : fmtMonth.format(d);
  }

  /** Builds year labels and month ticks for the current library. */
  render() {
    const h = this.track.clientHeight;
    const items = this.grid.items;
    const show = items.length > 0 && this.grid.total > this.grid.scroller.clientHeight * 1.5;
    this.rail.hidden = !show;
    this.bar.hidden = !items.length;
    if (!show || !h) {
      this.onScroll();
      return;
    }
    const marks = this.grid.monthMarks();
    let html = '';
    let lastLabelTop = -100;
    let lastYear = '';
    for (const m of marks) {
      const top = (m.y / this.total) * h;
      const year = m.key.slice(0, 4);
      if (year !== lastYear) {
        lastYear = year;
        // Year labels never overlap: a crowded year keeps its tick but drops the label.
        if (top - lastLabelTop >= 15) {
          html += `<span class="tl-year" style="top:${top}px">${year}</span>`;
          lastLabelTop = top;
          continue;
        }
      }
      html += `<span class="tl-tick" style="top:${top}px"></span>`;
    }
    this.marksEl.innerHTML = html;
    this.onScroll();
  }

  onScroll() {
    const it = this.grid.currentItem();
    this.bar.querySelector('.db-text').textContent = this.label(it) || '';
    const h = this.track.clientHeight;
    const st = this.grid.scroller.scrollTop - this.grid.host.offsetTop;
    this.pos.style.top = `${Math.max(0, (st / this.total) * h)}px`;
    this.pos.style.height = `${Math.max(14, (this.grid.scroller.clientHeight / this.total) * h)}px`;
  }

  yAt(clientY) {
    const r = this.track.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientY - r.top) / r.height));
    return { f, px: f * r.height, contentY: f * this.total };
  }

  bindRail() {
    const showBubble = (clientY) => {
      const { px, contentY } = this.yAt(clientY);
      const it = this.grid.itemAtY(contentY);
      if (!it) return;
      this.bubble.hidden = false;
      this.bubble.textContent = this.label(it);
      this.bubble.style.top = `${px}px`;
    };
    this.track.addEventListener('pointermove', (e) => {
      showBubble(e.clientY);
      if (this.dragging) this.grid.scrollToContentY(this.yAt(e.clientY).contentY);
    });
    this.track.addEventListener('pointerleave', () => {
      if (!this.dragging) this.bubble.hidden = true;
    });
    this.track.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.rail.classList.add('dragging');
      this.track.setPointerCapture(e.pointerId);
      this.grid.scrollToContentY(this.yAt(e.clientY).contentY);
      showBubble(e.clientY);
    });
    const stop = () => {
      this.dragging = false;
      this.rail.classList.remove('dragging');
      this.bubble.hidden = true;
    };
    this.track.addEventListener('pointerup', stop);
    this.track.addEventListener('pointercancel', stop);
    // Keyboard: the rail is a slider over time.
    this.track.tabIndex = 0;
    this.track.setAttribute('role', 'slider');
    this.track.setAttribute('aria-label', 'Timeline — jump to a date');
    this.track.addEventListener('keydown', (e) => {
      const marks = this.grid.monthMarks();
      const st = this.grid.scroller.scrollTop - this.grid.host.offsetTop;
      if (e.key === 'ArrowDown' || e.key === 'PageDown') {
        const next = marks.find((m) => m.y > st + 2);
        if (next) this.grid.scrollToContentY(next.y);
      } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
        const prev = [...marks].reverse().find((m) => m.y < st - 2);
        if (prev) this.grid.scrollToContentY(prev.y);
      } else if (e.key === 'Home') this.grid.scrollToContentY(0);
      else if (e.key === 'End') this.grid.scrollToContentY(this.total);
      else return;
      e.preventDefault();
    });
  }

  // ---------- date bar + calendar ----------
  bindBar() {
    this.bar.innerHTML = `<button class="db-btn" aria-haspopup="dialog" title="Jump to a date">${icon('calendar', 15)}<span class="db-text"></span>${icon('chevron', 14)}</button>
      <div class="cal" hidden role="dialog" aria-label="Jump to a date"></div>`;
    this.cal = this.bar.querySelector('.cal');
    this.bar.querySelector('.db-btn').addEventListener('click', () => (this.cal.hidden ? this.openCal() : this.closeCal()));
    document.addEventListener('mousedown', (e) => {
      if (!this.cal.hidden && !this.bar.contains(e.target)) this.closeCal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.cal.hidden) {
        e.stopPropagation();
        this.closeCal();
      }
    }, true);
  }

  openCal() {
    const it = this.grid.currentItem();
    const d = it ? parseStamp(it.taken) : new Date();
    this.view = { y: d.getFullYear(), m: d.getMonth() };
    this.days = new Map();
    for (const x of this.grid.items) {
      const k = x.taken.slice(0, 10);
      this.days.set(k, (this.days.get(k) || 0) + 1);
    }
    this.cal.hidden = false;
    this.drawCal();
  }

  closeCal() {
    this.cal.hidden = true;
  }

  drawCal() {
    const { y, m } = this.view;
    const years = [...new Set(this.grid.items.map((x) => x.taken.slice(0, 4)))];
    const monthsWith = new Set([...this.days.keys()].filter((k) => k.startsWith(String(y))).map((k) => +k.slice(5, 7) - 1));
    const first = new Date(y, m, 1);
    const offset = (first.getDay() + 6) % 7; // weeks start on Monday
    const daysIn = new Date(y, m + 1, 0).getDate();
    let cells = '';
    for (let i = 0; i < offset; i++) cells += '<span></span>';
    for (let day = 1; day <= daysIn; day++) {
      const key = `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const n = this.days.get(key);
      cells += n
        ? `<button class="cal-day has" data-day="${key}" title="${n} item${n === 1 ? '' : 's'}">${day}</button>`
        : `<span class="cal-day">${day}</span>`;
    }
    this.cal.innerHTML = `
      <div class="cal-head">
        <button class="cal-nav" data-nav="-1" aria-label="Previous month">${icon('back', 16)}</button>
        <strong>${esc(fmtMonthShort.format(first))}</strong>
        <select class="cal-year" aria-label="Year">${years.map((yy) => `<option ${+yy === y ? 'selected' : ''}>${yy}</option>`).join('')}</select>
        <button class="cal-nav" data-nav="1" aria-label="Next month">${icon('next', 16)}</button>
      </div>
      <div class="cal-months">${[...Array(12)].map((_, i) => `<button class="${i === m ? 'on' : ''} ${monthsWith.has(i) ? 'has' : ''}" data-month="${i}">${esc(fmtMonthShort.format(new Date(y, i, 1)))}</button>`).join('')}</div>
      <div class="cal-grid">${weekdayNames.map((w) => `<span class="cal-wd">${esc(w)}</span>`).join('')}${cells}</div>
      <p class="cal-hint">Days with photos are highlighted.</p>`;
    this.cal.onclick = (e) => {
      const nav = e.target.closest('[data-nav]');
      if (nav) {
        const t = new Date(y, m + +nav.dataset.nav, 1);
        this.view = { y: t.getFullYear(), m: t.getMonth() };
        return this.drawCal();
      }
      const mo = e.target.closest('[data-month]');
      if (mo) {
        this.view = { y, m: +mo.dataset.month };
        // Jump to that month straight away if it has photos.
        const key = `${y}-${String(+mo.dataset.month + 1).padStart(2, '0')}-31`;
        if (monthsWith.has(+mo.dataset.month)) this.grid.scrollToDay(key);
        return this.drawCal();
      }
      const day = e.target.closest('[data-day]');
      if (day) {
        this.grid.scrollToDay(day.dataset.day);
        this.closeCal();
      }
    };
    this.cal.querySelector('.cal-year').onchange = (e) => {
      this.view = { y: +e.target.value, m };
      this.grid.scrollToDay(`${e.target.value}-12-31`);
      this.drawCal();
    };
  }
}
