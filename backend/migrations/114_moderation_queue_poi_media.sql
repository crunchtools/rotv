-- Migration 114: the moderation_queue view lists the media on places
-- Migration 036 makes the view again on every boot with photos from
-- photo_submissions, which poi_media replaced (015), and the backend did so on
-- every start. Nothing fills or reads that table any more; it stays until a
-- later release drops it. The columns are 036's, so REPLACE can follow it.

CREATE OR REPLACE VIEW moderation_queue AS
  SELECT poi_news.id,
    'news'::text AS content_type,
    poi_news.poi_id,
    poi_news.title,
    poi_news.summary AS description,
    poi_news.moderation_status,
    poi_news.confidence_score,
    poi_news.ai_reasoning,
    poi_news.submitted_by,
    poi_news.moderated_by,
    poi_news.moderated_at,
    poi_news.collection_date AS created_at,
    poi_news.content_source,
    poi_news.publication_date,
    poi_news.date_consensus_score
  FROM poi_news
  WHERE poi_news.moderation_status::text = 'pending'::text
UNION ALL
  SELECT poi_events.id,
    'event'::text AS content_type,
    poi_events.poi_id,
    poi_events.title,
    poi_events.description,
    poi_events.moderation_status,
    poi_events.confidence_score,
    poi_events.ai_reasoning,
    poi_events.submitted_by,
    poi_events.moderated_by,
    poi_events.moderated_at,
    poi_events.collection_date AS created_at,
    poi_events.content_source,
    poi_events.publication_date,
    poi_events.date_consensus_score
  FROM poi_events
  WHERE poi_events.moderation_status::text = 'pending'::text
UNION ALL
  SELECT poi_media.id,
    'photo'::text AS content_type,
    poi_media.poi_id,
    CASE
      WHEN poi_media.media_type = 'youtube' THEN poi_media.youtube_url
      ELSE CONCAT(poi_media.media_type, ' #', poi_media.id)
    END::character varying(500) AS title,
    poi_media.caption AS description,
    poi_media.moderation_status,
    poi_media.confidence_score,
    poi_media.ai_reasoning,
    poi_media.submitted_by,
    poi_media.moderated_by,
    poi_media.moderated_at,
    poi_media.created_at,
    NULL::character varying AS content_source,
    NULL::date AS publication_date,
    0 AS date_consensus_score
  FROM poi_media
  WHERE poi_media.moderation_status::text = 'pending'::text
  ORDER BY 12 DESC;
