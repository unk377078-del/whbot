/* WHBot Pro - system health, backups and maintenance panel */
(function () {
    const TZ = 'Africa/Cairo';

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

    function reasonLabel(reason) {
        const map = {
            'manual': 'يدوية',
            'auto-daily': 'تلقائية يومية',
            'startup': 'عند التشغيل'
        };
        return map[reason] || reason || 'تلقائية';
    }

    function renderBackups(backups, keep) {
        const body = document.getElementById('systemBackupsBody');
        if (!body) return;
        setText('sysBackupKeep', String(keep || 7));

        if (!backups || backups.length === 0) {
            body.innerHTML = '<tr><td colspan="5" class="empty-cell">لا توجد نسخ احتياطية بعد. اضغط «نسخة احتياطية الآن».</td></tr>';
            return;
        }

        body.innerHTML = backups.map(function (b) {
            const verified = b.verified
                ? '<span class="badge badge-success">سليمة</span>'
                : '<span class="badge badge-warning">تحتاج مراجعة</span>';
            const auth = b.includesAuth ? 'نعم' : 'لا';
            return '<tr>' +
                '<td dir="ltr">' + escapeHtml(fmtDate(b.createdAt)) + '</td>' +
                '<td>' + escapeHtml(reasonLabel(b.reason)) + '</td>' +
                '<td>' + escapeHtml(b.sizeLabel || '—') + '</td>' +
                '<td>' + auth + '</td>' +
                '<td>' + verified + '</td>' +
                '</tr>';
        }).join('');
    }

    function renderInterrupted(list) {
        const card = document.getElementById('systemInterruptedCard');
        const body = document.getElementById('systemInterruptedBody');
        if (!card || !body) return;

        if (!list || list.length === 0) {
            card.hidden = true;
            body.innerHTML = '';
            return;
        }

        card.hidden = false;
        body.innerHTML = list.map(function (c) {
            const total = Number(c.total_targets) || 0;
            const done = (Number(c.sent_count) || 0);
            const progress = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
            return '<tr>' +
                '<td>' + escapeHtml(c.title || ('#' + c.id)) + '</td>' +
                '<td>' + escapeHtml(String(c.account_id || '—')) + '</td>' +
                '<td>' + done + ' / ' + (total || '؟') + ' (' + progress + '%)</td>' +
                '<td dir="ltr">' + escapeHtml(fmtDate(c.scheduled_at || c.created_at)) + '</td>' +
                '</tr>';
        }).join('');
    }

    function renderAlerts(status) {
        let alerts = 0;
        const interrupted = status.interruptedCampaigns || [];
        alerts += interrupted.length;

        const last = status.backups && status.backups.last;
        if (!last || !last.createdAt) {
            alerts += 1;
        } else if (Date.now() - Date.parse(last.createdAt) > 48 * 60 * 60 * 1000) {
            alerts += 1;
        }

        if (status.disk && status.disk.totalBytes > 0) {
            const freeRatio = status.disk.freeBytes / status.disk.totalBytes;
            if (freeRatio < 0.05) alerts += 1;
        }

        const badge = document.getElementById('navSystemAlerts');
        if (badge) {
            badge.textContent = String(alerts);
            badge.classList.toggle('is-empty', alerts === 0);
            badge.title = alerts === 0 ? 'لا توجد تنبيهات' : alerts + ' عنصر يحتاج انتباهك';
        }
    }

    async function loadSystemStatus(showToast) {
        try {
            const [statusRes, backupsRes] = await Promise.all([
                fetch('/api/system/status'),
                fetch('/api/system/backups')
            ]);
            const statusPayload = await statusRes.json();
            const backupsPayload = await backupsRes.json();

            if (!statusPayload.success) throw new Error(statusPayload.error || 'تعذر تحميل حالة النظام');
            const status = statusPayload.status;

            setText('sysDbSize', status.database.label);
            setText('sysUploadsSize', status.uploads.label + ' · ' + status.uploads.files + ' ملف');
            setText('sysLastBackup', status.backups.last
                ? fmtDate(status.backups.last.createdAt)
                : 'لا توجد نسخة');

            const license = status.license || {};
            if (license.active) {
                setText('sysLicenseNumbers', (license.usedNumbers || 0) + ' من ' + (license.maxNumbers || 0));
                setText('sysLicenseState', 'نشط · متبقي ' + (license.daysLeft || 0) + ' يوم');
                setText('sysLicensePackage', license.packageName || '—');
                setText('sysLicenseExpiry', fmtDate(license.expiresAt));
                setText('sysLicenseDevices', (license.registeredDevices || 0) + ' من ' + (license.maxDevices || 1));
            } else {
                setText('sysLicenseNumbers', '0');
                setText('sysLicenseState', 'غير مفعّل أو منتهي');
                setText('sysLicensePackage', license.packageName || '—');
                setText('sysLicenseExpiry', fmtDate(license.expiresAt));
                setText('sysLicenseDevices', '—');
            }

            setText('sysDiskFree', status.disk ? status.disk.freeLabel + ' متاحة' : 'غير متاح');

            const retention = document.getElementById('sysLogRetention');
            if (retention && document.activeElement !== retention) {
                retention.value = String(status.settings.logRetentionDays || 90);
            }

            renderBackups(backupsPayload.backups || [], backupsPayload.keep);
            renderInterrupted(status.interruptedCampaigns || []);
            renderAlerts(status);

            if (showToast && typeof showAlert === 'function') showAlert('تم تحديث حالة النظام', 'success');
            return status;
        } catch (err) {
            if (typeof showAlert === 'function') showAlert(err.message || 'تعذر تحميل حالة النظام', 'error');
            return null;
        }
    }

    async function runSystemBackup(btn) {
        if (btn) btn.disabled = true;
        try {
            const res = await fetch('/api/system/backup', { method: 'POST' });
            const data = await res.json();
            if (!data.success) throw new Error(data.error || 'فشل إنشاء النسخة الاحتياطية');
            if (typeof showAlert === 'function') {
                showAlert('تم إنشاء نسخة احتياطية (' + (data.backup.sizeLabel || '') + ')', 'success');
            }
            await loadSystemStatus(false);
        } catch (err) {
            if (typeof showAlert === 'function') showAlert(err.message, 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    async function runSystemCleanup(btn) {
        if (btn) btn.disabled = true;
        try {
            const res = await fetch('/api/system/cleanup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({})
            });
            const data = await res.json();
            if (!data.success) throw new Error(data.error || 'فشل التنظيف');
            const r = data.result;
            const message = 'تم حذف ' + r.deletedLogs + ' سجل إرسال قديم، و' +
                r.deletedOrphanFiles + ' ملف غير مستخدم (' + (r.freedLabel || '0 B') + ').';
            const out = document.getElementById('sysMaintenanceResult');
            if (out) out.textContent = message;
            if (typeof showAlert === 'function') showAlert(message, 'success');
            await loadSystemStatus(false);
        } catch (err) {
            if (typeof showAlert === 'function') showAlert(err.message, 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    async function saveSystemRetention(btn) {
        const input = document.getElementById('sysLogRetention');
        const days = Number(input && input.value);
        if (!Number.isFinite(days) || days < 7 || days > 3650) {
            if (typeof showAlert === 'function') showAlert('المدة يجب أن تكون بين 7 و 3650 يوماً', 'error');
            return;
        }
        if (btn) btn.disabled = true;
        try {
            const res = await fetch('/api/system/settings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ logRetentionDays: days })
            });
            const data = await res.json();
            if (!data.success) throw new Error(data.error || 'تعذر حفظ المدة');
            if (typeof showAlert === 'function') showAlert('تم حفظ مدة الاحتفاظ بالسجل: ' + days + ' يوم', 'success');
        } catch (err) {
            if (typeof showAlert === 'function') showAlert(err.message, 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    function openBackupFolderHint() {
        if (typeof showAlert === 'function') {
            showAlert('النسخ محفوظة داخل مجلد data/backups في مجلد البرنامج، كل نسخة في مجلد بتاريخها.', 'success');
        }
    }

    window.loadSystemStatus = loadSystemStatus;
    window.runSystemBackup = runSystemBackup;
    window.runSystemCleanup = runSystemCleanup;
    window.saveSystemRetention = saveSystemRetention;
    window.openBackupFolderHint = openBackupFolderHint;

    document.addEventListener('DOMContentLoaded', function () {
        // Warm the badge so the sidebar shows pending issues without opening the tab.
        setTimeout(function () { loadSystemStatus(false); }, 1500);
    });
})();
