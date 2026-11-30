-- Additive migration:
-- 1. Add FAILED to OrderStatus enum for explicit non-captured failure closure.
-- 2. Enforce database-level uniqueness on subscriptions.initial_order_id (multiple NULLs allowed in PostgreSQL).

ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'FAILED';

DROP INDEX IF EXISTS "subscriptions_initial_order_id_idx";

CREATE UNIQUE INDEX "subscriptions_initial_order_id_key" ON "subscriptions"("initial_order_id");
