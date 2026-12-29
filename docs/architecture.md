# Observatory 0.4.0 · 架构与决策路径

图中 PG 是常规部署的事实源。联合单机演示使用隔离内存 SQLite 与 FakeRedis。实验室通过独立 Python 模拟器复算，不向集群下发任务。

## 联合架构

```mermaid
flowchart TD
    UI["Observatory React 界面"] --> Client
    UI --> Lab["独立 FastAPI 实验室与调度模拟器"]
    Client["客户端与同源控制台"] --> API["FastAPI 控制面 API 与推理网关"]
    API --> PG["PostgreSQL 业务数据库"]
    Device["可选设备采集进程"] --> History["设备时序 · 私有同机 SQLite"]
    API -->|项目与角色过滤| History
    UI --> Storm["STORM 独立回环服务"]
    Storm --> Journal["每轮独立的 SQLite 事件日志"]
    Storm --> Bridge["内存实验账本 · Mini 调度与 Gateway"]
    Bridge --> Proxy["独占回环代理"]
    Proxy --> Fleet["模拟副本 · 内建或 llm-d"]
    API --> RedisEv["Redis 共享调度证据（可选）"]
    API --> TraceDB["独立归档库 observatory_trace_v1（可选）"]

    Sched["GlobalScheduler 全局调度器"] --> PG
    Sched --> Recorder["DecisionRecorder 异步采集器"]
    Recorder --> RedisEv

    Outbox["OutboxDispatcher 派发器"] --> PG
    Outbox --> ReadyStream["Redis 就绪流"]
    Outbox --> EventStream["Redis 普通事件流 tasks:events"]

    Reconciler["Reconciler 对账器（独立扫描 SQL）"] --> PG
    Reaper["Reaper 租约回收器"] --> PG

    Worker["WorkerService 工作进程"] --> ReadyStream
    Worker --> PG
```

## 调度与分配

```mermaid
flowchart TD
    Queued["任务处于 queued 状态"] --> Fetch["GlobalScheduler.run_once 拉取候选任务"]
    Fetch --> Scheduling["任务进入 scheduling 状态"]
    Scheduling --> Policy["匹配加速器策略与分配权模式"]

    Policy --> Auth1["控制面精确设备分配 control_plane_exact_device"]
    Policy --> Auth2["Kubernetes 设备插件 kubernetes_device_plugin"]
    Policy --> Acc["厂商策略 any / nvidia-only / ascend-only / prefer-*"]

    Auth1 --> TxEval["数据库事务内评估候选节点、排序与拒绝理由"]
    Auth2 --> TxEval
    Acc --> TxEval

    TxEval --> Save["校验候选版本与资源，写入尝试及实际结果"]
    Save --> CommitCheck{"外层事务提交？"}
    CommitCheck -- "成功" --> DBWrite["保留已放置、拒绝或冲突的真实尝试记录"]
    DBWrite --> Enqueue["有快照时提交回调尝试入队，Redis 写入异步执行"]
    CommitCheck -- "回滚" --> Drop["丢弃本轮待发布证据"]
```

## Worker 生命周期

```mermaid
flowchart TD
    subgraph WorkerState["Worker 节点状态"]
        Online["online 在线"] --> Draining["draining 排空"]
        Draining --> Offline["offline 离线"]
        Online --> Offline
        Offline --> Online
    end

    subgraph TaskFlow["任务执行状态流转"]
        Assigned["assigned 已分配"] --> Preparing["preparing 准备中"]
        Preparing --> Pulling["pulling 拉取镜像"]
        Pulling --> Starting["starting 启动中"]
        Starting --> Running["running 运行中（持续心跳与续租）"]

        Running --> Succeeded["succeeded 成功"]
        Running --> Failed["failed 失败"]
        Running --> TimedOut["timed_out 超时"]
        Running --> Preempting["preempting 抢占中"]
        Preempting --> Preempted["preempted 已抢占"]
        Running --> Stopping["stopping 停止中"]
        Stopping --> Cancelled["cancelled 已取消"]

        Failed --> Retrying["retrying 重试中"]
        Retrying --> QueuedAgain["回到 queued 重新排队"]
    end

    Poll["Worker 获取已分配任务"] --> Assigned
```

## Lease/Fencing 恢复

```mermaid
sequenceDiagram
    participant OldW as 原 Worker（原执行 ID）
    participant PG as PostgreSQL
    participant Reaper as 并发 Reaper（两个实例）
    participant Outbox as OutboxDispatcher（两个实例）
    participant Sched as 新调度进程
    participant NewW as 替代 Worker（replacement）

    OldW->>PG: 持有有效租约运行任务（running）
    Note over OldW: 进程遭遇 SIGKILL 退出或 SIGSTOP 暂停，心跳时间冻结
    Note over PG: 租约自然过期，API 显示 running 与 expired

    Reaper->>PG: 两个 Reaper 并发扫描过期租约
    PG-->>Reaper: 合计仅回收 1 次（再次扫描回收数为 0）
    Note over PG: 记录 WORKER_LOST 与 lease_revoked，释放 GPU 绑定与占用，任务重排（recovery_count=1, retry_count=0）

    Outbox->>PG: 派发就绪消息后标记处理结果，消息可重复
    Sched->>PG: 从数据库选取排队候选
    Sched->>PG: 分配任务给替代 Worker 并生成新执行 ID
    NewW->>PG: 认领已分配任务，启动新执行

    Note over OldW: pause 场景下原 Worker 经 SIGCONT 恢复
    OldW->>PG: 用原会话与原执行 ID 尝试续租与提交结果
    PG-->>OldW: Fencing 校验拒绝（renew=False, finish=False，记录 stale execution discarded）

    NewW->>PG: 替代执行完成并提交终态 succeeded
    Note over PG: 两条不同执行 ID 各记 1 条用量账目（不按重复消息重复计费），GPU 绑定与资源占用归零
```

## Outbox 投递

```mermaid
flowchart TD
    Claim["OutboxDispatcher.dispatch_once 事务认领批次（claim_batch，默认 100 条）"] --> Loop["逐条调用 RedisQueue.publish_outbox"]
    Loop --> Route{"按事件类型路由"}

    Route -- "仅 task.ready" --> ReadyQ["写入 Redis 就绪流（Worker 消费后同管道 XACK + XDEL）"]
    Route -- "task.assigned / task.terminal / service.reconcile" --> EventQ["写入 Redis 普通事件流 tasks:events（service.reconcile 只进此流）"]

    ReadyQ --> PubRes{"Redis 发布结果"}
    EventQ --> PubRes

    PubRes -- "失败" --> MarkFail["新事务调用 mark_failed 记录异常并继续下一条"]
    PubRes -- "成功" --> MarkDone["新事务调用 mark_processed 标记已处理"]
    MarkDone --> Metrics["上报指标（抢占次数、排队耗时、终态时长与 CPU/GPU 秒数）"]

    Reconciler["Reconciler 独立对账器"] --> SQLScan["不经 Redis 队列，直接独立扫描 PostgreSQL（SQL）"]
```

## Redis 采集与查询

```mermaid
sequenceDiagram
    participant Sched as GlobalScheduler
    participant Rec as DecisionRecorder 后台线程
    participant Redis as Redis（建议开启 AOF）
    participant API as FastAPI 观察器接口
    participant PG as PostgreSQL

    Sched->>Sched: 事务内采集候选排序、拒绝理由与策略版本
    Sched->>Rec: 外层事务提交后序列化入队（单条上限 128 KiB、最多 64 节点，队列上限 128）
    Rec->>Redis: 批量发送（每批最多 16 条，超时 350 ms，单批重试 1 次）
    Note over Redis: Lua 原子执行：按项目/任务/尝试 UUID 派生键，NX 写入不覆盖不续命，限量 256 条按时间淘汰，TTL 900 s

    API->>PG: 先校验双权限与项目归属，查询已授权 PlacementAttempt
    PG-->>API: 返回真实结论、所选节点与冲突归属
    API->>Redis: 按已授权尝试 ID 执行 MGET 批量读取
    alt 读取成功
        Redis-->>API: 返回诊断快照（storage=redis）
    else 传输失败
        Redis-->>API: 标记 observer_unavailable
    else 缺失、丢弃、损坏或过期
        Redis-->>API: 标记 not_captured_or_expired（不倒推历史）
    end
```

## CPU 推理

```mermaid
sequenceDiagram
    participant Client as 客户端 / 本机控制台
    participant API as FastAPI 网关与 CPU 控制器
    participant MemDB as 内存 SQLite 业务库
    participant Llama as 本机 llama-server 子进程
    participant TraceDB as 独立归档库 traces.db

    Note over API,Llama: --cpu 模式校验固定模型与运行库后启动子进程（4 线程、1024 上下文、单槽、随机回环端口、内存凭据）
    API->>Llama: 健康探测与私有认证模型列表检查
    Llama-->>API: 就绪确认
    API->>MemDB: 确认已申领的 llama.cpp 副本运行中（runtime_type=fake）

    Client->>API: POST /v1/chat/completions（会话 API Key、model=observatory-cpu）
    API->>MemDB: 鉴权、校验参数，选路并申领副本（route_selected / replica_acquired）
    API-->>TraceDB: 异步入队开始追踪记录（含 x-observatory-request-id）

    API->>Llama: 转发推理请求（首块超时 30 s，总超时 120 s）
    Llama-->>API: 返回响应头与 SSE 分片或 JSON 缓冲（记录 first_chunk_ms / first_token_ms）
    API-->>Client: 透传响应（支持客户端提前断开触发 client_disconnect）

    API->>MemDB: 释放副本计数（released / fence_rejected / failed）并登记 ServingRequestUsage
    API-->>TraceDB: 异步批量写入终态追踪（队列上限 512、批量 64、25 ms 合并，不含正文与凭据）
```

## K8s 权限

```mermaid
flowchart LR
    subgraph WorkloadNS["工作负载命名空间 workloadNamespace"]
        CPRole["Role: fullname-control-plane"]
        WorkerRole["Role: fullname-worker"]

        CPRole --> CPPods["core pods: create, delete, get, list, watch"]
        CPRole --> CPPodStatus["core pods/status: get"]

        WorkerRole --> WPods["core pods: create, delete, get, list, watch"]
        WorkerRole --> WPodSub["core pods/status 与 pods/log: get"]
        WorkerRole --> WNetPol["networking.k8s.io networkpolicies（仅 fullname-batch-deny）: get（Helm 只读）"]
        WorkerRole --> WJobs["batch jobs: create, delete, get, list, patch, watch"]
    end

    Inventory["Worker 集群级库存权限"] --> List["只列举 nodes 与 pods"]
    subgraph SystemNS["系统命名空间 systemNamespace"]
        LifeRole["Role: fullname-worker-lifecycle"]
        LifeRole --> WSts["apps statefulsets（仅 fullname-worker）: get"]
    end
```
