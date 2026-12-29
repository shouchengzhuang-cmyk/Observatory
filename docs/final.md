# Observatory 0.4.0 与 Mini AI Cloud 0.8.0

使用 [Mini v0.8.0](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/releases/tag/v0.8.0) 和 [Observatory v0.4.0](https://github.com/shouchengzhuang-cmyk/Observatory/releases/tag/v0.4.0)。两端按配套版本验证。支持 Windows 本机演示，Linux / WSL 可从源码运行 STORM。没有生产部署。

## 运行联合包

从 Observatory Release 取得联合压缩包和 SHA-256 清单，核对后解压到新目录。使用 CPython 3.12 和 uv。包内有正式前端构建，初次同步锁定依赖需要依赖源。已备齐同平台 uv 缓存时用 `.\SETUP.cmd --offline`。包不附解释器、模型、驱动、第三方模拟器或真实运行数据目录。

```powershell
.\SETUP.cmd
.\STORM.cmd start
.\STORM.cmd status
.\STORM.cmd stop
```

`.\STORM.cmd demo -Preset 09` 可直接启动并提交复合故障。打开脚本返回的临时回环地址。若安装被打断，先停止本次服务，检查目录和缓存后重新运行安装命令。只在可信个人电脑上运行，不公开监听端口。

## 从干净源码启动

```powershell
git clone -b v0.8.0 https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud.git Convergence-Mini
git clone -b v0.4.0 https://github.com/shouchengzhuang-cmyk/Observatory.git Convergence
uv sync --locked --directory Convergence-Mini --python 3.12
uv sync --locked --directory Convergence --python 3.12
npm ci --prefix Convergence/web/observatory
npm run build --prefix Convergence/web/observatory
Set-Location Convergence
.\Storm.cmd start
.\Storm.cmd stop
```

前端构建使用 Node.js 24。其他入口在 Convergence 目录内。`Start-Convergence.cmd` 运行控制台、Fake Worker 和调度实验室，`Start-CPU.cmd` 运行真实本机 CPU 推理，两者都用 `Stop-Convergence.cmd` 停止。切换前先停止当前入口。CPU 需单独准备校验过的 llama.cpp 和 GGUF，见[安装要求](launch.md)。既有环境并存时先设置 `$env:CONVERGENCE_ISOLATED='1'`，确认 18891、18892 空闲。不要连接已有业务端口。

## 三分钟检查

1. 选择 09，观察故障前基线、橙色注入与绿色恢复，沿热图查看占用。打开请求追踪核对候选与实际路由，导出 ZIP。故障撤销和健康确认分开判断。
2. 选择 07，检查两轮负载摘要是否相同，再查看 P95 差值。单轮不代表策略排名。
3. 选择 08 并切为非流式，查看到达、等待与整卡需求，再跳到派生请求。非流式没有首 Token 读数，实际请求的路由节点可与模拟作业的放置节点不同。
4. 停止服务后重启。从历史页回放 09，再检查导出事件。重新运行会生成新 ID。

[演练操作和录像](storm.md) · [时序与设备归属](o6-devices.md) · [退出行为](o6-shutdown.md) · [架构图](architecture.md) · [接口与指标](storm-ui.md)

## 验证范围和回退

- STORM 使用本机模拟响应、真实 Mini Gateway 代码和独立实验账本。PAI 的许可样本提供到达与资源信息，合成请求、延迟和故障均由本机实验产生。独立 AIPerf CLI 存在严重依赖风险，不随包安装。详见[安全复核](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/blob/v0.8.0/docs/storm-supply-chain.md)。
- 原生模拟器按[计划节拍](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/blob/v0.8.0/docs/storm.md)生成输出。比较 03 和 07 时，请先完成依赖安装与构建，再依次运行实验。并行负载会影响排队、超时和策略对比。回放保留各次实验的实际读数。
- 设备历史仅显示已落盘且有权查看的记录。没有采集时不填图。厂商与登录替身用于浏览器测试，硬件状态 `REAL_HW_NOT_RUN`，最高 L2。没有验证硬件性能、物理多机或生产可靠性。
- 真实 CPU 由本机模型进程输出，Fake 调度资源与真实设备分开标识。未完成的请求超过停机窗口后可能被取消。[原始实验数据](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/blob/v0.8.0/docs/storm-validation.md) 和仓库内早期录像保留各自的提交与测试范围。当前版本以 Release 附件清单为准。
- 本版不引入业务库迁移。导出需保留的实验，停止相应入口，确认端口已释放，切回独立的 Mini 0.7.1 与 Observatory 0.3.1，不共用新归档目录。停止保留历史。仅在确认不再需要已结束的演练后使用 `.\STORM.cmd clean`。
