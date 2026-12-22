# dsh-document-reader

A document & image reader panel — and a Markdown notes editor — for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). Open local files in a real reader surface instead of chat attachments, edit notes in place, and let the assistant read and write along.

DSH 文档阅读器：在独立面板里读 PDF、Office、EPUB 和 Markdown，像在笔记软件里一样编辑，并让对话里的 AI 直接读你的文档、按你的许可写笔记。

[中文说明](#中文说明) · [2.0.2 修复](#fixes-in-202--202-修复) · [2.0.0 主要更新](#whats-new-in-200--200-主要更新)

## 保存、移动与长文编辑 · Saving, moving and editing long notes

- **移动笔记**　改名或移动后，阅读器会先核对相关笔记的磁盘内容，再更新链接。库内 Markdown 可以在「历史版本」里找到「更新链接前」的正文。遇到同名文件、并发修改或无法备份的引用时，会提示冲突或列出未更新的文件。不支持硬链接的磁盘可能无法安全移动或改名文件，原件会留在原处。
- **管理历史**　点击顶部的时钟，在范围菜单选「历史空间」。默认只清理过期及超限版本，也可以选择「每篇只留最近一个历史版本」。先核对版本数和预计释放的空间，再确认永久清理。预览在 5 分钟后或历史变化后失效。清理不会修改当前笔记。
- **找回草稿**　改名或移动时，如果新路径已有未保存的草稿，可在「历史版本 → 保留的草稿」查看并复制旧草稿。它只保存在当前设备的浏览器或桌面配置里。
- **长文编辑**　阅读大纲每页显示 300 个标题，编辑大纲保留前 300 个。折叠时输入正文，后面的折叠箭头会跟随文本移动。用 ⇧⌘9 批量切换待办会跳过代码、表格、文首属性和选区中的空行。搜索结果已变化且无法唯一定位时，可以从提示栏在文中搜索。
- **删除与换行**　删除笔记库里的 `.txt` 笔记会永久移除文件，不进废纸篓，也不生成删除前的历史版本。编辑器保留统一的 LF 或 CRLF，混合换行及单独的 CR 会规范为 LF。Agent 写入按原文主要换行方式处理。

The reader checks for concurrent edits before rewriting links and keeps a **Before updating links** snapshot for Markdown in the library. Check any skipped files after moving a note. A file move can be refused on volumes without hard links. Use **Note history → Manage history** to preview permanent cleanup. The preview expires after five minutes or a change to history. **Recovered drafts** holds earlier drafts found at a destination path on this device.

The reading outline shows 300 headings per page. The editing outline shows the first 300. Toggling a selection of tasks skips code, tables, front matter and blank separators. Deleting a `.txt` note is permanent and creates no history snapshot.

## 折叠、移动章节与待办 · Organize long notes and tasks

- **折叠**　在阅读或所见即所得编辑时，点击章节或父列表项的箭头。大纲的「按级折叠」可以一次收起同级章节。「全部展开」恢复所有内容。搜索、大纲和反链定位会展开挡住目标的内容。折叠保存在当前会话中，不改 Markdown。
- **移动章节**　进入编辑，在大纲点击章节手柄，检查行号和完整原文，再拖到同一父标题下的同级章节之前或之后，也可使用上移、下移。子标题和正文一起移动。Esc 取消，移动进入草稿，可一次撤销。文本有变化或无法确认结构不变时会停止。支持不超过 524,288 个 UTF-16 单元的 Markdown。
- **按属性查找**　搜索文件名或文首别名，展开「筛选」组合目录、标签、状态和日期范围。双链补全会列出同别名的不同路径，选中后核对文件。仅识别常见 `aliases`、`tags`、`status`、`date` 及行内标签，不改写 YAML。日期使用 `YYYY-MM-DD`。属性读取每轮预算为 32 MiB 和 5 秒，覆盖不全时会提示。
- **待办**　在笔记树点「查找笔记」切换到「待办」。默认展示未完成任务，也能看已完成或全部。点击任务回到原文，进入编辑后勾选或按 ⇧⌘9，保存再后退，列表会刷新。聚合页只读。

Use the arrows to fold headings and nested lists in reading and WYSIWYG modes. The outline offers level-based folding and **Expand all**. In edit mode, preview a section with its handle, then drag it before or after a sibling or use the step buttons. The move includes subheadings and takes one undo step. Press Esc to cancel.

**Find notes** supports aliases and filters by folder, tag, status and date range. Common Markdown front matter fields and inline tags are read without rewriting the file. **Tasks** opens a checklist item at its source line. Edit and save the original note, then go back to refresh the results.

## 恢复旧版、引用原文 · History and references

- **找回正文**　点击顶部路径栏右侧的「历史版本」时钟，选择「当前笔记」「全库历史」或「已删除笔记」。选择一版后，可以和磁盘内容或另一版比较。要保留新旧两份，点「另存副本」。原位恢复需要确认，存在未保存草稿或版本冲突时会停止。无法确定原目录的旧备份只能手选新路径另存。
- **历史范围**　库内 Markdown 在保存、自动保存、Agent 改写、更新链接或删除前记录旧正文。用插件改名或移动时历史跟随路径。附件只检查可识别的缺失引用，恢复正文不会找回附件。历史在本机插件数据目录内按笔记库分开保存，默认位于 `~/.dsh/doc-reader/history-v1`。写入时每篇最多保留 30 天内的 50 版。若全库超过 2,000 条或 128 MiB，会优先淘汰本次操作无需保留的最旧版本，部分记录可能提前移除。仍无法保存所需快照时，普通保存会单独提示备份失败，删除和覆盖恢复会停止。需要长期保留的内容请单独备份。
- **链接到一节或一段**　输入 `[[#` 选择当前草稿的标题，或输入 `[[周报#` 选择另一篇笔记的标题。大纲里可复制本节链接和已有块链接。所见即所得编辑时点击六点手柄，选「复制块链接」。没有 ID 的块会先请求确认，生成后可一次撤销，保存后其他笔记才能跳转。用 `[[周报.md#^launch]]` 跳到该块，加上 `!` 即可嵌入。展开「本篇引用」可检查双链和嵌入，点一行回到写链接的位置。
- **引用与出处**　引用预算为 8,000 个 UTF-16 单元，含标题和每行的引用标记。超限先显示待引用的部分，也可复制完整选文。回答下方的「保存回答并附出处」支持手选一篇库内 Markdown 和同一行内的短摘录，最多 240 个 UTF-16 单元。复核后保存相对链接和摘录，点击链接回查原句。取消勾选可只存正文。出处由你确认，插件无法据此判断模型实际使用了哪些材料。

Use **Note history** to compare a snapshot with the file on disk or another snapshot. Save a separate copy, or confirm a restore after resolving drafts and disk changes. Local history covers Markdown text in the library. It does not store attachments. Retention is evaluated on writes, with a 30-day window, 50 versions per note and a per-library cap of 2,000 entries or 128 MiB. The oldest unprotected snapshots can expire sooner when the library reaches either cap. A failed snapshot is reported separately on save and blocks deletion or overwrite recovery.

Type `[[#` or `[[Note#` for headings. Use the outline to copy existing links or the six-dot handle to add a block ID after confirmation. Save the draft to activate the link. Use `[[Note.md#^id]]` to jump and `![[Note.md#^id]]` to embed. **Outgoing links** shows where each reference was written.

Quotes over 8,000 UTF-16 units including the title and Markdown prefixes open a preview. You can copy the full selection. **Save answer with source** lets you choose one library note and an excerpt of up to 240 UTF-16 units on a single line. The reader verifies the excerpt and saves a relative link. The source records your selection. The reader cannot determine which materials the model used.

## 在笔记库里查找与返回 · Find a note and retrace your steps

在笔记树上方点「查找笔记」。**名称**支持文件名和相对路径，空输入显示最近打开的库内 Markdown。**正文**按单行短语检索已保存的文件，每个命中行列一次。可选择子目录，或输入库内相对目录。用上下键选择，回车打开，Esc 退出。阅读器顶部的后退、前进可恢复检索词、已加载批次和阅读位置，最多保留 60 步。右栏仍由 DSH 管理导航。

遇到同名双链时，阅读器优先匹配同目录、完整路径和精确拼写。仍有多个候选时，选择路径只影响这一次打开，不修改链接。无法核实原句或检索不完整时，阅读器会提示。

**检索范围**　仅限库内 .md 和 .markdown，排除隐藏项、assets 与符号链接。按库根起算，路径深度最多 6 层，每次遍历最多 2,000 篇和 20,000 个目录项。正文跳过大于 2 MiB 的笔记，每批最多 50 行，单批读取预算 16 MiB。还有下一批时可以继续。笔记库变化或翻页过期时，请重新搜索。大库可输入更具体的子目录缩小范围。

Use **Find notes** above the file tree. Search **Name** for a filename or relative path, or **Contents** for a literal phrase on a single line. Select a folder or enter its relative path. Use the arrow keys and Enter to open a result. Escape closes search. Back and Forward restore the query, loaded batches and reading position in the main reader. If a wiki link has several equally good matches, choose a path without changing the note.

Search reads saved Markdown files in the library, excluding hidden entries, assets and symlinks. Each walk covers up to 2,000 notes and 20,000 entries within six levels of the library root. Content search skips notes over 2 MiB and returns up to 50 matching lines per batch. Narrow the folder when coverage is limited. If results expire or files change between batches, run the search again.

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
- `note` agent tool: the assistant creates, appends to or replaces notes in your notes library — on by default, confirmed once per session, with local backups subject to the history limits above.
- The outline of the active document is injected into the chat context, so the assistant knows what you are reading.
- `/doc` opens recent documents and `/note` saves the current conversation as a note. Tool results render as cards with "open in reader"; an assistant answer can be saved as a note.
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
- **与 AI 协作**：`doc_reader` 工具让助手读取、梳理大纲、搜索本地文档；`note` 工具让助手在笔记库里新建、追加、替换笔记（默认开启，每个会话首次写入前确认，改写前的备份受上述历史保留规则限制）；当前文档的大纲自动进入对话上下文；`/doc` 与 `/note` 命令；编辑态选段 AI 改写（替换选段、插在选段后或复制）；回答可以存为笔记；相关会话。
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
├── tools/                 # Host, client and smoke tests, the move and edit fuzzers, the vendor build
└── index.json             # DSH plugin-market index (format 1), self-hosted
```

## Development

The plugin is dual-half (Host services + Client slots). Iterate by linking the package directory:

```bash
dsh plugin --profile desktop add "link:$(pwd)"
```

Host-half changes need a plugin reload; client-half changes a page refresh.

### Tests · 测试

Run from the source repository root with Node.js 22. The workflow covers Host routes, client components, the panel smoke test, three move seeds and editing commands. Conditional skips are reported separately. Test tools and fixtures are included in the source repository only. The cross-process history-lock test, the search benchmark and the gesture fuzzer stay in the development tree and are not part of the published repository.

从发布源码仓库根目录运行。以下命令将客户端测试依赖放入单独的临时目录。请检查各进程退出码及汇总行，跳过项单独列出。插件安装包不包含测试工具与样例。跨进程历史锁测试、搜索基准和手势模糊测试只留在开发目录，不随发布仓库公开。

```bash
(
set -e
repo="$PWD"
npm ci --ignore-scripts --no-audit --no-fund
node tools/host-test.mjs
vendor="$(mktemp -d)"
cd "$vendor"
npm init -y >/dev/null
npm install --ignore-scripts --no-audit --no-fund jsdom@24.1.3 react@18.3.1 react-dom@18.3.1 jszip@3 markdown-it@14.1.1
node "$repo/tools/client-test.mjs"
node "$repo/tools/smoke-test.mjs"
for seed in 20261221 20261218 93420351; do
  node "$repo/tools/v1090-fuzz.mjs" --move 24 "$seed"
done
node "$repo/tools/v1090-fuzz.mjs" 300 12345
cd "$repo"
)
```

`tools/build-vendor.mjs` rebuilds the lazy client chunks (`client.vendor.js` / `client.pdfjs.js` / `client.katex.js`). It reads the libraries from the development tree next to the original VSIX extract, so it only runs there; the published chunks are committed and the plugin needs no build step.

## License & attribution

MIT — see [LICENSE](LICENSE). Bundled third-party libraries are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

This project reimplements the feature set of the VSCode extension `vscode-doc-reader` (publisher *DocReader*) for DSH. It carries no code from that extension apart from one short heading-slug helper that was written after its counterpart; the open-source libraries it bundles were rebuilt as lazy-loading chunks under their own licenses (see the notices).

本项目参照 VSCode 扩展 vscode-doc-reader 的功能集为 DSH 重新实现：不含该扩展的代码（只有一个短的标题锚点辅助函数是参照它写的），捆绑的开源库按各自许可证重建成懒加载块。
