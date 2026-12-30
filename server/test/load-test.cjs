#!/usr/bin/env node
/**
 * Dependency-free load test for public catalog/search/health (+ optional chat/cart).
 * Usage:
 *   LOAD_BASE_URL=http://localhost:3001 LOAD_DURATION=10 LOAD_CONCURRENCY=20 npm run test:load
 * Optional:
 *   LOAD_INCLUDE_CHAT=true
 *   LOAD_TOKEN=<jwt> LOAD_CART_ID=<id>  (adds authenticated GET /api/cart/:id)
 */
const BASE = (process.env.LOAD_BASE_URL || "http://localhost:3001").replace(/\/$/, "");
const DURATION = Math.max(1, Number(process.env.LOAD_DURATION || 10));
const CONCURRENCY = Math.max(1, Number(process.env.LOAD_CONCURRENCY || 20));
const TOKEN = process.env.LOAD_TOKEN || "";
const CART_ID = process.env.LOAD_CART_ID || "";
const INCLUDE_CHAT = process.env.LOAD_INCLUDE_CHAT === "true";
const MAX_RPS = Math.max(0, Number(process.env.LOAD_MAX_RPS || 0));
let nextSlot = 0;

const targets = [
  { name: "catalog", method: "GET", path: "/api/products?page=1&limit=12" },
  { name: "search-suggest", method: "GET", path: "/api/products/suggest?q=phone" },
  { name: "health-ready", method: "GET", path: "/api/health/ready" },
  { name: "product-detail", method: "GET", path: process.env.LOAD_PRODUCT_PATH || "/api/products/featured" },
];
if (INCLUDE_CHAT) {
  targets.push({
    name: "chatbot",
    method: "POST",
    path: "/api/ai/chat",
    body: { message: "Xin chào, tư vấn điện thoại" },
  });
}
if (TOKEN && CART_ID) {
  targets.push({
    name: "cart",
    method: "GET",
    path: `/api/cart/${encodeURIComponent(CART_ID)}`,
    token: TOKEN,
  });
}

const stats = new Map();
for (const t of targets) stats.set(t.name, { ok: 0, errors: 0, latencies: [], statuses: {} });

async function hit(target) {
  if (MAX_RPS > 0) {
    const now = Date.now();
    const slot = Math.max(now, nextSlot);
    nextSlot = slot + 1000 / MAX_RPS;
    if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
  }
  const headers = {};
  if (target.token) headers.authorization = `Bearer ${target.token}`;
  let body;
  if (target.body) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(target.body);
  }
  const start = performance.now();
  let status = 0;
  let ok = false;
  try {
    const res = await fetch(BASE + target.path, {
      method: target.method,
      headers,
      body,
      signal: AbortSignal.timeout(15_000),
    });
    status = res.status;
    // consume body so connection can be reused properly
    await res.text();
    ok = res.ok;
  } catch {
    status = 0;
  }
  const ms = performance.now() - start;
  const s = stats.get(target.name);
  s.latencies.push(ms);
  if (ok) s.ok++;
  else s.errors++;
  s.statuses[status] = (s.statuses[status] || 0) + 1;
}

async function worker(workerId, endAt) {
  let i = workerId;
  while (Date.now() < endAt) {
    await hit(targets[i % targets.length]);
    i++;
    if (i % targets.length === 0) await new Promise((r) => setTimeout(r, 5));
  }
}

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

(async () => {
  // quick connectivity check
  try {
    const r = await fetch(BASE + "/api/health/ready");
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  } catch (e) {
    console.error(`Load test cannot reach ${BASE}: ${e.message}`);
    process.exit(1);
  }
  const start = Date.now();
  const endAt = start + DURATION * 1000;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, (_, i) => worker(i, endAt)),
  );
  const elapsed = (Date.now() - start) / 1000;
  let totalOk = 0;
  let totalErr = 0;
  let allLat = [];
  console.log(`Load test ${BASE} | concurrency=${CONCURRENCY} duration=${elapsed.toFixed(1)}s`);
  for (const t of targets) {
    const s = stats.get(t.name);
    totalOk += s.ok;
    totalErr += s.errors;
    allLat = allLat.concat(s.latencies);
    const sorted = [...s.latencies].sort((a, b) => a - b);
    console.log(
      `${t.name.padEnd(16)} ok=${String(s.ok).padStart(5)} err=${String(s.errors).padStart(4)} ` +
        `rps=${(s.ok / elapsed).toFixed(1).padStart(6)} p50=${pct(sorted, 50).toFixed(0).padStart(5)}ms ` +
        `p95=${pct(sorted, 95).toFixed(0).padStart(5)}ms p99=${pct(sorted, 99).toFixed(0).padStart(5)}ms ` +
        `statuses=${JSON.stringify(s.statuses)}`,
    );
  }
  allLat.sort((a, b) => a - b);
  const p95 = pct(allLat, 95);
  const errorRate = totalOk + totalErr > 0 ? totalErr / (totalOk + totalErr) : 1;
  console.log(
    `TOTAL            ok=${totalOk} err=${totalErr} rps=${(totalOk / elapsed).toFixed(1)} ` +
      `p50=${pct(allLat, 50).toFixed(0)}ms p95=${p95.toFixed(0)}ms p99=${pct(allLat, 99).toFixed(0)}ms`,
  );
  const maxErrorRate = Number(process.env.LOAD_MAX_ERROR_RATE || 0.05);
  const maxP95Ms = Number(process.env.LOAD_MAX_P95_MS || 0);
  const summary = {
    base: BASE,
    concurrency: CONCURRENCY,
    durationSeconds: Number(elapsed.toFixed(2)),
    totalOk,
    totalErr,
    errorRate,
    rps: Number((totalOk / elapsed).toFixed(1)),
    p50Ms: Number(pct(allLat, 50).toFixed(1)),
    p95Ms: Number(p95.toFixed(1)),
    p99Ms: Number(pct(allLat, 99).toFixed(1)),
    thresholds: { maxErrorRate, maxP95Ms },
  };
  if (process.env.LOAD_SUMMARY_FILE) {
    require("node:fs").writeFileSync(
      process.env.LOAD_SUMMARY_FILE,
      JSON.stringify(summary, null, 2),
    );
  }
  console.log("SUMMARY " + JSON.stringify(summary));
  if (totalOk === 0 || errorRate > maxErrorRate) {
    console.error(
      `Load test failed: error rate ${(errorRate * 100).toFixed(2)}% > ${(maxErrorRate * 100).toFixed(2)}%`,
    );
    process.exit(1);
  }
  if (maxP95Ms > 0 && p95 > maxP95Ms) {
    console.error(
      `Load test failed: p95 ${p95.toFixed(0)}ms > ${maxP95Ms}ms`,
    );
    process.exit(1);
  }
})();
