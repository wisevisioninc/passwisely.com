# LeetCode 固定回归样本（Mac）

20题由 leetcode.cn 公开目录（4474条）按种子 `20261020` 分层随机抽取：8 Easy、8 Medium、4 Hard。范围是免费、非隐藏、数字题号且支持普通 Python3 单方法接口的算法题；不代表 SQL/Pandas、付费或交互题的随机覆盖。`manifest.json` 保存获取时间、筛选规则、原文哈希和每个样本文件哈希；`selection-pool.json` 保存3300个候选的最小元数据，离线可以重现抽样顺序。

`cases/` 包含独立中文改写题面、原始接口模板、169个自编正常/边界用例和期望值。测试输入及期望值不进入模型提示。所有来源链接在各题JSON中。未复制完整原文、题解或用户账户数据。

## 离线测试（不访问模型）

在仓库根目录执行：

```sh
npm run test:leetcode
npm run test:leetcode:oracles
```

前者核对20题、抽样顺序、哈希和169个固定期望值，并测试真实会话代码的加载与合成临时转录排除。后者使用独立穷举/随机小输入交叉核验参考实现。Python3、Node>=22及仓库现有依赖即可，不新增依赖。参考实现有意偏重可核验性，不能把其速度当模型性能标准。

## 已保存20题的纯文本链路回归（本机，不调用真实模型）

```sh
node --test test/leetcode/scripts/run-live.test.mjs
# 仅执行20题纯文本回放：
node --test --test-name-pattern="all 20 historical cases" test/leetcode/scripts/run-live.test.mjs
```

回归直接读取现有 `manifest.json` 和20个 `cases/*.json`，使用生产
`LiveSessionService → ConversationContext → ProcessingHelper → OpenAI SDK → fetch`
到真实本机 HTTP SSE 服务；不替换生产的会话、提示组装或流解析代码。
账户令牌、采集适配器及返回内容均为合成样本，fetch 仅允许访问该次测试
拥有的 loopback 监听地址，失败也不会改用公网或真实模型。SSE 字节分片、
每题单次请求、完整文本还原、Python 语言指令、样本哈希及无转录上下文均会核对。
另有三题合成转录回放保留401拒绝、长度截断、不完整流的具体失败原因，验证
不会静默重试或把部分答案标记为完成。监听端、连接、会话、计时器和临时结果
在测试结束后释放；测试不会读取 App 账户缓存或钥匙串。

**这20次回放只验证传输链路和历史样本兼容性，不是20题答案正确率、Kimi响应速度、
真实公网可用率或原生界面实测。** 合成返回内容明确标记 `TRANSPORT_REPLAY_ONLY`，
临时结果测试后删除；已有真实模型报告仍保留在 `reports/`，不能混用两类结果。

## Mac 截图题面和原生测试

```sh
npm run test:leetcode:fixtures
```

打开 `http://127.0.0.1:8771/fixtures/`，用下拉框/上一题/下一题切换；URL hash可直达某一题。服务只监听本机，仅允许题面、manifest和样本JSON，不能访问结果或账户文件。

原生回归步骤：

1. 打开待测 Mac 包，核对版本及模型，保持音频关闭。
2. 每题使用 Start Over 开始独立测试，粘贴题面和接口，请求完整 Python3 Solution、简短思路与复杂度。
3. 检查 Thinking → 流式内容 → 完成；确认代码不截断、复制能取回完整Markdown、切换标签和滚动不丢回答。
4. 截图测试时先让题面全屏，点击 Take Screenshot，确认预览仅有测试内容，再选择 Include screenshots + Solve。
5. 记录每次成功/失败和原始回答，不选择最好一次或静默重试。原生UI采样时延仅是观察上界，不能当网络首字时延。

真实系统音频/麦克风和ASR另测；这些静态算法题及合成文本不能证明真实ASR准确率。

## 可复用真实问答脚本（会消耗模型额度）

```sh
node test/leetcode/scripts/run-live.mjs --dry-run --context text
node test/leetcode/scripts/run-live.mjs --live --transport http-stream --context text \
  --base-url http://127.0.0.1:3014/api \
  --token-file /private/tmp/passwisely-test-token.json \
  --out /private/tmp/passwisely-test-run-NEW
```

令牌文件需为显式提供的0600 JSON文件 `{"token":"..."}`，也可提供 `PASSWISELY_BENCH_TOKEN` 环境变量；不要提交或贴出令牌。脚本不读取App账户缓存，不解密钥匙串。`--help` 提供gRPC及题目过滤参数。结果目录必须不存在；串行执行，无应用层自动重试或换模型。

脚本复用生产 `ConversationContext → LiveSessionService → ProcessingHelper`。HTTP流式模式显式关闭尚未发请求的gRPC通道；gRPC模式显式指定目标，避免混用测试和生产服务。`--context text` 对全部选中题目只提交题面和代码模板；不传该参数时默认 `--context synthetic`，保留原来的按题号交替纯文本与标明的合成系统/麦克风最终文本，并验证临时文本不进入模型。这些是合成转录回放，不启动Recall或真实采集，也不覆盖原生渲染。

保存完整答案、实际模型、请求ID、样本哈希、首内容及总耗时、可获得的usage、失败原因。生成完成不等于答案正确；报告必须分开模型可用率和代码判定。

## 保存代码的隔离判定

每个结果命名 `*.answer.json`，至少含 `slug` 与 `answer`（完整Markdown）或 `fullAnswer`。执行前阅读代码及脚本：

```sh
python3.12 test/leetcode/scripts/sandbox_selftest.py
python3.12 test/leetcode/scripts/judge.py \
  --results /private/tmp/passwisely-test-run-NEW --allow-execution --boundary
```

仅在macOS `sandbox-exec` 可用时运行生成代码：拒绝默认权限、网络及任意文件访问，限制CPU/文件大小/文件描述符，8秒强制结束；模型子进程只得到输入，不得到期望输出。隔离不可用会标记 `unverified`，不会退回本机裸执行。此判定只证明固定功能用例，不证明全部输入或复杂度。2699/1249/721使用性质校验，允许不同合法解。原始结果保留，判定结果拒绝覆盖。

结果默认保存在 `results/` 的新子目录且被忽略；审阅后可另存脱敏报告。不得放入账户、API Key、私有截图或原始真实音频。

判题使用 Python≥3.10（本轮使用3.12.14），以支持现代Python类型注解；低版本标记未验证，不能当作模型算法失败。`--boundary` 额外启用四个回归用例，覆盖两棵 2000 节点深树、相邻回文和中间有间隔的回文。冻结的 169 个用例保持不变。本地 driver 不提高默认递归限制，深树失败不代表 LeetCode 服务使用相同配置。

本轮实测报告见 [reports/mac-leetcode-20.md](reports/mac-leetcode-20.md)。20次模型调用采用原生Mac手输链路，未在本轮重测真实ASR或截图提交AI。

若回答记录标明中断、失败、未正常结束或仅保留部分内容，即使已经收到可执行的代码块，判题也计为失败。旧版只含题目标识和答案的记录仍可用于离线功能检查。

## 回文和图构造错题的离线复查

```sh
# 只交叉核对参考答案，Linux 和 Mac 均可运行，不读取模型答案
python3 test/leetcode/scripts/verify_counterexamples.py --self-check

# 完成上面的 Mac 沙箱自检后，对文本、截图各自的结果目录分别运行
python3.12 test/leetcode/scripts/verify_counterexamples.py \
  --results /private/tmp/passwisely-test-run-NEW --allow-execution
```

脚本穷举由 `abc` 组成的长度 1–6 的字符串及所有合法 k，共 6,015 组，包含相邻和间隔回文。另测 2,000 个连续 `a`、k=2 的上界输入。图题枚举三点连通图，每条候选边可缺失、待赋权或固定为 1 或 4，目标距离取 1–6，共 324 组。短串用递归枚举区间，图题用穷举赋权计算直达和经中间点两条路径的最短距离，分别与仓库参考实现交叉核对。

两个目标题在同一个目录内各需一份 `*.answer.json`，其他题不参与本项统计。脚本仅通过 `judge.evaluate` 分批隔离判题，向标准输出写入 JSON 汇总，不调用模型。缺题、重复、失败或未验证均返回非零退出码。这组补充用例单独计分，保留原有固定回归和边界测试。
