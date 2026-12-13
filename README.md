# wecom-proxy — 应用通知反代

「应用通知」用的反代基础地址。零依赖 Node，用 Node / PM2 / systemd 跑，不用 Docker。

面板填了反代地址后请求本服务，本服务再转发给企业微信上游。
上游看到的出口 IP 是本机 IP，所以本机要有**固定公网 IP**，并填进自建应用的「可信 IP」。
面板自己就在固定 IP 机器上时不需要本项目，反代地址留空即可。

## 运行

Node >= 18，无需 `npm install`。

```bash
cp .env.example .env
openssl rand -hex 16      # 生成随机串，填进 .env 的 SECRET_PATH
chmod 600 .env
node server.js            # 前台试跑
```

PM2：

```bash
pm2 start server.js --name wecom-proxy && pm2 save
pm2 logs wecom-proxy                     # 改了 .env：pm2 restart wecom-proxy
```

systemd（包里 `wecom-proxy.service` 是模板）：

```bash
sudo mkdir -p /opt/wecom-proxy && sudo cp -r . /opt/wecom-proxy/
sudo cp /opt/wecom-proxy/wecom-proxy.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now wecom-proxy
journalctl -u wecom-proxy -f             # 改了 .env：systemctl restart wecom-proxy
```

service 里按实际改 `WorkingDirectory` 和 `ExecStart` 的 node 路径（`which node`）；
默认 `User=nobody`，目录要 `chmod 755`。原来用 PM2 的先 `pm2 delete wecom-proxy`。

启动日志里要有 `loaded .env` 和 `secret path: enabled`，没有就先别对外开放。
也可以不用 `.env`，直接 `SECRET_PATH=随机串 PORT=9000 node server.js`（优先级更高）。

## 面板怎么填

- 青龙 / 呆呆：corpid、应用 Secret、AgentId、接收人 UserID 照常填；
  反代基础地址填 `https://你的域名/SECRET_PATH`，末尾**不要**加 `/cgi-bin` 或 `/`。
- 应用后台 → 可信 IP：填**本反代服务器的公网 IP**。

## HTTPS

`server.js` 只有 HTTP，直接暴露等于明文传应用 Secret。

- **1Panel 反代**：`.env` 保持 `HOST=0.0.0.0`（容器里的 OpenResty 访问不到 127.0.0.1），
  代理地址填 `http://172.17.0.1:9000`，防火墙别放行 9000，站点申请证书并强制跳转。
- **自装 Nginx**：用包里的 `nginx-https.conf.example`，`.env` 改 `HOST=127.0.0.1`。

## 验证

```bash
curl http://127.0.0.1:9000/healthz                 # {"ok":true}
curl 'https://你的域名/SECRET_PATH/cgi-bin/gettoken?corpid=ww000&corpsecret=fake'
# 返回 errcode 40013 说明已到上游，from ip 就是要填进可信 IP 的地址
```

端口被占看 `ss -tlnp | grep :9000`，换端口改 `.env` 的 `PORT`（反代地址同步改）。

## 配置（.env）

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `9000` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址，1Panel 反代保持默认 |
| `SECRET_PATH` | 空 | 路径密钥，面板基础地址末尾带 `/它` 才放行 |
| `ALLOWED_IPS` | 空 | 只允许这些来源 IP/CIDR，逗号分隔 |
| `TRUST_PROXY` | `0` | 前面有反代时设 `1`，日志和 ALLOWED_IPS 才按真实 IP |
| `ALLOWED_PATHS` | gettoken,message/send,media/upload | 放行的上游接口 |
| `MAX_BODY_MB` | `20` | 请求体上限（发图片/文件） |
| `GEO_LOOKUP` | `1` | 日志显示 IP 归属地（离线库），`0` 关闭 |

## 注意

- 只放行白名单接口，其余 404，不会变成开放代理。
- `SECRET_PATH` 和 `ALLOWED_IPS` 至少开一个，都开最好。
- 日志路径打码、永不记 query，Secret 和 token 不进日志。
- `.env` 明文存，`chmod 600`，不要提交 Git、不要发给别人。
- 不要用别人提供的公共反代，等于把应用 Secret 交给对方。

## 更新归属地库

`ip2region_v4.xdb` 来自 https://github.com/lionsoul2014/ip2region 的 `data/`
（包里这份 2026-11-24）。偶尔覆盖一次再重启服务：

```bash
wget -O ip2region_v4.xdb https://raw.githubusercontent.com/lionsoul2014/ip2region/master/data/ip2region_v4.xdb
```

## 文件

`server.js` 本体 / `geo.js` + `ip2region_v4.xdb` 归属地 / `.env.example` 配置模板 /
`wecom-proxy.service` systemd / `nginx-https.conf.example` / `test/` 测试 / `package.json`
