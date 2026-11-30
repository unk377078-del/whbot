/**
 * Customer insights: product-line classification + inactivity report.
 *
 * Everything here is derived from data the dashboard already stores
 * (contacts.notes, contacts.last_message_at, inbox_messages). There is no
 * external service involved, so it works offline and costs nothing.
 */
const express = require('express');
const db = require('./database');
const chatHistory = require('./chatHistory');

const DAY_MS = 24 * 60 * 60 * 1000;

const CATEGORIES = [
    {
        key: 'white',
        label: 'فراخ بيضاء',
        keywords: ['فراخ بيضا', 'فراخ بيضاء', 'فراخ ابيض', 'فرخة بيضا', 'فرخه بيضا', 'بيضا', 'بيضاء', 'ابيض', 'أبيض']
    },
    {
        key: 'baladi',
        label: 'فراخ بلدي',
        keywords: ['فراخ بلدي', 'فرخة بلدي', 'فرخه بلدي', 'بلدي', 'بلدى', 'بلديّه']
    },
    {
        key: 'thighs',
        label: 'وراك',
        keywords: ['وراك', 'ورك', 'وراك فراخ', 'وراك بالعضم']
    },
    {
        key: 'breast',
        label: 'صدور / فيليه',
        keywords: ['صدور', 'صدر', 'فيليه', 'فيلي', 'شيش طاووق', 'شيش', 'بانيه', 'بانية']
    }
];

const CATEGORY_BY_LABEL = new Map(CATEGORIES.map((c) => [c.label, c]));

// Arabic normalisation: drop diacritics/tatweel and unify the letters people
// type interchangeably, so "بلدي" matches "بلدى" and "أبيض" matches "ابيض".
function normalize(value) {
    return String(value || '')
        .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
        .replace(/[أإآٱ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/ؤ/g, 'و')
        .replace(/ئ/g, 'ي')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

// Deduplicated after normalisation: "بلدي" and "بلدى" become the same word and
// must not count twice for a single mention.
const NORMALIZED_KEYWORDS = new Map(
    CATEGORIES.map((category) => [
        category.key,
        [...new Set(category.keywords.map((word) => normalize(word)).filter(Boolean))]
    ])
);

let schemaReady = false;

function ensureSchema() {
    if (schemaReady) return;
    db.db.exec(`
        CREATE TABLE IF NOT EXISTS contact_categories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_id INTEGER NOT NULL DEFAULT 1,
            contact_id INTEGER NOT NULL,
            category TEXT NOT NULL,
            score REAL DEFAULT 0,
            source TEXT DEFAULT 'keywords',
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(contact_id, category)
        );
        CREATE INDEX IF NOT EXISTS idx_contact_categories_cat ON contact_categories(account_id, category);
    `);
    // Older versions classified channels and broadcasts as customers; those
    // labels are meaningless now that they are no longer customers.
    db.db.exec(`
        DELETE FROM contact_categories WHERE contact_id IN (
            SELECT id FROM contacts WHERE jid NOT LIKE '%@s.whatsapp.net'
        );
    `);
    schemaReady = true;
}

// Only one-to-one chats are customers: channels, groups and broadcasts are not.
function isCustomer(contact) {
    return Boolean(contact) && !contact.is_group && String(contact.jid || '').endsWith('@s.whatsapp.net');
}

function scoreText(text, weight) {
    const haystack = normalize(text);
    const scores = new Map();
    if (!haystack) return scores;

    for (const [key, words] of NORMALIZED_KEYWORDS.entries()) {
        let hits = 0;
        for (const word of words) {
            if (!word) continue;
            let from = 0;
            while (from < haystack.length) {
                const at = haystack.indexOf(word, from);
                if (at === -1) break;
                hits += 1;
                from = at + word.length;
            }
        }
        if (hits > 0) scores.set(key, (scores.get(key) || 0) + hits * weight);
    }
    return scores;
}

function addScores(target, extra) {
    for (const [key, value] of extra.entries()) {
        target.set(key, (target.get(key) || 0) + value);
    }
}

/**
 * Classifies one contact from its notes (weighted heavier, since the shop owner
 * wrote them on purpose) plus everything said in the conversation.
 */
function classifyContact(contactId) {
    const contact = db.db.prepare('SELECT * FROM contacts WHERE id = ?').get(Number(contactId));
    if (!isCustomer(contact)) return [];

    // Notes and tags are deliberate owner input, so they outweigh chatter.
    const scores = scoreText(contact.notes || '', 3);
    addScores(scores, scoreText(contact.tag || '', 3));
    const messages = db.db.prepare(`
        SELECT message_text, from_me FROM inbox_messages
        WHERE account_id = ? AND jid = ? AND message_text IS NOT NULL
        ORDER BY timestamp DESC LIMIT 300
    `).all(contact.account_id, contact.jid);

    for (const row of messages) {
        const text = String(row.message_text || '');
        if (!text.trim()) continue;
        // The shop's own long price blasts mention every product line, so they
        // say nothing about what this particular customer buys.
        if (row.from_me && text.length > 600) continue;
        addScores(scores, scoreText(text, row.from_me ? 0.5 : 1));
    }

    if (scores.size === 0) {
        db.db.prepare('DELETE FROM contact_categories WHERE contact_id = ? AND source = ?').run(contact.id, 'keywords');
        return [];
    }

    const best = Math.max(...scores.values());
    const threshold = Math.max(0.5, best * 0.5);
    const kept = [...scores.entries()].filter(([, value]) => value >= threshold);

    const now = new Date().toISOString();
    const insert = db.db.prepare(`
        INSERT INTO contact_categories (account_id, contact_id, category, score, source, updated_at)
        VALUES (?, ?, ?, ?, 'keywords', ?)
        ON CONFLICT(contact_id, category) DO UPDATE SET
            score = excluded.score,
            source = excluded.source,
            updated_at = excluded.updated_at
    `);
    const keepLabels = new Set();

    for (const [key, value] of kept) {
        const category = CATEGORIES.find((c) => c.key === key);
        if (!category) continue;
        keepLabels.add(category.label);
        insert.run(contact.account_id, contact.id, category.label, value / best, now);
    }

    // Drop stale automatic labels that no longer match the conversation, but
    // never touch labels the owner set by hand.
    const existing = db.db.prepare('SELECT category, source FROM contact_categories WHERE contact_id = ?').all(contact.id);
    const remove = db.db.prepare('DELETE FROM contact_categories WHERE contact_id = ? AND category = ?');
    for (const row of existing) {
        if (row.source === 'manual') continue;
        if (!keepLabels.has(row.category)) remove.run(contact.id, row.category);
    }

    return [...keepLabels];
}

function classifyAccount(accountId) {
    const accId = Number(accountId || 1);
    const candidates = db.db.prepare(`
        SELECT DISTINCT c.id FROM contacts c
        WHERE c.account_id = ? AND c.jid LIKE '%@s.whatsapp.net'
          AND (
            (c.notes IS NOT NULL AND TRIM(c.notes) <> '')
            OR EXISTS (SELECT 1 FROM inbox_messages m WHERE m.account_id = c.account_id AND m.jid = c.jid)
          )
    `).all(accId);

    let classified = 0;
    const labels = new Map();

    for (const row of candidates) {
        const applied = classifyContact(row.id);
        if (applied.length > 0) {
            classified += 1;
            for (const label of applied) labels.set(label, (labels.get(label) || 0) + 1);
        }
    }

    return { evaluated: candidates.length, classified, labels: Object.fromEntries(labels) };
}

function parseStamp(value) {
    if (!value) return 0;
    if (typeof value === 'number') return value;
    const text = String(value).trim();
    if (!text) return 0;
    // SQLite CURRENT_TIMESTAMP is UTC without a zone marker.
    const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)
        ? text.replace(' ', 'T') + 'Z'
        : text.replace(' ', 'T');
    const parsed = Date.parse(iso);
    return Number.isNaN(parsed) ? 0 : parsed;
}

function loadActivity(accountId) {
    const accId = Number(accountId || 1);

    const inbox = new Map();
    const rows = db.db.prepare(`
        SELECT jid,
               MAX(timestamp) AS last_ts,
               COUNT(*) AS total,
               SUM(CASE WHEN from_me = 1 THEN 1 ELSE 0 END) AS sent,
               SUM(CASE WHEN from_me = 0 THEN 1 ELSE 0 END) AS received
        FROM inbox_messages
        WHERE account_id = ?
        GROUP BY jid
    `).all(accId);
    for (const row of rows) {
        inbox.set(row.jid, {
            lastTs: Number(row.last_ts) || 0,
            total: Number(row.total) || 0,
            sent: Number(row.sent) || 0,
            received: Number(row.received) || 0
        });
    }

    const contacts = db.db.prepare(`
        SELECT id, name, phone, jid, tag, notes, messages_sent_count, last_message_at
        FROM contacts
        WHERE account_id = ? AND jid LIKE '%@s.whatsapp.net'
    `).all(accId);

    return contacts.map((contact) => {
        const chat = inbox.get(contact.jid) || { lastTs: 0, total: 0, sent: 0, received: 0 };
        const lastTs = Math.max(chat.lastTs, parseStamp(contact.last_message_at));
        const sentCount = Math.max(chat.sent, Number(contact.messages_sent_count) || 0);
        return {
            id: contact.id,
            name: contact.name || contact.phone,
            phone: contact.phone,
            jid: contact.jid,
            tag: contact.tag || 'عام',
            notes: contact.notes || '',
            lastActivityTs: lastTs,
            messages: chat.total,
            sent: sentCount,
            received: chat.received
        };
    });
}

/** Engagement proxy: who actually talks to us, with a recency decay. */
function engagementScore(person, now) {
    const daysIdle = person.lastActivityTs > 0 ? Math.floor((now - person.lastActivityTs) / DAY_MS) : 9999;
    let recency = 5;
    if (daysIdle < 7) recency = 60;
    else if (daysIdle < 14) recency = 45;
    else if (daysIdle < 30) recency = 30;
    else if (daysIdle < 60) recency = 15;

    return Math.round(30 * person.sent + 40 * person.received + recency);
}

function buildInsights({ accountId = 1, inactiveDays = 14 } = {}) {
    ensureSchema();
    const accId = Number(accountId || 1);
    const days = Math.max(1, Number(inactiveDays) || 14);
    const now = Date.now();

    const people = loadActivity(accId);
    const byContact = new Map(people.map((p) => [p.id, p]));

    const labels = db.db.prepare(`
        SELECT contact_id, category, source, score FROM contact_categories WHERE account_id = ?
    `).all(accId);
    const labelsByContact = new Map();
    for (const row of labels) {
        if (!labelsByContact.has(row.contact_id)) labelsByContact.set(row.contact_id, []);
        labelsByContact.get(row.contact_id).push({ category: row.category, source: row.source, score: row.score });
    }

    const enriched = people.map((person) => {
        const daysIdle = person.lastActivityTs > 0
            ? Math.floor((now - person.lastActivityTs) / DAY_MS)
            : null;
        return {
            ...person,
            daysIdle,
            score: engagementScore(person, now),
            categories: (labelsByContact.get(person.id) || []).map((l) => l.category)
        };
    });

    const categoryCards = CATEGORIES.map((category) => {
        const matching = enriched
            .filter((person) => person.categories.includes(category.label))
            .sort((a, b) => b.score - a.score);

        const members = matching
            .map((person) => ({
                id: person.id,
                name: person.name,
                phone: person.phone,
                jid: person.jid,
                score: person.score,
                messages: person.messages,
                daysIdle: person.daysIdle,
                lastActivity: person.lastActivityTs ? new Date(person.lastActivityTs).toISOString() : null
            }));

        return {
            key: category.key,
            label: category.label,
            customers: members.length,
            // A "best customer" only means something once there was real contact.
            best: members.find((person) => person.lastActivity) || null,
            top: members.filter((person) => person.lastActivity).slice(0, 5)
        };
    });

    const inactive = enriched
        .filter((person) => person.lastActivityTs > 0 && (person.daysIdle ?? 0) >= days)
        .sort((a, b) => (b.daysIdle ?? 0) - (a.daysIdle ?? 0))
        .slice(0, 200)
        .map((person) => ({
            id: person.id,
            name: person.name,
            phone: person.phone,
            jid: person.jid,
            categories: person.categories,
            daysIdle: person.daysIdle,
            messages: person.messages,
            score: person.score,
            lastActivity: new Date(person.lastActivityTs).toISOString()
        }));

    const activeRecently = enriched.filter((person) => person.lastActivityTs > 0 && (person.daysIdle ?? 999) < days);

    return {
        generatedAt: new Date().toISOString(),
        accountId: accId,
        inactiveDays: days,
        categories: CATEGORIES.map((c) => c.label),
        history: chatHistory.stats(accId),
        totals: {
            tracked: enriched.filter((person) => person.lastActivityTs > 0).length,
            classified: enriched.filter((person) => person.categories.length > 0).length,
            inactive: inactive.length,
            activeRecently: activeRecently.length,
            conversations: enriched.filter((person) => person.messages > 0).length
        },
        categoryCards,
        inactive
    };
}

function setManualCategories(contactId, categories) {
    ensureSchema();
    const contact = db.db.prepare('SELECT id, account_id, is_group, jid FROM contacts WHERE id = ?').get(Number(contactId));
    if (!contact) {
        const err = new Error('العميل غير موجود');
        err.statusCode = 404;
        throw err;
    }
    if (!isCustomer(contact)) {
        const err = new Error('التصنيف متاح للعملاء الأفراد فقط');
        err.statusCode = 400;
        throw err;
    }

    const list = Array.isArray(categories) ? categories : [];
    const valid = [];
    for (const label of list) {
        const category = CATEGORY_BY_LABEL.get(String(label).trim());
        if (category) valid.push(category.label);
    }

    db.db.prepare("DELETE FROM contact_categories WHERE contact_id = ? AND source = 'manual'").run(contact.id);
    const insert = db.db.prepare(`
        INSERT INTO contact_categories (account_id, contact_id, category, score, source, updated_at)
        VALUES (?, ?, ?, 1, 'manual', ?)
        ON CONFLICT(contact_id, category) DO UPDATE SET
            source = 'manual', score = 1, updated_at = excluded.updated_at
    `);
    const now = new Date().toISOString();
    for (const label of valid) insert.run(contact.account_id, contact.id, label, now);

    return valid;
}

const router = express.Router();

router.get('/api/insights', (req, res) => {
    try {
        const accountId = req.query.accountId || 1;
        const inactiveDays = req.query.days || 14;
        res.json({ success: true, insights: buildInsights({ accountId, inactiveDays }) });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/api/insights/classify', (req, res) => {
    try {
        const { accountId, contactId } = req.body || {};
        if (contactId) {
            const applied = classifyContact(contactId);
            return res.json({ success: true, contactId: Number(contactId), categories: applied });
        }
        const result = classifyAccount(accountId || 1);
        res.json({ success: true, result });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/api/insights/contact/:id/categories', (req, res) => {
    try {
        const applied = setManualCategories(req.params.id, (req.body || {}).categories);
        res.json({ success: true, categories: applied });
    } catch (err) {
        res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
});

module.exports = {
    CATEGORIES,
    ensureSchema,
    normalize,
    scoreText,
    classifyContact,
    classifyAccount,
    buildInsights,
    setManualCategories,
    router
};
