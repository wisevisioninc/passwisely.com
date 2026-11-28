# PassExam

PassExam 是独立的 macOS 应用，使用 PassWisely 账号。未登录时打开应用，会显示登录与注册窗口。登录成功后窗口隐藏，应用继续在菜单栏后台运行，不自动显示题目界面，并自动选择主显示器开始采集。已登录状态下重新打开应用也会自动开始采集。可从菜单栏主动查看结果、结束采集或选择其他显示器；手动选择显示器时仍需确认上传用途。自动采集需要 macOS 的屏幕录制权限，未授权时不会上传截图，可从菜单栏打开权限设置。

采集开始后立即截图，后续两次采集至少相隔 60 秒。同一时间只处理一张截图，截图上传至 PassWisely，由服务端提取题目、生成答案并保存到当前账号，随后在网站控制台的「PassExam 题目」中显示。菜单栏持续显示采集状态。遇到临时网络错误时，会在下一次采集时尝试上传新截图。练习结束时选择「结束本次采集」。锁屏、休眠、退出、登出或所选显示器断开也会结束采集。

## 账号、支付与题目

在 PassWisely 官网注册或登录后进入控制台，选择「PassExam 题目」查看当前账号的题目和参考答案。页面每次读取 30 条，可持续加载更早的题目，直到浏览完整历史。桌面端使用同一账号。保持该面板打开并可见时，控制台约每 30 秒检查一次新结果，也可以手动刷新。

PassExam 共用 PassWisely 的 Supabase Auth、用户资料、支付订单和积分余额。通过控制台「积分与套餐」购买的积分可用于 PassExam 的识别和答题。题目和答案存放在独立的 `passexam_questions` 表，截图去重记录存放在 `passexam_image_cache` 表，两张表都关联同一个 Supabase 用户 ID。

## 构建

```sh
npm ci
npm run passexam:build
```

构建产物写入 `release/passexam/`，采用本地临时签名。如已下载匹配版本和架构的 Electron ZIP，可以将 `PASSEXAM_ELECTRON_DIST` 指向存放 ZIP 的目录。只需检查编译时，运行 `npm run passexam:stage`。

## PassWisely 服务端

部署该版本前，先在目标 Supabase 数据库按顺序应用尚未执行的迁移 [0012_passexam.sql](../website/supabase/migrations/0012_passexam.sql) 和 [0013_passexam_history.sql](../website/supabase/migrations/0013_passexam_history.sql)，并确认默认共享模型支持图片输入。桌面端默认沿用 PassWisely 的 HTTPS API 地址。开发环境可以用 `PASSWISELY_API_URL` 指定测试服务的 API 基地址。

- `POST /api/desktop/passexam` 接收不超过 6 MiB 的 PNG 或 JPEG，使用 PassWisely 桌面账号鉴权和现有模型点数规则。
- 服务端先提取可读题面，以 Markdown 保留段落、列表、公式、表格和代码缩进。截图像素、字体和图片位置无法通过 Markdown 原样复刻。题目关键内容缺失或无法辨认时跳过。
- 服务端按账号缓存相同截图的哈希，并在识别后按规范化题面去重。不同截图识别为同一道题时复用答案。新题的识别和答题各调用一次模型。
- `GET /api/account/passexam` 支持按游标翻阅当前账号的完整历史。迁移 0013 取消了 300 条自动裁剪限制，保留迁移时仍存在的记录及后续结果。此前裁剪掉的结果需要从备份恢复。
- `GET /api/desktop/passexam` 返回桌面端最近 30 条结果。截图用于模型处理，PassExam 的数据库仅保存题面、答案和哈希。
