/**
 * Backups, retention and system health.
 *
 * - Daily snapshot of the SQLite database (VACUUM INTO) plus the WhatsApp auth
 *   folders, kept in data/backups/<timestamp>/ and pruned to 7 snapshots.
 * - Retention cleanup for campaign logs and orphaned upload files.
 * - Read-only health snapshot used by the dashboard "النظام" tab.
 */
const fs = require('fs');
const path = require('path');
const cron = require('node-cron');

const db = require('./database');

const dataDir = require('./dataDir');
const dbPath = path.join(dataDir, 'whbot.sqlite');
const authDir = path.join(dataDir, 'auth');
const uploadsDir = path.join(dataDir, 'uploads');
const backupsDir = path.join(dataDir, 'backups');

const KEEP_BACKUPS = 7;
const DEFAULT_LOG_RETENTION_DAYS = 90;

function ensureDirs() {
    fs.mkdirSync(backupsDir, { recursive: true });
}

function stamp(date = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}_${p(date.getHours())}-${p(date.getMinutes())}-${p(date.getSeconds())}`;
}

function dirSize(dir) {
    let total = 0;
    let files = 0;
    if (!fs.existsSync(dir)) return { bytes: 0, files: 0 };
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        try {
            if (entry.isDirectory()) {
                const inner = dirSize(full);
                total += inner.bytes;
                files += inner.files;
            } else {
                total += fs.statSync(full).size;
                files += 1;
            }
        } catch (err) {
            // A file can disappear mid-scan; ignore it.
        }
    }
    return { bytes: total, files };
}

/**
 * Non-blocking directory size. The WhatsApp auth folder can hold tens of
 * thousands of small key files, so a synchronous walk would stall every HTTP
 * request that asks for system status.
 */
async function dirSizeAsync(dir) {
    let bytes = 0;
    let files = 0;
    const CHUNK = 200;

    async function sizeOfFiles(current, entries) {
        for (let i = 0; i < entries.length; i += CHUNK) {
            const slice = entries.slice(i, i + CHUNK);
            const sizes = await Promise.all(slice.map(async (name) => {
                try {
                    return (await fs.promises.stat(path.join(current, name))).size;
                } catch (err) {
                    return 0;
                }
            }));
            bytes += sizes.reduce((sum, value) => sum + value, 0);
            files += slice.length;
        }
    }

    async function walk(current) {
        let entries;
        try {
            entries = await fs.promises.readdir(current, { withFileTypes: true });
        } catch (err) {
            return;
        }
        const dirs = entries.filter((entry) => entry.isDirectory());
        const fileNames = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
        await Promise.all(dirs.map((entry) => walk(path.join(current, entry.name))));
        await sizeOfFiles(current, fileNames);
    }

    await walk(dir);
    return { bytes, files };
}

const sizeCache = new Map();

async function cachedDirSize(dir, ttlMs = 5 * 60 * 1000) {
    const hit = sizeCache.get(dir);
    if (hit && Date.now() - hit.at < ttlMs) return hit;
    const value = await dirSizeAsync(dir);
    sizeCache.set(dir, { ...value, at: Date.now() });
    return value;
}

function sqlString(value) {
    return `'${String(value).replace(/'/g, "''")}'`;
}

function formatBytes(bytes) {
    const units = ['B', 'KB', 'MB', 'GB'];
    let value = Number(bytes) || 0;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
    }
    return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function listBackups() {
    if (!fs.existsSync(backupsDir)) return [];
    return fs.readdirSync(backupsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => {
            const full = path.join(backupsDir, e.name);
            let manifest = null;
            try {
                manifest = JSON.parse(fs.readFileSync(path.join(full, 'manifest.json'), 'utf8'));
            } catch (err) { /* optional */ }
            // Sizes come from the manifest: rescanning a snapshot with 20k session
            // files just to list it would be far too slow.
            const size = Number(manifest?.totalBytes) || 0;
            return {
                name: e.name,
                path: full,
                size,
                sizeLabel: size ? formatBytes(size) : '—',
                createdAt: manifest?.createdAt || null,
                reason: manifest?.reason || 'auto',
                databaseBytes: manifest?.databaseBytes || null,
                includesAuth: Boolean(manifest?.includesAuth),
                verified: manifest?.verified !== false
            };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
}

function prune(keep = KEEP_BACKUPS) {
    const backups = listBackups();
    const extra = backups.slice(0, Math.max(0, backups.length - keep));
    for (const item of extra) {
        try {
            fs.rmSync(item.path, { recursive: true, force: true });
        } catch (err) {
            console.error('[Backup] Could not prune', item.name, err.message);
        }
    }
    return extra.length;
}

/**
 * Creates a snapshot folder. Uses `VACUUM INTO` so the copy is consistent even
 * while WAL writes are in flight; falls back to a raw file copy if the SQLite
 * build refuses it.
 */
async function createBackup({ reason = 'auto' } = {}) {
    ensureDirs();

    const name = stamp();
    const target = path.join(backupsDir, name);
    fs.mkdirSync(target, { recursive: true });

    const dbCopy = path.join(target, 'whbot.sqlite');
    let verified = false;
    try {
        db.db.exec(`VACUUM INTO ${sqlString(dbCopy)}`);
        verified = fs.existsSync(dbCopy) && fs.statSync(dbCopy).size > 0;
    } catch (err) {
        console.warn('[Backup] VACUUM INTO failed, falling back to file copy:', err.message);
        fs.copyFileSync(dbPath, dbCopy);
        for (const suffix of ['-wal', '-shm']) {
            if (fs.existsSync(dbPath + suffix)) {
                fs.copyFileSync(dbPath + suffix, dbCopy + suffix);
            }
        }
        verified = fs.existsSync(dbCopy);
    }

    let includesAuth = false;
    let authBytes = 0;
    if (fs.existsSync(authDir)) {
        try {
            // Async copy: the auth folder holds thousands of Baileys session files
            // and a synchronous copy blocks the HTTP server for tens of seconds.
            await fs.promises.cp(authDir, path.join(target, 'auth'), { recursive: true });
            includesAuth = true;
            authBytes = (await dirSizeAsync(path.join(target, 'auth'))).bytes;
        } catch (err) {
            console.error('[Backup] Could not copy auth sessions:', err.message);
        }
    }

    const databaseBytes = fs.existsSync(dbCopy) ? fs.statSync(dbCopy).size : 0;
    const manifest = {
        createdAt: new Date().toISOString(),
        reason,
        databaseBytes,
        authBytes,
        totalBytes: databaseBytes + authBytes,
        includesAuth,
        verified,
        appVersion: require('../package.json').version
    };
    fs.writeFileSync(path.join(target, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

    prune(KEEP_BACKUPS);
    return { name, path: target, ...manifest, sizeLabel: formatBytes(dirSize(target).bytes) };
}

function latestBackup() {
    const all = listBackups();
    return all.length ? all[all.length - 1] : null;
}

function cleanup({ logRetentionDays } = {}) {
    const days = Number(logRetentionDays) || Number(db.getSetting('log_retention_days', DEFAULT_LOG_RETENTION_DAYS));
    const safeDays = Math.max(7, Math.min(3650, days));

    const deletedLogs = db.deleteLogsOlderThan(safeDays);

    let deletedFiles = 0;
    let freedBytes = 0;
    if (fs.existsSync(uploadsDir)) {
        const referenced = new Set(
            db.getReferencedMediaPaths().map((p) => path.basename(String(p).replace(/\\/g, '/')))
        );
        const cutoff = Date.now() - 24 * 60 * 60 * 1000;
        for (const entry of fs.readdirSync(uploadsDir, { withFileTypes: true })) {
            if (!entry.isFile()) continue;
            const full = path.join(uploadsDir, entry.name);
            try {
                const stat = fs.statSync(full);
                if (referenced.has(entry.name)) continue;
                if (stat.mtimeMs > cutoff) continue;
                freedBytes += stat.size;
                fs.rmSync(full, { force: true });
                deletedFiles += 1;
            } catch (err) {
                // Locked or already gone; skip.
            }
        }
    }

    return {
        logRetentionDays: safeDays,
        deletedLogs,
        deletedOrphanFiles: deletedFiles,
        freedBytes,
        freedLabel: formatBytes(freedBytes)
    };
}

async function getStatus() {
    ensureDirs();
    const [uploads, auth] = await Promise.all([
        cachedDirSize(uploadsDir, 10_000),
        cachedDirSize(authDir)
    ]);
    const backups = listBackups();
    const last = backups[backups.length - 1] || null;

    let dbBytes = 0;
    for (const suffix of ['', '-wal']) {
        try {
            dbBytes += fs.statSync(dbPath + suffix).size;
        } catch (err) { /* missing */ }
    }

    let disk = null;
    try {
        const stat = fs.statfsSync(dataDir);
        disk = { freeBytes: stat.bavail * stat.bsize, totalBytes: stat.blocks * stat.bsize };
    } catch (err) { /* not supported */ }

    return {
        generatedAt: new Date().toISOString(),
        counts: db.getTableCounts(),
        database: { bytes: dbBytes, label: formatBytes(dbBytes), path: dbPath },
        uploads: { bytes: uploads.bytes, files: uploads.files, label: formatBytes(uploads.bytes) },
        authSessions: { bytes: auth.bytes, files: auth.files, label: formatBytes(auth.bytes) },
        backups: {
            count: backups.length,
            keep: KEEP_BACKUPS,
            last: last ? { name: last.name, createdAt: last.createdAt, sizeLabel: last.sizeLabel, verified: last.verified } : null,
            items: backups.slice(-3).reverse()
        },
        disk: disk ? { freeBytes: disk.freeBytes, totalBytes: disk.totalBytes, freeLabel: formatBytes(disk.freeBytes) } : null,
        settings: {
            logRetentionDays: Number(db.getSetting('log_retention_days', DEFAULT_LOG_RETENTION_DAYS))
        },
        interruptedCampaigns: db.getInterruptedCampaigns()
    };
}

let scheduled = false;

function start() {
    if (scheduled) return;
    scheduled = true;
    ensureDirs();

    // Nightly snapshot at 03:00 local time.
    cron.schedule('0 3 * * *', async () => {
        try {
            const result = await createBackup({ reason: 'auto-daily' });
            console.log(`[Backup] Daily snapshot created: ${result.name} (${result.sizeLabel})`);
        } catch (err) {
            console.error('[Backup] Daily snapshot failed:', err.message);
        }
    });

    // Catch up if the machine was off overnight.
    const last = latestBackup();
    const lastAt = last?.createdAt ? Date.parse(last.createdAt) : 0;
    if (!lastAt || Date.now() - lastAt > 20 * 60 * 60 * 1000) {
        setTimeout(async () => {
            try {
                const result = await createBackup({ reason: 'startup' });
                console.log(`[Backup] Startup snapshot created: ${result.name} (${result.sizeLabel})`);
            } catch (err) {
                console.error('[Backup] Startup snapshot failed:', err.message);
            }
        }, 8000).unref?.();
    }
}

module.exports = {
    createBackup,
    listBackups,
    latestBackup,
    prune,
    cleanup,
    getStatus,
    start,
    formatBytes,
    KEEP_BACKUPS,
    DEFAULT_LOG_RETENTION_DAYS
};
