import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TrialGameChoice } from './TrialGameChoice.tsx';

vi.mock('./GameplayEntryPreview.tsx', () => ({ GameplayEntryPreview: () => <div>preview</div> }));

describe('TrialGameChoice modes and the home-page pick', () => {
  it('offers Fight alone by default, as the one primary action', () => {
    const html = renderToStaticMarkup(<TrialGameChoice onPlay={vi.fn()} />);
    expect(html).toContain('Try Fight');
    expect(html).not.toContain('Try Aura');
    expect(html.match(/asf-btn--primary/g)).toHaveLength(1);
  });
  it('lists the picked game first as the only primary action when both are offered', () => {
    const html = renderToStaticMarkup(<TrialGameChoice onPlay={vi.fn()} modes={['aura', 'fight']} preferred="fight" />);
    expect(html.indexOf('Try Fight')).toBeLessThan(html.indexOf('Try Aura'));
    expect(html.match(/asf-btn--primary/g)).toHaveLength(1);
    expect(html).toContain('is-preferred');
  });
  it('keeps Aura and Fight as equals without a pick when both are offered', () => {
    const html = renderToStaticMarkup(<TrialGameChoice onPlay={vi.fn()} modes={['aura', 'fight']} />);
    expect(html.indexOf('Try Aura')).toBeLessThan(html.indexOf('Try Fight'));
    expect(html.match(/asf-btn--primary/g)).toHaveLength(2);
  });
});
