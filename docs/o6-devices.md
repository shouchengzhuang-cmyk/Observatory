# O6.5 · 从逻辑预留追到设备证据

本分支联合 CI 绑定 [Mini 5ffbb40](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/tree/5ffbb40724a15f91d2449368262b79caf06a0d35)，正式版仍为 v0.3.1 + v0.7.1。后端接口增量见 [遥测契约](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/blob/5ffbb40724a15f91d2449368262b79caf06a0d35/docs/o6-telemetry.md)。

1. 节点清单顶部的卡格只表示预留数量。进入设备清单查看型号、库存代次、Fake、容量槽、健康、空闲显存和当前项目可见的任务。点击任务进入调度决策，检查候选拒绝、评分、整组张数及执行释放时间。插件只显示完整的分配证据。
2. 每张卡保留当前详情页最近 60 次成功读取。横轴为读取顺序，纵轴为 0–100%。蓝线取库存显存占用比例，绿线取 NVML 或 DCMI AI Core 的设备级读数。采样时刻与读取时刻分列。缺值断线，超过 15 秒的缺口不连接。使用方向键或滑杆定位，Home 回看首点，End 跟随最新。顶部库存始终显示本次状态。切换项目、设备来源或离开详情页会重置曲线。
3. Gateway 仅在收到同一副本执行的完整 CUDA 启动证据时展示核验卡数。历史轨迹可保留该证据。单请求 Token、设备整体利用率与容器启动时占用是三种不同指标。没有按请求归因功耗或显存。未部署采集器时缺值正常。
4. 设备曲线限页面会话。跨重启可以回看已归档 Gateway 事件与数据库预留记录，不能从它们重建已丢失的硬件曲线。真实 GPU/NPU 未验收。

## 复验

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
