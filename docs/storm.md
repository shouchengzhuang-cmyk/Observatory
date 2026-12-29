# STORM · 从故障注入到单请求回放

[实机录像](storm-media/storm.mp4) · [画面和视频校验值](storm-media/SHA256SUMS) · [交互和读数语义](storm-ui.md) · [服务端验收](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/blob/v0.8.0/docs/storm-validation.md)

演练台把虚拟推理副本交给 Mini 的服务调度和 Gateway，观察路由、排队、失效租约及恢复。每次启动使用专用的本机回环地址。浏览器与服务同源。模拟响应无法说明真实模型或 GPU 的性能。已有 CPU、Live 与课程实验入口保持独立。

## 第一次运行

将 Mini `v0.8.0` 和 Observatory `v0.4.0` 分别检出为同级目录 `Convergence-Mini` 和 `Convergence`。使用 CPython 3.12、uv、Node.js 24。在父目录执行下列命令。锁定依赖可从已有完整缓存安装。

```sh
uv sync --locked --directory Convergence-Mini --python 3.12
npm ci --prefix Convergence/web/observatory
npm run build --prefix Convergence/web/observatory
```

Windows 从本仓根目录启动。首次建议直接打开演练台，选好预设后再开始。

```powershell
.\Storm.cmd start
.\Storm.cmd status
.\Storm.cmd stop
```

- 直接演示复合故障用 `.\Storm.cmd demo -Preset 09`。策略对照用 `.\Storm.cmd demo -Preset 07`，此命令等待两轮结束。`-NoBrowser` 只打印连接和运行信息。并存多个 Mini 检出时加 `-Mini ..\Convergence-Mini`。
- 服务默认使用 Observatory 的 `build/storm`。另建实验目录时，为每条命令指定同一 `-DataDir`。停止后历史仍可用。先导出要保留的实验，才可用 `.\Storm.cmd clean` 清理该目录内的已识别历史。
- Linux / WSL 从 Mini 根目录运行 `.venv/bin/python -m storm start --web ../Convergence/web/observatory/dist --no-browser`，访问打印的地址，用 `.venv/bin/python -m storm stop` 停止。详见 [CLI、隔离与可选边车](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/blob/v0.8.0/docs/storm.md)。请勿向公网转发实验服务。
- 回退时先停止专属服务，然后使用独立的 Mini v0.7.1 和 Observatory v0.3.1。实验数据无需导入这两个版本，无需对原数据库执行回滚。

## 三分钟演示

1. 选 01，开始后点 r1，注入 2.2 秒链路延迟。看哪条请求受影响，点调度事件检查候选和排除原因。等待绿色恢复记录，定位到故障后的第一个采样。曲线是已记录读数，播放和拖动不会重新发出请求。
2. 选 07，依次执行 Pack 与 Spread。对照页先核实计划摘要，再比较吞吐、SLA 和排队。每条曲线按本轮起点对齐。相同负载允许比较，背景压力与实际故障时间仍会影响结果。
3. 选 08，将传输切到非流式。打开报告，沿 PAI 作业跳转到合成请求，检查 Trace、资源需求、调度与执行。非流式没有首 Token 读数。返回历史后选择重新运行，检查新 Run ID 与相同负载摘要。
4. 再选 04、05、09 或 10 检查故障。查看释放前后租约、残留请求与进程，导出 ZIP。突发、长短竞争和多租户分别为 02、03 和 06。主动提前停止时，完整计划未通过和已回收资源可同时成立。

![观测实际路由和注入时刻](storm-media/latency.png)

[候选决策](storm-media/decision.png) · [故障定位](storm-media/replay.png) · [槽位热图](storm-media/heatmap.png) · [PAI 作业](storm-media/atlas.png) · [提前停止](storm-media/early-stop.png)

![同负载两轮对照](storm-media/compare.png)

## 实录说明

录像为干净检出的两段 Chromium 记录顺序拼接，1366×768、76.92 秒，无配音。前 66.36 秒为五轮演练，包括 1920×1080 和 1093×614 CSS 像素布局检查。切换窗口时录制画布大小固定，边缘会短时留白。最后 10.56 秒展示扩容、暂停、恢复和提前停止。后者执行 10 / 100 个计划请求后结束，租约从 4 降至 0，回收通过，整轮计划未完成。

录制时 Mini 为 `3650c0170f4c116540c7f92889977537cfae79a9`，Observatory 界面为 `094dcd004af80c1ced021d0eaf7d41610d612487`。录像对应的 `dist/observatory.json` 的 SHA-256 为 `1c923a71f31f16bf685683ccf2f1ebd8ae511e1cc9523e29c2c0631dc4ae370e`。

后续修正了历史分页期间的热图定位。Windows CI 两次在第一页就能选择 0 s，第二页到达后该点移出最近 36 条采样，指针跳到了 3.6 s。现在读取快照时锁定旧回放，分页期间显示已读取的事件数，读完后再开放历史热图。运行中仍可实时查看。回归测试分别挂起快照和末页，核对 Home 定位 0.1 s、悬停定位 1.3 s，主时间轴保持第 36 号采样。

## 验证方法

[联合工作流](../.github/workflows/ci.yml) 固定 Mini 完整提交，使用只读仓库权限。Windows 流程另建隔离环境，原 Lab 与 Live 用例完成后停止两端，再启动实验服务。`storm` 夹具检查异常、乱序、回放及交互边界。`storm-real` 直接操作真实页面和隔离服务，核对下载内容和消息顺序。运行前准备浏览器，命令从 `web/observatory` 执行。

```powershell
npx --no-install playwright install chromium
npx --no-install playwright test --config storm --workers=1
```

运行联合用例时，在专用空目录启动 `.\Storm.cmd start -DataDir <本次专用目录> -NoBrowser`。将其完整地址赋给 `$env:STORM_URL`，在 `web/observatory` 执行 `npx --no-install playwright test --config storm-real --workers=1`。录制时额外设置 `$env:STORM_CAPTURE='1'`。结束后用同一目录停止，工作流中的 `finally` 给出了完整调用顺序。不要将已有服务地址当作实验目标。

本页面视频与截图使用专属浏览器实验。服务端性能表来自另一批完整 CLI 演练。两者的运行编号、传输方式和读数独立。

[主流程](../web/observatory/storm-real/exercise.spec.ts) 覆盖 01 人工延迟、07 两种策略、08 非流式和历史重跑，共五轮。[在线控制](../web/observatory/storm-real/zz-controls.spec.ts) 另启 100 请求计划，核对副本 2 → 4、暂停冻结计划时钟、观察时钟持续、恢复、提前停止及租约 4 → 0。运行截图和录像展示真实软件操作，数据来源以各页及证据包标识为准。
