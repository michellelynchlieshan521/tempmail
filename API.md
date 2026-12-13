# 临时邮箱 API（Agent & 程序调用手册）

本接口支持**单站点多域名**与**多账号分布式集群**。无论集群内有几个账号，你只需**任意一个节点的网站 URL + 该节点的访问密钥**即可读写全部可用域名的邮件；若当前入口不可达，直接切换到任意备用节点的 URL 和对应密钥即可。

- 无需预先创建邮箱：从 `GET /api/status` 拿到 `domains` 后，任选一个域名拼上随机前缀（如 `task8x2k@example.com`）即可收信。
- 所有时间戳均为 **Unix 毫秒**；邮件默认保留 24 小时，**仅收不发**。
- 本手册可通过 `GET /llms.txt` 直接读取，适合直接交给 AI Agent 使用。

---

## 1. 认证方式

除 `/api/connect` 可无感触发心跳外，所有接口必须携带以下请求头（**切勿把密钥放进 URL 参数**）：

```http
Authorization: Bearer <ACCESS_KEY>
```

> 安全限流：连续输入错误密钥将触发防爆破限流并返回 `429`，请遵守响应头 `Retry-After`（秒）。

---

## 2. 接口总览

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/status` | 验证密钥并返回全集群可用域名列表 `domains`、首选域名 `domain`、服务端毫秒时间 `serverTime`、保留期 `retentionMs` 与 `limits` |
| `GET /api/messages` | 查询邮件列表（按收到时间倒序）；传入 `address` 或 `domain` 时**自动直达归属节点**，不传则并发汇总全部节点 |
| `GET /api/messages/{id}` | 读取单封邮件详情（增加 `text`、`html`、`links`、`images`、`omittedImages`）；跨节点 `id` 形如 `n_xxxx~uuid`，**原样 URL 编码后传入即可** |
| `GET /api/messages/{id}/images/{imageId}` | 带相同 `Authorization` 头读取内嵌图片二进制（需服务端开启 `SAVE_IMAGES=1`） |
| `DELETE /api/messages/{id}` | 删除指定邮件与关联图片，成功返回 **`204 No Content`**（无响应体）；跨节点邮件会自动转发至归属节点删除 |
| `GET /api/connect` | 运维接口：仅用于子节点刚改完环境变量后手动触发一次立即向总控报到，日常收信无需调用 |

---

## 3. 列表查询参数（`GET /api/messages`）

所有参数均可组合使用：

| 参数 | 必填 | 含义与建议 |
| --- | --- | --- |
| `address` | **Agent 强烈建议** | 完整收件地址（忽略大小写），例如 `task7@example.com`。直达单个归属节点，最快且最省额度 |
| `domain` | 否 | 筛选单个可用域名下的全部邮件，直达归属节点（不可与不同域名的 `address` 同时传） |
| `since` | 否 | 仅返回 `receivedAt >= since` 的邮件（Unix 毫秒时间戳，取自发信前的 `serverTime`） |
| `q` | 否 | 关键词搜索（匹配收件人、发件人、主题、验证码、正文），最长 200 字、最多 6 个空格分词 |
| `limit` | 否 | 每页条数，`1`～`100`，默认 `30` |
| `cursor` | 否 | 分页游标，原样传回上次响应里的 `nextCursor` 读取更早一页 |

### `GET /api/status` 响应示例

```json
{
  "domain": "a.example.com",
  "domains": ["a.example.com", "b.example.com", "c.example.net"],
  "serverTime": 1794750000000,
  "retentionMs": 86400000,
  "limits": {
    "maxRawBytes": 2097152,
    "maxMessages": 10000,
    "saveImages": false
  }
}
```

### `GET /api/messages` 响应示例

```json
{
  "messages": [
    {
      "id": "n_1a2b3c4d~ccf80d8a-2a93-4753-a4ec-4b404b29d1c5",
      "domain": "c.example.net",
      "address": "task7@c.example.net",
      "from": "security@service.com",
      "fromName": "Service",
      "subject": "Your verification code",
      "code": "482619",
      "preview": "Your verification code is 482619.",
      "status": "received",
      "receivedAt": 1794750001000,
      "expiresAt": 1794836401000
    }
  ],
  "nextCursor": null,
  "serverTime": 1794750002000,
  "degradedDomains": ["offline.example.org"]
}
```

> **关于 `degradedDomains`**：仅当全域名并发查询且个别子节点离线/超时时才会出现该字段，响应仍正常返回其余在线节点的邮件。Agent 挑选收件域名时应避开 `degradedDomains` 中的域名。

### `GET /api/messages/{id}` 附加字段

除列表字段外，额外返回：

- `text`：纯文本正文
- `html`：原始 HTML 正文
- `links`：已提取的常见验证/确认链接数组，形如 `[{"url": "https://...", "text": "Verify email"}]`
- `images`：已保存的内嵌图片列表，每项含 `id`、`contentId`、`contentType`、`size`、`url`
- `omittedImages`：未保存的内嵌图片数量

---

## 4. Agent 自动收验证码标准流程

1. **拿域名与时间**：调 `GET /api/status`，读取 `domains` 与 `serverTime`。
2. **生成一次性地址**：从 `domains` 选一个域名，拼上 8～12 位小写字母数字前缀（如 `ag8k2m9p@a.example.com`），并记下 `since = serverTime`。
3. **触发目标网站发信**：把该地址填进注册/登录表单并发送验证邮件。
4. **精准轮询**：调 `GET /api/messages?address=<完整地址>&since=<since>&limit=5`，建议间隔 `3s → 5s → 10s` 退避，总超时 `120s`。
5. **提取结果**：
   - 若只需数字/字母验证码，优先直接取 `messages[0].code`（无需额外请求详情接口）。
   - 若需点击验证链接或读取完整内容，再调 `GET /api/messages/<encodeURIComponent(id)>`，直接读 `links` 或 `text`。
6. **用完清理**：确认验证成功后，调用 `DELETE /api/messages/<encodeURIComponent(id)>` 清理临时邮件。

---

## 5. 错误码与重试策略

所有失败响应统一返回 `{"error": {"code": "...", "message": "..."}}`：

| HTTP 状态码 | 含义 | Agent 建议动作 |
| --- | --- | --- |
| `400` | 请求参数或域名不合法（不在 `domains` 内） | 重新调 `/api/status` 核对可用域名与参数，勿盲目重试 |
| `401` | `ACCESS_KEY` 缺失或错误 | 停止重试并提示人工检查密钥 |
| `404` | 邮件不存在、已删除或已超过 24h 过期 | 停止读取该 `id` |
| `429` | 触发限流 | 等待 `Retry-After` 秒后再重试 |
| `502` / `503` / `504` | 目标子节点暂时不可达或超时 | 退避重试 2～3 次；如仍失败可换 `domains` 中另一域名重发 |

---

## 6. 开箱即用代码示例

### cURL（终端 Agent 直接执行）

```sh
BASE="https://your-mail-domain.example.com"
KEY="YOUR_ACCESS_KEY"

# 1. 获取可用域名与服务端时间戳
curl -sS -H "Authorization: Bearer $KEY" "$BASE/api/status"

# 2. 按完整地址轮询最新邮件（替换 address 与 since）
curl -sS -H "Authorization: Bearer $KEY" \
  "$BASE/api/messages?address=task123%40a.example.com&since=1794750000000&limit=5"

# 3. 读取完整详情与提取出的 links（跨节点 id 原样传入）
curl -sS -H "Authorization: Bearer $KEY" \
  "$BASE/api/messages/<MESSAGE_ID>"

# 4. 用完删除（成功返回 204）
curl -sS -X DELETE -H "Authorization: Bearer $KEY" \
  "$BASE/api/messages/<MESSAGE_ID>"
```

### Node.js（完整轮询 + 提取验证码/链接 + 清理）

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
