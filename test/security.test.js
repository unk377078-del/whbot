/**
 * Regression guards for the hardening applied to src/server.js.
 * These read the source instead of booting the server (no port, no WhatsApp).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const serverSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');

test('server binds to loopback unless HOST is set explicitly', () => {
    assert.match(serverSource, /const HOST = process\.env\.HOST \|\| '127\.0\.0\.1'/);
    assert.match(serverSource, /server\.listen\(PORT, HOST/);
});

test('cross-origin requests are rejected instead of allowed', () => {
    assert.match(serverSource, /isAllowedOrigin/);
    assert.match(serverSource, /ORIGIN_FORBIDDEN/);
    assert.ok(!/app\.use\(cors\(\)\)/.test(serverSource), 'open CORS must not come back');
});

test('license activation, admin login and uploads are rate limited', () => {
    assert.match(serverSource, /app\.post\('\/api\/license\/activate', activationLimiter/);
    assert.match(serverSource, /app\.post\('\/api\/license\/admin\/login', adminLoginLimiter/);
    assert.match(serverSource, /app\.post\('\/api\/upload', uploadLimiter/);
});

test('unknown API routes answer with JSON 404 and errors are handled', () => {
    assert.match(serverSource, /app\.use\('\/api', \(req, res\)/);
    assert.match(serverSource, /code: 'NOT_FOUND'/);
    assert.match(serverSource, /\(err, req, res, next\)/);
});

test('shutdown is graceful and timezone is pinned', () => {
    assert.match(serverSource, /process\.on\('SIGINT'/);
    assert.match(serverSource, /process\.on\('SIGTERM'/);
    assert.match(serverSource, /disconnectAllWithoutLogout\(\)/);
    assert.match(serverSource, /process\.env\.TZ = process\.env\.TZ \|\| 'Africa\/Cairo'/);
});

test('uploads are filtered by extension', () => {
    assert.match(serverSource, /fileFilter: uploadFileFilter/);
    assert.match(serverSource, /ALLOWED_UPLOAD_EXTENSIONS/);
});
