// Applies every SQL file in db/migrations in name order.
// Usage: node --env-file=.env scripts/db-migrate.mjs
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = path.join(rootDir, 'db', 'migrations');

if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is missing. Run: node --env-file=.env scripts/db-migrate.mjs');
    process.exit(1);
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            name TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
    `);

    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
    const appliedRows = await pool.query('SELECT name FROM schema_migrations');
    const applied = new Set(appliedRows.rows.map((row) => row.name));
    let count = 0;

    for (const file of files) {
        if (applied.has(file)) {
            console.log('skipped (already applied): ' + file);
            continue;
        }
        const sql = await readFile(path.join(migrationsDir, file), 'utf8');
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(sql);
            await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
            await client.query('COMMIT');
            count++;
            console.log('applied: ' + file);
        } catch (err) {
            await client.query('ROLLBACK');
            throw new Error(file + ': ' + err.message);
        } finally {
            client.release();
        }
    }

    console.log('migrations done, new files: ' + count + ' of ' + files.length);
}

main()
    .then(() => pool.end())
    .catch(async (err) => {
        console.error('migration failed:', err.message);
        await pool.end();
        process.exit(1);
    });
