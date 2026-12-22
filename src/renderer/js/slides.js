// The five slides that introduce BoniGallery (js/intro.js shows them).
import { showIntro } from './intro.js';

const A = 'var(--accent)';
const S = 'var(--surface)';
const G = 'var(--line-strong)';
const T = 'var(--tile-bg)';
const svg = (body) => `<svg viewBox="0 0 320 240" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const line = (x, y, w, c = G) => `<path d="M${x} ${y}h${w}" stroke="${c}" stroke-width="6"/>`;
const box = (x, y, w, h, turn = 0, inner = '', c = G) => `<g transform="translate(${x} ${y}) rotate(${turn})"><rect width="${w}" height="${h}" rx="8" fill="${S}" stroke="${c}" stroke-width="2"/>${inner}</g>`;
const tick = (x, y) => `<circle cx="${x}" cy="${y}" r="13" fill="${A}"/><path d="M${x - 6} ${y}l4 5 8-9" stroke="#fff" stroke-width="3"/>`;
const privacy = svg(`<rect x="60" y="34" width="200" height="132" rx="12" fill="${S}" stroke="${G}" stroke-width="3"/><path d="M40 190h240l-14 18H54z" fill="${G}"/><path d="M160 54l40 14v28c0 26-18 42-40 48-22-6-40-22-40-48V68z" fill="${A}"/><path d="M143 98l12 13 23-26" stroke="#fff" stroke-width="7"/>
  <g transform="translate(242 6)"><path d="M18 40a13 13 0 0 1 2-26 18 18 0 0 1 34 5 11 11 0 0 1-1 21z" fill="${T}" stroke="${G}" stroke-width="2"/><path d="M12 48L62 4" stroke="var(--danger)" stroke-width="5"/></g>`);
const photo = (x, y, w, h, turn = 0) => box(x, y, w, h, turn, `<rect x="7" y="7" width="${w - 14}" height="${h - 14}" rx="4" fill="${T}"/><circle cx="${w * 0.7}" cy="${h * 0.32}" r="${h * 0.1}" fill="#E9B44C"/><path d="M7 ${h - 9}L${w * 0.38} ${h * 0.42}l${w * 0.2} ${h * 0.26} ${w * 0.12}-${h * 0.12}L${w - 9} ${h - 9}z" fill="${A}"/>`);
const face = (x, y, c, name) => `<circle cx="${x}" cy="${y}" r="36" fill="${T}" stroke="${c}" stroke-width="4"/><circle cx="${x}" cy="${y - 9}" r="12" fill="${c}"/><path d="M${x - 21} ${y + 23}a21 19 0 0 1 42 0" fill="${c}"/><rect x="${x - 32}" y="${y + 46}" width="64" height="24" rx="12" fill="${S}" stroke="${G}" stroke-width="2"/><text x="${x}" y="${y + 63}" text-anchor="middle" font-size="13" font-weight="600" fill="var(--text)" stroke="none">${name}</text>`;

const NAME = 'BoniGallery';
const SLIDES = [
  { title: 'All your photos and videos in one place', text: 'Choose your folders. BoniGallery finds every photo and video in them and shows them by year, month or day.',
    points: ['Add your Pictures folder or any other, or drag folders into the window', 'New, changed and deleted files are noticed', 'Your files stay in their folders'],
    art: svg(`${photo(28, 52, 122, 92, -9)}${photo(170, 40, 122, 92, 8)}${photo(92, 104, 136, 102)}`) },
  { title: 'Find any picture again', text: 'Type a name, place, tag, camera or year and combine them, for example Anna + Lisbon + 2026.',
    points: ['Places come from the photos’ GPS data and are looked up offline', 'The bar on the right jumps through the years', 'Filters, favorites and your own tags'],
    art: svg(`<rect x="28" y="34" width="264" height="46" rx="14" fill="${S}" stroke="${A}" stroke-width="3"/><circle cx="54" cy="55" r="9" stroke="${G}" stroke-width="4"/><path d="M61 62l8 8" stroke="${G}" stroke-width="4"/>${[['Anna', 80], ['Lisbon', 146], ['2026', 212]].map(([w, x]) => `<rect x="${x}" y="44" width="60" height="26" rx="13" fill="${A}"/><text x="${x + 30}" y="62" text-anchor="middle" font-size="13" font-weight="600" fill="#fff" stroke="none">${w}</text>`).join('')}${photo(28, 104, 80, 64)}${photo(120, 104, 80, 64)}${photo(212, 104, 80, 64)}${line(40, 196, 240)}${tick(160, 196)}`) },
  { title: 'See who is in your photos', text: 'If you like, BoniGallery finds faces and groups the same person. Name someone once and their photos are tagged.',
    points: ['Off until you turn it on in Settings', 'Face data is kept only on this PC, and you can delete it at any time', 'Names already saved in your photos are taken over'],
    art: svg(`${face(66, 86, A, 'Anna')}${face(160, 86, '#0F9D76', 'Ben')}${face(254, 86, '#B7791F', '?')}<path d="M66 172v14h188v-14" stroke="${G}" stroke-width="4"/>${tick(160, 188)}`) },
  { title: 'Edit, print and make smaller', text: 'Rotate, print, copy, open in your photo editor, or compress photos and videos to save space.',
    points: ['Compressed copies go to their own folder', 'Deleted and replaced files go to the Recycle Bin', 'Date, place and names stay in the smaller files'],
    art: svg(`${photo(30, 40, 150, 114)}<path d="M192 98h34m-11-11l11 11-11 11" stroke="${A}" stroke-width="6"/>${photo(238, 72, 60, 48)}<rect x="30" y="180" width="150" height="16" rx="8" fill="${G}"/><rect x="238" y="180" width="60" height="16" rx="8" fill="${A}"/>`) },
  { title: 'Your photos stay with you', text: 'Everything happens on this PC, also face recognition. BoniGallery works without internet and never uploads anything.',
    points: ['No account, no cloud, no tracking, no advertising', 'Nobody else sees your photos, not even the maker of BoniGallery', 'Your files are changed only when you ask for it'], art: privacy },
];

const labels = (again) => ({ skip: 'Skip', back: 'Back', next: 'Next', start: again ? 'Close' : 'Get started', hide: 'Don’t show this again', language: 'Language' });

/** `again` is true when opened from Settings. */
export async function introduce(settings, save, again = false) {
  if (settings.introHidden && !again) return;
  const r = await showIntro({ slides: SLIDES, name: NAME, labels: labels(again), hidden: !!settings.introHidden });
  if (r.hidden !== !!settings.introHidden) await save({ introHidden: r.hidden });
}
