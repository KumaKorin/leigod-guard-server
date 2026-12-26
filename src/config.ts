import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function loadEnvFile(envPath: string, envMap: Map<string, string>) {
  if (!fs.existsSync(envPath)) return '';
  try {
    const content = fs.readFileSync(envPath, 'utf-8');
    const lines = content.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx > 0) {
        const k = trimmed.slice(0, eqIdx).trim();
        let v = trimmed.slice(eqIdx + 1).trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        if (!envMap.has(k)) {
          envMap.set(k, v);
        }
        if (process.env[k] === undefined) {
          process.env[k] = v;
        }
      }
    }
    return content;
  } catch (err: any) {
    console.warn(`[Config] 读取 ${envPath} 失败:`, err.message);
    return '';
  }
}

/**
 * 加载或初始化 .env 与持久化目录 DATA_DIR
 * 要求：
 * - 若设置 DATA_DIR（如 Docker /app/data），数据库与自动生成的 .env 均保存在 DATA_DIR 中，重建容器不丢失密钥
 * - 若 .env 已存在但缺少 AES_KEY / PORT，仅追加缺失字段，绝不覆盖用户已有配置（如 ADMIN_TOKEN / PASSPORT_*）
 */
export function initConfig() {
  const cwd = process.cwd();
  const rootEnvPath = path.resolve(cwd, '.env');
  const envMap = new Map<string, string>();

  // 1. 先加载工作目录 .env（允许在其中设置 DATA_DIR）
  const rootEnvContent = loadEnvFile(rootEnvPath, envMap);

  // 2. 解析持久化目录 DATA_DIR
  const rawDataDir = (process.env.DATA_DIR || '').trim();
  const dataDir = rawDataDir ? path.resolve(rawDataDir) : cwd;
  if (rawDataDir && !fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  // 3. 若 DATA_DIR 与 cwd 不同，同时加载 DATA_DIR/.env（优先级低于已有 process.env）
  const dataEnvPath = path.join(dataDir, '.env');
  const writableEnvPath = rawDataDir ? dataEnvPath : rootEnvPath;
  const writableEnvExists = fs.existsSync(writableEnvPath);
  const writableEnvContent =
    dataDir !== cwd
      ? loadEnvFile(dataEnvPath, envMap)
      : rootEnvContent;

  const linesToAppend: string[] = [];

  // 4. 检查 AES_KEY
  let aesKey = envMap.get('AES_KEY') || process.env.AES_KEY;
  if (!aesKey) {
    // 生成 32 个 hex 字符（16字节 AES-128 密钥）
    aesKey = crypto.randomBytes(16).toString('hex');
    envMap.set('AES_KEY', aesKey);
    process.env.AES_KEY = aesKey;
    linesToAppend.push(`AES_KEY=${aesKey}`);
    console.log(`[Config] 首次启动，已自动生成 32 位 Hex AES 密钥并写入 ${writableEnvPath}`);
  }

  // 5. 检查 PORT (默认 9178)
  let port = envMap.get('PORT') || process.env.PORT;
  if (!port) {
    port = '9178';
    envMap.set('PORT', port);
    process.env.PORT = port;
    linesToAppend.push(`PORT=${port}`);
  }

  if (!writableEnvExists) {
    const lines = [
      '# ========================================================',
      '# 雷神加速器智能守护服务端 (Leigod Guard Server)',
      '# 所有业务阈值与账号均保存在 SQLite 数据库中，可在 Web 面板动态修改',
      '# ========================================================',
      `PORT=${port}`,
      `AES_KEY=${aesKey}`,
      '',
      '# 可选：固定管理访问 Token（未配置 Passport 时用于面板 Token 登录；留空则自动生成并保存在 SQLite）',
      '# ADMIN_TOKEN=',
      '',
      '# 可选：MIAOMC Passport 统一认证（v1.1.0+ /api/v1/oauth/* 协议）',
      '# 配置 PASSPORT_APP_ID 与 PASSPORT_APP_SECRET 后，前端登录页将仅展示 Passport 登录',
      '# PASSPORT_APP_ID=',
      '# PASSPORT_APP_SECRET=',
      '# PASSPORT_API_BASE=https://passport.miaomc.cn/api/v1',
      '# PASSPORT_CALLBACK_URL=http://127.0.0.1:9178/api/auth/passport/callback',
      '# PASSPORT_ALLOWED_SUBJECTS=',
      '',
    ];
    fs.writeFileSync(writableEnvPath, lines.join('\n'), 'utf-8');
  } else if (linesToAppend.length > 0) {
    const needsLeadingNewline = writableEnvContent.length > 0 && !writableEnvContent.endsWith('\n');
    const suffix = `${needsLeadingNewline ? '\n' : ''}${linesToAppend.join('\n')}\n`;
    fs.appendFileSync(writableEnvPath, suffix, 'utf-8');
  }

  return {
    port: parseInt(process.env.PORT || '9178', 10),
    aesKey: process.env.AES_KEY as string,
    dataDir,
    dbPath: path.join(dataDir, 'leigod_guard.db'),
    adminToken: (process.env.ADMIN_TOKEN || process.env.MASTER_TOKEN || '').trim(),
    passport: {
      appId: (process.env.PASSPORT_APP_ID || '').trim(),
      appSecret: (process.env.PASSPORT_APP_SECRET || '').trim(),
      apiBase: (process.env.PASSPORT_API_BASE || 'https://passport.miaomc.cn/api/v1').trim(),
      callbackUrl: (process.env.PASSPORT_CALLBACK_URL || '').trim(),
      allowedSubjects: (process.env.PASSPORT_ALLOWED_SUBJECTS || '').trim(),
    },
  };
}

export const serverConfig = initConfig();
