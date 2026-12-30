export type BrandedEmailTemplateOptions = {
  title: string;
  preheader?: string;
  bodyHtml: string;
  footerText?: string;
};

export function escapeEmailHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function brandedEmailTemplate({
  title,
  preheader = '',
  bodyHtml,
  footerText = 'This is an automated message from FarmApp.',
}: BrandedEmailTemplateOptions): string {
  const safeTitle = escapeEmailHtml(title);
  const safePreheader = escapeEmailHtml(preheader);
  const safeFooter = escapeEmailHtml(footerText);

  return `
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${safeTitle}</title>
  </head>
  <body style="margin:0;padding:0;background:#fff7ed;font-family:Arial,Helvetica,sans-serif;color:#262626;">
    ${safePreheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${safePreheader}</div>` : ''}
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#fff7ed;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #fed7aa;">
            <tr>
              <td style="background:#f97316;padding:28px 32px;">
                <div style="font-size:26px;font-weight:800;letter-spacing:-0.5px;color:#ffffff;">FarmApp</div>
              </td>
            </tr>
            <tr>
              <td style="padding:36px 32px;">
                <h1 style="margin:0 0 20px;font-size:24px;line-height:32px;color:#c2410c;">${safeTitle}</h1>
                ${bodyHtml}
              </td>
            </tr>
            <tr>
              <td style="padding:20px 32px;background:#fff7ed;border-top:1px solid #fed7aa;color:#7c2d12;font-size:12px;line-height:18px;">
                ${safeFooter}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`.trim();
}

export function passwordOtpTemplate(title: string, otp: string, description: string): string {
  const safeOtp = escapeEmailHtml(otp);
  const safeDescription = escapeEmailHtml(description);

  return brandedEmailTemplate({
    title,
    preheader: `Your FarmApp verification code is ${otp}`,
    bodyHtml: `
      <p style="margin:0 0 18px;font-size:16px;line-height:26px;color:#404040;">${safeDescription}</p>
      <div style="margin:24px 0;padding:20px;border-radius:12px;background:#fff7ed;border:1px solid #fdba74;text-align:center;">
        <div style="font-size:36px;line-height:44px;font-weight:800;letter-spacing:8px;color:#ea580c;">${safeOtp}</div>
      </div>
      <p style="margin:20px 0 0;font-size:14px;line-height:22px;color:#737373;">This code expires in <strong>10 minutes</strong>. If you did not request it, you can safely ignore this email.</p>
    `,
  });
}
