<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/brand/lockup-dark.svg" />
    <img src="web/brand/lockup.svg" alt="D4t4gent" width="420" />
  </picture>
</p>

<h1 align="center">D4t4gent Desktop</h1>

<p align="center">
  用自然语言分析数据库，在 Windows 桌面上查看图表、结果和生成它们的 SQL。<br />
  Ask questions about your data and inspect the SQL behind each answer.
</p>

<p align="center">
  <a href="https://github.com/Dasein2/D4t4gent-Desktop/releases/download/v0.1.1/D4t4gent-0.1.1-windows-x64-setup.exe"><strong>下载 Windows x64 安装包</strong></a> ·
  <a href="https://github.com/Dasein2/D4t4gent-Desktop/releases/tag/v0.1.1">发行说明与 SHA-256</a> ·
  <a href="https://github.com/Dasein2/D4t4gent">自托管 Web 版</a>
</p>

<p align="center">
  <img alt="Windows x64" src="https://img.shields.io/badge/Windows-x64-2563eb" />
  <img alt="Read-only database access" src="https://img.shields.io/badge/source%20access-read--only-087f68" />
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-52525b" /></a>
</p>

桌面版随附运行环境，无需另装 Node.js、Docker 或部署管理后台。你需要准备一个可用的模型服务，以及当前电脑能访问的数据库和只读账号。支持 MySQL、PostgreSQL、Apache Doris 和 StarRocks。

> **v0.1.1 为未签名的 Windows x64 预览版。** Windows 可能显示安全提示。请从本仓库的 Releases 下载安装包并核对校验值。应用不附带模型权重。

![首次设置向导中可选择四种数据库连接](docs/images/desktop-setup.jpg)

## Table of contents

[开始使用](#quick-start) · [分析与核对](#analysis) · [数据与隐私](#privacy) · [源码构建](#build) · [反馈](#contributing) · [许可](#license)

## Quick start

1. **安装**　升级前先从托盘退出旧版。运行 `D4t4gent-0.1.1-windows-x64-setup.exe`，确认安装和保存位置后选择「安装并打开」。缺少 Microsoft Edge WebView2 时，安装程序会尝试联网安装它。
2. **选择模型**　填写模型服务地址、模型 ID 和所需凭据。使用本机已运行的兼容模型服务时，可选择「本地 / 无需密钥」。模型测试会向选定的服务发送请求。
3. **连接数据库**　在设置向导中填写连接信息并测试。服务运行在本机时可以使用 `127.0.0.1`，局域网数据库使用当前电脑可达的地址。可选择仅连接一次。
4. **提出问题**　从右侧目录选择一张表，先查看字段，再选择「针对这张表提问」。设置向导可从右上角应用菜单重新打开。

下载同一版本的 `.exe` 和 `.exe.sha256` 后，可以在下载目录运行以下 PowerShell 命令。结果应为 `True`。

```powershell
$file = 'D4t4gent-0.1.1-windows-x64-setup.exe'
$expected = (Get-Content -LiteralPath "$file.sha256" -Raw).Split(' ')[0]
(Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash -eq $expected
```

### 自定义安装和存储位置

安装时可以分别选择**安装位置、工作台数据、导出文件和缓存**。安装后在右上角「应用菜单 → 存储位置」可更改后三项，保存后从菜单退出应用再打开。更换工作台数据目录时请选择空文件夹，应用会在下次启动时复制数据并保留原件。更换程序目录需要重新运行安装包。详见[路径示例和迁移说明](docs/windows-desktop.md#locations)。

## Analysis

假设订单表有 `region` 和 `amount` 两列，可以从下面的问题开始。

> 按地区统计订单数和总金额，按总金额降序排列。单独列出地区为空的订单，并用柱状图展示对比。

打开回答中的数字引用，核对结果行、计算口径和 SQL。需要改变口径时，可以接着问「排除地区为空的记录后，各地区的金额占比是多少？」。

![在深色模式下检查示例订单表的字段和类型](docs/images/desktop-schema.jpg)

## Privacy

- 分析服务在当前电脑运行，只监听本机回环地址。模型调用由你选择的服务处理。使用远程模型时，问题、表结构和部分查询结果可能会发送到该服务。
- 连接、模型配置和历史默认保存在 `%LOCALAPPDATA%\D4t4gent\data`。Windows DPAPI 保护本机主密钥。历史记录和查询结果可能包含敏感内容，请勿分享数据目录或删除 `master.dpapi`。
- 关闭窗口会将应用收起到系统托盘。升级或卸载前，右键点击托盘图标，选择「退出应用」。卸载会保留用户数据。
- 预览版未随附隔离的 Python 分析运行器。详见[安装与隐私说明](docs/windows-desktop.md)。

## Build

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

欢迎在 [Issues](https://github.com/Dasein2/D4t4gent-Desktop/issues) 提交问题。请附 Windows 版本、应用版本、复现步骤和脱敏后的报错。请勿上传数据库连接串、密钥、真实查询结果或用户目录。

## License

项目原创代码采用 [MIT 许可证](LICENSE)。第三方软件、字体和图标适用各自的许可条款，详见[第三方声明](THIRD_PARTY_NOTICES.md)。
