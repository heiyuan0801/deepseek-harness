# 未来Ai 手机端（Capacitor Android APK & iOS App）

基于 Capacitor 构建的原生壳手机应用，支持扫码配对多台电脑、自动切换「同 Wi-Fi 局域网极速直连 / 自有中转服务器外网穿透」，随时随地远程控制电脑端「未来Ai」发对话、切换多模型智能体协作、审批工具执行与在线生图。

## 1. 安装依赖并编译前端壳

```bash
cd mobile
npm ci
npm run build
```

## 2. 生成 Android APK

前置要求为 JDK 21 和 Android SDK Platform 37（可通过 Android Studio 安装）。GitHub Actions 使用 Google Cloud 的 Maven Central 镜像和 Gradle 缓存构建 APK。

```bash
# 首次初始化 Android 原生工程
npm run cap:add:android

# 同步「未来Ai」全套原生图标
npm run icons:sync

# 同步前端资源并打出 Debug APK（可直接装到安卓手机）
npm run android:apk:debug
# 输出路径：mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

如需签名正式版 Release APK，可在 Android Studio (`npm run android:open`) 中点击 **Build → Generate Signed Bundle / APK** 配置你的 `.jks` 签名证书。

## 3. 生成 iOS App / IPA

前置要求：macOS + Xcode 15+ + CocoaPods (`brew install cocoapods`)。

```bash
# 首次初始化 iOS 原生工程
npm run cap:add:ios

# 同步「未来Ai」1024x1024 AppIcon
npm run icons:sync

# 同步前端资源并在 Xcode 中打开
npm run cap:sync
npm run ios:open
```

在 Xcode 中选择 `App` Target → **Signing & Capabilities**：
- 若有 Apple Developer 账号：选你的 Team，即可真机运行或 **Product → Archive** 发布到 TestFlight / App Store；
- 若暂时没有付费开发者账号：可导出未签名 `.ipa` 后通过 AltStore / Sideloadly 自签安装到自己的 iPhone，或直接用 Safari 打开你的中转域名点击「添加到主屏幕」作为 PWA 全屏使用。

## 4. 使用流程

1. 按 [deploy/relay/README.md](../deploy/relay/README.md) 在你的服务器上启动中转服务（如 `https://relay.weilai.chat`）。
2. 在电脑端「未来Ai → 设置 → 手机远程控制」填入你的中转地址并打开总开关。
3. 打开手机端「未来Ai」点击「扫一扫连接电脑」扫描电脑上的二维码，即可随时远程发送对话。
