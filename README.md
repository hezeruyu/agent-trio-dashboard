# Agent Trio · 交接现场

看板显示 Codex 委派给 ZCode 的实时任务。舞台在交接时只显示当前参与者，空闲时保留最近出场的角色。已回报、失败和中断的任务可在历史记录展开。三方《一息之间》示例随项目提供，双击 `index.html` 可离线查看。

## 和角色互动

点击角色摸头。右键角色或点名牌上的「⋯」可以戳她、打招呼或让她休息。待机时把她拖到舞台边缘，鼠标靠近时她会探头。拖动过快会让她晕眩或闹别扭，摸头可以哄她。收到派单时，角色动作会切换到任务状态。

## 本机使用

需要 Windows、Node.js 24 和已配置的 agent-trio / ZCode。在项目目录运行 `node tools/live-server.mjs`，然后打开 [交接现场](http://127.0.0.1:4318/)。

把派单内容存为 UTF-8 的 `task.txt`，在 Codex 中运行这条命令。

```powershell
node tools/dispatch.mjs --title "检查项目说明" --prompt-file task.txt
```

可以用 `--cwd` 指定任务工作区，用 `--model`、`--reasoning`、`--permission-mode` 和 `--timeout` 沿用 agent-trio 的参数。也支持 `--prompt-stdin`。模型默认值由已安装的 agent-trio 处理，登录态与桌面 CrossPet 钩子在原本的 ZCode 路径上生效。

看板接收经 `tools/dispatch.mjs` 发出的 Codex → ZCode 新任务。匹配对应 ZCode 会话后，舞台显示可读到的模型与最近活动。记录写在 `work/live`，包括任务标题与最终回复，重启服务后仍可查看。历史默认展示最近 60 条，`AGENT_TRIO_HISTORY_LIMIT` 可调整显示条数。

服务只监听回环地址。两个命令可通过 `AGENT_TRIO_DASHBOARD_DIR` 共用另一个数据目录。`AGENT_TRIO_ENTRY` 可指定另一个已安装 skill 下的 `trio.mjs`。

## 角色与动作

舞台以原 CrossPet 立绘分层切换，搭配眨眼、角色身体的关键帧、状态道具和双向飞信。动作设计参照 CrossPet 1.4.2 的 [姿态切换](https://raw.githubusercontent.com/lokicorvus/crosspet/v1.4.2/app/web/index.html)与[状态特效](https://raw.githubusercontent.com/lokicorvus/crosspet/v1.4.2/app/web/effects.js)。

GPT 白龙、DeepSeek 大肥鱼和 Gemini 娘立绘取自 [CrossPet 1.4.2](https://github.com/lokicorvus/crosspet/releases/tag/v1.4.2)。角色素材采用 CC BY-NC-SA 4.0，各角色的原作者、设定来源及完整授权见 [CrossPet 角色授权与署名](assets/crosspet/LICENSE.md)。
