import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ENV_PATH = path.resolve(process.cwd(), '.env');

/**
 * 加载或初始化 .env
 * 要求：.env 只保留初始必要选项，启动时如果不存在 AES_KEY，自动生成 32 个 hex 字符（16字节）写入 .env
 */
export function initConfig() {
  let envContent = '';
  const envMap = new Map<string, string>();

  if (fs.existsSync(ENV_PATH)) {
    try {
      envContent = fs.readFileSync(ENV_PATH, 'utf-8');
      const lines = envContent.split('\n');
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
          envMap.set(k, v);
          process.env[k] = v;
        }
      }
    } catch (err: any) {
      console.warn(`[Config] 读取 .env 失败:`, err.message);
    }
  }

  let modified = false;

  // 1. 检查 AES_KEY
  let aesKey = envMap.get('AES_KEY') || process.env.AES_KEY;
  if (!aesKey) {
    // 生成 32 个 hex 字符（16字节 AES-128 密钥）
    aesKey = crypto.randomBytes(16).toString('hex');
    envMap.set('AES_KEY', aesKey);
    process.env.AES_KEY = aesKey;
    modified = true;
    console.log(`[Config] 首次启动，已自动生成 32 位 Hex AES 密钥并写入 .env`);
  }

  // 2. 检查 PORT (默认 9178)
  let port = envMap.get('PORT') || process.env.PORT;
  if (!port) {
    port = '9178';
    envMap.set('PORT', port);
    process.env.PORT = port;
    modified = true;
  }

  if (modified) {
    const lines = [
      '# ========================================================',
      '# 雷神加速器智能守护服务端 (Leigod Guard Server)',
      '# 所有业务阈值与账号均保存在 SQLite 数据库中，可在 Web 面板动态修改',
      '# ========================================================',
      `PORT=${port}`,
      `AES_KEY=${aesKey}`,
      '',
    ];
    fs.writeFileSync(ENV_PATH, lines.join('\n'), 'utf-8');
  }

  return {
    port: parseInt(process.env.PORT || '9178', 10),
    aesKey: process.env.AES_KEY as string,
    dbPath: path.resolve(process.cwd(), 'leigod_guard.db'),
  };
}

export const serverConfig = initConfig();
