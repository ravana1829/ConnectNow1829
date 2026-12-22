/* ConnectNow real-time screens: random text chat, random video, community group chat, public live */
(() => {
  const { $, $$, esc, api, toast, busy, go, screens, emit, S } = CN;
  const sock = () => S.socket;
  const addMsg = (box, html, cls = '') => { const d = document.createElement('div'); d.className = 'msg ' + cls; d.innerHTML = html; box.appendChild(d); box.scrollTop = box.scrollHeight; };
  const ICE = () => ({ iceServers: S.cfg.iceServers });
  const stopStream = (st) => st && st.getTracks().forEach((t) => t.stop());

  // ---------- camera quality ----------
  // Ask for HD (720p, 30 fps). If the camera cannot do it, the browser gives the closest it can;
  // if the request still fails, fall back to the browser's defaults.
  // hint: 'motion' keeps movement smooth (random video); 'detail' keeps the picture sharp (lives).
  const HD_VIDEO = { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };
  const CLEAR_AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  async function getCamera(hint = 'motion') {
    let st;
    try { st = await navigator.mediaDevices.getUserMedia({ video: HD_VIDEO, audio: CLEAR_AUDIO }); }
    catch (e) { if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) throw e; st = await navigator.mediaDevices.getUserMedia({ video: true, audio: true }); }
    st.getVideoTracks().forEach((t) => { if ('contentHint' in t) t.contentHint = hint; });
    return st;
  }

  // ---------- camera / microphone refused ----------
  // A popup that says WHY the camera did not start and how to fix it, instead of one general "allow it" message.
  // reason: blocked (site blocked in the browser) | phone (the phone's own setting for the browser app is off)
  //   | inapp (opened inside WhatsApp / Instagram / Facebook…) | insecure (not the https website) | busy (another app uses it)
  //   | none (no camera) | dismissed (closed the browser's box: it asks again next time)
  const PUBLIC_SITE = 'https://connectnow1829.onrender.com';
  const IN_APP = /FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|Snapchat|MicroMessenger|Twitter|TikTok|musical_ly|; wv\)/i;
  const isPhone = () => matchMedia('(pointer: coarse)').matches;
  async function camState() {
    try { const q = await Promise.all(['camera', 'microphone'].map((name) => navigator.permissions.query({ name })));
      return q.some((s) => s.state === 'denied') ? 'denied' : q.every((s) => s.state === 'granted') ? 'granted' : 'prompt';
    } catch { return 'unknown'; }
  }
  async function camReason(err) {
    const n = (err && err.name) || '';
    if (!window.isSecureContext || !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) return 'insecure';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'none';
    if (n === 'NotReadableError' || n === 'TrackStartError' || n === 'AbortError') return 'busy';
    if (IN_APP.test(navigator.userAgent)) return 'inapp';
    const state = await camState();
    if (state === 'denied') return 'blocked';
    // Refused at once without the browser's box (it was never shown): on a phone that is the phone's own setting.
    if (err && err.fast && isPhone()) return 'phone';
    if (err && err.fast && state === 'granted') return 'phone';
    return 'dismissed';
  }
  async function camDenied(err, { home = true, retry, route } = {}) {
    if (err && err.name === 'LeftPage') return;
    document.querySelectorAll('.cam-off').forEach((x) => x.remove());
    const why = await camReason(err), phone = isPhone();
    const again = false;
    const ol = (items) => '<ol class="cam-steps">' + items.map((x) => '<li>' + x + '</li>').join('') + '</ol>';
    const siteSteps = phone
      ? ol(['Tap the <b>🔒</b> (or <b>⋮</b> → <b>ⓘ</b>) next to the website address', '<b>Permissions</b> → <b>Camera</b> → <b>Allow</b>', '<b>Microphone</b> → <b>Allow</b>', 'Come back and press <b>Try again</b>'])
      : ol(['Click the <b>🔒</b> icon next to the website address', '<b>Camera</b> → <b>Allow</b>', '<b>Microphone</b> → <b>Allow</b>', 'Press <b>Try again</b> below']);
    const phoneSteps = ol(['In Chrome: <b>⋮</b> → <b>Settings</b> → <b>Site settings</b> → <b>All sites</b> → <b>' + location.hostname + '</b> → <b>Clear &amp; reset</b>',
      'Phone <b>Settings</b> → <b>Apps</b> → <b>Chrome</b> → <b>Permissions</b> → <b>Camera</b> and <b>Microphone</b> → <b>Allow</b>', 'Come back and press <b>Try again</b>']);
    const T = {
      blocked: { ic: '🔒', h: 'Camera &amp; microphone are blocked', p: 'Your browser blocked them for this website, so it cannot ask again. To turn them on:', more: siteSteps, retry: true },
      phone: { ic: '📱', h: 'Your browser did not ask', p: 'Your browser or phone refused the camera without asking (this happens after saying “No” a few times). To fix it:', more: phoneSteps, retry: true },
      inapp: { ic: '🌐', h: 'Open ConnectNow in your browser', p: 'You opened ConnectNow inside another app (WhatsApp, Instagram, Facebook…). These apps do not allow the camera.', more: ol(['Tap <b>⋮</b> (or <b>…</b>) at the top', 'Choose <b>Open in Chrome</b> / <b>Open in browser</b>']) + '<button type="button" class="btn sec block" data-copylink>📋 Copy the website link</button>' },
      insecure: { ic: '🔐', h: 'Use the secure website', p: 'The camera only works on the secure (https) website.', more: '<a class="btn block" href="' + PUBLIC_SITE + '/app.html#/' + (route || 'home') + '">Open ' + PUBLIC_SITE.replace('https://', '') + '</a>' },
      busy: { ic: '📷', h: 'The camera is busy', p: 'Another app or browser tab is using the camera. Close it (camera app, video call, other tab), then try again.', retry: true },
      none: { ic: '📷', h: 'No camera found', p: 'This device has no camera or microphone we can use. Connect one and try again.', retry: true },
      dismissed: { ic: '📷', h: 'Camera &amp; microphone are off', p: 'Video chat and lives need your camera and microphone. Next time your browser asks, press <b>Allow</b>.' },
    }[why];
    if (arguments[1] && arguments[1].textOnly) return { T, why };
    const showRetry = T.retry && retry;
    if (home) { go('home'); await new Promise((ok) => setTimeout(ok, 400)); } // go Home first, then show the message on top
    const box = document.createElement('div'); box.className = 'mx-lock cam-off'; box.dataset.why = why; box.setAttribute('role', 'alertdialog'); box.setAttribute('aria-modal', 'true');
    box.innerHTML = '<div class="mx-lock-card"><div class="mx-lock-ic">' + T.ic + '</div><h3>' + T.h + '</h3>'
      + (again && T.retry ? '<p class="cam-err">❌ Still not working. Please do these steps first:</p>' : '')
      + '<p>' + T.p + '</p>' + (T.more || '') + '<p class="cam-err" data-err hidden></p>'
      + '<div class="mx-lock-btns">' + (showRetry ? '<button type="button" class="btn" data-retry>✅ I turned it on · Try again</button>' : '')
      + '<button type="button" class="btn' + (showRetry ? ' sec' : '') + '" data-x>OK</button></div></div>';
    document.body.appendChild(box);
    // Closes with OK / a tap outside / leaving the page. "dismissed" also closes by itself after 5 s.
    const close = () => { clearTimeout(t); window.removeEventListener('hashchange', close); box.remove(); };
    const t = why === 'dismissed' ? setTimeout(close, 5000) : 0;
    box.onclick = async (e) => {
      if (e.target === box || e.target.closest('[data-x]')) return close();
      if (e.target.closest('[data-copylink]')) { const u = PUBLIC_SITE + '/app.html'; try { await navigator.clipboard.writeText(u); toast('Link copied. Paste it in Chrome.', 'success'); } catch { prompt('Copy this link and open it in Chrome:', u); } return; }
      const rb = e.target.closest('[data-retry]'); if (!rb) return;
      rb.disabled = true; rb.textContent = 'Checking…'; // check the camera really works now, then go back where they wanted to be
      try { stopStream(await navigator.mediaDevices.getUserMedia({ video: true, audio: true })); close(); retry(); }
      catch {
        rb.disabled = false; rb.textContent = '✅ I turned it on · Try again';
        const er = box.querySelector('[data-err]'); er.hidden = false; er.textContent = '❌ Still not working. Please do the steps above first.';
      }
    };
    window.addEventListener('hashchange', close);
  }
  // One ask only: the browser's own box. Blocked / no camera API: say so straight away (the browser will not ask).
  // err.fast: refused in under 0.7 s, i.e. no box was shown to the person (phone setting, in-app browser…).
  async function askCamera(hint) {
    if (!window.isSecureContext || !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) { const e = new Error('insecure'); e.name = 'SecurityError'; throw e; }
    if ((await camState()) === 'denied') { const e = new Error('blocked'); e.name = 'NotAllowedError'; throw e; }
    // The browser is about to ask: a small hint (not a second popup) so people pick the option that is remembered.
    const hintEl = (await camState()) !== 'granted' ? camHint() : null;
    const t0 = Date.now();
    try { return await getCamera(hint); } catch (e) { try { e.fast = Date.now() - t0 < 700; } catch { /* read-only */ } throw e; }
    finally { if (hintEl) hintEl.remove(); }
  }
  // Video / live pages: get the camera. If the browser refused WITHOUT showing its box (mobile Chrome does this after a few
  // "No"s, or when it wants a tap first), show a card on the same page with one big "Allow camera" button: the tap asks again
  // and the page goes on by itself. Still no box -> the steps, with the same button (no reload, no Home).
  // Resolves to the stream, or null (Not now / refused in the browser's box / left the page).
  async function camGate(v, hint, route) {
    try { return await askCamera(hint); }
    catch (e) {
      const why = await camReason(e);
      if (why !== 'phone' && why !== 'blocked') { v.innerHTML = ''; camDenied(e, { route, retry: () => go(route) }); return null; }
      return camCard(v, hint, route, why, false);
    }
  }
  function camCard(v, hint, route, why, stepsNow) {
    const here = location.hash;
    return new Promise((done) => {
      let over = false;
      const end = (val) => { if (over) return; over = true; window.removeEventListener('hashchange', left); done(val); };
      const left = () => end(null);
      window.addEventListener('hashchange', left);
      const draw = async (showSteps, err) => {
        let body = '<p>Video chat and lives need your camera and microphone.</p>';
        if (showSteps) { const { T } = await camDenied(err, { textOnly: true }); body = '<p class="cam-err">' + T.h + '</p><p>' + T.p + '</p>' + (T.more || ''); }
        v.innerHTML = '<div class="cam-card"><div class="mx-lock-ic">📷🎤</div><h3>Turn on camera &amp; mic</h3>' + body
          + '<div class="mx-lock-btns"><button type="button" class="btn" data-allow>' + (showSteps ? '✅ I did it · Try again' : '📷 Allow camera') + '</button><button type="button" class="btn sec" data-not>Not now</button></div></div>';
        v.querySelector('[data-not]').onclick = () => { end(null); go('home'); };
        const b = v.querySelector('[data-allow]');
        b.onclick = async () => {
          b.disabled = true; b.textContent = 'Waiting for your browser…';
          const hintEl = camHint(), t0 = Date.now();
          try { const st = await getCamera(hint); hintEl.remove(); if (location.hash !== here || over) { stopStream(st); return end(null); } end(st); }
          catch (e2) {
            hintEl.remove(); try { e2.fast = Date.now() - t0 < 700; } catch { /* read-only */ }
            if (location.hash !== here || over) return;
            const w = await camReason(e2);
            if (w === 'dismissed') { end(null); v.innerHTML = ''; camDenied(e2, { route, retry: () => go(route) }); return; } // said No in the box
            draw(true, e2); // still no box: show how to fix it, same button
          }
        };
      };
      draw(stepsNow, null);
    });
  }
  function camHint() {
    document.querySelectorAll('.cam-hint').forEach((x) => x.remove());
    const el = document.createElement('div'); el.className = 'cam-hint' + (isPhone() ? ' phone' : ''); el.setAttribute('role', 'status');
    el.innerHTML = isPhone()
      ? '<b>📷🎤 Your browser is asking for the camera</b><span>Choose <b>Allow while visiting the site</b> (or <b>Allow</b>), so we never ask again.</span>'
      : '<i>👆</i><span><b>Your browser is asking for the camera &amp; microphone</b>Choose <b>Allow while visiting the site</b>, so we never ask again.</span>';
    document.body.appendChild(el); return el;
  }

  // Chrome / Edge start a call at a very low bitrate and climb slowly, so the first seconds look blurry.
  // These SDP hints make the video start at a good bitrate and never drop below a floor (other browsers ignore them).
  function boostSdp(sdp, startKbps, minKbps) {
    const lines = sdp.split('\r\n'); let inVideo = false; const pts = [];
    for (const l of lines) {
      if (l.startsWith('m=')) inVideo = l.startsWith('m=video');
      const m = inVideo && /^a=rtpmap:(\d+) (VP8|VP9|H264|AV1)\//i.exec(l); if (m) pts.push(m[1]);
    }
    const extra = `x-google-start-bitrate=${startKbps};x-google-min-bitrate=${minKbps}`;
    const out = [];
    for (const l of lines) {
      const f = /^a=fmtp:(\d+) /.exec(l);
      if (f && pts.includes(f[1]) && !l.includes('x-google-start-bitrate')) { out.push(l + ';' + extra); pts.splice(pts.indexOf(f[1]), 1); continue; }
      out.push(l);
      const r = /^a=rtpmap:(\d+) /.exec(l); // codecs without an fmtp line (often VP8) get one
      if (r && pts.includes(r[1]) && !lines.some((x) => x.startsWith(`a=fmtp:${r[1]} `))) { out.push(`a=fmtp:${r[1]} ${extra}`); pts.splice(pts.indexOf(r[1]), 1); }
    }
    return out.join('\r\n');
  }

  // Small helper that manages one WebRTC connection and the signals that arrive early.
  // maxBitrate: the most video data per second this connection may send (higher = sharper).
  // sharp: on a slow network keep the resolution and lower the frame rate instead (lives), else balance both.
  function makePeer({ stream, sendSignal, onTrack, maxBitrate = 2500000, sharp = false }) {
    const pc = new RTCPeerConnection(ICE()); const pending = [];
    if (stream) stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.ontrack = (e) => onTrack && onTrack(e.streams[0]);
    pc.onicecandidate = (e) => e.candidate && sendSignal({ candidate: e.candidate });
    const tune = async () => {
      for (const sender of pc.getSenders()) {
        if (!sender.track || sender.track.kind !== 'video') continue;
        try {
          const params = sender.getParameters();
          if (!params.encodings || !params.encodings.length) params.encodings = [{}];
          params.encodings[0].maxBitrate = maxBitrate; params.encodings[0].maxFramerate = 30; params.encodings[0].scaleResolutionDownBy = 1;
          params.degradationPreference = sharp ? 'maintain-resolution' : 'balanced';
          await sender.setParameters(params);
        } catch { /* older browsers: keep their defaults */ }
      }
    };
    const startKbps = () => Math.round(Math.min(1500, maxBitrate / 1000)), minKbps = 300;
    const remote = (type, sdp) => pc.setRemoteDescription({ type, sdp: boostSdp(sdp, startKbps(), minKbps) });
    return {
      pc,
      async offer() { const o = await pc.createOffer(); await pc.setLocalDescription(o); sendSignal({ type: 'offer', sdp: o.sdp }); tune(); },
      async handle(d) {
        if (d.type === 'offer') { await remote('offer', d.sdp); pending.splice(0).forEach((c) => pc.addIceCandidate(c).catch(() => {})); const a = await pc.createAnswer(); await pc.setLocalDescription(a); sendSignal({ type: 'answer', sdp: a.sdp }); tune(); }
        else if (d.type === 'answer') { await remote('answer', d.sdp); pending.splice(0).forEach((c) => pc.addIceCandidate(c).catch(() => {})); }
        else if (d.candidate) { if (pc.remoteDescription) pc.addIceCandidate(d.candidate).catch(() => {}); else pending.push(d.candidate); }
      },
      setMaxBitrate(b) { if (b !== maxBitrate) { maxBitrate = b; tune(); } },
      close() { try { pc.close(); } catch { /* ignore */ } },
    };
  }
  // A live host sends one copy per viewer, so share an upload budget: few viewers = sharper video for each.
  const LIVE_UPLOAD_BUDGET = 8000000;
  const perViewerBitrate = (n) => Math.max(1000000, Math.min(2500000, Math.floor(LIVE_UPLOAD_BUDGET / Math.max(1, n))));
  const retuneLive = (peers) => { const b = perViewerBitrate(peers.size); peers.forEach((p) => p.setMaxBitrate(b)); };

  // ---------- keep the camera alive ----------
  // Phones stop a page's camera when another app takes it (the camera app, the photo picker) or the page goes to the
  // background, and viewers then see a black screen. keepCamera notices, gets the camera again when the page is back,
  // and swaps the new tracks into every open connection (no reconnect, the live / call simply continues).
  // get(): current stream · set(s): store + show the new one · peers(): open makePeer()s
  // away() / back(): optional, the page went to the background / came back (lives show "be right back").
  function keepCamera({ get, set, peers, hint, away, back }) {
    let busyNow = false, isAway = false;
    const dead = (st) => st.getTracks().some((t) => t.readyState === 'ended');
    async function check() {
      if (document.hidden || busyNow) return;
      const st = get();
      if (st && dead(st)) {
        busyNow = true;
        try {
          const fresh = await getCamera(hint);
          const on = (kind) => st.getTracks().filter((t) => t.kind === kind).every((t) => t.enabled); // keep "camera off" / paused as it was
          fresh.getTracks().forEach((t) => { t.enabled = on(t.kind); });
          for (const p of peers()) {
            for (const tr of p.pc.getTransceivers()) {
              const kind = tr.receiver && tr.receiver.track && tr.receiver.track.kind, nt = kind && fresh.getTracks().find((t) => t.kind === kind);
              if (nt && tr.sender && tr.currentDirection !== 'stopped') await tr.sender.replaceTrack(nt).catch(() => {});
            }
          }
          stopStream(st); set(fresh);
        } catch { toast('Your camera could not restart. Please check the camera permission.', 'error'); }
        finally { busyNow = false; }
      }
      if (isAway) { isAway = false; if (back) back(); }
    }
    const onVis = () => { if (document.hidden) { if (get() && !isAway) { isAway = true; if (away) away(); } } else check(); };
    document.addEventListener('visibilitychange', onVis); window.addEventListener('focus', check);
    const timer = setInterval(check, 2000); // another app took the camera while this page stayed open
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('focus', check); clearInterval(timer); };
  }

  // ---------- random text / video chat ----------
  // One page for the whole flow: it opens straight on the chat (or video) view with a Start button.
  // Start -> "looking for someone" -> connected -> Next / Stop, all without leaving the page.
  function chatScreen(mode) {
    return async (v) => {
      const isVideo = mode === 'video'; let partner = null, peer = null, media = null, tick = null, active = true;
      if (isVideo) { media = await camGate(v, 'motion', 'video'); if (!media) return; if (location.hash !== '#/video') { stopStream(media); return; } }
      v.innerHTML = `<div class="rc ${isVideo ? 'rc-video' : 'rc-text'}">
        ${isVideo
          ? `<div class="ad-wrap">${CNAds.slot('video', 'vert')}<div class="vids rc-vids"><video id="rv" autoplay playsinline></video><video id="lv" class="me" autoplay playsinline muted></video><div class="ov" id="vov" hidden></div><div class="rc-overlay" id="vst"></div><div class="vc-chat" id="vchat" hidden><div class="vc-msgs" id="vmsgs" aria-live="polite"></div><form class="vc-form" id="vf"><input id="vi" maxlength="300" placeholder="Say something…" autocomplete="off"><button class="vc-send" aria-label="Send"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.4 20.4l17.45-7.48a1 1 0 000-1.84L3.4 3.6a.99.99 0 00-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z"/></svg></button></form></div></div></div>`
          : `<div class="ad-wrap"><div class="chatbox wa"><div class="wa-head" id="chead" hidden></div><div class="msgs" id="msgs" aria-live="polite"></div></div>${CNAds.slot('chat', 'vert')}</div><form class="row mt rc-form wa-form" id="mf"><input id="mi" maxlength="500" placeholder="Press Start to chat" autocomplete="off" disabled><button class="wa-send" id="send" aria-label="Send" disabled><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.4 20.4l17.45-7.48a1 1 0 000-1.84L3.4 3.6a.99.99 0 00-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z"/></svg></button></form>`}
        <div class="ctrl rc-ctrl" id="ctrl"></div></div>`;
      const ctrl = $('#ctrl'); if (media) $('#lv').srcObject = media;
      const msgs = $('#msgs'), mi = $('#mi'), send = $('#send'), chead = $('#chead');
      // WhatsApp-style bubble: text plus the time it was sent / received.
      // media: a photo / video / GIF (Gmail users), shown above the text.
      const bubble = (text, mine, media) => addMsg(msgs, `${CN.media.html(media, { from: mine ? S.user.id : partner && partner.id, source: 'chat' })}${text ? (mine ? `<span class="wa-txt">${esc(text)}</span>` : CNTr.span(text, partner && partner.uiLang, 'wa-txt')) : ''}<span class="wa-time">${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>`, mine ? 'me' : 'them');
      const typing = (on) => { if (isVideo) return; mi.disabled = !on; send.disabled = !on; mi.placeholder = on ? 'Type a message...' : 'Press Start to chat'; if (on) mi.focus(); };
      // Video chat: live-stream style messages floating over the partner's video (last 6 only).
      const vmsgs = $('#vmsgs'), vchat = $('#vchat');
      const vline = (who, text, mine, media) => { const d = document.createElement('div'); d.className = 'vc-msg' + (mine ? ' mine' : ''); d.innerHTML = `<b>${who}</b> ${mine || !text ? esc(text || '') : CNTr.span(text, partner && partner.uiLang)}${CN.media.html(media, { from: mine ? S.user.id : partner && partner.id, source: 'chat', small: true })}`; vmsgs.appendChild(d); while (vmsgs.children.length > 6) vmsgs.firstChild.remove(); };
      const status = (html) => { if (isVideo) { $('#vst').hidden = !html; $('#vst').innerHTML = html || ''; } else if (html) addMsg(msgs, html, 'sys'); };

      const idle = (note) => {
        clearInterval(tick); partner = null; typing(false); if (chead) chead.hidden = true;
        if (isVideo) { $('#rv').srcObject = null; $('#vov').hidden = true; vchat.hidden = true; vmsgs.innerHTML = ''; }
        status(`${note ? `<b>${esc(note)}</b><br>` : ''}${isVideo ? `Press <b>Start</b> to meet a random person on video.<br><span class="small">Free · calls last ${S.cfg.freeVideoSeconds / 60} min. Be respectful.</span>` : 'Press <b>Start</b> to meet a random person. Be respectful, people can Report and Block you.'}`);
        ctrl.innerHTML = '<button class="btn rc-start" id="go">▶ Start</button>';
        $('#go').onclick = (e) => busy(e.target, search);
      };
      async function search() {
        if (isVideo && !media) {
          try { media = await askCamera('motion'); $('#lv').srcObject = media; }
          catch (e) { return camDenied(e, { retry: () => go('video'), route: 'video' }); }
        }
        const r = await emit('queue:join', { mode }); if (r.error) return toast(r.error, 'error');
        if (partner) return; // already matched while we were waiting for the reply
        status('<span class="loader rc-loader"></span> Looking for someone…');
        ctrl.innerHTML = '<button class="btn sec rc-start" id="cancel">Cancel</button>';
        $('#cancel').onclick = async () => { await emit('queue:leave'); idle(); };
      }
      function connected(m) {
        partner = m.partner; const sec = m.limitSec; let left = sec;
        ctrl.innerHTML = '<button class="btn" id="next">⏭ Next</button><button class="btn sec" id="stop">Stop</button><button class="btn sec" id="rep">⚑ Report</button><button class="btn danger" id="blk">🚫 Block</button>';
        if (isVideo) {
          status(''); $('#vov').hidden = false; vchat.hidden = false; vmsgs.innerHTML = ''; $('#vov').innerHTML = `${esc(partner.avatar)} ${esc(partner.displayName)} #${esc(partner.tag)} <span class="timer" id="tm"></span>`;
          peer = makePeer({ stream: media, sendSignal: (d) => sock().emit('rtc:signal', { data: d }), onTrack: (st) => { $('#rv').srcObject = st; } });
          if (m.initiator) peer.offer().catch(() => toast('Could not start the call', 'error'));
          if (sec) { tick = setInterval(() => { left--; const t = $('#tm'); if (t) t.textContent = `⏱ ${Math.max(0, left)}s free`; }, 1000); }
        } else {
          chead.hidden = false;
          chead.innerHTML = `<span class="wa-av">${esc(partner.avatar)}</span><span class="wa-who"><b>${esc(partner.displayName)} <small>#${esc(partner.tag)}</small></b><small><i class="wa-online"></i>online · Lv ${partner.level}</small></span>`;
          msgs.innerHTML = ''; addMsg(msgs, 'You are now connected. Say hi! 👋', 'sys'); typing(true);
        }
        $('#next').onclick = () => busy($('#next'), async () => { closePeer(); await emit('chat:next'); partner = null; if (!isVideo) msgs.innerHTML = ''; await search(); });
        $('#stop').onclick = async () => { closePeer(); await emit('chat:leave'); idle('Chat ended.'); };
        $('#rep').onclick = () => busy($('#rep'), async () => { const reason = prompt('What went wrong? (short reason)'); if (!reason) return; const r = await emit('chat:report', { reason }); r.error ? toast(r.error, 'error') : toast('Report sent to our team. Thank you.', 'success'); });
        $('#blk').onclick = () => busy($('#blk'), async () => { if (!confirm('Block this person? You will never be matched again.')) return; closePeer(); await emit('chat:block'); idle('Person blocked.'); });
      }
      if (isVideo) $('#vf').onsubmit = async (e) => { e.preventDefault(); if (!partner) return; const inp = $('#vi'), t = inp.value.trim(); if (!t) return; inp.value = ''; vline('You:', t, true); const r = await emit('chat:msg', { text: t }); if (r.error) toast(r.error, 'error'); };
      if (!isVideo) $('#mf').onsubmit = async (e) => { e.preventDefault(); if (!partner) return; const t = mi.value.trim(); if (!t) return; mi.value = ''; bubble(t, true); const r = await emit('chat:msg', { text: t }); if (r.error) toast(r.error, 'error'); };
      // Gmail users: emoji, GIFs, photos and videos in the chat box.
      const sendMedia = async ({ media }) => {
        if (!partner) return toast('Press Start and connect first', 'info');
        const r = await emit('chat:msg', { media }); if (r.error) return toast(r.error, 'error');
        if (isVideo) vline('You:', '', true, media); else bubble('', true, media);
      };
      if (isVideo) CN.media.attach($('#vf'), $('#vi'), { scope: 'video', send: sendMedia, liveVideo: () => (media ? $('#lv') : null) }); else CN.media.attach($('#mf'), mi, { scope: 'chat', send: sendMedia });
      S.leaveAsk = () => (partner ? (isVideo ? 'Leave this video call?' : 'Leave this chat?') : null);
      const unkeep = isVideo ? keepCamera({ get: () => media, set: (s) => { media = s; $('#lv').srcObject = s; }, peers: () => (peer ? [peer] : []) }) : () => {};
      const closePeer = () => { if (peer) { peer.close(); peer = null; } clearInterval(tick); };
      const onMatched = (m) => { if (active) connected(m); };
      const onMsg = ({ text, media }) => { if (!partner) return; if (isVideo) vline(`${esc(partner.avatar)} ${esc(partner.displayName)}:`, text, false, media); else bubble(text, false, media); };
      const onSignal = ({ data }) => { if (peer) peer.handle(data).catch(() => {}); };
      const onEnded = ({ reason }) => {
        closePeer(); const msg = { next: 'The other person moved to the next chat.', left: 'The other person left.', partner_left: 'The other person disconnected.', blocked: 'The chat ended.', free_limit: 'Free video time is over.' }[reason] || 'Chat ended.';
        refreshCounters(); idle(msg);
      };
      const refreshCounters = () => CN.refresh().catch(() => {}); // refresh() repaints the Free / 💎 pills in the top bar
      const onErr = ({ error }) => { toast(error, 'error'); idle(error); };
      sock().on('chat:matched', onMatched); sock().on('chat:msg', onMsg); sock().on('rtc:signal', onSignal); sock().on('chat:ended', onEnded); sock().on('chat:error', onErr); sock().on('wallet:changed', refreshCounters);
      idle();
      return async () => { active = false; unkeep(); closePeer(); stopStream(media); sock().off('chat:matched', onMatched); sock().off('chat:msg', onMsg); sock().off('rtc:signal', onSignal); sock().off('chat:ended', onEnded); sock().off('chat:error', onErr); sock().off('wallet:changed', refreshCounters); await emit('chat:leave'); };
    };
  }
  screens.text = chatScreen('text'); screens.video = chatScreen('video');

  // ---------- community group chat ----------
  // Left: WhatsApp-style group chat (with any lives I watch / my own live above it).
  // Right (a dropdown on mobile): online count, People | Friends, gender filter + search, me, then everyone else
  // (people who are live first, A–Z, then the rest A–Z). Group lives stay inside the community.
  const CAM_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="6" width="14" height="12" rx="3"/><path d="M16 10.5l6-3.5v10l-6-3.5z"/></svg>';
  const FILTER_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18l-7 8.5V19l-4 2v-7.5z"/></svg>';
  const SEND_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.4 20.4l17.45-7.48a1 1 0 000-1.84L3.4 3.6a.99.99 0 00-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z"/></svg>';
  // Server times are ISO ("...Z") or SQLite UTC ("YYYY-MM-DD HH:MM:SS").
  const clock = (t) => {
    const d = t ? new Date(/Z$|[+-]\d\d:?\d\d$/.test(t) ? t : String(t).replace(' ', 'T') + 'Z') : new Date(); if (isNaN(d)) return '';
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`; // older days (admin history) show the date too
  };

  const GROUPS_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.2"/><path d="M6.5 20a5.5 5.5 0 0111 0"/><circle cx="4.8" cy="10.5" r="2.2"/><circle cx="19.2" cy="10.5" r="2.2"/><path d="M1 19a4 4 0 014.2-3.8M23 19a4 4 0 00-4.2-3.8"/></svg>';
  const inviteUrl = (slug) => location.origin + '/app.html?g=' + encodeURIComponent(slug);
  async function copyLink(slug) {
    const url = inviteUrl(slug);
    try { await navigator.clipboard.writeText(url); toast('Invite link copied', 'success'); } catch { prompt('Copy this invite link:', url); }
  }
  // Join the wanted group; if that fails, fall back to the Public Group so the page always opens.
  async function joinGroup(params = {}) {
    let gid = +params.gid || 0, password = params.password;
    if (params.slug) { try { gid = (await api('/groups/link/' + encodeURIComponent(params.slug))).group.id; } catch (e) { toast(e.message, 'error'); gid = 0; } }
    for (let tries = 0; tries < 4; tries++) {
      const r = await emit('group:join', { gid, password }); if (!r.error) return r;
      if (r.needPassword && gid) { password = prompt((password ? r.error + '. ' : '') + 'This is a private group. Enter its password:'); if (password) continue; }
      else toast(r.error, 'error');
      if (!gid) return r;
      gid = 0; password = undefined;
    }
    return emit('group:join', { gid: 0 });
  }

  screens.group = async (v, params) => {
    // Coming back from a profile page returns to the same group.
    if (!params && S.backGroup && S.prevScreen === 'user') params = { gid: S.backGroup }; S.backGroup = null;
    const r = await joinGroup(params || {}); if (r.error) { v.innerHTML = `<div class="card"><p class="err">${esc(r.error)}</p><button class="btn" data-go="home">Back</button></div>`; return; }
    let cur = r.group;   // the group I am in: { id, slug, name, avatar, private, mine, main }
    let members = r.members || [], count = r.count, tab = 'people', q = '', gender = 'all', friendIds = new Set();
    let mine = null;      // my group live: { stream, cam, peers: Map(viewerId -> peer) }
    let watching = null;  // the live I am watching: { hostId, host, peer }
    const me = S.user;

    const groupsBtn = (cls) => `<button type="button" class="gp-btn ${cls}" data-gtoggle aria-haspopup="true" aria-expanded="false">${GROUPS_SVG}<span>Groups</span><i class="cm-caret">▾</i></button>`;
    v.innerHTML = `<div class="cm">
      <div class="gp-drop" id="gdrop" hidden>
        <div class="gp-tools"><input type="search" id="gq" placeholder="Search groups" autocomplete="off" aria-label="Search groups">
          <div class="cm-fwrap"><button type="button" class="cm-filter" id="gff" aria-label="Filter groups" aria-expanded="false">${FILTER_SVG}</button>
            <div class="cm-fmenu" id="gffm" hidden>${[['all', 'All groups'], ['public', '🌐 Public'], ['private', '🔒 Private']].map(([k, n]) => `<button type="button" data-gfil="${k}" class="${k === 'all' ? 'on' : ''}">${n}</button>`).join('')}</div></div>
          <button type="button" class="gp-add" id="gadd" aria-label="Create a new group" title="Create a new group">+</button></div>
        <div id="gform" hidden></div>
        <div class="gp-list" id="glist"><p class="cm-empty">Loading groups…</p></div>
      </div>
      <div class="cm-main">
        <div class="cm-bar">${groupsBtn('gp-mob')}${CNAds.slot('group-bar', 'strip', 'ad-mob')}<button class="cm-toggle" id="ptog" aria-expanded="false" aria-controls="panel" aria-label="People in the community" title="People"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="8" r="3.5"/><path d="M1.5 20a6.5 6.5 0 0113 0"/><path d="M16.5 7h6M16.5 11.5h6M17.5 16h5"/></svg></button></div>
        <div class="cm-stage" id="stage" hidden>
          <div class="cm-tile" id="wtile" hidden><video id="wv" autoplay playsinline></video><div class="cm-off" id="woff" hidden>📷 Camera off</div><div class="cm-tag" id="wtag"></div><button class="cm-x" id="wx" aria-label="Stop watching">✕</button></div>
          <div class="cm-tile cm-mine" id="mtile" hidden><video id="mv" autoplay playsinline muted></video><div class="cm-off" id="moff" hidden>📷 Camera off</div><div class="cm-tag">🔴 You · <span id="mviews">👁 0</span></div><button class="cm-x cm-end" id="mx">End live</button></div>
        </div>
        <div class="ad-wrap"><div class="chatbox wa cm-chat"><div class="wa-head gp-head" id="ghead"></div><div class="msgs" id="msgs" aria-live="polite"></div></div>${CNAds.slot('group-chat', 'vert')}</div>
        <form class="row wa-form cm-form" id="mf"><input id="mi" maxlength="400" placeholder="Message ${esc(cur.name)}..." autocomplete="off"><button class="wa-send" aria-label="Send">${SEND_SVG}</button></form>
      </div>
      <aside class="cm-panel" id="panel" aria-label="People in the community">
        ${CNAds.slot('group-people', 'strip', 'ad-desk')}
        <div class="cm-count"><i class="wa-online"></i><b id="cnt">${count}</b> online now</div>
        <div class="cm-tabs" role="tablist"><button role="tab" data-tab="people" class="on" aria-selected="true">People</button><button role="tab" data-tab="friends" aria-selected="false">Friends</button></div>
        <div class="cm-search"><input type="search" id="q" placeholder="Search username" autocomplete="off" aria-label="Search username"><div class="cm-fwrap"><button type="button" class="cm-filter" id="gf" aria-label="Filter by gender" aria-expanded="false">${FILTER_SVG}</button>
          <div class="cm-fmenu" id="gfm" hidden>${[['all', 'Everyone'], ['male', 'Male'], ['female', 'Female'], ['other', 'Other']].map(([k, n]) => `<button type="button" data-gender="${k}" class="${k === 'all' ? 'on' : ''}">${n}</button>`).join('')}</div></div></div>
        <div class="cm-list" id="list"></div>
      </aside></div>`;

    // ----- chat -----
    const box = $('#msgs');
    const bubbleHtml = (m, isMe) => `${isMe ? '' : `<button class="wa-name" data-u="${m.user.id}">${esc(m.user.avatar)} ${esc(m.user.displayName)}</button>`}${CN.media.html(m.media, { from: m.user.id, source: 'group' })}${m.text ? (isMe ? `<span class="wa-txt">${esc(m.text)}</span>` : CNTr.span(m.text, m.user.uiLang, 'wa-txt')) : ''}<span class="wa-time">${clock(m.t)}</span>`;
    let lastId = r.latestId || 0; // newest message id seen, to fetch what was missed after a network drop
    const draw = (m) => { const isMe = m.user.id === me.id; if (m.id > lastId) lastId = m.id; addMsg(box, bubbleHtml(m, isMe), isMe ? 'me' : 'them'); };
    // Normal users: only the last 15 minutes before joining. Admins: everything, with "Load older messages".
    const note = (html) => { const d = document.createElement('div'); d.className = 'msg sys'; d.innerHTML = html; return d; };
    let oldestId = r.history.length ? r.history[0].id : 0;
    box.appendChild(note(r.staff ? '🛡 Admin view · full chat history' : `Showing messages from the last ${r.historyMinutes || 15} minutes`));
    r.history.forEach(draw);
    if (!r.history.length) addMsg(box, `Say hi to everyone in ${esc(cur.name)} 👋`, 'sys');
    function olderButton() {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'gp-older'; b.textContent = 'Load older messages';
      box.insertBefore(b, box.firstChild.nextSibling); // under the "Admin view" note
      b.onclick = () => busy(b, async () => {
        const x = await emit('group:history', { beforeId: oldestId }); if (x.error) return toast(x.error, 'error');
        const keep = box.scrollHeight - box.scrollTop; // stay at the same place after adding above
        const frag = document.createDocumentFragment();
        x.history.forEach((m) => { const isMe = m.user.id === me.id; const d = document.createElement('div'); d.className = 'msg ' + (isMe ? 'me' : 'them'); d.innerHTML = bubbleHtml(m, isMe); frag.appendChild(d); });
        if (x.history.length) oldestId = x.history[0].id;
        b.after(frag); box.scrollTop = box.scrollHeight - keep;
        if (!x.hasMore) b.remove();
      });
    }
    if (r.staff && r.hasMore) olderButton();
    box.scrollTop = box.scrollHeight;
    $('#mf').onsubmit = async (e) => { e.preventDefault(); const t = $('#mi').value.trim(); if (!t) return; $('#mi').value = ''; draw({ user: me, text: t }); const x = await emit('group:msg', { text: t }); if (x.error) toast(x.error, 'error'); else if (x.id > lastId) lastId = x.id; };
    CN.media.attach($('#mf'), $('#mi'), { scope: 'group', liveVideo: () => (mine ? $('#mv') : null), send: async ({ media }) => {
      const x = await emit('group:msg', { media }); if (x.error) return toast(x.error, 'error');
      draw({ id: x.id, user: me, media, t: new Date().toISOString() });
    } });

    // Opening a profile leaves the community, which ends my live: ask first.
    const openProfile = (id) => { if (mine && !confirm('Opening a profile ends your live. Continue?')) return; S.backGroup = cur.id; go('user', { id }); };
    box.onclick = (e) => { const b = e.target.closest('[data-u]'); if (b) openProfile(+b.dataset.u); };

    // ----- people panel -----
    const camBtn = (attrs, on, label) => `<button class="cm-cam ${on ? 'on' : 'off'}" ${attrs} aria-label="${label}" title="${label}">${CAM_SVG}</button>`;
    const userRow = (m, extra) => `<div class="cm-u${extra || ''}"><button class="cm-who" data-u="${m.id}"><span class="cm-av">${esc(m.avatar)}</span><span class="cm-nm"><b>${esc(m.displayName)}${extra ? ' <em>(You)</em>' : ''}</b><small>#${esc(m.tag)} · ★ Lv ${m.level}</small></span></button>`;
    function drawList() {
      $('#cnt').textContent = count;
      // "shiva", "4209", "#4209" or "shiva#4209" (name + tag = one exact person)
      const needle = q.toLowerCase().replace(/^@/, ''), nt = needle.match(/^(.*?)\s*#\s*(\d{1,4})$/);
      const hit = (m) => {
        const nm = m.displayName.toLowerCase(), tg = String(m.tag);
        if (nt) return nm.startsWith(nt[1].trim()) && tg.startsWith(nt[2]);
        return nm.includes(needle) || tg.includes(needle);
      };
      const others = members.filter((m) => m.id !== me.id)
        .filter((m) => tab === 'people' || friendIds.has(m.id))
        .filter((m) => gender === 'all' || m.gender === gender)
        .filter((m) => !needle || hit(m))
        .sort((a, b) => (b.live - a.live) || a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }));
      const meLabel = !mine ? 'Go live in the community' : mine.cam ? 'Turn camera off' : 'Turn camera on';
      $('#list').innerHTML = userRow(me, ' cm-me') + camBtn('id="mycam"', mine && mine.cam, meLabel) + '</div>' +
        (others.length ? others.map((m) => userRow(m) + (m.live ? camBtn(`data-w="${m.id}"`, m.cam, `Watch ${esc(m.displayName)}'s live`) : '') + (cur.mine && !cur.main ? `<button class="cm-kick" data-kick="${m.id}" aria-label="Remove ${esc(m.displayName)} from this group" title="Remove from group">✕</button>` : '') + '</div>').join('')
          : `<p class="cm-empty">${tab === 'friends' ? 'None of your friends are here right now.' : needle || gender !== 'all' ? 'No one here matches.' : 'Nobody else is here yet.'}</p>`)
        + (needle ? `<button type="button" class="cm-findall" data-findall>🔎 Search everyone for “${esc(q)}”</button>` : '');
    }
    $('#list').onclick = (e) => {
      const w = e.target.closest('[data-w]'); if (w) return busy(w, () => watch(+w.dataset.w));
      const k = e.target.closest('[data-kick]');
      if (k) { const m = members.find((x) => x.id === +k.dataset.kick); if (m && confirm(`Remove ${m.displayName} from ${cur.name}? They can come back with the link. (To keep them out for 12 hours: ⚙ Settings → Ban)`)) busy(k, async () => { const x = await emit('group:kick', { userId: m.id }); x.error ? toast(x.error, 'error') : toast('Removed', 'success'); }); return; }
      if (e.target.closest('#mycam')) return busy($('#mycam'), toggleMyCam);
      if (e.target.closest('[data-findall]')) { if (mine && !confirm('Leaving ends your live. Continue?')) return; return go('friends', { q }); }
      const u = e.target.closest('[data-u]'); if (u) openProfile(+u.dataset.u);
    };
    $$('[data-tab]', v).forEach((b) => b.onclick = () => { tab = b.dataset.tab; $$('[data-tab]', v).forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); }); drawList(); });
    $('#q').oninput = (e) => { q = e.target.value.trim(); drawList(); };
    const gfm = $('#gfm');
    $('#gf').onclick = () => { gfm.hidden = !gfm.hidden; $('#gf').setAttribute('aria-expanded', !gfm.hidden); };
    gfm.onclick = (e) => { const b = e.target.closest('[data-gender]'); if (!b) return; gender = b.dataset.gender; $$('[data-gender]', gfm).forEach((x) => x.classList.toggle('on', x === b)); $('#gf').classList.toggle('active', gender !== 'all'); gfm.hidden = true; drawList(); };
    $('#ptog').onclick = () => { const open = $('#panel').classList.toggle('open'); $('#ptog').classList.toggle('open', open); $('#ptog').setAttribute('aria-expanded', open); };
    const loadFriends = async () => { try { const f = await api('/friends'); friendIds = new Set(f.friends.map((u) => u.id)); drawList(); } catch { /* list still works */ } };

    // ----- current group header -----
    function drawHead() {
      $('#ghead').innerHTML = `<span class="wa-av">${esc(cur.avatar)}</span><span class="wa-who"><b>${esc(cur.name)}${cur.private ? ' 🔒' : ''}</b><small>${cur.main ? 'Everyone starts here' : cur.description ? esc(cur.description) : cur.private ? 'Private group' : 'Public group'}${cur.mine ? ' · you own it' : ''}</small></span>
        ${CNAds.slot('group-head', 'strip')}<span class="gp-hbtns">${cur.slug ? `<button type="button" class="gp-hbtn" data-copy="${esc(cur.slug)}" aria-label="Copy invite link" title="Copy invite link">🔗</button>` : ''}${cur.mine && !cur.main ? '<button type="button" class="gp-set" data-editcur aria-label="Group settings" title="Group settings">⚙ Settings</button>' : ''}</span>`;
      const chat = $('.cm-chat'); chat.className = chat.className.replace(/\s?gth-\S+/g, '') + (cur.theme && cur.theme !== 'default' ? ' gth-' + cur.theme : '');
      $('#mi').placeholder = `Message ${cur.name}...`;
    }
    $('#ghead').onclick = async (e) => {
      const c = e.target.closest('[data-copy]'); if (c) return copyLink(c.dataset.copy);
      if (e.target.closest('[data-editcur]')) groupSettings(cur.id);
    };

    // ----- groups dropdown: search, Public / Private filter, create, list -----
    let groupsData = null, gfil = 'all', gq = '';
    const drop = $('#gdrop');
    const setToggles = (open) => $$('[data-gtoggle]').forEach((b) => { b.classList.toggle('open', open); b.setAttribute('aria-expanded', open); });
    async function openDrop() { drop.hidden = false; setToggles(true); await loadGroups(); }
    const closeDrop = () => { drop.hidden = true; setToggles(false); $('#gform').hidden = true; $('#gffm').hidden = true; };
    async function loadGroups() { try { groupsData = await api('/groups'); drawGroups(); } catch (e) { $('#glist').innerHTML = `<p class="cm-empty">${esc(e.message)}</p>`; } }
    function drawGroups() {
      if (!groupsData) return; const needle = gq.toLowerCase();
      const list = groupsData.groups.filter((g) => gfil === 'all' || (gfil === 'private') === g.private).filter((g) => !needle || g.name.toLowerCase().includes(needle));
      $('#glist').innerHTML = list.length ? list.map((g) => `<div class="gp-row${g.id === cur.id ? ' on' : ''}"><button type="button" class="gp-open" data-g="${g.id}"><span class="gp-av">${esc(g.avatar)}</span>
        <span class="gp-nm"><b>${esc(g.name)}${g.private ? ' 🔒' : ''}</b><small>👥 ${g.count} inside${g.main ? ' · everyone starts here' : ''}</small></span>${g.id === cur.id ? '<em class="gp-here">You are here</em>' : ''}</button>
        ${g.mine ? `<button type="button" class="gp-edit" data-edit="${g.id}" aria-label="Edit ${esc(g.name)}" title="Edit group">⚙</button>` : ''}</div>`).join('')
        : '<p class="cm-empty">No groups found.</p>';
    }
    // ----- group settings (owner only): info, privacy, background, members, bans, delete -----
    const THEMES = { default: 'Default', ocean: 'Ocean', sunset: 'Sunset', forest: 'Forest', night: 'Purple night', rose: 'Rose', gold: 'Gold', plain: 'Plain dark' };
    let gs = null; // the open settings window: { el, g, drawMembers }
    async function groupSettings(gid) {
      let d; try { d = await api('/groups'); } catch (e) { return toast(e.message, 'error'); }
      const g = d.groups.find((x) => x.id === gid); if (!g || !g.mine) return toast('Only the group owner can change settings', 'error');
      closeDrop(); if (gs) gs.el.remove();
      let av = g.avatar, priv = g.private, theme = g.theme || 'default';
      const el = document.createElement('div'); el.className = 'gs'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Group settings');
      el.innerHTML = `<form class="gs-card" novalidate>
        <div class="gs-head"><span class="gs-av" id="gsav">${esc(av)}</span><b>Group settings</b><button type="button" class="gp-close" data-gsx aria-label="Close">✕</button></div>
        <div class="gs-body">
          <section><h4>Info</h4>
            <label>Avatar</label><div class="gp-avs">${d.avatars.map((a) => `<button type="button" data-av="${a}" class="${a === av ? 'on' : ''}" aria-label="Avatar ${a}">${a}</button>`).join('')}</div>
            <label for="gsn">Group name</label><input id="gsn" maxlength="30" value="${esc(g.name)}" autocomplete="off">
            <label for="gsd">Description <small id="gsdc"></small></label><textarea id="gsd" maxlength="150" rows="2" placeholder="What is this group about?">${esc(g.description || '')}</textarea></section>
          <section><h4>Privacy</h4>
            <div class="cm-tabs"><button type="button" data-type="0">🌐 Public</button><button type="button" data-type="1">🔒 Private</button></div>
            <div id="gsw"><label for="gsp">Password</label><input id="gsp" type="password" maxlength="30" autocomplete="new-password" placeholder="${g.private ? 'Leave empty to keep the current password' : '4–30 characters'}"></div></section>
          <section><h4>Background</h4><div class="gs-themes">${Object.entries(THEMES).map(([k, n]) => `<button type="button" data-th="${k}" class="gth-sw gth-${k}${k === theme ? ' on' : ''}"><i></i><span>${n}</span></button>`).join('')}</div></section>
          <p class="err" id="gserr"></p><button class="btn block" id="gssave">Save changes</button>
          <section><h4>Members <small>(online now)</small></h4><div id="gsmem"></div></section>
          <section><h4>Banned</h4><div id="gsban"><p class="cm-empty">Loading…</p></div></section>
          <section><h4>Invite</h4><button type="button" class="btn sec block" data-copy="${esc(g.slug)}">🔗 Copy invite link</button></section>
          <section class="gs-danger"><h4>Danger zone</h4><button type="button" class="btn danger block" data-gsdel>🗑 Delete group</button></section>
        </div></form>`;
      document.body.appendChild(el);
      const q1 = (s) => el.querySelector(s), qa = (s) => [...el.querySelectorAll(s)];
      const setType = () => { qa('[data-type]').forEach((b) => b.classList.toggle('on', (b.dataset.type === '1') === priv)); q1('#gsw').hidden = !priv; };
      const count = () => { q1('#gsdc').textContent = q1('#gsd').value.length + '/150'; };
      setType(); count(); q1('#gsd').oninput = count;
      const here = gid === cur.id; // members are only known for the group I am in
      const drawMembers = () => {
        const list = here ? members.filter((m) => m.id !== me.id) : [];
        q1('#gsmem').innerHTML = !here ? '<p class="cm-empty">Open this group to see who is inside.</p>' : list.length
          ? list.map((m) => `<div class="gs-u"><span>${esc(m.avatar)} <b>${esc(m.displayName)}</b> <small>#${esc(m.tag)}</small></span><button type="button" class="btn sec sm" data-rm="${m.id}">Remove</button><button type="button" class="btn danger sm" data-ban="${m.id}">Ban</button></div>`).join('')
          : '<p class="cm-empty">Nobody else is here right now.</p>';
      };
      const loadBans = async () => {
        try { const x = await api(`/groups/${gid}/bans`);
          q1('#gsban').innerHTML = x.bans.length ? x.bans.map((u) => `<div class="gs-u"><span>${esc(u.avatar)} <b>${esc(u.displayName)}</b> <small>#${esc(u.tag)}</small>${u.until ? ` <small class="muted">· ${(() => { const m = Math.ceil((new Date(String(u.until).replace(' ', 'T') + 'Z') - Date.now()) / 60000); return m <= 0 ? 'opening now' : 'opens in ' + (m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : m + 'm'); })()}</small>` : ''}</span><button type="button" class="btn sec sm" data-unban="${u.id}">Unban</button></div>`).join('') : '<p class="cm-empty">No one is banned.</p>';
        } catch (e) { q1('#gsban').innerHTML = `<p class="cm-empty">${esc(e.message)}</p>`; }
      };
      drawMembers(); loadBans();
      const close = () => { el.remove(); gs = null; };
      gs = { el, drawMembers, close };
      const who = (id) => members.find((m) => m.id === id);
      el.onclick = async (e) => {
        if (e.target === el || e.target.closest('[data-gsx]')) return close();
        const a = e.target.closest('[data-av]'); if (a) { av = a.dataset.av; q1('#gsav').textContent = av; qa('[data-av]').forEach((x) => x.classList.toggle('on', x === a)); return; }
        const t = e.target.closest('[data-type]'); if (t) { priv = t.dataset.type === '1'; setType(); return; }
        const th = e.target.closest('[data-th]'); if (th) { theme = th.dataset.th; qa('[data-th]').forEach((x) => x.classList.toggle('on', x === th)); return; }
        const c = e.target.closest('[data-copy]'); if (c) return copyLink(c.dataset.copy);
        const rm = e.target.closest('[data-rm],[data-ban]');
        if (rm) {
          const ban = !!rm.dataset.ban, m = who(+(rm.dataset.ban || rm.dataset.rm)); if (!m) return;
          if (!confirm(ban ? `Ban ${m.displayName}? They cannot join ${g.name} for 12 hours (you can unban them sooner).` : `Remove ${m.displayName} from ${g.name}? They can come back with the link${g.private ? ' and password' : ''}.`)) return;
          return busy(rm, async () => { const x = await emit('group:kick', { userId: m.id, ban }); if (x.error) return toast(x.error, 'error'); toast(ban ? 'Banned' : 'Removed', 'success'); if (ban) loadBans(); });
        }
        const ub = e.target.closest('[data-unban]'); if (ub) return busy(ub, async () => { await api(`/groups/${gid}/bans/${ub.dataset.unban}`, { method: 'DELETE' }); toast('Unbanned. They can join again.', 'success'); loadBans(); });
        if (e.target.closest('[data-gsdel]')) {
          if (!confirm(`Delete ${g.name}? Its messages are removed and everyone inside goes back to the Public Group.`)) return;
          busy(e.target.closest('[data-gsdel]'), async () => { await api('/groups/' + g.id, { method: 'DELETE' }); toast('Group deleted', 'success'); close(); if (cur.id !== g.id && groupsData) loadGroups(); });
        }
      };
      q1('form').onsubmit = (e) => { e.preventDefault(); busy(q1('#gssave'), async () => {
        const body = { name: q1('#gsn').value, avatar: av, isPrivate: priv, password: priv ? q1('#gsp').value : '', description: q1('#gsd').value, theme };
        try {
          const x = await api('/groups/' + g.id, { method: 'PUT', body }); toast('Group saved', 'success'); q1('#gserr').textContent = ''; q1('#gsp').value = '';
          if (cur.id === g.id) { cur = { ...cur, ...x.group }; drawHead(); }
          if (groupsData) loadGroups();
        } catch (err) { q1('#gserr').textContent = err.message; }
      }); };
    }
    function showForm(g) { // g: a group I own (edit) or null (create)
      if (!g && groupsData && !groupsData.canCreate) return toast('You can create up to 3 groups. Delete one to make another.', 'error');
      const avatars = (groupsData && groupsData.avatars) || ['💬']; let av = g ? g.avatar : avatars[1] || avatars[0], priv = g ? g.private : false;
      const box2 = $('#gform'); box2.hidden = false;
      box2.innerHTML = `<form class="gp-form" id="gpf" novalidate><div class="gp-fhead"><b>${g ? 'Edit group' : 'Create a new group'}</b><button type="button" class="gp-close" data-fclose aria-label="Close">✕</button></div>
        <label>Avatar</label><div class="gp-avs">${avatars.map((a) => `<button type="button" data-av="${a}" class="${a === av ? 'on' : ''}" aria-label="Avatar ${a}">${a}</button>`).join('')}</div>
        <label for="gpn">Group name</label><input id="gpn" maxlength="30" value="${g ? esc(g.name) : ''}" placeholder="e.g. Tamil friends" autocomplete="off">
        <label>Who can join?</label><div class="cm-tabs"><button type="button" data-type="0">🌐 Public</button><button type="button" data-type="1">🔒 Private</button></div>
        <div id="gpw"><label for="gpp">Password</label><input id="gpp" type="password" maxlength="30" autocomplete="new-password" placeholder="${g && g.private ? 'Leave empty to keep the current password' : '4–30 characters'}"></div>
        <p class="err" id="gperr"></p><button class="btn block" id="gpsave">${g ? 'Save changes' : 'Create group'}</button>
        ${g ? `<div class="gp-frow"><button type="button" class="btn sec" data-copy="${esc(g.slug)}">🔗 Copy link</button><button type="button" class="btn danger" data-del="${g.id}">Delete group</button></div>` : ''}</form>`;
      const setType = () => { $$('[data-type]', box2).forEach((b) => b.classList.toggle('on', (b.dataset.type === '1') === priv)); $('#gpw').hidden = !priv; };
      setType(); $('#gpn').focus();
      box2.onclick = (e) => {
        const a = e.target.closest('[data-av]'); if (a) { av = a.dataset.av; $$('[data-av]', box2).forEach((x) => x.classList.toggle('on', x === a)); return; }
        const t = e.target.closest('[data-type]'); if (t) { priv = t.dataset.type === '1'; setType(); return; }
        if (e.target.closest('[data-fclose]')) { box2.hidden = true; return; }
        const c = e.target.closest('[data-copy]'); if (c) return copyLink(c.dataset.copy);
        const o = e.target.closest('[data-open]'); if (o) return switchTo(+o.dataset.open, true);
        const d = e.target.closest('[data-del]'); if (d) {
          if (!confirm(`Delete ${g.name}? Its messages are removed and everyone inside goes back to the Public Group.`)) return;
          busy(d, async () => { await api('/groups/' + g.id, { method: 'DELETE' }); toast('Group deleted', 'success'); box2.hidden = true; if (cur.id !== g.id) await loadGroups(); });
        }
      };
      $('#gpf').onsubmit = (e) => { e.preventDefault(); busy($('#gpsave'), async () => {
        const body = { name: $('#gpn').value, avatar: av, isPrivate: priv, password: priv ? $('#gpp').value : '' };
        try {
          if (g) { const x = await api('/groups/' + g.id, { method: 'PUT', body }); toast('Group saved', 'success'); box2.hidden = true; if (cur.id === g.id) { cur = { ...cur, ...x.group }; drawHead(); } await loadGroups(); }
          else { const x = await api('/groups', { method: 'POST', body }); showLink(x.group); loadGroups(); }
        } catch (err) { $('#gperr').textContent = err.message; }
      }); };
    }
    function showLink(g) { // after creating: the invite link to copy and share
      const box2 = $('#gform'); box2.hidden = false;
      box2.innerHTML = `<div class="gp-form"><div class="gp-fhead"><b>✅ ${esc(g.name)} is ready!</b><button type="button" class="gp-close" data-fclose aria-label="Close">✕</button></div>
        <p class="small muted">Copy this link and send it to people you want to invite${g.private ? ' (they also need the password)' : ''}.</p>
        <div class="gp-linkrow"><input readonly value="${esc(inviteUrl(g.slug))}" aria-label="Invite link" onclick="this.select()"><button type="button" class="btn sm" data-copy="${esc(g.slug)}">Copy</button></div>
        <button type="button" class="btn block" data-open="${g.id}">Open ${esc(g.name)}</button></div>`;
    }
    function switchTo(gid, owner) {
      if (gid === cur.id) return closeDrop();
      const g = groupsData && groupsData.groups.find((x) => x.id === gid);
      let password;
      if (g && g.private && !g.mine && !owner && !['admin', 'superadmin'].includes(me.role)) { /* staff enter without the password */ password = prompt(`"${g.name}" is private. Enter its password:`); if (!password) return; }
      if (mine && !confirm('Moving to another group ends your live. Continue?')) return;
      go('group', { gid, password });
    }
    $('#glist').onclick = (e) => {
      const ed = e.target.closest('[data-edit]'); if (ed) return groupSettings(+ed.dataset.edit);
      const o = e.target.closest('[data-g]'); if (o) switchTo(+o.dataset.g);
    };
    $('#gq').oninput = (e) => { gq = e.target.value.trim(); drawGroups(); };
    $('#gff').onclick = () => { const m = $('#gffm'); m.hidden = !m.hidden; $('#gff').setAttribute('aria-expanded', !m.hidden); };
    $('#gffm').onclick = (e) => { const b = e.target.closest('[data-gfil]'); if (!b) return; gfil = b.dataset.gfil; $$('[data-gfil]').forEach((x) => x.classList.toggle('on', x === b)); $('#gff').classList.toggle('active', gfil !== 'all'); $('#gffm').hidden = true; drawGroups(); };
    $('#gadd').onclick = () => showForm(null);
    // The Groups button sits in the top bar on laptops (outside this page), so listen on the document.
    const onDocClick = (e) => {
      if (e.target.closest('[data-gtoggle]')) { drop.hidden ? openDrop() : closeDrop(); return; }
      if (!drop.hidden && !e.target.closest('#gdrop') && document.contains(e.target)) closeDrop();
    };
    document.addEventListener('click', onDocClick);
    const topBar = document.querySelector('.top'); if (topBar) topBar.insertAdjacentHTML('afterbegin', groupsBtn('gp-top'));
    drawHead();

    // ----- lives (video area above the chat) -----
    const stageUpdate = () => { $('#stage').hidden = !mine && !watching; $('#wtile').hidden = !watching; $('#mtile').hidden = !mine; if (mine) $('#mviews').textContent = '👁 ' + mine.peers.size; };
    async function toggleMyCam() {
      if (!mine) {
        if (!S.user.gmail) return toast('Live is only for Gmail accounts. Sign in with Gmail to go live.', 'error');
        let stream; try { stream = await askCamera('detail'); } catch (e) { return camDenied(e, { home: false, retry: () => busy($('#mycam'), toggleMyCam) }); }
        const x = await emit('group:live-start'); if (x.error) { stopStream(stream); return toast(x.error, 'error'); }
        mine = { stream, cam: true, peers: new Map() }; $('#mv').srcObject = stream; $('#moff').hidden = true;
        toast('You are live in the community', 'success');
      } else {
        mine.cam = !mine.cam; mine.stream.getVideoTracks().forEach((t) => { t.enabled = mine.cam; });
        $('#moff').hidden = mine.cam; await emit('group:cam', { on: mine.cam });
      }
      stageUpdate(); drawList();
    }
    async function endMyLive() {
      if (!mine) return; const m = mine; mine = null;
      m.peers.forEach((p) => p.close()); stopStream(m.stream); $('#mv').srcObject = null;
      await emit('group:live-stop'); stageUpdate(); drawList();
    }
    $('#mx').onclick = () => endMyLive();
    S.leaveAsk = () => (mine ? 'Leaving ends your live in the community. Continue?' : null);
    // Phone camera taken by the camera app / photo picker: viewers see "camera off" meanwhile, then it comes back by itself.
    let autoOff = false;
    const unkeep = keepCamera({ hint: 'detail', get: () => mine && mine.stream, set: (s) => { if (!mine) return stopStream(s); mine.stream = s; $('#mv').srcObject = s; },
      peers: () => (mine ? [...mine.peers.values()] : []),
      away: () => { if (mine && mine.cam) { autoOff = true; emit('group:cam', { on: false }); } },
      back: () => { if (autoOff && mine && mine.cam) emit('group:cam', { on: true }); autoOff = false; } });
    const closeWatch = () => { if (!watching) return; if (watching.peer) watching.peer.close(); watching = null; $('#wv').srcObject = null; stageUpdate(); };
    async function watch(hostId) {
      if (watching && watching.hostId === hostId) return $('#wtile').scrollIntoView({ block: 'nearest' });
      closeWatch();
      const x = await emit('group:watch', { hostId }); if (x.error) return toast(x.error, 'error');
      watching = { hostId, host: x.host, peer: null };
      $('#wtag').innerHTML = `🔴 ${esc(x.host.avatar)} ${esc(x.host.displayName)}`; $('#woff').hidden = x.cam;
      stageUpdate(); $('#panel').classList.remove('open'); $('#ptog').classList.remove('open');
    }
    $('#wx').onclick = async () => { closeWatch(); await emit('group:unwatch'); };

    // ----- socket events -----
    const onMsg = (m) => { if (m.user.id !== me.id) draw(m); };
    const onMembers = (d) => { members = d.members; count = d.count; drawList(); if (gs) gs.drawMembers(); };
    const onViewer = ({ viewerId }) => { if (!mine) return; const p = makePeer({ stream: mine.stream, sharp: true, maxBitrate: perViewerBitrate(mine.peers.size + 1), sendSignal: (d) => sock().emit('group:signal', { to: viewerId, data: d }) }); mine.peers.set(viewerId, p); p.offer().catch(() => {}); retuneLive(mine.peers); stageUpdate(); };
    const onViewerLeft = ({ viewerId }) => { if (!mine) return; const p = mine.peers.get(viewerId); if (p) { p.close(); mine.peers.delete(viewerId); retuneLive(mine.peers); } stageUpdate(); };
    const onSignal = ({ from, data }) => {
      if (mine && mine.peers.has(from)) return mine.peers.get(from).handle(data).catch(() => {});
      if (watching && watching.hostId === from) {
        if (!watching.peer) watching.peer = makePeer({ sendSignal: (d) => sock().emit('group:signal', { to: from, data: d }), onTrack: (st) => { $('#wv').srcObject = st; } });
        watching.peer.handle(data).catch(() => {});
      }
    };
    const onCam = ({ hostId, on }) => { if (watching && watching.hostId === hostId) $('#woff').hidden = on; };
    const onLiveEnded = ({ hostId }) => { if (watching && watching.hostId === hostId) { closeWatch(); toast('That live has ended', 'info'); } };
    const onFriends = () => loadFriends();
    // Back online after a short drop: rejoin the same group quietly and add the messages that came meanwhile.
    const onReconnect = async () => {
      if (mine) { mine.peers.forEach((p) => p.close()); stopStream(mine.stream); mine = null; $('#mv').srcObject = null; toast('Connection dropped, your live ended', 'info'); }
      closeWatch(); stageUpdate();
      const x = await emit('group:join', { gid: cur.id, sinceId: lastId });
      if (x.error || !x.resumed) return go('group', x.error ? { gid: 0 } : { gid: cur.id });
      members = x.members; count = x.count; drawList();
      x.history.forEach((m) => { if (m.user.id === me.id) { if (m.id > lastId) lastId = m.id; } else draw(m); });
    };
    const onKicked = ({ groupId, reason }) => { if (groupId !== cur.id) return; toast(reason || 'You left the group', 'info'); go('group', { gid: 0 }); };
    const onInfo = ({ group }) => { if (group && group.id === cur.id) { cur = group; drawHead(); if (groupsData) loadGroups(); } };
    const events = { 'group:msg': onMsg, 'group:members': onMembers, 'group:viewer': onViewer, 'group:viewer-left': onViewerLeft, 'group:signal': onSignal, 'group:cam': onCam, 'group:live-ended': onLiveEnded, 'friends:changed': onFriends, 'group:kicked': onKicked, 'group:info': onInfo, connect: onReconnect };
    Object.entries(events).forEach(([ev, fn]) => sock().on(ev, fn));
    drawList(); loadFriends();

    return async () => {
      Object.entries(events).forEach(([ev, fn]) => sock().off(ev, fn)); unkeep();
      document.removeEventListener('click', onDocClick); $$('.gp-top').forEach((b) => b.remove()); if (gs) gs.close();
      if (mine) { mine.peers.forEach((p) => p.close()); stopStream(mine.stream); mine = null; }
      if (watching && watching.peer) watching.peer.close();
      await emit('group:leave');
    };
  };

  // ---------- public live ----------
  // Everything happens inside the video box, like a live stream: viewer count on top, chat floating bottom-left,
  // controls / gifts on the right. "Public Live" in the menu opens your own live page straight away
  // (camera preview first, Start makes it live). Other people's lives are opened from the Home page cards.
  const unliveUi = [];
  const gname = (u) => `${esc(u.avatar)} ${esc(u.displayName)}`;
  // Live chat lines over the video. Gifts get a green + gold highlight.
  function liveUi(box, countEl) {
    const line = (html, cls = '') => { const d = document.createElement('div'); d.className = 'vc-msg ' + cls; d.innerHTML = html; box.appendChild(d); while (box.children.length > 15) box.firstChild.remove(); };
    const onC = (m) => line(`<b>${gname(m.user)}</b> ${m.user.id === S.user.id || !m.text ? esc(m.text || '') : CNTr.span(m.text, m.user.uiLang)}${CN.media.html(m.media, { from: m.user.id, source: 'live', small: true })}`, m.user.id === S.user.id ? 'mine' : '');
    const onG = (g) => line(`<b class="lv-gname">${gname(g.user)}</b> sent 🎁 ${esc(g.gift)} <span class="lv-gprice">${g.price}💎</span>`, 'lv-gift');
    const onN = ({ viewers }) => { countEl.textContent = '👁 ' + viewers; };
    sock().on('live:comment', onC); sock().on('live:gift', onG); sock().on('live:count', onN);
    unliveUi.push(() => { sock().off('live:comment', onC); sock().off('live:gift', onG); sock().off('live:count', onN); });
    return line;
  }
  const chatForm = (ph) => `<form class="vc-form" id="mf"><input id="mi" maxlength="150" placeholder="${ph}" autocomplete="off"><button class="vc-send" aria-label="Send">${SEND_SVG}</button></form>`;
  // Gmail users: emoji, GIFs, photos and videos in the live chat (the server sends them back to everyone, me too).
  const liveMedia = (liveVideo) => CN.media.attach($('#mf'), $('#mi'), { scope: 'live', liveVideo, send: async ({ media }) => { const x = await emit('live:comment', { media }); if (x.error) toast(x.error, 'error'); } });
  const sendComment = (line) => async (e) => { e.preventDefault(); const t = $('#mi').value.trim(); if (!t) return; $('#mi').value = ''; const x = await emit('live:comment', { text: t }); if (x.error) toast(x.error, 'error'); };

  screens['live-host'] = async (v) => {
    let stream, peers = new Map(), state = 'preview', liveId = null, thumbTimer = null; // state: preview | live | paused
    // Only Gmail accounts can go live: others see why, and a way to sign in with Gmail (the camera is not opened).
    if (!S.user.gmail) {
      v.innerHTML = `<div class="card center lv-gmail"><div class="lv-gmail-ic">🔴</div><h2>Live is for Gmail accounts</h2>
        <p class="muted">To keep lives safe, only people signed in with Gmail can go live. You can still watch lives, comment and send gifts.</p>
        <button class="btn block" id="lvg">Sign in with Gmail</button><button class="btn sec block mt" data-go="home">Watch lives</button></div>`;
      $('#lvg').onclick = () => { if (S.user.isGuest && !confirm('You are using a Guest account. You can open it again from the login page on this device.\n\nLog out and sign in with Gmail?')) return; CN.logout('Sign in with Gmail to go live.'); };
      return;
    }
    stream = await camGate(v, 'detail', 'lives'); if (!stream) return; if (!/^#\/(lives|live-host)/.test(location.hash)) { stopStream(stream); return; }
    v.innerHTML = `<div class="vids lv-stage"><video id="lv" autoplay playsinline muted></video>
      <div class="lv-top"><span class="lv-badge" id="lvst"></span><span class="lv-count" id="vc">👁 0</span></div>
      <div class="lv-paused" id="lvp" hidden>⏸ Live paused<small>Press Start to continue</small></div>
      ${CNAds.slot('live', 'square', 'lv-ad')}
      <div class="vc-chat lv-chat"><div class="vc-msgs" id="msgs" aria-live="polite"></div><div id="mfwrap" hidden>${chatForm('Reply to your viewers…')}</div></div>
      <div class="lv-ctrl"><button class="lv-btn start" id="bstart">▶ Start</button><button class="lv-btn stop" id="bstop">⏸ Stop</button><button class="lv-btn end" id="bend">⏹ End Live</button></div></div>`;
    $('#lv').srcObject = stream; const line = liveUi($('#msgs'), $('#vc'));
    S.leaveAsk = () => (liveId ? 'End your live?' : null);
    $('#mf').onsubmit = sendComment(line); liveMedia(() => $('#lv'));
    // Camera app / photo picker on a phone: viewers see "paused" (not a black screen); it continues by itself when you are back.
    let autoPaused = false;
    const unkeep = keepCamera({ hint: 'detail', get: () => stream, set: (s) => { stream = s; $('#lv').srcObject = s; }, peers: () => [...peers.values()],
      away: () => { if (state === 'live') { autoPaused = true; emit('live:pause', { paused: true }); } },
      back: () => { if (autoPaused && state === 'live') emit('live:pause', { paused: false }); autoPaused = false; } });
    const draw = () => {
      $('#lvst').className = 'lv-badge ' + state; $('#lvst').textContent = { preview: '● Preview · not live yet', live: '● LIVE', paused: '⏸ PAUSED' }[state];
      $('#bstart').disabled = state === 'live'; $('#bstop').disabled = state !== 'live'; $('#bend').disabled = state === 'preview';
      $('#bstart').textContent = state === 'paused' ? '▶ Continue' : '▶ Start';
      $('#lvp').hidden = state !== 'paused'; $('#mfwrap').hidden = state === 'preview';
      $('.lv-ad').classList.toggle('ad-off', state !== 'preview'); // the ad sits on the video: only before you go live, never while viewers watch
      if (state === 'preview') $('#vc').textContent = '👁 0';
    };
    const tracks = (on) => stream.getTracks().forEach((t) => { t.enabled = on; });
    // A small portrait snapshot of the camera for the live cards on the home page.
    const snap = () => {
      const vid = $('#lv'); if (state !== 'live' || !vid || !vid.videoWidth) return;
      const W = 270, H = 480, c = document.createElement('canvas'); c.width = W; c.height = H;
      const scale = Math.max(W / vid.videoWidth, H / vid.videoHeight), sw = W / scale, sh = H / scale;
      const g = c.getContext('2d'); // not mirrored: the card looks the same as the live viewers will see
      g.drawImage(vid, (vid.videoWidth - sw) / 2, (vid.videoHeight - sh) / 2, sw, sh, 0, 0, W, H);
      sock().emit('live:thumb', { image: c.toDataURL('image/jpeg', 0.6) });
    };
    const closePeers = () => { peers.forEach((p) => p.close()); peers.clear(); };
    // Like busy(), but the buttons' enabled state comes from draw() afterwards.
    const act = (fn) => async (e) => { e.currentTarget.disabled = true; try { await fn(); } catch (err) { toast(err.message, 'error'); } finally { draw(); } };
    $('#bstart').onclick = act(async () => {
      if (state === 'preview') {
        const r = await emit('live:start', {}); if (r.error) return toast(r.error, 'error');
        liveId = r.liveId; $('#msgs').innerHTML = ''; line('🔴 You are live! Say hello to your viewers.', 'lv-sys');
        setTimeout(snap, 1500); thumbTimer = setInterval(snap, 8000);
      } else { const r = await emit('live:pause', { paused: false }); if (r.error) return toast(r.error, 'error'); }
      tracks(true); state = 'live'; draw();
    });
    $('#bstop').onclick = act(async () => { const r = await emit('live:pause', { paused: true }); if (r.error) return toast(r.error, 'error'); tracks(false); state = 'paused'; draw(); });
    // End Live: the live is cut for everyone and you go back to the Home page (leaving this page turns the camera off).
    $('#bend').onclick = async () => {
      if (!confirm('End your live?')) return;
      $('#bend').disabled = true; clearInterval(thumbTimer);
      await emit('live:end'); liveId = null; toast('Your live has ended', 'success'); go('home');
    };
    const onViewer = ({ viewerId }) => { const p = makePeer({ stream, sharp: true, maxBitrate: perViewerBitrate(peers.size + 1), sendSignal: (d) => sock().emit('live:signal', { to: viewerId, data: d }) }); peers.set(viewerId, p); p.offer().catch(() => {}); retuneLive(peers); };
    const onSignal = ({ from, data }) => { const p = peers.get(from); if (p) p.handle(data).catch(() => {}); };
    const onLeft = ({ viewerId }) => { const p = peers.get(viewerId); if (p) { p.close(); peers.delete(viewerId); retuneLive(peers); } };
    const onEnded = ({ reason }) => { toast(reason, 'info'); clearInterval(thumbTimer); closePeers(); tracks(true); liveId = null; state = 'preview'; draw(); }; // e.g. an admin stopped it
    sock().on('live:viewer', onViewer); sock().on('live:signal', onSignal); sock().on('live:viewer-left', onLeft); sock().on('live:ended', onEnded);
    draw();
    return async () => { unkeep(); clearInterval(thumbTimer); sock().off('live:viewer', onViewer); sock().off('live:signal', onSignal); sock().off('live:viewer-left', onLeft); sock().off('live:ended', onEnded); closePeers(); unliveUi.splice(0).forEach((f) => f()); stopStream(stream); if (liveId) await emit('live:end'); };
  };
  // The menu's "Public Live" opens your own live page directly.
  screens.lives = screens['live-host'];

  screens['live-watch'] = async (v, params) => {
    const id = params && params.id; if (!id) return go('home');
    const r = await emit('live:join', { liveId: id }); if (r.error) { v.innerHTML = `<div class="card"><p class="err">${esc(r.error)}</p><button class="btn" data-go="home">Back home</button></div>`; return; }
    let peer = null; const hostId = r.live.host.id;
    v.innerHTML = `<div class="vids lv-stage"><video id="rv" autoplay playsinline></video>
      <div class="lv-top"><span class="lv-badge live">● LIVE</span><span class="lv-host">${gname(r.live.host)}</span><span class="lv-count" id="vc">👁 ${r.live.viewers}</span></div>
      <div class="lv-paused" id="lvp" ${r.live.paused ? '' : 'hidden'}>⏸ The live is paused<small>It will continue soon</small></div>
      <div class="vc-chat lv-chat"><div class="vc-msgs" id="msgs" aria-live="polite"></div>${chatForm('Say something…')}</div>
      <div class="lv-ctrl"><button class="lv-btn gift" id="bgift" aria-expanded="false">🎁 Gift</button><button class="lv-btn" id="brep">⚑ Report</button><button class="lv-btn end" id="bleave">Leave</button></div>
      <div class="lv-gifts" id="gifts" hidden><b>Send a gift 💎</b>${Object.entries(S.cfg.gifts).map(([g, p]) => `<button data-g="${esc(g)}">🎁 ${esc(g)}<span>${p} 💎</span></button>`).join('')}</div></div>`;
    const line = liveUi($('#msgs'), $('#vc'));
    line(`You joined ${gname(r.live.host)}'s live. Be kind 💚`, 'lv-sys');
    $('#mf').onsubmit = sendComment(line); liveMedia();
    const onSignal = ({ from, data }) => { if (from !== hostId) return; if (!peer) peer = makePeer({ sendSignal: (d) => sock().emit('live:signal', { to: hostId, data: d }), onTrack: (s) => { $('#rv').srcObject = s; } }); peer.handle(data).catch(() => {}); };
    const onEnded = ({ reason }) => { toast(reason, 'info'); go('home'); };
    const onPaused = ({ paused }) => { $('#lvp').hidden = !paused; };
    sock().on('live:signal', onSignal); sock().on('live:ended', onEnded); sock().on('live:paused', onPaused);
    $('#bgift').onclick = () => { const g = $('#gifts'); g.hidden = !g.hidden; $('#bgift').setAttribute('aria-expanded', !g.hidden); };
    $$('[data-g]', v).forEach((b) => b.onclick = () => busy(b, async () => { const x = await emit('live:gift', { gift: b.dataset.g }); if (x.error) toast(x.error, 'error'); else { $('#gifts').hidden = true; CN.refresh(); } }));
    $('#bleave').onclick = () => go('home');
    $('#brep').onclick = () => busy($('#brep'), async () => { const reason = prompt('Why are you reporting this live?'); if (reason) { await api('/report', { method: 'POST', body: { targetId: hostId, source: 'live', reason } }); toast('Report sent. Thank you.', 'success'); } });
    return async () => { sock().off('live:signal', onSignal); sock().off('live:ended', onEnded); sock().off('live:paused', onPaused); unliveUi.splice(0).forEach((f) => f()); if (peer) peer.close(); await emit('live:leave'); };
  };
})();
