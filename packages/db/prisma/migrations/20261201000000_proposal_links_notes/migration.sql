-- Proposal links (YouTube or web pages) and a free paragraph under Incluye / No incluye. Additive.
ALTER TABLE "quote_versions" ADD COLUMN "includes_note" TEXT;
ALTER TABLE "quote_versions" ADD COLUMN "exclusions_note" TEXT;
ALTER TABLE "quote_versions" ADD COLUMN "links" JSONB;
