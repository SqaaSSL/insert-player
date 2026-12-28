import type { FighterGameMode } from '../../services/FighterAssetPacks.ts';
import { GameplayEntryPreview } from '../components/GameplayEntryPreview.tsx';
import { PhotoToFighterOverlay } from '../components/PhotoToFighterOverlay.tsx';
import { HOME_CLAIM, HOME_HEADLINE, LaunchFilm } from '../components/LaunchFilm.tsx';
import { GameEntryPlayButton, type PlayGameHandler } from './GameLandingPage.tsx';
import './product-entry.css';

export interface FirstRunPageProps {
  /** Starts the free Fight round with ready-made fighters. No account needed. */
  onPlay: PlayGameHandler;
  /** Goes straight to character creation without playing a round. */
  onSkip: () => void;
  /** Kept for the router; the home is Fight-only until further notice. */
  onExplore?: (mode: FighterGameMode) => void;
  onSignIn?: () => void;
}

/**
 * First visit, attract mode: the real Fight gameplay fills the screen, the
 * selfie behind one fighter sits over it, the marquee explains the trick and
 * one button starts a round. Fight only, until further notice. The film and
 * sign-in wait below.
 */
export function FirstRunPage({ onPlay, onSkip, onSignIn }: FirstRunPageProps) {
  return (
    <div className="product-entry product-entry--first-run fight-home">
      <section className="fight-home__hero fight-home__hero--attract" aria-labelledby="home-hero-title">
        <div className="fight-home__art" aria-hidden="true">
          <GameplayEntryPreview mode="fight" compact />
        </div>
        <span className="fight-home__freeplay" aria-hidden="true">Free play</span>
        <PhotoToFighterOverlay />
        <div className="fight-home__marquee">
          <div className="fight-home__copy">
            <p className="product-entry__genre">Insert Player</p>
            <h1 id="home-hero-title">{HOME_HEADLINE}</h1>
            <p className="home-hero__claim">{HOME_CLAIM}</p>
          </div>
          <div className="fight-home__actions">
            <GameEntryPlayButton mode="fight" onPlay={onPlay} label="Fight now" />
            <p className="fight-home__coin">Insert coin · free · no account</p>
            <button type="button" className="product-entry__text-link" onClick={onSkip}>Skip the round · Create my fighter</button>
          </div>
        </div>
      </section>

      {onSignIn ? (
        <nav className="product-entry__other-games" aria-label="Account">
          <span>Made a fighter before?</span>
          <button className="product-entry__text-link" type="button" onClick={onSignIn}>Sign in</button>
        </nav>
      ) : null}
      <LaunchFilm />
    </div>
  );
}
