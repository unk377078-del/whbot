const test = require('node:test');
const assert = require('node:assert/strict');
const { createRateLimiter } = require('../src/rateLimit');

function fakeReq(ip = '127.0.0.1') {
    return { ip, socket: { remoteAddress: ip } };
}

function fakeRes() {
    return {
        statusCode: 200,
        headers: {},
        body: null,
        setHeader(name, value) { this.headers[name] = value; },
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; }
    };
}

test('allows requests up to the limit and rejects the next one', () => {
    const limiter = createRateLimiter({ windowMs: 10_000, max: 3 });

    for (let i = 0; i < 3; i += 1) {
        let called = false;
        const res = fakeRes();
        limiter(fakeReq(), res, () => { called = true; });
        assert.equal(called, true, `request ${i + 1} should pass`);
        assert.equal(res.statusCode, 200);
    }

    let called = false;
    const res = fakeRes();
    limiter(fakeReq(), res, () => { called = true; });
    assert.equal(called, false, 'fourth request must be blocked');
    assert.equal(res.statusCode, 429);
    assert.equal(res.body.code, 'RATE_LIMITED');
    assert.ok(Number(res.headers['Retry-After']) > 0);
});

test('counts each address separately', () => {
    const limiter = createRateLimiter({ windowMs: 10_000, max: 1 });

    let firstPassed = false;
    limiter(fakeReq('10.0.0.1'), fakeRes(), () => { firstPassed = true; });
    assert.equal(firstPassed, true);

    let otherPassed = false;
    limiter(fakeReq('10.0.0.2'), fakeRes(), () => { otherPassed = true; });
    assert.equal(otherPassed, true, 'a different address gets its own budget');

    let blocked = false;
    limiter(fakeReq('10.0.0.1'), fakeRes(), () => { blocked = true; });
    assert.equal(blocked, false);
});

test('reset clears the window', () => {
    const limiter = createRateLimiter({ windowMs: 10_000, max: 1 });
    limiter(fakeReq(), fakeRes(), () => {});
    limiter.reset();

    let passed = false;
    limiter(fakeReq(), fakeRes(), () => { passed = true; });
    assert.equal(passed, true);
});
