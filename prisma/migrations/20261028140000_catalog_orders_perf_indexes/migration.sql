-- Performance indexes for customer catalog listing, facets, and order list.
-- Justified by product.service findAll/getCategoryFacets and orders.service findAll.

CREATE INDEX IF NOT EXISTS "products_status_visible_display_order_idx"
  ON "products" ("entity_status", "is_visible", "display_order", "priority");

CREATE INDEX IF NOT EXISTS "products_status_visible_retail_price_idx"
  ON "products" ("entity_status", "is_visible", "retail_price");

CREATE INDEX IF NOT EXISTS "products_brand_idx"
  ON "products" ("brand");

CREATE INDEX IF NOT EXISTS "orders_customer_deleted_created_idx"
  ON "orders" ("customer_id", "deleted_at", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "orders_customer_deleted_status_created_idx"
  ON "orders" ("customer_id", "deleted_at", "order_status", "created_at" DESC);
