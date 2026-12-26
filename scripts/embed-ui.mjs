import fs from 'node:fs';
import path from 'node:path';

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const rootDir = process.cwd();
const candidates = [path.resolve(rootDir, 'web/dist'), path.resolve(rootDir, 'public')];
const sourceDir = candidates.find((dir) => fs.existsSync(dir) && fs.statSync(dir).isDirectory());

if (!sourceDir) {
  console.error('[embed-ui] 未找到 web/dist 或 public 目录，请先执行前端构建');
  process.exit(1);
}

const files = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(fullPath);
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
}

walk(sourceDir);
files.sort();

const entries = {};
for (const filePath of files) {
  const rel = path.relative(sourceDir, filePath).replace(/\\/g, '/');
  const routePath = `/${rel}`;
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_MAP[ext] || 'application/octet-stream';
  const base64 = fs.readFileSync(filePath).toString('base64');
  entries[routePath] = { mime, base64 };
}

const outPath = path.resolve(rootDir, 'src/server/embeddedUi.generated.ts');
const outputLines = [
  '// 此文件由 scripts/embed-ui.mjs 自动生成，请勿手动修改',
  'export const EMBEDDED_UI_ASSETS: Record<string, { mime: string; base64: string }> = {',
];

for (const [routePath, asset] of Object.entries(entries)) {
  outputLines.push(
    `  ${JSON.stringify(routePath)}: { mime: ${JSON.stringify(asset.mime)}, base64: ${JSON.stringify(asset.base64)} },`
  );
}

outputLines.push('};', '');
fs.writeFileSync(outPath, outputLines.join('\n'), 'utf-8');

console.log(`[embed-ui] 已内嵌 ${files.length} 个前端资源 (${path.relative(rootDir, sourceDir)} -> ${path.relative(rootDir, outPath)})`);
