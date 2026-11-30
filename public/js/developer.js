/* WHBot Pro - developer dashboard: clients, activation codes, validity, devices */
(function () {
    const TZ = 'Africa/Cairo';
    const TOKEN_KEY = 'whbAdminToken';
    let loaded = false;

    function token() {
        try {
            return window.sessionStorage.getItem(TOKEN_KEY) || '';
        } catch (err) {
            return '';
        }
    }

    function setToken(value) {
        try {
            if (value) window.sessionStorage.setItem(TOKEN_KEY, value);
            else window.sessionStorage.removeItem(TOKEN_KEY);
        } catch (err) {
            // ignore storage errors
        }
    }

    function esc(value) {
        return String(value === null || value === undefined ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fmtDate(value) {
        if (!value) return '—';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return '—';
        try {
            return date.toLocaleString('ar-EG', {
                timeZone: TZ,
                year: 'numeric', month: '2-digit', day: '2-digit',
                hour: '2-digit', minute: '2-digit'
            });
        } catch (err) {
            return date.toISOString().slice(0, 16).replace('T', ' ');
        }
    }

    function setText(id, text) {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    }

    function statusBadge(status) {
        const map = {
            active: ['badge-success', 'نشط'],
            unused: ['badge', 'غير مستخدم'],
            expired: ['badge-warning', 'منتهي'],
            revoked: ['badge-danger', 'ملغي']
        };
        const [cls, label] = map[status] || ['badge', status || '—'];
        return '<span class="' + cls + '">' + esc(label) + '</span>';
    }

    function remainingLabel(client) {
        if (client.status !== 'active') return '—';
        const days = Number(client.daysLeft || 0);
        const hours = Number(client.hoursLeft || 0);
        if (hours <= 24) return esc(hours + ' ساعة');
        return esc(days + ' يوم');
    }

    function devicesCell(client) {
        const devices = Array.isArray(client.devices) ? client.devices : [];
        const active = devices.filter((device) => !device.status || device.status === 'active');
        const head = active.length + ' / ' + (client.maxDevices || 1);
        if (!devices.length) return head;
        const lines = devices.map((device) => {
            const label = device.machineLabel ? esc(device.machineLabel) : 'جهاز';
            const id = device.machineId ? esc(String(device.machineId).slice(0, 12)) : '—';
            const seen = fmtDate(device.lastSeenAt);
            const revoked = device.status === 'revoked' ? ' <span class="badge badge-danger">ملغي</span>' : '';
            return '<div class="dev-device-line">' + label + ' · <code dir="ltr">' + id + '</code> · ' + seen + revoked + '</div>';
        }).join('');
        return '<details class="dev-devices"><summary>' + head + '</summary>' + lines + '</details>';
    }

    function renderRows(tbodyId, clients, options) {
        const body = document.getElementById(tbodyId);
        if (!body) return;
        const opts = options || {};
        if (!clients || !clients.length) {
            body.innerHTML = '<tr><td colspan="8" class="empty-cell">لا توجد أكواد بعد.</td></tr>';
            return;
        }
        body.innerHTML = clients.map((client) => {
            const code = opts.central
                ? '••••-' + esc(client.codeSuffix || '')
                : '<code dir="ltr">' + esc(client.code) + '</code>' +
                    (client.isThisMachine ? ' <span class="badge badge-success">هذا الجهاز</span>' : '');
            const numbers = Number(client.usedNumbers || 0) + ' / ' + Number(client.maxNumbers || 0);
            const action = opts.central
                ? '—'
                : '<button type="button" class="btn btn-sm btn-outline" onclick="revokeDeveloperCode(' + Number(client.id) + ')"' +
                    (client.status === 'revoked' ? ' disabled' : '') + '>إلغاء</button>';
            return '<tr>' +
                '<td>' + code + '</td>' +
                '<td>' + esc(client.packageName || '—') + '</td>' +
                '<td>' + statusBadge(client.status) + '</td>' +
                '<td dir="ltr">' + esc(fmtDate(client.expiresAt)) + '</td>' +
                '<td>' + remainingLabel(client) + '</td>' +
                '<td>' + numbers + '</td>' +
                '<td>' + devicesCell(client) + '</td>' +
                '<td dir="ltr">' + esc(fmtDate(client.lastSeenAt)) + '</td>' +
                '<td>' + action + '</td>' +
                '</tr>';
        }).join('');
    }

    function renderStats(stats) {
        if (!stats) return;
        setText('devStatClients', String(stats.clients || 0));
        setText('devStatActive', String(stats.active || 0));
        setText('devStatExpired', String(stats.expired || 0));
        setText('devStatDevices', String(stats.devices || 0));
        setText('devStatNumbers', (stats.numbersUsed || 0) + ' / ' + (stats.numbersAllowed || 0));
        setText('devStatExpiring', String(stats.expiringSoon || 0));
    }

    function renderUpdate(update) {
        const box = document.getElementById('devUpdateState');
        const btn = document.getElementById('devUpdateBtn');
        if (!box) return;
        if (!update) {
            box.textContent = '—';
            return;
        }
        setText('devVersionNow', 'v' + (update.current || '1.0.0'));
        if (update.status === 'update_available') {
            box.innerHTML = 'يتوفر إصدار جديد <strong>v' + esc(update.latest) + '</strong>. ' +
                (update.downloadUrl
                    ? '<a class="dev-link" href="' + esc(update.downloadUrl) + '" target="_blank" rel="noopener">تنزيل المثبّت</a>'
                    : '<a class="dev-link" href="' + esc(update.url || '#') + '" target="_blank" rel="noopener">صفحة الإصدار</a>');
        } else if (update.status === 'up_to_date') {
            box.textContent = 'البرنامج محدّث بالكامل (آخر إصدار v' + (update.latest || update.current) + ').';
        } else if (update.status === 'no_release') {
            box.textContent = 'لا يوجد إصدار منشور على GitHub بعد — أول إصدار تنشره سيصل لكل النسخ تلقائياً.';
        } else {
            box.textContent = update.message || update.error || 'تعذر التحقق من التحديثات الآن.';
        }
        if (btn) btn.disabled = false;
    }

    function showLock(message) {
        const panel = document.getElementById('devPanel');
        const lock = document.getElementById('devLockCard');
        if (panel) panel.hidden = true;
        if (lock) lock.hidden = false;
        if (message) setLockMessage(message, 'error');
    }

    function showPanel() {
        const panel = document.getElementById('devPanel');
        const lock = document.getElementById('devLockCard');
        if (panel) panel.hidden = false;
        if (lock) lock.hidden = true;
    }

    function setLockMessage(message, type) {
        const el = document.getElementById('devLockMessage');
        if (!el) return;
        el.textContent = message || '';
        el.style.color = type === 'error' ? 'var(--color-error)' : '';
    }

    async function adminFetch(url, options) {
        const request = Object.assign({}, options || {});
        request.headers = Object.assign({}, request.headers || {}, {
            'X-Admin-Token': token(),
            'Content-Type': 'application/json'
        });
        const response = await fetch(url, request);
        const payload = await response.json().catch(() => null);
        if (response.status === 401) {
            setToken('');
            throw new Error((payload && payload.error) || 'انتهت جلسة الإدارة. سجّل الدخول مرة أخرى.');
        }
        if (!response.ok || !payload || payload.success === false) {
            throw new Error((payload && payload.error) || 'تعذر تنفيذ الطلب.');
        }
        return payload;
    }

    async function loadDeveloperDashboard(force) {
        if (!token()) {
            showLock('');
            return;
        }
        showPanel();
        setText('devLastSync', 'جارٍ التحديث…');
        try {
            const payload = await adminFetch('/api/license/admin/clients' + (force ? '?forceUpdate=1' : ''));
            loaded = true;
            renderStats(payload.local && payload.local.stats);
            renderRows('devClientsBody', payload.local && payload.local.clients, {});
            renderUpdate(payload.update);

            const centralCard = document.getElementById('devCentralCard');
            const central = payload.central || { configured: false };
            if (centralCard) {
                centralCard.hidden = !central.configured;
                if (central.configured) {
                    const note = document.getElementById('devCentralNote');
                    if (note) {
                        note.textContent = central.error
                            ? central.error
                            : 'العملاء المسجلون على خدمة التراخيص المركزية (Firestore) — تُحدَّث من أجهزة العملاء نفسها.';
                    }
                    renderRows('devCentralBody', central.clients, { central: true });
                }
            }
            setText('devLastSync', 'آخر تحديث: ' + fmtDate(new Date().toISOString()));
        } catch (err) {
            showLock(err.message);
        }
    }

    async function submitPin(event) {
        event.preventDefault();
        const input = document.getElementById('devPinInput');
        const button = document.getElementById('devLoginBtn');
        const pin = (input && input.value || '').trim();
        if (!pin) {
            setLockMessage('أدخل كلمة مرور الإدارة.', 'error');
            return;
        }
        if (button) button.disabled = true;
        setLockMessage('جارٍ التحقق…', 'info');
        try {
            const response = await fetch('/api/license/admin/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ pin: pin })
            });
            const payload = await response.json().catch(() => null);
            if (response.ok && payload && payload.success) {
                setToken(payload.token);
                if (input) input.value = '';
                setLockMessage('');
                loadDeveloperDashboard(false);
                return;
            }
            if (payload && payload.code === 'ADMIN_NOT_CONFIGURED') {
                // First run: the PIN typed here becomes the owner password.
                const setupResponse = await fetch('/api/license/admin/setup', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ pin: pin })
                });
                const setupPayload = await setupResponse.json().catch(() => null);
                if (setupResponse.ok && setupPayload && setupPayload.success) {
                    setToken(setupPayload.token);
                    if (input) input.value = '';
                    setLockMessage('');
                    loadDeveloperDashboard(false);
                    return;
                }
                throw new Error((setupPayload && setupPayload.error) || 'تعذر إعداد كلمة مرور الإدارة.');
            }
            throw new Error((payload && payload.error) || 'كلمة مرور الإدارة غير صحيحة.');
        } catch (err) {
            setLockMessage(err.message, 'error');
        } finally {
            if (button) button.disabled = false;
        }
    }

    function logout() {
        setToken('');
        showLock('تم تسجيل الخروج.');
    }

    window.revokeDeveloperCode = async function (id) {
        if (!window.confirm('إلغاء هذا الكود؟ لن يعمل على أي جهاز بعدها.')) return;
        try {
            await adminFetch('/api/license/admin/codes/' + Number(id) + '/revoke', { method: 'POST' });
            loadDeveloperDashboard(false);
        } catch (err) {
            window.alert(err.message);
        }
    };

    window.loadDeveloperDashboard = loadDeveloperDashboard;
    window.devCheckUpdates = async function () {
        const button = document.getElementById('devUpdateBtn');
        if (button) button.disabled = true;
        setText('devUpdateState', 'جارٍ التحقق من GitHub…');
        try {
            const response = await fetch('/api/app/update?force=1');
            const payload = await response.json().catch(() => null);
            if (!response.ok || !payload || !payload.success) {
                throw new Error((payload && payload.error) || 'تعذر التحقق من التحديثات.');
            }
            renderUpdate(payload.update);
        } catch (err) {
            setText('devUpdateState', err.message);
        } finally {
            if (button) button.disabled = false;
        }
    };

    window.devLogout = logout;

    document.addEventListener('DOMContentLoaded', () => {
        const form = document.getElementById('devLoginForm');
        if (form) form.addEventListener('submit', submitPin);
        if (token() && !loaded) loadDeveloperDashboard(false);
    });
})();
