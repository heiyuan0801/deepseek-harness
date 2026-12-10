---
kind: upgrade-guide
description: "默认 Web 配置改用 WeiLai.Chat 登录，不再加载 DeepSeek 官方账号界面。"
---

# 在 Web 配置中登录 WeiLai.Chat

[English](guide.md) | 中文

## 变更

默认 Web 配置用 WeiLai.Chat 取代 DeepSeek 官方品牌、账号登录与自动凭证引导。此变更影响通过默认 Web 配置使用 DeepSeek 官方账号访问模型的用户。侧栏包含 WeiLai 在线生图和 Super Kanban。

## 迁移

1. 在 Web 侧栏选择**登录 WeiLai.Chat**，使用 WeiLai 账号或网关 API Key 登录。使用 API Key 登录时，可以提供独立的生图密钥。
2. 在对话模型选择器中选择 WeiLai 的分组与模型。如果要继续使用自定义供应商，请在模型设置中选择或配置该供应商。
