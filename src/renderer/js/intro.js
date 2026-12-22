// Introduction slides, shown when the program starts until the person ticks "Don't show this again".
// Shared by BoniDMS, BoniGallery and the PDF app: it knows nothing about the program it is in.
//
// showIntro({ slides: [{ art, title, text, points }], labels, name, languages, lang, onLanguage, hidden }) → { hidden }
// `art` is trusted SVG, everything else is plain text that is already translated.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function showIntro({ slides, labels, name, languages = [], lang = 'en', onLanguage = null, hidden = false }) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'intro';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', name);
    const picker = onLanguage && languages.length ? `<select class="intro-lang" aria-label="${esc(labels.language)}">${languages.map((l) => `<option value="${esc(l.id)}"${l.id === lang ? ' selected' : ''}>${esc(l.label)}</option>`).join('')}</select>` : '';
    el.innerHTML = `<div class="intro-card">
      <header><b>${esc(name)}</b>${picker}<button type="button" class="link-btn" data-intro="skip">${esc(labels.skip)}</button></header>
      <div class="intro-track">${slides.map((s, i) => `<section class="intro-slide" aria-hidden="${i > 0}"><div class="intro-art">${s.art}</div><div class="intro-text"><h1>${esc(s.title)}</h1><p>${esc(s.text)}</p>${s.points?.length ? `<ul>${s.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}</div></section>`).join('')}</div>
      <footer><label class="check"><input type="checkbox" class="intro-hide"${hidden ? ' checked' : ''}><span>${esc(labels.hide)}</span></label>
        <div class="intro-dots">${slides.map((_s, i) => `<button type="button" data-dot="${i}" aria-label="${i + 1} / ${slides.length}"></button>`).join('')}</div>
        <div class="intro-nav"><button type="button" class="btn-outline" data-intro="back">${esc(labels.back)}</button><button type="button" class="btn-primary" data-intro="next"></button></div></footer></div>`;
    const track = el.querySelector('.intro-track');
    const q = (a) => el.querySelector(`[data-intro=${a}]`);
    let at = 0;
    const go = (i) => {
      at = Math.max(0, Math.min(slides.length - 1, i));
      track.style.transform = `translateX(${-100 * at}%)`;
      el.querySelectorAll('.intro-slide').forEach((s, k) => s.setAttribute('aria-hidden', String(k !== at)));
      el.querySelectorAll('[data-dot]').forEach((d, k) => d.setAttribute('aria-current', String(k === at)));
      q('back').style.visibility = at ? '' : 'hidden';
      q('next').textContent = at === slides.length - 1 ? labels.start : labels.next;
    };
    const close = () => {
      window.removeEventListener('keydown', keys, true);
      const result = { hidden: el.querySelector('.intro-hide').checked };
      el.remove();
      resolve(result);
    };
    const next = () => (at === slides.length - 1 ? close() : go(at + 1));
    const keys = (e) => {
      const run = { ArrowRight: next, ArrowLeft: () => go(at - 1), Escape: close }[e.key];
      if (e.target.closest?.('select')) return;
      e.stopPropagation(); // the window behind must not react
      if (!run || (e.key === 'ArrowRight' && at === slides.length - 1)) return;
      e.preventDefault();
      run();
    };
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b?.dataset.dot) go(Number(b.dataset.dot));
      else if (b?.dataset.intro) ({ skip: close, back: () => go(at - 1), next })[b.dataset.intro]();
    });
    el.querySelector('.intro-lang')?.addEventListener('change', (e) => onLanguage(e.target.value));
    window.addEventListener('keydown', keys, true);
    document.body.append(el);
    go(0);
    q('next').focus();
  });
}
