import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { passwordOtpTemplate } from './email-templates';

@Injectable()
export class EmailService {
  private readonly transporter: Transporter | null;
  private readonly fromAddress: string | null;

  constructor() {
    const host = process.env.SMTP_HOST?.trim();
    const port = Number(process.env.SMTP_PORT);
    const from = process.env.EMAIL_FROM?.trim() || process.env.SMTP_USER?.trim();
    const user = process.env.SMTP_USER?.trim();
    const password = process.env.SMTP_PASSWORD;
    const authIsComplete = Boolean(user) === Boolean(password);

    if (!host || !Number.isInteger(port) || port < 1 || !from || !authIsComplete) {
      this.transporter = null;
      this.fromAddress = null;
      return;
    }

    this.fromAddress = from;
    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure: process.env.SMTP_SECURE === 'true',
      ...(user && password ? { auth: { user, pass: password } } : {}),
    });
  }

  get isConfigured() {
    return this.transporter !== null;
  }

  async sendEmail(to: string, subject: string, html: string, text: string) {
    if (!this.transporter || !this.fromAddress) {
      throw new ServiceUnavailableException('Email is not configured');
    }

    await this.transporter.sendMail({
      from: `FarmApp <${this.fromAddress}>`,
      to,
      subject,
      text,
      html,
    });
  }

  async sendPasswordResetOtp(email: string, otp: string) {
    await this.sendEmail(
      email,
      'Your FarmApp password reset code',
      passwordOtpTemplate(
        'Reset your password',
        otp,
        'Use this verification code to reset your FarmApp account password.',
      ),
      `Your FarmApp password reset code is ${otp}. It expires in 10 minutes. If you did not request this, ignore this email.`,
    );
  }

  async sendFirstLoginOtp(email: string, otp: string) {
    await this.sendEmail(
      email,
      'Your FarmApp first-login code',
      passwordOtpTemplate(
        'Welcome to FarmApp',
        otp,
        'Use this one-time code to complete your first login. You will be asked to create a new password.',
      ),
      `Your one-time FarmApp first-login code is ${otp}. It expires in 10 minutes. Use it to log in, then change your password.`,
    );
  }
}
