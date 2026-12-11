'use strict';

const { copyFileSync, mkdirSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

const files = ['index.html', 'workspace.html', 'account.html', 'system-users.html', 'home.js', 'app.js', 'account.js', 'system-users.js', 'model.js', 'styles.css', 'inventori-logo.png'];
const decoderFiles = { 'zxing.min.js': 'umd/index.min.js', 'zxing-LICENSE.txt': 'LICENSE' };
mkdirSync('public', { recursive: true });
const unexpected = readdirSync('public').filter(file => !files.includes(file) && !Object.hasOwn(decoderFiles, file));
if (unexpected.length) throw new Error(`Unexpected files in public output: ${unexpected.join(', ')}`);
for (const file of files) copyFileSync(file, join('public', file));
for (const [file, source] of Object.entries(decoderFiles)) copyFileSync(join('node_modules', '@zxing', 'library', source), join('public', file));
