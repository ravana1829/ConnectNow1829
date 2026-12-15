(() => {
  const $ = (selector) => document.querySelector(selector);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const key = 'cn_super_admin';
  let token = sessionStorage.getItem(key);
  const toast = (message, error = false) => {
    const node = $('#toast');
    node.textContent = message;
    node.className = 'super-toast show' + (error ? ' error' : '');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { node.className = 'super-toast'; }, 3500);
  };
  async function api(path, options = {}) {
    const response = await fetch('/api/super-admin' + path, {
      method: options.method || 'GET',
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) { sessionStorage.removeItem(key); token = null; showLogin(); }
    if (!response.ok) throw new Error(data.error || 'Request failed. Please try again.');
    return data;
  }
  function showLogin() {
    $('#login').hidden = false;
    $('#console').hidden = true;
  }
  async function loadAdmins() {
    const list = $('#admin-list');
    list.innerHTML = '<p class="muted">Loading administrator accounts…</p>';
    try {
      const admins = await api('/admins');
      $('#admin-count').textContent = String(admins.length).padStart(2, '0');
      list.innerHTML = admins.length ? admins.map((admin) => `<article class="super-admin-row">
        <span class="super-avatar">${esc((admin.display_name || 'A').slice(0, 1).toUpperCase())}</span>
        <span class="super-admin-info"><b>${esc(admin.display_name)}</b><small>${esc(admin.email)}</small></span>
        <button class="btn sm sec" data-remove="${admin.id}" aria-label="Remove ${esc(admin.email)}">Remove</button>
      </article>`).join('') : '<p class="empty-state">No admin accounts yet. Create one above.</p>';
    } catch (error) {
      list.innerHTML = `<p class="err">${esc(error.message)}</p><button class="btn sm sec" id="retry-admins">Retry</button>`;
      $('#retry-admins').onclick = loadAdmins;
    }
  }
  async function loadDevices(q = '') {
    const list = $('#device-list');
    list.innerHTML = '<p class="muted">Loading devices…</p>';
    try {
      const devices = await api('/devices?q=' + encodeURIComponent(q));
      $('#device-count').textContent = String(devices.length).padStart(2, '0');
      list.innerHTML = devices.length ? `<div class="tw"><table><tr><th>Device</th><th>Accounts</th><th>Users</th><th>IP addresses</th></tr>${devices.map((d) => `<tr>
        <td><b title="${esc(d.device_id)}">#${esc(d.device_id.slice(0, 8))}</b><br><span class="muted small">last ${esc(d.last_seen)}</span></td>
        <td><b class="${d.accounts > 1 ? 'err' : ''}">${d.accounts}</b><br><span class="muted small">${d.logins} logins</span></td>
        <td>${d.users.map((u) => `${esc(u.display_name)} #${esc(u.tag)} <span class="muted small">(ID ${u.id}${u.is_guest ? ' · guest' : ''}${u.banned ? ' · banned' : ''}${u.deleted ? ' · deleted' : ''})</span>`).join('<br>')}</td>
        <td>${(d.ips || []).map((ip) => `${esc(ip.ip)} <span class="muted small">(${ip.logins}×, last ${esc(ip.last_seen)})</span>`).join('<br>') || '—'}</td></tr>`).join('')}</table></div>` : '<p class="empty-state">No device data yet.</p>';
    } catch (error) {
      list.innerHTML = `<p class="err">${esc(error.message)}</p>`;
    }
  }
  function start() {
    $('#login').hidden = true;
    $('#console').hidden = false;
    loadAdmins();
    loadDevices();
  }
  $('#device-form').onsubmit = (event) => { event.preventDefault(); loadDevices($('#device-q').value); };
  $('#login-form').onsubmit = async (event) => {
    event.preventDefault();
    const error = $('#login-error');
    error.textContent = '';
    const button = event.currentTarget.querySelector('button');
    button.disabled = true;
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: $('#email').value, password: $('#password').value }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not sign in.');
      if (data.user.role !== 'superadmin') throw new Error('This account is not a Super Admin.');
      token = data.token;
      sessionStorage.setItem(key, token);
      await api('/admins');
      start();
    } catch (requestError) {
      error.textContent = requestError.message;
      token = null;
      sessionStorage.removeItem(key);
    } finally { button.disabled = false; }
  };
  $('#admin-form').onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button');
    const error = $('#admin-error');
    error.textContent = '';
    button.disabled = true;
    try {
      await api('/admins', { method: 'POST', body: {
        displayName: form.elements.displayName.value,
        email: form.elements.email.value,
        password: form.elements.password.value,
      } });
      form.reset();
      toast('Admin account created.');
      await loadAdmins();
    } catch (requestError) { error.textContent = requestError.message; }
    finally { button.disabled = false; }
  };
  $('#admin-list').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-remove]');
    if (!button || !confirm('Remove this administrator account? They will lose access immediately.')) return;
    button.disabled = true;
    try {
      await api('/admins/' + encodeURIComponent(button.dataset.remove), { method: 'DELETE' });
      toast('Admin account removed.');
      await loadAdmins();
    } catch (error) { toast(error.message, true); button.disabled = false; }
  });
  $('#purge-form').onsubmit = async (event) => {
    event.preventDefault();
    if (!confirm('This permanently deletes all application data except your Super Admin account. Continue?')) return;
    const form = event.currentTarget;
    const button = form.querySelector('button');
    const error = $('#purge-error');
    error.textContent = '';
    button.disabled = true;
    try {
      await api('/purge', { method: 'POST', body: { confirmation: $('#purge-word').value, password: $('#purge-password').value } });
      form.reset();
      toast('Application data purged. Default settings restored.');
      await loadAdmins();
    } catch (requestError) { error.textContent = requestError.message; }
    finally { button.disabled = false; }
  };
  $('#logout').onclick = () => { sessionStorage.removeItem(key); token = null; showLogin(); };
  if (token) api('/admins').then(start).catch(() => { token = null; sessionStorage.removeItem(key); showLogin(); });
  else showLogin();
})();
