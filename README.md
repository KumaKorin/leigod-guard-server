# ⚡ 雷神加速器智能守护服务端 (Leigod Guard Server)

面向软路由（OpenWrt / iStoreOS / Debian / PVE）与家宽环境设计的现代化雷神加速器智能守护系统。

结合 **云端/软路由阶梯计时调度 + 手机端 Webhook 免密交互延时 + 本地游戏电脑进程联动**，彻底解决“玩完游戏忘记暂停加速器导致时长漏扣”的痛点，同时杜绝传统盲打脚本“在玩游戏时被恶意顶断”的尴尬体验。

---

## ✨ 核心特性

- 🛡️ **智能调度与动态休眠**：
  - **加速中**：默认每 **10 ~ 15 分钟** 轮询一次；
  - **未加速/已暂停**：自动切入低频休眠，每 **30 分钟** 巡检一次，极度轻量且不扰官方服务；
  - **延时保护**：用户选定延时后，延时期间完全休眠，绝不打扰游戏。
- ⏱️ **阶梯预警与 8h 硬熔断**：
  - 连续加速满 2 小时推首道 Webhook，3h、4h... 每小时逐级通知；
  - 满 8 小时（默认封顶阈值，可随时自定义）直接触发切断暂停，防止巨额遗忘扣费。
- 📱 **Webhook 交互式快捷延时面板**：
  - 推送到 Webhook（飞书/钉钉/企微/PushPlus/自定义 API）的消息附带一次性 32 位 Hex 签名链接；
  - 手机点开即显示大按钮面板：【延时 1 小时】【延时 2 小时】【延时 4 小时】【立即切断】，单手 1 秒搞定。
- 🔒 **全流程高安全标准**：
  - `.env` 首次运行自动生成 32 位 Hex（16 字节）AES 密钥（不会覆盖已有环境变量）；
  - 数据库内所有雷神账号、密码及 Passport `introspect_token` / `app_secret` 均经 **AES-128-GCM** 加密后落库；
  - 支持 **MIAOMC Passport 统一认证**（`@miaomc/passport-node-sdk` `v1.1.0+` `/api/v1/oauth/*` 协议）：连接后前端登录页仅展示 Passport 登录；未连接时前端登录页仅展示 **Token 登录**；
  - 服务端采用不透明 `HttpOnly` Cookie 会话、3 分钟短缓存校验、主体一致性校验、并发加锁静默轮换、吊销 Fail-Closed 及可选 `subject_id` 白名单；
  - 本地游戏电脑向软路由通信采用 **HMAC-SHA256 签名鉴权 + 防重放时间戳**。
- 🌐 **严格模拟 Microsoft Edge 浏览器**：
  - 包含最新 Edge UA、`sec-ch-ua`、`sec-ch-ua-platform` 与跨域头，配合双域名容灾（`webapi.leigod.com` 与 `webapi.nn.com`）。
- 🖥️ **现代 React SPA 控制面板**：
  - 基于 Fastify + React + TypeScript + SQLite 构建；
  - 支持多账号统一管理、模式切换（智能守卫 / 仅手动 / 禁用）、实时时长消耗监控与审计日志追溯。

---

## 🚀 快速启动 (软路由 / 服务器)

### 方式一：直接使用 Node.js 运行

需要环境：Node.js >= 20（推荐 Node.js 22+）

```bash
# 1. 克隆或解压到软路由目录
cd /opt/leigod-guard-server

# 2. 安装依赖并构建前端 SPA
npm install
npm run build

# 3. 启动守护服务端 (默认监听 0.0.0.0:9178)
npm start
```

首次启动后在局域网内用浏览器打开：
👉 `http://<软路由IP>:9178`

### 登录认证模式（二选一自动切换）

- **未连接 MIAOMC Passport（默认）**：登录页仅展示 **Token 登录**。首次启动会自动生成 32 位 Hex 访问 Token 并打印在启动日志中；也可在 `.env` 中设置 `ADMIN_TOKEN=<你的Token>` 固定该值。
- **已连接 MIAOMC Passport**：登录页仅展示 **使用 MIAOMC Passport 登录** 按钮，Token 登录表单会自动隐藏。

#### 接入 MIAOMC Passport（`v1.1.0+`）

支持两种配置方式（环境变量优先）：

1. **环境变量配置（推荐，写入 `.env` 后重启）**：
   ```env
   PASSPORT_APP_ID=<应用 UUID>
   PASSPORT_APP_SECRET=<64 位十六进制密钥>
   PASSPORT_API_BASE=https://passport.miaomc.cn/api/v1
   # 选填：留空则根据 external_url 或当前访问域名自动推导 /api/auth/passport/callback
   PASSPORT_CALLBACK_URL=http://192.168.1.1:9178/api/auth/passport/callback
   # 选填：仅允许指定 subject_id 登录（逗号分隔）
   PASSPORT_ALLOWED_SUBJECTS=
   ```
2. **控制面板配置**：使用 Token 登录后进入 **「策略与阈值配置 → MIAOMC Passport 统一认证」** 填写 App ID / App Secret 并勾选启用。

> ⚠️ 请务必前往 MIAOMC Passport 开放平台将 `<你的访问地址>/api/auth/passport/callback` 添加到应用的回调白名单（`callback_urls`）中。

---

## 🎮 Windows 本地电脑联动 (可选但强烈推荐)

在打游戏的 Windows 电脑上运行极简客户端，当检测到游戏全部退出后，等待 5 分钟缓冲期（防止游戏意外闪退或重启），自动向软路由服务端发起暂停指令：

1. 打开软路由 Web 控制面板，进入 **“策略与阈值配置”**，复制 **HMAC Secret**；
2. 打开 `client/leigod-local-client.mjs`，将 `SERVER_URL` 改为你软路由的 IP（如 `http://192.168.1.1:9178`），并填入 `HMAC_SECRET`；
3. 双击或使用 Node 运行：
   ```bash
   node client/leigod-local-client.mjs
   ```

---

## 📁 项目目录结构

```
leigod-guard-server/
├── package.json
├── tsconfig.json
├── .env                  # 首次启动自动生成 AES_KEY
├── leigod_guard.db       # SQLite 数据库（自动持久化配置与账号状态）
├── src/
│   ├── index.ts          # 程序入口：启动 Fastify 与守护主循环
│   ├── config.ts         # 环境变量加载与 AES 密钥自生成
│   ├── crypto.ts         # AES-128-GCM 加解密、HMAC 签名、哈希
│   ├── db.ts             # SQLite 数据模型与辅助函数
│   ├── scheduler.ts      # while(true) 调度器与动态 getTimeout()
│   ├── notify.ts         # Webhook 通知器与交互链接生成
│   ├── leigod/
│   │   ├── api.ts        # 模拟 Edge 浏览器的雷神 Web API 客户端
│   │   ├── sign.ts       # 雷神官方 MD5 请求签名算法
│   │   └── types.ts      # 接口与数据模型类型定义
│   ├── auth/
│   │   └── passport.ts   # MIAOMC Passport v1.1.0+ SDK 接入、会话校验与静默轮换
│   └── server/
│       ├── app.ts        # Fastify 实例、CORS 与静态托管
│       └── routes.ts     # 控制面板 API、本地 HMAC 暂停 API、交互动作路由
├── web/                  # 现代化 React SPA 控制面板 (Vite + TS)
│   ├── index.html
│   └── src/
│       ├── App.tsx       # 控制面板主视图、登录、延时动作页
│       ├── api.ts        # 带有 Token 拦截的前端 HTTP 客户端
│       └── index.css     # 极简深色主题样式
└── client/
    └── leigod-local-client.mjs # Windows 本地游戏进程监听守护脚本
```

---

## 📄 许可证

MIT License
