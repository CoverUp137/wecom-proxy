# wecom-proxy — 应用通知反代

「应用通知」用的反代基础地址服务。
零依赖 Node 实现，直接用 Node、PM2 或 systemd 运行，不用 Docker。

原理：面板默认请求上游官方接口，
填了反代地址后改请求本服务，本服务再转发给上游。
上游看到的出口 IP 是本机 IP，所以本机必须有**固定公网 IP**，
并把这个 IP 填进自建应用的「可信 IP」。

> 面板本身就在固定 IP 服务器上时不需要本项目，反代地址留空、
> 直接把面板服务器 IP 填进可信 IP 即可。

## 运行

需要 Node >= 18，无需 `npm install`。

```bash
unzip wecom-proxy.zip && cd wecom-proxy
cp .env.example .env
openssl rand -hex 16   # 生成随机串，填进 .env 的 SECRET_PATH
chmod 600 .env
```

直接跑（前台，关终端就停）：

```bash
node server.js
```

PM2 长期跑（推荐）：

```bash
pm2 start server.js --name wecom-proxy
pm2 save
pm2 logs wecom-proxy
# 改了 .env 后重启：pm2 restart wecom-proxy
```

systemd 长期跑（不想装 PM2 时，包里 `wecom-proxy.service` 是现成模板）：

```bash
sudo mkdir -p /opt/wecom-proxy
sudo cp -r . /opt/wecom-proxy/                 # 把这几个文件拷到固定目录
sudo cp /opt/wecom-proxy/wecom-proxy.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now wecom-proxy
systemctl status wecom-proxy --no-pager        # 应显示 active (running)
journalctl -u wecom-proxy -f                   # 日志，同样应有 loaded .env
# 改了 .env 后：sudo systemctl restart wecom-proxy
```

service 里按实际情况改两处：`WorkingDirectory`（文件放哪）和
`ExecStart` 里的 node 路径（`which node` 查，别想当然写 /usr/bin/node）。

默认以 `User=nobody` 运行，所以 `/opt/wecom-proxy` 目录要让 nobody 能读
（`sudo chmod 755 /opt/wecom-proxy`）；`.env` 保持 `600` 不影响，
`EnvironmentFile` 是 systemd 以 root 读的。

之前用 PM2 跑过的话先 `pm2 delete wecom-proxy` 再起 systemd，
否则 9000 端口被占，日志里是 `EADDRINUSE`。

启动日志应出现 `loaded .env` 和 `secret path: enabled`，
没出现说明 `.env` 没读到或 `SECRET_PATH` 是空的，先别对外开放。

也可以不用 `.env`，直接带环境变量启动（优先级高于 `.env`）：
`SECRET_PATH=你的随机串 PORT=9000 node server.js`

## 面板与应用后台怎么填

- 青龙 / 呆呆：组织 ID（corpid）、应用 Secret、AgentId、接收人 UserID 照常填；
  反代基础地址填 `https://你的域名/SECRET_PATH`，
  **不要**在末尾加 `/cgi-bin` 或 `/`。
- 应用后台 → 应用管理 → 自建应用 → 可信 IP：
  填**本反代服务器的公网 IP**（不是域名、不是面板 IP）。
- 接收人要在该应用的可见范围内。

## HTTPS（Secret 不能明文传输）

`server.js` 本身只提供 HTTP。直接用 `http://服务器IP:9000/SECRET_PATH` 时，
SECRET_PATH、应用 Secret、access_token、消息内容全是明文。

在前面套一层 HTTPS 反代，面板改填 `https://你的域名/SECRET_PATH`：

```text
面板 --HTTPS--> 1Panel/Nginx --本机--> server.js --HTTPS--> 上游接口
```

### 用 1Panel 反代

1Panel 的 OpenResty 跑在 Docker 容器里，注意地址：

1. `.env` 里**不要**设 `HOST=127.0.0.1`，保持默认 `0.0.0.0`，
   否则 OpenResty 容器访问不到宿主机上的 server.js，会 502。
2. 云安全组 / 1Panel 防火墙**不要放行 9000**，公网就直连不了明文端口，
   只有本机和 Docker 网桥能访问。
3. 1Panel → 网站 → 创建网站 → 类型选「反向代理」：
   - 主域名：你的域名（A 记录先解析到服务器）
   - 代理地址：`http://172.17.0.1:9000`
     （172.17.0.1 是 docker0 网关，不确定就 `ip addr show docker0` 查看；
     **不要填 127.0.0.1**，那是 OpenResty 容器自己）
4. 给站点申请 Let's Encrypt 证书，开启 HTTPS 和强制跳转。
5. 检查站点访问日志设置，能关就关，URL 里带 SECRET_PATH 和 应用 Secret。

域名如果还套了 EdgeOne/Cloudflare 这类 CDN，TLS 会在 CDN 终结、
明文对 CDN 可见，回源协议要固定 HTTPS 并关掉缓存；
最干净的是这个子域名直连服务器、不走 CDN。

### 自己装 Nginx

用包里的 `nginx-https.conf.example`，证书用 certbot 申请，
`.env` 里加 `HOST=127.0.0.1` 只监听本机，防火墙关闭 9000 对外。

## 验证

```bash
curl http://127.0.0.1:9000/healthz
# {"ok":true}

# 用假 corpid 也能验证转发链路：返回 errcode JSON 就说明已到上游
curl 'https://你的域名/SECRET_PATH/cgi-bin/gettoken?corpid=ww000&corpsecret=fake'
# {"errcode":40013,"errmsg":"invalid corpid, ..., from ip: 你的服务器IP, ..."}
# from ip 显示的就是要填进可信 IP 的那个地址
```

端口被占（`EADDRINUSE`）时先 `ss -tlnp | grep ':9000'` 看是谁占着，
换端口就改 `.env` 的 `PORT`，1Panel 代理地址的端口要同步改。

## 配置项（.env）

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `9000` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址，1Panel 反代保持默认 |
| `SECRET_PATH` | 空 | 随机路径密钥，面板基础地址末尾带 `/它` 才放行 |
| `ALLOWED_IPS` | 空 | 只允许这些来源 IP/CIDR，逗号分隔 |
| `TRUST_PROXY` | `0` | 前面有反代且用了 ALLOWED_IPS 时设 `1` |
| `ALLOWED_PATHS` | gettoken,message/send,media/upload | 放行的上游接口 |
| `MAX_BODY_MB` | `20` | 请求体上限（发图片/文件时用） |
| `GEO_LOOKUP` | `1` | 日志 IP 后显示归属地（离线库），`0` 关闭 |

## 安全说明

- 只放行白名单接口，其余 404，不会变成开放代理。
- 日志格式：`2026-12-14 05:20:00 1.2.3.4（中国 广东省 深圳市 电信） POST /***/cgi-bin/message/send 200 123ms`，归属地用离线库查、不联网，内网 IP 显示「内网」。配合 `TRUST_PROXY=1` 显示的才是真实请求 IP。
- 没有正确的 SECRET_PATH 谁都用不了；日志只记打码后的路径、
  永不记 query，Secret 和 access_token 不进日志。
- 不要用别人提供的公共反代，等于把应用 Secret 交给对方。
- `SECRET_PATH` 和 `ALLOWED_IPS` 至少开一个；面板出口 IP 固定时两个都开最好。
- `.env` 是明文存的，`chmod 600 .env`，不要提交 Git、不要发给别人。
- 个别面板版本如果不认带路径的基础地址（测试通知失败），
  先去掉 SECRET_PATH 验证，再改用 ALLOWED_IPS 限制来源。

## 更新归属地库

`ip2region_v4.xdb` 来自官方仓库 https://github.com/lionsoul2014/ip2region
的 `data/` 目录，隔几个月覆盖一次即可（包里这份生成于 2026-11-24）：

```bash
cd wecom-proxy
cp ip2region_v4.xdb ip2region_v4.xdb.bak
wget -O ip2region_v4.xdb https://raw.githubusercontent.com/lionsoul2014/ip2region/master/data/ip2region_v4.xdb
# GitHub 慢就换镜像：https://cdn.jsdelivr.net/gh/lionsoul2014/ip2region@master/data/ip2region_v4.xdb
pm2 restart wecom-proxy
```

## 文件

```text
server.js                  反代本体（零依赖，自动读同目录 .env）
geo.js + ip2region_v4.xdb  IP 归属地离线查询（ip2region 数据，约 11MB）
.env.example               配置模板，复制为 .env 填写
package.json               npm start / npm test
nginx-https.conf.example   自装 Nginx 时的 HTTPS 配置示例
wecom-proxy.service        可选：systemd 托管（不用 PM2 时）
test/                      node --test 测试（mock 上游）
```
