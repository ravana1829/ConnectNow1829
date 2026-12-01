/* ConnectNow real-time screens: random text chat, random video, community group chat, public live */
(() => {
  const { $, $$, esc, api, toast, busy, go, screens, emit, S } = CN;
  const sock = () => S.socket;
  const addMsg = (box, html, cls = '') => { const d = document.createElement('div'); d.className = 'msg ' + cls; d.innerHTML = html; box.appendChild(d); box.scrollTop = box.scrollHeight; };
  const ICE = () => ({ iceServers: S.cfg.iceServers });
  const stopStream = (st) => st && st.getTracks().forEach((t) => t.stop());

  // Small helper that manages one WebRTC connection and the signals that arrive early
  function makePeer({ stream, sendSignal, onTrack }) {
    const pc = new RTCPeerConnection(ICE()); const pending = [];
    if (stream) stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.ontrack = (e) => onTrack && onTrack(e.streams[0]);
    pc.onicecandidate = (e) => e.candidate && sendSignal({ candidate: e.candidate });
    return {
      pc,
      async offer() { const o = await pc.createOffer(); await pc.setLocalDescription(o); sendSignal({ type: 'offer', sdp: o.sdp }); },
      async handle(d) {
        if (d.type === 'offer') { await pc.setRemoteDescription({ type: 'offer', sdp: d.sdp }); pending.splice(0).forEach((c) => pc.addIceCandidate(c).catch(() => {})); const a = await pc.createAnswer(); await pc.setLocalDescription(a); sendSignal({ type: 'answer', sdp: a.sdp }); }
        else if (d.type === 'answer') { await pc.setRemoteDescription({ type: 'answer', sdp: d.sdp }); pending.splice(0).forEach((c) => pc.addIceCandidate(c).catch(() => {})); }
        else if (d.candidate) { if (pc.remoteDescription) pc.addIceCandidate(d.candidate).catch(() => {}); else pending.push(d.candidate); }
      },
      close() { try { pc.close(); } catch { /* ignore */ } },
    };
  }

  // ---------- random text / video chat ----------
  function chatScreen(mode) {
    return async (v) => {
      const isVideo = mode === 'video'; let partner = null, peer = null, media = null, tick = null, active = true;
      v.innerHTML = `<div class="row"><button class="btn sm sec fit" id="back">← Back</button><b class="grow">${isVideo ? '🎥 Random Video' : '💬 Random Chat'}</b><span class="pill fit" id="fl"></span></div>
        <div class="mt" id="stage"></div>`;
      const stage = $('#stage'), fl = $('#fl'); const paint = () => { fl.textContent = '🎁 ' + S.user.freeLeft + ' · 💎 ' + S.user.diamonds; }; paint();
      const idle = (note) => {
        clearInterval(tick); partner = null;
        stage.innerHTML = `<div class="card center">${note ? `<p>${esc(note)}</p>` : ''}<p class="muted">${isVideo ? 'You will be connected to a random person on video.' : 'You will be connected to a random person.'}<br>
          <span class="small">${S.user.freeLeft > 0 ? `${S.user.freeLeft} free connection(s) left.` : `Cost: ${isVideo ? S.cfg.videoCost : S.cfg.textCost} 💎 per connection.`}${isVideo ? ` Free calls last ${S.cfg.freeVideoSeconds / 60} min.` : ''}</span></p>
          <button class="btn block" id="go">Start</button><p class="small muted mt">Be respectful. People can Report and Block you.</p></div>`;
        $('#go').onclick = (e) => busy(e.target, search);
      };
      async function search() {
        if (isVideo && !media) {
          try { media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: true }); }
          catch { return toast('Camera and microphone permission is needed for video chat.', 'error'); }
        }
        const r = await emit('queue:join', { mode }); if (r.error) return toast(r.error, 'error');
        stage.innerHTML = `<div class="card center"><p>🔎 Looking for someone...</p><button class="btn sec" id="cancel">Cancel</button></div>`;
        $('#cancel').onclick = async () => { await emit('queue:leave'); idle(); };
      }
      function connected(m) {
        partner = m.partner; const sec = m.limitSec; let left = sec;
        stage.innerHTML = `${isVideo ? `<div class="vids"><video id="rv" autoplay playsinline></video><video id="lv" class="me" autoplay playsinline muted></video><div class="ov">${esc(partner.avatar)} ${esc(partner.displayName)} #${esc(partner.tag)} <span class="timer" id="tm"></span></div></div>`
          : `<div class="card"><div class="row"><span class="av fit">${esc(partner.avatar)}</span><b>${esc(partner.displayName)} <span class="muted small">#${esc(partner.tag)} · Lv ${partner.level}</span></b></div></div>`}
          ${isVideo ? '' : '<div class="chatbox"><div class="msgs" id="msgs" aria-live="polite"></div></div><form class="row mt" id="mf"><input id="mi" maxlength="500" placeholder="Type a message..." autocomplete="off"><button class="btn fit">Send</button></form>'}
          <div class="ctrl"><button class="btn" id="next">⏭ Next</button><button class="btn sec" id="stop">Stop</button><button class="btn sec" id="rep">⚑ Report</button><button class="btn danger" id="blk">🚫 Block</button></div>`;
        if (isVideo) {
          $('#lv').srcObject = media;
          peer = makePeer({ stream: media, sendSignal: (d) => sock().emit('rtc:signal', { data: d }), onTrack: (s) => { $('#rv').srcObject = s; } });
          if (m.initiator) peer.offer().catch(() => toast('Could not start the call', 'error'));
          if (sec) { tick = setInterval(() => { left--; const t = $('#tm'); if (t) t.textContent = `⏱ ${Math.max(0, left)}s free`; }, 1000); }
        } else {
          addMsg($('#msgs'), 'You are connected. Say hi! 👋', 'sys');
          $('#mf').onsubmit = async (e) => { e.preventDefault(); const t = $('#mi').value.trim(); if (!t) return; $('#mi').value = ''; addMsg($('#msgs'), esc(t), 'me'); const r = await emit('chat:msg', { text: t }); if (r.error) toast(r.error, 'error'); };
        }
        $('#next').onclick = () => busy($('#next'), async () => { closePeer(); await emit('chat:next'); await search(); });
        $('#stop').onclick = async () => { closePeer(); await emit('chat:leave'); idle(); };
        $('#rep').onclick = () => busy($('#rep'), async () => { const reason = prompt('What went wrong? (short reason)'); if (!reason) return; const r = await emit('chat:report', { reason }); r.error ? toast(r.error, 'error') : toast('Report sent to our team. Thank you.', 'success'); });
        $('#blk').onclick = () => busy($('#blk'), async () => { if (!confirm('Block this person? You will never be matched again.')) return; closePeer(); await emit('chat:block'); idle('Person blocked.'); });
      }
      const closePeer = () => { if (peer) { peer.close(); peer = null; } clearInterval(tick); };
      const onMatched = (m) => { if (active) connected(m); };
      const onMsg = ({ text }) => { const b = $('#msgs'); if (b) addMsg(b, esc(text)); };
      const onSignal = ({ data }) => { if (peer) peer.handle(data).catch(() => {}); };
      const onEnded = ({ reason }) => {
        closePeer(); const msg = { next: 'The other person moved to the next chat.', left: 'The other person left.', partner_left: 'The other person disconnected.', blocked: 'The chat ended.', free_limit: 'Free video time is over.' }[reason] || 'Chat ended.';
        refreshCounters(); idle(msg);
      };
      const refreshCounters = () => CN.refresh().then(paint).catch(() => {});
      const onErr = ({ error }) => { toast(error, 'error'); idle(error); };
      sock().on('chat:matched', onMatched); sock().on('chat:msg', onMsg); sock().on('rtc:signal', onSignal); sock().on('chat:ended', onEnded); sock().on('chat:error', onErr); sock().on('wallet:changed', refreshCounters);
      $('#back').onclick = () => go('home');
      idle();
      return async () => { active = false; closePeer(); stopStream(media); sock().off('chat:matched', onMatched); sock().off('chat:msg', onMsg); sock().off('rtc:signal', onSignal); sock().off('chat:ended', onEnded); sock().off('chat:error', onErr); sock().off('wallet:changed', refreshCounters); await emit('chat:leave'); };
    };
  }
  screens.text = chatScreen('text'); screens.video = chatScreen('video');

  // ---------- community group chat ----------
  screens.group = async (v) => {
    const r = await emit('group:join', {}); if (r.error) { v.innerHTML = `<div class="card"><p class="err">${esc(r.error)}</p><button class="btn" data-go="home">Back</button></div>`; return; }
    v.innerHTML = `<div class="row"><button class="btn sm sec fit" id="back">← Back</button><b class="grow">👥 ConnectNow Community</b><span class="pill fit" id="cnt">${r.count} online</span></div>
      <div class="chatbox mt"><div class="msgs" id="msgs" aria-live="polite"></div></div><form class="row mt" id="mf"><input id="mi" maxlength="400" placeholder="Message everyone..." autocomplete="off"><button class="btn fit">Send</button></form>`;
    const box = $('#msgs');
    const draw = (m) => { const mine = m.user.id === S.user.id; addMsg(box, `${mine ? '' : `<span class="who">${esc(m.user.avatar)} ${esc(m.user.displayName)} #${esc(m.user.tag)} <button class="x" data-rep="${m.user.id}" title="Report">⚑</button><button class="x" data-blk="${m.user.id}" title="Block">🚫</button></span>`}${esc(m.text)}`, mine ? 'me' : ''); };
    r.history.forEach(draw);
    const onMsg = (m) => { if (m.user.id !== S.user.id) draw(m); }, onCnt = ({ count }) => { const c = $('#cnt'); if (c) c.textContent = count + ' online'; };
    sock().on('group:msg', onMsg); sock().on('group:count', onCnt);
    $('#mf').onsubmit = async (e) => { e.preventDefault(); const t = $('#mi').value.trim(); if (!t) return; $('#mi').value = ''; draw({ user: S.user, text: t }); const x = await emit('group:msg', { text: t }); if (x.error) toast(x.error, 'error'); };
    box.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; busy(b, async () => {
      if (b.dataset.rep) { const reason = prompt('Why are you reporting this person?'); if (reason) { await api('/report', { method: 'POST', body: { targetId: +b.dataset.rep, source: 'group', reason } }); toast('Report sent. Thank you.', 'success'); } }
      if (b.dataset.blk && confirm('Block this person? You will not see their messages.')) { await api('/blocks', { method: 'POST', body: { userId: +b.dataset.blk } }); toast('Blocked', 'success'); }
    }); };
    $('#back').onclick = () => go('home');
    return async () => { sock().off('group:msg', onMsg); sock().off('group:count', onCnt); await emit('group:leave'); };
  };

  const unliveUi = [];
  // ---------- public live ----------
  screens.lives = async (v) => {
    const draw = async () => {
      const list = await api('/lives');
      v.innerHTML = `<h2>🔴 Public Live</h2><button class="btn block" id="gl">Go Live</button><p class="small muted">Up to ${8} viewers can watch you. Keep it friendly — admins can stop any live.</p>
        <div class="card list">${list.length ? list.map((l) => `<div class="item"><span class="av fit">${esc(l.host.avatar)}</span><div class="grow"><b>${esc(l.title)}</b><br><span class="small muted">${esc(l.host.displayName)} · 👁 ${l.viewers}</span></div><button class="btn sm fit" data-w="${l.id}">Watch</button></div>`).join('') : '<p class="muted center">Nobody is live right now.</p>'}</div>`;
      $('#gl').onclick = () => go('live-host');
      $$('[data-w]', v).forEach((b) => b.onclick = () => go('live-watch', { id: +b.dataset.w }));
    };
    await draw(); const on = () => draw().catch(() => {}); sock().on('live:list-changed', on);
    return () => sock().off('live:list-changed', on);
  };
  screens['live-host'] = async (v) => {
    let stream, peers = new Map();
    try { stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true }); } catch { v.innerHTML = '<div class="card"><p class="err">Camera and microphone permission is needed to go live.</p><button class="btn" data-go="lives">Back</button></div>'; return; }
    v.innerHTML = `<div class="card"><label for="lt">Live title</label><input id="lt" maxlength="60" placeholder="e.g. Let's talk music"><button class="btn block mt" id="st">Start Live</button></div><div id="stage" hidden></div>`;
    let liveId = null; const onViewer = ({ viewerId }) => { const p = makePeer({ stream, sendSignal: (d) => sock().emit('live:signal', { to: viewerId, data: d }) }); peers.set(viewerId, p); p.offer().catch(() => {}); };
    const onSignal = ({ from, data }) => { const p = peers.get(from); if (p) p.handle(data).catch(() => {}); };
    const onLeft = ({ viewerId }) => { const p = peers.get(viewerId); if (p) { p.close(); peers.delete(viewerId); } };
    const onEnded = ({ reason }) => { toast(reason, 'info'); go('lives'); };
    sock().on('live:viewer', onViewer); sock().on('live:signal', onSignal); sock().on('live:viewer-left', onLeft); sock().on('live:ended', onEnded);
    $('#st').onclick = (e) => busy(e.target, async () => {
      const r = await emit('live:start', { title: $('#lt').value }); if (r.error) return toast(r.error, 'error'); liveId = r.liveId;
      v.innerHTML = `<div class="vids"><video id="lv" autoplay playsinline muted style="transform:scaleX(-1)"></video><div class="ov">🔴 LIVE <span id="vc">👁 0</span></div></div><div class="chatbox" style="height:260px"><div class="msgs" id="msgs"></div></div><div class="ctrl"><button class="btn danger" id="end">End Live</button></div>`;
      $('#lv').srcObject = stream; liveUi($('#msgs'), $('#vc'));
      $('#end').onclick = () => go('lives');
    });
    return async () => { sock().off('live:viewer', onViewer); sock().off('live:signal', onSignal); sock().off('live:viewer-left', onLeft); sock().off('live:ended', onEnded); peers.forEach((p) => p.close()); unliveUi.splice(0).forEach((f) => f()); stopStream(stream); await emit('live:end'); };
  };
  
  function liveUi(box, countEl) { // comments, gifts and viewer count shared by host and viewer
    const onC = (m) => addMsg(box, `<span class="who">${esc(m.user.avatar)} ${esc(m.user.displayName)}</span>${esc(m.text)}`);
    const onG = (g) => addMsg(box, `🎁 <b>${esc(g.user.displayName)}</b> sent a ${esc(g.gift)} (${g.price}💎)`, 'sys');
    const onN = ({ viewers }) => { countEl.textContent = '👁 ' + viewers; };
    sock().on('live:comment', onC); sock().on('live:gift', onG); sock().on('live:count', onN);
    unliveUi.push(() => { sock().off('live:comment', onC); sock().off('live:gift', onG); sock().off('live:count', onN); });
  }
  screens['live-watch'] = async (v, { id }) => {
    const r = await emit('live:join', { liveId: id }); if (r.error) { v.innerHTML = `<div class="card"><p class="err">${esc(r.error)}</p><button class="btn" data-go="lives">Back</button></div>`; return; }
    let peer = null; const hostId = r.live.host.id;
    v.innerHTML = `<div class="vids"><video id="rv" autoplay playsinline></video><div class="ov">🔴 ${esc(r.live.title)} · ${esc(r.live.host.displayName)} <span id="vc">👁 ${r.live.viewers}</span></div></div>
      <div class="gifts">${Object.entries(S.cfg.gifts).map(([g, p]) => `<button class="btn sm sec" data-g="${esc(g)}">🎁 ${esc(g)} ${p}💎</button>`).join('')}</div>
      <div class="chatbox" style="height:220px"><div class="msgs" id="msgs"></div></div><form class="row mt" id="mf"><input id="mi" maxlength="150" placeholder="Say something..." autocomplete="off"><button class="btn fit">Send</button></form>
      <div class="ctrl"><button class="btn sec" id="lv">Leave</button><button class="btn sec" id="rep">⚑ Report</button></div>`;
    const onSignal = ({ from, data }) => { if (from !== hostId) return; if (!peer) peer = makePeer({ sendSignal: (d) => sock().emit('live:signal', { to: hostId, data: d }), onTrack: (s) => { $('#rv').srcObject = s; } }); peer.handle(data).catch(() => {}); };
    const onEnded = ({ reason }) => { toast(reason, 'info'); go('lives'); };
    sock().on('live:signal', onSignal); sock().on('live:ended', onEnded); liveUi($('#msgs'), $('#vc'));
    $('#mf').onsubmit = async (e) => { e.preventDefault(); const t = $('#mi').value.trim(); if (!t) return; $('#mi').value = ''; const x = await emit('live:comment', { text: t }); if (x.error) toast(x.error, 'error'); };
    $$('[data-g]', v).forEach((b) => b.onclick = () => busy(b, async () => { const x = await emit('live:gift', { gift: b.dataset.g }); if (x.error) toast(x.error, 'error'); else CN.refresh(); }));
    $('#lv').onclick = () => go('lives');
    $('#rep').onclick = () => busy($('#rep'), async () => { const reason = prompt('Why are you reporting this live?'); if (reason) { await api('/report', { method: 'POST', body: { targetId: hostId, source: 'live', reason } }); toast('Report sent. Thank you.', 'success'); } });
    return async () => { sock().off('live:signal', onSignal); sock().off('live:ended', onEnded); unliveUi.splice(0).forEach((f) => f()); if (peer) peer.close(); await emit('live:leave'); };
  };
})();
