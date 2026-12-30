# Observatory

[教学模式与源码导读](docs/lucid.md) · 查看同一时刻的连续事件，区分仿真、只读影子和隔离复验。

## ORBIT 调度研究 · 0.5.0

从 [联合发行页](https://github.com/shouchengzhuang-cmyk/Observatory/releases/tag/v0.5.0) 获取实验包。解压到新目录，Windows 运行 `.\ORBIT.cmd demo`，Linux / WSL 运行 `bash orbit.sh demo`。工作台连接隔离 Mini 0.9.0 和 GPU Scheduler Lab 0.5.0，采集快照并生成第一组策略对比。策略变更需要人工批准。使用 `status` 检查，`stop` 停止。

[安装与恢复](docs/orbit.md) · [实验与答辩](docs/orbit-guide.md) · [架构和契约](docs/orbit-architecture.md)

## STORM 与 O6 · 0.4.0 / Mini AI Cloud 0.8.0 起提供

在同一屏上配置虚拟节点、注入故障、追踪单次请求、回放已记录的采样，再按相同负载比较策略。Mini 负责服务放置、Gateway 和租约。推理为本地仿真，PAI 样本提供作业需求与到达节奏。设备页可在启用采集器时回查已有设备采样。真实 GPU/NPU 未验证。

[进入演练和查看完整记录](docs/storm.md) · [交互、字段和回放规则](docs/storm-ui.md) · [Mini 服务端](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/blob/v0.8.0/docs/storm.md)

准备好两个仓库后，在 Windows 本目录运行 `.\Storm.cmd demo -Preset 09`。用 `.\Storm.cmd stop` 停止实验服务。

![STORM 实测延迟注入和路由事件](docs/storm-media/latency.png)

从 [Release](https://github.com/shouchengzhuang-cmyk/Observatory/releases/tag/v0.4.0) 获取联合包并核对 SHA-256。在新的 Windows 目录解压，运行 `.\SETUP.cmd`，再从包根运行 `.\STORM.cmd start`。停止用 `.\STORM.cmd stop`。初次安装需要 uv、Python 3.12 和依赖源或事先准备的完整缓存。

[联合安装、演示与回退](docs/final.md) · [设备证据与历史](docs/o6-devices.md) · [变更记录](CHANGELOG.md)

## 调度实验室与控制台

[Observatory CI](https://github.com/shouchengzhuang-cmyk/Observatory/actions/workflows/ci.yml) · [联合门禁和复验](docs/release.md#开发分支持续集成)

[0.3.1 历史验收](docs/release.md) · [系统架构](docs/architecture.md) · [性能数据](docs/benchmark.md) · [演示及答辩](docs/defense.md)

Mini-AI-Cloud 的 GPU 调度观察与实验工具。在控制面追踪一次实际调度，在实验室对同一组任务比较 Binpack、Spread 和 Fit。

[50 秒演示](docs/Convergence.mp4) · [联合启动](docs/launch.md) · [独立离线包](docs/observatory-offline.md) · [验收记录](docs/acceptance.md) · [演示与答辩](docs/observatory-demo.md)

![两个模拟 Worker 报告的节点预留与项目采样](docs/overview.png)

[链路录屏](docs/Trace.mp4) · [跨进程决策、租约恢复与 Gateway 验收](docs/trace.md)

## 本地模型推理

双击 **Start-CPU.cmd**，进入隔离演示 → Gateway → Real CPU。输入问题，按 Ctrl + Enter 发送。右侧的 Fake 探测按钮保留给回归测试。关闭用 **Stop-Convergence.cmd**。首次安装见[联合启动](docs/launch.md)。

[真实 CPU 推理录屏](docs/Real-CPU.mp4) · [第二阶段验收、风险与回退](docs/convergence-ii.md)

![本地 CPU 生成及关联请求](docs/cpu-stream.png)

## 从这里开始

已准备好本机环境时双击 **Start-Convergence.cmd**，浏览器进入 [Mini](http://127.0.0.1:8891/observatory/)。点击“进入隔离演示”。若首批已完成，点击“提交排队实验”。找到排队中的四卡任务，打开“决策证据”。切到“集群总览”看卡槽释放，或在任务页点“故障重试”查看生命周期和日志。结束时双击 **Stop-Convergence.cmd**。请勿向其他机器开放演示端口。

[实验室](http://127.0.0.1:8892/) 的 D 与 E 展示同一需求先验的收益与代价。右侧策略改为 Fit，选中末项，空格播放，左右方向键逐事件定位，点甘特图左上角缩放或聚焦。Ctrl+K 打开研究工具，编辑需求权重、运行固定种子基准或导入 [GPU Scheduler Lab 结果](docs/bridge.md)。独立 Windows 包只运行仿真，默认端口 8893。

![实验 D，Binpack 与 Fit 在第四秒的不同决策](docs/fit.png)

## 工程边界

|工作树|职责与复验入口|
|---|---|
|Observatory v0.4.0|React、独立 FastAPI、轨迹回放、同构仿真与 [指标定义](docs/observatory-engine.md)。[构建](docs/launch.md)生成带清单的单一前端包|
|Mini v0.8.0|原生挂载、API 权限、调度与 Worker。生产默认关闭。[接入说明](docs/observatory-live.md)|
|GPU Scheduler Lab，fdd3afa|独立异构研究引擎。文件交接，未修改主线。Mini X0 导出器来自独立分支 16fe012|

C0 稳定分支为 frozen/c0。O1 不再向 Mini 复制前端源码或套用 C0 补丁。Mini 不加载实验室 Python 包。Observatory 的实验引擎独立演进，Mini 原有模拟器保留，[差分检查](docs/baselines.md)防止基线静默漂移。两份代码仍需维护，变更基础规则时配对复算。

[控制面](docs/control.png) · [历史决策](docs/decision.png) · [资源释放](docs/release.png) · [批量基准](docs/benchmark.png) · [研究结果](docs/bridge.png)
