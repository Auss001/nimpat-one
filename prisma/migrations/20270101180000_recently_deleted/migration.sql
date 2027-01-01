-- Deleting in the dashboard takes an item off every list at once and can be undone ("Recently deleted").
-- Payments, stock history and the activity log stay protected from deletion: what was deleted is only hidden.
ALTER TABLE "products" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "properties" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "apartment_units" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "apartment_rooms" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "reservations" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "vehicles" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "vehicle_inquiries" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "service_offerings" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "service_bookings" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "spa_treatments" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "spa_practitioners" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "spa_appointments" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "logistics_requests" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "delivery_zones" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "quotations" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);

-- Paystack test-mode payments: no real money, so they are left out of the lists and figures once payments are live.
ALTER TABLE "payments" ADD COLUMN "is_test" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "deleted_items" (
  "id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "record_id" UUID NOT NULL,
  "division_id" UUID,
  "label" TEXT NOT NULL,
  "detail" TEXT,
  "previous" JSONB,
  "deleted_by_id" UUID,
  "deleted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "deleted_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "deleted_items_kind_record_id_key" ON "deleted_items"("kind", "record_id");
CREATE INDEX "deleted_items_deleted_at_idx" ON "deleted_items"("deleted_at");
