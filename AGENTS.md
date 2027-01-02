# AGENTS.md

## 项目范围

- 本仓库集中管理 Herdr 扩展模块（mod）源码。自建模块放在 `mods/personal/`，基于官方或社区模块定制的增强模块放在 `mods/enhanced/`。
- `sync.py` 负责把模块源码同步到 Herdr 运行目录，默认目标为 `$HERDR_APP_HOME/mods` 或 `~/.config/herdr-app/mods`。仓库源码是唯一修改来源，运行目录中的副本只作为同步产物。
- 模块清单与功能说明见 `README.md`，来源类型、上游版本与本地定制说明见 `origins.json`。

## 项目开发

1. 修改前阅读 `README.md`、`origins.json`、相关模块的 `mod.json` 与 `main.js`。涉及 Herdr 或 gpui-kit 接口时，先阅读本机运行目录生成的 `herdr.d.ts`、`gpui-kit.d.ts` 以及 `~/.config/herdr-app/AGENTS.md`，接口名称与行为以这些文件为准。
2. 编写或修改模块后运行 `herdr-app check mods/<group>/<mod>`，确认模块可以加载且初始元素检查通过。
3. 使用 `python3 sync.py <mod...>` 同步指定模块，使用 `python3 sync.py` 同步全部模块，使用 `python3 sync.py --check` 检查运行目录与源码差异，使用 `python3 sync.py --watch` 监听源码变化。需要隔离验证时，使用 `python3 sync.py --home <目录>` 与 `HERDR_APP_HOME=<目录> herdr-app check <目录>/mods/<mod>`。
4. 涉及界面布局、焦点、拖拽、文件预览、Git 操作等真实交互的修改，需要在运行中的 Herdr 中验证。验证完成后清理临时空间、标签页、面板、草稿、临时文件与同步产生的无关状态，并恢复用户原有界面状态。
5. 新增模块时，在对应分组目录下创建模块文件夹，包含 `mod.json` 与入口文件，并同步更新 `README.md` 与 `origins.json`。删除或重命名模块时一并更新这两处记录。模块目录名不能与 Herdr 官方 mod 重名，具体规则见 `sync.py`。
6. 基于官方或社区模块定制的分支，保留 `origins.json` 中的 `source`、`dir`、`upstream` 与 `note`。升级上游前先阅读上游改动并与当前模块目录比对，升级后更新 `upstream` 版本信息与 `note` 中的本地定制说明。
7. 不直接修改运行目录中的模块源码，所有修改先写入本仓库，再通过 `sync.py` 同步。

## 代码风格

- 模块使用 ES Module 与 JavaScript，保持 2 空格缩进、双引号字符串与模板字符串插值。沿用所在文件现有书写风格，不做与当前任务无关的整体重排。
- 标识符保持英文原名，变量与函数使用 camelCase，类与组件使用 PascalCase，避免无意义缩写与拼音命名。
- 注释使用中文，专业术语保留英文，说明意图、状态含义、数据来源与必要的不变量，不逐行复述代码。修改逻辑时同步更新相关注释。
- 模块实例状态放在 View 实例中，模块作用域只保留常量、类型与纯函数。不同模块或副本通过 `shared` 与 `setShared` 按约定键通信，修改共享键时同步更新读取方、写入方与该模块顶部注释。
- 界面使用 `gpui-kit` 与 `gpui-base` 提供的元素与构建方法，界面事件使用 `on_click`、`on_mouse_down` 等事件回调；焦点使用 `cx.focus_handle()`、`track_focus` 与 `handle.focus()`；异步任务使用 `cx.spawn`，定时器使用 `cx.timer`，状态刷新使用 `cx.notify`。不要在回调之外保存 `cx`，不要使用顶层 `await`、`setTimeout` 或 `setInterval`。
- 界面不引入 DOM、HTML 或 CSS 渲染层。文件读写优先使用 `herdr` 的 `readTextFile` 与 `writeTextFile`，外部程序调用使用 `exec`；现有模块已经采用的 `fs/promises` 文件操作保持最小范围，不引入新的运行时依赖或未被现有模块采用的 Node API。
- 模块实现 `async close()` 时释放进程、监听器、定时器与临时文件；`checking()` 为真时跳过会产生副作用的定时器、进程与写文件操作；轮询在 Herdr 窗口未激活时暂停，窗口重新激活后的首个计时事件立即检查。
- 异步结果返回后先确认对应模块、面板、文档或任务仍然存在，再更新状态；请求被更新请求取代时丢弃过期结果。
- 错误在出现位置暴露并反馈给界面，不静默忽略异常，不用与业务无关的替代逻辑掩盖失败；需要清理的资源放在明确的 `finally` 或 `close()` 中处理。
- 界面颜色、边框、背景与字体使用 `theme()` 与 `settings()` 的语义值，不直接写定颜色值；SVG 图标使用 `viewBox="0 0 24 24"` 与 `currentColor`，放在模块目录内。界面不添加冗余说明文字，操作提示放入 `tooltip`。
- Python 辅助脚本使用 Python 3 标准库，保持独立的小接口与清晰输出，需要被 JavaScript 读取时输出 JSON；不引入仓库其他模块未采用的第三方依赖。
- 模块内的共享工具文件（例如 `sh.js`、`media-zoom.mjs` 等跨模块副本）保持内容一致，修改时检查其他模块中的同名文件是否需要同步更新。

## 代码格式化

- 代码格式化统一使用 Biome，配置文件为根目录 `biome.json`。使用 `bunx @biomejs/biome format --write <路径>` 或 `npx @biomejs/biome format --write <路径>` 格式化指定文件或目录，使用 `bunx @biomejs/biome format <路径>` 检查格式差异。
- 格式化规则由 `biome.json` 统一规定：2 空格缩进、双引号字符串、行宽 120、LF 换行、省略尾随逗号、按需保留箭头函数括号；修改配置时在提交说明中写明调整内容与影响范围。
- 只格式化本次任务修改或新增的文件与目录，避免对未修改模块做整目录格式化。既有文件包含大量紧凑写法时，先检查 `git diff`，出现与任务无关的大量行变化时缩小格式化范围。
- 新增文件保持与所在模块一致的格式化结果；格式化后运行 `herdr-app check mods/<group>/<mod>` 与模块对应测试。
- Python 辅助脚本不由 Biome 处理，使用 4 空格缩进，顶层定义之间保留两个空行，保持现有导入顺序与行宽风格；修改后运行 `python3 -m py_compile <文件>` 检查语法。

## 测试与验证

- 每次修改模块后运行 `herdr-app check mods/<group>/<mod>`。
- 模块带有 `*.test.mjs` 时，在模块目录运行 `node --test *.test.mjs`；测试覆盖现有实现与公开接口，不在生产代码中添加只服务于测试的分支。
- 界面交互相关修改在运行中的 Herdr 中实际操作验证，必要时使用 `herdr-app status`、`herdr-app shot` 与 `herdr-app ls` 检查结果。
- 完成前检查 `git diff` 与 `git status`，确认没有调试输出、临时文件、无关改动与未同步的模块源码。

## Git 提交风格

- 提交信息格式：

```text
<type>(<scope>): <简短描述>

<可选正文：改动原因、影响范围与验证内容>
```

- `type` 使用 `feat`、`fix`、`docs`、`test`、`refactor`、`style`、`chore`。
- `scope` 使用模块目录名，即 `mods/personal/<name>` 或 `mods/enhanced/<name>` 中的 `<name>`，例如 `file-editor`、`git-panel`、`sheet-tabs-custom`、`notes`、`usage`。
- 涉及模块功能的 `feat`、`fix`、`refactor`、`style`、`test` 提交必须携带模块 `scope`，例如：

```text
feat(file-editor): 添加 PDF 页面缩略图侧栏
fix(git-panel): 修正提交信息模型列表
refactor(project-search): 整理搜索结果状态
test(notes): 补充笔记存储测试
```

- 一次提交只处理一个明确任务；涉及多个模块时按模块分别提交，每个提交只带一个 `scope`。
- 仅修改仓库根目录文件（`README.md`、`AGENTS.md`、`origins.json`、`sync.py` 等）时可以省略 `scope`，写作 `docs: ...` 或 `chore: ...`；根目录改动明确归属某个模块时也可以使用该模块的 `scope`。
- 标题使用中文简短描述，结尾不加句号，不使用与 `type` 重复的动词；标题、说明、条目各自独占一行，不按终端宽度断行。
- 提交前查看 `git diff` 与 `git status`，确认改动范围与格式正确；未经用户审核不要自动提交 commit；不要使用 Git 回滚代码，需要撤销改动时使用编辑工具按用户要求处理。

## 协作约定

- 修改代码使用编辑工具，禁止通过 heredoc、Python 脚本、sed、perl 等方式批量改写源码。
- 长命令与临时脚本先写入文件再执行，临时测试脚本放在 `/tmp` 并在结束后清理。
- 用户撤回或修改改动后，从用户当前的文件内容继续，不恢复已被删除的内容。
- 问题修复后清除调试输出、测试草稿与错误痕迹，不保留临时绕过逻辑。
