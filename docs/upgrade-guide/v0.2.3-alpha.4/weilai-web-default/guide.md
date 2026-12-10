---
kind: upgrade-guide
description: "The default Web profile uses WeiLai.Chat sign-in and no longer loads the DeepSeek official account UI."
---

# Sign in to WeiLai.Chat on the Web profile

English | [中文](guide.zh.md)

## Change

The default Web profile replaces DeepSeek official branding, account sign-in, and automatic credential onboarding with WeiLai.Chat. This affects users who relied on the DeepSeek official account for model access through the default Web profile. The sidebar includes the WeiLai image studio and Super Kanban.

## Migration

1. In the Web sidebar, select **Sign in to WeiLai.Chat**. Use a WeiLai account or gateway API key. In API-key mode, you can supply a separate image key.
2. Select a WeiLai group and model in the conversation model picker. To keep using a custom provider, open Models settings and select or configure that provider instead.
