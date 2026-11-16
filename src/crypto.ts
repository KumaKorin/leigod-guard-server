import crypto from 'node:crypto';
import { serverConfig } from './config.js';

// 获取 16 字节的 Buffer 密钥
function getAesKeyBuffer(): Buffer {
  return Buffer.from(serverConfig.aesKey, 'hex');
}

/**
 * AES-128-GCM 加密文本（用于加密保存雷神账号、密码）
 * 返回格式: iv_hex:auth_tag_hex:ciphertext_hex
 */
export function encryptText(plainText: string): string {
  if (!plainText) return '';
  const key = getAesKeyBuffer();
  const iv = crypto.randomBytes(12); // GCM 推荐 12 字节 IV
  const cipher = crypto.createCipheriv('aes-128-gcm', key, iv);
  
  let encrypted = cipher.update(plainText, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');
  
  return `${iv.toString('hex')}:${authTag}:${encrypted}`;
}

/**
 * AES-128-GCM 解密文本
 */
export function decryptText(encryptedPayload: string): string {
  if (!encryptedPayload) return '';
  try {
    const parts = encryptedPayload.split(':');
    if (parts.length !== 3) {
      // 兼容可能未加密的旧格式
      return encryptedPayload;
    }
    const [ivHex, authTagHex, cipherHex] = parts;
    const key = getAesKeyBuffer();
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    
    const decipher = crypto.createDecipheriv('aes-128-gcm', key, iv);
    decipher.setAuthTag(authTag);
    
    let decrypted = decipher.update(cipherHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch (err: any) {
    console.error(`[Crypto] 解密失败: ${err.message}`);
    return '';
  }
}

/**
 * 生成 32 位 Hex 随机字符串 (16 字节)
 */
export function generateRandomHex(lengthBytes = 16): string {
  return crypto.randomBytes(lengthBytes).toString('hex');
}

/**
 * 计算哈希（用于面板管理密码存储）
 */
export function hashPassword(password: string, salt: string): string {
  return crypto.createHash('sha256').update(`${salt}:${password}`).digest('hex');
}

/**
 * 计算 HMAC-SHA256 签名（用于本地客户端请求鉴权和 Webhook 动作链接）
 */
export function computeHmac(data: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(data).digest('hex');
}

/**
 * 校验 HMAC 签名（防时序攻击）
 */
export function verifyHmac(data: string, secret: string, signature: string): boolean {
  if (!signature || !secret) return false;
  const expected = computeHmac(data, secret);
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'));
  } catch {
    return false;
  }
}
