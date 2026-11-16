import { signParams, md5 } from './sign.js';
import type { TimeLogResult, UserInfoResult, PauseResult } from './types.js';

const PRIMARY_HOST = 'https://webapi.leigod.com';
const FALLBACK_HOST = 'https://webapi.nn.com';
const COMMON_QUERY = '?os_type=4&region_code=1&src_channel=guanwang&lang=zh_CN';

// 严格模拟真实 Microsoft Edge (Windows 11) 浏览器请求头
const EDGE_HEADERS = {
  'Content-Type': 'application/json',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  'sec-ch-ua': '"Microsoft Edge";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'cors',
  'sec-fetch-site': 'same-site',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6',
  Origin: 'https://www.leigod.com',
  Referer: 'https://www.leigod.com/',
};

export const TOKEN_EXPIRED_CODES = new Set([400006, 400007, 400008, 400816, 400334, 400027]);
export const CODE_ALREADY_PAUSED = 400803;

async function requestApi(path: string, payload: Record<string, any>, token?: string): Promise<any> {
  const hosts = [PRIMARY_HOST, FALLBACK_HOST];
  let lastError: Error | null = null;

  const bodyData = {
    lang: 'zh_CN',
    os_type: 4,
    ...(token ? { account_token: token } : {}),
    ...payload,
  };

  for (const host of hosts) {
    const url = `${host}${path}${COMMON_QUERY}`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: EDGE_HEADERS,
        body: JSON.stringify(bodyData),
        signal: AbortSignal.timeout(8000),
      });

      if (response.status === 418) {
        lastError = new Error(`接口被 CloudWAF 拦截 (HTTP 418) - ${host}`);
        continue;
      }

      if (!response.ok) {
        lastError = new Error(`HTTP ${response.status} - ${host}`);
        continue;
      }

      const text = await response.text();
      let data: any;
      try {
        data = JSON.parse(text);
      } catch {
        lastError = new Error(`响应非合法 JSON: ${text.slice(0, 100)}`);
        continue;
      }

      return data;
    } catch (err: any) {
      lastError = err;
    }
  }

  throw lastError || new Error('所有雷神 API 域名均无法连接');
}

/**
 * 获取时长明细（最权威的加速状态源）
 */
export async function fetchTimeLog(token: string): Promise<TimeLogResult> {
  const data = await requestApi('/api/user/time/log', { page: 1 }, token);

  if (TOKEN_EXPIRED_CODES.has(data.code)) {
    const err: any = new Error(`Token 已失效 (${data.code}): ${data.msg}`);
    err.isTokenExpired = true;
    err.code = data.code;
    throw err;
  }

  if (data.code !== 0) {
    throw new Error(`查询时长明细失败: ${data.code} - ${data.msg}`);
  }

  const list = data.data?.list || [];
  const latest = list[0] || null;

  let isAccelerating = false;
  let recoverTime = '';
  let pauseTime = '';
  let recoverTag = '';
  let pauseSurplusSeconds = 0;
  let elapsedSeconds = 0;
  let elapsedHours = 0;

  if (latest) {
    recoverTime = latest.recover_time || '';
    pauseTime = latest.pause_time || '';
    recoverTag = latest.recover_tag || '';
    pauseSurplusSeconds = latest.pause_surplus_time || 0;

    // 当 pause_time 为空串时，代表正在加速中
    isAccelerating = !pauseTime || pauseTime.trim() === '';

    if (isAccelerating && recoverTime) {
      // 兼容 iOS / Safari / Node 解析格式
      const startTime = new Date(recoverTime.replace(/-/g, '/') + ' GMT+0800').getTime();
      const now = Date.now();
      elapsedSeconds = Math.max(0, Math.floor((now - startTime) / 1000));
      elapsedHours = parseFloat((elapsedSeconds / 3600).toFixed(2));
    }
  }

  // 核心修复：当正在加速或最新日志中 pause_surplus_time 为 0 时，通过 /api/user/info 获取权威的实时剩余秒数 expiry_time_samp
  if (pauseSurplusSeconds <= 0) {
    try {
      const uData = await requestApi('/api/user/info', {}, token);
      if (uData.code === 0 && uData.data?.expiry_time_samp) {
        pauseSurplusSeconds = uData.data.expiry_time_samp;
      }
    } catch {
      // 忽略辅助查询异常
    }
  }

  return {
    isAccelerating,
    recoverTime,
    pauseTime,
    recoverTag,
    pauseSurplusSeconds,
    elapsedSeconds,
    elapsedHours,
  };
}

/**
 * 查询用户信息
 */
export async function fetchUserInfo(token: string): Promise<UserInfoResult> {
  const data = await requestApi('/api/user/info', {}, token);

  if (TOKEN_EXPIRED_CODES.has(data.code)) {
    const err: any = new Error(`Token 已失效 (${data.code}): ${data.msg}`);
    err.isTokenExpired = true;
    err.code = data.code;
    throw err;
  }

  if (data.code !== 0) {
    throw new Error(`查询用户信息失败: ${data.code} - ${data.msg}`);
  }

  const info = data.data || {};
  return {
    pauseStatusId: info.pause_status_id,
    expiryTimeSamp: info.expiry_time_samp || 0,
    userName: info.user_name || '',
    mobile: info.mobile_num || '',
  };
}

/**
 * 暂停加速
 */
export async function executePause(token: string): Promise<PauseResult> {
  const data = await requestApi('/api/user/pause', {}, token);

  if (TOKEN_EXPIRED_CODES.has(data.code)) {
    const err: any = new Error(`暂停失败，Token 已失效 (${data.code}): ${data.msg}`);
    err.isTokenExpired = true;
    err.code = data.code;
    throw err;
  }

  if (data.code === CODE_ALREADY_PAUSED) {
    return {
      success: true,
      alreadyPaused: true,
      code: data.code,
      message: '账号此前已处于暂停状态（无需重复暂停）',
    };
  }

  if (data.code === 0) {
    return {
      success: true,
      alreadyPaused: false,
      code: 0,
      message: '成功暂停加速！',
    };
  }

  throw new Error(`暂停返回异常: ${data.code} - ${data.msg}`);
}

/**
 * 恢复加速
 */
export async function executeRecover(token: string): Promise<{ success: boolean; message: string }> {
  const data = await requestApi('/api/user/recover', {}, token);

  if (TOKEN_EXPIRED_CODES.has(data.code)) {
    const err: any = new Error(`恢复加速失败，Token 已失效 (${data.code}): ${data.msg}`);
    err.isTokenExpired = true;
    throw err;
  }

  if (data.code === 0) {
    return { success: true, message: '成功恢复加速！' };
  }
  return { success: false, message: `${data.code} - ${data.msg}` };
}

/**
 * 带有 Cookie 记忆机制的 CookieJar
 * 用于在 CloudWAF 拦截和握手期间记录 Set-Cookie 并携带重试
 */
export class CookieJar {
  private cookies = new Map<string, string>();

  recordCookies(response: Response) {
    let setCookies: string[] = [];
    if (typeof (response.headers as any).getSetCookie === 'function') {
      setCookies = (response.headers as any).getSetCookie();
    } else {
      const single = response.headers.get('set-cookie');
      if (single) setCookies = [single];
    }
    for (const raw of setCookies) {
      const parts = raw.split(';')[0];
      const eqIdx = parts.indexOf('=');
      if (eqIdx !== -1) {
        const name = parts.substring(0, eqIdx).trim();
        const value = parts.substring(eqIdx + 1).trim();
        this.cookies.set(name, value);
      }
    }
  }

  getCookieHeader(): string {
    return Array.from(this.cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

/**
 * 尝试通过账号密码自动换取 Token
 * 支持 CookieJar 记忆 + 随机 Jitter 自动穿透 CloudWAF (HTTP 418)
 */
export async function loginWithPassword(
  phone: string,
  rawPasswordOrMd5: string
): Promise<{ token: string; expiryTime: string }> {
  const passwordMd5 = rawPasswordOrMd5.length === 32 ? rawPasswordOrMd5 : md5(rawPasswordOrMd5);
  const jar = new CookieJar();

  // 1. 预热抓取官网首页 WAF 基础会话 Cookie
  try {
    const homeRes = await fetch('https://www.leigod.com/', {
      headers: {
        'User-Agent': EDGE_HEADERS['User-Agent'],
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': EDGE_HEADERS['Accept-Language'],
      },
      signal: AbortSignal.timeout(5000),
    });
    jar.recordCookies(homeRes);
  } catch {
    // 忽略预热错误
  }

  const url = `${PRIMARY_HOST}/api/auth/login/v1${COMMON_QUERY}`;
  const maxAttempts = 8;
  let lastErrorMsg = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // 必须包含 region_code 与 query 参数一同参与签名计算
    const payload = signParams({
      username: phone,
      password: passwordMd5,
      user_type: '0',
      src_channel: 'guanwang',
      country_code: 86,
      region_code: 1,
      code: '',
      lang: 'zh_CN',
      os_type: 4,
    });

    const cookieHeader = jar.getCookieHeader();
    const headers: Record<string, string> = {
      ...EDGE_HEADERS,
      'Content-Type': 'application/json',
    };
    if (cookieHeader) {
      headers['Cookie'] = cookieHeader;
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });

      jar.recordCookies(res);

      if (res.status === 418) {
        lastErrorMsg = 'CloudWAF 握手中 (418)';
      } else if (res.ok) {
        const text = await res.text();
        let data: any;
        try {
          data = JSON.parse(text);
        } catch {
          lastErrorMsg = `非 JSON 响应: ${text.slice(0, 50)}`;
          continue;
        }

        if (data.code === 0) {
          const loginInfo = data.data?.login_info || {};
          const accountToken = loginInfo.account_token;
          if (!accountToken) {
            throw new Error('登录响应缺少 account_token');
          }
          return {
            token: accountToken,
            expiryTime: loginInfo.expiry_time || '',
          };
        }

        // 确定性业务错误无需继续无谓重试
        if (data.code === 500001) {
          throw new Error('用户名和密码不匹配 (500001)');
        }
        if (data.code === 400820) {
          throw new Error('登录过于频繁，请 1 分钟后再试 (400820)');
        }

        lastErrorMsg = `${data.code} - ${data.msg}`;
      } else {
        lastErrorMsg = `HTTP ${res.status}`;
      }
    } catch (err: any) {
      if (err.message.includes('500001') || err.message.includes('400820')) {
        throw err;
      }
      lastErrorMsg = err.message;
    }

    if (attempt < maxAttempts) {
      const jitter = Math.floor(1000 + Math.random() * 1500);
      await new Promise((r) => setTimeout(r, jitter));
    }
  }

  throw new Error(`密码登录失败（已自动重试 ${maxAttempts} 次）: ${lastErrorMsg}`);
}

/**
 * 短信登录：发送验证码
 */
export async function sendSmsCode(phone: string): Promise<{ smscodeKey: string }> {
  const data = await requestApi('/tools/smscode', {
    phone,
    country_code: 86,
    state: 4,
  });

  if (data.code !== 0) {
    throw new Error(`发送短信验证码失败 (${data.code}): ${data.msg}`);
  }

  const smscodeKey = data.data?.smscode_key;
  if (!smscodeKey) {
    throw new Error('未返回 smscode_key');
  }

  return { smscodeKey };
}

/**
 * 短信登录：验证码换取 Token
 */
export async function loginWithSms(
  phone: string,
  smscodeKey: string,
  code: string
): Promise<{ token: string; expiryTime: string }> {
  const payload = {
    country_code: 86,
    mobile_num: phone,
    smscode_key: smscodeKey,
    smscode: code,
    code: '',
    password: '',
    refer_code: '',
  };

  const data = await requestApi('/api/auth/login/code', payload);

  if (data.code !== 0) {
    throw new Error(`短信验证码登录失败 (${data.code}): ${data.msg}`);
  }

  const loginInfo = data.data?.login_info || {};
  const accountToken = loginInfo.account_token;
  if (!accountToken) {
    throw new Error('短信登录响应缺少 account_token');
  }

  return {
    token: accountToken,
    expiryTime: loginInfo.expiry_time || '',
  };
}
