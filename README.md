# mail-forwarder

运行在 Cloudflare Workers 上的邮件转发器：接收 Email Routing 邮件，读取 KV 中的收件人名单，通过 Cloudflare Email Service 的 `send_email` 绑定分别发送。

转发时保留 `[转发]` 主题前缀、原始发件人和北京时间说明、HTML/纯文本正文、附件及内嵌图片。每位收件人收到独立邮件；一个地址发送失败后继续处理其他地址，并记录 Cloudflare 错误码和发送汇总。发送成功日志表示 Cloudflare 已接受请求，最终送达情况请查看 Email Service 的发送日志。

## Cloudflare 配置

1. **配置发送域名和收件人权限。** 当前发件地址是 `notice@lanunion.org.cn`。
   - 发送到任意收件人：在 **Compute → Email Service → Email Sending → Onboard Domain** 中接入 `lanunion.org.cn`，按页面提示配置并验证 DNS（MX、SPF、DKIM、DMARC）。域名需要使用 Cloudflare DNS，账户需要 Workers Paid。
   - 仅发送到已验证的收件人：可使用免费方案。在 Email Routing 中启用发件域名，并将名单中的邮箱添加到 **Destination addresses**，由收件人完成验证。这种方式只允许从账户的路由域名发送。
2. **检查 Worker 配置。** [wrangler.toml](./wrangler.toml) 已添加 `MAILER` 发送绑定，并保留 `FROM_EMAIL` 和 `MAIL_LIST` KV 绑定。若更换账户或域名，请更新 `FROM_EMAIL` 和 KV namespace `id`。默认不在绑定中固定收件人，名单由 KV 管理；实际发送范围仍受账户的域名接入和收件人验证状态限制。
3. **设置转发名单。** 在 `MAIL_LIST` 对应 KV namespace 中，将键 `emails` 的值设置为 JSON 邮箱数组，例如：

   ```json
   ["alice@example.com", "bob@example.com"]
   ```

   已有名单可继续使用，也可通过 CLI 更新：

   ```sh
   npx wrangler kv key put --binding MAIL_LIST --remote emails '["alice@example.com", "bob@example.com"]'
   ```

4. **检查入站路由。** 在 Email Routing 中，将需要转发的地址或 catch-all 规则指向本 Worker `cqumirror_mail`。
5. **部署。** 登录对应 Cloudflare 账户后执行：

   ```sh
   npx wrangler login
   npx wrangler deploy
   ```

运行时通过 Worker 绑定发送，无需邮件发送 API Token 或 SMTP 密码。原来的 `ZEABUR_API_KEY` 绑定已移除；确认新版本可用后，可删除原先专用于本项目的 Zeabur 密钥。

Cloudflare 的总邮件大小上限为 25 MiB（包含附件和编码开销）。发送到任意收件人时还受账户发送额度限制。此项目会记录发送失败，不会自动重试。

## 本地验证

测试使用 Node.js 22.18+，不会发送真实邮件：

```sh
npm ci
npm test
npm run typecheck
npm run build
```

`build` 仅执行 Wrangler 部署预检。`wrangler dev` 默认模拟发送；为发送绑定设置 `remote = true` 后会发送真实邮件。上线后的端到端验证需要实际收件，检查目标邮箱和 Cloudflare Email Service 的发送日志。

参考：[Workers 发送 API](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/)、[域名接入](https://developers.cloudflare.com/email-service/get-started/send-emails/)、[套餐要求](https://developers.cloudflare.com/email-service/platform/pricing/)、[平台限制](https://developers.cloudflare.com/email-service/platform/limits/)。
