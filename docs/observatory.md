# Observatory · 工程与验收

## 如何读一次调度

本地服务只对同一份完整负载调用三次 Python 调度模拟器。React 读取结果，在前端按实际事件还原节点和队列。控制平面另有可选同源入口，实验室不会连接 Mini 数据库。已有 Workbench 不依赖本项目。

|层|源码与约束|
|---|---|
|执行|[observatory/engine/simulator.py](../observatory/engine/simulator.py) 中的 simulate。输入排序后冻结为 SimulatedJob 元组。事件回调默认关闭。无浏览器逻辑参与选机|
|接口|[observatory/app.py](../observatory/app.py) 的 Compare、Scenario 和 Experiment 定义 lab.v1。启动后可读 /openapi.json。仅回环同源，拒绝非 JSON、过大请求、无效容量及多余字段。并发计算上限 4，忙时返回 429|
|回放|[model.ts](../web/observatory/src/model.ts) 按原顺序先处理同一模拟时刻的全部真实事件，再生成该时刻快照。两个策略的事件时刻取并集。到达、受阻不会消耗卡槽。帧间只推进经过时长、累计卡秒和任务进度|
|交互|[Views.tsx](../web/observatory/src/Views.tsx) 共享游标、任务和选中策略。图中连线表达任务放置，非物理互联。两节点以内、每机至多四卡显示路径图，更多资源使用可滚动矩阵。时间轴的淡色部分为本轮已经算出的未来区段|
|复现|[main.tsx](../web/observatory/src/main.tsx) 以请求身份和 AbortController 丢弃被替代的结果。超时 15 秒只取消前端等待。错误保留上一结果，支持重试和显式汇总降级。无轨迹不画进度。实验包包含输入摘要、版本、完整结果和轨迹，导入仅取输入重算，结果有差异时提示。摘要用于识别输入，不作签名|
|边界|节点与每机 GPU 均为 1–16，1–64 个任务。到达为 0–86400 整秒，运行时长为 1–86400 整秒，单项限制不代表总工期。CPU 毫核和内存 MB 为正整数，单任务须单机容纳。关闭抢占，优先级 0–100。无服务端长期存储，浏览器保留至多 30 个收藏、12 个当前会话的不同输入|

### API 使用示例

本地服务启动后，以 JSON 向 `POST /lab/v1/compare` 提交以下请求。fit_target 为 0 时采用 fit_weights，省略权重时使用均匀先验，非零时指定未来重点需求的单机卡数。

```json
{
  "scenario": {
    "cluster": {"worker_count":2,"gpus_per_worker":4,"worker_cpu_millicores":32000,"worker_memory_mb":131072,"worker_concurrency":64},
    "jobs":[{"id":1,"arrival_time":0,"duration_seconds":10,"gpu_count":1,"cpu_millicores":2000,"memory_mb":8192,"priority":0}],
    "fit_target":3
  },
  "include_trace":true
}
```

## C0 历史验证

当前分支实测见 [O1 验收记录](acceptance.md)。

- Windows 11 x64，Python 3.14.4，Node 24，Chromium。独立仓 74 项 Python 回归。Mini 工作树合并引擎、接口、只读门户与 Workbench 共 93 项，包含前述 74 项。未跑 Mini 全部集成测试。
- 5 项前端模型测试覆盖同刻完成与重新分配、容量守恒、排序、过载积分、空轨迹和分歧。11 项 Playwright 用例覆盖三个预设、编辑校验、重算、切换策略、播放与键盘、历史、导入篡改、断网恢复、汇总模式、三档视觉基线、动画循环和压力回归。压力路径连续编辑重算 20 次，载入 16 节点 × 16 卡、64 任务，核对卡槽、甘特条数与脚本错误。
- 视觉检查先修正首屏溢出和不等距刻度，再加进度、阻塞和实际资源分布，最后核对动态版的四任务末行、编辑器按钮和视觉差异。基线截图位于 [e2e/snapshots](../web/observatory/e2e/snapshots)。125% 使用 1093 × 614 CSS 视口和 1.25 设备比例模拟 1366 × 768，非更改操作系统缩放。其他系统字体栅格化可能造成差异。
- Windows 便携包随附前端资源和解释器。打包自动检查端口冲突、三次冷启、重复启停、健康响应、首页资源、两次真实对照的确定性。浏览器验证中拒绝所有非回环资源请求。未在第二台物理断网电脑验证。许可文本随便携包放在 notices 目录。
- O1 在独立临时项目使用 Mini FastAPI、内存 SQLite 与 FakeRedis 验证。创建 Fake 类型任务并观察入队、时间线、空日志、角色差异和退出清除。无运行中 Worker、真实 GPU 或生产凭据。本轮不声称已验证生产负载、遥测、全链路追踪或真机恢复。

[算法与基准](observatory-engine.md) 包含指标定义、时间分位数、80 组基线对照和实际策略反例。接口在高密度测试下测得 P95 108.01 ms，口径为进程内 ASGI 调用。3 秒是目标机测试门槛，没有服务端硬超时中断。
