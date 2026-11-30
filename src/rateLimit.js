/**
 * Minimal in-memory rate limiter (no external dependency).
 * Keep windows short and budgets tight for auth-style endpoints.
 */
function createRateLimiter({ windowMs = 60_000, max = 20, message = 'محاولات كثيرة جداً. يرجى المحاولة بعد قليل.' } = {}) {
    const hits = new Map();
    const sweeper = setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of hits.entries()) {
            if (entry.resetAt <= now) hits.delete(key);
        }
    }, Math.max(windowMs, 30_000));
    if (typeof sweeper.unref === 'function') sweeper.unref();

    function keyFor(req) {
        return req.ip || req.socket?.remoteAddress || 'unknown';
    }

    function middleware(req, res, next) {
        const now = Date.now();
        const key = keyFor(req);
        let entry = hits.get(key);

        if (!entry || entry.resetAt <= now) {
            entry = { count: 0, resetAt: now + windowMs };
            hits.set(key, entry);
        }

        entry.count += 1;
        const remaining = Math.max(0, max - entry.count);
        res.setHeader('X-RateLimit-Limit', String(max));
        res.setHeader('X-RateLimit-Remaining', String(remaining));

        if (entry.count > max) {
            const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
            res.setHeader('Retry-After', String(retryAfter));
            return res.status(429).json({
                success: false,
                code: 'RATE_LIMITED',
                error: message,
                retryAfter
            });
        }
        next();
    }

    middleware.reset = () => hits.clear();
    middleware.windowMs = windowMs;
    middleware.max = max;
    return middleware;
}

module.exports = { createRateLimiter };
