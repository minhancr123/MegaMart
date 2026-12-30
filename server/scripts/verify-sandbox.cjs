#!/usr/bin/env node
/**
 * Kiểm tra cấu hình sandbox/UAT cho các đối tác ngoài (không in secret).
 * Usage:
 *   node scripts/verify-sandbox.cjs            # chỉ kiểm tra env đủ chưa
 *   node scripts/verify-sandbox.cjs --sepay-call  # gọi thử SePay API v2 GET /v2/transactions
 */
const fs = require("node:fs");
const path = require("node:path");
const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath) && !process.env.SKIP_DOTENV) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) {
      process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
    }
  }
}
const present = (k) => Boolean(process.env[k] && String(process.env[k]).trim());
const channels = {
  GHN: ["GHN_TOKEN", "GHN_SHOP_ID", "GHN_FROM_DISTRICT_ID"],
  SEPAY_WEBHOOK: ["SEPAY_ACCOUNT_NUMBER"],
  SEPAY_WEBHOOK_AUTH: ["SEPAY_WEBHOOK_SECRET", "SEPAY_API_KEY"],
  SEPAY_REFUND: ["SEPAY_API_TOKEN", "SEPAY_BANK_ACCOUNT_ID"],
  VNPAY: ["VNPAY_TMN_CODE", "VNPAY_HASH_SECRET", "VNPAY_RETURN_URL"],
  MOMO: ["MOMO_PARTNER_CODE", "MOMO_ACCESS_KEY", "MOMO_SECRET_KEY", "MOMO_IPN_URL"],
  EINVOICE_HTTP: ["EINVOICE_API_URL", "EINVOICE_API_KEY"],
};
for (const [name, keys] of Object.entries(channels)) {
  const missing = keys.filter((k) => !present(k));
  const any = keys.some((k) => present(k));
  const status = missing.length === 0 ? "READY" : any ? "MISSING" : "OFF";
  console.log(`${name.padEnd(20)} ${status}${missing.length ? " missing=" + missing.join(",") : ""}`);
}
console.log(
  `SEPAY_API_BASE_URL=${process.env.SEPAY_API_BASE_URL || "(mặc định production https://userapi.sepay.vn)"}`,
);
if (String(process.env.SEPAY_API_BASE_URL || "").includes("userapi.sepay.vn")) {
  console.log("  ↳ Lưu ý: token Test mode chỉ chạy với https://userapi-sandbox.sepay.vn");
}
console.log(
  `SEPAY_WEBHOOK_URL=${process.env.SEPAY_WEBHOOK_URL || "(chưa đặt)"}`,
);
if (process.argv.includes("--sepay-call")) {
  if (!present("SEPAY_API_TOKEN")) {
    console.error("Thiếu SEPAY_API_TOKEN để gọi thử SePay");
    process.exit(1);
  }
  const base = (
    process.env.SEPAY_API_BASE_URL || "https://userapi.sepay.vn"
  ).replace(/\/$/, "");
  fetch(`${base}/v2/transactions?limit=1`, {
    headers: { Authorization: `Bearer ${process.env.SEPAY_API_TOKEN}` },
    signal: AbortSignal.timeout(15000),
  })
    .then(async (r) => {
      const text = await r.text();
      console.log(`SePay API HTTP ${r.status}: ${text.slice(0, 200)}`);
      process.exit(r.ok ? 0 : 1);
    })
    .catch((e) => {
      console.error("SePay API call failed:", e.message);
      process.exit(1);
    });
}
