# Motely 鸿蒙客户端（HarmonyOS NEXT / API 12+）

基于 **ArkTS + ArkWeb（Stage 模型）** 构建的 Motely（微记）鸿蒙原生轻客户端，离线内置前端资源并通过 `window.__MOTELY_HARMONY__` 对接鸿蒙原生安全存储、网络请求、文件选择器与剪贴板能力。

---

## 核心能力

- **离线容器 + 虚拟 HTTPS 域**：通过 `onInterceptRequest` 将 `https://motely-app.local/` 映射到 `rawfile/web/` 离线前端包，保证 `crypto.subtle`（PBKDF2 / AES-256-GCM 零知识密码保险库与私密笔记加解密）完整可用。
- **原生网络与会话托管**：`NetClient` 基于 `@kit.NetworkKit` 代理全部 `/api/` 与 `/a/` 请求，自动携带 `X-Motely-Client: native`、`X-Motely-Platform: harmonyos`、`Authorization: Bearer` 与 `Cookie: motely_session`，并在切换/登录/401 时按服务器隔离管理会话。
- **硬件级凭据保存**：`SecureStore` 基于 `@kit.AssetStoreKit` 持久化保存会话凭证与保险库解锁密语（在不支持 AssetStore 的模拟器环境中自动回退沙箱 `preferences`）。
- **加密附件安全代理**：通过 `onInterceptRequest` 拦截 `https://motely-asset.local/a/...` 携带会话凭证加载缩略图与原图；支持原生 `DocumentViewPicker` 上传/保存附件与 `.motelybak` 备份文件。
- **安全剪贴板与系统避让**：支持敏感文本定时自动清空（`copySecretWithTtl`）、状态栏/底部导航条避让区注入、软键盘内容避让及系统侧滑返回逐层拦截。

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
└── scripts/sync-web.sh        # 构建 web/ 并同步至鸿蒙 rawfile 资源目录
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

### 2. 命令行编译未签名调试包（HAP）

以 macOS 默认安装的 DevEco Studio 工具链为例：

```bash
export DEVECO_SDK_HOME=/Applications/DevEco-Studio.app/Contents/sdk
export PATH=/Applications/DevEco-Studio.app/Contents/tools/node/bin:/Applications/DevEco-Studio.app/Contents/tools/hvigor/bin:/Applications/DevEco-Studio.app/Contents/tools/ohpm/bin:$PATH

cd apps/harmony
ohpm install
hvigorw assembleHap --mode module -p product=default -p buildMode=debug --no-daemon
```

编译产物位于 `apps/harmony/entry/build/default/outputs/default/entry-default-unsigned.hap`。

### 3. 真机或模拟器运行

用 **DevEco Studio** 打开 `apps/harmony` 目录，配置自动签名（`File → Project Structure → Signing Configs → Automatically generate signature`）后直接点击 **Run** 即可安装到真机或鸿蒙模拟器调试。
