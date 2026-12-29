import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CabinetPage } from './CabinetPage.tsx';
import { CASUAL_FIGHTER_STILL, CASUAL_SOURCE_PHOTO } from '../components/PhotoToFighterOverlay.tsx';

vi.mock('../components/CombatEntryPreview.tsx', () => ({ CombatEntryPreview: () => <div>Combat preview</div> }));

describe('the cabinet home', () => {
  const html = renderToStaticMarkup(<CabinetPage inert onCreateFighter={vi.fn()} onOpenCharacters={vi.fn()} onOpenCommunity={vi.fn()} onSignIn={vi.fn()} />);

  it('is one screen: slim bar, arena with the poster loop, marquee with one coin button', () => {
    expect(html).toContain('class="cabinet is-poster"');
    expect(html).toContain('cabinet__bar');
    expect(html).toContain('id="cabinet-game"');
    expect(html).toContain('cabinet__poster"');
    expect(html.match(/asf-btn--primary/g)).toHaveLength(1);
    expect(html).toContain('Fight now');
    expect(html).toContain('Insert coin · free · no account');
    expect(html).toContain('Skip the round · Create my fighter');
  });

  it('explains the trick with the hoodie selfie before the fighters arrive', () => {
    expect(html).toContain(CASUAL_SOURCE_PHOTO);
    expect(html).toContain(CASUAL_FIGHTER_STILL);
    expect(html).toContain('One selfie in.');
    expect(html.indexOf('cabinet__frame')).toBeLessThan(html.indexOf('fight-home__proof'));
    expect(html.indexOf('fight-home__proof')).toBeLessThan(html.indexOf('cabinet__marquee'));
  });

  it('keeps the brand explanation and Fight only, with no app header', () => {
    expect(html).toContain('Put your friends in a fighting game.');
    expect(html).toContain('Send one photo each.');
    expect(html).not.toContain('app-header');
    expect(html).not.toContain('Aura');
    expect(html).not.toContain('Rush');
    expect(html).not.toContain('Challenges');
  });

  it('puts the collection links and the film under the arena', () => {
    expect(html.indexOf('cabinet__shell')).toBeLessThan(html.indexOf('My characters →'));
    expect(html).toContain('Community characters →');
    expect(html).toContain('Sign in');
    expect(html).toContain('See how it works.');
  });

  it('offers the debut instead of the skip link when a Rookie is waiting', () => {
    const debut = renderToStaticMarkup(<CabinetPage inert onCreateFighter={vi.fn()} onOpenCharacters={vi.fn()} onPlayDebut={vi.fn()}
      onboardingStatus={{ fighter: { name: 'Paco', photoHash: 'abc' }, debutComplete: false, complete: false, recommendedStep: 'debut' } as never} />);
    expect(debut).toContain('Paco is ready · Play the debut →');
    expect(debut).not.toContain('Skip the round');
  });
});
