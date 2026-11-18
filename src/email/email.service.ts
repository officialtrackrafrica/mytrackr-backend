import { Injectable, Logger } from '@nestjs/common';
import { MailerService } from '@nestjs-modules/mailer';
import { ConfigService } from '@nestjs/config';
import { normalizeEmailContent } from './email-content';

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(
    private readonly mailerService: MailerService,
    private readonly configService: ConfigService,
  ) {}

  async sendCustomEmail(
    email: string,
    subject: string,
    body: string,
    attachment?: { originalname: string; mimetype: string; buffer: Buffer },
    bodyHtml?: string,
  ) {
    const content = normalizeEmailContent(body, bodyHtml);
    try {
      await this.mailerService.sendMail({
        to: email,
        subject,
        text: content.text,
        html: this.toBrandedHtml(subject, content.text, content.html),
        attachments: attachment
          ? [
              {
                filename: attachment.originalname,
                content: attachment.buffer,
                contentType: attachment.mimetype,
              },
            ]
          : undefined,
      });
      this.logger.debug(`Custom email sent to ${email}`);
    } catch (error: any) {
      this.logger.error(`Failed to send custom email to ${email}`, error.stack);
      throw error;
    }
  }

  async sendWelcomeEmail(email: string, name?: string) {
    try {
      await this.mailerService.sendMail({
        to: email,
        subject: 'Welcome to MyTrackr!',
        template: './welcome', // refers to welcome.hbs
        context: {
          name: name || 'User',
        },
      });
      this.logger.debug(`Welcome email sent to ${email}`);
    } catch (error: any) {
      this.logger.error(
        `Failed to send welcome email to ${email}`,
        error.stack,
      );
    }
  }

  async sendOtpEmail(email: string, name: string | undefined, otp: string) {
    try {
      await this.mailerService.sendMail({
        to: email,
        subject: 'Your MyTrackr Verification Code',
        template: './otp', // refers to otp.hbs
        context: {
          name: name || 'User',
          otp,
        },
      });
      this.logger.debug(`OTP email sent to ${email}`);
    } catch (error: any) {
      this.logger.error(`Failed to send OTP email to ${email}`, error.stack);
    }
  }

  async sendPasswordResetOtpEmail(
    email: string,
    name: string | undefined,
    otp: string,
    options: { expiresIn?: string; throwOnError?: boolean } = {},
  ) {
    const frontendUrl = (
      this.configService.get<string>('FRONTEND_URL') ||
      this.configService.get<string>('APP_URL') ||
      'http://localhost:3000'
    ).replace(/\/$/, '');
    const resetLink = `${frontendUrl}/verify-otp?email=${encodeURIComponent(email)}`;

    try {
      await this.mailerService.sendMail({
        to: email,
        subject: 'Your MyTrackr Password Reset Code',
        template: './password-reset',
        context: {
          name: name || 'User',
          otp,
          resetLink,
          expiresIn: options.expiresIn || '1 hour',
        },
      });
      this.logger.debug(`Password reset OTP email sent to ${email}`);
    } catch (error: any) {
      this.logger.error(
        `Failed to send password reset OTP email to ${email}`,
        error.stack,
      );
      if (options.throwOnError) throw error;
    }
  }

  async sendUncategorizedTransactionsReminderEmail(
    email: string,
    name: string | undefined,
    uncategorizedCount: number,
    dashboardUrl: string,
  ) {
    try {
      await this.mailerService.sendMail({
        to: email,
        subject: 'Action needed: categorize your transactions',
        template: './uncategorized-transactions-reminder',
        context: {
          name: name || 'User',
          uncategorizedCount,
          dashboardUrl,
        },
      });
      this.logger.debug(
        `Uncategorized transactions reminder email sent to ${email}`,
      );
    } catch (error: any) {
      this.logger.error(
        `Failed to send uncategorized transactions reminder email to ${email}`,
        error.stack,
      );
      throw error;
    }
  }

  private toBrandedHtml(subject: string, body: string, bodyHtml?: string) {
    const paragraphs = body
      .trim()
      .split(/\r?\n\s*\r?\n/)
      .map(
        (paragraph) =>
          `<p style="margin:0 0 18px;color:#334155;font-size:16px;line-height:1.7;white-space:pre-line">${this.escapeHtml(paragraph)}</p>`,
      )
      .join('');
    const safeSubject = this.escapeHtml(subject);

    const content = bodyHtml ?? paragraphs;

    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5f9;padding:32px 12px"><tr><td align="center"><table role="presentation" width="600" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden"><tr><td style="padding:26px 36px;background:#135ed6;border-bottom:4px solid #cae596;color:#ffffff"><div style="font-size:13px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase">MyTrackr</div><div style="margin-top:8px;font-size:13px;color:#cae596">A message for you</div></td></tr><tr><td style="padding:36px 36px 20px"><h1 style="margin:0 0 24px;color:#0f172a;font-size:24px;line-height:1.3">${safeSubject}</h1>${content}</td></tr><tr><td style="padding:20px 36px 28px;border-top:3px solid #cae596;color:#64748b;font-size:12px;line-height:1.6">You received this message from MyTrackr.<br>© ${new Date().getFullYear()} MyTrackr</td></tr></table></td></tr></table></body></html>`;
  }

  private escapeHtml(value: string) {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }
}
