// Sends one real email to ALERT_EMAIL with the server's own settings and alert
// code, to prove that alerts arrive. Run it inside the running service
// (docs/OPERATIONS-RUNBOOK.md, section 6):
//
//   npx tsx services/testAlert.ts
//
// It does not open the database or print any setting. Exit code 0 = the email
// provider accepted the email, so check the inbox; 1 = it was not sent.
import path from "path";
import { fileURLToPath } from "url";
import { loadConfig } from "../config";
import { sendAlertEmail } from "./emailService";

/** Throws, with the reason, unless the email provider accepted the email. */
export async function sendTestAlert(
  env: NodeJS.ProcessEnv = process.env,
  send: (to: string, subject: string, text: string) => Promise<void> = sendAlertEmail
): Promise<void> {
  // Without a key, emails are only simulated (services/emailService.ts).
  if (!env.BREVO_API_KEY) throw new Error("BREVO_API_KEY is not set.");
  const { alertEmail, warnings } = loadConfig(env);
  if (!alertEmail) throw new Error(warnings.find((w) => w.startsWith("ALERT_EMAIL")) ?? "ALERT_EMAIL is not set.");
  await send(
    alertEmail,
    "Asuaq Cars alert: test",
    `This is a test of the Asuaq Cars alerts. Nothing is wrong.\n\nTime: ${new Date().toISOString()}`
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    await sendTestAlert();
    console.log("SENT: the email provider accepted the test alert. Now check the inbox, and the spam folder.");
  } catch (e) {
    console.error(`NOT SENT: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  }
}
