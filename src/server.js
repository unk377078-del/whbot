// Campaign schedules are stored in local time; pin the timezone explicitly so
// moving the machine or changing the OS clock setting cannot shift sends.
process.env.TZ = process.env.TZ || 'Africa/Cairo';

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const xlsx = require('xlsx');
const multer = require('multer');

const db = require('./database');
const licensing = require('./licensing');
const whatsappService = require('./whatsapp');
const schedulerService = require('./scheduler');
const system = require('./system');
const insights = require('./insights');
const chatHistory = require('./chatHistory');
const aiBot = require('./aiBot');
const developer = require('./developer');
const updater = require('./updater');
const { createRateLimiter } = require('./rateLimit');
const PolymorphicEngine = require('./polymorphicEngine');

const PORT = Number(process.env.PORT) || 3000;
// Loopback only by default: the dashboard has no login, so it must not answer
// other machines on the LAN. Override with HOST=0.0.0.0 deliberately.
const HOST = process.env.HOST || '127.0.0.1';

const ALLOWED_ORIGINS = new Set([
    `http://127.0.0.1:${PORT}`,
    `http://localhost:${PORT}`,
    `http://[::1]:${PORT}`,
    ...(process.env.APP_ORIGIN ? [String(process.env.APP_ORIGIN).replace(/\/$/, '')] : [])
]);

function isAllowedOrigin(origin) {
    if (!origin) return true;
    try {
        return ALLOWED_ORIGINS.has(String(origin).replace(/\/$/, ''));
    } catch (err) {
        return false;
    }
}

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: (origin, callback) => callback(null, isAllowedOrigin(origin)),
        methods: ['GET', 'POST']
    }
});

whatsappService.setSocketIO(io);
schedulerService.setSocketIO(io);

// Uploads configuration
const uploadsDir = path.join(require('./dataDir'), 'uploads');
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

const ALLOWED_UPLOAD_EXTENSIONS = new Set([
    '.jpg', '.jpeg', '.png', '.webp', '.gif',
    '.mp4', '.mov', '.mkv',
    '.mp3', '.ogg', '.opus', '.m4a', '.aac', '.wav',
    '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.csv', '.txt', '.vcf'
]);

function uploadFileFilter(req, file, cb) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
        const err = new Error('نوع الملف غير مدعوم. المسموح: صور، فيديو، صوت، أو مستندات (PDF/Word/Excel/CSV).');
        err.statusCode = 400;
        return cb(err);
    }
    cb(null, true);
}

const upload = multer({
    storage,
    fileFilter: uploadFileFilter,
    limits: { fileSize: 30 * 1024 * 1024, files: 1 } // 30 MB max, single file
});

// Middleware
app.disable('x-powered-by');

// Same-machine only: reject cross-origin browser calls and non-JSON bodies
// from unknown pages. This closes the CSRF hole left by an open CORS policy.
app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
        if (!isAllowedOrigin(origin)) {
            return res.status(403).json({
                success: false,
                code: 'ORIGIN_FORBIDDEN',
                error: 'تم رفض الطلب لأنه صادر من مصدر غير مسموح به.'
            });
        }
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Admin-Token, X-Requested-With');
        res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
});

app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/uploads', express.static(uploadsDir));

io.on('connection', (socket) => {
    const lic = licensing.getLicenseStatus();
    socket.emit('license_status_changed', lic);
    if (lic.active) {
        socket.emit('all_accounts_status', whatsappService.getAllStatuses());
        socket.emit('analytics_data', db.getDetailedAnalytics());
    }
});

// Abuse guards for the few endpoints that accept secrets.
const activationLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: 'محاولات تفعيل كثيرة جداً. انتظر 15 دقيقة قبل المحاولة مرة أخرى.'
});
const adminLoginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: 'محاولات دخول كثيرة إلى لوحة الإدارة. انتظر 15 دقيقة.'
});
const adminSetupLimiter = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 3,
    message: 'تم تجاوز عدد محاولات إعداد لوحة الإدارة. انتظر ساعة.'
});
const uploadLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 20,
    message: 'تم رفع عدد كبير من الملفات في وقت قصير. انتظر دقيقة.'
});

// ================= LICENSE & PACKAGES API =================
function requireAdminToken(req, res, next) {
    const token = req.headers['x-admin-token'] || '';
    if (!licensing.verifyAdminSessionToken(token)) {
        return res.status(401).json({ success: false, code: 'ADMIN_UNAUTHORIZED', error: 'انتهت جلسة الإدارة أو كلمة المرور غير صحيحة' });
    }
    next();
}

app.get('/api/license/status', (req, res) => {
    try {
        const license = licensing.getLicenseStatus();
        const packages = licensing.listPackages(true);
        res.json({ success: true, license, packages });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/license/packages', (req, res) => {
    try {
        res.json({ success: true, packages: licensing.listPackages(true) });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/license/activate', activationLimiter, async (req, res) => {
    try {
        const { code } = req.body || {};
        const license = await licensing.activateCodeRemotely(code);
        io.emit('license_status_changed', license);
        setTimeout(() => {
            whatsappService.autoConnectAll();
        }, 400);
        res.json({ success: true, license });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

app.post('/api/license/admin/setup', adminSetupLimiter, (req, res) => {
    try {
        const { pin } = req.body || {};
        const token = licensing.setupAdminPin(pin);
        res.json({ success: true, token });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

app.post('/api/license/admin/login', adminLoginLimiter, (req, res) => {
    try {
        const { pin } = req.body || {};
        if (!licensing.isAdminConfigured()) {
            return res.status(400).json({ success: false, code: 'ADMIN_NOT_CONFIGURED', error: 'يرجى تعيين كلمة مرور الإدارة أولاً.' });
        }
        if (!licensing.verifyAdminPin(pin)) {
            return res.status(401).json({ success: false, error: 'كلمة مرور الإدارة غير صحيحة.' });
        }
        const token = licensing.createAdminSessionToken();
        res.json({ success: true, token });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/license/admin/overview', requireAdminToken, (req, res) => {
    try {
        res.json({
            success: true,
            license: licensing.getLicenseStatus(),
            packages: licensing.listPackages(false),
            codes: licensing.listActivationCodes(150),
            events: licensing.listLicenseEvents(50)
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/license/admin/packages', requireAdminToken, (req, res) => {
    try {
        const pkg = licensing.createPackage(req.body || {});
        res.json({ success: true, package: pkg });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

app.put('/api/license/admin/packages/:id', requireAdminToken, (req, res) => {
    try {
        const pkg = licensing.updatePackage(Number(req.params.id), req.body || {});
        res.json({ success: true, package: pkg });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

app.delete('/api/license/admin/packages/:id', requireAdminToken, (req, res) => {
    try {
        licensing.deletePackage(Number(req.params.id));
        res.json({ success: true });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

app.post('/api/license/admin/codes/generate', requireAdminToken, (req, res) => {
    try {
        const codes = licensing.generateCodesForPackage(req.body || {});
        res.json({ success: true, codes });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

app.post('/api/license/admin/codes/:id/revoke', requireAdminToken, (req, res) => {
    try {
        licensing.revokeActivationCode(Number(req.params.id));
        res.json({ success: true });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

// Developer dashboard: every client (code), its validity, devices and numbers.
app.get('/api/license/admin/clients', requireAdminToken, async (req, res) => {
    try {
        const local = developer.getLocalClients();
        const central = await developer.getCentralClients();
        let update = null;
        try {
            update = await updater.checkForUpdates({ force: req.query.forceUpdate === '1' });
        } catch (err) {
            update = { current: updater.getCurrentVersion(), status: 'error', message: err.message };
        }
        res.setHeader('Cache-Control', 'no-store');
        res.json({ success: true, local, central, update });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// App version and update availability. Reachable without an active license so
// an expired install can still receive the fixed build.
app.get('/api/app/update', async (req, res) => {
    try {
        const update = await updater.checkForUpdates({ force: req.query.force === '1' });
        res.setHeader('Cache-Control', 'no-store');
        res.json({ success: true, update });
    } catch (err) {
        res.status(502).json({
            success: false,
            error: err.message,
            current: updater.getCurrentVersion()
        });
    }
});

// ================= SYSTEM / BACKUP API =================
// Available even when the license is inactive: backups and health checks are
// exactly what an expired install needs.
app.get('/api/system/status', async (req, res, next) => {
    try {
        const status = await system.getStatus();
        status.license = licensing.getLicenseStatus();
        res.json({ success: true, status });
    } catch (err) {
        next(err);
    }
});

app.get('/api/system/backups', (req, res) => {
    try {
        res.json({ success: true, backups: system.listBackups().reverse(), keep: system.KEEP_BACKUPS });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/system/backup', async (req, res, next) => {
    try {
        const backup = await system.createBackup({ reason: 'manual' });
        res.json({ success: true, backup });
    } catch (err) {
        next(err);
    }
});

app.post('/api/system/cleanup', (req, res) => {
    try {
        const result = system.cleanup({ logRetentionDays: req.body?.logRetentionDays });
        res.json({ success: true, result });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.put('/api/system/settings', (req, res) => {
    try {
        const days = Number(req.body?.logRetentionDays);
        if (!Number.isFinite(days) || days < 7 || days > 3650) {
            return res.status(400).json({ success: false, error: 'مدة الاحتفاظ بالسجل يجب أن تكون بين 7 و 3650 يوماً.' });
        }
        db.setSetting('log_retention_days', String(Math.round(days)));
        res.json({ success: true, logRetentionDays: Math.round(days) });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Enforce active license on all CRM API routes
app.use('/api', (req, res, next) => {
    if (req.path.startsWith('/license')) return next();
    if (req.path === '/app/update') return next();
    const lic = licensing.getLicenseStatus();
    if (!lic.active) {
        return res.status(403).json({
            success: false,
            code: lic.status === 'expired' ? 'LICENSE_EXPIRED' : 'LICENSE_REQUIRED',
            error: lic.status === 'expired'
                ? 'انتهت مدة الاشتراك الشهرية. يرجى إدخال كود تفعيل جديد للمتابعة.'
                : 'البرنامج غير مفعّل. يرجى إدخال كود التفعيل للبدء.',
            license: lic
        });
    }
    next();
});

// ================= API ROUTES =================

// File Upload endpoint
app.post('/api/upload', uploadLimiter, upload.single('media'), (req, res) => {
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
        const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : (err.statusCode || 400);
        res.status(status).json({ success: false, error: err.message });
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

        const license = licensing.assertCanAddAccount();
        const account = db.createAccount(name);
        // Connect immediately to generate QR code
        setTimeout(() => {
            whatsappService.connectAccount(account.id).catch(err => {
                console.log(`[Account #${account.id}] Initial connect note:`, err.message);
            });
        }, 500);

        res.json({ success: true, account, license: licensing.getLicenseStatus() });
    } catch (err) {
        res.status(err.statusCode || 500).json({ success: false, code: err.code, error: err.message });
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
        res.status(err.statusCode || 500).json({ success: false, code: err.code, error: err.message });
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
app.get('/api/auto-replies', async (req, res) => {
    try {
        const accountId = req.query.accountId || 1;
        const rules = await db.getAutoReplies(accountId);
        res.json({ success: true, rules });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/auto-replies', async (req, res) => {
    try {
        const { account_id, title, keywords, reply_text, media_path, match_type, is_active } = req.body;
        if (!title || !keywords || !reply_text) {
            return res.status(400).json({ success: false, error: 'العنوان والكلمات المفتاحية ونص الرد مطلوبة' });
        }
        const id = await db.createAutoReply({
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

app.put('/api/auto-replies/:id', async (req, res) => {
    try {
        const { title, keywords, reply_text, media_path, match_type, is_active } = req.body;
        await db.updateAutoReply(Number(req.params.id), {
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

app.post('/api/auto-replies/:id/toggle', async (req, res) => {
    try {
        await db.toggleAutoReplyActive(Number(req.params.id));
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/auto-replies/:id', async (req, res) => {
    try {
        await db.deleteAutoReply(Number(req.params.id));
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/auto-replies/test-match', async (req, res) => {
    try {
        const { account_id, message } = req.body;
        if (!message) return res.status(400).json({ success: false, error: 'نص الرسالة مطلوب للاختبار' });

        const rules = await db.getActiveAutoRepliesForAccount(account_id || 1);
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

// 12. Customer insights (product lines, inactivity, best customers)
app.use(insights.router);
insights.ensureSchema();

// 12b. Reading real chat history (initial sync + on-demand backfill)
app.use(chatHistory.router);
chatHistory.ensureSchema();

// 13. AI assistant settings & dry-run tester (never sends a message)
const aiBotLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 12,
    message: 'محاولات كثيرة على المساعد الذكي. انتظر دقيقة.'
});

app.get('/api/ai-bot', (req, res) => {
    try {
        res.json({ success: true, config: aiBot.getPublicConfig(), pending: aiBot.pendingCount() });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/ai-bot', (req, res) => {
    try {
        const config = aiBot.saveConfig(req.body || {});
        res.json({ success: true, config });
    } catch (err) {
        res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
});

app.post('/api/ai-bot/test', aiBotLimiter, async (req, res) => {
    try {
        const result = await aiBot.testReply((req.body || {}).message);
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
});

// ================= FALLBACKS & ERROR HANDLING =================
app.use('/api', (req, res) => {
    res.status(404).json({ success: false, code: 'NOT_FOUND', error: 'المسار المطلوب غير موجود.' });
});

app.use((req, res) => {
    res.status(404).type('text').send('الصفحة غير موجودة');
});

// Logs server faults with the route that produced them instead of dropping the
// socket or leaking a stack trace to the dashboard.
app.use((err, req, res, next) => {
    const status = err.statusCode || err.status || 500;
    if (status >= 500) {
        console.error(`[API Error] ${req.method} ${req.originalUrl}:`, err);
    }
    if (res.headersSent) return next(err);
    res.status(status).json({
        success: false,
        code: err.code || (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST'),
        error: status >= 500
            ? 'حدث خطأ غير متوقع في الخادم. راجع سجل التشغيل.'
            : (err.message || 'طلب غير صالح.')
    });
});

server.listen(PORT, HOST, () => {
    console.log(`=======================================================`);
    console.log(`🚀 WHBot Multi-Account CRM Server running on http://${HOST}:${PORT}`);
    console.log(`=======================================================`);
    schedulerService.start();
    system.start();

    let lastLicenseState = null;
    const syncLicense = async () => {
        try {
            if (licensing.remoteLicense.isConfigured()) {
                await licensing.remoteLicense.sync(
                    licensing.getStoredLicenseCode(),
                    licensing.getMachineFingerprint()
                );
            }

            const justExpired = licensing.expireElapsedLicenses();
            const currentLicense = licensing.getLicenseStatus();
            const previousActive = Boolean(lastLicenseState && lastLicenseState.active);
            const becameActive = !previousActive && currentLicense.active;
            if ((justExpired || (previousActive && !currentLicense.active)) && !currentLicense.active) {
                console.warn('[License Watcher] License inactive. Locking sessions until verified again.');
                for (const campId of schedulerService.activeCampaignJobs.keys()) {
                    schedulerService.pauseCampaign(campId);
                }
                whatsappService.disconnectAllWithoutLogout();
            }

            const stateKey = `${currentLicense.active}:${currentLicense.status}:${currentLicense.expiresAt || ''}`;
            if (!lastLicenseState || lastLicenseState.key !== stateKey) {
                io.emit('license_status_changed', currentLicense);
            }
            lastLicenseState = { active: currentLicense.active, key: stateKey };

            if (becameActive) {
                whatsappService.autoConnectAll();
            }
        } catch (err) {
            console.error('[License Watcher] Error:', err.message);
        }
    };

    syncLicense();
    setInterval(syncLicense, licensing.remoteLicense.CHECK_INTERVAL_MS);
});

// ================= SHUTDOWN =================
let shuttingDown = false;

function shutdown(signal, exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[Shutdown] ${signal} received. Closing WhatsApp sessions, server and database...`);

    let finished = false;
    const finish = (code) => {
        if (finished) return;
        finished = true;
        try {
            db.db.close();
        } catch (err) {
            // already closed
        }
        console.log('[Shutdown] Goodbye.');
        process.exit(code);
    };

    try {
        // Ends sockets without logging out so the saved session survives a restart.
        whatsappService.disconnectAllWithoutLogout();
    } catch (err) {
        console.error('[Shutdown] Could not close WhatsApp sessions:', err.message);
    }
    try {
        io.close();
    } catch (err) { /* ignore */ }

    server.close(() => finish(exitCode));
    setTimeout(() => finish(exitCode), 6000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
    console.error('[UnhandledRejection]', reason && reason.stack ? reason.stack : reason);
});
process.on('uncaughtException', (err) => {
    console.error('[UncaughtException]', err && err.stack ? err.stack : err);
    setImmediate(() => shutdown('uncaughtException', 1));
});
