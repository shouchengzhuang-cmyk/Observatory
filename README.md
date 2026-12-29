# Observatory

**Mini-AI-Cloud 的交互式 GPU 调度实验室** · React / TypeScript / FastAPI

集群还有六张空卡，为什么一个四卡任务仍然要排队？拖动同一条时间轴，观察任务如何分散到不同节点，查看每一次候选拒绝、评分和等待，再改一项条件重算。

![Observatory 在本机实际回放双策略实验](docs/replay.gif)

[完整录屏](docs/Observatory.mp4) · [运行截图](docs/active.png) · [反例截图](docs/reverse.png) · [算法与基准](docs/observatory-engine.md) · [工程与验证](docs/observatory.md)

## 本地运行

需要 Python 3.12–3.14、uv、Node.js 24 和 npm。首次准备依赖需联网。以下命令从仓库根目录运行。

```sh
uv sync --locked
npm --prefix web/observatory ci
npm --prefix web/observatory run build
uv run --locked python -m uvicorn observatory.app:app --host 127.0.0.1 --port 8765
```

打开 [127.0.0.1:8765](http://127.0.0.1:8765/)，前台进程用 Ctrl+C 停止。Windows 完成前三步后也可双击 `Start-Observatory.cmd`，用 `Stop-Observatory.cmd` 停止。静态资源、Python 模拟器都在本地，不依赖远程推理、数据库或实际 GPU。

Windows x64 可自行生成带解释器的便携目录，整目录转移到展示机即可。

```powershell
uv sync --locked --group release
.\.venv\Scripts\python.exe -m scripts.observatory_build
```

[离线启动、验收与回退](docs/observatory-offline.md) · [现场演示与答辩](docs/observatory-demo.md)

## 三个可以改写的反例

每台机器四卡，两台机器。初始两个单卡任务各运行 10 秒。第 1 秒加入表中任务，每项运行 1 秒。数字为 Python 离散事件模拟结果。表中等待为新增任务中最长等待，页面另列全体平均等待。

|新任务|Binpack 等待 / 碎片卡秒|Spread 等待 / 碎片卡秒|
|---|---:|---:|
|A · 一个四卡任务|0 s / 0|9 s / 54|
|B · 两个三卡任务|1 s / 3|0 s / 0|
|C · 一个三卡任务|0 s / 0|0 s / 0|

- 点击“首次分歧”，在第 0 秒比较 J2 的候选排序。把光标移到第 1 秒，查看这次选择如何影响下一项请求。
- 点击策略名称切换 Fit。进入“编辑场景”，把放置目标从均匀改为 3 卡。验证 B 的收益，再观察 A 付出的代价。
- 卡槽百分比表示当前任务的执行进度。任务环、连线和等待虚线表示逻辑放置关系。图中无硬件遥测。小图在最多两节点、每节点四卡时显示，较大集群使用矩阵。
- 点击保存可建立本机场景库。JSON 导出包含输入、三策略轨迹、指标与引擎版本。导入会重新计算，原文件的分数不会直接进入图表。

## 验证

```sh
uv run --locked python -m pytest -q
npm --prefix web/observatory run test:unit
```

浏览器用例需要先在 8875 端口启动同一服务，或通过环境变量 `OBS_URL` 设置其他回环地址。另开终端运行以下命令。截图基线在 Windows Chromium 上生成，字体差异须人工复核。

```sh
cd web/observatory
npx playwright install chromium
npm test
```

## 与 Mini-AI-Cloud 的关系

模拟器来自 [Mini-AI-Cloud 9ef5dbf](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/tree/9ef5dbf)，保留其 MIT 许可和原有调度测试。该独立仓库包含 Observatory 的完整实验运行路径，新增观察回调、Fit 和工作台。无需复制整个控制面。可选 [只读门户接入](integration/mini/README.md) 使用 Mini 自己的认证、权限和同源 REST 接口。调度实验不会写回在线集群。

当前为同构仿真。多厂商拓扑、真实 GPU 遥测、生产故障恢复和异构反事实研究需要独立验证。
