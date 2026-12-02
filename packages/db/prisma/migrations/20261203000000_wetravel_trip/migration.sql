-- WeTravel trip created from the approved quote (Will, 2026-12-01). Additive.
ALTER TABLE "travel_requests" ADD COLUMN "wetravel_trip_uuid" TEXT;
ALTER TABLE "travel_requests" ADD COLUMN "wetravel_trip_url" TEXT;
ALTER TABLE "travel_requests" ADD COLUMN "wetravel_trip_version_id" UUID;
CREATE UNIQUE INDEX "travel_requests_wetravel_trip_uuid_key" ON "travel_requests"("wetravel_trip_uuid");
