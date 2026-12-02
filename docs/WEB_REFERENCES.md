# 网页协议研究与第三方来源

网页驱动、账号隔离与任务状态由本项目独立实现。公开研究用于核对控件、字段和协议事实；原应用专有代码、字节码、插件及本机观察记录不随仓库和下载包分发。

## URL token codec

- 来源：[ihmily/doubao-nomark](https://github.com/ihmily/doubao-nomark/tree/0307a98fb529fa0feed53a5944218515831978dd)。
- 固定版本：`0307a98fb529fa0feed53a5944218515831978dd`。
- 许可证：MIT，Copyright (c) 2026 Hmily；全文保留于 [doubao-nomark-MIT.txt](licenses/doubao-nomark-MIT.txt)。
- 对应 Node 适配：`electron/video-url-codec.mjs`。不执行来源项目的 Python 程序，不分发其运行时。解析出的下载来源不保证画面没有平台标识。

## aispace 下载字段研究

- 来源：[yht-cdd/doubao-seedance-15s](https://github.com/yht-cdd/doubao-seedance-15s/tree/1ead77143daf727ba0663bfdfe78d159eab725ae)。
- 固定版本：`1ead77143daf727ba0663bfdfe78d159eab725ae`，来源仓库为 GPL-3.0。
- 本项目仅参考请求与响应的短字段事实并独立实现 Node/Electron 解析，没有复制、打包或运行其注入程序；没有采用全页首个视频 ID 作为当前任务结果。

## Dola 网页控件研究

- 来源：[Roins-hub/dola-pool](https://github.com/Roins-hub/dola-pool/tree/fd2f8f5c19ead0f7747d179b34b8235824d1a6aa)。
- 固定版本：`fd2f8f5c19ead0f7747d179b34b8235824d1a6aa`。
- 许可证：MIT，Copyright (c) 2026 Roins-hub contributors。
- 用于核对公开网页控件、登录信号与模型参数协议。本项目驱动独立编写，没有捆绑其 Python 运行时，没有采用验证码处理或地区限制规避逻辑。

这些引用不代表任何服务商认可本项目，也不包含外部服务的账号、订阅、生成额度或素材许可。适用组件与版本以锁文件和 [第三方说明](../THIRD_PARTY_NOTICES.md) 为准。
