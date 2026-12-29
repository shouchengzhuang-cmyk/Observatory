# Mini v2 到 GPU Scheduler Lab 的离线对照

此工具只读取已发布的测试夹具，用独立 Lab 引擎生成 Observatory 可读取的策略结果。全程不需要密钥、运行中的 Mini、业务数据库或真实硬件。

## 运行

从 Convergence 根目录执行。脚本复用相邻仓库已有的 Python 虚拟环境，不安装依赖。默认路径适用于当前工作区。

```powershell
.\.venv\Scripts\python.exe -B scripts/bridge_lab.py
.\.venv\Scripts\python.exe -B scripts/bridge_lab.py --golden
```

|入口|来源及经过的实际代码|
|---|---|
|默认|相邻 `Mini-AI-Cloud-Codex/x0-mini-v2-producer` 中 `tests/unit/test_scheduler_lab_export.py` 的单元夹具。调用该分支真实 `core.scheduler_lab_export.build_v2_export`，写入实际 Git HEAD 作为生产者标识。当前 Mini 主线 9ef5dbf 尚无这个导出器。|
|`--golden`|相邻 `Convergence-Lab/tests/fixtures/mini_ai_cloud/v2-golden.json`。这份 Mini v2 兼容样例包含 NVIDIA GPU、华为昇腾 NPU 和显式厂商约束，直接从消费端导入开始。|

每次运行创建一个新的 `build/bridge/x0-*` 或 `build/bridge/golden-*` 目录。保留源 `mini-v2.json`、标准化 `scenario.yaml`、原生 `scenario-compare.json` 和 Lab 输出的 CSV。两个入口都通过相邻 Convergence-Lab 的 `import-mini-ai-cloud` 命令导入，再对同一情境调用 `compare --schedulers binpack,spread --no-charts`。

在实验室进入 **研究 → GPU Scheduler Lab → 选择本地 JSON**，选择终端末行所指的 **scenario-compare.json**。工具栏的普通实验导入只接受内置模拟器的实验包。这里的 Lab 文件保留 `gpu-scheduler-lab.result/v1`、`SIMULATED`、限制说明、作业结果、指标和轨迹。本地查看不会重新调度 Mini 任务。

## 如何解释结果

实际验证版本为 Mini X0 `16fe012` 与 GPU Scheduler Lab `fdd3afa`。默认夹具为 1 节点 1 任务，Binpack 和 Spread 的模拟利用率均为 1.000。双厂商夹具为 2 节点 2 任务，模拟利用率均为 0.875。四次调度的平均等待均为 0。样例只验证数据传递和策略执行，不能据此判断策略优劣。

X0 夹具的 300 秒时长来自 `timeout_seconds` 配置，不能当成实际运行时长。导出器拒绝 Fake GPU，因此在线演示里的 Fake Runtime 资源不会直接进入此工具。跨仓实际业务快照、物理设备性能以及生产级并发仍需另行验证。
