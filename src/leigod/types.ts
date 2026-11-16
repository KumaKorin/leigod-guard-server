export interface LeigodAccountRow {
  id: number;
  label: string;
  phone_encrypted: string;
  password_encrypted: string;
  account_token: string;
  token_expiry: string;
  mode: 'guard' | 'pause_only' | 'disabled';
  status: 'accelerating' | 'paused' | 'error' | 'unknown';
  recover_time: string;
  pause_surplus_seconds: number;
  last_checked_at: string;
  last_notified_hour: number;
  consecutive_fails: number;
  last_fail_notified: number;
  token_expired_notified: number;
  error_message: string;
  created_at: string;
  updated_at: string;
}

export interface TimeLogResult {
  isAccelerating: boolean;
  recoverTime: string;
  pauseTime: string;
  recoverTag: string;
  pauseSurplusSeconds: number;
  elapsedSeconds: number;
  elapsedHours: number;
}

export interface UserInfoResult {
  pauseStatusId: number; // 0: 加速中, 1: 已暂停
  expiryTimeSamp: number;
  userName: string;
  mobile: string;
}

export interface PauseResult {
  success: boolean;
  alreadyPaused: boolean;
  code: number;
  message: string;
}
