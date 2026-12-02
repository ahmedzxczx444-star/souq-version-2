// What /api/health reports, and alerts for problems only the server can see.
//
// Health answers with words, never with numbers, paths or error details:
//   { "status": "ok" | "degraded" | "unavailable", "uptime": 123,
//     "checks": { "database": "ok", "storage": "ok", "backup": "ok", "offsite": "ok", "email": "ok" } }
// Only an unusable database answers 503. Railway and Docker use this endpoint
// to decide whether the server may run, and a late backup or a full disk must
// never take the site down. Monitors watch for "status":"ok" instead.
//
// A server that is down cannot report itself: that is checked from outside
// (see docs/OPERATIONS-RUNBOOK.md).

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** A day plus time for the hourly check and one retry. */
export const BACKUP_LATE_MS = 26 * HOUR_MS;
/** Time for the first backup after a start before its absence counts. */
const BACKUP_GRACE_MS = HOUR_MS;
/** Email counts as failing after this many failures in a row. */
export const EMAIL_FAILURES_FOR_ALERT = 3;
/** Server errors count as repeated at this many within the window. */
export const SERVER_ERRORS_FOR_ALERT = 10;
const SERVER_ERROR_WINDOW_MS = 5 * MINUTE_MS;
/** The same kind of alert is emailed at most this often. */
export const ALERT_REPEAT_MS = 6 * HOUR_MS;

export type AlertKind = "database" | "backup" | "offsite" | "storage" | "server-errors" | "email";

export interface HealthReport {
  httpStatus: 200 | 503;
  body: { status: "ok" | "degraded" | "unavailable"; uptime: number; checks?: Record<string, string> };
}

export interface MonitoringOptions {
  /** Throws when the database cannot be read. */
  checkDatabase: () => void;
  freeBytes: () => number;
  /** Storage counts as low below this. */
  lowStorageBytes: number;
  /** Newest backup, or null if there is none. Left out where automatic backups are off. */
  lastBackupAt?: () => Date | null;
  /** State of the encrypted backups in R2. Left out where they are not set up. */
  offsiteState?: (now: number) => "ok" | "pending" | "late" | "misconfigured";
  /** Sends an alert email. Left out when no alert address is configured. */
  sendAlertEmail?: (subject: string, text: string) => Promise<void>;
  startedAt?: number;
}

export interface Monitoring {
  health: (now?: number) => HealthReport;
  /** Logs an alert and emails it, at most once per kind every six hours. Never throws. */
  alert: (kind: AlertKind, message: string, now?: number) => Promise<void>;
  recordEmailResult: (delivered: boolean, now?: number) => void;
  recordServerError: (now?: number) => void;
  /** Hourly checks that raise alerts by themselves. */
  checkStorage: (now?: number) => void;
}

const ALERT_SUBJECTS: Record<AlertKind, string> = {
  database: "The database cannot be read",
  backup: "Automatic backup failed",
  offsite: "Off-site backup (R2) failed",
  storage: "Server storage is low",
  "server-errors": "Repeated server errors",
  email: "Verification emails are failing",
};

export function createMonitoring(options: MonitoringOptions): Monitoring {
  const startedAt = options.startedAt ?? Date.now();
  const lastEmailed = new Map<AlertKind, number>();
  let emailFailures = 0;
  let serverErrors: number[] = [];

  const storageIsLow = () => options.freeBytes() < options.lowStorageBytes;

  const backupState = (now: number): string => {
    if (!options.lastBackupAt) return "off";
    const last = options.lastBackupAt();
    if (last && now - last.getTime() <= BACKUP_LATE_MS) return "ok";
    return now - startedAt < BACKUP_GRACE_MS ? "pending" : "late";
  };

  const alert: Monitoring["alert"] = async (kind, message, now = Date.now()) => {
    console.error(`[ALERT] ${kind}: ${message}`);
    // Email problems cannot be reported by email; health and the log show them.
    if (kind === "email" || !options.sendAlertEmail) return;
    const previous = lastEmailed.get(kind);
    if (previous !== undefined && now - previous < ALERT_REPEAT_MS) return;
    lastEmailed.set(kind, now);
    try {
      await options.sendAlertEmail(
        `Asuaq Cars alert: ${ALERT_SUBJECTS[kind]}`,
        `${ALERT_SUBJECTS[kind]}.\n\nDetails: ${message}\nTime: ${new Date(now).toISOString()}\n\n` +
          "What to do: see the incident section of docs/OPERATIONS-RUNBOOK.md.\n" +
          "This alert is sent at most once every 6 hours while the problem continues."
      );
    } catch (e) {
      lastEmailed.delete(kind); // not delivered, so the next occurrence tries again
      console.error("[ALERT] the alert email could not be sent:", e instanceof Error ? e.message : e);
    }
  };

  return {
    alert,

    health(now = Date.now()) {
      const uptime = Math.round((now - startedAt) / 1000);
      try {
        options.checkDatabase();
      } catch (e) {
        void alert("database", e instanceof Error ? e.message : String(e), now);
        return { httpStatus: 503, body: { status: "unavailable", uptime, checks: { database: "failed" } } };
      }
      let storage = "ok";
      let backup = "unknown";
      try {
        if (storageIsLow()) storage = "low";
        backup = backupState(now);
      } catch {
        // Unreadable storage: the database still answers, so the site stays up.
        storage = "unknown";
      }
      const offsite = options.offsiteState ? options.offsiteState(now) : "off";
      const email = emailFailures >= EMAIL_FAILURES_FOR_ALERT ? "failing" : "ok";
      const healthy = storage === "ok" && email === "ok" && [backup, offsite].every((s) => ["ok", "pending", "off"].includes(s));
      return { httpStatus: 200, body: { status: healthy ? "ok" : "degraded", uptime, checks: { database: "ok", storage, backup, offsite, email } } };
    },

    recordEmailResult(delivered, now = Date.now()) {
      emailFailures = delivered ? 0 : emailFailures + 1;
      if (emailFailures === EMAIL_FAILURES_FOR_ALERT) void alert("email", `${emailFailures} emails in a row could not be sent`, now);
    },

    recordServerError(now = Date.now()) {
      serverErrors = serverErrors.filter((t) => now - t < SERVER_ERROR_WINDOW_MS);
      serverErrors.push(now);
      if (serverErrors.length >= SERVER_ERRORS_FOR_ALERT) {
        void alert("server-errors", `${serverErrors.length} requests failed with a server error within 5 minutes`, now);
        serverErrors = [];
      }
    },

    checkStorage(now = Date.now()) {
      if (storageIsLow()) void alert("storage", "free space on the data volume is low; uploads stop when it runs out", now);
    },
  };
}
