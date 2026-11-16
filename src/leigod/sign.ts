import crypto from 'node:crypto';

export const SIGN_KEY = '5C5A639C20665313622F51E93E3F2783';

/**
 * MD5 小写十六进制
 */
export function md5(text: string): string {
  return crypto.createHash('md5').update(text, 'utf8').digest('hex');
}

/**
 * 拼出带签名串并计算 sign
 * 与雷神网页前端 chunk-common.js 差分一致
 */
export function signParams(params: Record<string, any>, ts?: number): Record<string, any> {
  const tsStr = String(ts ?? Math.floor(Date.now() / 1000));
  const merged: Record<string, any> = { ts: tsStr, ...params };
  
  const sortedKeys = Object.keys(merged).sort();
  const pairs = sortedKeys.map((key) => `${key}=${merged[key]}`);
  const signedString = `${pairs.join('&')}&key=${SIGN_KEY}`;
  
  return {
    ...params,
    ts: tsStr,
    sign: md5(signedString),
  };
}
