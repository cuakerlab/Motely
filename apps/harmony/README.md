# Motely 鸿蒙客户端（HarmonyOS NEXT / API 12+）

基于 **ArkTS + ArkWeb（Stage 模型）** 构建的 Motely（私笺）鸿蒙原生轻客户端（CuakerLab / 歘客实验室出品，仓库地址：[github.com/cuakerlab/Motely](https://github.com/cuakerlab/Motely)），离线内置前端资源并通过 `window.__MOTELY_HARMONY__` 对接鸿蒙原生安全存储、网络请求、文件选择器与剪贴板能力。

---

## 核心能力

- **离线容器 + 虚拟 HTTPS 域**：通过 `onInterceptRequest` 将 `https://motely-app.local/` 映射到 `rawfile/web/` 离线前端包，保证 `crypto.subtle`（PBKDF2 / AES-256-GCM 零知识密码保险库与私密笔记加解密）完整可用。
- **原生网络与会话托管**：`NetClient` 基于 `@kit.NetworkKit` 代理全部 `/api/` 与 `/a/` 请求，自动携带 `X-Motely-Client: native`、`X-Motely-Platform: harmonyos`、`Authorization: Bearer` 与 `Cookie: motely_session`，并在切换/登录/401 时按服务器隔离管理会话。
- **硬件级凭据保存**：`SecureStore` 基于 `@kit.AssetStoreKit` 持久化保存会话凭证与保险库解锁密语（在不支持 AssetStore 的模拟器环境中自动回退沙箱 `preferences`）。
- **加密附件安全代理**：通过 `onInterceptRequest` 拦截 `https://motely-asset.local/a/...` 携带会话凭证加载缩略图与原图；支持原生 `DocumentViewPicker` 上传/保存附件与 `.motelybak` 备份文件。
- **安全剪贴板与系统避让**：支持敏感文本定时自动清空（`copySecretWithTtl`）、状态栏/底部导航条避让区注入、软键盘内容避让及系统侧滑返回逐层拦截。
- **系统分享直达笔记**：在系统「分享」面板中选择 Motely（或从相册/文件管理器分享到 Motely），App 通过 `onNewWant` 接收分享文件，立刻复制到应用缓存（避免分享临时授权过期），再由 Web 层取件并插入当前笔记；没有打开笔记时自动新建一篇并写入。

---

## 目录结构

```text
apps/harmony/
├── AppScope/                  # 应用元数据（bundleName: space.aiepoch.motely）与图标
├── entry/
│   └── src/main/
│       ├── ets/
│       │   ├── bridge/        # __MOTELY_HARMONY__ 原生桥接、网络、AssetStore、系统交互
│       │   ├── entryability/  # UIAbility 入口与沉浸式避让区监听
│       │   └── pages/         # Index.ets ArkWeb 容器与资源/文件拦截器
│       └── resources/rawfile/web/  # 由 scripts/sync-web.sh 同步的 web/dist（git 忽略）
├── hvigor/                    # Hvigor 构建配置
└── scripts/
    ├── sync-web.sh            # 构建 web/ 并同步至鸿蒙 rawfile 资源目录
    └── build-install.sh       # 一键构建签名 HAP + 安装到真机
```

---

## 构建与调试

### 环境要求

- **DevEco Studio**（兼容 HarmonyOS 5.0.0 / API 12+ SDK）
- **Node.js 20+**（用于构建 `web/` 前端资源）

### 1. 同步前端离线包

每次修改 `web/` 代码后，执行：

```bash
cd /path/to/Motely
./apps/harmony/scripts/sync-web.sh
```

### 2. 一键构建 + 安装到真机（推荐）

```bash
cd /path/to/Motely
./apps/harmony/scripts/build-install.sh            # 构建 + 安装 + 启动
./apps/harmony/scripts/build-install.sh --sync     # 先重新同步 web/dist 再构建
./apps/harmony/scripts/build-install.sh --build-only
```

脚本会自动完成：定位 DevEco Studio 工具链 → 编译签名 HAP → 打印当前签名到期时间 → 用 `hdc` 安装到已连接设备并拉起应用。
产物位于 `apps/harmony/entry/build/default/outputs/default/entry-default-signed.hap`。

> 若本机存在 `apps/harmony/signing.local.json5`，脚本会在构建前临时把其中的签名配置套进
> `build-profile.json5`（并给产品块补上 `signingConfig` 引用），构建结束立即还原。
> 这样命令行产出的就是**已签名** HAP，同时仓库里始终不含任何凭据。

### 3. 命令行编译未签名调试包（HAP）

以 macOS 默认安装的 DevEco Studio 工具链为例：

```bash
export DEVECO_SDK_HOME=/Applications/DevEco-Studio.app/Contents/sdk
export PATH=/Applications/DevEco-Studio.app/Contents/tools/node/bin:/Applications/DevEco-Studio.app/Contents/tools/hvigor/bin:/Applications/DevEco-Studio.app/Contents/tools/ohpm/bin:$PATH

cd apps/harmony
ohpm install
hvigorw assembleHap --mode module -p product=default -p buildMode=debug --no-daemon
```

编译产物位于 `apps/harmony/entry/build/default/outputs/default/entry-default-unsigned.hap`。

### 4. 真机或模拟器运行

用 **DevEco Studio** 打开 `apps/harmony` 目录，配置自动签名（`File → Project Structure → Signing Configs → Automatically generate signature`）后直接点击 **Run** 即可安装到真机或鸿蒙模拟器调试。

---

## 打包分发与签名有效期

### 调试签名的有效期限制

DevEco Studio 自动生成的**调试签名**由两部分组成：

| 凭据 | 位置 | 有效期 |
|---|---|---|
| 调试证书 `.cer` | `~/.ohos/config/default_harmony_*.cer` | 长期（签发即长期有效） |
| 调试描述文件 `.p7b` | `~/.ohos/config/default_harmony_*.p7b` | **约 30 天** |

**描述文件到期后签名即失效**，已安装的应用无法再启动或更新，必须重新签名并重装。
`build-install.sh` 每次执行都会打印当前描述文件的到期时间，避免装完才发现包已过期。

调试签名的包在设备上还需开启**开发者模式**才能安装与运行。

### 长期自用：不需要上架官方商店

个人长期使用**无需发布到 AppGallery**。只要用「发布证书 + 发布描述文件」自签名，即可直接 `hdc install` 侧载：

1. 注册 [AppGallery Connect](https://developer.huawei.com/consumer/cn/service/josp/agc/index.html) 个人开发者账号并完成实名认证；
2. 在「我的应用 → 应用管理 → 证书管理」中创建**发布证书**（下载 `.cer` 与 `.p12`）；
3. 在「版本管理 → 描述文件」中创建**发布描述文件**（`.p7b`），绑定目标设备 UDID，类型选「预览」或「正式」；
4. 将两份凭据填进本机私有的 `apps/harmony/signing.local.json5`（该文件已被 `.gitignore` 忽略，**不要提交**）：

```json5
{
  "signingConfigs": [
    {
      "name": "default",
      "type": "HarmonyOS",
      "material": {
        "certpath": "/path/to/release.cer",
        "keyAlias": "releaseKey",
        "keyPassword": "<p12 密码>",
        "profile": "/path/to/release.p7b",
        "signAlg": "SHA256withECDSA",
        "storeFile": "/path/to/release.p12",
        "storePassword": "<p12 密码>"
      }
    }
  ]
}
```

5. 重新执行 `./apps/harmony/scripts/build-install.sh`，脚本会自动套用该配置并打出签名包。

发布描述文件有效期最长可达 **3 年**，期间可直接覆盖安装升级，**不需要上架、不需要审核**。
若使用发布证书签名，设备也可以**关闭开发者模式**正常运行。

> 提示：发布描述文件绑定了设备 UDID，换机需要重新创建并填写新的 UDID。

仓库里的 `build-profile.json5` **不包含**签名材料。本机自动签名或发布证书只放在自己的 DevEco 配置里，不要把 `.p12`、`.p7b` 和绝对路径提交回 git。

---

## 上架华为 AppGallery

GitHub 托管 runner 没有 HarmonyOS command-line tools，CI 只检查工程文件是否还在，不产出 HAP。上架在装有 DevEco Studio 的电脑上完成。

1. 在 [AppGallery Connect](https://developer.huawei.com/consumer/cn/service/josp/agc/index.html) 注册开发者并完成实名认证。
2. 创建应用，包名使用 `space.aiepoch.motely`（与 `AppScope/app.json5` 的 `bundleName` 一致）。版本号先用 `./deploy/bump-version.sh` 改到与本次发布相同。
3. 执行 `./apps/harmony/scripts/sync-web.sh`，把当前 `web/dist` 打进 `rawfile`。
4. 在 AppGallery Connect 的证书管理中创建**发布证书**和**发布描述文件**。发布描述文件选正式类型。
5. 用 DevEco Studio 打开 `apps/harmony`，在 Signing Configs 填入发布证书路径与口令（字段示例见上文「长期自用」一节），`buildMode` 选 `release`，执行 `assembleHap` 或 `assembleApp`。
6. 在应用的版本管理中上传签名包。隐私说明写明：应用连接用户自己部署的 Motely 服务器，使用网络与应用私有存储，不提供厂商云笔记。
7. 提交审核。审核通过后即可在 AppGallery 搜索安装。

侧载自用不必走第 6、7 步。发布证书签过的包可以用 `hdc install` 安装，设备可以关闭开发者模式。密钥与描述文件的有效期、换机注意点见上文。

更完整的多平台发版清单（含 GitHub secrets）在 [docs/RELEASING.md](../../docs/RELEASING.md)。
