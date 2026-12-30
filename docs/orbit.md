# ORBIT 安装与恢复

联合包适配 Mini AI Cloud 0.9.0、GPU Scheduler Lab 0.5.0、Observatory 0.5.0。解压后的 `ORBIT-MANIFEST.json` 列出三个提交、Git 树、锁文件及发行文件摘要。文中命令从联合包根目录运行，在单仓源码中从 Observatory 根目录运行。实验手册和架构说明在 `Observatory/docs/orbit-guide.md` 与 `Observatory/docs/orbit-architecture.md`。

## 首次运行

1. 从 [Observatory v0.5.0](https://github.com/shouchengzhuang-cmyk/Observatory/releases/tag/v0.5.0) 下载带 ORBIT 名称的联合实验包和 `SHA256SUMS.txt`。用 `Get-FileHash -Algorithm SHA256 .\文件名.zip` 或 `sha256sum 文件名.zip` 核对对应行。解压至新的本机可写短路径，保留三个子目录。
2. 准备 uv 和 Python 3.12，先用 `uv --version` 与 `uv python find 3.12` 检查。首次建环境要能访问锁文件中的包源，或已有对应系统的完整缓存。联合包内含编译好的界面，无需 Node.js、Docker、数据库、模型或加速卡。Windows 与 Linux 各自在自己的目录安装，虚拟环境不能共用。
3. Windows 运行 `.\ORBIT.cmd demo`。Ubuntu / WSL 运行 `bash orbit.sh demo`。WSL 建议解压至 Linux 主目录，避免跨文件系统的锁和性能差异。若未弹出浏览器，打开命令输出的 `url`，默认是 `http://127.0.0.1:18896/orbit`。

首次启动会校验发行文件并为每仓创建独立的 `.venv`。`demo` 启动隔离 Mini，自动采集并完成一组种子为 42 的双策略实验。进入历史记录可查看结果。需要从空白工作台现场操作时用 `start`。演示使用私有 SQLite、内存队列、真实 Mini 调度事务与 Fake Runtime，不会连接原有用户库。应用和回滚均要单独确认。

## 常用操作

| Windows | Linux / WSL | 作用 |
| --- | --- | --- |
| `.\ORBIT.cmd verify` | `bash orbit.sh verify` | 对照联合包清单检查已分发的文件。单仓源码没有发行清单，请用 Git 核对版本。 |
| `.\ORBIT.cmd setup` | `bash orbit.sh setup` | 停止后按锁同步环境。预热过缓存时可加 `--offline`。联合包也提供 `SETUP.cmd`。 |
| `.\ORBIT.cmd start` | `bash orbit.sh start` | 打开工作台，沿用本目录历史。 |
| `.\ORBIT.cmd status` | `bash orbit.sh status` | 检查实例、模式、Mini、Lab、策略和版本。连接模式登录后在页面检查项目。 |
| `.\ORBIT.cmd demo` | `bash orbit.sh demo` | 在隔离模式新建一组实验，保留旧记录。 |
| `.\ORBIT.cmd stop` | `bash orbit.sh stop` | 请求本目录拥有的实例退出。等待正在处理的控制面操作，取消未完成实验。 |
| `.\ORBIT.cmd recover` | `bash orbit.sh recover` | 使用原端口和历史重启。允许依赖离线，适合故障时查阅历史或回滚。 |
| `.\ORBIT.cmd clean` | `bash orbit.sh clean` | 停止后把当前数据整体移入带时间戳的归档，包括隔离 Mini 的状态。 |
| `.\ORBIT.cmd restore` | `bash orbit.sh restore` | 停止后恢复最近一次归档，同时保留当前数据。然后运行 `start`。 |

需要分开演示和研究时，为每个实例指定独立的空目录，如 `.\ORBIT.cmd start --state .\session-01 --port 18980 --no-browser`。后续每条命令都要带相同的 `--state`。目录中包含实验记录、审计和本地控制面，勿在共享位置放置。默认目录为 `Observatory/build/orbit-state`，活跃数据在 `data`，归档在 `archives`。停止后再备份，保留全部内容。启动器只接管能核实所有权的实例。端口被占时换端口，不要结束无关进程。

## 连接独立 Mini

仅用于受控的本机开发实例。先确认已授权项目、隔离数据库、版本、全局调度模式和所有控制器配置。在独立状态目录执行以下命令，将 18080 换成自己的回环监听端口。

```powershell
.\ORBIT.cmd start --mini-url http://127.0.0.1:18080 --state .\research
```

在页面内输入项目 API Key。凭据只在当前页面内存中使用，刷新后需重新登录。不要写在 URL、命令行、截图或报告里。工作台要求管理员或所有者及有效读取权限。策略变更仅限 Owner，生产模式禁止写入。Mini 按项目授权，历史按端口及项目隔离。不得借助代理把本机工作台暴露到公共网络。

连接模式只读取有权限的物理资源快照，禁用注入和固定负载重放。真实作业按 Mini 原有入口运行。使用新的快照、任务尝试和决策跟踪复核策略及运行结果。恢复此模式时须再次给出原 `--mini-url` 和 `--state`。清理工作台数据不会回退独立 Mini 的策略。

## 发生异常时

- **策略效果不佳**。先看策略审计和生效版本，使用“回滚策略”并确认。Mini 追加一个新版本恢复上一策略。版本冲突时刷新后重新检查。应用请求失去响应时先查当前历史，按原请求号和内容重试。勿靠删除审计、清理目录或重启来撤销策略。
- **Lab 离线、超时或进程中断**。历史可继续查看，回滚只依赖可访问的 Mini。修好依赖后在历史中重试，系统生成新实验并保留原记录。若接入端不可用，先恢复该端或从 Mini 原生授权接口核实策略。
- **损坏的快照或发行文件**。保留原目录。检查 `startup.log` 和页面报错。重新下载、验摘要并在新目录安装。`recover` 用于运行故障时找回历史，不替代发行物验真。不要让两个实例共用同一份状态。
- **旧版升级**。新演示无需对用户数据库执行迁移。既有 Mini 需要先做可恢复备份，再在获准的环境按 [Mini 升降级说明](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/blob/v0.9.0/docs/orbit.md) 处理 `0019_scheduler_policy_revisions`。降级会丢弃新增表中的完整策略历史。要保留原系统，最简单的方式是在另一目录演示本包。

## 从 Git 复建

将三仓对应标签检出到同级目录。在 Observatory 运行 `.\ORBIT.cmd setup` 或 `bash orbit.sh setup`。源码缺少编译页面时还需 Node.js 24 和 npm，启动器将执行 `npm ci` 与 `npm run build`。存在多个同名项目时，显式给出 `--mini <路径> --lab <路径>`。从源码复核分发包的命令如下，输出必须是尚不存在的新文件。

```bash
uv run --locked python scripts/orbit_package.py --mini ../Mini-AI-Cloud --lab ../GPU-Scheduler-Lab --output ../ORBIT-check.zip
```

联合包保留运行源码、测试代码、锁文件、许可证、前端授权声明和必要输入样本。为缩小体积，旧版录像、历史证据 ZIP、截图、部分旧结果和 `.env.example` 等留在各自仓库。使用全部历史回归用例时请从完整 Git 标签运行。独立 STORM 入口为联合包根目录 `.\STORM.cmd start` 和 `.\STORM.cmd stop`。原有 Convergence 演示可在 Windows 的 `Observatory` 子目录使用 `.\Start-Convergence.cmd` 及 `.\Stop-Convergence.cmd`。本包不含可选的本地 CPU 模型和第三方网络模拟二进制。
