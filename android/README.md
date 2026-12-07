# 把网页应用打包成安卓 App（通用方案）

这个目录是一个「通用安卓壳 + 一键打包脚本」。它把纯 HTML/CSS/JS 的前端直接塞进 APK 的 assets 里，用系统 WebView 打开，不需要 Gradle、Capacitor 或 Cordova，也不需要联网。

## 一、原理

- 原生侧只有一个 `MainActivity`，创建一个全屏 WebView。
- 前端资源全部打进 APK 的 `assets/`，启动时通过虚拟域名 `https://app.local/` 提供给 WebView。
  这样页面拥有稳定的 HTTPS 源站，`localStorage`、`IndexedDB` 等站点存储才能长期保存（直接 `file://` 打开会丢数据）。
- 补了几个网页在 WebView 里缺失的能力：
  - 文件选择器（`<input type="file">`）走系统文件选择；
  - Blob 下载（CSV / ICS 等导出）改为系统「保存到」对话框落盘；
  - 返回键优先让网页回退，再退出应用；
  - 站外链接自动跳系统浏览器。
- 不申请任何权限（无网络权限），数据全部留在本机。

## 二、环境要求

- JDK 8 以上（推荐 17），`javac` 在 PATH 里；
- Android SDK，含 `platforms/android-xx/android.jar` 和 `build-tools`（aapt2、d8、zipalign、apksigner）；
- 脚本会自动在以下位置找 SDK：`ANDROID_HOME`、`ANDROID_SDK_ROOT`、`%LOCALAPPDATA%\Android\Sdk`、`D:\AndroidStudioSDK`、`D:\Android\Sdk`、`C:\Android\Sdk`。

## 三、给当前应用打包

在项目根目录执行：

```powershell
powershell -ExecutionPolicy Bypass -File android\build.ps1
```

产物在 `dist\lightmark-1.0.0.apk`。

手机连上电脑（开启 USB 调试）后可以一步安装：

```powershell
powershell -ExecutionPolicy Bypass -File android\build.ps1 -Install
```

## 四、以后做新应用怎么复用

1. 把整个 `android` 目录复制到新项目里（放在项目根目录下即可）。
2. 改 `android/app.config.json`，只改这几项：`appName`、`packageId`、`versionName`、`versionCode`、`startPage`、`icon`、`themeColor`，必要时调整 `webDir`。
3. 跑同一条命令，得到新 APK。

配置说明：

| 字段 | 作用 |
| --- | --- |
| `appName` | 桌面显示的应用名 |
| `packageId` | 安卓包名，必须是唯一的反向域名，一经发布不要改 |
| `versionName` / `versionCode` | 版本号；每次发版 `versionCode` 必须加 1，否则不能覆盖安装 |
| `webDir` | 前端目录，相对 `android` 目录；默认 `..` 即项目根目录 |
| `startPage` | 启动页，如 `app.html` |
| `icon` | 512×512 的 PNG，脚本自动生成各分辨率图标 |
| `themeColor` | 状态栏、导航栏、启动底色 |
| `orientation` | `portrait` / `landscape` / `unspecified` |
| `minSdk` / `targetSdk` | 默认 24 / 33 |
| `outputName` | 产物文件名前缀 |
| `copyToWeb` | 可选，构建完成后把 APK 复制到该相对项目根目录的路径，用于官网下载链接，如 `download/lightmark.apk` |
| `exclude` | 打包时要跳过的顶层目录 |
| `signing` | 可选，自定义签名（见下） |

## 五、签名与升级

- 不配置签名时，脚本优先用本机 `%USERPROFILE%\.android\debug.keystore`，没有就自动生成到 `android/keystore/`（已加入 .gitignore）。
- 同一个包名必须用同一个签名才能覆盖升级。换电脑打包时，把原来的 keystore 拷过来，或在 `app.config.json` 里配置：

```json
"signing": {
  "keystore": "keystore/release.jks",
  "alias": "release",
  "storePassword": "你的密码",
  "keyPassword": "你的密码"
}
```

- keystore 不要提交到公开仓库。
- 如果要上架应用商店，需要把 `targetSdk` 提到商店要求（如 35），并安装对应的 `platforms/android-35`；注意 targetSdk 35 在 Android 15 上会强制沉浸式布局，需要前端处理安全区。

## 六、常见问题

- **aapt2/d8 找不到**：说明 SDK 路径没被识别，设置 `ANDROID_HOME` 指向 SDK 根目录。
- **安装时报签名冲突**：手机上已装了同包名但不同签名的版本，先卸载再装。
- **页面白屏**：确认 `startPage` 路径存在；构建时会检查并在缺失时直接报错。
- **更新后还是旧页面**：壳本身会屏蔽 `sw.js`，正常重装或覆盖安装即为最新资源。
- **需要 https 接口**：当前壳不申请网络权限，纯离线应用最合适；如果应用要访问网络，在 `template/AndroidManifest.xml` 里加 `<uses-permission android:name="android.permission.INTERNET" />`。