# 程序与 Agent 接口

调用只需总控网站 URL 和访问密钥。全部可用域名从 `/api/status` 获取，时间使用 Unix **毫秒**；无需预建邮箱。Agent 可直接读取 `/llms.txt`。

所有接口请求都带以下请求头，密钥不要放进 URL：

```http
Authorization: Bearer 你的访问密钥
```

## 接口

| 方法与路径 | 功能 |
| --- | --- |
| `GET /api/status` | 验证密钥，返回 `domains`、`domain`（首个域名，向后兼容）、`serverTime`、`retentionMs` 和 `limits` |
| `GET /api/messages` | 最新邮件优先的列表；按域名自动直达归属节点，全域名模式并发归并排序 |
| `GET /api/messages/{id}` | 详情，增加 `text`、`html`、`links`、`images`、`omittedImages`；原样传入列表返回的 `id` 即可 |
| `GET /api/messages/{id}/images/{imageId}` | 带相同鉴权头取得图片二进制 |
| `DELETE /api/messages/{id}` | 删除指定邮件和内嵌图片，成功返回 **204、无正文** |

列表参数可组合：

| 参数 | 含义 |
| --- | --- |
| `address` | 任意可用域名下的完整收件地址，忽略大小写；自动直达所属节点，程序任务应填写 |
| `domain` | 筛选单个可用域名下的全部邮件，自动直达所属节点 |
| `since` | 接收时间大于或等于此毫秒时间戳；仍受 24 小时保留期限制 |
| `q` | 在地址、发件人、主题、验证码和纯文本中搜索；最长 200 字、最多 6 个关键词 |
| `limit` | 每页 1～100 封，默认 30 |
| `cursor` | 原样传回上次的 `nextCursor` 读取更早一页 |

```http
GET /api/messages?address=task7%40example.com&since=1794750000000&limit=30
```

```json
{
  "messages": [{
    "id": "ccf80d8a-2a93-4753-a4ec-4b404b29d1c5",
    "domain": "example.com",
    "address": "task7@example.com",
    "from": "security@example.net",
    "fromName": "Example",
    "subject": "Your verification code",
    "code": "482619",
    "preview": "Your verification code is 482619.",
    "status": "received",
    "receivedAt": 1794750001000,
    "expiresAt": 1794836401000
  }],
  "nextCursor": null,
  "serverTime": 1794750002000
}
```

全域名并发查询时，若个别子节点暂时离线，响应照常返回其余节点的邮件，并附带 `degradedDomains` 数组标出受影响域名。

## 自动验证的调用顺序

1. 请求 `/api/status`，取得 `domains` 与 `serverTime`。
2. 从 `domains` 任选域名生成随机前缀，触发目标网站发信前保存 `since=serverTime` 和完整邮箱。
3. 轮询 `/api/messages?address=...&since=...`（建议 3 秒退避至 10 秒，上限 2 分钟）。
4. 确认目标网站验证成功后，按返回的 `id` 调用 `DELETE /api/messages/{id}` 删除邮件。

```js
const base = process.env.MAIL_URL.replace(/\/$/, '');
const key = process.env.MAIL_KEY;
async function mail(path, method = 'GET') {
  const response = await fetch(base + path, {
    method,
    headers: { Authorization: 'Bearer ' + key },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    const error = new Error(`邮箱请求失败：${response.status}`);
    error.status = response.status;
    error.retryAfter = Number(response.headers.get('Retry-After')) || 0;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}
const { domains, domain, serverTime: since } = await mail('/api/status');
const targetDomain = (domains && domains[0]) || domain;
const address = 'task-' + crypto.randomUUID().slice(0, 12) + '@' + targetDomain;
const params = new URLSearchParams({ address, since: String(since) });
const { messages } = await mail('/api/messages?' + params);
```
