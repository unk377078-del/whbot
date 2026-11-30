/* WHBot Pro - customer insights (product lines, inactivity, AI assistant settings) */
(function () {
    const TZ = 'Africa/Cairo';
    let lastInsights = null;

    function fmtDate(value) {
        if (!value) return '—';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return '—';
        try {
            return date.toLocaleDateString('ar-EG', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
        } catch (err) {
            return date.toISOString().slice(0, 10);
        }
    }

    function setText(id, text) {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    }

    function accountId() {
        return (typeof activeAccountId !== 'undefined' && activeAccountId) ? activeAccountId : 1;
    }

    function inactiveDays() {
        const input = document.getElementById('insightsInactiveDays');
        const value = Number(input && input.value);
        return Number.isFinite(value) && value > 0 ? value : 14;
    }

    function waLink(phone) {
        const digits = String(phone || '').replace(/[^\d]/g, '');
        if (!digits) return '';
        return 'https://wa.me/' + digits;
    }

    function categoryChips(labels) {
        if (!labels || labels.length === 0) {
            return '<span class="insights-muted">غير مصنّف</span>';
        }
        return labels.map(function (label) {
            return '<span class="insight-chip">' + escapeHtml(label) + '</span>';
        }).join(' ');
    }

    function renderCategories(cards) {
        const grid = document.getElementById('insightsCategoryGrid');
        if (!grid) return;

        if (!cards || cards.length === 0) {
            grid.innerHTML = '<div class="card"><p class="empty-cell">لا توجد أصناف معرّفة.</p></div>';
            return;
        }

        grid.innerHTML = cards.map(function (card) {
            const best = card.best;
            const bestBlock = best
                ? '<div class="insights-best">' +
                    '<span class="insights-best-label">أفضل عميل في الصنف</span>' +
                    '<strong class="insights-best-name">' + escapeHtml(best.name) + '</strong>' +
                    '<span class="insights-best-meta" dir="ltr">' + escapeHtml(best.phone) + '</span>' +
                    '<span class="insights-best-meta">' + Number(best.messages || 0).toLocaleString('ar-EG') + ' رسالة · ' +
                        (best.daysIdle === null || best.daysIdle === undefined ? '—' : 'آخر تواصل ' + best.daysIdle + ' يوم') + '</span>' +
                    (waLink(best.phone) ? '<a class="btn btn-sm btn-secondary" target="_blank" rel="noopener" href="' + waLink(best.phone) + '">تواصل</a>' : '') +
                  '</div>'
                : '<p class="empty-cell">لسه مفيش عميل متصنف هنا. اضغط «تحليل المحادثات الآن».</p>';

            const rows = (card.top || []).map(function (person, index) {
                return '<tr>' +
                    '<td class="insights-rank">' + (index + 1) + '</td>' +
                    '<td>' + escapeHtml(person.name) + '</td>' +
                    '<td dir="ltr">' + escapeHtml(person.phone) + '</td>' +
                    '<td>' + Number(person.messages || 0).toLocaleString('ar-EG') + '</td>' +
                    '<td>' + (person.daysIdle === null || person.daysIdle === undefined ? '—' : person.daysIdle + ' يوم') + '</td>' +
                    '<td>' + (waLink(person.phone) ? '<a class="insights-link" target="_blank" rel="noopener" href="' + waLink(person.phone) + '">واتساب</a>' : '—') + '</td>' +
                    '</tr>';
            }).join('');

            return '<div class="card insights-category-card">' +
                '<div class="insights-category-head">' +
                    '<h3 class="card-title">' + escapeHtml(card.label) + '</h3>' +
                    '<span class="badge badge-cyan">' + Number(card.customers || 0).toLocaleString('ar-EG') + ' عميل</span>' +
                '</div>' +
                bestBlock +
                (rows
                    ? '<div class="table-wrap"><table class="data-table insights-mini-table">' +
                        '<thead><tr><th>#</th><th>العميل</th><th>الرقم</th><th>رسائل</th><th>آخر تواصل</th><th></th></tr></thead>' +
                        '<tbody>' + rows + '</tbody></table></div>'
                    : '') +
                '</div>';
        }).join('');
    }

    function renderInactive(list) {
        const body = document.getElementById('insightsInactiveBody');
        const badge = document.getElementById('insightsInactiveBadge');
        if (badge) badge.textContent = String((list || []).length);
        if (!body) return;

        if (!list || list.length === 0) {
            body.innerHTML = '<tr><td colspan="7" class="empty-cell">مفيش عملاء خاملين بالمدة دي. كل عملاءك بينكم كلام قريب.</td></tr>';
            return;
        }

        body.innerHTML = list.map(function (person) {
            const link = waLink(person.phone);
            return '<tr>' +
                '<td>' + escapeHtml(person.name) + '</td>' +
                '<td dir="ltr">' + escapeHtml(person.phone) + '</td>' +
                '<td>' + categoryChips(person.categories) + '</td>' +
                '<td dir="ltr">' + escapeHtml(fmtDate(person.lastActivity)) + '</td>' +
                '<td><span class="insight-idle">' + Number(person.daysIdle || 0).toLocaleString('ar-EG') + ' يوم</span></td>' +
                '<td>' + Number(person.messages || 0).toLocaleString('ar-EG') + '</td>' +
                '<td>' + (link ? '<a class="insights-link" target="_blank" rel="noopener" href="' + link + '">فتح واتساب</a>' : '—') + '</td>' +
                '</tr>';
        }).join('');
    }

    function renderBadge(total) {
        const badge = document.getElementById('navInactiveCount');
        if (!badge) return;
        badge.textContent = String(total || 0);
        badge.classList.toggle('is-empty', !total);
        badge.title = total ? total + ' عميل خامل' : 'لا يوجد عملاء خاملون';
    }

    async function loadInsights(announce) {
        const result = document.getElementById('insightsResult');
        try {
            if (result && announce) result.textContent = 'جارٍ التحديث…';
            const res = await fetch('/api/insights?accountId=' + encodeURIComponent(accountId()) + '&days=' + inactiveDays());
            const payload = await res.json();
            if (!payload.success) throw new Error(payload.error || 'تعذر تحميل التحليلات');

            lastInsights = payload.insights;
            const totals = lastInsights.totals || {};
            setText('insightsTracked', Number(totals.tracked || 0).toLocaleString('ar-EG'));
            setText('insightsClassified', Number(totals.classified || 0).toLocaleString('ar-EG'));
            setText('insightsInactive', Number(totals.inactive || 0).toLocaleString('ar-EG'));
            setText('insightsActive', Number(totals.activeRecently || 0).toLocaleString('ar-EG'));

            renderCategories(lastInsights.categoryCards);
            renderInactive(lastInsights.inactive);
            renderBadge(totals.inactive);

            const history = lastInsights.history || {};
            const syncButton = document.getElementById('btnSyncHistory');
            if (syncButton) {
                syncButton.title = Number(history.seedable || 0) > 0
                    ? 'محادثات جاهزة للسحب: ' + history.seedable
                    : 'لسه مفيش محادثات محفوظة للسحب منها';
            }
            if (result) {
                result.textContent = 'آخر تحليل: ' + fmtDate(lastInsights.generatedAt) +
                    ' · محادثات محفوظة: ' + Number(history.chats || 0) + ' (' + Number(history.messages || 0) + ' رسالة)' +
                    ' · العملاء الخاملون محسوبون على ' + lastInsights.inactiveDays + ' يوم';
            }
            if (announce && typeof showAlert === 'function') showAlert('تم تحديث تحليلات العملاء', 'success');
        } catch (err) {
            if (result) result.textContent = 'تعذر التحميل: ' + err.message;
            console.error('[Insights]', err);
        }
    }

    async function classifyAllContacts(button) {
        const result = document.getElementById('insightsResult');
        const original = button ? button.innerHTML : '';
        try {
            if (button) {
                button.disabled = true;
                button.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جارٍ التحليل…';
            }
            const res = await fetch('/api/insights/classify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ accountId: accountId() })
            });
            const payload = await res.json();
            if (!payload.success) throw new Error(payload.error || 'فشل التحليل');

            const summary = payload.result || {};
            if (result) {
                const labels = Object.entries(summary.labels || {});
                result.textContent = 'تم تحليل ' + Number(summary.evaluated || 0) +
                    ' عميل، واتصنّف ' + Number(summary.classified || 0) +
                    (labels.length ? ' (' + labels.map(function (entry) { return entry[0] + ': ' + entry[1]; }).join(' · ') + ')' : '');
            }
            await loadInsights(false);
            if (typeof showAlert === 'function') showAlert('تم تحليل محادثات العملاء', 'success');
        } catch (err) {
            if (result) result.textContent = 'فشل التحليل: ' + err.message;
            if (typeof showAlert === 'function') showAlert(err.message, 'error');
        } finally {
            if (button) {
                button.disabled = false;
                button.innerHTML = original;
            }
        }
    }

    function waitForHistorySync(result) {
        return new Promise(function (resolve) {
            const tick = async function () {
                try {
                    const res = await fetch('/api/insights/history/progress');
                    const progress = (await res.json()).progress || {};
                    if (result) {
                        result.textContent = 'بنقرأ المحادثات من الموبايل… ' +
                            Number(progress.doneChats || 0).toLocaleString('ar-EG') + '/' +
                            Number(progress.totalChats || 0).toLocaleString('ar-EG') + ' محادثة · ' +
                            Number(progress.messages || 0).toLocaleString('ar-EG') + ' رسالة جديدة';
                    }
                    if (!progress.running) {
                        resolve(progress);
                        return;
                    }
                    setTimeout(tick, 2500);
                } catch (err) {
                    setTimeout(tick, 4000);
                }
            };
            setTimeout(tick, 1500);
        });
    }

    async function syncChatHistory(button) {
        const result = document.getElementById('insightsResult');
        const original = button ? button.innerHTML : '';
        try {
            if (button) {
                button.disabled = true;
                button.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جارٍ سحب المحادثات…';
            }
            const res = await fetch('/api/insights/history/sync-all', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ accountId: accountId(), count: 50 })
            });
            const payload = await res.json();
            if (!payload.success) throw new Error(payload.error || 'تعذر سحب المحادثات');

            if (payload.reason === 'no_chats') {
                if (result) {
                    result.textContent = 'مفيش محادثات محفوظة نقدر نسحب منها دلوقتي. أول ما توصل رسالة من عميل (أو ترد عليه من صندوق الوارد) المحادثة تبقى قابلة للسحب.';
                }
                return;
            }

            const progress = await waitForHistorySync(result);
            if (result) {
                result.textContent = progress.error
                    ? 'السحب وقف: ' + progress.error
                    : 'خلصنا قراءة ' + Number(progress.doneChats || 0).toLocaleString('ar-EG') +
                        ' محادثة، واتسجل ' + Number(progress.messages || 0).toLocaleString('ar-EG') + ' رسالة جديدة';
            }
            await loadInsights(false);
        } catch (err) {
            if (result) result.textContent = 'تعذر سحب المحادثات: ' + err.message;
            if (typeof showAlert === 'function') showAlert(err.message, 'error');
        } finally {
            if (button) {
                button.disabled = false;
                button.innerHTML = original;
            }
        }
    }

    function truncate(text, max) {
        const clean = String(text || '').replace(/\s+/g, ' ').trim();
        return clean.length > max ? clean.slice(0, max) + '…' : clean;
    }

    async function loadConversations(announce) {
        const body = document.getElementById('conversationsBody');
        const result = document.getElementById('conversationsResult');
        try {
            if (body) body.innerHTML = '<tr><td colspan="5" class="empty-cell">جارٍ التحميل…</td></tr>';
            const res = await fetch('/api/insights/conversations?accountId=' + encodeURIComponent(accountId()) + '&limit=300');
            const payload = await res.json();
            if (!payload.success) throw new Error(payload.error || 'تعذر تحميل المحادثات');

            const list = payload.conversations || [];
            const totalMessages = list.reduce(function (sum, row) { return sum + Number(row.messages || 0); }, 0);
            const groups = list.filter(function (row) { return row.isGroup; }).length;

            setText('conversationsChats', list.length.toLocaleString('ar-EG'));
            setText('conversationsMessages', totalMessages.toLocaleString('ar-EG'));
            setText('conversationsGroups', groups.toLocaleString('ar-EG'));
            setText('conversationsIndividuals', (list.length - groups).toLocaleString('ar-EG'));
            const badge = document.getElementById('navConversationsCount');
            if (badge) badge.textContent = String(list.length);

            if (result) {
                result.textContent = list.length
                    ? 'دي كل المحادثات اللي نصّها محفوظ في القاعدة (' + list.length + ' محادثة · ' + totalMessages + ' رسالة).'
                    : 'لسه مفيش محادثات محفوظة. اضغط «سحب كل المحادثات من الواتساب» في تبويب التحليلات.';
            }

            if (!body) return;
            if (!list.length) {
                body.innerHTML = '<tr><td colspan="5" class="empty-cell">مفيش محادثات محفوظة لحد دلوقتي.</td></tr>';
                return;
            }

            body.innerHTML = list.map(function (row) {
                const preview = row.lastText
                    ? (row.lastFromMe ? 'أنت: ' : '') + escapeHtml(truncate(row.lastText, 70))
                    : '<span class="insights-muted">نص غير مدعوم (ميديا/رسالة صوتية)</span>';
                return '<tr>' +
                    '<td><strong>' + escapeHtml(row.name) + '</strong>' +
                        (row.isGroup ? ' <span class="badge badge-cyan">جروب</span>' : '') +
                        (row.phone ? '<br><span class="insights-muted" dir="ltr">' + escapeHtml(row.phone) + '</span>' : '') +
                    '</td>' +
                    '<td class="conversation-preview">' + preview + '</td>' +
                    '<td>' + Number(row.messages || 0).toLocaleString('ar-EG') + '</td>' +
                    '<td>' + categoryChips(row.categories) + '</td>' +
                    '<td dir="ltr">' + escapeHtml(fmtDate(row.lastAt ? new Date(row.lastAt).toISOString() : null)) + '</td>' +
                    '</tr>';
            }).join('');

            if (announce && typeof showAlert === 'function') showAlert('تم تحديث المحادثات المحفوظة', 'success');
        } catch (err) {
            if (result) result.textContent = 'تعذر تحميل المحادثات: ' + err.message;
            if (body) body.innerHTML = '<tr><td colspan="5" class="empty-cell">' + escapeHtml(err.message) + '</td></tr>';
        }
    }

    function exportInactiveCsv() {
        if (!lastInsights || !lastInsights.inactive || lastInsights.inactive.length === 0) {
            if (typeof showAlert === 'function') showAlert('مفيش عملاء خاملين للتصدير', 'warning');
            return;
        }
        const header = ['الاسم', 'الرقم', 'الصنف', 'آخر تواصل', 'أيام الغياب', 'عدد الرسائل'];
        const escapeCell = function (value) {
            const text = String(value === null || value === undefined ? '' : value);
            return '"' + text.replace(/"/g, '""') + '"';
        };
        const lines = [header.map(escapeCell).join(',')];
        for (const person of lastInsights.inactive) {
            lines.push([
                person.name,
                person.phone,
                (person.categories || []).join(' | '),
                fmtDate(person.lastActivity),
                person.daysIdle,
                person.messages
            ].map(escapeCell).join(','));
        }
        const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'عملاء-خاملون-' + new Date().toISOString().slice(0, 10) + '.csv';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }

    // ================= AI ASSISTANT =================

    function statusLine(text) {
        const el = document.getElementById('aiBotStatus');
        if (el) el.textContent = text || '';
    }

    async function loadAiBotConfig() {
        try {
            const res = await fetch('/api/ai-bot');
            const payload = await res.json();
            if (!payload.success) throw new Error(payload.error || 'تعذر تحميل إعدادات المساعد');
            const config = payload.config;

            const enabled = document.getElementById('aiBotEnabled');
            if (enabled) enabled.checked = Boolean(config.enabled);
            const baseUrl = document.getElementById('aiBotBaseUrl');
            if (baseUrl) baseUrl.value = config.baseUrl || '';
            const model = document.getElementById('aiBotModel');
            if (model) model.value = config.model || '';
            const delay = document.getElementById('aiBotDelay');
            if (delay) delay.value = config.delayMinutes;
            const maxPerHour = document.getElementById('aiBotMaxPerHour');
            if (maxPerHour) maxPerHour.value = config.maxPerHour;
            const info = document.getElementById('aiBotBusinessInfo');
            if (info) info.value = config.businessInfo || '';
            const hint = document.getElementById('aiBotKeyHint');
            if (hint) {
                hint.textContent = config.configured
                    ? 'المفتاح محفوظ (' + config.keyHint + ') — اكتب مفتاح جديد لو عايز تغيّره'
                    : 'لم يُضبط بعد';
            }
            statusLine(config.active
                ? 'المساعد شغّال: بيرد بعد ' + config.delayMinutes + ' دقيقة لو محدش من الفريق رد.'
                : (config.configured ? 'المفتاح موجود لكن المساعد متوقف.' : 'ضيف مفتاح API وفعّل المساعد عشان يبدأ يرد.'));
        } catch (err) {
            statusLine('تعذر التحميل: ' + err.message);
        }
    }

    async function saveAiBotConfig(announce) {
        const body = {
            enabled: Boolean(document.getElementById('aiBotEnabled')?.checked),
            baseUrl: document.getElementById('aiBotBaseUrl')?.value || '',
            model: document.getElementById('aiBotModel')?.value || '',
            delayMinutes: Number(document.getElementById('aiBotDelay')?.value),
            maxPerHour: Number(document.getElementById('aiBotMaxPerHour')?.value),
            businessInfo: document.getElementById('aiBotBusinessInfo')?.value || ''
        };
        const keyInput = document.getElementById('aiBotApiKey');
        if (keyInput && keyInput.value.trim()) body.apiKey = keyInput.value.trim();

        try {
            statusLine('جارٍ الحفظ…');
            const res = await fetch('/api/ai-bot', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            const payload = await res.json();
            if (!payload.success) throw new Error(payload.error || 'تعذر الحفظ');
            if (keyInput) keyInput.value = '';
            await loadAiBotConfig();
            if (announce && typeof showAlert === 'function') showAlert('تم حفظ إعدادات المساعد الذكي', 'success');
        } catch (err) {
            statusLine('فشل الحفظ: ' + err.message);
            if (typeof showAlert === 'function') showAlert(err.message, 'error');
        }
    }

    async function testAiBot() {
        const box = document.getElementById('aiBotTestResult');
        const sample = document.getElementById('botTestInput')?.value?.trim() || 'بكام كيلو الفراخ البيضاء النهاردة؟';
        try {
            if (box) {
                box.style.display = 'block';
                box.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> المساعد بيكتب رد…';
            }
            const res = await fetch('/api/ai-bot/test', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ message: sample })
            });
            const payload = await res.json();
            if (!payload.success) throw new Error(payload.error || 'تعذر توليد رد');
            if (box) {
                box.innerHTML = '<div class="insight-ai-sample"><span class="insights-muted">سؤال: ' +
                    escapeHtml(sample) + '</span><p class="insight-ai-reply">' + escapeHtml(payload.reply) + '</p>' +
                    '<span class="insights-muted">الموديل: ' + escapeHtml(payload.model) + '</span></div>';
            }
        } catch (err) {
            if (box) box.style.display = 'block';
            if (box) box.innerHTML = '<span class="text-danger">' + escapeHtml(err.message) + '</span>';
        }
    }

    document.addEventListener('DOMContentLoaded', function () {
        const enabled = document.getElementById('aiBotEnabled');
        if (enabled) {
            enabled.addEventListener('change', function () { saveAiBotConfig(false); });
        }
    });

    window.loadInsights = loadInsights;
    window.classifyAllContacts = classifyAllContacts;
    window.syncChatHistory = syncChatHistory;
    window.loadConversations = loadConversations;
    window.exportInactiveCsv = exportInactiveCsv;
    window.loadAiBotConfig = loadAiBotConfig;
    window.saveAiBotConfig = saveAiBotConfig;
    window.testAiBot = testAiBot;
})();
