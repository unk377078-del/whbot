/**
 * Developer dashboard data: every activation code, its package, validity,
 * the devices (phones/machines) it runs on and how many WhatsApp numbers it
 * uses. Local rows come from this installation's own license database; when a
 * central license service is configured the same view is pulled from it.
 */
const dbModule = require('./database');
const licensing = require('./licensing');
const remoteLicense = require('./remoteLicense');

const db = dbModule.db;

function ensureColumns() {
    const deviceColumns = db.prepare('PRAGMA table_info(activation_code_devices)').all();
    if (!deviceColumns.some((col) => col.name === 'machine_label')) {
        db.exec("ALTER TABLE activation_code_devices ADD COLUMN machine_label TEXT DEFAULT ''");
    }
    const codeColumns = db.prepare('PRAGMA table_info(activation_codes)').all();
    if (!codeColumns.some((col) => col.name === 'used_numbers')) {
        db.exec('ALTER TABLE activation_codes ADD COLUMN used_numbers INTEGER NOT NULL DEFAULT 0');
    }
}

ensureColumns();

function countUsedNumbers() {
    return Number(db.prepare('SELECT COUNT(*) as count FROM accounts').get().count || 0);
}

function buildClient(row, devices, numbersUsed, localMachineId, nowMs) {
    const expiresMs = row.expires_at ? Date.parse(row.expires_at) : 0;
    const msLeft = expiresMs ? Math.max(0, expiresMs - nowMs) : 0;
    const lastSeen = devices.reduce((latest, device) => {
        const value = Date.parse(device.lastSeenAt || '') || 0;
        return value > latest ? value : latest;
    }, 0);

    return {
        id: row.id,
        code: row.code,
        packageName: row.package_name,
        status: row.status,
        maxNumbers: Number(row.max_numbers || 0),
        maxDevices: Number(row.max_devices || 1),
        usedNumbers: Number(numbersUsed || 0),
        durationDays: Number(row.duration_days || 0),
        notes: row.notes || '',
        activatedAt: row.activated_at,
        expiresAt: row.expires_at,
        daysLeft: msLeft ? Math.ceil(msLeft / (24 * 60 * 60 * 1000)) : 0,
        hoursLeft: msLeft ? Math.ceil(msLeft / (60 * 60 * 1000)) : 0,
        devices,
        deviceCount: devices.length,
        lastSeenAt: lastSeen ? new Date(lastSeen).toISOString() : null,
        isThisMachine: devices.some((device) => device.machineId === localMachineId)
    };
}

function getLocalClients(nowMs = Date.now()) {
    licensing.expireElapsedLicenses(nowMs);

    const localMachineId = licensing.getMachineFingerprint();
    const currentNumbers = countUsedNumbers();
    const rows = db.prepare('SELECT * FROM activation_codes ORDER BY id DESC').all();
    const deviceStmt = db.prepare(`
        SELECT machine_id, machine_label, first_seen_at, last_seen_at
        FROM activation_code_devices
        WHERE code_id = ?
        ORDER BY datetime(last_seen_at) DESC, id DESC
    `);

    const activeRow = db.prepare(`
        SELECT id FROM activation_codes
        WHERE status = 'active'
        ORDER BY datetime(activated_at) DESC, id DESC
        LIMIT 1
    `).get();

    const clients = rows.map((row) => {
        const devices = deviceStmt.all(row.id).map((device) => ({
            machineId: device.machine_id,
            machineLabel: device.machine_label || '',
            firstSeenAt: device.first_seen_at,
            lastSeenAt: device.last_seen_at
        }));
        const numbersUsed = activeRow && activeRow.id === row.id
            ? currentNumbers
            : Number(row.used_numbers || 0);
        return buildClient(row, devices, numbersUsed, localMachineId, nowMs);
    });

    const stats = {
        clients: clients.filter((client) => client.status !== 'unused').length,
        totalCodes: clients.length,
        active: clients.filter((client) => client.status === 'active').length,
        expired: clients.filter((client) => client.status === 'expired').length,
        revoked: clients.filter((client) => client.status === 'revoked').length,
        unused: clients.filter((client) => client.status === 'unused').length,
        devices: clients.reduce((sum, client) => sum + client.deviceCount, 0),
        numbersAllowed: clients
            .filter((client) => client.status === 'active')
            .reduce((sum, client) => sum + client.maxNumbers, 0),
        numbersUsed: clients
            .filter((client) => client.status === 'active')
            .reduce((sum, client) => sum + client.usedNumbers, 0),
        expiringSoon: clients.filter((client) => client.status === 'active' && client.daysLeft <= 5).length
    };

    return {
        machineId: localMachineId,
        generatedAt: new Date(nowMs).toISOString(),
        stats,
        clients
    };
}

async function getCentralClients() {
    if (!remoteLicense.isConfigured()) {
        return { configured: false };
    }
    if (!String(process.env.LICENSE_ADMIN_TOKEN || '').trim()) {
        return {
            configured: true,
            error: 'خدمة التراخيص المركزية مضبوطة لكن LICENSE_ADMIN_TOKEN غير موجود على هذا الجهاز.'
        };
    }
    try {
        const result = await remoteLicense.adminRequest('admin.clients');
        return {
            configured: true,
            generatedAt: new Date().toISOString(),
            stats: result.stats || null,
            clients: Array.isArray(result.clients) ? result.clients : []
        };
    } catch (err) {
        return { configured: true, error: err.message };
    }
}

module.exports = {
    getLocalClients,
    getCentralClients
};
