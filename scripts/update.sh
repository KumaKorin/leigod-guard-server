#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 雷神加速器智能守护服务端 (leigod-guard-server) 自动更新脚本
# 功能：
#   1. 自动从 GitHub 拉取最新代码（首次运行自动 clone）
#   2. 若有未提交的 tracked 文件改动，自动备份 patch 后 reset，保留 .env / data / override
#   3. 支持 Docker Compose 自动重建重启（--mode docker）或 Bun 单文件原子替换（--mode binary）
# ==============================================================================

DEFAULT_REPO_URL="https://github.com/KumaKorin/leigod-guard-server.git"
DEFAULT_BRANCH="main"
DEFAULT_LOCK_FILE="/tmp/leigod-guard-update.lock"

REPO_URL="${REPO_URL:-$DEFAULT_REPO_URL}"
BRANCH="${BRANCH:-$DEFAULT_BRANCH}"
MODE="${MODE:-auto}"
FORCE=0
APP_DIR="${APP_DIR:-}"
BINARY_PATH="${BINARY_PATH:-}"
SERVICE_NAME="${SERVICE_NAME:-}"
LOCK_FILE="${LOCK_FILE:-$DEFAULT_LOCK_FILE}"

usage() {
  cat <<EOF
用法: $0 [选项]

选项:
  --mode <auto|docker|binary>   更新部署模式（默认: auto）
  --dir <path>                  项目根目录（默认: 脚本所在仓库根目录或当前目录）
  --repo <url>                  Git 仓库地址（默认: ${DEFAULT_REPO_URL}）
  --branch <name>               目标分支（默认: ${DEFAULT_BRANCH}）
  --binary-path <path>          binary 模式下目标二进制路径（默认: <dir>/release/leigod-guard-server）
  --service <name>              binary 模式下要重启的 systemd 服务名（可选）
  --force                       即使无新提交也强制重建/重启
  -h, --help                    显示此帮助信息
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode)
      MODE="${2:-}"
      shift 2
      ;;
    --dir)
      APP_DIR="${2:-}"
      shift 2
      ;;
    --repo)
      REPO_URL="${2:-}"
      shift 2
      ;;
    --branch)
      BRANCH="${2:-}"
      shift 2
      ;;
    --binary-path)
      BINARY_PATH="${2:-}"
      shift 2
      ;;
    --service)
      SERVICE_NAME="${2:-}"
      shift 2
      ;;
    --force)
      FORCE=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[Update] 未知参数: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

case "$MODE" in
  auto|docker|binary) ;;
  *)
    echo "[Update] 无效的 --mode 参数: $MODE（仅支持 auto | docker | binary）" >&2
    exit 1
    ;;
esac

# 解析默认项目目录
if [[ -z "$APP_DIR" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [[ -f "${SCRIPT_DIR}/../package.json" ]]; then
    APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
  else
    APP_DIR="$(pwd)"
  fi
fi

# 防止定时任务并发重入
if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    echo "[Update] 已有另一个更新任务正在运行，跳过本次执行。"
    exit 0
  fi
fi

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [Update] $*"
}

if ! command -v git >/dev/null 2>&1; then
  echo "[Update] 缺少 git 命令，请先安装 git。" >&2
  exit 1
fi

FRESH_CLONE=0
if [[ ! -d "${APP_DIR}/.git" ]]; then
  log "未检测到 Git 仓库，正在从 ${REPO_URL} (分支: ${BRANCH}) 克隆到 ${APP_DIR} ..."
  mkdir -p "$(dirname "$APP_DIR")"
  git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
  FRESH_CLONE=1
fi

cd "$APP_DIR"

LOCAL_SHA="$(git rev-parse HEAD)"
log "正在 fetch origin/${BRANCH} ..."
git fetch --prune origin "$BRANCH"
REMOTE_SHA="$(git rev-parse "origin/${BRANCH}")"

if [[ "$FRESH_CLONE" -eq 0 && "$LOCAL_SHA" == "$REMOTE_SHA" && "$FORCE" -eq 0 ]]; then
  log "已是最新版本 (${LOCAL_SHA:0:7})，无需更新。"
  exit 0
fi

# 若存在已跟踪文件的本地修改（例如手动改了 docker-compose.yml），先备份补丁再安全重置
if ! git diff --quiet || ! git diff --cached --quiet; then
  BACKUP_DIR="${APP_DIR}/.update-backups"
  mkdir -p "$BACKUP_DIR"
  BACKUP_FILE="${BACKUP_DIR}/backup-$(date '+%Y%m%d-%H%M%S').patch"
  {
    git diff
    git diff --cached
  } > "$BACKUP_FILE"
  log "检测到 tracked 文件有本地改动，已备份至 ${BACKUP_FILE}"
fi

if [[ "$FRESH_CLONE" -eq 0 && "$LOCAL_SHA" != "$REMOTE_SHA" ]]; then
  log "更新代码: ${LOCAL_SHA:0:7} -> ${REMOTE_SHA:0:7}"
  git reset --hard "origin/${BRANCH}"
elif [[ "$FORCE" -eq 1 ]]; then
  log "启用 --force，将强制重建当前版本 (${REMOTE_SHA:0:7})"
  git reset --hard "origin/${BRANCH}"
fi

# 自动选择部署模式
RESOLVED_MODE="$MODE"
if [[ "$RESOLVED_MODE" == "auto" ]]; then
  if [[ -f "${APP_DIR}/docker-compose.yml" ]] && command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    RESOLVED_MODE="docker"
  elif command -v bun >/dev/null 2>&1; then
    RESOLVED_MODE="binary"
  else
    echo "[Update] 无法自动确定模式：未检测到可用的 Docker 守护进程或 Bun 运行时。" >&2
    exit 1
  fi
fi

log "使用部署模式: ${RESOLVED_MODE}"

read_port_from_env() {
  local port="9178"
  for env_file in "${APP_DIR}/.env" "${APP_DIR}/data/.env"; do
    if [[ -f "$env_file" ]]; then
      local val
      val="$(grep -E '^[[:space:]]*PORT=' "$env_file" | tail -n 1 | cut -d'=' -f2- | tr -d "\"'[:space:]" || true)"
      if [[ -n "$val" ]]; then
        port="$val"
        break
      fi
    fi
  done
  echo "$port"
}

wait_for_health() {
  local port="$1"
  local url="http://127.0.0.1:${port}/api/status"
  if ! command -v curl >/dev/null 2>&1; then
    log "未安装 curl，跳过健康检查 (${url})。"
    return 0
  fi
  log "等待服务健康检查就绪: ${url}"
  for _ in $(seq 1 30); do
    if curl -fsS "$url" >/dev/null 2>&1; then
      log "服务健康检查通过！"
      return 0
    fi
    sleep 1
  done
  echo "[Update] 警告: 30 秒内健康检查未通过 (${url})，请查看日志排查。" >&2
  return 1
}

if [[ "$RESOLVED_MODE" == "docker" ]]; then
  if docker compose version >/dev/null 2>&1; then
    COMPOSE_CMD=(docker compose)
  elif command -v docker-compose >/dev/null 2>&1; then
    COMPOSE_CMD=(docker-compose)
  else
    echo "[Update] 未检测到 docker compose / docker-compose。" >&2
    exit 1
  fi

  log "执行 ${COMPOSE_CMD[*]} up -d --build --remove-orphans ..."
  "${COMPOSE_CMD[@]}" up -d --build --remove-orphans

  APP_PORT="$(read_port_from_env)"
  wait_for_health "$APP_PORT"

  log "清理悬空旧镜像 ..."
  docker image prune -f >/dev/null 2>&1 || true
  log "Docker 更新完成！"
elif [[ "$RESOLVED_MODE" == "binary" ]]; then
  if ! command -v bun >/dev/null 2>&1; then
    echo "[Update] binary 模式需要安装 bun。" >&2
    exit 1
  fi

  if [[ -z "$BINARY_PATH" ]]; then
    BINARY_PATH="${APP_DIR}/release/leigod-guard-server"
  fi
  mkdir -p "$(dirname "$BINARY_PATH")"

  log "安装依赖并构建内嵌 UI ..."
  bun install --frozen-lockfile --omit=optional || bun install --omit=optional
  bun --cwd web install --frozen-lockfile || bun --cwd web install
  bun --cwd web run build
  bun scripts/embed-ui.mjs

  TMP_BIN="${BINARY_PATH}.new.$$"
  log "编译 Bun 单文件二进制 -> ${TMP_BIN}"
  bun build --compile src/index.ts --outfile "$TMP_BIN"
  chmod +x "$TMP_BIN"
  mv -f "$TMP_BIN" "$BINARY_PATH"
  log "已原子替换二进制: ${BINARY_PATH}"

  if [[ -n "$SERVICE_NAME" ]]; then
    if command -v systemctl >/dev/null 2>&1; then
      log "重启 systemd 服务: ${SERVICE_NAME}"
      systemctl restart "$SERVICE_NAME"
      APP_PORT="$(read_port_from_env)"
      wait_for_health "$APP_PORT"
    else
      log "未检测到 systemctl，请手动重启服务进程。"
    fi
  fi

  log "Bun 二进制更新完成！"
fi
