# D4t4gent for Mac · v0.2.0 预览版

工作台面向 **macOS 14 及以上版本**。Apple 芯片和 Intel Mac 共用一个通用应用，主程序和 Node.js 均提供两种架构。应用随附本地服务，使用时无需安装 Node.js、数据库驱动或 Docker。

## v0.2.0 工作台变化

- 取消分析后，侧栏的转圈会变成「正在取消」标记。服务确认停止后显示「已取消」。切换会话会中止旧的加载请求，连接慢时也能继续打开其他会话。
- 在「证据 → 结果」先看展开的「最终结果」，需要核对时再展开「过程结果」或「上传文件」。可用字段、行数或结果 ID 搜索。点击回答里的结果 ID 能打开对应的表，完整结果支持直接导出 CSV。
- 展开「完整 SQL」会自动排版。选择「查看原文」可核对实际语句，「复制 SQL 原文」始终复制保存的内容。新版调用链路和耗时报告在离线打开时也可切换 SQL 排版。

## 安装与首次启动

1. 在 [v0.2.0 下载页](https://github.com/Dasein2/D4t4gent-Desktop/releases/tag/v0.2.0) 选择 DMG 或 ZIP，并把对应的 `.sha256` 文件放到同一文件夹。可在「终端」进入该文件夹，执行下方与所选文件对应的校验命令，确认结果为 `OK`。旧版 [v0.1.3 下载页](https://github.com/Dasein2/D4t4gent-Desktop/releases/tag/v0.1.3) 仍保留原版文件。
2. 打开 DMG，把 **D4t4gent** 拖到 **Applications**，然后推出磁盘映像。使用 ZIP 时，在访达中解压，把 `D4t4gent.app` 拖到「应用程序」。
3. 从「应用程序」启动。首次打开可能需要允许访问当前用户的登录钥匙串。使用局域网数据库、本地模型或指定导出位置时，根据实际需要授权。
4. 只浏览源表或写只读 SQL 时可跳过模型配置。连接测试数据库后用 ⌘O 打开表，用 ⌘N 新建查询。内置 AI 分析需要另行配置模型服务。

```sh
shasum -a 256 -c D4t4gent-0.2.0-macos-universal.dmg.sha256
```

```sh
shasum -a 256 -c D4t4gent-0.2.0-macos-universal.zip.sha256
```

**签名范围**　预览版使用本地临时签名，未以 Developer ID 签名，也未提交 Apple 公证。校验值可确认文件与提供的版本一致，无法证明开发者身份。系统可能阻止首次启动。请先确认文件来源和校验值，并遵循所在组织的安全策略。可在 Mac 上按下文从源码构建。无需关闭系统安全检查。

## 窗口和快捷键

点击主窗口的红色关闭按钮会隐藏工作台，本机分析和已开启的 MCP 服务继续运行。点击程序坞图标，或在菜单栏选择「打开工作台」可返回。需要结束服务或切换存储位置时，请用 ⌘Q 完全退出。

| 操作 | Mac 快捷键 |
| --- | --- |
| 打开表、新建查询、新建分析窗口 | ⌘O、⌘N、⇧⌘N |
| 执行选区或光标所在的单条只读 SQL | ⌘↩ |
| 补全表名和字段、格式化 SQL、另存为 SQL | ⌘I、⇧⌘F、⌘S |
| 复制选区、连同列名复制 | ⌘C、⇧⌘C |
| 在数据页查找、刷新当前数据 | ⌘F、⌘R |
| 按位置切换标签页 | ⌘1 到 ⌘9 |
| 上一个、下一个标签页 | ⇧⌘[、⇧⌘] |
| 关闭标签页、关闭窗口 | ⌘W、⇧⌘W |
| 存储位置、退出应用 | ⌘,、⌘Q |

工作台首次启动跟随 Mac 的浅色或深色外观。使用工作台内的主题按钮后，以手动选择为准。

可以在系统设置中管理通知权限。后台任务完成时，通知使用通用文案，不显示问题、SQL、数据或连接名称。点击通知回到工作台。主窗口获得焦点后清除未读角标。

## 数据与迁移

| 内容 | 默认位置 |
| --- | --- |
| 位置配置与单实例锁 | `~/Library/Application Support/D4t4gent/` |
| 工作台数据、连接、会话和 MCP 授权 | `~/Library/Application Support/D4t4gent/data/` |
| 本地引擎缓存 | `~/Library/Caches/D4t4gent/` |
| 导出的 CSV、SQL、图表等文件 | 当前用户的「下载」文件夹 |
| 凭据主密钥 | 当前用户默认钥匙串中的 `app.d4t4gent.desktop` 条目 |

- 在「存储位置」选择互不重叠的本机文件夹，保存后完全退出再启动。数据复制完成后才切换位置，保留原数据。历史记录和导出文件可能含有敏感信息。
- 不要删除钥匙串条目。已有受保护数据但无法读取密钥时，应用会拒绝自动重置。请先检查登录用户、钥匙串和原目录权限。
- 从 Windows 转到 Mac 时，请重新配置连接和模型。Windows 的 DPAPI 文件不能作为 Mac 钥匙串密钥使用。有需要时可单独转移已导出的 SQL 等文件。
- MCP 默认关闭。需要对外提供只读查询时，从右上角应用菜单打开「MCP 服务」，按客户端分别授权，复制生成的配置。使用同一系统用户启动客户端。配置包含私密凭据和应用绝对路径，移动应用后应重新复制，勿上传到代码仓库。

<a id="build"></a>

## 在 Mac 上构建

安装 Xcode 命令行工具、Node.js 24、npm 和 Rust stable。在包含 `package.json` 的源码目录运行以下命令。首次构建需要联网获取锁定的依赖和两份官方 Node 归档。

```sh
xcode-select -p
node --version
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm ci
npm run check
npm test
npm run test:integration:local
cargo test --locked --release --manifest-path desktop/src-tauri/Cargo.toml
npm run desktop:build:mac
```

构建会核验内置 Node.js 24.24.0 的两个归档，编译并合并两份 Rust 可执行文件，使用本机 `codesign` 临时签名，执行应用结构与本地服务测试。应用目录在 `desktop/.stage/macos/D4t4gent.app`，DMG、ZIP 和校验文件生成在 `desktop/release/`。构建不会上传文件，也不会自动使用开发者证书。

可在 Mac 上复核已经解压的包。下列示例针对已复制到「应用程序」的版本，在源码目录内执行。

```sh
app="/Applications/D4t4gent.app"
codesign --verify --deep --strict --all-architectures --verbose=2 "$app"
lipo -archs "$app/Contents/MacOS/D4t4gent"
lipo -archs "$app/Contents/MacOS/node"
npm run desktop:smoke:mac -- "$app"
```

若要独立复测 WebKit 工作台，可在源码目录安装测试浏览器。用例使用合成数据、临时工作台和隔离的剪贴板，覆盖慢会话切换、丢失取消结束事件、跨轮查找、整表导出和 SQL 排版与原文复制。

```sh
npm install --prefix desktop/.stage/ui --no-save playwright-core@1.66.1
node desktop/.stage/ui/node_modules/playwright-core/cli.js install webkit
node desktop/mcp-smoke.mjs "$app/Contents/Resources/runtime"
```

<a id="acceptance"></a>

## Mac 原生验收清单

请使用独立测试账号和测试数据库，在 Apple 芯片、Intel Mac 上分别记录系统版本、架构与结果。跨平台构建与 WebKit 自动化无法覆盖以下全部系统行为。

- 在访达挂载 DMG，确认应用可复制、镜像可推出。核对 ZIP 解压后可执行权限、应用图标及双架构，运行系统签名校验。
- 首次授权钥匙串后保存测试连接，重启后确认可复用。拒绝访问时应保留原密钥与原数据。请勿用真实资料做密钥丢失测试。
- 用红色按钮隐藏，点击程序坞和菜单栏恢复。检查全屏、中文输入法、独立窗口、草稿取消关闭、后台通知和通知点击。
- 执行只读查询，确认写入被阻止。将 SQL、CSV、图表导出到带空格和中文的路径，确认同名文件不会覆盖，只有对应的保存成功回执能清除 SQL 草稿标记。
- 通过测试跳板机连续打开不同会话，确认迟到的响应不会切回旧会话。取消分析后等待「已取消」，检查侧栏停止转圈，切换回来仍显示正确状态。
- 验证 MCP 关闭、启用、确认、撤销和异常退出后的恢复。完全退出后，本机服务应停止，重新启动后偏好和会话仍可读取。
