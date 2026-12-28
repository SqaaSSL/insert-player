import { quoteGenerationPackage, type GenerationPackageOptions } from '../../services/GenerationPackages';
import { rendererForNewFighter, rendererForSprite } from '../../services/GenerationRenderer';
import { resolveFighterModeReadiness } from '../../services/FighterAssetPacks';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  getAllCachedMetas,
  getAllCachedStageBackgrounds,
  getAllSpritesForHash,
  getActiveSpriteCacheScope,
  getCachedMeta,
  getCachedIntro,
  setCachedMeta,
  deleteCachedStageBackground,
  deleteCharacter,
  renameCachedStageBackground,
  renameCharacter,
  setCharacterCatchphrase,
  type CachedIntro,
  type CachedMeta,
  type CachedSprite,
  type CachedStageBackground,
} from '../../services/SpriteCache.ts';
import {
  rebuildCharacter,
  retryAnimation,
  retryCrouchView,
  retrySideView,
  retryUprightView,
  upgradeFighter,
  SPRITE_PROCESSING_VERSION,
} from '../../services/CharacterPipeline.ts';
import { clearDebugLog, debugWarn } from '../../services/DebugLog.ts';
import { exportAnimationGif } from '../../services/GifExportService.ts';
import { AnimationGrid } from '../components/AnimationGrid.tsx';
import { Button } from '../components/Button.tsx';
import { TierBadge } from '../components/TierBadge.tsx';
import { Modal, ConfirmDialog } from '../components/Modal.tsx';
import { GalleryFighterList } from '../components/GalleryFighterList.tsx';
import { GalleryStageList } from '../components/GalleryStageList.tsx';
import { OPTIONAL_CROUCH_SOURCE_MESSAGE, SourceViewsPanel } from '../components/SourceViewsPanel.tsx';
import { SpritePreviewSurface } from '../components/SpritePreviewSurface.tsx';
import { DebugFeed } from '../components/DebugFeed.tsx';
import {
  animLabel,
  defaultSourceForMeta,
  getSourceBlob,
  tierLabel,
  type PreviewSelection,
  type PreviewSpriteLike,
  type SourceKey,
} from '../shared/fighterPreview.ts';
import {
  ensureGalleryArcadeFighterReady,
  findCachedArcadeMeta,
} from '../shared/galleryArcadeRoster.ts';
import {
  arcadeRosterFighterIds,
  galleryFighterIndexForSelection,
  isGlobalRosterMeta,
  markArcadeManagedMetas,
} from '../shared/arcadeRosterIdentity.ts';
import { visibleGalleryMetasForJobs } from '../shared/galleryVisibility.ts';
import {
  buildGalleryStageEntries,
  clampGalleryStageIndex,
} from '../shared/galleryStages.ts';
import {
  loadGalleryCacheSnapshot,
  withGalleryTimeout,
} from '../shared/galleryLoad.ts';
import {
  activeGalleryRecoveryJobs,
  recoverableFighterGenerationIds,
  resumableGalleryRecoveryJobs,
} from '../shared/galleryRecovery.ts';
import { useObjectUrl } from '../shared/useObjectUrl.ts';
import { downloadBlob } from '../shared/downloadBlob.ts';
import { shareCommunityFighter } from '../shared/communityShare.ts';
import {
  CloudFirstRenameCacheError,
  renameFighterCloudFirst,
} from '../shared/cloudFirstRename.ts';
import { deleteFighterCacheAfterCloudConfirmation } from '../shared/cloudFirstDelete.ts';
import {
  arcadeFighterPhotoHash,
  deleteCloudFighter,
  downloadArcadeFighterToLocal,
  downloadArcadeSpriteHighDensityToLocal,
  downloadCloudFighterToLocal,
  formatCloudRosterSyncStatus,
  getCloudFighter,
  listArcadeFighters,
  renameCloudFighter,
  updateCloudFighterCatchphrase,
  setCloudFighterAccess,
  syncCloudFightersToLocal,
  syncFighterToCloud,
  type CloudFighter,
} from '../../services/CloudFighters.ts';
import { animationRetryQuote } from '../shared/generationRetry.ts';
import { isStageVisibleToActiveCrew, syncCrewStageToLocal } from '../../services/CrewStages.ts';
import {
  QUALITY_TIERS,
  offeredQualityTier,
  qualityTierRank,
  SOURCE_RETRY_CREDIT_COST,
  type GenerationBillingOperation,
  type QualityTier,
} from '../../services/QualityTiers.ts';
import { authorizeGeneration, finishGenerationPurchase } from '../../services/Billing.ts';
import {
  captureApiRequestContext,
  runWithProviderSession,
  type ApiRequestContext,
} from '../../services/ApiClient.ts';
import { checkoutStatusMessage, consumeCheckoutStatus } from '../shared/checkoutStatus.ts';
import { GenerationConsent } from '../components/LegalConsent.tsx';
import { VideoGenerationReviewGate } from '../components/VideoGenerationReviewGate.tsx';
import { currentGenerationLegalAttestation } from '../legal.ts';
import {
  listGenerationJobs,
  startGenerationJob,
  assertGenerationRendererAcknowledged,
  waitForGenerationJob,
  type GenerationJob,
} from '../../services/GenerationJobs.ts';
import type { AuthStatus } from '../authState.ts';
import {
  assertCreationFlowAcknowledged,
  creationFlowForResume,
  isVideoReviewOrRestartJob,
} from '../shared/creationFlow.ts';

function formatDate(value: number): string {
  return new Date(value).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function getPrimaryIntroBlob(intro: CachedIntro | null): Blob | null {
  return intro?.variants[0]?.videoBlob ?? null;
}

interface GalleryPageProps {
  authStatus: AuthStatus;
  authSessionKey: string;
  onBack: () => void;
  onCreateFighter: () => void;
  onCreateStage: () => void;
  activeCrew?: { id: string; name: string } | null;
  onOpenCrew?: () => void;
  onNavigateLegal?: (route: '/legal' | '/privacy' | '/terms' | '/refunds') => void;
  /** Start a match as this fighter. Absent: no play buttons. */
  onPlayFighter?: (photoHash: string, mode: 'aura' | 'fight') => void;
}

/** Show the fighter moving first; the uploaded photo stays one tap away. */
function initialGallerySelection(meta: CachedMeta): PreviewSelection {
  return meta.animationsReady.includes('idle')
    ? { kind: 'animation', animationName: 'idle' }
    : { kind: 'source', source: defaultSourceForMeta(meta) };
}

type RetryTarget = { kind: 'source'; key: SourceKey } | { kind: 'animation'; name: string };

interface PendingFighterSync {
  fighterId: string;
  jobId: string;
}

function retryTargetForJob(job: GenerationJob): RetryTarget | null {
  if (job.operation === 'fighter_retry_animation' && job.targetKind === 'animation' && job.targetName) {
    return { kind: 'animation', name: job.targetName };
  }
  if (
    job.operation === 'fighter_retry_source' &&
    job.targetKind === 'source' &&
    (job.targetName === 'side' || job.targetName === 'upright' || job.targetName === 'crouch')
  ) {
    return { kind: 'source', key: job.targetName };
  }
  return null;
}

export function GalleryPage({
  authStatus,
  authSessionKey,
  onBack,
  onCreateFighter,
  onCreateStage,
  activeCrew = null,
  onOpenCrew,
  onNavigateLegal,
  onPlayFighter,
}: GalleryPageProps) {
  const [activeTab, setActiveTab] = useState<'characters' | 'stages'>(() => (
    new URLSearchParams(window.location.search).get('tab') === 'stages' ? 'stages' : 'characters'
  ));
  const [metas, setMetas] = useState<CachedMeta[]>([]);
  const [arcadeFighters, setArcadeFighters] = useState<CloudFighter[]>([]);
  const [arcadeState, setArcadeState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [cloudSyncPending, setCloudSyncPending] = useState(true);
  const [loadingArcadeId, setLoadingArcadeId] = useState<string | null>(null);
  const [stages, setStages] = useState<CachedStageBackground[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [currentStageIndex, setCurrentStageIndex] = useState(0);
  const [sprites, setSprites] = useState<CachedSprite[]>([]);
  const [intro, setIntro] = useState<CachedIntro | null>(null);
  const [selection, setSelection] = useState<PreviewSelection>({ kind: 'source', source: 'original' });
  const [status, setStatus] = useState<string>('Loading fighters...');
  const [busy, setBusy] = useState(false);
  const [retryingTarget, setRetryingTarget] = useState<RetryTarget | null>(null);
  const [legalAccepted, setLegalAccepted] = useState(false);
  const [pendingUpgradeTier, setPendingUpgradeTier] = useState<QualityTier | null>(null);
  const [publishConfirmOpen, setPublishConfirmOpen] = useState(false);
  const [confirmRequest, setConfirmRequest] = useState<{
    title: string;
    body: string;
    confirmLabel: string;
    variant?: 'primary' | 'danger';
    onConfirm: () => void;
  } | null>(null);
  const [renameRequest, setRenameRequest] = useState<{ kind: 'fighter' | 'stage' | 'catchphrase'; current: string } | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [shareLinkUrl, setShareLinkUrl] = useState<string | null>(null);
  const [shareLinkError, setShareLinkError] = useState<string | null>(null);
  const generationJobAbortRef = useRef<AbortController | null>(null);
  const recoveryJobAbortRefs = useRef(new Map<string, AbortController>());
  const assetLoadRequestRef = useRef(0);
  const selectedPhotoHashRef = useRef<string | null>(null);
  const hqPreviewRequestsRef = useRef(new Set<string>());
  const checkedArcadeFighterIdsRef = useRef(new Set<string>());
  const [recoveryJobs, setRecoveryJobs] = useState<GenerationJob[]>([]);
  const [recoveryRetryingTargets, setRecoveryRetryingTargets] = useState<Record<string, RetryTarget>>({});
  const [resumableJobs, setResumableJobs] = useState<GenerationJob[]>([]);
  const [videoReviewJobs, setVideoReviewJobs] = useState<GenerationJob[]>([]);
  const [pendingFighterSyncs, setPendingFighterSyncs] = useState<PendingFighterSync[]>([]);

  const meta = metas[currentIndex] ?? null;
  const globalFighterIds = useMemo(
    () => arcadeRosterFighterIds(metas, arcadeFighters),
    [arcadeFighters, metas],
  );
  const isArcadeFighter = isGlobalRosterMeta(meta, globalFighterIds);
  const ownerActionsReady = !isArcadeFighter && !cloudSyncPending;
  const sharedWithActiveCrew = Boolean(
    meta?.cloudAccessScope === 'crew'
    && activeCrew
    && meta.cloudAccessCrewIds?.includes(activeCrew.id),
  );
  const fighterAccessLabel = meta?.cloudAccessScope === 'community' || meta?.cloudPublic
    ? 'Community'
    : meta?.cloudAccessScope === 'crew'
      ? sharedWithActiveCrew ? activeCrew?.name ?? 'Crew' : 'Crew'
      : 'Crew setup needed';
  const currentRecoveryJobBusy = Boolean(
    meta?.cloudFighterId && recoveryJobs.some((job) => job.fighterId === meta.cloudFighterId),
  );
  const currentFighterBusy = busy || currentRecoveryJobBusy;
  const galleryGenerationJobs = useMemo(() => [
    ...recoveryJobs,
    ...videoReviewJobs,
    ...resumableJobs,
  ], [recoveryJobs, resumableJobs, videoReviewJobs]);
  const pendingUpgrade = QUALITY_TIERS.find((tier) => tier.id === pendingUpgradeTier) ?? null;

  const reconcileCurrentFighterIndex = (fighters: CachedMeta[]) => {
    setCurrentIndex((current) => {
      const selectedPhotoHash = selectedPhotoHashRef.current;
      const nextIndex = galleryFighterIndexForSelection(fighters, selectedPhotoHash, current);
      if (!selectedPhotoHash) {
        selectedPhotoHashRef.current = fighters[nextIndex]?.photoHash ?? null;
      }
      return nextIndex;
    });
  };

  useEffect(() => () => {
    generationJobAbortRef.current?.abort();
    generationJobAbortRef.current = null;
    for (const controller of recoveryJobAbortRefs.current.values()) controller.abort();
    recoveryJobAbortRefs.current.clear();
  }, []);

  useEffect(() => {
    const apiContext = captureApiRequestContext();
    const ownerScope = getActiveSpriteCacheScope();
    let cancelled = false;
    for (const controller of recoveryJobAbortRefs.current.values()) controller.abort();
    recoveryJobAbortRefs.current.clear();
    setRecoveryJobs([]);
    setRecoveryRetryingTargets({});
    setResumableJobs([]);
    setVideoReviewJobs([]);
    setPendingFighterSyncs([]);
    setPendingUpgradeTier(null);
    setPublishConfirmOpen(false);
    setConfirmRequest(null);
    setRenameRequest(null);
    setShareLinkUrl(null);
    setShareLinkError(null);
    selectedPhotoHashRef.current = null;
    checkedArcadeFighterIdsRef.current.clear();
    setMetas([]);
    setStages([]);
    setSprites([]);
    setIntro(null);
    setArcadeFighters([]);
    setArcadeState('loading');
    setCloudSyncPending(true);

    const arcadeRequest = listArcadeFighters()
      .then((fighters) => ({ fighters, failed: false }))
      .catch((err: any) => {
        debugWarn('[Gallery] Global roster unavailable:', err?.message ?? err);
        return { fighters: [] as CloudFighter[], failed: true };
      });
    void arcadeRequest.then(({ fighters, failed }) => {
      if (cancelled) return;
      setArcadeFighters(fighters);
      setArcadeState(failed ? 'unavailable' : 'ready');
    });

    const generationJobsRequest: Promise<PromiseSettledResult<GenerationJob[]>> = (
      authStatus === 'signed-in' ? listGenerationJobs(apiContext) : Promise.resolve([])
    ).then(
      (value) => ({ status: 'fulfilled' as const, value }),
      (reason) => ({ status: 'rejected' as const, reason }),
    );

    const load = async () => {
      const checkoutStatus = consumeCheckoutStatus(authSessionKey);
      const checkoutMessage = checkoutStatus ? checkoutStatusMessage(checkoutStatus) : null;
      let cloudImported = 0;
      let cloudUpdated = 0;
      let cloudDrafts = 0;
      let cloudFailed = 0;
      let activeCloudJobs: GenerationJob[] = [];
      let resumableCloudJobs: GenerationJob[] = [];
      let reviewCloudJobs: GenerationJob[] = [];
      let generationJobs: GenerationJob[] = [];
      let cloudSyncUnavailable = false;
      let crewStageSyncUnavailable = false;
      let generationJobsUnavailable = false;
      let cacheRefreshUnavailable = false;
      const [initialCache, arcadeResult] = await Promise.all([
        loadGalleryCacheSnapshot(
          () => getAllCachedMetas(ownerScope),
          () => getAllCachedStageBackgrounds(ownerScope),
        ),
        arcadeRequest,
      ]);
      if (cancelled) return;
      if (initialCache.metasError) {
        debugWarn('[Gallery] Local fighter cache unavailable:', initialCache.metasError);
      }
      if (initialCache.stagesError) {
        debugWarn('[Gallery] Local stage cache unavailable:', initialCache.stagesError);
      }

      const globalRoster = arcadeResult.fighters;
      const arcadeRosterAuthoritative = !arcadeResult.failed;
      const initiallyMarked = markArcadeManagedMetas(initialCache.metas, globalRoster);
      let all = initiallyMarked.metas;
      let allStages = initialCache.stages;
      const initialVisibleMetas = visibleGalleryMetasForJobs(
        all,
        globalRoster,
        [],
        arcadeRosterAuthoritative,
      ).sort((a, b) => b.createdAt - a.createdAt);
      const initialVisibleStages = allStages
        .filter((stage) => (
          (stage.kind === 'photo' || stage.kind === 'photo-direct')
          && isStageVisibleToActiveCrew(stage, activeCrew)
        ))
        .sort((a, b) => b.createdAt - a.createdAt);
      setMetas(initialVisibleMetas);
      setStages(initialVisibleStages);
      reconcileCurrentFighterIndex(initialVisibleMetas);
      setCurrentStageIndex((current) => clampGalleryStageIndex(current, initialVisibleStages.length));

      if (initiallyMarked.changed.length > 0) {
        try {
          await withGalleryTimeout(
            Promise.all(initiallyMarked.changed.map((item) => setCachedMeta(item, ownerScope))),
            'Global roster identity update',
          );
        } catch (err: any) {
          debugWarn('[Gallery] Global roster identity could not be persisted:', err?.message ?? err);
        }
      }

      const cloudSyncResult: PromiseSettledResult<Awaited<ReturnType<typeof syncCloudFightersToLocal>>> =
        initialCache.metasAvailable
          ? await syncCloudFightersToLocal(all, apiContext).then(
              (value) => ({ status: 'fulfilled' as const, value }),
              (reason) => ({ status: 'rejected' as const, reason }),
            )
          : {
              status: 'rejected',
              reason: new Error('Local fighter storage is unavailable'),
            };
      if (authStatus === 'signed-in' && initialCache.stagesAvailable && activeCrew) {
        try {
          await syncCrewStageToLocal(activeCrew, apiContext);
        } catch (reason) {
          crewStageSyncUnavailable = true;
          debugWarn(
            '[Gallery] Crew stage sync skipped:',
            reason instanceof Error ? reason.message : reason,
          );
        }
      }
      const generationJobsResult = await generationJobsRequest;
      if (cancelled) return;

      if (cloudSyncResult.status === 'fulfilled') {
        const cloudSync = cloudSyncResult.value;
        cloudFailed = cloudSync.failed;
        cloudDrafts = cloudSync.drafts;
        cloudImported = cloudSync.imported;
        cloudUpdated = cloudSync.updated;
      } else {
        cloudSyncUnavailable = true;
        debugWarn(
          '[Gallery] Cloud fighter sync skipped:',
          cloudSyncResult.reason instanceof Error ? cloudSyncResult.reason.message : cloudSyncResult.reason,
        );
      }
      if (generationJobsResult.status === 'fulfilled') {
        generationJobs = generationJobsResult.value;
        activeCloudJobs = activeGalleryRecoveryJobs(generationJobs);
        reviewCloudJobs = generationJobs.filter(isVideoReviewOrRestartJob);
        resumableCloudJobs = resumableGalleryRecoveryJobs(generationJobs);
      } else {
        generationJobsUnavailable = true;
        debugWarn(
          '[Gallery] Durable generation status unavailable:',
          generationJobsResult.reason instanceof Error
            ? generationJobsResult.reason.message
            : generationJobsResult.reason,
        );
      }
      if (generationJobsResult.status === 'fulfilled' && initialCache.metasAvailable) {
        const recoverableFighterIds = recoverableFighterGenerationIds([
          ...activeCloudJobs,
          ...reviewCloudJobs,
          ...resumableCloudJobs,
        ]);
        const recoveryDownloads = await Promise.allSettled(recoverableFighterIds.map(async (fighterId) => {
          const fighter = await getCloudFighter(fighterId, apiContext);
          if (!fighter?.photoHash) return;
          await downloadCloudFighterToLocal(fighter, apiContext, {
            includeArchivedVersions: false,
            includeRawAssets: false,
            allowIncomplete: true,
          });
        }));
        for (const result of recoveryDownloads) {
          if (result.status === 'rejected') {
            debugWarn(
              '[Gallery] Recoverable fighter assets unavailable:',
              result.reason instanceof Error ? result.reason.message : result.reason,
            );
          }
        }
      }
      if (cancelled) return;

      if (initialCache.metasAvailable || initialCache.stagesAvailable) {
        const refreshedCache = await loadGalleryCacheSnapshot(
          () => getAllCachedMetas(ownerScope),
          () => initialCache.stagesAvailable
            ? getAllCachedStageBackgrounds(ownerScope)
            : Promise.resolve(allStages),
        );
        if (cancelled) return;
        if (refreshedCache.metasAvailable) all = refreshedCache.metas;
        else if (initialCache.metasAvailable) cacheRefreshUnavailable = true;
        if (refreshedCache.stagesAvailable) allStages = refreshedCache.stages;
        else if (initialCache.stagesAvailable) cacheRefreshUnavailable = true;
      }

      const finallyMarked = markArcadeManagedMetas(all, globalRoster);
      all = finallyMarked.metas;
      if (finallyMarked.changed.length > 0) {
        try {
          await withGalleryTimeout(
            Promise.all(finallyMarked.changed.map((item) => setCachedMeta(item, ownerScope))),
            'Global roster identity update',
          );
        } catch (err: any) {
          debugWarn('[Gallery] Global roster identity could not be persisted:', err?.message ?? err);
        }
      }
      if (cancelled) return;
      setRecoveryJobs(activeCloudJobs);
      setResumableJobs(resumableCloudJobs);
      setVideoReviewJobs(reviewCloudJobs);
      const filtered = visibleGalleryMetasForJobs(
        all,
        globalRoster,
        generationJobs,
        arcadeRosterAuthoritative,
      )
        .sort((a, b) => b.createdAt - a.createdAt);
      const filteredStages = allStages
        .filter((stage) => (
          (stage.kind === 'photo' || stage.kind === 'photo-direct')
          && isStageVisibleToActiveCrew(stage, activeCrew)
        ))
        .sort((a, b) => b.createdAt - a.createdAt);
      setMetas(filtered);
      setStages(filteredStages);
      reconcileCurrentFighterIndex(filtered);
      setCurrentStageIndex((current) => clampGalleryStageIndex(current, filteredStages.length));
      const cloudSyncStatus = formatCloudRosterSyncStatus({
        imported: cloudImported,
        updated: cloudUpdated,
        drafts: cloudDrafts,
        failed: cloudFailed,
      });
      const cloudLoadWarning = crewStageSyncUnavailable
        ? 'Saved collection loaded; the Crew stage is temporarily unavailable'
        : generationJobsUnavailable && cloudSyncUnavailable
          ? 'Saved fighters loaded; cloud sync and generation status are temporarily unavailable'
          : generationJobsUnavailable
            ? 'Fighters loaded; cloud generation status is temporarily unavailable'
            : cloudSyncUnavailable
              ? 'Saved fighters loaded; cloud sync is temporarily unavailable'
              : null;
      const localLoadWarning = !initialCache.metasAvailable && !initialCache.stagesAvailable
        ? 'Local fighter and stage storage are temporarily unavailable'
        : !initialCache.metasAvailable
          ? 'Local fighter storage is temporarily unavailable'
          : !initialCache.stagesAvailable
            ? 'Fighters loaded; local stage storage is temporarily unavailable'
            : cacheRefreshUnavailable
              ? 'Fighters loaded; local storage refresh is temporarily unavailable'
              : null;
      const activeCloudStatus = activeCloudJobs.length > 1
        ? `${activeCloudJobs.length} cloud forges continue safely`
        : activeCloudJobs.length === 1
          ? `${tierLabel(activeCloudJobs[0].tier)} forge continues safely in the cloud (${activeCloudJobs[0].progressCurrent}/${activeCloudJobs[0].progressTotal})`
          : null;
      setStatus(
        checkoutMessage ??
        (activeCloudStatus
          ? activeCloudStatus
          : reviewCloudJobs.some((job) => job.reviewStatus === 'awaiting_review')
            ? 'A video action is paused safely for your review'
          : resumableCloudJobs.length > 0
            ? 'Paid generation work is preserved and ready to resume'
          : localLoadWarning ?? cloudLoadWarning ?? cloudSyncStatus ??
          (arcadeResult.failed
            ? 'Your archive is ready; the global roster could not be loaded'
            : filtered.length > 0 || filteredStages.length > 0 || globalRoster.length > 0
            ? 'Ready'
            : 'No fighters or stages yet')),
      );
    };
    void load().catch((err: any) => {
      if (cancelled) return;
      debugWarn('[Gallery] Roster load failed:', err?.message ?? err);
      setStatus(err?.message ? `Roster load failed: ${err.message}` : 'Roster load failed');
    }).finally(() => {
      if (!cancelled) setCloudSyncPending(false);
    });
    return () => { cancelled = true; };
  }, [activeCrew, authSessionKey, authStatus]);

  useEffect(() => {
    const requestId = ++assetLoadRequestRef.current;
    if (!meta) {
      setSprites([]);
      setIntro(null);
      return;
    }
    setSprites([]);
    setIntro(null);
    const load = async () => {
      const [nextSprites, nextIntro] = await Promise.all([
        getAllSpritesForHash(meta.photoHash),
        getCachedIntro(meta.photoHash),
      ]);
      if (assetLoadRequestRef.current !== requestId) return;
      setSprites(nextSprites);
      setIntro(nextIntro);
    };
    void load();
    return () => {
      if (assetLoadRequestRef.current === requestId) assetLoadRequestRef.current += 1;
    };
  }, [meta?.photoHash]);

  useEffect(() => {
    setLegalAccepted(false);
  }, [meta?.photoHash]);

  useEffect(() => {
    if (!meta) return;
    setSelection(initialGallerySelection(meta));
  }, [meta?.photoHash]);

  const previewSprite = useMemo<PreviewSpriteLike | null>(() => {
    if (!meta || selection.kind !== 'animation') return null;
    const cached = sprites.find((item) => item.animationName === selection.animationName);
    if (cached) {
      return {
        blob: cached.pngBlob,
        rawBlob: cached.rawPngBlob,
        animationName: cached.animationName,
        animationFormat: cached.animationFormat,
        frameWidth: cached.frameWidth,
        frameHeight: cached.frameHeight,
        frameCount: cached.frameCount,
        rawFrameWidth: cached.rawFrameWidth,
        rawFrameHeight: cached.rawFrameHeight,
        rawFrameCount: cached.rawFrameCount,
      };
    }
    const failed = meta.failedAnimationArtifacts?.[selection.animationName];
    if (!failed) return null;
    return {
      blob: failed.pngBlob,
      rawBlob: failed.rawPngBlob,
      frameWidth: failed.frameWidth,
      frameHeight: failed.frameHeight,
      frameCount: failed.frameCount,
      failed: true,
      reason: failed.reason,
    };
  }, [meta, selection, sprites]);

  useEffect(() => {
    if (!meta || !isArcadeFighter || selection.kind !== 'animation') return;
    const cached = sprites.find((item) => item.animationName === selection.animationName);
    if (!cached || cached.rawPngBlob) return;
    const fighter = arcadeFighters.find((item) => item.id === meta.cloudFighterId);
    const remote = fighter?.sprites.find((item) => item.animationName === selection.animationName);
    if (!fighter || !remote?.hqUrl) return;

    const requestKey = `${fighter.id}:${selection.animationName}`;
    if (hqPreviewRequestsRef.current.has(requestKey)) return;
    hqPreviewRequestsRef.current.add(requestKey);
    const ownerScope = getActiveSpriteCacheScope();
    const photoHash = meta.photoHash;
    const apiContext = captureApiRequestContext();
    void downloadArcadeSpriteHighDensityToLocal(fighter, selection.animationName, apiContext)
      .then(async (updated) => {
        if (!updated || getActiveSpriteCacheScope() !== ownerScope) return;
        if (selectedPhotoHashRef.current !== photoHash) return;
        setSprites(await getAllSpritesForHash(photoHash, ownerScope));
      })
      .catch((error: any) => {
        debugWarn('[Gallery] HQ Arcade preview skipped:', error?.message ?? error);
      })
      .finally(() => {
        hqPreviewRequestsRef.current.delete(requestKey);
      });
  }, [arcadeFighters, isArcadeFighter, meta, selection, sprites]);

  const previewSourceBlob = useMemo(() => {
    if (!meta || selection.kind !== 'source') return null;
    if (isArcadeFighter && selection.source === 'original') return null;
    return getSourceBlob(meta, selection.source);
  }, [isArcadeFighter, meta, selection]);

  const previewBlob = selection.kind === 'source'
    ? previewSourceBlob
    : previewSprite?.blob ?? null;
  const previewUrl = useObjectUrl(selection.kind === 'source' ? previewSourceBlob : null);
  const introUrl = useObjectUrl(getPrimaryIntroBlob(intro));
  const stageEntries = useMemo(() => buildGalleryStageEntries(stages), [stages]);
  const currentStageEntry = stageEntries[currentStageIndex] ?? null;
  const currentStage = currentStageEntry?.scope === 'owned' ? currentStageEntry.stage : null;
  const currentGlobalStage = currentStageEntry?.scope === 'global' ? currentStageEntry.theme : null;
  const ownedStagePreviewUrl = useObjectUrl(currentStage?.pngBlob ?? null);
  const stagePreviewUrl = currentGlobalStage?.assetPath ?? ownedStagePreviewUrl;
  const currentStageLabel = currentGlobalStage?.label ?? currentStage?.label ?? 'PHOTO STAGE';

  const safeName = (meta?.characterName || 'fighter').replace(/[^a-z0-9]/gi, '_');
  const selectedAnimName = selection.kind === 'animation' ? selection.animationName : null;
  const currentTier: QualityTier = meta?.qualityTier ?? 'contender';
  const auraReadiness = resolveFighterModeReadiness(sprites, 'aura', meta);
  const fightReadiness = resolveFighterModeReadiness(sprites, 'fight');
  const auraOnly = auraReadiness.kind === 'custom' && fightReadiness.kind === 'unavailable';
  const currentPackage = fightReadiness.kind === 'unavailable' && sprites.some((sprite) => sprite.animationName.startsWith('aura_'))
    ? 'aura' as const : 'complete' as const;
  const compatibilityLabel = auraOnly ? 'Aura only' : fightReadiness.kind === 'custom'
    ? auraReadiness.kind !== 'unavailable' ? 'Fight · Rush · Aura' : 'Fight · Rush'
    : 'Animations incomplete';
  const selectedAnimationRetry = animationRetryQuote(selectedAnimName, sprites, currentTier);
  const currentAnimationRetryCost = selectedAnimationRetry.credits;
  const upgradeOptions = QUALITY_TIERS.filter((item) => qualityTierRank(item.id) > qualityTierRank(currentTier));
  const resumableJob = meta?.cloudFighterId
    ? resumableJobs.find((job) => job.fighterId === meta.cloudFighterId) ?? null
    : null;
  const videoReviewJob = meta?.cloudFighterId
    ? videoReviewJobs.find((job) => job.fighterId === meta.cloudFighterId) ?? null
    : null;
  const pendingFighterSync = meta?.cloudFighterId
    ? pendingFighterSyncs.find((item) => item.fighterId === meta.cloudFighterId) ?? null
    : null;
  const hasGlobalRoster = arcadeFighters.length > 0;
  const characterEmptyMessage = hasGlobalRoster
    ? 'Choose a global fighter to load it, or forge your own challenger.'
    : status && status !== 'No fighters or stages yet'
      ? status
      : 'Upload a photo to forge your first challenger.';
  const stageStatus = status === 'No fighters or stages yet' ? 'Global stages ready' : status;

  useEffect(() => {
  }, [meta?.photoHash, selectedAnimName]);

  const refreshCurrent = async (
    preferredPhotoHash = meta?.photoHash ?? null,
    ownerScope = getActiveSpriteCacheScope(),
  ) => {
    const currentPhotoHash = preferredPhotoHash;
    if (currentPhotoHash) selectedPhotoHashRef.current = currentPhotoHash;
    assetLoadRequestRef.current += 1;
    const [all, allStages, nextSprites, nextIntro] = await Promise.all([
      getAllCachedMetas(ownerScope),
      getAllCachedStageBackgrounds(ownerScope),
      currentPhotoHash ? getAllSpritesForHash(currentPhotoHash, ownerScope) : Promise.resolve([]),
      currentPhotoHash ? getCachedIntro(currentPhotoHash, ownerScope) : Promise.resolve(null),
    ]);
    if (getActiveSpriteCacheScope() !== ownerScope) {
      throw new Error('Fighter cache session changed while loading');
    }
    assetLoadRequestRef.current += 1;
    const filtered = visibleGalleryMetasForJobs(
      all,
      arcadeFighters,
      galleryGenerationJobs,
      arcadeState === 'ready',
    )
      .sort((a, b) => b.createdAt - a.createdAt);
    const filteredStages = allStages
      .filter((stage) => (
        (stage.kind === 'photo' || stage.kind === 'photo-direct')
        && isStageVisibleToActiveCrew(stage, activeCrew)
      ))
      .sort((a, b) => b.createdAt - a.createdAt);
    setMetas(filtered);
    setStages(filteredStages);
    reconcileCurrentFighterIndex(filtered);
    setCurrentStageIndex((current) => clampGalleryStageIndex(current, filteredStages.length));
    setSprites(nextSprites);
    setIntro(nextIntro);
  };

  const selectCachedFighter = (selectedMeta: CachedMeta) => {
    const index = metas.findIndex((item) => item.photoHash === selectedMeta.photoHash);
    if (index < 0) return;
    selectedPhotoHashRef.current = selectedMeta.photoHash;
    assetLoadRequestRef.current += 1;
    setSprites([]);
    setIntro(null);
    setCurrentIndex(index);
    setSelection(initialGallerySelection(selectedMeta));
  };

  const selectArcadeFighter = async (fighter: CloudFighter) => {
    const ownerScope = getActiveSpriteCacheScope();
    const cached = findCachedArcadeMeta(metas, fighter);
    if (busy) return;
    checkedArcadeFighterIdsRef.current.add(fighter.id);
    selectedPhotoHashRef.current = arcadeFighterPhotoHash(fighter);
    if (cached) selectCachedFighter(cached);

    setBusy(true);
    setLoadingArcadeId(fighter.id);
    setStatus(cached
      ? `Checking ${fighter.name} for global roster updates...`
      : `Loading ${fighter.name} from the global roster...`);
    try {
      const apiContext = captureApiRequestContext();
      const prepared = await ensureGalleryArcadeFighterReady(fighter, {
        download: (candidate) => downloadArcadeFighterToLocal(candidate, apiContext, {
          includeHighResolutionAssets: false,
        }),
        getMeta: (hash) => getCachedMeta(hash, ownerScope),
      });
      await refreshCurrent(prepared.photoHash, ownerScope);
      setSelection({ kind: 'source', source: 'side' });
      setStatus(`${fighter.name} is ready from the global roster`);
    } catch (err: any) {
      if (getActiveSpriteCacheScope() === ownerScope) {
        try {
          await refreshCurrent(arcadeFighterPhotoHash(fighter), ownerScope);
        } catch (refreshError: any) {
          debugWarn('[Gallery] Partial global cache refresh skipped:', refreshError?.message ?? refreshError);
        }
        const detail = err?.message ? ` ${err.message}` : '';
        setStatus(`Could not load every preview for ${fighter.name}.${detail} Select the fighter to retry.`);
      }
    } finally {
      setLoadingArcadeId(null);
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!meta || arcadeState !== 'ready' || busy || loadingArcadeId) return;
    const fighter = arcadeFighters.find((candidate) => (
      findCachedArcadeMeta([meta], candidate)?.photoHash === meta.photoHash
    ));
    if (!fighter || checkedArcadeFighterIdsRef.current.has(fighter.id)) return;
    checkedArcadeFighterIdsRef.current.add(fighter.id);
    void selectArcadeFighter(fighter);
  }, [arcadeFighters, arcadeState, busy, loadingArcadeId, meta?.photoHash]);

  const rememberPendingFighterSync = (pending: PendingFighterSync) => {
    setPendingFighterSyncs((current) => [
      pending,
      ...current.filter((item) => item.fighterId !== pending.fighterId),
    ]);
  };

  const clearPendingFighterSync = (fighterId: string) => {
    setPendingFighterSyncs((current) => current.filter((item) => item.fighterId !== fighterId));
  };

  const syncCompletedCloudFighter = async (
    pending: PendingFighterSync,
    apiContext: ApiRequestContext,
    options: {
      preferredPhotoHash?: string | null;
      preserveCurrentSelection?: boolean;
    } = {},
  ): Promise<CloudFighter> => {
    rememberPendingFighterSync(pending);
    const cloud = await getCloudFighter(pending.fighterId, apiContext);
    if (!cloud?.photoHash) {
      throw new Error('Completed cloud fighter could not be loaded. No new generation was started.');
    }
    await downloadCloudFighterToLocal(cloud, apiContext);
    const refreshPhotoHash = options.preserveCurrentSelection
      ? selectedPhotoHashRef.current ?? cloud.photoHash
      : options.preferredPhotoHash ?? cloud.photoHash;
    await refreshCurrent(refreshPhotoHash);
    clearPendingFighterSync(pending.fighterId);
    return cloud;
  };

  const monitorCloudGenerationJob = async (
    initial: GenerationJob,
    apiContext: ApiRequestContext,
    signal: AbortSignal,
    options: {
      onTargetChange?: (target: RetryTarget | null) => void;
      selectCompletedFighter?: boolean;
    } = {},
  ): Promise<GenerationJob> => {
    const setTarget = options.onTargetChange ?? setRetryingTarget;
    const target = retryTargetForJob(initial);
    setTarget(target);
    const completed = await waitForGenerationJob(initial.id, {
      context: apiContext,
      signal,
      onUpdate: (next) => {
        const nextTarget = retryTargetForJob(next);
        setTarget(nextTarget);
        const label = nextTarget?.kind === 'animation'
          ? animLabel(nextTarget.name)
          : nextTarget?.kind === 'source'
            ? `${nextTarget.key} source`
            : tierLabel(next.tier);
        setStatus(`${label} continues safely in the cloud (${next.progressCurrent}/${next.progressTotal})`);
      },
      onConnectionIssue: () => {
        setStatus('Connection lost. The cloud job is still running; reconnecting...');
      },
    });
    if (completed.status !== 'succeeded') {
      if (completed.creationFlow === 'video' && completed.fullRunRestartRequired) {
        setVideoReviewJobs((current) => [
          completed,
          ...current.filter((job) => job.fighterId !== completed.fighterId),
        ]);
        setResumableJobs((current) => (
          current.filter((job) => job.artifactRunId !== completed.artifactRunId)
        ));
        setStatus('This older creation option has ended. Your saved versions remain in the gallery.');
        return completed;
      }
      if (completed.resumable) {
        setResumableJobs((current) => [
          completed,
          ...current.filter((job) => job.artifactRunId !== completed.artifactRunId),
        ]);
      }
      throw new Error(completed.errorMessage ?? 'Generation stopped; review the job details or contact support.');
    }
    if (completed.creationFlow === 'video' && completed.reviewStatus === 'awaiting_review') {
      setVideoReviewJobs((current) => [
        completed,
        ...current.filter((job) => job.fighterId !== completed.fighterId),
      ]);
      setResumableJobs((current) => (
        current.filter((job) => job.artifactRunId !== completed.artifactRunId)
      ));
      setStatus(`${animLabel(completed.targetName ?? 'video')} is paused safely for review`);
      return completed;
    }
    setResumableJobs((current) => (
      current.filter((job) => job.artifactRunId !== completed.artifactRunId)
    ));
    await syncCompletedCloudFighter({
      fighterId: completed.fighterId,
      jobId: completed.id,
    }, apiContext, {
      preserveCurrentSelection: options.selectCompletedFighter === false,
    });
    return completed;
  };

  useEffect(() => {
    const activeIds = new Set(recoveryJobs.map((job) => job.id));
    for (const [jobId, controller] of recoveryJobAbortRefs.current) {
      if (activeIds.has(jobId)) continue;
      controller.abort();
      recoveryJobAbortRefs.current.delete(jobId);
    }

    for (const recoveryJob of recoveryJobs) {
      if (recoveryJobAbortRefs.current.has(recoveryJob.id)) continue;
      const apiContext = captureApiRequestContext();
      const controller = new AbortController();
      recoveryJobAbortRefs.current.set(recoveryJob.id, controller);
      const setRecoveryTarget = (target: RetryTarget | null) => {
        if (recoveryJobAbortRefs.current.get(recoveryJob.id) !== controller) return;
        setRecoveryRetryingTargets((current) => {
          const next = { ...current };
          if (target) next[recoveryJob.fighterId] = target;
          else delete next[recoveryJob.fighterId];
          return next;
        });
      };

      void monitorCloudGenerationJob(recoveryJob, apiContext, controller.signal, {
        onTargetChange: setRecoveryTarget,
        selectCompletedFighter: false,
      })
        .then((completed) => {
          if (recoveryJobAbortRefs.current.get(recoveryJob.id) !== controller) return;
          setStatus(
            completed.creationFlow === 'video' && completed.fullRunRestartRequired
              ? 'This older creation option has ended. Your saved versions remain in the gallery.'
              : completed.creationFlow === 'video' && completed.reviewStatus === 'awaiting_review'
              ? 'A video action is paused safely for your review'
              : completed.targetName ? 'Done and synced' : `${tierLabel(completed.tier)} cloud forge synced`,
          );
        })
        .catch((err: any) => {
          if (
            recoveryJobAbortRefs.current.get(recoveryJob.id) === controller &&
            !(err instanceof DOMException && err.name === 'AbortError')
          ) {
            setStatus(err?.message ? `Cloud generation failed: ${err.message}` : 'Cloud generation failed');
          }
        })
        .finally(() => {
          if (recoveryJobAbortRefs.current.get(recoveryJob.id) !== controller) return;
          setRecoveryTarget(null);
          recoveryJobAbortRefs.current.delete(recoveryJob.id);
          setRecoveryJobs((current) => current.filter((job) => job.id !== recoveryJob.id));
        });
    }
  }, [recoveryJobs]);

  const resumeCloudGeneration = async (failedJob: GenerationJob) => {
    if (cloudSyncPending) return;
    if (!legalAccepted) {
      setStatus('Accept the generation terms to resume preserved work');
      return;
    }
    clearDebugLog();
    setBusy(true);
    setStatus(`Restoring ${failedJob.preservedArtifactCount} completed stages without charging credits...`);
    const apiContext = captureApiRequestContext();
    let purchaseId: string | undefined;
    let backendOwnsPurchase = false;
    try {
      const creationFlow = creationFlowForResume(failedJob.creationFlow);
      const authorization = await authorizeGeneration(
        failedJob.tier,
        failedJob.operation,
        failedJob.fighterId,
        null,
        currentGenerationLegalAttestation(),
        apiContext,
        failedJob.id,
        creationFlow,
        { creationPackage: failedJob.creationPackage, expansion: failedJob.expansion, rendererVersion: failedJob.rendererVersion ?? 'legacy-v1' },
      );
      if (
        !authorization.authorized ||
        authorization.mode !== 'continuation' ||
        !authorization.purchaseId ||
        !authorization.providerSessionId
      ) {
        throw new Error(authorization.error ?? 'Preserved generation could not be resumed');
      }
      purchaseId = authorization.purchaseId;
      assertCreationFlowAcknowledged(creationFlow, authorization.creationFlow);
      assertGenerationRendererAcknowledged(failedJob.rendererVersion ?? 'legacy-v1', authorization.rendererVersion);
      const job = await startGenerationJob({
        fighterId: failedJob.fighterId,
        purchaseId: authorization.purchaseId,
        providerSessionId: authorization.providerSessionId,
        creationFlow,
        rendererVersion: failedJob.rendererVersion ?? 'legacy-v1',
        creationPackage: failedJob.creationPackage,
        expansion: failedJob.expansion,
        targetKind: failedJob.targetKind ?? undefined,
        targetName: failedJob.targetName ?? undefined,
      }, apiContext);
      backendOwnsPurchase = true;
      const controller = new AbortController();
      generationJobAbortRef.current?.abort();
      generationJobAbortRef.current = controller;
      const completed = await monitorCloudGenerationJob(job, apiContext, controller.signal);
      setStatus(completed.targetName ? 'Done and synced' : `${tierLabel(completed.tier)} upgrade synced`);
    } catch (err: any) {
      if (purchaseId && !backendOwnsPurchase) {
        try {
          await finishGenerationPurchase(purchaseId, false, failedJob.fighterId, apiContext);
        } catch (releaseErr: any) {
          debugWarn('[Billing] Failed to release resume authorization:', releaseErr?.message ?? releaseErr);
        }
      }
      setStatus(err?.message ? `Resume failed: ${err.message}` : 'Resume failed');
    } finally {
      setBusy(false);
      setRetryingTarget(null);
    }
  };

  const continueApprovedVideoJob = async (approvedJob: GenerationJob) => {
    if (cloudSyncPending) return;
    if (!legalAccepted) {
      setStatus('Accept the generation terms to continue the video flow');
      return;
    }
    setBusy(true);
    setStatus('Preparing the next video action without charging more credits...');
    const apiContext = captureApiRequestContext();
    let purchaseId: string | undefined;
    let backendOwnsPurchase = false;
    try {
      const authorization = await authorizeGeneration(
        approvedJob.tier,
        approvedJob.operation,
        approvedJob.fighterId,
        null,
        currentGenerationLegalAttestation(),
        apiContext,
        approvedJob.id,
        'video',
      );
      if (
        !authorization.authorized || authorization.mode !== 'continuation' ||
        !authorization.purchaseId || !authorization.providerSessionId
      ) {
        throw new Error(authorization.error ?? 'The next video action could not be authorized');
      }
      purchaseId = authorization.purchaseId;
      assertCreationFlowAcknowledged('video', authorization.creationFlow);
      const nextJob = await startGenerationJob({
        fighterId: approvedJob.fighterId,
        purchaseId: authorization.purchaseId,
        providerSessionId: authorization.providerSessionId,
        creationFlow: 'video',
      }, apiContext);
      backendOwnsPurchase = true;
      setVideoReviewJobs((current) => current.filter((job) => job.id !== approvedJob.id));
      const controller = new AbortController();
      generationJobAbortRef.current?.abort();
      generationJobAbortRef.current = controller;
      await monitorCloudGenerationJob(nextJob, apiContext, controller.signal);
    } catch (cause) {
      if (purchaseId && !backendOwnsPurchase) {
        try {
          await finishGenerationPurchase(purchaseId, false, approvedJob.fighterId, apiContext);
        } catch (settlementError: any) {
          debugWarn(
            '[Billing] Video continuation could not be released:',
            settlementError?.message ?? settlementError,
          );
        }
      }
      setStatus(cause instanceof Error ? `Video continuation failed: ${cause.message}` : 'Video continuation failed');
    } finally {
      setBusy(false);
      setRetryingTarget(null);
    }
  };

  const finishApprovedVideoFighter = async (approvedJob: GenerationJob) => {
    if (cloudSyncPending) return;
    setBusy(true);
    setStatus('All video actions approved. Syncing your fighter...');
    const apiContext = captureApiRequestContext();
    try {
      await syncCompletedCloudFighter({
        fighterId: approvedJob.fighterId,
        jobId: approvedJob.id,
      }, apiContext);
      setVideoReviewJobs((current) => current.filter((job) => job.fighterId !== approvedJob.fighterId));
      setStatus('All video actions approved and synced');
    } catch (cause) {
      setStatus(cause instanceof Error ? `Approved fighter sync failed: ${cause.message}` : 'Approved fighter sync failed');
      throw cause;
    } finally {
      setBusy(false);
    }
  };

  const retryPendingFighterSync = async (pending: PendingFighterSync) => {
    if (busy) return;
    setBusy(true);
    setStatus('Generation is complete. Downloading this fighter to the device...');
    try {
      await syncCompletedCloudFighter(
        pending,
        captureApiRequestContext(),
        { preferredPhotoHash: meta?.photoHash ?? null },
      );
      setVideoReviewJobs((current) => current.filter((job) => job.fighterId !== pending.fighterId));
      setStatus('Fighter synced to this device');
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : 'Fighter download failed';
      setStatus(`Fighter sync failed: ${detail}`);
    } finally {
      setBusy(false);
    }
  };

  const runRetry = (
    action: (context: ApiRequestContext) => Promise<void>,
    nextStatus: string,
    target: RetryTarget,
    operation: GenerationBillingOperation,
    creditCost: number,
    retryTier: QualityTier = currentTier,
  ) => {
    if (!meta || !ownerActionsReady) return;
    if (!legalAccepted) {
      setStatus('Accept the generation terms to continue');
      return;
    }
    const retryLabel = target.kind === 'animation' ? animLabel(target.name) : `${target.key} source`;
    const creditLabel = creditCost === 1 ? 'credit' : 'credits';
    setConfirmRequest({
      title: `Regenerate ${retryLabel}`,
      body: `Regenerate ${retryLabel} for ${creditCost} ${creditLabel}? Existing versions will be kept.`,
      confirmLabel: `Regenerate · ${creditCost} ${creditLabel}`,
      variant: 'primary',
      onConfirm: () => {
        setConfirmRequest(null);
        void executeRetry(action, nextStatus, target, operation, retryTier, creditCost);
      },
    });
  };

  const executeRetry = async (
    action: (context: ApiRequestContext) => Promise<void>,
    nextStatus: string,
    target: RetryTarget,
    operation: GenerationBillingOperation,
    retryTier: QualityTier,
    expectedCredits: number,
  ) => {
    if (!meta || !ownerActionsReady) return;
    const targetSprite = target.kind === 'animation'
      ? sprites.find(sprite => sprite.animationName === target.name && sprite.qualityTier === retryTier) : undefined;
    const rendererSprite = targetSprite ?? (target.kind === 'animation'
      ? sprites.find(sprite => sprite.qualityTier === retryTier && sprite.animationFormat === 'template-atlas-v1')
      : undefined);
    const rendererVersion = rendererSprite ? rendererForSprite(rendererSprite) : 'legacy-v1';
    const retryPackage = rendererVersion !== 'legacy-v1' ? 'complete'
      : target.kind === 'animation' && target.name.startsWith('aura_') ? 'aura' : currentPackage;
    clearDebugLog();
    setBusy(true);
    setRetryingTarget(target);
    setStatus(nextStatus);
    let purchaseId: string | undefined;
    let purchaseCommitted = false;
    let backendOwnsPurchase = false;
    let generatedLocally = false;
    const apiContext = captureApiRequestContext();
    try {
      let fighterId = meta.cloudFighterId ?? null;
      if (authStatus === 'signed-in' && !fighterId) {
        const sync = await syncFighterToCloud(meta, sprites, intro, apiContext);
        if (sync.status !== 'synced' || !sync.fighterId) {
          throw new Error(sync.message ?? 'Sync this fighter before retrying');
        }
        fighterId = sync.fighterId;
      }
      const authorization = await authorizeGeneration(
        retryTier,
        operation,
        fighterId,
        null,
        currentGenerationLegalAttestation(),
        apiContext,
        null,
        'original',
        { creationPackage: retryPackage, expectedCredits, rendererVersion },
      );
      if (!authorization.authorized) {
        throw new Error(authorization.error ?? 'Generation not authorized');
      }
      purchaseId = authorization.purchaseId;
      assertCreationFlowAcknowledged('original', authorization.creationFlow);
      assertGenerationRendererAcknowledged(rendererVersion, authorization.rendererVersion);
      if (
        authStatus === 'signed-in' &&
        fighterId &&
        authorization.purchaseId &&
        authorization.providerSessionId
      ) {
        const job = await startGenerationJob({
          fighterId,
          purchaseId: authorization.purchaseId,
          providerSessionId: authorization.providerSessionId,
          creationFlow: 'original',
          rendererVersion,
          creationPackage: retryPackage,
          targetKind: target.kind,
          targetName: target.kind === 'animation' ? target.name : target.key,
        }, apiContext);
        backendOwnsPurchase = true;
        const controller = new AbortController();
        generationJobAbortRef.current?.abort();
        generationJobAbortRef.current = controller;
        const completed = await monitorCloudGenerationJob(job, apiContext, controller.signal);
        setStatus(
          completed.creationFlow === 'video' && completed.reviewStatus === 'awaiting_review'
            ? 'A video action is paused safely for your review'
            : 'Done and synced',
        );
        return;
      }
      if (rendererVersion !== 'legacy-v1') {
        throw new Error('The server did not provide a durable template repair session. No local fallback was started.');
      }
      await runWithProviderSession(authorization.providerSessionId, action, apiContext);
      generatedLocally = true;
      await finishGenerationPurchase(purchaseId, true, meta.cloudFighterId ?? null, apiContext);
      purchaseCommitted = true;
      const [updatedMeta, updatedSprites] = await Promise.all([
        getCachedMeta(meta.photoHash),
        getAllSpritesForHash(meta.photoHash),
      ]);
      if (!updatedMeta) throw new Error('Regenerated fighter could not be reloaded');
      const sync = await syncFighterToCloud(updatedMeta, updatedSprites, intro, apiContext);
      if (sync.status !== 'synced') {
        throw new Error(sync.message ?? 'cloud sync did not complete');
      }
      await refreshCurrent();
      setStatus('Done and synced');
    } catch (err: any) {
      if (purchaseId && !purchaseCommitted && !backendOwnsPurchase) {
        try {
          await finishGenerationPurchase(purchaseId, false, meta?.cloudFighterId ?? null, apiContext);
        } catch (releaseErr: any) {
          debugWarn('[Billing] Failed to release retry purchase:', releaseErr?.message ?? releaseErr);
        }
      }
      await refreshCurrent();
      const detail = err?.message ? String(err.message) : 'unknown error';
      setStatus(generatedLocally
        ? `Generated locally; cloud sync failed: ${detail}`
        : `Failed: ${detail}`);
    } finally {
      setBusy(false);
      setRetryingTarget(null);
    }
  };

  const currentRecoveryRetryingTarget = meta?.cloudFighterId
    ? recoveryRetryingTargets[meta.cloudFighterId] ?? null
    : null;
  const visibleRetryingTarget = currentRecoveryJobBusy ? currentRecoveryRetryingTarget : retryingTarget;
  const retryingAnim = visibleRetryingTarget?.kind === 'animation' ? visibleRetryingTarget.name : null;
  const retryingSource = visibleRetryingTarget?.kind === 'source' ? visibleRetryingTarget.key : null;
  const currentFighterActionBusy = currentFighterBusy || Boolean(pendingFighterSync);

  const hasOutdatedSprites = sprites.some((sprite) => (sprite.processingVersion ?? 0) < SPRITE_PROCESSING_VERSION);
  const hasTemplateAtlases = sprites.some((sprite) => sprite.animationFormat === 'template-atlas-v1');
  const crouchSourceOptional = sprites.length > 0 && sprites.every((sprite) => sprite.animationFormat === 'template-atlas-v1');

  const renameFighter = () => {
    if (!meta || !ownerActionsReady) return;
    setRenameDraft(meta.characterName);
    setRenameRequest({ kind: 'fighter', current: meta.characterName });
  };

  const editCatchphrase = () => {
    if (!meta || !ownerActionsReady) return;
    setRenameDraft(meta.catchphrase ?? '');
    setRenameRequest({ kind: 'catchphrase', current: meta.catchphrase ?? '' });
  };

  const executeEditCatchphrase = async (next: string) => {
    if (!meta || !ownerActionsReady) return;
    const catchphrase = next.trim() || null;
    if (catchphrase === (meta.catchphrase ?? null)) return;
    setBusy(true);
    setStatus('Saving catchphrase...');
    try {
      if (meta.cloudFighterId) {
        await updateCloudFighterCatchphrase(meta.cloudFighterId, catchphrase, captureApiRequestContext());
      }
      await setCharacterCatchphrase(meta.photoHash, catchphrase);
      await refreshCurrent();
      setStatus(catchphrase ? 'Catchphrase saved' : 'Catchphrase cleared');
    } catch (err: any) {
      setStatus(err?.message ? `Catchphrase not saved: ${err.message}` : 'Catchphrase not saved');
    } finally {
      setBusy(false);
    }
  };

  const executeRenameFighter = async (nextName: string) => {
    if (!meta || !ownerActionsReady) return;
    if (!nextName.trim() || nextName.trim() === meta.characterName) return;
    const trimmedName = nextName.trim();
    setBusy(true);
    setStatus('Renaming...');
    const apiContext = captureApiRequestContext();
    try {
      await renameFighterCloudFirst(meta, trimmedName, {
        renameCloud: (fighterId, name) => renameCloudFighter(fighterId, name, apiContext),
        renameCache: (photoHash, name) => renameCharacter(photoHash, name),
      });
      await refreshCurrent();
      setStatus('Fighter renamed');
    } catch (err: any) {
      setStatus(err instanceof CloudFirstRenameCacheError
        ? 'Fighter renamed in cloud. The preview cache will refresh when Gallery reloads.'
        : err?.message ? `Rename failed: ${err.message}` : 'Rename failed');
    } finally {
      setBusy(false);
    }
  };

  const deleteFighter = () => {
    if (!meta || !ownerActionsReady) return;
    setConfirmRequest({
      title: `Delete ${meta.characterName}`,
      body: `Delete "${meta.characterName}"? This wipes sprites, intro video, and metadata. Cannot be undone.`,
      confirmLabel: 'Delete Fighter',
      variant: 'danger',
      onConfirm: () => {
        setConfirmRequest(null);
        void executeDeleteFighter();
      },
    });
  };

  const executeDeleteFighter = async () => {
    if (!meta || !ownerActionsReady) return;
    const removedHash = meta.photoHash;
    setBusy(true);
    setStatus(`Deleting ${meta.characterName}...`);
    const apiContext = captureApiRequestContext();
    try {
      let confirmedCloudDelete: Awaited<ReturnType<typeof deleteCloudFighter>> | null = null;
      if (meta.cloudFighterId) {
        const cloudDelete = await deleteCloudFighter(meta.cloudFighterId, apiContext);
        confirmedCloudDelete = cloudDelete;
      }
      await deleteFighterCacheAfterCloudConfirmation(
        removedHash,
        confirmedCloudDelete,
        deleteCharacter,
      );
      const nextMetas = metas.filter((item) => item.photoHash !== removedHash);
      setMetas(nextMetas);
      const nextIndex = Math.min(currentIndex, Math.max(0, nextMetas.length - 1));
      selectedPhotoHashRef.current = nextMetas[nextIndex]?.photoHash ?? null;
      setCurrentIndex(nextIndex);
      setSprites([]);
      setIntro(null);
      setSelection({ kind: 'source', source: 'original' });
      setStatus(nextMetas.length > 0 ? 'Fighter deleted' : 'No fighters left');
    } catch (err: any) {
      setStatus(err?.message ? `Delete failed: ${err.message}` : 'Delete failed');
    } finally {
      setBusy(false);
    }
  };

  const rebuildHd = () => {
    if (!meta || !ownerActionsReady || hasTemplateAtlases) return;
    setConfirmRequest({
      title: 'Rebuild HD',
      body: `Rebuild all sprites for "${meta.characterName}" at HD resolution for free? Animations without a cached raw blob will be skipped.`,
      confirmLabel: 'Rebuild HD · Free',
      variant: 'primary',
      onConfirm: () => {
        setConfirmRequest(null);
        void executeRebuildHd();
      },
    });
  };

  const executeRebuildHd = async () => {
    if (!meta || !ownerActionsReady || hasTemplateAtlases) return;
    clearDebugLog();
    setBusy(true);
    setStatus('Rebuilding at HD...');
    try {
      await rebuildCharacter(meta.photoHash, (progress) => {
        if (progress.stage === 'generating_sprites') {
          setStatus(`Rebuilding ${progress.animation} (${progress.current}/${progress.total})...`);
          setRetryingTarget({ kind: 'animation', name: progress.animation });
        } else if (progress.stage === 'sprite_ready') {
          setRetryingTarget(null);
        }
      });
      await refreshCurrent();
      setStatus('HD rebuild complete');
    } catch (err: any) {
      await refreshCurrent();
      setStatus(err?.message ? `Rebuild failed: ${err.message}` : 'Rebuild failed');
    } finally {
      setBusy(false);
      setRetryingTarget(null);
    }
  };

  const saveGif = async () => {
    if (!selectedAnimName) return;
    const cached = sprites.find((item) => item.animationName === selectedAnimName);
    if (!cached) return;
    setBusy(true);
    setStatus(`Encoding ${selectedAnimName}.gif...`);
    try {
      const gif = await exportAnimationGif(cached, selectedAnimName);
      downloadBlob(gif, `${safeName}_${selectedAnimName}.gif`);
      setStatus('GIF saved');
    } catch (err: any) {
      setStatus(err?.message ? `GIF failed: ${err.message}` : 'GIF failed');
    } finally {
      setBusy(false);
    }
  };

  const saveAll = async () => {
    if (!meta) return;
    setBusy(true);
    setStatus('Saving all sprites...');
    try {
      const sources: Array<[string, Blob | null | undefined]> = [
        ...(!isArcadeFighter
          ? [['original', meta.originalPhotoBlob] as [string, Blob | null | undefined]]
          : []),
        ['side', meta.sideViewBlob],
        ['upright', meta.uprightViewBlob],
        ['crouch', meta.crouchViewBlob],
      ];
      for (const [label, blob] of sources) {
        if (blob) downloadBlob(blob, `${safeName}_${label}.png`);
      }
      for (const sprite of sprites) {
        downloadBlob(sprite.pngBlob, `${safeName}_${sprite.animationName}.png`);
      }
      setStatus(`Saved ${sources.filter(([, b]) => b).length} sources + ${sprites.length} sprites`);
    } catch (err: any) {
      setStatus(err?.message ? `Bulk save failed: ${err.message}` : 'Bulk save failed');
    } finally {
      setBusy(false);
    }
  };

  const syncCloud = async () => {
    if (!meta || !ownerActionsReady) return;
    setBusy(true);
    setStatus('Syncing cloud roster...');
    const apiContext = captureApiRequestContext();
    try {
      const result = await syncFighterToCloud(meta, sprites, intro, apiContext);
      if (result.status === 'synced') {
        setStatus('Cloud synced');
        await refreshCurrent();
      } else if (result.status === 'signed_out') {
        setStatus('Sign in to sync across devices');
      } else {
        setStatus(result.message ? `Cloud sync failed: ${result.message}` : 'Cloud sync failed');
      }
    } catch (err: any) {
      setStatus(err?.message ? `Cloud sync failed: ${err.message}` : 'Cloud sync failed');
    } finally {
      setBusy(false);
    }
  };

  const updateFighterAccess = async (scope: 'crew' | 'community') => {
    if (!meta || !ownerActionsReady) return;
    if (scope === 'crew' && !activeCrew) {
      onOpenCrew?.();
      return;
    }
    setBusy(true);
    setStatus(scope === 'community' ? 'Publishing to Community...' : `Sharing with ${activeCrew?.name ?? 'Crew'}...`);
    const apiContext = captureApiRequestContext();
    try {
      let fighterId = meta.cloudFighterId ?? null;
      if (!fighterId) {
        const sync = await syncFighterToCloud(meta, sprites, intro, apiContext);
        if (sync.status !== 'synced' || !sync.fighterId) {
          setStatus(sync.status === 'signed_out' ? 'Sign in to share fighters' : `Share failed: ${sync.message ?? 'cloud sync failed'}`);
          return;
        }
        fighterId = sync.fighterId;
      }
      const updated = await setCloudFighterAccess(fighterId, scope, apiContext);
      if (!updated) {
        setStatus('Sign in to share fighters');
        return;
      }
      const latestMeta = await getCachedMeta(meta.photoHash);
      if (latestMeta) {
        latestMeta.cloudFighterId = updated.id;
        latestMeta.cloudPublic = updated.public;
        latestMeta.cloudAccessScope = updated.access?.scope ?? scope;
        latestMeta.cloudAccessCrewIds = updated.access?.crewIds ?? [];
        latestMeta.updatedAt = Date.now();
        await setCachedMeta(latestMeta);
      }
      await refreshCurrent();
      setStatus(scope === 'community' ? 'Published to Community' : `Shared with ${activeCrew?.name ?? 'your Crew'}`);
    } catch (err: any) {
      setStatus(err?.message ? `Share failed: ${err.message}` : 'Share failed');
    } finally {
      setBusy(false);
    }
  };

  const sharePublishedFighter = async () => {
    if (!ownerActionsReady) return;
    if (!meta?.cloudFighterId) {
      setStatus('Sync cloud before sharing this fighter');
      return;
    }
    const share = await shareCommunityFighter(meta.cloudFighterId, meta.characterName);
    if (share.mode === 'native') {
      setStatus('Community share sheet opened');
    } else if (share.mode === 'clipboard') {
      setStatus('Community share link copied');
    } else if (share.mode === 'cancelled') {
      setStatus('Community share cancelled');
    } else {
      setShareLinkError(null);
      setShareLinkUrl(share.url);
      setStatus('Community share link ready');
    }
  };

  const upgradeToTier = async (toTier: QualityTier, packageOptions: GenerationPackageOptions = { creationPackage: currentPackage }) => {
    if (!meta || !ownerActionsReady || !legalAccepted) return;
    const tier = QUALITY_TIERS.find((item) => item.id === toTier);
    if (!tier || (!packageOptions.expansion && qualityTierRank(toTier) <= qualityTierRank(currentTier))) return;
    const rendererVersion = !packageOptions.expansion
      ? rendererForNewFighter(toTier) : 'legacy-v1';
    const upgradeOptions: GenerationPackageOptions = rendererVersion !== 'legacy-v1'
      ? { ...packageOptions, creationPackage: 'complete', rendererVersion,
        expectedCredits: quoteGenerationPackage(toTier, 'complete').creditCost }
      : { ...packageOptions, rendererVersion };
    clearDebugLog();
    setBusy(true);
    setStatus(packageOptions.expansion ? 'Adding Fight + Rush...' : `Upgrading to ${tier.label}...`);
    let purchaseId: string | undefined;
    let purchaseCommitted = false;
    let backendOwnsPurchase = false;
    const apiContext = captureApiRequestContext();
    try {
      let fighterId = meta.cloudFighterId ?? null;
      if (authStatus === 'signed-in' && !fighterId) {
        const sync = await syncFighterToCloud(meta, sprites, intro, apiContext);
        if (sync.status !== 'synced' || !sync.fighterId) {
          throw new Error(sync.message ?? 'Sync this fighter before upgrading');
        }
        fighterId = sync.fighterId;
      }
      const authorization = await authorizeGeneration(
        toTier,
        'fighter_upgrade',
        fighterId,
        null,
        currentGenerationLegalAttestation(),
        apiContext,
        undefined,
        'original',
        upgradeOptions,
      );
      if (!authorization.authorized) {
        throw new Error(authorization.error ?? 'Upgrade not authorized');
      }
      purchaseId = authorization.purchaseId;
      assertCreationFlowAcknowledged('original', authorization.creationFlow);
      assertGenerationRendererAcknowledged(rendererVersion, authorization.rendererVersion);
      if (
        authStatus === 'signed-in' &&
        fighterId &&
        authorization.purchaseId &&
        authorization.providerSessionId
      ) {
        const job = await startGenerationJob({
          fighterId,
          purchaseId: authorization.purchaseId,
          providerSessionId: authorization.providerSessionId,
          creationFlow: 'original',
          rendererVersion,
          creationPackage: upgradeOptions.creationPackage,
          expansion: upgradeOptions.expansion,
        }, apiContext);
        backendOwnsPurchase = true;
        setStatus(`${tierLabel(job.tier)} forge running in the cloud (${job.progressCurrent}/${job.progressTotal})...`);
        const controller = new AbortController();
        generationJobAbortRef.current?.abort();
        generationJobAbortRef.current = controller;
        const completed = await waitForGenerationJob(job.id, {
          context: apiContext,
          signal: controller.signal,
          onUpdate: (next) => {
            const animation = next.stage.startsWith('sprite:')
              ? next.stage.slice('sprite:'.length)
              : null;
            setRetryingTarget(animation ? { kind: 'animation', name: animation } : null);
            setStatus(
              animation
                ? `Upgrading ${animLabel(animation)} (${next.progressCurrent}/${next.progressTotal})...`
                : `${tierLabel(next.tier)} forge ${next.stage} (${next.progressCurrent}/${next.progressTotal})...`,
            );
          },
          onConnectionIssue: () => {
            setStatus('Connection lost. The cloud upgrade is still running; reconnecting...');
          },
        });
        if (completed.status !== 'succeeded') {
          throw new Error(completed.errorMessage ?? 'Upgrade stopped; review the job details or contact support.');
        }
        const cloud = await getCloudFighter(fighterId, apiContext);
        if (!cloud) throw new Error('Completed cloud fighter could not be loaded');
        await downloadCloudFighterToLocal(cloud, apiContext);
        await refreshCurrent();
        setStatus(packageOptions.expansion ? 'Fight + Rush added. Your Aura performances are preserved.' : `${tierLabel(completed.tier)} upgrade synced`);
        return;
      }
      if (rendererVersion !== 'legacy-v1') throw new Error('The server did not provide a durable template upgrade session. No local fallback was started.');
      if (packageOptions.creationPackage === 'aura' || packageOptions.expansion) throw new Error('Sign in and sync this character before changing its pack');
      await runWithProviderSession(
        authorization.providerSessionId,
        (providerContext) => upgradeFighter(meta.photoHash, toTier, (progress) => {
          if (progress.stage === 'generating_sprites') {
            setStatus(`Upgrading ${progress.animation} (${progress.current}/${progress.total})...`);
            setRetryingTarget({ kind: 'animation', name: progress.animation });
          }
          if (progress.stage === 'sprite_ready') {
            setRetryingTarget(null);
          }
        }, providerContext),
        apiContext,
      );
      await finishGenerationPurchase(purchaseId, true, meta.cloudFighterId ?? null, apiContext);
      purchaseCommitted = true;
      const [updatedMeta, updatedSprites] = await Promise.all([
        getCachedMeta(meta.photoHash),
        getAllSpritesForHash(meta.photoHash),
      ]);
      if (updatedMeta) {
        const sync = await syncFighterToCloud(updatedMeta, updatedSprites, intro, apiContext);
        if (sync.status === 'synced') {
          await finishGenerationPurchase(purchaseId, true, sync.fighterId ?? meta.cloudFighterId ?? null, apiContext);
        }
      }
      await refreshCurrent();
      setStatus(`${tier.label} upgrade synced`);
    } catch (err: any) {
      if (purchaseId && !purchaseCommitted && !backendOwnsPurchase) {
        try {
          await finishGenerationPurchase(purchaseId, false, meta.cloudFighterId ?? null, apiContext);
        } catch (releaseErr: any) {
          debugWarn('[Billing] Failed to release upgrade purchase:', releaseErr?.message ?? releaseErr);
        }
      }
      await refreshCurrent();
      setStatus(err?.message ? `Upgrade failed: ${err.message}` : 'Upgrade failed');
    } finally {
      setBusy(false);
      setRetryingTarget(null);
    }
  };

  const quoteFightExpansion = async () => {
    if (!meta?.cloudFighterId || !ownerActionsReady || !legalAccepted || !auraOnly) return;
    setBusy(true);
    setStatus('Checking the cost to add Fight + Rush...');
    try {
      const expansionTier = offeredQualityTier(currentTier);
      const quote = await authorizeGeneration(expansionTier, 'fighter_upgrade', meta.cloudFighterId,
        null, currentGenerationLegalAttestation(), captureApiRequestContext(), undefined, 'original',
        { creationPackage: 'complete', expansion: true, quoteOnly: true });
      if (!quote.authorized || quote.mode !== 'quote' || !Number.isSafeInteger(quote.quotedCredits)) {
        throw new Error(quote.error ?? 'A current expansion quote is unavailable');
      }
      const credits = quote.quotedCredits!;
      setStatus('Expansion quote ready. Nothing has been charged.');
      setConfirmRequest({
        title: 'Add Fight + Rush',
        body: `Add the missing combat moves to ${meta.characterName} for ${credits} credits. Your photo, identity, and existing Aura performances are reused and preserved. Credits are consumed when AI processing starts.`,
        confirmLabel: `Add Fight + Rush · ${credits} credits`,
        variant: 'primary',
        onConfirm: () => {
          setConfirmRequest(null);
          void upgradeToTier(expansionTier, { creationPackage: 'complete', expansion: true, expectedCredits: credits });
        },
      });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not quote this expansion');
    } finally { setBusy(false); }
  };

  const renameStage = () => {
    if (!currentStage) return;
    setRenameDraft(currentStage.label ?? 'PHOTO STAGE');
    setRenameRequest({ kind: 'stage', current: currentStage.label ?? 'PHOTO STAGE' });
  };

  const executeRenameStage = async (nextName: string) => {
    if (!currentStage) return;
    if (!nextName.trim()) return;
    setBusy(true);
    setStatus('Renaming stage...');
    try {
      await renameCachedStageBackground(currentStage.stageKey, nextName.trim());
      await refreshCurrent();
      setStatus('Stage renamed');
    } catch (err: any) {
      setStatus(err?.message ? `Failed: ${err.message}` : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  const deleteStage = () => {
    if (!currentStage) return;
    setConfirmRequest({
      title: 'Delete Stage',
      body: `Delete stage "${currentStage.label ?? 'PHOTO STAGE'}"?`,
      confirmLabel: 'Delete Stage',
      variant: 'danger',
      onConfirm: () => {
        setConfirmRequest(null);
        void executeDeleteStage();
      },
    });
  };

  const saveCurrentStagePng = async () => {
    if (currentStage) {
      const filename = `${(currentStage.label ?? 'photo_stage')
        .toLowerCase()
        .replace(/[^a-z0-9]+/gi, '_')
        .replace(/^_+|_+$/g, '') || 'photo_stage'}.png`;
      downloadBlob(currentStage.pngBlob, filename);
      return;
    }
    if (!currentGlobalStage) return;

    try {
      const response = await fetch(currentGlobalStage.assetPath);
      if (!response.ok) throw new Error(`Stage asset returned ${response.status}`);
      downloadBlob(await response.blob(), `${currentGlobalStage.id}.png`);
    } catch (err: any) {
      setStatus(err?.message ? `Download failed: ${err.message}` : 'Download failed');
    }
  };

  const executeDeleteStage = async () => {
    if (!currentStage) return;
    setBusy(true);
    setStatus('Deleting stage...');
    try {
      await deleteCachedStageBackground(currentStage.stageKey);
      const nextStages = stages.filter((stage) => stage.stageKey !== currentStage.stageKey);
      setStages(nextStages);
      setCurrentStageIndex((current) => Math.min(current, Math.max(0, nextStages.length - 1)));
      setStatus('Stage deleted');
    } catch (err: any) {
      setStatus(err?.message ? `Failed: ${err.message}` : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="gallery-app">
      <aside className="gallery-sidebar">
        <div className="gallery-sidebar__header">
          <h1>My characters</h1>
          <Button onClick={onBack}>Back</Button>
        </div>

        <div className="gallery-tab-row">
          <button
            type="button"
            className={`gallery-tab${activeTab === 'characters' ? ' is-active' : ''}`}
            aria-pressed={activeTab === 'characters'}
            onClick={() => setActiveTab('characters')}
          >
            Characters
          </button>
          <button
            type="button"
            className={`gallery-tab${activeTab === 'stages' ? ' is-active' : ''}`}
            aria-pressed={activeTab === 'stages'}
            onClick={() => setActiveTab('stages')}
          >
            Stages
          </button>
        </div>

        <button
          type="button"
          className="home-menu__action is-primary"
          onClick={activeTab === 'characters' ? onCreateFighter : onCreateStage}
        >
          <span>{activeTab === 'characters' ? 'New Fighter' : 'New Stage'}</span>
          <small>{activeTab === 'characters' ? 'Upload A Photo' : 'Scout Google Street View'}</small>
        </button>

        {activeTab === 'characters' ? (
          <GalleryFighterList
            metas={metas}
            arcadeFighters={arcadeFighters}
            selectedPhotoHash={meta?.photoHash ?? null}
            loadingArcadeId={loadingArcadeId}
            disabled={busy || arcadeState === 'loading'}
            arcadeState={arcadeState}
            onSelectMeta={selectCachedFighter}
            onSelectArcade={(fighter) => void selectArcadeFighter(fighter)}
          />
        ) : (
          <GalleryStageList
            entries={stageEntries}
            selectedIndex={currentStageIndex}
            disabled={busy}
            onSelect={setCurrentStageIndex}
          />
        )}
      </aside>

      <main className="gallery-main">
        {activeTab === 'characters' ? !meta ? (
          <section className="gallery-empty">
            <h2>{hasGlobalRoster ? 'Choose a Fighter' : 'No Fighters Yet'}</h2>
            <p>{characterEmptyMessage}</p>
            {hasGlobalRoster && status !== 'Ready' ? (
              <div className="gallery-hero__status" role="status" aria-live="polite">{status}</div>
            ) : null}
            <button type="button" className="home-menu__action is-primary" onClick={onCreateFighter}>
              <span>Forge Fighter</span>
              <small>Start The Pipeline</small>
            </button>
          </section>
        ) : (
          <>
            <header className="gallery-hero">
              <div>
                <h2>
                  {meta.characterName}
                  <TierBadge tier={currentTier} className="gallery-hero__badge" />
                </h2>
                <p className="gallery-hero__meta">
                  {compatibilityLabel} ·
                  {isArcadeFighter
                    ? `Global roster · ${meta.animationsReady.length} animations ready`
                    : `Your fighter · ${fighterAccessLabel} · Created ${formatDate(meta.createdAt)}`}
                </p>
              </div>
              <div className="roster-hero__actions">
                <div className="gallery-hero__status" role="status" aria-live="polite">{status}</div>
                {onPlayFighter && meta.animationsReady.length > 0 && !currentFighterBusy ? (
                  <div className="gallery-hero__play">
                    <Button variant="primary" onClick={() => onPlayFighter(meta.photoHash, 'aura')}>
                      Play Aura as {meta.characterName}
                    </Button>
                    <Button onClick={() => onPlayFighter(meta.photoHash, 'fight')}>
                      Play Fight
                    </Button>
                  </div>
                ) : null}
              </div>
            </header>

            {ownerActionsReady && videoReviewJob ? (
              <VideoGenerationReviewGate
                jobId={videoReviewJob.id}
                disabled={currentFighterBusy}
                fullRunRestartRequired={videoReviewJob.fullRunRestartRequired}
                onContinue={() => continueApprovedVideoJob(videoReviewJob)}
                onFinalApproval={() => finishApprovedVideoFighter(videoReviewJob)}
                onCreateNew={onCreateFighter}
                generationConsentAccepted={legalAccepted}
                onRejected={() => {
                  setStatus('Video rejected. It was not shared and no additional provider call was made.');
                }}
              />
            ) : null}

            <section className="gallery-layout">
              <div className="gallery-column--side">
                <div className="gallery-panel gallery-panel--sources">
                  <SourceViewsPanel
                    meta={meta}
                    crouchOptional={crouchSourceOptional}
                    selectedSource={selection.kind === 'source' ? selection.source : null}
                    onSelectSource={(source) => setSelection({ kind: 'source', source })}
                    regeneratingSource={retryingSource}
                    retryCreditCost={SOURCE_RETRY_CREDIT_COST}
                    onRetry={!ownerActionsReady ? undefined : {
                      side: () => runRetry(
                        (context) => retrySideView(meta.photoHash, () => {}, context),
                        'Retrying side view...',
                        { kind: 'source', key: 'side' },
                        'fighter_retry_source',
                        SOURCE_RETRY_CREDIT_COST,
                      ),
                      upright: () => runRetry(
                        (context) => retryUprightView(meta.photoHash, () => {}, context),
                        'Retrying upright...',
                        { kind: 'source', key: 'upright' },
                        'fighter_retry_source',
                        SOURCE_RETRY_CREDIT_COST,
                      ),
                      crouch: () => runRetry(
                        (context) => retryCrouchView(meta.photoHash, () => {}, context),
                        'Retrying crouch...',
                        { kind: 'source', key: 'crouch' },
                        'fighter_retry_source',
                        SOURCE_RETRY_CREDIT_COST,
                      ),
                    }}
                    busy={currentFighterActionBusy || !legalAccepted}
                  />

                  {introUrl ? (
                    <div className="gallery-intro-card">
                      <h4>Intro Video</h4>
                      <video src={introUrl} controls loop muted className="gallery-intro-card__video" />
                    </div>
                  ) : null}
                </div>

                <div className="gallery-panel gallery-panel--anims">
                  <h3>Animations</h3>
                  <AnimationGrid
                    sprites={sprites}
                    failedArtifacts={meta.failedAnimationArtifacts ?? null}
                    generating={currentFighterBusy && retryingAnim ? new Set([retryingAnim]) : undefined}
                    selectedName={selectedAnimName}
                    onSelect={(animationName) => setSelection({ kind: 'animation', animationName })}
                  />
                  {!isArcadeFighter ? <DebugFeed /> : null}
                </div>
              </div>

              <div className="gallery-panel gallery-panel--preview">
                <div className="gallery-preview__header">
                  <div>
                    <h3>
                      {selection.kind === 'source'
                        ? selection.source === 'original' && isArcadeFighter
                          ? 'PRIVATE REFERENCE'
                          : selection.source.toUpperCase()
                        : animLabel(selection.animationName)}
                    </h3>
                  </div>
                </div>

                <div className="gallery-preview__surface">
                  <SpritePreviewSurface
                    sourceImageUrl={selection.kind === 'source' ? previewUrl : null}
                    sprite={selection.kind === 'animation' ? previewSprite : null}
                    loading={
                      currentFighterBusy &&
                      ((selection.kind === 'animation' && retryingAnim !== null && selection.animationName === retryingAnim) ||
                        (selection.kind === 'source' && retryingSource !== null && selection.source === retryingSource))
                    }
                    loadingLabel={
                      retryingAnim
                        ? `Rebuilding ${animLabel(retryingAnim)}`
                        : retryingSource
                          ? `Rebuilding ${retryingSource.toUpperCase()} view`
                          : 'Loading'
                    }
                    emptyLabel={selection.kind === 'source'
                      ? selection.source === 'original' && isArcadeFighter
                        ? 'Original reference is private'
                        : selection.source === 'crouch' && crouchSourceOptional
                          ? OPTIONAL_CROUCH_SOURCE_MESSAGE
                        : 'Missing source'
                      : 'No preview for this animation yet'}
                  />
                </div>

                <div className="gallery-actions">
                  {previewBlob ? (
                    <button type="button" onClick={() => downloadBlob(previewBlob, `${safeName}_${selection.kind === 'source' ? selection.source : selection.animationName}.png`)}>
                      Save PNG
                    </button>
                  ) : null}
                  {selectedAnimName && sprites.some((item) => item.animationName === selectedAnimName) ? (
                    <button type="button" disabled={currentFighterBusy} onClick={() => void saveGif()}>
                      Save GIF
                    </button>
                  ) : null}
                  {previewSprite?.rawBlob && !isArcadeFighter ? (
                    <button type="button" onClick={() => downloadBlob(previewSprite.rawBlob!, `${safeName}_${selectedAnimName}_RAW.png`)}>
                      Save RAW
                    </button>
                  ) : null}
                  {selectedAnimName && ownerActionsReady ? (
                    <button
                      type="button"
                      disabled={currentFighterActionBusy}
                      onClick={() =>
                        runRetry(
                          (context) => retryAnimation(meta.photoHash, selectedAnimName, () => {}, {
                            tier: selectedAnimationRetry.tier,
                            apiContext: context,
                          }),
                          `Retrying ${selectedAnimName} (${tierLabel(selectedAnimationRetry.tier)})...`,
                          { kind: 'animation', name: selectedAnimName },
                          'fighter_retry_animation',
                          currentAnimationRetryCost,
                          selectedAnimationRetry.tier,
                        )
                      }
                    >
                      Retry Animation ·{' '}
                      {currentAnimationRetryCost}{' '}
                      {currentAnimationRetryCost === 1 ? 'credit' : 'credits'}
                    </button>
                  ) : null}
                </div>
              </div>
            </section>

            {/* Play and the moving fighter come first; management sits after them. */}
            <section className="gallery-manage" aria-labelledby="gallery-manage-title">
              <h3 id="gallery-manage-title" className="gallery-manage__title">Manage</h3>
            <div className="asf-toolbar">
              {ownerActionsReady && pendingFighterSync ? (
                <Button
                  disabled={currentFighterBusy}
                  onClick={() => void retryPendingFighterSync(pendingFighterSync)}
                >
                  {currentFighterBusy ? 'Syncing Fighter...' : 'Retry Fighter Sync'}
                </Button>
              ) : null}
              {ownerActionsReady && resumableJob ? (
                <Button
                  disabled={currentFighterActionBusy || !legalAccepted}
                  onClick={() => void resumeCloudGeneration(resumableJob)}
                >
                  Resume Preserved Work · Free
                </Button>
              ) : null}
              {ownerActionsReady && auraOnly && meta.cloudFighterId ? (
                <Button variant="primary" disabled={currentFighterActionBusy || !legalAccepted} onClick={() => void quoteFightExpansion()}>
                  Add Fight + Rush · Check Price
                </Button>
              ) : null}
              {ownerActionsReady ? upgradeOptions.map((tier, index) => (
                <Button
                  key={tier.id}
                  variant={index === 0 ? 'primary' : 'secondary'}
                  disabled={currentFighterActionBusy || !legalAccepted}
                  onClick={() => setPendingUpgradeTier(tier.id)}
                >
                  Upgrade to {tier.label} · {quoteGenerationPackage(tier.id, 'complete').priceLabel}
                </Button>
              )) : null}
              {ownerActionsReady && hasOutdatedSprites && !hasTemplateAtlases ? (
                <Button disabled={currentFighterActionBusy} onClick={() => rebuildHd()}>
                  Rebuild HD · Free
                </Button>
              ) : null}
              {ownerActionsReady ? (
                <>
                  <Button disabled={currentFighterActionBusy} onClick={() => void syncCloud()}>
                    Sync Cloud
                  </Button>
                  <Button
                    variant={sharedWithActiveCrew ? 'primary' : 'secondary'}
                    disabled={currentFighterActionBusy || sharedWithActiveCrew}
                    onClick={() => {
                      if (activeCrew) void updateFighterAccess('crew');
                      else onOpenCrew?.();
                    }}
                  >
                    {activeCrew ? `Crew · ${activeCrew.name}` : 'Set Up Crew'}
                  </Button>
                  <Button
                    variant={meta.cloudAccessScope === 'community' || meta.cloudPublic ? 'primary' : 'secondary'}
                    disabled={currentFighterActionBusy || meta.cloudAccessScope === 'community' || meta.cloudPublic}
                    onClick={() => setPublishConfirmOpen(true)}
                  >
                    Community
                  </Button>
                  {meta.cloudPublic && meta.cloudFighterId ? (
                    <Button variant="ghost" disabled={currentFighterBusy} onClick={() => void sharePublishedFighter()}>
                      Share Link
                    </Button>
                  ) : null}
                </>
              ) : null}
              <Button variant="ghost" disabled={currentFighterBusy} onClick={() => void saveAll()}>
                Save All
              </Button>
              {ownerActionsReady ? (
                <>
                  <Button variant="ghost" disabled={currentFighterActionBusy} onClick={() => renameFighter()}>
                    Rename
                  </Button>
                  <Button variant="ghost" disabled={currentFighterActionBusy} onClick={() => editCatchphrase()}>
                    Catchphrase
                  </Button>
                  <Button variant="danger" disabled={currentFighterActionBusy} onClick={() => deleteFighter()}>
                    Delete
                  </Button>
                </>
              ) : null}
            </div>
            </section>

            {/* Needed only for paid upgrades and retries, so it follows the fighter. */}
            {!isArcadeFighter ? (
              <GenerationConsent
                checked={legalAccepted}
                disabled={currentFighterBusy}
                onChange={setLegalAccepted}
                onNavigate={onNavigateLegal}
              />
            ) : null}
          </>
        ) : !currentStageEntry ? (
          <section className="gallery-empty">
            <h2>No Stages Available</h2>
            <p>Arcade and personal stages will appear here.</p>
            <button type="button" className="home-menu__action is-primary" onClick={onCreateStage}>
              <span>Scout A Stage</span>
              <small>Search Google Street View</small>
            </button>
          </section>
        ) : (
          <>
            <header className="gallery-hero">
              <div>
                <h2>{currentStageLabel.toUpperCase()}</h2>
                <p className="gallery-hero__meta">
                  Stage {currentStageIndex + 1} of {stageEntries.length} ·{' '}
                  {currentGlobalStage
                    ? 'Official global Arcade arena'
                    : `Created ${formatDate(currentStage!.createdAt)} · Kind ${currentStage!.kind ?? 'photo'}`}
                </p>
              </div>
              <div className="gallery-hero__status" role="status" aria-live="polite">{stageStatus}</div>
            </header>

            <section className="gallery-stage-layout">
              <div className="gallery-panel">
                <h3>Preview</h3>
                <div className="gallery-stage-preview">
                  {stagePreviewUrl ? (
                    <img
                      src={stagePreviewUrl}
                      alt={`${currentStageLabel} stage`}
                      className="gallery-stage-preview__image"
                    />
                  ) : (
                    <div className="gallery-preview__empty">Missing stage image</div>
                  )}
                </div>
              </div>

              <div className="gallery-panel">
                <h3>Details</h3>
                <div className="gallery-stage-meta">
                  <p><strong>Label</strong> {currentStageLabel.toUpperCase()}</p>
                  <p>
                    <strong>Kind</strong>{' '}
                    {currentGlobalStage
                      ? 'OFFICIAL ARCADE STAGE'
                      : currentStage!.kind === 'photo-direct' ? 'DIRECT PHOTO' : 'FORGED PHOTO STAGE'}
                  </p>
                  {currentGlobalStage ? (
                    <p><strong>Arena</strong> {currentGlobalStage.blurb}</p>
                  ) : currentStage?.cloudManagement === 'crew' ? (
                    <p><strong>Access</strong> SHARED WITH {currentStage.cloudCrewName?.toUpperCase() ?? 'CREW'} · LOCKED</p>
                  ) : (
                    <p><strong>Created</strong> {formatDate(currentStage!.createdAt)}</p>
                  )}
                  {currentStage?.source?.provider === 'google-street-view' ? (
                    <>
                      <p><strong>Source</strong> GOOGLE STREET VIEW</p>
                      <p>
                        <strong>Location</strong>{' '}
                        {currentStage.source.locationLabel ||
                          `${currentStage.source.latitude.toFixed(5)}, ${currentStage.source.longitude.toFixed(5)}`}
                      </p>
                      <p>
                        <strong>View</strong>{' '}
                        {Math.round(currentStage.source.heading)}° heading ·{' '}
                        {Math.round(currentStage.source.fov)}° FOV
                      </p>
                      {currentStage.source.imageDate ? (
                        <p><strong>Imagery</strong> {currentStage.source.imageDate}</p>
                      ) : null}
                      {currentStage.source.copyright ? (
                        <p><strong>Attribution</strong> {currentStage.source.copyright}</p>
                      ) : null}
                    </>
                  ) : null}
                </div>
                <div className="gallery-actions">
                  <button type="button" disabled={!stagePreviewUrl} onClick={() => void saveCurrentStagePng()}>
                    Save PNG
                  </button>
                  {currentStage && currentStage.cloudManagement !== 'crew' ? (
                    <>
                      <button type="button" disabled={busy} onClick={() => renameStage()}>
                        Rename
                      </button>
                      <button type="button" disabled={busy} onClick={() => deleteStage()}>
                        Delete
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            </section>
          </>
        )}
      </main>

      {pendingUpgrade ? (
        <ConfirmDialog
          title={`Upgrade to ${pendingUpgrade.label}`}
          confirmLabel={`Regenerate for ${quoteGenerationPackage(pendingUpgrade.id, 'complete').priceLabel}`}
          confirmVariant="primary"
          onCancel={() => setPendingUpgradeTier(null)}
          onConfirm={() => {
            const tier = pendingUpgrade.id;
            setPendingUpgradeTier(null);
            void upgradeToTier(tier);
          }}
        >
          Create all 20 Fight, Aura, and Rush animations at {pendingUpgrade.label} quality for{' '}
          {quoteGenerationPackage(pendingUpgrade.id, 'complete').priceLabel}, reusing your prepared identity.
          Previous animation versions remain accessible. Progress is saved in the cloud.
        </ConfirmDialog>
      ) : null}

      {publishConfirmOpen && meta ? (
        <ConfirmDialog
          title={`Share ${meta.characterName} with everyone?`}
          confirmLabel="Share With Community"
          cancelLabel="Keep With Crew"
          confirmVariant="primary"
          onCancel={() => setPublishConfirmOpen(false)}
          onConfirm={() => {
            setPublishConfirmOpen(false);
            void updateFighterAccess('community');
          }}
        >
          This makes the fighter name, tier, clean generated source views, and playable
          animations public under the neutral author label Player. Your account name, email,
          Clerk profile photo, original photo, RAW intermediates, private hashes, and
          generation history stay restricted. You can move it back to your Crew at any time.
        </ConfirmDialog>
      ) : null}

      {confirmRequest ? (
        <ConfirmDialog
          title={confirmRequest.title}
          confirmLabel={confirmRequest.confirmLabel}
          confirmVariant={confirmRequest.variant ?? 'primary'}
          onCancel={() => setConfirmRequest(null)}
          onConfirm={confirmRequest.onConfirm}
        >
          {confirmRequest.body}
        </ConfirmDialog>
      ) : null}

      {renameRequest ? (
        <Modal
          title={renameRequest.kind === 'fighter' ? 'Rename Fighter' : renameRequest.kind === 'catchphrase' ? 'Fighter Catchphrase' : 'Rename Stage'}
          onClose={() => setRenameRequest(null)}
        >
          <form
            className="asf-modal__form"
            onSubmit={(event) => {
              event.preventDefault();
              const request = renameRequest;
              setRenameRequest(null);
              if (request.kind === 'fighter') void executeRenameFighter(renameDraft);
              else if (request.kind === 'catchphrase') void executeEditCatchphrase(renameDraft);
              else void executeRenameStage(renameDraft);
            }}
          >
            <label className="create-form__field">
              <span>{renameRequest.kind === 'fighter' ? 'Fighter Name' : renameRequest.kind === 'catchphrase' ? 'Catchphrase · shown at the fight intro' : 'Stage Name'}</span>
              <input
                type="text"
                value={renameDraft}
                maxLength={renameRequest.kind === 'catchphrase' ? 60 : 48}
                placeholder={renameRequest.kind === 'catchphrase' ? 'Leave empty to clear it' : undefined}
                onChange={(event) => setRenameDraft(event.target.value)}
              />
            </label>
            <div className="asf-modal__actions">
              <Button onClick={() => setRenameRequest(null)}>Cancel</Button>
              <Button variant="primary" type="submit" disabled={renameRequest.kind !== 'catchphrase' && !renameDraft.trim()}>
                {renameRequest.kind === 'catchphrase' ? 'Save Catchphrase' : 'Save Name'}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      {shareLinkUrl ? (
        <Modal
          title="Share Fighter Link"
          onClose={() => {
            setShareLinkError(null);
            setShareLinkUrl(null);
          }}
        >
          <p className="asf-modal__copy">Copy this link to share the published fighter.</p>
          <input
            className="asf-modal__link"
            type="text"
            readOnly
            value={shareLinkUrl}
            onFocus={(event) => event.target.select()}
          />
          {shareLinkError ? <p className="create-intro__error" role="alert">{shareLinkError}</p> : null}
          <div className="asf-modal__actions">
            <Button onClick={() => {
              setShareLinkError(null);
              setShareLinkUrl(null);
            }}>Close</Button>
            <Button
              variant="primary"
              onClick={() => {
                if (!navigator.clipboard?.writeText) {
                  setShareLinkError('Automatic copy is unavailable. Select the link above and copy it manually.');
                  return;
                }
                void navigator.clipboard.writeText(shareLinkUrl).then(() => {
                  setShareLinkError(null);
                  setShareLinkUrl(null);
                  setStatus('Community share link copied');
                }).catch(() => {
                  setShareLinkError('The link could not be copied. Select it above and copy it manually.');
                });
              }}
            >
              Copy Link
            </Button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
