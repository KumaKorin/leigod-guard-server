import { getDb, getSetting } from './db.js';
import { generateRandomHex } from './crypto.js';

export interface SendWebhookOptions {
  event: 'ladder_warning' | 'force_pause' | 'manual_pause' | 'token_expired' | 'delay_applied';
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
 * 发送 Webhook 通知，并附带交互式延时链接
 */
export async function sendWebhookNotification(opts: SendWebhookOptions) {
  const webhookUrl = getSetting('webhook_url', '').trim();
  const webhookSecret = getSetting('webhook_secret', '').trim();

  // 生成交互 Token
  const actionToken = createActionToken(opts.accountId);
  const serverBase = opts.serverUrl || `http://localhost:${getSetting('port', '9178')}`;
  const actionLink = `${serverBase}/action?token=${actionToken}`;

  const messageWithAction = `${opts.content}\n\n👉 手机端快速控制/延时：${actionLink}`;

  if (!webhookUrl) {
    console.log(`[Webhook] (未配置目标) ${opts.title} - ${messageWithAction}`);
    return;
  }

  const urlLower = webhookUrl.toLowerCase();
  let finalUrl = webhookUrl;
  let headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let payload: any;

  // 1. 飞书群机器人
  if (urlLower.includes('open.feishu.cn')) {
    payload = {
      msg_type: 'text',
      content: { text: `【${opts.title}】\n${messageWithAction}` },
    };
  }
  // 2. 钉钉群机器人
  else if (urlLower.includes('oapi.dingtalk.com')) {
    payload = {
      msgtype: 'text',
      text: { content: `【${opts.title}】\n${messageWithAction}` },
    };
  }
  // 3. 企业微信群机器人
  else if (urlLower.includes('qyapi.weixin.qq.com')) {
    payload = {
      msgtype: 'text',
      text: { content: `【${opts.title}】\n${messageWithAction}` },
    };
  }
  // 4. PushPlus
  else if (urlLower.includes('pushplus.plus')) {
    payload = {
      title: opts.title,
      content: messageWithAction.replace(/\n/g, '<br/>'),
      template: 'html',
    };
  }
  // 5. 自定义 HTTP Webhook
  else {
    if (webhookSecret) {
      headers['Authorization'] = `Bearer ${webhookSecret}`;
      headers['X-Webhook-Secret'] = webhookSecret;
    }
    payload = {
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

  try {
    const res = await fetch(finalUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });

    if (res.ok) {
      console.log(`[Webhook] 推送成功: ${opts.title}`);
    } else {
      const errText = await res.text().catch(() => '');
      console.warn(`[Webhook] 响应非 200: HTTP ${res.status} - ${errText.slice(0, 100)}`);
    }
  } catch (err: any) {
    console.error(`[Webhook] 推送失败: ${err.message}`);
  }
}
