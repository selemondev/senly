WITH grouped_prices AS (
    SELECT id, model, type, transform_quantity_divide_by AS package_size,
           coalesce(transform_quantity_round, 'UP') AS rounding, active, archived_at
    FROM prices
    WHERE transform_quantity_divide_by IS NOT NULL OR model = 'PACKAGE'
), records AS (
    SELECT l.price_id, 'invoice' AS source, i.id, i.created_at,
           i.status::text AS status, i.currency, i.test_clock_id
    FROM invoice_line_items l
    JOIN invoices i ON i.id = l.invoice_id
    UNION ALL
    SELECT l.price_id, 'checkout', c.id, c.created_at,
           c.status::text, c.currency, c.test_clock_id
    FROM checkout_session_line_items l
    JOIN checkout_sessions c ON c.id = l.session_id
    UNION ALL
    SELECT l.price_id, 'subscription', s.id, s.created_at,
           s.status::text, s.currency, s.test_clock_id
    FROM subscription_items l
    JOIN subscriptions s ON s.id = l.subscription_id
    UNION ALL
    SELECT p.id, 'payment_link', l.id, l.created_at,
           CASE WHEN l.active THEN 'ACTIVE' ELSE 'INACTIVE' END, l.currency, l.test_clock_id
    FROM payment_links l
    CROSS JOIN LATERAL jsonb_array_elements(l.line_items) item
    JOIN grouped_prices p ON item->>'price_id' IN (p.id::text, 'price_' || p.id)
    UNION ALL
    SELECT p.id, 'agent_quote', q.id, q.created_at, q.status::text, q.currency, NULL
    FROM agent_quotes q
    CROSS JOIN LATERAL jsonb_array_elements(q.line_items) item
    JOIN grouped_prices p ON item->>'price_id' IN (p.id::text, 'price_' || p.id)
)
SELECT DISTINCT p.id AS price_id, p.type, p.model, p.package_size, p.rounding,
       p.active, p.archived_at, r.source, r.id AS record_id, r.created_at,
       r.status, r.currency, r.test_clock_id
FROM grouped_prices p
LEFT JOIN records r ON r.price_id = p.id
ORDER BY price_id, r.created_at, r.source, record_id;
