const crypto = require('crypto');
const { cert, getApps, initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const CODE_COLLECTION = 'activationCodes';

function getDb() {
    if (!getApps().length) {
        const rawCredentials = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
        if (!rawCredentials) throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is not configured.');
        const credentials = JSON.parse(rawCredentials);
        initializeApp({
            credential: cert(credentials),
            projectId: process.env.FIREBASE_PROJECT_ID || credentials.project_id
        });
    }
    return getFirestore();
}

function normalizeCode(raw) {
    const code = String(raw || '').trim();
    return code.startsWith('WHB1.') ? code : code.toUpperCase();
}

function codeDocumentId(code) {
    return crypto.createHash('sha256').update(normalizeCode(code)).digest('hex');
}

function validMachineId(value) {
    return /^[a-f0-9]{16}$/i.test(String(value || ''));
}

function validAdminToken(req) {
    const expected = String(process.env.LICENSE_ADMIN_TOKEN || '');
    const supplied = String(req.headers['x-license-admin-token'] || '');
    if (!expected || !supplied) return false;
    const expectedBuffer = Buffer.from(expected);
    const suppliedBuffer = Buffer.from(supplied);
    return expectedBuffer.length === suppliedBuffer.length
        && crypto.timingSafeEqual(expectedBuffer, suppliedBuffer);
}

function createCode() {
    const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
    const segment = () => {
        const bytes = crypto.randomBytes(4);
        let value = '';
        for (const byte of bytes) value += alphabet[byte % alphabet.length];
        return value;
    };
    return `WHB-${segment()}-${segment()}-${segment()}`;
}

function publicLicense(data, machineId, device = null) {
    const expiresAt = Number(data.expiresAt || 0);
    const msLeft = Math.max(0, expiresAt - Date.now());
    return {
        active: Boolean(data.status === 'active' && device && device.status === 'active' && msLeft > 0),
        status: data.status,
        code: data.code,
        packageName: data.packageName,
        maxNumbers: data.maxNumbers,
        maxDevices: data.maxDevices,
        durationDays: data.durationDays,
        activatedAt: data.activatedAt ? new Date(data.activatedAt).toISOString() : null,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
        msLeft,
        daysLeft: Math.ceil(msLeft / (24 * 60 * 60 * 1000)),
        hoursLeft: Math.ceil(msLeft / (60 * 60 * 1000)),
        machineId,
        deviceStatus: device ? device.status : 'unregistered'
    };
}

async function updateDevice(db, body, activate) {
    const code = normalizeCode(body.code);
    const machineId = String(body.machineId || '').toLowerCase();
    const machineLabel = String(body.machineLabel || '').trim().slice(0, 100);
    if (!code || code.length > 200 || !validMachineId(machineId)) {
        return { error: 'كود التفعيل أو معرّف الجهاز غير صالح.', statusCode: 400 };
    }

    const codeRef = db.collection(CODE_COLLECTION).doc(codeDocumentId(code));
    const deviceRef = codeRef.collection('devices').doc(machineId);
    const result = await db.runTransaction(async (tx) => {
        const codeSnapshot = await tx.get(codeRef);
        if (!codeSnapshot.exists) {
            return { error: 'كود التفعيل غير صحيح أو غير مسجل.', statusCode: 404 };
        }

        const data = { ...codeSnapshot.data(), code };
        const deviceSnapshot = await tx.get(deviceRef);
        const device = deviceSnapshot.exists ? deviceSnapshot.data() : null;
        const now = Date.now();

        if (data.status === 'revoked') {
            return { license: publicLicense(data, machineId, device) };
        }
        if (data.status === 'expired' || (data.status === 'active' && Number(data.expiresAt) <= now)) {
            if (data.status !== 'expired') tx.update(codeRef, { status: 'expired', updatedAt: now });
            return {
                license: publicLicense({ ...data, status: 'expired' }, machineId, device)
            };
        }
        if (device && device.status === 'revoked') {
            return { license: publicLicense(data, machineId, device) };
        }

        if (!activate) {
            if (data.status !== 'active' || !device || device.status !== 'active') {
                return { license: publicLicense(data, machineId, device) };
            }
            tx.update(deviceRef, { lastSeenAt: now });
            return { license: publicLicense(data, machineId, { ...device, lastSeenAt: now }) };
        }

        if (!device) {
            const activeDevices = await tx.get(
                codeRef.collection('devices').where('status', '==', 'active')
            );
            const maxDevices = Math.max(1, Number(data.maxDevices || 1));
            if (activeDevices.size >= maxDevices) {
                return {
                    error: `وصل هذا الكود إلى الحد الأقصى للأجهزة المسموح بها (${activeDevices.size}/${maxDevices}).`,
                    statusCode: 409
                };
            }
        }

        let nextData = data;
        if (data.status === 'unused') {
            const activatedAt = now;
            const expiresAt = now + Math.max(1, Number(data.durationDays || 30)) * 24 * 60 * 60 * 1000;
            nextData = { ...data, status: 'active', activatedAt, expiresAt };
            tx.update(codeRef, { status: 'active', activatedAt, expiresAt, updatedAt: now });
        }

        const nextDevice = {
            machineId,
            machineLabel,
            status: 'active',
            firstSeenAt: device ? device.firstSeenAt : now,
            lastSeenAt: now
        };
        tx.set(deviceRef, nextDevice, { merge: true });
        return { license: publicLicense(nextData, machineId, nextDevice) };
    });

    return result;
}

async function requireAdmin(req, res) {
    if (validAdminToken(req)) return true;
    res.status(401).json({ success: false, error: 'غير مصرح بإدارة التراخيص.' });
    return false;
}

async function handleAdmin(db, action, body) {
    const codes = db.collection(CODE_COLLECTION);
    if (action === 'admin.generate') {
        const count = Number(body.count || 1);
        const maxNumbers = Number(body.maxNumbers);
        const maxDevices = Number(body.maxDevices || 1);
        const durationDays = Number(body.durationDays || 30);
        const packageName = String(body.packageName || 'باقة مخصصة').trim();
        if (!Number.isInteger(count) || count < 1 || count > 50
            || !Number.isInteger(maxNumbers) || maxNumbers < 1
            || !Number.isInteger(maxDevices) || maxDevices < 1
            || !Number.isInteger(durationDays) || durationDays < 1
            || !packageName) {
            return { statusCode: 400, error: 'بيانات إنشاء الأكواد غير صالحة.' };
        }

        const created = [];
        for (let i = 0; i < count; i++) {
            let code = null;
            for (let attempt = 0; attempt < 5; attempt++) {
                const candidate = createCode();
                const now = Date.now();
                try {
                    await codes.doc(codeDocumentId(candidate)).create({
                        codeHash: codeDocumentId(candidate),
                        codeSuffix: candidate.slice(-4),
                        packageName,
                        maxNumbers,
                        maxDevices,
                        durationDays,
                        status: 'unused',
                        createdAt: now,
                        updatedAt: now,
                        notes: String(body.notes || '').slice(0, 500)
                    });
                    code = candidate;
                    break;
                } catch (err) {
                    if (err.code !== 6 && err.code !== 'already-exists') throw err;
                }
            }
            if (!code) throw new Error('Could not generate a unique activation code.');
            created.push({
                code,
                packageName,
                maxNumbers,
                maxDevices,
                durationDays
            });
        }
        return { codes: created };
    }

    if (action === 'admin.importCode') {
        const code = normalizeCode(body.code);
        const packageName = String(body.packageName || 'باقة مخصصة').trim();
        const maxNumbers = Number(body.maxNumbers);
        const maxDevices = Number(body.maxDevices || 1);
        const durationDays = Number(body.durationDays || 30);
        if (!code || code.length > 200 || !packageName
            || !Number.isInteger(maxNumbers) || maxNumbers < 1
            || !Number.isInteger(maxDevices) || maxDevices < 1
            || !Number.isInteger(durationDays) || durationDays < 1) {
            return { statusCode: 400, error: 'بيانات استيراد الكود غير صالحة.' };
        }
        const now = Date.now();
        try {
            await codes.doc(codeDocumentId(code)).create({
                codeHash: codeDocumentId(code),
                codeSuffix: code.slice(-4),
                packageName,
                maxNumbers,
                maxDevices,
                durationDays,
                status: 'unused',
                createdAt: now,
                updatedAt: now,
                notes: 'Imported from the local license database'
            });
        } catch (err) {
            if (err.code === 6 || err.code === 'already-exists') {
                return { statusCode: 409, error: 'الكود موجود بالفعل في قاعدة التراخيص المركزية.' };
            }
            throw err;
        }
        return { imported: true, codeSuffix: code.slice(-4) };
    }

    if (action === 'admin.clients') {
        const snapshot = await codes.orderBy('createdAt', 'desc').limit(50).get();
        const now = Date.now();
        const clients = await Promise.all(snapshot.docs.map(async (doc) => {
            const data = doc.data();
            const devicesSnapshot = await doc.ref.collection('devices').orderBy('firstSeenAt', 'desc').limit(20).get();
            const devices = devicesSnapshot.docs.map((device) => ({
                machineId: device.id,
                machineLabel: device.get('machineLabel') || '',
                status: device.get('status'),
                firstSeenAt: device.get('firstSeenAt') || null,
                lastSeenAt: device.get('lastSeenAt') || null
            }));
            const expiresAt = Number(data.expiresAt || 0);
            const msLeft = expiresAt ? Math.max(0, expiresAt - now) : 0;
            const lastSeen = devices.reduce((latest, device) => {
                const value = Number(device.lastSeenAt || 0);
                return value > latest ? value : latest;
            }, 0);
            return {
                id: doc.id,
                codeSuffix: data.codeSuffix,
                packageName: data.packageName,
                status: data.status,
                maxNumbers: data.maxNumbers,
                maxDevices: data.maxDevices,
                usedNumbers: Number(data.usedNumbers || 0),
                durationDays: data.durationDays,
                activatedAt: data.activatedAt ? new Date(Number(data.activatedAt)).toISOString() : null,
                expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
                daysLeft: msLeft ? Math.ceil(msLeft / (24 * 60 * 60 * 1000)) : 0,
                hoursLeft: msLeft ? Math.ceil(msLeft / (60 * 60 * 1000)) : 0,
                deviceCount: devices.filter((device) => device.status === 'active').length,
                devices,
                lastSeenAt: lastSeen ? new Date(lastSeen).toISOString() : null,
                createdAt: data.createdAt || null
            };
        }));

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
                .reduce((sum, client) => sum + Number(client.maxNumbers || 0), 0),
            numbersUsed: clients
                .filter((client) => client.status === 'active')
                .reduce((sum, client) => sum + Number(client.usedNumbers || 0), 0),
            expiringSoon: clients.filter((client) => client.status === 'active' && client.daysLeft <= 5).length
        };

        return { clients, stats };
    }

    if (action === 'admin.codes') {
        const snapshot = await codes.orderBy('createdAt', 'desc').limit(100).get();
        return {
            codes: snapshot.docs.map((doc) => {
                const data = doc.data();
                return {
                    id: doc.id,
                    codeSuffix: data.codeSuffix,
                    packageName: data.packageName,
                    maxNumbers: data.maxNumbers,
                    maxDevices: data.maxDevices,
                    durationDays: data.durationDays,
                    status: data.status,
                    activatedAt: data.activatedAt || null,
                    expiresAt: data.expiresAt || null,
                    createdAt: data.createdAt
                };
            })
        };
    }

    if (action === 'admin.revokeCode') {
        const code = normalizeCode(body.code);
        if (!code) return { statusCode: 400, error: 'كود التفعيل مطلوب.' };
        const ref = codes.doc(codeDocumentId(code));
        const snapshot = await ref.get();
        if (!snapshot.exists) return { statusCode: 404, error: 'الكود غير موجود.' };
        await ref.update({ status: 'revoked', revokedAt: Date.now(), updatedAt: Date.now() });
        return { success: true };
    }

    if (action === 'admin.devices') {
        const code = normalizeCode(body.code);
        if (!code) return { statusCode: 400, error: 'كود التفعيل مطلوب.' };
        const ref = codes.doc(codeDocumentId(code));
        const codeSnapshot = await ref.get();
        if (!codeSnapshot.exists) return { statusCode: 404, error: 'الكود غير موجود.' };
        const snapshot = await ref.collection('devices').orderBy('firstSeenAt', 'desc').limit(100).get();
        return {
            devices: snapshot.docs.map((doc) => ({
                id: doc.id,
                machineLabel: doc.get('machineLabel') || '',
                status: doc.get('status'),
                firstSeenAt: doc.get('firstSeenAt') || null,
                lastSeenAt: doc.get('lastSeenAt') || null
            }))
        };
    }

    if (action === 'admin.revokeDevice') {
        const code = normalizeCode(body.code);
        const machineId = String(body.machineId || '').toLowerCase();
        if (!code || !validMachineId(machineId)) {
            return { statusCode: 400, error: 'كود التفعيل أو معرّف الجهاز غير صالح.' };
        }
        const ref = codes.doc(codeDocumentId(code));
        const codeSnapshot = await ref.get();
        if (!codeSnapshot.exists) return { statusCode: 404, error: 'الكود غير موجود.' };
        const deviceRef = ref.collection('devices').doc(machineId);
        const deviceSnapshot = await deviceRef.get();
        if (!deviceSnapshot.exists) return { statusCode: 404, error: 'الجهاز غير مسجل على هذا الكود.' };
        await deviceRef.update({ status: 'revoked', revokedAt: Date.now() });
        return { success: true };
    }

    return { statusCode: 400, error: 'الإجراء المطلوب غير معروف.' };
}

module.exports = async function licenseApi(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'استخدم POST لهذا المسار.' });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '');

    try {
        const db = getDb();
        if (action === 'activate' || action === 'status') {
            const result = await updateDevice(db, body, action === 'activate');
            if (result.error) {
                return res.status(result.statusCode || 400).json({ success: false, error: result.error });
            }
            if (action === 'activate' && !result.license.active) {
                return res.status(403).json({
                    success: false,
                    error: result.license.deviceStatus === 'revoked'
                        ? 'تم إلغاء هذا الجهاز من الإدارة.'
                        : 'الترخيص غير نشط أو منتهي الصلاحية.',
                    license: result.license
                });
            }
            return res.status(200).json({ success: true, license: result.license });
        }

        if (!await requireAdmin(req, res)) return;
        const result = await handleAdmin(db, action, body);
        if (result.error) {
            return res.status(result.statusCode || 400).json({ success: false, error: result.error });
        }
        return res.status(200).json({ success: true, ...result });
    } catch (err) {
        console.error('[License API]', err.message);
        return res.status(500).json({ success: false, error: 'حدث خطأ في خدمة التراخيص.' });
    }
};
