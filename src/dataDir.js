/**
 * Single source of truth for the writable data folder
 * (SQLite database, WhatsApp auth sessions, uploads, backups).
 *
 * Running from source keeps using <project>/data. The desktop build sets
 * WHBOT_DATA_DIR to the per-user app folder, because the program files
 * themselves live in a read-only install directory.
 */
const path = require('path');

const dataDir = process.env.WHBOT_DATA_DIR
    ? path.resolve(process.env.WHBOT_DATA_DIR)
    : path.join(__dirname, '..', 'data');

module.exports = dataDir;
