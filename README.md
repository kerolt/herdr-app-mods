# herdr-app-mod

个人维护的 Herdr 扩展模块（mod）源码仓库。仓库集中管理自建模块与定制增强模块的源码，使用 `sync.py` 把模块同步到 Herdr 运行目录（默认 `~/.config/herdr-app/mods/`），触发应用自动重新加载。

| 路径 | 说明 |
| --- | --- |
| `mods/personal/` | 独立编写的自建模块 |
| `mods/enhanced/` | 基于官方模块或社区套件定制增强的模块 |
| `origins.json` | 记录各个模块的来源类型、上游版本与本地定制说明 |
| `sync.py` | 模块同步与源码变更监听脚本 |
| `biome.json` | Biome 代码格式化配置 |
| `AGENTS.md` | 项目开发、代码风格、代码格式化与 Git 提交规范 |

## 功能

### 自建模块（`mods/personal/`）

- `notes`：工作区 Markdown 笔记面板。支持按工作区管理笔记卡片、在侧边栏内编辑与预览内容、弹出独立双栏窗口、复制单篇笔记路径或把路径填入当前工作区终端输入框；每篇笔记以 Markdown 文件保存在工作区所属机器的 `~/.config/herdr-app/data/notes/workspaces/<spaceKey>/` 下，本机与远端主机分别写入各自机器的配置目录。
- `crew`：多 Agent 协作管理面板。提供右侧抽屉、独立管理窗口与角色配置弹窗，支持分配主控终端与执行终端、向终端发送任务指令、查看工作区代码变更以及发起代码审查。
- `usage`：多主机 Token 用量与订阅额度面板。主机列表在 `~/.config/herdr-app/data/usage/hosts.json` 中配置，面板内以标签切换全部主机与单台主机、在右上角切换今日、最近 7 天与最近 30 天，点击用量卡片展开 Agent 与模型明细，同时查询 Codex 与 Gemini 的订阅额度。

### 定制增强模块（`mods/enhanced/`）

- `sheet-tabs-custom`：基于官方 `sheet-tabs` 定制的顶部标签栏，新增右上角中文面板快捷切换按钮。
- `file-editor`：文件编辑器，支持上下或左右并排编辑，提供 Markdown、HTML、CSV、SVG、PDF 预览，支持在浏览器中编辑 Draw.io 图表、显示行号栏 Git 变更标记以及并排查看文件差异。
- `editor-links`：终端文件路径点击处理器，支持在终端内点击文件路径后调用 `file-editor` 打开对应文件。
- `file-explorer`：工作区文件树浏览面板，配合 `file-editor` 与 `project-search` 浏览目录并定位文件。
- `git-panel`：Git 仓库管理面板，支持切换分支、拉取与推送远端更新、刷新仓库状态以及生成提交说明。
- `git-diff`：Git 变更对比与提交历史查看面板，支持切换变更文件列表、查看提交记录以及切换自动换行。
- `project-search`：项目全文搜索与文本替换面板。
- `powertools-settings`：Power Tools 套件参数配置弹窗。

## 使用

环境需要安装 Python 3，在仓库根目录下执行 `sync.py` 同步模块：

```sh
# 同步全部模块到默认运行目录（$HERDR_APP_HOME/mods 或 ~/.config/herdr-app/mods）
python3 sync.py

# 同步指定名称的模块
python3 sync.py file-editor notes

# 持续监听源码变更并自动同步到运行目录
python3 sync.py --watch

# 检查运行目录与仓库源码的文件差异
python3 sync.py --check
```

通过 `--home` 指定自定义 Herdr 配置目录，用于隔离部署与模块校验：

```sh
python3 sync.py --home /tmp/herdr-test-home
HERDR_APP_HOME=/tmp/herdr-test-home herdr-app check /tmp/herdr-test-home/mods/notes
```

## License

MIT，见 [LICENSE](LICENSE)。
