/**
 * Checks the project's GitHub releases for a newer build so a published
 * release reaches installed copies without asking the customer to look.
 * Set GITHUB_TOKEN to read releases of a private repository.
 */
const REPO = process.env.UPDATE_REPO || 'unk377078-del/whbot';
const CACHE_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 12 * 1000;

let cached = null;
let cachedAt = 0;

function getCurrentVersion() {
    return String(require('../package.json').version || '0.0.0');
}

function parseVersion(value) {
    return String(value || '')
        .trim()
        .replace(/^v/i, '')
        .split('-')[0]
        .split('.')
        .map((part) => Number(part) || 0);
}

function isNewer(candidate, current) {
    const a = parseVersion(candidate);
    const b = parseVersion(current);
    const length = Math.max(a.length, b.length);
    for (let i = 0; i < length; i++) {
        const left = a[i] || 0;
        const right = b[i] || 0;
        if (left > right) return true;
        if (left < right) return false;
    }
    return false;
}

function pickInstaller(assets = []) {
    const installer = assets.find((asset) => /\.exe$/i.test(asset.name || '') && /setup/i.test(asset.name || ''));
    return installer || assets.find((asset) => /\.exe$/i.test(asset.name || '')) || null;
}

async function checkForUpdates({ force = false } = {}) {
    const current = getCurrentVersion();
    if (!force && cached && Date.now() - cachedAt < CACHE_MS) {
        return { ...cached, current };
    }

    const headers = {
        'User-Agent': 'WHBot-Pro',
        Accept: 'application/vnd.github+json'
    };
    const token = String(process.env.GITHUB_TOKEN || '').trim();
    if (token) headers.Authorization = `Bearer ${token}`;

    const response = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

    if (response.status === 404) {
        return {
            current,
            latest: null,
            updateAvailable: false,
            status: 'no_release',
            message: 'لا يوجد إصدار منشور على GitHub بعد.'
        };
    }
    if (!response.ok) {
        throw new Error(`تعذر الوصول إلى GitHub (${response.status}).`);
    }

    const release = await response.json().catch(() => null);
    if (!release || !release.tag_name) {
        throw new Error('استجابة GitHub لا تحتوي على إصدار صالح.');
    }

    const latest = String(release.tag_name).replace(/^v/i, '');
    const installer = pickInstaller(release.assets);
    const result = {
        current,
        latest,
        updateAvailable: isNewer(latest, current),
        status: isNewer(latest, current) ? 'update_available' : 'up_to_date',
        url: release.html_url || `https://github.com/${REPO}/releases`,
        downloadUrl: installer ? installer.browser_download_url : null,
        sizeBytes: installer ? Number(installer.size || 0) : 0,
        notes: String(release.body || '').slice(0, 4000),
        publishedAt: release.published_at || null,
        checkedAt: new Date().toISOString()
    };

    cached = result;
    cachedAt = Date.now();
    return result;
}

module.exports = {
    REPO,
    getCurrentVersion,
    isNewer,
    checkForUpdates
};
