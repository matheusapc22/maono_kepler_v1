-- E1-A: storage only. Apply separately after 0011, 0044 and 0046.
-- Resolve the prerequisites before any DDL, without scanning or returning data.
SELECT r.organization_id, t.roadmap_id, d.organization_id, g.version, g.operational_epoch, e.organization_id
FROM organization_roadmaps r, roadmap_tasks t, organization_deletions d,
     roadmap_governance g, roadmap_governance_events e LIMIT 0;

-- Composite parent keys prevent a valid external ID from crossing either boundary.
-- Existing tasks, phases, schedules and permissions receive no new values.
CREATE UNIQUE INDEX idx_strategy_roadmap_scope ON organization_roadmaps(organization_id, id);
CREATE UNIQUE INDEX idx_strategy_task_scope ON roadmap_tasks(organization_id, roadmap_id, id);

CREATE TABLE roadmap_objectives (
  id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0),
  organization_id INTEGER NOT NULL,
  roadmap_id INTEGER NOT NULL,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  problem TEXT,
  expected_outcome TEXT,
  indicator TEXT,
  baseline TEXT,
  owner_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (organization_id, roadmap_id, id),
  FOREIGN KEY (organization_id, roadmap_id)
    REFERENCES organization_roadmaps(organization_id, id) ON DELETE RESTRICT
);

CREATE TABLE roadmap_initiatives (
  id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0),
  organization_id INTEGER NOT NULL,
  roadmap_id INTEGER NOT NULL,
  objective_id INTEGER NOT NULL,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  hypothesis TEXT,
  owner_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  horizon TEXT CHECK (horizon IN ('now','next','later')),
  next_review_on TEXT CHECK (next_review_on IS NULL OR date(next_review_on,'+0 days') IS next_review_on),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((horizon IS NULL) = (next_review_on IS NULL)),
  UNIQUE (organization_id, roadmap_id, id),
  FOREIGN KEY (organization_id, roadmap_id, objective_id)
    REFERENCES roadmap_objectives(organization_id, roadmap_id, id) ON DELETE RESTRICT
);
CREATE INDEX idx_strategy_by_objective ON roadmap_initiatives(organization_id, roadmap_id, objective_id, id);

CREATE TABLE roadmap_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0),
  organization_id INTEGER NOT NULL,
  roadmap_id INTEGER NOT NULL,
  initiative_id INTEGER NOT NULL,
  source_ref TEXT NOT NULL CHECK (length(trim(source_ref)) > 0),
  observed_on TEXT NOT NULL CHECK (date(observed_on,'+0 days') IS observed_on),
  summary TEXT NOT NULL CHECK (length(trim(summary)) > 0),
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  corrects_id INTEGER CHECK (corrects_id <> id),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (organization_id, roadmap_id, initiative_id, id),
  FOREIGN KEY (organization_id, roadmap_id, initiative_id)
    REFERENCES roadmap_initiatives(organization_id, roadmap_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, roadmap_id, initiative_id, corrects_id)
    REFERENCES roadmap_evidence(organization_id, roadmap_id, initiative_id, id) ON DELETE RESTRICT
);

CREATE TABLE roadmap_initiative_tasks (
  organization_id INTEGER NOT NULL,
  roadmap_id INTEGER NOT NULL,
  initiative_id INTEGER NOT NULL,
  task_id INTEGER NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (organization_id, roadmap_id, initiative_id, task_id),
  FOREIGN KEY (organization_id, roadmap_id, initiative_id)
    REFERENCES roadmap_initiatives(organization_id, roadmap_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, roadmap_id, task_id)
    REFERENCES roadmap_tasks(organization_id, roadmap_id, id) ON DELETE RESTRICT
) WITHOUT ROWID;
CREATE UNIQUE INDEX idx_strategy_one_primary ON roadmap_initiative_tasks(task_id) WHERE is_primary=1;
CREATE INDEX idx_strategy_by_task ON roadmap_initiative_tasks(organization_id, roadmap_id, task_id);

-- Append-only journal. Keep historical actor identity independent of account changes.
-- A scope with linked strategy data blocks permanent deletion, including this history.
CREATE TABLE roadmap_horizon_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0),
  organization_id INTEGER NOT NULL,
  roadmap_id INTEGER NOT NULL,
  initiative_id INTEGER NOT NULL,
  actor_id INTEGER NOT NULL CHECK (actor_id > 0),
  decision_mode TEXT NOT NULL CHECK (decision_mode IN ('manager','intervention','fallback')),
  before_horizon TEXT CHECK (before_horizon IN ('now','next','later')),
  after_horizon TEXT NOT NULL CHECK (after_horizon IN ('now','next','later')),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  next_review_on TEXT NOT NULL CHECK (date(next_review_on,'+0 days') IS next_review_on),
  evidence_id INTEGER,
  governance_version INTEGER NOT NULL CHECK (governance_version >= 0),
  operational_epoch INTEGER NOT NULL CHECK (operational_epoch >= 0),
  initiative_version INTEGER NOT NULL CHECK (initiative_version > 0),
  command_key TEXT NOT NULL CHECK (length(trim(command_key)) > 0),
  payload_hash TEXT NOT NULL CHECK (length(trim(payload_hash)) > 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (before_horizon IS NOT after_horizon),
  UNIQUE (organization_id, actor_id, command_key),
  UNIQUE (organization_id, roadmap_id, initiative_id, initiative_version),
  FOREIGN KEY (organization_id, roadmap_id, initiative_id)
    REFERENCES roadmap_initiatives(organization_id, roadmap_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, roadmap_id, initiative_id, evidence_id)
    REFERENCES roadmap_evidence(organization_id, roadmap_id, initiative_id, id) ON DELETE RESTRICT
);
CREATE INDEX idx_strategy_history ON roadmap_horizon_events(organization_id, roadmap_id, initiative_id, id DESC);

-- No strategic writes in a paused or deleting organization, regardless of actor.
-- All five pairs use the names required by the 0044 inventory. Keep the global
-- IDs and scopes stable. Guard INSERT OR REPLACE too, even with recursive triggers off.

CREATE TRIGGER org_delete_guard_roadmap_objectives_insert BEFORE INSERT ON roadmap_objectives
BEGIN
  SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED')
    WHERE EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=NEW.organization_id);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_READ_ONLY')
    WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=NEW.organization_id AND active=1);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_IDENTITY')
    WHERE EXISTS (SELECT 1 FROM roadmap_objectives WHERE id=NEW.id);
END;
CREATE TRIGGER org_delete_guard_roadmap_objectives_update BEFORE UPDATE ON roadmap_objectives
BEGIN
  SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED')
    WHERE EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=OLD.organization_id OR organization_id=NEW.organization_id);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_IDENTITY')
    WHERE NEW.organization_id IS NOT OLD.organization_id OR NEW.roadmap_id IS NOT OLD.roadmap_id
       OR NEW.id IS NOT OLD.id;
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_READ_ONLY')
    WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=OLD.organization_id AND active=1);
END;
CREATE TRIGGER roadmap_objectives_delete_guard BEFORE DELETE ON roadmap_objectives
BEGIN
  SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED')
    WHERE EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=OLD.organization_id);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_READ_ONLY')
    WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=OLD.organization_id AND active=1);
END;

CREATE TRIGGER org_delete_guard_roadmap_initiatives_insert BEFORE INSERT ON roadmap_initiatives
BEGIN
  SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED')
    WHERE EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=NEW.organization_id);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_READ_ONLY')
    WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=NEW.organization_id AND active=1);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_IDENTITY')
    WHERE EXISTS (SELECT 1 FROM roadmap_initiatives WHERE id=NEW.id);
END;
CREATE TRIGGER org_delete_guard_roadmap_initiatives_update BEFORE UPDATE ON roadmap_initiatives
BEGIN
  SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED')
    WHERE EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=OLD.organization_id OR organization_id=NEW.organization_id);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_IDENTITY')
    WHERE NEW.organization_id IS NOT OLD.organization_id OR NEW.roadmap_id IS NOT OLD.roadmap_id
       OR NEW.id IS NOT OLD.id;
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_READ_ONLY')
    WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=OLD.organization_id AND active=1);
END;
CREATE TRIGGER roadmap_initiatives_delete_guard BEFORE DELETE ON roadmap_initiatives
BEGIN
  SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED')
    WHERE EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=OLD.organization_id);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_READ_ONLY')
    WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=OLD.organization_id AND active=1);
END;

CREATE TRIGGER org_delete_guard_roadmap_evidence_insert BEFORE INSERT ON roadmap_evidence
BEGIN
  SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED')
    WHERE EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=NEW.organization_id);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_READ_ONLY')
    WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=NEW.organization_id AND active=1);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_IDENTITY')
    WHERE EXISTS (SELECT 1 FROM roadmap_evidence WHERE id=NEW.id);
END;
CREATE TRIGGER org_delete_guard_roadmap_evidence_update BEFORE UPDATE ON roadmap_evidence
BEGIN
  SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED')
    WHERE EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=OLD.organization_id OR organization_id=NEW.organization_id);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_IDENTITY')
    WHERE NEW.organization_id IS NOT OLD.organization_id OR NEW.roadmap_id IS NOT OLD.roadmap_id
       OR NEW.id IS NOT OLD.id;
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_READ_ONLY')
    WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=OLD.organization_id AND active=1);
END;
CREATE TRIGGER roadmap_evidence_delete_guard BEFORE DELETE ON roadmap_evidence
BEGIN
  SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED')
    WHERE EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=OLD.organization_id);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_READ_ONLY')
    WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=OLD.organization_id AND active=1);
END;

CREATE TRIGGER org_delete_guard_roadmap_initiative_tasks_insert BEFORE INSERT ON roadmap_initiative_tasks
BEGIN
  SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED')
    WHERE EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=NEW.organization_id);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_READ_ONLY')
    WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=NEW.organization_id AND active=1);
END;
CREATE TRIGGER org_delete_guard_roadmap_initiative_tasks_update BEFORE UPDATE ON roadmap_initiative_tasks
BEGIN
  SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED')
    WHERE EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=OLD.organization_id OR organization_id=NEW.organization_id);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_IDENTITY')
    WHERE NEW.organization_id IS NOT OLD.organization_id OR NEW.roadmap_id IS NOT OLD.roadmap_id
       OR NEW.task_id IS NOT OLD.task_id OR NEW.initiative_id IS NOT OLD.initiative_id;
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_READ_ONLY')
    WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=OLD.organization_id AND active=1);
END;
CREATE TRIGGER roadmap_initiative_tasks_delete_guard BEFORE DELETE ON roadmap_initiative_tasks
BEGIN
  SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED')
    WHERE EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=OLD.organization_id);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_READ_ONLY')
    WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=OLD.organization_id AND active=1);
END;

CREATE TRIGGER org_delete_guard_roadmap_horizon_events_insert BEFORE INSERT ON roadmap_horizon_events
BEGIN
  SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED')
    WHERE EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=NEW.organization_id);
  SELECT RAISE(ABORT,'ROADMAP_STRATEGY_READ_ONLY')
    WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=NEW.organization_id AND active=1);
  SELECT RAISE(ABORT,'ROADMAP_HISTORY_IMMUTABLE')
    WHERE EXISTS (SELECT 1 FROM roadmap_horizon_events WHERE id=NEW.id)
       OR EXISTS (SELECT 1 FROM roadmap_horizon_events
         WHERE organization_id=NEW.organization_id AND actor_id=NEW.actor_id AND command_key=NEW.command_key)
       OR EXISTS (SELECT 1 FROM roadmap_horizon_events WHERE organization_id=NEW.organization_id
         AND roadmap_id=NEW.roadmap_id AND initiative_id=NEW.initiative_id AND initiative_version=NEW.initiative_version);
END;
CREATE TRIGGER org_delete_guard_roadmap_horizon_events_update BEFORE UPDATE ON roadmap_horizon_events
BEGIN
  SELECT RAISE(ABORT,'ROADMAP_HISTORY_IMMUTABLE');
END;
CREATE TRIGGER roadmap_horizon_events_delete_guard BEFORE DELETE ON roadmap_horizon_events
BEGIN
  SELECT RAISE(ABORT,'ROADMAP_HISTORY_IMMUTABLE');
END;
