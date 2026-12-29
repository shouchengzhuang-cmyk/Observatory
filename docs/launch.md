# Convergence · Windows 联合启动

多实例验收请按 [独立目录和端口](release.md) 设置 `CONVERGENCE_ISOLATED=1` 与专用 `CONVERGENCE_CPU_DIR`，使用 18891/18892。以下为普通模式。

## 本地 CPU 模式

本机已有配套资源时直接运行 `Start-CPU.cmd`。该命令显式开启 --cpu 模式，保留 Fake 探测和任务演示。若原先启动了仅 Fake 的实例，先运行 `Stop-Convergence.cmd`。两个入口共享端口和实例记录，同一时间只支持一个联合演示。已启动 CPU 模式时重复执行常规启动命令会复用该实例。关闭服务会结束本次模型进程，保留模型目录中的 project-id 与 traces.db。CPU 模式请仅用于可信、单用户、回环环境。不要转发端口。

从源码准备时，先按下方常规流程构建。以下 PowerShell 命令在 Convergence 目录运行，构建专用的锁定环境。首次下载模型和推理程序需要联网。运行阶段不需要外部 API。

```powershell
$env:UV_PROJECT_ENVIRONMENT = Join-Path $PWD 'build/mini-cpu-venv'
Push-Location ../Convergence-Mini
try {
    uv sync --locked
    if ($LASTEXITCODE) { throw 'Mini sync failed' }
    & "$env:UV_PROJECT_ENVIRONMENT/Scripts/python.exe" -m scripts.observatory_cpu_setup
    if ($LASTEXITCODE) { throw 'CPU setup failed' }
} finally {
    Pop-Location
    Remove-Item Env:UV_PROJECT_ENVIRONMENT
}
.\Start-CPU.cmd -NoBrowser
```

启动器优先使用 build/mini-cpu-venv，缺失时使用 Mini 工作树的 .venv。Mini 锁文件更新后重新同步实际使用的环境。模型默认位于 D:\Downloads\observatory-cpu，其他盘符请使用 Mini 的 scripts.observatory_cpu_setup 和 scripts.observatory_demo 的 --cpu-dir 选项。缺失模型时可继续使用 Fake，真实模式不会伪造输出。

## 打开展示环境

在 `Convergence` 根目录双击 `Start-Convergence.cmd`。启动器先检查本地实验室，再等控制面返回演示标记和就绪状态，随后自动打开 [Mini 控制面](http://127.0.0.1:8891/observatory/)。两个服务在后台运行，无需保留终端。重复启动复用已有的本地实例。

- **8891** 运行 Mini FastAPI、GlobalScheduler 和两个 WorkerService。任务使用 Fake Runtime，库存为示例容量，状态存储为进程内 SQLite 和 FakeRedis。启动时提交一批受控任务。首次请求流式或普通推理时，会增加一台零 GPU 的 CPU 服务节点和一个本机替身进程。停止联合实例时一并关闭。浏览器仅连接本机演示项目。请在可信的单用户设备使用，不转发端口。
- **8892** 是[独立仿真实验室](http://127.0.0.1:8892/)。运行 Binpack、Spread、Fit 的离散事件对照，不向 Mini 下发真实执行命令。
- **8765** 保留给原 C0。原有 `Start-Observatory.cmd` 与 `Stop-Observatory.cmd` 继续独立使用，课程版不受联合启停影响。

演示结束，双击 `Stop-Convergence.cmd`。关闭网页不会停止服务。控制面队列、日志和演示会话在退出后清空。需要后续复算的仿真实验请先从实验室导出。停止后再移动目录、重建资源或切换版本。

自动化验收可用以下命令，`-NoBrowser` 避免打开网页及错误时暂停。

```powershell
.\Start-Convergence.cmd -NoBrowser
Invoke-RestMethod http://127.0.0.1:8891/readyz
Invoke-RestMethod http://127.0.0.1:8892/lab/v1/health
.\Stop-Convergence.cmd -NoBrowser
```

## 首次准备或源码更新

两份配套源码需放在同一父目录下，分别命名为 `Convergence` 和 `Convergence-Mini`。两边都需要自己的 Windows Python 虚拟环境。准备阶段需要 uv、与各仓锁文件兼容的 Python、Node.js 24 和 npm。首次下载依赖需要网络。已准备好的启动器不安装依赖，也不会重建前端。

在 `Convergence` 根目录运行以下命令。两个服务共用同一份前端构建及其 `observatory.json` 文件摘要清单。

```powershell
uv sync --frozen
Push-Location ..\Convergence-Mini
uv sync --frozen
Pop-Location
npm --prefix web/observatory ci
npm --prefix web/observatory run build
```

## 排障和回退

|现象|处理|
|---|---|
|启动报告端口冲突|8891、8892 必须空闲或属于本目录的联合实例。启动器不会接管其他服务。确认占用程序后，用该程序自己的停止方式退出。|
|控制面没有就绪|检查 `build\convergence\mini.stderr.log` 和 `web\observatory\dist\observatory.json`。前端资源变动后停止两端，重新构建再启动。|
|实验室启动失败|检查 `%LOCALAPPDATA%\Mini-AI-Cloud\Observatory\startup-8892.log` 和本目录 `.venv`。|
|控制面停止等待超时|稍后再次执行停止命令。请保留 `build\convergence` 中的实例记录和信号文件直到进程退出。|

Mini 的启动记录只保存进程编号、创建时间和本次实例标识。退出时核对进程与创建时间，再写入该次启动的专属信号文件。实验室按目录和端口使用独立的 Windows 命名事件。停止脚本不按端口或进程名强杀程序。联合启动中途失败时，只回退本次新启动的服务。

若需要回到课程版，停止联合环境后运行原 C0 包的启动脚本即可。
