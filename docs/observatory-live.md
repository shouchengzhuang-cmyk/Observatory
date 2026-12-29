# Observatory · Mini 控制面只读入口

独立课程包仅运行 Simulation。打开其中的“控制平面”可查看接入说明，不会扫描端口、请求节点数据或接收密钥。以下操作适用于使用本仓源码启动的 Mini API 实例。无需改动课程包。

## 启用与回退

在已配置项目认证、数据库与运行环境的专用 Mini 源码工作树中，先完成 [前端构建](observatory-offline.md#从源码构建) 中的 `npm ci` 和 `npm run build`。确认 `web/observatory/dist/index.html` 和同版本的 `assets/` 已一并部署。静态文件由 FastAPI 同源提供，运行时无需 Node。现有独立 Python wheel 不包含该前端目录。

在启动该实例的 PowerShell 会话中设置以下开关，再沿用该实例原有 API 启动命令。每次更换前端构建后需重启对应实例，避免入口 HTML 引用旧资源。开关默认关闭，无原有部署变更。

```powershell
$env:MINI_OBSERVATORY_ENABLED = '1'
```

1. 打开同一部署的 `/observatory/`，有代理前缀时保留前缀。若收到 404，确认开关传给了目标 API 进程。若收到 503，检查前端构建与路径。代理需同时转发同一前缀下的静态资源、健康检查和 API。
2. 使用 HTTPS 或本机回环地址，在门户输入当前项目的 API Key。页面固定访问同源 Mini，禁止重定向和任意 API 地址。认证信息只保留在当前页面内存，断开或重新加载后需重新输入。
3. 选择项目任务，查看入队、分配、拒绝原因和状态变化。按需读取日志，收起后清除日志视图。日志内容可能包含工作负载自行输出的敏感信息，投屏前先检查，切勿用真实密钥做演示。
4. 操作任务或服务时，通过同源 Workbench 链接另行登录。GPU-Showcase 链接只打开用户事先启动的本机演示页，不启动演示服务，也不传递身份。原演示使用替身运行时。
5. 回退时在对应启动环境移除开关或改为 `0`，重启该实例。原 `/workbench`、开放接口和认证策略保持不变。

## 数值与权限

|视图|读取接口|解释边界|
|---|---|---|
|存活、就绪与整体健康|`/livez`、`/readyz`、`/health`|按 API 原样显示。内置健康检查的 `postgresql` 表示 SQL 查询，`redis` 表示限流后端操作。在测试环境中，这些字段名无法证明使用了相应的真实服务。|
|项目和角色|`/api/v1/auth/whoami`、`/api/v1/projects/current`|项目 ID 一致才显示任务。切换项目需先断开。|
|任务与已入队数量|`/api/v1/tasks`，队列总数另查 `status=queued`|按服务端游标翻页。已入队数量不含 pending、scheduling 或后续状态。任务显示声明的 runtime，Fake 指替身执行。|
|调度诊断与生命周期|`/api/v1/tasks/{id}/scheduling`、`timeline`|拒因按调度尝试累计，不能推导节点排名或打分。时间按当前浏览器时区显示，Mini 无偏移时间戳按 UTC 读取。|
|日志|`/api/v1/tasks/{id}/logs`|每页 50 条，以上一页末条 sequence 为下一页 offset。只读服务端已留存内容。|
|全局库存|`/api/v1/workers`|仅具有现有 Worker 读取权限的角色请求。GPU 预留、执行槽和心跳独立显示，不能推断真实 GPU 利用率或硬件来源。|

列表每 5 秒刷新，选定任务的调度解释和时间线每 2.5 秒刷新。各区域标记最近成功读取的本地时间，互相独立。隐藏页面暂停读取；重新显示立即刷新。切换任务或分页时取消旧请求。请求超时、网络错误、限流或服务异常时保留旧数据并标记过期，退避重试最长间隔 30 秒。认证请求返回 401 或 403 时清空会话。所有写操作继续由原有管理入口负责。

## 隔离回归

在工程根目录运行，需已安装开发依赖、构建前端并准备对应的 Playwright Chromium。

```powershell
.\.venv\Scripts\python.exe -m pytest -q tests/unit/test_observatory_live.py tests/unit/test_workbench.py
.\.venv\Scripts\python.exe -m scripts.observatory_live_smoke
```

浏览器验收使用实际 Mini FastAPI 路由、内存 SQLite、FakeRedis 和随机临时账号。测试仅在进程私有数据库创建临时项目、两种角色、限于一个测试摘要的镜像规则和一个 Fake 任务。没有 Worker 运行，任务保持入队，日志为空。脚本在本机临时端口打开门户，核对 Viewer 不访问库存、Owner 可读取库存、任务生命周期、日志按需加载、四档窗口宽度、退出清理和浏览器没有发起写请求。可加 `--screenshot` 和一个未使用的 PNG 路径保存现场截图。

本回归未覆盖真实集群、GPU 实测、外部 PostgreSQL 或 Redis、高并发下的事件一致性。当前入口采用 REST 轮询，未启用浏览器 WebSocket。
