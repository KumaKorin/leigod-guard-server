import os from 'node:os';
import { getDb, getSetting } from './db.js';
import { generateRandomHex } from './crypto.js';

/**
 * 自动获取本机非回环局域网 IPv4 地址
 */
export function getLocalIpAddress(): string {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal && !iface.address.startsWith('127.')) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

export interface SendWebhookOptions {
  event: 'ladder_warning' | 'force_pause' | 'manual_pause' | 'token_expired' | 'delay_applied' | 'test';
  accountId: number;
  accountLabel: string;
  title: string;
  content: string;
  data?: Record<string, any>;
  serverUrl?: string; // 如 http://192.168.1.1:9178
}

/**
 * 为 Webhook 交互操作生成一个 32 位 Hex 临时 Token（存入 SQLite，2 小时有效）
 */
export function createActionToken(accountId: number): string {
  const db = getDb();
  const token = generateRandomHex(16); // 16 字节 = 32 位 hex
  const expiresAt = Date.now() + 2 * 3600 * 1000; // 2 小时有效

  db.prepare(`
    INSERT INTO action_tokens (token, account_id, expires_at, used, created_at)
    VALUES (?, ?, ?, 0, ?)
  `).run(token, accountId, expiresAt, new Date().toISOString());

  return token;
}

/**
 * 模板引擎：将变量安全替换到 JSON 模板字符串中
 */
export function renderTemplate(templateStr: string, vars: Record<string, any>): any {
  let rendered = templateStr;

  for (const [key, val] of Object.entries(vars)) {
    const regex = new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}`, 'g');
    // 如果变量是字符串，使用 JSON.stringify 编码并去掉两端双引号，确保安全嵌入 JSON
    const safeReplacement =
      typeof val === 'string' ? JSON.stringify(val).slice(1, -1) : typeof val === 'object' ? JSON.stringify(val) : String(val);
    rendered = rendered.replace(regex, safeReplacement);
  }

  try {
    return JSON.parse(rendered);
  } catch (err: any) {
    console.warn(`[Webhook Template] 自定义模板非合法 JSON，将按字符串包装:`, err.message);
    return { text: rendered };
  }
}

/**
 * 解析用户自定义的 Headers (JSON 格式)
 */
function parseCustomHeaders(headersJson: string): Record<string, string> {
  if (!headersJson || !headersJson.trim()) return {};
  try {
    const parsed = JSON.parse(headersJson);
    if (typeof parsed === 'object' && parsed !== null) {
      return parsed;
    }
  } catch (e: any) {
    console.warn(`[Webhook] 自定义 Headers 解析失败:`, e.message);
  }
  return {};
}

/**
 * 发送 Webhook 通知，支持自定义 JSON Body 模板
 */
export async function sendWebhookNotification(opts: SendWebhookOptions): Promise<{ success: boolean; message: string }> {
  const webhookUrl = getSetting('webhook_url', '').trim();
  const webhookSecret = getSetting('webhook_secret', '').trim();
  const customTemplate = getSetting('webhook_template', '').trim();
  const customHeadersJson = getSetting('webhook_headers', '').trim();

  // 1. 生成交互 Token 与对应外网/局域网访问地址
  const actionToken = createActionToken(opts.accountId);
  let serverBase = (opts.serverUrl || getSetting('external_url', '')).trim().replace(/\/+$/, '');
  if (!serverBase) {
    const port = getSetting('port', '9178');
    const localIp = getLocalIpAddress();
    serverBase = `http://${localIp}:${port}`;
  }
  const actionLink = `${serverBase}/action?token=${actionToken}`;

  const messageWithAction = `${opts.content}\n\n👉 手机端快速控制/延时：${actionLink}`;

  if (!webhookUrl) {
    const msg = `[Webhook 未配置 URL] ${opts.title} - ${messageWithAction}`;
    console.log(msg);
    return { success: false, message: '未配置 Webhook URL' };
  }

  // 2. 准备全部模板变量（自动兼容分钟与小时双向推算）
  const rawElapsedMins =
    opts.data?.elapsedMinutes !== undefined
      ? opts.data.elapsedMinutes
      : Math.round((opts.data?.elapsedHours || 0) * 60);
  const rawElapsedHours =
    opts.data?.elapsedHours !== undefined
      ? opts.data.elapsedHours
      : parseFloat((rawElapsedMins / 60).toFixed(1));

  const templateVars: Record<string, any> = {
    event: opts.event,
    title: opts.title,
    content: opts.content,
    message: opts.content,
    messageWithAction: messageWithAction,
    actionUrl: actionLink,
    actionToken: actionToken,
    accountId: opts.accountId,
    accountLabel: opts.accountLabel,
    elapsedMinutes: rawElapsedMins,
    elapsedHours: rawElapsedHours,
    surplusHours: opts.data?.surplusHours || '0.0',
    timestamp: Date.now(),
    isoTime: new Date().toISOString(),
    ...(opts.data || {}),
  };

  let headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...parseCustomHeaders(customHeadersJson),
  };

  if (webhookSecret && !headers['Authorization'] && !headers['X-Webhook-Secret']) {
    headers['Authorization'] = `Bearer ${webhookSecret}`;
    headers['X-Webhook-Secret'] = webhookSecret;
  }

  let finalPayload: any;

  // 3. 优先使用用户自定义的 Body 模板
  if (customTemplate) {
    finalPayload = renderTemplate(customTemplate, templateVars);
  } else {
    // 若未定义模板，自动按 URL 识别平台预设
    const urlLower = webhookUrl.toLowerCase();

    // 飞书群机器人
    if (urlLower.includes('open.feishu.cn')) {
      finalPayload = {
        msg_type: 'text',
        content: { text: `【${opts.title}】\n${messageWithAction}` },
      };
    }
    // 钉钉群机器人
    else if (urlLower.includes('oapi.dingtalk.com')) {
      finalPayload = {
        msgtype: 'text',
        text: { content: `【${opts.title}】\n${messageWithAction}` },
      };
    }
    // 企业微信群机器人
    else if (urlLower.includes('qyapi.weixin.qq.com')) {
      finalPayload = {
        msgtype: 'text',
        text: { content: `【${opts.title}】\n${messageWithAction}` },
      };
    }
    // PushPlus
    else if (urlLower.includes('pushplus.plus')) {
      finalPayload = {
        title: opts.title,
        content: messageWithAction.replace(/\n/g, '<br/>'),
        template: 'html',
      };
    }
    // 通用 HTTP Webhook
    else {
      finalPayload = {
        event: opts.event,
        accountId: opts.accountId,
        accountLabel: opts.accountLabel,
        title: opts.title,
        message: messageWithAction,
        actionUrl: actionLink,
        actionToken,
        data: opts.data || {},
        timestamp: Date.now(),
      };
    }
  }

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(finalPayload),
      signal: AbortSignal.timeout(10000),
    });

    const resText = await res.text().catch(() => '');
    if (res.ok) {
      console.log(`[Webhook] 推送成功: ${opts.title}`);
      return { success: true, message: `推送成功 (HTTP ${res.status}): ${resText.slice(0, 100)}` };
    } else {
      const err = `Webhook 响应非 200: HTTP ${res.status} - ${resText.slice(0, 150)}`;
      console.warn(`[Webhook] ${err}`);
      return { success: false, message: err };
    }
  } catch (err: any) {
    const msg = `Webhook 网络请求失败: ${err.message}`;
    console.error(`[Webhook] ${msg}`);
    return { success: false, message: msg };
  }
}
