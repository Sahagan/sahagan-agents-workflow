/* Agent Office — images in the Office Console: thumbnails (lazy, re-signed when the 30-min URL expires),
 * the lightbox (zoom, copy path, open in a new tab) and synthetic images for mock mode (drawn on a
 * canvas — no external assets, no personal data). Image bytes never leave this browser except to the
 * local office server. */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const $ = (id) => document.getElementById(id);
  const el = O.el;

  let source = null;
  const baseName = (p) => String(p || '').split('/').filter(Boolean).pop() || '';

  /** a fresh signed URL for {path} or {uploadId}; null when the server can't find it */
  async function resign(m) {
    if (!source || !source.sign) return null;
    const item = m.path ? { path: m.path } : m.uploadId ? { uploadId: m.uploadId } : null;
    if (!item) return null;
    try {
      const r = await source.sign([item]);
      const it = r && Array.isArray(r.items) ? r.items[0] : null;
      return it && it.url ? it.url : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * Thumbnail button for one image. m = { url, path?, name?, bytes?, w?, h?, kind, uploadId? } (mutated:
   * m.url is refreshed after a re-sign so the lightbox and re-renders use the new link).
   */
  function thumb(m, opts) {
    const file = m.name || baseName(m.path) || 'image';
    const img = el('img', { src: m.url, alt: O.t('cs.mediaAlt', { file }), loading: 'lazy', decoding: 'async', width: m.w || null, height: m.h || null, draggable: 'false' });
    const btn = el('button', { type: 'button', class: 'cs-thumb', 'aria-label': O.t('cs.mediaOpen', { file }), title: file, dataset: { kind: m.kind || 'produced' } }, img);
    let retried = false;
    img.addEventListener('error', async () => {
      if (!retried) {
        retried = true;
        const url = await resign(m);
        if (url) {
          m.url = url;
          img.src = url;
          return;
        }
      }
      const swap = () => btn.replaceWith(el('p', { class: 'cs-thumb-broken', role: 'note' }, O.icon('image', 12), el('span', { text: O.t('cs.mediaBroken') }), el('code', { text: file })));
      // in the chat log: hold the reader's place (Safari has no scroll anchoring)
      if (O.ChatLog) O.ChatLog.change(swap, btn);
      else swap();
    });
    if (!m.url) {
      // only a path so far (bridge request media): sign it now
      retried = true;
      img.removeAttribute('src');
      resign(m).then((url) => {
        if (url) {
          m.url = url;
          img.src = url;
        } else img.dispatchEvent(new Event('error'));
      });
    }
    img.addEventListener('load', () => {
      if (img.naturalWidth && img.naturalWidth <= 128) btn.dataset.small = 'true'; // tiny pixel images: crisp scaling
    });
    btn.addEventListener('click', () => openLightbox(m, btn));
    if (opts && opts.caption) {
      return el('figure', { class: 'cs-figure' }, btn,
        el('figcaption', { class: 'cs-figcap' }, el('span', { class: 'cs-figcap-name', text: file }), m.bytes ? el('span', { class: 'muted', text: ' · ' + O.fmtBytes(m.bytes) }) : null));
    }
    return btn;
  }

  /* ---------------- lightbox ---------------- */
  let lb = null; // { m, opener, scale }
  const SCALES = [0.25, 0.5, 1, 2, 4, 8];
  function setScale(s) {
    if (!lb) return;
    lb.scale = s;
    const stage = $('lbStage');
    const img = $('lbImg');
    if (s == null) {
      stage.dataset.fit = 'true';
      img.style.width = '';
      img.style.height = '';
      $('lbZoom').textContent = O.t('lb.fit').replace(/\s*\(.*\)$/, '');
    } else {
      delete stage.dataset.fit;
      const w = img.naturalWidth || 1;
      img.style.width = Math.round(w * s) + 'px';
      img.style.height = 'auto';
      $('lbZoom').textContent = Math.round(s * 100) + '%';
    }
    stage.dataset.pixel = String(s == null ? (img.naturalWidth || 0) <= 256 : s >= 2);
  }
  /** current effective scale when "fit" (to step from it with + / −) */
  function fitScale() {
    const img = $('lbImg');
    const stage = $('lbStage');
    if (!img.naturalWidth) return 1;
    return Math.min(stage.clientWidth / img.naturalWidth, stage.clientHeight / img.naturalHeight);
  }
  function zoom(dir) {
    if (!lb) return;
    const cur = lb.scale == null ? fitScale() : lb.scale;
    const next = dir > 0 ? SCALES.find((s) => s > cur + 1e-6) : [...SCALES].reverse().find((s) => s < cur - 1e-6);
    if (next != null) setScale(next);
  }
  function openLightbox(m, opener) {
    const dlg = $('lightbox');
    if (!dlg) return;
    lb = { m, opener: opener || document.activeElement, scale: null };
    const file = m.name || baseName(m.path) || 'image';
    $('lbTitle').textContent = file;
    $('lbMeta').textContent = [m.bytes ? O.fmtBytes(m.bytes) : '', m.w && m.h ? `${m.w}×${m.h}` : ''].filter(Boolean).join(' · ');
    const img = $('lbImg');
    img.alt = O.t('cs.mediaAlt', { file });
    img.onload = () => {
      if (!m.w && img.naturalWidth) $('lbMeta').textContent = [m.bytes ? O.fmtBytes(m.bytes) : '', `${img.naturalWidth}×${img.naturalHeight}`].filter(Boolean).join(' · ');
      setScale(lb ? lb.scale : null);
    };
    img.onerror = async () => {
      const url = await resign(m);
      if (url && url !== img.src) {
        m.url = url;
        img.src = url;
        $('lbOpen').href = url;
      }
    };
    img.src = m.url;
    $('lbOpen').href = m.url;
    $('lbPath').textContent = m.path || file;
    $('lbCopy').hidden = !m.path;
    $('lbStatus').textContent = '';
    setScale(null);
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    $('lbClose').focus();
  }
  function closeLightbox() {
    const dlg = $('lightbox');
    if (dlg.open) dlg.close();
  }
  async function copyPath() {
    if (!lb || !lb.m.path) return;
    try {
      await navigator.clipboard.writeText(lb.m.path);
      $('lbStatus').textContent = O.t('lb.copied');
    } catch (e) {
      const r = document.createRange();
      r.selectNodeContents($('lbPath'));
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      $('lbStatus').textContent = O.t('lb.copyFail');
    }
  }
  function initLightbox() {
    const dlg = $('lightbox');
    if (!dlg) return;
    $('lbClose').append(O.icon('close', 16));
    $('lbZoomIn').append(O.icon('plus', 14));
    $('lbZoomOut').append(O.icon('minus', 14));
    $('lbFit').append(O.icon('fit', 14));
    $('lbCopy').prepend(O.icon('copy', 14));
    $('lbOpen').prepend(O.icon('external', 14));
    $('lbClose').addEventListener('click', closeLightbox);
    $('lbZoomIn').addEventListener('click', () => zoom(1));
    $('lbZoomOut').addEventListener('click', () => zoom(-1));
    $('lbFit').addEventListener('click', () => setScale(null));
    $('lbCopy').addEventListener('click', copyPath);
    $('lbImg').addEventListener('click', () => setScale(lb && lb.scale == null ? 1 : null));
    dlg.addEventListener('keydown', (e) => {
      if (e.target && e.target.closest && e.target.closest('a,button') && (e.key === 'Enter' || e.key === ' ')) return;
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        zoom(1);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        zoom(-1);
      } else if (e.key === '0') {
        e.preventDefault();
        setScale(null);
      }
    });
    // click on the backdrop (outside the body) closes
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) closeLightbox();
    });
    dlg.addEventListener('close', () => {
      const back = lb && lb.opener;
      lb = null;
      $('lbImg').removeAttribute('src');
      if (back && document.body.contains(back)) back.focus();
    });
  }

  /* ---------------- synthetic images (mock mode / test hooks) ---------------- */
  /** kind 'attached' → 96×72 pixel landscape · 'produced' → 192×96 pixel banner. Resolves a PNG File. */
  function synth(kind) {
    const produced = kind === 'produced';
    const W = produced ? 192 : 96;
    const H = produced ? 96 : 72;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    const px = (x, y, w, h, col) => {
      g.fillStyle = col;
      g.fillRect(x, y, w, h);
    };
    if (!produced) {
      px(0, 0, W, H, '#7ec8ff'); // sky
      px(0, 44, W, 28, '#5cbf5a'); // ground
      for (let i = 0; i < 40; i++) px(20 + i, 44 - Math.round(16 * Math.sin((i / 40) * Math.PI)), 1, 20, '#3f9c45'); // hill
      px(68, 8, 14, 14, '#ffd54a'); // sun
      px(66, 12, 18, 6, '#ffd54a');
      px(8, 10, 18, 5, '#ffffff'); // cloud
      px(12, 6, 10, 4, '#ffffff');
    } else {
      px(0, 0, W, H, '#241c3a');
      px(0, 0, W, 4, '#f4c542');
      px(0, H - 4, W, 4, '#f4c542');
      for (let i = 0; i < 24; i++) px((i * 37) % W, (i * 23) % (H - 16) + 8, 2, 2, '#b69cff'); // stars
      // pixel cat
      const cx = 20;
      const cy = 30;
      px(cx, cy, 36, 30, '#f2a65a');
      px(cx, cy - 8, 8, 8, '#f2a65a');
      px(cx + 28, cy - 8, 8, 8, '#f2a65a');
      px(cx + 8, cy + 10, 6, 6, '#13111c');
      px(cx + 22, cy + 10, 6, 6, '#13111c');
      px(cx + 15, cy + 19, 6, 3, '#d62a35');
      g.fillStyle = '#fff4b0';
      g.font = 'bold 18px ui-monospace, Menlo, monospace';
      g.textBaseline = 'middle';
      g.fillText('AGENT', 72, 38);
      g.fillText('OFFICE', 72, 60);
      px(72, 74, 96, 3, '#3ddc84');
    }
    return new Promise((resolve) => {
      c.toBlob((blob) => {
        const name = produced ? 'banner-mock.png' : 'landscape-mock.png';
        resolve(new File([blob], name, { type: 'image/png' }));
      }, 'image/png');
    });
  }

  O.Media = {
    init: initLightbox,
    setSource(s) {
      source = s;
    },
    thumb,
    open: openLightbox,
    close: closeLightbox,
    resign,
    synth,
    baseName,
  };
})();
