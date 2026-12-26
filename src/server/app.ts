import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import fs from 'node:fs';
import { registerRoutes } from './routes.js';

export async function createServer() {
  const app = Fastify({
    logger: false,
  });

  // 允许空的 JSON body（避免客户端发送 Content-Type: application/json 但未带 body 时抛 FST_ERR_CTP_EMPTY_JSON_BODY）
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body: string, done) => {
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

  // 托管前端静态资源 (优先检查 web/dist，次选 public)
  const distPaths = [
    path.resolve(process.cwd(), 'web/dist'),
    path.resolve(process.cwd(), 'public'),
    path.resolve(import.meta.dirname, '../../web/dist'),
    path.resolve(import.meta.dirname, '../../public'),
  ];

  let staticRoot = '';
  for (const p of distPaths) {
    if (fs.existsSync(p)) {
      staticRoot = p;
      break;
    }
  }

  if (staticRoot) {
    await app.register(fastifyStatic, {
      root: staticRoot,
      prefix: '/',
    });

    // SPA 路由兜底：非 /api 开头的 GET 请求全部重定向到 index.html
    app.setNotFoundHandler((request, reply) => {
      if (request.raw.url && !request.raw.url.startsWith('/api')) {
        const indexPath = path.join(staticRoot, 'index.html');
        if (fs.existsSync(indexPath)) {
          return reply.type('text/html').send(fs.readFileSync(indexPath, 'utf-8'));
        }
      }
      reply.status(404).send({ error: 'Not Found' });
    });
  } else {
    // 若未构建前端产物，默认显示简易指引
    app.get('/', async (req, reply) => {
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
