import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import fs from 'node:fs';
import { registerRoutes } from './routes.js';
import { EMBEDDED_UI_ASSETS } from './embeddedUi.generated.js';

const isBunCompiledBinary =
  typeof (globalThis as any).Bun !== 'undefined' &&
  Boolean(
    process.argv[1] &&
      (process.argv[1].startsWith('/$bunfs/') ||
        process.argv[1].startsWith('B:/~BUN/') ||
        process.argv[1].startsWith('B:\\~BUN\\'))
  );

export async function createServer() {
  const app = Fastify({
    logger: false,
  });

  // 允许空的 JSON body（避免客户端发送 Content-Type: application/json 但未带 body 时抛 FST_ERR_CTP_EMPTY_JSON_BODY）
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body: string, done) => {
    try {
      if (!body || body.trim() === '') {
        done(null, {});
        return;
      }
      const json = JSON.parse(body);
      done(null, json);
    } catch (err: any) {
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  await app.register(cors, {
    origin: true,
    credentials: true,
  });

  await registerRoutes(app);

  // 托管前端静态资源：
  // 1. 非 Bun 单文件模式优先从磁盘读取 (web/dist 或 public)
  // 2. Bun 单文件模式或磁盘缺失时直接从二进制内嵌资源提供服务
  const distPaths = [
    path.resolve(process.cwd(), 'web/dist'),
    path.resolve(process.cwd(), 'public'),
    path.resolve(import.meta.dirname, '../../web/dist'),
    path.resolve(import.meta.dirname, '../../public'),
  ];

  let staticRoot = '';
  if (!isBunCompiledBinary) {
    for (const p of distPaths) {
      if (fs.existsSync(p)) {
        staticRoot = p;
        break;
      }
    }
  }

  const embeddedEntries = Object.entries(EMBEDDED_UI_ASSETS);

  if (staticRoot) {
    await app.register(fastifyStatic, {
      root: staticRoot,
      prefix: '/',
    });

    // SPA 路由兜底：非 /api 开头的 GET 请求全部返回 index.html
    app.setNotFoundHandler((request, reply) => {
      if (request.raw.url && !request.raw.url.startsWith('/api')) {
        const indexPath = path.join(staticRoot, 'index.html');
        if (fs.existsSync(indexPath)) {
          return reply.type('text/html').send(fs.readFileSync(indexPath, 'utf-8'));
        }
      }
      reply.status(404).send({ error: 'Not Found' });
    });
  } else if (embeddedEntries.length > 0) {
    const assetMap = new Map<string, { mime: string; buffer: Buffer }>();
    for (const [assetPath, asset] of embeddedEntries) {
      assetMap.set(assetPath, {
        mime: asset.mime,
        buffer: Buffer.from(asset.base64, 'base64'),
      });
    }

    app.setNotFoundHandler((request, reply) => {
      const rawUrl = request.raw.url || '/';
      const cleanPath = rawUrl.split('?')[0] || '/';

      if (cleanPath.startsWith('/api')) {
        return reply.status(404).send({ error: 'Not Found' });
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return reply.status(404).send({ error: 'Not Found' });
      }

      let decodedPath = cleanPath;
      try {
        decodedPath = decodeURIComponent(cleanPath);
      } catch {
        return reply.status(400).send({ error: 'Bad Request' });
      }

      const targetPath = decodedPath === '/' ? '/index.html' : decodedPath;
      const exactAsset = assetMap.get(targetPath);

      if (exactAsset) {
        reply.header('Content-Type', exactAsset.mime);
        reply.header(
          'Cache-Control',
          targetPath.startsWith('/assets/')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache'
        );
        if (request.method === 'HEAD') {
          return reply.code(200).send();
        }
        return reply.code(200).send(exactAsset.buffer);
      }

      // SPA 路由回退
      const indexAsset = assetMap.get('/index.html');
      if (indexAsset) {
        reply.header('Content-Type', indexAsset.mime);
        reply.header('Cache-Control', 'no-cache');
        if (request.method === 'HEAD') {
          return reply.code(200).send();
        }
        return reply.code(200).send(indexAsset.buffer);
      }

      return reply.status(404).send({ error: 'Not Found' });
    });
  } else {
    // 若未构建前端产物，默认显示简易指引
    app.get('/', async (_req, reply) => {
      reply.type('text/html').send(`
        <!DOCTYPE html>
        <html>
          <head><title>Leigod Guard Server</title><meta charset="utf-8"></head>
          <body style="font-family: sans-serif; padding: 40px; background: #0f172a; color: #f8fafc; text-align: center;">
            <h2>⚡ 雷神加速器智能守护服务端 (Leigod Guard Server) 已启动</h2>
            <p>API 服务正常运行中。请在项目目录执行 <code>npm run build:ui</code> 构建 Control Panel SPA 前端。</p>
          </body>
        </html>
      `);
    });
  }

  return app;
}
