-- Quotation Studio — Phase A schema (Cloudflare D1 / SQLite compatible)
-- Apply: wrangler d1 execute qs-db --file=platform/schema.sql

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  /* admin | owner | manager | sales | production | site_engineer | viewer | custom — custom uses role_custom title */
  role          TEXT NOT NULL DEFAULT 'sales'
                CHECK (role IN ('admin', 'owner', 'manager', 'sales', 'production', 'site_engineer', 'viewer', 'custom')),
  role_custom   TEXT,
  /* Elevation flag, deliberately NOT a `role` value: it outranks owner without
     changing the role, so no label and no role-reading code moves when it is
     set. Only the designated ADMIN_EMAIL login may set or clear it, and only on
     its own row. Existing databases gain it via migrations/005-is-admin.sql. */
  is_admin      INTEGER NOT NULL DEFAULT 0,
  /* Proposal visibility flag (0/1). Admin and Owner always have full access;
     non-admin/non-owner members only see all proposals when granted here. */
  full_access   INTEGER NOT NULL DEFAULT 0,
  /* Contact number for the team panel. Display data only: never read during
     authentication, never part of a gate. Existing databases gain it via
     migrations/006-profile-info.sql. */
  phone         TEXT NOT NULL DEFAULT '',
  /* 0 until the member has saved their profile once, then 1. Drives the
     one-time "update your role and info" nudge. Changes no permission. */
  profile_done  INTEGER NOT NULL DEFAULT 0,
  /* Social profile links for the member card. Display data only, team-wide on
     purpose (a social profile is public anyway): never read at sign-in,
     never part of a gate. Existing databases gain them via
     migrations/007-member-links-likes.sql. */
  instagram_url TEXT NOT NULL DEFAULT '',
  linkedin_url  TEXT NOT NULL DEFAULT '',
  /* The member's own "any other link" — neither Instagram nor LinkedIn.
     Same contract as the two above: display data, team-wide, never read at
     sign-in and never part of a gate. Existing databases gain it via
     migrations/008-member-custom-link.sql. */
  custom_url    TEXT NOT NULL DEFAULT '',
  /* Department for team administration. Display + organisation data; role
     power still comes from `role`, `full_access` and ADMIN_EMAIL. Existing
     databases gain it via migrations/017-departments.sql. */
  department    TEXT NOT NULL DEFAULT '',
  /* Profile avatar (browser-cropped JPEG/PNG/WebP data URL, capped at 60 KB) + stamp for immutable ETag cache. */
  photo         TEXT NOT NULL DEFAULT '',
  photo_at      INTEGER NOT NULL DEFAULT 0,
  /* Synced theme preference ('light' | 'dark' | 'system' | ''), email opt-out, soft-disable, and activity tracking. */
  theme         TEXT NOT NULL DEFAULT '',
  mail_off      INTEGER NOT NULL DEFAULT 0,
  disabled      INTEGER NOT NULL DEFAULT 0,
  last_seen     TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

/* The heart on the member card: one row per (liker, target). The composite
   PRIMARY KEY is what makes it exactly ONE vote per member per member — a
   second insert for the same pair is rejected by SQLite, so the count cannot
   be inflated by a double click or a replayed request. Kudos confer NOTHING:
   they are a count of clicks, read only by the team list. */
CREATE TABLE IF NOT EXISTS member_likes (
  liker_id   TEXT NOT NULL,
  target_id  TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (liker_id, target_id)
);
CREATE INDEX IF NOT EXISTS idx_member_likes_target ON member_likes (target_id);

-- One-time password recovery codes (hash only; the raw code leaves the process
-- in the recovery email and is never stored).
CREATE TABLE IF NOT EXISTS password_resets (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  /* How many times a NEW code replaced the current one. Capped at 3 by the
     Worker, so one recovery attempt sends at most 4 emails. */
  resend_count INTEGER NOT NULL DEFAULT 0,
  /* Failed verification tries against THIS code. A 6-digit code has 1e6
     combinations, so five misses invalidate it rather than let a caller grind
     through the 10-minute window. */
  attempts     INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device     TEXT NOT NULL DEFAULT '',
  ip         TEXT NOT NULL DEFAULT '',
  last_seen  TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS customers (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL DEFAULT '',
  company    TEXT NOT NULL DEFAULT '',
  phone      TEXT NOT NULL DEFAULT '',
  email      TEXT NOT NULL DEFAULT '',
  site       TEXT NOT NULL DEFAULT '',
  notes      TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_customers_owner ON customers(owner_id);

CREATE TABLE IF NOT EXISTS proposals (
  id              TEXT PRIMARY KEY,
  owner_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id     TEXT REFERENCES customers(id) ON DELETE SET NULL,
  ref             TEXT NOT NULL DEFAULT '',
  title           TEXT NOT NULL DEFAULT 'Untitled',
  status          TEXT NOT NULL DEFAULT 'draft',
  version_label   TEXT NOT NULL DEFAULT '1.0',
  prev_id         TEXT,
  capacity        TEXT NOT NULL DEFAULT '',
  customer_name   TEXT NOT NULL DEFAULT '',
  form_json       TEXT NOT NULL DEFAULT '{}',
  content_json    TEXT,
  project_images_json TEXT,
  page_images_json    TEXT,
  options_json    TEXT NOT NULL DEFAULT '[]',
  local_id        TEXT,
  sent_at         TEXT,
  accepted_at     TEXT,
  revision        INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_proposals_owner ON proposals(owner_id);
CREATE INDEX IF NOT EXISTS idx_proposals_status ON proposals(status);
CREATE INDEX IF NOT EXISTS idx_proposals_updated ON proposals(updated_at);

-- Phase B: immutable published snapshots + secure customer access tokens
CREATE TABLE IF NOT EXISTS proposal_versions (
  id              TEXT PRIMARY KEY,
  proposal_id     TEXT NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  owner_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version_label   TEXT NOT NULL DEFAULT '1.0',
  snapshot_json   TEXT NOT NULL,
  snapshot_sha256 TEXT NOT NULL DEFAULT '',
  pdf_sha256      TEXT,
  pdf_path        TEXT,
  note            TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_versions_proposal ON proposal_versions(proposal_id);
CREATE INDEX IF NOT EXISTS idx_versions_owner ON proposal_versions(owner_id);

CREATE TABLE IF NOT EXISTS access_tokens (
  id              TEXT PRIMARY KEY,
  token_hash      TEXT NOT NULL UNIQUE,
  version_id      TEXT NOT NULL REFERENCES proposal_versions(id) ON DELETE CASCADE,
  proposal_id     TEXT NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  owner_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label           TEXT NOT NULL DEFAULT '',
  expires_at      TEXT,
  revoked_at      TEXT,
  created_at      TEXT NOT NULL,
  first_opened_at TEXT,
  last_opened_at  TEXT,
  open_count      INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_tokens_hash ON access_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_tokens_proposal ON access_tokens(proposal_id);
CREATE INDEX IF NOT EXISTS idx_tokens_version ON access_tokens(version_id);

CREATE TABLE IF NOT EXISTS portal_events (
  id          TEXT PRIMARY KEY,
  token_id    TEXT REFERENCES access_tokens(id) ON DELETE SET NULL,
  version_id  TEXT REFERENCES proposal_versions(id) ON DELETE SET NULL,
  proposal_id TEXT,
  owner_id    TEXT,
  event_type  TEXT NOT NULL,
  meta_json   TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_owner ON portal_events(owner_id);
CREATE INDEX IF NOT EXISTS idx_events_proposal ON portal_events(proposal_id);

-- Phase C: outbound send attempts (honest state machine — no fabricated delivery)
CREATE TABLE IF NOT EXISTS sends (
  id              TEXT PRIMARY KEY,
  proposal_id     TEXT NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  version_id      TEXT REFERENCES proposal_versions(id) ON DELETE SET NULL,
  token_id        TEXT REFERENCES access_tokens(id) ON DELETE SET NULL,
  owner_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel         TEXT NOT NULL
                  CHECK (channel IN ('whatsapp_manual', 'email_manual', 'copy_link', 'other')),
  state           TEXT NOT NULL DEFAULT 'draft'
                  CHECK (state IN (
                    'draft',
                    'share_clicked',
                    'submitted_to_provider',
                    'delivered',
                    'failed',
                    'cancelled'
                  )),
  recipient_name  TEXT NOT NULL DEFAULT '',
  recipient_to    TEXT NOT NULL DEFAULT '',
  message_body    TEXT NOT NULL DEFAULT '',
  portal_url      TEXT NOT NULL DEFAULT '',
  provider        TEXT NOT NULL DEFAULT 'manual',
  provider_message_id TEXT,
  note            TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  share_clicked_at TEXT,
  submitted_at    TEXT,
  delivered_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_sends_owner ON sends(owner_id);
CREATE INDEX IF NOT EXISTS idx_sends_proposal ON sends(proposal_id);
CREATE INDEX IF NOT EXISTS idx_sends_state ON sends(state);

-- Phase D: in-app notifications + follow-up tasks
CREATE TABLE IF NOT EXISTS notifications (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  proposal_id  TEXT REFERENCES proposals(id) ON DELETE SET NULL,
  event_id     TEXT,
  kind         TEXT NOT NULL DEFAULT 'info',
  title        TEXT NOT NULL DEFAULT '',
  body         TEXT NOT NULL DEFAULT '',
  read_at      TEXT,
  created_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notifications_owner ON notifications(owner_id);
CREATE INDEX IF NOT EXISTS idx_notifications_read ON notifications(owner_id, read_at);

CREATE TABLE IF NOT EXISTS tasks (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  proposal_id   TEXT REFERENCES proposals(id) ON DELETE SET NULL,
  title         TEXT NOT NULL DEFAULT '',
  notes         TEXT NOT NULL DEFAULT '',
  due_at        TEXT,
  status        TEXT NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'done', 'cancelled')),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  completed_at  TEXT,
  /* Tasks Manager. `status` above keeps its meaning (open | done | cancelled)
     and is derived from `stage`. Existing databases gain these columns at
     runtime (platform/task-core.mjs TASK_MIGRATE_COLS). */
  assignee_id      TEXT NOT NULL DEFAULT '',
  assigned_by      TEXT NOT NULL DEFAULT '',
  stage            TEXT NOT NULL DEFAULT '',
  priority         TEXT NOT NULL DEFAULT 'normal',
  task_type        TEXT NOT NULL DEFAULT 'general',
  start_at         TEXT,
  est_days         INTEGER,
  hold_reason      TEXT NOT NULL DEFAULT '',
  stage_changed_at TEXT,
  closed_at        TEXT,
  closed_by        TEXT NOT NULL DEFAULT '',
  deleted_at       TEXT,
  deleted_by       TEXT NOT NULL DEFAULT '',
  checklist_json   TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_tasks_owner ON tasks(owner_id);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id);

/* Append-only task history: who changed what, and when. */
CREATE TABLE IF NOT EXISTS task_events (
  id          TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL,
  at          TEXT NOT NULL,
  actor_id    TEXT NOT NULL DEFAULT '',
  actor_name  TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL,
  from_value  TEXT NOT NULL DEFAULT '',
  to_value    TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_task_events_task ON task_events(task_id, at);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_at);

-- Later: R2 file objects for server-held PDFs

CREATE TABLE IF NOT EXISTS gallery (
  id            TEXT PRIMARY KEY,
  store_key        TEXT NOT NULL DEFAULT '',
  file_name     TEXT NOT NULL DEFAULT '',
  mime          TEXT NOT NULL DEFAULT '',
  caption       TEXT NOT NULL DEFAULT '',
  category      TEXT NOT NULL DEFAULT 'site',
  size          INTEGER NOT NULL DEFAULT 0,
  created_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_gallery_created ON gallery(created_at);

CREATE TABLE IF NOT EXISTS gallery_blobs (
  id            TEXT PRIMARY KEY REFERENCES gallery(id) ON DELETE CASCADE,
  data          BLOB NOT NULL
);
-- Persistent cross-isolate Gemini rate limits. Contains counters only, never prompts.
CREATE TABLE IF NOT EXISTS assistant_usage (
  scope TEXT NOT NULL,
  bucket TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (scope, bucket)
);
CREATE INDEX IF NOT EXISTS idx_assistant_usage_expiry ON assistant_usage(expires_at);

-- Sanitized quotation product rows only from the private Excel workbook.
-- The binary, VBA, and customer/site/cost/operational worksheets are never stored.
CREATE TABLE IF NOT EXISTS excel_product_catalog_cache (
  catalog_key TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  file_name TEXT NOT NULL DEFAULT '',
  file_modified_at TEXT NOT NULL DEFAULT '',
  file_checksum TEXT NOT NULL DEFAULT '',
  synced_at TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  row_count INTEGER NOT NULL DEFAULT 0,
  rejected_rows INTEGER NOT NULL DEFAULT 0,
  products_json TEXT NOT NULL
);

-- Monotonic allocation metadata; deleting a proposal must not recycle its number.
CREATE TABLE IF NOT EXISTS proposal_reference_counters (
  year INTEGER PRIMARY KEY,
  sequence INTEGER NOT NULL
);

-- Worker login/register throttling (fixed IP ceiling + per-email backoff).
-- Also self-created by the Worker on first auth use; counters only, no secrets.
CREATE TABLE IF NOT EXISTS auth_throttles (
  scope TEXT PRIMARY KEY,
  fails INTEGER NOT NULL DEFAULT 0,
  blocked_until INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL DEFAULT 0,
  window_count INTEGER NOT NULL DEFAULT 0
);

-- Equipment catalogue synced on-demand from the Excel workbook (Drive).
-- Built-in catalogue-data.js stays as the client fallback.
CREATE TABLE IF NOT EXISTS equipment_catalogue (
  kind     TEXT NOT NULL CHECK (kind IN ('modules', 'inverters', 'cables')),
  make     TEXT NOT NULL,
  model    TEXT NOT NULL,
  row_json TEXT NOT NULL,
  PRIMARY KEY (kind, make, model)
);

CREATE TABLE IF NOT EXISTS equipment_catalogue_meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- Site location resolve + NASA POWER resource cache (on-demand, per site).
CREATE TABLE IF NOT EXISTS site_geo_cache (
  query_key    TEXT PRIMARY KEY,
  lat          REAL NOT NULL,
  lng          REAL NOT NULL,
  display_name TEXT NOT NULL,
  source       TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_resource_cache (
  grid_key     TEXT PRIMARY KEY,
  lat          REAL NOT NULL,
  lng          REAL NOT NULL,
  ghi_annual   REAL NOT NULL,
  wind_ms      REAL,
  days         INTEGER NOT NULL,
  window_start TEXT NOT NULL,
  window_end   TEXT NOT NULL,
  elevation_m  REAL,
  created_at   TEXT NOT NULL
);
-- Additive only. Apply to the intended workspace DB before enabling access APIs.
-- Never use the reset-schema command. One company per existing Studio DB.
CREATE TABLE IF NOT EXISTS workspace_access (
  id TEXT PRIMARY KEY CHECK (id = 'workspace'),
  revision INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL
);
INSERT OR IGNORE INTO workspace_access (id,revision,payload)
VALUES ('workspace',0,'{"revision":0,"connections":[],"grants":[],"requests":[],"audit":[]}');

-- Activity log: audit trail for workspace and admin actions.
CREATE TABLE IF NOT EXISTS activity_logs (
  id          TEXT PRIMARY KEY,
  actor_id    TEXT NOT NULL DEFAULT '',
  actor_name  TEXT NOT NULL DEFAULT '',
  actor_email TEXT NOT NULL DEFAULT '',
  action      TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id   TEXT NOT NULL DEFAULT '',
  target_name TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '',
  ip          TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_actor ON activity_logs(actor_id);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_action ON activity_logs(action);

-- App settings key/value store (role guard password, ARS rules, lightweight sync stamp).
CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- AMC & Maintenance Site Master + Field Operations (KTM Maintenance Tracking).
CREATE TABLE IF NOT EXISTS amc_contracts (
  id              TEXT PRIMARY KEY,
  owner_id        TEXT REFERENCES users(id) ON DELETE SET NULL,
  proposal_id     TEXT REFERENCES proposals(id) ON DELETE SET NULL,
  site_code       TEXT NOT NULL DEFAULT '',
  customer_name   TEXT NOT NULL DEFAULT '',
  site_name       TEXT NOT NULL DEFAULT '',
  phone           TEXT NOT NULL DEFAULT '',
  location        TEXT NOT NULL DEFAULT '',
  capacity_kw     TEXT NOT NULL DEFAULT '',
  subsidy         TEXT NOT NULL DEFAULT 'Non-subsidy',
  amc_status      TEXT NOT NULL DEFAULT 'No AMC',
  service_scope   TEXT NOT NULL DEFAULT 'Not confirmed',
  visit_freq      TEXT NOT NULL DEFAULT 'Not set',
  plan_type       TEXT NOT NULL DEFAULT 'Comprehensive'
                  CHECK (plan_type IN ('Comprehensive', 'Preventive', 'Cleaning')),
  start_date      TEXT,
  end_date        TEXT,
  next_service_at TEXT,
  last_service_at TEXT,
  assigned_to     TEXT,
  assigned_name   TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'active'
                  CHECK (status IN ('active', 'pending_renewal', 'paused', 'expired', 'completed')),
  notes           TEXT NOT NULL DEFAULT '',
  remarks         TEXT NOT NULL DEFAULT '',
  source_label    TEXT NOT NULL DEFAULT '',
  updated_by      TEXT NOT NULL DEFAULT '',
  visit_count     INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_amc_owner ON amc_contracts(owner_id);
CREATE INDEX IF NOT EXISTS idx_amc_status ON amc_contracts(status);
CREATE INDEX IF NOT EXISTS idx_amc_next_service ON amc_contracts(next_service_at);
CREATE INDEX IF NOT EXISTS idx_amc_site_code ON amc_contracts(site_code);

CREATE TABLE IF NOT EXISTS amc_tasks (
  id                 TEXT PRIMARY KEY,
  site_id            TEXT NOT NULL REFERENCES amc_contracts(id) ON DELETE CASCADE,
  task_type          TEXT NOT NULL DEFAULT 'Visit' CHECK (task_type IN ('Visit', 'Cleaning')),
  planned_date       TEXT NOT NULL,
  due_date           TEXT NOT NULL DEFAULT '',
  duration_days      INTEGER NOT NULL DEFAULT 1,
  visibility_mode    TEXT NOT NULL DEFAULT 'assigned',
  visible_to_json    TEXT NOT NULL DEFAULT '[]',
  visible_names_json TEXT NOT NULL DEFAULT '[]',
  assignee_id        TEXT NOT NULL DEFAULT '',
  assignee_name      TEXT NOT NULL DEFAULT '',
  status             TEXT NOT NULL DEFAULT 'Scheduled' CHECK (status IN ('Scheduled', 'In progress', 'Hold', 'Done')),
  hold_reason        TEXT NOT NULL DEFAULT '',
  started_at         TEXT,
  completed_at       TEXT,
  notes              TEXT NOT NULL DEFAULT '',
  created_by_id      TEXT NOT NULL DEFAULT '',
  created_by_name    TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_by_name    TEXT NOT NULL DEFAULT '',
  updated_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_amc_tasks_site ON amc_tasks(site_id);
CREATE INDEX IF NOT EXISTS idx_amc_tasks_assignee ON amc_tasks(assignee_id);
CREATE INDEX IF NOT EXISTS idx_amc_tasks_planned ON amc_tasks(planned_date);
CREATE INDEX IF NOT EXISTS idx_amc_tasks_status ON amc_tasks(status);

CREATE TABLE IF NOT EXISTS amc_work_entries (
  id              TEXT PRIMARY KEY,
  uid             TEXT NOT NULL,
  task_id         TEXT NOT NULL REFERENCES amc_tasks(id) ON DELETE CASCADE,
  site_id         TEXT NOT NULL DEFAULT '',
  kind            TEXT NOT NULL CHECK (kind IN ('start', 'hold', 'resume', 'complete')),
  work_date       TEXT NOT NULL,
  at              TEXT NOT NULL,
  by_name         TEXT NOT NULL,
  note            TEXT NOT NULL DEFAULT '',
  hold_reason     TEXT NOT NULL DEFAULT '',
  checklist_json  TEXT NOT NULL DEFAULT '{}',
  photos_json     TEXT NOT NULL DEFAULT '[]',
  photo_count     INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS one_complete_per_amc_task ON amc_work_entries(task_id) WHERE kind='complete';
CREATE INDEX IF NOT EXISTS idx_amc_work_task ON amc_work_entries(task_id);
CREATE INDEX IF NOT EXISTS idx_amc_work_site ON amc_work_entries(site_id);
CREATE TRIGGER IF NOT EXISTS amc_work_no_update BEFORE UPDATE ON amc_work_entries BEGIN SELECT RAISE(ABORT, 'Recorded work cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS amc_work_no_delete BEFORE DELETE ON amc_work_entries BEGIN SELECT RAISE(ABORT, 'Recorded work cannot be deleted'); END;

CREATE TABLE IF NOT EXISTS amc_audit_logs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  at              TEXT NOT NULL,
  by_id           TEXT NOT NULL DEFAULT '',
  by_name         TEXT NOT NULL DEFAULT '',
  by_role         TEXT NOT NULL DEFAULT '',
  action          TEXT NOT NULL,
  entity          TEXT NOT NULL DEFAULT '',
  summary         TEXT NOT NULL DEFAULT '',
  details         TEXT NOT NULL DEFAULT '',
  site_id         TEXT NOT NULL DEFAULT '',
  task_id         TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_amc_audit_at ON amc_audit_logs(at DESC);
CREATE TRIGGER IF NOT EXISTS amc_audit_no_update BEFORE UPDATE ON amc_audit_logs BEGIN SELECT RAISE(ABORT, 'Audit log cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS amc_audit_no_delete BEFORE DELETE ON amc_audit_logs BEGIN SELECT RAISE(ABORT, 'Audit log cannot be deleted'); END;

-- Access & Mail Opt-out Requests (submitted by members; decided by admins/team managers).
CREATE TABLE IF NOT EXISTS access_requests (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL DEFAULT 'access' CHECK (kind IN ('access', 'mail')),
  perm_key    TEXT NOT NULL DEFAULT '',
  reason      TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied')),
  decided_by  TEXT NOT NULL DEFAULT '',
  decided_at  TEXT NOT NULL DEFAULT '',
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_access_requests_user ON access_requests(user_id);
CREATE INDEX IF NOT EXISTS idx_access_requests_status ON access_requests(status);

-- Sales CRM, Multi-Channel Lead Management, Digital Marketing Campaigns & Workflow Automations.
CREATE TABLE IF NOT EXISTS crm_leads (
  id                 TEXT PRIMARY KEY,
  owner_id           TEXT REFERENCES users(id) ON DELETE SET NULL,
  lead_code          TEXT NOT NULL DEFAULT '',
  name               TEXT NOT NULL DEFAULT '',
  company            TEXT NOT NULL DEFAULT '',
  phone              TEXT NOT NULL DEFAULT '',
  whatsapp           TEXT NOT NULL DEFAULT '',
  email              TEXT NOT NULL DEFAULT '',
  city               TEXT NOT NULL DEFAULT '',
  address            TEXT NOT NULL DEFAULT '',
  source             TEXT NOT NULL DEFAULT 'Website',
  campaign_id        TEXT NOT NULL DEFAULT '',
  category           TEXT NOT NULL DEFAULT 'Residential',
  capacity_kw        REAL NOT NULL DEFAULT 0,
  monthly_bill       REAL NOT NULL DEFAULT 0,
  estimated_value    REAL NOT NULL DEFAULT 0,
  stage              TEXT NOT NULL DEFAULT 'New'
                     CHECK (stage IN ('New', 'Contacted', 'Site Survey', 'Quoted', 'Negotiation', 'Won', 'Lost')),
  priority           TEXT NOT NULL DEFAULT 'Warm'
                     CHECK (priority IN ('Hot', 'Warm', 'Cold')),
  assigned_to        TEXT NOT NULL DEFAULT '',
  assigned_name      TEXT NOT NULL DEFAULT '',
  next_followup_at   TEXT NOT NULL DEFAULT '',
  next_action        TEXT NOT NULL DEFAULT '',
  linked_proposal_id TEXT NOT NULL DEFAULT '',
  linked_amc_id      TEXT NOT NULL DEFAULT '',
  lost_reason        TEXT NOT NULL DEFAULT '',
  tags_json          TEXT NOT NULL DEFAULT '[]',
  survey_json        TEXT NOT NULL DEFAULT '{}',
  timeline_json      TEXT NOT NULL DEFAULT '[]',
  created_by_name    TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_crm_leads_owner ON crm_leads(owner_id);
CREATE INDEX IF NOT EXISTS idx_crm_leads_assigned ON crm_leads(assigned_to);
CREATE INDEX IF NOT EXISTS idx_crm_leads_stage ON crm_leads(stage);
CREATE INDEX IF NOT EXISTS idx_crm_leads_source ON crm_leads(source);
CREATE INDEX IF NOT EXISTS idx_crm_leads_followup ON crm_leads(next_followup_at);

CREATE TABLE IF NOT EXISTS crm_campaigns (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
  name          TEXT NOT NULL DEFAULT '',
  channel       TEXT NOT NULL DEFAULT 'Facebook Ads',
  status        TEXT NOT NULL DEFAULT 'Active'
                CHECK (status IN ('Active', 'Paused', 'Completed')),
  objective     TEXT NOT NULL DEFAULT 'Lead Generation',
  budget        REAL NOT NULL DEFAULT 0,
  spend         REAL NOT NULL DEFAULT 0,
  impressions   INTEGER NOT NULL DEFAULT 0,
  clicks        INTEGER NOT NULL DEFAULT 0,
  start_date    TEXT NOT NULL DEFAULT '',
  end_date      TEXT NOT NULL DEFAULT '',
  utm_source    TEXT NOT NULL DEFAULT '',
  utm_medium    TEXT NOT NULL DEFAULT 'cpc',
  utm_campaign  TEXT NOT NULL DEFAULT '',
  landing_url   TEXT NOT NULL DEFAULT '',
  notes         TEXT NOT NULL DEFAULT '',
  owner_name    TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_crm_campaigns_channel ON crm_campaigns(channel);
CREATE INDEX IF NOT EXISTS idx_crm_campaigns_status ON crm_campaigns(status);

CREATE TABLE IF NOT EXISTS crm_automations (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL DEFAULT '',
  trigger_event      TEXT NOT NULL DEFAULT 'lead.created',
  condition_source   TEXT NOT NULL DEFAULT 'All',
  condition_category TEXT NOT NULL DEFAULT 'All',
  min_bill           REAL NOT NULL DEFAULT 0,
  action_type        TEXT NOT NULL DEFAULT 'set_followup_hours',
  action_value       TEXT NOT NULL DEFAULT '4',
  action_assignee_id TEXT NOT NULL DEFAULT '',
  action_assignee_name TEXT NOT NULL DEFAULT '',
  enabled            INTEGER NOT NULL DEFAULT 1,
  runs_count         INTEGER NOT NULL DEFAULT 0,
  last_run_at        TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fin_invoices (
  id                 TEXT PRIMARY KEY,
  owner_id           TEXT NOT NULL,
  invoice_no         TEXT NOT NULL DEFAULT '',
  doc_type           TEXT NOT NULL DEFAULT 'Tax Invoice',
  status             TEXT NOT NULL DEFAULT 'Pending',
  issue_date         TEXT NOT NULL DEFAULT '',
  due_date           TEXT NOT NULL DEFAULT '',
  customer_name      TEXT NOT NULL DEFAULT '',
  company            TEXT NOT NULL DEFAULT '',
  customer_gstin     TEXT NOT NULL DEFAULT '',
  phone              TEXT NOT NULL DEFAULT '',
  email              TEXT NOT NULL DEFAULT '',
  billing_address    TEXT NOT NULL DEFAULT '',
  site_address       TEXT NOT NULL DEFAULT '',
  place_of_supply    TEXT NOT NULL DEFAULT '27 - Maharashtra',
  supply_type        TEXT NOT NULL DEFAULT 'INTRA',
  capacity_kw        REAL NOT NULL DEFAULT 0,
  gst_preset         TEXT NOT NULL DEFAULT 'solar_composite_8_9',
  items_json         TEXT NOT NULL DEFAULT '[]',
  milestones_json    TEXT NOT NULL DEFAULT '[]',
  subtotal           REAL NOT NULL DEFAULT 0,
  discount_total     REAL NOT NULL DEFAULT 0,
  taxable_value      REAL NOT NULL DEFAULT 0,
  cgst_total         REAL NOT NULL DEFAULT 0,
  sgst_total         REAL NOT NULL DEFAULT 0,
  igst_total         REAL NOT NULL DEFAULT 0,
  tax_total          REAL NOT NULL DEFAULT 0,
  round_off          REAL NOT NULL DEFAULT 0,
  grand_total        REAL NOT NULL DEFAULT 0,
  amount_paid        REAL NOT NULL DEFAULT 0,
  balance_due        REAL NOT NULL DEFAULT 0,
  linked_proposal_id TEXT NOT NULL DEFAULT '',
  linked_lead_id     TEXT NOT NULL DEFAULT '',
  linked_amc_id      TEXT NOT NULL DEFAULT '',
  notes              TEXT NOT NULL DEFAULT '',
  terms              TEXT NOT NULL DEFAULT '',
  created_by_name    TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fin_invoices_owner ON fin_invoices(owner_id);
CREATE INDEX IF NOT EXISTS idx_fin_invoices_status ON fin_invoices(status);
CREATE INDEX IF NOT EXISTS idx_fin_invoices_date ON fin_invoices(issue_date);

CREATE TABLE IF NOT EXISTS fin_payments (
  id               TEXT PRIMARY KEY,
  owner_id         TEXT NOT NULL,
  receipt_no       TEXT NOT NULL DEFAULT '',
  invoice_id       TEXT NOT NULL DEFAULT '',
  invoice_no       TEXT NOT NULL DEFAULT '',
  customer_name    TEXT NOT NULL DEFAULT '',
  payment_date     TEXT NOT NULL DEFAULT '',
  amount           REAL NOT NULL DEFAULT 0,
  mode             TEXT NOT NULL DEFAULT 'UPI',
  reference_utr    TEXT NOT NULL DEFAULT '',
  milestone_label  TEXT NOT NULL DEFAULT '',
  bank_account     TEXT NOT NULL DEFAULT '',
  notes            TEXT NOT NULL DEFAULT '',
  recorded_by_name TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fin_payments_invoice ON fin_payments(invoice_id);
CREATE INDEX IF NOT EXISTS idx_fin_payments_date ON fin_payments(payment_date);

CREATE TABLE IF NOT EXISTS fin_expenses (
  id             TEXT PRIMARY KEY,
  owner_id       TEXT NOT NULL,
  expense_code   TEXT NOT NULL DEFAULT '',
  expense_date   TEXT NOT NULL DEFAULT '',
  category       TEXT NOT NULL DEFAULT 'Solar Modules',
  vendor_name    TEXT NOT NULL DEFAULT '',
  vendor_gstin   TEXT NOT NULL DEFAULT '',
  bill_no        TEXT NOT NULL DEFAULT '',
  project_ref    TEXT NOT NULL DEFAULT '',
  taxable_amount REAL NOT NULL DEFAULT 0,
  gst_rate       REAL NOT NULL DEFAULT 18,
  itc_gst_amount REAL NOT NULL DEFAULT 0,
  total_amount   REAL NOT NULL DEFAULT 0,
  payment_mode   TEXT NOT NULL DEFAULT 'NEFT / RTGS',
  status         TEXT NOT NULL DEFAULT 'Paid',
  notes          TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fin_expenses_date ON fin_expenses(expense_date);

CREATE TABLE IF NOT EXISTS proposal_drive_files (
  proposal_id     TEXT PRIMARY KEY,
  drive_file_id   TEXT NOT NULL,
  drive_folder_id TEXT NOT NULL,
  file_name       TEXT NOT NULL,
  web_view_link   TEXT NOT NULL DEFAULT '',
  sha256          TEXT NOT NULL DEFAULT '',
  synced_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_proposal_drive_folder ON proposal_drive_files(drive_folder_id);

CREATE TABLE IF NOT EXISTS workspace_report_files (
  id              TEXT PRIMARY KEY,
  report_key      TEXT NOT NULL DEFAULT '',
  report_type     TEXT NOT NULL DEFAULT 'executive',
  period_label    TEXT NOT NULL DEFAULT '',
  title           TEXT NOT NULL DEFAULT '',
  drive_file_id   TEXT NOT NULL,
  drive_folder_id TEXT NOT NULL,
  file_name       TEXT NOT NULL,
  mime_type       TEXT NOT NULL DEFAULT 'text/html',
  format          TEXT NOT NULL DEFAULT 'html',
  web_view_link   TEXT NOT NULL DEFAULT '',
  size_bytes      INTEGER NOT NULL DEFAULT 0,
  summary_json    TEXT NOT NULL DEFAULT '{}',
  created_by_id   TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workspace_report_files_updated ON workspace_report_files(updated_at DESC);





