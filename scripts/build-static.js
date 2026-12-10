'use strict';

const { copyFileSync, mkdirSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

const files = ['index.html', 'workspace.html', 'account.html', 'system-users.html', 'home.js', 'app.js', 'account.js', 'system-users.js', 'model.js', 'styles.css'];
mkdirSync('public', { recursive: true });
const unexpected = readdirSync('public').filter(file => !files.includes(file));
if (unexpected.length) throw new Error(`Unexpected files in public output: ${unexpected.join(', ')}`);
for (const file of files) copyFileSync(file, join('public', file));
