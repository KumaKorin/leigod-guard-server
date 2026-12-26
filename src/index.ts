import { serverConfig } from './config.js';
import { getDb, getEffectiveMasterToken, getSqliteEngineName } from './db.js';
import { getEffectivePassportConfig } from './auth/passport.js';
import { createServer } from './server/app.js';
import { startSchedulerLoop } from './scheduler.js';

async function main() {
  console.log(`=======================================================`);
  console.log(`⚡ 雷神加速器智能守护服务端 (Leigod Guard Server)`);
  console.log(`=======================================================`);

  // 1. 初始化 SQLite 数据库与表
  getDb();
  console.log(`[DB] SQLite 数据库已就绪 (引擎: ${getSqliteEngineName()}): ${serverConfig.dbPath}`);

  // 1.1 输出当前认证模式
  const passportCfg = getEffectivePassportConfig();
  if (passportCfg.enabled) {
    console.log(`[Auth] 登录模式: MIAOMC Passport 统一认证 (App ID: ${passportCfg.appId}, 来源: ${passportCfg.source})`);
  } else {
    console.log(`[Auth] 登录模式: Token 登录 (未连接 MIAOMC Passport)`);
    if (serverConfig.adminToken) {
      console.log(`[Auth] 访问 Token 已从环境变量 ADMIN_TOKEN 加载`);
    } else {
      console.log(`[Auth] 当前访问 Token: ${getEffectiveMasterToken()}`);
    }
  }

  // 2. 启动 Fastify Web 与 API 服务
  const app = await createServer();
  const host = '0.0.0.0';
  const port = serverConfig.port;

  await app.listen({ host, port });
  console.log(`[Web] Control Panel 服务已监听: http://${host}:${port}`);
  console.log(`[Web] 局域网访问地址: http://<软路由IP>:${port}`);

  // 3. 启动后台守护主循环 (while true + getTimeout)
  startSchedulerLoop().catch((err) => {
    console.error(`[Scheduler] 致命异常:`, err);
  });
}

main().catch((err) => {
  console.error(`[Main] 启动失败:`, err);
  process.exit(1);
});
