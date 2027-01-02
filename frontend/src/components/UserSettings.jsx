import React, { useState, useEffect } from 'react';
import GeneralSettings from './GeneralSettings';
import McpSettings from './McpSettings';
import { readEmail, writeEmail, writeSubscribed } from '../utils/anonSettings';
import { track } from '../utils/analytics';

/**
 * Settings for everyone but full admins.
 * @param {object} props
 * @param {object|null} props.user
 * @param {string} [props.initialTab]
 * @param {import('react').ReactNode} [props.moderation] The photo queue, for media admins; no tab without it
 * @param {number} [props.moderationCount=0] Photos and videos waiting
 * @param {(tab: string) => void} [props.onTabChange]
 */
function UserSettings({ user, initialTab, moderation = null, moderationCount = 0, onTabChange }) {
  const [activeTab, setActiveTab] = useState(initialTab || 'general');

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);
  const openTab = (tab) => {
    setActiveTab(tab);
    onTabChange?.(tab);
  };
  const [email, setEmail] = useState(() => user?.email || readEmail());
  const [status, setStatus] = useState('idle');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (user?.email) {
      setEmail(user.email);
    }
  }, [user]);

  const handleEmailChange = (e) => {
    const value = e.target.value;
    setEmail(value);
    if (!user?.email) {
      writeEmail(value);
    }
  };

  const handleSubscribe = async (e) => {
    e.preventDefault();
    setStatus('loading');
    setMessage('');

    try {
      const res = await fetch('/api/newsletter/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
        credentials: 'include'
      });

      const subscribeResponse = await res.json();

      if (res.ok) {
        track('newsletter_subscribe', { signed_in: Boolean(user?.email) });
        setStatus('success');
        setMessage(subscribeResponse.message);
        if (!user?.email) {
          writeSubscribed(true);
        }
      } else {
        setStatus('error');
        setMessage(subscribeResponse.error || 'Subscription failed');
      }
    } catch (err) {
      setStatus('error');
      setMessage('Network error. Please try again.');
    }
  };

  return (
    <>
      <nav className="settings-tabs">
        <button
          className={`settings-tab-btn ${activeTab === 'general' ? 'active' : ''}`}
          onClick={() => openTab('general')}
        >
          General
        </button>
        <button
          className={`settings-tab-btn ${activeTab === 'newsletter' ? 'active' : ''}`}
          onClick={() => openTab('newsletter')}
        >
          Newsletter
        </button>
        {moderation && (
          <button
            className={`settings-tab-btn ${activeTab === 'moderation' ? 'active' : ''}`}
            onClick={() => openTab('moderation')}
          >
            Moderation{moderationCount > 0 ? ` (${moderationCount})` : ''}
          </button>
        )}
        {user?.isAdmin && (
          <button
            className={`settings-tab-btn ${activeTab === 'mcp' ? 'active' : ''}`}
            onClick={() => setActiveTab('mcp')}
          >
            MCP
          </button>
        )}
      </nav>

      <div className="settings-tab-content">
        {activeTab === 'general' && (
          <>
            {user ? (
              <div className="settings-section">
                <h3>👤 Profile</h3>
                <p className="settings-description">
                  Manage your account preferences.
                </p>
                <div className="settings-field">
                  <label>Email</label>
                  <input
                    type="email"
                    value={user.email || ''}
                    disabled
                    style={{ backgroundColor: '#f5f5f5', cursor: 'not-allowed' }}
                  />
                  <p className="field-hint">
                    Your email is managed through your authentication provider
                  </p>
                </div>
              </div>
            ) : (
              <div className="settings-section">
                <p className="settings-description">
                  Your timezone and newsletter preferences are saved to this
                  browser and will follow you onto your account when you sign in.
                </p>
              </div>
            )}
            <GeneralSettings />
          </>
        )}

        {activeTab === 'newsletter' && (
          <div className="settings-section">
            <h3>📧 Newsletter</h3>
            <p className="settings-description">
              Get a weekly digest of valley events and news every Friday morning.
            </p>

            <form onSubmit={handleSubscribe} className="newsletter-form">
              <div className="settings-field">
                <label htmlFor="email">Email Address</label>
                <input
                  id="email"
                  type="email"
                  placeholder="your@email.com"
                  value={email}
                  onChange={handleEmailChange}
                  disabled={status === 'loading'}
                  required
                />
                <p className="field-hint">
                  You&apos;ll receive a confirmation email from Buttondown to complete your subscription
                </p>
              </div>

              <div className="settings-actions">
                <button
                  type="submit"
                  disabled={status === 'loading'}
                  className="save-settings-btn"
                >
                  {status === 'loading' ? '📨 Subscribing...' : '📨 Subscribe to Weekly Digest'}
                </button>
              </div>

              {status === 'success' && (
                <div style={{
                  marginTop: '12px',
                  padding: '10px 14px',
                  borderRadius: '6px',
                  backgroundColor: '#d4edda',
                  color: '#155724',
                  border: '1px solid #c3e6cb',
                  fontSize: '0.9rem',
                  maxWidth: '600px'
                }}>
                  ✓ {message}
                </div>
              )}
              {status === 'error' && (
                <div style={{
                  marginTop: '12px',
                  padding: '10px 14px',
                  borderRadius: '6px',
                  backgroundColor: '#f8d7da',
                  color: '#721c24',
                  border: '1px solid #f5c6cb',
                  fontSize: '0.9rem',
                  maxWidth: '600px'
                }}>
                  ✗ {message}
                </div>
              )}
            </form>

            <div className="settings-divider"></div>

            <div className="settings-info-box">
              <div className="info-box-header">
                <span className="info-icon">ℹ️</span>
                <strong>What&apos;s in the Newsletter?</strong>
              </div>
              <ul className="info-list">
                <li>Events happening this weekend (Friday-Sunday)</li>
                <li>Recent news from the past week</li>
                <li>Trail status updates (when available)</li>
                <li>Sent every Friday at 8 AM EST</li>
              </ul>
            </div>
          </div>
        )}
        {activeTab === 'moderation' && moderation}
        {activeTab === 'mcp' && user?.isAdmin && (
          <McpSettings />
        )}
      </div>
    </>
  );
}

export default UserSettings;
