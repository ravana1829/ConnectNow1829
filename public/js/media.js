/* Chat extras for Gmail accounts: emoji + GIF picker and a ➕ menu (camera, picture, video, GIF file).
   Used by Random Chat, Random Video, Community and Public Live (rt.js calls CN.media.attach on each chat box). */
(() => {
  const { $, $$, esc, toast, S } = CN;
  const SERVER = window.CN_SERVER || '';
  const enabled = () => !!(S.user && S.user.gmail);
  const isPhone = () => matchMedia('(pointer: coarse)').matches;
  const LIMIT = { image: 5, gif: 8, video: 25 }; // MB, same as the server
  const MAX_VIDEO_SEC = 60;

  const ICON = {
    smile: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M8 14.5c1 1.4 2.4 2 4 2s3-.6 4-2"/><circle cx="9" cy="10" r="1.1" fill="currentColor" stroke="none"/><circle cx="15" cy="10" r="1.1" fill="currentColor" stroke="none"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  };

  // ---------- upload ----------
  async function upload(file, scope, only) {
    const kind = /^video\//.test(file.type) ? 'video' : /gif|webp/.test(file.type) && only ? 'gif' : file.type === 'image/gif' ? 'gif' : 'image';
    if (file.size > LIMIT[kind] * 1024 * 1024) throw new Error(`Too big. Max ${LIMIT[kind]} MB.`);
    if (kind === 'video') {
      const sec = await new Promise((ok) => { const v = document.createElement('video'); v.preload = 'metadata'; v.onloadedmetadata = () => { URL.revokeObjectURL(v.src); ok(v.duration); }; v.onerror = () => ok(0); v.src = URL.createObjectURL(file); });
      if (sec > MAX_VIDEO_SEC + 1) throw new Error(`Videos can be up to ${MAX_VIDEO_SEC} seconds.`);
    }
    const r = await fetch(`${SERVER}/api/media?scope=${encodeURIComponent(scope)}${only ? '&only=gif' : ''}`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + localStorage.getItem('cn_token'), 'Content-Type': file.type || 'application/octet-stream' }, body: file });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Upload failed');
    return d; // { url, kind }
  }
  const pickFile = (accept, capture) => new Promise((ok) => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = accept; if (capture) i.setAttribute('capture', capture);
    i.onchange = () => ok(i.files[0] || null); i.click();
  });

  // ---------- laptop webcam: photo or a short video ----------
  function webcam() {
    return new Promise(async (done) => {
      let stream; try { stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: true }); }
      catch { toast('Camera permission is needed', 'error'); return done(null); }
      const box = document.createElement('div'); box.className = 'mx-cam'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Camera');
      box.innerHTML = `<div class="mx-cam-in"><video autoplay playsinline muted></video><span class="mx-rec" hidden>● REC <b>0</b>s</span>
        <div class="mx-cam-btns"><button type="button" data-c="photo">📸 Photo</button><button type="button" data-c="rec">⏺ Record video</button><button type="button" data-c="close">✕ Close</button></div></div>`;
      document.body.appendChild(box); const vid = box.querySelector('video'); vid.srcObject = stream;
      let rec = null, chunks = [], timer = null;
      const finish = (file) => { clearInterval(timer); stream.getTracks().forEach((t) => t.stop()); box.remove(); done(file); };
      box.onclick = (e) => {
        const c = e.target.closest('[data-c]'); if (!c) return;
        if (c.dataset.c === 'close') { if (rec && rec.state === 'recording') { rec.onstop = null; rec.stop(); } return finish(null); }
        if (c.dataset.c === 'photo') {
          const cv = document.createElement('canvas'); cv.width = vid.videoWidth; cv.height = vid.videoHeight; cv.getContext('2d').drawImage(vid, 0, 0);
          return cv.toBlob((b) => finish(b && new File([b], 'photo.jpg', { type: 'image/jpeg' })), 'image/jpeg', 0.9);
        }
        if (c.dataset.c === 'rec') {
          if (rec && rec.state === 'recording') return rec.stop();
          const type = ['video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'].find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
          if (!type) return toast('Video recording is not supported in this browser', 'error');
          rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 2500000 }); chunks = [];
          rec.ondataavailable = (ev) => ev.data.size && chunks.push(ev.data);
          rec.onstop = () => { const t = type.split(';')[0]; finish(new File([new Blob(chunks, { type: t })], 'video.' + (t === 'video/mp4' ? 'mp4' : 'webm'), { type: t })); };
          rec.start(1000); c.textContent = '⏹ Stop'; const tag = box.querySelector('.mx-rec'); tag.hidden = false; let s = 0;
          timer = setInterval(() => { s++; tag.querySelector('b').textContent = s; if (s >= MAX_VIDEO_SEC) rec.stop(); }, 1000);
        }
      };
    });
  }

  // ---------- emoji + GIF picker ----------
  let gifState = { enabled: null };
  function picker(wrap, input, sendGif) {
    const pop = document.createElement('div'); pop.className = 'mx-pop mx-emoji'; pop.hidden = true;
    const cats = window.CN_EMOJI || [];
    pop.innerHTML = `<div class="mx-ptop"><input type="search" class="mx-q" placeholder="Search emoji" aria-label="Search emoji or GIF" autocomplete="off">
        <button type="button" class="mx-tab on" data-tab="emoji" aria-label="Emoji">😊</button><button type="button" class="mx-tab" data-tab="gif" aria-label="GIF">GIF</button></div>
      <div class="mx-body"></div>
      <div class="mx-cats">${cats.map(([n, i], k) => `<button type="button" data-cat="${k}" title="${esc(n)}" aria-label="${esc(n)}">${i}</button>`).join('')}</div>`;
    wrap.appendChild(pop);
    const body = pop.querySelector('.mx-body'), q = pop.querySelector('.mx-q'); let tab = 'emoji', gifTimer = null;
    const emojiGrid = (needle) => {
      const words = needle.toLowerCase().split(/\s+/).filter(Boolean);
      if (words.length) {
        const hits = cats.flatMap(([, , list]) => list).filter((e) => words.every((w) => e.toLowerCase().includes(w)));
        body.innerHTML = hits.length ? `<div class="mx-grid">${hits.map((e) => `<button type="button" data-e="${e.split(' ')[0]}">${e.split(' ')[0]}</button>`).join('')}</div>` : '<p class="mx-none">No emoji found</p>';
      } else body.innerHTML = cats.map(([n, , list], k) => `<h4 id="mxc${k}">${esc(n)}</h4><div class="mx-grid">${list.map((e) => `<button type="button" data-e="${e.split(' ')[0]}">${e.split(' ')[0]}</button>`).join('')}</div>`).join('');
    };
    const gifGrid = async (needle) => {
      body.innerHTML = '<p class="mx-none">Loading GIFs…</p>';
      try {
        const r = await CN.api('/media/gifs?q=' + encodeURIComponent(needle)); gifState.enabled = r.enabled;
        if (!r.enabled) { body.innerHTML = '<p class="mx-none">GIFs are not set up yet.<br><small>The site owner needs to add a GIF key (Tenor or GIPHY).</small></p>'; return; }
        body.innerHTML = r.gifs.length ? `<div class="mx-gifs">${r.gifs.map((g) => `<button type="button" data-gif="${esc(g.url)}"><img src="${esc(g.preview)}" alt="GIF" loading="lazy"></button>`).join('')}</div>` : '<p class="mx-none">No GIFs found</p>';
      } catch (e) { body.innerHTML = `<p class="mx-none">${esc(e.message)}</p>`; }
    };
    const draw = () => { pop.querySelector('.mx-cats').hidden = tab !== 'emoji'; q.placeholder = tab === 'emoji' ? 'Search emoji' : 'Search GIFs'; tab === 'emoji' ? emojiGrid(q.value) : gifGrid(q.value.trim()); };
    q.oninput = () => { if (tab === 'emoji') return emojiGrid(q.value); clearTimeout(gifTimer); gifTimer = setTimeout(() => gifGrid(q.value.trim()), 400); };
    pop.onclick = (e) => {
      const t = e.target.closest('[data-tab]'); if (t) { tab = t.dataset.tab; $$('[data-tab]', pop).forEach((x) => x.classList.toggle('on', x === t)); return draw(); }
      const c = e.target.closest('[data-cat]'); if (c) { if (q.value) { q.value = ''; emojiGrid(''); } const h = pop.querySelector('#mxc' + c.dataset.cat); if (h) body.scrollTop = h.offsetTop - body.offsetTop; return; }
      const em = e.target.closest('[data-e]'); if (em) { insertAt(input, em.dataset.e); return; }
      const g = e.target.closest('[data-gif]'); if (g) { pop.hidden = true; sendGif(g.dataset.gif); }
    };
    return { el: pop, open() { pop.hidden = false; if (!body.innerHTML) draw(); } };
  }
  function insertAt(input, text) {
    const s = input.selectionStart ?? input.value.length, e = input.selectionEnd ?? input.value.length;
    if (input.maxLength > 0 && input.value.length + text.length > input.maxLength) return;
    input.value = input.value.slice(0, s) + text + input.value.slice(e); const p = s + text.length; input.setSelectionRange(p, p); input.focus();
  }

  // ---------- attach to one chat box ----------
  // form: the chat <form>; input: its text box; scope: chat | video | group | live; send({ media }) posts a message.
  // Accounts without Gmail see the buttons too, but a tap only opens this invite to log in with Gmail.
  function gmailInvite() {
    if (document.querySelector('.mx-lock')) return;
    const guest = !!(S.user && S.user.isGuest);
    const box = document.createElement('div'); box.className = 'mx-lock'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
    box.innerHTML = `<div class="mx-lock-card"><div class="mx-lock-ic">🔒</div><h3>Unlock emoji, GIFs, photos &amp; videos</h3>
      <p>Log in with Gmail to use emoji, GIFs, photos, videos and the camera in every chat, free.</p>
      ${guest ? '<p class="mx-lock-warn">Your Guest account stays saved in this browser. You can come back to it any time from the login page.</p>' : ''}
      <button type="button" class="btn block" data-l="go">Login with Gmail</button><button type="button" class="btn sec block mt" data-l="no">Not now</button></div>`;
    const close = () => { box.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    box.onclick = (e) => {
      if (e.target === box || e.target.closest('[data-l="no"]')) return close();
      if (e.target.closest('[data-l="go"]')) { sessionStorage.setItem('cn_auth_mode', 'gmail'); CN.logout(); }
    };
    document.addEventListener('keydown', onKey);
    document.body.appendChild(box); box.querySelector('[data-l="go"]').focus();
  }

  // While your camera is live, "Camera" takes the photo from that live video: opening the phone's camera app
  // would take the camera away from the live and viewers would see a black screen.
  function snapshot(vid) {
    return new Promise((ok) => {
      const c = document.createElement('canvas'); c.width = vid.videoWidth; c.height = vid.videoHeight;
      c.getContext('2d').drawImage(vid, 0, 0);
      c.toBlob((b) => ok(b ? new File([b], 'live-photo.jpg', { type: 'image/jpeg' }) : null), 'image/jpeg', 0.9);
    });
  }
  function attach(form, input, { scope, send, liveVideo }) {
    if (!S.user || !form || !input || form.querySelector('.mx-tools')) return;
    const wrap = document.createElement('div'); wrap.className = 'mx-wrap'; input.replaceWith(wrap); wrap.appendChild(input);
    const tools = document.createElement('div'); tools.className = 'mx-tools';
    tools.innerHTML = `<button type="button" class="mx-btn" data-m="emoji" aria-label="Emoji and GIFs" title="Emoji & GIFs">${ICON.smile}</button><button type="button" class="mx-btn" data-m="add" aria-label="Add photo, video or file" title="Add">${ICON.plus}</button>`;
    wrap.appendChild(tools);
    if (!enabled()) { tools.onclick = (e) => { if (e.target.closest('[data-m]')) gmailInvite(); }; return; }
    const add = document.createElement('div'); add.className = 'mx-pop mx-add'; add.hidden = true;
    add.innerHTML = `<button type="button" data-a="camera"><span>📷</span>Camera</button><button type="button" data-a="picture"><span>🖼️</span>Picture</button><button type="button" data-a="video"><span>🎬</span>Video</button><button type="button" data-a="file"><span>📎</span>File<small>GIF / live picture</small></button>`;
    wrap.appendChild(add);
    const pk = picker(wrap, input, (url) => send({ media: { url, kind: 'gif' } }));
    const closeAll = () => { pk.el.hidden = true; add.hidden = true; };
    let busy = false;
    const sendFile = async (file, only) => {
      if (!file || busy) return; busy = true; tools.classList.add('loading'); toast('Sending…');
      try { const m = await upload(file, scope, only); await send({ media: m }); } catch (e) { toast(e.message, 'error'); }
      finally { busy = false; tools.classList.remove('loading'); }
    };
    tools.onclick = (e) => {
      const b = e.target.closest('[data-m]'); if (!b) return;
      if (b.dataset.m === 'emoji') { const open = pk.el.hidden; closeAll(); if (open) pk.open(); }
      else { const open = add.hidden; closeAll(); add.hidden = !open; }
    };
    add.onclick = async (e) => {
      const a = e.target.closest('[data-a]'); if (!a) return; add.hidden = true;
      if (a.dataset.a === 'picture') return sendFile(await pickFile('image/jpeg,image/png,image/webp'));
      if (a.dataset.a === 'video') return sendFile(await pickFile('video/mp4,video/webm,video/quicktime'));
      if (a.dataset.a === 'file') return sendFile(await pickFile('image/gif,image/webp'), 'gif');
      if (a.dataset.a === 'camera') {
        const lv = liveVideo && liveVideo();
        if (lv && lv.videoWidth) { toast('📸 Photo from your live camera'); return sendFile(await snapshot(lv)); }
        if (!isPhone()) return sendFile(await webcam());
        const photo = confirm('Take a photo?\n\nOK = Photo · Cancel = Record a video');
        return sendFile(await pickFile(photo ? 'image/*' : 'video/*', 'user'));
      }
    };
    document.addEventListener('click', (e) => { if (!wrap.isConnected) return; if (!wrap.contains(e.target)) closeAll(); });
  }

  // ---------- show media in messages ----------
  // from: the sender's id (for Report); source: chat | group | live
  // Uploads come as /media/<file>: load them from the server even when the page runs elsewhere (e.g. Live Server on :5500).
  const src = (url) => (/^\/media\//.test(url) ? SERVER + url : url);
  function html(m, { from, source, small } = {}) {
    if (!m || !m.url) return '';
    const data = `data-media="${esc(m.url)}" data-kind="${esc(m.kind)}" data-from="${from || ''}" data-source="${source || 'chat'}"`;
    return m.kind === 'video'
      ? `<button type="button" class="mx-media${small ? ' small' : ''} vid" ${data} aria-label="Play video"><video src="${esc(src(m.url))}#t=0.1" preload="metadata" muted playsinline></video><i>▶</i></button>`
      : `<button type="button" class="mx-media${small ? ' small' : ''}" ${data} aria-label="Open picture"><img src="${esc(src(m.url))}" alt="" loading="lazy"></button>`;
  }
  // Full view with Report, for any media in any chat.
  document.addEventListener('click', (e) => {
    const m = e.target.closest('[data-media]'); if (!m) return; e.preventDefault();
    const url = m.dataset.media, from = +m.dataset.from, mine = S.user && from === S.user.id;
    const box = document.createElement('div'); box.className = 'mx-view'; box.setAttribute('role', 'dialog');
    box.innerHTML = `<div class="mx-view-in">${m.dataset.kind === 'video' ? `<video src="${esc(src(url))}" controls autoplay playsinline></video>` : `<img src="${esc(src(url))}" alt="">`}</div>
      <div class="mx-view-btns">${from && !mine ? '<button type="button" data-v="report">⚑ Report</button>' : ''}<button type="button" data-v="close">✕ Close</button></div>`;
    document.body.appendChild(box);
    box.onclick = async (ev) => {
      const b = ev.target.closest('[data-v]'); if (!b && ev.target !== box) return;
      if (b && b.dataset.v === 'report') {
        const reason = prompt('Why are you reporting this?'); if (!reason) return;
        try { await CN.api('/report', { method: 'POST', body: { targetId: from, source: m.dataset.source, reason, context: 'Media: ' + url } }); toast('Report sent. Thank you.', 'success'); } catch (er) { toast(er.message, 'error'); }
      }
      box.remove();
    };
  });

  CN.media = { enabled, attach, html };
})();
