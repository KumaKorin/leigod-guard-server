import { getDb, getSetting, setSetting, addAuditLog } from './db.js';
import { decryptText } from './crypto.js';
import { fetchTimeLog, executePause, loginWithPassword } from './leigod/api.js';
import { sendWebhookNotification } from './notify.js';
import type { LeigodAccountRow } from './leigod/types.js';

let schedulerRunning = true;
let currentLoopState = {
  lastRunAt: '',
  nextRunAt: '',
  nextRunAtMs: 0,
  currentIntervalSeconds: 600,
  isDelaying: false,
};

let sleepResolve: (() => void) | null = null;

export function interruptibleSleep(ms: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      sleepResolve = null;
      resolve();
    }, ms);

    sleepResolve = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}

export function wakeScheduler() {
  const timeoutMs = getTimeout();
  const nextTime = new Date(Date.now() + timeoutMs);
  currentLoopState.nextRunAt = nextTime.toISOString();
  currentLoopState.nextRunAtMs = nextTime.getTime();

  if (sleepResolve) {
    const r = sleepResolve;
    sleepResolve = null;
    r();
  }
}

const sleep = interruptibleSleep;

/**
 * 动态计算下一次休眠时长 getTimeout()
 * - 若处于延时状态：休眠至延时结束
 * - 若有任意账号在加速中：使用 active_interval_minutes (默认 10 分钟)
 * - 若所有账号均已暂停：使用 idle_interval_minutes (默认 30 分钟)
 */
export function getTimeout(): number {
  const now = Date.now();
  const delayedUntil = parseInt(getSetting('delayed_until', '0'), 10);

  if (delayedUntil > now) {
    const delayRemainingMs = delayedUntil - now;
    currentLoopState.isDelaying = true;
    currentLoopState.currentIntervalSeconds = Math.ceil(delayRemainingMs / 1000);
    return delayRemainingMs;
  }

  currentLoopState.isDelaying = false;

  const db = getDb();
  // 查询是否有处于加速中的账号
  const activeCount = db.prepare(`
    SELECT COUNT(*) as count FROM accounts
    WHERE mode = 'guard' AND status = 'accelerating'
  `).get() as { count: number };

  let intervalMinutes: number;
  if (activeCount && activeCount.count > 0) {
    intervalMinutes = parseInt(getSetting('active_interval_minutes', '10'), 10);
  } else {
    intervalMinutes = parseInt(getSetting('idle_interval_minutes', '30'), 10);
  }

  intervalMinutes = Math.max(1, intervalMinutes);
  currentLoopState.currentIntervalSeconds = intervalMinutes * 60;
  return intervalMinutes * 60 * 1000;
}

export function getSchedulerState() {
  const now = Date.now();
  const delayedUntil = parseInt(getSetting('delayed_until', '0'), 10);
  currentLoopState.isDelaying = delayedUntil > now;
  return currentLoopState;
}

/**
 * 单轮巡检逻辑
 */
export async function runInspectionCycle() {
  currentLoopState.lastRunAt = new Date().toISOString();
  const now = Date.now();

  // 1. 检查是否在延时保护期
  const delayedUntil = parseInt(getSetting('delayed_until', '0'), 10);
  if (delayedUntil > now) {
    const remainingMins = Math.ceil((delayedUntil - now) / 60000);
    console.log(`[Scheduler] 处于用户延时保护期，剩余 ${remainingMins} 分钟，跳过巡检`);
    return;
  }

  const db = getDb();
  const accounts = db.prepare(`SELECT * FROM accounts WHERE mode != 'disabled'`).all() as LeigodAccountRow[];

  if (accounts.length === 0) {
    return;
  }

  const forcePauseMinutes =
    parseInt(getSetting('force_pause_minutes', ''), 10) ||
    Math.round(parseFloat(getSetting('force_pause_hours', '8')) * 60);
  const ladderStartMinutes =
    parseInt(getSetting('ladder_start_minutes', ''), 10) ||
    Math.round(parseFloat(getSetting('ladder_start_hours', '2')) * 60);
  const maxFailCount = parseInt(getSetting('max_fail_count', '3'), 10);

  for (const acc of accounts) {
    let token = acc.account_token;

    // 如果没有 Token，尝试用已保存的账号密码自动换取 Token
    if (!token && acc.phone_encrypted && acc.password_encrypted) {
      try {
        const phone = decryptText(acc.phone_encrypted);
        const pass = decryptText(acc.password_encrypted);
        if (phone && pass) {
          console.log(`[Scheduler] [${acc.label}] 尝试通过账号密码自动获取 Token...`);
          const loginRes = await loginWithPassword(phone, pass);
          token = loginRes.token;
          db.prepare(`
            UPDATE accounts SET account_token = ?, token_expiry = ?, updated_at = ?
            WHERE id = ?
          `).run(token, loginRes.expiryTime, new Date().toISOString(), acc.id);
          addAuditLog('token_refreshed', `自动获取 Token 成功: ${acc.label}`, acc.id);
        }
      } catch (err: any) {
        console.warn(`[Scheduler] [${acc.label}] 自动换取 Token 失败: ${err.message}`);
      }
    }

    if (!token) {
      db.prepare(`UPDATE accounts SET status = 'error', error_message = '未配置有效 Token' WHERE id = ?`).run(acc.id);
      continue;
    }

    try {
      // 查询时长明细
      const timeLog = await fetchTimeLog(token);

      const status = timeLog.isAccelerating ? 'accelerating' : 'paused';
      const surplusHours = (timeLog.pauseSurplusSeconds / 3600).toFixed(1);
      const elapsedMinutes = Math.floor(timeLog.elapsedSeconds / 60);
      const elapsedHours = (timeLog.elapsedSeconds / 3600).toFixed(1);

      // 守卫模式逻辑
      if (acc.mode === 'guard') {
        if (timeLog.isAccelerating) {
          // 1) 达到全局硬阈值（分钟）：强制切断暂停
          if (elapsedMinutes >= forcePauseMinutes) {
            console.log(`[Scheduler] [${acc.label}] 连续加速已达 ${elapsedMinutes} 分钟，执行强制暂停！`);
            const pauseRes = await executePause(token);

            db.prepare(`
              UPDATE accounts SET
                status = 'paused',
                last_notified_minute = 0,
                last_notified_hour = 0,
                last_checked_at = ?,
                updated_at = ?
              WHERE id = ?
            `).run(new Date().toISOString(), new Date().toISOString(), acc.id);

            await sendWebhookNotification({
              event: 'force_pause',
              accountId: acc.id,
              accountLabel: acc.label,
              title: `[自动切断] 雷神加速器自动暂停 - ${acc.label}`,
              content: `账号【${acc.label}】已连续加速达 ${elapsedMinutes} 分钟（超过切断阈值 ${forcePauseMinutes} 分钟），系统已自动执行暂停！\n剩余总时长：${surplusHours} 小时。`,
              data: { elapsedMinutes, elapsedHours: parseFloat(elapsedHours), forcePauseMinutes, surplusHours },
            });

            addAuditLog('force_pause', `连续加速 ${elapsedMinutes}min 触发自动暂停`, acc.id);
            continue;
          }

          // 2) 阶梯式提醒（超过起始分钟后，每 60 分钟推一次）
          const lastNotifiedMin = (acc as any).last_notified_minute || ((acc.last_notified_hour || 0) * 60);
          if (elapsedMinutes >= ladderStartMinutes && elapsedMinutes >= lastNotifiedMin + 60) {
            console.log(`[Scheduler] [${acc.label}] 连续加速满 ${elapsedMinutes} 分钟，推送阶梯提醒`);

            await sendWebhookNotification({
              event: 'ladder_warning',
              accountId: acc.id,
              accountLabel: acc.label,
              title: `[阶梯提醒] 加速时长预警 (${elapsedMinutes} 分钟) - ${acc.label}`,
              content: `账号【${acc.label}】已连续加速 ${elapsedMinutes} 分钟（约 ${elapsedHours} 小时）。\n系统设定的强制切断阈值为 ${forcePauseMinutes} 分钟。\n剩余总时长：${surplusHours} 小时。\n若你仍在游戏中，可在下方链接选择延时。`,
              data: { elapsedMinutes, elapsedHours: parseFloat(elapsedHours), forcePauseMinutes, surplusHours },
            });

            db.prepare(`UPDATE accounts SET last_notified_minute = ? WHERE id = ?`).run(elapsedMinutes, acc.id);
            addAuditLog('ladder_warning', `连续加速满 ${elapsedMinutes}min 推送阶梯预警`, acc.id);
          }
        } else {
          // 当前未加速，重置通知计数
          if (((acc as any).last_notified_minute || 0) > 0 || (acc.last_notified_hour || 0) > 0) {
            db.prepare(`UPDATE accounts SET last_notified_minute = 0, last_notified_hour = 0 WHERE id = ?`).run(acc.id);
          }
        }
      }

      // 检查之前是否有过告警，若有则推送恢复通知
      if (acc.last_fail_notified === 1 || acc.token_expired_notified === 1) {
        await sendWebhookNotification({
          event: 'delay_applied',
          accountId: acc.id,
          accountLabel: acc.label,
          title: `[状态恢复] 巡检状态恢复正常 - ${acc.label}`,
          content: `账号【${acc.label}】巡检与登录态已恢复正常！剩余可用时长：${surplusHours} 小时。`,
          data: { surplusHours },
        });
        addAuditLog('recovered', `账号状态恢复正常: ${acc.label}`, acc.id);
      }

      // 更新账号实时状态到数据库（重置连续失败计数器与告警标记）
      db.prepare(`
        UPDATE accounts SET
          status = ?,
          recover_time = ?,
          pause_surplus_seconds = ?,
          consecutive_fails = 0,
          last_fail_notified = 0,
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
    } catch (err: any) {
      console.error(`[Scheduler] [${acc.label}] 巡检异常: ${err.message}`);

      // 1. Token 失效处理：优先尝试利用保存的账号密码自动无感重登
      if (err.isTokenExpired) {
        const phone = decryptText(acc.phone_encrypted);
        const password = decryptText(acc.password_encrypted);

        if (phone && password) {
          try {
            console.log(`[Scheduler] [${acc.label}] 检测到 Token 失效，尝试用账号密码自动无感刷新...`);
            const loginRes = await loginWithPassword(phone, password);

            let newSurplus = acc.pause_surplus_seconds || 0;
            let newStatus = acc.status;
            let newRecoverTime = acc.recover_time || '';
            try {
              const freshTimeLog = await fetchTimeLog(loginRes.token);
              newSurplus = freshTimeLog.pauseSurplusSeconds;
              newStatus = freshTimeLog.isAccelerating ? 'accelerating' : 'paused';
              newRecoverTime = freshTimeLog.recoverTime || '';
            } catch (timeErr: any) {
              console.warn(`[Scheduler] [${acc.label}] 刷新后获取实时状态提示: ${timeErr.message}`);
            }

            db.prepare(`
              UPDATE accounts SET
                account_token = ?,
                token_expiry = ?,
                status = ?,
                recover_time = ?,
                pause_surplus_seconds = ?,
                token_expired_notified = 0,
                consecutive_fails = 0,
                last_fail_notified = 0,
                last_checked_at = ?,
                error_message = '',
                updated_at = ?
              WHERE id = ?
            `).run(
              loginRes.token,
              loginRes.expiryTime,
              newStatus,
              newRecoverTime,
              newSurplus,
              new Date().toISOString(),
              new Date().toISOString(),
              acc.id
            );
            addAuditLog('token_auto_refreshed', `Token 已自动通过密码无感刷新成功 (剩余 ${(newSurplus / 3600).toFixed(1)} 小时): ${acc.label}`, acc.id);
            console.log(`[Scheduler] [${acc.label}] Token 自动刷新成功，有效期至: ${loginRes.expiryTime}，剩余时长: ${(newSurplus / 3600).toFixed(1)} 小时`);
            continue;
          } catch (loginErr: any) {
            console.error(`[Scheduler] [${acc.label}] 自动无感重登失败: ${loginErr.message}`);
          }
        }

        // 若未保存密码或自动重登失败，则触发去重差分告警 (只告警一次，不重复轰炸)
        if (acc.token_expired_notified !== 1) {
          await sendWebhookNotification({
            event: 'token_expired',
            accountId: acc.id,
            accountLabel: acc.label,
            title: `[Token 失效] 登录令牌已失效 - ${acc.label}`,
            content: `账号【${acc.label}】的雷神登录 Token 已失效，请在 Control Panel 重新换取或填入新 Token！`,
          });
          db.prepare(`UPDATE accounts SET token_expired_notified = 1 WHERE id = ?`).run(acc.id);
          addAuditLog('token_expired', `Token 失效已推 Webhook: ${acc.label}`, acc.id);
        } else {
          console.log(`[Scheduler] [${acc.label}] Token 仍失效，已去重跳过重复推送`);
        }
      }

      // 2. 连续失败检测与去重差分告警
      const currentFails = (acc.consecutive_fails || 0) + 1;
      let shouldNotifyFail = false;

      if (currentFails >= maxFailCount && acc.last_fail_notified !== 1) {
        shouldNotifyFail = true;
      }

      db.prepare(`
        UPDATE accounts SET
          status = 'error',
          consecutive_fails = ?,
          last_fail_notified = CASE WHEN ? = 1 THEN 1 ELSE last_fail_notified END,
          error_message = ?,
          updated_at = ?
        WHERE id = ?
      `).run(
        currentFails,
        shouldNotifyFail ? 1 : 0,
        err.message,
        new Date().toISOString(),
        acc.id
      );

      if (shouldNotifyFail) {
        await sendWebhookNotification({
          event: 'token_expired',
          accountId: acc.id,
          accountLabel: acc.label,
          title: `[巡检失败] 连续 ${currentFails} 次巡检失败 - ${acc.label}`,
          content: `账号【${acc.label}】已连续 ${currentFails} 次请求异常（达到告警阈值 ${maxFailCount} 次）！\n最新错误原因：${err.message}\n请检查网络连接或接口状态。`,
          data: { currentFails, maxFailCount, error: err.message },
        });
        addAuditLog('consecutive_fails', `连续 ${currentFails} 次失败触发告警: ${acc.label}`, acc.id);
      }
    }
  }
}

/**
 * 启动调度主循环 (while true + getTimeout)
 */
export async function startSchedulerLoop() {
  console.log(`[Scheduler] 守护主循环已启动 (while true)`);

  while (schedulerRunning) {
    try {
      await runInspectionCycle();
    } catch (err: any) {
      console.error(`[Scheduler] 循环周期出现未捕获异常:`, err);
    }

    const timeoutMs = getTimeout();
    const nextTime = new Date(Date.now() + timeoutMs);
    currentLoopState.nextRunAt = nextTime.toISOString();
    currentLoopState.nextRunAtMs = nextTime.getTime();
    console.log(`[Scheduler] 下次巡检时间: ${nextTime.toLocaleTimeString()} (${Math.round(timeoutMs / 60000)} 分钟后)`);

    await sleep(timeoutMs);
  }
}
