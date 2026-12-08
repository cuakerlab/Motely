# 发布检查单

Motely 的安装包由打 `v*` 标签触发的 [`.github/workflows/release.yml`](../.github/workflows/release.yml) 构建。没有对应密钥时，流水线仍会产出**未签名**安装包，并在 Release 附件 `RELEASE_BUILD_REPORT.md` 里写明自动更新缺了哪一个平台。密钥只放在 GitHub Actions secrets 里，不要写进仓库。

仓库地址：<https://github.com/cuakerlab/Motely>  
预构建服务端镜像：`ghcr.io/cuakerlab/motely`（标签形如 `v1.0.0` 与 `latest`）

## 发版前

1. 用 `./deploy/bump-version.sh <版本>` 把 Cargo、Web、Tauri、鸿蒙的版本号改成同一个值。不要只改其中一个。
2. 提交后打**带注释的标签**并推送：`git tag -a vX.Y.Z -m "Motely X.Y.Z" && git push origin vX.Y.Z`。
3. 不要在没有密钥的情况下指望桌面端静默升级。客户端请求的是  
   `https://github.com/cuakerlab/Motely/releases/latest/download/latest.json`。  
   从 v0.2.3 起这个文件缺失，是因为 `TAURI_SIGNING_PRIVATE_KEY` 为空，构建把 updater 产物关掉了，发布任务无签名可合并。v0.2.1 / v0.2.2 的 `latest.json` 仍在旧 Release 上，但 `releases/latest` 指向 v1.0.0，所以现行客户端拿到的是 404，然后退回手动下载。
4. 更新签名公钥已经写在 `apps/client/src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`。密钥必须能对上这把公钥。换一把新密钥时，要同时改公钥，并且已经装出去的旧客户端会拒绝新签名，只能手动覆盖安装一次。

## GitHub Actions secrets

在仓库 **Settings → Secrets and variables → Actions** 添加。留空表示跳过对应签名，不要填占位符。

| Secret | 来自哪里 | 做什么 | 缺了会怎样 |
|---|---|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | 维护者本机执行 `npx @tauri-apps/cli@2.12.6 signer generate -w ~/.tauri/motely.key` 得到的**整份**私钥文件（含 `untrusted comment` 行） | 给 macOS / Windows / Linux 更新包做 minisign 签名，并生成 `latest.json` | 安装包照常上传，不生成 `latest.json`，桌面端只能手动下载 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 生成上面那把私钥时设的密码。没设密码就不要建这个 secret | 解密私钥 | 私钥有密码但这里为空时，对应桌面构建失败 |
| `APPLE_CERTIFICATE` | Apple Developer Program 的 **Developer ID Application** 证书，导出为 `.p12` 后 `base64 -i cert.p12` | macOS 代码签名 | 跳过签名，DMG 未签名 |
| `APPLE_CERTIFICATE_PASSWORD` | 导出 `.p12` 时的密码 | 导入证书 | 三个 Apple 签名项必须同时有或同时没有，只填一部分会让 macOS 任务失败 |
| `APPLE_SIGNING_IDENTITY` | 钥匙串里的身份全名，例如 `Developer ID Application: Your Name (TEAMID)` | `codesign` 身份 | 同上 |
| `APPLE_ID` | 用于 notarytool 的 Apple ID 邮箱 | 公证 DMG | 没有公证材料时跳过公证。已签名但未公证的应用在别人的 Mac 上仍会被 Gatekeeper 拦截 |
| `APPLE_PASSWORD` | 该 Apple ID 的 [App 专用密码](https://support.apple.com/HT204397)，不是登录密码 | 公证 | 同上 |
| `APPLE_TEAM_ID` | Apple Developer 团队 ID，10 位 | 公证，以及 iOS 签名时写入 `developmentTeam` | 公证需要它；仅签名可以暂时没有 |
| `APPLE_API_KEY` | App Store Connect API 的 `.p8` 全文（可选，用来代替 `APPLE_ID` + `APPLE_PASSWORD`） | 公证 | 不填则走 Apple ID 密码 |
| `APPLE_API_KEY_ID` | App Store Connect API Key ID | 公证 | 与 `APPLE_API_KEY`、`APPLE_API_ISSUER` 一起用 |
| `APPLE_API_ISSUER` | App Store Connect Issuer ID | 公证 | 同上 |
| `WINDOWS_CERTIFICATE` | 代码签名证书导出的 `.pfx`，做 base64。买证书的厂商或单位自己的 CA，不是 GitHub | Windows Authenticode，签进 NSIS / MSI | 跳过，安装包未签名，SmartScreen 会提示 |
| `WINDOWS_CERTIFICATE_PASSWORD` | 导出 `.pfx` 的密码 | 导入证书库 | 证书 secret 有值但密码为空时 Windows 任务失败 |
| `SIGNPATH_API_TOKEN` | [SignPath](https://signpath.io) 组织的 API token | 没有自有证书时，构建后把 `.exe` / `.msi` 交给 SignPath | 五个 `SIGNPATH_*` 都空则跳过。只填一部分会失败。已经用 `WINDOWS_CERTIFICATE` 签过就不再调用 SignPath |
| `SIGNPATH_ORGANIZATION_ID` | SignPath 组织 ID | 同上 | 同上 |
| `SIGNPATH_PROJECT_SLUG` | SignPath 项目 slug | 同上 | 同上 |
| `SIGNPATH_SIGNING_POLICY_SLUG` | SignPath 签名策略 slug | 同上 | 同上 |
| `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` | SignPath artifact configuration slug | 同上 | 同上 |
| `ANDROID_KEYSTORE_BASE64` | `keytool` 生成的上传密钥库（`.jks`），`base64 -w0 release.jks`。同一把钥匙用于 Google Play 与国内应用商店 | 签 release APK / AAB | 改为打 debug APK，可侧载，不能上架 |
| `ANDROID_KEYSTORE_PASSWORD` | 密钥库口令 | 签名 | 三个主键必须同时有 |
| `ANDROID_KEY_ALIAS` | 密钥别名 | 签名 | 同上 |
| `ANDROID_KEY_PASSWORD` | 密钥口令。与库口令相同就可以不建这个 secret | 签名 | 缺省等于 `ANDROID_KEYSTORE_PASSWORD` |
| `IOS_CERTIFICATE` | Apple Developer 的 **Apple Distribution** 证书 `.p12`，base64 | 真机归档 | 不填则只做模拟器编译，不产出可上架的 IPA |
| `IOS_CERTIFICATE_PASSWORD` | 该 `.p12` 的密码 | 导入钥匙串 | 三个 iOS 项必须同时有 |
| `IOS_PROVISIONING_PROFILE` | App Store 描述文件 `.mobileprovision`，base64 | 真机归档 | 同上 |

`GITHUB_TOKEN` 由 Actions 自动注入，用来上传 Release 和推送 GHCR，不用手工建。

第一次推送镜像后，到 GitHub 的 **Packages** 把 `motely` 容器包改成 Public。工作流会尝试调用 API 改可见性，权限不够时这一步失败不影响镜像已经推上去。私有包时，2 GB 的演示机拉不下来。

SignPath 签的是已经打好的 `.exe` / `.msi`。自动更新用的 `.nsis.zip` 仍由 Tauri 在构建时用 minisign 签名，不会被 SignPath 重签。两者解决的是不同的事：minisign 给应用内更新，Authenticode 给 SmartScreen。

## 各平台清单

### 桌面（macOS DMG、Windows、Linux）

标签推上去之后，Release 上应有：

- `motely-client-<ver>-macos-arm64.dmg` 与 `macos-x64.dmg`
- `motely-client-<ver>-windows-x64-setup.exe` 与 `.msi`
- `motely-client-<ver>-linux-amd64.AppImage` 与 `.deb`
- 有更新密钥时还有对应的 `.app.tar.gz` / `.nsis.zip` / `.AppImage.tar.gz`、`.sig` 和根上的 `latest.json`

macOS 流水线在 Apple secrets 配齐时走 **Developer ID + 公证 DMG**，给网页直接下载。这些 secret 还没配上时，打出来的 DMG **没有** Developer ID 签名，也**没有**公证。不要把已经发出的包说成公证过。Mac App Store 不能和这套应用内更新并存（商店版必须走苹果的更新），本流水线不打 Mac App Store 包。要上架商店时另用 Mac App Store 分发证书，在 Xcode 里开沙箱后用 Transporter 上传，并在客户端关掉 updater。

当前 GitHub Releases 里的 `.dmg`（包括 v1.1.1 的 `motely-client-1.1.1-macos-arm64.dmg`）就是未签名、未公证的。浏览器下载还会带上隔离属性，Gatekeeper 在 Apple 芯片上尤其容易弹出「Motely.app 已损坏，无法打开」（英文：“You should move it to the Trash”）。包没有坏。用户把应用拖进「应用程序」后执行 `sudo xattr -cr /Applications/Motely.app`；若还在磁盘映像里，则用 `sudo xattr -cr "/Volumes/Motely/Motely.app"`。然后正常打开。签名和公证是后续发布才做的事。

Linux 桌面客户端目前只打 amd64。服务端静态二进制仍有 amd64 与 arm64。

### Android（Google Play 与国内商店）

- 有上传密钥时产出 arm64 的 APK 和 AAB。AAB 交给 Play Console，APK 交给需要安装包的国内商店（华为、小米、OPPO、vivo、应用宝等各自的开发者后台）。
- 没有密钥时产出 debug APK，文件名仍是 `motely-client-<ver>-android.apk`。
- 应用不内置服务器。第一次打开会要求填写自托管地址，只写域名时会补上 `https://`。手机上的 `127.0.0.1` 是手机自己。
- 工程在 `apps/client/src-tauri/gen/android`。本地调试：`cd apps/client && npm run android:build`。

### iOS（App Store）

- 每次发布都会在 macOS runner 上做模拟器编译（`aarch64-sim`），不需要证书。
- 三个 `IOS_*` secret 齐了才做真机归档。IPA 出现在该次构建的产物里。
- `tauri ios` 只能在 macOS 上初始化。仓库里如果还没有 `src-tauri/gen/apple`，发布任务会先执行 `ios init`。
- 模拟器编译通过不等于已经能提交 App Store。提交前仍要用本机 Xcode 打开归档，在 App Store Connect 填隐私说明、截图和加密出口合规（应用使用了 HTTPS 与本地加密）。

### HarmonyOS（AppGallery）

GitHub 托管的 runner 没有华为的 command-line tools / DevEco SDK，流水线只检查工程文件是否齐全，**不会**打出 HAP。本地步骤：

1. 安装 [DevEco Studio](https://developer.huawei.com/consumer/cn/deveco-studio/)（API 12 / HarmonyOS 5.0.0 或更新）。
2. 同步前端：`./apps/harmony/scripts/sync-web.sh`。
3. 用 DevEco 打开 `apps/harmony`。**File → Project Structure → Signing Configs → Automatically generate signature** 做调试签名。调试描述文件大约 30 天过期。
4. 未签名调试包也可以在命令行打（本机已安装 DevEco 时）：

   ```bash
   export DEVECO_SDK_HOME="$HOME/Library/Huawei/Sdk"   # 以实际安装路径为准
   export PATH="$DEVECO_SDK_HOME/../tools/node/bin:$DEVECO_SDK_HOME/../tools/hvigor/bin:$DEVECO_SDK_HOME/../tools/ohpm/bin:$PATH"
   cd apps/harmony
   ohpm install
   hvigorw assembleHap --mode module -p product=default -p buildMode=debug --no-daemon
   ```

   仓库里的 `build-profile.json5` 不再带签名材料。签名只留在本机，不要把 `.p12`、`.p7b` 或绝对路径提交回去。

5. AppGallery 上架：
   - 注册 [AppGallery Connect](https://developer.huawei.com/consumer/cn/service/josp/agc/index.html) 并完成实名。
   - 创建应用，包名保持 `space.aiepoch.motely`。
   - 在证书管理里创建发布证书与发布描述文件（`.cer` / `.p12` / `.p7b`）。
   - 把材料填进本机的 `signingConfigs`（字段见 [apps/harmony/README.md](../apps/harmony/README.md)），用 release 模式 `assembleHap` 得到签名 HAP / APP。
   - 在版本管理上传包，填写隐私说明：应用连接用户自己的服务器，使用网络与本地存储。审核通过后上架。
6. 个人长期自用不必上架。发布证书侧载即可，描述文件最长约 3 年，换设备要重做 UDID。

### 服务端与公开演示

- 标签构建会推送 `ghcr.io/cuakerlab/motely:<tag>` 与 `:latest`（linux/amd64 与 linux/arm64）。演示机只拉镜像，不在机器上编译。
- 部署步骤见 [deploy.md](deploy.md)。

## 发完之后看什么

1. GitHub Release 里有 `RELEASE_BUILD_REPORT.md`。要自动更新，四个平台行都应该是 “signed and included in latest.json”。
2. 浏览器打开 `https://github.com/cuakerlab/Motely/releases/latest/download/latest.json`，应返回 JSON 而不是 404。
3. 旧版桌面客户端里点检查更新，应看到新版本且模式为应用内安装（密钥正确时）。
4. `docker pull ghcr.io/cuakerlab/motely:latest` 在 amd64 与 arm64 上都能成功。
