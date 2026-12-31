#!/usr/bin/env bash
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${DEPLOY_DIR}/.env.production"

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "[deploy] 缺少 ${ENV_FILE}，请先执行：cp deploy/.env.production.example deploy/.env.production 并修改 PRESET_SERVERS / BRIDGE_WS_URL"
  exit 1
fi

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  echo "[deploy] 使用 Docker Compose 构建并启动 mc.huyil.cn 网关与 Caddy HTTPS..."
  cd "${DEPLOY_DIR}"
  docker compose up -d --build
  sleep 3
  echo "[deploy] 检查健康状态："
  curl -fsS http://127.0.0.1:3081/health && echo ""
  echo "[deploy] 启动完成！请确认 DNS mc.huyil.cn 已指向本机且防火墙放行 80/443。"
else
  echo "[deploy] 未检测到 Docker Compose，请参考 deploy/README.md 使用 systemd + Nginx 部署。"
  exit 1
fi
