# Convergence II · 展示与答辩手册

## 一页项目介绍

### 定位与核心问题

Convergence II（由控制面 **Mini** 与跨进程可观测台 **Observatory** 组成）是一套面向 AI 任务调度与在线推理的轻量级控制面及观测系统。项目围绕“分布式调度与推理链路中**状态一致性如何保障、跨进程故障如何可证、观测如何不拖垮主链路**”三个工程问题展开，完成了从安全基线治理（S0）、跨进程调度证据（O2+）、真实进程故障恢复（O3+）、网关追踪独立归档（O4+）到本机真实 CPU 推理闭环（O5）的端到端验证。**O6（真实 GPU 验证）当前明确延期/暂缓**，不在本次交付宣称范围内。

### 系统架构与职责分工

- **控制面与调度层（Mini）**：负责项目权限、配额与预留、全局调度决策、服务调谐与扩缩容、Outbox 强一致事件派发、Reaper 租约回收及用量账目登记；底层可对接 Kubernetes 与不同任务/推理运行时。
- **推理网关（Gateway）**：统一承接 `/v1/chat/completions` 与 `/v1/completions`，执行鉴权、选路、副本计数获取、流式/普通转发、代次校验释放与用量记录，响应头透传服务端 `x-observatory-request-id`。
- **旁路观测层（Observatory）**：通过 Redis 限时收集调度候选快照，通过独立数据库（PostgreSQL / SQLite，`observatory_trace_v1` 表）异步合批归档网关请求时间线，前端支持实时采样、历史归档检索、流式/普通对照与 0.5–4× 速回放（以 6 秒为基准等比例映射）。

### 实测成果与验证边界

| 阶段 | 核心实测结果 | 明确边界与限制 |
|---|---|---|
| **S0 安全治理** | `uv.lock` 可修复严重 1 / 高危 13 降至 0；Debian 基线严重 3 / 高危 27 降至 0；Helm 配置静态双向拒绝策略并移除冗余 Service 管理权限 | Kind 已验证指定策略授权与跨 Pod、跨命名空间 TCP 及 DNS |
| **O2+ 调度证据** | 双调度进程竞争 6 次放置、3 次冲突；双 API 进程及重启 AOF Redis 后新 API 进程均稳定读到 9 条；暂停 Redis 1800 ms 时调度照常完成（146.55 ms），快照缺失，后续恢复 | 同机 Docker 内网 + 测试主体注入，无物理多机验证；Redis 快照全局限量 256 条 / 900 秒 |
| **O3+ 进程恢复** | `SIGKILL` 与 `SIGSTOP`/`SIGCONT` 双场景实测：并发 Reaper 仅触发 1 次恢复（`recovery_count=1`、`retry_count=0`）；每组 5 条 Outbox、6 次 Redis 投递、2 份独立执行账目、2 条 GPU 绑定全释放；旧进程续租与写回均被拒绝 | 同容器多 Linux 进程 + Fake Runtime 单卡任务，未切断物理网络 |
| **O4+ 网关归档** | 双写进程退出后，双新读进程各读回 16 条 PostgreSQL 追踪；30 次串行同机 ASGI 基准（关闭 / 内存 / SQL 归档）：中位 36.72 / 45.45 / 38.25 ms，P95 50.68 / 66.32 / 55.40 ms | 异步入队（25 ms 合批、64 条/批、队列 512 丢旧），崩溃可能留未收尾记录 |
| **O5 CPU 推理** | Windows 11（i5-13500H）本地运行 `llama.cpp` b13792 + `Qwen2.5-0.5B-Instruct` Q4_K_M；前期锁定环境自检（96 token 上限）：普通 829.69 ms（31.34 token/s），SSE 首文本 182.52 ms / 总计 837.98 ms（39.38 token/s）；取消断开、杀进程重启、4 条历史回读与 `active_requests` 归零均通过 | 追加验证真实模型超时和异常退出回收成功，普通 JSON 取消不保证立即停算；**O6 GPU 暂缓** |
| **全量回归** | Mini 全量 `1159` 通过、`1` 跳过（独立 Kind 真实服务生命周期用例另跑 `1` 通过，78.69 秒）；Observatory Python `80`、前端模型 `5`、常规 Playwright `20` 通过 | 开发分支验收不等于生产发布 |

---

[观看 CPU 实机录像](Real-CPU.mp4) · [查看联动截图](cpu-stream.png) · [运行准备](launch.md) · [原始实验与测量范围](benchmark.md)

## 分时展示与答辩脚本

### 3 分钟快讲版（电梯汇报 / 初审）

- **0:00–0:30｜项目背景与定位**：介绍 Convergence II 是面向 AI 推理与任务调度的轻量控制面（Mini）与跨进程观测台（Observatory）。强调目标不是重写 K8s，而是在 K8s 之上补齐 AI 配额预留、执行防脑裂、推理网关追踪与可解释调度证据，并在本地完成真实 CPU 模型推理闭环（O6 GPU 明确延期）。
- **0:30–1:15｜一致性与容错主线（O2+ / O3+）**：展示双调度进程争抢与真实进程故障演练。说明数据库 `PlacementAttempt` 与业务 Outbox 承担强一致核心，Redis 仅承载限时诊断快照（暂停 Redis 1800 ms 调度不中断）。在 `SIGKILL` 与 `SIGSTOP` 冻结场景下，并发 Reaper 仅触发一次恢复，旧 Worker 恢复后因租约与执行代次校验被直接拒写（`renew=False`、`finish=False`），重复投递消息也不会导致重复计费。
- **1:15–2:15｜真实 CPU 推理与跨进程观测（O4+ / O5）**：配合 48 秒实机录屏与对照图，说明如何在隔离演示中运行真实 `Qwen2.5-0.5B-Instruct`（`llama.cpp`）。展示流式与普通请求的阶段对比（`authenticated` → `route_selected` → `first_token_ms` → `release` → `usage`），说明异步合批归档如何将观测故障与推理主链路解耦，并在 API 重启后查回同项目历史请求。
- **2:15–3:00｜工程反思与边界声明**：点出两个最能体现工程深度的细节：一是用 Python GC 回调和双独立进程 AB/BA 轮换，定位了“开启快照导致 P95 翻倍”的测量假象（历史配对测试 P95 差值 +3.15 ms）；二是坦诚列出生产差距（物理多机时钟/分区、生产 CNI 复验、租户级快照配额、O6 GPU 暂缓），收尾进入提问。

### 10 分钟完整答辩版（深度评审）

- **0:00–1:00｜问题定义与架构总览**：交代背景、组件边界（Mini 控制面、Gateway、Worker、Observatory）及设计原则——**核心状态强一致、旁路观测可降级、验证手段分层次**。明确展示 S0 安全治理成果（依赖与镜像高危/严重清零、隔离测试补丁 `128040b` 修复隐式默认连接）。
- **1:00–3:00｜调度竞争与可解释证据（O2+）**：拆解两级调度与双调度器并发争抢（6 次放置、3 次冲突）。重点讲清“为什么不把大快照塞进业务 Outbox 事务”，以及 Redis Lua 原子写入、`NX` 去重与全局 256 条 / 900 秒淘汰机制。展示暂停 Redis 1800 ms 时调度照常完成（146.55 ms）的实测证据。
- **3:00–4:30｜性能归因案例：P95 翻倍的定位与复测**：完整复盘基准测试事故——初测 P95 从 400.56 ms 飙到 769.13 ms，通过 GC 回调发现共享解释器把 Gen2 垃圾回收集中算到开启组；改为双独立解释器 + AB/BA 交替轮换后，四轮均未复现翻倍，前期镜像 `b93c961` P95 仅差 +3.15 ms（60.85 vs 64.00 ms），顺带优化了会话监听器复用与事务结束清理。
- **4:30–6:30｜进程故障、Fencing 与计费去重（O3+）**：结合 `kill` 与 `pause` 两组真实进程信号演练，走查完整状态机：Worker 冻结 → 心跳停滞 → 租约自然过期 → 双 Reaper 并发仅回收一次 → 双 OutboxDispatcher 并发重投 → `replacement` 接管 → 旧进程 `SIGCONT` 恢复后续租与写回均被拒。重点解释 5 条 Outbox、6 次 Redis 投递与“仅按两次不同执行 ID 各计 1 份账目”的去重闭环。
- **6:30–8:30｜网关追踪归档与真实 CPU 推理演示（O4+ / O5）**：演示或结合截图讲解 `observatory_trace_v1` 独立旁路库设计（25 ms 合批、每批 64、队列 512 丢旧、单项目 10000 条 / 7 天 TTL、终态优先防乱序覆盖）。展示最终锁定环境下的真实 CPU 推理样本（普通 829.69 ms / 流式首文本 182.52 ms）、首文本后取消 `client_disconnect`、杀进程自恢复与 API 重启读回历史。
- **8:30–10:00｜验证边界、生产差距与后续路线**：严格区分“模拟/注入”与“真实进程/Kind/CPU 实测”；对照清单说明离生产上线的差距（物理多机、生产 CNI 复验、Redis 租户隔离、归档背压、长请求中断与跨平台进程回收、O6 GPU 暂缓），概述后续接入 NVIDIA / 昇腾硬件的前置改造与个人进阶重点。

---

## 核心答辩 12 问

### 1. 已有 K8s，为何还要自研这套控制面？

- **短答**：Mini 不是替代 K8s 做底层容器编排，而是构建在 K8s 之上的 AI 业务控制面，解决 K8s 原生不具备的多租户配额预留、任务/推理统一准入、执行代次防重、推理网关路由计量及可回放调度证据问题。
- **深入**：K8s 擅长 Pod 调度与节点生命周期管理，但对 AI 场景的业务语义感知不足：例如项目级配额预留与回滚、推理请求级的 `first_token_ms` 与流式断连追踪、以服务端 `request_id` 关联的用量结算、以及面向排障的候选打分/拒绝理由快照。本项目中 K8s 作为底层运行时之一被集成（独立 Kind 用例在 78.69 秒内验证了真实 K8s 服务生命周期），而控制面将策略、准入、计量与可观测性收口，便于未来跨 Docker、K8s 与不同推理引擎统一治理。
- **Mini 源码**：`api/services/control_plane.py`、`api/services/service_reconciler.py`、`api/services/kubernetes_replica_runtime.py`、`worker/kubernetes_runtime.py`、`worker/kubernetes_serving_runtime.py`、`scheduler/global_scheduler.py`、`api/services/gateway.py`。

### 2. 两级调度是如何分工的？

- **短答**：上层全局调度负责跨节点的准入校验、配额预留、策略打分与任务/服务放置；下层服务调谐与网关路由负责副本生命周期维护、在线请求选路与副本并发计数获取，Worker 层负责本地运行时执行。
- **深入**：全局调度器（`GlobalScheduler`）在事务内评估候选节点、按策略排序并记录拒绝理由，完成资源与 GPU 绑定；面向在线推理服务时，由 `service_reconciler` 与 `autoscaler` 维护服务副本与健康状态，请求进入网关后，网关在选路事务内同时完成 `route_selected` 与 `replica_acquired`（绑定当前服务、副本及并发槽位），支持上游失败时的多轮 fallback；最终具体计算下沉到 Worker 执行器或对应推理运行时（如 Fake / Docker / K8s / vLLM / 演示 CPU 子进程）。两级分工避免了高频推理请求穿透到全局节点调度器。
- **Mini 源码**：`scheduler/global_scheduler.py`、`scheduler/admission.py`、`scheduler/policies.py`、`scheduler/scheduler.py`、`scheduler/serving.py`、`api/services/service_reconciler.py`、`api/services/autoscaler.py`、`api/services/gateway.py`、`repositories/gateway_routing.py`、`worker/executor.py`。

### 3. 多个调度器或回收器并发争抢时如何保证正确性？

- **短答**：以关系型数据库事务与持久化状态为唯一仲裁源，允许并发竞争但只允许一个胜出者提交放置或回收，冲突方失败退出且不破坏状态。
- **深入**：在 O2+ 演练中，两个独立调度进程同时争抢 6 个任务，实测产生 6 次成功放置与 3 次冲突，所有尝试结论与冲突归属均落盘在数据库 `PlacementAttempt` 中；竞争输家可以保留自己当时的候选评分快照作为诊断参考，但不能覆盖真实归属。在 O3+ 演练中，两个 Reaper 并发扫描同一过期任务，合计仅触发 1 次回收（二次扫描回收数为 0），`recovery_count=1`、`retry_count=0`，确保故障恢复幂等。
- **Mini 源码**：`scheduler/global_scheduler.py`、`repositories/scheduling.py`、`repositories/tasks.py`、`repositories/reservations.py`、`repositories/quotas.py`、`api/services/reaper.py`。

### 4. Lease 与 Fencing 机制是如何设计的？

- **短答**：通过带截止时间的租约（Lease）与心跳续租判定存活，再通过单调变化的执行标识/代次（Fencing Token）校验每一次状态变更和资源释放。
- **深入**：任务执行侧，Worker 持有当前执行 ID 与租约截止时间，运行中周期性更新心跳与续租；一旦进程异常退出或冻结，心跳停滞且租约在数据库中自然过期，Reaper 扫描后撤销旧租约（`lease_revoked`）并将任务重新入队生成新执行 ID。网关推理侧同样具备代次防护：请求结束释放副本活跃计数时，会校验代次或执行标识，若校验未通过则标记 `fence_rejected` 且不修改该副本计数，防止过期请求误减新副本的并发配额。
- **Mini 源码**：`worker/heartbeat.py`、`worker/executor.py`、`api/services/reaper.py`、`repositories/tasks.py`、`repositories/workers.py`、`api/services/gateway.py`、`repositories/gateway_routing.py`。

### 5. 故障恢复后如何防止“假死旧进程”回写污染（防旧写）？

- **短答**：服务端对所有续租与终态提交强制校验“是否为当前有效执行 ID”，旧进程恢复后持旧身份请求会被原子拒绝。
- **深入**：O3+ 的 `pause` 场景直接用 `SIGSTOP` 冻结运行中的原 Worker（模拟长 GC 或进程卡死），待租约过期、Reaper 回收并由 `replacement` 接管执行后，再用 `SIGCONT` 唤醒原 Worker。原进程使用原有会话与原执行 ID 依次发起续租和结果写回，实测返回值均为 `renew=False`、`finish=False`，执行器侧同步记录 `stale execution discarded`，新执行的所有权与最终成功结果完全不受影响。
- **Mini 源码**：`worker/executor.py`、`worker/heartbeat.py`、`api/services/reaper.py`、`repositories/tasks.py`、`api/services/tasks.py`。

### 6. 消息可能重复投递，计费/用量如何去重？

- **短答**：按实际执行唯一标识（任务侧为 execution ID，网关侧为服务端 `request_id`）做幂等登记，重复消息投递不产生额外账目。
- **深入**：在 O3+ 演练中，两个 `OutboxDispatcher` 并发派发并显式重投同一个 `task.ready` 事件，数据库记录 5 条 Outbox、Redis 实际写入 6 次（多出 1 次重投），但最终账目核对严格只有 2 条——分别对应前后两次真实启动的不同 execution ID，重复消息不会另行计费，同时 2 条 GPU 绑定、节点占用与项目预留全部归零。在网关侧，每次请求在鉴权通过后生成服务端 UUID `request_id`，与 `ServingRequestUsage.request_id` 一一对应，重复登记返回 `already_recorded`（释放失败时跳过登记并记 `skipped_release_failed`）；同时系统明确“用量登记不等于资金扣款”。
- **Mini 源码**：`repositories/usage.py`、`api/services/gateway.py`、`api/services/outbox.py`、`repositories/outbox.py`、`repositories/tasks.py`。

### 7. Outbox 与 Redis 在架构中如何分工？

- **短答**：Outbox 绑定业务数据库事务，保障核心状态事件的强一致可靠传递；Redis 承担事件流投递通道以及限时诊断快照存储，不反向阻塞数据库事务。
- **深入**：业务事件（如 `ready`、`assigned`、`terminal`）在业务状态更新的同一数据库事务内写入 Outbox 表，由 `OutboxDispatcher` 异步投递至 Redis Stream（Worker 消费时在同一管道执行 `XACK` 与 `XDEL`），避免数据库提交后发消息失败造成状态失步。至于 O2+ 的调度候选快照，因其体积较大（单条上限 128 KiB、最多 64 节点）且仅用于事后解释，未写入业务 Outbox 事务，而是外层事务提交完成后异步写入 Redis，由 Lua 脚本原子执行 `NX` 写入、全局 256 条限量淘汰与 900 秒 TTL，避免写放大与级联故障。
- **Mini 源码**：`api/services/outbox.py`、`repositories/outbox.py`、`repositories/events.py`、`scheduler/evidence.py`、`scheduler/evidence_redis.py`、`scheduler/evidence_store.py`。

### 8. 为什么允许观测快照与归档记录可丢？

- **短答**：观测系统的定位是旁路诊断而非业务真值；主业务正确性由关系型数据库兜底，允许观测在极端故障下有界丢弃，以换取调度和推理主链路的高可用与低延迟。
- **深入**：调度侧真实结论始终查数据库 `PlacementAttempt`，Redis 快照发送线程配置了 128 条内存队列、350 ms 超时与单次重试，队列满、进程骤停或 Redis 不可用（实测 `CLIENT PAUSE` 1800 ms）时允许留缺口，API 显式返回 `observer_unavailable` 或 `not_captured_or_expired`，绝不用当前节点状态倒推伪造历史。网关侧同理，归档写入器采用独立连接池、25 ms 合批、每批最多 64 项、队列上限 512 丢旧并累加 `dropped` 计数；鉴权后写开始记录、结束后写终态且终态优先（迟到开始事件不覆盖终态），归档存储异常时退避降级，进程内 256 条实时窗口与推理转发完全不受影响。
- **Mini 源码**：`scheduler/evidence.py`、`scheduler/evidence_redis.py`、`scheduler/evidence_store.py`、`repositories/scheduling.py`、`api/trace_archive.py`、`api/services/gateway.py`。

### 9. 调度证据开启后曾出现 P95 近乎翻倍，是如何定位并解决的？

- **短答**：通过 Python GC 回调定位到是“同解释器基准测试把第 2 代垃圾回收集中算给了开启组”的测量偏差；改用双独立解释器 + AB/BA 交替轮换复测后未复现翻倍，历史配对测试 P95 差值 +3.15 ms。
- **深入**：初测在共享主机同解释器内顺序跑关闭与开启组，P95 分别为 400.56 ms 与 769.13 ms（复现 35.24 vs 88.36 ms）。挂载 Python GC 回调后发现，开启组 7 个超过 55 ms 的慢样本均发生了 Gen2 回收，而基线仅 1 次；两组共享进程导致分配成本跨组归因。随后重构基准：使用两个独立解释器共用隔离库和 AOF Redis，按 AB/BA 交替轮换每对任务，每组预热 5 次并计入 100 次 `GlobalScheduler.run_once`（全量校验 105 个快照）。四轮复测均未再现翻倍（第 1–4 轮 P95 关闭/开启为 58.51/57.65、57.90/51.02、87.32/74.80、124.70/124.46 ms），前期镜像 `b93c961` 中位数 39.43 / 40.66 ms，P95 60.85 / 64.00 ms。同时优化了会话监听器复用并在外层事务结束时释放待发快照，单测验证 12 次交替提交/回滚下监听器数量恒定且回滚不发布。
- **Mini 源码**：`scheduler/global_scheduler.py`、`scheduler/evidence.py`、`scheduler/evidence_redis.py`、`docs/observatory-redis-evidence.md`。

### 10. 当前版本离真实生产环境还有哪些差距？

- **短答**：主要差距在物理多机网络与时钟、安全策略数据面、多租户观测隔离、极端故障清理以及真实 GPU 验证（O6 暂缓）。
- **深入**：覆盖了单机多进程和临时 Kind 上的策略执行。生产还需验证物理多机、目标 CNI、证书轮换和备份恢复。证据全局有界，业务需评估按项目配额。Windows 专用进程异常退出会触发系统回收，但不能承诺 JSON 客户端断开后立即停算。真实硬件和持续负载尚未测试。
- **Mini 源码**：`scheduler/evidence_redis.py`、`api/trace_archive.py`、`api/services/gateway.py`、`worker/main.py`、`worker/heartbeat.py`、`docs/security-s0.md`、`docs/live-isolation.md`。

### 11. 项目中“真实进程/推理验证”与“模拟/注入”的区别是什么？

- **短答**：模拟与注入用于确定性覆盖边界分支与异常组合；真实进程、容器和推理用于检验跨进程状态持久化、OS 信号、网络 I/O 与真实计算开销，两者在验收中严格区分。
- **深入**：模拟/注入侧包括：`scheduler/simulator.py`、`worker/fake_runtime.py`、`api/services/fake_replica_runtime.py`、页面“本地丢租”按钮（仅在内存库人工提前单次截止时间）、以及单元测试里用 HTTPX 注入流式分片/断连/回退。真实侧包括：O2+ 使用真实 PostgreSQL 16 与 AOF Redis 及多独立进程；O3+ 使用真实 `WorkerService` 与 OS 级 `SIGKILL`/`SIGSTOP`/`SIGCONT`；独立 Kind 集群运行真实 K8s 服务生命周期；O5 运行真实 `llama.cpp` + `Qwen2.5-0.5B-Instruct` 完成端到端生成、首文本取消与进程重启恢复。文档明确标注每项测试的验证边界，不把模拟结果包装成生产实测。
- **Mini 源码**：`scheduler/simulator.py`、`worker/fake_runtime.py`、`api/services/fake_replica_runtime.py`、`worker/main.py`、`api/services/kubernetes_replica_runtime.py`、`docs/observatory-process-drill.md`、`docs/observatory-cpu.md`。

### 12. 后续接入 NVIDIA 或昇腾硬件需要哪些前置工作？

- **短答**：需完成异构设备发现与拓扑建模、K8s 设备插件与容器运行时对齐、推理引擎与模型变体适配、卡级异常回收机制，以及真实硬件的超时/取消/尾延迟压测基线。
- **深入**：代码库已预留 `gpu_inventory`、`capabilities`、`runtime_registry`、`vllm_runtime` 与 `model_variants` 抽象，但 O6 暂缓意味着尚未在真实加速器上闭环。接入 NVIDIA（CUDA / vLLM）或昇腾（NPU / CANN 等）前必须补齐五项前置：（1）**资产采集适配**：将设备发现从通用/模拟扩展到具体卡型、显存容量、卡号绑定与健康状态上报；（2）**编排层对齐**：在 K8s 侧对接对应 Device Plugin 与节点标签，确保调度声明与底层容器资源限额一致（当前 CPU 演示无进程硬内存限制）；（3）**推理引擎与变体契约**：将正式服务创建枚举与模型变体映射到对应后端（当前正式接口拒绝创建 `llama.cpp` 类型）；（4）**进程与显存清理**：建立强杀 API 或 Worker 崩溃时的子进程与显存/NPU 句柄回收机制，避免孤儿进程锁死算力卡；（5）**硬件级验证**：补齐真实模型超时触发、普通/流式取消停算与并发尾延迟基线。
- **Mini 源码**：`worker/gpu_inventory.py`、`worker/capabilities.py`、`worker/runtime.py`、`worker/runtime_registry.py`、`worker/vllm_runtime.py`、`api/services/vllm_replica_runtime.py`、`worker/kubernetes_serving_runtime.py`、`repositories/model_variants.py`。

---

## 学习路线（由浅入深读懂全栈）

1. **阶段一：主链路跑通与权限模型（1–2 天）**
   - 阅读 `api/services/control_plane.py`、`api/services/tasks.py`、`repositories/identity.py`、`repositories/quotas.py`。
   - 目标：理清一个项目从鉴权、配额预留到任务/服务创建的数据模型和状态流转。
2. **阶段二：调度事务、并发冲突与证据旁路（2–3 天）**
   - 阅读 `scheduler/global_scheduler.py`、`scheduler/policies.py`、`repositories/scheduling.py`、`scheduler/evidence.py`、`scheduler/evidence_redis.py`。
   - 目标：手绘“事务内采集 → 外层提交回调 → 异步入队 → Lua 原子写入”时序图，理解为何快照不进业务事务以及如何做隔离性能基准。
3. **阶段三：分布式容错、Outbox 与计费去重（2–3 天）**
   - 阅读 `worker/executor.py`、`worker/heartbeat.py`、`api/services/reaper.py`、`api/services/outbox.py`、`repositories/outbox.py`、`repositories/usage.py`。
   - 目标：结合 `docs/observatory-process-drill.md` 复现 `kill` 与 `pause` 演练，亲眼核对 `renew=False`、`finish=False`、5 条 Outbox、6 次 Redis 投递与 2 份执行账目。
4. **阶段四：推理网关与独立归档（2 天）**
   - 阅读 `api/services/gateway.py`、`repositories/gateway_routing.py`、`api/trace_archive.py`、`tests/unit/test_observatory_gateway.py`。
   - 目标：掌握流式 SSE 解析、`first_chunk_ms` 与 `first_token_ms` 语义差异、副本释放 `fence_rejected` 处理、以及 PostgreSQL advisory lock 与异步合批写入机制。
5. **阶段五：K8s 集成、安全基线与异构硬件扩展（2–3 天）**
   - 阅读 `api/services/service_reconciler.py`、`api/services/kubernetes_replica_runtime.py`、`worker/gpu_inventory.py`、`worker/vllm_runtime.py`、`docs/security-s0.md`、`docs/live-isolation.md`。
   - 目标：掌握独立 Kind 生命周期测试与 Trivy 镜像门禁，为后续推进 O6 真实 GPU / 异构算力接入打底。

---

## AI 辅助与本人待掌握

### AI 辅助分工（本轮分工）

- **方案评审与反证质疑**：在 O2+ 中识别出 Redis AOF 无法填补提交到发布之间的间隙，推动确立“Outbox 负责业务事件持久化与至少一次投递、Redis 快照仅作附加解释”的分工；在 O4+ 中提出质疑，推动将“仅写完成记录”改为“开始与终态分别入队、终态优先”。
- **性能归因与测试加固**：协助定位 P95 翻倍背后的共享解释器 Gen2 GC 污染，设计双独立解释器 AB/BA 交替轮换基准；协助完善隔离测试补丁、网关对比图原稿、宽屏布局适配及 Playwright 垂直 SVG 断言替代方案。
- **文档与答辩材料整合**：基于实测数据、验收矩阵与代码索引整理一页介绍、分时脚本与 12 问技术问答。

### 本人待掌握（答辩前必须独立吃透的要点）

- **不看稿画通三条核心时序图**：（1）双调度器争抢 + 提交后异步发 Redis 快照；（2）`SIGSTOP` 冻结 → 租约过期 → 双 Reaper 回收 → 旧进程 `SIGCONT` 被拒写；（3）推理请求鉴权 → 选路获取副本 → 流式首文本/断连 → Fencing 释放 → 用量去重登记。
- **能现场口述并解释关键数字的边界**：说清 O2+ 暂停 Redis 1800 ms、P95 复核从 400.56/769.13 ms 到 73.83/72.47 ms 的实验差异，以及 O5 两组 CPU 样本因宿主机负载不同不能归因于依赖升级，避免答辩时过度外推。
- **能独立执行核心复验命令并看懂日志**：熟练运行隔离全量回归（`scripts/test_live_isolated.sh`）、跨进程演练（`scripts/observatory_drill.sh` 的默认/`kill`/`pause` 模式）、独立归档检查（`python -m scripts.observatory_archive_check`）以及本地 CPU 演示启停与历史检索。
- **深入理解后续 O6 与生产化改造难点**：提前补足 K8s CNI NetworkPolicy 数据面验证、NVIDIA/昇腾 Device Plugin 原理、以及跨机分布式时钟与网络分区处理思路，以应对评委对“生产落地与下一步规划”的追问。
