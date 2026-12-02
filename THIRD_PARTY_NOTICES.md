# 第三方组件说明

本项目新编写的工作台代码使用根目录 `LICENSE` 中的 MIT 许可证。第三方组件保留各自的版权和许可条款。

## Electron

- 项目：<https://www.electronjs.org/>
- 源码与许可证：<https://github.com/electron/electron/blob/main/LICENSE>
- 本项目声明的开发依赖：`electron` 45.6.0。
- Electron 本体采用 MIT 许可证，并包含 Chromium、Node.js 及其他第三方组件；这些组件并不全部采用同一种许可证。
- 使用 `npm run package:win` 分发应用时，应保留 Electron 目录中生成的 `LICENSE`、`LICENSES.chromium.html` 及其他适用许可通知。本说明不替代这些文件。

## @electron/packager

- 源码与许可证：<https://github.com/electron/packager>
- 本项目声明的开发依赖：`@electron/packager` 20.3.1。
- 许可证：BSD-2-Clause。
- 仅用于构建 Windows 目录包，不构成工作台业务运行模块。

## Node.js

- 项目与许可信息：<https://nodejs.org/>、<https://github.com/nodejs/node/blob/main/LICENSE>。
- 桌面程序使用 Electron 内嵌的 Node.js；从源码构建时使用开发者安装的 Node.js。
- Node.js 本体采用 MIT 许可证，完整许可证文件包含其第三方依赖通知。

## 界面字体

样式中使用本机字体优先级和通用字体回退；本项目未打包商业字体文件。CSS 中提及的字体家族名称不表示随项目分发该字体。

## 参考应用与外部服务

现有管理器作为本地静态与实际界面观察来源，其清单标记 `UNLICENSED`、`private: true`。本项目不分发原代码、V8 字节码、授权密钥、品牌素材、原插件或原应用携带的 FFmpeg。原项目的第三方许可声明也不能授权重新分发原项目本体。

用户自行配置的模型接口、网页账号和外部素材链接由相应服务商提供。工作台许可证不包含这些服务的额度、使用许可或外部素材版权。

重新分发前，应以实际安装版本、锁文件和最终目录包中的第三方许可文件为准；新增依赖时同步更新本说明。

## 可选 FFmpeg

通过用户本机安装的 FFmpeg 子进程处理本地媒体；不随MIT程序包分发其二进制。FFmpeg许可证取决于具体构建和组件，测试机器的构建启用了GPL。官方说明：https://github.com/FFmpeg/FFmpeg/blob/master/LICENSE.md 。适配器独立编写，参考其官方过滤器和concat文档。

## 网页协议研究参考

- URL token codec协议与播放信息结构参考：[ihmily/doubao-nomark](https://github.com/ihmily/doubao-nomark/tree/0307a98fb529fa0feed53a5944218515831978dd)，固定版本MIT，Copyright (c) 2026 Hmily。Node适配为 `electron/video-url-codec.mjs`，完整许可保留在 [doubao-nomark-MIT.txt](docs/licenses/doubao-nomark-MIT.txt)。未执行其Python程序，也未分发其运行时；URL解码不构成视频画面无水印的保证。
- aispace三步下载信息的请求/响应字段参考：[yht-cdd/doubao-seedance-15s](https://github.com/yht-cdd/doubao-seedance-15s/tree/1ead77143daf727ba0663bfdfe78d159eab725ae)，原仓库为GPL-3.0。本项目只记录短协议事实并独立实现Node/Electron解析，没有复制、打包或运行其注入程序；全页首vid读取反例未采用。具体许可边界、固定版本和局限见 [公开研究来源](docs/WEB_REFERENCES.md)。

- 项目：[Roins-hub/dola-pool](https://github.com/Roins-hub/dola-pool/tree/fd2f8f5c19ead0f7747d179b34b8235824d1a6aa)。
- 固定研究版本：`fd2f8f5c19ead0f7747d179b34b8235824d1a6aa`；已核对 MIT 许可证，版权为 2026 Roins-hub contributors。
- 用于核对公开网页控件、登录信号与模型参数协议。本项目的 Node/Electron 驱动独立实现，没有捆绑其 Python 运行时，也没有采用验证码处理或地区限制规避逻辑。具体依据与限制见 [公开研究来源](docs/WEB_REFERENCES.md)。
