# dsh-document-reader

A document & image reader panel — and a Markdown notes editor — for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). Open local files in a real reader surface instead of chat attachments, edit notes in place, and let the assistant read and write along.

DSH 文档阅读器：在独立面板里读 PDF、Office、EPUB 和 Markdown，像在笔记软件里一样编辑，并让对话里的 AI 直接读你的文档、按你的许可写笔记。

[中文说明](#中文说明) · [2.0.2 修复](#fixes-in-202--202-修复) · [2.0.0 主要更新](#whats-new-in-200--200-主要更新)

## 拖动笔记内容 · Reorder a note

在 Markdown 所见即所得编辑器里，把指针移到正文上，用左侧六点手柄拖动。浅色区域标出将一起移动的内容，横线标出松手后的插入位置。拖动正文仍然用于选字。

- 默认移动整段。点击手柄选择「按行拖动」，可在同一段里调整源文本行的顺序。窗口自动折行不会拆开一句话。单行段落仍按整段移动。
- 任务和列表项会带上续行与子项，可在同一父项下排序。要搬动整个列表，点击首项手柄选择「移动整个列表」。引用、表格、代码块和独立图片也可整块移动。标题、文首属性和脚注定义受保护。
- 拖动时按 Esc 取消。点击手柄可选「上移」「下移」。一次撤销恢复原顺序。修改进入当前草稿，按原设置手动或自动保存。此版本还修复了跨代码块重排列表编号时误改代码正文的问题。

In the Markdown WYSIWYG editor, drag the six-dot handle on the left. The highlight shows what moves and the line marks where it will land. Click the handle to switch between paragraphs and source lines within one paragraph, or choose Move up or Move down. Wrapping a long line does not split it.

List items move among siblings with their continuation lines and children. Use the first item’s menu to move the entire list. Quotes, tables, fenced code and standalone images move as complete blocks. Headings, front matter and footnote definitions stay protected. Escape cancels a drag. Undo once to restore the previous order. Your usual save settings apply.

## 从总结回到原文 · Trace a summary to its source

在 DSH 里配置好模型，打开 Markdown 笔记，选中原句并引用到对话。如果提示已复制，粘贴到输入框。回答完成后点「存为笔记」，再点一次打开，手动补上 `[[来源#要点]]`。保存回答不会自动记录原文位置或 PDF 页码。

在编辑态选中文字，AI 改写可以**替换选段、插在选段后或复制**。一次撤销即可恢复。生成期间改动草稿或切换文件，旧结果只供复制。磁盘文件与草稿冲突时才会出现合并选项。

打开「来源」，在反向链接里点「总结」即可定位提及段落，再点「返回反向链接」继续阅读。反链按链接计，未链接的提及按行计。每组每次显示 50 条，最多列出 200 条。外部改动后可手动刷新。检索不完整时会说明原因。

With a DSH model configured, select a passage in a Markdown note and quote it into chat. Paste it if the reader copied it. Click **Save as note** under the finished reply, then click again to open it. Add a link such as `[[Source#Key points]]` by hand. Saving a reply does not capture a source location or PDF page number.

In edit mode, **replace the selection, insert after it, or copy** the rewrite. Undo once to revert the edit. If the draft or file changes, the old result remains available to copy. Merge is an option for conflicting changes on disk.

Open a backlink to locate the passage, then return to the same list entry. Links count individually and plain mentions count once per line. Each group shows 50 at a time, up to 200. Refresh after external changes. The panel explains incomplete searches.

## Screenshots

| Reading: notes tree, outline and rendered Markdown | WYSIWYG editing: select text, get a formatting toolbar |
|---|---|
| <img src="https://raw.githubusercontent.com/wangjianghu/dsh-document-reader/main/screenshots/reader.png" alt="Reader panel with the notes tree, the outline and a rendered Markdown note" width="100%"> | <img src="https://raw.githubusercontent.com/wangjianghu/dsh-document-reader/main/screenshots/edit-selection.png" alt="WYSIWYG editing with the selection toolbar" width="100%"> |

| Translate a passage: Bing, Google or your own DSH model | ⚙ Settings, also available as a standard DSH settings page |
|---|---|
| <img src="https://raw.githubusercontent.com/wangjianghu/dsh-document-reader/main/screenshots/translate.png" alt="Translation dialog" width="100%"> | <img src="https://raw.githubusercontent.com/wangjianghu/dsh-document-reader/main/screenshots/settings.png" alt="Settings card" width="100%"> |

## Features

**Read**

- PDF (continuous scroll, text-layer search, zoom/rotate/fit), DOCX, EPUB, HTML, Markdown, plain text (UTF-8 / GBK / Big5 / Shift-JIS), images, and Office decks & spreadsheets (`.pptx .xlsx .ppt .xls .doc`, converted through the LibreOffice engine bundled with DSH).
- Outline navigation, in-document search with highlighted matches, scroll position restored per file, recent files, rename in place, readable line width.
- Open documents in a tab beside the conversation (the right sidebar), or in the main panel. Links to documents in chat open there too.
- Select text anywhere: quote it into the chat, copy, search in the document or translate it — Bing, Google, or the DSH model you have configured.

**Edit Markdown, losslessly**

- A WYSIWYG editor: idle blocks are rendered, the block under the caret is a real textarea (IME-safe). The draft is always the same Markdown string — edits are byte-level splices, so the rest of the file never changes.
- Editing commands: headings, bold / italic / strikethrough / code / highlight / links, blockquotes, tables, ordered and unordered lists, tasks, callouts, footnotes, front matter, formulas (`$…$` and `$$…$$`, rendered by KaTeX). A selection toolbar and a "＋" insert menu put them one click away; the five shortcuts that collide with DSH on macOS can be rebound.
- Paste rich text from web pages, Word or AI chats and it arrives as Markdown. Cross-block undo, autosave, unsaved-draft recovery, and a conflict bar when the file changed on disk (keep mine / merge / reload).

**Notes library**

- A file tree for a notes folder: create, rename, move and delete notes and folders, a note for today, and templates you can apply to any note.
- Wiki links (`[[note]]`, aliases, headings), backlinks, embedded notes, hover preview of linked notes.

**Work with AI**

- `doc_reader` agent tool: the assistant reads, outlines and searches local documents in any supported format.
- `note` agent tool: the assistant creates, appends to or replaces notes in your notes library — on by default, confirmed once per session, with a backup of every edited note kept for 30 days.
- The outline of the active document is injected into the chat context, so the assistant knows what you are reading.
- `/doc` and `/note` slash commands open recent documents from the composer. Tool results render as cards with "open in reader"; an assistant answer can be saved as a note.
- Select editable text for an AI rewrite. Replace the selection, insert after it, or copy the result.
- Related sessions: notes mention which conversations talked about them.

**Settings**

- A ⚙ card in the panel and a standard page in DSH settings, with a search over every setting and group anchors.
- Base font size, line height, PDF text layer, DOCX pagination, line numbers, list markers, side spacing, UI language (Simplified / Traditional Chinese / English), translation engine and target.

Security posture: extension whitelist, symlink rejection, atomic writes, loopback + cross-site guards on all Host routes, sanitized HTML/EPUB rendering, size caps and timeouts everywhere. AI note writing is limited to the notes library.

## 中文说明

- **读**：PDF、Word、EPUB、HTML、Markdown、纯文本（多编码自动识别）、图片，以及 Office 演示稿和表格（经 DSH 自带的 LibreOffice 引擎转换）。大纲导航、文内搜索、阅读位置记忆、最近文件；可以在右侧栏的标签页里边聊边读。选中一段文字可以引用到对话、复制、文内搜索或翻译——必应、Google、已配置的 DSH 模型三选一。
- **编辑 Markdown，严格无损**：所见即所得，非活跃块是渲染效果，光标所在块是真文本框（中文输入法安全）。编辑只按块做字节级替换，文档其余部分一个字节都不变。标题、粗体、表格、列表、任务、标注块、脚注、公式都有命令；选中文字有工具条，「＋」有插入菜单；从网页、Word 或 AI 对话里粘贴的富文本会自动转成 Markdown。跨块撤销、自动保存、草稿恢复，文件被外部修改时给出冲突条（保留我的 / 合并 / 重载）。
- **笔记库**：文件树里新建、重命名、移动、删除笔记和文件夹，今日笔记，可套用的模板；双链、反向链接、嵌入与悬停预览。
- **与 AI 协作**：`doc_reader` 工具让助手读取、梳理大纲、搜索本地文档；`note` 工具让助手在笔记库里新建、追加、替换笔记（默认开启，每个会话首次写入前确认，改过的笔记备份 30 天）；当前文档的大纲自动进入对话上下文；`/doc` 与 `/note` 命令；编辑态选段 AI 改写（替换选段、插在选段后或复制）；回答可以存为笔记；相关会话。
- **设置**：面板里的 ⚙ 卡片和 DSH 标准设置页，设置项可搜索、分组可跳转。

## What's new in 2.0.0 / 2.0.0 主要更新

2.0.0 is the first public release since 1.0.3 and turns the reader into a notes editor wired into DSH's agent tools. 2.0.0 是 v1.0.3 之后的首次公开发布：阅读器升级为与 DSH 的 Agent 工具打通的笔记编辑器。

- **WYSIWYG Markdown editing** — strictly lossless, with editing commands, a selection toolbar, an insert menu, rich-text paste, line numbers, rebindable shortcuts and conflict handling. / **所见即所得编辑**：严格无损，带编辑命令、选区工具条、插入菜单、富文本粘贴、行号、可改绑的快捷键和冲突处理。
- **A notes library and a right-sidebar reading tab** — file tree, templates, today's note, wiki links, backlinks and embeds. / **笔记库与右栏阅读**：文件树、模板、今日笔记、双链、反向链接与嵌入。
- **AI reads and writes** — the `note` tool (confirmed, backed up), inline AI edit with a diff, save-as-note cards, related sessions, and `/note` next to `/doc`. / **AI 读写**：`note` 写入工具（先确认、有备份）、选段 AI 改写与差异对比、回答存为笔记、相关会话，以及 `/note` 命令。
- **Obsidian-style Markdown** — tasks, callouts, footnotes, front matter, formulas and tables render and edit correctly. / **更多 Markdown 语法**：任务、标注块、脚注、属性块、公式和表格都能正确渲染与编辑。
- **A real settings page** — search over every setting, group anchors, more options, in three UI languages. / **完整的设置页**：设置搜索、分组锚点、更多选项，三种界面语言。
- **Hardened by four rounds of adversarial review** — performance, stability and data safety, text editing and Host routes — plus regression walks in a real Chromium. / **四轮对抗审查**：性能、稳定性与数据安全、文本编辑、Host 路由，并在真实 Chromium 里做了回归巡检。

## Fixes in 2.0.2 / 2.0.2 修复

**2.0.2 is a bug-fix release for the notes library and the editor, and it carries every change since 2.0.0** — 2.0.1 was never published, so its fix ships here for the first time. A note no longer loses the image it still shows when notes are moved or deleted, and two misleading states — an empty draft that came back as the old text, a "Copied" shown when nothing was copied — are gone. **2.0.2 是面向笔记库与编辑器的缺陷修复版，包含 2.0.0 之后的全部改动**：2.0.1 没有发布过，它那一条修复随本版首次发布。移动、删除笔记时不再弄丢仍在显示的图片，并修掉「清空后的草稿被换回旧内容」「没复制成功却提示已复制」两处误导。

- **Delete images and other text files from the notes tree** — first published with this release: images inside an `assets/` folder and the other text files the tree lists (csv, markdown, yaml, …) can now be deleted from the tree; each used to be refused. On macOS they go to the Trash, and a failed delete is reported with the file left in place (`.md` / `.txt` notes are still deleted outright, as before). / **笔记树里可以直接删图片和文本文件**（随本版首次发布）：`assets/` 文件夹里的图片，以及树里列出的其它文本文件（csv、markdown、yaml 等），现在能从笔记树删除——此前每一项都会被拒绝。它们在 macOS 上进废纸篓，删除失败会说明原因且文件保留（`.md` / `.txt` 笔记照旧直接删除）。
- **Images still in use are no longer cleaned up when notes are moved or deleted.** Before a note is deleted, the whole notes library is scanned for any other note that still names the image — entities, percent escapes and backslash escapes are all decoded, and anything that cannot be decoded or read counts as "still referenced". The image is cleaned only when no note uses it: better to keep one image too many than to remove one that is needed. Images referenced from a note that was moved to another folder are protected too. / **移动 / 删除笔记时不再误清仍被引用的图片**：删笔记前会在整个笔记库里找还有没有别的笔记提到这张图（实体、百分号、反斜杠转义等编码写法都认，解不出、读不了的都算仍在引用），确认没人用才清——宁可多留一张，不错清一张；移到别的文件夹的笔记引用的图受保护。
- **Image links follow a moved note.** For the note that is moved, and for the notes inside a moved folder, relative links to `assets/` images are re-pointed from the new location (2.0.0 knew only `assets/`-prefixed links, so after a second move a `../…` link pointed nowhere). The rewrite is an exact string replacement: an image link that carries a title, and links between notes, are left alone and may need fixing by hand after a move. Link text that appears verbatim inside a code sample is replaced as well — the same way shared image links have always been handled. / **移动后图片链接跟着改**：被移动的笔记、以及被移动文件夹里的笔记，指向 `assets/` 图片的相对链接会按新位置重新指向（v2.0.0 只认 `assets/` 开头的链接，第二次移动后 `../…` 链接会指错）。做法是精确字符串替换：带标题的图片链接、笔记之间的链接不改写，移动后可能需要手动修正；代码示例里出现逐字相同的链接文本也会被替换（与共享图片链接一贯的做法相同）。
- **An emptied note comes back as an empty draft.** Clear a whole note, switch away without saving and come back: the empty draft is restored, with the usual "draft restored" notice. Before, the empty text was taken for "no draft" and the note showed the content from disk again. / **清空整篇笔记后不保存切走，切回能恢复为空的草稿并提示**（此前会被当成「没有草稿」而重新显示磁盘内容）。
- **"Copied" only when the copy worked.** The seven copy entries — the AI rewrite, translate and diff dialogs, the copy-path button, the selection bar and the context menus — show "Copied" only after the text reached the clipboard, and say "Copy failed — copy manually" when it did not. / **复制失败不再显示「已复制」**：AI 改写、翻译、差异弹窗、复制路径、选区条、右键菜单共七处，只有写入剪贴板成功才提示成功，失败提示「复制失败，请手动复制」。
- **Good to know.** Deleting a note that was moved earlier does not clean up the images it points at through `../…` links; they can be deleted by hand from the notes tree. / **需要知道的边界**：删除一篇被移动过的笔记时，它用 `../…` 指向的图片不会自动清理，可以在笔记树里手动删除。

Regression suites at this release: Host 790 checks, client 2012 checks, plus the smoke suite. / 本版回归测试：Host 套件 790 项、客户端套件 2012 项，冒烟通过。

## Install

Requires DSH with the plugin system (dsh ≥ 0.2.0).

**A. From a plugin market (Discover)** — add an index source that lists this package (any index that mirrors `dsh-plugin-catalog`, or this repository's own `index.json`), then search "document reader" and install `dsh-document-reader`.

**B. Direct install from npm**:

```bash
dsh plugin --profile desktop add dsh-document-reader
```

**C. Direct install from GitHub**:

```bash
dsh plugin --profile desktop add "git+https://github.com/wangjianghu/dsh-document-reader.git"
```

Open the reader from the left sidebar (book icon) and paste an absolute local file path, or use the file browser. Set a notes folder in ⚙ Settings to get the notes tree. 安装后从左侧栏的书本图标打开阅读器，粘贴本地文件绝对路径回车；在 ⚙ 设置里指定笔记文件夹后，左侧出现笔记目录。

## Repository layout

```
├── index.js               # Host half: routes, extraction engine, tool / context / command services
├── client.js              # Client half: panel, views, WYSIWYG editor, selection bar, settings
├── client.vendor.js       # Lazy chunk: markdown-it + jszip + docx-preview
├── client.pdfjs.js        # Lazy chunk: pdfjs-dist + worker
├── client.katex.js        # Lazy chunk: KaTeX with its stylesheet
├── cordis.patch.yml       # Loader rows (reader + translator service)
├── locale/                # Plugin-manager display metadata (en / zh)
├── tools/                 # Regression suites (host / client / smoke) + seeded move fuzz + vendor build
├── test-files/            # Markdown fixtures the drag-reorder cases read (拖动排序 = drag to reorder)
└── index.json             # DSH plugin-market index (format 1), self-hosted
```

## Development

The plugin is dual-half (Host services + Client slots). Iterate by linking the package directory:

```bash
dsh plugin --profile desktop add "link:$(pwd)"
```

Host-half changes need a plugin reload; client-half changes a page refresh.

### Tests · 测试

Three regression suites live in `tools/` (run in CI):

```bash
node tools/host-test.mjs        # Host half
mkdir -p /tmp/vendor && cd /tmp/vendor && npm init -y && npm i jsdom@24 react@18 react-dom@18 jszip markdown-it@14.1.1
node "$OLDPWD/tools/client-test.mjs"   # client half, needs the vendor env above
node "$OLDPWD/tools/smoke-test.mjs"    # end-to-end panel smoke
```

`tools/build-vendor.mjs` rebuilds the lazy client chunks (`client.vendor.js` / `client.pdfjs.js` / `client.katex.js`). It reads the libraries from the development tree next to the original VSIX extract, so it only runs there; the published chunks are committed and the plugin needs no build step.

## License & attribution

MIT — see [LICENSE](LICENSE). Bundled third-party libraries are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

This project reimplements the feature set of the VSCode extension `vscode-doc-reader` (publisher *DocReader*) for DSH. It carries no code from that extension apart from one short heading-slug helper that was written after its counterpart; the open-source libraries it bundles were rebuilt as lazy-loading chunks under their own licenses (see the notices).

本项目参照 VSCode 扩展 vscode-doc-reader 的功能集为 DSH 重新实现：不含该扩展的代码（只有一个短的标题锚点辅助函数是参照它写的），捆绑的开源库按各自许可证重建成懒加载块。
