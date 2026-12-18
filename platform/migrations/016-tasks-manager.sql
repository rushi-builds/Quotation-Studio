-- Tasks Manager (Phase 1). The Worker also applies these at runtime
-- (platform/task-core.mjs TASK_MIGRATE_COLS / TASK_SCHEMA_STATEMENTS), so this
-- file is only needed when preparing a database by hand.
ALTER TABLE tasks ADD COLUMN assignee_id TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN assigned_by TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN stage TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE tasks ADD COLUMN task_type TEXT NOT NULL DEFAULT 'general';
ALTER TABLE tasks ADD COLUMN start_at TEXT;
ALTER TABLE tasks ADD COLUMN est_days INTEGER;
ALTER TABLE tasks ADD COLUMN hold_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN stage_changed_at TEXT;
ALTER TABLE tasks ADD COLUMN closed_at TEXT;
ALTER TABLE tasks ADD COLUMN closed_by TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN deleted_at TEXT;
ALTER TABLE tasks ADD COLUMN deleted_by TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN checklist_json TEXT NOT NULL DEFAULT '[]';
CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id);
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
UPDATE tasks SET assignee_id = owner_id WHERE assignee_id = '';
UPDATE tasks SET stage = CASE status WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'cancelled' ELSE 'todo' END WHERE stage = '';
