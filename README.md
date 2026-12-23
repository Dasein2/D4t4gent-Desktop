<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/brand/lockup-dark.svg" />
    <img src="web/brand/lockup.svg" alt="D4t4gent" width="420" />
  </picture>
</p>

<h1 align="center">D4t4gent Desktop</h1>

<p align="center">
  用自然语言分析数据库，在桌面工作台查看图表、结果和生成它们的 SQL。<br />
  Ask questions about your data and inspect the SQL behind each answer.
</p>

<p align="center">
  <a href="https://github.com/Dasein2/D4t4gent-Desktop/releases/download/v0.2.0/D4t4gent-0.2.0-windows-x64-setup.exe"><strong>下载 Windows x64 v0.2.0</strong></a> ·
  <a href="https://github.com/Dasein2/D4t4gent-Desktop/releases/tag/v0.2.0">Windows 校验值</a> ·
  <a href="https://github.com/Dasein2/D4t4gent-Desktop/releases/download/v0.1.3/D4t4gent-0.1.3-macos-universal.dmg"><strong>下载 macOS 通用版 v0.1.3</strong></a> ·
  <a href="https://github.com/Dasein2/D4t4gent-Desktop/releases/tag/v0.1.3">Mac 校验值与 ZIP</a> ·
  <a href="https://github.com/Dasein2/D4t4gent">自托管 Web 版</a>
</p>

<p align="center">
  <img alt="macOS 14+ Universal" src="https://img.shields.io/badge/macOS_14%2B-Universal-414141" />
  <img alt="Windows x64" src="https://img.shields.io/badge/Windows-x64-2563eb" />
  <img alt="Read-only database access" src="https://img.shields.io/badge/source%20access-read--only-087f68" />
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-52525b" /></a>
</p>

连接 MySQL、PostgreSQL、Apache Doris 或 StarRocks 后，可以直接浏览源表、执行只读 SQL，也可以把指定表和业务文档授权给其他 AI 工具。使用内置 AI 分析时再配置模型。桌面版随附运行环境，无需另装 Node.js、Docker 或部署管理后台。

> **Windows v0.2.0** 默认开启交互回答。可以展开任务步骤，在图表和明细之间切换，或对已保存的结果排序。升级前请保存 SQL 草稿，退出旧版并备份工作台数据。
>
> Windows 安装包未签名。macOS 14 及以上的 Apple 芯片和 Intel Mac 使用同一份通用应用，仅有临时签名，未经 Developer ID 签名和 Apple 公证。请从本仓库下载并核对校验值。

[Windows v0.2.0 发行说明](docs/releases/v0.2.0.md) · [Mac 安装与快捷键](docs/macos-desktop.md) · [查表、SQL 与独立窗口](docs/windows-desktop.md#workbench) · [MCP 接入与授权](docs/windows-desktop.md#mcp)

![首次设置向导中可选择四种数据库连接](docs/images/desktop-setup.jpg)

## Table of contents

[开始使用](#quick-start) · [分析与核对](#analysis) · [数据与隐私](#privacy) · [源码构建](#build) · [反馈](#contributing) · [许可](#license)

## Quick start

**Mac v0.1.3**　按 [Mac 安装指南](docs/macos-desktop.md) 核对 DMG 或 ZIP，将 D4t4gent 拖入「应用程序」并打开。按 ⌘O 打开表，按 ⌘N 新建查询，按 ⌘↩ 执行只读 SQL。

**Windows x64 v0.2.0**

1. **安装**　升级前先从托盘退出旧版。运行 `D4t4gent-0.2.0-windows-x64-setup.exe`，确认安装和保存位置后选择「安装并打开」。缺少 Microsoft Edge WebView2 时，安装程序会尝试联网安装它。
2. **选择是否配置模型**　只查表、写 SQL 或接入其他 AI 工具时，可点「稍后设置」。使用内置 AI 分析时，填写模型服务地址、模型 ID 和所需凭据。模型测试会向选定的服务发送请求。
3. **连接数据库**　在设置向导中填写连接信息并测试。服务运行在本机时可以使用 `127.0.0.1`，局域网数据库使用当前电脑可达的地址。可选择仅连接一次。
4. **查表或分析**　点击顶部「打开表」或双击右侧目录中的表名。按 Ctrl+N 新建查询。已配置模型时，可以单击表名查看字段，再选择「针对这张表提问」。

下载同一版本的 `.exe` 和 `.exe.sha256` 后，可以在下载目录运行以下 PowerShell 命令。结果应为 `True`。

```powershell
$file = 'D4t4gent-0.2.0-windows-x64-setup.exe'
$expected = (Get-Content -LiteralPath "$file.sha256" -Raw).Split(' ')[0]
(Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash -eq $expected
```

### Windows 自定义安装和存储位置

安装时可以分别选择**安装位置、工作台数据、导出文件和缓存**。安装后在右上角「应用菜单 → 存储位置」可更改后三项，保存后从菜单退出应用再打开。更换工作台数据目录时请选择空文件夹，应用会在下次启动时复制数据并保留原件。更换程序目录需要重新运行安装包。详见[路径示例和迁移说明](docs/windows-desktop.md#locations)。

### 让其他 AI 工具查询工作台资产

从右上角「应用菜单 → MCP 服务」或已保存资产的「更多 → MCP 授权」进入。服务默认关闭。为每个工具分别创建客户端，选择表和业务文档。建议先指定一张表，选择「逐次确认」，在工作台查看 SQL 后再允许本次请求。[接入步骤和权限说明](docs/windows-desktop.md#mcp)

## Analysis

假设订单表有 `region` 和 `amount` 两列，可以从下面的问题开始。

> 按地区统计订单数和总金额，按总金额降序排列。单独列出地区为空的订单，并用柱状图展示对比。

点击「可视化」可要求本次回答带有[交互视图](docs/architecture-v2/intelligent-ui.md)。切换到明细表查看选中的地区，再打开引用核对结果行、计算口径和 SQL。来源标记只说明任务取过数据，不保证模型的结论正确。需要改变口径时，可以接着问「排除地区为空的记录后，各地区的金额占比是多少？」。

![在深色模式下检查示例订单表的字段和类型](docs/images/desktop-schema.jpg)

## Privacy

- 分析服务在当前电脑运行，只监听本机回环地址。模型调用由你选择的服务处理。使用远程模型时，问题、表结构和部分查询结果可能会发送到该服务。
- MCP 通过本机标准输入输出接入。外部工具可能将获准读取的结构、结果和文档发给其模型。复制的接入配置含客户端密钥，请只保存在可信工具的本机用户设置里。
- Windows 使用 DPAPI 保护主密钥，工作台数据默认保存在 `%LOCALAPPDATA%\D4t4gent\data`。Mac 使用登录钥匙串保护主密钥，默认数据目录为 `~/Library/Application Support/D4t4gent/data`。请勿分享数据目录或删除密钥。
- 关闭主窗口会保留后台服务。升级或卸载前，请在 Windows 托盘菜单选择「退出应用」，或在 Mac 上按 ⌘Q。
- 预览版未随附隔离的 Python 分析运行器。详见[安装与隐私说明](docs/windows-desktop.md)。

## Build

在 Mac 上准备 Node.js 24、Rust 和 Xcode 命令行工具。安装两个 Mac 编译目标后运行 `npm ci` 和 `npm run desktop:build:mac`。完整环境和验证方法见 [Mac 构建指南](docs/macos-desktop.md#build)。

在 Windows x64 上准备 PowerShell 7、Node.js 24 x64、Rust stable、匹配的 Windows 编译工具链和 NSIS 3。

```powershell
git clone https://github.com/Dasein2/D4t4gent-Desktop.git
Set-Location D4t4gent-Desktop
npm ci
npm run check
npm run desktop:build
```

安装包和校验文件生成在 `desktop/release/`。源码保留了与 Web 版共用的分析引擎、前端和测试工具。Windows 应用从 `desktop/src-tauri/` 启动，调用 `src/desktop/` 中的本地服务。完整的构建环境、数据库测试和托盘复测步骤见[开发指南](docs/windows-desktop.md)。

## Contributing

欢迎在 [Issues](https://github.com/Dasein2/D4t4gent-Desktop/issues) 提交问题。请附操作系统版本、芯片架构、应用版本、复现步骤和脱敏后的报错。请勿上传数据库连接串、密钥、真实查询结果或用户目录。

## License

项目原创代码采用 [MIT 许可证](LICENSE)。第三方软件、字体和图标适用各自的许可条款，详见[第三方声明](THIRD_PARTY_NOTICES.md)。
