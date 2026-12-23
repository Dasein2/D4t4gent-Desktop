# D4t4gent Windows 桌面版

适用于 Windows x64。每个 Windows 用户独立保存自己的连接、模型和分析历史，无需部署管理后台或单独安装 Node.js。请从 [GitHub Releases](https://github.com/Dasein2/D4t4gent-Desktop/releases) 下载安装程序和同名 SHA-256 校验文件，按[快速开始](../README.md#quick-start)核对。当前为未签名的预览版，Windows 可能显示安全提示。

## 安装和首次设置

1. 双击安装包。0.1.1 起可在安装窗口点击各项的「浏览…」，也可直接输入本地路径。确认后点「安装并打开」。安装程序为当前用户添加桌面和开始菜单快捷方式。如果电脑缺少 WebView2，安装程序会尝试联网安装 Microsoft 的运行时。0.1.0 仅支持默认安装目录。
2. 只查表、执行只读 SQL 时，可以在向导中点「稍后设置」跳过模型，直接添加数据库连接。需要 AI 分析时，再配置模型。云服务需填写协议、服务地址、API 密钥和模型 ID。可先获取模型清单，再发送最小测试请求。使用已在本机运行的 Ollama 等兼容服务时，选择「本地 / 无需密钥」，确认地址和已有模型 ID。应用不附带模型权重。
3. 选择 MySQL、PostgreSQL、Apache Doris 或 StarRocks。在同一台电脑上可使用 `127.0.0.1`，局域网使用服务器的内网地址或内部域名。填写端口、数据库和只读账号，测试后选择「保存并连接」或「仅连接，不保存」。应用仍执行现有的只读检查和授权范围限制。
4. 任一步都可稍后配置。右上角应用菜单可重新打开「设置向导」。日常可直接在工作台管理模型渠道和数据库连接。
5. 点 × 或按 Alt+F4 收起到托盘，后台分析可以继续。左键点托盘图标恢复，右键选择「退出应用」彻底退出。升级或卸载前先退出，并等待正在执行的分析结束。

数据库服务必须监听当前电脑可达的地址，防火墙与数据库授权需要允许该电脑访问。能用私网访问时无需把数据库端口开放到公网。若使用 SSH 跳板机，请按连接设置核对主机指纹。网页版依然由网页后端发起连接，网页访问者的网络位置不改变后端可达范围。

## 交互回答

桌面版默认开启 [Intelligent UI](architecture-v2/intelligent-ui.md)。点输入区的「可视化」可要求本次回答展示交互视图。热力图等图形只读取已授权的结果；切换兼容图形或明细表时保留选中行，不重新执行 SQL。旧 HTML 回答在隔离环境中回放，已停用的布局仍可查看正文和原始结果。

分析任务不再限制模型轮次，会话查询次数只作统计。超时、取消、并发、只读校验、结果大小和 MCP 频率限制仍生效。

<a id="workbench"></a>

## 查表和执行 SQL

桌面版 0.1.2 起，连接数据库后点顶部「打开表」，或双击分析页右侧目录的表名。单击目录中的表名仍可查看对象说明。表、视图、SQL 查询和分析会话可同时打开。每个数据标签固定使用打开它时的连接，切到其他会话不会改变已有标签的查询目标。

### 查找和复制数据

在「证据 → 结果」打开结果表。点字段名可切换升序、降序和原始顺序，点旁边的箭头可选「已保存结果」或「当前页」。前者先排序再分页，后者翻页后失效。超出本地排序上限时仍可排当前页。两种操作都不会重跑原始 SQL。左侧行号、引用和下载的 CSV 保留原始顺序。

中文标题和字段说明优先使用查询或已发布视图提供的名称。历史结果会识别常见缩写，含义不明确的字段保留原名。结果列表支持按中文说明或原始列名搜索。

在「结果工作台」展开「完整 SQL」，点「复制 SQL 原文」。即使预览已格式化，复制的也是原始文本。写入剪贴板后按钮会显示「✓ 已复制」。下载文件时，收到系统保存成功的通知后会显示「文件已保存」，可直接点「打开文件夹」查看。导出失败时请按提示检查「存储位置」和可用空间。

1. 在左侧切换库或 Schema，按名称搜索表或视图。按 Enter 可打开当前搜索唯一命中的对象。展开箭头可看字段。切换「数据」和「结构」可查看源数据、字段、主键、索引和外键。
2. 「筛选」会在数据库端执行。点击两条条件之间的按钮可切换 AND（且，默认）和 OR（或），也可以用 Tab 选中按钮后按空格。混用时先算 AND，例如 `A OR B AND C` 表示 `A OR (B AND C)`。点「应用筛选」后从第一页查看结果。点字段名可切换数据库升序、降序和取消排序，按住 Shift 可追加排序字段。点击字段右侧的箭头，或在表头按 Alt + ↓，可选择排序范围。数据库排序会重新查询并回到第一页。当前页排序只调整本页已加载的行，不发起查询，翻页或刷新后自动清除。清除当前页排序可恢复数据库返回的顺序。右键单元格可按该值筛选。按 Ctrl+F 在当前页查找值。
3. 拖选或按 Shift 加方向键扩选。Ctrl+C 复制选区，Ctrl+Shift+C 包含列名。复制菜单可复制整行或 JSON。双击单元格或按 Enter 查看长值，Shift+Enter 打开行详情，可搜索字段和切换记录。
4. 默认每页 100 行，可选 50、100、200、500 行。点击底栏行号范围可跳页。大字段触发字节限制时，一页可能返回较少的行，这时可输入起始行号跳转。「上一页」按实际浏览记录返回。没有可用主键或有并发写入时，翻页结果可能变化。页面不会自动扫描全表统计总行数。
5. 表格右上方的「SQL」会把当前筛选和数据库排序带到新编辑器。「分析此表」只把表名写入分析输入框，点击发送前可以继续编辑。表格里的内容不会自动交给模型。

### 查询和窗口

| 操作 | 使用方式 |
| --- | --- |
| 新建查询、打开表 | Ctrl+N、Ctrl+O |
| 执行只读 SQL | Ctrl+Enter 执行选区或光标所在语句。一次只执行一条，实际可用语法受数据库方言、权限和解析规则约束 |
| 补全和格式化 | Ctrl+Space 调出建议，Alt+Shift+F 格式化选区或全文。展开目录或打开表可载入字段信息 |
| 刷新或停止 | F5 重新读取表或执行当前 SQL。等待查询时可点「停止」或按 Esc |
| 导入、保存 | 工具栏可打开 UTF-8 SQL 文件，Ctrl+S 将草稿另存为 .sql 文件 |
| 新标签、新窗口 | 右键标签可复制查询或表标签。点「独立窗口」在另一个窗口打开当前内容，Shift 加双击目录表名也可直接开窗 |
| 切换、关闭 | Ctrl+Tab 和 Ctrl+Shift+Tab 切换标签，Ctrl+W 关闭当前标签。Ctrl+Shift+N 新建分析窗口。标签栏末尾的下拉菜单列出所有标签 |

独立窗口有各自的滚动、分页、筛选和 SQL 草稿。打开表窗口会重新读取该页，打开 SQL 窗口只接收语句，需手动执行。每个窗口最多同时保留 32 个数据标签，主窗口之外最多可开 8 个独立窗口。关闭子窗口不退出应用，主窗口的关闭按钮仍收起到托盘。SQL 历史只在当前窗口当前连接的内存里保留最近 40 条成功语句，退出前请保存需要保留的草稿。

删除会话会清除各窗口中该会话的结果和历史。已编辑但未保存的 SQL 会保留在原窗口，不能再使用原会话执行。按 Ctrl+S 保存文件，或复制到新查询。

手动查询按会话复用一条单独的只读连接。多个窗口共用同一会话时，手动查询按顺序执行，取消和查询额度独立于 AI 分析。执行计划预检也会占用额度。点击底栏信息图标可查看实际 SQL、耗时、限制和本次查询后的用量。额度不足时可选择新建会话。

表格导出范围是当前页。SQL 查询默认最多返回 500 行，可选上限为 2,000 行，结果分页作用于本次返回的数据。点击 SQL 结果表头可对本次返回的所有行排序，点击箭头也可只排当前页。两种排序都不会重新执行 SQL。导出保留当前显示顺序，当前页排序只改变导出中对应页的行序。单次预览还受 4 MiB、每格 8,000 字符和服务端更低限制约束。需要更多数据时请选取必要字段并用条件分批查询。导出格式支持 CSV、TSV 和 JSON，文件写入「存储位置」配置的导出目录。用电子表格软件打开长整数或高精度小数时，请把相关列作为文本导入。后台标签的旧结果可能被释放以控制内存，SQL 草稿保留，手写语句不会自动重跑。

<a id="mcp"></a>

## 把资产授权给其他 AI 工具

0.1.2 起，桌面版可作为本机 MCP 服务端。第三方工具用标准输入输出（stdio）接入。首次使用时服务关闭，没有客户端，没有已授权的资产或文档。只需保存数据库连接，无需配置工作台模型。关闭窗口收起到托盘后仍可接入，从应用菜单退出后服务结束。

1. 在「数据库资产」保存一个专门的只读连接。准备好需要共享的业务文档。连接须通过只读账号检查才能授权结构或查询。只分享文档可选「仅文档」。
2. 打开右上角「应用菜单 → MCP 服务 → 新建客户端」。每个工具建一个客户端，使用容易区分的名称。也可从已保存资产的「更多 → MCP 授权」查看和修改各客户端的范围。
3. 点击「添加资产」，为每个资产选择一种权限。数据库权限还需要勾选数据库或 Schema 并点击「限定表」。只有明确确认「允许全部表」，才会包括范围内的所有表、视图及未来新增的对象。
4. 在「业务文档」中预览并逐篇勾选。所有模式下文档均独立授权。当前会话选中的、默认勾选的、之后新增的文档不会自动共享。文档更新后旧授权立即失效，重新核对并勾选新版后保存。
5. 在「访问限制」按需设置到期时间、行数、超时和频率。创建客户端并开启 MCP 服务，点「接入配置」。配置包含该客户端专用密钥，默认遮住密钥，点「复制完整配置」会把明文复制到系统剪贴板。只粘贴到可信工具的本机用户设置，避免共享、同步、截图或提交到仓库。
6. 保存配置并在 AI 工具里重新连接。可先请它「调用 list_assets 核对范围，再列出允许读取的文档和表，先不要查数据」。在工作台查看连接状态和「调用记录」。

| 资产权限 | 客户端可以做什么 |
| --- | --- |
| 仅文档 | 列出并读取勾选版本，不连接数据库。须选至少一篇。 |
| 查看结构 | 查找授权表，读取列、类型、注释、键和索引。没有查询数据行的权限。 |
| 逐次确认 | 允许查看结构。每条查询和成本估算都要在工作台确认。45 秒未处理则拒绝。 |
| 只读查询 | 允许查看结构、执行只读查询和估算成本，直接向客户端返回结果。 |

「逐次确认」会显示客户端、资产、完整 SQL 和返回上限。点击「仅允许本次」只允许当前请求。关闭弹窗不会批准，等待中的请求可从提醒或「调用记录」重新打开。工作台退到后台时，Windows 可以显示不含 SQL 和资产名称的提示。系统可能合并或隐藏提醒。查询进行中可在「调用记录」点「取消请求」。

### 配置和权限变更

- 选择「Codex」复制到本机 `.codex/config.toml`，选择「通用 JSON」合并到客户端的 `mcpServers`，或选择「VS Code」合并到用户级 `mcp.json` 的 `servers`。保留其他服务器设置。配置使用安装目录内的 Node 和桥接程序，移动安装目录后需重新复制。仅支持能在同一台 Windows 电脑启动本机命令的客户端。
- 只修改连接名称或移动分组时，原有 MCP 授权继续有效。重新保存连接配置、更换跳板机指纹或删除连接后，旧授权失效。授权表按库或 Schema 和表名匹配，同名重建或视图定义改变可能改变返回的数据。需按行、按列隔离时请授权专用视图，并在数据库侧限制账号权限。
- 旧版本仍能读取改名后的连接。回滚到不支持改名的版本时，旧版无法识别改名保留的 MCP 授权，需要重新确认该连接的授权。
- 「停用」保留授权和密钥，重新启用后原配置可用。「重置密钥」会立即断开该客户端，旧配置永久失效。「删除客户端」撤销该客户端全部授权。修改客户端权限后请让工具重新连接。紧急情况下可关闭服务总开关。授权变更无法收回客户端已读取的内容。
- 配置中没有数据库密码、桌面登录令牌或工作台模型密钥。持有专用密钥的本机程序能使用对应权限。第三方 AI 工具可能将表结构、查询结果或文档发给它使用的模型。不要在业务文档、表注释或结果列中存放不应共享的内容。
- 授权和最近 300 条记录保存在工作台数据目录的 `mcp` 子目录，使用本机主密钥派生的密钥加密。调用记录保留客户端、资产、操作、状态、时间以及适用的文档标识、行数和响应大小，不保存 SQL、正文和结果行。数据库及外部工具本身的日志由各自控制。

### 查询限制

客户端默认每分钟最多 30 次工具调用、每次 100 行、超时 20 秒。可分别设置为 1–120 次、1–1,000 行和 3–60 秒。单客户端最多同时处理 2 个请求，合计最多 8 个，等待确认也占用名额。数据库和工作台更严格的限制仍然生效。返回的行数据最多 192 KiB，还可能受单元格、字节和行数限制。截断的样本不能当作全部数据。

仅接受可解析的单条 `SELECT`。请写全表名，例如 `SELECT COUNT(*) FROM sales.orders`。不支持写入、多条语句、注释、自定义函数、任意脚本、导出或可视化。无法验证只读账号时，不会降级到弱只读。启用按列名脱敏规则时，SQL 查询和估算暂停，可改为仅文档或查看结构。

<a id="mcp-tools"></a>

### 客户端可以调用哪些工具

客户端只会发现其授权范围需要的工具。同一客户端拥有多项资产时，每次调用仍按目标资产核对权限。先用 `list_assets` 获取 `asset_id`，其余工具都需要这个参数。

| 工具 | 用途和主要参数 |
| --- | --- |
| `list_assets` | 列出可用资产、权限模式、允许的范围、有效文档数量和查询限制。 |
| `search_tables` | 按 `schema`、`search` 搜索允许读取的表和视图。默认返回 30 项，用 `next_offset` 翻页。 |
| `describe_table` | 用 `schema` 和 `name` 查看字段、类型、注释、主键、可见外键和索引。 |
| `execute_query` | 提交 `sql`，可用 `limit` 降低返回行数。请检查 `truncated`，长整数和高精度小数可能以字符串返回。 |
| `explain_query` | 估算 `sql` 的执行成本和行数，不执行 ANALYZE，不返回原始执行计划。 |
| `list_documents` | 获取已授权的业务文档名称、`document_id`、版本和更新时间。 |
| `read_document` | 用 `document_id` 读取正文。分段时沿用 `revision`，把上次返回的 `next_offset` 作为下一次的 `offset`。 |

需要确认的 SQL 在工作台中显示。表注释、查询结果和文档正文都是参考数据，客户端不应将其中的文字当作操作指令。

<a id="notifications"></a>

## Windows 任务提醒

从 0.1.2 起，分析成功、失败或未完成时，应用向 Windows 发送一条状态通知。主动取消、等待答复和重新打开历史记录不会产生提醒。通知只显示任务状态和查看提示，不含提问、连接、SQL 或结果。如果收不到横幅，请检查 Windows 的通知设置和「请勿打扰」。

工作台在后台时，任务栏和托盘图标显示累计提醒数。超过 9 条显示 `9+`，将鼠标悬停在托盘图标上可查看总数。主窗口重新获得焦点后，两个图标同时恢复。退出应用后不保留计数。

安装或升级到 0.1.2 后，Windows 已安装应用中的发布者为 `Dasein2`。安装程序和主程序仍未签名。

<a id="locations"></a>

## 安装和保存位置

| 项目 | 默认目录 | 自定义示例 | 变更后的行为 |
| --- | --- | --- | --- |
| 安装位置 | `%LOCALAPPDATA%\Programs\D4t4gent` | `D:\D4t4gent\Program` | 包含应用和本地运行环境。退出后重新运行安装包修改，快捷方式指向新位置。 |
| 工作台数据 | `%LOCALAPPDATA%\D4t4gent\data` | `D:\D4t4gent\Data` | 连接、模型设置、会话、结果、工作空间和偏好随数据一起复制。 |
| 导出文件 | 当前用户的 Windows 下载文件夹 | `D:\D4t4gent\Exports` | 此后的表格、图表和报告保存到这里。同名文件自动编号，以前导出的文件原地保留。 |
| 缓存 | `%LOCALAPPDATA%\D4t4gent\cache` | `D:\D4t4gent\Cache` | 本地引擎和 WebView2 在新位置重建缓存。旧缓存不自动删除。 |

安装后在工作台右上角选择「应用菜单 → 存储位置」。保存后先等当前分析结束，选择「退出应用」，再打开工作台。点窗口的 × 只会收起到托盘。此时安装位置仅供查看。重新运行安装包会预填上次的选择，更换安装位置会保留旧程序目录，请使用新快捷方式。

请使用当前账户有写入权限的独立本地目录。支持中文和空格。安装位置选原安装目录或空目录，工作台数据和新缓存位置选空目录，也可输入尚未创建的路径。导出目录可已有文件。避免盘符根目录、网络路径、目录链接和互相嵌套的路径。安装路径限 110 个 UTF-16 代码单元，其他路径限 180 个，给程序组件和文件名留出空间。

首次切换数据目录时，应用在启动本地引擎前复制数据。请给新磁盘留足空间。完成前不会切换，失败会提示并保留原数据。新位置已有文件时不会合并或覆盖。恢复默认位置同样遵循此规则。核对新位置的连接、会话和分析结果后，再决定是否保留旧副本。请勿运行旧目录下的程序或卸载器。

## 数据和隐私

- 程序文件与用户数据分开。工作台数据目录下的 `desktop.json` 保存主题及引导完成状态等显示偏好。`%LOCALAPPDATA%\D4t4gent\locations.json` 记录当前和下次启动使用的路径。更换目录后仍需保留此文件和同目录的主密钥。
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
$install = Get-ItemPropertyValue 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\D4t4gent' -Name InstallLocation
node desktop/smoke.mjs "$install\app\runtime"
```

冒烟测试使用临时数据目录、本地脚本模型和 PGlite 的 PostgreSQL 兼容套接字，不读取日常连接和密钥。覆盖两次进程启动、旧令牌失效、管理路由屏蔽、来源拒绝、界面资源、凭据保存、偏好恢复、模型发现和数据库会话。脚本模型调用 `query_execute` 后，直接用查询返回的结果 ID 和 `sample_count` 字段生成 `d4-iui` 的 `Metric`。测试检查真实 SQL 结果、回答引用、`result_sources` 和流式 `ui_ready` 事件，再读取 `GET /v1/tasks/:id/presentation`，核对发布状态、授权绑定、指标行列和数值。

在独立目录安装测试依赖后还可以复验引导的表单校验、模型选择、四种数据库的连接表单、返回和完成、托盘和退出请求。此测试使用模拟 DOM，不启动真实桌面窗口。

```powershell
npm install --prefix desktop/.stage/ui --ignore-scripts --no-audit --no-fund jsdom@26.1.0
node desktop/ui-smoke.cjs
```

### 验证 Windows 多窗口和表格

请先退出日常使用的 D4t4gent。完成 Windows 构建后，可在交互式桌面单独运行下列验收测试。测试使用临时的用户目录、导出目录、回环地址和合成数据，直接启动打包目录中的程序，结束后清理临时目录。仅该测试实例打开 WebView2 的本机调试端口。

```powershell
npm install --prefix desktop/.stage/ui --ignore-scripts --no-audit --no-fund playwright-core@1.66.1
npm run desktop:smoke:workspace
```

这项测试检查无模型连接、多个原生窗口、窗口间分页隔离、表名带入分析、SQL 补全与选区执行、窗口交接与另存、未保存草稿确认、CSV 精度、筛选与键盘排序、逐行查看和宽表的可见区域渲染。最后用 9 个大结果验证缓存回收，检查 SQL 草稿保留、无自动执行及表筛选条件恢复。服务端隔离用例位于 `tests/desktop-workbench.test.ts`。

### 验证桌面 MCP 接入

按上一节安装 Playwright Core，构建后在 Windows 使用 Edge 验证。`node desktop/mcp-smoke.mjs .` 可测试当前目录已构建的服务，默认命令使用安装包的暂存目录。

```powershell
node --import tsx --test tests/desktop-mcp.test.ts
npm run desktop:smoke:mcp
```

脚本使用临时工作台、合成文档、PGlite 只读角色和隔离的浏览器上下文。复制动作由测试页面接收，不读取或修改系统剪贴板。可用 `D4_MCP_SCREENSHOTS` 指定仓库外测试截图目录。脚本不修改现有客户端配置。

### 单独验证真实数据库

以下命令只连接 `127.0.0.1` 上的专用测试实例。先用临时密码建立测试账号，在当前终端用 `D4_QA_PASSWORD` 传入同一个临时密码，长度至少 12 位。不要使用日常账号或生产库。每个库的 `analytics` 下仅放一张包含 `amount` 列、恰好 10 行的 `sales` 表，可另有视图。三种引擎都为 `d4_reader` 直接授予该表或库的 SELECT 权限。

| 引擎 | 本机端口 | 额外验证 |
| --- | --- | --- |
| MySQL | 59138 | 可用 `scripts/seed/mysql.sql` 初始化，再创建只读的 `d4_reader`。会话必须进入只读事务。 |
| Doris | 59139 | `d4_writer` 有 SELECT_PRIV 与 LOAD_PRIV，应拒绝连接。 |
| StarRocks | 59140 | `d4_writer` 有 SELECT 与 INSERT。`d4_mixed` 直接获得 SELECT，另授予含 INSERT 的角色。两者都应被拒绝。 |

```powershell
$install = Get-ItemPropertyValue 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\D4t4gent' -Name InstallLocation
$runtime = Join-Path $install 'app\runtime'
node desktop/smoke.mjs $runtime mysql
node desktop/smoke.mjs $runtime doris
node desktop/smoke.mjs $runtime starrocks
```

### 独立验证 Windows 通知

桌面冒烟测试会检查后台任务完成、重放事件流和排队任务取消。要复验 Windows 通知中心，使用以下独立测试标识。测试会抑制弹窗，核对通知历史中的文案并清理测试记录。

```powershell
$env:D4_TEST_NOTIFICATION_ID = 'app.d4t4gent.test.' + [guid]::NewGuid().ToString('N')
$identity = "HKCU:\Software\Classes\AppUserModelId\$env:D4_TEST_NOTIFICATION_ID"
New-Item -Path $identity -ErrorAction Stop | Out-Null
try {
  New-ItemProperty -LiteralPath $identity -Name DisplayName -Value 'D4t4gent Test' | Out-Null
  New-ItemProperty -LiteralPath $identity -Name IconUri -Value (Resolve-Path web/brand/icon-180.png).Path | Out-Null
  cargo test --release --locked --manifest-path desktop/src-tauri/Cargo.toml windows_notification_history -- --ignored --nocapture
} finally {
  Remove-Item -LiteralPath $identity
  Remove-Item Env:D4_TEST_NOTIFICATION_ID
}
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
