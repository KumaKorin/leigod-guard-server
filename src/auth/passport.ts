import crypto from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { MIAOMCPassport, type IntrospectRequiredData } from '@miaomc/passport-node-sdk';
import { serverConfig } from '../config.js';
import { addAuditLog, getDb, getSetting } from '../db.js';
import { decryptText, encryptText, generateRandomHex } from '../crypto.js';

export const SESSION_COOKIE_NAME = 'leigod_session';
export const DEFAULT_PASSPORT_API_BASE = 'https://passport.miaomc.cn/api/v1';
export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VERIFY_CACHE_MS = 180_000; // 3 分钟短缓存，兼顾吊销感知与限流保护
const TRANSIENT_GRACE_MS = 15 * 60_000; // 仅针对 429/5xx/网络抖动的短暂降级窗口

export interface EffectivePassportConfig {
  source: 'env' | 'db';
  enabled: boolean;
  appId: string;
  appSecret: string;
  apiBase: string;
  callbackUrl: string;
  allowedSubjects: string[];
}

export interface PassportSessionUser {
  subjectId: string;
  subjectType: string;
  subjectName: string;
}

export interface PassportSessionRow {
  session_hash: string;
  introspect_token_encrypted: string;
  subject_id: string;
  subject_type: string;
  subject_name: string;
  required_data_json: string;
  last_verified_at: number;
  expires_at: number;
  created_at: string;
  updated_at: string;
}

export interface VerifySessionResult {
  valid: boolean;
  user?: PassportSessionUser;
  reason?: string;
}

let cachedClientKey = '';
let cachedClient: MIAOMCPassport | null = null;

const inFlightVerifications = new Map<string, Promise<VerifySessionResult>>();
const inFlightRotations = new Map<string, Promise<void>>();

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function parseCookies(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawValue = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawValue);
    } catch {
      result[key] = rawValue;
    }
  }
  return result;
}

export function buildSessionCookie(
  value: string,
  options: { maxAgeSeconds: number; secure: boolean }
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`,
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function isSecureRequest(request: FastifyRequest): boolean {
  const forwardedProto = request.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string' && forwardedProto.trim()) {
    const first = forwardedProto.split(',')[0].trim().toLowerCase();
    return first === 'https';
  }
  return request.protocol === 'https';
}

export function parseAllowedSubjects(raw: string): string[] {
  if (!raw) return [];
  const items = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return Array.from(new Set(items));
}

export function normalizeCallbackUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    }
    return parsed.toString();
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

export function getEffectivePassportConfig(): EffectivePassportConfig {
  if (serverConfig.passport.appId && serverConfig.passport.appSecret) {
    const appId = serverConfig.passport.appId;
    const appSecret = serverConfig.passport.appSecret;
    const apiBase = (serverConfig.passport.apiBase || DEFAULT_PASSPORT_API_BASE).replace(/\/+$/, '');
    const rawCallback = serverConfig.passport.callbackUrl || getSetting('passport_callback_url', '').trim();
    const rawAllowed = serverConfig.passport.allowedSubjects || getSetting('passport_allowed_subjects', '');

    return {
      source: 'env',
      enabled: UUID_REGEX.test(appId),
      appId,
      appSecret,
      apiBase,
      callbackUrl: normalizeCallbackUrl(rawCallback),
      allowedSubjects: parseAllowedSubjects(rawAllowed),
    };
  }

  const appId = getSetting('passport_app_id', '').trim();
  const secretEnc = getSetting('passport_app_secret_encrypted', '');
  const appSecret = decryptText(secretEnc).trim();
  const dbEnabled = getSetting('passport_enabled', '0') === '1';
  const apiBase = (getSetting('passport_api_base', DEFAULT_PASSPORT_API_BASE).trim() || DEFAULT_PASSPORT_API_BASE).replace(/\/+$/, '');
  const callbackUrl = normalizeCallbackUrl(getSetting('passport_callback_url', '').trim());
  const allowedSubjects = parseAllowedSubjects(getSetting('passport_allowed_subjects', ''));

  return {
    source: 'db',
    enabled: dbEnabled && UUID_REGEX.test(appId) && appSecret.length > 0,
    appId,
    appSecret,
    apiBase,
    callbackUrl,
    allowedSubjects,
  };
}

export function resolveSuggestedCallbackUrl(request: FastifyRequest): string {
  const externalUrl = getSetting('external_url', '').trim();
  if (externalUrl) {
    return normalizeCallbackUrl(`${externalUrl.replace(/\/+$/, '')}/api/auth/passport/callback`);
  }

  const forwardedProto = request.headers['x-forwarded-proto'];
  const proto =
    typeof forwardedProto === 'string' && forwardedProto.trim()
      ? forwardedProto.split(',')[0].trim().toLowerCase()
      : request.protocol || 'http';

  const forwardedHost = request.headers['x-forwarded-host'];
  const host =
    typeof forwardedHost === 'string' && forwardedHost.trim()
      ? forwardedHost.split(',')[0].trim()
      : request.headers.host || `127.0.0.1:${serverConfig.port}`;

  return normalizeCallbackUrl(`${proto}://${host}/api/auth/passport/callback`);
}

export function resolveCallbackUrl(request: FastifyRequest): string {
  const cfg = getEffectivePassportConfig();
  if (cfg.callbackUrl) {
    return cfg.callbackUrl;
  }
  return resolveSuggestedCallbackUrl(request);
}

export function resetPassportClientCache() {
  cachedClientKey = '';
  cachedClient = null;
}

function getPassportClient(cfg: EffectivePassportConfig): MIAOMCPassport {
  const key = `${cfg.appId}|${cfg.appSecret}|${cfg.apiBase}`;
  if (!cachedClient || cachedClientKey !== key) {
    cachedClient = new MIAOMCPassport({
      appId: cfg.appId,
      appSecret: cfg.appSecret,
      baseUrl: cfg.apiBase,
    });
    cachedClientKey = key;
  }
  return cachedClient;
}

export interface PassportErrorInfo {
  httpStatus?: number;
  apiCode?: number;
  message: string;
  requestId?: string;
  retryAfter?: string;
  isRevokedOrInvalid: boolean;
  isRateLimited: boolean;
}

export function extractPassportError(err: any): PassportErrorInfo {
  const httpStatus = typeof err?.response?.status === 'number' ? err.response.status : undefined;
  const apiCode = typeof err?.response?.data?.code === 'number' ? err.response.data.code : undefined;
  const message =
    err?.response?.data?.message ||
    err?.message ||
    'Passport 服务通信失败';
  const headers = err?.response?.headers || {};
  const requestId = headers['x-miaomc-passport-request']
    ? String(headers['x-miaomc-passport-request'])
    : undefined;
  const retryAfter = headers['retry-after'] ? String(headers['retry-after']) : undefined;

  const statusCode = httpStatus ?? apiCode;
  const isRevokedOrInvalid =
    statusCode !== undefined && [400, 401, 403, 404, 410].includes(statusCode);
  const isRateLimited = httpStatus === 429;

  return {
    httpStatus,
    apiCode,
    message,
    requestId,
    retryAfter,
    isRevokedOrInvalid,
    isRateLimited,
  };
}

function formatPassportErrorLog(prefix: string, info: PassportErrorInfo): string {
  const parts = [prefix];
  if (info.httpStatus) parts.push(`HTTP ${info.httpStatus}`);
  if (info.apiCode && info.apiCode !== info.httpStatus) parts.push(`code=${info.apiCode}`);
  parts.push(info.message);
  if (info.retryAfter) parts.push(`retry-after=${info.retryAfter}`);
  if (info.requestId) parts.push(`reqId=${info.requestId}`);
  return parts.join(' | ');
}

export async function startPassportLogin(request: FastifyRequest): Promise<{
  redirectUrl: string;
  ticket: string;
  callbackUrl: string;
}> {
  const cfg = getEffectivePassportConfig();
  if (!cfg.enabled) {
    const err = new Error('MIAOMC Passport 未配置或未启用') as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }

  const callbackUrl = resolveCallbackUrl(request);
  const client = getPassportClient(cfg);

  try {
    const res = await client.generateTicket(callbackUrl);
    if (!res.status || !res.data?.redirect_to || !res.data?.ticket) {
      throw new Error(res.message || 'Passport 未返回有效的授权跳转地址');
    }
    return {
      redirectUrl: res.data.redirect_to,
      ticket: res.data.ticket,
      callbackUrl,
    };
  } catch (err: any) {
    const info = extractPassportError(err);
    console.warn(`[Passport] ${formatPassportErrorLog('generateTicket 失败', info)}`);
    const wrapped = new Error(`发起 Passport 登录失败: ${info.message}`) as Error & {
      statusCode?: number;
    };
    wrapped.statusCode = 502;
    throw wrapped;
  }
}

export async function completePassportCallback(ticket: string): Promise<{
  sessionId: string;
  maxAgeSeconds: number;
  user: PassportSessionUser;
}> {
  const cfg = getEffectivePassportConfig();
  if (!cfg.enabled) {
    throw new Error('MIAOMC Passport 未配置或未启用');
  }

  const cleanTicket = ticket.trim();
  if (!cleanTicket || cleanTicket.length > 256) {
    throw new Error('无效的 passport-ticket 票据');
  }

  const client = getPassportClient(cfg);

  // Step A: 用 ticket 兑换 introspect_token
  let introspectToken = '';
  try {
    const redeemRes = await client.redeemTicket(cleanTicket);
    if (!redeemRes.status || !redeemRes.data?.introspect_token) {
      throw new Error(redeemRes.message || '票据兑换失败');
    }
    introspectToken = redeemRes.data.introspect_token;
  } catch (err: any) {
    const info = extractPassportError(err);
    console.warn(`[Passport] ${formatPassportErrorLog('redeemTicket 失败', info)}`);
    throw new Error(`票据兑换失败: ${info.message}`);
  }

  // Step B: 校验 introspect_token 并获取主体信息
  let introspectData: {
    subject_id: string;
    subject_type: string;
    subject_name: string;
    meta_data?: { expired_at?: number };
  };
  let requiredData: IntrospectRequiredData | null = null;
  try {
    const introspectRes = await client.redeemIntrospect(introspectToken);
    if (!introspectRes.status || !introspectRes.data?.introspect_data) {
      throw new Error(introspectRes.message || '身份校验失败');
    }
    introspectData = introspectRes.data.introspect_data;
    requiredData = introspectRes.data.required_data ?? null;
  } catch (err: any) {
    const info = extractPassportError(err);
    console.warn(`[Passport] ${formatPassportErrorLog('redeemIntrospect 失败', info)}`);
    throw new Error(`身份校验失败: ${info.message}`);
  }

  const user: PassportSessionUser = {
    subjectId: introspectData.subject_id,
    subjectType: introspectData.subject_type,
    subjectName: introspectData.subject_name,
  };

  // Step C: 检查白名单
  if (cfg.allowedSubjects.length > 0 && !cfg.allowedSubjects.includes(user.subjectId)) {
    addAuditLog(
      'passport_login_denied',
      `拒绝未在白名单内的 Passport 主体登录: ${user.subjectName} (${user.subjectId})`
    );
    const err = new Error(
      `当前账号（${user.subjectName}）无权访问此面板，请联系管理员将 Subject ID (${user.subjectId}) 加入白名单`
    ) as Error & { code?: string; subjectId?: string };
    err.code = 'SUBJECT_NOT_ALLOWED';
    err.subjectId = user.subjectId;
    throw err;
  }

  // Step D: 创建本地不透明会话并将 introspect_token AES-128-GCM 加密落库
  const sessionId = generateRandomHex(32);
  const sessionHash = sha256Hex(sessionId);
  const tokenEncrypted = encryptText(introspectToken);
  const nowMs = Date.now();
  const expiresAtMs = introspectData.meta_data?.expired_at
    ? introspectData.meta_data.expired_at * 1000
    : nowMs + 7 * 24 * 3600 * 1000;
  const maxAgeSeconds = Math.max(60, Math.floor((expiresAtMs - nowMs) / 1000));
  const nowIso = new Date(nowMs).toISOString();

  const db = getDb();
  // 顺带清理已过期会话
  db.prepare('DELETE FROM passport_sessions WHERE expires_at < ?').run(nowMs);
  db.prepare(`
    INSERT INTO passport_sessions (
      session_hash,
      introspect_token_encrypted,
      subject_id,
      subject_type,
      subject_name,
      required_data_json,
      last_verified_at,
      expires_at,
      created_at,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    sessionHash,
    tokenEncrypted,
    user.subjectId,
    user.subjectType,
    user.subjectName,
    requiredData ? JSON.stringify(requiredData) : '',
    nowMs,
    expiresAtMs,
    nowIso,
    nowIso
  );

  addAuditLog(
    'passport_login',
    `MIAOMC Passport 登录成功: ${user.subjectName} (${user.subjectType} / ${user.subjectId})`
  );

  return { sessionId, maxAgeSeconds, user };
}

function deleteSessionByHash(sessionHash: string): boolean {
  const db = getDb();
  const res = db.prepare('DELETE FROM passport_sessions WHERE session_hash = ?').run(sessionHash);
  return Number(res.changes) > 0;
}

export function deletePassportSession(sessionId: string): boolean {
  if (!sessionId) return false;
  return deleteSessionByHash(sha256Hex(sessionId));
}

export function clearAllPassportSessions(): void {
  const db = getDb();
  db.prepare('DELETE FROM passport_sessions').run();
}

async function rotateSessionToken(
  sessionHash: string,
  currentIntrospectToken: string,
  client: MIAOMCPassport
): Promise<void> {
  const existing = inFlightRotations.get(sessionHash);
  if (existing) {
    return existing;
  }

  const task = (async () => {
    try {
      const rotateRes = await client.rotateIntrospect(currentIntrospectToken);
      const newToken = rotateRes.data?.introspect_token;
      if (!rotateRes.status || !newToken) {
        console.warn(`[Passport] rotateIntrospect 未返回新 Token: ${rotateRes.message}`);
        return;
      }

      const db = getDb();
      const row = db
        .prepare('SELECT session_hash, subject_name FROM passport_sessions WHERE session_hash = ?')
        .get(sessionHash) as { session_hash: string; subject_name: string } | undefined;

      if (!row) {
        return;
      }

      const nowIso = new Date().toISOString();
      db.prepare(`
        UPDATE passport_sessions
        SET introspect_token_encrypted = ?, updated_at = ?
        WHERE session_hash = ?
      `).run(encryptText(newToken), nowIso, sessionHash);

      addAuditLog('passport_token_rotated', `已自动轮换 Passport 会话令牌: ${row.subject_name}`);
    } catch (err: any) {
      const info = extractPassportError(err);
      console.warn(`[Passport] ${formatPassportErrorLog('rotateIntrospect 失败', info)}`);
    } finally {
      inFlightRotations.delete(sessionHash);
    }
  })();

  inFlightRotations.set(sessionHash, task);
  return task;
}

export async function verifyPassportSession(sessionId: string): Promise<VerifySessionResult> {
  if (!sessionId) {
    return { valid: false, reason: 'missing_session' };
  }

  const sessionHash = sha256Hex(sessionId);
  const cfg = getEffectivePassportConfig();
  if (!cfg.enabled) {
    deleteSessionByHash(sessionHash);
    return { valid: false, reason: 'passport_disabled' };
  }

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM passport_sessions WHERE session_hash = ?')
    .get(sessionHash) as PassportSessionRow | undefined;

  if (!row) {
    return { valid: false, reason: 'session_not_found' };
  }

  const nowMs = Date.now();
  if (nowMs >= row.expires_at) {
    deleteSessionByHash(sessionHash);
    return { valid: false, reason: 'session_expired' };
  }

  // 解密失败 -> Fail-Closed
  const introspectToken = decryptText(row.introspect_token_encrypted).trim();
  if (!introspectToken) {
    deleteSessionByHash(sessionHash);
    return { valid: false, reason: 'token_decrypt_failed' };
  }

  // 白名单变更后实时拦截
  if (cfg.allowedSubjects.length > 0 && !cfg.allowedSubjects.includes(row.subject_id)) {
    deleteSessionByHash(sessionHash);
    return { valid: false, reason: 'subject_not_allowed' };
  }

  const cachedUser: PassportSessionUser = {
    subjectId: row.subject_id,
    subjectType: row.subject_type,
    subjectName: row.subject_name,
  };

  // 短缓存命中（3 分钟内免回源校验）
  if (nowMs - row.last_verified_at < VERIFY_CACHE_MS) {
    return { valid: true, user: cachedUser };
  }

  // 并发去重回源校验
  const inFlight = inFlightVerifications.get(sessionHash);
  if (inFlight) {
    return inFlight;
  }

  const client = getPassportClient(cfg);
  const verifyPromise = (async (): Promise<VerifySessionResult> => {
    try {
      const res = await client.redeemIntrospect(introspectToken);
      if (!res.status || !res.data?.introspect_data) {
        deleteSessionByHash(sessionHash);
        return { valid: false, reason: res.message || 'introspect_invalid' };
      }

      const data = res.data.introspect_data;

      // 主体一致性核验
      if (data.subject_id !== row.subject_id) {
        console.warn(
          `[Passport] 主体一致性校验失败: 本地=${row.subject_id}, 远端=${data.subject_id}`
        );
        deleteSessionByHash(sessionHash);
        return { valid: false, reason: 'subject_mismatch' };
      }

      const verifiedNowMs = Date.now();
      const updatedExpiresAt = data.meta_data?.expired_at
        ? data.meta_data.expired_at * 1000
        : row.expires_at;
      const updatedRequiredJson =
        res.data.required_data !== undefined
          ? (res.data.required_data ? JSON.stringify(res.data.required_data) : '')
          : row.required_data_json;

      db.prepare(`
        UPDATE passport_sessions
        SET subject_name = ?,
            required_data_json = ?,
            last_verified_at = ?,
            expires_at = ?,
            updated_at = ?
        WHERE session_hash = ?
      `).run(
        data.subject_name,
        updatedRequiredJson,
        verifiedNowMs,
        updatedExpiresAt,
        new Date(verifiedNowMs).toISOString(),
        sessionHash
      );

      // 临近过期时触发加锁静默轮换
      if (data.need_rotate === true) {
        await rotateSessionToken(sessionHash, introspectToken, client);
      }

      return {
        valid: true,
        user: {
          subjectId: data.subject_id,
          subjectType: data.subject_type,
          subjectName: data.subject_name,
        },
      };
    } catch (err: any) {
      const info = extractPassportError(err);
      if (info.isRevokedOrInvalid) {
        console.warn(`[Passport] ${formatPassportErrorLog('会话已被吊销或失效 (Fail-Closed)', info)}`);
        deleteSessionByHash(sessionHash);
        return { valid: false, reason: info.message };
      }

      // 429 或 5xx / 网络抖动时在短暂宽限期内降级放行，避免误踢在线用户
      console.warn(`[Passport] ${formatPassportErrorLog('会话远端校验暂不可用', info)}`);
      if (Date.now() - row.last_verified_at < TRANSIENT_GRACE_MS && Date.now() < row.expires_at) {
        return { valid: true, user: cachedUser };
      }
      return { valid: false, reason: info.message };
    } finally {
      inFlightVerifications.delete(sessionHash);
    }
  })();

  inFlightVerifications.set(sessionHash, verifyPromise);
  return verifyPromise;
}
