import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CACHE_VERSION,
  getAllCachedMetas,
  getAllCachedStageBackgrounds,
  getAllSpritesForHash,
  getCachedMeta,
  getActiveSpriteCacheScope,
  setCachedMeta,
  type CachedMeta,
  type CachedStageBackground,
} from '../../services/SpriteCache.ts';
import {
  FIGHTER_PERSONALITIES,
  getDefaultPersonalityId,
  type FighterPersonalityId,
  type MatchSceneData,
} from '../../game/match/MatchConfig.ts';
import {
  getDefaultStageThemeIdForMode,
  getStageChoiceBlurb,
  getStageChoiceLabel,
  getStageTheme,
  getStageThemesForMode,
  resolveRosterStageThemeId,
  stageSupportsMode,
  type StageThemeId,
} from '../../game/match/StageConfig.ts';
import {
  arcadeFighterPhotoHash,
  downloadArcadeFighterToLocal,
  listArcadeFighters,
  syncCrewFightersToLocal,
  syncCloudFightersToLocal,
  type CloudFighter,
  type CloudImportProgress,
} from '../../services/CloudFighters.ts';
import { assertApiRequestContextCurrent, captureApiRequestContext, withApiRequestTimeout } from '../../services/ApiClient.ts';
import { isStageVisibleToActiveCrew, syncCrewStageToLocal } from '../../services/CrewStages.ts';
import { debugWarn } from '../../services/DebugLog.ts';
import { ensurePlayableSpritesUpToDate } from '../../services/CharacterPipeline.ts';
import { getBillingProfile, type BillingProfile } from '../../services/Billing.ts';
import type { AuthStatus } from '../authState.ts';
import { includedRookieStatus } from '../shared/rookieEntitlement.ts';
import {
  isTemplateOnlyFighterIdentity,
} from '../../services/PlayableFighterAssets.ts';
import {
  assertFighterReadyForMode,
  AURA_ANIMATION_NAMES,
  isAnimationNameSetReadyForMode,
  type FighterGameMode,
} from '../../services/FighterAssetPacks.ts';
import { useObjectUrl } from '../shared/useObjectUrl.ts';
import { cloudPreviewUrl, isArcadeCachedMeta, tierLabel } from '../shared/fighterPreview.ts';
import { Button } from '../components/Button.tsx';
import { TierBadge } from '../components/TierBadge.tsx';
import { cachedArcadeSlug } from '../shared/galleryArcadeRoster.ts';
import {
  markArcadeManagedMetas,
  ownedRosterMetas,
} from '../shared/arcadeRosterIdentity.ts';
import {
  createAsyncEpochGuard,
  isCpuRosterSlot,
  personalityAfterFighterAssignment,
  rosterLoadPresentation,
  shouldBlockTouchVersus,
  type RosterSourceState,
  type RosterMode,
} from '../shared/rosterMatch.ts';
import {
  RUSH_DIFFICULTIES,
  getRushDifficulty,
  type RushDifficultyId,
} from '../../game/brawl/RushConfig.ts';
import {
  FIGHT_DIFFICULTIES,
  getFightDifficulty,
  type FightDifficultyId,
} from '../../game/match/FightDifficulty.ts';
import {
  AURA_DIFFICULTIES,
  getAuraDifficulty,
  type AuraDifficultyId,
} from '../../game/aura/AuraConfig.ts';
import '../pages/product-entry.css';

type RosterFilter = 'official' | 'yours' | 'all';

const LOCAL_ROSTER_LOAD_TIMEOUT_MS = 4_000;
const OFFICIAL_ROSTER_LOAD_TIMEOUT_MS = 12_000;

interface RosterPageProps {
  authStatus: AuthStatus;
  authSessionKey: string;
  mode: RosterMode;
  onBack: () => void;
  onCreateFighter: () => void;
  onStartFight: (data: MatchSceneData) => void;
  preferredPlayerPhotoHash?: string | null;
  activeCrew?: { id: string; name: string } | null;
  autoStart?: boolean;
}

type StageChoice =
  | { kind: 'auto' }
  | { kind: 'built-in'; stageId: StageThemeId }
  | { kind: 'photo'; stageKey: string; label: string };

export interface RosterFighterEntry {
  key: string;
  kind: 'local' | 'arcade' | 'crew';
  name: string;
  photoHash: string;
  cloudFighterId: string | null;
  qualityTier: string;
  animationCount: number;
  animationSummary?: string;
  animationNames: string[];
  previewBlob: Blob | null;
  previewUrl: string | null;
  challengerLine: string | null;
  /** The fighter's own line for the intro: the owner's catchphrase, else the Arcade challenger line. */
  line: string | null;
  defaultPersonality: FighterPersonalityId | null;
  arcadeSlug: string | null;
  meta: CachedMeta | null;
  cloud: CloudFighter | null;
}

export async function prepareRosterFighters(
  fighters: RosterFighterEntry[],
  gameMode: FighterGameMode,
  options: {
    signal: AbortSignal;
    onProgress: (fighter: RosterFighterEntry, progress: CloudImportProgress) => void;
  },
): Promise<number> {
  const ownerScope = getActiveSpriteCacheScope();
  const context = captureApiRequestContext();
  const selected = Array.from(new Map(fighters.map((fighter) => [fighter.photoHash, fighter])).values());
  // Two selected fighters share a bounded preparation window. Each importer
  // limits sprite concurrency, while both players can load at the same time.
  return withApiRequestTimeout(async (signal) => {
    const assertCurrent = () => {
      signal.throwIfAborted();
      assertApiRequestContextCurrent(context);
    };
    const upgraded = await Promise.all(selected.map(async (fighter) => {
      assertCurrent();
      let count = 0;
      options.onProgress(fighter, { phase: 'checking', completed: 0, total: 0 });
      if (fighter.kind === 'arcade' && fighter.cloud) {
        await downloadArcadeFighterToLocal(fighter.cloud, context, {
          gameMode,
          includeSourceAssets: false,
          // One clean side view per champion (about half a megabyte) so the
          // Fight intro and HUD show the face next to the name.
          includePortraitSource: gameMode === 'fight',
          // Retain capable-device HQ for moves that actually render. Rush
          // already uses the lightweight combat atlas for its larger cast.
          ...(gameMode === 'rush' ? { includeHighResolutionAssets: false } : {}),
          signal,
          onProgress: (progress) => {
            if (!signal.aborted) options.onProgress(fighter, progress);
          },
        });
      } else if (fighter.kind === 'local') {
        count = await ensurePlayableSpritesUpToDate(fighter.photoHash);
      }
      assertCurrent();
      const [playableSprites, cachedMeta] = await Promise.all([
        getAllSpritesForHash(fighter.photoHash, ownerScope),
        getCachedMeta(fighter.photoHash, ownerScope),
      ]);
      assertCurrent();
      assertFighterReadyForMode(playableSprites, fighter.name, gameMode, cachedMeta);
      options.onProgress(fighter, { phase: 'ready', completed: 0, total: 0 });
      return count;
    }));
    assertCurrent();
    return upgraded.reduce((sum, count) => sum + count, 0);
  }, { signal: options.signal, timeoutMs: 75_000 });
}

function getModeMeta(mode: RosterMode) {
  if (mode === 'aura-watch') {
    return {
      title: 'Aura Theatre',
      description: 'Two CPUs perform the same routine. Watch the aura economy collapse in real time.',
      vsAI: true,
      cpuVsCpu: true,
      p1Label: 'CPU 1',
      p2Label: 'CPU 2',
      actionLabel: 'Watch Aura',
    };
  }
  if (mode === 'aura-vs') {
    return {
      title: 'Local Aura Battle',
      description: 'Two players, one keyboard, the same routine. Take turns winning the crowd.',
      vsAI: false,
      cpuVsCpu: false,
      p1Label: 'Player 1',
      p2Label: 'Player 2',
      actionLabel: 'Farm Aura',
    };
  }
  if (mode === 'aura') {
    return {
      title: 'Aura Battle',
      description: 'A rhythm showdown against the CPU. Match the four lanes when the camera is yours.',
      vsAI: true,
      cpuVsCpu: false,
      p1Label: 'Player 1',
      p2Label: 'CPU Rival',
      actionLabel: 'Farm Aura',
    };
  }
  if (mode === 'watch') {
    return {
      title: 'Attract Mode',
      description: 'Two CPUs, one arena. Pick the matchup and watch them fight.',
      vsAI: true,
      cpuVsCpu: true,
      p1Label: 'CPU 1',
      p2Label: 'CPU 2',
      actionLabel: 'Start Match',
    };
  }
  if (mode === 'rush') {
    return {
      title: 'Rush',
      description: 'Choose your character and a CPU ally. Clear the street together.',
      vsAI: true,
      cpuVsCpu: false,
      p1Label: 'Player 1',
      p2Label: 'CPU Ally',
      actionLabel: 'Start Rush',
    };
  }
  if (mode === 'vs') {
    return {
      title: 'Versus',
      description: 'Pick both fighters for a local 1P vs 2P showdown.',
      vsAI: false,
      cpuVsCpu: false,
      p1Label: 'Player 1',
      p2Label: 'Player 2',
      actionLabel: 'Fight!',
    };
  }
  return {
    title: 'CPU Match',
    description: 'Pick your fighter. Choose the CPU challenger. Fight!',
    vsAI: true,
    cpuVsCpu: false,
    p1Label: 'Player 1',
    p2Label: 'CPU Rival',
    actionLabel: 'Fight!',
  };
}

function getPreviewBlob(meta: CachedMeta | null): Blob | null {
  if (!meta) return null;
  return meta.sideViewBlob ?? meta.uprightViewBlob ?? meta.originalPhotoBlob ?? null;
}

function localRosterEntry(meta: CachedMeta): RosterFighterEntry {
  return {
    key: `local:${meta.photoHash}`,
    kind: meta.cloudManagement === 'crew' ? 'crew' : 'local',
    name: meta.characterName,
    photoHash: meta.photoHash,
    cloudFighterId: meta.cloudFighterId ?? null,
    qualityTier: meta.qualityTier ?? 'contender',
    animationCount: meta.animationsReady.length,
    animationNames: [...meta.animationsReady],
    previewBlob: getPreviewBlob(meta),
    previewUrl: null,
    challengerLine: null,
    line: meta.catchphrase ?? null,
    defaultPersonality: null,
    arcadeSlug: cachedArcadeSlug(meta.photoHash),
    meta,
    cloud: null,
  };
}

function cachedArcadeRosterEntry(meta: CachedMeta): RosterFighterEntry {
  return {
    ...localRosterEntry(meta),
    key: `arcade-cache:${meta.photoHash}`,
    kind: 'arcade',
  };
}

function arcadeRosterEntry(fighter: CloudFighter): RosterFighterEntry {
  return {
    key: `arcade:${fighter.id}`,
    kind: 'arcade',
    name: fighter.name,
    photoHash: arcadeFighterPhotoHash(fighter),
    cloudFighterId: fighter.id,
    qualityTier: fighter.qualityTier,
    animationCount: new Set(fighter.sprites.map((sprite) => sprite.animationName)).size,
    animationNames: Array.from(new Set(fighter.sprites.map((sprite) => sprite.animationName))),
    previewBlob: null,
    previewUrl: cloudPreviewUrl(fighter),
    challengerLine: fighter.arcade?.challengerLine ?? null,
    line: fighter.catchphrase ?? fighter.arcade?.challengerLine ?? null,
    defaultPersonality: fighter.arcade?.defaultPersonality ?? null,
    arcadeSlug: fighter.arcade?.slug ?? null,
    meta: null,
    cloud: fighter,
  };
}

export interface RosterFighterSections {
  official: RosterFighterEntry[];
  owned: RosterFighterEntry[];
  all: RosterFighterEntry[];
}

export function buildRosterFighterSections(
  metas: CachedMeta[],
  arcadeFighters: CloudFighter[],
  includeCachedFallback = false,
): RosterFighterSections {
  const selectableArcadeFighters = arcadeFighters.filter((fighter) => (
    !isTemplateOnlyFighterIdentity({
      name: fighter.name,
      arcadeSlug: fighter.arcade?.slug,
    })
  ));
  const selectableMetas = metas.filter((meta) => (
    !isTemplateOnlyFighterIdentity({
      characterName: meta.characterName,
      photoHash: meta.photoHash,
    })
  ));
  const official = selectableArcadeFighters.map(arcadeRosterEntry);
  const representedIds = new Set(selectableArcadeFighters.map((fighter) => fighter.id));
  const representedSlugs = new Set(
    selectableArcadeFighters
      .map((fighter) => fighter.arcade?.slug)
      .filter((slug): slug is string => Boolean(slug)),
  );
  const representedCacheKeys = new Set<string>();
  const cachedFallbacks = includeCachedFallback
    ? selectableMetas
      .filter(isArcadeCachedMeta)
      .sort((left, right) => {
        const leftSlug = cachedArcadeSlug(left.photoHash);
        const rightSlug = cachedArcadeSlug(right.photoHash);
        const leftHasCurrentKey = leftSlug !== null && left.photoHash !== `arcade:${leftSlug}`;
        const rightHasCurrentKey = rightSlug !== null && right.photoHash !== `arcade:${rightSlug}`;
        return Number(rightHasCurrentKey) - Number(leftHasCurrentKey);
      })
    : [];

  for (const meta of cachedFallbacks) {
    const slug = cachedArcadeSlug(meta.photoHash);
    if (meta.cloudFighterId && representedIds.has(meta.cloudFighterId)) continue;
    if (slug && representedSlugs.has(slug)) continue;
    const identity = meta.cloudFighterId
      ? `id:${meta.cloudFighterId}`
      : slug
        ? `slug:${slug}`
        : `hash:${meta.photoHash}`;
    if (representedCacheKeys.has(identity)) continue;
    representedCacheKeys.add(identity);
    if (meta.cloudFighterId) representedIds.add(meta.cloudFighterId);
    if (slug) representedSlugs.add(slug);
    official.push(cachedArcadeRosterEntry(meta));
  }

  const owned = ownedRosterMetas(selectableMetas, selectableArcadeFighters).map(localRosterEntry);
  return {
    official,
    owned,
    all: [...official, ...owned],
  };
}

export function isRosterFighterReadyForMode(entry: RosterFighterEntry, gameMode: FighterGameMode): boolean {
  return isAnimationNameSetReadyForMode(entry.animationNames, gameMode, entry.cloud ?? entry.meta);
}

export function filterRosterFighterSectionsForMode(
  sections: RosterFighterSections,
  gameMode: FighterGameMode,
): RosterFighterSections {
  const forMode = (entries: RosterFighterEntry[]) => entries
    .filter((entry) => isRosterFighterReadyForMode(entry, gameMode))
    .map((entry) => gameMode === 'aura'
      ? { ...entry, animationSummary: `${AURA_ANIMATION_NAMES.length} Aura moves ready` }
      : entry);
  const official = forMode(sections.official);
  const owned = forMode(sections.owned);
  return { official, owned, all: [...official, ...owned] };
}

function useRosterPreviewUrl(entry: RosterFighterEntry | null): string | null {
  const localUrl = useObjectUrl(entry?.previewBlob ?? null);
  return localUrl ?? entry?.previewUrl ?? null;
}

function FighterRosterCard({
  fighter,
  p1Label,
  p2Label,
  isP1Selected,
  isP2Selected,
  onAssignP1,
  onAssignP2,
}: {
  fighter: RosterFighterEntry;
  p1Label: string;
  p2Label: string;
  isP1Selected: boolean;
  isP2Selected: boolean;
  onAssignP1: () => void;
  onAssignP2: () => void;
}) {
  const previewUrl = useRosterPreviewUrl(fighter);

  return (
    <div className={`roster-fighter-card${fighter.kind === 'arcade' ? ' is-official' : ''}`}>
      <div className="roster-fighter-card__surface">
        {previewUrl ? (
          <img src={previewUrl} alt="" className="roster-fighter-card__image" />
        ) : (
          <div className="gallery-preview__empty">No image</div>
        )}
      </div>
      <div className="roster-fighter-card__meta">
        <div className="roster-fighter-card__title">
          <strong>{fighter.name}</strong>
          {fighter.kind === 'arcade' ? <span className="roster-official-badge">Official</span> : null}
          {fighter.kind === 'crew' ? <span className="roster-official-badge">Crew</span> : null}
        </div>
        <span><TierBadge tier={fighter.qualityTier} /> · {fighter.animationSummary ?? `${fighter.animationCount} anims`}</span>
        {fighter.challengerLine ? <span>{fighter.challengerLine}</span> : null}
        {fighter.cloud?.arcade?.reference.sourceUrl ? (
          <a
            className="roster-photo-credit"
            href={fighter.cloud.arcade.reference.sourceUrl}
            target="_blank"
            rel="noreferrer"
          >
            Photo: {fighter.cloud.arcade.reference.credit} · {fighter.cloud.arcade.reference.license}
          </a>
        ) : null}
      </div>
      <div className="roster-fighter-card__actions">
        <button type="button" className={`gallery-chip${isP1Selected ? ' is-active' : ''}`} aria-pressed={isP1Selected} aria-label={`Select ${fighter.name} as ${p1Label}`} onClick={onAssignP1}>
          <span>{p1Label}</span>
          <small>{isP1Selected ? 'Selected' : 'Assign'}</small>
        </button>
        <button type="button" className={`gallery-chip${isP2Selected ? ' is-active' : ''}`} aria-pressed={isP2Selected} aria-label={`Select ${fighter.name} as ${p2Label}`} onClick={onAssignP2}>
          <span>{p2Label}</span>
          <small>{isP2Selected ? 'Selected' : 'Assign'}</small>
        </button>
      </div>
    </div>
  );
}


function FighterSlotPanel({
  label,
  fighter,
  previewUrl,
  personalityId,
  showPersonality,
}: {
  label: string;
  fighter: RosterFighterEntry | null;
  previewUrl: string | null;
  personalityId: FighterPersonalityId;
  showPersonality: boolean;
}) {
  return (
    <div className="gallery-panel">
      <h2>{label}</h2>
      <div className="roster-slot-card">
        <div className="roster-slot-card__preview">
          {previewUrl ? (
            <img src={previewUrl} alt={fighter ? `${fighter.name} preview` : ''} />
          ) : (
            <div className="gallery-preview__empty">No preview</div>
          )}
        </div>
        <div className="roster-slot-card__meta">
          <strong>{fighter?.name ?? 'Pick fighter'}</strong>
          <span>
            {fighter
              ? `${tierLabel(fighter.qualityTier)} · ${fighter.animationSummary ?? `${fighter.animationCount} animations ready`}`
              : 'Select a fighter below'}
          </span>
          {fighter?.kind === 'arcade' ? <span>Official Arcade challenger</span> : null}
          {fighter?.kind === 'crew' ? <span>Shared by your Crew</span> : null}
          {showPersonality && <span>Personality: {FIGHTER_PERSONALITIES.find((entry) => entry.id === personalityId)?.label}</span>}
        </div>
      </div>
    </div>
  );
}

function CpuPersonalityControls({ label, personalityId, onChange }: {
  label: string;
  personalityId: FighterPersonalityId;
  onChange: (id: FighterPersonalityId) => void;
}) {
  return (
    <section className="roster-cpu-settings">
      <h2>{label} personality</h2>
      <div className="roster-personality" role="group" aria-label={`${label} personality`}>
          {FIGHTER_PERSONALITIES.map((personality) => (
            <button
              type="button"
              key={personality.id}
              className={`gallery-chip${personalityId === personality.id ? ' is-active' : ''}`}
              aria-pressed={personalityId === personality.id}
              onClick={() => onChange(personality.id)}
            >
              <span>{personality.label}</span>
              <small>{personality.blurb}</small>
            </button>
          ))}
      </div>
    </section>
  );
}

/**
 * The first roster snapshot can hold only the player's own fighters, so the
 * rival starts as a mirror. Keep a valid rival, but replace a mirror nobody
 * chose once a real opponent (normally an official) has loaded.
 */
export function nextRivalKey({ current, available, playerKey, defaultRivalKey, chosenByPlayer }: {
  current: string | null;
  available: readonly string[];
  playerKey: string | null;
  defaultRivalKey: string | null;
  chosenByPlayer: boolean;
}): string | null {
  if (!current || !available.includes(current)) return defaultRivalKey;
  const unchosenMirror = !chosenByPlayer && current === playerKey
    && defaultRivalKey !== null && defaultRivalKey !== playerKey;
  return unchosenMirror ? defaultRivalKey : current;
}

export function RosterPage({ authStatus, authSessionKey, mode, onBack, onCreateFighter, onStartFight, preferredPlayerPhotoHash = null, activeCrew = null, autoStart = false }: RosterPageProps) {
  const modeMeta = getModeMeta(mode);
  const isAuraMode = mode === 'aura' || mode === 'aura-vs' || mode === 'aura-watch';
  const rosterGameMode: FighterGameMode = mode === 'rush' ? 'rush' : isAuraMode ? 'aura' : 'fight';
  const [metas, setMetas] = useState<CachedMeta[]>([]);
  const [arcadeFighters, setArcadeFighters] = useState<CloudFighter[]>([]);
  const [arcadeUnavailable, setArcadeUnavailable] = useState(false);
  const [photoStages, setPhotoStages] = useState<CachedStageBackground[]>([]);
  const [status, setStatus] = useState('Loading roster...');
  const [rosterLoaded, setRosterLoaded] = useState(false);
  const [rosterRetryAvailable, setRosterRetryAvailable] = useState(false);
  const [rosterReloadKey, setRosterReloadKey] = useState(0);
  const [billingProfile, setBillingProfile] = useState<BillingProfile | null>(null);
  const [rosterFilter, setRosterFilter] = useState<RosterFilter>(
    mode === 'vs' || mode === 'rush' || isAuraMode ? 'all' : 'official',
  );
  const [p1Key, setP1Key] = useState<string | null>(null);
  const [p2Key, setP2Key] = useState<string | null>(null);
  const [p1PersonalityId, setP1PersonalityId] = useState<FighterPersonalityId>(getDefaultPersonalityId(0));
  const [p2PersonalityId, setP2PersonalityId] = useState<FighterPersonalityId>(getDefaultPersonalityId(1));
  const [stageChoice, setStageChoice] = useState<StageChoice>({ kind: 'auto' });
  const [rushDifficulty, setRushDifficulty] = useState<RushDifficultyId>('arcade');
  const [fightDifficulty, setFightDifficulty] = useState<FightDifficultyId>('champion');
  const [auraDifficulty, setAuraDifficulty] = useState<AuraDifficultyId>('viral');
  const [preparingFight, setPreparingFight] = useState(false);
  const [preparationMessage, setPreparationMessage] = useState('');
  const [preparationFailed, setPreparationFailed] = useState(false);
  const [hasCoarsePointer, setHasCoarsePointer] = useState(
    () => window.matchMedia?.('(pointer: coarse)').matches ?? false,
  );
  const p1PersonalityExplicitRef = useRef(false);
  const p2PersonalityExplicitRef = useRef(false);
  const p1SelectionExplicitRef = useRef(false);
  const p2SelectionExplicitRef = useRef(false);
  const p1KeyRef = useRef<string | null>(null);
  p1KeyRef.current = p1Key;
  const preparationGuardRef = useRef(createAsyncEpochGuard());
  const preparationAbortRef = useRef<AbortController | null>(null);
  const autoStartConsumedRef = useRef(false);

  useEffect(() => {
    const guard = preparationGuardRef.current;
    guard.mount();
    return () => {
      guard.unmount();
      preparationAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const media = window.matchMedia?.('(pointer: coarse)');
    if (!media) return;
    const sync = () => setHasCoarsePointer(media.matches);
    sync();
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', sync);
      return () => media.removeEventListener('change', sync);
    }
    media.addListener(sync);
    return () => media.removeListener(sync);
  }, []);

  useEffect(() => {
    preparationGuardRef.current.cancel();
    preparationAbortRef.current?.abort();
    setPreparingFight(false);
    setPreparationFailed(false);
    setStageChoice({ kind: 'auto' });
    p1PersonalityExplicitRef.current = false;
    p2PersonalityExplicitRef.current = false;
    p1SelectionExplicitRef.current = false;
    p2SelectionExplicitRef.current = false;
    autoStartConsumedRef.current = false;
  }, [authSessionKey, mode, preferredPlayerPhotoHash]);

  useEffect(() => {
    const apiContext = captureApiRequestContext();
    const ownerScope = getActiveSpriteCacheScope();
    let cancelled = false;
    let officialState: RosterSourceState = 'loading';
    let localState: RosterSourceState = 'loading';
    let officialFighters: CloudFighter[] = [];
    let allMetas: CachedMeta[] = [];
    let allStages: CachedStageBackground[] = [];
    let cloudSyncing = false;
    let cloudImported = 0;
    let cloudUpdated = 0;
    let preferredAssigned = false;

    const publishRosterSnapshot = () => {
      if (cancelled || getActiveSpriteCacheScope() !== ownerScope) return;
      const filteredMetas = allMetas
        .filter((item) => item.version === CACHE_VERSION && item.status === 'ready')
        .sort((a, b) => b.createdAt - a.createdAt);
      const filteredStages = allStages
        .filter((stage) => (
          (stage.kind === 'photo' || stage.kind === 'photo-direct')
          && isStageVisibleToActiveCrew(stage, activeCrew)
        ))
        .sort((a, b) => b.createdAt - a.createdAt);
      const sections = filterRosterFighterSectionsForMode(
        buildRosterFighterSections(
          filteredMetas,
          officialFighters,
          officialState === 'unavailable',
        ),
        rosterGameMode,
      );
      const presentation = rosterLoadPresentation({
        officialState,
        localState,
        officialCount: sections.official.length,
        ownedCount: sections.owned.length,
        cloudSyncing,
        cloudImported,
        cloudUpdated,
      });

      setMetas(filteredMetas);
      setArcadeFighters(officialFighters);
      setArcadeUnavailable(officialState === 'unavailable');
      setPhotoStages(filteredStages);
      setRosterLoaded(presentation.loaded);
      setRosterRetryAvailable(presentation.retryAvailable);
      setStatus(presentation.message);

      // A creation handoff may arrive before cloud hydration. Apply it once
      // the owned, mode-ready character exists; later refreshes respect a
      // deliberate player selection and never resolve a private global row.
      const preferredPlayer = !preferredAssigned && !p1SelectionExplicitRef.current && preferredPlayerPhotoHash
        ? sections.owned.find((entry) => entry.photoHash === preferredPlayerPhotoHash)
        : undefined;
      const firstPlayer = preferredPlayer ?? sections.owned[0] ?? sections.official[0] ?? null;
      const firstOpponent = sections.official.find((entry) => entry.key !== firstPlayer?.key)
        ?? sections.owned.find((entry) => entry.key !== firstPlayer?.key)
        ?? firstPlayer;
      setP1PersonalityId((current) => personalityAfterFighterAssignment({
        current,
        fighterDefault: firstPlayer?.defaultPersonality ?? null,
        isCpu: isCpuRosterSlot(mode, 'p1'),
        wasExplicitlyChosen: p1PersonalityExplicitRef.current,
      }));
      setP2PersonalityId((current) => personalityAfterFighterAssignment({
        current,
        fighterDefault: firstOpponent?.defaultPersonality ?? null,
        isCpu: isCpuRosterSlot(mode, 'p2'),
        wasExplicitlyChosen: p2PersonalityExplicitRef.current,
      }));
      if (preferredPlayer) {
        preferredAssigned = true;
        setRosterFilter('all');
      } else if (sections.owned.length === 0 && sections.official.length > 0) {
        setRosterFilter('official');
      } else if (sections.official.length === 0 && sections.owned.length > 0) {
        setRosterFilter('yours');
      }
      setP1Key((current) => (
        preferredPlayer ? preferredPlayer.key
          : current && sections.all.some((entry) => entry.key === current)
          ? current
          : firstPlayer?.key ?? null
      ));
      const knownP1 = p1KeyRef.current && sections.all.some((entry) => entry.key === p1KeyRef.current)
        ? p1KeyRef.current : null;
      const nextP1Key = preferredPlayer?.key ?? knownP1 ?? firstPlayer?.key ?? null;
      setP2Key((current) => nextRivalKey({
        current,
        available: sections.all.map((entry) => entry.key),
        playerKey: nextP1Key,
        defaultRivalKey: firstOpponent?.key ?? null,
        chosenByPlayer: p2SelectionExplicitRef.current,
      }));
    };

    const markAndPublish = () => {
      const marked = markArcadeManagedMetas(allMetas, officialFighters);
      allMetas = marked.metas;
      publishRosterSnapshot();
      if (marked.changed.length > 0) {
        void Promise.all(marked.changed.map((item) => setCachedMeta(item, ownerScope))).catch((err: any) => {
          debugWarn('[Roster] Official roster identity could not be persisted:', err?.message ?? err);
        });
      }
    };

    setMetas([]);
    setArcadeFighters([]);
    setArcadeUnavailable(false);
    setPhotoStages([]);
    setRosterLoaded(false);
    setRosterRetryAvailable(false);
    setBillingProfile(null);
    setStatus(rosterReloadKey > 0 ? 'Retrying roster…' : 'Loading roster…');

    const officialTimeout = window.setTimeout(() => {
      if (cancelled || officialState !== 'loading') return;
      officialState = 'unavailable';
      debugWarn('[Roster] Official Arcade roster timed out. The request may still recover.');
      markAndPublish();
    }, OFFICIAL_ROSTER_LOAD_TIMEOUT_MS);
    const localTimeout = window.setTimeout(() => {
      if (cancelled || localState !== 'loading') return;
      localState = 'unavailable';
      debugWarn('[Roster] Local roster storage timed out. The request may still recover.');
      publishRosterSnapshot();
    }, LOCAL_ROSTER_LOAD_TIMEOUT_MS);

    void listArcadeFighters().then((fighters) => {
      if (cancelled) return;
      window.clearTimeout(officialTimeout);
      officialFighters = fighters;
      officialState = 'ready';
      markAndPublish();
    }).catch((err: any) => {
      if (cancelled) return;
      window.clearTimeout(officialTimeout);
      officialState = 'unavailable';
      debugWarn('[Roster] Official Arcade roster unavailable:', err?.message ?? err);
      markAndPublish();
    });

    const localLoad = Promise.all([
      getAllCachedMetas(ownerScope),
      getAllCachedStageBackgrounds(ownerScope),
    ]);
    void localLoad.then(async ([loadedMetas, loadedStages]) => {
      if (cancelled) return;
      window.clearTimeout(localTimeout);
      allMetas = loadedMetas;
      allStages = loadedStages;
      localState = 'ready';
      markAndPublish();

      if (authStatus !== 'signed-in') return;
      cloudSyncing = true;
      publishRosterSnapshot();
      try {
        const cloudSync = await syncCloudFightersToLocal(allMetas, apiContext);
        if (cancelled) return;
        const [crewSync, crewStageUpdated] = await Promise.all([
          syncCrewFightersToLocal(allMetas, activeCrew, apiContext),
          syncCrewStageToLocal(activeCrew, apiContext).catch((err: any) => {
            debugWarn('[Roster] Crew stage sync skipped:', err?.message ?? err);
            return false;
          }),
        ]);
        cloudImported = cloudSync.imported + crewSync.imported;
        cloudUpdated = cloudSync.updated + crewSync.updated;
        cloudSyncing = false;
        publishRosterSnapshot();
        if (cloudImported > 0 || cloudUpdated > 0 || crewStageUpdated) {
          void Promise.all([
            getAllCachedMetas(ownerScope),
            getAllCachedStageBackgrounds(ownerScope),
          ]).then(([refreshedMetas, refreshedStages]) => {
            if (cancelled) return;
            allMetas = refreshedMetas;
            allStages = refreshedStages;
            markAndPublish();
          }).catch((err: any) => {
            debugWarn('[Roster] Synced roster cache could not be refreshed:', err?.message ?? err);
          });
        }
      } catch (err: any) {
        if (cancelled) return;
        cloudSyncing = false;
        debugWarn('[Roster] Cloud import skipped:', err?.message ?? err);
        publishRosterSnapshot();
      }
    }).catch((err: any) => {
      if (cancelled) return;
      window.clearTimeout(localTimeout);
      localState = 'unavailable';
      debugWarn('[Roster] Local roster storage unavailable:', err?.message ?? err);
      publishRosterSnapshot();
    });

    if (authStatus === 'signed-in') {
      void getBillingProfile(apiContext).then((profile) => {
        if (!cancelled) setBillingProfile(profile);
      });
    }

    return () => {
      cancelled = true;
      window.clearTimeout(officialTimeout);
      window.clearTimeout(localTimeout);
    };
  }, [activeCrew, authSessionKey, authStatus, mode, rosterReloadKey, preferredPlayerPhotoHash]);

  const rosterSections = useMemo(
    () => filterRosterFighterSectionsForMode(
      buildRosterFighterSections(metas, arcadeFighters, arcadeUnavailable),
      rosterGameMode,
    ),
    [arcadeFighters, arcadeUnavailable, metas, rosterGameMode],
  );
  const localEntries = rosterSections.owned;
  const officialEntries = rosterSections.official;
  const rosterEntries = rosterSections.all;
  const visibleEntries = useMemo(() => {
    if (rosterFilter === 'official') return officialEntries;
    if (rosterFilter === 'yours') return localEntries;
    return rosterEntries;
  }, [localEntries, officialEntries, rosterEntries, rosterFilter]);
  const p1Fighter = useMemo(
    () => rosterEntries.find((entry) => entry.key === p1Key) ?? null,
    [p1Key, rosterEntries],
  );
  const p2Fighter = useMemo(
    () => rosterEntries.find((entry) => entry.key === p2Key) ?? null,
    [p2Key, rosterEntries],
  );
  const p1PreviewUrl = useRosterPreviewUrl(p1Fighter);
  const p2PreviewUrl = useRosterPreviewUrl(p2Fighter);
  const selectedPhotoStage = useMemo(
    () => (stageChoice.kind === 'photo' ? photoStages.find((item) => item.stageKey === stageChoice.stageKey) ?? null : null),
    [photoStages, stageChoice],
  );
  const photoStageUrl = useObjectUrl(selectedPhotoStage?.pngBlob ?? null);
  const resolvedStageId = resolveRosterStageThemeId({
    mode: rosterGameMode,
    manualStageId: stageChoice.kind === 'built-in' && stageSupportsMode(stageChoice.stageId, rosterGameMode)
      ? stageChoice.stageId
      : null,
    hasCustomPhotoStage: stageChoice.kind === 'photo',
    p1ArcadeSlug: p1Fighter?.arcadeSlug,
    p2ArcadeSlug: p2Fighter?.arcadeSlug,
  });
  const effectiveStageId = mode === 'rush'
    ? resolvedStageId && stageSupportsMode(resolvedStageId, 'rush')
      ? resolvedStageId
      : getDefaultStageThemeIdForMode('rush')
    : resolvedStageId;
  const effectiveStageTheme = effectiveStageId ? getStageTheme(effectiveStageId) : null;
  const stagePreviewUrl = photoStageUrl ?? effectiveStageTheme?.assetPath ?? null;
  const selectableStageThemes = getStageThemesForMode(
    mode === 'rush' ? 'rush' : isAuraMode ? 'aura' : 'fight',
  );

  const touchVersusBlocked = shouldBlockTouchVersus(mode, hasCoarsePointer);
  const canStartFight = Boolean(p1Fighter && p2Fighter) && !touchVersusBlocked;
  const rookieStatus = includedRookieStatus(authStatus, billingProfile);
  const createLabel = rookieStatus === 'included' ? 'Create Free Rookie' : 'Create Rookie';
  const firstFighterCopy = rookieStatus === 'included'
    ? `Your first Rookie is included. Upload one photo, then come back here to ${mode === 'rush' ? 'join the team' : isAuraMode ? 'farm aura' : 'face the Arcade roster'}.`
    : rookieStatus === 'credits'
      ? `Rookie costs 2 credits. Upload one photo, then come back here to ${mode === 'rush' ? 'join the team' : isAuraMode ? 'farm aura' : 'face the Arcade roster'}.`
      : 'Upload one photo. We will check your included Rookie or credit balance before generation starts.';
  const preferredUnavailable = Boolean(rosterLoaded && preferredPlayerPhotoHash
    && !localEntries.some((entry) => entry.photoHash === preferredPlayerPhotoHash));
  const difficultySummary = mode === 'rush' ? getRushDifficulty(rushDifficulty).label
    : isAuraMode ? getAuraDifficulty(auraDifficulty).label
    : mode === 'cpu' ? getFightDifficulty(fightDifficulty).label : 'Standard rules';

  const stageSummary =
    stageChoice.kind === 'auto'
      ? effectiveStageTheme
        ? { label: `AUTO · ${effectiveStageTheme.label}`, blurb: effectiveStageTheme.blurb }
        : { label: 'AUTO', blurb: 'Let the matchup choose the arena.' }
      : stageChoice.kind === 'built-in'
        ? { label: getStageChoiceLabel(stageChoice.stageId), blurb: getStageChoiceBlurb(stageChoice.stageId) }
        : {
            label: selectedPhotoStage?.label ?? stageChoice.label,
            blurb: selectedPhotoStage?.cloudManagement === 'crew'
              ? `Shared home stage for ${selectedPhotoStage.cloudCrewName ?? 'your Crew'}.`
              : 'Custom photo stage from your local cache.',
          };

  const cancelFightPreparation = (message = 'Preparation cancelled. Review the matchup and start again.') => {
    if (!preparingFight) return;
    preparationGuardRef.current.cancel();
    preparationAbortRef.current?.abort();
    setPreparingFight(false);
    setPreparationFailed(false);
    setStatus(message);
  };

  const assignFighter = (slot: 'p1' | 'p2', fighter: RosterFighterEntry) => {
    cancelFightPreparation();
    if (slot === 'p1') {
      p1SelectionExplicitRef.current = true;
      setP1Key(fighter.key);
      setP1PersonalityId((current) => personalityAfterFighterAssignment({
        current,
        fighterDefault: fighter.defaultPersonality,
        isCpu: isCpuRosterSlot(mode, 'p1'),
        wasExplicitlyChosen: p1PersonalityExplicitRef.current,
      }));
      return;
    }
    p2SelectionExplicitRef.current = true;
    setP2Key(fighter.key);
    setP2PersonalityId((current) => personalityAfterFighterAssignment({
      current,
      fighterDefault: fighter.defaultPersonality,
      isCpu: isCpuRosterSlot(mode, 'p2'),
      wasExplicitlyChosen: p2PersonalityExplicitRef.current,
    }));
  };

  const changePersonality = (slot: 'p1' | 'p2', personalityId: FighterPersonalityId) => {
    cancelFightPreparation();
    if (slot === 'p1') {
      p1PersonalityExplicitRef.current = true;
      setP1PersonalityId(personalityId);
      return;
    }
    p2PersonalityExplicitRef.current = true;
    setP2PersonalityId(personalityId);
  };

  const chooseStage = (choice: StageChoice) => {
    cancelFightPreparation();
    setStageChoice(choice);
  };

  const goBack = () => {
    preparationGuardRef.current.cancel();
    preparationAbortRef.current?.abort();
    setPreparingFight(false);
    onBack();
  };

  const launchFight = async () => {
    if (!p1Fighter || !p2Fighter || preparingFight || touchVersusBlocked) return;
    const preparationEpoch = preparationGuardRef.current.begin();
    const controller = new AbortController();
    preparationAbortRef.current = controller;
    const selectedP1 = p1Fighter;
    const selectedP2 = p2Fighter;
    const selectedP1Personality = p1PersonalityId;
    const selectedP2Personality = p2PersonalityId;
    const selectedStageId = effectiveStageId;
    const selectedStageChoice = stageChoice;
    const selectedStage = selectedPhotoStage;
    setPreparingFight(true);
    setPreparationFailed(false);
    setPreparationMessage('Checking saved moves...');
    const officialNames = [selectedP1, selectedP2]
      .filter((fighter) => fighter.kind === 'arcade')
      .map((fighter) => fighter.name);
    setStatus(
      officialNames.length > 0
        ? `Loading Champion sprites for ${officialNames.join(' and ')}...`
        : 'Preparing fighter sprites...',
    );
    try {
      const progressByFighter = new Map<string, string>();
      const upgraded = await prepareRosterFighters([selectedP1, selectedP2], rosterGameMode, {
        signal: controller.signal,
        onProgress: (fighter, progress) => {
          if (!preparationGuardRef.current.isCurrent(preparationEpoch)) return;
          progressByFighter.set(fighter.photoHash, progress.phase === 'ready'
            ? `${fighter.name} ready`
            : progress.phase === 'downloading' && progress.total > 0
              ? `${fighter.name}: ${progress.completed}/${progress.total} moves`
              : `Checking ${fighter.name}...`);
          const message = Array.from(progressByFighter.values()).join(' · ');
          setPreparationMessage(message);
          setStatus(message);
        },
      });
      if (!preparationGuardRef.current.isCurrent(preparationEpoch)) return;
      if (upgraded > 0) {
        setStatus(`Updated ${upgraded} cached animations`);
      }
      onStartFight({
        experience: autoStart ? 'onboarding' : undefined,
        gameMode: rosterGameMode,
        vsAI: modeMeta.vsAI,
        cpuVsCpu: modeMeta.cpuVsCpu,
        p1PhotoHash: selectedP1.photoHash,
        p2PhotoHash: selectedP2.photoHash,
        p1CloudFighterId: selectedP1.cloudFighterId,
        p2CloudFighterId: selectedP2.cloudFighterId,
        p1Name: selectedP1.name,
        p2Name: selectedP2.name,
        p1Line: selectedP1.line,
        p2Line: selectedP2.line,
        p1PersonalityId: isCpuRosterSlot(mode, 'p1') ? selectedP1Personality : undefined,
        p2PersonalityId: isCpuRosterSlot(mode, 'p2') ? selectedP2Personality : undefined,
        rushDifficulty: mode === 'rush' ? rushDifficulty : undefined,
        rushCompanionOrder: mode === 'rush' ? 'follow' : undefined,
        auraDifficulty: isAuraMode ? auraDifficulty : undefined,
        p2Difficulty: mode === 'cpu' ? getFightDifficulty(fightDifficulty).strength : undefined,
        stageId: selectedStageId,
        customStageKey: mode !== 'rush' && selectedStageChoice.kind === 'photo'
          ? selectedStageChoice.stageKey
          : undefined,
        customStageLabel: mode !== 'rush' && selectedStageChoice.kind === 'photo'
          ? (selectedStage?.label ?? selectedStageChoice.label)
          : undefined,
      });
    } catch (err: any) {
      if (!preparationGuardRef.current.isCurrent(preparationEpoch)) return;
      controller.abort();
      debugWarn('[Roster] Sprite preparation failed:', err?.message ?? err);
      setPreparationFailed(true);
      setStatus(err?.message ? `Could not load this match: ${err.message}` : 'Could not load this match. Check your connection and retry.');
    } finally {
      if (preparationGuardRef.current.isCurrent(preparationEpoch)) {
        setPreparingFight(false);
      }
    }
  };

  useEffect(() => {
    if (!autoStart || autoStartConsumedRef.current || !rosterLoaded || !preferredPlayerPhotoHash
      || !p1Fighter || p1Fighter.photoHash !== preferredPlayerPhotoHash || !canStartFight || preparingFight) return;
    autoStartConsumedRef.current = true;
    void launchFight();
  }, [autoStart, canStartFight, p1Fighter, preferredPlayerPhotoHash, preparingFight, rosterLoaded]);

  return (
    <div className="roster-app roster-app--simple">
      <header className="roster-hero">
        <div>
          <h1>{modeMeta.title}</h1>
          <p className="roster-hero__copy">{modeMeta.description}</p>
        </div>
        <div className="roster-hero__actions">
          <div className="gallery-hero__status" role="status" aria-live="polite">{status}</div>
          {rosterRetryAvailable ? (
            <Button onClick={() => setRosterReloadKey((value) => value + 1)} disabled={preparingFight}>
              Retry Roster
            </Button>
          ) : null}
          <Button onClick={goBack}>{preparingFight ? 'Cancel & Back' : 'Back'}</Button>
        </div>
      </header>

      <section className="roster-layout">
        <div className="roster-column roster-matchup" aria-label="Selected characters">
          <FighterSlotPanel
            label={modeMeta.p1Label}
            fighter={p1Fighter}
            previewUrl={p1PreviewUrl}
            personalityId={p1PersonalityId}
            showPersonality={!isAuraMode && isCpuRosterSlot(mode, 'p1')}
          />

          <div className="sf-vs-divider" aria-hidden="true">
            <span className="sf-vs-divider__line" />
            <span className="sf-vs-divider__text">{mode === 'rush' ? '+' : isAuraMode ? '♪' : 'VS'}</span>
            <span className="sf-vs-divider__line" />
          </div>

          <FighterSlotPanel
            label={modeMeta.p2Label}
            fighter={p2Fighter}
            previewUrl={p2PreviewUrl}
            personalityId={p2PersonalityId}
            showPersonality={!isAuraMode && isCpuRosterSlot(mode, 'p2')}
          />
        </div>

        <div className="roster-column roster-column--fighters">
          <div className="gallery-panel">
            <div className="roster-panel__header">
              <div>
                <h2>Choose characters</h2>
                {isAuraMode && <p className="roster-hero__copy">Only characters with Aura moves are shown.</p>}
                <div className="roster-filter-tabs" role="group" aria-label="Roster source">
                  <button
                    type="button"
                    className={`roster-filter-tab${rosterFilter === 'official' ? ' is-active' : ''}`}
                    aria-pressed={rosterFilter === 'official'}
                    onClick={() => setRosterFilter('official')}
                  >
                    Official <span>{officialEntries.length}</span>
                  </button>
                  <button
                    type="button"
                    className={`roster-filter-tab${rosterFilter === 'yours' ? ' is-active' : ''}`}
                    aria-pressed={rosterFilter === 'yours'}
                    onClick={() => setRosterFilter('yours')}
                  >
                    Yours + Crew <span>{localEntries.length}</span>
                  </button>
                  <button
                    type="button"
                    className={`roster-filter-tab${rosterFilter === 'all' ? ' is-active' : ''}`}
                    aria-pressed={rosterFilter === 'all'}
                    onClick={() => setRosterFilter('all')}
                  >
                    All <span>{rosterEntries.length}</span>
                  </button>
                </div>
              </div>
              {rosterLoaded && rosterEntries.length > 0 ? (
                <button type="button" className="home-menu__action is-primary roster-fight-btn" aria-describedby="roster-active-settings" disabled={!canStartFight || preparingFight} onClick={() => void launchFight()}>
                  <span>{preparingFight ? 'Preparing...' : preparationFailed ? 'Retry match' : modeMeta.actionLabel}</span>
                  <small>
                    {preparingFight
                      ? preparationMessage
                      : touchVersusBlocked
                      ? 'Touch Versus needs a keyboard or controllers'
                      : canStartFight
                      ? `${p1Fighter?.name ?? 'P1'} ${mode === 'rush' ? '+' : isAuraMode ? '↔' : 'vs'} ${p2Fighter?.name ?? 'P2'}`
                      : 'Select both fighters first'}
                  </small>
                </button>
              ) : null}
              {preparingFight ? <Button onClick={() => cancelFightPreparation()}>Cancel loading</Button> : null}
            </div>

            {preferredUnavailable && <p className="roster-touch-notice" role="status">
              Your chosen character has not loaded for this game yet. Select another ready character or retry the roster.
              {' '}<button className="product-entry__text-link" type="button" onClick={() => setRosterReloadKey((value) => value + 1)} disabled={preparingFight}>Retry roster</button>
            </p>}

            {touchVersusBlocked ? (
              <p className="roster-touch-notice" role="status">
                Touch Versus needs two control sets, which do not fit safely on this screen. Open it on a keyboard
                or controller device, or choose Arcade Mode on touch.
              </p>
            ) : null}

            <div className="roster-fighter-grid">
              {!rosterLoaded ? (
                <section className="gallery-empty roster-empty" aria-live="polite">
                  <h2>Syncing Your Roster</h2>
                  <p>Checking this device and your cloud fighters.</p>
                </section>
              ) : rosterEntries.length === 0 ? (
                <section className="gallery-empty roster-empty">
                  <h2>{isAuraMode ? 'No Aura performers yet' : 'Make Yourself Playable'}</h2>
                  <p>{isAuraMode ? 'Create a player with the Aura pack to join the circle.' : firstFighterCopy}</p>
                  <button type="button" className="home-menu__action is-primary" onClick={onCreateFighter}>
                    <span>{createLabel}</span>
                    <small>One photo · Your playable character</small>
                  </button>
                </section>
              ) : visibleEntries.length === 0 ? (
                <section className="gallery-empty roster-empty">
                  {rosterFilter === 'official' ? (
                    <>
                      <h2>Official Challengers Incoming</h2>
                      <p>The headline roster is being prepared in Champion quality.</p>
                      {localEntries.length > 0 ? (
                        <Button onClick={() => setRosterFilter('yours')}>View Your Fighters</Button>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <h2>{isAuraMode ? 'Add your Aura moves' : 'Create Your First Fighter'}</h2>
                      <p>{isAuraMode ? 'Your characters need the Aura pack to appear here. You can play with an official Aura performer now.' : firstFighterCopy}</p>
                      <button type="button" className="home-menu__action is-primary" onClick={onCreateFighter}>
                        <span>{createLabel}</span>
                        <small>Start with one photo</small>
                      </button>
                    </>
                  )}
                </section>
              ) : visibleEntries.map((fighter) => (
                <FighterRosterCard
                  key={fighter.key}
                  fighter={fighter}
                  p1Label={modeMeta.p1Label}
                  p2Label={modeMeta.p2Label}
                  isP1Selected={p1Key === fighter.key}
                  isP2Selected={p2Key === fighter.key}
                  onAssignP1={() => assignFighter('p1', fighter)}
                  onAssignP2={() => assignFighter('p2', fighter)}
                />
              ))}
            </div>
            {officialEntries.length > 0 && rosterFilter !== 'yours' ? (
              <p className="roster-official-disclosure">
                Unofficial AI-generated parody. No featured person sponsors or endorses Insert Player.
              </p>
            ) : null}
          </div>
        </div>

        <details className="roster-advanced">
          <summary>
            <strong>Match settings</strong>
            <span id="roster-active-settings">{difficultySummary} · {stageSummary.label}</span>
            <span className="roster-advanced__hint">Difficulty, stage{!isAuraMode && modeMeta.vsAI ? ', CPU personality' : ''}</span>
          </summary>
          <div className="gallery-panel roster-advanced__content">
            {!isAuraMode && isCpuRosterSlot(mode, 'p1') && <CpuPersonalityControls label={modeMeta.p1Label} personalityId={p1PersonalityId} onChange={(personalityId) => changePersonality('p1', personalityId)} />}
            {!isAuraMode && isCpuRosterSlot(mode, 'p2') && <CpuPersonalityControls label={modeMeta.p2Label} personalityId={p2PersonalityId} onChange={(personalityId) => changePersonality('p2', personalityId)} />}
            {mode === 'rush' ? (
              <section className="roster-difficulty" aria-labelledby="rush-difficulty-title">
                <div className="roster-difficulty__heading">
                  <div>
                    <span>RUN RULES</span>
                    <h2 id="rush-difficulty-title">Difficulty</h2>
                  </div>
                  <strong>{getRushDifficulty(rushDifficulty).label}</strong>
                </div>
                <div className="roster-difficulty__options" role="group" aria-label="Rush difficulty">
                  {RUSH_DIFFICULTIES.map((difficulty) => (
                    <button
                      key={difficulty.id}
                      type="button"
                      className={`gallery-chip${rushDifficulty === difficulty.id ? ' is-active' : ''}`}
                      aria-pressed={rushDifficulty === difficulty.id}
                      onClick={() => {
                        cancelFightPreparation();
                        setRushDifficulty(difficulty.id);
                      }}
                    >
                      <span>{difficulty.label}</span>
                      <small>{difficulty.id === 'arcade' ? 'The intended challenge with a CPU ally.' : difficulty.blurb}</small>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
            {isAuraMode ? (
              <section className="roster-difficulty" aria-labelledby="aura-difficulty-title">
                <div className="roster-difficulty__heading">
                  <div>
                    <span>AURA RULES</span>
                    <h2 id="aura-difficulty-title">Difficulty</h2>
                  </div>
                  <strong>{getAuraDifficulty(auraDifficulty).label}</strong>
                </div>
                <div className="roster-difficulty__options" role="group" aria-label="Aura difficulty">
                  {AURA_DIFFICULTIES.map((difficulty) => (
                    <button
                      key={difficulty.id}
                      type="button"
                      className={`gallery-chip${auraDifficulty === difficulty.id ? ' is-active' : ''}`}
                      aria-pressed={auraDifficulty === difficulty.id}
                      onClick={() => {
                        cancelFightPreparation();
                        setAuraDifficulty(difficulty.id);
                      }}
                    >
                      <span>{difficulty.label}</span>
                      <small>{difficulty.blurb}</small>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
            {mode === 'cpu' ? (
              <section className="roster-difficulty" aria-labelledby="fight-difficulty-title">
                <div className="roster-difficulty__heading">
                  <div>
                    <span>CPU RULES</span>
                    <h2 id="fight-difficulty-title">Difficulty</h2>
                  </div>
                  <strong>{getFightDifficulty(fightDifficulty).label}</strong>
                </div>
                <div className="roster-difficulty__options" role="group" aria-label="Fight CPU difficulty">
                  {FIGHT_DIFFICULTIES.map((difficulty) => (
                    <button
                      key={difficulty.id}
                      type="button"
                      className={`gallery-chip${fightDifficulty === difficulty.id ? ' is-active' : ''}`}
                      aria-pressed={fightDifficulty === difficulty.id}
                      onClick={() => {
                        cancelFightPreparation();
                        setFightDifficulty(difficulty.id);
                      }}
                    >
                      <span>{difficulty.label}</span>
                      <small>{difficulty.blurb}</small>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
            <h2>Stage</h2>
            <div className="roster-stage-preview">
              {stagePreviewUrl ? (
                <img src={stagePreviewUrl} alt={`${stageSummary.label} stage preview`} />
              ) : (
                <div className="gallery-preview__empty">{stageSummary.label}</div>
              )}
            </div>
            <div className="roster-stage-summary">
              <strong>{stageSummary.label}</strong>
              <span>{stageSummary.blurb}</span>
            </div>
            <div className="roster-stage-list">
              <button
                type="button"
                className={`gallery-chip${stageChoice.kind === 'auto' ? ' is-active' : ''}`}
                aria-pressed={stageChoice.kind === 'auto'}
                onClick={() => chooseStage({ kind: 'auto' })}
              >
                <span>AUTO</span>
                <small>{mode === 'rush' ? 'Begin on Side Street' : isAuraMode ? 'Own the crowd at Aura Plaza' : 'Let the fight choose'}</small>
              </button>
              {selectableStageThemes.map((stage) => (
                <button
                  type="button"
                  key={stage.id}
                  className={`gallery-chip${stageChoice.kind === 'built-in' && stageChoice.stageId === stage.id ? ' is-active' : ''}`}
                  aria-pressed={stageChoice.kind === 'built-in' && stageChoice.stageId === stage.id}
                  onClick={() => chooseStage({ kind: 'built-in', stageId: stage.id })}
                >
                  <span>{stage.label}</span>
                  <small>{stage.blurb}</small>
                </button>
              ))}
              {mode === 'rush' ? null : photoStages.map((stage) => (
                <button
                  type="button"
                  key={stage.stageKey}
                  className={`gallery-chip${stageChoice.kind === 'photo' && stageChoice.stageKey === stage.stageKey ? ' is-active' : ''}`}
                  aria-pressed={stageChoice.kind === 'photo' && stageChoice.stageKey === stage.stageKey}
                  onClick={() => chooseStage({ kind: 'photo', stageKey: stage.stageKey, label: stage.label ?? 'PHOTO STAGE' })}
                >
                  <span>{stage.label ?? 'PHOTO STAGE'}</span>
                  <small>Cached custom stage</small>
                </button>
              ))}
            </div>
          </div>
        </details>
      </section>
    </div>
  );
}
