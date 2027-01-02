-- Migration 113: poi_media takes part in moderation like poi_news and poi_events (#983)
-- approveItem, rejectItem and requeueItem set moderation_processed on whichever
-- table the item is in (#891). Migration 029 put the column on photo_submissions,
-- which poi_media replaced, so every decision on a photo or video failed.

ALTER TABLE poi_media ADD COLUMN IF NOT EXISTS moderation_processed BOOLEAN DEFAULT FALSE;
