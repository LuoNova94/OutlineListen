# 翻页听 · OutlineListen

把 PDF、图片或 Markdown 放进本地书架，边看原文边听普通话朗读。可以从指定页或段落开始，锁屏后继续听，也可以只循环播放某一段。

- **阅读与校正**　PDF 支持纵向连续滚动、收起白边、原文定位和段落高亮。扫描页在设备上识别，校正内容单独保存。
- **朗读与续听**　按页显示准备进度，首段就绪即可播放。支持切换男女声、调整倍速、设置循环范围和保存收听位置。
- **切换书籍**　准备或播放时选另一本书，可以暂停原书并切换，也可以只打开新书的原文。再次准备会复用已经生成的音频。

## 运行前准备

使用 Node.js 24 和 npm。项目包含自定义 Swift 和 Kotlin 原生模块，请使用开发构建。

```sh
git clone https://github.com/LuoNova94/OutlineListen.git
cd OutlineListen/mobile
npm ci
npm run typecheck
npm test
```

默认使用示例应用标识。需要安装自己的版本时，在首次生成原生工程前执行 `cp .env.example .env.local`，编辑其中的 iOS Bundle ID、Android 包名和 URL Scheme。运行 `npx expo config --type public` 可以核对生效的值。iOS 后台任务标识随 Bundle ID 生成。

签名团队在本机 Xcode 中选择。请将证书、私钥和描述文件保存在源码目录外。更改应用标识后需要重新生成原生工程。

### iOS

需要 macOS、Xcode 26.4 或更新版本和 CocoaPods。最低部署版本为 iOS 16.4。在 `mobile/` 运行以下命令。

```sh
npx expo prebuild --platform ios --no-install
(cd ios && pod install)
npm run ios -- --device
```

首次真机安装时，可打开 `ios/app.xcworkspace` 在 Signing & Capabilities 中设置开发团队。若 Hermes 安装遇到路径编码问题，可将项目克隆到英文路径。

iOS 使用苹果系统语音。在「设置 → 默认收听 → 苹果语音」中试听、选择已安装的普通话声音。可在 iPhone 设置中搜索「旁白」，进入「语音」下载更多声音，无需开启旁白。

### Android

需要 Android SDK 37、JDK 17 或 21、Python 3.11 或更新版本及 curl。最低支持 Android 8.0。在 `mobile/` 执行以下命令。

```sh
python3 scripts/prepare-neural-speech.py android
npx expo prebuild --platform android --no-install
npm run android -- --device
```

准备脚本会下载并校验 Sherpa-ONNX 和 Kokoro 的离线资源。模型只在构建时下载，安装后在手机上合成朗读。再次运行时会复用已校验的本地缓存。

## 试一试

1. 从书架导入[样例资料](fixtures/README.md)，或用自己的 PDF。
2. 点「准备朗读」，首段准备完成后点「开始播放」。也可以点「选起点」，选页码或某个段落。
3. 在「播放设置」切换音色和倍速。打开播放器可跳段、拖动进度条和设置循环。
4. 回到书架，打开另一本书，选择「只看原文」或「暂停并切换」。

后台准备时长受操作系统调度影响。已生成的语音保留在设备上，可在应用内清理缓存。

## 项目结构

| 路径 | 内容 |
| --- | --- |
| [mobile/app](mobile/app) | Expo Router 路由 |
| [mobile/src](mobile/src) | 书架、阅读器、播放队列、文本处理和本地数据 |
| [mobile/modules/outline-native](mobile/modules/outline-native) | PDF、OCR、语音和后台播放原生模块 |
| [mobile/tests](mobile/tests) | Node 测试 |
| [fixtures](fixtures) | 自制样例和验证工具 |

更多细节见[技术决策](DECISIONS.md)、[数据库设计](docs/database.md)和[语音样本说明](mobile/assets/ordinal-zh.md)。

## 许可与第三方资源

本项目的原创代码采用 [MIT 许可证](LICENSE)。第三方依赖和模型各自保留原有许可证。Android 构建脚本使用 [Sherpa-ONNX](https://github.com/k2-fsa/sherpa-onnx) 和 [Kokoro 中文模型](https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_1)，将上游模型的 LICENSE 一起复制到资源目录。仓库中的[序号和字母短音频](mobile/assets/ordinal-zh.md)由模型离线生成。苹果系统声音由设备提供。
