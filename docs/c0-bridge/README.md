# C0 历史材料

仅供冻结版复核。O1 已由 Mini 原生挂载，不要再应用此补丁。详见[当前接入说明](../observatory-live.md)。

此目录是可选的源码集成材料。独立实验室不导入此目录的代码。

在 [Mini-AI-Cloud 9ef5dbf](https://github.com/shouchengzhuang-cmyk/Mini-AI-Cloud/tree/9ef5dbf) 的干净开发工作树中先检查 `git apply --check <install.patch 的实际路径>`。复制本目录下 api、scripts、tests 对应的三个新增文件到 Mini 的同名相对路径，保留原目录与已有文件。用 `git apply` 应用同一补丁，导入和注册可选路由。将 Observatory 的 web/observatory 前端源码与锁文件置于 Mini 同一相对路径，在该目录中运行 npm ci 与 npm run build。其他 Mini 版本须先复核 API 差异。保留 Mini 自身的 scheduler 包，门户不需要替换其模拟器。

随后按[只读部署说明](../../docs/observatory-live.md)启用。该文档中的工程根目录和测试命令指集成后的 Mini 工作树。环境开关缺省关闭。实际部署前请在隔离环境复核角色权限。
