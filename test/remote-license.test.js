const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const remoteLicense = require('../src/remoteLicense');

test('remote checks cache valid licenses and fail closed on errors or stale status', async () => {
    const originalUrl = process.env.LICENSE_API_URL;
    const originalFetch = global.fetch;
    process.env.LICENSE_API_URL = 'https://licenses.example/api/license';
    const requests = [];

    try {
        global.fetch = async (url, options) => {
            requests.push({ url, options });
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    success: true,
                    license: { active: true, status: 'active', maxNumbers: 2 }
                })
            };
        };

        const valid = await remoteLicense.sync('WHB-AAAA-BBBB-CCCC', '0123456789abcdef');
        assert.equal(valid.active, true);
        assert.equal(requests[0].url, 'https://licenses.example/api/license');
        assert.equal(JSON.parse(requests[0].options.body).action, 'status');

        const stale = remoteLicense.getCachedStatus(Date.now() + 61 * 1000);
        assert.equal(stale.active, false);
        assert.equal(stale.status, 'verification_unavailable');

        global.fetch = async () => ({
            ok: false,
            status: 503,
            json: async () => ({ success: false, error: 'service unavailable' })
        });
        const unavailable = await remoteLicense.sync('WHB-AAAA-BBBB-CCCC', '0123456789abcdef');
        assert.equal(unavailable.active, false);
        assert.equal(unavailable.status, 'verification_unavailable');
    } finally {
        global.fetch = originalFetch;
        if (originalUrl === undefined) delete process.env.LICENSE_API_URL;
        else process.env.LICENSE_API_URL = originalUrl;
    }
});

test('Firestore denies direct client access and remote admin actions are token guarded', () => {
    const root = path.join(__dirname, '..');
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    const api = fs.readFileSync(path.join(root, 'api', 'license.js'), 'utf8');
    assert.match(rules, /allow read, write: if false/);
    assert.match(api, /function validAdminToken\(req\)/);
    assert.match(api, /if \(!await requireAdmin\(req, res\)\) return/);
    assert.match(api, /admin\.revokeDevice/);
});
