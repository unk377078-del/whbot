/**
 * AI assistant for customer conversations.
 *
 * Flow: an incoming message says "answer this in N minutes unless a human gets
 * there first". Nothing is sent before that window closes, and the reply is
 * generated from the shop information the owner saved in the dashboard plus the
 * real conversation history — never from a fixed canned list.
 *
 * The provider is OpenAI-compatible, so any /chat/completions endpoint works.
 * The API key lives in the local SQLite settings table and is never returned to
 * the browser: the dashboard only ever sees a masked hint.
 */
const db = require('./database');

const SETTING = {
    enabled: 'ai_bot_enabled',
    apiKey: 'ai_bot_api_key',
    baseUrl: 'ai_bot_base_url',
    model: 'ai_bot_model',
    delayMinutes: 'ai_bot_delay_minutes',
    maxPerHour: 'ai_bot_max_per_hour',
    businessInfo: 'ai_bot_business_info',
    historyLimit: 'ai_bot_history_limit'
};

const DEFAULTS = {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    delayMinutes: 5,
    maxPerHour: 6,
    historyLimit: 12
};

const REPLY_WINDOW_MS = 60 * 60 * 1000;

function num(value, fallback, min, max) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
}

function getConfig() {
    const storedKey = db.getSetting(SETTING.apiKey, '') || '';
    return {
        enabled: String(db.getSetting(SETTING.enabled, '0')) === '1',
        apiKey: storedKey,
        configured: storedKey.trim().length > 0,
        baseUrl: String(db.getSetting(SETTING.baseUrl, DEFAULTS.baseUrl) || DEFAULTS.baseUrl).replace(/\/+$/, ''),
        model: String(db.getSetting(SETTING.model, DEFAULTS.model) || DEFAULTS.model),
        delayMinutes: num(db.getSetting(SETTING.delayMinutes, DEFAULTS.delayMinutes), DEFAULTS.delayMinutes, 0, 120),
        maxPerHour: num(db.getSetting(SETTING.maxPerHour, DEFAULTS.maxPerHour), DEFAULTS.maxPerHour, 1, 60),
        businessInfo: String(db.getSetting(SETTING.businessInfo, '') || ''),
        historyLimit: num(db.getSetting(SETTING.historyLimit, DEFAULTS.historyLimit), DEFAULTS.historyLimit, 4, 40)
    };
}

/** Browser-safe view: hides the key itself. */
function getPublicConfig() {
    const config = getConfig();
    return {
        enabled: config.enabled,
        configured: config.configured,
        keyHint: config.configured ? '••••' + config.apiKey.slice(-4) : '',
        baseUrl: config.baseUrl,
        model: config.model,
        delayMinutes: config.delayMinutes,
        maxPerHour: config.maxPerHour,
        businessInfo: config.businessInfo,
        historyLimit: config.historyLimit,
        active: config.enabled && config.configured
    };
}

function saveConfig(payload = {}) {
    if (payload.enabled !== undefined) {
        db.setSetting(SETTING.enabled, payload.enabled ? '1' : '0');
    }
    if (payload.apiKey !== undefined && String(payload.apiKey).trim() !== '') {
        db.setSetting(SETTING.apiKey, String(payload.apiKey).trim());
    }
    if (payload.clearApiKey) {
        db.setSetting(SETTING.apiKey, '');
        db.setSetting(SETTING.enabled, '0');
    }
    if (payload.baseUrl !== undefined) {
        const baseUrl = String(payload.baseUrl).trim() || DEFAULTS.baseUrl;
        if (!/^https?:\/\//i.test(baseUrl)) {
            const err = new Error('عنوان الـ API يجب أن يبدأ بـ http:// أو https://');
            err.statusCode = 400;
            throw err;
        }
        db.setSetting(SETTING.baseUrl, baseUrl.replace(/\/+$/, ''));
    }
    if (payload.model !== undefined) {
        db.setSetting(SETTING.model, String(payload.model).trim() || DEFAULTS.model);
    }
    if (payload.delayMinutes !== undefined) {
        db.setSetting(SETTING.delayMinutes, String(num(payload.delayMinutes, DEFAULTS.delayMinutes, 0, 120)));
    }
    if (payload.maxPerHour !== undefined) {
        db.setSetting(SETTING.maxPerHour, String(num(payload.maxPerHour, DEFAULTS.maxPerHour, 1, 60)));
    }
    if (payload.businessInfo !== undefined) {
        db.setSetting(SETTING.businessInfo, String(payload.businessInfo).slice(0, 8000));
    }
    if (payload.historyLimit !== undefined) {
        db.setSetting(SETTING.historyLimit, String(num(payload.historyLimit, DEFAULTS.historyLimit, 4, 40)));
    }
    return getPublicConfig();
}

function buildSystemPrompt(businessInfo) {
    const info = String(businessInfo || '').trim();
    return [
        'أنت مساعد خدمة عملاء لمحل دواجن في مصر، بترد على عملاء واتساب بالعامية المصرية.',
        'قواعد لازم تلتزم بها:',
        '- الرد قصير وطبيعي (سطرين إلى أربعة)، من غير مقدمات ولا تعبيرات رسمية.',
        '- استخدم المعلومات الرسمية تحت فقط. ممنوع تخترع أسعار أو مواعيد أو عروض من عندك.',
        '- لو السؤال عن حاجة مش موجودة في المعلومات، اكتب إنك هتتأكد وترد عليه حالًا، واطلب منه يستنى شوية.',
        '- متكررش كلام العميل ولا تشرح إنك بوت إلا لو سأل مباشرة.',
        '- متبعتش أكتر من سؤال واحد في الرد.',
        '',
        info ? 'المعلومات الرسمية للمحل:' : 'المعلومات الرسمية للمحل: (لسه مفيش معلومات مسجلة — اسأل صاحب المحل يضيفها من لوحة التحكم)',
        info || '(none)',
        '',
        'لو العميل طلب الطلب أو التوصيل، اسأله عن الكمية والعنوان ووقت التسليم.'
    ].join('\n');
}

function historyFor(accountId, jid, limit) {
    let rows = [];
    try {
        rows = db.getConversationMessages(accountId, jid, limit);
    } catch (err) {
        return [];
    }
    return rows
        .filter((row) => row.message_text && String(row.message_text).trim())
        .map((row) => ({
            role: row.from_me ? 'assistant' : 'user',
            content: String(row.message_text).trim()
        }));
}

async function callModel(config, messages) {
    if (!config.configured) {
        throw new Error('مفتاح الـ API غير مضبوط. ضيفه من إعدادات المساعد الذكي.');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
        const response = await fetch(`${config.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${config.apiKey}`
            },
            body: JSON.stringify({
                model: config.model,
                messages,
                temperature: 0.4,
                max_tokens: 400
            }),
            signal: controller.signal
        });

        const bodyText = await response.text();
        let payload = null;
        try {
            payload = JSON.parse(bodyText);
        } catch (err) {
            throw new Error(`رد غير مفهوم من مزوّد الذكاء الاصطناعي (HTTP ${response.status})`);
        }

        if (!response.ok) {
            const providerMessage = payload?.error?.message || payload?.message || `HTTP ${response.status}`;
            throw new Error(`المزوّد رفض الطلب: ${providerMessage}`);
        }

        const content = payload?.choices?.[0]?.message?.content;
        if (!content || !String(content).trim()) {
            throw new Error('المزوّد رجّع رد فاضي.');
        }
        return String(content).trim();
    } finally {
        clearTimeout(timer);
    }
}

function lastInbound(accountId, jid) {
    return db.db.prepare(`
        SELECT MAX(timestamp) AS ts FROM inbox_messages
        WHERE account_id = ? AND jid = ? AND from_me = 0
    `).get(Number(accountId), jid)?.ts || 0;
}

function lastOutbound(accountId, jid) {
    return db.db.prepare(`
        SELECT MAX(timestamp) AS ts FROM inbox_messages
        WHERE account_id = ? AND jid = ? AND from_me = 1
    `).get(Number(accountId), jid)?.ts || 0;
}

/** Per-conversation hourly budget so a chatty customer cannot burn the credits. */
const replyLog = new Map();

function withinBudget(key, maxPerHour) {
    const now = Date.now();
    const hits = (replyLog.get(key) || []).filter((ts) => now - ts < REPLY_WINDOW_MS);
    replyLog.set(key, hits);
    return hits.length < maxPerHour;
}

function recordReply(key) {
    const hits = replyLog.get(key) || [];
    hits.push(Date.now());
    replyLog.set(key, hits);
}

async function generateReply({ accountId, jid, name }) {
    const config = getConfig();
    const messages = [{ role: 'system', content: buildSystemPrompt(config.businessInfo) }];
    const history = historyFor(accountId, jid, config.historyLimit);
    if (history.length > 0) {
        messages.push(...history);
    }
    if (!history.some((m) => m.role === 'user')) {
        return null;
    }
    return callModel(config, messages);
}

const pending = new Map();

function timerKey(accountId, jid) {
    return `${accountId}:${jid}`;
}

async function deliver(accountId, jid, phone, name, expectInboundTs) {
    const key = timerKey(accountId, jid);
    pending.delete(key);

    const config = getConfig();
    if (!config.enabled || !config.configured) return { skipped: 'disabled' };

    // A human may have answered while the timer was counting down.
    const inbound = lastInbound(accountId, jid);
    if (!inbound || inbound !== expectInboundTs) return { skipped: 'stale' };
    const outbound = lastOutbound(accountId, jid);
    if (outbound && outbound >= inbound) return { skipped: 'human-replied' };

    if (!withinBudget(key, config.maxPerHour)) return { skipped: 'rate-limited' };

    const text = await generateReply({ accountId, jid, name });
    if (!text) return { skipped: 'empty' };

    const whatsappService = require('./whatsapp');
    await whatsappService.sendTextMessage(accountId, jid, text, { simulateTyping: true });

    const saved = db.saveInboxMessage({
        account_id: Number(accountId),
        jid,
        phone,
        sender_name: 'المساعد الذكي 🤖',
        message_text: text,
        media_path: null,
        from_me: 1,
        timestamp: Date.now(),
        is_read: 1
    });

    recordReply(key);
    try {
        whatsappService.io?.emit('inbox_message_received', { accountId: Number(accountId), message: saved });
    } catch (err) { /* socket optional */ }

    console.log(`[AIBot] Replied to ${phone} on account #${accountId}`);
    return { sent: true, text };
}

function handleIncoming({ accountId, jid, phone, name, text }) {
    const config = getConfig();
    if (!config.enabled || !config.configured) return false;
    if (!text || !String(text).trim()) return false;

    const inboundTs = lastInbound(accountId, jid);
    if (!inboundTs) return false;

    const key = timerKey(accountId, jid);
    if (pending.has(key)) {
        clearTimeout(pending.get(key));
        pending.delete(key);
    }

    const timer = setTimeout(() => {
        deliver(accountId, jid, phone, name, inboundTs).catch((err) => {
            console.error(`[AIBot] Reply failed for ${phone}:`, err.message);
        });
    }, Math.round(config.delayMinutes * 60_000));

    if (typeof timer.unref === 'function') timer.unref();
    pending.set(key, timer);
    return true;
}

async function testReply(sampleMessage = 'بكام كيلو الفراخ النهاردة؟') {
    const config = getConfig();
    if (!config.configured) {
        const err = new Error('ضيف مفتاح الـ API الأول عشان تجرب المساعد.');
        err.statusCode = 400;
        throw err;
    }
    const messages = [
        { role: 'system', content: buildSystemPrompt(config.businessInfo) },
        { role: 'user', content: String(sampleMessage) }
    ];
    const text = await callModel(config, messages);
    return { reply: text, model: config.model };
}

function isEnabled() {
    const config = getConfig();
    return config.enabled && config.configured;
}

module.exports = {
    getConfig,
    getPublicConfig,
    saveConfig,
    handleIncoming,
    testReply,
    isEnabled,
    buildSystemPrompt,
    pendingCount: () => pending.size
};
