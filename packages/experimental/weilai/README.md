---
description: "Connect WeiLai.Chat accounts and API keys to Harness chat and image tools."
kind: "package-reference"
---

# WeiLai.Chat

English | [中文](README.zh.md)

## Summary

WeiLai connects a Sub2API account or gateway key to the Harness model picker and provides two image tools. Each account chat group has its own route and uses its own key.

## Use this package

Add `@deepseek-ai/dsh-weilai` as a plugin row in a Web profile with Connection, WebServer, the LLM registry, and the tool registry. The owner-only `/weilai/api` endpoints accept account sign-in with optional TOTP or a gateway API key. They also provide status, masked key management, catalog refresh, image generation, edits, and PNG previews. [HTTP routes and inputs](src/http-api.ts)

The plugin row does not require a `config` block. The Host stores credentials in `$DSH_HOME/weilai-auth.json` and saves PNGs under `$DSH_HOME/data/weilai/images`. Set `authFile` or `outputDir` to override those paths. `requestTimeoutMs` changes the upstream HTTP timeout from its default of 180,000 ms.

Sign in from the sidebar or **Settings → WeiLai account and keys**. The settings section lists active chat groups and models, lets account users create and select keys by group, and saves a default image model. Gateway-key sign-in accepts a separate image API key; without one, image requests use the chat key. The sidebar **Image studio** accepts source and mask uploads for edits and lets users download or reuse PNG results in the current visit.

## Understand the implementation

The Host restores a saved sign-in in the background. Status reads the local snapshot without contacting the gateway. Account refresh rotates an expired JWT when a refresh token is available and reloads the viewer's key list and model catalog. The key-creation group selector combines catalog groups with groups already on the user's keys, and keeps the latter if the catalog is unavailable. Routes are replaced as one registry update. When sign-in replaces the built-in DeepSeek default, the Host records the prior selection so logout can restore it.

Image edits accept a local PNG, JPEG, or WebP file or a base64 data URL for the source and optional mask. Generated image URLs are downloaded without a gateway credential. Sign-out clears credentials and model routes. Saved PNGs remain available to the authenticated Harness owner.

## Model Experience

### Image generation and editing tools

#### What the model sees

The model receives schemas for `weilai_generate_image` and `weilai_edit_image`. A successful tool call returns `Saved image to {filePath}`.

#### Token effect

The tool definitions contribute schema tokens when the tool policy exposes them. Results add the saved path as text. An inline source or mask contributes its base64 argument to the tool call.

#### KV Cache effect

Calling a tool appends its result to the active turn. Enabling or disabling the plugin changes the declarations sent on subsequent model calls.

## Known Limitations and Deferred Work

- Account key discovery reads the first 100 keys.
