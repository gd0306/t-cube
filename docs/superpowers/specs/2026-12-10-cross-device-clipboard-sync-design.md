# T-Cube 跨设备加密剪贴板同步设计文档（macOS ↔ Windows）

- **日期**：2026-12-10
- **状态**：待维护者审批
- **目标版本**：待规划（首版聚焦纯文本跨端实时同步）

---

## 1. 背景、意图与核心痛点

许多用户同时使用 macOS 和 Windows 办公（例如 Mac 查资料／写文档、Windows 跑 IDE／业务系统）。跨电脑传递一段文字、命令、SQL 或链接时，目前往往要依赖两端登录 IM 互发消息或购买专用硬件，割裂且低效。

T-Cube 已经在 macOS 与 Windows 上完整具备**剪贴板会话历史、立方体外长按 Ctrl 1 秒快捷历史直贴、以及敏感凭证检测（`isSensitiveText`）**。在此基础上引入**默认关闭、端到端加密、免账号配对、开箱即用**的跨设备剪贴板同步，能够实现“Mac 上 `⌘C` → 0.2 秒内 Windows 直接 `Ctrl+V`，同时每条历史记录清晰标记来源设备”的丝滑体验。

---

## 2. 目标、非目标与反目标

### 目标（Goals）
1. **零门槛开箱即用**：普通用户无需购买服务器、无需注册账号；默认内置官方免费端到端加密盲中继（`https://tcube.gd306.cn/api/clipboard-sync`），一键生成同步密钥并在另一台电脑粘贴开启即可连通。
2. **真共享且可控**：
   - 默认模式（手感 B）：对端复制纯文本后，本机自动收到并写入系统剪贴板，直接 `Ctrl+V` / `⌘V` 即可粘贴；同时进入剪贴板历史列表并标记来源设备名（如 `[MacBook]`、`[Office-PC]`）。
   - 提供可切换开关：**「收到其他设备内容时自动写入本机剪贴板」**（关闭时仅静默写入历史列表，不覆盖当前剪贴板，靠长按 `Ctrl` 快捷面板或历史窗口按需挑选）。
3. **严格隐私与端到端加密（E2EE）**：
   - 同步功能**默认关闭**。
   - 文本正文与设备名在客户端本地加密（AES-256-GCM）后才离开本机；中继服务器仅看到房间路由 ID、序号与盲密文，无法解密任何内容，且纯内存暂存、不落盘、不记录明文或密文内容日志。
   - 默认复用现有敏感凭证过滤（`isSensitiveText`）：疑似 API Key、私钥、JWT 等自动跳过同步；同时允许用户在剪贴板历史中对单条记录**手动点击「发送到同步设备」**（带二次确认提示）。
4. **防死循环与高稳定**：收到远端剪贴板写入本机系统剪贴板时走自身写入抑制机制，绝不反手回传造成乒乓循环；网络断开、休眠唤醒、暂停历史记录等场景优雅恢复。
5. **自建友好与服务端防滥用**：设置页「高级设置」支持自定义中继地址，仓库提供单文件零依赖服务端与部署配置；公开官方中继具备严格内存硬上限、TTL 自动淘汰、体积限制与双层限流，确保单机小服务器稳定运行。

### 非目标（Non-Goals）
- **首版不同步图片、文件或富文本（RTF/HTML）**：仅同步纯文本（UTF-8，单条上限 64 KiB，与现有剪贴板历史单条限制一致）。
- **不做用户账号／登录／云端历史永久存档**：同步是“实时瞬时接力”，不是云端网盘。
- **不做局域网 mDNS 自动发现**：首版统一走 HTTPS 盲中继，避免公司网络 AP 隔离、跨 VLAN 与防火墙排查成本；架构上不排斥未来扩展。
- **不同步已有历史全量**：新设备刚开启同步时，仅拉取中继里最近缓冲的未过期条目（或从当前序号起接收新条目，见第 6 节约定），不上传开启前已有的旧历史。

### 反目标（Anti-Goals — 即使技术上可用也视为失败）
- 出现回环同步（A 推给 B，B 写剪贴板后又推回 A 无限循环）。
- 同步密钥、设备密文或任何中继认证凭据被导出进 `ConfigurationArchive` 配置备份文件。
- 服务端因为陌生人或异常客户端刷请求而打满内存、打满磁盘或拖垮同机 `tcube.gd306.cn` 官网与反馈服务。
- macOS 与 Windows 加解密参数或 JSON 编码不一致导致一端发出、另一端解密失败。

---

## 3. 备选方案对比（Approaches）

在讨论阶段评估了三种方案：

| 方案 | 核心机制 | 优点 | 缺点与取舍 |
| :--- | :--- | :--- | :--- |
| **方案一（已选定）**：HTTPS 盲中继 + `asyncio` 长轮询 + E2EE | 客户端用同步密钥派生 `roomId` 与 `encKey`，AES-256-GCM 加密后通过 HTTPS `POST /push` 推送、`GET /poll` 长轮询（25s）拉取；内置官方中继并支持自定义自建地址 | Python 服务端零第三方依赖；Swift `URLSession` 与 Node `fetch` 零第三方依赖；穿透公司 HTTP 代理与休眠唤醒最稳；延迟 < 200ms；免注册开箱即用 | 服务端为单机内存有界缓冲，定位个人与中小规模公开中继，不做多节点分布式集群 |
| **方案二**：WebSocket 实时中继 | 服务端引入 `websockets` / `ws` 库，Nginx 配 Upgrade 转发，客户端维护持久连接与心跳 | 协议头开销略小 | 需引入额外依赖；休眠唤醒与企业代理下假连接探测更复杂；低频文本同步体感无优势 |
| **方案三**：纯局域网直连（mDNS） | 同局域网广播发现并点对点 HTTP 传输 | 无需公网服务器 | 办公网 AP 隔离、Wi-Fi/有线跨 VLAN、Windows 防火墙极易不通，排查体验差 |

**选定原因**：方案一在“普通用户零门槛可用”、“双端与服务端零第三方依赖”、“跨网络稳定性”和“现有 `82.156.8.14` 运维复用度”四个维度同时达到最优。

---

## 4. 跨端加密与传输协议（macOS ↔ Windows 逐字节互通规范）

为保证 Swift `CryptoKit` 与 Node.js `node:crypto` **零第三方依赖且 100% 互通**，所有参数严格锁定如下：

### 4.1 同步密钥（Sync Key）格式
- 用户点击「生成」时，客户端生成 **16 字节（128-bit）密码学安全随机数**，编码为 Base32（RFC 4648 无填充、小写，共 26 字符）并格式化为易读短横线形式，前缀固定：`tcube-` + 5 组字符（例如 `tcube-abcd-efgh-ijkl-mnop-qrst-uvwx-yz` 或 4 组 6-7 字符；**规范化规则**：去除首尾空白、不区分大小写？为兼容手动输入与自定义高熵口令，规定**去首尾空白后直接使用 UTF-8 字节，长度必须在 16–128 字符之间**；一键生成固定输出 `tcube-` + 4 组 6 位小写字母数字，如 `tcube-7k9m2x-p4q8n3-v6w2r9-b5c8t4`，熵 ≥ 120 bit）。
- 同步密钥仅保存在本机隔离凭据文件，**绝不写入 `configuration.json`，绝不进入配置导出／备份**。

### 4.2 密钥派生（HKDF-SHA256）
使用 `HKDF-SHA256`（Swift `CryptoKit.HKDF<SHA256>` 与 Node `crypto.hkdfSync('sha256', ...)` 均原生内置）：
- `IKM`：`UTF-8(syncKey.trim())`
- `salt`：`UTF-8("t-cube-clipboard-sync-salt-v1")`
- 派生两把**域隔离**的 32 字节密钥：
  1. **房间路由与访问令牌派生**：
     - `roomKey = HKDF-SHA256(ikm, salt, info = "t-cube-clip-room-v1", len = 32)`
     - `roomId = lowercase_hex(SHA256(UTF-8("id:") || roomKey))`（64 位小写 hex，用于 URL/路由）
     - `authToken = lowercase_hex(SHA256(UTF-8("auth:") || roomKey))`（64 位小写 hex，放在请求头 `X-TCube-Sync-Auth`，服务端仅保存 `SHA256(authToken)` 与首条创建的房间绑定校验，防止知道 `roomId` 的探测请求写入，且不泄露 `encKey`）
  2. **端到端内容加密密钥**：
     - `encKey = HKDF-SHA256(ikm, salt, info = "t-cube-clip-enc-v1", len = 32)`（**永不离开客户端**）

### 4.3 密文载荷格式（AES-256-GCM）
1. 明文 JSON（UTF-8 编码）：
   ```json
   {
     "v": 1,
     "messageId": "550e8400-e29b-41d4-a716-446655440000",
     "deviceId": "8f2a9c10-...",
     "deviceName": "MacBook Pro",
     "text": "SELECT * FROM orders LIMIT 20;",
     "sentAt": 1765296000000
   }
   ```
   - `v`：固定整数 `1`
   - `messageId`：客户端生成的 UUIDv4 字符串（用于接收端幂等去重）
   - `deviceId`：本机首次启用时生成并持久化的 UUIDv4（用于过滤自身回显，即使两台设备同名也不会误判）
   - `deviceName`：设备展示名（UTF-8，裁剪空白后 1–32 字符）
   - `text`：纯文本正文（UTF-8 ≤ 64 KiB，非全空白）
   - `sentAt`：发送时 Unix 毫秒时间戳
2. 加密：
   - 每次发送生成全新 **12 字节随机 Nonce**（IV）。
   - AAD（附加认证数据）：`UTF-8("t-cube-clip-v1:" + roomId)`（防止密文跨房间重放）。
   - 使用 `AES-256-GCM(key = encKey, nonce = 12B, plaintext, aad)` 输出 `ciphertext` 与 **16 字节 `tag`**。
   - 打包字节流：`nonce (12B) || ciphertext || tag (16B)`，编码为标准 Base64 字符串放入请求字段 `ciphertext`。
   - **互通测试向量要求**：在 macOS `CubeCoreTests` 和 Windows `windows/tests/` 中放入**同一组固定输入（`syncKey`、`nonce`、明文 JSON）的跨端互验测试向量**，保证 Swift 与 Node 的派生结果、密文和解密结果逐字节一致。

### 4.4 HTTP API 契约（盲中继）

所有接口均走 HTTPS（自定义自建地址允许 `http://localhost` / `http://127.0.0.1` / `http://[::1]` 用于本地调试，其余强制 `https://`，与现有 AI Base URL 安全策略一致）。

1. **推送消息：`POST {baseURL}/v1/push`**
   - Headers：`Content-Type: application/json`，`X-TCube-Sync-Room: <roomId>`，`X-TCube-Sync-Auth: <authToken>`
   - Request Body：
     ```json
     {
       "messageId": "uuid-v4",
       "ciphertext": "<base64>"
     }
     ```
   - 限制：整包 ≤ 128 KiB，`ciphertext` Base64 解码后 ≤ 96 KiB。
   - Response `200 OK`：
     ```json
     { "ok": true, "seq": 42, "serverTime": 1765296000123 }
     ```
   - 幂等：同房间相同 `messageId` 重复推送直接返回原 `seq`，不重复入队。

2. **长轮询拉取：`GET {baseURL}/v1/poll?since={seq}&epoch={epoch}&wait={seconds}`**
   - Headers：`X-TCube-Sync-Room: <roomId>`，`X-TCube-Sync-Auth: <authToken>`
   - 参数：
     - `since`：非负整数；首次连接尚未同步过时传 `since=latest`（服务端返回当前 `epoch`、`latestSeq` 与空 `items`，避免刚打开开关就莫名把半小时前的旧文本覆盖进当前剪贴板；之后所有新消息从 `since=<latestSeq>&epoch=<epoch>` 起实时拉取）。
     - `epoch`：可选，服务端为每个内存房间实例生成的随机标识（16 位小写 hex）。当房间因 30 分钟空闲淘汰重建或服务重启而生成新 `epoch` 时，即使新房间的 `latestSeq >= since`，服务端也能通过 `epoch` 不匹配立刻识别重置。
     - `wait`：0–25 秒（服务端强制钳制到 `[0, 25]`）
   - 行为：
     - 若客户端携带了非空 `epoch` 且与当前房间 `epoch` 不一致（房间重置／服务重启），服务端**不挂起**，立即返回 `200 OK`、`reset: true`、新 `epoch`、当前 `latestSeq` 以及新房间内全部未过期 `items`（客户端按 `messageId` 去重、按 `deviceId` 过滤自身消息后应用，并更新本地 `(epoch, latestSeq)` 游标，彻底杜绝静默漏消息）；
     - 否则若房间内存在 `item.seq > since` 的未过期条目，立即返回 `200 OK`；
     - 否则挂起协程等待事件唤醒，最长 `wait` 秒后返回空 `items`、当前 `epoch` 与 `latestSeq`（`200 OK`）。
   - Response `200 OK`：
     ```json
     {
       "ok": true,
       "epoch": "9f4c2a1b8e7d6c5a",
       "reset": false,
       "latestSeq": 42,
       "items": [
         { "seq": 42, "messageId": "uuid-v4", "ciphertext": "<base64>", "createdAt": 1765296000123 }
       ]
     }
     ```

3. **健康检查 / 连接测试：`GET {baseURL}/v1/health`**
   - Response `200 OK`：`{ "ok": true, "version": 1 }`（不暴露房间数、内存等敏感统计信息）。

---

## 5. 服务端架构与防滥用设计（`server/clipboard-sync/`）

单文件零第三方依赖 Python 3.10+ `asyncio` 服务，直接适配现有 `82.156.8.14` 运维规范：

- **部署文件清单与现有 `website/` 集成边界（工程决策）**：
  - `server/clipboard-sync/clipboard_sync_server.py`（纯标准库 `asyncio` + `hashlib` + `hmac` + `json`，不依赖 pip 包）
  - `server/clipboard-sync/t-cube-sync.service`（独立 systemd 单元，开启 `NoNewPrivileges=true`、`PrivateTmp=true`、`ProtectSystem=strict`）
  - `server/clipboard-sync/deploy.sh`（**独立部署脚本**，不纳入 `website/deploy.sh`，避免每次更新官网静态页时重启中继、清空在线用户的内存房间）
  - `server/clipboard-sync/nginx-clipboard-sync.conf`（独立 Nginx location 片段：`location /api/clipboard-sync/` 反代 `http://127.0.0.1:8789/`，`proxy_read_timeout 45s`、`proxy_buffering off`、`client_max_body_size 128k`，供自建用户直接复用；并在仓库 `website/nginx/t-cube-site-https.conf` 中通过可选 `include /etc/nginx/t-cube-clipboard-sync*.conf;` 引入，确保后续重跑 `enable-https.sh` 不会覆盖同步路由）
  - `server/clipboard-sync/README.md`（自建部署说明）
- **内存与防滥用硬边界**（均支持环境变量覆盖）：
  - **纯内存、零落盘**：不写文件、不接数据库、不打印消息正文或 `authToken` 日志。
  - **房间缓冲**：单房间最多保留最近 **20 条**密文，单条 TTL **30 分钟**，房间空闲 30 分钟自动销毁。
  - **全局硬上限**：最大全局缓冲字节数 **32 MiB**、最大活跃房间数 **4,000**；超出时按 LRU 淘汰最久未活跃房间。
  - **速率与连接限流**：
    - 单 IP 推送速率：令牌桶，突发 10 次、持续 2 次／秒；
    - 单房间推送速率：每分钟最多 30 次；
    - 单房间并发长轮询上限：8 个设备连接（超出返回 `429`）；
    - 单 IP 并发长轮询上限：20 个连接（超出返回 `429`）。
  - **鉴权防串扰**：房间首次 `push` 或 `poll` 创建时绑定 `SHA256(authToken)`；后续若同 `roomId` 传入不匹配的 `authToken`，直接返回 `403`（常量时间比较 `hmac.compare_digest`）。

---

## 6. 客户端行为、状态机与防循环设计（macOS & Windows 对齐）

### 6.1 数据模型与本地存储
1. **剪贴板历史条目扩展**：
   - macOS `ClipboardHistoryEntry`（`Sources/CubeCore/ClipboardHistory.swift`）：新增 `public let sourceDeviceName: String? = nil`（`nil` 表示本机复制；非空表示来自该远端设备名）。
   - Windows `ClipboardHistoryEntry`（`windows/src/shared/clipboard-history.ts`）：新增 `sourceDeviceName?: string`。
   - 剪贴板 7 天可选归档（`ClipboardArchive`）：向后兼容反序列化，可选保存 `sourceDeviceName`；旧归档文件无此字段时正常解码为 `nil` / `undefined`。
2. **同步配置与密钥隔离存储**（均**不纳入** `ConfigurationArchive` 导出备份）：
   - 配置文件：`clipboard-sync-settings.json`（macOS：`~/Library/Application Support/T-Cube/`；Windows：`%APPDATA%\T-Cube\`）
     - `version: 1`
     - `enabled: boolean`（默认 `false`）
     - `deviceId: string`（首次自动生成 UUIDv4）
     - `deviceName: string`（默认本机主机名，去 `.local` 后缀，上限 32 字符）
     - `autoApplyToClipboard: boolean`（默认 `true`，对应「收到其他设备内容时自动写入本机剪贴板」）
     - `skipSensitiveText: boolean`（默认 `true`，对应「自动跳过疑似密钥、Token 或私钥等敏感文本」）
     - `customServerURL: string`（默认 `""` 空串，空串时使用内置官方中继 `https://tcube.gd306.cn/api/clipboard-sync`）
   - 密钥文件：`clipboard-sync-secret.json`
     - macOS：独立 `0600` 权限 JSON 文件（与 `AICredentialsStore` 相同模式）。
     - Windows：经 Electron `safeStorage`（DPAPI）加密保存（与 `AICredentialsStore` 相同模式）。
   - 损坏文件保护：配置文件或密钥文件损坏时保留原文件、不静默覆盖，并在设置页显示可读错误横幅。

### 6.2 防死循环与剪贴板交互（核心不变量）
1. **本机复制 → 自动推送**（**与「暂停剪贴板记录」的联动决策**）：
   - 自动出站同步直接挂接在现有双端 `ClipboardHistoryRecorder` 的非自身写入新文本回调上（复用既有的密码管理器排除、`ConcealedType` / Windows 排除格式过滤与 `performOwnWrite` / `markSelfWrite` 抑制）。
   - **当用户通过菜单栏／托盘主动点击「暂停剪贴板记录」时**：自动出站同步随之一并暂停（与用户“临时暂停复制隐私采集”的直觉保持一致，并在同步设置页状态条明确提示「剪贴板记录已暂停，自动外发同步已随同暂停」）；入站仍按 `autoApplyToClipboard` 决定是否写入系统剪贴板，且历史中已有条目的手动「发送到同步设备」仍可使用。
   - 当本机剪贴板监听器捕获到**非自身写入**的新纯文本时：
     - 若同步未启用或未配置密钥：不做任何网络请求。
     - 若文本 UTF-8 > 64 KiB 或全空白：跳过。
     - 若 `skipSensitiveText == true` 且 `isSensitiveText(text) == true`：跳过自动上传（并在最近状态提示“已跳过 1 条疑似敏感文本”）。
     - 若该文本刚好等于最近一次刚从远端收到并写入本机剪贴板的文本（双重保险：既走 `performOwnWrite` 抑制系统监听器，又做 `lastReceivedText` 短窗口 3 秒去重）：绝不回传。
     - 通过串行队列加密后调用 `POST /v1/push`；失败时记录最近错误状态，不弹窗打断用户，不无限重试旧剪贴板（最多轻量重试 1 次）。
2. **远端拉取 → 接收处理**：
   - 长轮询收到新 `items` 后逐条处理：
     - 用 `encKey` + `AAD` 解密；解密失败（例如密钥不匹配或损坏）跳过该条并提示“存在无法解密的消息，请确认两端同步密钥一致”。
     - 若 `payload.deviceId == localDeviceId` 或 `payload.messageId` 已在最近已处理集合（LRU 200 条）中：忽略。
     - 校验 `payload.text` 非空且 UTF-8 ≤ 64 KiB，裁剪 `payload.deviceName` 为 1–32 字符。
     - **写入剪贴板历史**：调用 `recordRemoteText(text, sourceDeviceName: payload.deviceName, at: ...)`（即使当前剪贴板历史处于暂停状态？**决策**：如果剪贴板历史处于启用状态，写入历史并带来源设备标签；若用户手动暂停了剪贴板历史记录，仍尊重用户暂停意愿不写入历史，仅按 `autoApplyToClipboard` 决定是否写入系统剪贴板，并在设置页提示“建议保持剪贴板历史开启以查看多端来源记录”）。
     - **写入系统剪贴板**：当 `autoApplyToClipboard == true` 时，取本批最新一条非本机有效消息，调用现有 `performOwnWrite`（Windows）或 `recorder.ignoreNextChange` / 自写标记（macOS）将 `payload.text` 写入系统剪贴板。这样监听器不会把它当成用户新复制内容再次上传！
   - **暂停／休眠／退避重连**：
     - 同步关闭或应用退出时立即取消长轮询连接。
     - 系统休眠（`willSleep` / `suspend`）时暂停轮询，唤醒（`didWake` / `resume`）后立即重启轮询。
     - 网络失败或收到 `429`/`5xx` 时采用指数退避（2s → 4s → 8s → 16s → 上限 30s），恢复后重置退避。
3. **手动单条发送**：
   - 在剪贴板历史（macOS `ClipboardHistoryView` / Windows `clipboard-history.ts`）的条目操作区，当跨设备同步已启用且已配置密钥时，提供 **「发送到同步设备」** 按钮：
     - 若该条命中 `isSensitiveText(entry.text)`，先弹明确二次确认（“检测到可能包含密钥、令牌或敏感凭证，确定通过端到端加密同步到其他设备吗？”），确认后再调用 `pushManual(entry.text)`（绕过自动跳过开关）。

### 6.3 UI 集成点（macOS & Windows 对齐）
1. **设置页新增独立分组／入口：「跨设备同步」**（或并入剪贴板／独立侧边栏项 —— **设计决策**：作为独立侧边栏页「跨设备同步」，放在「AI 助手」下方、「配置与备份」上方，视觉层级清晰且不拥挤）：
   - 顶部状态栏：连接状态点（未启用 / 已连接 / 连接中 / 异常及原因）+ 上次收发时间 + 「测试连接」按钮。
   - 总开关：「启用跨设备剪贴板同步（纯文本 · 端到端加密）」。
   - 本机名称输入框（1–32 字符）。
   - 同步密钥区域：
     - 已保存密钥显示掩码（如 `已配置：••••c8t4`）+ 「清除密钥」；
     - 输入框支持粘贴已有密钥（至少 16 字符），右侧提供 **「生成新密钥」**（生成后在当前编辑草稿中提供一键「复制密钥」按钮，保存后只写不回显）。
   - 行为开关：
     - 「收到其他设备内容时自动写入本机剪贴板（可直接粘贴）」（默认开启）
     - 「自动跳过疑似密钥、Token 或私钥等敏感文本（推荐）」（默认开启）
   - 折叠区「高级设置」：
     - 中继服务器地址（留空默认使用官方端到端加密中继 `https://tcube.gd306.cn/api/clipboard-sync`，可填入自建地址，校验 `https://` 或 `localhost`）+ 「恢复默认地址」。
   - 隐私说明卡片：明确告知“默认关闭；端到端加密；中继仅内存暂存 30 分钟不落盘；同步密钥绝不随配置备份导出”。
2. **剪贴板历史与快捷历史面板标签**：
   - 当条目存在 `sourceDeviceName` 时，在条目元信息行显示紧凑设备徽章（如 `MacBook Pro`），本机条目保持简洁不加冗余标签（或仅在存在远端条目时区分），避免视觉噪音。
   - 剪贴板历史顶部增加可选筛选或与现有搜索联动（按设备名或正文均可检索）。

---

## 7. 留给实现阶段决定的细节（Left to the Builder）

以下细节不改变核心行为，可由实现计划按平台惯例决定：
- SwiftUI 与 Windows CSS 中设备徽章的具体色值、圆角和图标样式（需同时适配浅色／深色与高对比度模式）。
- 服务端 `clipboard_sync_server.py` 内部路由表写法与单元测试框架（推荐 Python 标准库 `unittest`）。
- macOS 剪贴板历史中「发送到同步设备」按钮的具体排布（图标按钮或操作栏次级按钮）。

---

## 8. 验证与安全验收标准

1. **跨端加解密互验（必测）**：Swift `CryptoKit` 测试套件与 Node `node:crypto` 测试套件共享同一组固定测试向量，验证 `roomId`、`authToken`、`encKey` 及 `AES-256-GCM` 密文逐字节一致、篡改 AAD/密文必报错。
2. **防回环验证（必测）**：模拟远端消息到达 → 写入本机剪贴板 → 验证剪贴板监听器不触发 `push`；紧接着本机复制新文本 → 验证正常触发 `push`。
3. **敏感文本保护验证（必测）**：自动模式下包含 `sk-...` / `BEGIN PRIVATE KEY` / JWT 的剪贴板文本被跳过不发出网络请求；手动点击发送经确认后可加密发出。
4. **备份隔离验证（必测）**：`ConfigurationArchive` 导出备份中不包含 `clipboard-sync-settings.json` 与 `clipboard-sync-secret.json`。
5. **服务端防滥用与长轮询验证（必测）**：Python 自动化测试覆盖正常推拉、长轮询即时唤醒、相同 `messageId` 幂等、错误 `authToken` 返回 `403`、超大载荷返回 `413`、TTL 过期与 32 MiB/房间数 LRU 淘汰、以及触发速率/并发限流返回 `429`。
6. **部署与真机跨端实测**：将 `t-cube-sync.service` 与 Nginx `/api/clipboard-sync/` 部署到 `82.156.8.14` 后，分别在实体 Mac 和 Windows 上填入同一同步密钥，实测双向 `⌘C` → `Ctrl+V` 与 `Ctrl+C` → `⌘V` 延迟、设备标签展示、关闭“自动写入剪贴板”开关、以及断网恢复。
