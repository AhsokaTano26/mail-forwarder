import PostalMime from 'postal-mime';

interface Env {
  MAILER: SendEmail;
  MAIL_LIST: KVNamespace;
  FROM_EMAIL: string;
}

function formatToCNTime(dateInput: string | Date | undefined, fallback: string) {
  if (!dateInput) return fallback;

  const date = new Date(dateInput);

  return date.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai'
  });
}

export default {
  async email(message: ForwardableEmailMessage, env: Env) {
    const timestamp = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
    console.log(`[${timestamp}] >>> 开始邮件转发 <<<`);

    try {
      // 1. 基础解析
      const parser = new PostalMime({ attachmentEncoding: 'base64' });
      const parsed = await parser.parse(message.raw);

      const subject = parsed.subject || "无主题";
      const fromName = parsed.from?.name || "";
      const fromAddr = parsed.from?.address || "未知地址";
      const originalSender = `${fromName} <${fromAddr}>`;

      console.log(`[日志] 收到来自 ${originalSender} 的邮件`);

      // 2. 注入原始发件人信息到正文顶部 (展示最原始的发件)
      const headerHtml = `
        <div style="background: #f4f4f4; border-left: 4px solid #ccc; padding: 10px; margin-bottom: 20px; color: #666; font-size: 14px;">
          <strong>原始发件人:</strong> ${fromName} ${fromAddr}<br>
          <strong>发送时间:</strong> ${formatToCNTime(parsed.date, timestamp)}<br>
          <strong>转发来源:</strong> ${message.to}
        </div>
        <hr>
      `;

      const finalHtml = parsed.html ? (headerHtml + parsed.html) : "";
      const finalLines = [`原始发件人: ${originalSender}`, `发送时间: ${formatToCNTime(parsed.date, timestamp)}`, "---", ""];
      // Cloudflare 要求至少提供一种正文，只有附件的邮件也带上转发说明。
      const finalText = parsed.text
        ? finalLines.join('\n') + parsed.text
        : (finalHtml ? "" : finalLines.join('\n'));

      // 3. 转成 Cloudflare 附件格式，保留内嵌图片的 Content-ID。
      const attachments: EmailAttachment[] = parsed.attachments.map(att => {
        const attachment = {
          filename: att.filename || "未命名文件",
          content: att.content,
          type: att.mimeType || "application/octet-stream"
        };
        const contentId = att.contentId?.replace(/^<|>$/g, '');
        return (att.disposition === 'inline' || att.related) && contentId
          ? { ...attachment, disposition: 'inline', contentId }
          : { ...attachment, disposition: 'attachment' };
      });
      console.log(`[日志] 此邮件包含 ${attachments.length} 个附件`);

      // 4. 获取配置与转发列表
      const kvData = await env.MAIL_LIST.get("emails");
      const targets: unknown = JSON.parse(kvData || "[]");

      if (!Array.isArray(targets) || targets.length === 0 ||
          !targets.every((to): to is string => typeof to === 'string' && to.trim().length > 0)) {
        console.error("[错误] 未配置有效的转发名单 (MAIL_LIST)，emails 必须是非空邮箱字符串数组");
        return;
      }

      console.log(`[KV] 准备转发至以下地址: ${targets.join(", ")}`);

      const FROM_EMAIL = env.FROM_EMAIL;

      if (!FROM_EMAIL) {
        console.error("[错误] 未配置发件邮箱 (FROM_EMAIL)");
        return;
      }

      console.info(`准备以 ${FROM_EMAIL} 的身份转发邮件`);

      // 5. 逐人发送，避免暴露整个转发名单；一个地址失败不影响其他地址。
      console.log(`[Cloudflare] 正在发送邮件，目标人数: ${targets.length}`);
      let sent = 0;
      for (const to of targets) {
        try {
          const result = await env.MAILER.send({
            from: FROM_EMAIL,
            to,
            subject: `[转发] ${subject}`,
            ...(finalHtml ? { html: finalHtml } : {}),
            ...(finalText ? { text: finalText } : {}),
            ...(attachments.length > 0 ? { attachments } : {})
          });
          sent++;
          console.log(`[成功] Cloudflare 已接受发送至 ${to} 的邮件，messageId: ${result.messageId}`);
        } catch (err) {
          const code = err instanceof Error && 'code' in err ? err.code : 'UNKNOWN';
          const detail = err instanceof Error ? err.message : String(err);
          console.error(`[失败] Cloudflare 发送至 ${to} 失败 (${code}): ${detail}`);
        }
      }
      console.log(`[Cloudflare] 发送结束，成功: ${sent}，失败: ${targets.length - sent}`);

    } catch (err) {
      console.error(`[崩溃日志] 发生未知错误:`, err);
    }

    console.log(`[${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}] <<<< 任务结束 >>>>`);
  }
};
