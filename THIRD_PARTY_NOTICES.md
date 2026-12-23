# Third-party notices

The [MIT license](LICENSE) applies to original D4t4gent Desktop code. Third-party software, fonts, icons and marks retain their own licenses and notices.

| Component | Source and license information |
| --- | --- |
| Node.js | Both desktop packages include the corresponding Node.js license in the runtime directory. See [Node.js](https://github.com/nodejs/node). |
| Pi SDK | [Pi](https://github.com/earendil-works/pi) by Mario Zechner and contributors, MIT. |
| MCP TypeScript SDK | [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk), Apache-2.0. |
| SQL editor | [CodeMirror](https://codemirror.net/), [Lezer](https://lezer.codemirror.net/) and [SQL Formatter](https://github.com/sql-formatter-org/sql-formatter), MIT. |
| Open Intelligent UI | [Pinned upstream sources](https://github.com/wzc520pyfm/open-intelligent-ui/tree/69a0cad28449ff8741b931ffd741b5c344222516), with the upstream, UI SDK and Lucide license texts and notice included in the bundled renderer (`web/presentation/dist/iui.js`). |
| Apache ECharts | [Apache license](web/vendor/ECHARTS-LICENSE), [notice](web/vendor/ECHARTS-NOTICE) and [D3 notice](web/vendor/licenses/LICENSE-d3). |
| Database icons | [Source and license](web/brand/database-icons-LICENSE.txt). The names and marks belong to their respective owners. |
| Archify | [License](vendor/archify/LICENSE), [notice](vendor/archify/NOTICE), [historical grants](vendor/archify/LICENSE-MIT) and [third-party notices](vendor/archify/THIRD_PARTY_NOTICES.md). |
| Tauri | [Tauri](https://github.com/tauri-apps/tauri) is distributed under MIT or Apache-2.0. |
| Microsoft Edge WebView2 | The Windows build uses the [WebView2 loader and Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) under Microsoft's terms. |

Both desktop packages include dependency information in the runtime directory. The source tree records exact dependency versions in [package-lock.json](package-lock.json) and [Cargo.lock](desktop/src-tauri/Cargo.lock). For Rust crates, the generated notices include links to the corresponding source archives, including the MPL-2.0 components. These dependencies are used without source modifications.
