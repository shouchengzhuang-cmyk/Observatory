# O6.5 · 从逻辑预留追到设备证据

O6.5 初始联合 CI 绑定 [Mini 5ffbb40](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/tree/5ffbb40724a15f91d2449368262b79caf06a0d35)，正式版仍为 v0.3.1 + v0.7.1。后端接口增量见 [遥测契约](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/blob/5ffbb40724a15f91d2449368262b79caf06a0d35/docs/o6-telemetry.md)。

1. 节点清单顶部的卡格只表示预留数量。进入设备清单查看型号、库存代次、Fake、容量槽、健康、空闲显存和当前项目可见的任务。点击任务进入调度决策，检查候选拒绝、评分、整组张数及执行释放时间。插件只显示完整的分配证据。
2. 除插件容量槽及 inventory-only 记录外，每张卡保留当前详情页最近 60 次成功读取。容量槽仅显示声明容量，显存占用未知，不绘制占用曲线。横轴为读取顺序，纵轴为 0–100%。蓝线取库存显存占用比例，绿线取 NVML 或 DCMI AI Core 的设备级读数。采样时刻与读取时刻分列。缺值断线，超过 15 秒的缺口不连接。使用方向键或滑杆定位，Home 回看首点，End 跟随最新。顶部库存始终显示本次状态。切换项目、设备来源或离开详情页会重置曲线。
3. Gateway 仅在收到同一副本执行的完整 CUDA 启动证据时展示核验卡数。历史轨迹可保留该证据。单请求 Token、设备整体利用率与容器启动时占用是三种不同指标。没有按请求归因功耗或显存。未部署采集器时缺值正常。
4. 实时库存标注库存采集时间。页面会话离开后不保留。只有具备稳定设备键的非模拟物理卡提供独立的「历史回放」入口。真实 GPU/NPU 未验收。

## 本地归档回放

使用带设备历史接口的 Mini，采集进程与 API 需指定同一台主机上的绝对私有目录 `MINI_DEVICE_METRICS_DIR`。归档来自采集器写入的设备记录。只有已落盘且仍在保留范围内的采样才能跨进程重启回看。旧版接口、未启用、存储不可用和空页都有独立提示，不会使用会话记录填充归档。

进入节点详情，点击物理设备下方的「历史回放」。每次仅按需读取一页，打开时停在最近一条。播放至页尾会暂停，再次播放从本页首条开始。可切换 0.5×、1×、2×、4×，按单条按钮或拖动滑杆定位。横轴按记录顺序排列，1× 每秒移动一条，时间戳使用浏览器本地时间。缺失厂商采样不补零，间隔超过 15 秒或时钟回退时曲线断开。播放期间实时清单独立刷新，可关闭弹窗查看。

`GET /api/v1/observatory/workers/{worker_id}/devices/{device_key}/history?limit=60` 需要项目身份及 TASK_READ、WORKER_READ 权限。「更早一页」将服务端 next_before 作为排他游标传回，记录按 seq 升序显示。「返回最近页」重新读取当前最新记录。切换设备或会话后丢弃旧请求。响应身份不匹配、顺序错误或游标异常时停止展示该页。403 后需重新连接。

归档中的项目预留由后端按当时的项目绑定区间关联。没有可见记录不能推出设备可用。即使出现任务关联，也不能据此证明某个进程实际使用了该设备。

## 仅使用浏览器夹具复验

在 `web/observatory` 中运行以下命令。Playwright 拦截页面与接口请求，使用本地构建文件和契约样本，无需连接任何服务。

```powershell
npm run build
.\node_modules\.bin\playwright.cmd test e2e/live.spec.ts --workers=1
```

## 跨进程归档与浏览器复验

准备同级目录中的 O6 Mini 和 Observatory，使用已安装开发依赖的 Mini 虚拟环境、Observatory 前端依赖与 Playwright Chromium。在 Observatory 仓库根执行以下命令。若目录布局不同，可将 `OBS_MINI_ROOT` 与 `OBS_MINI_PYTHON` 分别设为 Mini 仓库和对应 Python 解释器的绝对路径。

```powershell
Set-Location web/observatory
npm run build
if ($LASTEXITCODE) { throw 'build failed' }
npx --no-install playwright test --config history --workers=1
```

`scripts/o6_history.py` 在临时目录启动两个先后运行的 Python 进程。第一个进程调用真实调度器建立预留，运行 62 次 Mini 采集器并通过 ASGI 读取设备清单和两页归档。第二个进程复用同一份 SQLite 控制面与归档，不补采。两轮均检查跨项目预留隔离。Playwright 逐页比较两次响应，分别在全新 Chromium 上下文打开构建产物，检查任务关联、缺测点、分页和首点定位。截图 `before.png` 与 `after.png` 位于 `build/o6-history-proof/` 的测试子目录。

厂商发现与 NVML 读数由替身提供。仅临时数据库内的测试卡标为物理设备，用于覆盖真实接口分支。登录、项目、节点列表和其他无关请求由夹具提供，设备与历史响应逐条取自上述 ASGI 请求。页面使用全拦截的随机回环地址，无需启动服务或提供凭据。此项验证软件归档链路，不覆盖厂商硬件、实际登录或网络传输。

## 完整联合复验

独立检出两个开发分支为相邻的 `Convergence-Mini`、`Convergence`。按 README 准备锁定环境和前端后，在后者根目录的 PowerShell 运行。测试前确认隔离端口 18891 和 18892 空闲。

```powershell
$env:CONVERGENCE_ISOLATED='1'
$env:OBS_URL='http://127.0.0.1:18892/'
.\Start-Convergence.cmd -NoBrowser
if ($LASTEXITCODE) { throw 'startup failed' }
try {
  Push-Location web/observatory
  .\node_modules\.bin\playwright.cmd test --config joint --workers=1
  if ($LASTEXITCODE) { throw 'joint failed' }
  npm test
  if ($LASTEXITCODE) { throw 'browser failed' }
} finally {
  Pop-Location
  .\Stop-Convergence.cmd -NoBrowser
}
```

联合测试连接实际本地 Mini 与模拟 Worker，`live.spec.ts` 用契约替身注入异常及缺失的厂商读数。主分支回退时请同时恢复正式版前端与后端。
