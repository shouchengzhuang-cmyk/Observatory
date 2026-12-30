# ORBIT 架构、策略机制与验收边界

## 联合架构

```mermaid
flowchart TB
    U[项目审核人] <--> O[Observatory 工作台 /orbit]
    O <--> A[同源 API /orbit/v1]
    A <--> H[项目快照与实验历史]
    A -->|冻结输入与种子| L[Lab 短生命周期进程]
    L -->|进度与 result/v2| A
    A --> R[逐场景约束与 Pareto 评价]
    R --> O
    A <-->|授权 HTTP 或隔离演示管道| M[Mini 项目 API]
    M <--> D[一致快照和策略版本]
    D --> S[全局调度器]
    S --> W[预留 / 租约 / 执行尝试 / Outbox]
    W --> M
    T[STORM 故障档案] -->|历史投影| H
    G[O6 设备历史] -->|同厂商资源投影| H
```

**ADR 1 · 三仓保持独立。** Mini 持有项目权限、策略版本和运行事实。Lab 使用独立的解释器、输入文件、进度消息和原子结果文件。Observatory 保存实验、解释差异、提供审核入口。每仓可以单独升级和回归。单机研究使用有界任务队列和短进程，可单独停止异常实验。常驻远端实验服务需要额外的身份、队列及运维，这里没有引入。

**ADR 2 · 两种联动协议。** 文件便于冻结和重放，但离线输入不能授予写权限。已运行的 Mini 走回环 HTTP 与每次认证。隔离演示用匿名管道，子进程在私有数据库中调用 Mini 的 ASGI 接口和批处理运行路径，临时认证材料留在进程内。Lab 进程使用精简环境，接收脱敏数据，无数据库连接、控制面密钥和变更接口。三个本地仓库均需来自可信发行物，进程级资源限制不能隔离任意恶意源码。

**ADR 3 · 保留独立策略实现。** 把 Mini 的单次资源过滤和排序与 Lab 精确模型逐例比对。Lab 原生算法支持更广泛的跨节点和队列行为。Observatory 内置模拟器保留面向教学的轻量同构实验，旧 `scripts/bridge_lab.py` 保留离线兼容。STORM 的请求选路、推理服务副本放置、Mini 的批任务落点分属不同决策层。

**ADR 4 · 版本与审计分开。** 定期清理的审计日志无法长期表示当前策略。Mini 的追加版本表按项目记录生效值、上一策略、操作者、请求号和实验关联，在同一事务写审计。该表随 `0019_scheduler_policy_revisions` 引入。策略存储不可读时停止相关决策。

## 证据流与时序

```mermaid
sequenceDiagram
    actor U as 审核人
    participant O as Observatory
    participant M as Mini
    participant L as Lab
    U->>O: 采集项目快照
    O->>M: 只读一致性查询
    M-->>O: v3 / 摘要 / 时间 / 版本 V
    O->>L: 冻结场景、策略与种子
    L-->>O: 进度、逐任务结果、场景摘要
    O-->>U: 硬约束、相对基线收益与代价
    U->>O: 记录基线、预演、影子
    O->>M: 演示重放或只读决策比较
    M-->>O: 运行证据、Diff 与影子落点
    U->>O: 核对版本和摘要，确认应用
    O->>M: 重读资源与队列，再提交预期 V 及请求号
    M-->>O: 项目锁下追加 V+1 或拒绝冲突
    U->>O: 复验或节点故障演练
    O->>M: 仅隔离模式重放相同批次
    M-->>O: 实际负载摘要、落点、耗时、恢复事件
    U->>O: 回滚并确认
    O->>M: 绑定当前实验与预期 V+1
    M-->>O: V+2 恢复原策略
    O-->>U: 再次验证并导出
```

从 `snapshot_id + digest` 追到 `experiment_id + input_digest`、每轮 `scenario_digest`、评价、变更请求、版本和 `workload_digest`。原始快照 ID 与工作台记录 ID 各自保留。工作台核验实验及评价摘要，按场景和种子配对比较，适用候选须是在线、无扰动、完整成功的精确映射。提交前再次核对集群、策略与排队输入。实际提交的并发边界是 Mini 中的项目版本锁。检查快照到新一轮调度之间仍可能有资源变化，调度器继续在自己的事务里校验实时准入条件。

## 版本兼容与能力

| 输入或模块 | 消费端与语义 | 策略变更 |
| --- | --- | --- |
| Mini 0.9.0 `mini-ai-cloud.gpu-scheduler-lab/v3` | Lab 0.5.0、Observatory 0.5.0，在线来源 `MINI` 或 `FAKE_RUNTIME` | 合格、非生产、global、Owner，须确认 |
| X0 v1 / v2 及离线 v3 | 旧版兼容导入，离线 v3 也会核对摘要 | 只读 |
| Lab 0.5.0 `gpu-scheduler-lab.result/v2` | 工作台按 manifest、摘要、每种子任务与租户计数校验 | 结果本身不提供权限 |
| O6 历史页、已完成的 `storm.1` | 叠加 v3 生成 `HISTORICAL`，保留基础快照和事件 | 只读 |
| Mini 0.8.0、Lab 0.4.1、Observatory 0.4.0 | 旧版独立模式和历史文件，缺少新版完整写入链 | 不启用 ORBIT 写入 |

采集在 PostgreSQL 使用只读可重复读事务。其他项目的任务和身份不导出，资源总预留会影响剩余量。主机、任务、设备、标签使用局部别名。任务超时预算与估时分列。没有可靠时长时 Mini 标注 60 秒估计。已运行任务占用保留至模拟结束，已排队任务统一从起点就绪。`queued_at` 和 `aging_interval_seconds` 可用于优先级老化，最高 100。用户应同时阅读 `quality.missing`、`filtered` 和 `approximations`。

| 算法 | 计算内容 | 能否应用 |
| --- | --- | --- |
| `mini-spread` | 在可行 Worker 中优先较低的放置后主导资源占比，再考虑纯 CPU 作业占用带卡节点的代价和在跑任务数 | 映射 `spread` |
| `mini-binpack` | 优先让纯 CPU 作业避开带卡节点，再偏好较高的主导资源占比、CPU 占比和内存占比 | 映射 `binpack` |
| Lab 原生 `binpack`、`spread`、`fifo`、`topology` | 原生设备与队列模型，可有跨节点分配 | 仿真 |
| Backfill、Reservation、抢占、Reclaim、份额、Elastic Gang、Dynamic Fleet | 由场景目录与引擎开放，对应队列、资源或事件语义 | 仿真 |
| 内置 Fit、STORM 请求选路、Kubernetes 设备准入 | 教学对比、推理流量或独立准入 | 不在此变更范围内 |

主导资源占比取 CPU、内存、卡数三者最大值。两种 Mini 策略都先校验 Worker 在线、并发、资源、运行时、标签、污点、设备模型、显存和健康。设备按空闲显存、总量、设备标识排序，Worker 以标识破同分。实际 Mini 的 NVIDIA 单机放置限制仍有效。异构 NPU 研究和遥测不扩展当前批任务的可执行设备集合。影子决策不会累计上一个影子任务的预留。单步一致不保证整段性能曲线相同。

## 故障与恢复

写事务中重验身份、成员资格和版本。同一项目请求号原样重试返回历史结果，内容冲突或旧版本写入返回冲突。策略变更只影响后续符合条件的决策。Worker 租约、执行代次校验、预留、Outbox、Reconciliation 和任务终态沿用 Mini 路径。演示内同项目运行及故障复验会与回滚串行，防止同一批跨策略。

Lab 在 Windows 通过 Job Object、Linux 通过进程地址空间限制使用 2 GiB 上限。在实验完成前取消或超时会停止对应子进程。记录有输入和结果摘要，未完成实验在重启时标出中断。Lab 故障时仍可按当前项目版本向 Mini 申请回滚。回滚冲突需重新读取当前版本。工作台离线时按 [Mini 原生契约](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/blob/v0.9.0/docs/orbit.md) 使用获授权的接口。数据库结构与策略回滚的区别见 [安装指南](orbit.md)。

## 核心源码索引

| 仓库 | 入口 |
| --- | --- |
| Mini | `api/services/orbit_snapshot.py`、`api/routes/orbit.py`、`api/schemas/orbit.py` 负责快照、鉴权与请求。`repositories/scheduler_policy.py`、`scheduler/global_scheduler.py`、`scheduler/policies.py` 负责版本及调度。`scripts/orbit_demo.py`、`scripts/orbit_runtime.py` 负责隔离运行。 |
| Lab | `gpu_scheduler_lab/orbit/snapshots.py`、`placement.py`、`batch.py` 处理 v3。`sources.py`、`native.py`、`timeline.py`、`results.py` 管理原生场景、时间线和指标。`contracts/` 存放公开 Schema。 |
| Observatory | `observatory/orbit_api.py`、`orbit_store.py`、`orbit_process.py` 管理接口、记录与进程。`orbit_history.py`、`orbit_rating.py`、`orbit_control.py`、`orbit_report.py` 处理投影、评价、审核和导出。`web/observatory/src/orbit/` 提供工作台。 |
| 验收 | `scripts/orbit_differential.py`、`orbit_connected_check.py` 用 Mini 开发环境。`scripts/orbit_benchmark.py` 用 Observatory 环境。`web/observatory/orbit/workbench.spec.ts` 走真实浏览器。`.github/workflows/ci.yml` 固定同伴仓库版本。 |

## 后续物理设备验收清单

独立授权后，在新的测试项目分别执行 NVIDIA 与 Ascend 适用路径。保留原始采样与命令版本，空值要保留，设备不支持的项目注明原因。

Mini 的 `scripts/nvidia_runtime_acceptance.py` 和 `scripts/ascend_runtime_acceptance.py` 分别提供两类硬件检查。在已授权的目标主机按对应脚本运行 `diagnose --require-hardware`，检查硬件可见性。再按镜像、模型和实际执行后端运行对应的 `accept`，凭据通过 `--api-key-env` 指定的环境变量提供。诊断只能说明设备可见，服务请求成功也不能单独证明批任务放置正确。需与下列项目一起核对。

1. 记录节点、操作系统、运行时、驱动、卡型、拓扑、显存、依赖版本与项目权限。核实节点时间和采集时间的一致性，禁用 Fake，确认快照没有模拟设备。
2. 对照厂商工具和 O6 的 NVML 或 DCMI 数据，校验设备身份、总量、空闲显存、利用率、健康状态、采样时间及历史分页。重启采集端检查连续性、断样和过期处理。
3. 对照 Mini 的库存、预留、实际占用与可调度额度。对每种受支持的执行后端先做只读影子。对不支持的 NPU 放置明确记录拒绝，不让 NVIDIA 选择器接管。
4. 在资源配额和停止条件已批准的环境按同一负载、镜像、数据、种子重复运行基线和候选，记录版本、尝试、租约、真实设备标识、监测窗口和成本。分别对照等待、JCT、吞吐、SLA、显存及任务失败率。
5. 在允许的隔离范围模拟节点不可用，验证旧执行代次失效、资源回收、重试、回滚与恢复。核查无遗留任务、租约、设备进程及实例费用。
6. 仅对有独立硬件证据的批次标记 REAL_GPU 或 REAL_NPU，分别保留真实与预测差异。当前发行包未执行物理设备验收。
