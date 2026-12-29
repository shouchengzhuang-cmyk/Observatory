# Observatory O1 · Windows 离线使用

## 课程展示

本版启动端口为 8893，C0 另用 8765。后续构建使用 --name 指定目录时，下面的目录名以实际解压路径为准。

1. 将完整的 `Observatory-O1` 文件夹放在本机磁盘，保留 `_internal`。压缩包应先解压。无需安装 Python、Node、数据库或 GPU 驱动。
2. 双击 `Start-Observatory.cmd`。健康检查通过后默认浏览器打开 [本机实验室](http://127.0.0.1:8893/)。再次双击可重开同一个实例。首次启动需等待数秒。
3. 修改任务参数、运行对照。所有调度计算在本机执行。实验结果标记为 Simulation，数据不写入实际集群。换设备或换端口前，先从界面导出实验文件。
4. 双击同一文件夹的 `Stop-Observatory.cmd` 停止服务。仅关闭网页会保留后台进程。停止后再移动目录或换版本。

仅绑定 127.0.0.1，默认端口 8893。启动器使用当前登录会话、安装目录与端口标识实例。停止时向该实例发送退出信号，不扫描或终止其他进程。若端口已有其他服务，请在包目录打开 PowerShell，按需换端口。

```powershell
$env:OBSERVATORY_PORT = '18893'
.\Start-Observatory.cmd
# 演示完成后，在同一终端执行
.\Stop-Observatory.cmd
```

浏览器未自动打开时，可手动输入对应本机地址。若脚本报告启动失败，在 `%LOCALAPPDATA%\Mini-AI-Cloud\Observatory\startup-8893.log` 查看最近一次启动错误，端口变更时替换文件名中的数字。缺少资源或安全软件隔离文件时，从可信原包重新解压并核验来源。保留原有防护设置。

## 从源码构建

在 Windows x64 工程根目录运行。开发构建使用锁定的 Python、前端依赖以及独立的打包工具，首次准备需要网络。打包器复用已验证的前端产物。

```powershell
uv sync --frozen
uv pip install --python .venv\Scripts\python.exe pyinstaller==6.22.3
Push-Location web\observatory
npm ci
npm run build
Pop-Location
.\.venv\Scripts\python.exe -m scripts.observatory_build
```

默认产物为 `dist\Observatory-O1`。构建脚本先在独立的 `build\desktop-*` 暂存目录运行冒烟测试。检查覆盖端口冲突、三次冷启动、重复启停、首页静态资源、仿真接口、轨迹与确定性。通过后才移动到交付目录。既有版本不会被覆盖。后续构建使用 `--name Observatory-O1-r2` 等新名称。回退时停止新版本，再运行上一个包的启动脚本。

开发环境可在前端构建后直接使用根目录的同名启动、停止脚本。单独复验已打包版本时可运行下列命令，脚本自动选择测试端口并设置 `OBSERVATORY_NO_BROWSER=1` 避免打开浏览器。

```powershell
.\.venv\Scripts\python.exe -m scripts.observatory_smoke dist\Observatory-O1
```

若需要前台调试，可执行 `.\.venv\Scripts\python.exe -m uvicorn observatory.app:app --host 127.0.0.1 --port 8893`。此时由该终端的 Ctrl+C 停止服务。离线包只启动实验室，已有 Workbench、GPU Showcase 和 Mini 控制面保持独立。
