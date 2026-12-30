#!/usr/bin/env node
/**
 * Cập nhật cân nặng/kích thước thực tế cho các nhóm hàng cồng kềnh:
 * ưu tiên đọc specsTable (Kích thước / Trọng lượng) đã crawl, nếu thiếu thì
 * ước lượng theo dung tích (lít), màn hình (inch), công suất (HP/BTU),
 * khối lượng giặt/sấy (kg)... Thay thế các giá trị mặc định thô trước đó.
 *
 * Usage trong container server:
 *   node scripts/backfill-bulky-shipping.cjs            # dry-run + report
 *   node scripts/backfill-bulky-shipping.cjs --apply    # ghi DB
 */
const { PrismaClient } = require("@prisma/client");

const APPLY = process.argv.includes("--apply");
const BULKY = {
  "tu-lanh": { kind: "fridge" },
  "tu-dong-tu-mat": { kind: "fridge" },
  "may-lanh": { kind: "ac" },
  tivi: { kind: "tv" },
  "may-giat": { kind: "washer" },
  "may-say-quan-ao": { kind: "dryer" },
  "may-rua-chen": { kind: "dishwasher" },
  "may-nuoc-nong": { kind: "water_heater" },
  "may-hut-mui": { kind: "hood" },
  "may-loc-khong-khi": { kind: "air_purifier" },
  "may-loc-nuoc": { kind: "water_purifier" },
  "may-hut-bui": { kind: "vacuum" },
  "bep-dien": { kind: "stove" },
  "lo-vi-song": { kind: "microwave" },
  ban: { kind: "table" },
  ghe: { kind: "chair" },
  "ghe-massage": { kind: "massage_chair" },
  giuong: { kind: "bed" },
  sofa: { kind: "sofa" },
  "tu-ke": { kind: "cabinet" },
};

const num = (s) => Number(String(s).replace(",", "."));
const roundInt = (n) => Math.max(1, Math.round(n));
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function specsOf(variant) {
  const a = variant?.attributes || {};
  const st = Array.isArray(a.specsTable) ? a.specsTable : [];
  const specs = Array.isArray(a.specs) ? a.specs : [];
  return { st, specs };
}
function specText(variant, labelRe, excludeRe) {
  const { st, specs } = specsOf(variant);
  for (const row of st) {
    const label = String(row?.label || "");
    if (labelRe.test(label) && !(excludeRe && excludeRe.test(label))) {
      return String(row?.value || "");
    }
  }
  for (const line of specs) {
    const s = String(line || "");
    const idx = s.indexOf(":");
    if (idx > 0) {
      const label = s.slice(0, idx);
      const value = s.slice(idx + 1);
      if (labelRe.test(label) && !(excludeRe && excludeRe.test(label))) {
        return value;
      }
    }
  }
  return "";
}

function parseDimensions(text) {
  if (!text) return null;
  let t = String(text)
    .toLowerCase()
    .replace(/×/g, "x")
    .replace(/\*/g, "x")
    .replace(/\s+/g, " ");
  // "Cao 85 cm - Rộng 60 cm - Sâu 56.5 cm" hoặc thứ tự bất kỳ
  const named = {};
  for (const [key, re] of [
    ["h", /(?:cao|height)\s*:?\s*(\d+(?:[.,]\d+)?)\s*(cm|mm)/],
    ["w", /(?:rộng|ngang|width)\s*:?\s*(\d+(?:[.,]\d+)?)\s*(cm|mm)/],
    ["d", /(?:sâu|dày|depth)\s*:?\s*(\d+(?:[.,]\d+)?)\s*(cm|mm)/],
  ]) {
    const m = t.match(re);
    if (m) named[key] = num(m[1]) / (m[2] === "mm" ? 10 : 1);
  }
  if (named.h && named.w && named.d)
    return [named.h, named.w, named.d].map(roundInt);
  const m = t.match(
    /(\d+(?:[.,]\d+)?)\s*x\s*(\d+(?:[.,]\d+)?)\s*x\s*(\d+(?:[.,]\d+)?)\s*(mm|cm)?/,
  );
  if (!m) return null;
  let vals = [num(m[1]), num(m[2]), num(m[3])];
  const unit = m[4] || (Math.max(...vals) > 300 ? "mm" : "cm");
  if (unit === "mm") vals = vals.map((v) => v / 10);
  if (vals.some((v) => !Number.isFinite(v) || v <= 0 || v > 400)) return null;
  return vals.map(roundInt);
}

function parseWeightGrams(text) {
  if (!text) return null;
  const m = String(text).match(/(\d+(?:[.,]\d+)?)\s*(kg|g)\b/i);
  if (!m) return null;
  const value = num(m[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const grams = m[2].toLowerCase() === "kg" ? value * 1000 : value;
  if (grams < 50 || grams > 500000) return null;
  return roundInt(grams);
}

function getLiters(name, variant, fallback = 250) {
  const spec = specText(
    variant,
    /^(dung tích|dung tích tổng|dung tích thực|thể tích)$/i,
  );
  for (const text of [spec, name, variant?.attributes?.specs?.join(" ") || ""]) {
    const m = String(text).match(/(\d+(?:[.,]\d+)?)\s*(?:lít|lit|l)\b/i);
    if (m) return num(m[1]);
    const range = String(text).match(/(\d+)\s*[-–]\s*(\d+)\s*(?:lít|lit|l)\b/i);
    if (range) return (Number(range[1]) + Number(range[2])) / 2;
  }
  const nameNum = String(name).match(/(\d{2,4})\s*l\b/i);
  if (nameNum) return Number(nameNum[1]);
  return fallback;
}

function getInches(name, variant) {
  const spec = specText(variant, /kích cỡ màn hình|kích thước màn hình/i);
  for (const text of [spec, name]) {
    const m = String(text).match(/(\d+(?:[.,]\d+)?)\s*(?:inch|in\b|")/i);
    if (m) return num(m[1]);
    const cm = String(text).match(/(\d{2,3})\s*cm/i);
    if (cm && /tivi|tv/i.test(name)) return num(cm[1]) / 2.54;
  }
  const bare = String(name).match(/\b(\d{2})\s*(?:inch)?\b/i);
  return bare ? Number(bare[1]) : 43;
}

function getHp(name, variant) {
  const spec = specText(variant, /công suất làm lạnh/i);
  const all = [spec, name].filter(Boolean).join(" ");
  const hp = all.match(/(\d+(?:[.,]\d+)?)\s*(?:hp|ngựa)/i);
  if (hp) return num(hp[1]);
  const btu = all.match(/(\d{4,5})\s*btu/i);
  if (btu && Number(btu[1]) >= 7000 && Number(btu[1]) <= 40000)
    return Number(btu[1]) / 9000;
  const btuDot = all.match(/(\d{1,2}[.,]\d{3})\s*btu/i);
  if (btuDot) return num(btuDot[1]) / 9000;
  return 1.5;
}

function getDrumKg(name, variant) {
  const spec = specText(variant, /khối lượng giặt|khối lượng sấy/i);
  for (const text of [name, spec]) {
    const range = String(text).match(/(\d+(?:[.,]\d+)?)\s*[-–]\s*(\d+(?:[.,]\d+)?)\s*kg/i);
    if (range) return Math.max(num(range[1]), num(range[2]));
    const m = String(text).match(/(\d+(?:[.,]\d+)?)\s*kg/i);
    if (m) return num(m[1]);
  }
  const s = specText(variant, /khối lượng giặt|khối lượng sấy/i);
  const m = String(s).match(/(\d+(?:[.,]\d+)?)/);
  return m ? num(m[1]) : 8;
}

function getSets(name) {
  const m = String(name).match(/(\d+)\s*(?:bộ|sets?)\b/i);
  return m ? Number(m[1]) : 12;
}

function formula(kind, name, variant) {
  switch (kind) {
    case "fridge": {
      const liters = clamp(getLiters(name, variant, 250), 40, 900);
      return {
        weightGrams: roundInt((18 + liters * 0.09) * 1000),
        lengthCm: roundInt(clamp(45 + liters * 0.04, 45, 95)),
        widthCm: roundInt(clamp(45 + liters * 0.035, 45, 85)),
        heightCm: roundInt(clamp(70 + liters * 0.18, 70, 210)),
        basis: `dung tích ${Math.round(liters)}L`,
      };
    }
    case "ac": {
      const hp = clamp(getHp(name, variant), 1, 5);
      return {
        weightGrams: roundInt((28 + hp * 11) * 1000),
        lengthCm: roundInt(75 + hp * 8),
        widthCm: 35,
        heightCm: roundInt(50 + hp * 5),
        basis: `${hp.toFixed(1)} HP`,
      };
    }
    case "tv": {
      const inch = clamp(getInches(name, variant), 24, 100);
      return {
        weightGrams: roundInt((4 + inch * 0.16) * 1000),
        lengthCm: roundInt(inch * 2.2 + 10),
        widthCm: 20,
        heightCm: roundInt(inch * 1.25 + 10),
        basis: `${Math.round(inch)} inch`,
      };
    }
    case "washer": {
      const kg = clamp(getDrumKg(name, variant), 5, 25);
      return {
        weightGrams: roundInt((18 + kg * 4.5) * 1000),
        lengthCm: 60,
        widthCm: roundInt(48 + kg * 1.5),
        heightCm: 85,
        basis: `giặt ${kg}kg`,
      };
    }
    case "dryer": {
      const kg = clamp(getDrumKg(name, variant), 5, 25);
      return {
        weightGrams: roundInt((20 + kg * 3.5) * 1000),
        lengthCm: 60,
        widthCm: 65,
        heightCm: 85,
        basis: `sấy ${kg}kg`,
      };
    }
    case "dishwasher": {
      const sets = clamp(getSets(name), 6, 20);
      return {
        weightGrams: roundInt((30 + sets * 1.5) * 1000),
        lengthCm: 60,
        widthCm: 60,
        heightCm: 85,
        basis: `${sets} bộ`,
      };
    }
    case "water_heater": {
      const liters = clamp(getLiters(name, variant, 20), 6, 50);
      return {
        weightGrams: roundInt((6 + liters * 0.6) * 1000),
        lengthCm: roundInt(35 + liters * 1.2),
        widthCm: 35,
        heightCm: 30,
        basis: `${Math.round(liters)}L`,
      };
    }
    case "hood":
      return { weightGrams: 12000, lengthCm: 90, widthCm: 40, heightCm: 50, basis: "mặc định máy hút mùi" };
    case "air_purifier":
      return { weightGrams: 10000, lengthCm: 40, widthCm: 30, heightCm: 60, basis: "mặc định lọc không khí" };
    case "water_purifier":
      return { weightGrams: 15000, lengthCm: 35, widthCm: 30, heightCm: 80, basis: "mặc định lọc nước" };
    case "vacuum":
      return { weightGrams: 6000, lengthCm: 40, widthCm: 30, heightCm: 25, basis: "mặc định máy hút bụi" };
    case "stove":
      return { weightGrams: 8000, lengthCm: 70, widthCm: 45, heightCm: 15, basis: "mặc định bếp điện" };
    case "microwave": {
      const liters = clamp(getLiters(name, variant, 23), 15, 40);
      return {
        weightGrams: roundInt((10 + liters * 0.25) * 1000),
        lengthCm: 55,
        widthCm: 45,
        heightCm: 35,
        basis: `${Math.round(liters)}L`,
      };
    }
    case "table":
      return { weightGrams: 15000, lengthCm: 120, widthCm: 60, heightCm: 75, basis: "mặc định bàn" };
    case "chair":
      return { weightGrams: 6000, lengthCm: 55, widthCm: 55, heightCm: 85, basis: "mặc định ghế" };
    case "massage_chair":
      return { weightGrams: 65000, lengthCm: 110, widthCm: 70, heightCm: 100, basis: "mặc định ghế massage" };
    case "bed":
      return { weightGrams: 50000, lengthCm: 160, widthCm: 200, heightCm: 40, basis: "mặc định giường" };
    case "sofa":
      return { weightGrams: 55000, lengthCm: 190, widthCm: 85, heightCm: 85, basis: "mặc định sofa" };
    case "cabinet":
      return { weightGrams: 45000, lengthCm: 100, widthCm: 50, heightCm: 120, basis: "mặc định tủ/kệ" };
    default:
      return { weightGrams: 1000, lengthCm: 30, widthCm: 20, heightCm: 15, basis: "fallback" };
  }
}

const MAX_KG = {
  fridge: 200, ac: 100, tv: 80, washer: 150, dryer: 150, dishwasher: 120,
  water_heater: 60, hood: 50, air_purifier: 40, water_purifier: 50,
  vacuum: 30, stove: 20, microwave: 40, table: 100, chair: 25,
  massage_chair: 150, bed: 150, sofa: 150, cabinet: 150,
};
function computeFor(product, variant) {
  const kind = BULKY[product.category?.slug]?.kind;
  if (!kind) return null;
  const name = product.name || "";
  if (kind === "tv" && /khung treo|giá treo|chân đế|remote|điều khiển/i.test(name))
    return { weightGrams: 1000, lengthCm: 50, widthCm: 20, heightCm: 10, basis: "phụ kiện tivi", parsedDims: false, parsedWeight: false };
  if (kind === "massage_chair" && !/ghế massage/i.test(name))
    return { weightGrams: 2000, lengthCm: 35, widthCm: 25, heightCm: 12, basis: "thiết bị massage cầm tay", parsedDims: false, parsedWeight: false };
  if (kind === "stove" && /hút mùi/i.test(name))
    return { weightGrams: 12000, lengthCm: 90, widthCm: 40, heightCm: 50, basis: "máy hút mùi", parsedDims: false, parsedWeight: false };
  const dimText = specText(variant, /kích thước/i);
  const parsedDims = parseDimensions(dimText);
  const weightText =
    specText(
      variant,
      /^(trọng lượng|khối lượng)/i,
      /giặt|sấy|nước|thực phẩm|vải|dung tích/i,
    ) ||
    (() => {
      const m = String(product.description || "").match(
        /(?:trọng lượng|khối lượng)(?!\s*(?:giặt|sấy|nước|thực phẩm))[^0-9]{0,15}(\d+(?:[.,]\d+)?\s*(?:kg|g))/i,
      );
      return m ? m[1] : "";
    })();
  const parsedGrams = parseWeightGrams(weightText);
  const f = formula(kind, name, variant);
  const dims = parsedDims || [f.lengthCm, f.widthCm, f.heightCm];
  const sorted = [...dims].sort((a, b) => b - a);
  const maxGrams = (MAX_KG[kind] || 150) * 1000;
  let weightGrams = parsedGrams && parsedGrams <= maxGrams ? parsedGrams : f.weightGrams;
  if (weightGrams > maxGrams) weightGrams = maxGrams;
  return {
    weightGrams,
    lengthCm: sorted[0],
    widthCm: sorted[1],
    heightCm: sorted[2],
    basis: f.basis,
    parsedDims: !!parsedDims,
    parsedWeight: !!(parsedGrams && parsedGrams <= maxGrams),
  };
}

const db = new PrismaClient();
(async () => {
  const cats = await db.category.findMany({
    where: { slug: { in: Object.keys(BULKY) } },
    select: { id: true, slug: true, name: true },
  });
  const report = {};
  let total = 0;
  let manualQuote = 0;
  const updates = [];
  for (const c of cats) {
    report[c.slug] = {
      variants: 0,
      parsedDims: 0,
      parsedWeight: 0,
      formulaDims: 0,
      manualQuote: 0,
      samples: [],
    };
    const products = await db.product.findMany({
      where: { categoryId: c.id, deletedAt: null },
      include: { category: true, variants: true },
    });
    for (const p of products) {
      for (const v of p.variants || []) {
        const r = computeFor(p, v);
        if (!r) continue;
        total++;
        const st = report[c.slug];
        st.variants++;
        if (r.parsedDims) st.parsedDims++; else st.formulaDims++;
        if (r.parsedWeight) st.parsedWeight++;
        const heavy = r.weightGrams >= 20000 || Math.max(r.lengthCm, r.widthCm, r.heightCm) > 150;
        if (heavy) { st.manualQuote++; manualQuote++; }
        if (st.samples.length < 3) {
          st.samples.push({
            product: p.name.slice(0, 55),
            sku: v.sku,
            kg: Math.round(r.weightGrams / 100) / 10,
            cm: `${r.lengthCm}x${r.widthCm}x${r.heightCm}`,
            basis: r.basis,
            parsed: `${r.parsedDims ? "spec-dims" : "formula-dims"}/${r.parsedWeight ? "spec-weight" : "formula-weight"}`,
            manualQuote: heavy,
          });
        }
        updates.push({
          id: v.id,
          weightGrams: r.weightGrams,
          lengthCm: r.lengthCm,
          widthCm: r.widthCm,
          heightCm: r.heightCm,
        });
      }
    }
  }
  if (APPLY) {
    for (let i = 0; i < updates.length; i += 200) {
      const chunk = updates.slice(i, i + 200);
      await db.$transaction(
        chunk.map((u) =>
          db.variant.update({
            where: { id: u.id },
            data: {
              weightGrams: u.weightGrams,
              lengthCm: u.lengthCm,
              widthCm: u.widthCm,
              heightCm: u.heightCm,
            },
          }),
        ),
      );
    }
  }
  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "APPLY" : "DRY_RUN",
        totalVariants: total,
        manualQuoteVariants: manualQuote,
        categories: report,
      },
      null,
      2,
    ),
  );
  await db.$disconnect();
})().catch(async (e) => {
  console.error(e);
  await db.$disconnect().catch(() => {});
  process.exit(1);
});
