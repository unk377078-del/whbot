const crypto = require('crypto');
const os = require('os');
const dbModule = require('./database');
const remoteLicense = require('./remoteLicense');

const db = dbModule.db;

// Initialize licensing tables inside data/whbot.sqlite
db.exec(`
    CREATE TABLE IF NOT EXISTS packages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        max_numbers INTEGER NOT NULL CHECK(max_numbers >= 1),
        duration_days INTEGER NOT NULL DEFAULT 30 CHECK(duration_days >= 1),
        price REAL DEFAULT 0,
        currency TEXT DEFAULT 'EGP',
        is_active INTEGER DEFAULT 1,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS activation_codes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT UNIQUE NOT NULL,
        package_id INTEGER,
        package_name TEXT NOT NULL,
        max_numbers INTEGER NOT NULL CHECK(max_numbers >= 1),
        duration_days INTEGER NOT NULL DEFAULT 30 CHECK(duration_days >= 1),
        notes TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'unused', -- unused | active | expired | revoked
        activated_at TEXT DEFAULT NULL,
        expires_at TEXT DEFAULT NULL,
        machine_id TEXT DEFAULT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (package_id) REFERENCES packages (id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS license_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL,
        event_type TEXT NOT NULL,
        details TEXT DEFAULT '',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_activation_codes_status ON activation_codes(status);
    CREATE INDEX IF NOT EXISTS idx_activation_codes_code ON activation_codes(code);
    CREATE INDEX IF NOT EXISTS idx_license_events_created ON license_events(created_at DESC);
`);

function ensureColumn(table, column, definition) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some(col => col.name === column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
}

ensureColumn('packages', 'max_devices', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('activation_codes', 'max_devices', 'INTEGER NOT NULL DEFAULT 1');

db.exec(`
    CREATE TABLE IF NOT EXISTS activation_code_devices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code_id INTEGER NOT NULL,
        machine_id TEXT NOT NULL,
        first_seen_at TEXT DEFAULT CURRENT_TIMESTAMP,
        last_seen_at TEXT DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(code_id, machine_id),
        FOREIGN KEY (code_id) REFERENCES activation_codes (id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_activation_code_devices_code ON activation_code_devices(code_id);
`);

function getSetting(key) {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : null;
}

function setSetting(key, value) {
    db.prepare(`
        INSERT INTO settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, String(value));
}

function getHmacSecret() {
    if (process.env.LICENSE_SECRET && process.env.LICENSE_SECRET.length >= 16) {
        return process.env.LICENSE_SECRET;
    }
    let secret = getSetting('license_hmac_secret');
    if (!secret) {
        secret = crypto.randomBytes(32).toString('hex');
        setSetting('license_hmac_secret', secret);
    }
    return secret;
}

function getMachineFingerprint() {
    const raw = `${os.hostname()}|${os.platform()}|${os.arch()}|${os.userInfo().username}`;
    return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

function getMachineLabel() {
    try {
        return os.hostname().slice(0, 100);
    } catch (err) {
        return '';
    }
}

function logEvent(code, eventType, details = '') {
    db.prepare(`
        INSERT INTO license_events (code, event_type, details)
        VALUES (?, ?, ?)
    `).run(String(code || 'SYSTEM'), eventType, String(details || ''));
}

function normalizeCode(rawCode) {
    return String(rawCode || '').trim().toUpperCase();
}

function generateReadableCode() {
    // Ambiguity-free alphabet (no 0/O, 1/I/L)
    const chars = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
    const segment = () => {
        let out = '';
        const bytes = crypto.randomBytes(4);
        for (let i = 0; i < 4; i++) {
            out += chars[bytes[i] % chars.length];
        }
        return out;
    };
    return `WHB-${segment()}-${segment()}-${segment()}`;
}

function slugify(name) {
    const base = String(name || '')
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '');
    return (base || 'pkg') + '-' + crypto.randomBytes(2).toString('hex');
}

// Hash and verify owner admin PIN/Password using scrypt
function hashAdminPin(pin) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(String(pin), salt, 64).toString('hex');
    return `${salt}:${derived}`;
}

function verifyAdminPinHash(pin, stored) {
    if (!stored || !stored.includes(':')) return false;
    const [salt, expectedHex] = stored.split(':');
    const derived = crypto.scryptSync(String(pin), salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
}

function isAdminConfigured() {
    return Boolean(getSetting('license_admin_pin_hash'));
}

function setupAdminPin(pin) {
    const clean = String(pin || '').trim();
    if (clean.length < 4) {
        throw new Error('كلمة مرور الإدارة يجب أن تكون 4 أحرف أو أرقام على الأقل.');
    }
    if (isAdminConfigured()) {
        throw new Error('كلمة مرور الإدارة مُعدّة بالفعل. استخدم تسجيل الدخول.');
    }
    setSetting('license_admin_pin_hash', hashAdminPin(clean));
    logEvent('ADMIN', 'admin_setup', 'تم إعداد كلمة مرور إدارة الباقات والأكواد');
    return createAdminSessionToken();
}

function setAdminPinForce(pin) {
    const clean = String(pin || '').trim();
    if (clean.length < 4) {
        throw new Error('كلمة مرور الإدارة يجب أن تكون 4 أحرف أو أرقام على الأقل.');
    }
    setSetting('license_admin_pin_hash', hashAdminPin(clean));
    logEvent('ADMIN', 'admin_pin_reset', 'تم تحديث كلمة مرور الإدارة عبر أداة التحكم');
}

function verifyAdminPin(pin) {
    const stored = getSetting('license_admin_pin_hash');
    if (!stored) return false;
    return verifyAdminPinHash(String(pin || '').trim(), stored);
}

function createAdminSessionToken() {
    const exp = Date.now() + 12 * 60 * 60 * 1000; // 12 hours
    const payload = Buffer.from(JSON.stringify({ role: 'owner', exp })).toString('base64url');
    const sig = crypto.createHmac('sha256', getHmacSecret()).update(payload).digest('base64url');
    return `${payload}.${sig}`;
}

function verifyAdminSessionToken(token) {
    if (!token || typeof token !== 'string' || !token.includes('.')) return false;
    const [payload, sig] = token.split('.');
    const expected = crypto.createHmac('sha256', getHmacSecret()).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    try {
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        return data.role === 'owner' && Number(data.exp) > Date.now();
    } catch {
        return false;
    }
}

// Optional signed portable token format: WHB1.<base64url-json>.<base64url-hmac>
function createPortableToken({ packageName, maxNumbers, maxDevices = 1, durationDays = 30, nonce }) {
    const data = {
        v: 1,
        p: String(packageName || 'باقة مخصصة'),
        n: Number(maxNumbers),
        devices: Math.max(1, Number(maxDevices || 1)),
        d: Number(durationDays || 30),
        id: nonce || crypto.randomBytes(6).toString('hex').toUpperCase()
    };
    const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
    const sig = crypto.createHmac('sha256', getHmacSecret()).update(payload).digest('base64url').slice(0, 16);
    return `WHB1.${payload}.${sig}`;
}

function parsePortableToken(rawCode) {
    const trimmed = String(rawCode || '').trim();
    if (!trimmed.startsWith('WHB1.')) return null;
    const parts = trimmed.split('.');
    if (parts.length !== 3) return null;
    const [, payload, sig] = parts;
    const expected = crypto.createHmac('sha256', getHmacSecret()).update(payload).digest('base64url').slice(0, 16);
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
        const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (!parsed || parsed.v !== 1 || Number(parsed.n) < 1 || Number(parsed.d) < 1) return null;
        return {
            code: trimmed,
            packageName: String(parsed.p || 'باقة مفعّلة'),
            maxNumbers: Number(parsed.n),
            maxDevices: Math.max(1, Number(parsed.devices || 1)),
            durationDays: Number(parsed.d)
        };
    } catch {
        return null;
    }
}

// Expire any active codes whose expires_at has passed
function expireElapsedLicenses(nowMs = Date.now()) {
    const activeRows = db.prepare(`
        SELECT id, code, expires_at FROM activation_codes
        WHERE status = 'active'
    `).all();

    let expiredAny = false;
    for (const row of activeRows) {
        const expMs = row.expires_at ? Date.parse(row.expires_at) : 0;
        if (!expMs || nowMs >= expMs) {
            db.prepare(`UPDATE activation_codes SET status = 'expired' WHERE id = ?`).run(row.id);
            logEvent(row.code, 'expired', 'انتهت مدة الاشتراك الشهرية ويلزم إدخال كود تفعيل جديد');
            expiredAny = true;
        }
    }
    return expiredAny;
}

function getLocalLicenseStatus(nowMs = Date.now()) {
    expireElapsedLicenses(nowMs);

    const activeRow = db.prepare(`
        SELECT * FROM activation_codes
        WHERE status = 'active'
        ORDER BY datetime(activated_at) DESC, id DESC
        LIMIT 1
    `).get();

    if (activeRow) {
        if (activeRow.machine_id) {
            db.prepare(`
                INSERT INTO activation_code_devices (code_id, machine_id, machine_label, last_seen_at)
                VALUES (?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(code_id, machine_id) DO UPDATE SET
                    last_seen_at = CURRENT_TIMESTAMP,
                    machine_label = excluded.machine_label
            `).run(activeRow.id, activeRow.machine_id, getMachineLabel());
        }
    }

    const usedNumbers = db.prepare('SELECT COUNT(*) as count FROM accounts').get().count;
    if (activeRow) {
        // Snapshot of how many WhatsApp numbers this client uses, so the
        // developer dashboard still shows it after the code expires.
        db.prepare('UPDATE activation_codes SET used_numbers = ? WHERE id = ?')
            .run(usedNumbers, activeRow.id);
    }
    const adminConfigured = isAdminConfigured();
    const registeredDevices = activeRow
        ? db.prepare('SELECT COUNT(*) as count FROM activation_code_devices WHERE code_id = ?').get(activeRow.id).count
        : 0;

    if (!activeRow) {
        const lastExpired = db.prepare(`
            SELECT code, package_name, max_numbers, activated_at, expires_at, status
            FROM activation_codes
            WHERE status IN ('expired', 'revoked')
            ORDER BY id DESC
            LIMIT 1
        `).get();

        return {
            active: false,
            status: lastExpired ? lastExpired.status : 'unactivated',
            code: lastExpired ? lastExpired.code : null,
            packageName: lastExpired ? lastExpired.package_name : null,
            maxNumbers: 0,
            usedNumbers,
            remainingNumbers: 0,
            maxDevices: 0,
            registeredDevices: 0,
            remainingDevices: 0,
            durationDays: 0,
            activatedAt: lastExpired ? lastExpired.activated_at : null,
            expiresAt: lastExpired ? lastExpired.expires_at : null,
            daysLeft: 0,
            hoursLeft: 0,
            msLeft: 0,
            adminConfigured
        };
    }

    const expMs = Date.parse(activeRow.expires_at);
    const msLeft = Math.max(0, expMs - nowMs);
    const hoursLeft = Math.ceil(msLeft / (1000 * 60 * 60));
    const daysLeft = Math.ceil(msLeft / (1000 * 60 * 60 * 24));

    return {
        active: true,
        status: 'active',
        code: activeRow.code,
        packageId: activeRow.package_id,
        packageName: activeRow.package_name,
        maxNumbers: activeRow.max_numbers,
        usedNumbers,
        remainingNumbers: Math.max(0, activeRow.max_numbers - usedNumbers),
        maxDevices: activeRow.max_devices || 1,
        registeredDevices,
        remainingDevices: Math.max(0, (activeRow.max_devices || 1) - registeredDevices),
        durationDays: activeRow.duration_days,
        activatedAt: activeRow.activated_at,
        expiresAt: activeRow.expires_at,
        daysLeft,
        hoursLeft,
        msLeft,
        adminConfigured
    };
}

function getLicenseStatus(nowMs = Date.now()) {
    const localStatus = getLocalLicenseStatus(nowMs);
    if (!remoteLicense.isConfigured()) return localStatus;

    const centralStatus = remoteLicense.getCachedStatus(nowMs);
    if (!centralStatus) {
        return {
            ...localStatus,
            active: false,
            status: 'verification_unavailable',
            error: 'تعذر التحقق من الترخيص المركزي. تحقق من اتصال الإنترنت.'
        };
    }

    return {
        ...localStatus,
        ...centralStatus,
        active: Boolean(centralStatus.active),
        status: centralStatus.status || 'verification_unavailable',
        usedNumbers: localStatus.usedNumbers,
        remainingNumbers: centralStatus.active
            ? Math.max(0, Number(centralStatus.maxNumbers || 0) - localStatus.usedNumbers)
            : 0,
        adminConfigured: localStatus.adminConfigured
    };
}

function getStoredLicenseCode() {
    const configuredCode = getSetting('active_license_code');
    if (configuredCode) return configuredCode;
    const activeRow = db.prepare(`
        SELECT code FROM activation_codes
        WHERE status = 'active'
        ORDER BY datetime(activated_at) DESC, id DESC
        LIMIT 1
    `).get();
    return activeRow ? activeRow.code : null;
}

function cacheRemoteActivation(license) {
    const code = String(license && license.code || '').trim();
    const packageName = String(license && license.packageName || '').trim();
    const maxNumbers = Number(license && license.maxNumbers);
    const maxDevices = Number(license && license.maxDevices || 1);
    const durationDays = Number(license && license.durationDays || 30);
    if (!code || !packageName
        || !Number.isInteger(maxNumbers) || maxNumbers < 1
        || !Number.isInteger(maxDevices) || maxDevices < 1
        || !Number.isInteger(durationDays) || durationDays < 1) {
        throw new Error('استجابة خدمة التراخيص المركزية غير مكتملة.');
    }

    const activatedAt = license.activatedAt || new Date().toISOString();
    const expiresAt = license.expiresAt;
    if (!expiresAt || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now()) {
        throw new Error('استجابة خدمة التراخيص المركزية تحتوي مدة غير صالحة.');
    }
    const machineId = getMachineFingerprint();
    const normalized = code.startsWith('WHB1.') ? code : normalizeCode(code);
    const existing = db.prepare('SELECT id FROM activation_codes WHERE code = ?').get(normalized);

    if (existing) {
        db.prepare(`
            UPDATE activation_codes
            SET package_name = ?, max_numbers = ?, max_devices = ?, duration_days = ?,
                status = 'active', activated_at = ?, expires_at = ?, machine_id = ?
            WHERE id = ?
        `).run(packageName, maxNumbers, maxDevices, durationDays, activatedAt, expiresAt, machineId, existing.id);
        db.prepare(`
            INSERT INTO activation_code_devices (code_id, machine_id, last_seen_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(code_id, machine_id) DO UPDATE SET last_seen_at = CURRENT_TIMESTAMP
        `).run(existing.id, machineId);
    } else {
        const inserted = db.prepare(`
            INSERT INTO activation_codes
                (code, package_name, max_numbers, max_devices, duration_days, notes, status, activated_at, expires_at, machine_id)
            VALUES (?, ?, ?, ?, ?, 'مزامن من خدمة التراخيص المركزية', 'active', ?, ?, ?)
        `).run(normalized, packageName, maxNumbers, maxDevices, durationDays, activatedAt, expiresAt, machineId);
        db.prepare(`
            INSERT INTO activation_code_devices (code_id, machine_id, last_seen_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)
        `).run(Number(inserted.lastInsertRowid), machineId);
    }

    setSetting('active_license_code', normalized);
    logEvent(normalized, 'activated_remote', 'تم التفعيل عبر خدمة التراخيص المركزية');
    return getLicenseStatus();
}

async function activateCodeRemotely(rawCode) {
    if (!remoteLicense.isConfigured()) return activateCode(rawCode);
    const license = await remoteLicense.activate(String(rawCode || '').trim(), getMachineFingerprint());
    if (!license || !license.active) {
        throw new Error('لم يتم تفعيل الترخيص على الجهاز.');
    }
    return cacheRemoteActivation(license);
}

function activateCode(rawCode, nowMs = Date.now()) {
    const trimmed = String(rawCode || '').trim();
    if (!trimmed) {
        throw new Error('يرجى إدخال كود التفعيل.');
    }

    expireElapsedLicenses(nowMs);

    // Check DB first (normalized uppercase for standard codes, exact for WHB1.)
    const lookupCode = trimmed.startsWith('WHB1.') ? trimmed : normalizeCode(trimmed);
    let record = db.prepare('SELECT * FROM activation_codes WHERE code = ?').get(lookupCode);

    if (!record && trimmed.startsWith('WHB1.')) {
        const portable = parsePortableToken(trimmed);
        if (!portable) {
            logEvent(trimmed.slice(0, 24), 'rejected', 'كود تفعيل غير صالح أو توقيعه غير صحيح');
            throw new Error('كود التفعيل غير صالح أو تم العبث به.');
        }
        const info = db.prepare(`
            INSERT INTO activation_codes (code, package_id, package_name, max_numbers, max_devices, duration_days, notes, status)
            VALUES (?, NULL, ?, ?, ?, ?, 'كود محمول موقع', 'unused')
        `).run(portable.code, portable.packageName, portable.maxNumbers, portable.maxDevices, portable.durationDays);
        record = db.prepare('SELECT * FROM activation_codes WHERE id = ?').get(Number(info.lastInsertRowid));
    }

    if (!record) {
        logEvent(lookupCode, 'rejected', 'محاولة تفعيل بكود غير موجود في قاعدة البيانات');
        throw new Error('كود التفعيل غير صحيح أو غير مسجل.');
    }

    if (record.status === 'revoked') {
        logEvent(record.code, 'rejected', 'محاولة استخدام كود ملغي');
        throw new Error('تم إلغاء هذا الكود من الإدارة ولا يمكن استخدامه.');
    }

    if (record.status === 'expired') {
        logEvent(record.code, 'rejected', 'محاولة إعادة تفعيل كود منتهي الصلاحية');
        throw new Error('هذا الكود منتهي الصلاحية بالفعل. يرجى الحصول على كود جديد.');
    }

    if (record.status === 'active') {
        // Already the active code: return current status if still valid
        const expMs = Date.parse(record.expires_at);
        if (expMs > nowMs) {
            const machineId = getMachineFingerprint();
            const maxDevices = Math.max(1, Number(record.max_devices || 1));
            const existingDevice = db.prepare(`
                SELECT id FROM activation_code_devices WHERE code_id = ? AND machine_id = ?
            `).get(record.id, machineId);
            if (!existingDevice) {
                const deviceCount = db.prepare(`
                    SELECT COUNT(*) as count FROM activation_code_devices WHERE code_id = ?
                `).get(record.id).count;
                if (deviceCount >= maxDevices) {
                    throw new Error(`وصل هذا الكود إلى الحد الأقصى للأجهزة المسموح بها (${deviceCount}/${maxDevices}).`);
                }
                db.prepare(`
                    INSERT INTO activation_code_devices (code_id, machine_id, last_seen_at)
                    VALUES (?, ?, CURRENT_TIMESTAMP)
                `).run(record.id, machineId);
            } else {
                db.prepare(`
                    UPDATE activation_code_devices SET last_seen_at = CURRENT_TIMESTAMP
                    WHERE code_id = ? AND machine_id = ?
                `).run(record.id, machineId);
            }
            return getLicenseStatus(nowMs);
        }
        db.prepare(`UPDATE activation_codes SET status = 'expired' WHERE id = ?`).run(record.id);
        throw new Error('انتهت صلاحية هذا الكود.');
    }

    // Retire any previous active code before activating the new one (e.g. renewal/upgrade)
    db.prepare(`
        UPDATE activation_codes SET status = 'expired'
        WHERE status = 'active' AND id != ?
    `).run(record.id);

    const activatedAt = new Date(nowMs).toISOString();
    const durationDays = Number(record.duration_days || 30);
    const expiresAt = new Date(nowMs + durationDays * 24 * 60 * 60 * 1000).toISOString();
    const machineId = getMachineFingerprint();
    const maxDevices = Math.max(1, Number(record.max_devices || 1));

    if (record.status === 'unused') {
        const existingDevice = db.prepare(`
            SELECT id FROM activation_code_devices WHERE code_id = ? AND machine_id = ?
        `).get(record.id, machineId);
        if (!existingDevice) {
            const deviceCount = db.prepare(`
                SELECT COUNT(*) as count FROM activation_code_devices WHERE code_id = ?
            `).get(record.id).count;
            if (deviceCount >= maxDevices) {
                throw new Error(`وصل هذا الكود إلى الحد الأقصى للأجهزة المسموح بها (${deviceCount}/${maxDevices}).`);
            }
        }
    }

    db.prepare(`
        UPDATE activation_codes
        SET status = 'active',
            activated_at = ?,
            expires_at = ?,
            machine_id = ?
        WHERE id = ?
    `).run(activatedAt, expiresAt, machineId, record.id);

    db.prepare(`
        INSERT INTO activation_code_devices (code_id, machine_id, last_seen_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(code_id, machine_id) DO UPDATE SET last_seen_at = CURRENT_TIMESTAMP
    `).run(record.id, machineId);

    setSetting('active_license_code', record.code);
    logEvent(record.code, 'activated', `تم التفعيل للباقة "${record.package_name}" (${record.max_numbers} أرقام / ${durationDays} يوم)`);

    return getLicenseStatus(nowMs);
}

// ================= PACKAGES CRUD =================
function listPackages(onlyActive = false) {
    if (onlyActive) {
        return db.prepare(`
            SELECT * FROM packages WHERE is_active = 1
            ORDER BY max_numbers ASC, id ASC
        `).all();
    }
    return db.prepare(`
        SELECT p.*,
               (SELECT COUNT(*) FROM activation_codes c WHERE c.package_id = p.id) as total_codes,
               (SELECT COUNT(*) FROM activation_codes c WHERE c.package_id = p.id AND c.status = 'unused') as unused_codes,
               (SELECT COUNT(*) FROM activation_codes c WHERE c.package_id = p.id AND c.status = 'active') as active_codes
        FROM packages p
        ORDER BY p.max_numbers ASC, p.id ASC
    `).all();
}

function getPackageById(id) {
    return db.prepare('SELECT * FROM packages WHERE id = ?').get(Number(id));
}

function createPackage({ name, description = '', max_numbers, max_devices = 1, duration_days = 30, price = 0, currency = 'EGP', is_active = 1 }) {
    const cleanName = String(name || '').trim();
    const maxNum = Number(max_numbers);
    const maxDevices = Number(max_devices || 1);
    const durDays = Number(duration_days || 30);
    if (!cleanName) throw new Error('اسم الباقة مطلوب.');
    if (!Number.isInteger(maxNum) || maxNum < 1) throw new Error('عدد الأرقام المسموح بها يجب أن يكون رقم صحيح 1 فأكثر.');
    if (!Number.isInteger(maxDevices) || maxDevices < 1) throw new Error('عدد الأجهزة المسموح بها يجب أن يكون 1 فأكثر.');
    if (!Number.isInteger(durDays) || durDays < 1) throw new Error('مدة الباقة بالأيام يجب أن تكون 1 يوم فأكثر.');

    const slug = slugify(cleanName);
    const res = db.prepare(`
        INSERT INTO packages (slug, name, description, max_numbers, max_devices, duration_days, price, currency, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(slug, cleanName, String(description || '').trim(), maxNum, maxDevices, durDays, Number(price || 0), String(currency || 'EGP'), is_active ? 1 : 0);

    logEvent('PACKAGE', 'package_created', `إضافة باقة "${cleanName}" (${maxNum} أرقام / ${durDays} يوم)`);
    return getPackageById(Number(res.lastInsertRowid));
}

function updatePackage(id, { name, description, max_numbers, max_devices, duration_days, price, currency, is_active }) {
    const existing = getPackageById(id);
    if (!existing) throw new Error('الباقة غير موجودة.');

    const nextName = name !== undefined ? String(name).trim() : existing.name;
    const nextDesc = description !== undefined ? String(description).trim() : existing.description;
    const nextMax = max_numbers !== undefined ? Number(max_numbers) : existing.max_numbers;
    const nextDevices = max_devices !== undefined ? Number(max_devices) : existing.max_devices;
    const nextDays = duration_days !== undefined ? Number(duration_days) : existing.duration_days;
    const nextPrice = price !== undefined ? Number(price) : existing.price;
    const nextCurr = currency !== undefined ? String(currency) : existing.currency;
    const nextActive = is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active;

    if (!nextName) throw new Error('اسم الباقة مطلوب.');
    if (!Number.isInteger(nextMax) || nextMax < 1) throw new Error('عدد الأرقام غير صالح.');
    if (!Number.isInteger(nextDevices) || nextDevices < 1) throw new Error('عدد الأجهزة غير صالح.');
    if (!Number.isInteger(nextDays) || nextDays < 1) throw new Error('مدة الباقة بالأيام غير صالحة.');

    db.prepare(`
        UPDATE packages
        SET name = ?, description = ?, max_numbers = ?, max_devices = ?, duration_days = ?, price = ?, currency = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
    `).run(nextName, nextDesc, nextMax, nextDevices, nextDays, nextPrice, nextCurr, nextActive, Number(id));

    logEvent('PACKAGE', 'package_updated', `تحديث باقة "${nextName}" (${nextMax} أرقام / ${nextDays} يوم)`);
    return getPackageById(id);
}

function deletePackage(id) {
    const existing = getPackageById(id);
    if (!existing) throw new Error('الباقة غير موجودة.');
    db.prepare('DELETE FROM packages WHERE id = ?').run(Number(id));
    logEvent('PACKAGE', 'package_deleted', `حذف باقة "${existing.name}"`);
    return true;
}

// ================= CODE GENERATION & MANAGEMENT =================
function generateCodesForPackage({ packageId, maxNumbers, maxDevices = 1, durationDays = 30, packageName = 'باقة مخصصة', count = 1, notes = '', portable = false }) {
    let pkg = null;
    if (packageId) {
        pkg = getPackageById(packageId);
        if (!pkg) throw new Error('الباقة المحددة غير موجودة.');
    }

    const resolvedName = pkg ? pkg.name : String(packageName || 'باقة مخصصة').trim();
    const resolvedMax = pkg ? pkg.max_numbers : Number(maxNumbers);
    const resolvedDevices = pkg ? (pkg.max_devices || 1) : Number(maxDevices || 1);
    const resolvedDays = pkg ? pkg.duration_days : Number(durationDays || 30);
    const qty = Math.min(50, Math.max(1, Number(count || 1)));

    if (!Number.isInteger(resolvedMax) || resolvedMax < 1) {
        throw new Error('عدد الأرقام المسموح بها يجب أن يكون 1 فأكثر.');
    }
    if (!Number.isInteger(resolvedDevices) || resolvedDevices < 1) {
        throw new Error('عدد الأجهزة المسموح بها يجب أن يكون 1 فأكثر.');
    }
    if (!Number.isInteger(resolvedDays) || resolvedDays < 1) {
        throw new Error('مدة الاشتراك بالأيام يجب أن تكون 1 فأكثر.');
    }

    const created = [];
    const insertStmt = db.prepare(`
        INSERT INTO activation_codes (code, package_id, package_name, max_numbers, max_devices, duration_days, notes, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'unused')
    `);

    for (let i = 0; i < qty; i++) {
        let code = portable
            ? createPortableToken({ packageName: resolvedName, maxNumbers: resolvedMax, maxDevices: resolvedDevices, durationDays: resolvedDays })
            : generateReadableCode();

        // Retry on rare collision
        let attempts = 0;
        while (attempts < 5) {
            try {
                const res = insertStmt.run(code, pkg ? pkg.id : null, resolvedName, resolvedMax, resolvedDevices, resolvedDays, String(notes || '').trim());
                const row = db.prepare('SELECT * FROM activation_codes WHERE id = ?').get(Number(res.lastInsertRowid));
                created.push(row);
                logEvent(code, 'created', `إنشاء كود للباقة "${resolvedName}" (${resolvedMax} أرقام / ${resolvedDays} يوم)`);
                break;
            } catch (err) {
                attempts++;
                code = portable
                    ? createPortableToken({ packageName: resolvedName, maxNumbers: resolvedMax, maxDevices: resolvedDevices, durationDays: resolvedDays })
                    : generateReadableCode();
                if (attempts >= 5) throw err;
            }
        }
    }

    return created;
}

function listActivationCodes(limit = 100) {
    expireElapsedLicenses();
    return db.prepare(`
        SELECT * FROM activation_codes
        ORDER BY id DESC
        LIMIT ?
    `).all(Number(limit || 100));
}

function revokeActivationCode(codeOrId) {
    const row = typeof codeOrId === 'number' || /^\d+$/.test(String(codeOrId))
        ? db.prepare('SELECT * FROM activation_codes WHERE id = ?').get(Number(codeOrId))
        : db.prepare('SELECT * FROM activation_codes WHERE code = ?').get(String(codeOrId).trim());
    if (!row) throw new Error('الكود غير موجود.');
    db.prepare(`UPDATE activation_codes SET status = 'revoked' WHERE id = ?`).run(row.id);
    logEvent(row.code, 'revoked', 'تم إلغاء الكود من الإدارة');
    return true;
}

function listLicenseEvents(limit = 50) {
    return db.prepare(`
        SELECT * FROM license_events
        ORDER BY id DESC
        LIMIT ?
    `).all(Number(limit || 50));
}

// ================= ENFORCEMENT GUARDS =================
function assertLicenseActive() {
    const status = getLicenseStatus();
    if (!status.active) {
        const err = new Error(
            status.status === 'expired'
                ? 'انتهت مدة الاشتراك الشهرية. يرجى إدخال كود تفعيل جديد لمتابعة استخدام البرنامج.'
                : 'البرنامج غير مفعّل. يرجى إدخال كود التفعيل للبدء.'
        );
        err.code = status.status === 'expired' ? 'LICENSE_EXPIRED' : 'LICENSE_REQUIRED';
        err.statusCode = 403;
        throw err;
    }
    return status;
}

function assertCanAddAccount() {
    const status = assertLicenseActive();
    if (status.usedNumbers >= status.maxNumbers) {
        const err = new Error(
            `وصلت للحد الأقصى لعدد الأرقام المسموح بها في باقة "${status.packageName}" (${status.usedNumbers}/${status.maxNumbers}). قم بتفعيل كود بباقة أكبر أو احذف رقماً حالياً.`
        );
        err.code = 'ACCOUNT_LIMIT_REACHED';
        err.statusCode = 403;
        throw err;
    }
    return status;
}

function assertCanConnectAccount(accountId, currentlyConnectedIds = []) {
    const status = assertLicenseActive();
    const id = Number(accountId);

    // Enforce account slot rank so downgrading from 3 numbers to 1 number restricts extra accounts
    const accounts = db.prepare('SELECT id FROM accounts ORDER BY id ASC').all();
    const index = accounts.findIndex(a => Number(a.id) === id);
    if (index === -1) {
        const err = new Error(`الحساب رقم ${id} غير موجود.`);
        err.statusCode = 404;
        throw err;
    }

    const otherConnectedCount = currentlyConnectedIds.filter(cid => Number(cid) !== id).length;
    if (otherConnectedCount >= status.maxNumbers || index >= status.maxNumbers) {
        const err = new Error(
            `الباقة الحالية "${status.packageName}" تسمح بحد أقصى ${status.maxNumbers} رقم/أرقام واتساب فقط. لا يمكن تشغيل أرقام إضافية تتجاوز حد الباقة.`
        );
        err.code = 'ACCOUNT_LIMIT_REACHED';
        err.statusCode = 403;
        throw err;
    }
    return status;
}

module.exports = {
    getLicenseStatus,
    getLocalLicenseStatus,
    getStoredLicenseCode,
    activateCode,
    activateCodeRemotely,
    cacheRemoteActivation,
    remoteLicense,
    expireElapsedLicenses,
    listPackages,
    getPackageById,
    createPackage,
    updatePackage,
    deletePackage,
    generateCodesForPackage,
    listActivationCodes,
    revokeActivationCode,
    listLicenseEvents,
    isAdminConfigured,
    setupAdminPin,
    setAdminPinForce,
    verifyAdminPin,
    createAdminSessionToken,
    verifyAdminSessionToken,
    assertLicenseActive,
    assertCanAddAccount,
    assertCanConnectAccount,
    getMachineFingerprint,
    getMachineLabel
};
