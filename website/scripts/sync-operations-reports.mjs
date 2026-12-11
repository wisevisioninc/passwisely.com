// Pass a daily report or { reports: [...] } on stdin. Run on the trusted
// operations runner with the production service credentials already loaded.
import { Buffer } from "node:buffer";

async function readReports() {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 2_000_000) throw new Error("Operations report input is too large.");
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const reports = input?.reports ?? [input];
  if (!Array.isArray(reports) || reports.length === 0 || reports.length > 31) {
    throw new Error("Supply between 1 and 31 operations reports.");
  }
  return reports;
}

function reportRows(reports) {
  const dates = new Set();
  return reports.map((report) => {
    const date = report?.date;
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)
        || new Date(date).toISOString().slice(0, 10) !== date || dates.has(date)) {
      throw new Error("Each operations report must have a unique calendar date.");
    }
    dates.add(date);
    const { asOf, metrics, registrations, audience, headhunter, activities, competitors, analysis, sources, notes } = report;
    if ((asOf !== null && (typeof asOf !== "string" || !Number.isFinite(Date.parse(asOf))))
        || !metrics || !headhunter
        || ![registrations, audience, activities, competitors, analysis, sources, notes].every(Array.isArray)) {
      throw new Error("Operations report fields are missing or invalid.");
    }
    return {
      key: `passwisely.ops.report.${date}`,
      value: JSON.stringify({ date, asOf, metrics, registrations, audience, headhunter, activities, competitors, analysis, sources, notes }),
      updated_at: new Date().toISOString(),
    };
  });
}

try {
  const rows = reportRows(await readReports());
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  const url = new URL("/rest/v1/admin_settings?on_conflict=key", process.env.SUPABASE_URL);
  if (url.protocol !== "https:" || !key || process.env.SITE_PRODUCT === "passexam") {
    throw new Error("PassWisely report storage is not configured.");
  }
  const response = await fetch(url, {
    method: "POST",
    body: JSON.stringify(rows),
    headers: {
      apikey: key,
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      prefer: "resolution=merge-duplicates,return=minimal",
    },
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Operations report storage returned HTTP ${response.status}.`);
  console.log(`Stored ${rows.length} PassWisely operations report(s).`);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Operations report synchronization failed.");
  process.exitCode = 1;
}
