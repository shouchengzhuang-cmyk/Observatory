# Observatory 教学模式

双击学习包里的 `教学模式.html`。如果只想演示，点击 **首次分歧**，再按两次 **下一步**。

第 4 步，两种策略都已放下 J1。Binpack 把 J2 也交给 N01，Spread 把 J2 交给 N02。第 5 步，J3 抵达，要同一台机器上的 4 张卡。第 6 步，Binpack 留下完整的 N02，Spread 的两台机器各余 3 卡。把步骤游标拖到最右，J3 分别等了 0 秒和 9 秒。

换到 **双任务并行**，同一组小任务之后来了两项各需 3 卡的任务。此时 3 + 3 可以同时接住两项，Spread 胜出。两例分别说明什么负载会从保留整机或分散放置中受益。

## 操作与核对

- **播放** 每 4.5 秒前进一次，切到后台时暂停。可用左右方向键单步移动。焦点在正文时按空格切换播放，在按钮上按空格执行该按钮。游标支持 Home 和 End。
- **讲解** 可折叠，分别展示规则推导和假设示例。点词条看定义、例子与项目用途。在 **老师追问** 中先作答，再展开核对。
- **源码与测试** 列出发行仓库、版本、路径、符号、测试和完整提交号。复制失败时在文本框按 Ctrl+C。GitHub 链接固定到发行提交。本地教学版可能加了注释，按函数名查找更可靠。
- **证据边界** 说明原始记录、缺失字段和不能推出的结论。保留各引擎的评分键，不按空卡总数重新推断结果。
- **投影模式** 放大文字，隐藏案例导航与术语区。**回到起点** 在当前案例复位步骤和讲解面板，保留投影设置。先退出投影再切换案例。
- **关闭教学** 或 Esc 退出。工作台内返回原入口，独立文件可点 **重新打开教学**。教学操作不发送业务请求。专业工作台已有的只读轮询可能继续，教学只看进入时的记录。

## 六个案例

文件地址末尾可加对应的片段直接打开。专业版可在工作台根地址后加 `?learn=1#mini`，这条路径直接打开样本，不运行默认实验。

在独立教学页切换案例，地址末尾也会改变。刷新后从该案例第一步开始。浏览器前进和后退可切换案例。专业工作台内的讲解弹窗保留工作台地址。

| 片段 | 案例 | 如何查证 |
| --- | --- | --- |
| `#start` | 整机保留 | Observatory 内置仿真预设 A。第 4 步仍在仿真 0 秒，第 5、6 步同为 1 秒。Spread 的旧碎片指标为 6 × 9 = 54 卡秒。这个指标一般还会计入总量不足的区间。 |
| `#reverse` | 双任务并行 | 内置预设 B。J4 等待 1 秒与 0 秒。并排两侧分别按原始事件数组前进，同秒各取下一条。 |
| `#mini` | Mini 选机 | 三台各 4 卡，初始余卡 4、2、0。第一轮调用真实 `choose_placement`，Binpack 首选 B，Spread 首选 A。假设已预留且尚未释放，再调用一次。第二轮分别为 A 和无可行节点。这里没有提交数据库事务。 |
| `#orbit` | ORBIT 轨迹 | Lab 仿真记录。种子 42，点 **首次启动** 看到队序 1 的 task-000008。第 16 步为队序 4 的 task-000006。切换策略后重新从第 1 步看。记录只保留获选分数和部分拒因。 |
| `#control` | 审批与回滚 | 同一实验的 8 条历史操作。v0、v1、v2 的隔离复验落点匹配率分别为 91.67%、75%、91.67%。回滚追加版本。匹配率不能用来衡量吞吐提升。 |
| `#storm` | STORM 故障 | 推理演练的原序号 54、55、64、155、200。依次核对基线、故障、选路、健康确认和清理。撤销故障后还须看健康确认。 |

轨迹与审批的离线样本均取自 ORBIT 0.5.0 课堂包的 `technical` 实验。审批第 1、5、8 步核对三次复验，第 6 步另查故障与恢复两批。即使全部完成，也要读活动预留，缺值时显示“未记录”。组装 `--pack` 版时，将同一份 `docs/data/technical-experiment.json` 放在入口旁的 `证据/technical-experiment.json`。同一负载可以重复运行，比较等待前先核对实验编号。

样本可在断网且无 API Key、无真实 GPU 的电脑上打开。单文件需要浏览器允许本地 JavaScript。教学输出中的卡槽表示数量。Mini 的设备编号、STORM 的推理副本槽位和 ORBIT 的仿真卡分别按各自来源解读。

## 从专业工作台进入

| 位置 | 入口与范围 |
| --- | --- |
| 内置实验 | **使用说明 → 教学模式**。从当前策略对、任务和已到达的事件开始。若只有汇总，会提示改看离线样本。 |
| ORBIT | **决策轨迹 → 讲解此事件**，**策略比较 → 解读排名**，或 **验证与回滚 → 操作记录** 展开某项后点 **讲解操作**。 |
| Mini | 任务详情中点击生命周期事件名、决策证据的 **解读选机**，或恢复链的 **讲解本次执行**。Gateway 请求瀑布图下方有 **讲解时序**。缺少候选快照时只看已记录的结果。 |
| STORM | 演练停止或结束后选中事件，点 **讲解此事件**。按当前筛选范围回看，不包括连续采样点。 |

## 构建、复现与测试

在 `Observatory/web/observatory` 使用与 CI 一致的 Node.js 24 和锁文件依赖。独立文件与专业页复用 [Lesson.tsx](src/learn/Lesson.tsx)，各自构建。

```sh
npm ci
npm run build
npm run build:learn
```

专业资源与清单写入 `dist/`。后一条命令单独生成 `Observatory/build/教学模式.html`。如果要组装完整学习包，改用 `npm run build:learn -- --pack`，并将输出放到 `开始学习.html` 和 `系统/` 旁。此版本额外链接同级入口和 `系统/<仓库名>/<相对路径>`。裸文件和专业版只提供复制与固定提交链接。

在已有 Playwright 对应 Chromium 的环境运行以下命令。浏览器测试使用公开样本或本地契约夹具，不需要启动真实服务。

```sh
npm run test:unit
npm test -- e2e/learn.spec.ts e2e/live.spec.ts -g 教学模式
npm test -- -c storm/playwright.config.ts -g 教学模式
```

[record_lessons.py](record_lessons.py) 只用于重新生成或核对 [records.ts](src/learn/records.ts)，常规构建不需要 Python。准备同级的 Mini-AI-Cloud 0.9.0、Observatory 0.5.0 及各自的 `.venv`，再取 [ORBIT 0.5.0 课堂包](https://github.com/shouchengzhuang-cmyk/Observatory/releases/tag/v0.5.0) 中的原始 `docs/data/technical-experiment.json`。在 PowerShell 中把下面的文件路径换成解压后的实际位置。

```powershell
..\..\.venv\Scripts\python.exe -I -B record_lessons.py --check --orbit .\docs\data\technical-experiment.json
```

脚本校验课堂包记录的 SHA-256，调用内置仿真与 Mini 选机函数，并用 Mini 的 `scripts.storm_drill.verify` 核验已发布的 STORM 档案。去掉 `--check` 会重写样本文件。逐步解释见 [placement.ts](src/learn/placement.ts)、[orbit.ts](src/learn/orbit.ts) 和 [live.ts](src/learn/live.ts)。词条与源码定位维护在 [library.ts](src/learn/library.ts)。
