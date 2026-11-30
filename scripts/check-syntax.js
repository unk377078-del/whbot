#!/usr/bin/env node
/**
 * Dependency-free syntax gate: `node --check` on every first-party JS file.
 * Usage: npm run check
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const targets = ['src', 'api', 'public/js', 'test', 'scripts'];
const skipDirs = new Set(['node_modules', 'vendor', 'data', '.git', '.cloud-attachments', '.hallmark']);

function collect(dir, files = []) {
    if (!fs.existsSync(dir)) return files;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skipDirs.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collect(full, files);
        else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
    }
    return files;
}

const files = targets.flatMap((target) => collect(path.join(root, target)));
let failures = 0;

for (const file of files) {
    try {
        execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    } catch (err) {
        failures += 1;
        console.error(`✗ ${path.relative(root, file)}`);
        console.error(String(err.stderr || err.message).trim());
    }
}

console.log(`${files.length - failures}/${files.length} ملف سليم نحوياً.`);
process.exit(failures === 0 ? 0 : 1);
