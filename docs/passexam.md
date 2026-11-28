# PassExam

PassExam 提供 macOS 和 Windows 客户端，可从官网或控制台的「下载应用」标签页下载。未登录时，客户端显示登录与注册窗口。登录成功后应用继续在 macOS 菜单栏或 Windows 系统托盘运行。采集期间可查看结果、结束采集或在确认上传用途后选择其他显示器。macOS 菜单还提供屏幕录制权限设置入口。

采集开始后立即截图，后续两次采集至少相隔 60 秒。同一时间只处理一张截图。PassExam 服务端提取题目、生成答案并保存到当前账号，结果显示在 PassExam 网站控制台。菜单栏持续显示采集状态。遇到临时网络错误时，会在下一次采集时尝试上传新截图。练习结束时选择「结束本次采集」。锁屏、休眠、退出、登出或所选显示器断开也会结束采集。

## 账号、支付与题目

在 PassExam 网站或桌面端创建 PassExam 账号，然后在另一端使用同一个账号。控制台的「题目与答案」标签页每次读取 30 条题目和参考答案，可继续加载更早记录。保持该标签页打开并可见时，控制台约每 30 秒检查一次新结果，也可以手动刷新。

两个产品可共用同一个 Supabase 项目。PassExam 的账号、登录会话、积分账本、订单及题目使用 `passexam_` 专属表。同一个邮箱可以在两个产品分别注册并设置不同密码。站点使用各自的认证 Cookie，桌面端按 PassExam API 地址保存登录会话。控制台沿用 PassWisely 的套餐和支付宝、微信收款流程。新 PassExam 订单使用 `PE` 前缀，回调在 PassExam 域名核验并入账。

从旧的共享版本切换时，需要用新 PassExam 账号重新登录。旧共享账号、余额和历史的迁移属于单独的数据操作。

## 构建

```sh
npm ci
PASSEXAM_API_URL=https://passwisely.com/passexam/api npm run passexam:build -- --platform mac --arch arm64
PASSEXAM_API_URL=https://passwisely.com/passexam/api npm run passexam:build -- --platform mac --arch x64
PASSEXAM_API_URL=https://passwisely.com/passexam/api npm run passexam:build -- --platform win --arch x64
```

构建产物写入 `release/passexam/`。macOS 默认生成带临时签名的 DMG 安装包，需要 ZIP 时可加 `--target zip`。Windows 生成 NSIS 安装程序。应用先验证服务端发布的产品标识，再进行登录或传输。已下载匹配版本和架构的 Electron ZIP 时，可用 `PASSEXAM_ELECTRON_DIST` 指定存放目录。只需检查编译时，运行 `npm run passexam:stage`。

## 独立部署 PassExam 服务端

PassExam 使用 `https://passwisely.com/passexam`、独立部署目录和独立 Worker 实例。用有迁移权限的数据库连接，在现有 Supabase 项目依次应用 [专属业务表](../website/supabase/passexam/0015_shared_project_tables.sql) 和 [独立认证](../website/supabase/passexam/0016_independent_account_auth.sql)。这两项迁移新增 PassExam 数据库对象。该部署路径从 0015 开始，旧版独立项目所用的 0014 授权脚本需要跳过。旧版共享题目及订单保留在原处，如需迁移，先核验归属。

在 PassExam 部署目录的 `website` 下准备私有的 `.env.passexam` 文件。运行时读取这些绑定：

- `PASSEXAM_PUBLIC_SITE_URL=https://passwisely.com/passexam` 用于构造支付回调、找回密码链接和网页会话路径。
- `PASSEXAM_SUPABASE_URL` 和服务端专用 `PASSEXAM_SUPABASE_SECRET_KEY` 指向现有 Supabase 项目。项目密钥保存在部署环境，PassExam 服务端通过允许列表访问自己的表和 RPC。
- `PASSEXAM_RESEND_API_KEY` 和 `PASSEXAM_PASSWORD_RESET_FROM` 用于找回密码邮件。发件地址必须由邮件服务验证。
- 生产环境配置 `PASSEXAM_AUTH_CLIENT_IP_HEADER`，使用代理强制覆盖的单值客户端 IP 请求头启用每来源认证限速。例如在 PassExam 的 Nginx 站点设置 `proxy_set_header X-Real-IP $remote_addr` 并使用 `X-Real-IP`。
- Kimi 视觉配置使用 `PASSEXAM_AI_DEFAULT_PROVIDER=kimi`、`PASSEXAM_AI_DEFAULT_MODEL=kimi-k3.1-pro` 和服务端 `PASSEXAM_KIMI_API_KEY`。PassExam 直接请求 Moonshot。同一密钥的两个产品共用供应商账户的额度和计费。
- 可将现有商户凭证配置到 `PASSEXAM_ALIPAY_*` 和 `PASSEXAM_WECHAT_PAY_*`。支付回调位于 `/passexam/api/payments/alipay/notify` 和 `/passexam/api/payments/wechat/notify`。

```sh
pnpm install --frozen-lockfile
pnpm run build:passexam
pnpm run start:passexam
```

构建脚本设置 `/passexam` 基础路径。启动脚本用 `SITE_PRODUCT=passexam` 运行独立实例，默认监听 `127.0.0.1:3014`。在 HTTPS 站点仅代理精确路径 `/passexam` 和前缀 `/passexam/`，将完整 URI 传给 Worker，并仅转发 PassExam 的 `pe_access` 会话 Cookie。PassWisely 的网站启用脚本面向它自己的部署。

下载地址由 [PassExam Nginx 下载配置](../website/nginx/passexam-downloads.conf) 提供。将已校验的安装包写入单独的下载版本目录，按配置中的文件名发布，再切换 `/srv/passexam-downloads/current`。在 PassExam 的 Nginx 路径配置中载入下载配置。

- `GET /passexam/api/passexam/product` 提供 PassExam 客户端校验服务端产品用的公开标识。
- `POST /passexam/api/desktop/passexam` 接收不超过 6 MiB 的 PNG 或 JPEG，使用 PassExam 桌面会话和独立积分账本。
- 服务端先提取可读题面，以 Markdown 保留段落、列表、公式、表格和代码缩进。截图像素、字体和图片位置无法通过 Markdown 原样复刻。题目关键内容缺失或无法辨认时跳过。
- 服务端按账号缓存相同截图的哈希，并在识别后按规范化题面去重。不同截图识别为同一道题时复用答案。新题的识别和答题各调用一次模型。
- `GET /passexam/api/account/passexam` 支持按游标翻阅当前账号的完整历史。
- `GET /passexam/api/desktop/passexam` 返回桌面端最近 30 条结果。截图用于模型处理，PassExam 的数据库仅保存题面、答案和哈希。
