import { Inject, Injectable } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { CONFIG, type Config } from '../config';
import { FileService } from '../files/file.service';
import { html, join } from '../reports/html';
import type { Mail } from './queue';

@Injectable()
export class Mailer {
  private readonly transport: Transporter;
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(FileService) private readonly files: FileService,
  ) {
    this.transport = createTransport(config.SMTP_URL);
  }

  async send(mail: Mail, messageId: string): Promise<void> {
    const body = html`<div style="font:15px/1.5 Arial,sans-serif;color:#1c1f23;max-width:560px">
      ${join(mail.lines.map((line) => html`<p>${line}</p>`))}
      ${mail.action && html`<p style="margin:24px 0"><a href="${mail.action.url}" style="background:#1c1f23;color:#fff;padding:12px 18px;border-radius:6px;text-decoration:none">${mail.action.label}</a></p>`}
      ${mail.footer && html`<p style="color:#5b636d;font-size:13px">${mail.footer}</p>`}
    </div>`;
    const text = [...mail.lines, mail.action && `${mail.action.label}: ${mail.action.url}`, mail.footer]
      .filter(Boolean)
      .join('\n\n');
    await this.transport.sendMail({
      from: this.config.MAIL_FROM,
      to: mail.to,
      subject: mail.subject,
      text,
      html: body.text,
      // The same ID on a retry lets mail systems drop the double.
      messageId: `<${messageId}@${new URL(this.config.WEB_URL).hostname}>`,
      attachments: await Promise.all(
        (mail.attachments ?? []).map(async (a) => ({
          filename: a.filename,
          content: await this.files.read(a.storageKey),
        })),
      ),
    });
  }
}
