# `mc.huyil.cn` 云端网关部署与加固指南

云端 `mc.huyil.cn` **仅部署 Web 网关与前端**，MC 真服继续运行在内网或独立服务器，通过共用游戏端口（默认 `25565`）连接。

## 1. 加密与安全架构说明

- **浏览器 ⇄ 云端网关 (`mc.huyil.cn`)**：由 Caddy / Nginx 提供完整 **TLS 1.3 HTTPS / WSS** 加密，强制 `HSTS`、`HttpOnly; SameSite=Lax; Secure` Cookie、`nosniff`、`X-Frame-Options: DENY` 及登录/测速 IP 限流。
- **皮肤站登录密码零明文出站**：当 MC 服务器绑定 `https://` Yggdrasil 皮肤站（如 `https://skin.blackyin.xyz/api/yggdrasil`）时，网关会直接走 HTTPS 向皮肤站换取 `accessToken`，再把令牌传给 MC 服务端校验——**用户密码永远不会经过 `ws://` 发给后端**。
- **云端网关 ⇄ 内网 MC 真服**：
  - 共用 `25565` 端口上的 HTTP/WS 分流**不**使用 MC/NeoForge 原生的 Login AES/CFB8 加密（因为浏览器与 HTTP 代理不走 MC 登录握手协议）。
  - 如果 MC 真服与云端之间走公网传输，强烈推荐以下任一方式加密后端链路：
    1. **WireGuard / Tailscale 组网**（推荐）：把云端网关和 MC 宿主机接入内网隧道，在 `PRESET_SERVERS` 中填写隧道 IP（预设项自动豁免 SSRF 拦截）。
    2. **Caddy / FRP TLS**：在 MC 宿主机前挂一层 `wss://backend.mc.huyil.cn/ws` 反向代理至 `127.0.0.1:25565`。

## 2. 一键部署（Docker Compose + Caddy 自动 HTTPS）

```bash
cd /opt/web-modpacks
cp deploy/.env.production.example deploy/.env.production
# 编辑 deploy/.env.production，填好 PRESET_SERVERS / BRIDGE_WS_URL
# 并同步静态资源目录 data/packs/webmodpacks 到 /opt/web-modpacks/data/packs/webmodpacks
chmod +x deploy/deploy-mc-huyil-cn.sh
./deploy/deploy-mc-huyil-cn.sh
```

## 3. 裸机部署（systemd + Nginx）

1. 构建前端与协议：`npm ci && npm run build`
2. 配置 `deploy/.env.production`
3. 安装服务：`sudo cp deploy/webmodpacks-gateway.service /etc/systemd/system/ && sudo systemctl enable --now webmodpacks-gateway`
4. 配置 Nginx：复制 `deploy/nginx-mc.huyil.cn.conf` 到 `/etc/nginx/sites-enabled/` 并 `sudo nginx -t && sudo systemctl reload nginx`

## 4. OP 运维与审计日志（零额外密钥）

- 无需配置任何后台密码或静态 `token`。
- 拥有服务器 `ops.json`（权限等级 ≥ 2）的玩家，在 Web 端登录皮肤站账号后，顶栏会自动出现 **`🛡 运维`** 按钮，可查看 TPS/内存、管理/踢出 Web 会话、热重载 `webmodpacks-bridge.json` 及查询/导出操作审计日志（持久化于 `<world>/webmodpacks/audit.jsonl`）。
- 游戏控制台 / OP 指令同样支持 `/wmp status` 与 `/wmp reload`。
