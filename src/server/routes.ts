import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { getDb, getSetting, setSetting, getAllSettings, addAuditLog } from '../db.js';
import {
  hashPassword,
  generateRandomHex,
  verifyHmac,
  encryptText,
  decryptText,
} from '../crypto.js';
import { getSchedulerState, runInspectionCycle, wakeScheduler } from '../scheduler.js';
import { executePause, executeRecover, fetchTimeLog, loginWithPassword, sendSmsCode, loginWithSms } from '../leigod/api.js';
import type { LeigodAccountRow } from '../leigod/types.js';

// 中间件：校验面板登录态 Token
function requireAuth(request: FastifyRequest, reply: FastifyReply, done: (err?: Error) => void) {
  const authHeader = request.headers.authorization;
  const masterToken = getSetting('master_token', '');

  if (!masterToken) {
    reply.status(401).send({ error: '系统尚未初始化' });
    return;
  }

  const token = authHeader?.replace(/^Bearer\s+/i, '') || (request.query as any)?.token;
  if (!token || token !== masterToken) {
    reply.status(401).send({ error: '未授权或登录已过期' });
    return;
  }

  done();
}

export async function registerRoutes(fastify: FastifyInstance) {
  // 1. 系统初始化状态查询
  fastify.get('/api/status', async () => {
    const masterPasswordHash = getSetting('master_password_hash', '');
    const isInitialized = Boolean(masterPasswordHash);
    const loopState = getSchedulerState();
    const delayedUntil = parseInt(getSetting('delayed_until', '0'), 10);
    const now = Date.now();

    return {
      initialized: isInitialized,
      isDelaying: delayedUntil > now,
      delayRemainingMinutes: delayedUntil > now ? Math.ceil((delayedUntil - now) / 60000) : 0,
      loopState,
    };
  });

  // 1.1 轮询与后台主循环实时状态查询
  fastify.get('/api/status/loop', async () => {
    return getSchedulerState();
  });

  // 2. 首次启动初始化密码
  fastify.post('/api/setup', async (request: FastifyRequest<{ Body: { password?: string } }>, reply) => {
    const existing = getSetting('master_password_hash', '');
    if (existing) {
      return reply.status(400).send({ error: '系统已完成初始化，不能重复设置' });
    }

    const { password } = request.body || {};
    if (!password || password.length < 6) {
      return reply.status(400).send({ error: '密码长度至少需 6 位' });
    }

    const salt = generateRandomHex(16);
    const hash = hashPassword(password, salt);
    const masterToken = generateRandomHex(16); // 32 位 Hex

    setSetting('master_password_hash', hash);
    setSetting('master_password_salt', salt);
    setSetting('master_token', masterToken);

    addAuditLog('setup', '系统完成首次管理密码初始化');

    return { success: true, token: masterToken };
  });

  // 3. 登录面板
  fastify.post('/api/login', async (request: FastifyRequest<{ Body: { password?: string } }>, reply) => {
    const { password } = request.body || {};
    const masterPasswordHash = getSetting('master_password_hash', '');
    const salt = getSetting('master_password_salt', '');
    const masterToken = getSetting('master_token', '');

    if (!masterPasswordHash) {
      return reply.status(400).send({ error: '系统未初始化，请先设置密码' });
    }

    // 支持输入密码 或 直接输入 master_token 登录
    const inputHash = hashPassword(password || '', salt);
    if (inputHash === masterPasswordHash || password === masterToken) {
      return { success: true, token: masterToken };
    }

    return reply.status(401).send({ error: '密码错误' });
  });

  // 4. 获取所有配置项 (需要登录)
  fastify.get('/api/config', { preHandler: requireAuth }, async () => {
    const all = getAllSettings();
    const ladderStartMin = parseInt(all.ladder_start_minutes || '', 10) || Math.round(parseFloat(all.ladder_start_hours || '2') * 60);
    const forcePauseMin = parseInt(all.force_pause_minutes || '', 10) || Math.round(parseFloat(all.force_pause_hours || '8') * 60);

    return {
      active_interval_minutes: parseInt(all.active_interval_minutes || '10', 10),
      idle_interval_minutes: parseInt(all.idle_interval_minutes || '30', 10),
      ladder_start_minutes: ladderStartMin,
      force_pause_minutes: forcePauseMin,
      ladder_start_hours: Math.round(ladderStartMin / 60),
      force_pause_hours: parseFloat((forcePauseMin / 60).toFixed(1)),
      max_fail_count: parseInt(all.max_fail_count || '3', 10),
      external_url: all.external_url || '',
      webhook_url: all.webhook_url || '',
      webhook_secret: all.webhook_secret || '',
      webhook_template: all.webhook_template || '',
      webhook_headers: all.webhook_headers || '',
      hmac_secret: all.hmac_secret || '',
      delayed_until: parseInt(all.delayed_until || '0', 10),
      delay_reason: all.delay_reason || '',
    };
  });

  // 5. 更新配置项 (需要登录)
  fastify.post('/api/config', { preHandler: requireAuth }, async (request: FastifyRequest<{ Body: Record<string, any> }>) => {
    const body = request.body || {};
    const allowedKeys = [
      'active_interval_minutes',
      'idle_interval_minutes',
      'ladder_start_minutes',
      'force_pause_minutes',
      'ladder_start_hours',
      'force_pause_hours',
      'max_fail_count',
      'external_url',
      'webhook_url',
      'webhook_secret',
      'webhook_template',
      'webhook_headers',
      'hmac_secret',
    ];

    for (const key of allowedKeys) {
      if (body[key] !== undefined) {
        setSetting(key, String(body[key]));
      }
    }

    // 修改管理密码
    if (body.new_password) {
      const salt = generateRandomHex(16);
      const hash = hashPassword(body.new_password, salt);
      const newToken = generateRandomHex(16);
      setSetting('master_password_hash', hash);
      setSetting('master_password_salt', salt);
      setSetting('master_token', newToken);
      return { success: true, newToken };
    }

    addAuditLog('config_updated', '用户更新了系统配置');
    return { success: true };
  });

  // 5.1 测试发送 Webhook
  fastify.post('/api/webhook/test', { preHandler: requireAuth }, async () => {
    const { sendWebhookNotification } = await import('../notify.js');
    const res = await sendWebhookNotification({
      event: 'test',
      accountId: 1,
      accountLabel: '测试账号',
      title: '雷神守护 Webhook 测试推送',
      content: '这是一条来自雷神守护控制面板的测试消息。如果你看到了本条消息，说明 Webhook 配置与 Body 模板工作完全正常！',
      data: {
        elapsedMinutes: 150,
        elapsedHours: 2.5,
        surplusHours: 9044.7,
      },
    });
    return res;
  });

  // 6. 获取账号列表 (需要登录)
  fastify.get('/api/accounts', { preHandler: requireAuth }, async () => {
    const db = getDb();
    const rows = db.prepare('SELECT * FROM accounts ORDER BY id ASC').all() as LeigodAccountRow[];

    return rows.map((r) => {
      const phone = decryptText(r.phone_encrypted);
      const maskedPhone = phone ? phone.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2') : '';
      return {
        id: r.id,
        label: r.label,
        phone: maskedPhone,
        hasPassword: Boolean(r.password_encrypted),
        token: r.account_token ? `${r.account_token.slice(0, 8)}...${r.account_token.slice(-6)}` : '',
        tokenExpiry: r.token_expiry,
        mode: r.mode,
        status: r.status,
        recoverTime: r.recover_time,
        pauseSurplusSeconds: r.pause_surplus_seconds,
        surplusHours: (r.pause_surplus_seconds / 3600).toFixed(1),
        lastCheckedAt: r.last_checked_at,
        errorMessage: r.error_message,
      };
    });
  });

  // 7. 添加或更新账号 (需要登录)
  fastify.post('/api/accounts', { preHandler: requireAuth }, async (request: FastifyRequest<{ Body: any }>, reply) => {
    const db = getDb();
    const { id, label, phone, password, token, mode } = (request.body as any) || {};

    if (!label) {
      return reply.status(400).send({ error: '账号标签不能为空' });
    }

    const phoneEnc = phone ? encryptText(phone) : '';
    const passEnc = password ? encryptText(password) : '';
    const accMode = ['guard', 'pause_only', 'disabled'].includes(mode) ? mode : 'guard';

    if (id) {
      // 更新
      const existing = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as LeigodAccountRow;
      if (!existing) return reply.status(404).send({ error: '账号不存在' });

      let surplusSeconds = existing.pause_surplus_seconds || 0;
      let status = existing.status || 'paused';
      let recoverTime = existing.recover_time || '';
      const effectiveToken = token || existing.account_token;

      if (effectiveToken && surplusSeconds === 0) {
        try {
          const timeLog = await fetchTimeLog(effectiveToken);
          surplusSeconds = timeLog.pauseSurplusSeconds;
          status = timeLog.isAccelerating ? 'accelerating' : 'paused';
          recoverTime = timeLog.recoverTime || '';
        } catch (e) {
          // ignore
        }
      }

      db.prepare(`
        UPDATE accounts SET
          label = ?,
          phone_encrypted = CASE WHEN ? != '' THEN ? ELSE phone_encrypted END,
          password_encrypted = CASE WHEN ? != '' THEN ? ELSE password_encrypted END,
          account_token = CASE WHEN ? != '' THEN ? ELSE account_token END,
          mode = ?,
          status = CASE WHEN ? != 0 THEN ? ELSE status END,
          recover_time = CASE WHEN ? != '' THEN ? ELSE recover_time END,
          pause_surplus_seconds = CASE WHEN ? != 0 THEN ? ELSE pause_surplus_seconds END,
          updated_at = ?
        WHERE id = ?
      `).run(
        label,
        phoneEnc, phoneEnc,
        passEnc, passEnc,
        token || '', token || '',
        accMode,
        surplusSeconds, status,
        recoverTime, recoverTime,
        surplusSeconds, surplusSeconds,
        new Date().toISOString(),
        id
      );

      addAuditLog('account_updated', `更新账号: ${label}`, id);
    } else {
      // 新增
      let surplusSeconds = 0;
      let status = 'paused';
      let recoverTime = '';

      if (token) {
        try {
          const timeLog = await fetchTimeLog(token);
          surplusSeconds = timeLog.pauseSurplusSeconds;
          status = timeLog.isAccelerating ? 'accelerating' : 'paused';
          recoverTime = timeLog.recoverTime || '';
        } catch (e) {
          // ignore
        }
      }

      db.prepare(`
        INSERT INTO accounts (label, phone_encrypted, password_encrypted, account_token, mode, status, recover_time, pause_surplus_seconds, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        label,
        phoneEnc,
        passEnc,
        token || '',
        accMode,
        status,
        recoverTime,
        surplusSeconds,
        new Date().toISOString(),
        new Date().toISOString()
      );

      addAuditLog('account_created', `新增账号: ${label}`);
    }

    return { success: true };
  });

  // 8. 删除账号 (需要登录)
  fastify.delete('/api/accounts/:id', { preHandler: requireAuth }, async (request: FastifyRequest<{ Params: { id: string } }>) => {
    const db = getDb();
    db.prepare('DELETE FROM accounts WHERE id = ?').run(request.params.id);
    addAuditLog('account_deleted', `删除账号 ID: ${request.params.id}`);
    return { success: true };
  });

  // 8.1 刷新 Token（使用已保存的账号密码重新自动登录）
  fastify.post('/api/accounts/:id/refresh-token', { preHandler: requireAuth }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const db = getDb();
    const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(request.params.id) as LeigodAccountRow;
    if (!acc) return reply.status(404).send({ error: '账号不存在' });

    const phone = decryptText(acc.phone_encrypted);
    const password = decryptText(acc.password_encrypted);

    if (!phone || !password) {
      return reply.status(400).send({ error: '该账号未配置手机号或密码，无法自动重新登录' });
    }

    try {
      const loginRes = await loginWithPassword(phone, password);
      let surplusSeconds = 0;
      let status = 'paused';
      let recoverTime = '';

      try {
        const timeLog = await fetchTimeLog(loginRes.token);
        surplusSeconds = timeLog.pauseSurplusSeconds;
        status = timeLog.isAccelerating ? 'accelerating' : 'paused';
        recoverTime = timeLog.recoverTime || '';
      } catch (timeErr: any) {
        console.warn(`[RefreshToken] 刷新后立即获取时长日志提示: ${timeErr.message}`);
      }

      db.prepare(`
        UPDATE accounts SET
          account_token = ?,
          token_expiry = ?,
          status = ?,
          recover_time = ?,
          pause_surplus_seconds = ?,
          last_checked_at = ?,
          error_message = '',
          updated_at = ?
        WHERE id = ?
      `).run(
        loginRes.token,
        loginRes.expiryTime,
        status,
        recoverTime,
        surplusSeconds,
        new Date().toISOString(),
        new Date().toISOString(),
        acc.id
      );

      const surplusHours = (surplusSeconds / 3600).toFixed(1);
      addAuditLog('token_refreshed', `账号 ${acc.label} 密码自动登录刷新 Token 成功 (剩余 ${surplusHours} 小时)`, acc.id);
      return {
        success: true,
        tokenExpiry: loginRes.expiryTime,
        surplusHours,
        status,
        recoverTime,
      };
    } catch (err: any) {
      return reply.status(500).send({ error: err.message });
    }
  });

  // 8.2 校验单个账号 Token 有效性与当前真实状态
  fastify.post('/api/accounts/:id/verify', { preHandler: requireAuth }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const db = getDb();
    const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(request.params.id) as LeigodAccountRow;
    if (!acc || !acc.account_token) return reply.status(404).send({ error: '账号不存在或未填入 Token' });

    try {
      const timeLog = await fetchTimeLog(acc.account_token);
      const status = timeLog.isAccelerating ? 'accelerating' : 'paused';
      db.prepare(`
        UPDATE accounts SET
          status = ?,
          recover_time = ?,
          pause_surplus_seconds = ?,
          consecutive_fails = 0,
          token_expired_notified = 0,
          last_checked_at = ?,
          error_message = '',
          updated_at = ?
        WHERE id = ?
      `).run(
        status,
        timeLog.recoverTime,
        timeLog.pauseSurplusSeconds,
        new Date().toISOString(),
        new Date().toISOString(),
        acc.id
      );

      return {
        valid: true,
        status,
        isAccelerating: timeLog.isAccelerating,
        surplusHours: (timeLog.pauseSurplusSeconds / 3600).toFixed(1),
        recoverTime: timeLog.recoverTime,
      };
    } catch (err: any) {
      if (err.isTokenExpired) {
        db.prepare(`UPDATE accounts SET status = 'error', error_message = ?, updated_at = ? WHERE id = ?`)
          .run(err.message, new Date().toISOString(), acc.id);
        return reply.status(400).send({ valid: false, error: 'Token 已失效，请重新登录换取新 Token' });
      }
      return reply.status(500).send({ valid: false, error: err.message });
    }
  });

  // 8.3 独立测试任意 Token 的有效性
  fastify.post('/api/token/verify', { preHandler: requireAuth }, async (request: FastifyRequest<{ Body: { token: string } }>, reply) => {
    const testToken = (request.body as any)?.token;
    if (!testToken) return reply.status(400).send({ valid: false, error: 'Token 不能为空' });

    try {
      const timeLog = await fetchTimeLog(testToken);
      return {
        valid: true,
        isAccelerating: timeLog.isAccelerating,
        surplusHours: (timeLog.pauseSurplusSeconds / 3600).toFixed(1),
      };
    } catch (err: any) {
      return reply.status(400).send({
        valid: false,
        error: err.isTokenExpired ? 'Token 已失效' : err.message,
      });
    }
  });

  // 9. 单独控制：手动暂停 (需要登录)
  fastify.post('/api/accounts/:id/pause', { preHandler: requireAuth }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const db = getDb();
    const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(request.params.id) as LeigodAccountRow;
    if (!acc || !acc.account_token) return reply.status(404).send({ error: '账号不存在或无 Token' });

    try {
      const res = await executePause(acc.account_token);
      db.prepare(`UPDATE accounts SET status = 'paused', updated_at = ? WHERE id = ?`).run(new Date().toISOString(), acc.id);
      addAuditLog('manual_pause', `面板手动暂停成功: ${acc.label}`, acc.id);
      return res;
    } catch (err: any) {
      return reply.status(500).send({ error: err.message });
    }
  });

  // 10. 单独控制：手动恢复加速 (需要登录)
  fastify.post('/api/accounts/:id/recover', { preHandler: requireAuth }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const db = getDb();
    const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(request.params.id) as LeigodAccountRow;
    if (!acc || !acc.account_token) return reply.status(404).send({ error: '账号不存在或无 Token' });

    try {
      const res = await executeRecover(acc.account_token);
      db.prepare(`UPDATE accounts SET status = 'accelerating', updated_at = ? WHERE id = ?`).run(new Date().toISOString(), acc.id);
      addAuditLog('manual_recover', `面板手动恢复加速: ${acc.label}`, acc.id);
      return res;
    } catch (err: any) {
      return reply.status(500).send({ error: err.message });
    }
  });

  // 11. 立即触发一轮全局状态刷新 (需要登录，支持 GET 与 POST)
  fastify.all('/api/inspection/trigger', { preHandler: requireAuth }, async () => {
    await runInspectionCycle();
    wakeScheduler();
    return { success: true };
  });

  // 12. 设置全局延时 (需要登录)
  fastify.post('/api/delay', { preHandler: requireAuth }, async (request: FastifyRequest<{ Body: { hours?: number } }>) => {
    const hours = request.body?.hours || 0;
    if (hours <= 0) {
      setSetting('delayed_until', '0');
      setSetting('delay_reason', '');
      addAuditLog('delay_cleared', '用户取消了全局延时');
    } else {
      const until = Date.now() + hours * 3600 * 1000;
      setSetting('delayed_until', String(until));
      setSetting('delay_reason', `用户手动延时 ${hours} 小时`);
      addAuditLog('delay_set', `用户设置了 ${hours} 小时延时`);
    }
    wakeScheduler();
    return { success: true };
  });

  // 13. 日志列表查询 (需要登录)
  fastify.get('/api/logs', { preHandler: requireAuth }, async () => {
    const db = getDb();
    const logs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 50').all() as any[];
    return logs.map((l) => ({
      id: l.id,
      account_id: l.account_id,
      accountId: l.account_id,
      event: l.event,
      action: l.event,
      message: l.message,
      detail: l.message,
      created_at: l.created_at,
      createdAt: l.created_at,
    }));
  });

  // 14. 核心：本地电脑调用 API (HMAC 签名鉴权)
  // 本地 PC 检测到游戏退出后，调用此接口暂停
  fastify.post('/api/local/pause', async (request: FastifyRequest<{ Body: { timestamp?: number } }>, reply) => {
    const hmacSecret = getSetting('hmac_secret', '');
    const sig = (request.headers['x-signature'] as string) || '';
    const ts = (request.headers['x-timestamp'] as string) || String(request.body?.timestamp || '');

    if (!hmacSecret) {
      return reply.status(500).send({ error: '服务端未配置 HMAC 密钥' });
    }

    // 校验时间戳防重放 (允许前后 5 分钟误差)
    const reqTs = parseInt(ts, 10);
    if (!reqTs || Math.abs(Date.now() - reqTs) > 300000) {
      return reply.status(400).send({ error: '请求时间戳非法或已超时' });
    }

    // 签名数据: pause:timestamp
    const payloadToSign = `pause:${ts}`;
    if (!verifyHmac(payloadToSign, hmacSecret, sig)) {
      return reply.status(403).send({ error: 'HMAC 签名验证失败，拒绝执行' });
    }

    // 签名通过！遍历所有 guard 模式账号执行暂停
    const db = getDb();
    const accounts = db.prepare(`SELECT * FROM accounts WHERE mode = 'guard' AND status = 'accelerating'`).all() as LeigodAccountRow[];

    const results = [];
    for (const acc of accounts) {
      if (acc.account_token) {
        try {
          const res = await executePause(acc.account_token);
          results.push({ id: acc.id, label: acc.label, ...res });
        } catch (e: any) {
          results.push({ id: acc.id, label: acc.label, error: e.message });
        }
      }
    }

    addAuditLog('local_client_pause', `本地客户端触发暂停（受影响账号: ${results.length} 个）`);
    return { success: true, count: results.length, details: results };
  });

  // 15. Webhook 交互链接状态查询（打开 /action 时即时校验 Token 有效性与账号状态）
  fastify.get('/api/action/info', async (request: FastifyRequest<{ Querystring: { token?: string } }>, reply) => {
    const token = request.query?.token;
    if (!token) {
      return reply.status(400).send({ valid: false, error: '缺少操作凭证 Token' });
    }

    const db = getDb();
    const actionRow = db.prepare(`SELECT * FROM action_tokens WHERE token = ?`).get(token) as
      | { token: string; account_id: number; expires_at: number; used: number }
      | undefined;

    if (!actionRow) {
      return reply.status(404).send({ valid: false, error: '操作凭证无效或已被清理' });
    }

    if (actionRow.used === 1) {
      return reply.status(400).send({ valid: false, error: '此操作链接已使用过，无法重复操作' });
    }

    if (Date.now() > actionRow.expires_at) {
      return reply.status(400).send({ valid: false, error: '此操作链接已超时过期' });
    }

    const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(actionRow.account_id) as LeigodAccountRow;
    const surplusHours = acc ? (acc.pause_surplus_seconds / 3600).toFixed(1) : '0.0';

    return {
      valid: true,
      accountLabel: acc?.label || '未知账号',
      status: acc?.status || 'paused',
      surplusHours,
      recoverTime: acc?.recover_time || '',
      expiresAt: actionRow.expires_at,
    };
  });

  // 16. Webhook 交互链接操作执行（无需主密码，凭 32 位 Hex Action Token）
  const handleActionApply = async (request: FastifyRequest<{ Body: { token: string; action?: string; hours?: number } }>, reply: any) => {
    const { token, action, hours } = request.body || {};
    const db = getDb();

    if (!token) {
      return reply.status(400).send({ error: '缺少 Action Token' });
    }

    const actionRow = db.prepare(`
      SELECT * FROM action_tokens WHERE token = ? AND used = 0
    `).get(token) as { token: string; account_id: number; expires_at: number } | undefined;

    if (!actionRow) {
      return reply.status(400).send({ error: '操作链接无效或已被使用' });
    }

    if (Date.now() > actionRow.expires_at) {
      return reply.status(400).send({ error: '该操作链接已过期' });
    }

    let message = '';
    const resolvedAction = action || (hours ? `delay_${hours}h` : 'pause_now');

    if (resolvedAction === 'delay_1h' || (resolvedAction === 'delay' && hours === 1)) {
      const until = Date.now() + 1 * 3600 * 1000;
      setSetting('delayed_until', String(until));
      setSetting('delay_reason', '通过 Webhook 快捷延时 1 小时');
      message = '已成功延时 1 小时，期间将不再自动切断暂停！';
    } else if (resolvedAction === 'delay_2h' || (resolvedAction === 'delay' && hours === 2)) {
      const until = Date.now() + 2 * 3600 * 1000;
      setSetting('delayed_until', String(until));
      setSetting('delay_reason', '通过 Webhook 快捷延时 2 小时');
      message = '已成功延时 2 小时，期间将不再自动切断暂停！';
    } else if (resolvedAction === 'delay_4h' || (resolvedAction === 'delay' && hours === 4)) {
      const until = Date.now() + 4 * 3600 * 1000;
      setSetting('delayed_until', String(until));
      setSetting('delay_reason', '通过 Webhook 快捷延时 4 小时');
      message = '已成功延时 4 小时，期间将不再自动切断暂停！';
    } else if (resolvedAction === 'pause_now' || resolvedAction === 'pause') {
      const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(actionRow.account_id) as LeigodAccountRow;
      if (acc && acc.account_token) {
        await executePause(acc.account_token);
        db.prepare(`UPDATE accounts SET status = 'paused', updated_at = ? WHERE id = ?`).run(new Date().toISOString(), acc.id);
        message = `已立即为【${acc.label}】切断暂停加速！`;
      } else {
        message = '暂停失败：账号无有效 Token';
      }
    } else {
      return reply.status(400).send({ error: '未知操作指令' });
    }

    // 标记 Token 已使用
    db.prepare('UPDATE action_tokens SET used = 1 WHERE token = ?').run(token);
    addAuditLog('action_token_used', `通过 Webhook 链接执行: ${resolvedAction} (${message})`, actionRow.account_id);

    return { success: true, message };
  };

  fastify.post('/api/action/apply', handleActionApply);
  fastify.post('/api/action/execute', handleActionApply);
}
