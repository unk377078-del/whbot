const path = require('path');
const { Pool } = require('pg');

// Server-only module: one shared Prisma Postgres pool for this process.
// Every value must be passed as a query parameter ($1, $2, ...), never concatenated into SQL.
if (!process.env.DATABASE_URL) {
    try {
        process.loadEnvFile(path.join(__dirname, '..', '.env'));
    } catch (err) {
        console.warn('[PG] DATABASE_URL is not set and .env could not be loaded:', err.message);
    }
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
    console.warn('[PG] DATABASE_URL is missing: the auto-reply feature cannot reach Prisma Postgres.');
}

const pool = new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
});

pool.on('error', (err) => {
    console.error('[PG] Unexpected idle client error:', err.message);
});

module.exports = { pool };
