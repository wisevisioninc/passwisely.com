# PassExam

PassExam 使用自己的账号和 macOS 应用。未登录时打开应用，会显示 PassExam 登录与注册窗口。登录成功后窗口隐藏，应用继续在菜单栏后台运行。已授予 macOS 屏幕录制权限时，登录成功或重新打开已登录的应用会开始采集主显示器。菜单栏可查看结果、结束采集或在确认上传用途后选择其他显示器，也提供录屏权限设置入口。

采集开始后立即截图，后续两次采集至少相隔 60 秒。同一时间只处理一张截图。PassExam 服务端提取题目、生成答案并保存到当前账号，结果显示在 PassExam 网站控制台。菜单栏持续显示采集状态。遇到临时网络错误时，会在下一次采集时尝试上传新截图。练习结束时选择「结束本次采集」。锁屏、休眠、退出、登出或所选显示器断开也会结束采集。

## 账号、支付与题目

在 PassExam 网站或桌面端创建 PassExam 账号，然后在另一端使用同一个账号。网页控制台每次读取 30 条题目和参考答案，可继续加载更早记录。保持该面板打开并可见时，控制台约每 30 秒检查一次新结果，也可以手动刷新。

PassExam 的 Supabase 项目持有独立的用户、登录会话、积分账本、订单及题目。同一个邮箱可以分别注册两个产品。站点使用各自的认证 Cookie，桌面端按 PassExam API 地址保存登录会话。已配置独立商户时，控制台支持通过支付宝和微信支付购买 PassExam 积分。

从旧的共享版本切换时，需要用新 PassExam 账号重新登录。旧共享账号、余额和历史的迁移属于单独的数据操作。

## 构建

```sh
npm ci
PASSEXAM_API_URL=https://passexam.example.com/api npm run passexam:build
```

将示例地址换成已部署的 PassExam HTTPS API 基地址。构建产物写入 `release/passexam/`，采用本地临时签名。应用先验证服务端发布的产品标识，再进行登录或传输。已下载匹配版本和架构的 Electron ZIP 时，可用 `PASSEXAM_ELECTRON_DIST` 指定存放目录。只需检查编译时，运行 `npm run passexam:stage`。

## 独立部署 PassExam 服务端

为 PassExam 使用独立的 HTTPS 域名、部署目录、Worker 实例及 Supabase 项目。在新的 PassExam Supabase 项目按文件名顺序应用 [数据库迁移](../website/supabase/migrations/)，然后应用 [PassExam Data API 授权](../website/supabase/passexam/0014_service_role_data_api_grants.sql)，注册密码找回跳转地址 `https://<PassExam 域名>/?reset=password`。

在 PassExam 部署目录的 `website` 下准备私有的 `.env.passexam` 文件。运行时读取这些绑定：

- `PASSEXAM_PUBLIC_SITE_URL` 为 PassExam 网站的 HTTPS 根域名。
- `PASSEXAM_SUPABASE_URL`、`PASSEXAM_SUPABASE_PUBLISHABLE_KEY` 和 `PASSEXAM_SUPABASE_SECRET_KEY` 指向独立 Supabase 项目。
- `PASSEXAM_AI_DEFAULT_PROVIDER`、`PASSEXAM_AI_DEFAULT_MODEL` 和该模型服务的独立密钥。模型须支持图片输入，模型密钥变量采用 `PASSEXAM_` 前缀。
- 支付使用独立的 `PASSEXAM_ALIPAY_*` 和 `PASSEXAM_WECHAT_PAY_*` 绑定。支付回调注册到 PassExam 域名。

```sh
pnpm install --frozen-lockfile
pnpm run build:passexam
pnpm run start:passexam
```

启动脚本用 `SITE_PRODUCT=passexam` 运行独立实例，默认监听 `127.0.0.1:3014`。HTTPS 代理将 PassExam 域名转发至该实例。PassWisely 的网站启用脚本面向它自己的部署。

- `GET /api/passexam/product` 提供 PassExam 客户端校验服务端产品用的公开标识。
- `POST /api/desktop/passexam` 接收不超过 6 MiB 的 PNG 或 JPEG，使用 PassExam 桌面会话和独立积分账本。
- 服务端先提取可读题面，以 Markdown 保留段落、列表、公式、表格和代码缩进。截图像素、字体和图片位置无法通过 Markdown 原样复刻。题目关键内容缺失或无法辨认时跳过。
- 服务端按账号缓存相同截图的哈希，并在识别后按规范化题面去重。不同截图识别为同一道题时复用答案。新题的识别和答题各调用一次模型。
- `GET /api/account/passexam` 支持按游标翻阅当前账号的完整历史。迁移 0013 取消了 300 条自动裁剪限制，保留迁移时仍存在的记录及后续结果。此前裁剪掉的结果需要从备份恢复。
- `GET /api/desktop/passexam` 返回桌面端最近 30 条结果。截图用于模型处理，PassExam 的数据库仅保存题面、答案和哈希。
