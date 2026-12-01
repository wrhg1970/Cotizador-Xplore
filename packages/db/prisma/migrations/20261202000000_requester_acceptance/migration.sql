-- The requester accepts an approved quote before it is sent to the school (Will, 2026-12-01). Additive.
ALTER TABLE "quote_versions" ADD COLUMN "requester_accepted_at" TIMESTAMPTZ(3);
ALTER TABLE "quote_versions" ADD COLUMN "requester_accepted_by_id" UUID;
