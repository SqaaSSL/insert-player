import { describe, expect, it } from 'vitest';
import { connectionAllowsLiveDemo } from './demoConnection.ts';

describe('connectionAllowsLiveDemo', () => {
  it('always runs the live demo on a desktop', () => {
    expect(connectionAllowsLiveDemo(false, null)).toBe(true);
    expect(connectionAllowsLiveDemo(false, { type: 'cellular' })).toBe(true);
  });
  it('keeps the video loop on a phone unless the browser reports wifi or ethernet', () => {
    expect(connectionAllowsLiveDemo(true, null)).toBe(false);
    expect(connectionAllowsLiveDemo(true, { type: 'cellular' })).toBe(false);
    expect(connectionAllowsLiveDemo(true, { type: 'unknown' })).toBe(false);
    expect(connectionAllowsLiveDemo(true, { type: 'wifi' })).toBe(true);
    expect(connectionAllowsLiveDemo(true, { type: 'ethernet' })).toBe(true);
  });
  it('respects Data Saver even on wifi', () => {
    expect(connectionAllowsLiveDemo(true, { type: 'wifi', saveData: true })).toBe(false);
  });
});
