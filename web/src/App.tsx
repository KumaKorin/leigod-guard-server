import React, { useState, useEffect } from 'react';
import { request, setToken, clearToken, getToken } from './api';
import {
  Shield,
  Clock,
  Play,
  Pause,
  RefreshCw,
  Plus,
  Trash2,
  Edit,
  Settings,
  List,
  Lock,
  Copy,
  CheckCircle2,
  Hourglass,
  LogOut,
  Key
} from 'lucide-react';

export default function App() {
  const [initChecked, setInitChecked] = useState(false);
  const [isInitialized, setIsInitialized] = useState(true);
  const [isLoggedIn, setIsLoggedIn] = useState(Boolean(getToken()));
  const [loopState, setLoopState] = useState<any>(null);
  const [isDelaying, setIsDelaying] = useState(false);
  const [delayMinutes, setDelayMinutes] = useState(0);

  // 选项卡
  const [activeTab, setActiveTab] = useState<'accounts' | 'settings' | 'logs'>('accounts');

  // 数据列表
  const [accounts, setAccounts] = useState<any[]>([]);
  const [config, setConfig] = useState<any>({});
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  // 表单状态
  const [setupPassword, setSetupPassword] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');

  // 账号模态框
  const [showAccountModal, setShowAccountModal] = useState(false);
  const [editingAccount, setEditingAccount] = useState<any>({
    label: '',
    phone: '',
    password: '',
    token: '',
    mode: 'guard',
  });

  // Action 交互页面状态 (针对 Webhook 点击链接进入)
  const urlParams = new URLSearchParams(window.location.search);
  const actionToken = urlParams.get('token');
  const [actionMsg, setActionMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [testingWebhook, setTestingWebhook] = useState(false);

  // Webhook 预设模板
  const PRESET_TEMPLATES = {
    generic: JSON.stringify(
      {
        event: '{{event}}',
        title: '{{title}}',
        message: '{{content}}',
        actionUrl: '{{actionUrl}}',
        actionToken: '{{actionToken}}',
        account: '{{accountLabel}}',
        elapsedHours: '{{elapsedHours}}',
        surplusHours: '{{surplusHours}}',
        timestamp: '{{timestamp}}',
      },
      null,
      2
    ),
    feishuCard: JSON.stringify(
      {
        msg_type: 'interactive',
        card: {
          header: {
            title: { tag: 'plain_text', content: '{{title}}' },
            template: 'blue',
          },
          elements: [
            {
              tag: 'div',
              text: { tag: 'lark_md', content: '{{content}}' },
            },
            {
              tag: 'action',
              actions: [
                {
                  tag: 'button',
                  text: { tag: 'plain_text', content: '👉 快捷延时/暂停控制' },
                  url: '{{actionUrl}}',
                  type: 'primary',
                },
              ],
            },
          ],
        },
      },
      null,
      2
    ),
    dingtalkCard: JSON.stringify(
      {
        msgtype: 'actionCard',
        actionCard: {
          title: '{{title}}',
          text: '### {{title}}\n\n{{content}}',
          singleTitle: '👉 快捷延时/控制面板',
          singleURL: '{{actionUrl}}',
        },
      },
      null,
      2
    ),
    wecomMarkdown: JSON.stringify(
      {
        msgtype: 'markdown',
        markdown: {
          content: '### {{title}}\n\n{{content}}\n\n[👉 点击打开延时控制面板]({{actionUrl}})',
        },
      },
      null,
      2
    ),
    markdownTable: JSON.stringify(
      {
        message:
          '# {{title}}\n\n> {{content}}\n\n| 监控项目 | 实时数值 |\n| :--- | :--- |\n| 🎮 账号标签 | **{{accountLabel}}** |\n| ⏱️ 连续加速 | **{{elapsedHours}} 小时** |\n| 🔋 剩余可用 | **{{surplusHours}} 小时** |\n| 🔔 事件类型 | `{{event}}` |\n\n---\n👉 **[手机端点击此处快捷延时 / 暂停加速]({{actionUrl}})**',
      },
      null,
      2
    ),
  };

  async function handleTestWebhook() {
    setTestingWebhook(true);
    try {
      const res = await request('/api/webhook/test', { method: 'POST' });
      alert(res.message);
    } catch (err: any) {
      alert(`测试发送失败: ${err.message}`);
    } finally {
      setTestingWebhook(false);
    }
  }

  // 1. 初始化检查
  useEffect(() => {
    checkStatus();
  }, []);

  async function checkStatus() {
    try {
      const data = await request('/api/status');
      setIsInitialized(data.initialized);
      setIsDelaying(data.isDelaying);
      setDelayMinutes(data.delayRemainingMinutes);
      setLoopState(data.loopState);
      setInitChecked(true);

      if (data.initialized && getToken()) {
        fetchDashboardData();
      }
    } catch (err: any) {
      console.error(err);
      setInitChecked(true);
    }
  }

  async function fetchDashboardData() {
    setLoading(true);
    try {
      const [accs, cfg, lg] = await Promise.all([
        request('/api/accounts'),
        request('/api/config'),
        request('/api/logs'),
      ]);
      setAccounts(accs);
      setConfig(cfg);
      setLogs(lg);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  // 首次设置密码
  async function handleSetup(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await request('/api/setup', {
        method: 'POST',
        body: JSON.stringify({ password: setupPassword }),
      });
      setToken(res.token);
      setIsInitialized(true);
      setIsLoggedIn(true);
      fetchDashboardData();
    } catch (err: any) {
      alert(err.message);
    }
  }

  // 登录
  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginError('');
    try {
      const res = await request('/api/login', {
        method: 'POST',
        body: JSON.stringify({ password: loginPassword }),
      });
      setToken(res.token);
      setIsLoggedIn(true);
      fetchDashboardData();
    } catch (err: any) {
      setLoginError(err.message);
    }
  }

  // 延时设置
  async function handleSetDelay(hours: number) {
    try {
      await request('/api/delay', {
        method: 'POST',
        body: JSON.stringify({ hours }),
      });
      checkStatus();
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

  async function handleRefreshToken(id: number, label: string) {
    try {
      await request(`/api/accounts/${id}/refresh-token`, { method: 'POST' });
      alert(`账号【${label}】Token 刷新成功！`);
      fetchDashboardData();
    } catch (err: any) {
      alert(`刷新 Token 失败: ${err.message}`);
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

  // 保存配置
  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    try {
      await request('/api/config', {
        method: 'POST',
        body: JSON.stringify(config),
      });
      alert('配置已成功更新并生效！');
      fetchDashboardData();
    } catch (err: any) {
      alert(err.message);
    }
  }

  // Webhook 快捷动作执行
  async function handleActionClick(action: string) {
    try {
      const res = await request('/api/action/apply', {
        method: 'POST',
        body: JSON.stringify({ token: actionToken, action }),
      });
      setActionMsg({ text: res.message, ok: true });
    } catch (err: any) {
      setActionMsg({ text: err.message, ok: false });
    }
  }

  if (!initChecked) {
    return (
      <div style={{ display: 'flex', height: '100vh', alignItems: 'center', justifyContent: 'center' }}>
        <RefreshCw className="animate-spin" size={32} color="#3b82f6" />
      </div>
    );
  }

  // 1. 如果是从 Webhook 打开的快捷交互链接
  if (actionToken) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
        <div className="card" style={{ maxWidth: 440, width: '100%', textAlign: 'center' }}>
          <Shield size={48} color="#3b82f6" style={{ margin: '0 auto 16px' }} />
          <h2 style={{ marginBottom: 8 }}>雷神加速器 - 快捷控制</h2>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 24 }}>
            通过安全链接免密操作。请选择你要执行的动作：
          </p>

          {actionMsg && (
            <div
              className={`badge ${actionMsg.ok ? 'badge-success' : 'badge-danger'}`}
              style={{ width: '100%', padding: '12px', marginBottom: 20, fontSize: 14, borderRadius: 8 }}
            >
              {actionMsg.text}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <button
              onClick={() => handleActionClick('delay_1h')}
              style={{ padding: '14px', background: '#2563eb', color: '#fff', fontSize: 16 }}
            >
              <Hourglass size={18} /> 延时 1 小时 (暂不暂停)
            </button>
            <button
              onClick={() => handleActionClick('delay_2h')}
              style={{ padding: '14px', background: '#3b82f6', color: '#fff', fontSize: 16 }}
            >
              <Hourglass size={18} /> 延时 2 小时 (继续游戏)
            </button>
            <button
              onClick={() => handleActionClick('delay_4h')}
              style={{ padding: '14px', background: '#1d4ed8', color: '#fff', fontSize: 16 }}
            >
              <Hourglass size={18} /> 延时 4 小时 (通宵激战)
            </button>
            <button
              onClick={() => handleActionClick('pause_now')}
              style={{ padding: '14px', background: '#ef4444', color: '#fff', fontSize: 16 }}
            >
              <Pause size={18} /> 立即切断暂停加速
            </button>
          </div>
        </div>
      </div>
    );
  }

  // 2. 首次启动初始化密码
  if (!isInitialized) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
        <div className="card" style={{ maxWidth: 420, width: '100%' }}>
          <div style={{ textAlign: 'center', marginBottom: 24 }}>
            <Shield size={44} color="#3b82f6" style={{ margin: '0 auto 12px' }} />
            <h2>欢迎使用雷神守护</h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginTop: 6 }}>
              首次运行，请设置您的控制面板管理密码 / Master Token
            </p>
          </div>
          <form onSubmit={handleSetup}>
            <div style={{ marginBottom: 20 }}>
              <label style={{ display: 'block', fontSize: 13, marginBottom: 8, color: 'var(--text-secondary)' }}>
                管理密码 (至少 6 位)
              </label>
              <input
                type="password"
                required
                minLength={6}
                value={setupPassword}
                onChange={(e) => setSetupPassword(e.target.value)}
                placeholder="请输入管理密码..."
                style={{ width: '100%' }}
              />
            </div>
            <button type="submit" style={{ width: '100%', padding: '12px', background: '#3b82f6', color: '#fff' }}>
              <Lock size={16} /> 完成初始化并进入面板
            </button>
          </form>
        </div>
      </div>
    );
  }

  // 3. 登录界面
  if (!isLoggedIn) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
        <div className="card" style={{ maxWidth: 380, width: '100%' }}>
          <div style={{ textAlign: 'center', marginBottom: 24 }}>
            <Shield size={44} color="#3b82f6" style={{ margin: '0 auto 12px' }} />
            <h2>雷神守护控制面板</h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginTop: 6 }}>请输入管理密码或 Token</p>
          </div>
          {loginError && (
            <div className="badge badge-danger" style={{ width: '100%', padding: 10, marginBottom: 16, borderRadius: 8 }}>
              {loginError}
            </div>
          )}
          <form onSubmit={handleLogin}>
            <div style={{ marginBottom: 20 }}>
              <input
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="输入密码或 Master Token..."
                style={{ width: '100%' }}
              />
            </div>
            <button type="submit" style={{ width: '100%', padding: '12px', background: '#3b82f6', color: '#fff' }}>
              登录面板
            </button>
          </form>
        </div>
      </div>
    );
  }

  // 4. 控制面板主界面
  return (
    <div style={{ maxWidth: 1100, margin: '0 auto', padding: '24px 16px' }}>
      {/* 顶部 Header */}
      <header
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          marginBottom: 24,
          paddingBottom: 20,
          borderBottom: '1px solid var(--border)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div
            style={{
              width: 42,
              height: 42,
              borderRadius: 10,
              background: 'linear-gradient(135deg, #2563eb, #3b82f6)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Shield size={24} color="#fff" />
          </div>
          <div>
            <h1 style={{ fontSize: 20, fontWeight: 700 }}>雷神守护 Leigod Guard</h1>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
              {isDelaying ? (
                <span className="badge badge-warning">
                  <Hourglass size={12} style={{ marginRight: 4 }} />
                  延时保护中（剩余 {delayMinutes} 分钟）
                </span>
              ) : (
                <span className="badge badge-success">● 守护循环运行中</span>
              )}
              {loopState?.nextRunAt && (
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  下次巡检: {new Date(loopState.nextRunAt).toLocaleTimeString()}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 快捷全局操作 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', background: 'var(--bg-secondary)', padding: 3, borderRadius: 8 }}>
            <button
              onClick={() => handleSetDelay(1)}
              style={{ padding: '6px 12px', background: 'transparent', color: 'var(--text-secondary)' }}
            >
              +1h 延时
            </button>
            <button
              onClick={() => handleSetDelay(2)}
              style={{ padding: '6px 12px', background: 'transparent', color: 'var(--text-secondary)' }}
            >
              +2h 延时
            </button>
            {isDelaying && (
              <button
                onClick={() => handleSetDelay(0)}
                style={{ padding: '6px 10px', background: 'rgba(239, 68, 68, 0.2)', color: '#f87171' }}
              >
                取消延时
              </button>
            )}
          </div>
          <button
            onClick={() => {
              request('/api/inspection/trigger', { method: 'POST' });
              fetchDashboardData();
            }}
            style={{ padding: '8px 14px', background: 'var(--bg-card)', border: '1px solid var(--border)', color: '#fff' }}
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> 立即刷新
          </button>
          <button
            onClick={() => {
              clearToken();
              setIsLoggedIn(false);
            }}
            style={{ padding: '8px 12px', background: 'transparent', color: 'var(--text-muted)' }}
            title="退出登录"
          >
            <LogOut size={16} />
          </button>
        </div>
      </header>

      {/* 选项卡导航 */}
      <div style={{ display: 'flex', gap: 12, marginBottom: 24, borderBottom: '1px solid var(--border)', paddingBottom: 12 }}>
        <button
          onClick={() => setActiveTab('accounts')}
          style={{
            padding: '8px 16px',
            background: activeTab === 'accounts' ? '#3b82f6' : 'transparent',
            color: activeTab === 'accounts' ? '#fff' : 'var(--text-secondary)',
          }}
        >
          <Shield size={16} /> 账号监控 ({accounts.length})
        </button>
        <button
          onClick={() => setActiveTab('settings')}
          style={{
            padding: '8px 16px',
            background: activeTab === 'settings' ? '#3b82f6' : 'transparent',
            color: activeTab === 'settings' ? '#fff' : 'var(--text-secondary)',
          }}
        >
          <Settings size={16} /> 策略与阈值配置
        </button>
        <button
          onClick={() => setActiveTab('logs')}
          style={{
            padding: '8px 16px',
            background: activeTab === 'logs' ? '#3b82f6' : 'transparent',
            color: activeTab === 'logs' ? '#fff' : 'var(--text-secondary)',
          }}
        >
          <List size={16} /> 审计与操作日志
        </button>
      </div>

      {/* Tab 1: 账号监控 */}
      {activeTab === 'accounts' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <h3 style={{ fontSize: 16 }}>雷神账号列表</h3>
            <button
              onClick={() => {
                setEditingAccount({ label: '', phone: '', password: '', token: '', mode: 'guard' });
                setShowAccountModal(true);
              }}
              style={{ padding: '8px 16px', background: '#3b82f6', color: '#fff' }}
            >
              <Plus size={16} /> 添加账号
            </button>
          </div>

          {accounts.length === 0 ? (
            <div className="card" style={{ textAlign: 'center', padding: '48px 20px', color: 'var(--text-muted)' }}>
              <Shield size={40} style={{ margin: '0 auto 12px', opacity: 0.5 }} />
              <p>暂无账号。点击右上角“添加账号”填入雷神 Token 开始守护！</p>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 16 }}>
              {accounts.map((acc) => (
                <div key={acc.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <h4 style={{ fontSize: 16, fontWeight: 600 }}>{acc.label}</h4>
                      <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 2 }}>
                        {acc.phone ? acc.phone : 'Token 鉴权模式'}
                      </p>
                    </div>
                    <div>
                      {acc.status === 'accelerating' && <span className="badge badge-success">● 加速计费中</span>}
                      {acc.status === 'paused' && <span className="badge badge-info">⏸️ 已暂停</span>}
                      {acc.status === 'error' && <span className="badge badge-danger">⚠️ 异常</span>}
                    </div>
                  </div>

                  <div
                    style={{
                      background: 'var(--bg-secondary)',
                      padding: 12,
                      borderRadius: 8,
                      fontSize: 13,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--text-secondary)' }}>剩余可用时长:</span>
                      <strong style={{ color: '#34d399' }}>{acc.surplusHours} 小时</strong>
                    </div>
                    {acc.status === 'accelerating' && acc.recoverTime && (
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--text-secondary)' }}>开始加速时间:</span>
                        <span>{acc.recoverTime}</span>
                      </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--text-secondary)' }}>守护工作模式:</span>
                      <span className="badge badge-info" style={{ padding: '2px 8px', fontSize: 11 }}>
                        {acc.mode === 'guard' ? '🛡️ 智能守卫' : acc.mode === 'pause_only' ? '仅手动/API' : '已禁用'}
                      </span>
                    </div>
                    {acc.errorMessage && (
                      <div style={{ color: '#f87171', fontSize: 12, marginTop: 4 }}>错误: {acc.errorMessage}</div>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: 8, marginTop: 'auto', paddingTop: 8 }}>
                    {acc.status === 'accelerating' ? (
                      <button
                        onClick={() => handlePauseAccount(acc.id)}
                        style={{ flex: 1, padding: '8px', background: '#ef4444', color: '#fff' }}
                      >
                        <Pause size={14} /> 暂停时长
                      </button>
                    ) : (
                      <button
                        onClick={() => handleRecoverAccount(acc.id)}
                        style={{ flex: 1, padding: '8px', background: '#10b981', color: '#fff' }}
                      >
                        <Play size={14} /> 开启加速
                      </button>
                    )}
                    {acc.hasPassword && (
                      <button
                        onClick={() => handleRefreshToken(acc.id, acc.label)}
                        style={{ padding: '8px 12px', background: 'var(--bg-secondary)', color: 'var(--primary-color)' }}
                        title="使用账号密码自动重新登录换取新 Token"
                      >
                        <Key size={14} />
                      </button>
                    )}
                    <button
                      onClick={() => {
                        setEditingAccount(acc);
                        setShowAccountModal(true);
                      }}
                      style={{ padding: '8px 12px', background: 'var(--bg-secondary)', color: 'var(--text-secondary)' }}
                      title="编辑账号"
                    >
                      <Edit size={14} />
                    </button>
                    <button
                      onClick={() => handleDeleteAccount(acc.id, acc.label)}
                      style={{ padding: '8px 12px', background: 'var(--bg-secondary)', color: '#f87171' }}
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

      {/* Tab 2: 策略与阈值配置 */}
      {activeTab === 'settings' && (
        <form onSubmit={handleSaveConfig} style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          {/* 轮询与熔断阈值 */}
          <div className="card">
            <h3 style={{ fontSize: 16, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Clock size={18} color="#3b82f6" /> 动态时间阈值与调度频率
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6, color: 'var(--text-secondary)' }}>
                  加速中检测间隔 (分钟)
                </label>
                <input
                  type="number"
                  min={1}
                  value={config.active_interval_minutes || 10}
                  onChange={(e) => setConfig({ ...config, active_interval_minutes: e.target.value })}
                  style={{ width: '100%' }}
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>时长在扣时执行高频监控 (推荐 10~15 分钟)</span>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6, color: 'var(--text-secondary)' }}>
                  已暂停低频休眠间隔 (分钟)
                </label>
                <input
                  type="number"
                  min={5}
                  value={config.idle_interval_minutes || 30}
                  onChange={(e) => setConfig({ ...config, idle_interval_minutes: e.target.value })}
                  style={{ width: '100%' }}
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>账号暂停时低频巡检，节省请求资源</span>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6, color: 'var(--text-secondary)' }}>
                  阶梯预警起始小时 (小时)
                </label>
                <input
                  type="number"
                  min={1}
                  value={config.ladder_start_hours || 2}
                  onChange={(e) => setConfig({ ...config, ladder_start_hours: e.target.value })}
                  style={{ width: '100%' }}
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>超过该时长后，每连续满 1 小时推一次 Webhook</span>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6, color: 'var(--text-secondary)' }}>
                  强制切断暂停阈值 (小时)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min={1}
                  value={config.force_pause_hours || 8}
                  onChange={(e) => setConfig({ ...config, force_pause_hours: e.target.value })}
                  style={{ width: '100%' }}
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>达到该封顶时间立即切断暂停 (默认 8 小时)</span>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6, color: 'var(--text-secondary)' }}>
                  连续检测失败告警阈值 (次)
                </label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={config.max_fail_count || 3}
                  onChange={(e) => setConfig({ ...config, max_fail_count: e.target.value })}
                  style={{ width: '100%' }}
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>连续失败达 X 次触发 Webhook，防网络抖动误报 (默认 3)</span>
              </div>
            </div>
          </div>

          {/* Webhook 通知与自定义 Body 模板配置 */}
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h3 style={{ fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                <Shield size={18} color="#10b981" /> Webhook 消息通知与自定义 Body 模板
              </h3>
              <button
                type="button"
                onClick={handleTestWebhook}
                disabled={testingWebhook}
                style={{
                  padding: '6px 14px',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  color: '#34d399',
                  fontSize: 13,
                }}
              >
                {testingWebhook ? '正在发送测试...' : '🧪 发送测试 Webhook'}
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6, color: 'var(--text-secondary)' }}>
                  服务对外根地址 / 局域网访问地址 (用于生成消息中的手机点击跳转链接)
                </label>
                <input
                  type="url"
                  value={config.external_url || ''}
                  onChange={(e) => setConfig({ ...config, external_url: e.target.value })}
                  placeholder="例如: http://192.168.1.1:9178 或 https://leigod.yourdomain.com"
                  style={{ width: '100%' }}
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  请填入软路由局域网 IP、Tailscale 域名或公网域名。留空则自动检测本机局域网 IP。切勿使用 localhost，否则手机点击会无法连接！
                </span>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6, color: 'var(--text-secondary)' }}>
                  Webhook URL 目标地址
                </label>
                <input
                  type="url"
                  value={config.webhook_url || ''}
                  onChange={(e) => setConfig({ ...config, webhook_url: e.target.value })}
                  placeholder="https://your-domain.com/webhook 或 飞书/钉钉/企微机器人链接"
                  style={{ width: '100%' }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 13, marginBottom: 6, color: 'var(--text-secondary)' }}>
                    Webhook Secret / 鉴权 Token (选填)
                  </label>
                  <input
                    type="text"
                    value={config.webhook_secret || ''}
                    onChange={(e) => setConfig({ ...config, webhook_secret: e.target.value })}
                    placeholder="选填，用于 Authorization: Bearer 或钉钉签名"
                    style={{ width: '100%' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, marginBottom: 6, color: 'var(--text-secondary)' }}>
                    自定义请求头 Headers (选填，JSON 格式)
                  </label>
                  <input
                    type="text"
                    value={config.webhook_headers || ''}
                    onChange={(e) => setConfig({ ...config, webhook_headers: e.target.value })}
                    placeholder='例如: {"X-Token": "secret123"}'
                    style={{ width: '100%', fontFamily: 'monospace', fontSize: 13 }}
                  />
                </div>
              </div>

              {/* 自定义 Body 模板 */}
              <div>
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8 }}>
                  <label style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                    自定义 JSON Body 模板（留空则自动按 URL 类型匹配）
                  </label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)', alignSelf: 'center' }}>一键套用预设:</span>
                    <button
                      type="button"
                      onClick={() => setConfig({ ...config, webhook_template: PRESET_TEMPLATES.markdownTable })}
                      style={{ padding: '3px 8px', fontSize: 11, background: 'rgba(59, 130, 246, 0.2)', color: '#60a5fa', border: '1px solid #3b82f6' }}
                    >
                      # Markdown 表格
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfig({ ...config, webhook_template: PRESET_TEMPLATES.generic })}
                      style={{ padding: '3px 8px', fontSize: 11, background: 'var(--bg-secondary)', color: 'var(--text-secondary)' }}
                    >
                      通用 JSON
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfig({ ...config, webhook_template: PRESET_TEMPLATES.feishuCard })}
                      style={{ padding: '3px 8px', fontSize: 11, background: 'var(--bg-secondary)', color: '#38bdf8' }}
                    >
                      飞书卡片
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfig({ ...config, webhook_template: PRESET_TEMPLATES.dingtalkCard })}
                      style={{ padding: '3px 8px', fontSize: 11, background: 'var(--bg-secondary)', color: '#f59e0b' }}
                    >
                      钉钉卡片
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfig({ ...config, webhook_template: PRESET_TEMPLATES.wecomMarkdown })}
                      style={{ padding: '3px 8px', fontSize: 11, background: 'var(--bg-secondary)', color: '#34d399' }}
                    >
                      企微 Markdown
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfig({ ...config, webhook_template: '' })}
                      style={{ padding: '3px 8px', fontSize: 11, background: 'transparent', color: '#f87171' }}
                    >
                      清空 (默认)
                    </button>
                  </div>
                </div>

                <textarea
                  rows={8}
                  value={config.webhook_template || ''}
                  onChange={(e) => setConfig({ ...config, webhook_template: e.target.value })}
                  placeholder={`留空默认自动匹配平台。\n若自定义，可输入完整 JSON，例如：\n{\n  "msg_type": "text",\n  "content": { "text": "{{title}}\\n{{content}}\\n{{actionUrl}}" }\n}`}
                  style={{ width: '100%', fontFamily: 'monospace', fontSize: 13, lineHeight: '1.4' }}
                />

                <div
                  style={{
                    marginTop: 8,
                    padding: '8px 12px',
                    background: 'var(--bg-secondary)',
                    borderRadius: 6,
                    fontSize: 12,
                    color: 'var(--text-muted)',
                  }}
                >
                  <strong style={{ color: 'var(--text-secondary)' }}>可用占位符：</strong>
                  <code style={{ color: '#60a5fa', margin: '0 4px' }}>{'{{title}}'}</code> 标题 |
                  <code style={{ color: '#60a5fa', margin: '0 4px' }}>{'{{content}}'}</code> 消息正文 |
                  <code style={{ color: '#34d399', margin: '0 4px' }}>{'{{actionUrl}}'}</code> 手机延时/控制链接 |
                  <code style={{ color: '#fbbf24', margin: '0 4px' }}>{'{{actionToken}}'}</code> 32位Hex操作Token |
                  <code style={{ color: '#60a5fa', margin: '0 4px' }}>{'{{accountLabel}}'}</code> 账号名 |
                  <code style={{ color: '#60a5fa', margin: '0 4px' }}>{'{{elapsedHours}}'}</code> 已加速时长(h) |
                  <code style={{ color: '#60a5fa', margin: '0 4px' }}>{'{{surplusHours}}'}</code> 剩余时长(h) |
                  <code style={{ color: '#60a5fa', margin: '0 4px' }}>{'{{timestamp}}'}</code> 时间戳
                </div>
              </div>
            </div>
          </div>

          {/* 本地客户端通信 HMAC Secret */}
          <div className="card">
            <h3 style={{ fontSize: 16, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Lock size={18} color="#f59e0b" /> 本地电脑客户端联动配置 (HMAC-SHA256)
            </h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginBottom: 12 }}>
              在你的打游戏电脑上运行轻量监控脚本，当游戏退出后，电脑向软路由发送 <code>POST /api/local/pause</code> 并附带签名，软路由收到后立即暂停时长。
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                readOnly
                value={config.hmac_secret || ''}
                style={{ flex: 1, fontFamily: 'monospace', color: '#60a5fa' }}
              />
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(config.hmac_secret);
                  alert('HMAC Secret 已复制到剪贴板！');
                }}
                style={{ padding: '8px 16px', background: 'var(--bg-secondary)', border: '1px solid var(--border)', color: '#fff' }}
              >
                <Copy size={14} /> 复制密钥
              </button>
            </div>
          </div>

          <button type="submit" style={{ padding: '12px 24px', background: '#3b82f6', color: '#fff', alignSelf: 'flex-start' }}>
            <CheckCircle2 size={16} /> 保存并应用配置
          </button>
        </form>
      )}

      {/* Tab 3: 审计与操作日志 */}
      {activeTab === 'logs' && (
        <div className="card">
          <h3 style={{ fontSize: 16, marginBottom: 16 }}>运行与审计日志 (最新 50 条)</h3>
          {logs.length === 0 ? (
            <p style={{ color: 'var(--text-muted)', fontSize: 14 }}>暂无日志记录</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {logs.map((log) => (
                <div
                  key={log.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '10px 14px',
                    background: 'var(--bg-secondary)',
                    borderRadius: 8,
                    fontSize: 13,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span className="badge badge-info" style={{ padding: '2px 8px', fontSize: 11 }}>
                      {log.event}
                    </span>
                    <span>{log.message}</span>
                  </div>
                  <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                    {new Date(log.created_at).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 添加/编辑账号弹窗 */}
      {showAccountModal && (
        <div className="modal-overlay">
          <div className="card" style={{ maxWidth: 440, width: '100%' }}>
            <h3 style={{ fontSize: 18, marginBottom: 16 }}>
              {editingAccount.id ? '编辑雷神账号' : '添加雷神账号'}
            </h3>
            <form onSubmit={handleSaveAccount} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>账号标签 (如: 我的主号)</label>
                <input
                  type="text"
                  required
                  value={editingAccount.label || ''}
                  onChange={(e) => setEditingAccount({ ...editingAccount, label: e.target.value })}
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>雷神 Token (选填，直接填入抓到的 account_token)</label>
                <input
                  type="text"
                  value={editingAccount.token || ''}
                  onChange={(e) => setEditingAccount({ ...editingAccount, token: e.target.value })}
                  placeholder="31~64 位 account_token"
                  style={{ width: '100%', fontFamily: 'monospace', fontSize: 13 }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>手机号 (选填，AES 加密保存)</label>
                <input
                  type="text"
                  value={editingAccount.phone || ''}
                  onChange={(e) => setEditingAccount({ ...editingAccount, phone: e.target.value })}
                  placeholder="11位手机号"
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>密码 (选填，AES 加密保存，用于自动重登)</label>
                <input
                  type="password"
                  value={editingAccount.password || ''}
                  onChange={(e) => setEditingAccount({ ...editingAccount, password: e.target.value })}
                  placeholder="留空则保持原密码"
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>工作模式</label>
                <select
                  value={editingAccount.mode || 'guard'}
                  onChange={(e) => setEditingAccount({ ...editingAccount, mode: e.target.value })}
                  style={{ width: '100%' }}
                >
                  <option value="guard">🛡️ 智能守卫模式 (阶梯提醒 + 8h 自动切断)</option>
                  <option value="pause_only">⏸️ 仅手动与 API 暂停模式 (不自动切断)</option>
                  <option value="disabled">🚫 禁用监控</option>
                </select>
              </div>

              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 10 }}>
                <button
                  type="button"
                  onClick={() => setShowAccountModal(false)}
                  style={{ padding: '8px 16px', background: 'transparent', color: 'var(--text-secondary)' }}
                >
                  取消
                </button>
                <button type="submit" style={{ padding: '8px 20px', background: '#3b82f6', color: '#fff' }}>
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
