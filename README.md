<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/brand/lockup-dark.svg" />
    <img src="web/brand/lockup.svg" alt="D4t4gent" width="420" />
  </picture>
</p>

<h1 align="center">D4t4gent Desktop</h1>

<p align="center">
  <strong>在自己的电脑上查表、写 SQL，用自然语言追问每一个数字。</strong><br />
  支持 PostgreSQL、MySQL、Apache Doris 和 StarRocks。查表和写 SQL 可以跳过模型配置。
</p>

<p align="center">
  <a href="https://github.com/Dasein2/D4t4gent-Desktop/releases/download/v0.2.0/D4t4gent-0.2.0-windows-x64-setup.exe"><strong>下载 Windows x64 · v0.2.0</strong></a>　·　
  <a href="https://github.com/Dasein2/D4t4gent-Desktop/releases/download/v0.1.3/D4t4gent-0.1.3-macos-universal.dmg"><strong>下载 macOS 通用版 · v0.1.3</strong></a>
</p>

<p align="center">
  <a href="docs/windows-desktop.md#workbench"><img alt="源库只读" src="https://img.shields.io/badge/source%20access-read--only-087f68" /></a>
  <a href="#mcp"><img alt="MCP stdio" src="https://img.shields.io/badge/MCP-stdio-265ddc" /></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-52525b" /></a>
</p>

<p align="center">
  <a href="#quick-start">安装与校验</a> · <a href="#first-query">第一次查询</a> · <a href="#mcp">接入 AI 工具</a> · <a href="https://github.com/Dasein2/D4t4gent">团队自托管 Web 版</a>
</p>

![桌面 SQL 工作台。左侧选择表，右侧按渠道汇总示例订单，在编辑器下方检查查询结果。](docs/images/desktop-query.png)

上图中，五个渠道的订单数相同，金额却不同。接下来可以问「去掉已取消的订单，渠道排名会变吗？」再点开回答里的引用，核对结果行和 SQL。

## Table of contents

[安装与校验](#quick-start) · [查表与分析](#first-query) · [MCP](#mcp) · [隐私与升级](#privacy) · [源码构建](#build) · [反馈](#contributing) · [许可](#license)

## Quick start

安装包自带本机服务和运行环境，无需另装 Node.js、数据库驱动或 Docker。请准备一个只能读取目标表或视图的数据库账号。应用不附带模型或数据库。

| 系统 | 安装包 | 同名校验文件 | 使用指南 |
| --- | --- | --- | --- |
| Windows x64 | [v0.2.0 · EXE](https://github.com/Dasein2/D4t4gent-Desktop/releases/download/v0.2.0/D4t4gent-0.2.0-windows-x64-setup.exe) | [EXE.sha256](https://github.com/Dasein2/D4t4gent-Desktop/releases/download/v0.2.0/D4t4gent-0.2.0-windows-x64-setup.exe.sha256) | [安装与存储位置](docs/windows-desktop.md) |
| macOS 14+ · Apple 芯片和 Intel | [v0.1.3 · DMG](https://github.com/Dasein2/D4t4gent-Desktop/releases/download/v0.1.3/D4t4gent-0.1.3-macos-universal.dmg) 或 [ZIP](https://github.com/Dasein2/D4t4gent-Desktop/releases/download/v0.1.3/D4t4gent-0.1.3-macos-universal.zip) | [DMG.sha256](https://github.com/Dasein2/D4t4gent-Desktop/releases/download/v0.1.3/D4t4gent-0.1.3-macos-universal.dmg.sha256) · [ZIP.sha256](https://github.com/Dasein2/D4t4gent-Desktop/releases/download/v0.1.3/D4t4gent-0.1.3-macos-universal.zip.sha256) | [安装与快捷键](docs/macos-desktop.md) |

**两个平台分开发版。** [Windows v0.2.0](docs/releases/v0.2.0.md) 增加了交互回答、任务步骤和已保存结果排序。本次没有发布 Mac 安装包，Mac 请使用 [v0.1.3](https://github.com/Dasein2/D4t4gent-Desktop/releases/tag/v0.1.3)。

> Windows 安装包未签名。Mac 应用使用临时签名，未经 Developer ID 签名和 Apple 公证。请从本仓库下载并核对 SHA-256。校验值可检查文件完整性，无法确认发布者身份。系统拦截时请遵循组织的安全策略。

<details>
<summary><strong>Windows · 校验安装包并启动</strong></summary>

将 EXE 和校验文件放在同一文件夹，在该目录打开 PowerShell。确认结果为 `True` 后再运行安装包。

```powershell
$file = 'D4t4gent-0.2.0-windows-x64-setup.exe'
$expected = ((Get-Content -LiteralPath "$file.sha256" -Raw).Trim() -split '\s+')[0]
(Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash -eq $expected
```

确认安装、工作台数据、导出和缓存目录，点击「安装并打开」。缺少 Edge WebView2 时，安装程序会尝试联网安装。升级前请先[备份并退出旧版](#privacy)。

</details>

<details>
<summary><strong>macOS · 校验 DMG 或 ZIP 并启动</strong></summary>

在下载目录打开终端，只运行与下载文件对应的命令，确认输出为 `OK`。

```sh
shasum -a 256 -c D4t4gent-0.1.3-macos-universal.dmg.sha256
```

```sh
shasum -a 256 -c D4t4gent-0.1.3-macos-universal.zip.sha256
```

打开 DMG 或在访达中解压 ZIP，把 D4t4gent 拖到「应用程序」后启动。首次启动可能需要授权访问登录钥匙串。

</details>

<a id="first-query"></a>

## 从一张表开始

1. **连接数据库。** 在设置向导的模型页点「稍后设置」。填写当前电脑可访问的数据库地址，用只读账号测试连接，再选择「保存并连接」或「仅连接，不保存」。
2. **核对字段。** 点击「打开表」或双击目录里的表，切换「数据」和「结构」。如果一笔订单有多行明细，先确认订单号、金额和状态分别记录在哪一层。
3. **运行一条查询。** 新建 SQL 标签，执行选区或光标所在的单条语句。下面的例子与上图一致，假设 PostgreSQL 的 `public.orders` 每行代表一笔订单。请换成自己的表名和字段。

```sql
SELECT channel, COUNT(*) AS orders, SUM(amount) AS revenue
FROM public.orders
GROUP BY channel
ORDER BY revenue DESC;
```

| 常用操作 | Windows | macOS |
| --- | --- | --- |
| 打开表 / 新建查询 | Ctrl+O / Ctrl+N | ⌘O / ⌘N |
| 执行 SQL / 保存到文件 | Ctrl+Enter / Ctrl+S | ⌘↩ / ⌘S |
| 复制选区并带上列名 | Ctrl+Shift+C | ⇧⌘C |

<details>
<summary>查看连接向导与表结构</summary>

![设置向导中的四种数据库连接](docs/images/desktop-setup.jpg)

![深色模式下检查示例订单表的字段和类型](docs/images/desktop-schema.jpg)

</details>

<a id="analysis"></a>

### 用自然语言复核结果

在[模型配置](docs/model-management.md)中接入本机或远程模型，测试并设为默认。选中订单表后，可以试试下面的问题。

> 按渠道统计订单数和金额。把取消订单单独列出，比较剔除前后的渠道排名。先说明你使用了哪些状态值。

点击数字旁的引用，检查来源行、过滤条件和 SQL。没有引用时，到「证据 → 结果」打开查询明细。模型可能误解指标，尤其要检查退款、重复订单和币种。

在 **Windows v0.2.0** 中，可以点「可视化」要求生成[交互图表](docs/architecture-v2/intelligent-ui.md)。切换图表和明细、给已保存的结果排序都不重跑 SQL。对源表执行数据库排序则会重新查询。

<a id="mcp"></a>

## 让其他 AI 工具只读访问指定表

[MCP 服务](docs/windows-desktop.md#mcp)默认关闭。可以单独给本机的 Codex 或其他支持 stdio 的客户端授权，无需配置桌面版内置模型。

1. 保存一个只读连接，打开「应用菜单 → MCP 服务」，开启服务并新建客户端。
2. 选择允许访问的表或视图。业务文档单独授权。初次接入建议只选一张表并启用「逐次确认」。
3. 把生成的配置复制到对应工具的本机用户设置，重新连接。先请求查看表结构，再检查待执行的 SQL。

<details>
<summary>示例 · 只授权订单表，保留退款表的访问限制</summary>

![在 MCP 表选择器中勾选 sales.orders，未勾选 sales.refunds](docs/images/desktop-mcp.png)

</details>

接入配置包含客户端密钥，请勿提交到代码仓库。需要行级或列级限制时，请在数据库端创建专用视图并限制账号权限。撤销授权无法收回客户端已经读取的数据。

<a id="privacy"></a>

## 数据保存在何处

| 内容 | Windows | macOS |
| --- | --- | --- |
| 默认工作台数据 | `%LOCALAPPDATA%\D4t4gent\data` | `~/Library/Application Support/D4t4gent/data` |
| 凭据主密钥保护 | 当前用户的 DPAPI | 登录钥匙串 |
| 完全退出 | 托盘菜单 → 退出应用 | ⌘Q |

- **数据外发。** 分析服务只监听本机回环地址。使用远程模型时，问题、表结构、业务资料和部分查询结果可能发往服务商。外部 MCP 客户端也可能将获准读取的数据交给自己的模型。
- **升级与迁移。** 保存 SQL 草稿，等待任务结束，完全退出应用，再备份实际工作台目录并保留原用户和密钥。关闭主窗口会让服务留在后台。跨系统使用时请重新配置凭据。详见 [Windows 路径迁移](docs/windows-desktop.md#locations)和 [Mac 数据迁移](docs/macos-desktop.md#数据与迁移)。

## Build

已有安装包的用户可以跳过本节。要复现某个版本，请在安装依赖前检出对应标签。

```sh
git clone https://github.com/Dasein2/D4t4gent-Desktop.git
cd D4t4gent-Desktop
npm ci
npm run check
```

| 构建目标 | 准备环境 | 命令 |
| --- | --- | --- |
| [Windows x64](docs/windows-desktop.md#从源码构建) | Node.js 24 x64、PowerShell 7、Rust stable、Windows 编译工具链、NSIS 3 | `npm run desktop:build` |
| [macOS Universal](docs/macos-desktop.md#build) | Node.js 24、Xcode 命令行工具、Rust stable 及两个 Apple 编译目标 | `npm run desktop:build:mac` |

构建产物位于 `desktop/release/`。源码中的版本号与可下载的安装包可能不同，请以[发布页附件](https://github.com/Dasein2/D4t4gent-Desktop/releases)为准。

## Contributing

请在 [Issues](https://github.com/Dasein2/D4t4gent-Desktop/issues) 提供系统版本、芯片架构、应用版本、复现步骤和脱敏后的报错。请勿上传真实数据、连接串、密钥或 MCP 配置。

## License

项目原创代码采用 [MIT 许可证](LICENSE)。第三方软件、字体与图标遵循各自的许可条款，详见[第三方声明](THIRD_PARTY_NOTICES.md)。
