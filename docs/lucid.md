# Observatory · 从问题找到代码

在 web/observatory 目录按锁文件执行 npm ci，再执行 npm run build 和 npm run build:learn。后一个命令生成独立的离线教学页，双击即可。默认专业工作台保留原流程，教学只读入口使用 ?learn=1。详见[教学操作](../web/observatory/README.md)与[联合启动](orbit.md)。

先停在双策略的首次不同决定，判断后续任务能不能立即放入。再读 ORBIT 轨迹与验证记录。已有动作供回看，专业工作台里的记录基线、同负载复验、应用和回滚会执行实际操作。只在隔离演示按[实验指南](orbit-guide.md)练习。

## 从哪次点击开始读

[`App`](../web/observatory/src/main.tsx) → [`Decision`](../web/observatory/src/Views.tsx) → [`simulate`](../observatory/engine/simulator.py) → [`_select_worker`](../observatory/engine/simulator.py)

根页向内置实验服务提交场景，返回各策略轨迹。检查器读候选首拒因和排序键。时刻图汇总该时刻动作，精读时按事件顺序。

内置 Binpack 键为 (−d,−c,−m,节点号)，Spread 为 (d,0,运行数,节点号)。Fit 增加未来可放置份数损失。都不能套到 Mini 在线决策。

界面 · 对照 [`首次分歧、评分、卡槽、甘特和碎片区间联动`](../web/observatory/e2e/lab.spec.ts)。在文件内搜索链接文字，先读输入和最后一条断言。

## 页面为什么还显示上次的值

[`useFeed`](../web/observatory/src/LiveData.ts) → [`Inspector`](../web/observatory/src/LiveTasks.tsx) → [`Recovery`](../web/observatory/src/LiveRecovery.tsx)

控制面页按路径抓取记录，区分更新、错误与失效。追任务先看标识与事件，再查历史决策、执行号和预留。采集缺失时只说明未记录。

网络错误可能保留旧值。不能从当前卡槽倒推历史选择。控制面证据另见 Mini 的 test_observatory_evidence.py。

界面 · 对照 [`isolated Gateway and lease recovery show actual correlated evidence`](../web/observatory/joint/trace.spec.ts)。在文件内搜索链接文字，先读输入和最后一条断言。

## 界面选择与持久化分开

[`Workbench`](../web/observatory/src/orbit/Orbit.tsx) → [`install`](../observatory/orbit_api.py) → [`Experiments.create`](../observatory/orbit_store.py) → [`Lab.run`](../observatory/orbit_process.py)

React 保存当前页、种子与实验选择，服务端保存请求、状态和结果，独立进程执行 Lab。等待过程从队列到运行再到终态，取消后重试会产生另一份记录。

切换面板不代表停止实验。只看当前按钮状态无法判断某个写请求是否已经成功。

案例 I · 对照 [`test_queue_capacity_cancel_and_durable_retry`](../tests/unit/test_orbit_review.py)。在文件内搜索链接文字，先读输入和最后一条断言。

## 什么时候看轨迹，什么时候看排名

[`Explain`](../web/observatory/src/orbit/Timeline.tsx) → [`Analysis`](../web/observatory/src/orbit/Analysis.tsx) → [`evaluate`](../observatory/orbit_rating.py)

决策轨迹看单作业，排名按每个场景先过硬门槛再算目标。前者的落点键越小越先选，后者的目标得分要结合可行性与基线。

重新评价可改变推荐，不会改原始执行。把 P95 上限设为 0 验证拒绝，再恢复默认。

案例 I · 对照 [`test_result_must_match_the_frozen_scenario_in_every_policy`](../tests/unit/test_orbit_review.py)。在文件内搜索链接文字，先读输入和最后一条断言。

## 切换前还有哪道检查

[`Control`](../web/observatory/src/orbit/Control.tsx) → [`_verify_review`](../observatory/orbit_control.py) → [`review`](../observatory/orbit_control.py) → [`rollback`](../observatory/orbit_control.py)

核对候选、版本、预演、影子和隔离基线，再检查在线来源、输入漂移和人工确认。Mini 最终核验权限与版本。回滚另有路径。

按钮可点不代表一定成功。响应丢失先看历史，不能再发一笔不同意图的变更。

案例 J · 对照 [`test_apply_rejects_drift_and_unverified_evidence`](../tests/unit/test_orbit_review.py)。在文件内搜索链接文字，先读输入和最后一条断言。

## 预测和隔离执行怎样配对

[`Runtime`](../web/observatory/src/orbit/Control.tsx) → [`compare_runtime`](../observatory/orbit_control.py)

取该策略第一个种子的仿真作业，用 queue_order 对复验 placements.id。先核负载摘要和时钟重试，再比首次有效基线。

退化提示要求增量同时超过 50 毫秒和原均值 15%。没有提示也可能更慢，不能据此自动批准。

案例 I · 对照 [`test_runtime_delta_requires_identical_workload_and_maps_jobs_by_queue_order`](../tests/unit/test_orbit_review.py)。在文件内搜索链接文字，先读输入和最后一条断言。

## 历史投影改变了什么

[`Timeline`](../web/observatory/src/storm/Inspect.tsx) → [`_storm`](../observatory/orbit_history.py) → [`_o6`](../observatory/orbit_history.py)

STORM 页按请求读演练记录。用于研究时，节点或租约故障按映射冻结节点，其他事件只作标记。设备历史按可用显存比例与末次健康投影。

时间轴有恢复标记不代表冻结节点自动解冻。前端样本回放只证明交互，投影应另查 ORBIT 导入用例。

演练 · 对照 [`fixture · controls, trace, recovery, exact replay, export and viewport checks`](../web/observatory/storm/controls.spec.ts)。在文件内搜索链接文字，先读输入和最后一条断言。
