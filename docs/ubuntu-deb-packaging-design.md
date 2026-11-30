# Ubuntu `.deb` 安装包构建与运行时适配设计

2026-11-30。状态：阶段一已实施（Ubuntu x64 `.deb` 打包与运行时适配代码已完成，阶段二按需推进）。面向 LogiNote 桌面端（Electron 35 + React 19 + TypeScript 5.8）在 Ubuntu / Debian 系 Linux 环境下的 `.deb` 打包、产物校验与运行时跨平台适配。

核心目标是：在不破坏现有 Windows NSIS 打包流程、事务发布机制与安全边界的前提下，为仓库新增可复现的 Ubuntu `.deb`（`x64`）打包链路，并修复 Linux 运行时中与 Windows 硬编码路径或 `.exe` 后缀耦合的子进程调用。

本方案**不改变**以下范围：
- Windows 既有的 NSIS 打包配置、完整性标签检查（`installer-output-integrity.mjs`）与 GitHub Releases 发布行为。
- 笔记、教材、复述、个人认知与参考资料的数据契约、审批链路及 S2 / H5P 安全边界。
- 社区平台（`apps/community-api`、`apps/community-web`）及移动端原型。
- Linux 应用内静默自动更新（`.deb` 不引入自研 root 提权更新器，仅降级提示或跳转 Releases）。

---

## 1 当前代码现状与阻塞点

### 1.1 打包配置与资源声明

当前 [electron-builder.yml](../electron-builder.yml) 仅声明了 `win.target: [nsis]`，未声明 `linux` 与 `deb` 目标，也未配置 Linux 所需的桌面元数据（`category`、`maintainer`、`icon`、`artifactName`、`executableName`、`deb.packageName`）。此外，[package.json](../package.json) 当前的 `"name"` 为 `"react-example"`，若不在 `electron-builder.yml` 中显式指定 `linux.executableName` 与 `deb.packageName`，生成的 `.deb` 包名及 `/usr/bin/` 可执行文件名会默认回落为 `react-example` 而非 `loginote`。

`extraResources` 中包含三类依赖本机预构建或外部准备的目录：
- `release/sympy_dist/sympy_server/`（由 `predist` → `npm run build:sympy` 生成）
- `release/stt_dist/stt_server/`（仓库内暂无统一跨平台打包脚本）
- `models/`（离线语音/嵌入模型目录，不在 Git 仓库中提交）

在 Linux 上执行 `electron-builder` 时，若上述目录缺失或包含 Windows 产物，会导致打包失败或将不可执行的 `.exe` 打入 `.deb`。

### 1.2 安装包事务脚本、产物校验与启动验收

[scripts/build-installer.mjs](../scripts/build-installer.mjs) 已实现了较完善的隔离临时目录、输出目录锁（`build/installer-builds/*.lock`）、原子复制替换与失败回滚机制，且 [scripts/installer-output-integrity.mjs](../scripts/installer-output-integrity.mjs) 已在非 `win32` 平台自动跳过 Windows 完整性标签检查（`if (platform !== 'win32') return;`）。

但当前仍有两处强绑定 Windows：
1. `validateInstallerArtifacts` 强绑定 Windows NSIS 产物：
   - 强制读取并校验 `latest.yml`
   - 强制要求产物后缀为 `.exe`、大小 >= 1 MiB、文件头为 `MZ`
   - 强制要求存在对应的 `.blockmap` 并校验其分块覆盖长度
   Linux `.deb` 构建默认不生成 `.exe`、`.blockmap` 或 `latest.yml`，因此直接复用当前校验函数必然失败。
2. [scripts/check-installed-startup.mjs](../scripts/check-installed-startup.mjs) 强绑定 Windows 运行环境：
   - 硬编码断言已安装可执行文件名为 `loginote.exe`
   - 环境变量白名单仅透传 Windows 变量（未透传 `DISPLAY`、`WAYLAND_DISPLAY`、`XDG_RUNTIME_DIR`、`DBUS_SESSION_BUS_ADDRESS`、`XAUTHORITY`）
   - 仅设置 `USERPROFILE` / `APPDATA` / `LOCALAPPDATA`，未设置 `HOME` 与 `XDG_CONFIG_HOME`，导致 Linux 上 `os.homedir()` 预检直接失败。

### 1.3 Python 打包与子进程运行时硬编码

当前存在多处 Windows 硬编码，会在 Ubuntu 打包或运行时触发故障：
1. [scripts/build-sympy.cjs](../scripts/build-sympy.cjs)：路径使用 Windows 反斜杠字面量（`release\\sympy_build`、`release\\sympy_dist\\sympy_server`、`python\\sympy_server.py`），且固定检查输出 `sympy_server.exe`。
2. [src/electron/sympyServer.ts](../src/electron/sympyServer.ts)：打包态固定拼接 `sympy_server.exe`；开发态固定调用 `'python'`。
3. [src/electron/main.ts](../src/electron/main.ts)：打包态固定拼接 `stt_server.exe`；开发态固定调用 `'python'`。
4. [src/electron/pdfMaterial.ts](../src/electron/pdfMaterial.ts) 与 [src/electron/pdf.ts](../src/electron/pdf.ts)：调用 `pdf_extract.py` / `material_visual.py` 时直接使用 `'python'`，而 Ubuntu 默认环境通常只提供 `python3`。
5. [src/electron/main.ts](../src/electron/main.ts) 的 `electron-updater`：`autoUpdater` 在 Linux 下仅原生支持 `AppImage`，在 `.deb` 安装态触发 `checkForUpdates` / `quitAndInstall` 会报错或行为不符合预期。

---

## 2 设计方案

### 2.1 分阶段交付边界

为控制改动风险并遵循「单次提交聚焦单一清晰问题」的贡献规范，拆分为两个可独立验收的阶段：

- **阶段一（核心目标 · 最小可用 `.deb` + SymPy）**：
  - 支持在 Ubuntu x64 上构建可安装、可启动的 `.deb` 包，包含前端、Electron 主进程、H5P 播放器、场景包、PDF Python 脚本与 Linux 版 `sympy_server`。
  - 保留 Windows NSIS 打包与 `check:installer-build` 全量兼容。
  - 修复 Linux 运行时 `.exe` 后缀、`python3` 解释器解析与 `.deb` 自动更新降级。
- **阶段二（可选增强 · 按需推进）**：
  - 补充 Linux 版 `stt_server` 打包脚本及离线模型准备说明（明确来源与许可，不将模型大文件提交入库）。
  - 评估 GitHub Actions `ubuntu-latest` 自动化构建流水线（仅构建与归档，不自动触发 `publish`）。

### 2.2 `electron-builder` 配置设计

在 [electron-builder.yml](../electron-builder.yml) 中新增 `linux` 与 `deb` 配置，保留 `win` / `nsis` 不变：

```yaml
linux:
  target:
    - target: deb
      arch:
        - x64
  executableName: "loginote"
  artifactName: "${productName}-${version}-${arch}.${ext}"
  icon: "public/loginote-mark.png"
  category: "Education;Office;"
  maintainer: "LogiNote Contributors"
  desktop:
    Name: "LogiNote"
    Comment: "Local-first Agentic Learning Workspace"
    StartupWMClass: "LogiNote"
deb:
  packageName: "loginote"
  depends:
    - "libgtk-3-0 | libgtk-3-0t64"
    - libnotify4
    - libnss3
    - libxss1
    - libxtst6
    - xdg-utils
    - "libatspi2.0-0 | libatspi2.0-0t64"
    - libuuid1
    - libsecret-1-0
```

> 注：Ubuntu 24.04+ / 26.04 已完成 64-bit `time_t` 迁移，实际安装的包名为 `libgtk-3-0t64` 与 `libatspi2.0-0t64`，因此使用 `|` 兼容写法以同时覆盖 Ubuntu 22.04 与 24.04+/26.04。

关于 `extraResources` 中可选目录（`models/`、`release/stt_dist/stt_server/`）的处理方案：
- 保留 [electron-builder.yml](../electron-builder.yml) 中既有顶层 `extraResources` 不变，确保 Windows 打包行为零回归。
- 在 [scripts/build-installer.mjs](../scripts/build-installer.mjs) 执行 `linux-deb` 构建时，在当前隔离暂存目录（`stage`）内生成一份过滤后的临时配置（通过 `--config <stage>/electron-builder.linux.json` 传入 `electron-builder`）：
  - 对 `models/` 与 `release/stt_dist/stt_server/` 检查目录是否存在、是否非空且不包含 Windows `.exe` 文件；不满足条件时从本次 Linux 打包的 `extraResources` 中移除，避免缺失目录报错或误打入 Windows 二进制。
  - `release/sympy_dist/sympy_server/` 作为阶段一核心能力，在 `dist:deb` 前通过跨平台化的 `build:sympy` 构建，并校验二进制存在且具备可执行权限（`0755`）。

### 2.3 安装包事务与产物校验扩展

改造 [scripts/build-installer.mjs](../scripts/build-installer.mjs)，保持原有临时目录隔离、输出目录锁、原子发布与失败回滚逻辑完全不变，仅扩展产物校验与平台选择：

1. **目标平台识别与签名兼容**：
   - `runInstallerBuild` 新增可选参数 `platform = process.platform`（便于单平台测试同时覆盖双平台分支）。
   - 根据命令行参数（`--linux` / `--win`）优先识别目标类型（`linux-deb` / `win-nsis`）；未显式指定时按 `platform === 'linux'` 回退 `linux-deb`，其余保持 `win-nsis`。
   - Windows 默认路径保持原样，不改变任何既有调用方式（`npm run dist` 在 Windows 下行为与改动前完全一致）；[scripts/check-installer-build.mjs](../scripts/check-installer-build.mjs) 中未传 `--win` 的既有 Windows 合成用例通过显式注入 `platform: 'win32'` 保持全量通过。
2. **Linux `.deb` 产物校验（`validateDebArtifacts`）**：
   - 扫描暂存输出目录中的 `.deb` 文件，要求至少存在 1 个符合 `${productName}-${version}-*.deb` 命名规范的普通文件（拒绝符号链接、路径穿越和重复名称）。
   - 校验文件大小（>= 1 MiB）与 Debian `ar` 归档魔数（前 8 字节必须为 `!<arch>\n`）。
   - 若本机存在 `dpkg-deb`，可选执行 `dpkg-deb --info` / `--contents` 校验包元数据完整性与版本号一致（与 `package.json` 的 `version` 匹配）。
   - 仅发布通过校验的 `.deb` 文件，沿用 `publishInstallerArtifacts` 的 `.next` → `.previous` 原子替换与回滚流程。
3. **npm 脚本入口**（[package.json](../package.json)）：
   - 保持 `dist`、`predist`、`publish` 语义稳定。
   - 新增 `dist:deb`（仅本地打包，固定 `--publish never`，绝不触发上传）：
     `npm run build:sympy && npm run build:release && npm run build:electron && node scripts/build-installer.mjs --linux deb --publish never`

### 2.4 Python 构建与运行时跨平台适配

1. **[scripts/build-sympy.cjs](../scripts/build-sympy.cjs)**：
   - 所有路径统一改用 `path.join(...)` / `path.resolve(...)`，消除硬编码 `\\`。
   - 输出二进制名按平台区分：`process.platform === 'win32' ? 'sympy_server.exe' : 'sympy_server'`。
   - Linux 下构建完成后验证文件存在且具备可执行位。
2. **统一 Python 解释器解析**：
   - 在 `src/electron/` 新增轻量工具函数（例如 `resolvePythonCommand()`）：
     - Windows：优先 `'python'`。
     - Linux / macOS：优先检测 `'python3'`，不存在时回退 `'python'`。
   - 应用于 [src/electron/sympyServer.ts](../src/electron/sympyServer.ts)（开发态）、[src/electron/main.ts](../src/electron/main.ts)（STT 开发态）、[src/electron/pdf.ts](../src/electron/pdf.ts) 与 [src/electron/pdfMaterial.ts](../src/electron/pdfMaterial.ts)。
3. **打包态二进制名解析**：
   - [src/electron/sympyServer.ts](../src/electron/sympyServer.ts)：`sympy_server${process.platform === 'win32' ? '.exe' : ''}`。
   - [src/electron/main.ts](../src/electron/main.ts)：`stt_server${process.platform === 'win32' ? '.exe' : ''}`；当打包态二进制文件不存在时，记录明确日志并优雅跳过启动，不影响主应用初始化和退出流程。
4. **进程生命周期与退出**：
   - 现有 [src/electron/ownedProcessShutdown.ts](../src/electron/ownedProcessShutdown.ts) 已在 `win32` 使用 `taskkill.exe`，在非 `win32` 使用 `child.kill()`。由于 Linux 下 PyInstaller `--onefile` 启动会产生 bootloader + 实际子进程两层结构，实施时需实测确认 `sympy_server` 退出不留孤儿进程、不阻塞应用关闭；若出现子进程残留，则在 Linux 下改为以独立进程组启动并通过 `process.kill(-pid, 'SIGTERM')` 终止整组。

### 2.5 Linux `.deb` 自动更新降级

在 [src/electron/main.ts](../src/electron/main.ts) 中：
- 判断 `process.platform === 'linux' && !process.env.APPIMAGE` 时，认为当前为包管理器安装的 Linux 发行版（如 `.deb`）。
- 统一拦截 `updater:check`、`updater:download` 与 `updater:quit-and-install` 三个 IPC 处理器：不调用 `autoUpdater.checkForUpdates()` / `downloadUpdate()` / `quitAndInstall()`，而是返回明确的降级状态提示用户前往 GitHub Releases 获取新版本 `.deb`，避免运行时抛出误导性错误或未捕获异常。

---

## 3 预计变更文件清单

| 文件 | 变更性质 | 说明 |
| --- | --- | --- |
| [electron-builder.yml](../electron-builder.yml) | 修改 | 新增 `linux` / `deb` 配置（含 `executableName`、`deb.packageName`、`t64` 兼容依赖与桌面元数据）；保持 `win` / `nsis` 不变 |
| [package.json](../package.json) | 修改 | 新增 `dist:deb` 脚本（本地构建，`--publish never`） |
| [scripts/build-installer.mjs](../scripts/build-installer.mjs) | 修改 | 增加 `platform` 注入、Linux `.deb` 临时配置过滤与产物校验分支；保留原有锁与回滚事务 |
| [scripts/check-installer-build.mjs](../scripts/check-installer-build.mjs) | 修改 | 保留全部 Windows 事务断言（显式 `platform: 'win32'`），新增 Linux `.deb` 合成产物校验、截断/非法魔数/版本错配拦截用例 |
| [scripts/check-installed-startup.mjs](../scripts/check-installed-startup.mjs) | 修改 | 按平台适配已安装可执行文件名（`loginote` / `loginote.exe`）、隔离 `HOME`/`XDG_CONFIG_HOME` 及透传 Linux 显示环境变量 |
| [scripts/build-sympy.cjs](../scripts/build-sympy.cjs) | 修改 | 跨平台路径与输出二进制名（Linux 无 `.exe`） |
| `src/electron/pythonRuntime.ts`（拟新增） | 新增 | 统一解析本机 `python3`/`python` 及打包态二进制后缀 |
| [src/electron/sympyServer.ts](../src/electron/sympyServer.ts) | 修改 | 使用跨平台二进制名与 Python 解释器解析 |
| [src/electron/main.ts](../src/electron/main.ts) | 修改 | STT 跨平台二进制名与缺失优雅降级；Linux `.deb` 自动更新三处 IPC 统一降级 |
| [src/electron/pdf.ts](../src/electron/pdf.ts) / [src/electron/pdfMaterial.ts](../src/electron/pdfMaterial.ts) | 修改 | 使用跨平台 Python 解释器解析 |
| [README.md](../README.md) | 修改（阶段一完成后） | 补充 Ubuntu `.deb` 本地构建前置条件与限制说明 |

---

## 4 风险与边界核对

1. **Ubuntu 24.04+ AppArmor 沙箱限制**：
   - 新版 Ubuntu 默认限制非特权 user namespaces。`electron-builder` 生成的 `.deb` 会附带 `postinst` 脚本设置 `chrome-sandbox` 权限（`4755`），但仍需在目标 Ubuntu 系统实际安装后验证启动是否正常。
2. **原生模块 ABI 匹配（`onnxruntime-node`）**：
   - `.deb` 必须在 Linux（Ubuntu）环境执行 `npm ci` 后构建，禁止复用 Windows 的 `node_modules`。
3. **Python 依赖（PDF 抽取）**：
   - 打包态 `pdf_extract.py` 与 `material_visual.py` 依赖宿主机 Python 环境的 `PyMuPDF` / `pdfplumber`（缺失时 `pdf.ts` 已具备回退到 `unpdf` 的机制），文档需如实说明该前提，不假定 `.deb` 内置了完整 Python 运行时。
4. **安全与隐私边界**：
   - 不提交 `.deb` 产物、`release/`、`build/`、`models/` 或任何真实学习数据。
   - 不通过放宽系统安全策略或修改权限绕过打包/安装校验错误。

---

## 5 验证计划（按贡献规范分层与多平台策略）

后续安装包会同时面向多平台（Windows NSIS 与 Ubuntu `.deb`，未来可能扩展至 macOS）。单台开发机无法也不应伪造其他操作系统的真机验收结论，因此采用**「单平台全逻辑合成覆盖 + 宿主平台真机闭环 + 跨平台真机由对应系统/CI 矩阵补齐」**的三层验证策略，并按 [CONTRIBUTING.md](../CONTRIBUTING.md) 在 PR 中严格区分各层结论：

### 5.1 单一平台可 100% 覆盖的验证（全平台逻辑）

1. **类型检查**：
   - `npm run lint`（含 `apps/community-api` 与 `apps/community-web` 依赖安装后的全仓 TypeScript 检查）。
2. **多平台打包事务与平台分支合成回归**：
   - `npm run check:installer-build`：通过注入 `spawnProcess` 替身与目标平台参数，在任意单一操作系统（Ubuntu 或 Windows）上**同时执行**：
     - Windows NSIS 合成用例（`MZ` 文件头、`.blockmap`、`latest.yml`、坏包拦截、目录锁、原子替换与失败回滚）；
     - Linux `.deb` 合成用例（`!<arch>\n` 魔数、版本号匹配、坏包/路径穿越拦截、目录锁、原子替换与失败回滚）。
   - 平台相关运行时逻辑（如 `pythonRuntime.ts`、`ownedProcessShutdown.ts`、`installer-output-integrity.mjs`）统一支持注入 `platform` 参数，确保在单一平台上即可覆盖 `win32` 与 `linux` 两条代码路径。
   - 同步运行 `npm run check:electron-build`、`npm run check:startup-maintenance`、`npm run check:application-shutdown`。

### 5.2 当前宿主平台的真机闭环验证（Ubuntu）

在 Ubuntu x64 环境执行真实构建与安装冒烟：
1. 执行 `npm run dist:deb`，产出 `release/LogiNote-<version>-x64.deb`（或对应架构命名）。
2. 执行 `dpkg-deb --info` 与 `dpkg-deb --contents` 校验包元数据、依赖项与安装路径。
3. 执行 `sudo apt install ./release/<pkg>.deb` 完成真实安装，验证桌面入口与 `chrome-sandbox` 权限。
4. 使用隔离合成数据目录运行 [scripts/check-installed-startup.mjs](../scripts/check-installed-startup.mjs)，验证已安装程序的主页面、preload、数据根 IPC、正常退出与二次启动；并补充冒烟：新建保存笔记、SymPy 服务启动与退出、缺失 STT 时优雅降级、点击检查更新给出合理降级提示。

> **明确禁止**：不在 Linux 上通过 Wine 或跨平台模拟方式冒充 Windows 真机验收。`onnxruntime-node` 原生绑定、PyInstaller 产出二进制、Windows Integrity Level 探针（`windows-file-integrity.ps1`）及 Electron 沙箱行为均强依赖真实目标 OS。

### 5.3 跨平台真机验证补齐方式

- **PR 协作阶段（短期）**：在 PR 描述中如实拆分「已验证」与「未验证」边界。例如在 Ubuntu 上提交时，明确注明：已验证全仓类型检查、Win/Linux 双平台合成事务回归、Ubuntu 真机 `.deb` 构建与安装启动；**未在本机验证** Windows 实体机 NSIS 打包与安装（需 Windows 环境或维护者复测）。
- **自动化矩阵 CI（阶段二规划）**：在 `.github/workflows/` 引入 PR / 手动触发的 OS Matrix（`ubuntu-latest` + `windows-latest`），分别在各自真实操作系统上执行构建与 `check-installed-startup.mjs`（Linux 下配合 `xvfb-run`），仅保留构建校验与临时 artifact 归档，不自动触发 `publish`。
