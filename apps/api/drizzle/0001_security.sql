-- Tenant isolation. A query sees rows only when the transaction names a company (app.company_id) or is marked as system
-- work (app.system). With neither set, every tenant table looks empty. FORCE applies this to the table owner as well.
CREATE FUNCTION app_can_access(row_company uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT row_company = nullif(current_setting('app.company_id', true), '')::uuid
      OR current_setting('app.system', true) = 'on'
$$;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT table_name FROM information_schema.columns
           WHERE table_schema = 'public' AND column_name = 'company_id' LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (app_can_access(company_id)) WITH CHECK (app_can_access(company_id))', t);
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE company ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE company FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON company USING (app_can_access(id)) WITH CHECK (app_can_access(id));
--> statement-breakpoint
-- Locked records: no update, no delete, for anyone using the application role.
CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% records are locked', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inspection', 'signature', 'unit_event', 'unit_field_change', 'rule_set_version', 'sync_operation', 'audit_log'] LOOP
    EXECUTE format('CREATE TRIGGER locked BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION refuse_change()', t);
    EXECUTE format('CREATE TRIGGER locked_truncate BEFORE TRUNCATE ON %I EXECUTE FUNCTION refuse_change()', t);
  END LOOP;
END $$;
--> statement-breakpoint
-- Sync cursor: stamp each written row with its transaction id.
CREATE FUNCTION stamp_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.sync_xid := pg_current_xact_id();
  RETURN NEW;
END $$;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT table_name FROM information_schema.columns
           WHERE table_schema = 'public' AND column_name = 'sync_xid' LOOP
    EXECUTE format('CREATE TRIGGER stamp_sync BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION stamp_sync()', t);
  END LOOP;
END $$;
--> statement-breakpoint
CREATE INDEX unit_sync ON unit (site_id, sync_xid);
--> statement-breakpoint
CREATE UNIQUE INDEX one_open_service_life ON deficiency (unit_id) WHERE type = 'past_service_life' AND status <> 'fixed' AND recorded_by = 'System';
