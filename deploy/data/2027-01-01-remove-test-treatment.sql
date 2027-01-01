-- The owner's fake "test" spa treatment (N100), made to try live card payments. It is deleted the same way the
-- dashboard deletes, so it can be put back from "Recently deleted". Its booking and payment are kept.
INSERT INTO deleted_items (id, kind, record_id, division_id, label, detail, previous)
SELECT gen_random_uuid(), 'treatment', t.id, t.division_id, t.name, t.category, jsonb_build_object('isActive', t.is_active)
  FROM spa_treatments t WHERE lower(trim(t.name)) = 'test' AND t.price_minor = 10000 AND t.deleted_at IS NULL
ON CONFLICT (kind, record_id) DO NOTHING;
UPDATE spa_treatments SET deleted_at = now(), is_active = false
 WHERE lower(trim(name)) = 'test' AND price_minor = 10000 AND deleted_at IS NULL;
