-- Paystack payments made while the app was in test mode moved no real money. They are marked, so the payments
-- list and the revenue figures count only real payments. Nothing is deleted and no amount changes.
-- A payment is a test when Paystack itself said so ("domain": "test"), or when it was started before live
-- payments were switched on and never reached Paystack.
UPDATE payments p SET is_test = true
 WHERE p.method = 'PAYSTACK' AND p.is_test = false
   AND NOT EXISTS (SELECT 1 FROM payment_events e WHERE e.payment_id = p.id AND coalesce(e.payload->'data'->>'domain', e.payload->>'domain') = 'live')
   AND (EXISTS (SELECT 1 FROM payment_events e WHERE e.payment_id = p.id AND coalesce(e.payload->'data'->>'domain', e.payload->>'domain') = 'test')
        OR (p.created_at < '2027-01-01 14:09:47+00' AND p.status <> 'SUCCESS'));
