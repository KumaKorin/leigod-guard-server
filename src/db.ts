import { createRequire } from 'node:module';
import { serverConfig } from './config.js';
import { generateRandomHex } from './crypto.js';

const require = createRequire(import.meta.url);

export interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...params: any[]): any;
    all(...params: any[]): any[];
    run(...params: any[]): { changes: number; lastInsertRowid: number | bigint };
  };
  pragma(sql: string): void;
}

const isBunRuntime =
  typeof (globalThis as any).Bun !== 'undefined' ||
  Boolean((process.versions as Record<string, string | undefined>)?.bun);

let dbInstance: SqliteDb | null = null;
let activeEngineName = 'uninitialized';

export function getSqliteEngineName(): string {
  return activeEngineName;
}

function createDatabase(dbPath: string): SqliteDb {
  // 1. 检测到 Bun 运行时 -> 自动导入原生 bun:sqlite
  if (isBunRuntime) {
    const bunSqlite = require('bun:sqlite');
    const raw = new bunSqlite.Database(dbPath);
    activeEngineName = 'bun:sqlite';
    return {
      exec(sql: string) {
        raw.exec(sql);
      },
      pragma(pragmaCmd: string) {
        raw.exec(`PRAGMA ${pragmaCmd};`);
      },
      prepare(sql: string) {
        const stmt = raw.prepare(sql);
        return {
          get(...params: any[]) {
            // bun:sqlite 查无记录时返回 null，统一规范为 undefined 以与 node:sqlite 保持一致
            const row = stmt.get(...params);
            return row === null ? undefined : row;
          },
          all(...params: any[]) {
            return stmt.all(...params);
          },
          run(...params: any[]) {
            return stmt.run(...params);
          },
        };
      },
    };
  }

  // 2. Node.js 运行时 -> 优先使用内置原生 node:sqlite (Node 22.5+ / 24+ / 26+)
  try {
    const nodeSqliteId = ['node', 'sqlite'].join(':');
    const sqliteModule = require(nodeSqliteId);
    if (sqliteModule && sqliteModule.DatabaseSync) {
      const raw = new sqliteModule.DatabaseSync(dbPath);
      activeEngineName = 'node:sqlite';
      return {
        exec(sql: string) {
          raw.exec(sql);
        },
        pragma(pragmaCmd: string) {
          raw.exec(`PRAGMA ${pragmaCmd};`);
        },
        prepare(sql: string) {
          const stmt = raw.prepare(sql);
          return {
            get(...params: any[]) {
              return stmt.get(...params);
            },
            all(...params: any[]) {
              return stmt.all(...params);
            },
            run(...params: any[]) {
              return stmt.run(...params);
            },
          };
        },
      };
    }
  } catch {
    // node:sqlite 不可用时尝试回退 better-sqlite3
  }

  // 3. 旧版 Node 回退到 better-sqlite3（动态拼接模块名，避免 Bun 单文件编译时尝试打包原生 .node 扩展）
  try {
    const fallbackPkg = ['better', 'sqlite3'].join('-');
    const BetterSqlite = require(fallbackPkg);
    activeEngineName = 'better-sqlite3';
    return new BetterSqlite(dbPath);
  } catch (err: any) {
    throw new Error(`无法初始化 SQLite 数据库引擎: node:sqlite 与 better-sqlite3 均不可用 (${err.message})`);
  }
}

export function getDb(): SqliteDb {
  if (!dbInstance) {
    dbInstance = createDatabase(serverConfig.dbPath);
    dbInstance.pragma('journal_mode = WAL');
    initTables(dbInstance);
  }
  return dbInstance;
}

function initTables(db: any) {
  // 1. 系统设置表 (单键值对)
  db.exec(`
    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // 2. 账号表 (支持多账号、AES加密存储密码、多种模式)
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL,
      phone_encrypted TEXT NOT NULL,
      password_encrypted TEXT DEFAULT '',
      account_token TEXT DEFAULT '',
      token_expiry TEXT DEFAULT '',
      mode TEXT NOT NULL DEFAULT 'guard', -- guard(守卫模式自动暂停), pause_only(仅手动/API暂停), disabled(禁用)
      status TEXT DEFAULT 'unknown',       -- accelerating(加速中), paused(已暂停), error(错误)
      recover_time TEXT DEFAULT '',
      pause_surplus_seconds INTEGER DEFAULT 0,
      last_checked_at TEXT DEFAULT '',
      last_notified_hour INTEGER DEFAULT 0,
      error_message TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // 3. Webhook 交互操作临时 Token 表
  db.exec(`
    CREATE TABLE IF NOT EXISTS action_tokens (
      token TEXT PRIMARY KEY,
      account_id INTEGER,
      expires_at INTEGER NOT NULL,
      used INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);

  // 4. 操作与监控日志表
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER,
      event TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  // 5. MIAOMC Passport 服务端会话表 (仅向浏览器下发随机不透明 Session ID，introspect_token AES 加密落库)
  db.exec(`
    CREATE TABLE IF NOT EXISTS passport_sessions (
      session_hash TEXT PRIMARY KEY,
      introspect_token_encrypted TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      subject_type TEXT NOT NULL,
      subject_name TEXT NOT NULL,
      required_data_json TEXT DEFAULT '',
      last_verified_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // 迁移新增字段（差分与告警去重，若已存在自动忽略）
  const columnsToAdd = [
    'ALTER TABLE accounts ADD COLUMN consecutive_fails INTEGER DEFAULT 0',
    'ALTER TABLE accounts ADD COLUMN last_fail_notified INTEGER DEFAULT 0',
    'ALTER TABLE accounts ADD COLUMN token_expired_notified INTEGER DEFAULT 0',
    'ALTER TABLE accounts ADD COLUMN last_notified_minute INTEGER DEFAULT 0',
  ];
  for (const sql of columnsToAdd) {
    try {
      db.exec(sql);
    } catch {
      // 忽略已存在列错误
    }
  }

  // 写入默认设置（若不存在）
  const defaultSettings: Record<string, string> = {
    active_interval_minutes: '10',  // 加速中轮询间隔（分钟）
    idle_interval_minutes: '30',    // 未加速/已暂停轮询间隔（分钟）
    ladder_start_minutes: '120',    // 阶梯预警起始时间（分钟，默认 120 分钟）
    force_pause_minutes: '480',     // 强制暂停阈值（分钟，默认 480 分钟）
    ladder_start_hours: '2',        // 兼容旧版配置（小时）
    force_pause_hours: '8',         // 兼容旧版配置（小时）
    max_fail_count: '3',            // 连续检测失败阈值（次，达到后触发 Webhook）
    external_url: '',               // 服务对外访问根地址 (如 http://192.168.1.1:9178)
    webhook_url: '',
    webhook_secret: '',
    webhook_template: '',           // 自定义 Webhook Body 模板 (JSON 格式，支持 {{title}}, {{content}}, {{actionUrl}} 等占位符)
    webhook_headers: '',            // 自定义 Webhook 请求头 (JSON 格式)
    hmac_secret: generateRandomHex(16), // 自动生成默认的 32 位 Hex 本地鉴权密钥
    master_token: serverConfig.adminToken || generateRandomHex(16), // Token 登录凭证（支持 ADMIN_TOKEN 覆盖）
    passport_enabled: '0',          // 面板配置是否启用 MIAOMC Passport
    passport_app_id: '',            // MIAOMC Passport App ID (UUID)
    passport_app_secret_encrypted: '', // AES-128-GCM 加密保存的 App Secret
    passport_api_base: 'https://passport.miaomc.cn/api/v1',
    passport_callback_url: '',      // 自定义回调地址（留空则自动推导）
    passport_allowed_subjects: '',  // 允许登录的 subject_id 白名单（逗号分隔，留空不限制）
    delayed_until: '0',             // 延时截止时间戳（毫秒）
    delay_reason: '',
  };

  const getStmt = db.prepare('SELECT value FROM system_settings WHERE key = ?');
  const insertStmt = db.prepare('INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)');

  for (const [key, value] of Object.entries(defaultSettings)) {
    const existing = getStmt.get(key);
    if (!existing) {
      insertStmt.run(key, value, new Date().toISOString());
    }
  }

  // 兼容旧数据库：若 master_token 为空，补发随机 Token
  const currentMasterToken = getStmt.get('master_token') as { value: string } | undefined;
  if (!currentMasterToken || !currentMasterToken.value) {
    db.prepare(`
      INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run('master_token', serverConfig.adminToken || generateRandomHex(16), new Date().toISOString());
  }
}

// 辅助函数：读写系统设置
export function getSetting(key: string, defaultValue = ''): string {
  const db = getDb();
  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : defaultValue;
}

export function setSetting(key: string, value: string) {
  const db = getDb();
  db.prepare(`
    INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, value, new Date().toISOString());
}

export function getAllSettings(): Record<string, string> {
  const db = getDb();
  const rows = db.prepare('SELECT key, value FROM system_settings').all() as Array<{ key: string; value: string }>;
  const map: Record<string, string> = {};
  for (const r of rows) {
    map[r.key] = r.value;
  }
  return map;
}

export function getEffectiveMasterToken(): string {
  return serverConfig.adminToken || getSetting('master_token', '');
}

export function addAuditLog(event: string, message: string, accountId?: number) {
  const db = getDb();
  db.prepare('INSERT INTO audit_logs (account_id, event, message, created_at) VALUES (?, ?, ?, ?)').run(
    accountId ?? null,
    event,
    message,
    new Date().toISOString()
  );
}
