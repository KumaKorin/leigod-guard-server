/**
 * 雷神守护 - Windows 本地游戏进程监听轻量客户端 (Node.js 原生零依赖)
 * 作用：在打游戏电脑上运行，检测到所有游戏退出且 5 分钟内无游戏启动，自动向软路由服务端发起 HMAC 签名暂停请求。
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';

const execFileAsync = promisify(execFile);

// ==========================================
// 客户端配置 (请修改为你的软路由 IP 与 Control Panel 中的 HMAC 密钥)
// ==========================================
const CONFIG = {
  // 软路由服务端地址
  SERVER_URL: 'http://192.168.1.1:9178',

  // HMAC 密钥 (在软路由 Control Panel -> 策略设置 中一键复制)
  HMAC_SECRET: 'YOUR_HMAC_SECRET_HERE',

  // 监控的游戏进程名单 (不区分大小写)
  GAMES: [
    'cs2.exe',
    'csgo.exe',
    'gta5.exe',
    'dota2.exe',
    'apex.exe',
    'r5apex.exe',
    'valorant.exe',
    'valorant-win64-shipping.exe',
    'genshinimpact.exe',
    'starrail.exe',
    'pubg.exe',
    'tslgame.exe',
    'blackmythwukong.exe',
    'steam.exe', // 如果想关掉 Steam 时再暂停，可以加上 steam.exe
  ],

  // 退出游戏后的缓冲等待时间（秒，防止意外闪退或重启游戏）
  GRACE_SECONDS: 300,

  // 本地进程扫描间隔（秒）
  SCAN_INTERVAL_SECONDS: 10,
};

let inGame = false;
let graceDeadline = 0;

async function getRunningProcesses() {
  try {
    const { stdout } = await execFileAsync('tasklist', ['/fo', 'csv', '/nh']);
    const procs = new Set();
    const lines = stdout.split('\r\n');
    for (const line of lines) {
      const match = line.match(/^"([^"]+)"/);
      if (match) procs.add(match[1].toLowerCase());
    }
    return procs;
  } catch (err) {
    console.error('获取系统进程失败:', err.message);
    return new Set();
  }
}

async function triggerServerPause() {
  const ts = Date.now();
  const payloadToSign = `pause:${ts}`;
  const sig = crypto.createHmac('sha256', CONFIG.HMAC_SECRET).update(payloadToSign).digest('hex');

  try {
    const res = await fetch(`${CONFIG.SERVER_URL}/api/local/pause`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-timestamp': String(ts),
        'x-signature': sig,
      },
      body: JSON.stringify({ timestamp: ts }),
    });

    const data = await res.json();
    if (res.ok) {
      console.log(`[Local Client] 成功通知软路由暂停加速！`, data);
    } else {
      console.warn(`[Local Client] 软路由返回错误:`, data);
    }
  } catch (err) {
    console.error(`[Local Client] 连接软路由失败:`, err.message);
  }
}

async function loop() {
  const procs = await getRunningProcesses();
  let foundGame = '';

  for (const game of CONFIG.GAMES) {
    if (procs.has(game.toLowerCase())) {
      foundGame = game;
      break;
    }
  }

  const now = Date.now();

  if (foundGame) {
    if (!inGame) {
      console.log(`[Local Client] 检测到游戏运行: ${foundGame}`);
      inGame = true;
    }
    graceDeadline = 0;
  } else {
    if (inGame) {
      console.log(`[Local Client] 游戏已退出，启动 ${CONFIG.GRACE_SECONDS} 秒宽限倒计时...`);
      inGame = false;
      graceDeadline = now + CONFIG.GRACE_SECONDS * 1000;
    } else if (graceDeadline > 0) {
      const leftSec = Math.ceil((graceDeadline - now) / 1000);
      if (leftSec <= 0) {
        console.log(`[Local Client] 宽限期结束，向软路由发送暂停请求...`);
        graceDeadline = 0;
        await triggerServerPause();
      } else {
        console.log(`[Local Client] 宽限倒计时中: 剩余 ${leftSec} 秒`);
      }
    }
  }

  setTimeout(loop, CONFIG.SCAN_INTERVAL_SECONDS * 1000);
}

console.log('====================================================');
console.log('⚡ 雷神守护 - Windows 本地进程监听客户端');
console.log(`目标服务端: ${CONFIG.SERVER_URL}`);
console.log('====================================================');
loop();
