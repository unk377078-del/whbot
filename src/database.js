const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');
const { pool } = require('./postgres');

const dataDir = require('./dataDir');
if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'whbot.sqlite');
const db = new DatabaseSync(dbPath);

// Enable WAL mode and foreign keys
db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        phone TEXT DEFAULT '',
        user_name TEXT DEFAULT '',
        profile_pic_url TEXT DEFAULT '',
        status TEXT DEFAULT 'disconnected', -- 'scan_qr', 'connected', 'disconnected'
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS tags (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE NOT NULL,
        color TEXT DEFAULT '#3b82f6',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS contacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER DEFAULT 1,
        jid TEXT NOT NULL,
        phone TEXT NOT NULL,
        name TEXT,
        tag TEXT DEFAULT 'عام',
        notes TEXT,
        is_group INTEGER DEFAULT 0,
        group_members_count INTEGER DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(account_id, jid),
        FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sequences (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sequence_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sequence_id INTEGER NOT NULL,
        order_index INTEGER NOT NULL DEFAULT 1,
        content TEXT NOT NULL,
        delay_minutes INTEGER DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sequence_id) REFERENCES sequences (id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS campaigns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER DEFAULT 1,
        title TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_tag TEXT,
        target_contact_ids TEXT,
        sequence_id INTEGER,
        single_message TEXT,
        status TEXT DEFAULT 'pending',
        scheduled_at TEXT NOT NULL,
        min_delay_sec INTEGER DEFAULT 20,
        max_delay_sec INTEGER DEFAULT 45,
        batch_size INTEGER DEFAULT 15,
        rest_minutes INTEGER DEFAULT 5,
        auto_spin INTEGER DEFAULT 1,
        total_targets INTEGER DEFAULT 0,
        sent_count INTEGER DEFAULT 0,
        failed_count INTEGER DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE SET NULL,
        FOREIGN KEY (sequence_id) REFERENCES sequences (id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS campaign_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER,
        campaign_id INTEGER,
        contact_id INTEGER,
        contact_name TEXT,
        phone TEXT,
        message_content TEXT,
        status TEXT NOT NULL,
        error_message TEXT,
        sent_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (campaign_id) REFERENCES campaigns (id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
    );

    CREATE TABLE IF NOT EXISTS auto_replies (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER DEFAULT 1,
        title TEXT NOT NULL,
        keywords TEXT NOT NULL,
        reply_text TEXT NOT NULL,
        media_path TEXT,
        match_type TEXT DEFAULT 'contains',
        is_active INTEGER DEFAULT 1,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS inbox_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER NOT NULL,
        jid TEXT NOT NULL,
        phone TEXT NOT NULL,
        sender_name TEXT DEFAULT '',
        message_text TEXT NOT NULL,
        media_path TEXT,
        from_me INTEGER DEFAULT 0,
        timestamp INTEGER NOT NULL,
        is_read INTEGER DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
    );

    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -8000;

    CREATE INDEX IF NOT EXISTS idx_inbox_acc_jid ON inbox_messages(account_id, jid);
    CREATE INDEX IF NOT EXISTS idx_inbox_acc_jid_ts ON inbox_messages(account_id, jid, timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_contacts_acc_group_id ON contacts(account_id, is_group, id DESC);
    CREATE INDEX IF NOT EXISTS idx_contacts_acc_tag ON contacts(account_id, tag);
    CREATE INDEX IF NOT EXISTS idx_contacts_acc_phone ON contacts(account_id, phone);
    CREATE INDEX IF NOT EXISTS idx_logs_acc_status_time ON campaign_logs(account_id, status, sent_at);
    CREATE INDEX IF NOT EXISTS idx_campaigns_acc_status ON campaigns(account_id, status);
    CREATE INDEX IF NOT EXISTS idx_auto_replies_acc_active ON auto_replies(account_id, is_active);
`);

// Add profile_pic_url column if not present
try { db.exec('ALTER TABLE accounts ADD COLUMN profile_pic_url TEXT DEFAULT "";'); } catch (e) {}
try { db.exec('ALTER TABLE campaigns ADD COLUMN media_path TEXT;'); } catch (e) {}
try { db.exec('ALTER TABLE sequence_messages ADD COLUMN media_path TEXT;'); } catch (e) {}
try { db.exec('ALTER TABLE campaign_logs ADD COLUMN media_path TEXT;'); } catch (e) {}
try { db.exec('ALTER TABLE campaigns ADD COLUMN is_rotation INTEGER DEFAULT 0;'); } catch (e) {}
try { db.exec('ALTER TABLE campaigns ADD COLUMN rotation_accounts TEXT DEFAULT "";'); } catch (e) {}
try { db.exec('ALTER TABLE contacts ADD COLUMN messages_sent_count INTEGER DEFAULT 0;'); } catch (e) {}
// Built after the column exists: a first-run database has no messages_sent_count yet.
try { db.exec('CREATE INDEX IF NOT EXISTS idx_contacts_acc_msg_count ON contacts(account_id, messages_sent_count);'); } catch (e) {}
try { db.exec('ALTER TABLE contacts ADD COLUMN last_message_at TEXT DEFAULT NULL;'); } catch (e) {}
try { db.exec('ALTER TABLE inbox_messages ADD COLUMN wa_message_id TEXT;'); } catch (e) {}
try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_wa_msg ON inbox_messages(account_id, wa_message_id) WHERE wa_message_id IS NOT NULL;"); } catch (e) {}
try { db.exec('ALTER TABLE campaigns ADD COLUMN exclude_already_messaged INTEGER DEFAULT 0;'); } catch (e) {}
try { db.exec('ALTER TABLE campaigns ADD COLUMN limit_type TEXT DEFAULT "all";'); } catch (e) {}
try { db.exec('ALTER TABLE campaigns ADD COLUMN limit_value INTEGER DEFAULT 0;'); } catch (e) {}

// Ensure account 1 exists
const accountCount = db.prepare('SELECT COUNT(*) as count FROM accounts').get().count;
if (accountCount === 0) {
    db.prepare(`
        INSERT INTO accounts (id, session_id, name, phone, user_name, status) 
        VALUES (1, 'account_1', 'الرقم الرئيسي', '', '', 'disconnected')
    `).run();
}

module.exports = {
    db,

    // ================= ACCOUNTS =================
    getAllAccounts() {
        return db.prepare(`
            SELECT 
                a.*,
                (SELECT COUNT(*) FROM contacts c WHERE c.account_id = a.id AND c.is_group = 0) as contacts_count,
                (SELECT COUNT(*) FROM contacts c WHERE c.account_id = a.id AND c.is_group = 1) as groups_count,
                (SELECT COUNT(*) FROM campaign_logs l WHERE l.account_id = a.id AND l.status = 'sent') as sent_count
            FROM accounts a
            ORDER BY a.id ASC
        `).all();
    },

    getAccountById(id) {
        return db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
    },

    createAccount(name) {
        const sessionId = `account_${Date.now()}`;
        const stmt = db.prepare(`
            INSERT INTO accounts (session_id, name, status)
            VALUES (?, ?, 'disconnected')
        `);
        const res = stmt.run(sessionId, name.trim());
        return {
            id: Number(res.lastInsertRowid),
            session_id: sessionId,
            name: name.trim(),
            status: 'disconnected'
        };
    },

    updateAccountInfo(id, { name, phone, user_name, profile_pic_url, status }) {
        const fields = [];
        const params = [];
        if (name !== undefined) { fields.push('name = ?'); params.push(name); }
        if (phone !== undefined) { fields.push('phone = ?'); params.push(phone); }
        if (user_name !== undefined) { fields.push('user_name = ?'); params.push(user_name); }
        if (profile_pic_url !== undefined) { fields.push('profile_pic_url = ?'); params.push(profile_pic_url); }
        if (status !== undefined) { fields.push('status = ?'); params.push(status); }

        if (fields.length > 0) {
            fields.push('updated_at = CURRENT_TIMESTAMP');
            params.push(id);
            db.prepare(`UPDATE accounts SET ${fields.join(', ')} WHERE id = ?`).run(...params);
        }
    },

    deleteAccount(id) {
        const count = db.prepare('SELECT COUNT(*) as c FROM accounts').get().c;
        if (count <= 1) {
            throw new Error('لا يمكن حذف الرقم الوحيد المتبقي في النظام.');
        }

        const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
        if (account) {
            db.prepare('DELETE FROM contacts WHERE account_id = ?').run(id);
            db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
            return account;
        }
        return null;
    },

    // ================= TAGS =================
    getAllTags(accountId = 1) {
        const accId = Number(accountId || 1);
        return db.prepare(`
            SELECT t.*, COUNT(c.id) as contacts_count
            FROM tags t
            LEFT JOIN contacts c ON c.tag = t.name AND c.is_group = 0 AND c.account_id = ?
            GROUP BY t.id
            ORDER BY t.id ASC
        `).all(accId);
    },

    addTag(name, color = '#3b82f6') {
        const stmt = db.prepare('INSERT INTO tags (name, color) VALUES (?, ?)');
        const result = stmt.run(name.trim(), color);
        return { id: Number(result.lastInsertRowid), name, color };
    },

    deleteTag(id) {
        const tag = db.prepare('SELECT name FROM tags WHERE id = ?').get(id);
        if (tag) {
            db.prepare("UPDATE contacts SET tag = 'عام' WHERE tag = ?").run(tag.name);
            db.prepare('DELETE FROM tags WHERE id = ?').run(id);
            return true;
        }
        return false;
    },

    // ================= CONTACTS & GROUPS =================
    upsertContact(accountId = 1, jid, phone, name, isGroup = 0, memberCount = 0) {
        if (!jid) return null;
        // Never save internal LID identities as contacts
        if (jid.endsWith('@lid')) return null;

        const cleanPhone = phone || (jid.includes('@') ? jid.split('@')[0] : jid);
        const defaultTag = isGroup ? 'مجموعة واتساب' : 'عام';
        const contactName = (name && name.trim()) ? name.trim() : cleanPhone;
        const accId = Number(accountId || 1);

        try {
            const stmt = db.prepare(`
                INSERT INTO contacts (account_id, jid, phone, name, tag, is_group, group_members_count)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(account_id, jid) DO UPDATE SET
                    name = CASE 
                        WHEN excluded.name != excluded.phone AND excluded.name != '' THEN excluded.name 
                        ELSE contacts.name 
                    END,
                    phone = excluded.phone,
                    is_group = excluded.is_group,
                    group_members_count = CASE 
                        WHEN excluded.group_members_count > 0 THEN excluded.group_members_count 
                        ELSE contacts.group_members_count 
                    END,
                    updated_at = CURRENT_TIMESTAMP
            `);
            const res = stmt.run(accId, jid, cleanPhone, contactName, defaultTag, isGroup, memberCount);
            return Number(res.lastInsertRowid);
        } catch (err) {
            console.error(`[DB] Upsert error for contact ${jid} (Account #${accId}):`, err.message);
            return null;
        }
    },

    upsertContactsBatch(accountId = 1, contactsList = []) {
        if (!Array.isArray(contactsList) || contactsList.length === 0) return 0;
        const accId = Number(accountId || 1);

        const stmt = db.prepare(`
            INSERT INTO contacts (account_id, jid, phone, name, tag, is_group, group_members_count)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(account_id, jid) DO UPDATE SET
                name = CASE 
                    WHEN excluded.name != excluded.phone AND excluded.name != '' THEN excluded.name 
                    ELSE contacts.name 
                END,
                phone = excluded.phone,
                is_group = excluded.is_group,
                group_members_count = CASE 
                    WHEN excluded.group_members_count > 0 THEN excluded.group_members_count 
                    ELSE contacts.group_members_count 
                END,
                updated_at = CURRENT_TIMESTAMP
        `);

        let insertedCount = 0;
        try {
            db.exec('BEGIN TRANSACTION');
            for (const item of contactsList) {
                if (!item.jid || item.jid.endsWith('@lid') || item.jid.includes('status') || item.jid.includes('broadcast')) {
                    continue;
                }
                const isGroup = item.isGroup ? 1 : 0;
                const cleanPhone = item.phone || (item.jid.includes('@') ? item.jid.split('@')[0] : item.jid);
                const defaultTag = isGroup ? 'مجموعة واتساب' : 'عام';
                const contactName = (item.name && item.name.trim()) ? item.name.trim() : cleanPhone;
                stmt.run(accId, item.jid, cleanPhone, contactName, defaultTag, isGroup, item.memberCount || 0);
                insertedCount++;
            }
            db.exec('COMMIT');
        } catch (err) {
            try { db.exec('ROLLBACK'); } catch (_) {}
            console.error(`[DB] Bulk upsert error for account #${accId}:`, err.message);
        }
        return insertedCount;
    },

    getContacts({ accountId = 1, search = '', tag = '', page = 1, limit = 50, filterType = 'all', savedFilter = 'all', messagedFilter = 'all' } = {}) {
        const accId = Number(accountId || 1);
        let where = 'WHERE c.account_id = ?';
        const params = [accId];

        if (filterType === 'individuals') {
            where += ' AND c.is_group = 0';
        } else if (filterType === 'groups') {
            where += ' AND c.is_group = 1';
        }

        if (savedFilter === 'saved') {
            where += " AND c.is_group = 0 AND c.name != c.phone AND c.name != '' AND c.jid NOT LIKE '%newsletter%'";
        } else if (savedFilter === 'unsaved') {
            where += " AND c.is_group = 0 AND (c.name = c.phone OR c.name = '' OR c.jid LIKE '%newsletter%')";
        }

        if (messagedFilter === 'never') {
            where += " AND c.is_group = 0 AND (c.messages_sent_count = 0 OR c.messages_sent_count IS NULL)";
        } else if (messagedFilter === 'messaged') {
            where += " AND c.is_group = 0 AND c.messages_sent_count > 0";
        }

        if (tag && tag !== 'الكل') {
            where += ' AND c.tag = ?';
            params.push(tag);
        }

        if (search) {
            where += ' AND (c.name LIKE ? OR c.phone LIKE ?)';
            const q = `%${search}%`;
            params.push(q, q);
        }

        const totalStmt = db.prepare(`SELECT COUNT(*) as total FROM contacts c ${where}`);
        const total = totalStmt.get(...params).total;

        const offset = (page - 1) * limit;
        const listStmt = db.prepare(`
            SELECT c.*, a.name as account_name, a.phone as account_phone,
                   CASE WHEN c.is_group = 0 AND c.name != c.phone AND c.name != '' AND c.jid NOT LIKE '%newsletter%' THEN 1 ELSE 0 END as is_saved_in_phone
            FROM contacts c
            LEFT JOIN accounts a ON a.id = c.account_id
            ${where} 
            ORDER BY c.is_group ASC, c.id DESC 
            LIMIT ? OFFSET ?
        `);
        const rows = listStmt.all(...params, limit, offset);

        const counts = db.prepare(`
            SELECT 
                COALESCE(SUM(CASE WHEN is_group = 0 THEN 1 ELSE 0 END), 0) as individuals_count,
                COALESCE(SUM(CASE WHEN is_group = 1 THEN 1 ELSE 0 END), 0) as groups_count,
                COALESCE(SUM(CASE WHEN is_group = 0 AND name != phone AND name != '' AND jid NOT LIKE '%newsletter%' THEN 1 ELSE 0 END), 0) as saved_in_phone_count,
                COALESCE(SUM(CASE WHEN is_group = 0 AND (messages_sent_count = 0 OR messages_sent_count IS NULL) THEN 1 ELSE 0 END), 0) as never_messaged_count,
                COALESCE(SUM(CASE WHEN is_group = 0 AND messages_sent_count > 0 THEN 1 ELSE 0 END), 0) as messaged_count
            FROM contacts WHERE account_id = ?
        `).get(accId);

        return { 
            total, 
            page, 
            limit, 
            rows,
            individualsCount: counts?.individuals_count || 0,
            groupsCount: counts?.groups_count || 0,
            savedInPhoneCount: counts?.saved_in_phone_count || 0,
            neverMessagedCount: counts?.never_messaged_count || 0,
            messagedCount: counts?.messaged_count || 0
        };
    },

    // Search Autocomplete for Recipients (Strictly Scoped to Account)
    searchRecipientsAutocomplete(accountId = 1, query = '') {
        const accId = Number(accountId || 1);
        let sql = `
            SELECT id, account_id, name, phone, jid, is_group, tag, group_members_count
            FROM contacts
            WHERE account_id = ?
        `;
        const params = [accId];

        if (query && query.trim()) {
            sql += ' AND (name LIKE ? OR phone LIKE ?)';
            const q = `%${query.trim()}%`;
            params.push(q, q);
        }

        sql += ' ORDER BY is_group ASC, id DESC LIMIT 15';
        return db.prepare(sql).all(...params);
    },

    getGroups(accountId = 1, search = '') {
        const accId = Number(accountId || 1);
        let sql = `
            SELECT c.*, a.name as account_name, a.phone as account_phone
            FROM contacts c
            LEFT JOIN accounts a ON c.account_id = a.id
            WHERE c.is_group = 1 AND c.account_id = ?
        `;
        const params = [accId];

        if (search && search.trim()) {
            sql += ' AND c.name LIKE ?';
            params.push(`%${search.trim()}%`);
        }

        sql += ' ORDER BY c.id DESC';
        const groups = db.prepare(sql).all(...params);

        const stats = db.prepare(`
            SELECT COUNT(*) as total_groups, COALESCE(SUM(group_members_count), 0) as total_members
            FROM contacts
            WHERE is_group = 1 AND account_id = ?
        `).get(accId);

        return { groups, stats };
    },

    getContactById(id) {
        return db.prepare('SELECT * FROM contacts WHERE id = ?').get(id);
    },

    updateContactTag(id, tag) {
        db.prepare('UPDATE contacts SET tag = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(tag, id);
    },

    updateContactBulkTag(ids, tag) {
        if (!Array.isArray(ids) || ids.length === 0) return;
        const placeholders = ids.map(() => '?').join(',');
        db.prepare(`UPDATE contacts SET tag = ?, updated_at = CURRENT_TIMESTAMP WHERE id IN (${placeholders})`).run(tag, ...ids);
    },

    updateContactDetails(id, { name, phone, tag, notes }) {
        db.prepare(`
            UPDATE contacts 
            SET name = ?, phone = ?, tag = ?, notes = ?, updated_at = CURRENT_TIMESTAMP 
            WHERE id = ?
        `).run(name, phone, tag, notes, id);
    },

    deleteContact(id) {
        db.prepare('DELETE FROM contacts WHERE id = ?').run(id);
    },

    // ================= SEQUENCES & MESSAGES =================
    getAllSequences() {
        return db.prepare(`
            SELECT s.*, COUNT(m.id) as message_count 
            FROM sequences s
            LEFT JOIN sequence_messages m ON m.sequence_id = s.id
            GROUP BY s.id
            ORDER BY s.id DESC
        `).all();
    },

    getSequenceWithMessages(id) {
        const sequence = db.prepare('SELECT * FROM sequences WHERE id = ?').get(id);
        if (!sequence) return null;
        const messages = db.prepare(`
            SELECT * FROM sequence_messages 
            WHERE sequence_id = ? 
            ORDER BY order_index ASC
        `).all(id);
        return { ...sequence, messages };
    },

    createSequence(name, description = '') {
        const stmt = db.prepare('INSERT INTO sequences (name, description) VALUES (?, ?)');
        const res = stmt.run(name, description);
        return Number(res.lastInsertRowid);
    },

    deleteSequence(id) {
        db.prepare('DELETE FROM sequences WHERE id = ?').run(id);
    },

    addMessageToSequence(sequenceId, content, delayMinutes = 0, mediaPath = null) {
        const lastOrder = db.prepare(`
            SELECT MAX(order_index) as max_order 
            FROM sequence_messages 
            WHERE sequence_id = ?
        `).get(sequenceId);
        const nextOrder = (lastOrder && lastOrder.max_order !== null) ? lastOrder.max_order + 1 : 1;

        const stmt = db.prepare(`
            INSERT INTO sequence_messages (sequence_id, order_index, content, delay_minutes, media_path)
            VALUES (?, ?, ?, ?, ?)
        `);
        const res = stmt.run(sequenceId, nextOrder, content, delayMinutes, mediaPath);
        return Number(res.lastInsertRowid);
    },

    updateSequenceMessage(id, content, delayMinutes, mediaPath = undefined) {
        if (mediaPath !== undefined) {
            db.prepare(`
                UPDATE sequence_messages 
                SET content = ?, delay_minutes = ?, media_path = ? 
                WHERE id = ?
            `).run(content, delayMinutes, mediaPath, id);
        } else {
            db.prepare(`
                UPDATE sequence_messages 
                SET content = ?, delay_minutes = ? 
                WHERE id = ?
            `).run(content, delayMinutes, id);
        }
    },

    reorderSequenceMessages(sequenceId, messageIdsInOrder) {
        if (!Array.isArray(messageIdsInOrder)) return;
        const stmt = db.prepare('UPDATE sequence_messages SET order_index = ? WHERE id = ? AND sequence_id = ?');
        messageIdsInOrder.forEach((msgId, index) => {
            stmt.run(index + 1, msgId, sequenceId);
        });
    },

    deleteSequenceMessage(id) {
        const msg = db.prepare('SELECT sequence_id, order_index FROM sequence_messages WHERE id = ?').get(id);
        if (msg) {
            db.prepare('DELETE FROM sequence_messages WHERE id = ?').run(id);
            const remaining = db.prepare(`
                SELECT id FROM sequence_messages 
                WHERE sequence_id = ? 
                ORDER BY order_index ASC
            `).all(msg.sequence_id);
            const updateStmt = db.prepare('UPDATE sequence_messages SET order_index = ? WHERE id = ?');
            remaining.forEach((m, idx) => {
                updateStmt.run(idx + 1, m.id);
            });
        }
    },

    // ================= CAMPAIGNS & LOGS =================
    createCampaign(data) {
        const stmt = db.prepare(`
            INSERT INTO campaigns (
                account_id, title, target_type, target_tag, target_contact_ids, 
                sequence_id, single_message, scheduled_at, 
                min_delay_sec, max_delay_sec, batch_size, rest_minutes, auto_spin, 
                total_targets, status, media_path, is_rotation, rotation_accounts,
                exclude_already_messaged, limit_type, limit_value
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)
        `);
        const res = stmt.run(
            data.account_id || 1,
            data.title,
            data.target_type,
            data.target_tag || null,
            data.target_contact_ids ? JSON.stringify(data.target_contact_ids) : null,
            data.sequence_id || null,
            data.single_message || null,
            data.scheduled_at,
            data.min_delay_sec || 20,
            data.max_delay_sec || 45,
            data.batch_size || 15,
            data.rest_minutes || 5,
            data.auto_spin !== undefined ? data.auto_spin : 1,
            data.total_targets || 0,
            data.media_path || null,
            data.is_rotation ? 1 : 0,
            data.rotation_accounts || '',
            data.exclude_already_messaged ? 1 : 0,
            data.limit_type || 'all',
            Number(data.limit_value || 0)
        );
        return Number(res.lastInsertRowid);
    },

    getAllCampaigns(accountId = 1) {
        const accId = Number(accountId || 1);
        return db.prepare(`
            SELECT c.*, s.name as sequence_name, a.name as account_name, a.phone as account_phone
            FROM campaigns c
            LEFT JOIN sequences s ON s.id = c.sequence_id
            LEFT JOIN accounts a ON a.id = c.account_id
            WHERE c.account_id = ?
            ORDER BY c.id DESC
        `).all(accId);
    },

    getCampaignById(id) {
        return db.prepare(`
            SELECT c.*, s.name as sequence_name, a.name as account_name, a.phone as account_phone 
            FROM campaigns c 
            LEFT JOIN sequences s ON s.id = c.sequence_id 
            LEFT JOIN accounts a ON a.id = c.account_id
            WHERE c.id = ?
        `).get(id);
    },

    updateCampaignStatus(id, status, { sent_count, failed_count } = {}) {
        const current = db.prepare('SELECT status FROM campaigns WHERE id = ?').get(id);
        if (current && current.status === 'cancelled' && status !== 'cancelled') {
            // Once cancelled, never revert status back to running/resting/completed
            if (sent_count !== undefined || failed_count !== undefined) {
                let sql = 'UPDATE campaigns SET updated_at = CURRENT_TIMESTAMP';
                const params = [];
                if (sent_count !== undefined) {
                    sql += ', sent_count = ?';
                    params.push(sent_count);
                }
                if (failed_count !== undefined) {
                    sql += ', failed_count = ?';
                    params.push(failed_count);
                }
                sql += ' WHERE id = ?';
                params.push(id);
                db.prepare(sql).run(...params);
            }
            return;
        }

        let sql = 'UPDATE campaigns SET status = ?, updated_at = CURRENT_TIMESTAMP';
        const params = [status];
        if (sent_count !== undefined) {
            sql += ', sent_count = ?';
            params.push(sent_count);
        }
        if (failed_count !== undefined) {
            sql += ', failed_count = ?';
            params.push(failed_count);
        }
        sql += ' WHERE id = ?';
        params.push(id);
        db.prepare(sql).run(...params);
    },

    deleteCampaign(id) {
        db.prepare('DELETE FROM campaign_logs WHERE campaign_id = ?').run(id);
        return db.prepare('DELETE FROM campaigns WHERE id = ?').run(id);
    },

    deleteAllCampaigns(accountId) {
        if (accountId) {
            const accId = Number(accountId);
            db.prepare('DELETE FROM campaign_logs WHERE campaign_id IN (SELECT id FROM campaigns WHERE account_id = ?)').run(accId);
            return db.prepare('DELETE FROM campaigns WHERE account_id = ?').run(accId);
        } else {
            db.prepare('DELETE FROM campaign_logs WHERE campaign_id IS NOT NULL').run();
            return db.prepare('DELETE FROM campaigns').run();
        }
    },

    logMessageSend(accountId, campaignId, contactId, contactName, phone, messageContent, status, errorMessage = null, mediaPath = null) {
        db.prepare(`
            INSERT INTO campaign_logs (
                account_id, campaign_id, contact_id, contact_name, phone, 
                message_content, status, error_message, media_path
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(accountId || 1, campaignId, contactId, contactName, phone, messageContent, status, errorMessage, mediaPath);

        if (status === 'sent') {
            try {
                db.prepare(`
                    UPDATE contacts 
                    SET messages_sent_count = COALESCE(messages_sent_count, 0) + 1, 
                        last_message_at = CURRENT_TIMESTAMP 
                    WHERE account_id = ? AND (id = ? OR phone = ?)
                `).run(accountId || 1, contactId, phone);
            } catch (err) {}
        }
    },

    getRecentLogs(limit = 100, accountId = 1) {
        const accId = Number(accountId || 1);
        return db.prepare(`
            SELECT l.*, c.title as campaign_title, a.name as account_name
            FROM campaign_logs l
            LEFT JOIN campaigns c ON c.id = l.campaign_id
            LEFT JOIN accounts a ON a.id = l.account_id
            WHERE l.account_id = ?
            ORDER BY l.id DESC
            LIMIT ?
        `).all(accId, limit);
    },

    getAccountDailyStats(accountId = 1) {
        const accId = Number(accountId || 1);
        const sentRow = db.prepare(`
            SELECT COUNT(*) as sent_today 
            FROM campaign_logs 
            WHERE account_id = ? 
              AND status = 'sent' 
              AND DATE(sent_at, 'localtime') = DATE('now', 'localtime')
        `).get(accId);

        const failedRow = db.prepare(`
            SELECT COUNT(*) as failed_today 
            FROM campaign_logs 
            WHERE account_id = ? 
              AND status = 'failed' 
              AND DATE(sent_at, 'localtime') = DATE('now', 'localtime')
        `).get(accId);

        const sentToday = sentRow ? (sentRow.sent_today || 0) : 0;
        const failedToday = failedRow ? (failedRow.failed_today || 0) : 0;
        const recommendedDailyCap = 80;
        const remainingSafe = Math.max(0, recommendedDailyCap - sentToday);

        return {
            accountId: accId,
            sentToday,
            failedToday,
            recommendedDailyCap,
            remainingSafe,
            isNearCap: sentToday >= 60,
            isCapExceeded: sentToday >= recommendedDailyCap
        };
    },

    // ================= ANALYTICS =================
    getDetailedAnalytics(accountId = null) {
        let accountFilter = '';
        const params = [];
        if (accountId && accountId !== 'all') {
            accountFilter = 'WHERE account_id = ?';
            params.push(Number(accountId));
        }

        const totalAccounts = db.prepare('SELECT COUNT(*) as c FROM accounts').get().c;
        const totalTags = db.prepare('SELECT COUNT(*) as c FROM tags').get().c;

        // Combined Contacts Counts (Single ultra-fast indexed query)
        const contactCounts = db.prepare(`
            SELECT 
                COUNT(*) as total_contacts,
                COALESCE(SUM(CASE WHEN is_group = 0 THEN 1 ELSE 0 END), 0) as total_individuals,
                COALESCE(SUM(CASE WHEN is_group = 1 THEN 1 ELSE 0 END), 0) as total_groups,
                COALESCE(SUM(CASE WHEN is_group = 0 AND (name != phone AND name NOT LIKE '%@%' AND name IS NOT NULL AND TRIM(name) != '') THEN 1 ELSE 0 END), 0) as saved_individuals
            FROM contacts 
            ${accountFilter}
        `).get(...params);

        const totalIndividuals = contactCounts?.total_individuals || 0;
        const totalGroups = contactCounts?.total_groups || 0;
        const savedIndividuals = contactCounts?.saved_individuals || 0;
        const unsavedIndividuals = Math.max(0, totalIndividuals - savedIndividuals);

        // Combined Campaigns Counts (Single query)
        const campCounts = db.prepare(`
            SELECT 
                COUNT(*) as total_campaigns,
                COALESCE(SUM(CASE WHEN status IN ('running', 'resting') THEN 1 ELSE 0 END), 0) as active_campaigns,
                COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) as completed_campaigns
            FROM campaigns 
            ${accountFilter}
        `).get(...params);

        const totalCampaigns = campCounts?.total_campaigns || 0;
        const activeCampaigns = campCounts?.active_campaigns || 0;
        const completedCampaigns = campCounts?.completed_campaigns || 0;

        const campaignsBreakdown = db.prepare(`
            SELECT status, COUNT(*) as count 
            FROM campaigns 
            ${accountFilter}
            GROUP BY status
        `).all(...params);

        // Combined Logs Counts (Single query)
        const logCounts = db.prepare(`
            SELECT 
                COALESCE(SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END), 0) as sent_logs,
                COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) as failed_logs
            FROM campaign_logs 
            ${accountFilter}
        `).get(...params);

        const sentLogs = logCounts?.sent_logs || 0;
        const failedLogs = logCounts?.failed_logs || 0;
        const totalSentAttempted = sentLogs + failedLogs;
        const successRate = totalSentAttempted > 0 ? ((sentLogs / totalSentAttempted) * 100).toFixed(1) : '100';

        const tagBreakdown = db.prepare(`
            SELECT t.name, t.color, COUNT(c.id) as count
            FROM tags t
            LEFT JOIN contacts c ON c.tag = t.name AND c.is_group = 0 ${accountId && accountId !== 'all' ? 'AND c.account_id = ' + Number(accountId) : ''}
            GROUP BY t.id
            ORDER BY count DESC
        `).all();

        const commonErrors = db.prepare(`
            SELECT error_message, COUNT(*) as count
            FROM campaign_logs
            ${accountFilter ? accountFilter + " AND status = 'failed' AND error_message IS NOT NULL" : "WHERE status = 'failed' AND error_message IS NOT NULL"}
            GROUP BY error_message
            ORDER BY count DESC
            LIMIT 5
        `).all(...params);

        const recentLogsStats = db.prepare(`
            SELECT 
                DATE(sent_at) as date,
                SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) as sent,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed
            FROM campaign_logs
            ${accountFilter}
            GROUP BY DATE(sent_at)
            ORDER BY date DESC
            LIMIT 7
        `).all(...params);

        return {
            totalAccounts,
            totalIndividuals,
            savedIndividuals,
            unsavedIndividuals,
            totalGroups,
            totalContacts: totalIndividuals + totalGroups,
            totalTags,
            totalCampaigns,
            activeCampaigns,
            completedCampaigns,
            campaignsBreakdown,
            recentLogsStats,
            sentLogs,
            failedLogs,
            successRate,
            tagBreakdown,
            commonErrors
        };
    },

    // ================= AUTO REPLIES (CHATBOT) — Prisma Postgres =================
    // Rules are stored in the auto_replies table (db/migrations/001_auto_replies.sql).
    async getAutoReplies(accountId = 1) {
        const result = await pool.query(`
            SELECT id, account_id, title, keywords, reply_text, media_path, match_type, is_active, created_at
            FROM auto_replies
            WHERE account_id = $1
            ORDER BY id DESC
        `, [Number(accountId || 1)]);
        return result.rows;
    },

    async getAutoReplyById(id) {
        const result = await pool.query(`
            SELECT id, account_id, title, keywords, reply_text, media_path, match_type, is_active, created_at
            FROM auto_replies
            WHERE id = $1
        `, [Number(id)]);
        return result.rows[0] || null;
    },

    async getActiveAutoRepliesForAccount(accountId = 1) {
        const result = await pool.query(`
            SELECT id, account_id, title, keywords, reply_text, media_path, match_type, is_active, created_at
            FROM auto_replies
            WHERE account_id = $1 AND is_active = 1
            ORDER BY id ASC
        `, [Number(accountId || 1)]);
        return result.rows;
    },

    async createAutoReply({ account_id = 1, title, keywords, reply_text, media_path = null, match_type = 'contains', is_active = 1 }) {
        const result = await pool.query(`
            INSERT INTO auto_replies (account_id, title, keywords, reply_text, media_path, match_type, is_active)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING id
        `, [
            Number(account_id || 1),
            title,
            keywords,
            reply_text,
            media_path || null,
            match_type || 'contains',
            is_active ? 1 : 0
        ]);
        return result.rows[0].id;
    },

    async updateAutoReply(id, { title, keywords, reply_text, media_path = null, match_type = 'contains', is_active = 1 }) {
        await pool.query(`
            UPDATE auto_replies
            SET title = $1, keywords = $2, reply_text = $3, media_path = $4, match_type = $5, is_active = $6
            WHERE id = $7
        `, [
            title,
            keywords,
            reply_text,
            media_path !== undefined ? media_path : null,
            match_type || 'contains',
            is_active ? 1 : 0,
            Number(id)
        ]);
    },

    async toggleAutoReplyActive(id) {
        await pool.query(`
            UPDATE auto_replies
            SET is_active = CASE WHEN is_active = 1 THEN 0 ELSE 1 END
            WHERE id = $1
        `, [Number(id)]);
    },

    async deleteAutoReply(id) {
        await pool.query('DELETE FROM auto_replies WHERE id = $1', [Number(id)]);
    },

    // ================= LIVE INBOX & MESSAGES =================
    saveInboxMessage({ account_id, jid, phone, sender_name = '', message_text = '', media_path = null, from_me = 0, timestamp = null, is_read = 0, wa_message_id = null }) {
        const ts = timestamp || Date.now();
        const stmt = db.prepare(`
            INSERT OR IGNORE INTO inbox_messages (account_id, jid, phone, sender_name, message_text, media_path, from_me, timestamp, is_read, wa_message_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const res = stmt.run(Number(account_id), jid, phone, sender_name, message_text, media_path || null, from_me ? 1 : 0, ts, is_read ? 1 : 0, wa_message_id || null);
        if (!Number(res.changes) && wa_message_id) {
            const dup = db.prepare('SELECT id FROM inbox_messages WHERE account_id = ? AND wa_message_id = ?').get(Number(account_id), wa_message_id);
            if (dup) {
                return { id: Number(dup.id), account_id: Number(account_id), jid, phone, sender_name, message_text, media_path, from_me: from_me ? 1 : 0, timestamp: ts, is_read: is_read ? 1 : 0, duplicate: true };
            }
        }
        return {
            id: Number(res.lastInsertRowid),
            account_id: Number(account_id),
            jid,
            phone,
            sender_name,
            message_text,
            media_path,
            from_me: from_me ? 1 : 0,
            timestamp: ts,
            is_read: is_read ? 1 : 0
        };
    },

    getInboxConversations(accountId = 1) {
        const accId = Number(accountId || 1);
        const rows = db.prepare(`
            SELECT 
                m.jid,
                m.phone,
                COALESCE(c.name, m.sender_name, m.phone) as display_name,
                c.tag,
                m.message_text as last_message,
                m.media_path as last_media,
                m.from_me as last_from_me,
                m.timestamp as last_timestamp,
                (SELECT COUNT(*) FROM inbox_messages u WHERE u.account_id = m.account_id AND u.jid = m.jid AND u.is_read = 0 AND u.from_me = 0) as unread_count
            FROM inbox_messages m
            LEFT JOIN contacts c ON c.account_id = m.account_id AND c.jid = m.jid
            WHERE m.account_id = ? AND m.id IN (
                SELECT MAX(id) FROM inbox_messages WHERE account_id = ? GROUP BY jid
            )
            ORDER BY m.timestamp DESC
            LIMIT 50
        `).all(accId, accId);
        return rows;
    },

    getConversationMessages(accountId = 1, jid, limit = 60) {
        const accId = Number(accountId || 1);
        return db.prepare(`
            SELECT m.*, COALESCE(c.name, m.sender_name, m.phone) as contact_name
            FROM inbox_messages m
            LEFT JOIN contacts c ON c.account_id = m.account_id AND c.jid = m.jid
            WHERE m.account_id = ? AND m.jid = ?
            ORDER BY m.timestamp ASC
            LIMIT ?
        `).all(accId, jid, limit);
    },

    markConversationRead(accountId = 1, jid) {
        const accId = Number(accountId || 1);
        return db.prepare(`
            UPDATE inbox_messages 
            SET is_read = 1 
            WHERE account_id = ? AND jid = ? AND is_read = 0
        `).run(accId, jid);
    },

    // ================= SETTINGS =================
    getSetting(key, fallback = null) {
        const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
        return row ? row.value : fallback;
    },

    setSetting(key, value) {
        db.prepare(`
            INSERT INTO settings (key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(String(key), String(value));
        return true;
    },

    // ================= SYSTEM / MAINTENANCE =================
    getTableCounts() {
        const one = (sql) => db.prepare(sql).get().c;
        return {
            accounts: one('SELECT COUNT(*) as c FROM accounts'),
            contacts: one('SELECT COUNT(*) as c FROM contacts'),
            groups: one('SELECT COUNT(*) as c FROM contacts WHERE is_group = 1'),
            campaigns: one('SELECT COUNT(*) as c FROM campaigns'),
            logs: one('SELECT COUNT(*) as c FROM campaign_logs'),
            inbox: one('SELECT COUNT(*) as c FROM inbox_messages'),
            sequences: one('SELECT COUNT(*) as c FROM sequences')
        };
    },

    deleteLogsOlderThan(days) {
        const safeDays = Math.max(1, Number(days) || 90);
        const res = db.prepare(`
            DELETE FROM campaign_logs
            WHERE sent_at IS NOT NULL
              AND datetime(sent_at) < datetime('now', 'localtime', ?)
        `).run(`-${safeDays} days`);
        return Number(res.changes || 0);
    },

    getReferencedMediaPaths() {
        const rows = db.prepare(`
            SELECT media_path FROM campaigns WHERE media_path IS NOT NULL AND media_path <> ''
            UNION SELECT media_path FROM sequence_messages WHERE media_path IS NOT NULL AND media_path <> ''
            UNION SELECT media_path FROM campaign_logs WHERE media_path IS NOT NULL AND media_path <> ''
            UNION SELECT media_path FROM auto_replies WHERE media_path IS NOT NULL AND media_path <> ''
            UNION SELECT media_path FROM inbox_messages WHERE media_path IS NOT NULL AND media_path <> ''
        `).all();
        return rows.map(r => String(r.media_path));
    },

    getInterruptedCampaigns() {
        return db.prepare(`
            SELECT id, title, account_id, total_targets, sent_count, scheduled_at, created_at
            FROM campaigns WHERE status = 'running' ORDER BY id ASC
        `).all();
    },

    // ================= CAMPAIGN REMINDERS & ALERTS =================
    getUpcomingCampaignReminders(accountId = null) {
        let sql = `
            SELECT c.*, a.name as account_name, a.phone as account_phone,
                   CAST(ROUND((julianday(c.scheduled_at) - julianday('now', 'localtime')) * 24 * 60) AS INTEGER) as minutes_left
            FROM campaigns c
            LEFT JOIN accounts a ON a.id = c.account_id
            WHERE c.status = 'pending'
        `;
        const params = [];
        if (accountId && accountId !== 'all') {
            sql += ' AND c.account_id = ?';
            params.push(Number(accountId));
        }
        sql += ' ORDER BY c.scheduled_at ASC LIMIT 10';
        return db.prepare(sql).all(...params);
    }
};
