# Convergence II · CPU 联合版 0.3.1

此页保留历史命令和测试基线。[当前版本与验证入口](final.md)。

[一页简介、技术总结与答辩](defense.md) · [架构与八张技术图](architecture.md) · [性能与原始数据](benchmark.md) · [实机录像](Real-CPU.mp4) · [截图](cpu-stream.png) · [Mini 的调度、安全、恢复与部署](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/blob/v0.7.1/docs/convergence-release.md)

## 版本与兼容性

0.3.1 在编辑器首帧同步设置焦点，防止快速输入误改节点数。联合 CI 固定到 Mini 0.7.1 的 main 合并提交。旧标签 `convergence-ii/v0.3.0` 和 `convergence-ii/v0.7.0` 仅供回退。下表与基准保留封版时的历史实测。

配套 Mini 0.7.1。保留原 Workbench、独立 C0 实验室和 [O1 基线](baselines.md)。[前期报告](convergence-ii.md)、[Trace 阶段](trace.md) 和 [早期验收](acceptance.md) 的数字仅适用于当时版本。本轮新增隔离端口与模型目录约束、Windows 子进程回收、SQLite 并发初始化保护、依赖安全修复及断网、异常退出、隔离事件验证。无需手工修改既有数据库。

## 从空目录运行

Windows PowerShell，需要 Git、uv、Node 与 npm。首次安装依赖、模型和 llama.cpp 需网络及足够磁盘。请用空的专用目录，下面的模型下载路径与常用演示环境分离。

```powershell
git clone --branch v0.7.1 https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud.git Convergence-Mini
git clone --branch v0.3.1 https://github.com/shouchengzhuang-cmyk/Observatory.git Convergence
$env:CONVERGENCE_ISOLATED = '1'
$env:CONVERGENCE_CPU_DIR = Join-Path $PWD 'model'
Set-Location Convergence-Mini
uv sync --locked
.\.venv\Scripts\python.exe -m scripts.observatory_cpu_setup --cpu-dir $env:CONVERGENCE_CPU_DIR
Set-Location ../Convergence
uv sync --locked
Push-Location web/observatory
npm ci
npm run build
Pop-Location
.\Start-CPU.cmd -NoBrowser
```

打开 http://127.0.0.1:18891/observatory/，实验室在 http://127.0.0.1:18892/ 。同一终端在 Convergence 目录执行 `.\Stop-Convergence.cmd -NoBrowser`，再次执行启动命令即可复用模型与历史。另开终端需重新设置两个变量。日常端口和常规路径见 [联合启动](launch.md)。不接公网，演示控制面包含本机管理接口，勿反向代理。

升级优先新建同样目录，停掉本次实例再切换。回退用独立目录检出 Mini `e34f1c2` 和 Observatory `1783f54`，重新同步各自锁文件和前端构建，旧启动器使用 8891/8892，必须确认端口空闲且与原环境分开。不要把新归档直接交给旧版。卸载前先停止，保留模型、项目 ID 和历史库备份。

## 测试矩阵

|环境与命令|本轮实测|
|---|---|
|Mini，Linux 本地 Docker，`bash scripts/test_live_isolated.sh -q -rs`|1159 通过，比前轮多 1 个并发归档回归。跳过独立 Kind 用例 1，TestClient 弃用警告 1|
|空白 Kind 环境，`make kind-serving-up`、`make test-kind-serving`、`make kind-serving-down`|单独 1 通过，78.69 秒。此次使用独立名称、固定节点、本次预构建镜像，已清理|
|Mini，`uv run ruff check .`、`uv run ruff format --check .`、`uv run mypy .`|通过。隔离 PostgreSQL、Redis、AOF、分区、进程故障和 Helm 见 Mini 联合记录|
|Observatory 根目录 `uv run --locked pytest -q`|80 通过|
|web/observatory，`npm run test:unit` 和 `npm run build`|5 通过，TypeScript 与正式构建通过|
|专用实例，设置 `$env:OBS_URL='http://127.0.0.1:18892/'`，`npm test`|20 通过，含 1366、1920 与 125% 视口|
|联合实例 `npx --no-install playwright test --config joint --workers=1`，CPU 实例 `npx --no-install playwright test --config cpu`|2 + 1 通过。Node 提示 FORCE_COLOR 覆盖 NO_COLOR|
|Mini 的 `uv run python -m scripts.observatory_cpu_check --cpu-dir $env:CONVERGENCE_CPU_DIR --samples 10`|专用目录，超时 503、SSE 取消、模型崩溃、API 异常退出、重启历史及活跃计数回零|
|依赖检查 `uv audit --locked` 和前端 `npm audit`|Observatory Python 33 项与 npm 未报告已知风险。仓库 Dependabot API 返回 403，未更改设置。封版标签生成时尚未配置工作流|

首次浏览器验收需可用的 Playwright Chromium。运行前检查 18891/18892 空闲，勿连接已有服务。CI 结果按 GitHub 对应提交查阅。本地包审计不能替代服务器端告警。

## 开发分支持续集成

[工作流](../.github/workflows/ci.yml) 在 push 和 PR 上运行。Ubuntu 检查两份锁文件、Python 单测、uv 与 npm 审计、前端单测及 TypeScript 正式构建。Windows Server 2025 从固定 SHA 检出 Mini，检查两仓算法一致性与 Windows 证据目录权限，再用独立端口运行 Fake 联合测试和实验室浏览器测试。失败时保留截图三天。CI 不下载模型，不验证 CPU 推理或 GPU。

编辑器在 Windows Server 和桌面上的文字栅格化不同。仅 Server 作业设定 `OBS_EDITOR_SNAPSHOT=windows-2025`，两者共享主界面基线和 0.002 差异阈值。出现变化时检查 actual、expected 和 diff，禁止自动覆盖基线。

Mini PR 更新后先核对固定 SHA，再更新工作流并重跑联合测试。封版标签仍对应原始组合。后续开发分支修复了 Windows 管理员会话中新建证据目录的属主问题。若仍有目录被拒，请核对属主与 ACL，不要放宽权限。

## 排错与边界

- 端口占用时启动器拒绝接管。核对实例目录与环境变量，勿结束不明 PID。缺少 dist 时回到前端重新构建。
- CPU 启动失败先核对模型目录与校验值。首 token 超时应查看 Gateway 的 `first_token_timeout`，确认模型状态后重启。SSE 取消可见，普通 JSON 断开不保证立即停算。
- 同一项目没有旧记录时核实 project-id 与 traces.db 是否匹配。历史只展示成功落库的数据。调度证据缺失先查项目权限、Redis 连通性、队列与 TTL，不能据此判断调度失败。
- 实验室是仿真，联合任务使用 Fake GPU，推理由本机 CPU 真实执行。单节点 Kind 结果不能代表物理多机。O6 等待另行授权，需准备真实设备、驱动插件、卡号绑定、显存与故障回收、模型适配和负载方案。

## 贡献与交接

Mini 原有调度、资源租约、消息和网关提供执行路径。Observatory 负责实验对照与运行证据呈现。本轮花明负责集成、故障注入、代码审查、实测与发布，柳媚提供 Windows Job 模块、图与答辩稿，并独立审查隔离边界。展示者应亲自复现一次争抢、一次丢证和一次 CPU 取消，按 [源码索引和追问](defense.md) 解释数据来源、事务边界与实验局限。
