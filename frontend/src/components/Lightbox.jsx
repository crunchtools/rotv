import { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import MediaUploadModal from './MediaUploadModal';
import './Lightbox.css';
import { track } from '../utils/analytics';
import { canManageMedia } from '../utils/mediaAccess';

const isTyping = (target) => Boolean(target?.closest?.('input, textarea, select'));

/**
 * Lightbox Component
 * Full-screen media viewer with prev/next navigation
 * Supports images, videos, and YouTube embeds
 * Uses React Portal to render outside sidebar DOM
 */
function Lightbox({ media, initialIndex = 0, onClose, poiId, user, onMediaUpdate }) {
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [settingPrimary, setSettingPrimary] = useState(false);
  // The caption being typed, kept with its item so moving to another one drops it.
  const [captionDraft, setCaptionDraft] = useState(null);
  const [savingCaption, setSavingCaption] = useState(false);

  useEffect(() => {
    track('media_view', { poi_id: poiId, count: media?.length });
    // Once per open: media changes in place on upload or delete, which is not a new view.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handlePrevious = useCallback(() => {
    setCurrentIndex((prev) => (prev > 0 ? prev - 1 : media.length - 1));
  }, [media.length]);

  const handleNext = useCallback(() => {
    setCurrentIndex((prev) => (prev < media.length - 1 ? prev + 1 : 0));
  }, [media.length]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      // Arrows move the cursor and Escape leaves the field while a caption is typed.
      if (isTyping(e.target)) return;
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft') {
        handlePrevious();
      } else if (e.key === 'ArrowRight') {
        handleNext();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, handlePrevious, handleNext]);

  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = 'auto';
    };
  }, []);

  // Swipe to navigate photos. stopPropagation keeps the gesture from bubbling
  // through the React tree to the sidebar's swipe-to-change-POI handler (the
  // lightbox is portaled to <body> but is still a React child of the sidebar).
  const touchStartX = useRef(null);
  const touchStartY = useRef(null);
  const handleTouchStart = (e) => {
    e.stopPropagation();
    touchStartX.current = e.touches[0].clientX;
    touchStartY.current = e.touches[0].clientY;
  };
  const handleTouchEnd = (e) => {
    e.stopPropagation();
    if (touchStartX.current === null) return;
    const dx = e.changedTouches[0].clientX - touchStartX.current;
    const dy = e.changedTouches[0].clientY - touchStartY.current;
    touchStartX.current = null;
    touchStartY.current = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
      if (dx > 0) handlePrevious();
      else handleNext();
    }
  };

  // Keep the active thumbnail centered in the strip as the photo changes, so it
  // never drifts off-screen (same behavior as the POI carousel).
  const thumbnailsRef = useRef(null);
  const activeThumbRef = useRef(null);
  useEffect(() => {
    const strip = thumbnailsRef.current;
    const active = activeThumbRef.current;
    if (!strip || !active) return;
    const stripRect = strip.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const delta = (activeRect.left + activeRect.width / 2)
      - (stripRect.left + stripRect.width / 2);
    const maxScroll = strip.scrollWidth - strip.clientWidth;
    const target = Math.max(0, Math.min(strip.scrollLeft + delta, maxScroll));
    strip.scrollTo({ left: target, behavior: 'smooth' });
  }, [currentIndex]);

  if (!media || media.length === 0) {
    return null;
  }

  const currentMedia = media[currentIndex];
  const poiMediaUrl = `/api/pois/${poiId}/media`;
  const mayManage = canManageMedia(user);
  const editingCaption = captionDraft?.id === currentMedia.id;

  const handleSaveCaption = async (e) => {
    e.preventDefault();
    setSavingCaption(true);
    try {
      const response = await fetch(`/api/admin/poi-media/${captionDraft.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ caption: captionDraft.text.trim() || null })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to save caption');
      }

      setCaptionDraft(null);
      onMediaUpdate?.();
    } catch (error) {
      console.error('Save caption failed:', error);
      alert('Failed to save caption: ' + error.message);
    } finally {
      setSavingCaption(false);
    }
  };

  const handleDelete = async () => {
    if (!window.confirm(`Are you sure you want to delete this ${currentMedia.media_type === 'image' ? 'image' : 'video'}?`)) {
      return;
    }

    setDeleting(true);
    try {
      const response = await fetch(`${poiMediaUrl}/${currentMedia.id}`, {
        method: 'DELETE',
        credentials: 'include'
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to delete');
      }

      if (media.length === 1) {
        onClose();
        if (onMediaUpdate) {
          onMediaUpdate();
        }
        return;
      }

      let newIndex = currentIndex;
      if (currentIndex >= media.length - 1) {
        newIndex = Math.max(0, currentIndex - 1);
      }

      setCurrentIndex(newIndex);

      if (onMediaUpdate) {
        onMediaUpdate();
      }
    } catch (error) {
      console.error('Delete failed:', error);
      alert('Failed to delete: ' + error.message);
    } finally {
      setDeleting(false);
    }
  };

  const handleSetPrimary = async () => {
    if (!window.confirm('Set this as the primary image? The current primary will become a gallery image.')) {
      return;
    }

    const currentMediaId = currentMedia.id;
    setSettingPrimary(true);
    try {
      const response = await fetch(`${poiMediaUrl}/${currentMedia.id}/set-primary`, {
        method: 'PATCH',
        credentials: 'include'
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to set primary');
      }

      if (onMediaUpdate) {
        onMediaUpdate();
      }

      window.dispatchEvent(new CustomEvent('poi-updated', { detail: { poiId } }));
      setCurrentIndex(0);
    } catch (error) {
      console.error('Set primary failed:', error);
      alert('Failed to set as primary: ' + error.message);
    } finally {
      setSettingPrimary(false);
    }
  };

  const renderMedia = () => {
    if (currentMedia.media_type === 'youtube') {
      return (
        <div className="lightbox-youtube-container">
          <iframe
            src={currentMedia.embed_url}
            title={currentMedia.caption || 'YouTube video'}
            frameBorder="0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="lightbox-youtube"
          />
        </div>
      );
    } else if (currentMedia.media_type === 'video') {
      return (
        <video
          src={currentMedia.full_url}
          controls
          autoPlay
          className="lightbox-video"
        >
          Your browser does not support the video tag.
        </video>
      );
    } else {
      return (
        <img
          src={currentMedia.full_url}
          alt={currentMedia.caption || `Media ${currentIndex + 1}`}
          className="lightbox-image"
        />
      );
    }
  };

  return createPortal(
    <div
      className="lightbox-overlay"
      onClick={onClose}
      onTouchStart={handleTouchStart}
      onTouchMove={(e) => e.stopPropagation()}
      onTouchEnd={handleTouchEnd}
    >
      <div className="lightbox-container" onClick={(e) => e.stopPropagation()}>
        {/* Header bar — reuses .sidebar-header + .close-btn for identical size/font; only colour + text differ to signal a different navigational context */}
        <div className="sidebar-header lightbox-header">
          <h2>{currentIndex + 1} / {media.length}</h2>
          <button
            className="close-btn"
            onClick={onClose}
            aria-label="Close lightbox"
          >
            &times;
          </button>
        </div>

        {/* Thumbnail strip */}
        {media.length > 1 && (
          <div className="lightbox-top-bar">
            <div className="lightbox-thumbnails" ref={thumbnailsRef}>
              {media.map((item, index) => (
                <div
                  key={item.id}
                  ref={index === currentIndex ? activeThumbRef : null}
                  className={`lightbox-thumbnail ${
                    index === currentIndex ? 'active' : ''
                  }`}
                  onClick={() => setCurrentIndex(index)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setCurrentIndex(index);
                    }
                  }}
                >
                  <img
                    src={item.thumbnail_url}
                    alt={item.caption || `Thumbnail ${index + 1}`}
                  />
                  {item.media_type === 'video' && (
                    <div className="thumbnail-video-indicator">▶</div>
                  )}
                  {item.media_type === 'youtube' && (
                    <div className="thumbnail-youtube-indicator">YT</div>
                  )}
                  {item.moderation_status === 'pending' && (
                    <div className="thumbnail-pending-indicator">⏱</div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Main Media with badges overlaid */}
        <div className="lightbox-main">
          {/* Navigation Arrows — centered on the media area */}
          {media.length > 1 && (
            <>
              <button
                className="lightbox-arrow lightbox-arrow-left"
                onClick={handlePrevious}
                aria-label="Previous"
              >
                ‹
              </button>
              <button
                className="lightbox-arrow lightbox-arrow-right"
                onClick={handleNext}
                aria-label="Next"
              >
                ›
              </button>
            </>
          )}

          {renderMedia()}

          {/* Badges positioned over the image */}
          {currentMedia.moderation_status === 'pending' && (
            <div className="lightbox-pending-badge">
              ⏱ Pending Review
            </div>
          )}
          {currentMedia.role === 'primary' && (
            <div className="lightbox-primary-badge">
              ⭐ Primary
            </div>
          )}

        </div>

        {/* Caption */}
        {editingCaption ? (
          <form className="lightbox-caption-form" onSubmit={handleSaveCaption}>
            <textarea
              aria-label="Caption"
              rows={2}
              maxLength={2000}
              autoFocus
              value={captionDraft.text}
              onChange={(e) => setCaptionDraft({ ...captionDraft, text: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Escape') setCaptionDraft(null); }}
            />
            <button type="submit" className="lightbox-add-media" disabled={savingCaption}>
              {savingCaption ? 'Saving...' : 'Save Caption'}
            </button>
            <button type="button" className="lightbox-edit-caption" onClick={() => setCaptionDraft(null)}>
              Cancel
            </button>
          </form>
        ) : currentMedia.caption && (
          <div className="lightbox-caption">
            {currentMedia.caption}
          </div>
        )}

        {/* Bottom action bar */}
        {user && (
          <div className="lightbox-bottom-bar">
            {(currentMedia.uploaded_by_user || mayManage) && (
              <button
                className="lightbox-delete-media"
                onClick={(e) => {
                  e.stopPropagation();
                  handleDelete();
                }}
                disabled={deleting}
                aria-label={`Delete this ${currentMedia.media_type === 'image' ? 'image' : 'video'}`}
              >
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            )}
            {mayManage && !editingCaption && (
              <button
                className="lightbox-edit-caption"
                onClick={(e) => {
                  e.stopPropagation();
                  setCaptionDraft({ id: currentMedia.id, text: currentMedia.caption || '' });
                }}
              >
                Edit Caption
              </button>
            )}
            {mayManage &&
             currentMedia.role !== 'primary' &&
             ['published', 'auto_approved'].includes(currentMedia.moderation_status) && (
              <button
                className="lightbox-set-primary"
                onClick={(e) => {
                  e.stopPropagation();
                  handleSetPrimary();
                }}
                disabled={settingPrimary}
                aria-label="Set as primary image"
              >
                {settingPrimary ? 'Setting...' : 'Set Primary'}
              </button>
            )}
            <button
              className="lightbox-add-media"
              onClick={(e) => {
                e.stopPropagation();
                setUploadModalOpen(true);
              }}
              aria-label="Add photo or video"
            >
              Add Media
            </button>
          </div>
        )}
      </div>

      {/* Upload Modal */}
      {uploadModalOpen && poiId && (
        <MediaUploadModal
          poiId={poiId}
          onClose={() => setUploadModalOpen(false)}
          onSuccess={() => { setUploadModalOpen(false); onMediaUpdate?.(); }}
        />
      )}
    </div>,
    document.body
  );
}

export default Lightbox;
