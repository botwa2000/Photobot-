// Lays out photos one per page for printing. The list comes from the URL fragment
// as "id.(n|t).rotation" entries (n = original, t = large preview for HEIC/RAW).
(() => {
  const entries = location.hash.slice(1).split(',').filter((e) => /^\d{1,15}\.[nt]\.(0|90|180|270)$/.test(e));
  const loads = entries.map((e) => {
    const [id, kind, rot] = e.split('.');
    const page = document.createElement('div');
    page.className = 'page';
    const img = document.createElement('img');
    img.alt = '';
    if (rot !== '0') {
      img.style.transform = `rotate(${rot}deg)`;
      if (rot === '90' || rot === '270') page.classList.add('turned');
    }
    page.appendChild(img);
    document.body.appendChild(page);
    return new Promise((resolve) => {
      img.onload = resolve;
      img.onerror = () => {
        page.remove();
        resolve();
      };
      img.src = kind === 'n' ? `pb://file/${id}` : `pb://thumb/${id}?s=3000`;
    });
  });
  Promise.all(loads).then(() => {
    document.title = 'ready';
  });
})();
