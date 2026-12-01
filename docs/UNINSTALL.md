# 完整卸载与自查指南（Windows / macOS / Linux）

本文档同时面向普通用户和本地 AI Agent（Antigravity / Claude Code / Codex），说明如何把已安装的 `Antigravity Max`（`agy-max`）彻底删除干净，并逐项核验无残留。

## 卸载前先了解：它改过客户端本体吗？

**没有。** `Antigravity Max` 从不修改 Antigravity 客户端安装目录或任何可执行文件（例如 Windows 下的 `AppData\Local\Programs\antigravity\Antigravity.exe` 或 macOS 下的 `/Applications/Antigravity.app`）。

安装期间它只接触以下用户级位置：

1. `~/.gemini/`（Windows 为 `%USERPROFILE%\.gemini\`）下的插件目录、插件数据目录与 `config.json` / `hooks.json` 注册项；
2. 启动入口的 `--remote-debugging-port=0` 本地调试参数（Windows 桌面/开始菜单/任务栏快捷方式 `.lnk`、macOS 的 `~/Applications/Antigravity (Max).app` 启动器、Linux 的 `~/.local/share/applications/antigravity.desktop`）；
3. 你主动在本插件里保存过的多账号备份、SSH 密码或自定义 AI 供应商密钥（保存在 Windows 凭据管理器或 macOS 钥匙串中）。

运行自带卸载脚本会自动把以上内容全部清理或还原，并**完整保留你的原生聊天记录、工作区代码与你独立安装的其他插件**。

---

## 方式一：复制一句话发给 AI 自动卸载（推荐）

即使你早就删掉了当初下载的安装包或源码目录，已安装的插件目录里也自带完整的卸载器。把下面这段话直接发给 Antigravity（或 Claude Code / Codex）：

```text
请帮我彻底卸载本机的 Antigravity Max（agy-max）：先阅读 ~/.gemini/config/plugins/agy-max/docs/UNINSTALL.md（若不存在则直接检查 ~/.gemini/config/plugins/agy-max/），把当前工作目录切到用户主目录后运行已安装目录内的卸载脚本（Windows 用 uninstall.ps1，macOS/Linux 用 uninstall.sh），不要加 --keep-settings，也不要强关当前客户端窗口。卸载完成后逐项核验 plugins/agy-max、sidecar_data/agy-max、config.json 与 hooks.json 里的 agy-max 条目均已清除，把核验结果告诉我，并提醒我完全退出再重开 Antigravity。
```

---

## 方式二：手动一行命令彻底卸载（无需源码包）

你不需要重新去 GitHub 下载源码，直接调用本机已安装目录里的卸载脚本即可。

### Windows 10 / 11（打开 PowerShell 直接粘贴）

```powershell
Set-Location $HOME
powershell -NoProfile -ExecutionPolicy Bypass -File "$HOME\.gemini\config\plugins\agy-max\uninstall.ps1"
```

> 说明：先执行 `Set-Location $HOME` 可以避免终端停留在插件目录内导致 Windows 提示文件夹被占用。如果你手头保留着解压后的源码目录，也可以在源码目录执行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1`。

### macOS / Linux / WSL2（打开终端直接粘贴）

```sh
cd "$HOME" && sh "$HOME/.gemini/config/plugins/agy-max/uninstall.sh"
```

> 可选参数：如果只是想暂时停用并保留个人设置以便日后恢复，在命令末尾加上 `--keep-settings`；想彻底删干净则**不要**加该参数。

---

若系统凭据库拒绝删除，命令会返回失败并保留安装目录和凭据索引。解锁当前用户的凭据库后，重新执行同一条卸载命令即可。

## 关键收尾：完全退出并重新打开 Antigravity

为了避免打断你正在进行的任务，卸载脚本不会强行杀掉当前打开的 Antigravity 窗口。看到终端输出 `已卸载并清理插件数据，原生聊天记录已保留。` 后，请做最后一步：

- **Windows**：关闭所有 Antigravity 窗口（可在任务管理器里确认没有残留的 `Antigravity.exe` 进程），然后双击桌面或开始菜单原本的 Antigravity 图标重新打开。卸载器已经自动把快捷方式里的 `--remote-debugging-port=0` 参数去掉，重开后客户端恢复纯原生启动状态。
- **macOS**：按 `⌘Q` 完全退出 Antigravity，之后从系统「应用程序」里的原版 `/Applications/Antigravity.app` 启动。如果你之前把 `~/Applications/Antigravity (Max).app` 拖进了底部程序坞（Dock），在图标上右键选择「选项 -> 从程序坞中移除」即可。
- **Linux**：完全退出所有窗口后重新从应用菜单启动。

---

## 卸载清理范围与手动自查清单

如果你想 100% 确认本机已经没有任何残留，可以对照下表核查（Windows 下 `~` 即 `%USERPROFILE%`，例如 `C:\Users\<你的用户名>`）：

| 位置 | 作用 | 默认卸载后的状态 |
| --- | --- | --- |
| `~/.gemini/config/plugins/agy-max/` | 插件主程序与内置脚本 | 已整个删除 |
| `~/.gemini/config/plugins/agy-fast/` | 内置加速组件 | 若由本插件托管则自动删除；若你原本独立装过 `agy-fast` 则自动恢复你的原版 |
| `~/.gemini/config/config.json` | 客户端插件配置 | 已移除 `plugins["agy-max"]` 与 `sidecars["agy-max*"]`，其他插件原样保留（修改前自动备份在 `~/.gemini/antigravity/backups/`） |
| `~/.gemini/config/hooks.json` | 客户端 Hook 配置 | 已移除 `agy-max-telemetry`、`agy-max-ssh-boundary`、`agy-max/cache-keepalive`、`agy-max/image-compact` |
| `~/.gemini/antigravity/sidecar_data/agy-max/` | 后台伴生进程运行目录 | 已整个删除 |
| `~/.gemini/antigravity/plugin_data/agy-max/` | 插件设置、模块与缓存 | 已删除（仅当你用过会话归档且存在 `archived-conversations` 子目录时会自动保留以免误删归档记录，确认不需要可手动删掉） |
| `~/.gemini/antigravity/brain/<会话ID>/.system_generated/logs/` | 单会话统计日志 | 仅删除确认归属本插件的 `telemetry.jsonl` / `max-telemetry.jsonl`，**原生对话记录毫发无损** |
| `~/.gemini/antigravity/brain/<会话ID>/scratch/.agy-img-compact/` | 图片重复读取账本 | 默认清理；该插件专属目录之外的 scratch 与会话内容保留 |
| `~/.gemini/antigravity/brain/<会话ID>/scratch/.agy-doc-compact/` | 超大文档无损落盘索引目录 | 默认清理；该插件专属目录之外的 scratch 与会话内容保留 |
| 系统凭据（Windows 凭据管理器 / macOS 钥匙串） | 你保存过的账号备份、SSH 密码、AI 密钥 | 已自动按保存记录逐条清除 |
| 启动快捷方式 / 启动器 | 本地调试端口参数 | Windows `.lnk` 已去掉 `--remote-debugging-port=0`；macOS 已删除 `~/Applications/Antigravity (Max).app` |

### 一键自查命令（确认无残留）

**Windows PowerShell：**

```powershell
@(
  "$HOME\.gemini\config\plugins\agy-max",
  "$HOME\.gemini\antigravity\sidecar_data\agy-max",
  "$HOME\.gemini\antigravity\plugin_data\agy-max"
) | ForEach-Object { [PSCustomObject]@{ Path = $_; Exists = (Test-Path -LiteralPath $_) } }
```

上面三项 `Exists` 均为 `False`（或仅因保留 `archived-conversations` 使 `plugin_data\agy-max` 为 `True`），且重启客户端后右侧栏不再出现 `Antigravity Max`，即代表已彻底卸载干净。

**macOS / Linux：**

```sh
for p in "$HOME/.gemini/config/plugins/agy-max" "$HOME/.gemini/antigravity/sidecar_data/agy-max" "$HOME/.gemini/antigravity/plugin_data/agy-max" "$HOME/Applications/Antigravity (Max).app"; do
  [ -e "$p" ] && echo "STILL_EXISTS: $p" || echo "CLEAN: $p"
done
```

---

## Agent 执行规范（供 AI 读取）

当用户要求卸载 `Antigravity Max` / `agy-max` 时：

1. 优先切换到用户主目录（`cd ~` / `Set-Location $HOME`），调用 `~/.gemini/config/plugins/agy-max/uninstall.ps1`（Windows）或 `~/.gemini/config/plugins/agy-max/uninstall.sh`（macOS / Linux / WSL2）；若目录内只有 `scripts/uninstall.mjs`，用 Node.js `>= 22.13`（或 Antigravity 自带的 `agy-node`）执行 `node ~/.gemini/config/plugins/agy-max/scripts/uninstall.mjs`。
2. 除非用户明确要求保留个人设置，否则不要传 `--keep-settings`。
3. 严禁强制终止正在承载当前会话的 Antigravity 客户端进程，也严禁触碰客户端本体安装目录或 `~/.gemini/antigravity/brain` 下的原生对话文件。
4. 执行完毕后运行上方自查检查，如实向用户报告已清理的路径、保留项（如 `archived-conversations` 或修改前自动生成的 `backups`）以及任何凭据清理提示，最后提醒用户完全退出并重启 Antigravity。
