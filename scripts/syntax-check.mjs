import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOTS = ['bot.js', 'src', 'scripts', 'tests'];
const files = [];

function walk(target) {
  if (!fs.existsSync(target)) return;
  const st = fs.statSync(target);
  if (st.isFile() && /\.(?:m?js)$/.test(target)) {
    files.push(target);
    return;
  }
  if (st.isDirectory()) {
    for (const entry of fs.readdirSync(target)) {
      walk(path.join(target, entry));
    }
  }
}

for (const r of ROOTS) walk(r);

for (const file of files) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}

console.log(`OK : ${files.length} fichier(s) JS/MJS vérifié(s) sans erreur de syntaxe.`);
