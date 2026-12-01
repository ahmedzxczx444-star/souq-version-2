// Checks the live site from outside. Used by .github/workflows/site-monitor.yml,
// and by hand:
//
//   node ops/monitoring/check-site.mjs [up|full] [https://site]
//
//   up    the site answers: health, home page, its JavaScript, and the listings API
//   full  the above, plus problems that are not an outage: late backup, low
//         storage, failing email, or a certificate that expires soon
//
// It only reads public pages and never opens a listing or reel, so it does not
// change any view count. Exit code 0 = all good, 1 = something failed.
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";

const CERTIFICATE_DAYS = 14;

async function get(url, timeoutMs) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "site-monitor", "Cache-Control": "no-cache" } });
  return { status: res.status, type: res.headers.get("content-type") || "", text: await res.text() };
}

function certificateDaysLeft(hostname, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: hostname, port, servername: hostname }, () => {
      const { valid_to: validTo } = socket.getPeerCertificate();
      socket.end();
      resolve(Math.floor((new Date(validTo).getTime() - Date.now()) / 86_400_000));
    });
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error("timed out")));
    socket.on("error", reject);
  });
}

/** One pass. Returns the list of problems; empty means all good. */
export async function checkOnce(base, mode, timeoutMs = 15_000) {
  const problems = [];
  const attempt = async (name, run) => {
    try {
      const problem = await run();
      if (problem) problems.push(`${name}: ${problem}`);
    } catch (e) {
      problems.push(`${name}: ${e?.name === "TimeoutError" ? "no answer in time" : e?.cause?.code || e?.message || e}`);
    }
  };

  await attempt("health", async () => {
    const res = await get(`${base}/api/health`, timeoutMs);
    if (res.status !== 200) return `HTTP ${res.status}`;
    let health;
    try {
      health = JSON.parse(res.text);
    } catch {
      return "the answer is not JSON";
    }
    if (!["ok", "degraded"].includes(health.status)) return `status is ${health.status}`;
    if (mode === "full" && health.status !== "ok") {
      const bad = Object.entries(health.checks || {}).filter(([, v]) => !["ok", "pending", "off"].includes(v));
      return bad.map(([k, v]) => `${k} is ${v}`).join(", ") || "degraded";
    }
  });
  await attempt("home page", async () => {
    const res = await get(`${base}/`, timeoutMs);
    if (res.status !== 200) return `HTTP ${res.status}`;
    if (!res.text.includes('id="root"')) return "the page is not the website";
    const script = res.text.match(/\/assets\/index-[\w-]+\.js/);
    if (!script) return "the page has no JavaScript file";
    const js = await get(base + script[0], timeoutMs);
    // A missing file would be answered with the home page, so the type matters.
    if (js.status !== 200 || !js.type.includes("javascript")) return "its JavaScript file does not load";
  });
  await attempt("listings", async () => {
    const res = await get(`${base}/api/cars`, timeoutMs);
    if (res.status !== 200) return `HTTP ${res.status}`;
    if (!Array.isArray(JSON.parse(res.text))) return "the answer is not a list";
  });
  if (mode === "full" && base.startsWith("https://")) {
    await attempt("certificate", async () => {
      const { hostname, port } = new URL(base);
      const days = await certificateDaysLeft(hostname, Number(port) || 443, timeoutMs);
      if (days < CERTIFICATE_DAYS) return `expires in ${days} day(s)`;
    });
  }
  return problems;
}

/** A single blip is not an outage: only a problem that lasts through every attempt counts. */
export async function checkSite(base, mode, { attempts = 3, waitMs = 20_000, timeoutMs = 15_000 } = {}) {
  let problems = [];
  for (let i = 1; i <= attempts; i++) {
    problems = await checkOnce(base, mode, timeoutMs);
    if (problems.length === 0) return [];
    if (i < attempts) await new Promise((r) => setTimeout(r, waitMs));
  }
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [mode = "up", site = "https://souq-elsyrat.com"] = process.argv.slice(2);
  if (!["up", "full"].includes(mode) || !/^https?:\/\//.test(site)) {
    console.log("Usage: node ops/monitoring/check-site.mjs [up|full] [https://site]");
    process.exitCode = 2;
  } else {
    // CHECK_WAIT_MS shortens the wait between attempts in tests.
    const problems = await checkSite(site.replace(/\/+$/, ""), mode, { waitMs: Number(process.env.CHECK_WAIT_MS) || 20_000 });
    for (const p of problems) console.log(process.env.GITHUB_ACTIONS ? `::error title=Site check::${p}` : `FAIL  ${p}`);
    if (problems.length === 0) console.log(`OK: ${site} passed the "${mode}" check`);
    process.exitCode = problems.length === 0 ? 0 : 1;
  }
}
