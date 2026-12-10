---
description: "将 WeiLai.Chat 账户和 API 密钥接入 Harness 对话与图片工具。"
kind: "package-reference"
---

# WeiLai.Chat

[English](README.md) | 中文

## 概述

WeiLai 将 Sub2API 账户或网关密钥接入 Harness 模型选择器，并提供两个图片工具。账户的每个对话分组拥有独立路由，使用该分组的密钥。

## 使用此包

在启用了 Connection、WebServer、LLM 注册表和工具注册表的 Web 配置中添加 `@deepseek-ai/dsh-weilai` 插件行。仅所有者可访问的 `/weilai/api` 接口支持账户登录、TOTP 验证和网关密钥登录，也提供状态、掩码密钥管理、目录刷新、图片生成、编辑和 PNG 预览。[HTTP 路由和输入](src/http-api.ts)

插件行不需要 `config` 块。Host 将凭据保存在 `$DSH_HOME/weilai-auth.json`，将 PNG 保存在 `$DSH_HOME/data/weilai/images`。设置 `authFile` 或 `outputDir` 可以覆盖路径；`requestTimeoutMs` 可调整上游 HTTP 请求默认的 180,000 毫秒超时。

可从侧栏或**设置 → WeiLai 账号与 Key 设置**登录。设置页列出启用的对话分组及模型，允许账号用户按分组创建和选择密钥，并保存默认生图模型。网关密钥登录可提供独立的生图密钥；未提供时，生图请求使用对话密钥。侧栏的**在线生图**支持上传源图和蒙版进行修图，也支持在本次访问中下载 PNG 或以结果图继续修图。

## 实现说明

Host 在后台恢复已保存的登录。状态接口仅返回本地快照，不访问网关。刷新账户时，若有刷新令牌，Host 会轮换已过期的 JWT，并重新获取当前用户的密钥及模型目录。创建密钥时，分组列表合并目录分组与用户密钥已有的分组；目录不可用时，仍保留已有分组。路由通过一次注册表更新整体替换。登录替换内置 DeepSeek 默认模型时，Host 记录原有选择，以便退出登录时恢复。

图片编辑的源图和可选蒙版支持本地 PNG、JPEG、WebP 文件或 base64 数据 URL。下载生成的图片 URL 时不发送网关凭据。退出登录清除凭据及模型路由。已保存的 PNG 仍可由通过认证的 Harness 所有者访问。

## 模型体验

### 图片生成与编辑工具

#### 模型可见内容

模型收到 `weilai_generate_image` 和 `weilai_edit_image` 的定义。工具调用成功时返回 `Saved image to {filePath}`。

#### Token 影响

工具策略启用这些工具时，工具定义会占用 Token。结果以文本形式加入保存路径。使用内联源图或蒙版时，工具调用携带对应的 base64 参数。

#### KV Cache 影响

调用工具会将结果追加到当前轮次。启用或停用插件会改变后续模型调用发送的工具定义。

## 已知限制与后续工作

- 账户密钥发现读取前 100 个密钥。
