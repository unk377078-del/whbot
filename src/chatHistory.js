/**
 * Chat history reader.
 *
 * The dashboard only stores messages that arrive while it is connected, so a
 * shop that paired recently has almost nothing to analyse. WhatsApp sends
 * history in two ways and both are handled here:
 *
 *   1. `messaging-history.set` (initial sync / recent / on-demand) - the
 *      messages were already being dropped before reaching the inbox.
 *   2. `sock.fetchMessageHistory(count, key, ts)` - asks the paired phone for
 *      older messages of one chat, seeded by the oldest message we know.
 *
 * Everything saved here feeds `insights.classifyContact`.
 */
const express = require('express');
const db = require('./database');

const DEFAULT_PAGE_SIZE = 50;
const DEFAULT_PAGE_WAIT_MS = 8000;
// Keep asking the phone for older pages until it stops sending new messages.
const MAX_PAGES_PER_CHAT = 20;

// One-to-one chats only: groups, channels and broadcasts are not customers.
const DIRECT_CHAT_FILTER = "jid NOT LIKE '%@g.us' AND jid NOT LIKE '%@newsletter%' AND jid NOT LIKE '%broadcast%' AND jid NOT LIKE '%@lid'";

let schemaReady = false;

function ensureSchema() {
    if (schemaReady) return;
    // The column itself is added in database.js (existing databases included);
    // the partial unique index makes history replays idempotent.
    db.db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_wa_msg
        ON inbox_messages(account_id, wa_message_id)
        WHERE wa_message_id IS NOT NULL;
    `);
    schemaReady = true;
}

function contentText(content) {
    if (!content) return '';
    if (typeof content.conversation === 'string') return content.conversation;
    if (content.extendedTextMessage?.text) return content.extendedTextMessage.text;
    if (content.imageMessage?.caption) return content.imageMessage.caption;
    if (content.videoMessage?.caption) return content.videoMessage.caption;
    if (content.documentMessage?.caption) return content.documentMessage.caption;
    if (content.buttonsResponseMessage?.selectedButtonId) return content.buttonsResponseMessage.selectedButtonId;
    if (content.templateButtonReplyMessage?.selectedId) return content.templateButtonReplyMessage.selectedId;
    if (content.listResponseMessage?.singleSelectReply?.selectedRowId) {
        return content.listResponseMessage.singleSelectReply.selectedRowId;
    }
    for (const wrapper of ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'editedMessage']) {
        if (content[wrapper]?.message) return contentText(content[wrapper].message);
    }
    return '';
}

function extractText(message) {
    if (!message) return '';
    return contentText(message.message || message);
}

function toSeconds(value) {
    if (value === null || value === undefined) return 0;
    if (typeof value === 'number') return Math.floor(value);
    if (typeof value === 'bigint') return Number(value);
    if (typeof value === 'object') {
        if (typeof value.toNumber === 'function') return Math.floor(value.toNumber());
        if (typeof value.toString === 'function') {
            const parsed = Number(value.toString());
            if (Number.isFinite(parsed)) return Math.floor(parsed);
        }
        if (typeof value.low === 'number') return Number(value.low);
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.floor(parsed) : 0;
}

function isIgnoredJid(jid) {
    if (!jid) return true;
    return jid.endsWith('@lid')
        || jid.endsWith('@g.us')
        || jid.endsWith('@newsletter')
        || jid.includes('status')
        || jid.includes('broadcast');
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function touchContact(accountId, chat) {
    db.db.prepare(`
        INSERT INTO contacts (account_id, jid, phone, name, is_group)
        VALUES (?, ?, ?, ?, 0)
        ON CONFLICT(account_id, jid) DO UPDATE SET
            name = CASE
                WHEN excluded.name <> '' AND excluded.name <> excluded.phone THEN excluded.name
                ELSE contacts.name
            END,
            updated_at = CURRENT_TIMESTAMP
    `).run(accountId, chat.jid, chat.phone, chat.name || chat.phone);

    db.db.prepare(`
        UPDATE contacts
        SET last_message_at = CASE
                WHEN last_message_at IS NULL OR julianday(last_message_at) < julianday(?) THEN ?
                ELSE last_message_at
            END,
            messages_sent_count = COALESCE(messages_sent_count, 0) + ?
        WHERE account_id = ? AND jid = ?
    `).run(new Date(chat.ts).toISOString(), new Date(chat.ts).toISOString(), chat.sent || 0, accountId, chat.jid);
}

/**
 * Saves an array of WAMessage objects (history sync or on-demand response).
 * Idempotent: replays of the same chunk do not duplicate rows.
 */
function saveHistoryMessages(accountId, messages) {
    ensureSchema();
    const accId = Number(accountId || 1);
    if (!Array.isArray(messages) || messages.length === 0) {
        return { scanned: 0, added: 0, chats: 0 };
    }

    const insert = db.db.prepare(`
        INSERT OR IGNORE INTO inbox_messages
            (account_id, jid, phone, sender_name, message_text, media_path, from_me, timestamp, is_read, wa_message_id)
        VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 1, ?)
    `);
    const exists = db.db.prepare(`
        SELECT 1 AS ok FROM inbox_messages
        WHERE account_id = ? AND jid = ? AND timestamp = ? AND message_text = ?
        LIMIT 1
    `);

    const chats = new Map();
    let added = 0;
    let scanned = 0;

    for (const msg of messages) {
        scanned += 1;
        const jid = msg?.key?.remoteJid;
        if (isIgnoredJid(jid)) continue;

        const text = extractText(msg).trim();
        if (!text) continue;

        const seconds = toSeconds(msg.messageTimestamp) || Math.floor(Date.now() / 1000);
        const timestamp = seconds * 1000;
        const fromMe = msg.key.fromMe ? 1 : 0;
        const waId = msg.key.id || null;
        const phone = jid.split('@')[0];
        const name = String(msg.pushName || '').trim() || phone;

        try {
            if (!waId && exists.get(accId, jid, timestamp, text)) continue;
            const res = insert.run(accId, jid, phone, name, text, fromMe, timestamp, waId);
            if (!Number(res.changes)) continue;
        } catch (err) {
            continue;
        }

        added += 1;
        const chat = chats.get(jid) || { jid, phone, name, ts: 0, sent: 0, received: 0 };
        if (fromMe) chat.sent += 1;
        else chat.received += 1;
        if (timestamp > chat.ts) chat.ts = timestamp;
        if (name && name !== phone) chat.name = name;
        chats.set(jid, chat);
    }

    for (const chat of chats.values()) {
        try {
            touchContact(accId, chat);
        } catch (err) {
            // A contact row problem must never drop the saved messages.
        }
    }

    return { scanned, added, chats: chats.size };
}

function stats(accountId = 1) {
    ensureSchema();
    const accId = Number(accountId || 1);
    const totals = db.db.prepare(`
        SELECT COUNT(*) AS messages, COUNT(DISTINCT jid) AS chats
        FROM inbox_messages WHERE account_id = ? AND ${DIRECT_CHAT_FILTER}
    `).get(accId);
    const seedable = db.db.prepare(`
        SELECT COUNT(DISTINCT jid) AS chats
        FROM inbox_messages
        WHERE account_id = ? AND wa_message_id IS NOT NULL AND ${DIRECT_CHAT_FILTER}
    `).get(accId);

    return {
        messages: Number(totals?.messages || 0),
        chats: Number(totals?.chats || 0),
        seedable: Number(seedable?.chats || 0)
    };
}

function countMessages(accountId, jid) {
    const row = db.db.prepare('SELECT COUNT(*) AS n FROM inbox_messages WHERE account_id = ? AND jid = ?').get(accountId, jid);
    return Number(row?.n || 0);
}

function oldestSeed(accountId, jid) {
    return db.db.prepare(`
        SELECT wa_message_id, from_me, timestamp FROM inbox_messages
        WHERE account_id = ? AND jid = ? AND wa_message_id IS NOT NULL
        ORDER BY timestamp ASC LIMIT 1
    `).get(accountId, jid) || null;
}

async function waitForGrowth(accountId, jid, before, waitMs) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < waitMs) {
        await delay(600);
        const now = countMessages(accountId, jid);
        if (now > before) return now - before;
    }
    return 0;
}

/**
 * Pulls older messages of one chat from the paired phone.
 * The phone (primary device) must be online.
 */
async function fetchOlderMessages({ accountId = 1, jid, count = DEFAULT_PAGE_SIZE, pages = MAX_PAGES_PER_CHAT, waitMs = DEFAULT_PAGE_WAIT_MS }) {
    ensureSchema();
    const accId = Number(accountId || 1);
    if (!jid) {
        const err = new Error('المحادثة غير محددة');
        err.statusCode = 400;
        throw err;
    }

    const whatsappService = require('./whatsapp');
    const session = whatsappService.getAccountSession(accId);
    const sock = session && session.sock;
    if (!sock || !session.isConnected) {
        const err = new Error('الحساب مش متصل بالواتساب. اربط الرقم الأول وبعدين جرّب تاني.');
        err.statusCode = 409;
        throw err;
    }
    if (typeof sock.fetchMessageHistory !== 'function') {
        const err = new Error('نسخة واتساب الحالية مش بتدعم سحب المحادثات القديمة');
        err.statusCode = 501;
        throw err;
    }

    const limit = Math.max(1, Number(pages) || 1);
    let added = 0;
    let rounds = 0;

    for (let page = 0; page < limit; page += 1) {
        const seed = oldestSeed(accId, jid);
        if (!seed) {
            return { jid, rounds, added, reason: rounds === 0 ? 'no_seed' : 'done' };
        }

        const before = countMessages(accId, jid);
        try {
            // The request field is `oldestMsgTimestampMs`.
            await sock.fetchMessageHistory(count, {
                remoteJid: jid,
                fromMe: Boolean(seed.from_me),
                id: seed.wa_message_id
            }, Number(seed.timestamp));
        } catch (err) {
            return { jid, rounds, added, error: err.message };
        }

        const grown = await waitForGrowth(accId, jid, before, waitMs);
        rounds += 1;
        added += grown;
        if (!grown) break;
        await delay(500);
    }

    return { jid, rounds, added, reason: 'done' };
}

function listSyncableChats(accountId) {
    return db.db.prepare(`
        SELECT jid
        FROM inbox_messages
        WHERE account_id = ? AND wa_message_id IS NOT NULL AND ${DIRECT_CHAT_FILTER}
        GROUP BY jid
        ORDER BY MAX(timestamp) DESC
    `).all(accountId);
}

const running = new Set();

// Visible while a full backfill runs so the dashboard can show progress
// instead of leaving the button spinning silently for minutes.
const progress = { running: false, totalChats: 0, doneChats: 0, messages: 0, error: null };

function getProgress() {
    return { ...progress };
}

/** One history page per chat, newest chats first, with live progress. */
async function backfill(accId, chats, count) {
    running.add(accId);
    Object.assign(progress, { running: true, totalChats: chats.length, doneChats: 0, messages: 0, error: null });

    for (const chat of chats) {
        const result = await fetchOlderMessages({ accountId: accId, jid: chat.jid, count });
        progress.messages += result.added || 0;
        progress.doneChats += 1;
        await delay(400);
    }

    running.delete(accId);
    progress.running = false;
}

/**
 * Starts the full backfill without holding the HTTP request open; the
 * dashboard polls `/api/insights/history/progress` until it finishes.
 */
function startBackgroundSync({ accountId = 1, count = DEFAULT_PAGE_SIZE } = {}) {
    ensureSchema();
    const accId = Number(accountId || 1);
    if (running.has(accId)) {
        const err = new Error('في عملية سحب محادثات شغالة بالفعل. استنى لما تخلص.');
        err.statusCode = 409;
        throw err;
    }

    const chats = listSyncableChats(accId);
    if (chats.length === 0) {
        return { started: false, reason: 'no_chats' };
    }

    backfill(accId, chats, count)
        .then(() => require('./insights').classifyAccount(accId))
        .catch((err) => {
            running.delete(accId);
            progress.running = false;
            progress.error = err.message;
        });

    return { started: true };
}

/**
 * Every saved conversation, newest first, with its last message and the
 * categories the classifier stored for that contact.
 */
function conversations(accountId = 1, limit = 200) {
    ensureSchema();
    const accId = Number(accountId || 1);
    const rows = db.db.prepare(`
        SELECT m.jid, c.id AS contact_id, c.name, c.phone, c.is_group,
               COUNT(*) AS messages,
               MAX(m.timestamp) AS last_at,
               (SELECT x.message_text FROM inbox_messages x
                 WHERE x.account_id = m.account_id AND x.jid = m.jid
                 ORDER BY x.timestamp DESC, x.id DESC LIMIT 1) AS last_text,
               (SELECT x.from_me FROM inbox_messages x
                 WHERE x.account_id = m.account_id AND x.jid = m.jid
                 ORDER BY x.timestamp DESC, x.id DESC LIMIT 1) AS last_from_me
        FROM inbox_messages m
        LEFT JOIN contacts c ON c.account_id = m.account_id AND c.jid = m.jid
        -- Channels (@newsletter), broadcasts and linked-device ids are not chats.
        WHERE m.account_id = ? AND (m.jid LIKE '%@s.whatsapp.net' OR m.jid LIKE '%@g.us')
        GROUP BY m.jid
        ORDER BY last_at DESC
        LIMIT ?
    `).all(accId, Math.max(1, Math.min(1000, Number(limit) || 200)));

    const ids = rows.filter((row) => row.contact_id).map((row) => row.contact_id);
    const labels = new Map();
    if (ids.length > 0) {
        const holes = ids.map(() => '?').join(',');
        const stored = db.db.prepare(`
            SELECT contact_id, category FROM contact_categories WHERE contact_id IN (${holes})
        `).all(...ids);
        for (const row of stored) {
            if (!labels.has(row.contact_id)) labels.set(row.contact_id, []);
            labels.get(row.contact_id).push(row.category);
        }
    }

    return rows.map((row) => {
        const isDirect = String(row.jid).endsWith('@s.whatsapp.net');
        return {
            jid: row.jid,
            name: row.name || row.phone || row.jid,
            phone: isDirect ? (row.phone || String(row.jid).split('@')[0]) : '',
            isGroup: String(row.jid).endsWith('@g.us'),
            messages: Number(row.messages),
            lastText: row.last_text || '',
            lastFromMe: Boolean(row.last_from_me),
            lastAt: Number(row.last_at) || null,
            categories: labels.get(row.contact_id) || []
        };
    });
}

function numberInRange(value, min, max, fallback) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(parsed)));
}

const router = express.Router();

router.get('/api/insights/history/stats', (req, res) => {
    try {
        res.json({ success: true, stats: stats(req.query.accountId || 1), progress: getProgress() });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.get('/api/insights/history/progress', (req, res) => {
    res.json({ success: true, progress: getProgress() });
});

// Full backfill of every chat that has a seed message, in the background.
router.post('/api/insights/history/sync-all', (req, res) => {
    try {
        const body = req.body || {};
        const result = startBackgroundSync({
            accountId: Number(body.accountId || 1),
            count: numberInRange(body.count, 10, 100, DEFAULT_PAGE_SIZE)
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
});

router.get('/api/insights/conversations', (req, res) => {
    try {
        res.json({
            success: true,
            conversations: conversations(req.query.accountId || 1, req.query.limit)
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = {
    ensureSchema,
    extractText,
    saveHistoryMessages,
    stats,
    conversations,
    startBackgroundSync,
    getProgress,
    router
};
