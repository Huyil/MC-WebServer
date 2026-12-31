# 部署记录：https://mc.huyil.cn（save-editor）

> 2026-11-17 首次上线。服务器：阿里云 ECS，Alibaba Cloud Linux 3，1Panel v1.10.32 + OpenResty（Docker，host 网络）。

## 组成

| 部分 | 位置 | 说明 |
|---|---|---|
| 站点首页 | `.../www/sites/mc.huyil.cn/index/index.html` | 功能选择（存档编辑 / 在线 AE），仓库里的 `save-editor/home/index.html` |
| 存档编辑器 | `.../www/sites/mc.huyil.cn/index/editor/` | `save-editor/web/dist` 全量拷贝；Vite `base=/editor/` |
| 共用素材 | `.../www/sites/mc.huyil.cn/pack/<MC 版本>/` | 按 Minecraft 版本分目录：`shards/` + `atlas.json/png` + `icons.json` + `icons-0..2.png` + `pack.json`（每版本约 27 MB） |
| 素材版本表 | `.../www/sites/mc.huyil.cn/pack/versions.json` | `{ "default": "1.21.1", "versions": ["1.21.1"] }`；前端优先当前存档版本，找不到回退最高版本 |
| Node bridge | `/opt/mc-save-editor/`（`server/`、`core/`、`node_modules/fflate`、`data/`） | 只提供 `/api/mcsm/*`、`/api/health`、`/api/config` |
| systemd | `/etc/systemd/system/mc-save-editor.service` | `User=mcse`，监听 `127.0.0.1:3082` |
| nginx | `.../www/sites/mc.huyil.cn/proxy/app.conf` | 静态 + `/pack` + `/api` 反代；`conf.d/zz-mcse-ratelimit.conf` 限流 |
| 证书 | `.../www/sites/mc.huyil.cn/ssl/` | `CN=mc.huyil.cn`，2027-01 到期（1Panel 续期） |

Node：`/opt/node22`（v22.23.5，nodejs.org 官方包），`/usr/local/bin/node` 软链；服务用
`node --experimental-transform-types server/index.ts` 直跑 TS，不需要 tsx/npm install。

## 更新前端（最常用）

```bash
# 本机
cd save-editor && npm run build
cd .. && rm -rf .deploy-save-editor && mkdir -p .deploy-save-editor
cp -a save-editor/web/dist .deploy-save-editor/editor
cp -a save-editor/home .deploy-save-editor/home

# 上传（Windows 钥匙；WSL 里直接调 ssh.exe）
cd .deploy-save-editor
tar -czf - editor home | /mnt/c/Windows/System32/OpenSSH/ssh.exe -p 2233 root@huyil.cn 'set -e
  SITE=/opt/1panel/apps/openresty/openresty/www/sites/mc.huyil.cn
  rm -rf /tmp/mcse && mkdir -p /tmp/mcse && tar -xzf - -C /tmp/mcse
  rm -rf $SITE/index/editor && mkdir -p $SITE/index/editor
  cp -a /tmp/mcse/editor/. $SITE/index/editor/
  cp -a /tmp/mcse/home/index.html $SITE/index/index.html
  chown -R root:root $SITE/index && find $SITE/index -type f -exec chmod 644 {} \;
  rm -rf /tmp/mcse'
```

不要再用 `rm -rf $SITE/index/*`：站点根还放着首页，`index/editor/` 才是编辑器。

## 新增一个素材版本

素材目录按 MC 版本分开，前端用 `/pack/versions.json` 挑版本（不匹配就回退最高版本）：

```bash
# 本机打包某个版本的内容包
PACK=data/packs/<包名>/index
cd $PACK && tar -czf - shards atlas.json atlas.png icons.json icons-0.png icons-1.png icons-2.png pack.json | ssh ...
# 服务器：解到 /pack/<mcVersion>/，再更新 versions.json
mkdir -p $SITE/pack/1.20.1 && tar -xzf - -C $SITE/pack/1.20.1
cat > $SITE/pack/versions.json <<'JSON'
{ "default": "1.21.1", "versions": ["1.20.1", "1.21.1"] }
JSON
```

`versions.json` 没有时前端退化为扁平的 `/pack/`（老部署仍可用）。

## nginx

站点配置在 `.../proxy/app.conf`，仓库副本：`save-editor/deploy/nginx-app.conf`。
改动后先 `openresty -t` 再 `-s reload`。

## 更新后端

```bash
tar -czf - server core package.json | ssh ... \
  'tar -xzf - -C /opt/mc-save-editor && systemctl restart mc-save-editor'
# node_modules 只需要 fflate；改依赖时单独同步
```

## 运维命令

```bash
systemctl status mc-save-editor
journalctl -u mc-save-editor -f
curl -s http://127.0.0.1:3082/api/health

# nginx
docker exec 1Panel-openresty-wDxk /usr/local/openresty/bin/openresty -t
docker exec 1Panel-openresty-wDxk /usr/local/openresty/bin/openresty -s reload
```

## 回滚

首次部署前的备份：`/root/backup-mc-huyil/site-20261117-003148.tgz` 与
`mc.huyil.cn.conf.20261117-003148`（站点目录 + vhost）。恢复时解包回
`.../www/sites/`，删除 `proxy/app.conf` 后 reload 即可回到占位页。

## 安全说明

- bridge 只监听 `127.0.0.1:3082`；公网只经 OpenResty `/api/` 反代，并做了 15r/s 限流。
- `/api/mcsm/connect` 的错误已改为通用 502（不泄露内网地址/原始网络错误），详细原因只写服务端日志。
- MCSM 的 apikey 只在服务端内存 + `data/mcsm.json`（0600）里，接口只回掩码。
- 仍建议后续给 `/api/` 加 IP 白名单或 basic auth（当前为了免登录使用未加）。

## 更新记录

### 2026-11-17（协议选择 + 普通用户密钥）

- 前端：面板地址前可选 `http://` / `https://`，粘贴整条 URL 自动识别；错误条改为可换行的行内样式。
- 后端：`insecure` 现在也作用于面板 API（自签 https 面板能 connect）；协议选错给出可操作提示。
- 后端：**支持普通用户 apikey**。MCSM 10.12.4 的 apikey 按用户存，`/api/overview`、`/api/service/remote_services`
  只给管理员，普通用户会拿到同一个 403「密钥不正确」。现在 ping/discover 失败时退回 `/api/auth?advanced=true`
  （需要 `X-Requested-With`），用实例的 `hostIp`（`wss://host:port` → `https://host:port`）推 daemon 地址，
  并对面板的按接口冷却（文件类 2~3 秒）自动等待重试。
- `requireWrite` 增加 `SAVE_EDITOR_READONLY` 检查，只读模式同时挡住 MCSM 上传/备份/删除。
- 新增 `npm run verify:mcsm:readonly`：只读验收（连接 → 实例 → 世界 → region → 下载 level.dat），
  可对线上面板跑，不写远端任何文件。

### 2026-11-17（修复「API 错误」+ 浏览器直连写回）

- **普通用户密钥**此前一直「403 密钥不正确」：MCSM 的 apikey 按用户存，`/api/overview` 与
  `/api/service/remote_services` 只给管理员，权限不足和 key 不存在返回同一句。现在 ping/discover
  失败会退回 `/api/auth?advanced=true`，用实例 `hostIp` 的 `wss://host:port` 推 daemon 地址。
- **面板冷却**：普通用户每个文件接口有 ~0.5s（文件类 3s）冷却，500「此操作冷却中」现在按提示等待重试；
  之前把「约 0 秒」当成 2 秒等，翻 60 页要 90s+。
- **region 清单被截断**：`list()` 原来硬编码 40 页（=4000 条），722 的 6154 个文件少了一截；已改为按 total 翻页。
- **空清单静默失败**：`/regions` 以前 catch 后返回空数组，前端只会说「没有找到 region 文件」；现在返回 `error` 并写日志。
  清单按「面板 + 实例 + 世界」缓存 5 分钟，重连、重开都直接命中。
- **浏览器模式写回**（云部署没有服务端存档目录，原来 `/upload` 收的是服务端路径，必然失败）：
  新增 `POST /api/mcsm/:cid/upload-raw?remoteDir=&filename=&backup=1`，浏览器把 region 字节 POST 给
  bridge，bridge 再走票据分片上传；`.bak` 改为让面板 `files/copy`，不重复传一份大文件。
  nginx `client_max_body_size` 8m → 64m（大 region 可能 10MB+）。
- **OPFS 缓存键**改用「实例昵称 + 世界路径」，原来带 connectionId，每次重连都失效。
- 新增 `verify:mcsm:readonly` 只读验收脚本；mock e2e 增加 raw 上传用例。
