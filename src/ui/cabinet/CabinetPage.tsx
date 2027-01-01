import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type Phaser from 'phaser';
import type { OnboardingStatus } from '../../services/Crews.ts';
import { rememberCompletedTrial } from '../../services/Crews.ts';
import { debugInfo, debugWarn } from '../../services/DebugLog.ts';
import { reportMatchCompletion } from '../../services/MatchReporting.ts';
import { trackProductEvent } from '../../services/ProductEvents.ts';
import {
  MATCH_ACTION_EVENT,
  MATCH_ACTIONS_VISIBILITY_EVENT,
  MATCH_COMPLETE_EVENT,
  MATCH_START_EVENT,
  PAUSE_EVENT,
  RUNTIME_READY_EVENT,
  TAKE_CONTROL_EVENT,
  type MatchAction,
} from '../../game/match/MatchConfig.ts';
import { BrandMark } from '../components/BrandMark.tsx';
import { ChallengeFriendShare } from '../components/ChallengeFriendShare.tsx';
import { FightAnnouncement } from '../components/FightAnnouncement.tsx';
import { FightControlsHint } from '../components/FightControlsHint.tsx';
import { FightHud } from '../components/FightHud.tsx';
import { FightIntroOverlay } from '../components/FightIntroOverlay.tsx';
import { GameplayEntryPreview } from '../components/GameplayEntryPreview.tsx';
import { HOME_CLAIM, HOME_HEADLINE, LaunchFilm } from '../components/LaunchFilm.tsx';
import { PhotoToFighterOverlay } from '../components/PhotoToFighterOverlay.tsx';
import { ATTRACT_PROOF, attractProofFor, buildAttractMatchData, selectAttractFighters } from '../shared/attractMatch.ts';
import { rememberLastGame } from '../shared/playerJourney.ts';
import { ambilightEnabled, attachStageAmbilight, readAmbilightEnvironment, AMBILIGHT_SAMPLE_HEIGHT, AMBILIGHT_SAMPLE_WIDTH } from '../shared/stageAmbilight.ts';
import type { TrialFighterPair } from '../shared/trialMatch.ts';
import { useArcadeTouchLayout } from '../shared/useArcadeTouchLayout.ts';
import { connectionAllowsLiveDemo, readConnectionHint } from '../shared/demoConnection.ts';
import '../pages/product-entry.css';
import './cabinet.css';

export const CABINET_CONTAINER_ID = 'cabinet-game';
/** The demo must be on screen before a visitor loses interest. */
const ENGINE_BOOT_TIMEOUT_MS = 30_000;

/**
 * poster: the gameplay loop video while the engine and fighters load. On a
 *   metered phone the engine waits here for the coin instead of downloading
 *   the demo fighters unasked; the coin then boots it and takes control.
 * attract: the real engine runs a silent CPU demo; a coin takes Player One.
 * joining: coin accepted, the scene restarts as the player's free round.
 * play: the player's round, versus card first.
 * result: the round is over; create, challenge or run it back.
 * error: the engine could not start; the button falls back to the classic flow.
 */
export type CabinetPhase = 'poster' | 'attract' | 'joining' | 'play' | 'result' | 'error';

export interface CabinetPageProps {
  authSessionKey?: string;
  authSlot?: ReactNode;
  onSignIn?: () => void;
  /** Character creation, from the result sheet or the "skip the round" link. */
  onCreateFighter: () => void;
  onOpenCharacters: () => void;
  onOpenCommunity?: () => void;
  /** The Arcade ladder, for players who already fought here. */
  onOpenArcade?: () => void;
  /** The classic trial flow, used only if the cabinet engine cannot start. */
  onPlayFallback?: () => void | Promise<void>;
  onboardingStatus?: OnboardingStatus | null;
  onPlayDebut?: (photoHash: string) => void;
  onContinueOnboarding?: () => void;
  /** Tests and static rendering: skip mounting the engine. */
  inert?: boolean;
}

const EMPTY_PAIR: TrialFighterPair = { player: null, opponent: null };

async function loadAttractPair(): Promise<TrialFighterPair> {
  if (!String(import.meta.env.VITE_API_BASE_URL ?? '').trim()) return EMPTY_PAIR;
  const [cloud, api, packs, trial] = await Promise.all([
    import('../../services/CloudFighters.ts'),
    import('../../services/ApiClient.ts'),
    import('../../services/FighterAssetPacks.ts'),
    import('../shared/trialMatch.ts'),
  ]);
  const apiContext = api.captureApiRequestContext();
  const work = (async () => {
    const officials = await cloud.listArcadeFighters();
    const selected = selectAttractFighters(officials.filter((fighter) => (
      packs.resolveFighterModeReadiness(fighter.sprites, 'fight').kind !== 'unavailable'
    )));
    const download = async (fighter: typeof selected.player) => {
      if (!fighter) return null;
      try {
        // Source views too: they are the portraits on the HUD and the versus card.
        await cloud.downloadArcadeFighterToLocal(fighter, apiContext, {
          gameMode: 'fight',
          includeHighResolutionAssets: false,
          includeSourceAssets: true,
        });
        return fighter;
      } catch (error: unknown) {
        debugWarn('[Cabinet] Demo fighter unavailable; using the built-in fallback:', error instanceof Error ? error.message : error);
        return null;
      }
    };
    const [player, opponent] = await Promise.all([download(selected.player), download(selected.opponent)]);
    return { player, opponent };
  })();
  return await trial.trialAssetsBeforeDeadline(work) ?? EMPTY_PAIR;
}

function isTypingTarget(target: EventTarget | null): boolean {
  return Boolean((target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]'));
}

export function CabinetPage({
  authSessionKey = 'local',
  authSlot = null,
  onSignIn,
  onCreateFighter,
  onOpenCharacters,
  onOpenCommunity,
  onOpenArcade,
  onPlayFallback,
  onboardingStatus = null,
  onPlayDebut,
  onContinueOnboarding,
  inert = false,
}: CabinetPageProps) {
  const [phase, setPhase] = useState<CabinetPhase>('poster');
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const [pair, setPair] = useState<TrialFighterPair>(EMPTY_PAIR);
  const [engineEpoch, setEngineEpoch] = useState(0);
  const [paused, setPaused] = useState(false);
  const [winnerSlot, setWinnerSlot] = useState<'p1' | 'p2' | null>(null);
  const [ambilightLive, setAmbilightLive] = useState(false);
  const [startToken, setStartToken] = useState(0);
  const ambilightRef = useRef<HTMLCanvasElement | null>(null);
  const touch = useArcadeTouchLayout();
  // A coin dropped before the engine exists: boot it and take control on ready.
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(armed);
  armedRef.current = armed;
  const liveDemo = connectionAllowsLiveDemo(touch, readConnectionHint());

  const playing = phase === 'joining' || phase === 'play' || phase === 'result';
  const playerName = pair.player?.name ?? 'Player One';
  const proof = attractProofFor(pair) ?? (phase === 'poster' || phase === 'error' ? { fighter: null, proof: ATTRACT_PROOF.casual } : null);
  const proofName = proof?.fighter?.name ?? 'Antonio';

  const takeControl = useCallback(() => {
    setPhase('joining');
    rememberLastGame(authSessionKey, 'fight');
    trackProductEvent('game_started', { game: 'fight', source: 'trial' });
    window.scrollTo(0, 0);
    window.dispatchEvent(new CustomEvent(TAKE_CONTROL_EVENT, { detail: {} }));
  }, [authSessionKey]);

  // The engine: one Phaser game per epoch; the attract demo first.
  useEffect(() => {
    if (inert || (!liveDemo && !armed)) return;
    let disposed = false;
    let game: Phaser.Game | null = null;
    let detachAmbilight: (() => void) | null = null;
    setPhase('poster');
    setPair(EMPTY_PAIR);
    setWinnerSlot(null);
    setPaused(false);
    setAmbilightLive(false);
    const seed = Math.floor(Math.random() * 0x7fffffff);
    const bootTimer = window.setTimeout(() => {
      if (!disposed && phaseRef.current === 'poster') {
        debugWarn('[Cabinet] Engine did not report ready; falling back to the classic flow');
        setPhase('error');
      }
    }, ENGINE_BOOT_TIMEOUT_MS);
    const onReady = (event: WindowEventMap[typeof RUNTIME_READY_EVENT]) => {
      if (disposed || event.detail?.sceneKey !== 'FightScene') return;
      window.clearTimeout(bootTimer);
      const token = event.detail.startToken;
      if (Number.isSafeInteger(token) && token! > 0) {
        // The player's round: no ready sheet; the versus card is the countdown.
        setStartToken(token!);
        setPaused(false);
        window.dispatchEvent(new CustomEvent(MATCH_START_EVENT, { detail: { sceneKey: 'FightScene', startToken: token! } }));
        setPhase('play');
      } else if (armedRef.current && phaseRef.current === 'poster') {
        takeControl();
      } else {
        setPhase((current) => (current === 'poster' ? 'attract' : current));
      }
    };
    window.addEventListener(RUNTIME_READY_EVENT, onReady);
    void (async () => {
      const [{ createGame }, resolvedPair] = await Promise.all([
        import('../../game/createGame.ts'),
        loadAttractPair(),
      ]);
      if (disposed) return;
      setPair(resolvedPair);
      debugInfo('[Cabinet] Mounting attract demo', { p1: resolvedPair.player?.name ?? null, p2: resolvedPair.opponent?.name ?? null });
      game = createGame(CABINET_CONTAINER_ID, { sceneKey: 'FightScene', data: buildAttractMatchData(resolvedPair, seed) });
      const surface = ambilightRef.current?.getContext('2d');
      if (surface && ambilightEnabled(readAmbilightEnvironment('FightScene'))) {
        detachAmbilight = attachStageAmbilight(game, surface, { onFirstFrame: () => setAmbilightLive(true) });
      }
    })().catch((error: unknown) => {
      if (disposed) return;
      debugWarn('[Cabinet] Engine failed to mount:', error instanceof Error ? error.message : error);
      setPhase('error');
    });
    return () => {
      disposed = true;
      window.clearTimeout(bootTimer);
      window.removeEventListener(RUNTIME_READY_EVENT, onReady);
      detachAmbilight?.();
      game?.destroy(true);
      game = null;
    };
  }, [engineEpoch, authSessionKey, inert, liveDemo, armed, takeControl]);

  // The round's outcome and the result sheet, from the engine's events.
  useEffect(() => {
    const onComplete = (event: WindowEventMap[typeof MATCH_COMPLETE_EVENT]) => {
      if (event.detail.experience !== 'trial') return;
      setWinnerSlot(event.detail.winnerSlot);
      rememberCompletedTrial();
      trackProductEvent('game_completed', { game: 'fight', source: 'trial' });
      void reportMatchCompletion(event.detail).catch((error: unknown) => {
        debugWarn('[MatchReporting] Failed to report match:', error instanceof Error ? error.message : error);
      });
    };
    const onActions = (event: WindowEventMap[typeof MATCH_ACTIONS_VISIBILITY_EVENT]) => {
      setPhase((current) => (event.detail.visible
        ? (current === 'play' || current === 'joining' ? 'result' : current)
        : (current === 'result' ? 'play' : current)));
    };
    window.addEventListener(MATCH_COMPLETE_EVENT, onComplete);
    window.addEventListener(MATCH_ACTIONS_VISIBILITY_EVENT, onActions);
    return () => {
      window.removeEventListener(MATCH_COMPLETE_EVENT, onComplete);
      window.removeEventListener(MATCH_ACTIONS_VISIBILITY_EVENT, onActions);
    };
  }, []);

  const backToAttract = useCallback(() => {
    setEngineEpoch((epoch) => epoch + 1);
  }, []);

  // ESC on the result sheet asks the engine to leave; here that means a fresh demo.
  useEffect(() => {
    const win = window as Window & { __ASF_EXIT_TO_MENU__?: () => void };
    const previous = win.__ASF_EXIT_TO_MENU__;
    win.__ASF_EXIT_TO_MENU__ = backToAttract;
    return () => { win.__ASF_EXIT_TO_MENU__ = previous; };
  }, [backToAttract]);

  const insertCoin = useCallback(() => {
    const current = phaseRef.current;
    if (current === 'attract') {
      takeControl();
      return;
    }
    if (current === 'poster' && !liveDemo && !armedRef.current) {
      // Metered phone: the coin is what starts the download.
      setArmed(true);
      window.scrollTo(0, 0);
      return;
    }
    if (current === 'poster' || current === 'error') {
      void onPlayFallback?.();
    }
  }, [liveDemo, onPlayFallback, takeControl]);

  // Press Start: Enter, Space, a controller's Start, or a tap on the demo.
  useEffect(() => {
    if (phase !== 'attract') return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.code !== 'Enter' && event.code !== 'Space') || event.repeat || isTypingTarget(event.target)) return;
      if ((event.target as HTMLElement | null)?.closest?.('button, a')) return;
      event.preventDefault();
      insertCoin();
    };
    const held = new Set<number>();
    for (const pad of navigator.getGamepads?.() ?? []) if (pad?.buttons[9]?.pressed) held.add(pad.index);
    const poll = window.setInterval(() => {
      if (document.hidden) return;
      for (const pad of navigator.getGamepads?.() ?? []) {
        if (!pad) continue;
        const down = Boolean(pad.buttons[9]?.pressed);
        if (down && !held.has(pad.index)) { held.add(pad.index); insertCoin(); return; }
        if (!down) held.delete(pad.index);
      }
    }, 50);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); window.clearInterval(poll); };
  }, [phase, insertCoin]);

  // A fight owns the screen: no page scroll under the controls.
  useEffect(() => {
    if (!playing) return;
    document.body.classList.add('is-cabinet-fight');
    return () => document.body.classList.remove('is-cabinet-fight');
  }, [playing]);

  const setPauseState = (next: boolean) => {
    setPaused(next);
    window.dispatchEvent(new CustomEvent(PAUSE_EVENT, { detail: { paused: next } }));
  };
  const chooseMatchAction = (action: MatchAction) => {
    window.dispatchEvent(new CustomEvent(MATCH_ACTION_EVENT, { detail: { action } }));
  };

  const debutFighter = onboardingStatus?.fighter && !onboardingStatus.debutComplete && onPlayDebut ? onboardingStatus.fighter : null;
  const booting = phase === 'poster' && armed;
  const coinLine = phase === 'attract' || playing
    ? `Insert coin · you play as ${playerName} · free`
    : booting ? 'Loading the arena · a few seconds'
    : 'Insert coin · free · no account';

  const marquee = (
    <div className={`cabinet__marquee${playing ? ' is-hidden' : ''}`} aria-hidden={playing || undefined}>
      <div className="cabinet__copy">
        <p className="product-entry__genre"><span>Insert Player</span><span className="cabinet__freeplay" aria-hidden="true">Free play</span></p>
        <h1 id="home-hero-title">{HOME_HEADLINE}</h1>
        <p className="home-hero__claim">{HOME_CLAIM}</p>
      </div>
      <div className="cabinet__actions">
        <button type="button" className="asf-btn asf-btn--primary cabinet__coin-button" onClick={insertCoin} disabled={playing || booting}>
          {booting ? 'Loading…' : 'Fight now'}
        </button>
        <p className="cabinet__coin">{coinLine}</p>
        {debutFighter ? (
          <button type="button" className="product-entry__text-link" onClick={() => onPlayDebut!(debutFighter.photoHash)}>
            {debutFighter.name} is ready · Play the debut →
          </button>
        ) : onboardingStatus && !onboardingStatus.complete && onContinueOnboarding ? (
          <button type="button" className="product-entry__text-link" onClick={onContinueOnboarding}>Continue my first run →</button>
        ) : (
          <button type="button" className="product-entry__text-link" onClick={onCreateFighter}>Skip the round · Create my fighter</button>
        )}
      </div>
    </div>
  );

  const proofCard = proof && !playing ? (
    <PhotoToFighterOverlay
      className="cabinet__proof"
      photo={proof.proof.photo}
      still={proof.proof.still}
      alt={proof.proof.alt}
      name={proofName}
      caption={proof.proof.caption}
    />
  ) : null;

  return (
    <div className={`cabinet is-${phase}${touch ? ' is-touch' : ''}`} data-phase={phase}>
      <header className="cabinet__bar">
        <a
          href="/"
          className="cabinet__brand"
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            if (playing) backToAttract();
            else window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
        >
          <BrandMark size={26} className="cabinet__mark" />
          <span>Insert Player</span>
        </a>
        <nav className="cabinet__bar-nav" aria-label="Account">
          {onOpenArcade ? <button type="button" className="product-entry__text-link" onClick={onOpenArcade}>Arcade</button> : null}
          <button type="button" className="product-entry__text-link" onClick={onOpenCharacters}>My characters</button>
          {authSlot ?? (onSignIn ? <button type="button" className="asf-btn cabinet__signin" onClick={onSignIn}>Sign in</button> : null)}
        </nav>
      </header>

      <div className="game-shell is-combat cabinet__shell">
        <canvas
          ref={ambilightRef}
          className={`game-shell__ambilight${ambilightLive ? ' is-live' : ''}${phase === 'result' ? ' is-dimmed' : ''}`}
          width={AMBILIGHT_SAMPLE_WIDTH}
          height={AMBILIGHT_SAMPLE_HEIGHT}
          aria-hidden="true"
        />
        <div
          className="game-shell__combat-frame cabinet__frame"
          onClick={phase === 'attract' ? insertCoin : undefined}
          role={phase === 'attract' ? 'button' : undefined}
          aria-label={phase === 'attract' ? `Insert coin: take over as ${playerName}` : undefined}
        >
          <div className="game-shell__surface">
            <div id={CABINET_CONTAINER_ID} className="game-shell__canvas" />
          </div>
          <div className={`cabinet__poster${phase === 'poster' || phase === 'error' ? '' : ' is-hidden'}`} aria-hidden="true">
            <GameplayEntryPreview mode="fight" compact />
          </div>
          <div className={`cabinet__shade${playing ? ' is-hidden' : ''}`} aria-hidden="true" />
          {proofCard}
          <FightHud />
          {playing && !touch ? <FightIntroOverlay /> : null}
          {playing ? <FightAnnouncement /> : null}
          {phase === 'play' && !paused ? (
            <button type="button" className="fight-pause-button" aria-label="Pause" onClick={() => setPauseState(true)}>
              <span aria-hidden="true" /><span aria-hidden="true" />
            </button>
          ) : null}
          {phase === 'play' && paused ? (
            <div className="fight-pause-overlay" role="dialog" aria-label="Game paused">
              <p className="fight-pause-overlay__title">Paused</p>
              <div className="fight-pause-overlay__actions">
                <button type="button" className="asf-btn asf-btn--primary" onClick={() => setPauseState(false)}>Resume</button>
                <button type="button" className="asf-btn asf-btn--ghost" onClick={() => { setPauseState(false); backToAttract(); }}>Quit</button>
              </div>
            </div>
          ) : null}
          {phase === 'result' ? (
            <div className="match-actions match-actions--trial" role="group" aria-label="Free round complete">
              <span className="match-actions__eyebrow">Free round complete</span>
              <span className="match-actions__label">
                {winnerSlot === 'p1' ? `You won with ${playerName}.` : `${playerName} lost this one. Your turn.`}
              </span>
              {winnerSlot === 'p1' && pair.player?.catchphrase ? <q className="match-actions__line">{pair.player.catchphrase}</q> : null}
              <span className="match-actions__copy">Now put yourself in. One photo, one line, every move.</span>
              <button type="button" className="match-actions__button match-actions__button--primary" onClick={onCreateFighter} autoFocus>
                Create My Fighter
              </button>
              <ChallengeFriendShare fighterName={playerName} won={winnerSlot === 'p1'} />
              <button type="button" className="match-actions__button" onClick={() => chooseMatchAction('run_it_back')}>Fight Again</button>
              <button type="button" className="match-actions__button" onClick={backToAttract}>Back To The Demo</button>
            </div>
          ) : null}
        </div>
        {playing ? (
          <FightControlsHint
            mode="fight"
            playerLabel="P1"
            disabled={phase !== 'play' || paused}
            inputResetKey={startToken}
          />
        ) : (
          <div className="cabinet__deck">
            {marquee}
          </div>
        )}
      </div>

      <section className="cabinet__below product-entry" aria-label="More">
        <nav className="product-entry__other-games cabinet__links" aria-label="Your Insert Player collection">
          <span>Made a fighter before?</span>
          <button className="product-entry__text-link" type="button" onClick={onOpenCharacters}>My characters →</button>
          {onOpenCommunity ? <button className="product-entry__text-link" type="button" onClick={onOpenCommunity}>Community characters →</button> : null}
          {onSignIn ? <button className="product-entry__text-link" type="button" onClick={onSignIn}>Sign in</button> : null}
        </nav>
        <LaunchFilm />
      </section>
    </div>
  );
}
