# 临时邮箱 API（Agent & 程序调用手册）

本接口支持**单站点多域名**与**多账号分布式集群**。无论集群内有几个账号，你只需**任意一个节点的实际网站 URL（`<BASE_URL>`）+ 该节点的访问密钥（`<ACCESS_KEY>`）**即可读写全部可用域名的邮件；若当前入口不可达，切换至任意备用节点的网址与密钥即可。

> **动态自适应手册**：直接访问已部署站点的 `GET <BASE_URL>/llms.txt`，服务端会自动根据当前访问的实际域名与环境变量动态填充入口地址与限额参数（无需人工改写）。

- **切勿写死域名或端口**：调用前先请求 `GET <BASE_URL>/api/status` 读取实时 `domains`、`serverTime`、`retentionMs` 与 `limits`。
- 无需预先创建邮箱：从 `domains` 任选一个域名拼接随机前缀（`<PREFIX>@<DOMAIN>`）即可收信；仅收不发。
- 所有时间戳均为 **Unix 毫秒**。

---

## 1. 认证方式

除 `/api/connect` 可触发子节点保活外，所有接口必须携带以下请求头（**切勿把密钥放进 URL 参数**）：

```http
Authorization: Bearer <ACCESS_KEY>
```

> 安全限流：连续输入错误密钥会触发防爆破限流并返回 `429`，请遵守响应头 `Retry-After`（秒）。

---

## 2. 接口总览

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/status` | 验证密钥并返回全集群实时可用 `domains`、首选 `domain`、服务端毫秒时间 `serverTime`、`retentionMs` 与 `limits` |
| `GET /api/messages` | 查询邮件列表（按收到时间倒序）；传入 `address` 或 `domain` 时**自动直达归属节点**，不传则并发汇总全部节点 |
| `GET /api/messages/{id}` | 读取单封邮件详情（增加 `text`、`html`、`links`、`images`、`omittedImages`）；跨节点 `id`（形如 `n_xxxx~uuid`）**原样 URL 编码后传入即可** |
| `GET /api/messages/{id}/images/{imageId}` | 带相同 `Authorization` 头读取内嵌图片二进制（需服务端开启 `SAVE_IMAGES=1`） |
| `DELETE /api/messages/{id}` | 删除指定邮件与关联图片，成功返回 **`204 No Content`**（无响应体）；跨节点邮件自动转发至归属节点删除 |
| `GET /api/connect` | 运维接口：仅用于子节点修改环境变量后手动触发一次立即上报，日常收信无需调用 |

---

## 3. 列表查询参数（`GET /api/messages`）

所有参数均可组合使用：

| 参数 | 必填 | 含义与建议 |
| --- | --- | --- |
| `address` | **Agent 强烈建议** | 完整收件地址（忽略大小写，域名必须来自 `/api/status` 的 `domains`）。自动直达单个归属节点，最快最省额度 |
| `domain` | 否 | 筛选单个可用域名下的全部邮件，直达归属节点（不可与不同域名的 `address` 同时传） |
| `since` | 否 | 仅返回 `receivedAt >= since` 的邮件（Unix 毫秒时间戳，取自发信前的 `serverTime`） |
| `q` | 否 | 关键词搜索（收件人、发件人、主题、验证码、正文），最长 200 字、最多 6 个空格分词 |
| `limit` | 否 | 每页条数，`1`～`100`，默认 `30` |
| `cursor` | 否 | 分页游标，原样传回上次响应里的 `nextCursor` 读取更早一页 |

### `GET /api/status` 响应结构（具体数值随实例实际配置动态返回）

```json
{
  "domain": "<FIRST_DOMAIN>",
  "domains": ["<DOMAIN_1>", "<DOMAIN_2>"],
  "serverTime": 1794750000000,
  "retentionMs": 86400000,
  "limits": {
    "rawBytes": 2097152,
    "bodyBytes": 524288,
    "maxMessages": "<CONFIGURED_MAX_MESSAGES>",
    "saveImages": false
  }
}
```

### `GET /api/messages` 响应结构

```json
{
  "messages": [
    {
      "id": "<MESSAGE_ID>",
      "domain": "<DOMAIN>",
      "address": "<PREFIX>@<DOMAIN>",
      "from": "<SENDER_ADDRESS>",
      "fromName": "<SENDER_NAME>",
      "subject": "<SUBJECT>",
      "code": "482619",
      "preview": "<PREVIEW_TEXT>",
      "status": "received",
      "receivedAt": 1794750001000,
      "expiresAt": 1794836401000
    }
  ],
  "nextCursor": null,
  "serverTime": 1794750002000,
  "degradedDomains": ["<OFFLINE_DOMAIN_IF_ANY>"]
}
```

> **关于 `degradedDomains`**：仅当全域名并发查询且个别子节点离线/超时时才会出现该字段，响应仍正常返回其余在线节点的邮件。Agent 选收件域名时应避开其中列出的域名。

### `GET /api/messages/{id}` 附加字段

- `text`：纯文本正文
- `html`：原始 HTML 正文
- `links`：已提取的验证/确认链接数组，形如 `[{"url": "https://...", "text": "Verify"}]`
- `images`：已保存的内嵌图片列表（`id`、`contentId`、`contentType`、`size`、`url`）
- `omittedImages`：未保存的内嵌图片数量

---

## 4. Agent 标准取验证码与信息流（防卡死 / 防误判）

1. **动态拿域名与时间**：调 `GET <BASE_URL>/api/status`，读取实时 `domains` 与 `serverTime`（**绝不写死域名**）。
2. **生成一次性地址**：从 `domains` 任选一个域名，拼接 8～12 位小写字母数字前缀，并记录 `since = serverTime - 5000`（留 5 秒时钟容差，必须是 13 位毫秒时间戳）。
3. **触发目标网站发信**：填入该地址发送验证邮件。
4. **精准轮询**：调 `GET <BASE_URL>/api/messages?address=<URL编码完整地址>&since=<since>&limit=5`，建议间隔 `3s → 5s → 10s` 退避，总超时 `120s`。
   - 返回 `200` 且 `messages: []` 仅表示邮件尚未送达，继续退避轮询，不要当作错误。
5. **按顺序解析结果（避免空等）**：
   - 核对 `messages[0]` 的 `from` / `subject` 匹配目标服务。
   - 若 `messages[0].code` 非空，直接取用，无需再查详情。
   - 若 `messages[0].code` 为空（例如验证邮件只有确认链接），**立即**调 `GET <BASE_URL>/api/messages/<encodeURIComponent(id)>`，优先读 `links`，再读 `text` / `html`（跨节点 `id` 如 `n_xxx~uuid` 必须保留前缀原样传入）。
   - 若 `messages[0].status === "too_large"`，说明原信超限未存正文，需告知用户或重发。
6. **用完清理**：验证成功后调 `DELETE <BASE_URL>/api/messages/<encodeURIComponent(id)>` 清理临时邮件。

---

## 5. 错误码自纠与容错决策表（Agent 必读）

所有失败响应统一返回 `{"error": {"code": "...", "message": "..."}}`：

| HTTP 状态码 | `error.code` | Agent 必须执行的自纠动作 |
| --- | --- | --- |
| `400` | `INVALID_REQUEST` | **参数/域名纠偏**：重新调 `/api/status` 核对 `domains`；确认 `address` 含 `@` 且 URL 编码；确认 `since` 为 13 位毫秒；清空旧 `cursor` 后重查 |
| `401` | `UNAUTHORIZED` | **立刻停止重试！**（连错 5 次触发 60 秒 429 锁定）直接提示检查 `ACCESS_KEY` |
| `404` | `NOT_FOUND` | 邮件已删除或过期，停止读取该 `id`；如在等新信请重新查列表 |
| `429` | `RATE_LIMITED` | 读取 `Retry-After`（秒）休眠后再试；若因密钥错误导致则先核对密钥 |
| `502` / `503` / `504` | `UPSTREAM_BAD_RESPONSE` / `UPSTREAM_UNAVAILABLE` / `UPSTREAM_TIMEOUT` | **跨节点容灾切换**：对同一域名最多退避重试 2 次（3s 间隔）；若仍失败说明该域名所属节点暂时离线，**立即改选 `domains` 中另一个非离线域名（避开 `degradedDomains`）重新生成地址并重发验证信** |
| `503` | `DOMAIN_NOT_CONFIGURED` / `DATABASE_NOT_BOUND` | 服务端配置缺失，停止重试并将 `error.message` 报告给用户 |
| 网络中断 / 超时 | 本地请求异常 | 重试 2 次；若当前入口持续不可达且配置了备用节点网址，直接切换到备用节点入口重试 |

---

## 6. 开箱即用代码示例（全部从环境变量与 `/api/status` 动态获取）

### cURL

```sh
BASE="<BASE_URL>"
KEY="<ACCESS_KEY>"

# 1. 获取实时可用域名与服务端时间戳（毫秒）
curl -sS -H "Authorization: Bearer $KEY" "$BASE/api/status"

# 2. 按完整地址轮询最新邮件（替换 <PREFIX>、<DOMAIN>、<SERVER_TIME>）
curl -sS -H "Authorization: Bearer $KEY" \
  "$BASE/api/messages?address=<PREFIX>%40<DOMAIN>&since=<SERVER_TIME>&limit=5"

# 3. 读取完整详情与提取出的 links（跨节点 id 原样传入）
curl -sS -H "Authorization: Bearer $KEY" \
  "$BASE/api/messages/<MESSAGE_ID>"

# 4. 用完删除（成功返回 204）
curl -sS -X DELETE -H "Authorization: Bearer $KEY" \
  "$BASE/api/messages/<MESSAGE_ID>"
```

### Node.js（零写死域名，自动轮询 + 清理）

```js
const BASE = process.env.MAIL_URL.replace(/\/+$/, '');
const KEY = process.env.MAIL_KEY;

async function mailApi(path, method = 'GET') {
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${KEY}` },
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error?.message || `HTTP ${res.status}`);
    err.status = res.status;
    err.retryAfter = Number(res.headers.get('Retry-After')) || 0;
    throw err;
  }
  return data;
}

export async function waitForVerification({ prefix = 'ag' + crypto.randomUUID().slice(0, 8), timeoutMs = 120000 } = {}) {
  const status = await mailApi('/api/status');
  const domain = status.domains?.[0] || status.domain;
  const address = `${prefix}@${domain}`;
  const since = status.serverTime;

  return {
    address,
    async poll() {
      const deadline = Date.now() + timeoutMs;
      let delay = 3000;
      while (Date.now() < deadline) {
        const params = new URLSearchParams({ address, since: String(since), limit: '5' });
        try {
          const { messages } = await mailApi(`/api/messages?${params}`);
          if (messages?.length) {
            const latest = messages[0];
            const detail = latest.code ? null : await mailApi(`/api/messages/${encodeURIComponent(latest.id)}`);
            return {
              id: latest.id,
              code: latest.code || '',
              links: detail?.links || [],
              text: detail?.text || latest.preview,
              cleanup: () => mailApi(`/api/messages/${encodeURIComponent(latest.id)}`, 'DELETE'),
            };
          }
        } catch (err) {
          if (![429, 502, 503, 504].includes(err.status)) throw err;
          if (err.retryAfter > 0) delay = err.retryAfter * 1000;
        }
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(10000, delay + 2000);
      }
      throw new Error(`等待 ${address} 邮件超时`);
    },
  };
}
```

### Python（零第三方依赖，仅标准库）

```python
import json, os, time, urllib.parse, urllib.request, uuid

BASE = os.environ["MAIL_URL"].rstrip("/")
KEY = os.environ["MAIL_KEY"]

def mail_api(path: str, method: str = "GET"):
    req = urllib.request.Request(
        f"{BASE}{path}",
        method=method,
        headers={"Authorization": f"Bearer {KEY}"},
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return None if resp.status == 204 else json.loads(resp.read().decode())

status = mail_api("/api/status")
address = f"ag{uuid.uuid4().hex[:8]}@{status['domains'][0]}"
since = status["serverTime"]
print("Temp address:", address)

for _ in range(20):
    qs = urllib.parse.urlencode({"address": address, "since": since, "limit": 5})
    msgs = mail_api(f"/api/messages?{qs}").get("messages", [])
    if msgs:
        msg = msgs[0]
        detail = mail_api(f"/api/messages/{urllib.parse.quote(msg['id'], safe='')}")
        print("Code:", msg.get("code"), "Links:", detail.get("links"))
        mail_api(f"/api/messages/{urllib.parse.quote(msg['id'], safe='')}", "DELETE")
        break
    time.sleep(5)
```
