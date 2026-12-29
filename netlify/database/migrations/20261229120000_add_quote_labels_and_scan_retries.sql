-- How an unnamed client is described on the site, such as "HR lead, tech company". Empty uses a general description.
ALTER TABLE email_insights ADD COLUMN public_label text;

-- Problems in a row, so a search waits longer each time and eventually asks for help.
ALTER TABLE email_insight_scans ADD COLUMN failures integer NOT NULL DEFAULT 0;
