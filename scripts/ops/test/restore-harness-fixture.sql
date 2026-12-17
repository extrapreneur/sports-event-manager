-- Rows for the restore harness test (restore-harness.test.sh): two tenants,
-- each with events, tenant A also with an sms_usage row (a keep-live table).
-- Applied to BOTH harness databases, so nothing may differ between them:
-- ids and tokens come from md5() instead of gen_random_uuid(), and
-- created_at is a fixed value instead of now(). Otherwise diff-tenant.sh
-- would report those columns as changed. The test looks tenants up by slug.
INSERT INTO public.tenants (id, name, slug, tier, created_at) VALUES
  (md5('harness-a')::uuid, 'Harness tenant A', 'harness-a', 'professional', '2000-01-01'),
  (md5('harness-b')::uuid, 'Harness tenant B', 'harness-b', 'professional', '2000-01-01');

INSERT INTO public.events (id, tenant_id, name, event_type, created_at, claim_token)
SELECT md5(t.slug || n)::uuid, t.id, 'Harness event ' || n, 'other', '2000-01-01', md5(t.slug || n || 'token')::uuid
FROM public.tenants t, generate_series(1, 2) AS n
WHERE t.slug IN ('harness-a', 'harness-b');

INSERT INTO public.sms_usage (id, tenant_id, kind, status, created_at)
SELECT md5(slug || 'sms')::uuid, id, 'announcement', 'sent', '2000-01-01' FROM public.tenants WHERE slug = 'harness-a';
