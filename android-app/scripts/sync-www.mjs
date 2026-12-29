import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(appDir, '..');
const www = join(appDir, 'www');
rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });
let html = readFileSync(join(root, 'customer.html'), 'utf8');
html = html.replace(/<nav>[\s\S]*?<\/nav>/, '');
html = html.replace('<title>طلقة — تطبيق العميل</title>', '<title>طلقة</title>');
writeFileSync(join(www, 'index.html'), html);
cpSync(join(root, 'assets'), join(www, 'assets'), { recursive: true });
const unused = join(www, 'assets', 'hadramawt-seed.js');
if (existsSync(unused)) rmSync(unused);
for (const f of ['manifest.webmanifest', 'sw.js', 'fruits-small.jpg']) {
  const src = join(root, f);
  if (existsSync(src)) cpSync(src, join(www, f));
}
console.log('www/ built');
