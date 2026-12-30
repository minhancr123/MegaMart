-- Additive reconciliation of pre-existing schema fields missing from 0_init.
-- CreateEnum
DO $$ BEGIN CREATE TYPE "public"."CampaignStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'COMPLETED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "public"."CampaignTrigger" AS ENUM ('MANUAL', 'ON_SIGNUP', 'HEALTH_DROP', 'BIRTHDAY', 'ABANDONED_CART'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "public"."CampaignType" AS ENUM ('VOUCHER', 'LOYALTY_POINTS', 'NOTIFICATION'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AlterTable
ALTER TABLE "public"."Address" ADD COLUMN IF NOT EXISTS     "lat" DOUBLE PRECISION,
ADD COLUMN IF NOT EXISTS     "lng" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "public"."ProductImage" ADD COLUMN IF NOT EXISTS     "variantId" TEXT;

-- AlterTable
ALTER TABLE "public"."Supplier" ADD COLUMN IF NOT EXISTS     "district" TEXT,
ADD COLUMN IF NOT EXISTS     "lat" DOUBLE PRECISION,
ADD COLUMN IF NOT EXISTS     "lng" DOUBLE PRECISION,
ADD COLUMN IF NOT EXISTS     "province" TEXT,
ADD COLUMN IF NOT EXISTS     "ward" TEXT;

-- AlterTable
ALTER TABLE "public"."Variant" ADD COLUMN IF NOT EXISTS     "saleCampaignId" TEXT;

-- AlterTable
ALTER TABLE "public"."Voucher" ADD COLUMN IF NOT EXISTS     "assignedUserId" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "public"."SaleCampaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "bannerUrl" TEXT,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "defaultDiscount" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SaleCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "public"."SaleCampaignItem" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "discountPercent" INTEGER NOT NULL,
    "salePrice" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SaleCampaignItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "public"."CustomerTag" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#f97316',
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerTag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "public"."CustomerTagAssignment" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,
    "assignedById" TEXT,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerTagAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "public"."CustomerNote" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "authorId" TEXT,
    "content" TEXT NOT NULL,
    "isPinned" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "public"."MarketingCampaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "type" "public"."CampaignType" NOT NULL,
    "trigger" "public"."CampaignTrigger" NOT NULL,
    "status" "public"."CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "targetSegment" TEXT,
    "minHealthScore" INTEGER,
    "rewardValue" DOUBLE PRECISION,
    "rewardType" TEXT,
    "startDate" TIMESTAMP(3),
    "endDate" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketingCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "public"."CampaignHistory" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actionTaken" TEXT NOT NULL,
    "executedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "public"."ProductRedirect" (
    "id" TEXT NOT NULL,
    "sourceSlug" TEXT,
    "sourceId" TEXT,
    "targetProductId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductRedirect_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SaleCampaign_status_idx" ON "public"."SaleCampaign"("status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SaleCampaign_startDate_endDate_idx" ON "public"."SaleCampaign"("startDate", "endDate");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SaleCampaignItem_campaignId_idx" ON "public"."SaleCampaignItem"("campaignId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SaleCampaignItem_variantId_idx" ON "public"."SaleCampaignItem"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SaleCampaignItem_campaignId_variantId_key" ON "public"."SaleCampaignItem"("campaignId", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CustomerTag_name_key" ON "public"."CustomerTag"("name");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CustomerTag_name_idx" ON "public"."CustomerTag"("name");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CustomerTagAssignment_userId_idx" ON "public"."CustomerTagAssignment"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CustomerTagAssignment_tagId_idx" ON "public"."CustomerTagAssignment"("tagId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CustomerTagAssignment_userId_tagId_key" ON "public"."CustomerTagAssignment"("userId", "tagId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CustomerNote_userId_idx" ON "public"."CustomerNote"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CustomerNote_authorId_idx" ON "public"."CustomerNote"("authorId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CustomerNote_isPinned_idx" ON "public"."CustomerNote"("isPinned");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CustomerNote_createdAt_idx" ON "public"."CustomerNote"("createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MarketingCampaign_status_idx" ON "public"."MarketingCampaign"("status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MarketingCampaign_trigger_idx" ON "public"."MarketingCampaign"("trigger");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MarketingCampaign_targetSegment_idx" ON "public"."MarketingCampaign"("targetSegment");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CampaignHistory_campaignId_idx" ON "public"."CampaignHistory"("campaignId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CampaignHistory_userId_idx" ON "public"."CampaignHistory"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CampaignHistory_executedAt_idx" ON "public"."CampaignHistory"("executedAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CampaignHistory_campaignId_userId_key" ON "public"."CampaignHistory"("campaignId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ProductRedirect_sourceSlug_key" ON "public"."ProductRedirect"("sourceSlug");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ProductRedirect_sourceId_key" ON "public"."ProductRedirect"("sourceId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ProductRedirect_targetProductId_idx" ON "public"."ProductRedirect"("targetProductId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ProductImage_variantId_idx" ON "public"."ProductImage"("variantId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Variant_saleCampaignId_idx" ON "public"."Variant"("saleCampaignId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Voucher_assignedUserId_idx" ON "public"."Voucher"("assignedUserId");

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "public"."Variant" ADD CONSTRAINT "Variant_saleCampaignId_fkey" FOREIGN KEY ("saleCampaignId") REFERENCES "public"."SaleCampaign"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "public"."SaleCampaignItem" ADD CONSTRAINT "SaleCampaignItem_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "public"."SaleCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "public"."SaleCampaignItem" ADD CONSTRAINT "SaleCampaignItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "public"."Variant"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "public"."Voucher" ADD CONSTRAINT "Voucher_assignedUserId_fkey" FOREIGN KEY ("assignedUserId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "public"."CustomerTagAssignment" ADD CONSTRAINT "CustomerTagAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "public"."CustomerTagAssignment" ADD CONSTRAINT "CustomerTagAssignment_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "public"."CustomerTag"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "public"."CustomerNote" ADD CONSTRAINT "CustomerNote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "public"."CustomerNote" ADD CONSTRAINT "CustomerNote_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "public"."CampaignHistory" ADD CONSTRAINT "CampaignHistory_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "public"."MarketingCampaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "public"."CampaignHistory" ADD CONSTRAINT "CampaignHistory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

