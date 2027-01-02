import { describe, it, expect } from 'vitest';
import { canEditPlaces } from './placeAccess';

describe('canEditPlaces', () => {
  it('allows a full admin by isAdmin flag', () => {
    expect(canEditPlaces({ isAdmin: true })).toBe(true);
  });

  it('allows the admin role', () => {
    expect(canEditPlaces({ role: 'admin' })).toBe(true);
  });

  it('allows the poi_admin role', () => {
    expect(canEditPlaces({ role: 'poi_admin' })).toBe(true);
  });

  it('denies the media_admin role', () => {
    expect(canEditPlaces({ role: 'media_admin' })).toBe(false);
  });

  it('denies the viewer role', () => {
    expect(canEditPlaces({ role: 'viewer' })).toBe(false);
  });

  it('denies null and undefined', () => {
    expect(canEditPlaces(null)).toBe(false);
    expect(canEditPlaces(undefined)).toBe(false);
  });
});
