-- Shared IPv4 network inventory for the network tools: global across projects
-- and visible to every signed-in user, with an optional comment per network.

CREATE TABLE IF NOT EXISTS saved_networks (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  cidr text NOT NULL UNIQUE,
  comment text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS saved_networks_created_by_idx ON saved_networks(created_by);
