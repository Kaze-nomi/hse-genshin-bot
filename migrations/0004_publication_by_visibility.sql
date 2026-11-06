-- Visibility is now the only publication control. Preserve access to existing
-- hidden cards instead of revealing legacy public-but-unpublished drafts.
UPDATE items
SET visibility = 'private', revision = revision + 1
WHERE kind = 'event' AND visibility = 'public' AND published = 0;

-- Retain published as a derived compatibility field for the delivery checks.
UPDATE items
SET published = CASE WHEN kind = 'event' AND visibility = 'public' THEN 1 ELSE 0 END,
    revision = revision + 1
WHERE published <> CASE WHEN kind = 'event' AND visibility = 'public' THEN 1 ELSE 0 END;
