# Convergence II · CPU 推理与跨进程观测

> 本文归档前期版本，当前数据和命令见 [联合版](release.md)。

[48 秒实机录屏](Real-CPU.mp4) · [安装与启停](launch.md) · [历史版本验收](trace.md)

在已准备好的 Windows 主机启动 Start-CPU.cmd，进入隔离演示，打开 Gateway。左上角的任务仍由 Fake 执行器负责。用 Real CPU 输入区发送自定义文本。全屏模式下可切换流式与普通请求、固定基准、定位最长间隔、以 0.5–4× 速回放。每次回放以 6 秒为基准等比例映射原始时刻。请求列表的“实时采样”限当前 API 进程。“历史归档”可查询此前进程留下的同项目记录。

![本机真实生成](cpu-stream.png)

## 验收矩阵

|阶段|实测|判定与范围|
|---|---|---|
|S0|[原始 Actions](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/actions/runs/52461208239) 的 uv.lock 严重 1、高危 13。七项定向更新及两项关联更新后，可修复严重、高危依赖命中为 0。Debian 基线严重 3、高危 27 降至 0。|本地源码与镜像门禁通过。Helm 持有静态双向拒绝策略，Worker 只能读取指定名称。临时 Kind 实测授权范围，未验证 CNI 数据面。Helm 渲染版本 1.20 改为 1.27，移除已无调用方的 Service 管理权限。未改忽略项。|
|O2+|两个调度进程并发竞争，6 次放置、3 次冲突。两台 API 进程读到 9 条。重启 AOF Redis 后更换两个 API 进程仍各读到 9 条。暂停 Redis 1800 ms，调度完成，快照缺失。后续快照恢复。|同机 Docker 内网、PostgreSQL、Redis。权限依赖保留，测试主体注入。无物理多机验证。|
|O3+|终止 Worker、暂停并恢复 Worker，分别重启调度和 API 进程。并发回收只触发一次恢复。每组 5 条 Outbox、6 次消息投递、两次执行各一份账目、两条 GPU 绑定全部释放。恢复的旧进程续租和写回均被拒绝。|真实进程信号与 Fake 任务。页面租约按钮仅人工提前演示任务截止时间。未切断物理网络。|
|O4+|两写进程退出，两个新读进程各读回 16 条 PostgreSQL 追踪。另验 SQLite 重启、分页、筛选、乱序、TTL、容量、不可写降级、SSE、断开和项目隔离。|同机容器网络。接口鉴权和实际推理由单独的 Gateway 集成测试与 CPU 联调覆盖。开始和终态异步记录，崩溃可能留未收尾记录。|
|O5|真实普通生成、流式生成、浏览器操作、取消、释放、异常退出、重新启动及新 API 会话读取 4 条历史请求均实测。|真实本地 CPU 推理。未强制触发真实模型超时，普通 JSON 取消不保证立即停算。未验证 GPU。|

**隔离事件。** 首轮 WSL 安全回归仅隔离了 Python 环境，19 个 live 用例仍使用已有 Mini 容器的默认端口。10 个通过、9 个失败。后续只读核查发现两条未处理的 service.reconcile 残留，关联服务和项目均已不存在。未发现同期新增任务、调度尝试或测试 Redis 流，现有排队配额与任务表一致。未清理或迁移原实例。补丁 128040b 取消隐式默认连接，缺少显式地址会在连接前失败。后续全量使用新容器、独立凭据和随机回环端口。详见配套 Mini 的 docs/live-isolation.md。

首次核查时 GitHub 默认分支 9ef5dbf 有 81 条开放告警。按返回的包名和受影响版本范围核对，联合分支新锁匹配 0 条。这不表示 GitHub 已关闭告警。Observatory 没有仓库级 Actions 配置，Dependabot 查询返回 403，提示该仓库未启用。npm audit 全量及仅生产依赖、uv audit 锁文件及单独 release、dev 组均未报告已知漏洞。复扫使用本机 Trivy 0.70.0 与缓存漏洞库，策略下载不可用，使用内置检查。远端 CI 结果以对应提交的 Actions 为准。

## 为什么这么做

- 柳媚指出 Redis AOF 无法弥补提交到发布之间的间隙。业务 Outbox 仍承担强一致事件，两端只把候选快照用作附加解释。数据库 PlacementAttempt 保留真实结论。Redis 用 Lua 去重和限量，默认共 256 条、900 秒。写入队列满或突然退出存在不可补录缺口。100 次高负载测量，关闭与开启时中位数 212.51 / 209.00 ms，P95 400.56 / 769.13 ms。原测法共用解释器，整代垃圾回收集中落到一组。改用独立进程交替先后顺序，保留全部慢样本。四轮未再出现 P95 近乎翻倍。最终镜像单独复测关闭与开启为 60.85 / 64.00 ms，每组预热 5 次后计入 100 次，回读 105 个快照。仍受主机负载影响，详见 Mini 的 docs/observatory-redis-evidence.md。
- O4+ 采纳柳媚对“仅写完成记录”的质疑。开始与终态分别入队。写入器独立连接池、25 ms 合批、每批最多 64 项，队列超过 512 丢旧并计数。每项目最多 10000 条、7 天。复核后按项目独立淘汰。跨机依靠 UTC 排序，阶段间隔来自该进程的单调时钟。观测端故障不参与推理成败。现有项目权限、用量关联与分页查询由 Mini 直接提供。将来需要跨服务 span 与外部导出时再接入 [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/resiliency/)。
- 30 次串行普通请求，同机 ASGI 与测试上游测得关闭、内存、SQL 归档的中位耗时 49.12 / 53.37 / 59.81 ms，P95 68.12 / 71.15 / 84.40 ms，吞吐 19.41 / 18.08 / 15.86 请求每秒。并行负载有波动，不能将差异全部归因于采集。
- 柳媚提供了对比图原稿和界面复核。最终界面按 Mini 的确切阶段名做等比例比较，缺失值保持空白。宽屏取消 1100 像素上限，窄屏保留时间轴及阶段数据。Playwright 对垂直 SVG 的包围盒宽度判零，改用实际线长、描边和截图检查。

![SSE 与普通请求的对照](cpu-compare.png)

## CPU 样本如何解读

Windows 11、i5-13500H、可见内存 15.73 GiB。[Qwen2.5-0.5B-Instruct GGUF](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF) Q4_K_M，修订 9217f5db79a29953eb74d5343926648285ec7e67，491400032 字节。llama.cpp b13792，4 线程、1024 上下文、单槽、零 GPU 层。模型不随源码分发。界面上限 128 个生成 token，1024 MiB 为调度声明，无进程硬内存限制。

- 专项自检使用 96 token 上限。普通请求生成 26 token，客户端耗时 3843.20 ms，6.77 token/s。流式生成 33 token，首文本 1126.968 ms，客户端总耗时 3574.93 ms，9.23 token/s。进程 CPU 分别 244.7% 和 296.8%，一个逻辑核为 100%。采样工作集分别 501.9、502.2 MiB。
- 录屏是另一轮独立请求。搜索 d3c9d7fb 可定位该机器保留期内的样本。首包 229.5 ms，首个非空文本增量 229.7 ms，至结算 451.7 ms。输出 11 token，含输入共 51 token。网关计时起点为鉴权通过。历史仅保留元数据，不会恢复对话正文。短请求的结果不能外推到长文本。
- 首次启动建立独立服务与副本。Mini 处理发现、路由、鉴权、释放和用量。隔离演示负责本机子进程管理。强杀整个 API 可能留下孤儿进程。正式接口拒绝创建 llama.cpp 类型，响应枚举已更新，对接演示的生成式客户端需处理新枚举。

![在 125% 等效视口查回此前进程的请求](cpu-projection.png)

![浏览器中的租约注入和实际重派间隔](lease-handoff.png)


## 最终复验

最终 CPU 自检改用锁定环境 build/mini-cpu-venv。在相同 96 token 上限下，普通请求 b9478827 生成 26 token，829.69 ms、31.34 token/s、CPU 322%、RSS 502.0 MiB。SSE 请求 b3644150 生成 33 token，首文本 182.52 ms，总计 837.98 ms、39.38 token/s、CPU 365.4%、RSS 502.2 MiB。0603c1a7 在首文本后取消，网关观测到 client_disconnect。终止本轮模型进程后，重启请求 9030b62c 成功。四次均核对释放、用量事件和 active_requests 归零，API 重启重新授权后读回四个 ID。两轮机器负载不同，仅作为样本，不能归因于依赖升级。

|项目|结果与复验入口|
|---|---|
|Mini 全量|WSL 独立 Git 检出 b93c961。bash scripts/test_live_isolated.sh -q -rs，1158 通过，1 跳过，1 项 TestClient 弃用警告。此前无 Git 历史的副本有 5 项版本证据测试失败，完整检出后均通过。e34f1c2 仅更新两份文档，复扫源码通过。|
|独立 Kind|上行跳过的真实服务生命周期用例另跑，本次 1 通过，87.10 秒。隔离副本使用唯一集群名、镜像标签、独立 kubeconfig、本机缓存 node 和 Debian 镜像源。用 b93c961 的已扫描镜像，显式设置 KIND_SERVING_IMAGE_POLICY_TAG 为本轮标签。已销毁本轮集群。该用例验证 Kubernetes 生命周期，与 CPU 模型测试分开。|
|Observatory|Python 80 通过，前端模型 5 通过，常规 Playwright 20 通过，TypeScript 与 Vite 构建通过。此前锁定环境下真实 CPU 1 项与联合测试 2 项通过，本次权限与性能复核未重跑这 3 项。|
|浏览器|Chromium 实看 1366×768、1920×1080、1280×720 减少动态效果、1093×614 @1.25 等效缩放。后三组全屏容器横向溢出均为 0，瀑布图高 372 CSS 像素。未手动调整 Windows 系统缩放。|
|安全门禁|最终提交从独立 Git 快照构建镜像，Debian 镜像源使用 mirrors.ustc.edu.cn，保留包签名验证。b93c961 的 fs 和 image 均返回 0，Role 和 NetworkPolicy 模板均在扫描报告中。未降低阈值或增加忽略项。|

在 web/observatory 跑 npm run test:unit 和 npm test，常规浏览器测试先将 OBS_URL 设为 http://127.0.0.1:8892/ 。启动真实 CPU 模式后依次执行以下命令。联合测试会提交或取消演示任务，真实推理测试会重启专用模型。

```powershell
npx --no-install playwright test --config joint --workers=1
npx --no-install playwright test --config cpu
```

## 版本、回退与封版前事项

- Observatory 分支 convergence/trace。63bda6b 显示 Redis 来源，b8073ec 恢复视图，397c88a 归档及对照，505223d CPU 入口，1f35269 宽屏适配。Mini 分支 convergence/mini-trace。128040b 与 da37a76 为安全治理，2cc9a3b 与 f0ec13d 为调度证据，820935c 为进程演练，e1a2efe 为归档，e8e4b93 与 b09138e 为 CPU 和契约。84d69ea 收紧策略权限，2f40525 与 b93c961 更新调度观察和隔离基准。Lab 仍为 fdd3afa。
- 回退前运行 Stop-Convergence.cmd。用两份干净工作树配对恢复 a3c84cb 与 51b4fb5，按原锁文件重建独立环境和 dist。旧版本未包含本轮安全补丁，只用于隔离复验。不要复用新版本的 build 环境。取消共享存储开关即可停用增量功能，不用删除数据。CPU 模式使用专用 SQLite，旁路库新表为 observatory_trace_v1，不改生产表。C0、O1 保留原独立版本。
- 原环境仅完成只读核查。残留事件如需处置，须另行授权。部署前核对 CNI 策略执行、重叠放行策略和旧任务排空情况。开发分支验收不等于生产发布。
- 后续验证物理多机时钟差异和网络分区、Redis 真实持久性及尾延迟、归档背压、真实模型超时与整个 API 异常退出时子进程回收。Redis 暂为全局限量。O6 GPU 暂缓。
- 配套 Mini 说明见 docs/security-s0.md、docs/live-isolation.md、docs/observatory-redis-evidence.md、docs/observatory-process-drill.md、docs/observatory-gateway.md、docs/observatory-cpu.md。模型权重、会话、临时数据库、试验日志均未提交。
