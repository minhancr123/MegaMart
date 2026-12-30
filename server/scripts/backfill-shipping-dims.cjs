#!/usr/bin/env node
/**
 * Gán mặc định cân nặng/kích thước kiện hàng cho các Variant còn thiếu,
 * theo nhóm danh mục sản phẩm. Chỉ điền field đang null/0, không ghi đè
 * variant đã có đủ thông tin.
 *
 * Usage (trong container server hoặc nơi có DATABASE_URL + @prisma/client):
 *   node scripts/backfill-shipping-dims.cjs            # dry-run
 *   node scripts/backfill-shipping-dims.cjs --apply    # ghi DB
 */
const { PrismaClient } = require("@prisma/client");

const APPLY = process.argv.includes("--apply");
const DEFAULTS = {
  tivi: { weightGrams: 9000, lengthCm: 120, widthCm: 20, heightCm: 70 },
  "may-lanh": { weightGrams: 12000, lengthCm: 90, widthCm: 35, heightCm: 35 },
  "tu-lanh": { weightGrams: 18000, lengthCm: 70, widthCm: 70, heightCm: 140 },
  "tu-dong-tu-mat": { weightGrams: 15000, lengthCm: 65, widthCm: 65, heightCm: 110 },
  "may-giat": { weightGrams: 15000, lengthCm: 65, widthCm: 65, heightCm: 90 },
  "may-say-quan-ao": { weightGrams: 12000, lengthCm: 65, widthCm: 65, heightCm: 85 },
  "may-rua-chen": { weightGrams: 15000, lengthCm: 60, widthCm: 60, heightCm: 85 },
  laptop: { weightGrams: 2500, lengthCm: 45, widthCm: 35, heightCm: 8 },
  "may-tinh-bang": { weightGrams: 900, lengthCm: 30, widthCm: 22, heightCm: 5 },
  "dien-thoai": { weightGrams: 500, lengthCm: 18, widthCm: 10, heightCm: 6 },
  "dong-ho-thong-minh": { weightGrams: 300, lengthCm: 12, widthCm: 10, heightCm: 6 },
  "phu-kien": { weightGrams: 400, lengthCm: 18, widthCm: 12, heightCm: 6 },
  "tai-nghe": { weightGrams: 400, lengthCm: 18, widthCm: 14, heightCm: 8 },
  "am-thanh": { weightGrams: 3500, lengthCm: 45, widthCm: 30, heightCm: 25 },
  camera: { weightGrams: 700, lengthCm: 20, widthCm: 15, heightCm: 12 },
  "may-chieu": { weightGrams: 2500, lengthCm: 35, widthCm: 30, heightCm: 15 },
  "may-hut-bui": { weightGrams: 5000, lengthCm: 40, widthCm: 30, heightCm: 25 },
  "may-loc-khong-khi": { weightGrams: 6000, lengthCm: 40, widthCm: 30, heightCm: 60 },
  "may-loc-nuoc": { weightGrams: 7000, lengthCm: 40, widthCm: 35, heightCm: 55 },
  "may-nuoc-nong": { weightGrams: 8000, lengthCm: 45, widthCm: 35, heightCm: 40 },
  "may-hut-mui": { weightGrams: 8000, lengthCm: 90, widthCm: 40, heightCm: 50 },
  "bep-dien": { weightGrams: 5000, lengthCm: 70, widthCm: 45, heightCm: 15 },
  "lo-vi-song": { weightGrams: 12000, lengthCm: 55, widthCm: 45, heightCm: 35 },
  "noi-chien-noi-nuong": { weightGrams: 5500, lengthCm: 40, widthCm: 35, heightCm: 35 },
  "noi-com-dien": { weightGrams: 3500, lengthCm: 35, widthCm: 30, heightCm: 30 },
  "noi-ap-suat": { weightGrams: 5000, lengthCm: 35, widthCm: 35, heightCm: 35 },
  "binh-dun-sieu-toc": { weightGrams: 1500, lengthCm: 30, widthCm: 25, heightCm: 25 },
  "may-xay-ep": { weightGrams: 3000, lengthCm: 30, widthCm: 25, heightCm: 35 },
  "may-pha-ca-phe": { weightGrams: 4500, lengthCm: 35, widthCm: 30, heightCm: 40 },
  "may-say-toc": { weightGrams: 600, lengthCm: 25, widthCm: 15, heightCm: 10 },
  "may-cao-rau": { weightGrams: 300, lengthCm: 18, widthCm: 12, heightCm: 8 },
  "ban-ui": { weightGrams: 1500, lengthCm: 30, widthCm: 15, heightCm: 15 },
  quat: { weightGrams: 3500, lengthCm: 50, widthCm: 25, heightCm: 45 },
  "may-do-huyet-ap": { weightGrams: 400, lengthCm: 18, widthCm: 14, heightCm: 10 },
  "can-suc-khoe": { weightGrams: 1500, lengthCm: 35, widthCm: 35, heightCm: 12 },
  "do-dung-nha-bep": { weightGrams: 1200, lengthCm: 30, widthCm: 25, heightCm: 15 },
  ban: { weightGrams: 15000, lengthCm: 120, widthCm: 70, heightCm: 20 },
  ghe: { weightGrams: 7000, lengthCm: 60, widthCm: 60, heightCm: 90 },
  "ghe-massage": { weightGrams: 18000, lengthCm: 110, widthCm: 70, heightCm: 100 },
  giuong: { weightGrams: 18000, lengthCm: 140, widthCm: 80, heightCm: 25 },
  sofa: { weightGrams: 18000, lengthCm: 140, widthCm: 80, heightCm: 80 },
  "tu-ke": { weightGrams: 15000, lengthCm: 100, widthCm: 50, heightCm: 120 },
};
const FALLBACK = { weightGrams: 1000, lengthCm: 30, widthCm: 20, heightCm: 15 };

const db = new PrismaClient();

(async () => {
  const categories = await db.category.findMany({
    select: { id: true, slug: true, name: true },
    orderBy: { slug: "asc" },
  });
  const categoryMap = new Map(categories.map((c) => [c.id, c]));
  const report = [];
  let totalPlan = 0;

  for (const c of categories) {
    const d = DEFAULTS[c.slug] || FALLBACK;
    const missing = await db.variant.count({
      where: {
        product: { categoryId: c.id },
        OR: [
          { weightGrams: null },
          { weightGrams: { lte: 0 } },
          { lengthCm: null },
          { lengthCm: { lte: 0 } },
          { widthCm: null },
          { widthCm: { lte: 0 } },
          { heightCm: null },
          { heightCm: { lte: 0 } },
        ],
      },
    });
    if (!missing) continue;
    report.push({
      category: c.slug,
      missing,
      profile: DEFAULTS[c.slug] ? "mapped" : "fallback",
      weightGrams: d.weightGrams,
      lengthCm: d.lengthCm,
      widthCm: d.widthCm,
      heightCm: d.heightCm,
    });
    totalPlan += missing;
    if (APPLY) {
      await db.$executeRaw`
        UPDATE "Variant" v
        SET "weightGrams" = COALESCE(NULLIF(v."weightGrams", 0), ${d.weightGrams}),
            "lengthCm" = COALESCE(NULLIF(v."lengthCm", 0), ${d.lengthCm}),
            "widthCm" = COALESCE(NULLIF(v."widthCm", 0), ${d.widthCm}),
            "heightCm" = COALESCE(NULLIF(v."heightCm", 0), ${d.heightCm})
        FROM "Product" p
        WHERE v."productId" = p."id"
          AND p."categoryId" = ${c.id}
          AND (
            v."weightGrams" IS NULL OR v."weightGrams" <= 0 OR
            v."lengthCm" IS NULL OR v."lengthCm" <= 0 OR
            v."widthCm" IS NULL OR v."widthCm" <= 0 OR
            v."heightCm" IS NULL OR v."heightCm" <= 0
          )`;
    }
  }

  // Sản phẩm không có danh mục
  if (APPLY) {
    await db.$executeRaw`
      UPDATE "Variant" v
      SET "weightGrams" = COALESCE(NULLIF(v."weightGrams", 0), ${FALLBACK.weightGrams}),
          "lengthCm" = COALESCE(NULLIF(v."lengthCm", 0), ${FALLBACK.lengthCm}),
          "widthCm" = COALESCE(NULLIF(v."widthCm", 0), ${FALLBACK.widthCm}),
          "heightCm" = COALESCE(NULLIF(v."heightCm", 0), ${FALLBACK.heightCm})
      FROM "Product" p
      WHERE v."productId" = p."id" AND p."categoryId" IS NULL
        AND (
          v."weightGrams" IS NULL OR v."weightGrams" <= 0 OR
          v."lengthCm" IS NULL OR v."lengthCm" <= 0 OR
          v."widthCm" IS NULL OR v."widthCm" <= 0 OR
          v."heightCm" IS NULL OR v."heightCm" <= 0
        )`;
  }

  const remaining = await db.variant.count({
    where: {
      OR: [
        { weightGrams: null },
        { weightGrams: { lte: 0 } },
        { lengthCm: null },
        { lengthCm: { lte: 0 } },
        { widthCm: null },
        { widthCm: { lte: 0 } },
        { heightCm: null },
        { heightCm: { lte: 0 } },
      ],
    },
  });
  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "APPLY" : "DRY_RUN",
        planned: totalPlan,
        remainingMissing: remaining,
        categories: report,
      },
      null,
      2,
    ),
  );
  await db.$disconnect();
})()
  .catch(async (e) => {
    console.error(e);
    await db.$disconnect().catch(() => {});
    process.exit(1);
  });
