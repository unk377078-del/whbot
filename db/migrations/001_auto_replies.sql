-- Feature: auto replies (chatbot rules per branch)
-- Apply with: node --env-file=.env scripts/db-migrate.mjs
CREATE TABLE IF NOT EXISTS auto_replies (
    id SERIAL PRIMARY KEY,
    account_id INTEGER NOT NULL DEFAULT 1,
    title TEXT NOT NULL,
    keywords TEXT NOT NULL,
    reply_text TEXT NOT NULL,
    media_path TEXT,
    match_type TEXT NOT NULL DEFAULT 'contains',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auto_replies_account_active
    ON auto_replies (account_id, is_active, id);
