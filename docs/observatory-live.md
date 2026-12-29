# 接入 Mini

联合演示用 [启动脚本](launch.md)。本节适用于开发者单独挂载正式只读界面。不要将隔离演示模式用于生产。

1. 采用 Mini 的 convergence/mini-trace 版本。在 Observatory 的 web/observatory 目录执行 npm ci 和 npm run build。
2. 仅在目标开发实例的启动会话设置 MINI_OBSERVATORY_ENABLED=1 和 MINI_OBSERVATORY_DIST。后者是整个 dist 的绝对路径。再按该实例原有流程启动 Mini。使用可信构建，清单摘要只能发现不一致，不能验证来源。
3. 打开相同部署前缀下的 /observatory/。使用 HTTPS 或本机回环地址，输入项目 API Key。密钥只存页面内存。入口与 Workbench 互不传递认证。正式入口只读，演示的提交、取消与失败注入不在此处开放。
4. 启动时检查 observatory.json 的 mini.observatory/v1 标志、资源路径和 SHA-256，将有效资源读入内存。缺损时入口返回 503。升级或回退时更换整套 dist，重启实例。取消开关并重启可撤销入口和扩展路由。已打开页面应重新加载。无数据库迁移。

## 证据范围

- /api/v1/observatory/workers/{worker_id}/devices 按当前库存读取卡级绑定。全局预留对获授权者可见，仅揭示本项目任务归属。首页卡槽按数量绘制，具体设备以节点详情为准。
- /api/v1/observatory/tasks/{task_id}/decisions 读取本项目尝试和预留，需要任务与 Worker 两项读权限。默认最近 25 条。启用 MINI_OBSERVATORY_EVIDENCE_REDIS=1 会复用已配置的 Redis，优先于共享目录。仅在可信专用 Redis 上启用，持久化取决于 AOF 设置。参见 Mini 的 docs/observatory-redis-evidence.md。单进程可注入 DecisionRecorder。同机多个进程需将 MINI_OBSERVATORY_EVIDENCE_DIR 指向同一受保护的本地绝对路径，并为独立调度器注入使用相同目录的 DecisionRecorder。容量 256 次、保留 900 秒、每次最多 64 台，截断明确标记。进程内模式重启、共享缓存未命中、过期或未启用时仅能读取已有持久化证据，详见 Mini 的 docs/observatory-evidence.md。
- /api/v1/observatory/tasks/{task_id}/recovery 需要任务与 Worker 读权限。/api/v1/observatory/gateway/traces 需要模型与用量读权限。均按项目过滤。使用独立 MINI_OBSERVATORY_TRACE_URL 启用历史归档，原有实时视图始终只反映当前 API 进程。详见[第二阶段实测](convergence-ii.md)。
- 轮询按接口分开计时。任务在演示中每 2 秒、通常每 5 秒读取。列表每轮最多 16 页，每页 250 项。部分样本不进负载图。最近 30 次完整样本按采样顺序显示，不插值。不同接口的时间戳可能不同，例如任务已完成而库存仍显示上次预留。断线标过期，重新可见或联网后刷新。身份改变或 401 清理会话，403 清除拒绝数据并阻止本次会话重放该路径。

## 独立复验

在 Mini 工作树执行下列命令。布局同启动说明，其他布局可设置 OBSERVATORY_WEB 指向前端目录。浏览器使用临时项目和内存数据，检查 Viewer、Owner、入队、按需日志与退出，不保存密钥。

```powershell
.\.venv\Scripts\python.exe -m pytest -q tests/unit/test_observatory_live.py tests/unit/test_workbench.py
.\.venv\Scripts\python.exe -m scripts.observatory_live_smoke
```

有 Worker 的浏览器验证另见[验收记录](acceptance.md)。
