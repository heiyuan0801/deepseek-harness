# 未来Ai 远程控制中转服务器 (`weilai-ai-relay`)

轻量级、零数据库、纯内存路由的加密反向隧道中转服务端，让用户手机随时随地远程控制电脑端「未来Ai」发对话、切换多模型协作、审批工具执行与在线生图。

## 架构与安全特点

- **零隐私落盘**：中转服务器不存储任何对话记录、API Key 或本地文件，仅做实时加密隧道转发。
- **单域名开箱即用**：只需绑定一个普通 HTTPS 域名（如 `https://relay.weilai.chat`），无需泛域名通配符证书。
- **无状态高可靠**：设备配对列表保存在用户电脑本地；中转服务器随时重启，电脑端 2 秒自动重连，手机端无需重新扫码。
- **低资源占用**：1 核 1G 云服务器即可稳定承载数百台在线设备。

## 快速部署（Docker 一键启动）

```bash
cd deploy/relay
docker compose up -d --build
```

验证服务健康状态：

```bash
curl http://127.0.0.1:8787/health
# {"ok":true,"service":"weilai-relay","version":1,"connectedDevices":0}
```

## Nginx HTTPS 反向代理示例（必须开启 WebSocket 与关闭缓冲以支持 SSE 流式输出）

```nginx
server {
    listen 443 ssl http2;
    server_name relay.weilai.chat;

    ssl_certificate     /etc/letsencrypt/live/relay.weilai.chat/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/relay.weilai.chat/privkey.pem;

    client_max_body_size 50m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

## 使用方式

1. 将域名填入电脑端 **「未来Ai → 设置 → 手机远程控制 → 中转服务器地址」**（如 `https://relay.weilai.chat`），打开远程控制开关。
2. 使用「未来Ai」手机端 App（或手机浏览器）扫描电脑端生成的配对二维码，即可开始远程发送对话与管理任务。
