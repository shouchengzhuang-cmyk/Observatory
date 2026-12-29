# Windows 联合演示的启动与停机

历史记录只提到一次 Windows 停止超时，没有当时的连接、进程和阶段时间线。下面两条路径可以独立复现。现有证据无法把历史故障归到其中任何一条。

## 如何辨别

- **服务可用，启动命令仍在等待。** 在 PowerShell 7 中运行 `Start-Convergence.cmd -NoBrowser *> file`，旧版可能已经写完两个地址且两端返回 200，外层命令却要等 Mini 退出才返回。现象符合长驻子进程继承重定向管道，未逐个追踪内核句柄。新的 `scripts/convergence_child.py` 通过 Mini 解释器启动原演示入口，关闭额外继承句柄，标准输入接空设备，输出直写原日志。启动仍检查进程身份和就绪状态。
- **服务已收到停止信号，HTTP 请求仍在等待。** 客户端收到 `100 Continue` 后保持连接且不发正文，旧版 Uvicorn 会在结束 HTTP 请求时无限等待。Mini 尚未退出演示上下文，Worker、探针、可选 CPU 进程及控制平面的正常清理还未全部执行。两个演示入口现在各给在途请求 5 秒，超时后 Uvicorn 取消未完成请求。正在流式生成的请求也可能被中断。日志中可见 `timeout graceful shutdown exceeded` 和 `CancelledError`。

Stop 先等 Mini，再等 Lab。Mini 仍核对 PID 和创建时间并写本次启动的唯一停止标记，等待上限 60 秒。Lab 仍使用当前目录及端口对应的 Windows 事件，等待上限 15 秒。两者都失败时保留两条错误。HTTP 排空限时不包含启动、阻塞的同步计算、后台清理或模型进程退出时间。没有改生产 API、Worker 的退出策略，也没有增加强制杀进程操作。

## 复验

Windows、PowerShell 7、相邻两仓各自的开发虚拟环境、已构建的 `web/observatory/dist`。在 Observatory 根目录运行：

```powershell
.\.venv\Scripts\python.exe -B scripts/check_shutdown.py
Push-Location ..\Convergence-Mini
try {
    .\.venv\Scripts\python.exe -m pytest tests/unit/test_observatory_shutdown.py -q
} finally {
    Pop-Location
}
```

联合检查在 `build` 下新建含空格的临时路径，复制演示所需源码和前端。仅在副本中换两个回环端口并指定原解释器。脚本等待重定向的 Start 命令返回，对 Mini 的提交入口和 Lab 的比较入口同时发送未完成的 POST，收到两次 `100 Continue` 才执行 Stop。客户端保持连接直到 Stop 返回。随后关闭客户端、再次停止并检查两个端口已拒绝连接。Mini 单测使用预先绑定的回环套接字，执行实际初始批次、文件停机和上下文退出。

## 本机实测

基线为 Mini `5ffbb40` 与 Observatory `47e47b1`，PowerShell 7.7.0，Uvicorn 分别为 0.52.4 和 0.58.0。使用内存数据库、Fake Runtime 与两个 Worker。时间为独立单次观测，包含命令启动开销。

| 条件 | 观测 |
| --- | --- |
| 旧版，正常请求 | 两端 200 后再等 8 秒，重定向的 Start 仍未返回。Stop 在 3.42 秒后成功，Start 随之返回 |
| 旧版，两端上传暂停 | Stop 耗时 77.67 秒，退出码 1。Lab 停机异常遮住前序结果。关闭客户端后再停成功 |
| 修改后，相同上传暂停 | 两端仍在运行时 Start 已返回。保持客户端连接，Stop 耗时 17.49 秒，退出码 0。两端日志均记录取消一个请求 |
| 独立联合检查，保留双错误后 | Start 20.31 秒，Stop 15.99 秒，重复 Stop 2.58 秒，均成功。两个端口均已关闭 |

另用不连接服务的 PowerShell 替身同时抛出 Mini 和 Lab 停机异常，确认最终错误包含两条消息。本轮没有加载 CPU 模型、连接实际 GPU 或复验已有部署。
