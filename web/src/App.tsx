import React, { useState, useEffect, useCallback } from 'react';
import { request, setToken, clearToken } from './api';
import {
  ShieldCheck,
  Clock,
  Play,
  Pause,
  RefreshCw,
  Plus,
  Trash2,
  Edit3,
  Sliders,
  FileText,
  Lock,
  Copy,
  CheckCircle2,
  LogOut,
  KeyRound,
  AlertCircle,
  Users,
  Check,
  Eye,
  EyeOff,
  Layers,
  Send,
  UserCheck,
} from 'lucide-react';

interface AuthState {
  mode: 'passport' | 'token';
  passportEnabled: boolean;
  authenticated: boolean;
  authMethod: 'passport' | 'token' | null;
  user: {
    subjectId: string;
    subjectType: string;
    subjectName: string;
  } | null;
}

function formatLocalNextTime(isoStr?: string, ms?: number) {
  if (!isoStr && !ms) return '计算中...';
  try {
    const d = ms ? new Date(ms) : new Date(isoStr!);
    if (isNaN(d.getTime())) return '计算中...';
    // 强制使用本地浏览器时区 24 小时制 HH:mm:ss
    const timeStr = d.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const diffMins = Math.max(0, Math.round((d.getTime() - Date.now()) / 60000));
    return `${timeStr} (约 ${diffMins} 分钟后)`;
  } catch (e) {
    return '计算中...';
  }
}

function formatLocalTime(isoStr?: string) {
  if (!isoStr) return '-';
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return '-';
    return d.toLocaleString([], {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch (e) {
    return isoStr;
  }
}

function formatLogEvent(event?: string) {
  const ev = event || '';
  const map: Record<string, { label: string; badge: string }> = {
    token_refreshed: { label: 'Token 刷新', badge: 'badge-success' },
    token_auto_refreshed: { label: '自动续期重登', badge: 'badge-success' },
    token_expired: { label: 'Token 失效', badge: 'badge-error' },
    token_expire_warn: { label: '到期预警', badge: 'badge-warning' },
    manual_pause: { label: '手动暂停', badge: 'badge-info' },
    manual_recover: { label: '手动恢复', badge: 'badge-success' },
    force_pause: { label: '超时强切', badge: 'badge-error' },
    ladder_warning: { label: '阶梯预警', badge: 'badge-warning' },
    action_token_used: { label: '快捷控制执行', badge: 'badge-info' },
    account_created: { label: '添加账号', badge: 'badge-info' },
    account_updated: { label: '更新账号', badge: 'badge-info' },
    account_deleted: { label: '删除账号', badge: 'badge-error' },
    delay_set: { label: '设置延时', badge: 'badge-warning' },
    delay_cleared: { label: '清除延时', badge: 'badge-info' },
    token_regenerated: { label: 'Token 重置', badge: 'badge-warning' },
    passport_login: { label: 'Passport 登录', badge: 'badge-success' },
    passport_login_denied: { label: 'Passport 拒绝', badge: 'badge-danger' },
    passport_logout: { label: 'Passport 登出', badge: 'badge-muted' },
    passport_token_rotated: { label: '会话轮换', badge: 'badge-info' },
    consecutive_fails: { label: '请求异常', badge: 'badge-error' },
    recovered: { label: '状态恢复', badge: 'badge-success' },
  };
  return map[ev] || { label: ev || '操作记录', badge: 'badge-info' };
}

export default function App() {
  const [initChecked, setInitChecked] = useState(false);
  const [authState, setAuthState] = useState<AuthState>({
    mode: 'token',
    passportEnabled: false,
    authenticated: false,
    authMethod: null,
    user: null,
  });
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [authError, setAuthError] = useState('');
  const [passportRedirecting, setPassportRedirecting] = useState(false);
  const [loopState, setLoopState] = useState<any>(null);

  // 导航 Tab: 'accounts' | 'settings' | 'logs'
  const [currentTab, setCurrentTab] = useState<'accounts' | 'settings' | 'logs'>('accounts');

  // 数据列表
  const [accounts, setAccounts] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [config, setConfig] = useState<any>({
    active_interval_minutes: 10,
    idle_interval_minutes: 30,
    ladder_start_minutes: 120,
    force_pause_minutes: 480,
    max_fail_count: 3,
    external_url: '',
    webhook_url: '',
    webhook_secret: '',
    webhook_template: '',
    webhook_headers: '',
    hmac_secret: '',
    master_token: '',
    token_from_env: false,
    passport_source: 'db',
    passport_enabled: false,
    passport_db_enabled: false,
    passport_app_id: '',
    passport_app_secret: '',
    passport_has_secret: false,
    passport_api_base: 'https://passport.miaomc.cn/api/v1',
    passport_callback_url: '',
    passport_suggested_callback_url: '',
    passport_allowed_subjects: '',
    passport_allowed_subjects_from_env: false,
    passport_callback_from_env: false,
    delayed_until: 0,
    delay_reason: '',
  });

  // Modal 状态
  const [showAccountModal, setShowAccountModal] = useState(false);
  const [editingAccount, setEditingAccount] = useState<any>({
    id: null,
    label: '',
    token: '',
    phone: '',
    password: '',
    mode: 'guard',
  });
  const [showPassword, setShowPassword] = useState(false);
  const [tokenVerifyResult, setTokenVerifyResult] = useState<{
    loading: boolean;
    valid?: boolean;
    message?: string;
  } | null>(null);

  // 快捷操作 (Action Token 移动端页面)
  const [actionToken, setActionToken] = useState<string | null>(null);
  const [actionDoneMessage, setActionDoneMessage] = useState<string | null>(null);
  const [actionChecking, setActionChecking] = useState(false);
  const [actionInfo, setActionInfo] = useState<{
    valid: boolean;
    accountLabel?: string;
    status?: string;
    surplusHours?: string;
    recoverTime?: string;
    error?: string;
  } | null>(null);

  // 表单状态
  const [loginToken, setLoginToken] = useState('');
  const [showLoginToken, setShowLoginToken] = useState(false);
  const [showMasterToken, setShowMasterToken] = useState(false);
  const [showPassportSecret, setShowPassportSecret] = useState(false);
  const [copiedHmac, setCopiedHmac] = useState(false);
  const [copiedMasterToken, setCopiedMasterToken] = useState(false);
  const [copiedCallbackUrl, setCopiedCallbackUrl] = useState(false);
  const [copiedSubjectId, setCopiedSubjectId] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [regeneratingToken, setRegeneratingToken] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);

  // 检查 URL 是否带 action token 或 auth_error
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token');
    if (window.location.pathname === '/action' && token) {
      setActionToken(token);
      setActionChecking(true);
      request(`/api/action/info?token=${token}`)
        .then((res) => {
          setActionInfo(res);
          setActionChecking(false);
        })
        .catch((err) => {
          setActionInfo({ valid: false, error: err.message || '操作凭证无效或已失效' });
          setActionChecking(false);
        });
      return;
    }

    const errMsg = params.get('auth_error');
    if (errMsg) {
      setAuthError(errMsg);
      params.delete('auth_error');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', nextUrl);
    }
  }, []);

  const checkStatus = useCallback(async () => {
    try {
      const res = await request('/api/status');
      const nextAuth: AuthState = res.auth || {
        mode: 'token',
        passportEnabled: false,
        authenticated: false,
        authMethod: null,
        user: null,
      };
      setAuthState(nextAuth);
      setIsLoggedIn(Boolean(nextAuth.authenticated));
      if (res.loopState) {
        setLoopState(res.loopState);
      }
      setInitChecked(true);
    } catch (err: any) {
      console.error(err);
      setInitChecked(true);
    }
  }, []);

  // 检查登录与认证模式状态
  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  // 监听会话失效事件（避免直接 reload 导致死循环）
  useEffect(() => {
    const onAuthExpired = () => {
      setIsLoggedIn(false);
      setAuthState((prev) => ({
        ...prev,
        authenticated: false,
        authMethod: null,
        user: null,
      }));
      void checkStatus();
    };
    window.addEventListener('leigod-auth-expired', onAuthExpired);
    return () => window.removeEventListener('leigod-auth-expired', onAuthExpired);
  }, [checkStatus]);

  // 轮询仪表盘状态 (每 15 秒同步一次)
  useEffect(() => {
    if (isLoggedIn && !actionToken) {
      fetchDashboardData();
      const timer = setInterval(fetchDashboardData, 15000);
      return () => clearInterval(timer);
    }
  }, [isLoggedIn, actionToken]);

  async function fetchConfigData() {
    const confRes = await request('/api/config');
    setConfig({
      ...(confRes || {}),
      passport_app_secret: '',
    });
  }

  async function fetchDashboardData() {
    try {
      const [accRes, loopRes] = await Promise.all([
        request('/api/accounts'),
        request('/api/status/loop'),
      ]);
      setAccounts(accRes || []);
      setLoopState(loopRes);

      if (currentTab === 'logs') {
        const logRes = await request('/api/logs');
        setLogs(logRes || []);
      }
    } catch (err: any) {
      console.error('Fetch dashboard data error:', err);
    }
  }

  // 切换 Tab
  function handleTabChange(tab: 'accounts' | 'settings' | 'logs') {
    setCurrentTab(tab);
    if (tab === 'settings') {
      fetchConfigData().catch(console.error);
    } else if (tab === 'logs') {
      request('/api/logs').then(setLogs).catch(console.error);
    }
  }

  // Token 登录
  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    try {
      const res = await request('/api/login', {
        method: 'POST',
        body: JSON.stringify({ token: loginToken.trim() }),
      });
      setToken(res.token);
      setLoginToken('');
      setIsLoggedIn(true);
      await checkStatus();
      fetchDashboardData();
    } catch (err: any) {
      setAuthError(err.message || '访问 Token 错误');
    }
  }

  // MIAOMC Passport 登录
  async function handlePassportLogin() {
    setAuthError('');
    setPassportRedirecting(true);
    try {
      const res = await request('/api/auth/passport/login', { method: 'POST' });
      if (res.redirectUrl) {
        window.location.href = res.redirectUrl;
        return;
      }
      throw new Error('未获取到 Passport 授权跳转地址');
    } catch (err: any) {
      setAuthError(err.message || '发起 MIAOMC Passport 登录失败');
      setPassportRedirecting(false);
    }
  }

  // 登出
  async function handleLogout() {
    try {
      await request('/api/auth/logout', { method: 'POST' });
    } catch {
      // 忽略网络错误，强制清理本地状态
    }
    clearToken();
    setIsLoggedIn(false);
    setAuthState((prev) => ({
      ...prev,
      authenticated: false,
      authMethod: null,
      user: null,
    }));
    setCurrentTab('accounts');
    await checkStatus();
  }

  // 延时快捷操作
  async function handleQuickDelay(hours: number) {
    try {
      await request('/api/delay', {
        method: 'POST',
        body: JSON.stringify({ hours }),
      });
      fetchDashboardData();
    } catch (err: any) {
      alert(err.message);
    }
  }

  // 账号操作：暂停/恢复
  async function handlePauseAccount(id: number) {
    try {
      await request(`/api/accounts/${id}/pause`, { method: 'POST' });
      fetchDashboardData();
    } catch (err: any) {
      alert(err.message);
    }
  }

  async function handleRecoverAccount(id: number) {
    try {
      await request(`/api/accounts/${id}/recover`, { method: 'POST' });
      fetchDashboardData();
    } catch (err: any) {
      alert(err.message);
    }
  }

  // 单账号在线校验 Token 与真实状态
  async function handleVerifyAccount(id: number, label: string) {
    try {
      const res = await request(`/api/accounts/${id}/verify`, { method: 'POST' });
      alert(`账号【${label}】校验通过！\n当前状态: ${res.isAccelerating ? '加速中' : '已暂停'}\n剩余总时长: ${res.surplusHours} 小时`);
      fetchDashboardData();
    } catch (err: any) {
      alert(`账号【${label}】校验失败: ${err.message}`);
      fetchDashboardData();
    }
  }

  // 刷新 Token（密码自动重登换取）
  async function handleRefreshToken(id: number, label: string) {
    try {
      const res = await request(`/api/accounts/${id}/refresh-token`, { method: 'POST' });
      alert(`账号【${label}】Token 刷新成功！\n有效期至: ${res.tokenExpiry || '7 天后'}\n剩余可用时长: ${res.surplusHours || '0'} 小时`);
      fetchDashboardData();
    } catch (err: any) {
      alert(`刷新 Token 失败: ${err.message}`);
    }
  }

  // 模态框中：独立即时测试输入的 Token
  async function handleTestInputToken() {
    if (!editingAccount.token) {
      alert('请先填入 Token 再测试');
      return;
    }
    setTokenVerifyResult({ loading: true });
    try {
      const res = await request('/api/token/verify', {
        method: 'POST',
        body: JSON.stringify({ token: editingAccount.token }),
      });
      setTokenVerifyResult({
        loading: false,
        valid: true,
        message: `Token 校验通过！剩余可用时长: ${res.surplusHours} 小时 (${res.isAccelerating ? '当前正在加速' : '当前已暂停'})`,
      });
    } catch (err: any) {
      setTokenVerifyResult({
        loading: false,
        valid: false,
        message: err.message || 'Token 校验失败',
      });
    }
  }

  // 保存账号
  async function handleSaveAccount(e: React.FormEvent) {
    e.preventDefault();
    try {
      await request('/api/accounts', {
        method: 'POST',
        body: JSON.stringify(editingAccount),
      });
      setShowAccountModal(false);
      setEditingAccount({ id: null, label: '', token: '', phone: '', password: '', mode: 'guard' });
      setTokenVerifyResult(null);
      fetchDashboardData();
    } catch (err: any) {
      alert(err.message);
    }
  }

  // 删除账号
  async function handleDeleteAccount(id: number, label: string) {
    if (!confirm(`确定要删除账号【${label}】吗？`)) return;
    try {
      await request(`/api/accounts/${id}`, { method: 'DELETE' });
      fetchDashboardData();
    } catch (err: any) {
      alert(err.message);
    }
  }

  // 保存系统设置
  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    setSavingConfig(true);
    try {
      const payload: any = { ...config };
      if (!payload.passport_app_secret) {
        delete payload.passport_app_secret;
      }
      const res = await request('/api/config', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res.newToken) {
        setToken(res.newToken);
      }
      await fetchConfigData();
      await checkStatus();
      alert('系统配置已成功保存！');
    } catch (err: any) {
      alert(`保存失败: ${err.message}`);
    } finally {
      setSavingConfig(false);
    }
  }

  // 重置面板访问 Token
  async function handleRegenerateToken() {
    if (!confirm('确定要重置面板访问 Token 吗？重置后旧 Token 将立即失效。')) return;
    setRegeneratingToken(true);
    try {
      const res = await request('/api/config', {
        method: 'POST',
        body: JSON.stringify({ regenerate_token: true }),
      });
      if (res.newToken) {
        setToken(res.newToken);
        setConfig((prev: any) => ({ ...prev, master_token: res.newToken }));
        setShowMasterToken(true);
      }
      alert('面板访问 Token 已重置，请妥善保存新 Token！');
    } catch (err: any) {
      alert(`重置失败: ${err.message}`);
    } finally {
      setRegeneratingToken(false);
    }
  }

  function handleAllowOnlyCurrentSubject() {
    const sid = authState.user?.subjectId;
    if (!sid) return;
    const existing = String(config.passport_allowed_subjects || '')
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!existing.includes(sid)) {
      existing.push(sid);
    }
    setConfig((prev: any) => ({
      ...prev,
      passport_allowed_subjects: existing.join(', '),
    }));
  }

  // 测试 Webhook 发送
  async function handleTestWebhook() {
    setTestingWebhook(true);
    try {
      const res = await request('/api/webhook/test', { method: 'POST' });
      if (res.success) {
        alert('测试 Webhook 推送成功！请在接收终端查收。');
      } else {
        alert(`测试 Webhook 失败: ${res.error}`);
      }
    } catch (err: any) {
      alert(`测试发送失败: ${err.message}`);
    } finally {
      setTestingWebhook(false);
    }
  }

  // 应用 Webhook 模板预设
  function applyTemplatePreset(type: string) {
    let tpl = '';
    let hdrs = '';

    if (type === 'telegram_md_table') {
      tpl = JSON.stringify(
        {
          message:
            '# {{title}}\n\n> {{content}}\n\n| 监控项目 | 实时数值 |\n| :--- | :--- |\n| 账号标签 | **{{accountLabel}}** |\n| 连续加速 | **{{elapsedMinutes}} 分钟 ({{elapsedHours}} 小时)** |\n| 剩余可用 | **{{surplusHours}} 小时** |\n| 触发事件 | `{{event}}` |\n\n---\n👉 [快捷控制面板]({{actionUrl}})',
        },
        null,
        2
      );
      hdrs = JSON.stringify({ 'Content-Type': 'application/json' }, null, 2);
    } else if (type === 'feishu_card') {
      tpl = JSON.stringify(
        {
          msg_type: 'interactive',
          card: {
            header: { title: { tag: 'plain_text', content: '{{title}}' } },
            elements: [
              { tag: 'markdown', content: '{{content}}' },
              {
                tag: 'div',
                text: {
                  tag: 'lark_md',
                  content:
                    '**目标账号**: {{accountLabel}}\n**连续加速**: {{elapsedMinutes}} 分钟\n**剩余时长**: {{surplusHours}} 小时',
                },
              },
              {
                tag: 'action',
                actions: [
                  {
                    tag: 'button',
                    text: { tag: 'plain_text', content: '打开快捷控制面板' },
                    type: 'primary',
                    url: '{{actionUrl}}',
                  },
                ],
              },
            ],
          },
        },
        null,
        2
      );
      hdrs = JSON.stringify({ 'Content-Type': 'application/json' }, null, 2);
    } else if (type === 'dingtalk_md') {
      tpl = JSON.stringify(
        {
          msgtype: 'actionCard',
          actionCard: {
            title: '{{title}}',
            text: '### {{title}}\n\n{{content}}\n\n- **账号**: {{accountLabel}}\n- **连续加速**: {{elapsedMinutes}} 分钟\n- **剩余时长**: {{surplusHours}} 小时',
            singleTitle: '快捷控制面板',
            singleURL: '{{actionUrl}}',
          },
        },
        null,
        2
      );
      hdrs = JSON.stringify({ 'Content-Type': 'application/json' }, null, 2);
    } else if (type === 'wecom_md') {
      tpl = JSON.stringify(
        {
          msgtype: 'markdown',
          markdown: {
            content:
              '### {{title}}\n\n>{{content}}\n\n> 账号: <font color="comment">{{accountLabel}}</font>\n> 连续加速: <font color="warning">{{elapsedMinutes}} 分钟</font>\n> 剩余可用: <font color="info">{{surplusHours}} 小时</font>\n\n[点击打开快捷操作面板]({{actionUrl}})',
          },
        },
        null,
        2
      );
      hdrs = JSON.stringify({ 'Content-Type': 'application/json' }, null, 2);
    }

    setConfig({
      ...config,
      webhook_template: tpl,
      webhook_headers: hdrs || config.webhook_headers,
    });
  }

  // 移动端 Action 执行操作
  async function handleExecuteAction(action: 'pause' | 'delay', hours?: number) {
    if (!actionToken) return;
    setActionLoading(true);
    try {
      const res = await request('/api/action/execute', {
        method: 'POST',
        body: JSON.stringify({ token: actionToken, action, hours }),
      });
      setActionDoneMessage(res.message || '操作执行成功！');
    } catch (err: any) {
      alert(`操作失败: ${err.message}`);
    } finally {
      setActionLoading(false);
    }
  }

  // 复制本地鉴权 HMAC 密钥
  function handleCopyHmac() {
    if (!config.hmac_secret) return;
    navigator.clipboard.writeText(config.hmac_secret);
    setCopiedHmac(true);
    setTimeout(() => setCopiedHmac(false), 2000);
  }

  function handleCopyMasterToken() {
    if (!config.master_token) return;
    navigator.clipboard.writeText(config.master_token);
    setCopiedMasterToken(true);
    setTimeout(() => setCopiedMasterToken(false), 2000);
  }

  function handleCopyCallbackUrl() {
    const url = config.passport_callback_url || config.passport_suggested_callback_url;
    if (!url) return;
    navigator.clipboard.writeText(url);
    setCopiedCallbackUrl(true);
    setTimeout(() => setCopiedCallbackUrl(false), 2000);
  }

  function handleCopySubjectId() {
    if (!authState.user?.subjectId) return;
    navigator.clipboard.writeText(authState.user.subjectId);
    setCopiedSubjectId(true);
    setTimeout(() => setCopiedSubjectId(false), 2000);
  }

  // 1. 如果是移动端快捷 Action 控制页面
  if (actionToken) {
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '100vh',
          padding: 20,
        }}
      >
        <div className="card" style={{ maxWidth: 440, width: '100%', textAlign: 'center' }}>
          <div
            style={{
              width: 52,
              height: 52,
              borderRadius: '50%',
              background: 'rgba(37, 99, 235, 0.15)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 16px',
              color: 'var(--accent-primary)',
            }}
          >
            <ShieldCheck size={28} />
          </div>

          <h2 style={{ fontSize: 20, fontWeight: 600, marginBottom: 8 }}>雷神加速器 · 快捷控制</h2>

          {actionChecking ? (
            <div style={{ padding: '30px 0', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
              <RefreshCw size={18} className="animate-spin" /> 正在校验操作凭证...
            </div>
          ) : actionInfo && !actionInfo.valid ? (
            <div
              style={{
                background: 'rgba(239, 68, 68, 0.1)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                padding: '24px 16px',
                borderRadius: 8,
                color: '#f87171',
                marginTop: 12,
              }}
            >
              <AlertCircle size={36} style={{ margin: '0 auto 12px' }} />
              <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 6 }}>操作凭证已失效</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{actionInfo.error || '该链接已超时过期或已被使用'}</div>
            </div>
          ) : actionDoneMessage ? (
            <div
              style={{
                background: 'rgba(16, 185, 129, 0.1)',
                border: '1px solid rgba(16, 185, 129, 0.3)',
                padding: '24px 16px',
                borderRadius: 8,
                color: '#34d399',
                marginTop: 12,
              }}
            >
              <CheckCircle2 size={36} style={{ margin: '0 auto 12px' }} />
              <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 4 }}>{actionDoneMessage}</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>窗口可直接关闭</div>
            </div>
          ) : (
            <>
              {actionInfo && (
                <div
                  style={{
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    padding: '10px 14px',
                    marginBottom: 20,
                    fontSize: 13,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <span style={{ fontWeight: 500 }}>{actionInfo.accountLabel}</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {actionInfo.status === 'accelerating' ? (
                      <span className="badge badge-warning">
                        <span className="badge-dot" /> 加速中
                      </span>
                    ) : (
                      <span className="badge badge-success">
                        <span className="badge-dot" /> 已暂停
                      </span>
                    )}
                    <span style={{ color: 'var(--text-muted)' }}>剩余 {actionInfo.surplusHours}h</span>
                  </div>
                </div>
              )}

              <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginBottom: 20, lineHeight: 1.5 }}>
                请选择你要对该账号执行的操作：
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <button
                  disabled={actionLoading}
                  onClick={() => handleExecuteAction('delay', 1)}
                  style={{
                    padding: '12px',
                    background: 'var(--accent-primary)',
                    color: '#fff',
                    fontSize: 14,
                  }}
                >
                  <Clock size={16} /> 延时 1 小时 (暂不暂停)
                </button>
                <button
                  disabled={actionLoading}
                  onClick={() => handleExecuteAction('delay', 2)}
                  style={{
                    padding: '12px',
                    background: 'var(--accent-primary)',
                    color: '#fff',
                    fontSize: 14,
                  }}
                >
                  <Clock size={16} /> 延时 2 小时 (继续游戏)
                </button>
                <button
                  disabled={actionLoading}
                  onClick={() => handleExecuteAction('delay', 4)}
                  style={{
                    padding: '12px',
                    background: 'var(--accent-primary)',
                    color: '#fff',
                    fontSize: 14,
                  }}
                >
                  <Clock size={16} /> 延时 4 小时 (通宵激战)
                </button>
                <button
                  disabled={actionLoading}
                  onClick={() => handleExecuteAction('pause')}
                  style={{
                    padding: '12px',
                    background: '#dc2626',
                    color: '#fff',
                    fontSize: 14,
                    marginTop: 6,
                  }}
                >
                  <Pause size={16} /> 立即切断暂停加速
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  if (!initChecked) {
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100vh',
          color: 'var(--text-muted)',
          gap: 8,
        }}
      >
        <RefreshCw size={18} className="animate-spin" /> 加载系统状态中...
      </div>
    );
  }

  // 2. 登录界面：已连接 MIAOMC Passport 时仅展示 Passport 登录；未连接时仅展示 Token 登录
  if (!isLoggedIn) {
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '100vh',
          padding: 20,
        }}
      >
        <div className="card" style={{ maxWidth: 400, width: '100%' }}>
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: 12,
              background: 'rgba(37, 99, 235, 0.15)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 16px',
              color: 'var(--accent-primary)',
            }}
          >
            <ShieldCheck size={26} />
          </div>
          <h2 style={{ fontSize: 18, fontWeight: 600, textAlign: 'center', marginBottom: 6 }}>
            登录雷神守护控制面板
          </h2>

          {authState.passportEnabled ? (
            <>
              <p
                style={{
                  color: 'var(--text-secondary)',
                  fontSize: 13,
                  textAlign: 'center',
                  marginBottom: 18,
                }}
              >
                当前已连接 MIAOMC Passport 统一认证服务
              </p>

              {authError && (
                <div
                  style={{
                    marginBottom: 16,
                    padding: '10px 12px',
                    borderRadius: 8,
                    fontSize: 12,
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    background: 'rgba(239, 68, 68, 0.1)',
                    color: '#f87171',
                    border: '1px solid rgba(239, 68, 68, 0.3)',
                    lineHeight: 1.5,
                  }}
                >
                  <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                  <span>{authError}</span>
                </div>
              )}

              <button
                type="button"
                disabled={passportRedirecting}
                onClick={handlePassportLogin}
                style={{
                  width: '100%',
                  background: 'var(--accent-primary)',
                  color: '#fff',
                  padding: '12px',
                  fontSize: 14,
                }}
              >
                {passportRedirecting ? (
                  <>
                    <RefreshCw size={15} className="animate-spin" /> 正在跳转至 Passport...
                  </>
                ) : (
                  <>
                    <UserCheck size={16} /> 使用 MIAOMC Passport 登录
                  </>
                )}
              </button>
            </>
          ) : (
            <>
              <p
                style={{
                  color: 'var(--text-secondary)',
                  fontSize: 13,
                  textAlign: 'center',
                  marginBottom: 18,
                }}
              >
                输入访问 Token 以管理账号与守护策略
              </p>

              {authError && (
                <div
                  style={{
                    marginBottom: 16,
                    padding: '10px 12px',
                    borderRadius: 8,
                    fontSize: 12,
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    background: 'rgba(239, 68, 68, 0.1)',
                    color: '#f87171',
                    border: '1px solid rgba(239, 68, 68, 0.3)',
                    lineHeight: 1.5,
                  }}
                >
                  <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                  <span>{authError}</span>
                </div>
              )}

              <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: 6,
                    }}
                  >
                    <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>访问 Token</label>
                    <button
                      type="button"
                      onClick={() => setShowLoginToken(!showLoginToken)}
                      style={{ background: 'transparent', color: 'var(--text-muted)', padding: 0 }}
                    >
                      {showLoginToken ? <EyeOff size={13} /> : <Eye size={13} />}
                    </button>
                  </div>
                  <input
                    type={showLoginToken ? 'text' : 'password'}
                    value={loginToken}
                    onChange={(e) => setLoginToken(e.target.value)}
                    placeholder="输入服务端启动日志中的访问 Token"
                    style={{ fontFamily: 'monospace', fontSize: 13 }}
                    required
                    autoFocus
                  />
                </div>
                <button
                  type="submit"
                  style={{
                    marginTop: 6,
                    background: 'var(--accent-primary)',
                    color: '#fff',
                    padding: '11px',
                  }}
                >
                  <KeyRound size={15} /> 使用 Token 登录
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    );
  }

  // 4. 主控制面板
  return (
    <div style={{ maxWidth: 1040, margin: '0 auto', padding: '24px 16px', minHeight: '100vh' }}>
      {/* 顶部 Header */}
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 24,
          paddingBottom: 16,
          borderBottom: '1px solid var(--border)',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div
            style={{
              width: 38,
              height: 38,
              borderRadius: 10,
              background: 'rgba(37, 99, 235, 0.15)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--accent-primary)',
            }}
          >
            <ShieldCheck size={22} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h1 style={{ fontSize: 17, fontWeight: 700, letterSpacing: '-0.3px' }}>
                雷神守护 Leigod Guard
              </h1>
              {loopState?.isDelaying ? (
                <span className="badge badge-warning">
                  <span className="badge-dot" /> 延时保护中
                </span>
              ) : (
                <span className="badge badge-success">
                  <span className="badge-dot" /> 守护循环运行中
                </span>
              )}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
              下次轮询: {formatLocalNextTime(loopState?.nextRunAt, loopState?.nextRunAtMs)}
            </div>
          </div>
        </div>

        {/* 顶部快捷操作 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {loopState?.isDelaying ? (
            <button
              onClick={() => handleQuickDelay(0)}
              style={{
                background: 'rgba(239, 68, 68, 0.15)',
                color: '#f87171',
                border: '1px solid rgba(239, 68, 68, 0.3)',
              }}
            >
              取消延时
            </button>
          ) : (
            <>
              <button
                onClick={() => handleQuickDelay(1)}
                style={{ background: 'var(--bg-secondary)', color: 'var(--text-secondary)' }}
                title="延时 1 小时不对加速进行切断"
              >
                +1h 延时
              </button>
              <button
                onClick={() => handleQuickDelay(2)}
                style={{ background: 'var(--bg-secondary)', color: 'var(--text-secondary)' }}
                title="延时 2 小时不对加速进行切断"
              >
                +2h 延时
              </button>
            </>
          )}

          <button
            onClick={() => request('/api/inspection/trigger', { method: 'POST' }).then(fetchDashboardData)}
            style={{
              background: 'var(--bg-secondary)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border)',
            }}
            title="立即触发全局轮询"
          >
            <RefreshCw size={14} /> 立即巡检
          </button>

          {authState.authMethod === 'passport' && authState.user && (
            <span
              className="badge badge-info"
              title={`${authState.user.subjectType} · ${authState.user.subjectId}`}
              style={{ padding: '5px 10px' }}
            >
              <UserCheck size={12} /> {authState.user.subjectName}
            </span>
          )}

          <button
            onClick={handleLogout}
            style={{ background: 'transparent', color: 'var(--text-muted)' }}
            title="退出登录"
          >
            <LogOut size={16} />
          </button>
        </div>
      </header>

      {/* 导航 Tabs */}
      <div
        style={{
          display: 'flex',
          gap: 6,
          background: 'var(--bg-secondary)',
          padding: 4,
          borderRadius: 10,
          border: '1px solid var(--border)',
          marginBottom: 24,
          width: 'fit-content',
        }}
      >
        <button
          onClick={() => handleTabChange('accounts')}
          style={{
            background: currentTab === 'accounts' ? 'var(--bg-card)' : 'transparent',
            color: currentTab === 'accounts' ? 'var(--text-primary)' : 'var(--text-secondary)',
            boxShadow: currentTab === 'accounts' ? '0 1px 3px rgba(0,0,0,0.3)' : 'none',
          }}
        >
          <Users size={14} /> 账号监控 ({accounts.length})
        </button>
        <button
          onClick={() => handleTabChange('settings')}
          style={{
            background: currentTab === 'settings' ? 'var(--bg-card)' : 'transparent',
            color: currentTab === 'settings' ? 'var(--text-primary)' : 'var(--text-secondary)',
            boxShadow: currentTab === 'settings' ? '0 1px 3px rgba(0,0,0,0.3)' : 'none',
          }}
        >
          <Sliders size={14} /> 策略与阈值配置
        </button>
        <button
          onClick={() => handleTabChange('logs')}
          style={{
            background: currentTab === 'logs' ? 'var(--bg-card)' : 'transparent',
            color: currentTab === 'logs' ? 'var(--text-primary)' : 'var(--text-secondary)',
            boxShadow: currentTab === 'logs' ? '0 1px 3px rgba(0,0,0,0.3)' : 'none',
          }}
        >
          <FileText size={14} /> 审计与操作日志
        </button>
      </div>

      {/* TAB 1: 账号监控 */}
      {currentTab === 'accounts' && (
        <div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 16,
            }}
          >
            <h2 style={{ fontSize: 15, fontWeight: 600 }}>雷神账号监控列表</h2>
            <button
              onClick={() => {
                setEditingAccount({
                  id: null,
                  label: '',
                  token: '',
                  phone: '',
                  password: '',
                  mode: 'guard',
                });
                setTokenVerifyResult(null);
                setShowAccountModal(true);
              }}
              style={{ background: 'var(--accent-primary)', color: '#fff' }}
            >
              <Plus size={15} /> 添加账号
            </button>
          </div>

          {accounts.length === 0 ? (
            <div
              className="card"
              style={{ textAlign: 'center', padding: '48px 20px', color: 'var(--text-muted)' }}
            >
              <Layers size={36} style={{ margin: '0 auto 12px', opacity: 0.4 }} />
              <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 4 }}>尚未添加任何雷神账号</div>
              <div style={{ fontSize: 12 }}>点击右上角「添加账号」以接入加速器监控</div>
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
                gap: 16,
              }}
            >
              {accounts.map((acc) => (
                <div
                  key={acc.id}
                  className="card"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    minHeight: 240,
                  }}
                >
                  <div>
                    {/* 卡片头部 */}
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        marginBottom: 14,
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 15 }}>{acc.label}</div>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                          {acc.phone || '未绑定手机号'}
                        </div>
                      </div>

                      {/* 状态徽标 (纯扁平无 Emoji：暂停中绿色，加速中黄色) */}
                      {acc.status === 'accelerating' ? (
                        <span className="badge badge-warning">
                          <span className="badge-dot" /> 加速中
                        </span>
                      ) : acc.status === 'paused' ? (
                        <span className="badge badge-success">
                          <span className="badge-dot" /> 已暂停
                        </span>
                      ) : (
                        <span className="badge badge-danger">
                          <span className="badge-dot" /> 异常 / 失效
                        </span>
                      )}
                    </div>

                    {/* 状态明细 */}
                    <div
                      style={{
                        fontSize: 13,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        marginBottom: 16,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ color: acc.status === 'accelerating' ? '#f59e0b' : 'var(--text-secondary)' }}>
                          {acc.status === 'accelerating' ? '加速中:' : '剩余可用时长:'}
                        </span>
                        <span style={{ fontWeight: 600, color: acc.status === 'accelerating' ? '#f59e0b' : '#10b981' }}>
                          {acc.surplusHours} 小时
                        </span>
                      </div>
                      {acc.recoverTime && acc.status === 'accelerating' && (
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: 'var(--text-secondary)' }}>开始加速时间:</span>
                          <span style={{ fontSize: 12 }}>{acc.recoverTime}</span>
                        </div>
                      )}
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--text-secondary)' }}>守护工作模式:</span>
                        <span className="badge badge-info" style={{ padding: '2px 8px', fontSize: 11 }}>
                          {acc.mode === 'guard' ? '智能守卫' : acc.mode === 'pause_only' ? '仅手动/API' : '已禁用'}
                        </span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--text-secondary)' }}>Token 状态:</span>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                          {acc.token ? `${acc.token.slice(0, 8)}...` : '未配置'}
                        </span>
                      </div>

                      {acc.errorMessage && (
                        <div
                          style={{
                            color: '#f87171',
                            fontSize: 12,
                            marginTop: 4,
                            background: 'rgba(239, 68, 68, 0.08)',
                            padding: '6px 8px',
                            borderRadius: 6,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                          }}
                        >
                          <AlertCircle size={13} /> {acc.errorMessage}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 动作按钮栏 */}
                  <div style={{ display: 'flex', gap: 6, marginTop: 'auto', paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                    {acc.status === 'accelerating' ? (
                      <button
                        onClick={() => handlePauseAccount(acc.id)}
                        style={{ flex: 1, padding: '7px 10px', background: '#dc2626', color: '#fff' }}
                      >
                        <Pause size={14} /> 暂停时长
                      </button>
                    ) : (
                      <button
                        onClick={() => handleRecoverAccount(acc.id)}
                        style={{ flex: 1, padding: '7px 10px', background: '#059669', color: '#fff' }}
                      >
                        <Play size={14} /> 开启加速
                      </button>
                    )}

                    {/* 校验状态按钮 */}
                    <button
                      onClick={() => handleVerifyAccount(acc.id, acc.label)}
                      style={{ padding: '7px 10px', background: 'var(--bg-secondary)', color: 'var(--text-secondary)' }}
                      title="实时校验该账号 Token 连通性与时长"
                    >
                      <CheckCircle2 size={14} />
                    </button>

                    {/* 刷新 Token 按钮 (若存有账号密码) */}
                    {acc.hasPassword && (
                      <button
                        onClick={() => handleRefreshToken(acc.id, acc.label)}
                        style={{ padding: '7px 10px', background: 'var(--bg-secondary)', color: 'var(--accent-primary)' }}
                        title="使用账号密码自动重新登录换取新 Token"
                      >
                        <KeyRound size={14} />
                      </button>
                    )}

                    <button
                      onClick={() => {
                        setEditingAccount({
                          ...acc,
                          phone: '',
                          password: '',
                        });
                        setTokenVerifyResult(null);
                        setShowAccountModal(true);
                      }}
                      style={{ padding: '7px 10px', background: 'var(--bg-secondary)', color: 'var(--text-secondary)' }}
                      title="编辑账号"
                    >
                      <Edit3 size={14} />
                    </button>

                    <button
                      onClick={() => handleDeleteAccount(acc.id, acc.label)}
                      style={{ padding: '7px 10px', background: 'var(--bg-secondary)', color: '#f87171' }}
                      title="删除账号"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: 策略与阈值配置 */}
      {currentTab === 'settings' && (
        <form onSubmit={handleSaveConfig} style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          {/* 策略与时间配置 */}
          <div className="card">
            <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Clock size={16} /> 守护轮询与暂停切断策略 (分钟级)
            </h3>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
                  加速中巡检轮询间隔 (分钟)
                </label>
                <input
                  type="number"
                  min="1"
                  max="120"
                  value={config.active_interval_minutes || 10}
                  onChange={(e) => setConfig({ ...config, active_interval_minutes: parseInt(e.target.value, 10) })}
                  required
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>账号处于加速中时的后台检测频率 (默认 10)</span>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
                  未加速休眠轮询间隔 (分钟)
                </label>
                <input
                  type="number"
                  min="5"
                  max="360"
                  value={config.idle_interval_minutes || 30}
                  onChange={(e) => setConfig({ ...config, idle_interval_minutes: parseInt(e.target.value, 10) })}
                  required
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>所有账号均处于暂停状态时的休眠周期 (默认 30)</span>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
                  阶梯预警起始阈值 (分钟)
                </label>
                <input
                  type="number"
                  min="30"
                  max="1440"
                  value={config.ladder_start_minutes || 120}
                  onChange={(e) => setConfig({ ...config, ladder_start_minutes: parseInt(e.target.value, 10) })}
                  required
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  连续加速达该分钟数开始推送首次阶梯提醒 (如 120 分钟 = 2 小时)
                </span>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
                  强制切断暂停阈值 (分钟)
                </label>
                <input
                  type="number"
                  min="60"
                  max="2880"
                  value={config.force_pause_minutes || 480}
                  onChange={(e) => setConfig({ ...config, force_pause_minutes: parseInt(e.target.value, 10) })}
                  required
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  连续加速达该分钟数直接切断暂停，避免忘关耗尽时长 (如 480 分钟 = 8 小时)
                </span>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
                  连续检测失败告警阈值 (次)
                </label>
                <input
                  type="number"
                  min="1"
                  max="10"
                  value={config.max_fail_count || 3}
                  onChange={(e) => setConfig({ ...config, max_fail_count: parseInt(e.target.value, 10) })}
                  required
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>网络故障或接口连续失败达到该次数后推 Webhook 告警</span>
              </div>
            </div>
          </div>

          {/* Webhook 配置 */}
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h3 style={{ fontSize: 15, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
                <Send size={16} /> Webhook 通知与交互配置
              </h3>
              <button
                type="button"
                onClick={handleTestWebhook}
                disabled={testingWebhook || !config.webhook_url}
                style={{
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-secondary)',
                  padding: '6px 12px',
                }}
              >
                <Send size={13} /> {testingWebhook ? '正在测试...' : '测试发送 Webhook'}
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>Webhook 推送地址 (URL)</label>
                <input
                  type="url"
                  value={config.webhook_url || ''}
                  onChange={(e) => setConfig({ ...config, webhook_url: e.target.value })}
                  placeholder="https://api.telegram.org/... 或 飞书/企业微信/钉钉 Webhook"
                />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <label style={{ fontSize: 13 }}>自定义 Webhook Body 模板 (JSON)</label>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>一键载入预设:</span>
                    <button
                      type="button"
                      className="preset-pill"
                      onClick={() => applyTemplatePreset('telegram_md_table')}
                    >
                      Telegram (带表格)
                    </button>
                    <button
                      type="button"
                      className="preset-pill"
                      onClick={() => applyTemplatePreset('feishu_card')}
                    >
                      飞书卡片
                    </button>
                    <button
                      type="button"
                      className="preset-pill"
                      onClick={() => applyTemplatePreset('wecom_md')}
                    >
                      企业微信
                    </button>
                    <button
                      type="button"
                      className="preset-pill"
                      onClick={() => applyTemplatePreset('dingtalk_md')}
                    >
                      钉钉
                    </button>
                  </div>
                </div>

                <textarea
                  rows={8}
                  style={{ fontFamily: 'monospace', fontSize: 12 }}
                  value={config.webhook_template || ''}
                  onChange={(e) => setConfig({ ...config, webhook_template: e.target.value })}
                  placeholder='留空则使用默认通用 JSON 结构。支持占位符：{{title}}, {{content}}, {{accountLabel}}, {{elapsedMinutes}}, {{elapsedHours}}, {{surplusHours}}, {{actionUrl}}'
                />
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                  可用模板占位符：<code>{'{{title}}'}</code> 标题、<code>{'{{content}}'}</code> 正文、<code>{'{{accountLabel}}'}</code> 账号、<code>{'{{elapsedMinutes}}'}</code> 连续加速分钟、<code>{'{{elapsedHours}}'}</code> 连续加速小时、<code>{'{{surplusHours}}'}</code> 剩余可用小时、<code>{'{{actionUrl}}'}</code> 快捷操作地址
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
                  自定义 Webhook Headers (选填，JSON 格式)
                </label>
                <input
                  type="text"
                  style={{ fontFamily: 'monospace', fontSize: 12 }}
                  value={config.webhook_headers || ''}
                  onChange={(e) => setConfig({ ...config, webhook_headers: e.target.value })}
                  placeholder='{"Content-Type": "application/json"}'
                />
              </div>
            </div>
          </div>

          {/* MIAOMC Passport 统一认证配置 */}
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
              <h3 style={{ fontSize: 15, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
                <UserCheck size={16} /> MIAOMC Passport 统一认证
              </h3>
              {config.passport_enabled ? (
                <span className="badge badge-success">
                  <span className="badge-dot" />
                  {config.passport_source === 'env' ? '已连接 (环境变量)' : '已连接 (面板配置)'}
                </span>
              ) : (
                <span className="badge badge-muted">
                  <span className="badge-dot" /> 未连接 (Token 登录模式)
                </span>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {authState.authMethod === 'passport' && authState.user && (
                <div
                  style={{
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    padding: '10px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: 12 }}>
                    <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: 2 }}>
                      当前登录主体：{authState.user.subjectName}
                      <span style={{ color: 'var(--text-muted)', fontWeight: 400, marginLeft: 6 }}>
                        ({authState.user.subjectType})
                      </span>
                    </div>
                    <div style={{ fontFamily: 'monospace', color: 'var(--text-muted)' }}>
                      Subject ID: {authState.user.subjectId}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      onClick={handleCopySubjectId}
                      style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '5px 10px', fontSize: 12 }}
                    >
                      {copiedSubjectId ? <Check size={13} color="#34d399" /> : <Copy size={13} />}
                      {copiedSubjectId ? '已复制' : '复制 ID'}
                    </button>
                    {!config.passport_allowed_subjects_from_env && (
                      <button
                        type="button"
                        onClick={handleAllowOnlyCurrentSubject}
                        style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '5px 10px', fontSize: 12, color: 'var(--accent-primary)' }}
                      >
                        仅允许当前账号
                      </button>
                    )}
                  </div>
                </div>
              )}

              {config.passport_source === 'env' ? (
                <>
                  <div
                    style={{
                      background: 'rgba(59, 130, 246, 0.08)',
                      border: '1px solid rgba(59, 130, 246, 0.25)',
                      borderRadius: 8,
                      padding: '10px 12px',
                      fontSize: 12,
                      color: '#93c5fd',
                      lineHeight: 1.5,
                    }}
                  >
                    当前 MIAOMC Passport 凭证由环境变量 <code>PASSPORT_APP_ID</code> / <code>PASSPORT_APP_SECRET</code> 托管，如需修改或关闭请编辑 <code>.env</code> 并重启服务。
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>App ID</label>
                      <input type="text" readOnly value={config.passport_app_id || ''} style={{ fontFamily: 'monospace', fontSize: 12, color: 'var(--text-secondary)' }} />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>Passport API Base URL</label>
                      <input type="text" readOnly value={config.passport_api_base || ''} style={{ fontFamily: 'monospace', fontSize: 12, color: 'var(--text-secondary)' }} />
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', width: 'fit-content' }}>
                    <input
                      type="checkbox"
                      checked={Boolean(config.passport_db_enabled)}
                      onChange={(e) => setConfig({ ...config, passport_db_enabled: e.target.checked })}
                      style={{ width: 16, height: 16, accentColor: 'var(--accent-primary)' }}
                    />
                    启用 MIAOMC Passport 登录（开启后登录页仅展示 Passport 登录按钮）
                  </label>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>App ID (UUID)</label>
                      <input
                        type="text"
                        value={config.passport_app_id || ''}
                        onChange={(e) => setConfig({ ...config, passport_app_id: e.target.value })}
                        placeholder="如 550e8400-e29b-41d4-a716-446655440000"
                        style={{ fontFamily: 'monospace', fontSize: 12 }}
                      />
                    </div>

                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                        <label style={{ fontSize: 13 }}>App Secret</label>
                        <button
                          type="button"
                          onClick={() => setShowPassportSecret(!showPassportSecret)}
                          style={{ background: 'transparent', color: 'var(--text-muted)', padding: 0 }}
                        >
                          {showPassportSecret ? <EyeOff size={13} /> : <Eye size={13} />}
                        </button>
                      </div>
                      <input
                        type={showPassportSecret ? 'text' : 'password'}
                        value={config.passport_app_secret || ''}
                        onChange={(e) => setConfig({ ...config, passport_app_secret: e.target.value })}
                        placeholder={config.passport_has_secret ? '已加密保存（留空保持不变）' : '64 位十六进制密钥（AES 加密存储）'}
                        style={{ fontFamily: 'monospace', fontSize: 12 }}
                      />
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>Passport API Base URL</label>
                    <input
                      type="text"
                      value={config.passport_api_base || 'https://passport.miaomc.cn/api/v1'}
                      onChange={(e) => setConfig({ ...config, passport_api_base: e.target.value })}
                      placeholder="https://passport.miaomc.cn/api/v1"
                      style={{ fontFamily: 'monospace', fontSize: 12 }}
                    />
                  </div>
                </>
              )}

              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
                  回调地址 (Callback URL，选填)
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    readOnly={Boolean(config.passport_callback_from_env)}
                    value={config.passport_callback_url || ''}
                    onChange={(e) => setConfig({ ...config, passport_callback_url: e.target.value })}
                    placeholder={config.passport_suggested_callback_url || '留空则按访问地址自动推导'}
                    style={{ fontFamily: 'monospace', fontSize: 12, color: config.passport_callback_from_env ? 'var(--text-secondary)' : undefined }}
                  />
                  <button
                    type="button"
                    onClick={handleCopyCallbackUrl}
                    style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border)', whiteSpace: 'nowrap' }}
                  >
                    {copiedCallbackUrl ? <Check size={14} color="#34d399" /> : <Copy size={14} />}
                    {copiedCallbackUrl ? '已复制' : '复制回调地址'}
                  </button>
                </div>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  请在 MIAOMC Passport 开放平台应用的 <code>callback_urls</code> 白名单中添加：
                  <code>{config.passport_callback_url || config.passport_suggested_callback_url || '-'}</code>
                </span>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
                  允许登录的 Subject ID 白名单（选填，逗号分隔）
                </label>
                <input
                  type="text"
                  readOnly={Boolean(config.passport_allowed_subjects_from_env)}
                  value={config.passport_allowed_subjects || ''}
                  onChange={(e) => setConfig({ ...config, passport_allowed_subjects: e.target.value })}
                  placeholder="留空表示允许所有已授权该应用的 Passport 用户登录"
                  style={{ fontFamily: 'monospace', fontSize: 12, color: config.passport_allowed_subjects_from_env ? 'var(--text-secondary)' : undefined }}
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  建议配置为你的 Passport <code>subject_id</code>（UUID），避免他人登录控制面板。
                </span>
              </div>
            </div>
          </div>

          {/* 外部网络与安全配置 */}
          <div className="card">
            <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Lock size={16} /> 局域网访问与本地客户端安全配置
            </h3>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
                  服务对外访问根地址 (External URL)
                </label>
                <input
                  type="text"
                  value={config.external_url || ''}
                  onChange={(e) => setConfig({ ...config, external_url: e.target.value })}
                  placeholder="如 http://192.168.1.1:9178 或 https://guard.mydomain.com"
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  用于生成 Webhook 消息中手机可点击的快捷操作链接。若留空，系统将自动使用软路由的第一局域网内网 IPv4。
                </span>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
                  Windows 本地客户端 HMAC-SHA256 鉴权密钥
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    readOnly
                    value={config.hmac_secret || ''}
                    style={{ fontFamily: 'monospace', fontSize: 13, color: 'var(--text-secondary)' }}
                  />
                  <button
                    type="button"
                    onClick={handleCopyHmac}
                    style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border)', whiteSpace: 'nowrap' }}
                  >
                    {copiedHmac ? <Check size={14} color="#34d399" /> : <Copy size={14} />} {copiedHmac ? '已复制' : '复制密钥'}
                  </button>
                </div>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  供 Windows 端监控脚本 <code>leigod-local-client.mjs</code> 配置在 <code>ROUTER_HMAC_SECRET</code> 中安全通信。
                </span>
              </div>

              <div style={{ paddingTop: 12, borderTop: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <label style={{ fontSize: 13 }}>面板访问 Token（未连接 Passport 时用于登录）</label>
                  <button
                    type="button"
                    onClick={() => setShowMasterToken(!showMasterToken)}
                    style={{ background: 'transparent', color: 'var(--text-muted)', padding: 0 }}
                  >
                    {showMasterToken ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    type={showMasterToken ? 'text' : 'password'}
                    readOnly
                    value={config.master_token || ''}
                    style={{ fontFamily: 'monospace', fontSize: 13, color: 'var(--text-secondary)', flex: 1, minWidth: 200 }}
                  />
                  <button
                    type="button"
                    onClick={handleCopyMasterToken}
                    style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border)', whiteSpace: 'nowrap' }}
                  >
                    {copiedMasterToken ? <Check size={14} color="#34d399" /> : <Copy size={14} />}
                    {copiedMasterToken ? '已复制' : '复制 Token'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(config.token_from_env) || regeneratingToken}
                    onClick={handleRegenerateToken}
                    style={{
                      background: 'rgba(239, 68, 68, 0.12)',
                      color: '#f87171',
                      border: '1px solid rgba(239, 68, 68, 0.3)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <RefreshCw size={13} /> {regeneratingToken ? '重置中...' : '重置 Token'}
                  </button>
                </div>
                <span style={{ fontSize: 12, color: 'var(--text-muted)', display: 'block', marginTop: 4 }}>
                  {config.token_from_env
                    ? '当前 Token 由环境变量 ADMIN_TOKEN 固定指定，如需修改请编辑 .env 后重启服务。'
                    : '也可在 .env 中设置 ADMIN_TOKEN 固定此值；用于未连接 MIAOMC Passport 时的面板登录与 API Bearer 鉴权。'}
                </span>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="submit"
              disabled={savingConfig}
              style={{
                background: 'var(--accent-primary)',
                color: '#fff',
                padding: '10px 24px',
                fontSize: 14,
              }}
            >
              {savingConfig ? '正在保存...' : '保存系统设置'}
            </button>
          </div>
        </form>
      )}

      {/* TAB 3: 审计日志 */}
      {currentTab === 'logs' && (
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <h3 style={{ fontSize: 15, fontWeight: 600 }}>系统审计与操作日志 (最新 50 条)</h3>
            <button
              onClick={() => request('/api/logs').then(setLogs)}
              style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border)', padding: '6px 12px' }}
            >
              <RefreshCw size={13} /> 刷新日志
            </button>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-muted)', textAlign: 'left' }}>
                  <th style={{ padding: '10px 8px' }}>时间</th>
                  <th style={{ padding: '10px 8px' }}>动作事件</th>
                  <th style={{ padding: '10px 8px' }}>关联账号</th>
                  <th style={{ padding: '10px 8px' }}>操作明细</th>
                </tr>
              </thead>
              <tbody>
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ textAlign: 'center', padding: '30px 0', color: 'var(--text-muted)' }}>
                      暂无审计日志
                    </td>
                  </tr>
                ) : (
                  logs.map((log) => {
                    const ev = formatLogEvent(log.action || log.event);
                    return (
                      <tr key={log.id} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '10px 8px', whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>
                          {formatLocalTime(log.created_at || log.createdAt)}
                        </td>
                        <td style={{ padding: '10px 8px', whiteSpace: 'nowrap' }}>
                          <span className={`badge ${ev.badge}`} style={{ padding: '2px 8px', fontSize: 11 }}>
                            {ev.label}
                          </span>
                        </td>
                        <td style={{ padding: '10px 8px', whiteSpace: 'nowrap', color: 'var(--text-primary)' }}>
                          {log.account_id || log.accountId ? `ID #${log.account_id || log.accountId}` : '-'}
                        </td>
                        <td style={{ padding: '10px 8px', color: 'var(--text-secondary)' }}>
                          {log.detail || log.message || '-'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 添加/编辑账号 Modal */}
      {showAccountModal && (
        <div className="modal-overlay" onClick={() => setShowAccountModal(false)}>
          <div
            className="card"
            style={{ maxWidth: 480, width: '100%', maxHeight: '90vh', overflowY: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
              <h3 style={{ fontSize: 16, fontWeight: 600 }}>
                {editingAccount.id ? '编辑雷神账号' : '添加雷神账号'}
              </h3>
              <button
                type="button"
                onClick={() => setShowAccountModal(false)}
                style={{ background: 'transparent', color: 'var(--text-muted)', padding: 4 }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveAccount} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>账号自定义标签</label>
                <input
                  type="text"
                  value={editingAccount.label || ''}
                  onChange={(e) => setEditingAccount({ ...editingAccount, label: e.target.value })}
                  placeholder="如 主要游戏账号"
                  required
                />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <label style={{ fontSize: 13 }}>雷神登录 Token</label>
                  <button
                    type="button"
                    onClick={handleTestInputToken}
                    disabled={tokenVerifyResult?.loading || !editingAccount.token}
                    style={{
                      padding: '3px 8px',
                      fontSize: 11,
                      background: 'var(--bg-secondary)',
                      border: '1px solid var(--border)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    <CheckCircle2 size={12} /> {tokenVerifyResult?.loading ? '正在校验...' : '测试 Token 有效性'}
                  </button>
                </div>
                <input
                  type="text"
                  value={editingAccount.token || ''}
                  onChange={(e) => {
                    setEditingAccount({ ...editingAccount, token: e.target.value });
                    setTokenVerifyResult(null);
                  }}
                  placeholder="可直接粘贴网页端 account_token"
                  style={{ fontFamily: 'monospace', fontSize: 12 }}
                />

                {/* Token 测试结果即时反馈横幅 */}
                {tokenVerifyResult && !tokenVerifyResult.loading && (
                  <div
                    style={{
                      marginTop: 8,
                      padding: '8px 10px',
                      borderRadius: 6,
                      fontSize: 12,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      background: tokenVerifyResult.valid ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)',
                      color: tokenVerifyResult.valid ? '#34d399' : '#f87171',
                      border: `1px solid ${tokenVerifyResult.valid ? 'rgba(16, 185, 129, 0.3)' : 'rgba(239, 68, 68, 0.3)'}`,
                    }}
                  >
                    {tokenVerifyResult.valid ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
                    {tokenVerifyResult.message}
                  </div>
                )}
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
                  雷神注册手机号 (选填，用于自动穿透重登)
                </label>
                <input
                  type="text"
                  value={editingAccount.phone || ''}
                  onChange={(e) => setEditingAccount({ ...editingAccount, phone: e.target.value })}
                  placeholder="11 位手机号"
                />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <label style={{ fontSize: 13 }}>雷神登录密码 (选填，用于自动穿透重登)</label>
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    style={{ background: 'transparent', color: 'var(--text-muted)', padding: 0 }}
                  >
                    {showPassword ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                </div>
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={editingAccount.password || ''}
                  onChange={(e) => setEditingAccount({ ...editingAccount, password: e.target.value })}
                  placeholder={editingAccount.id ? '留空表示保持原有已加密保存的密码' : '本地 AES-128-GCM 加密存储'}
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  存入密码后，Token 失效时系统会自动模拟浏览器穿透 WAF 完成无感重登刷新。
                </span>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>工作模式</label>
                <select
                  value={editingAccount.mode || 'guard'}
                  onChange={(e) => setEditingAccount({ ...editingAccount, mode: e.target.value })}
                >
                  <option value="guard">智能守卫模式 (自动监控连续加速并在达到阈值时切断暂停)</option>
                  <option value="pause_only">仅手动/本地客户端暂停 (不执行阶梯阈值自动切断)</option>
                  <option value="disabled">已禁用 (不执行任何轮询与操作)</option>
                </select>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 10 }}>
                <button
                  type="button"
                  onClick={() => setShowAccountModal(false)}
                  style={{ background: 'var(--bg-secondary)', color: 'var(--text-secondary)' }}
                >
                  取消
                </button>
                <button type="submit" style={{ background: 'var(--accent-primary)', color: '#fff' }}>
                  保存账号
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
