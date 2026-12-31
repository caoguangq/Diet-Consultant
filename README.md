# 减脂饮食顾问 App

把 一个减脂饮食顾问提示词文档 变成手机上的本地应用：安卓装 APK，iPhone 用 PWA。所有数据保存在手机本地，没有服务器。

## 功能

- 对话：按你的顾问规则回答「今天吃什么」等，支持流式输出，可读取近 14 天标准晨称明细与体重趋势统计
- 拍照 / 选图识别饮食，估热量和蛋白，弹出确认卡，点「确认入库」才写入记录
- 记录：按日期管理每餐和体重（支持斤/公斤）
- 趋势：体重折线、本地体重分析（近 7/30 天变化、周均、距目标）与「让顾问分析一下」AI 解读、安卓 App 可连接阿福 AFU-WL BLE 体重秤（收到稳定体重后弹窗确认再保存）、近 7/14/30 天热量与蛋白柱状图及目标区间
- 设置：AI 模型卡片（增删改、切换、测试连接）、新增模型服务商预设（Command Code / Anthropic 官方 / DeepSeek 官方 / 自定义，Command Code 可拉取模型列表并自动附带会话请求头，支持自定义请求头）、每日目标、顾问规则查看、JSON 导出/导入备份、导入职责说明历史记录

## 开发

```bash
npm install
npm run dev      # 浏览器调试（手机与电脑同 Wi-Fi 时可访问终端打印的局域网地址）
npm test         # 单元测试
npm run build    # 产出 dist/（含 PWA）
```

## 安卓安装

1. 本机已装好的构建环境：
   - JDK 17：`D:/java/jdk-17.0.21.1+2`（设置 `JAVA_HOME=D:\java\jdk-17.0.21.1+2`，并把 `%JAVA_HOME%\bin` 加入 `PATH`）
   - Android SDK：`C:/Android/sdk`（设置 `ANDROID_HOME=C:\Android\sdk`；`android/local.properties` 已有 `sdk.dir=C:/Android/sdk`）
   - 仅构建网页可跳过以上两项；构建安卓 APK 需要它们。
2. 执行：
   ```bash
   npm run build
   npx cap sync android
   cd android && ./gradlew.bat assembleDebug
   ```
3. 把 `android/app/build/outputs/apk/debug/app-debug.apk` 发到手机安装（需允许安装未知来源应用）。
4. 首次打开按引导填入 chh 的 API 密钥；默认模型 `deepseek/deepseek-v4.1-flash`，接口 `https://api.commandcode.ai/provider/v1`。

## iPhone 使用（PWA）

1. 把 `dist/` 目录整个上传到任意 HTTPS 静态托管（如 GitHub Pages、Cloudflare Pages，需支持单页应用回退到 `index.html`）。
2. 用 Safari 打开网址 → 分享 → 「添加到主屏幕」。
3. 数据保存在该浏览器的本地存储中；清除 Safari 网站数据会清空记录，请在「设置 → 数据」定期导出备份。

## 模型配置

- AI 请求走 Anthropic 兼容接口，鉴权头为 `Authorization: Bearer <key>`。
- 在「设置 → AI 模型」可新增其他兼容接口、修改模型名并以卡片方式一键切换；更换模型不需要改代码。
- 密钥只保存在本机 IndexedDB，导出备份时包含密钥，请妥善保管。

## 已知限制

- 无云同步；换机/清除站点数据前请先导出备份。
- 卸载 App 会清空本地数据。
- 依赖上游接口的可用性；网络错误会在对话中提示原因。
- 连接体重秤仅支持安卓 App（iOS PWA / 浏览器无蓝牙接口）；需要蓝牙权限，Android 11 及以下还需定位权限；扫描时请踩一下秤唤醒，且不要同时打开阿福 App。

## 更新记录

### v1.1.0

- 内置默认模型接口（chh），首次启动时填入自己的 API 密钥即可
- 支持 OpenAI 兼容格式接口（如 DeepSeek 官方）与 Anthropic 官方接口预设
- 对话流式输出并展示思考过程
- 顾问规则由个人档案自动生成（通用模板 + 内置经验知识）
- 新的界面样式；体重记录可编辑；记录页日期可直接选择
- 记录编辑弹窗支持份量快捷按钮（半份 / 1 份 / 1.5 份 / 2 份）
- 历史记录导入过滤「未加餐」等无效行

> 注意：本仓库不包含任何 API 密钥。首次启动需在引导页或「设置 → AI 模型 → 默认模型」中填入自己的密钥；也可以新增其他模型（Anthropic 兼容 / OpenAI 兼容）。
