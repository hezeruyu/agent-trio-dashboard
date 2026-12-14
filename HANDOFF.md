# 换机验收与开发交接 · 2026-12-14

## 第一次在家里运行

准备 Windows x64、Node.js 24+ x64、Git for Windows。使用有权访问私有看板仓库的 GitHub 账号，在可写的开发目录打开 PowerShell。

```powershell
git clone https://github.com/hezeruyu/agent-trio-dashboard.git
cd agent-trio-dashboard
.\Setup-All.cmd
```

输入 **Y**。安装器会把配套的公开 Skill 放到旁边的 `agent-trio`，核对源文件指纹、同步三端并打开只读窗口。安装不需要管理员权限，不会发起真实派单。若从网页下载 ZIP，请完整解压后再双击。网络不通时可手动解压 [配套 Skill](https://github.com/hezeruyu/agent-trio/archive/55c6a1d471fa6af405f47263054234584c09b105.zip)，把文件夹命名为同级的 `agent-trio`。

安装后重启已打开的宿主并新建对话。无需另外安装 CrossPet。手动打开用 `Open-Dashboard.cmd`。原生窗口首次构建需要 .NET Framework 4.8、WebView2 Runtime 和 NuGet 网络。若 SDK 下载失败后打开了 Edge，恢复网络后再运行 `Setup-All.cmd` 即可重试原生安装。

## 验收顺序

在看板仓库目录运行以下命令，无需调用付费模型。

```powershell
node ..\agent-trio\tools\setup.mjs verify
node ..\agent-trio\tools\setup.mjs check
node tools/window.mjs status
```

- 三端文件应一致，且没有正在写入的宿主。客户端分开检查，缺一端不会妨碍另外两端。Codex 要完成登录，ZCode 要启用可用模型，Antigravity 要能运行 [官方 agy CLI](https://antigravity.google/docs/getting-started/)。客户端检查不能保证额度或模型权限。
- `autoOpen` 与 `monitor` 应为 true。原生窗的 `native` 为 true，Edge 模式为 false。空闲时看三位角色，试一下摸头、右键互动和迷你窗展开。运行 `node tools/start.mjs` 选择 2 可以用模拟客户端走一遍交接。
- **可选实测，会用模型额度。** 在 Codex 新对话里输入「用 agent-trio 从 Codex 派给 ZCode，使用本机已启用的 DeepSeek，权限 plan，禁止使用工具，只回复『收到』」。核对自动展开、模型与宿主名牌、执行、回报、历史记录及回到三人待机。极短任务在窗口就绪前已结束时只会定位回执，不补播旧动画。

## 本机配置和开发约定

- Codex 用 GPT-6.3 Astra / high。Antigravity 新任务用 `gemini-pro-orchestrator-neon`，省略 `--reasoning`，不自动换 Carbon。
- ZCode 的个人选择是青瓷，日常用 DeepSeek V4.1 Flash / high，前端用 MiniMax-M4 / max，复杂执行用 Kimi K3.1 Pro / max。新电脑默认沿用本机启用顺序。需要固定默认项时按 [Skill 的个人路由说明](https://github.com/hezeruyu/agent-trio#个人路由) 设置本机供应商和模型。保留本机账号、登录和配置，不把个人目录、日志、截图、历史或凭据提交到 Git。
- 本次交付时两个仓库的 `main` 和 `codex/windows-studio` 分别对齐。继续开发建议先在各自仓库执行 `git status -sb` 和 `git pull --ff-only`，再从最新 main 建 `codex/...` 分支。若此前通过 ZIP 安装，继续开发请在新的父目录用 Git 克隆两个仓库。
- 改 Skill 后在其仓库用 `node tools/setup.mjs quick` 同步三端。遇到本机改动先核对，避免覆盖。改看板后从托盘退出，再用 `Open-Dashboard.cmd` 更新。联合安装器只接受校验通过的配套源码，开发中的两个仓库可以分别安装。
- 发布新配套版本时先推公开 Skill，检查 `tools/paired-skill.mjs` 覆盖所有安装及执行依赖，再从看板目录用 `node tools/paired-skill.mjs ../agent-trio` 获取指纹。同时更新该文件的 `revision` 和 `expected` 及本文下载链接。不要为通过安装而跳过校验。

### 回归测试

从看板目录运行。完整联测使用同级 Skill，测试客户端为模拟程序。

```powershell
$env:TRIO_TEST_ENTRY = (Resolve-Path ..\agent-trio\scripts\trio.mjs).Path
node --test "tests/*.test.mjs"
Push-Location ..\agent-trio
try { node --test "tests/*.test.mjs" } finally { Pop-Location }
```

### 下次优先复查

1. 在另一台 Windows 电脑确认首次派单、不同缩放比例下的玻璃效果和 WebView2 从迷你窗展开时的首帧。此前 Kimi 场景曾观察到首帧局部空白，尚待确认是否能稳定复现。
2. 保留轻微高低差、名牌铃铛和统一后的角色视觉身高。提示互动只在本地播放。验收 Kimi、MiniMax 时分别核对实际模型与 ZCode 宿主。历史只查记录，动画由实时事件驱动。
3. 主要入口是 `src/stage.js`（任务舞台）、`src/identity.js`（模型与宿主）、`src/company.js`（待机）、`src/office.js` 和 `src/office.css`（角色互动）、`tools/wake.mjs`（唤起）、`native/Companion.cs`（原生窗口）。
