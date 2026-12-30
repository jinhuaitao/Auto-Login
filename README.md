# AgentScope 登录调度台

部署在 **Cloudflare Workers** 上的管理网站，用于按计划自动登录 [AgentScope Platform](https://platform.agentscope.io)。支持批量添加账号、为每个账号单独配置 Cron 表达式或固定间隔、自动执行登录、记录每次执行结果，并提供完整的中文管理界面。

> 自动登录严格走目标站点的正常登录接口，不绕过验证码、二次验证或其他访问控制。请确保你拥有所管理账号的合法使用权，并遵守目标站点的服务条款。

## 界面预览

| 总览 | 账号管理 |
| --- | --- |
| ![总览](docs/screenshots/overview.png) | ![账号管理](docs/screenshots/accounts.png) |
| 登录日志 | 首次初始化 / 登录 |
| ![登录日志](docs/screenshots/logs.png) | ![登录](docs/screenshots/login.png) |

## 功能

- **账号管理**：添加、编辑、删除、启用/停用、搜索与筛选；批量导入（每行 `账号----密码`，也支持 Tab / 英文逗号分隔，支持读取 TXT / CSV 文件）。
- **独立调度**：每个账号可单独选择 Cron 表达式（5 字段）或固定间隔（分钟 / 小时 / 天），支持 IANA 时区（默认 `Asia/Shanghai`），保存前可预览未来 5 次执行时间。
- **自动登录**：由 Durable Object Alarm 在最早到期的账号时间点自动唤醒，原子认领后调用目标站点登录接口，并用返回的访问令牌调用用户信息接口校验会话；随后读取 `/api/v1/users/me/credits`，把**可兑换贡献值**（`redeemable_score`）和可用 Credits 写入日志与账号状态。**不使用 Cloudflare 原生 Cron Trigger**。
- **执行日志**：记录触发方式（定时 / 手动）、状态、HTTP 状态码、耗时、结果信息、错误码、目标用户、可兑换贡献值、可用 Credits；支持按账号、状态、触发方式、时间范围、关键词筛选，分页与 CSV 导出。
- **总览仪表盘**：账号数量、今日成功/失败、近 7 天成功率与趋势图、即将执行列表、最近执行、下次 Alarm 唤醒时间与上次执行状态。
- **安全**：账号密码使用 AES-256-GCM 加密后存入 D1，接口永不回显；管理员密码 PBKDF2-SHA256 加盐哈希；随机会话 Cookie（HttpOnly / SameSite=Lax / HTTPS 下 Secure）；登录失败限流；同源校验；CSP 等安全响应头。

## 技术栈与结构

- **运行时**：Cloudflare Workers + D1 + Durable Objects（Alarm 调度）+ Workers Static Assets；`wrangler.jsonc` 中没有 `triggers.crons`
- **后端**：原生 ESM JavaScript（`worker/`），`cron-parser` 负责按时区计算每个账号的 Cron 表达式
- **前端**：React 19 + Vite 7（`client/`），无外部字体 / CDN 依赖
- **测试**：`node:test` + Wrangler 本地 D1（25 个后端用例）、Playwright Core + 本机 Chrome（浏览器端到端）

```text
.
├── worker/
│   ├── index.js       # Worker 入口：API 路由、Durable Object 类导出
│   ├── scheduler-do.js     # Scheduler Durable Object：Alarm、同步、到期执行与重排
│   ├── scheduler-client.js # Worker 侧调用调度器（sync / status / run-due）
│   ├── schema.js      # D1 表结构（首次请求时自动初始化）
│   ├── auth.js        # 管理员初始化/登录/会话/限流/改密
│   ├── crypto.js      # PBKDF2 口令哈希、AES-256-GCM 凭据加解密
│   ├── accounts.js    # 账号 CRUD、批量解析与导入
│   ├── schedule.js    # 账号 Cron 表达式 / 固定间隔校验与下一次执行时间计算
│   ├── target.js      # AgentScope Platform 登录客户端
│   ├── service.js     # 到期执行、日志、总览、CSV 导出
│   └── http.js        # JSON 响应、错误、Cookie、同源校验
├── client/            # React 管理界面
├── tests/
│   ├── worker.test.cjs
│   └── e2e.cjs
├── wrangler.jsonc     # Worker、D1 自动绑定、Durable Object 绑定与迁移、静态资源
├── vite.config.js
├── .dev.vars.example
└── package.json
```

## 本地开发

要求：Node.js ≥ 22.12（或 20.19+）、npm、`openssl`。

```bash
npm install

# 生成本地凭据加密密钥
cp .dev.vars.example .dev.vars
# 编辑 .dev.vars，把 CREDENTIALS_KEY 换成：
openssl rand -base64 32

# 构建前端并启动本地 Worker（http://127.0.0.1:8787）
npm run dev
```

首次打开页面会进入「创建管理员账号」，创建后即可使用。本地 D1 数据保存在 `.wrangler/state/`。

> 本地 `wrangler dev` 会启动 `Scheduler` Durable Object，**Alarm 会自动按时触发**，无需额外定时器。也可以在总览页点击「立即检查到期任务」手动触发一次。
>
> 线上部署后同样由 Durable Object Alarm 驱动，不需要也不会创建 Cloudflare Cron Trigger。

常用命令：

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 构建前端并启动 `wrangler dev`（8787 端口） |
| `npm run build` | 仅构建前端到 `dist/client` |
| `npm run check` | 构建 + `wrangler deploy --dry-run`，校验产物与绑定 |
| `npm run deploy` | 构建并部署到 Cloudflare Workers |
| `npm test` | 运行后端测试（使用临时本地 D1，不污染开发数据） |

## 部署到 Cloudflare Workers

前置：已有 Cloudflare 账号，本机执行过 `npx wrangler login`（或设置 `CLOUDFLARE_API_TOKEN`）。

```bash
# 1. 登录
npx wrangler login

# 2. 配置凭据加密密钥（Worker Secret，只保存在 Cloudflare 服务端）
openssl rand -base64 32 | npx wrangler secret put CREDENTIALS_KEY

# 3. 构建并部署
npm run deploy
```

部署说明：

1. `wrangler.jsonc` 中的 D1 绑定故意**不写 `database_id`**，首次 `wrangler deploy` 会自动创建并绑定名为 `agentscope-auto-login` 前缀的 D1 数据库；Wrangler 会把生成的 ID 写回配置文件。
2. 数据表在第一次 API 请求或调度器首次访问时通过 `CREATE TABLE IF NOT EXISTS` 自动创建，**无需单独执行 D1 迁移**。
3. `wrangler.jsonc` 通过 `durable_objects.bindings` 绑定 `Scheduler` 类，并用 `migrations`（`new_sqlite_classes`，标签 `v1`）在首次部署时自动创建 SQLite 存储的 Durable Object，**不需要手动创建命名空间或执行迁移命令**。
4. 部署配置中**没有 `triggers.crons`**，不会产生任何 Cloudflare Cron Trigger。新增、修改、删除或启用账号后，Worker 会调用调度器的 `/sync` 接口，按最早的 `next_run_at` 设置 Alarm；Alarm 触发后自动执行到期账号并重排下一次。
5. 部署完成后访问 Wrangler 输出的 `https://agentscope-auto-login.<你的子域>.workers.dev`，创建管理员即可。总览页「调度器」卡片会显示「已排程 / 空闲 / 上次执行异常」以及下次唤醒时间。
6. 如果通过 **Cloudflare Dashboard 连接 GitHub** 部署：资源同样会被自动创建，但 `database_id` 不会写回仓库。之后若改用本地 `wrangler deploy`，需要先把 Dashboard 中的 D1 ID 填回 `wrangler.jsonc`，否则会再创建一套空数据库。
7. **`CREDENTIALS_KEY` 必须妥善保存且保持不变**。更换密钥后，已有账号的密文将无法解密；此时手动执行会记录「凭据解密失败」，需要编辑账号重新保存密码。

### 环境变量

| 名称 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `CREDENTIALS_KEY` | Secret | 无（必需） | 32 字节密钥，Base64 或 64 位 Hex；未配置时无法保存/解密账号密码，界面会提示 |
| `TARGET_BASE_URL` | Var | `https://platform.agentscope.io` | 目标站点地址，仅允许 HTTPS |
| `LOG_RETENTION_DAYS` | Var | `90` | 登录日志保留天数，`0` 表示不自动清理（每次调度执行时清理过期日志） |

修改 `vars` 可直接编辑 `wrangler.jsonc` 后重新部署；修改 `CREDENTIALS_KEY` 使用 `npx wrangler secret put CREDENTIALS_KEY`。

## 目标站点登录流程

实现前已对目标站点实际探测（2026-12-30）：

1. `POST https://platform.agentscope.io/api/v1/auth/login`，JSON 请求体 `{ "account": "<账号>", "password": "<密码>" }`。**账号为小写邮箱且区分大小写**；本项目保存时统一转为小写，已有大写账号会在首次请求时自动转为小写。
2. 成功响应中的 `data.accessToken` 用于 `GET /api/v1/auth/userinfo`（`Authorization: Bearer <token>`）校验会话，并读取昵称/用户名。
3. 使用同一令牌调用 `GET /api/v1/users/me/credits`，读取 `data.redeemable_score`（可兑换贡献值）与 `data.balance_credits`（可用 Credits）；成功消息会显示为「登录成功 · 用户名 · 可兑换贡献值 8（可用 Credits 264）」。
4. 目标站点当前登录流程没有验证码字段；若账号或密码错误返回 `401`，响应形如 `{"error":{"code":"ASP.AUTH.UNAUTHORIZED","message":"invalid credentials",...}}`，失败日志会附带目标错误码与 `request_id`。

本项目的错误映射：

| 场景 | 日志状态 | 错误码 |
| --- | --- | --- |
| 登录成功且会话校验通过 | 成功 | — |
| 登录成功但用户信息接口 5xx / 网络异常 | 成功（消息带警告） | — |
| 登录成功但贡献值接口异常 / 解析失败 | 成功（消息带警告，贡献值为空） | — |
| 账号或密码错误（401） | 失败 | `INVALID_CREDENTIALS` |
| 账号被禁止 / 需要额外验证（403） | 失败 | `FORBIDDEN` |
| 目标站点限流（429） | 失败 | `RATE_LIMITED` |
| 目标站点 5xx | 失败 | `TARGET_ERROR` |
| 请求超时（登录 15s / 用户信息 10s） | 失败 | `TIMEOUT` |
| 网络不可达 | 失败 | `NETWORK_ERROR` |
| 返回无法识别的响应 | 失败 | `UNEXPECTED_RESPONSE` |
| 返回令牌但会话校验 401/403 | 失败 | `SESSION_INVALID` |
| 凭据解密失败 / 密钥缺失 | 失败 | `CREDENTIAL_DECRYPT_FAILED` / `ENCRYPTION_KEY_MISSING` |
| 调度配置损坏 | 失败 | `SCHEDULE_ERROR` |

> 如果目标站点后续引入验证码、双因素认证或 OAuth 限制，本项目不会绕过，相应登录会失败并在日志中记录原因。

### 登录返回 401（INVALID_CREDENTIALS）排查

目标站点返回 `401 + ASP.AUTH.UNAUTHORIZED` 表示请求已到达其认证服务但被拒绝。可按下面顺序排查：

1. **确认账号类型**：在无痕窗口打开 `https://platform.agentscope.io/login`，用「邮箱 + 密码」登录（不是 GitHub 按钮）。如果平时用 GitHub 登录，可能并未设置平台密码。
2. **重新保存密码**：在账号管理里编辑该账号，点击密码框右侧眼睛图标核对输入内容（注意首尾空格、大小写、是否被浏览器密码管理器自动填充），留空不会修改密码，重新输入后保存，再点「立即执行」。
3. **直接验证目标站点**（不经过本项目，不显示密码与令牌）：

   ```bash
   python3 scripts/check-target-login.py --account 你的邮箱
   ```

   脚本会分别用「浏览器样式」和「Worker 旧样式」请求头各请求一次：
   - 两种都 401：账号或密码本身不被目标站点接受；
   - 浏览器样式成功、Worker 旧样式 401：请求头风控（本项目已改用浏览器样式请求头，重新部署后再试）；
   - 本地脚本成功、部署后的 Worker 仍 401：Cloudflare 出口 IP 被风控，需要在 Worker 与目标站点之间增加中转出口。

4. 重新部署后，失败日志会附带目标站点的错误码与 `request_id`，便于进一步定位。

> 注意：目标站点登录账号区分大小写，请始终使用全小写邮箱。现在保存账号时会自动转为小写，部署后首次请求也会把已有大写账号迁移为小写。

## 调度机制

- **调度核心**：全局唯一的 `Scheduler` Durable Object（实例名 `global`）持有 Alarm，**完全不使用 Cloudflare Cron Trigger**，也没有 `scheduled()` 处理器。
- **数据源**：D1 `accounts.next_run_at` 是唯一事实来源；调度器只保存「下一次唤醒时间」这一个 Alarm。
- **自动排程**：新增、修改、删除、启用/停用账号或批量导入后，Worker 调用 DO 的 `/sync`，查询 `MIN(next_run_at) WHERE enabled = 1` 并 `setAlarm(最早时间)`；没有启用账号时调用 `deleteAlarm()`。
- **到期执行**：Alarm 触发后调用 `alarm()`，按 `next_run_at <= 当前时间` 取到期账号，每批最多 25 个、批内并发 4，单次唤醒最多连续处理 8 批（200 个账号）；超过上限的剩余账号会把 Alarm 设在过去时间，由 Cloudflare 立即再次唤醒继续处理。
- **原子认领**：先用条件 `UPDATE ... WHERE id = ? AND enabled = 1 AND next_run_at = ?` 推进 `next_run_at`，更新成功才执行登录，避免并发重复执行。
- **并发保护**：`scheduler_locks` 表实现 3 分钟租约的全局锁，防止手动检查与 Alarm 重叠执行；进程异常退出后锁会自动过期。
- **执行后重排**：每批执行结束后再次查询最早 `next_run_at` 并更新 Alarm；若执行抛错，会在 60 秒后重试，避免调度器失去后续唤醒。
- **状态自愈**：总览接口读取 DO 的 `/status` 时会对比 D1 最早到期时间与已存 Alarm，不一致时立即纠正。
- **账号 Cron 表达式**：标准 5 字段（分 时 日 月 周），按账号所选 IANA 时区计算（`cron-parser`）；修改计划或重新启用时，从当前时间起计算下一次执行，不补跑过去的时间。
- **固定间隔**：从计划时间点起保持节奏（例如每 5 分钟，到期后下一次为原定时间 + 5 分钟）；若服务中断导致错过多个周期，只从当前时间重新起算，不会集中补跑。
- **手动执行**：账号的「立即执行」不影响 `next_run_at`；总览页「立即检查到期任务」经由同一个 DO 实例串行执行并重排 Alarm。
- **状态记录**：每次调度执行更新 `scheduler_state`（上次触发时间、到期数、执行数、错误），总览页显示「已排程 / 空闲 / 上次执行异常」、下次唤醒时间与上次执行结果。
- **触发精度**：Cloudflare 可能对 Alarm 有少量延迟（通常数秒内），实际执行时间以日志为准；时间均为未来时间，不会补跑过去漏掉的计划。

## 批量导入格式

每行一个账号，空行和以 `#` 开头的行会被忽略；单次最多 200 行。分隔符优先级：`----` → Tab → 英文逗号（或中文逗号）。

```text
# 推荐写法，密码里可以包含逗号
user1@example.com----My,Pass----123
user2@example.com----another-pass

# 也支持 Tab 或逗号
user3@example.com	pass3
user4@example.com,pass4
```

- 账号去首尾空白，长度 2–128，不能包含空白字符，并统一转为小写；密码长度 1–512，不能包含换行。
- 账号按小写去重；重复账号、格式错误行会跳过并在导入结果中列出行号与原因，不会覆盖已有账号密码。
- 所有账号先使用同一套调度计划导入，之后可在账号列表中逐个修改。

## API 概览

所有 `/api/*` 响应均为 `Cache-Control: no-store`。除 `GET` 外的请求若带有 `Origin` 头，必须与当前站点同源。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/auth/status` | 初始化状态、登录状态、密钥配置状态 |
| POST | `/api/auth/setup` | 首次创建管理员（仅未初始化时可用） |
| POST | `/api/auth/login` | 管理员登录 |
| POST | `/api/auth/logout` | 退出并吊销当前会话 |
| GET | `/api/auth/me` | 当前管理员信息 |
| POST | `/api/auth/password` | 修改管理员密码（吊销其他会话） |
| GET | `/api/overview` | 总览统计、趋势、即将执行、最近日志、下次 Alarm 唤醒时间与调度状态 |
| GET | `/api/accounts` | 账号列表（不含密码） |
| POST | `/api/accounts` | 新增账号 |
| POST | `/api/accounts/batch` | 批量导入 |
| GET / PATCH / DELETE | `/api/accounts/:id` | 查询 / 修改 / 删除账号 |
| POST | `/api/accounts/:id/run` | 立即执行一次登录 |
| GET | `/api/accounts/:id/logs` | 指定账号最近日志 |
| GET | `/api/logs` | 日志分页查询（`page`、`pageSize`、`accountId`、`status`、`triggerType`、`search`、`from`、`to`） |
| GET | `/api/logs/export` | 按同样筛选条件导出 CSV（最多 5000 条） |
| POST | `/api/schedules/preview` | 校验调度配置并预览未来 5 次执行时间 |
| POST | `/api/tasks/run-due` | 经由 Scheduler Durable Object 立即执行一次到期检查并重排 Alarm |

## 安全说明

- **账号密码**：AES-256-GCM，随机 96 位 IV，带版本前缀与附加认证数据（AAD）；密文形如 `v1.<iv>.<ciphertext>`。密钥只保存在 Worker Secret 中，不落库。
- **管理员密码**：PBKDF2-SHA256，100,000 次迭代，16 字节随机盐；使用恒定时间比较。
- **会话**：32 字节随机令牌，D1 只保存其 SHA-256；Cookie 为 `asl_session`，`HttpOnly`、`SameSite=Lax`、HTTPS 下 `Secure`，有效期 7 天；登出或改密后立即失效。
- **登录限流**：同一 IP + 用户名 15 分钟内失败 5 次后锁定 15 分钟（按哈希键存储，不保存明文 IP）。
- **最小暴露**：接口不返回密码或密文；日志不记录访问令牌、刷新令牌或密码；错误信息经过长度截断与控制字符清理。
- **响应头**：静态资源通过 `_headers` 设置 CSP、`X-Frame-Options: DENY`、`nosniff`、`Referrer-Policy`、`Permissions-Policy`；API 响应带 `no-store`。
- **CSV**：UTF-8 BOM 便于 Excel 打开；单元格转义引号，并对以 `= + - @` 开头的内容加前缀 `'` 防止公式注入。

### 已知边界

- 账号密码必须可逆加密才能自动登录；因此 Cloudflare 账号与 `CREDENTIALS_KEY` 的安全性至关重要。
- 仅支持单管理员，无多租户 / 角色权限。
- 没有短信 / 邮箱二次验证或验证码处理能力。
- 调度依赖 Durable Objects Alarm：单次唤醒最多连续处理 8 批（200 个到期账号），更多到期账号会通过立即再次唤醒继续处理；Alarm 触发时间可能有少量延迟，且受 Cloudflare Durable Objects 与 D1 的套餐配额约束。
- 不使用 Cloudflare 原生 Cron Trigger，因此不需要、也不会配置 `triggers.crons`；账号自身的 Cron 表达式仅作为「下一次执行时间」的计算规则。

## 测试

```bash
# 后端 25 个测试（本地 D1 + 假的目标站点 fetch，不访问外网）
npm test

# 构建 + Worker dry-run
npm run check
```

浏览器端到端测试需要先启动本地服务、保持干净的本地数据库，并安装本机 Chrome：

```bash
npm run dev
# 另开终端
node tests/e2e.cjs
```

`tests/e2e.cjs` 覆盖：首次初始化、添加账号、真实目标站点失败登录（无效凭据 → 401 → 日志）、账号详情抽屉、批量导入结果、编辑为固定间隔、停用、总览调度状态、手动到期检查、日志展开、CSV 下载、改密弹窗、登出 / 错误密码 / 重新登录、删除确认，以及移动端布局溢出检查。

后端测试中与调度相关的用例覆盖：账号增删改触发 `/sync`、Alarm 按最早到期时间设置/移动/清除、`/status` 自愈、Alarm 自动执行并重排、超过 25 个到期账号的分批处理、并发锁、Cron 时区计算与固定间隔节奏。

> 端到端测试会写入本地 D1 数据；重新运行前可删除 `.wrangler/state/` 重置本地数据。它假设当前尚未初始化管理员。

## 许可

仅供学习与自用；使用前请确认符合 AgentScope Platform 的服务条款及你所在地区的法律法规。
