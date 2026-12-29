import type { FighterGameMode } from '../../services/FighterAssetPacks.ts';
import type { OnboardingStatus } from '../../services/Crews.ts';
import { Button } from '../components/Button.tsx';
import { HomeHero } from '../components/LaunchFilm.tsx';
import { PhotoToFighterOverlay } from '../components/PhotoToFighterOverlay.tsx';
import { GameEntryPlayButton, GameEntryPreview, type PlayGameHandler } from './GameLandingPage.tsx';
import './product-entry.css';

export interface PlayPageProps {
  onPlay: PlayGameHandler;
  /** Kept for the router; Play is Fight-only until further notice. */
  onChooseCharacter?: () => void;
  onExplore?: (mode: FighterGameMode) => void;
  onOpenCharacters: () => void;
  /** Opens the community fighters gallery. */
  onOpenCommunity?: () => void;
  onOpenChallenges?: () => void;
  lastGame?: FighterGameMode | null;
  onboardingStatus?: OnboardingStatus | null;
  onContinueOnboarding?: () => void;
  /** Start the debut match directly from the Play page. */
  onPlayDebut?: (photoHash: string, mode: 'aura' | 'fight') => void;
}

export function nextMissionTitle(status: Pick<OnboardingStatus, 'fighter' | 'debutComplete' | 'recommendedStep'>): string {
  if (!status.fighter) return 'Create your own Rookie';
  if (!status.debutComplete) return 'Make your debut';
  if (status.recommendedStep === 'invite') return 'Bring in Player Two';
  if (status.recommendedStep === 'stage') return 'Choose your Crew’s home stage';
  return 'Build your Crew';
}

/** Play: the same attract-mode hero as the first visit, Fight only. */
export function PlayPage({ onPlay, onOpenCharacters, onOpenCommunity, onboardingStatus, onContinueOnboarding, onPlayDebut }: PlayPageProps) {
  return (
    <div className="product-entry product-entry--play fight-home">
      <section className="fight-home__hero fight-home__hero--attract" aria-labelledby="home-hero-title">
        <div className="fight-home__art" aria-hidden="true"><GameEntryPreview mode="fight" compact /></div>
        <PhotoToFighterOverlay />
        <div className="fight-home__marquee">
          <HomeHero />
          <div className="fight-home__actions">
            <GameEntryPlayButton mode="fight" onPlay={onPlay} label="Fight now" />
            <p className="fight-home__coin">Insert coin · free play</p>
          </div>
        </div>
      </section>

      {onboardingStatus?.fighter && !onboardingStatus.debutComplete && onPlayDebut ? (
        <section className="gallery-panel play-debut-card" aria-label="Next mission">
          <p className="product-entry__genre">Next mission · your debut</p>
          <h2>{onboardingStatus.fighter.name} is ready</h2>
          <p>Play one match as {onboardingStatus.fighter.name} to finish your debut.</p>
          <div className="play-debut-card__actions">
            <Button variant="primary" onClick={() => onPlayDebut(onboardingStatus.fighter!.photoHash, 'fight')}>Debut in Fight</Button>
          </div>
          {onContinueOnboarding ? (
            <button type="button" className="product-entry__text-link" onClick={onContinueOnboarding}>See my first run →</button>
          ) : null}
        </section>
      ) : onboardingStatus && !onboardingStatus.complete && onContinueOnboarding ? (
        <section className="gallery-panel" aria-label="Next mission">
          <p className="product-entry__genre">Next mission</p>
          <h2>{nextMissionTitle(onboardingStatus)}</h2>
          <p>Pick up where you left off. Your progress is saved.</p>
          <Button onClick={onContinueOnboarding}>Continue My First Run</Button>
        </section>
      ) : null}

      <nav className="product-entry__collection" aria-label="Your Insert Player collection">
        <p>Your fighters, all in one place.</p>
        <button className="product-entry__text-link" type="button" onClick={onOpenCharacters}>My characters →</button>
        {onOpenCommunity ? <button className="product-entry__text-link" type="button" onClick={onOpenCommunity}>Community characters →</button> : null}
      </nav>
    </div>
  );
}
