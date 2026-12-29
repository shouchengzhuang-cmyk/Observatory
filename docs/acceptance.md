# Convergence 本机验收

2026-12-29，Windows 11 10.0.26300，i5-13500H，16 GB，Python 3.14.4、Node 24.15、Playwright 1.57 Chromium。Mini 对应 ad6e45b，GPU Scheduler Lab 对应 fdd3afa，Observatory 0.2.0。未推送，未在正式部署启用。

## 验收结果

|范围|证据及边界|
|---|---|
|Observatory|pytest 80 通过，前端模型 5 通过，TypeScript 与 Vite 构建通过。含确定性、容量、异常输入、D、总量不足与混合约束|
|浏览器|Playwright 20 项通过，另有真实 Worker 用例 1 项通过。常规套件包含仿真、预设、研究工具、最小权限、403 拒绝路径、失联与重连、乱序、1000 项分页、减弱动效、20 次重算和 64 任务 × 256 卡。控制面契约异常使用受控响应，单列真实联调用例|
|真实联调|Mini 同源只读冒烟，Viewer 无库存请求，Owner 可读取，退出清理通过。另以两个实际 WorkerService、GlobalScheduler、内存 SQLite、FakeRedis 与 Fake Runtime，通过浏览器提交三个四卡任务，验证两个运行、一个排队、拒因和快照、逐个取消、释放补位、失败重试直至完成、日志与退出。未使用真实 GPU|
|Mini|Windows 全量 tests/unit 首轮 936 通过、1 跳过、3 失败。Gateway 的短截止时间初跑落入总超时，原断言与 Observatory、Workbench 一同复验 31 通过。POSIX 权限模式和 Bash 子进程分别在 Windows 失败或超时，WSL Ubuntu 24.04 Python 3.12.3 用 9ef5dbf 未变更的相关源码和假 kubectl 复验两项通过。未宣称 Windows 全绿。8 个关键模块 mypy 通过，相关 Python 文件 Ruff 通过|
|GPU Scheduler Lab|Windows 自动 CRLF 工作树 244 通过，1 项原始字节摘要不符。以同一提交 LF 归档和同一解释器全量复跑 245 通过，未改金标准。Mini X0 导出器公开夹具与 Lab 双厂商夹具均经 CLI 生成结果，门户实读 X0 结果。未接入业务快照|
|算法|[独立基线](baselines.md) 对照 128 组和 9400 个状态，4096 条序列穷举。Fit3 在 D 和 E 上有相反结论，不作为默认线上策略。单独逐秒核对 72 组阻塞诊断|
|视觉|C0 原图保留。第一轮发现裁切碎片点击区和权重条消失，第二轮修正并调整五、六任务轨道密度。第三轮检查三档 O1 新基线、面板与控制面，发现空闲期峰值错误，将绘制分母和真实峰值分离并增加回归。1366×768、1920×1080、1093×614 配设备倍率 1.25，控制面四个分区无页面级横溢和控制台错误。第三档模拟缩放有效视口，未手工更改系统 DPI。用键盘、焦点和减少动态效果复核，未作完整读屏审计|

## 可重复验证

按 [启动说明](launch.md) 准备环境。安装对应 Playwright Chromium 后，联合环境运行时，在 Observatory 根目录执行。最后一条仅供可信本机隔离项目，会提交并取消 Fake 任务，运行前让启动批次自然结束。

```powershell
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe -B -m scripts.check_baselines --mini ..\Convergence-Mini
$env:OBS_URL='http://127.0.0.1:8892/'
Set-Location web/observatory
npm run test:unit
npm test
.\node_modules\.bin\playwright.cmd test --config joint --workers=1
```

## 性能

计算测试每种输入预热 1 次，再计 30 次 Python calculate 三策略完整轨迹，逐次比较结果。perf_counter 计时，P95 取第 29 个有序值。不含 HTTP、JSON 序列化和浏览器绘制。机器同时运行其他软件，数据只作为本机构建回归参考。

|负载|中位 ms|P95 ms|输出 JSON 字符数|
|---|---:|---:|---:|
|D，2 × 4 卡|1.469|1.858|8192|
|16 × 16 卡，64 项|175.891|215.074|3694291|

压力组任务编号从 1 起，每秒到一项，需求 1 到 16 卡循环，运行 1000 秒，每卡 2000m、8192 MB，节点 32000m、131072 MB，并发 1，Fit3，无抢占。超时只中止浏览器等待，密集轨迹仍有传输与绘制成本。

## Windows 交付与回退

独立包 Observatory-O1.zip 的 SHA-256 为 EFF3866084F0067AEE241AF1E9B6692CAFD4B6747F0379EBBEEEEB5C8A71B76E。ZIP 校验通过，内置 manifest 和同源门户构建一致。PyInstaller 提示可选 tzdata 未找到，离线仿真只用相对秒数，未验证打包后额外的命名时区功能。

交付目录执行 scripts.observatory_smoke，三次独立服务启动至就绪为 2.076、2.069、2.010 秒，中位 2.069 秒。未清系统缓存，不包含浏览器渲染。占用端口、重复退出、静态资源、真实复算和确定性检查均通过。联合启动重复执行时复用进程，外部占用拒绝接管，联合停止不影响 C0。升级测试覆盖新清单、损坏清单、未启用路由和新旧包并存，未做真实生产切换。

C0 冻结在 8254e3a，原包 SHA-256 为 A0A8342662E222F0955BE3226F863F751A6F6D50663B1056C171113ECD47144E。联合模式退出后直接使用原 C0 目录启动即可。浏览器按来源存储收藏，跨端口请导出 JSON。新增自定义权重等字段不保证向旧版本反向兼容。

## 尚待解决

- 实时读数来自分项轮询，页面不提供原子一致的全局快照。短期候选证据在单进程内，超出保留边界时显示缺口。跨进程需要独立的有界、鉴权存储。
- O3 目前覆盖控制面已有的生命周期、执行重试、释放与日志。Lease、Fencing、Outbox 的完整因果关联尚缺证据。O4 仅服务清单、配额及接口提供的实例状态，未验证真实 Gateway 请求链或推理吞吐。
- O5 通过离线文件交换。继续验证授权脱敏快照、异构需求窗口估计、HDWPL 模板约束与 MCC 最小反事实干预。需保留不加惩罚与均匀先验基线，使用独立时间窗口评估，报告负结果。
