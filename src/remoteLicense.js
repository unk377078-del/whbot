const os = require('os');
const fs = require('fs');
const path = require('path');

const envFile = path.join(__dirname, '..', '.env');
if (typeof process.loadEnvFile === 'function' && fs.existsSync(envFile)) {
    process.loadEnvFile(envFile);
}

const CHECK_INTERVAL_MS = 30 * 1000;
const STATUS_TTL_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 10 * 1000;
let cachedStatus = null;
let checkedAt = 0;

function isConfigured() {
    return Boolean(String(process.env.LICENSE_API_URL || '').trim());
}

function getApiUrl() {
    const value = String(process.env.LICENSE_API_URL || '').trim().replace(/\/+$/, '');
    if (!value) throw new Error('LICENSE_API_URL is not configured.');
    const url = new URL(value);
    const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(isLocal && url.protocol === 'http:')) {
        throw new Error('LICENSE_API_URL must use HTTPS.');
    }
    return url.toString().replace(/\/+$/, '');
}

function getMachineLabel() {
    return os.hostname().slice(0, 100);
}

function setCachedStatus(status) {
    cachedStatus = status ? { ...status } : null;
    checkedAt = Date.now();
}

function getCachedStatus(nowMs = Date.now()) {
    if (!isConfigured()) return null;
    if (!cachedStatus || nowMs - checkedAt > STATUS_TTL_MS) {
        return {
            active: false,
            status: 'verification_unavailable',
            error: 'تعذر التحقق من الترخيص المركزي. تحقق من اتصال الإنترنت.'
        };
    }
    return cachedStatus;
}

async function request(action, payload = {}, admin = false) {
    const headers = { 'Content-Type': 'application/json' };
    if (admin) {
        const token = String(process.env.LICENSE_ADMIN_TOKEN || '').trim();
        if (!token) throw new Error('LICENSE_ADMIN_TOKEN is not configured on this admin machine.');
        headers['X-License-Admin-Token'] = token;
    }

    const response = await fetch(getApiUrl(), {
        method: 'POST',
        headers,
        body: JSON.stringify({ action, ...payload }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result || result.success !== true) {
        const error = new Error(result && result.error ? result.error : `License service request failed (${response.status}).`);
        if (result && result.license) error.license = result.license;
        throw error;
    }
    return result;
}

async function activate(code, machineId) {
    try {
        const result = await request('activate', {
            code,
            machineId,
            machineLabel: getMachineLabel()
        });
        setCachedStatus(result.license);
        return result.license;
    } catch (err) {
        if (err.license) setCachedStatus(err.license);
        throw err;
    }
}

async function sync(code, machineId) {
    if (!isConfigured()) return null;
    if (!code) {
        const status = { active: false, status: 'unactivated' };
        setCachedStatus(status);
        return status;
    }
    try {
        const result = await request('status', {
            code,
            machineId,
            machineLabel: getMachineLabel()
        });
        setCachedStatus(result.license);
    } catch (err) {
        setCachedStatus({
            active: false,
            status: 'verification_unavailable',
            error: err.message
        });
    }
    return getCachedStatus();
}

function adminRequest(action, payload = {}) {
    return request(action, payload, true);
}

module.exports = {
    CHECK_INTERVAL_MS,
    isConfigured,
    getCachedStatus,
    getMachineLabel,
    activate,
    sync,
    adminRequest
};
