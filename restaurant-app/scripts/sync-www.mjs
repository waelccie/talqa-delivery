/* Build www/ from ../restaurant.html + ../assets (same Firebase data as customer app). */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(appDir, '..');
const www = join(appDir, 'www');
rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });
let html = readFileSync(join(root, 'restaurant.html'), 'utf8');
// Inside this app there are no customer/admin/other-role pages: drop cross-app links.
html = html.replace(/<nav>[\s\S]*?<\/nav>/, '');
html = html.replace(/<a\b[^>]*href="(?:index|customer|admin|restaurant|cashier|delivery)\.html"[^>]*>[^<]*<\/a>/g, '');
html = html.replace('<title>طلقة — صفحة المطعم</title>', '<title>طلقة مطعم</title>');
writeFileSync(join(www, 'index.html'), html);
cpSync(join(root, 'assets'), join(www, 'assets'), { recursive: true });
for (const f of ['hadramawt-seed.js','restaurant-logos.js']) { const u=join(www,'assets',f); if(existsSync(u)) rmSync(u); }
for (const f of ['manifest.webmanifest','sw.js']) { const s=join(root,f); if(existsSync(s)) cpSync(s, join(www,f)); }
console.log('www/ built from restaurant.html + assets/');
