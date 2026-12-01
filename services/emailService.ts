// Transactional email sending via the official Brevo REST API only (no SMTP).
const BREVO_API_URL = "https://api.brevo.com/v3/smtp/email";
/** A slow or unreachable provider must not hold a sign-up request open. */
const BREVO_TIMEOUT_MS = 15_000;

export function buildOtpEmailHtml(otp: string): string {
  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px; background: #ffffff; color: #111827;">
      <h2 style="margin: 0 0 24px; font-size: 20px; font-weight: 800; color: #111827;">Asuaq Cars</h2>
      <p style="font-size: 15px; line-height: 1.6; margin: 0 0 8px;">Hello,</p>
      <p style="font-size: 15px; line-height: 1.6; margin: 0 0 16px;">Your verification code is:</p>
      <div style="font-size: 32px; font-weight: 800; letter-spacing: 10px; text-align: center; background: #f9fafb; border: 1px solid #f3f4f6; border-radius: 16px; padding: 20px; margin: 0 0 20px;">
        ${otp}
      </div>
      <p style="font-size: 13px; line-height: 1.6; color: #6b7280; margin: 0 0 8px;">This code expires in 10 minutes.</p>
      <p style="font-size: 13px; line-height: 1.6; color: #6b7280; margin: 0 0 24px;">If you did not create this account, please ignore this email.</p>
      <p style="font-size: 15px; line-height: 1.6; margin: 0 0 24px;">Thank you,<br/>Asuaq Cars Team</p>
      <div dir="rtl" style="border-top: 1px solid #f3f4f6; padding-top: 16px; font-size: 14px; line-height: 1.7; color: #374151; text-align: right;">
        رمز التحقق الخاص بك في أسواق السيارات هو: <b>${otp}</b><br/>
        صالح لمدة 10 دقائق. إذا لم تطلب هذا الرمز فتجاهل هذه الرسالة.
      </div>
    </div>
  `;
}

/** Plain-text alternative: mail providers trust messages that carry one. */
export function buildOtpEmailText(otp: string): string {
  return [
    "Asuaq Cars",
    "",
    `Your verification code is: ${otp}`,
    "This code expires in 10 minutes.",
    "If you did not request this code, please ignore this email.",
    "",
    `رمز التحقق الخاص بك في أسواق السيارات هو: ${otp}`,
    "صالح لمدة 10 دقائق. إذا لم تطلب هذا الرمز فتجاهل هذه الرسالة.",
  ].join("\n");
}

async function sendTransactionalEmail(to: { email: string; name?: string }, subject: string, htmlContent: string, textContent: string): Promise<void> {
  const apiKey = process.env.BREVO_API_KEY;

  if (!apiKey) {
    // Local/dev fallback only — production must always have BREVO_API_KEY set.
    console.log(`[EMAIL SIMULATION] BREVO_API_KEY not set. Would send "${subject}" to ${to.email}.`);
    return;
  }

  const senderEmail = process.env.BREVO_SENDER_EMAIL || "no-reply@souqcars.com";
  const senderName = process.env.BREVO_SENDER_NAME || "Asuaq Cars";

  const response = await fetch(BREVO_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json",
      "api-key": apiKey,
    },
    body: JSON.stringify({
      sender: { name: senderName, email: senderEmail },
      to: [to],
      subject,
      htmlContent,
      textContent,
    }),
    signal: AbortSignal.timeout(BREVO_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`Brevo API error (${response.status}): ${errText}`);
  }
}

/** A plain operational alert for the site's operator (services/monitoring.ts). */
export async function sendAlertEmail(to: string, subject: string, text: string): Promise<void> {
  const html = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br/>");
  await sendTransactionalEmail({ email: to }, subject, `<div style="font-family: Arial, Helvetica, sans-serif;">${html}</div>`, text);
}

export async function sendOtpEmail(email: string, otp: string, name?: string): Promise<void> {
  await sendTransactionalEmail(
    { email, name },
    "Asuaq Cars - Verification Code / رمز التحقق",
    buildOtpEmailHtml(otp),
    buildOtpEmailText(otp)
  );
}
