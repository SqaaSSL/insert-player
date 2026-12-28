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
  it('shows one headline, the Fight gameplay and one button that starts a round', () => {
    const markup = renderToStaticMarkup(
      <FirstRunPage onPlay={() => {}} onSkip={() => {}} onExplore={() => {}} onSignIn={() => {}} />,
    );
    expect(markup).toContain('Put your friends in a fighting game.');
    expect(markup).toContain('One photo each. Play a round first.');
    expect(markup.indexOf('product-entry__preview--fight')).toBeLessThan(markup.indexOf('Fight now'));
    expect(markup).toContain('Fight now');
    expect(markup).toContain('no account');
    expect(markup).toContain('Skip the round · Create my fighter');
    expect(markup).toContain('Already a player? Sign in');
    // Aura and Rush are text links below; no launch film, no game cards.
    expect(markup).toContain('Aura · rhythm duel →');
    expect(markup).toContain('Rush · Beta →');
    expect(markup).not.toContain('product-entry__preview--aura');
    // The launch film waits below the fold, after the other games.
    expect(markup.indexOf('More games')).toBeLessThan(markup.indexOf('product-entry__film'));
    expect(markup).not.toContain('Insert yourself into the game.');
    // Attract mode: gameplay behind the marquee, coin-slot copy under the button.
    expect(markup).toContain('fight-home__hero--attract');
    expect(markup.indexOf('product-entry__preview--fight')).toBeLessThan(markup.indexOf('fight-home__marquee'));
    expect(markup).toContain('Insert coin');
    // The only primary button is the Fight round; nothing else competes above the fold.
    expect(markup.match(/asf-btn--primary/g)).toHaveLength(1);
  });

  it('wires the button to Fight, the skip link to creation and the links to the other games', () => {
    const onPlay = vi.fn();
    const onSkip = vi.fn();
    const onExplore = vi.fn();
    const tree = FirstRunPage({ onPlay, onSkip, onExplore });
    const play = find((node) => node.props?.label === 'Fight now', tree);
    expect(play.props.mode).toBe('fight');
    expect(play.props.onPlay).toBe(onPlay);
    find((node) => node.type === 'button' && node.props.children === 'Skip the round · Create my fighter', tree).props.onClick();
    expect(onSkip).toHaveBeenCalledTimes(1);
    find((node) => node.type === 'button' && node.props.children === 'Aura · rhythm duel →', tree).props.onClick();
    expect(onExplore).toHaveBeenCalledWith('aura');
    expect(find((node) => node.props?.children === 'Already a player? Sign in', tree)).toBeUndefined();
  });

  it('keeps the compact choice without previews or skip for embedded use', () => {
    const markup = renderToStaticMarkup(<TrialGameChoice onPlay={() => {}} />);
    expect(markup).toContain('Try Aura');
    expect(markup).toContain('Try Fight');
    expect(markup).not.toContain('trial-game-choice__preview');
    expect(markup).not.toContain('Skip the demo');
  });
});

describe('Play page', () => {
  const props = { onPlay: () => {}, onExplore: () => {}, onOpenCharacters: () => {}, onOpenChallenges: () => {}, onChooseCharacter: () => {} };

  it('leads with Fight and keeps Aura and Rush below as more games', () => {
    const markup = renderToStaticMarkup(<PlayPage {...props} />);
    const fight = markup.indexOf('Fight now');
    const more = markup.indexOf('More games');
    const aura = markup.indexOf('Play Aura');
    const rush = markup.indexOf('Play Rush');
    expect(fight).toBeGreaterThan(-1);
    expect(more).toBeGreaterThan(fight);
    expect(aura).toBeGreaterThan(more);
    expect(rush).toBeGreaterThan(aura);
    expect(markup).toContain('Put your friends in a fighting game.');
    expect(markup).toContain('Explore Aura →');
    expect(markup).not.toContain('<video');
    expect(markup.match(/asf-btn--primary/g)).toHaveLength(3);
    expect(markup.indexOf('asf-btn--primary')).toBeLessThan(more);
  });

  it('offers the last game played as a way back when it is not Fight', () => {
    expect(renderToStaticMarkup(<PlayPage {...props} lastGame="aura" />)).toContain('Continue Aura →');
    expect(renderToStaticMarkup(<PlayPage {...props} lastGame="fight" />)).not.toContain('Continue Fight →');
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
