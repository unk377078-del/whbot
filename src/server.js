const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const xlsx = require('xlsx');
const multer = require('multer');

const db = require('./database');
const whatsappService = require('./whatsapp');
const schedulerService = require('./scheduler');
const PolymorphicEngine = require('./polymorphicEngine');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST']
    }
});

whatsappService.setSocketIO(io);
schedulerService.setSocketIO(io);

// Uploads configuration
const uploadsDir = path.join(__dirname, '..', 'data', 'uploads');
if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadsDir);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(file.originalname).toLowerCase();
        cb(null, 'media-' + uniqueSuffix + ext);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 30 * 1024 * 1024 } // 30 MB max
});

// Middleware
app.use(cors());
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/uploads', express.static(uploadsDir));

io.on('connection', (socket) => {
    socket.emit('all_accounts_status', whatsappService.getAllStatuses());
    socket.emit('analytics_data', db.getDetailedAnalytics());
});

// ================= API ROUTES =================

// File Upload endpoint
app.post('/api/upload', upload.single('media'), (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, error: 'لم يتم استلام أي ملف' });
        }
        res.json({
            success: true,
            filePath: req.file.path,
            filename: req.file.filename,
            originalname: req.file.originalname,
            url: `/uploads/${req.file.filename}`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 1. Status & Analytics
app.get('/api/status', (req, res) => {
    const accountId = req.query.accountId;
    res.json({
        accounts: whatsappService.getAllStatuses(),
        overview: db.getDetailedAnalytics(accountId)
    });
});

app.get('/api/analytics', (req, res) => {
    try {
        const accountId = req.query.accountId;
        const analytics = db.getDetailedAnalytics(accountId);
        res.json({ success: true, analytics });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 2. Multi-Account Management
app.get('/api/accounts', (req, res) => {
    try {
        const accounts = db.getAllAccounts();
        const statuses = accounts.map(a => {
            const status = whatsappService.getStatus(a.id);
            return {
                ...a,
                isConnected: status.isConnected,
                isConnecting: status.isConnecting,
                qrCode: status.qrCode,
                profilePicUrl: status.profilePicUrl || a.profile_pic_url || ''
            };
        });
        res.json({ success: true, accounts: statuses });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/accounts', async (req, res) => {
    try {
        const { name } = req.body;
        if (!name) return res.status(400).json({ success: false, error: 'اسم الرقم/الحساب مطلوب' });

        const account = db.createAccount(name);
        // Connect immediately to generate QR code
        setTimeout(() => whatsappService.connectAccount(account.id), 500);

        res.json({ success: true, account });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.put('/api/accounts/:id', (req, res) => {
    try {
        const { name } = req.body;
        db.updateAccountInfo(req.params.id, { name });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/accounts/:id', async (req, res) => {
    try {
        const id = req.params.id;
        await whatsappService.logoutAccount(id);
        const deleted = db.deleteAccount(id);
        res.json({ success: true, deleted });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/accounts/:id/connect', async (req, res) => {
    try {
        const force = req.query.force === '1' || req.query.force === 'true' || Boolean(req.body?.force);
        const status = await whatsappService.connectAccount(req.params.id, force);
        res.json({ success: true, status });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/accounts/:id/logout', async (req, res) => {
    try {
        await whatsappService.logoutAccount(req.params.id);
        res.json({ success: true, message: 'Logged out successfully' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/accounts/:id/sync', async (req, res) => {
    try {
        const result = await whatsappService.syncAccountContactsAndGroups(req.params.id);
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/accounts/:id/daily-stats', (req, res) => {
    try {
        const stats = db.getAccountDailyStats(req.params.id);
        res.json({ success: true, stats });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 3. Contacts (Scoped by Account)
app.get('/api/contacts', (req, res) => {
    try {
        const { accountId, search, tag, page, limit, filterType, savedFilter, messagedFilter } = req.query;
        const result = db.getContacts({
            accountId: accountId || null,
            search: search || '',
            tag: tag || '',
            page: parseInt(page) || 1,
            limit: parseInt(limit) || 50,
            filterType: filterType || 'all',
            savedFilter: savedFilter || 'all',
            messagedFilter: messagedFilter || 'all'
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/contacts', (req, res) => {
    try {
        const { account_id, name, phone, tag, notes, is_group } = req.body;
        if (!phone) {
            return res.status(400).json({ success: false, error: 'رقم الهاتف مطلوب' });
        }

        const accountId = account_id ? Number(account_id) : 1;
        const jid = whatsappService.formatPhoneToJid(phone);
        const contactId = db.upsertContact(accountId, jid, phone, name || phone, is_group ? 1 : 0);

        if (tag) db.updateContactTag(contactId, tag);
        if (notes) db.updateContactDetails(contactId, { name: name || phone, phone, tag: tag || 'عام', notes });

        res.json({ success: true, contactId });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.put('/api/contacts/:id', (req, res) => {
    try {
        const id = req.params.id;
        const { name, phone, tag, notes } = req.body;
        db.updateContactDetails(id, { name, phone, tag, notes });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/contacts/:id', (req, res) => {
    try {
        db.deleteContact(req.params.id);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/contacts/bulk-tag', (req, res) => {
    try {
        const { ids, tag } = req.body;
        if (!Array.isArray(ids) || !tag) {
            return res.status(400).json({ success: false, error: 'يرجى تحديد جهات الاتصال والتصنيف' });
        }
        db.updateContactBulkTag(ids, tag);
        res.json({ success: true, count: ids.length });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Import contacts to a specific account
app.post('/api/contacts/import', (req, res) => {
    try {
        const { accountId, contacts, defaultTag } = req.body;
        if (!Array.isArray(contacts) || contacts.length === 0) {
            return res.status(400).json({ success: false, error: 'لم يتم توفير جهات اتصال' });
        }

        const accId = accountId ? Number(accountId) : 1;
        let imported = 0;
        for (const item of contacts) {
            const rawPhone = item.phone || item.mobile || item['رقم الهاتف'] || item['الموبايل'] || item['الهاتف'];
            if (!rawPhone) continue;

            const name = item.name || item['الاسم'] || item['اسم العميل'] || rawPhone;
            const tag = item.tag || item['التصنيف'] || defaultTag || 'عام';
            const notes = item.notes || item['ملاحظات'] || '';

            const jid = whatsappService.formatPhoneToJid(rawPhone);
            const phone = rawPhone.toString().replace(/[^0-9]/g, '');

            const contactId = db.upsertContact(accId, jid, phone, name, 0);
            if (contactId) {
                db.updateContactDetails(contactId, { name, phone, tag, notes });
                imported++;
            }
        }

        res.json({ success: true, count: imported });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Groups dedicated API
app.get('/api/groups', (req, res) => {
    try {
        const { accountId, search } = req.query;
        const result = db.getGroups(accountId, search || '');
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/groups/sync', async (req, res) => {
    try {
        const { accountId } = req.body;
        const targetAccId = accountId && accountId !== 'all' ? Number(accountId) : null;
        let totalSynced = 0;

        const accounts = db.getAllAccounts();
        for (const acc of accounts) {
            if (targetAccId && acc.id !== targetAccId) continue;
            const session = whatsappService.getAccountSession(acc.id);
            if (session.isConnected && session.sock) {
                const r = await whatsappService.syncAccountContactsAndGroups(acc.id);
                totalSynced += (r.groupsCount || 0);
            }
        }
        res.json({ success: true, count: totalSynced });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Search recipients autocomplete (contacts + groups)
app.get('/api/recipients/autocomplete', (req, res) => {
    try {
        const { accountId, q } = req.query;
        const results = db.searchRecipientsAutocomplete(accountId, q || '');
        res.json({ success: true, results });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 4. Tags
app.get('/api/tags', (req, res) => {
    try {
        const accountId = Number(req.query.accountId || 1);
        const tags = db.getAllTags(accountId);
        res.json({ success: true, tags });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/tags', (req, res) => {
    try {
        const { name, color } = req.body;
        if (!name) return res.status(400).json({ success: false, error: 'اسم التصنيف مطلوب' });
        const tag = db.addTag(name, color);
        res.json({ success: true, tag });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/tags/:id', (req, res) => {
    try {
        const ok = db.deleteTag(req.params.id);
        res.json({ success: ok });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 5. Sequences
app.get('/api/sequences', (req, res) => {
    try {
        const sequences = db.getAllSequences();
        res.json({ success: true, sequences });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/sequences/:id', (req, res) => {
    try {
        const seq = db.getSequenceWithMessages(req.params.id);
        if (!seq) return res.status(404).json({ success: false, error: 'السلسلة غير موجودة' });
        res.json({ success: true, sequence: seq });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/sequences', (req, res) => {
    try {
        const { name, description } = req.body;
        if (!name) return res.status(400).json({ success: false, error: 'اسم السلسلة مطلوب' });
        const id = db.createSequence(name, description || '');
        res.json({ success: true, id });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/sequences/:id', (req, res) => {
    try {
        db.deleteSequence(req.params.id);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/sequences/:id/messages', (req, res) => {
    try {
        const { content, delay_minutes, media_path } = req.body;
        if (!content && !media_path) return res.status(400).json({ success: false, error: 'محتوى الرسالة أو الصورة مطلوب' });
        const messageId = db.addMessageToSequence(req.params.id, content || '', parseInt(delay_minutes) || 0, media_path || null);
        res.json({ success: true, messageId });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.put('/api/sequences/messages/:id', (req, res) => {
    try {
        const { content, delay_minutes, media_path } = req.body;
        db.updateSequenceMessage(req.params.id, content || '', parseInt(delay_minutes) || 0, media_path);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/sequences/:id/reorder', (req, res) => {
    try {
        const { messageIds } = req.body;
        if (!Array.isArray(messageIds)) {
            return res.status(400).json({ success: false, error: 'يرجى إرسال مصفوفة معرفات الرسائل بالترتيب' });
        }
        db.reorderSequenceMessages(req.params.id, messageIds);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/sequences/messages/:id', (req, res) => {
    try {
        db.deleteSequenceMessage(req.params.id);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 6. Campaigns
app.get('/api/campaigns', (req, res) => {
    try {
        const accountId = req.query.accountId;
        const campaigns = db.getAllCampaigns(accountId);
        res.json({ success: true, campaigns });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/campaigns/active', (req, res) => {
    try {
        const active = db.db.prepare(`
            SELECT c.*, a.name as account_name, a.phone as account_phone
            FROM campaigns c
            LEFT JOIN accounts a ON c.account_id = a.id
            WHERE c.status IN ('running', 'resting', 'paused')
            ORDER BY c.updated_at DESC
            LIMIT 1
        `).get();
        res.json({ success: true, activeCampaign: active || null });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Preview campaign targets count with exclude_already_messaged & limit calculation
app.post('/api/campaigns/preview-targets', (req, res) => {
    try {
        const {
            account_id,
            target_type,
            target_tag,
            target_contact_ids,
            exclude_already_messaged,
            limit_type,
            limit_value
        } = req.body;

        const accId = account_id ? Number(account_id) : 1;

        // Base matching contacts before exclude_already_messaged or limit
        const baseContacts = schedulerService.getTargetContacts({
            account_id: accId,
            target_type: target_type || 'all',
            target_tag,
            target_contact_ids,
            exclude_already_messaged: 0,
            limit_type: 'all',
            limit_value: 0
        });

        const alreadyMessagedCount = baseContacts.filter(c => (Number(c.messages_sent_count) || 0) > 0).length;
        const newContactsCount = baseContacts.length - alreadyMessagedCount;

        // Final contacts after applying exclude_already_messaged and limit
        const finalContacts = schedulerService.getTargetContacts({
            account_id: accId,
            target_type: target_type || 'all',
            target_tag,
            target_contact_ids,
            exclude_already_messaged: exclude_already_messaged ? 1 : 0,
            limit_type: limit_type || 'all',
            limit_value: parseInt(limit_value) || 0
        });

        res.json({
            success: true,
            totalBase: baseContacts.length,
            alreadyMessagedCount,
            newContactsCount,
            finalTargetCount: finalContacts.length
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Live Preview of Polymorphic Variations for user verification
app.post('/api/campaigns/preview-polymorphic', (req, res) => {
    try {
        const { message, contactName } = req.body;
        if (!message) return res.status(400).json({ success: false, error: 'يرجى كتابة نص الرسالة أولاً' });

        const sample1 = PolymorphicEngine.transform(message, { name: contactName || 'محمد علي' }, { fullPolymorphism: true });
        const sample2 = PolymorphicEngine.transform(message, { name: contactName || 'أحمد محمود' }, { fullPolymorphism: true });
        const sample3 = PolymorphicEngine.transform(message, { name: contactName || 'عميلنا العزيز' }, { fullPolymorphism: true });

        res.json({
            success: true,
            samples: [sample1, sample2, sample3]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/campaigns', (req, res) => {
    try {
        const {
            account_id,
            title,
            target_type,
            target_tag,
            target_contact_ids,
            sequence_id,
            single_message,
            media_path,
            scheduled_at,
            min_delay_sec,
            max_delay_sec,
            batch_size,
            rest_minutes,
            auto_spin,
            exclude_already_messaged,
            limit_type,
            limit_value
        } = req.body;

        if (!title) return res.status(400).json({ success: false, error: 'عنوان الحملة مطلوب' });
        if (!sequence_id && !single_message && !media_path) {
            return res.status(400).json({ success: false, error: 'يرجى اختيار سلسلة رسائل أو كتابة رسالة أو إرفاق صورة للحملة' });
        }

        const accId = account_id ? Number(account_id) : 1;

        // Calculate accurate total targets using the exact scheduler filtering logic
        const targetContacts = schedulerService.getTargetContacts({
            account_id: accId,
            target_type: target_type || 'all',
            target_tag,
            target_contact_ids,
            exclude_already_messaged: exclude_already_messaged ? 1 : 0,
            limit_type: limit_type || 'all',
            limit_value: parseInt(limit_value) || 0
        });
        const totalTargets = targetContacts.length;

        const scheduledTime = scheduled_at ? new Date(scheduled_at).toISOString() : new Date().toISOString();

        const campaignId = db.createCampaign({
            account_id: accId,
            title,
            target_type: target_type || 'all',
            target_tag,
            target_contact_ids,
            sequence_id,
            single_message,
            scheduled_at: scheduledTime,
            min_delay_sec: parseInt(min_delay_sec) || 4,
            max_delay_sec: parseInt(max_delay_sec) || 8,
            batch_size: parseInt(batch_size) || 20,
            rest_minutes: parseInt(rest_minutes) || 2,
            auto_spin: auto_spin !== undefined ? (auto_spin ? 1 : 0) : 1,
            total_targets: totalTargets,
            media_path: media_path || null,
            is_rotation: 0,
            rotation_accounts: '',
            exclude_already_messaged: exclude_already_messaged ? 1 : 0,
            limit_type: limit_type || 'all',
            limit_value: parseInt(limit_value) || 0
        });

        const isImmediate = !scheduled_at || new Date(scheduled_at) <= new Date();
        if (isImmediate) {
            schedulerService.runCampaign(campaignId).catch(console.error);
        }

        res.json({ success: true, campaignId, totalTargets });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/campaigns/:id/pause', (req, res) => {
    try {
        schedulerService.pauseCampaign(Number(req.params.id));
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/campaigns/:id/resume', (req, res) => {
    try {
        schedulerService.resumeCampaign(Number(req.params.id));
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/campaigns/:id/cancel', (req, res) => {
    try {
        schedulerService.cancelCampaign(Number(req.params.id));
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/campaigns/:id/run-now', (req, res) => {
    try {
        schedulerService.runCampaign(Number(req.params.id)).catch(console.error);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/campaigns/:id', (req, res) => {
    try {
        const id = Number(req.params.id);
        try { schedulerService.cancelCampaign(id); } catch (e) {}
        db.deleteCampaign(id);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/campaigns', (req, res) => {
    try {
        const accountId = req.query.accountId ? Number(req.query.accountId) : null;
        db.deleteAllCampaigns(accountId);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 7. Logs
app.get('/api/logs', (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 100;
        const accountId = req.query.accountId;
        const logs = db.getRecentLogs(limit, accountId);
        res.json({ success: true, logs });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8. Direct test message from specific account
app.post('/api/send-direct', async (req, res) => {
    try {
        const { account_id, phone, message, media_path } = req.body;
        if (!phone || (!message && !media_path)) {
            return res.status(400).json({ success: false, error: 'المستلم ومحتوى الرسالة أو الصورة مطلوبان' });
        }
        const accId = account_id ? Number(account_id) : 1;
        const processed = schedulerService.formatPersonalizedMessage(
            message || '', 
            { name: 'صديقي', phone, tag: 'عام' }, 
            1
        );
        const hasMedia = media_path && fs.existsSync(media_path);
        if (hasMedia) {
            await whatsappService.sendMediaMessage(accId, phone, media_path, processed, { simulateTyping: true });
        } else {
            await whatsappService.sendTextMessage(accId, phone, processed, { simulateTyping: true });
        }
        
        db.logMessageSend(accId, null, null, phone, phone, processed, 'sent', null, hasMedia ? media_path : null);
        const acc = db.getAccountById(accId);
        io.emit('message_sent', {
            accountId: accId,
            accountName: acc?.name || 'حساب #' + accId,
            contactName: phone,
            phone,
            status: 'sent',
            hasMedia: Boolean(hasMedia),
            time: new Date().toLocaleTimeString('ar-EG')
        });

        res.json({ success: true, message: `تم إرسال الرسالة بنجاح عبر "${acc?.name || 'الرقم المختار'}"` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Helper: Commercial Trading Peak Hour Alert (Egyptian Market Timings)
function getCommercialPeakHourAlert() {
    const now = new Date();
    const hours = now.getHours();
    const minutes = now.getMinutes();
    const timeVal = hours + minutes / 60;

    // Morning poultry & merchant price updates: 10:30 AM - 1:30 PM (10.5 - 13.5)
    if (timeVal >= 10.5 && timeVal <= 13.5) {
        return {
            isPeak: true,
            type: 'morning_prices',
            title: 'ذروة إعلان أسعار الصباح (10:30 ص - 1:30 م)',
            message: 'التوقيت الذهبي لإرسال ونشر أسعار اليوم وعروض التجزئة والجملة.',
            badge: 'وقت ذهبي للأسعار'
        };
    }
    // Evening offers & dinner preparation: 5:00 PM - 8:30 PM (17.0 - 20.5)
    if (timeVal >= 17.0 && timeVal <= 20.5) {
        return {
            isPeak: true,
            type: 'evening_offers',
            title: 'ذروة عروض المساء والعشاء (5:00 م - 8:30 م)',
            message: 'توقيت مناسب جداً لعروض وجبات العشاء، الخصومات المسائية وتذكير الزبائن بالطلبات.',
            badge: 'وقت ذروة مسائي'
        };
    }

    return {
        isPeak: false,
        type: 'standard',
        title: 'أوقات العمل العادية',
        message: 'مواعيد العمل القياسية. التزم بفترات الراحة الآمنة بين الرسائل للحفاظ على الخطوط.',
        badge: 'فترة عادية'
    };
}

// 9. Campaign Reminders & Trading Peak Alerts
app.get('/api/campaigns/reminders', (req, res) => {
    try {
        const accountId = req.query.accountId;
        const upcoming = db.getUpcomingCampaignReminders(accountId);
        const peakAlert = getCommercialPeakHourAlert();
        res.json({
            success: true,
            reminders: upcoming,
            peakAlert
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 10. Auto-Replies (Chatbot per branch)
app.get('/api/auto-replies', (req, res) => {
    try {
        const accountId = req.query.accountId || 1;
        const rules = db.getAutoReplies(accountId);
        res.json({ success: true, rules });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/auto-replies', (req, res) => {
    try {
        const { account_id, title, keywords, reply_text, media_path, match_type, is_active } = req.body;
        if (!title || !keywords || !reply_text) {
            return res.status(400).json({ success: false, error: 'العنوان والكلمات المفتاحية ونص الرد مطلوبة' });
        }
        const id = db.createAutoReply({
            account_id: account_id || 1,
            title,
            keywords,
            reply_text,
            media_path,
            match_type: match_type || 'contains',
            is_active: is_active !== undefined ? is_active : 1
        });
        res.json({ success: true, id });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.put('/api/auto-replies/:id', (req, res) => {
    try {
        const { title, keywords, reply_text, media_path, match_type, is_active } = req.body;
        db.updateAutoReply(Number(req.params.id), {
            title,
            keywords,
            reply_text,
            media_path,
            match_type,
            is_active
        });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/auto-replies/:id/toggle', (req, res) => {
    try {
        db.toggleAutoReplyActive(Number(req.params.id));
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/auto-replies/:id', (req, res) => {
    try {
        db.deleteAutoReply(Number(req.params.id));
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/auto-replies/test-match', (req, res) => {
    try {
        const { account_id, message } = req.body;
        if (!message) return res.status(400).json({ success: false, error: 'نص الرسالة مطلوب للاختبار' });

        const rules = db.getActiveAutoRepliesForAccount(account_id || 1);
        const norm = message.trim().toLowerCase();
        let matchedRule = null;

        for (const r of rules) {
            const kws = r.keywords.split(',').map(k => k.trim().toLowerCase()).filter(k => k.length > 0);
            const isMatch = r.match_type === 'exact' 
                ? kws.some(k => norm === k)
                : kws.some(k => norm.includes(k));
            if (isMatch) {
                matchedRule = r;
                break;
            }
        }

        if (matchedRule) {
            res.json({
                success: true,
                matched: true,
                ruleTitle: matchedRule.title,
                replyText: matchedRule.reply_text.replace(/\{name\}|\[الاسم\]|\{الاسم\}/gi, 'محمد (تجربة)'),
                mediaPath: matchedRule.media_path
            });
        } else {
            res.json({
                success: true,
                matched: false,
                message: 'لم تتطابق أي قاعدة من قواعد الفرع مع هذه العبارة.'
            });
        }
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 11. Live Web Inbox
app.get('/api/inbox/conversations', (req, res) => {
    try {
        const accountId = req.query.accountId || 1;
        const conversations = db.getInboxConversations(accountId);
        res.json({ success: true, conversations });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/inbox/messages', (req, res) => {
    try {
        const accountId = req.query.accountId || 1;
        const jid = req.query.jid;
        if (!jid) return res.status(400).json({ success: false, error: 'معرف المحادثة jid مطلوب' });

        const messages = db.getConversationMessages(accountId, jid, 100);
        db.markConversationRead(accountId, jid);
        res.json({ success: true, messages });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/inbox/read', (req, res) => {
    try {
        const { account_id, jid } = req.body;
        if (account_id && jid) {
            db.markConversationRead(account_id, jid);
        }
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/inbox/send', async (req, res) => {
    try {
        const { account_id, jid, message, media_path } = req.body;
        if (!jid || (!message && !media_path)) {
            return res.status(400).json({ success: false, error: 'معرف المحادثة والرسالة مطلوبان' });
        }
        const accId = account_id ? Number(account_id) : 1;
        const phone = jid.includes('@') ? jid.split('@')[0] : jid;
        const hasMedia = media_path && fs.existsSync(media_path);

        if (hasMedia) {
            await whatsappService.sendMediaMessage(accId, jid, media_path, message || '', { simulateTyping: true });
        } else {
            await whatsappService.sendTextMessage(accId, jid, message, { simulateTyping: true });
        }

        const savedMsg = db.saveInboxMessage({
            account_id: accId,
            jid,
            phone,
            sender_name: 'أنت',
            message_text: message || '',
            media_path: hasMedia ? media_path : null,
            from_me: 1,
            timestamp: Date.now(),
            is_read: 1
        });

        io.emit('inbox_message_received', {
            accountId: accId,
            message: savedMsg
        });

        res.json({ success: true, message: savedMsg });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
    console.log(`=======================================================`);
    console.log(`🚀 WHBot Multi-Account CRM Server running on port ${PORT}`);
    console.log(`=======================================================`);
    schedulerService.start();
});

// Auto-connect accounts on startup
setTimeout(() => {
    whatsappService.autoConnectAll();
}, 1500);
