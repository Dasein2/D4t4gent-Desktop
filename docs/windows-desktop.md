# D4t4gent Windows 桌面版

适用于 Windows x64。每个 Windows 用户独立保存自己的连接、模型和分析历史，无需部署管理后台或单独安装 Node.js。请从 [GitHub Releases](https://github.com/Dasein2/D4t4gent-Desktop/releases) 下载安装程序和同名 SHA-256 校验文件，按[快速开始](../README.md#quick-start)核对。当前为未签名的预览版，Windows 可能显示安全提示。

## 安装和首次设置

1. 双击安装包，确认安装。安装位置为 `%LOCALAPPDATA%\Programs\D4t4gent`。安装程序会添加桌面和开始菜单快捷方式。如果电脑缺少 WebView2，安装程序会尝试联网安装 Microsoft 的运行时。
2. 首次启动先设置分析模型。云服务需填写协议、服务地址、API 密钥和模型 ID。可先获取模型清单，再发送最小测试请求。使用已在本机运行的 Ollama 等兼容服务时，选择「本地 / 无需密钥」，确认地址和已有模型 ID。应用不附带模型权重。
3. 选择 MySQL、PostgreSQL、Apache Doris 或 StarRocks。在同一台电脑上可使用 `127.0.0.1`，局域网使用服务器的内网地址或内部域名。填写端口、数据库和只读账号，测试后选择「保存并连接」或「仅连接，不保存」。应用仍执行现有的只读检查和授权范围限制。
4. 任一步都可稍后配置。右上角应用菜单可重新打开「设置向导」。日常可直接在工作台管理模型渠道和数据库连接。
5. 点 × 或按 Alt+F4 收起到托盘，后台分析可以继续。左键点托盘图标恢复，右键选择「退出应用」彻底退出。升级或卸载前先退出，并等待正在执行的分析结束。

数据库服务必须监听当前电脑可达的地址，防火墙与数据库授权需要允许该电脑访问。能用私网访问时无需把数据库端口开放到公网。若使用 SSH 跳板机，请按连接设置核对主机指纹。网页版依然由网页后端发起连接，网页访问者的网络位置不改变后端可达范围。

## 数据和隐私

- 程序文件与用户数据分开。`%LOCALAPPDATA%\D4t4gent\data` 保存连接、模型配置、会话和本地结果，`desktop.json` 保存主题及引导完成状态等显示偏好。
- 数据库密码和模型密钥沿用项目的凭据加密逻辑。当前 Windows 用户通过 DPAPI 保护本机主密钥 `%LOCALAPPDATA%\D4t4gent\master.dpapi`。请勿删除主密钥或只复制数据目录到其他账户。连接名称、主机、分析历史及本地结果可能含敏感信息，整个目录没有做全盘加密。
- 使用远程模型会将问题、相关表结构和部分查询结果发送给所选服务商。处理敏感数据前请确认组织的授权与模型服务配置。
- 退出后可从 Windows 已安装的应用中卸载。卸载保留用户数据以便重装。需要彻底清除数据时，请先核对并备份自己的历史，再单独处理上述用户数据目录。
- 未随桌面版分发隔离的 Python 分析运行器，相关工具保持关闭。不要把模型生成的代码交给宿主机执行。

## 从源码构建

在 Windows x64 使用 PowerShell 7、Node.js 24 x64、Rust stable 与匹配的 Windows 编译工具链、NSIS 3。构建机应能获取锁定的依赖、对应 Node 版本的许可证和微软 WebView2 引导程序。安装依赖前先核对当前工作目录。

```powershell
npm ci
npm run check
npm run desktop:build
```

构建产物保存在 `desktop/release/`。默认从 PATH 读取 Node、Cargo 和 makensis。使用独立的 GNU 编译环境时，也可传入 `pwsh -NoProfile -File desktop/build.ps1 -ToolsRoot <目录>`。该目录需含 `rustup`、`cargo`、`ucrt64` 和 `nsis-3.11`。构建脚本校验 WebView2 引导程序签名，使用锁文件安装独立生产依赖，过滤开发配置与管理页面，在打包前运行隔离的本地冒烟测试。

## 复测

```powershell
npm test
npm run test:integration:local
cargo test --release --locked --manifest-path desktop/src-tauri/Cargo.toml
npm run desktop:smoke
node desktop/smoke.mjs "$env:LOCALAPPDATA\Programs\D4t4gent\app\runtime"
```

冒烟测试使用临时数据目录、本地脚本模型和 PGlite 的 PostgreSQL 兼容套接字，不读取日常连接和密钥。覆盖两次进程启动、旧令牌失效、管理路由屏蔽、来源拒绝、界面资源、凭据保存、偏好恢复、模型发现和数据库会话。脚本模型生成可复现的工具调用，安装版执行实际的目录查询、SQL、流式输出与证据复核。

在独立目录安装测试依赖后还可以复验引导的表单校验、模型选择、四种数据库的连接表单、返回和完成、托盘和退出请求。此测试使用模拟 DOM，不启动真实桌面窗口。

```powershell
npm install --prefix desktop/.stage/ui --ignore-scripts --no-audit --no-fund jsdom@26.1.0
node desktop/ui-smoke.cjs
```

### 单独验证真实数据库

以下命令只连接 `127.0.0.1` 上的专用测试实例。先用临时密码建立测试账号，在当前终端用 `D4_QA_PASSWORD` 传入同一个临时密码，长度至少 12 位。不要使用日常账号或生产库。每个库的 `analytics` 下仅放一张包含 `amount` 列、恰好 10 行的 `sales` 表，可另有视图。三种引擎都为 `d4_reader` 直接授予该表或库的 SELECT 权限。

| 引擎 | 本机端口 | 额外验证 |
| --- | --- | --- |
| MySQL | 59138 | 可用 `scripts/seed/mysql.sql` 初始化，再创建只读的 `d4_reader`。会话必须进入只读事务。 |
| Doris | 59139 | `d4_writer` 有 SELECT_PRIV 与 LOAD_PRIV，应拒绝连接。 |
| StarRocks | 59140 | `d4_writer` 有 SELECT 与 INSERT。`d4_mixed` 直接获得 SELECT，另授予含 INSERT 的角色。两者都应被拒绝。 |

```powershell
$runtime = Join-Path $env:LOCALAPPDATA 'Programs\D4t4gent\app\runtime'
node desktop/smoke.mjs $runtime mysql
node desktop/smoke.mjs $runtime doris
node desktop/smoke.mjs $runtime starrocks
```

### 独立验证托盘菜单

在有交互式桌面的 Windows 环境，完成构建后运行。测试入口只编入 Rust 测试程序，使用独立的用户目录。默认通过 WebView2 按钮触发生产 IPC 逻辑。需要手动验收时，在该终端先设置 `$env:D4_TEST_TRAY_MANUAL='1'`，第一次弹出点击「打开工作台」，第二次点击「退出应用」。测试从正常的托盘事件处理函数开始，不负责 Windows 通知区图标上的鼠标操作。

```powershell
$previousLocal = $env:LOCALAPPDATA
$previousPath = $env:Path
try {
  $env:Path = (Resolve-Path 'desktop\.stage\app').Path + ';' + $previousPath
  $env:LOCALAPPDATA = Join-Path ([IO.Path]::GetTempPath()) ("D4-tray-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $env:LOCALAPPDATA | Out-Null
  Set-Content (Join-Path $env:LOCALAPPDATA 'tray-test.marker') 'test'
  cargo test --release --locked --manifest-path desktop/src-tauri/Cargo.toml tray_webview -- --ignored --nocapture
} finally {
  $env:LOCALAPPDATA = $previousLocal
  $env:Path = $previousPath
}
```

发布前在干净的 Windows 账户上复验交互式安装、引导校验、明暗主题、窗口缩放、通知区图标、重启持久化、升级和卸载。当前构建未做应用及安装程序的代码签名。
