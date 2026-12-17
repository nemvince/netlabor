-- Scope the saved network inventory per project instead of globally.
-- Existing global rows have no project owner and stay unassigned (invisible).

ALTER TABLE saved_networks
  ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES projects(id) ON DELETE CASCADE;

ALTER TABLE saved_networks DROP CONSTRAINT IF EXISTS saved_networks_cidr_key;

CREATE UNIQUE INDEX IF NOT EXISTS saved_networks_project_cidr_idx
  ON saved_networks (project_id, cidr) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS saved_networks_project_idx ON saved_networks (project_id);
