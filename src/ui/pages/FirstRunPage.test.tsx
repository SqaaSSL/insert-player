import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FirstRunPage } from './FirstRunPage.tsx';
import { PlayPage, nextMissionTitle } from './PlayPage.tsx';
import { TrialGameChoice } from '../components/TrialGameChoice.tsx';

vi.mock('../components/GameplayEntryPreview.tsx', () => ({
  GameplayEntryPreview: ({ mode }: { mode: string }) => <div className={`product-entry__preview product-entry__preview--${mode}`}>{mode} preview</div>,
}));

function find(predicate: (node: any) => boolean, node: any): any {
  if (node == null || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) return node.map((child) => find(predicate, child ?? null)).find(Boolean);
  return predicate(node) ? node : find(predicate, node.props?.children ?? null);
}

describe('first run entry', () => {
  it('is an attract screen: gameplay, the selfie proof, one headline, one button, Fight only', () => {
    const markup = renderToStaticMarkup(
      <FirstRunPage onPlay={() => {}} onSkip={() => {}} onSignIn={() => {}} />,
    );
    expect(markup).toContain('fight-home__hero--attract');
    expect(markup).toContain('Put your friends in a fighting game.');
    expect(markup).toContain('Send one photo each. It becomes a fighter with every move.');
    // Gameplay first, then the selfie behind one fighter, then the marquee.
    expect(markup.indexOf('product-entry__preview--fight')).toBeLessThan(markup.indexOf('fight-home__proof'));
    expect(markup.indexOf('fight-home__proof')).toBeLessThan(markup.indexOf('fight-home__marquee'));
    expect(markup).toContain('landing-panel-photo2-2de4f7af.webp');
    expect(markup).toContain('landing-panel-fighter2-e9c8ad75.webp');
    expect(markup).toContain('Fight now');
    expect(markup).toContain('Insert coin');
    expect(markup).toContain('Skip the round · Create my fighter');
    expect(markup).toContain('Sign in');
    // Fight only, until further notice.
    expect(markup).not.toContain('Aura');
    expect(markup).not.toContain('Rush');
    expect(markup).not.toContain('Insert yourself into the game.');
    // The film explains the brand below the fold, after the sign-in line.
    expect(markup.indexOf('Sign in')).toBeLessThan(markup.indexOf('product-entry__film'));
    // The only primary button is the Fight round; nothing else competes above the fold.
    expect(markup.match(/asf-btn--primary/g)).toHaveLength(1);
  });

  it('wires the button to Fight and the skip link to creation; no sign-in line without a handler', () => {
    const onPlay = vi.fn();
    const onSkip = vi.fn();
    const tree = FirstRunPage({ onPlay, onSkip });
    const play = find((node) => node.props?.label === 'Fight now', tree);
    expect(play.props.mode).toBe('fight');
    expect(play.props.onPlay).toBe(onPlay);
    find((node) => node.type === 'button' && node.props.children === 'Skip the round · Create my fighter', tree).props.onClick();
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(find((node) => node.props?.children === 'Sign in', tree)).toBeUndefined();
  });

  it('offers only the Fight demo in the compact choice unless told otherwise', () => {
    const markup = renderToStaticMarkup(<TrialGameChoice onPlay={() => {}} />);
    expect(markup).toContain('Try Fight');
    expect(markup).not.toContain('Try Aura');
    expect(markup).not.toContain('trial-game-choice__preview');
    expect(markup).not.toContain('Skip the demo');
    expect(renderToStaticMarkup(<TrialGameChoice onPlay={() => {}} modes={['aura', 'fight']} />)).toContain('Try Aura');
  });
});

describe('Play page', () => {
  const props = { onPlay: () => {}, onOpenCharacters: () => {} };

  it('is Fight only: the attract hero, the proof card and My characters, nothing else', () => {
    const markup = renderToStaticMarkup(<PlayPage {...props} />);
    expect(markup).toContain('fight-home__hero--attract');
    expect(markup).toContain('Fight now');
    expect(markup).toContain('fight-home__proof');
    expect(markup).toContain('Put your friends in a fighting game.');
    expect(markup).toContain('My characters →');
    expect(markup).not.toContain('Aura');
    expect(markup).not.toContain('Rush');
    expect(markup).not.toContain('More games');
    expect(markup).not.toContain('Challenges');
    expect(markup.match(/asf-btn--primary/g)).toHaveLength(1);
  });

  it('never offers a way back into another game', () => {
    expect(renderToStaticMarkup(<PlayPage {...props} lastGame="aura" />)).not.toContain('Continue Aura →');
  });

  it('names the next mission without assuming the debut game', () => {
    expect(nextMissionTitle({ fighter: null, debutComplete: false, recommendedStep: 'create' })).toBe('Create your own Rookie');
    expect(nextMissionTitle({ fighter: { id: 'f', photoHash: 'p', name: 'N' } as any, debutComplete: false, recommendedStep: 'debut' })).toBe('Make your debut');
    expect(nextMissionTitle({ fighter: { id: 'f', photoHash: 'p', name: 'N' } as any, debutComplete: true, recommendedStep: 'invite' })).toBe('Bring in Player Two');
    const markup = renderToStaticMarkup(<PlayPage {...props} onContinueOnboarding={() => {}}
      onboardingStatus={{ complete: false, fighter: { id: 'f', photoHash: 'p', name: 'N' }, debutComplete: false, recommendedStep: 'debut' } as any} />);
    expect(markup).toContain('Make your debut');
    expect(markup).not.toContain('Aura debut');
  });
});
