import { quoteGenerationPackage, type GenerationPackage } from '../../services/GenerationPackages.ts';
import { assertFighterReadyForMode } from '../../services/FighterAssetPacks.ts';
import { readCreationNavigationContext, buildCreationSearch, creationReturnForPackage } from '../shared/onboardingFlow.ts';
import { readCreationDraft, restoreCreationChoices, saveCreationDraft, clearCreationDraft } from '../shared/creationDraft.ts';
import { trackProductEvent } from '../../services/ProductEvents.ts';
import './creation-offers.css';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  CACHE_VERSION,
  getAllCachedMetas,
  getAllSpritesForHash,
  hashPhoto,
  setCachedMeta,
  type CachedMeta,
  type CachedSprite,
} from '../../services/SpriteCache.ts';
import {
  processCharacter,
  type PipelineStatus,
  type StatusCallback,
} from '../../services/CharacterPipeline.ts';
import { FighterPreviewColumn, useFighterPreview } from '../components/FighterPreviewColumn.tsx';
import { Button } from '../components/Button.tsx';
import { TrialGameChoice, type TrialGameMode } from '../components/TrialGameChoice.tsx';
import { PipelineProgress } from '../components/PipelineProgress.tsx';
import { TurnstileChallenge } from '../components/TurnstileChallenge.tsx';
import { GenerationConsent } from '../components/LegalConsent.tsx';
import { PublicFigureDeclaration } from '../components/PublicFigureDeclaration.tsx';
import { VideoGenerationReviewGate } from '../components/VideoGenerationReviewGate.tsx';
import {
  animLabel,
  getSourceBlob,
  type PreviewSelection,
} from '../shared/fighterPreview.ts';
import { downloadBlob } from '../shared/downloadBlob.ts';
import { exportAnimationGif } from '../../services/GifExportService.ts';
import {
  downloadCloudFighterToLocal,
  getCloudFighter,
  prepareCloudFighterGeneration,
  syncFighterToCloud,
} from '../../services/CloudFighters.ts';
import {
  QUALITY_TIERS,
  qualityTierInfo,
  type QualityTier,
} from '../../services/QualityTiers.ts';
import { rendererForNewFighter } from '../../services/GenerationRenderer.ts';
import { isTemplateAtlasRendererVersion, TEMPLATE_ATLAS_ANIMATION_NAMES, type GenerationRendererVersion } from '../../services/TemplateAtlasContract.ts';
import { describeGenerationJob, generationProgress, generationPreviewCheckpoint } from '../shared/generationProgress.ts';
import {
  authorizeGeneration,
  finishGenerationPurchase,
  getBillingProfile,
  type BillingProfile,
} from '../../services/Billing.ts';
import { captureApiRequestContext, runWithProviderSession } from '../../services/ApiClient.ts';
import { debugWarn } from '../../services/DebugLog.ts';
import { paidTiersLocked, type AuthStatus } from '../authState.ts';
import { currentGenerationLegalAttestation, SUPPORT_EMAIL } from '../legal.ts';
import { describePausedGeneration, pausedAttemptsForCharacter } from '../shared/generationFailureCopy.ts';
import {
  listGenerationJobs,
  startGenerationJob,
  waitForGenerationJob,
  assertGenerationRendererAcknowledged,
  type GenerationJob,
} from '../../services/GenerationJobs.ts';
import { expectedCreationCredits, includedRookieStatus, initialCreationTier } from '../shared/rookieEntitlement.ts';
import {
  assertCreationFlowAcknowledged,
  creationFlowForResume,
  durableRecoveryFailureNeedsRetry,
  isVideoReviewOrRestartJob,
  isRecoverableVideoReviewJob,
  videoReviewJobNeedsConsent,
  type CreationFlow,
} from '../shared/creationFlow.ts';

interface CreateFighterPageProps {
  authStatus: AuthStatus;
  authSessionKey: string;
  authSlot?: ReactNode;
  onPlayTrial?: (mode: TrialGameMode) => void | Promise<void>;
  completionLabel?: string;
  onBack: () => void;
  onComplete: (photoHash: string) => void;
  onGetCredits?: (tier: QualityTier, creationPackage: GenerationPackage, draftPersisted?: boolean) => void;
  onNavigateLegal?: (route: '/legal' | '/privacy' | '/terms' | '/refunds') => void;
}

const DEFAULT_NAME = 'New Fighter';

interface PendingFighterSync {
  fighterId: string;
  completion: 'generation' | 'video-final';
  creationPackage?: GenerationPackage;
  rendererVersion?: GenerationRendererVersion;
}

function initialQualityTier(authStatus: AuthStatus): QualityTier {
  const context = readCreationNavigationContext(window.location.search);
  return initialCreationTier(context.tier, paidTiersLocked(authStatus), context.creationPackage);
}

/** Only live work reconnects automatically. Paused work needs an explicit choice. */
export function selectCreationRecovery(jobs: readonly GenerationJob[], requestedJobId: string | null = null) {
  const isActive = (job: GenerationJob) => job.operation === 'fighter_generation' &&
    (job.status === 'queued' || job.status === 'running');
  const isPaused = (job: GenerationJob) => job.operation === 'fighter_generation' &&
    (job.status === 'failed' || job.status === 'cancelled') &&
    job.resumable && !job.fullRunRestartRequired;
  const available = jobs.find(isRecoverableVideoReviewJob) ?? jobs.find(isPaused) ?? null;
  const selectedJobs = requestedJobId === null ? jobs : jobs.filter(job => job.id === requestedJobId);
  // A live job wins even if a different paused job was explicitly selected.
  const active = jobs.find(isActive);
  const videoReview = selectedJobs.find(isRecoverableVideoReviewJob);
  const resumable = selectedJobs.find(isPaused);
  const recovering = active ?? (requestedJobId === null ? undefined : videoReview ?? resumable);
  if (requestedJobId !== null && !recovering) {
    throw new Error('The selected previous work is no longer available to resume. Open your characters to check its status.');
  }
  return { active, videoReview, resumable, recovering, available };
}

function describeStage(status: PipelineStatus): string {
  switch (status.stage) {
    case 'hashing':
      return 'Hashing photo...';
    case 'cached':
      return 'Found in cache!';
    case 'converting_side_view':
      return 'Converting to fighting stance...';
    case 'converting_upright_view':
      return 'Straightening reference stance...';
    case 'converting_crouch_view':
      return 'Generating crouched stance...';
    case 'generating_sprites':
      return `Generating ${animLabel(status.animation)} (${status.current}/${status.total})`;
    case 'sprite_ready':
      return `${animLabel(status.animation)} ready`;
    case 'done':
      return 'All sprites generated!';
    case 'error':
      return `Error: ${status.message}`;
  }
}

function stageToPercent(status: PipelineStatus): number | null {
  switch (status.stage) {
    case 'hashing':
      return 0.02;
    case 'converting_side_view':
      return 0.05;
    case 'converting_upright_view':
      return 0.09;
    case 'converting_crouch_view':
      return 0.12;
    case 'cached':
    case 'done':
      return 1;
    case 'generating_sprites': {
      const share = status.total > 0 ? status.current / status.total : 0;
      return 0.15 + 0.85 * share;
    }
    case 'sprite_ready': {
      const share = status.total > 0 ? status.current / status.total : 0;
      return 0.15 + 0.85 * share;
    }
    default:
      return null;
  }
}

export function CreateFighterPage({
  authStatus,
  authSessionKey,
  authSlot,
  onPlayTrial,
  completionLabel = 'Open In Gallery',
  onBack,
  onComplete,
  onGetCredits,
  onNavigateLegal,
}: CreateFighterPageProps) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState(DEFAULT_NAME);
  const [catchphrase, setCatchphrase] = useState('');
  const [isPublicFigure, setIsPublicFigure] = useState<boolean | null>(null);
  const [tier, setTier] = useState<QualityTier>(() => initialQualityTier(authStatus));
  const [creationPackage, setCreationPackage] = useState<GenerationPackage>('complete');
  const [auraEntry] = useState(() => readCreationNavigationContext(window.location.search).creationPackage === 'aura');
  const [draftMessage, setDraftMessage] = useState<string | null>(null);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const draftRestoreBlockedRef = useRef(false);
  const generationStartedAt = useRef<number | null>(null);
  const [creationFlow, setCreationFlow] = useState<CreationFlow>('original');

  const [started, setStarted] = useState(false);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [percent, setPercent] = useState(0);
  const [serverProgress, setServerProgress] = useState<ReturnType<typeof generationProgress> | null>(null);
  const [activeRenderer, setActiveRenderer] = useState<GenerationRendererVersion | null>(null);
  const [stageText, setStageText] = useState('Ready to forge.');

  const [photoHash, setPhotoHash] = useState<string | null>(null);
  const [meta, setMeta] = useState<CachedMeta | null>(null);
  const [sprites, setSprites] = useState<CachedSprite[]>([]);
  const [generating, setGenerating] = useState<Set<string>>(new Set());
  const [selection, setSelection] = useState<PreviewSelection>({ kind: 'source', source: 'original' });
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetSignal, setTurnstileResetSignal] = useState(0);
  const [legalAccepted, setLegalAccepted] = useState(false);
  const [billingProfile, setBillingProfile] = useState<BillingProfile | null>(null);
  const [billingProfileChecked, setBillingProfileChecked] = useState(authStatus !== 'signed-in');
  const [billingRetrySignal, setBillingRetrySignal] = useState(0);
  const [resumableJob, setResumableJob] = useState<GenerationJob | null>(null);
  const [pausedGenerationStuck, setPausedGenerationStuck] = useState(false);
  const [availableRecoveryJob, setAvailableRecoveryJob] = useState<GenerationJob | null>(null);
  const [requestedRecoveryJobId, setRequestedRecoveryJobId] = useState<string | null>(null);
  const [videoReviewJob, setVideoReviewJob] = useState<GenerationJob | null>(null);
  const [videoReviewDecisionRequiresConsent, setVideoReviewDecisionRequiresConsent] = useState(false);
  const [pendingFighterSync, setPendingFighterSync] = useState<PendingFighterSync | null>(null);
  const [recoveryReady, setRecoveryReady] = useState(authStatus !== 'signed-in');
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [cloudRecoveryRetryRequired, setCloudRecoveryRetryRequired] = useState(false);
  const [recoveryRetrySignal, setRecoveryRetrySignal] = useState(0);
  const pollingAbortRef = useRef<AbortController | null>(null);
  const lockPaidTiers = paidTiersLocked(authStatus);
  const requiresTurnstile = authStatus === 'signed-out' && tier === 'rookie' && creationPackage !== 'aura';
  const turnstileSiteKey = String(import.meta.env.VITE_TURNSTILE_SITE_KEY ?? '').trim();
  const turnstileReady = !requiresTurnstile || Boolean(turnstileToken);
  const videoReviewActionNeedsConsent = videoReviewJobNeedsConsent(videoReviewJob) ||
    videoReviewDecisionRequiresConsent;

  useEffect(() => {
    let cancelled = false;
    const context = readCreationNavigationContext(window.location.search);
    void readCreationDraft(authSessionKey).then((draft) => {
      if (cancelled) return;
      setDraftLoaded(true);
      if (!draft || draftRestoreBlockedRef.current) return;
      const choices = restoreCreationChoices(draft, context);
      setFile(new File([draft.file], draft.fileName, { type: draft.file.type }));
      setName(draft.name);
      setCatchphrase(draft.catchphrase ?? '');
      setIsPublicFigure(draft.isPublicFigure ?? null);
      setTier(choices.tier);
      setCreationPackage('complete');
      setCreationFlow(choices.creationFlow);
      setDraftMessage('Your photo and choices are restored on this device.');
    });
    return () => { cancelled = true; };
  }, [authSessionKey]);

  useEffect(() => {
    if (!draftLoaded || started) return;
    const context = readCreationNavigationContext(window.location.search);
    const search = buildCreationSearch({ tier, creationPackage, returnTo: creationReturnForPackage(context.returnTo, creationPackage), source: context.source ?? undefined, challenge: context.challenge });
    if (window.location.search !== `?${search}`) {
      window.history.replaceState(window.history.state, '', `/fighters/new?${search}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
    if (file) void saveCreationDraft(authSessionKey, { file, fileName: file.name, name, catchphrase, tier, creationPackage, creationFlow, isPublicFigure, savedAt: Date.now() });
  }, [draftLoaded, file, name, tier, creationPackage, creationFlow, isPublicFigure, started, authSessionKey]);

  useEffect(() => {
    if (!done) return;
    void clearCreationDraft(authSessionKey);
    trackProductEvent('creation_completed', { game: creationPackage === 'aura' ? 'aura' : 'fight', package: creationPackage,
      tier, durationMs: generationStartedAt.current === null ? undefined : Date.now() - generationStartedAt.current });
  }, [done]);

  useEffect(() => {
    setVideoReviewDecisionRequiresConsent(false);
  }, [videoReviewJob?.id]);

  useEffect(() => {
    if (lockPaidTiers && tier !== 'rookie') {
      setTier('rookie');
    }
  }, [lockPaidTiers, tier]);

  useEffect(() => {
    if (authStatus !== 'signed-in') {
      setBillingProfile(null);
      setBillingProfileChecked(true);
      return;
    }

    let cancelled = false;
    setBillingProfile(null);
    setBillingProfileChecked(false);
    const apiContext = captureApiRequestContext();
    void getBillingProfile(apiContext).then((profile) => {
      if (!cancelled) {
        setBillingProfile(profile);
        setBillingProfileChecked(true);
      }
    }).catch(() => {
      if (!cancelled) {
        setBillingProfile(null);
        setBillingProfileChecked(true);
      }
    });
    return () => { cancelled = true; };
  }, [authSessionKey, authStatus, billingRetrySignal]);

  useEffect(() => () => {
    pollingAbortRef.current?.abort();
    pollingAbortRef.current = null;
  }, []);

  useEffect(() => {
    if (authStatus !== 'signed-in') {
      setResumableJob(null);
      setAvailableRecoveryJob(null);
      setRequestedRecoveryJobId(null);
      setVideoReviewJob(null);
      setPendingFighterSync(null);
      setRecoveryError(null);
      setCloudRecoveryRetryRequired(false);
      setRecoveryReady(true);
      return;
    }

    let disposed = false;
    let recoveryLookupCompleted = false;
    let recoverableJobFound = requestedRecoveryJobId !== null;
    const retryingKnownRecovery = cloudRecoveryRetryRequired || requestedRecoveryJobId !== null;
    const apiContext = captureApiRequestContext();
    const controller = new AbortController();
    pollingAbortRef.current?.abort();
    pollingAbortRef.current = controller;
    setRecoveryReady(false);
    setRecoveryError(null);

    void (async () => {
      try {
        const jobs = await listGenerationJobs(apiContext);
        if (disposed) return;
        recoveryLookupCompleted = true;
        const { active, videoReview, resumable, recovering, available } = selectCreationRecovery(jobs, requestedRecoveryJobId);
        setAvailableRecoveryJob(available);
        if (!recovering) {
          setResumableJob(null);
          setVideoReviewJob(null);
          setCloudRecoveryRetryRequired(false);
          setError(null);
          if (!file) {
            setStarted(false);
            setDone(false);
            setStageText('Ready to forge.');
          }
          setRecoveryReady(true);
          return;
        }
        recoverableJobFound = true;
        draftRestoreBlockedRef.current = true;
        setTier(recovering.tier);
        setCreationPackage(recovering.creationPackage ?? 'complete');
        setCreationFlow(creationFlowForResume(recovering.creationFlow));
        setActiveRenderer(recovering.rendererVersion ?? 'legacy-v1');
        setStarted(true);
        setDone(false);
        applyDurableJob(recovering);
        if (!active && videoReview) {
          setVideoReviewJob(videoReview);
          setResumableJob(null);
        } else if (!active && resumable) {
          setVideoReviewJob(null);
          setResumableJob(resumable);
        }
        const fighter = await getCloudFighter(recovering.fighterId, apiContext);
        if (disposed) return;
        if (!fighter?.photoHash) {
          throw new Error('The fighter for this preserved cloud generation could not be loaded.');
        }
        setName(fighter.name);
        setPhotoHash(fighter.photoHash);
        await downloadCloudFighterToLocal(fighter, apiContext, {
          includeArchivedVersions: false,
          includeRawAssets: false,
          allowIncomplete: true,
        });
        if (disposed) return;
        await refreshFromCache(fighter.photoHash, () => !disposed);
        if (disposed) return;
        setCloudRecoveryRetryRequired(false);
        if (!active && videoReview) {
          setVideoReviewJob(videoReview);
          setResumableJob(null);
          setError(null);
          setRunning(false);
          setStageText(
            videoReview.fullRunRestartRequired
              ? 'This older creation option has ended. Your saved versions remain in the gallery.'
              : videoReview.reviewStatus === 'awaiting_review'
              ? 'Generation paused safely for your review.'
              : videoReview.reviewStatus === 'rejected'
                ? 'The rejected run is archived. Your saved versions remain in the gallery.'
                : 'Approved. Continue when you are ready for the next action.',
          );
          setRecoveryReady(true);
          return;
        }
        if (!active && resumable) {
          setVideoReviewJob(null);
          setResumableJob(recovering);
          const paused = describePausedGeneration(recovering, pausedAttemptsForCharacter(jobs, recovering.fighterId));
          setPausedGenerationStuck(paused.stuck);
          setError(paused.message);
          setRunning(false);
          setRecoveryReady(true);
          return;
        }
        setResumableJob(null);
        setVideoReviewJob(null);
        setRunning(true);
        setError(null);
        const completed = await monitorDurableJob(recovering, apiContext, controller.signal);
        if (disposed) return;
        if (completed.status === 'failed' && completed.resumable) setResumableJob(completed);
        await finishDurableJob(completed, apiContext);
      } catch (err: any) {
        if (disposed || (err instanceof DOMException && err.name === 'AbortError')) return;
        const message = err?.message ? String(err.message) : 'Could not reconnect to cloud generation';
        if (
          retryingKnownRecovery ||
          durableRecoveryFailureNeedsRetry(recoveryLookupCompleted, recoverableJobFound)
        ) {
          setCloudRecoveryRetryRequired(true);
          setError(message);
          setStageText('Cloud generation could not be restored on this device.');
        } else {
          setRecoveryError(message);
          setStageText('Cloud generation status is temporarily unavailable.');
        }
      } finally {
        if (!disposed) {
          setRunning(false);
          setRecoveryReady(
            recoveryLookupCompleted || retryingKnownRecovery || recoverableJobFound,
          );
        }
      }
    })();

    return () => {
      disposed = true;
      controller.abort();
      if (pollingAbortRef.current === controller) pollingAbortRef.current = null;
    };
  }, [authSessionKey, authStatus, recoveryRetrySignal, requestedRecoveryJobId]);

  async function refreshFromCache(hash: string, isCurrent = () => true): Promise<{ meta: CachedMeta | null; sprites: CachedSprite[] }> {
    const [allMetas, nextSprites] = await Promise.all([
      getAllCachedMetas(),
      getAllSpritesForHash(hash),
    ]);
    const nextMeta = allMetas.find((item) => item.photoHash === hash && item.version === CACHE_VERSION) ?? null;
    if (isCurrent()) {
      setMeta(nextMeta);
      setSprites(nextSprites);
    }
    return { meta: nextMeta, sprites: nextSprites };
  }

  const handleStatus: StatusCallback = (status) => {
    const nextStage = describeStage(status);
    setStageText(nextStage);
    const nextPercent = stageToPercent(status);
    if (nextPercent !== null) setPercent(nextPercent);

    switch (status.stage) {
      case 'cached':
      case 'sprite_ready':
      case 'done':
        setPhotoHash(status.photoHash);
        void refreshFromCache(status.photoHash);
        break;
      case 'generating_sprites':
        setGenerating((current) => {
          if (current.has(status.animation)) return current;
          const next = new Set(current);
          next.add(status.animation);
          return next;
        });
        break;
    }

    if (status.stage === 'sprite_ready') {
      setGenerating((current) => {
        if (!current.has(status.animation)) return current;
        const next = new Set(current);
        next.delete(status.animation);
        return next;
      });
    }

    if (status.stage === 'error') {
      setError(status.message);
    }
  };

  function applyDurableJob(job: GenerationJob): void {
    setActiveRenderer(job.rendererVersion ?? 'legacy-v1');
    setStageText(describeGenerationJob(job));
    const progress = generationProgress(job);
    setServerProgress(progress);
    setPercent(progress.fraction ?? 0);
    // sprite:* is a saved checkpoint, not an animation still generating.
    setGenerating(new Set());
  }

  async function monitorDurableJob(
    initial: GenerationJob,
    apiContext: ReturnType<typeof captureApiRequestContext>,
    signal: AbortSignal,
  ): Promise<GenerationJob> {
    applyDurableJob(initial);
    if (initial.status === 'succeeded' || initial.status === 'failed' || initial.status === 'cancelled') {
      return initial;
    }
    let previewPromise = Promise.resolve();
    let lastPreview: string | null = null;
    const update = (job: GenerationJob) => {
      applyDurableJob(job);
      const checkpoint = generationPreviewCheckpoint(job);
      if (!checkpoint || checkpoint === lastPreview || signal.aborted) return;
      lastPreview = checkpoint;
      previewPromise = previewPromise.then(async () => {
        // Coalesce stale updates while a download is in flight. Content hashes
        // in the cloud importer skip all already cached images.
        if (lastPreview !== checkpoint || signal.aborted) return;
        const fighter = await getCloudFighter(job.fighterId, apiContext);
        if (!fighter?.photoHash || signal.aborted) return;
        await downloadCloudFighterToLocal(fighter, apiContext, {
          includeArchivedVersions: false, includeRawAssets: false, allowIncomplete: true,
        });
        if (signal.aborted) return;
        const next = await refreshFromCache(fighter.photoHash);
        setPhotoHash(fighter.photoHash);
        setSelection(current => current.kind === 'source' && current.source === 'original' && next.meta?.uprightViewBlob
          ? { kind: 'source', source: 'upright' } : current);
      }).catch((error) => {
        if (!signal.aborted) debugWarn('[Generation] Optional preview will retry at the next checkpoint:', error instanceof Error ? error.message : error);
      });
    };
    update(initial);
    const result = await waitForGenerationJob(initial.id, {
      context: apiContext,
      signal,
      onUpdate: update,
      onConnectionIssue: () => {
        setStageText('Connection lost. The cloud forge is still running; reconnecting...');
      },
    });
    await previewPromise;
    return result;
  }

  async function finishDurableJob(
    job: GenerationJob,
    apiContext: ReturnType<typeof captureApiRequestContext>,
  ): Promise<void> {
    if (job.creationFlow === 'video' && job.fullRunRestartRequired) {
      setVideoReviewJob(job);
      setResumableJob(null);
      setError(null);
      setStageText('This older creation option has ended. Your saved versions remain in the gallery.');
      setGenerating(new Set());
      return;
    }
    if (job.creationFlow === 'video' && job.status !== 'succeeded' && job.resumable) {
      setVideoReviewJob(null);
      setResumableJob(job);
      setError(
        `${job.errorMessage ?? 'Generation paused.'} ` +
        `${job.preservedArtifactCount} completed stages are preserved; resume continues without charging again.`,
      );
      setStageText('Video generation paused safely. Resume the preserved provider work when ready.');
      setGenerating(new Set());
      return;
    }
    if (job.status !== 'succeeded') {
      throw new Error(job.errorMessage ?? 'Generation stopped; review the job details or contact support.');
    }
    if (job.creationFlow === 'video' && job.reviewStatus === 'awaiting_review') {
      setVideoReviewJob(job);
      setResumableJob(null);
      setStageText('Generation paused safely. Review the private video and proposed frames.');
      setGenerating(new Set());
      return;
    }
    await syncCompletedFighter({ fighterId: job.fighterId, completion: 'generation', creationPackage: job.creationPackage, rendererVersion: job.rendererVersion }, apiContext);
  }

  async function finishApprovedVideoFighter(fighterId: string): Promise<void> {
    if (cloudRecoveryRetryRequired || !recoveryReady) return;
    const apiContext = captureApiRequestContext();
    try {
      await syncCompletedFighter({ fighterId, completion: 'video-final' }, apiContext);
      setVideoReviewJob(null);
    } catch (cause) {
      setStageText('Approval is saved in the cloud. This device still needs the fighter files.');
      throw cause;
    }
  }

  async function syncCompletedFighter(
    pending: PendingFighterSync,
    apiContext: ReturnType<typeof captureApiRequestContext>,
  ): Promise<void> {
    setPendingFighterSync(pending);
    setStageText(
      pending.completion === 'video-final'
        ? 'All actions approved. Downloading your fighter...'
        : 'Generation complete. Downloading your fighter...',
    );
    const fighter = await getCloudFighter(pending.fighterId, apiContext);
    if (!fighter?.photoHash) {
      throw new Error('Completed fighter could not be loaded from the cloud. No new generation was started.');
    }
    await downloadCloudFighterToLocal(fighter, apiContext);
    setName(fighter.name);
    setTier(fighter.qualityTier);
    setPhotoHash(fighter.photoHash);
    const cached = await refreshFromCache(fighter.photoHash);
    assertFighterReadyForMode(cached.sprites, fighter.name, pending.creationPackage === 'aura' ? 'aura' : 'fight');
    if (isTemplateAtlasRendererVersion(pending.rendererVersion)) {
      assertFighterReadyForMode(cached.sprites, fighter.name, 'aura');
      const missing = TEMPLATE_ATLAS_ANIMATION_NAMES.filter(name => !cached.sprites.some(sprite =>
        sprite.animationName === name && sprite.animationFormat === 'template-atlas-v1' && sprite.pngBlob.size > 0));
      if (missing.length) throw new Error(`Your character is saved, but this device still needs ${missing.length} animations. Retry the download.`);
    }
    setPendingFighterSync(null);
    setPercent(1);
    setServerProgress(null);
    setDone(true);
    setGenerating(new Set());
    setStageText(
      pending.completion === 'video-final'
        ? 'All video actions approved and synced!'
        : 'All sprites generated and synced!',
    );
  }

  async function retryPendingFighterSync(): Promise<void> {
    if (!pendingFighterSync || running) return;
    const pending = pendingFighterSync;
    draftRestoreBlockedRef.current = true;
    setRunning(true);
    setError(null);
    try {
      await syncCompletedFighter(pending, captureApiRequestContext());
      if (pending.completion === 'video-final') setVideoReviewJob(null);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : 'Fighter download failed';
      setError(`Fighter sync failed: ${detail}`);
      setStageText('Generation is complete in the cloud. This device still needs the fighter files.');
    } finally {
      setRunning(false);
    }
  }

  async function continueApprovedVideoJob(approvedJob: GenerationJob): Promise<void> {
    if (running || cloudRecoveryRetryRequired || !recoveryReady) return;
    if (!legalAccepted) {
      setError('Accept the generation terms before continuing preserved Video work.');
      return;
    }
    setRunning(true);
    setError(null);
    setStageText('Preparing the next video action without charging more credits...');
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
      setVideoReviewJob(null);
      const controller = new AbortController();
      pollingAbortRef.current?.abort();
      pollingAbortRef.current = controller;
      const completed = await monitorDurableJob(nextJob, apiContext, controller.signal);
      await finishDurableJob(completed, apiContext);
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
      setError(cause instanceof Error ? cause.message : 'The next video action could not start');
      setVideoReviewJob(approvedJob);
    } finally {
      setRunning(false);
    }
  }

  async function startDurable(apiContext: ReturnType<typeof captureApiRequestContext>): Promise<void> {
    if (!file) return;
    if (isPublicFigure === null) throw new Error('Choose whether this is a famous person before creating your character.');
    if (authStatus !== 'signed-in') throw new Error('Sign in before creating your character.');
    const rendererVersion = rendererForNewFighter(tier);
    setActiveRenderer(rendererVersion);
    const expectedCredits = expectedCreationCredits(tier, creationPackage, authStatus, billingProfile);
    if (expectedCredits === null) throw new Error('Check your account credits and eligibility before creating a character.');
    setStarted(true);
    setStageText('Preparing your cloud fighter...');
    const hash = await hashPhoto(file);
    setPhotoHash(hash);
    const fighterName = name.trim() || DEFAULT_NAME;
    const prepared = await prepareCloudFighterGeneration({
      name: fighterName,
      catchphrase: catchphrase.trim() || null,
      photoHash: hash,
      originalPhoto: file,
    }, apiContext);
    await downloadCloudFighterToLocal(prepared.fighter, apiContext, {
      includeArchivedVersions: false,
      includeRawAssets: false,
      allowIncomplete: true,
    });
    await refreshFromCache(hash);
    const authorization = await authorizeGeneration(
      tier,
      'fighter_generation',
      prepared.fighter.id,
      null,
      currentGenerationLegalAttestation(),
      apiContext,
      null,
      creationFlow,
      { creationPackage: 'complete', expectedCredits, rendererVersion },
    );
    if (!authorization.authorized || !authorization.purchaseId || !authorization.providerSessionId) {
      if (!authorization.authorized) {
        setStarted(false);
        setBillingProfile(null);
        setBillingRetrySignal((current) => current + 1);
      }
      throw new Error(authorization.error ?? 'Generation not authorized');
    }
    setStageText('Handing the forge to the cloud...');
    let job: GenerationJob;
    try {
      assertCreationFlowAcknowledged(creationFlow, authorization.creationFlow);
      assertGenerationRendererAcknowledged(rendererVersion, authorization.rendererVersion);
      job = await startGenerationJob({
        fighterId: prepared.fighter.id,
        purchaseId: authorization.purchaseId,
        providerSessionId: authorization.providerSessionId,
        creationFlow,
        creationPackage: 'complete',
        rendererVersion,
      }, apiContext);
    } catch (error) {
      try {
        await finishGenerationPurchase(
          authorization.purchaseId,
          false,
          prepared.fighter.id,
          apiContext,
        );
      } catch (settlementError: any) {
        debugWarn(
          '[Billing] Backend job ownership could not be confirmed during cleanup:',
          settlementError?.message ?? settlementError,
        );
      }
      throw error;
    }
    const controller = new AbortController();
    pollingAbortRef.current?.abort();
    pollingAbortRef.current = controller;
    const completed = await monitorDurableJob(job, apiContext, controller.signal);
    if (completed.status === 'failed' && completed.resumable) setResumableJob(completed);
    await finishDurableJob(completed, apiContext);
  }

  async function resumeDurable(
    failedJob: GenerationJob,
    apiContext: ReturnType<typeof captureApiRequestContext>,
  ): Promise<void> {
    const failedCreationFlow = creationFlowForResume(failedJob.creationFlow);
    const rendererVersion = failedJob.rendererVersion ?? 'legacy-v1';
    setStarted(true);
    setStageText(`Restoring ${failedJob.preservedArtifactCount} completed stages...`);
    const authorization = await authorizeGeneration(
      failedJob.tier,
      failedJob.operation,
      failedJob.fighterId,
      null,
      currentGenerationLegalAttestation(),
      apiContext,
      failedJob.id,
      failedCreationFlow,
      { creationPackage: failedJob.creationPackage, expansion: failedJob.expansion, rendererVersion },
    );
    if (
      !authorization.authorized ||
      authorization.mode !== 'continuation' ||
      !authorization.purchaseId ||
      !authorization.providerSessionId
    ) {
      throw new Error(authorization.error ?? 'Preserved generation could not be resumed');
    }
    let job: GenerationJob;
    try {
      assertCreationFlowAcknowledged(failedCreationFlow, authorization.creationFlow);
      assertGenerationRendererAcknowledged(rendererVersion, authorization.rendererVersion);
      job = await startGenerationJob({
        fighterId: failedJob.fighterId,
        purchaseId: authorization.purchaseId,
        providerSessionId: authorization.providerSessionId,
        creationFlow: failedCreationFlow,
        rendererVersion,
        creationPackage: failedJob.creationPackage,
        expansion: failedJob.expansion,
      }, apiContext);
    } catch (error) {
      try {
        await finishGenerationPurchase(
          authorization.purchaseId,
          false,
          failedJob.fighterId,
          apiContext,
        );
      } catch (settlementError: any) {
        debugWarn(
          '[Billing] Preserved job authorization could not be released:',
          settlementError?.message ?? settlementError,
        );
      }
      throw error;
    }
    setResumableJob(null);
    const controller = new AbortController();
    pollingAbortRef.current?.abort();
    pollingAbortRef.current = controller;
    const completed = await monitorDurableJob(job, apiContext, controller.signal);
    if (completed.status === 'failed' && completed.resumable) setResumableJob(completed);
    await finishDurableJob(completed, apiContext);
  }

  async function start() {
    if (pendingFighterSync) {
      await retryPendingFighterSync();
      return;
    }
    if (cloudRecoveryRetryRequired) {
      setError(null);
      setRecoveryError(null);
      setRecoveryReady(false);
      setRecoveryRetrySignal((current) => current + 1);
      return;
    }
    if (authStatus !== 'signed-in') {
      setError(authStatus === 'loading' ? 'Checking your account. No generation has started.' : 'Sign in to create and save your character.');
      return;
    }
    if ((!file && !resumableJob) || running || !turnstileReady || !legalAccepted || !recoveryReady) return;
    // Existing paid work resumes from its original job, not a new declaration.
    if (!resumableJob && isPublicFigure === null) {
      setError('Choose whether this is a famous person before creating your character.');
      setStarted(false);
      return;
    }
    if (!resumableJob && creationFlow === 'video') {
      setError('This earlier creation option is no longer offered. Reload to review the current options.');
      return;
    }
    draftRestoreBlockedRef.current = true;
    setRunning(true);
    setDone(false);
    setPendingFighterSync(null);
    setVideoReviewJob(null);
    setError(null);
    setPercent(0);
    generationStartedAt.current = Date.now();
    trackProductEvent('creation_started', { package: creationPackage, tier });
    setStageText('Starting pipeline...');
    setGenerating(new Set());
    let purchaseId: string | undefined;
    let purchaseCommitted = false;
    const apiContext = captureApiRequestContext();
    try {
      if (authStatus === 'signed-in') {
        if (resumableJob) await resumeDurable(resumableJob, apiContext);
        else await startDurable(apiContext);
        return;
      }
      let authorization;
      try {
        authorization = await authorizeGeneration(
          tier,
          'fighter_generation',
          null,
          requiresTurnstile ? turnstileToken : null,
          currentGenerationLegalAttestation(),
          apiContext,
          null,
          creationFlow,
          { creationPackage },
        );
      } finally {
        if (requiresTurnstile) {
          setTurnstileToken(null);
          setTurnstileResetSignal((current) => current + 1);
        }
      }
      if (!authorization.authorized) {
        throw new Error(authorization.error ?? 'Generation not authorized');
      }
      purchaseId = authorization.purchaseId;
      assertCreationFlowAcknowledged(creationFlow, authorization.creationFlow);
      if (!file) throw new Error('Choose a source photo before starting generation');
      setStarted(true);
      const hash = await runWithProviderSession(
        authorization.providerSessionId,
        (providerContext) => processCharacter(file, handleStatus, name.trim() || DEFAULT_NAME, {
          tier,
          apiContext: providerContext,
          creationPackage,
        }),
        apiContext,
      );
      setPhotoHash(hash);
      const cached = await refreshFromCache(hash);
      if (purchaseId && cached.meta) {
        cached.meta.pendingGenerationPurchaseId = purchaseId;
        cached.meta.updatedAt = Date.now();
        await setCachedMeta(cached.meta);
      }
      setPercent(1);
      setDone(true);
      await finishGenerationPurchase(purchaseId, true, null, apiContext);
      purchaseCommitted = true;
      setStageText('All sprites generated. Syncing cloud roster...');
      if (cached.meta) {
        try {
          const cloud = await syncFighterToCloud(cached.meta, cached.sprites, null, apiContext);
          if (cloud.status === 'synced') {
            setStageText(cloud.message ?? 'All sprites generated and synced!');
          } else if (cloud.status === 'signed_out') {
            setStageText('All sprites generated locally. Sign in to sync across devices.');
          } else {
            setStageText(`All sprites generated locally. Cloud sync failed: ${cloud.message ?? 'unknown error'}`);
          }
        } catch (syncErr: any) {
          setStageText(`All sprites generated locally. Cloud sync failed: ${syncErr?.message ?? 'unknown error'}`);
        }
      } else {
        setStageText('All sprites generated locally.');
      }
      setGenerating(new Set());
    } catch (err: any) {
      if (purchaseId && !purchaseCommitted) {
        try {
          await finishGenerationPurchase(purchaseId, false, null, apiContext);
        } catch (releaseErr: any) {
          debugWarn('[Billing] Failed to release generation purchase:', releaseErr?.message ?? releaseErr);
        }
      }
      const message = err?.message ? String(err.message) : 'Pipeline failed';
      setError(message);
      setStageText(`Error: ${message.slice(0, 120)}`);
    } finally {
      setRunning(false);
    }
  }

  function retry() {
    if (pendingFighterSync) {
      void retryPendingFighterSync();
      return;
    }
    if (cloudRecoveryRetryRequired) {
      setError(null);
      setRecoveryError(null);
      setRecoveryReady(false);
      setRecoveryRetrySignal((current) => current + 1);
      return;
    }
    if (!file && !resumableJob) return;
    setError(null);
    void start();
  }

  function choosePhotoAgain() {
    pollingAbortRef.current?.abort();
    draftRestoreBlockedRef.current = true;
    void clearCreationDraft(authSessionKey);
    setStarted(false);
    setDone(false);
    setError(null);
    setStageText('');
    setPercent(0);
    setPhotoHash(null);
    setMeta(null);
    setSprites([]);
    setGenerating(new Set());
    setResumableJob(null);
    setPausedGenerationStuck(false);
    setAvailableRecoveryJob(null);
    setRequestedRecoveryJobId(null);
    setCloudRecoveryRetryRequired(false);
    setRecoveryError(null);
    setPendingFighterSync(null);
    setSelection({ kind: 'source', source: 'original' });
    setLegalAccepted(false);
    setIsPublicFigure(null);
    setCreationFlow('original');
    setCreationPackage('complete');
    setServerProgress(null);
    setActiveRenderer(null);
  }

  const selectedAnimName = selection.kind === 'animation' ? selection.animationName : null;

  const { previewSprite, previewSourceBlob } = useFighterPreview(meta, sprites, selection);
  const safeName = (name.trim() || DEFAULT_NAME).replace(/[^a-z0-9]/gi, '_');
  const cachedSelectedSprite = selectedAnimName
    ? sprites.find((item) => item.animationName === selectedAnimName)
    : null;
  const rookieStatus = includedRookieStatus(authStatus, billingProfile, creationPackage);
  const selectedTier = qualityTierInfo(tier);
  const selectedQuote = quoteGenerationPackage(tier, creationPackage);
  const auraNeedsAccount = authStatus !== 'signed-in';
  const selectedUsesIncludedRookie = tier === 'rookie' && rookieStatus === 'included';
  const creditCheckPending = authStatus === 'signed-in'
    && expectedCreationCredits(tier, creationPackage, authStatus, billingProfile) === null;
  const billingCheckFailed = creditCheckPending && billingProfileChecked;
  const creditsNeeded = selectedTier && billingProfile
    ? Math.max(0, selectedQuote.creditCost - billingProfile.creditsBalance)
    : 0;
  const insufficientCredits = authStatus === 'signed-in'
    && Boolean(selectedTier)
    && Boolean(billingProfile)
    && !selectedUsesIncludedRookie
    && creditsNeeded > 0;
  const startLabel = insufficientCredits
    ? `Get ${creditsNeeded} More Credits`
    : creditCheckPending
      ? 'Checking Credits...'
    : tier === 'rookie' && rookieStatus === 'included'
    ? 'Create Free Rookie'
    : tier === 'rookie' && rookieStatus === 'checking'
      ? 'Create Rookie · Pass Checked At Start'
    : `Create ${creationPackage === 'aura' ? 'Aura' : 'complete character'} · ${selectedQuote.priceLabel}`.trim();

  const saveGif = async () => {
    if (!cachedSelectedSprite || !selectedAnimName) return;
    setStageText(`Encoding ${selectedAnimName}.gif...`);
    try {
      const gif = await exportAnimationGif(cachedSelectedSprite, selectedAnimName);
      downloadBlob(gif, `${safeName}_${selectedAnimName}.gif`);
      setStageText('GIF saved');
    } catch (err: any) {
      setStageText(err?.message ? `GIF failed: ${err.message}` : 'GIF failed');
    }
  };

  const saveAll = async () => {
    if (!meta) return;
    const sources: Array<[string, Blob | null | undefined]> = [
      ['original', meta.originalPhotoBlob],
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
  };

  if (!started && authStatus !== 'signed-in') {
    return <section className="create-app">
      <header className="roster-hero">
        <div><h1>Make yourself playable</h1><p className="roster-hero__copy">Account → Photo → Play</p></div>
        <div className="roster-hero__actions"><Button onClick={onBack}>Back</Button></div>
      </header>
      <div className="creation-account">
        <h2>{authStatus === 'loading' ? 'Checking your account…' : 'Start with your account'}</h2>
        <p>Sign in or join, then add your photo and name. Your character works in Aura, Fight and Rush and stays in your account.</p>
        <p className="creation-price-summary">First Rookie included if your account has not used it. After that, Rookie costs {quoteGenerationPackage('rookie', 'complete').creditCost} credits.</p>
        {authSlot ?? <p className="tier-picker__note">Character creation needs a live account. You can still play a free battle here.</p>}
        {onPlayTrial ? <TrialGameChoice onPlay={onPlayTrial} /> : null}
      </div>
    </section>;
  }

  if (!started) {
    return (
      <section className="create-app">
        <header className="roster-hero">
          <div>
            <h1>{auraEntry ? 'Create your Aura character' : 'Make Yourself Playable'}</h1>
            <p className="roster-hero__copy">
              One photo, 20 animations for Aura, Fight and Rush. Your next game stays selected.
            </p>
          </div>
          <div className="roster-hero__actions">
            <Button onClick={onBack}>Back</Button>
          </div>
        </header>

        <div className="create-intro" onChangeCapture={() => { draftRestoreBlockedRef.current = true; }}>
          <label className="create-form__field">
            <span>Character name</span>
            <input
              type="text"
              value={name}
              maxLength={48}
              onChange={(event) => setName(event.target.value)}
              placeholder={DEFAULT_NAME}
            />
          </label>
          <label className="create-form__field">
            <span>Catchphrase <small>optional</small></span>
            <input
              type="text"
              value={catchphrase}
              maxLength={60}
              onChange={(event) => setCatchphrase(event.target.value)}
              placeholder="Shown at the fight intro. Their line, their way."
            />
          </label>
          <label className="create-form__field">
            <span>Source Photo</span>
            <input
              type="file"
              accept="image/*"
              disabled={auraNeedsAccount}
              onChange={(event) => {
                setDraftMessage(null);
                if (!event.target.files?.[0]) void clearCreationDraft(authSessionKey);
                setFile(event.target.files?.[0] ?? null);
                setIsPublicFigure(null);
                setLegalAccepted(false);
                setResumableJob(null);
                setVideoReviewJob(null);
              }}
            />
          </label>
          {draftMessage ? <p role="status">{draftMessage}</p> : null}
          {availableRecoveryJob ? (
            <div>
              <p className="tier-picker__note">An earlier character has unfinished work. It stays saved while you create a new one.</p>
              <Button variant="secondary" disabled={running || !recoveryReady} onClick={() => {
                draftRestoreBlockedRef.current = true;
                setRecoveryReady(false);
                setRunning(true);
                setStarted(true);
                setError(null);
                setStageText('Loading previous work. No generation has started.');
                setRequestedRecoveryJobId(availableRecoveryJob.id);
              }}>Review Previous Work</Button>
            </div>
          ) : null}
          {file ? <p className="tier-picker__note">Photo selected: {file.name}</p> : null}
          <PublicFigureDeclaration
            value={isPublicFigure}
            disabled={running}
            onChange={(value) => {
              setIsPublicFigure(value);
              setLegalAccepted(false);
            }}
          />
          <details className="creation-advanced">
            <summary>Quality options · {selectedTier?.label}</summary>
          <fieldset className="tier-picker" aria-describedby="tier-picker-note">
            <legend className="tier-picker__legend">
              <span>Quality</span>
              {authStatus === 'signed-in' && billingProfile ? (
                <small>{billingProfile.creditsBalance} credits available</small>
              ) : null}
            </legend>
            {QUALITY_TIERS.map((item) => {
              const locked = lockPaidTiers && item.id !== 'rookie';
              const priceLabel = item.id !== 'rookie'
                ? quoteGenerationPackage(item.id, creationPackage).priceLabel
                : rookieStatus === 'included'
                  ? authStatus === 'signed-in' ? 'Included' : 'Free'
                  : rookieStatus === 'credits'
                    ? quoteGenerationPackage(item.id, creationPackage).priceLabel
                    : rookieStatus === 'account-required' ? 'Sign in to check your Rookie pass' : 'Checking account';
              const pitch = item.id === 'rookie'
                ? 'The full moveset, with compact detail. A quick way to make yourself playable.'
                : 'The same moveset, with more image detail available for each animation.';
              return (
                <label
                  key={item.id}
                  className={`tier-picker__option${tier === item.id ? ' is-active' : ''}`}
                >
                  <span className="tier-picker__choice">
                    <input
                      type="radio"
                      name="fighter-quality-tier"
                      value={item.id}
                      checked={tier === item.id}
                      disabled={locked}
                      onChange={() => setTier(item.id)}
                    />
                    <span>{item.label}</span>
                  </span>
                  <small>{locked ? `${quoteGenerationPackage(item.id, creationPackage).priceLabel} · Sign in` : priceLabel}</small>
                  <em>{locked ? 'Sign in to unlock paid quality.' : pitch}</em>
                </label>
              );
            })}
          </fieldset>
          <p className="tier-picker__note" id="tier-picker-note">
            Both qualities include all 20 animations. Champion dedicates more image area to each move; both preserve the same poses and timing.
          </p>
          </details>
          <p className="creation-price-summary"><strong>Aura + Fight + Rush · {selectedTier?.label}</strong><span>{auraNeedsAccount
            ? `Sign in to check your included first Rookie. After that, Rookie costs ${quoteGenerationPackage('rookie', 'complete').creditCost} credits.`
              : creditCheckPending ? 'Checking your account credits and eligibility. No generation has started.'
              : selectedUsesIncludedRookie ? 'Uses your included first Rookie. No credits charged.' : `${selectedQuote.creditCost} credits to create. Playing uses no generation credits.`}</span></p>
          {auraNeedsAccount ? <p className="create-recovery-error">An account is required to create and save your character. Sign in above to continue; playing the demo needs no account.</p> : null}
          {billingCheckFailed ? <div className="create-recovery-error" role="alert"><p>Your account credits and eligibility could not be checked.</p><button type="button" onClick={() => setBillingRetrySignal((current) => current + 1)}>Retry price check</button></div> : null}
          {requiresTurnstile ? (
            <TurnstileChallenge
              siteKey={turnstileSiteKey}
              resetSignal={turnstileResetSignal}
              onTokenChange={setTurnstileToken}
            />
          ) : null}
          <GenerationConsent
            checked={legalAccepted}
            disabled={running}
            onChange={setLegalAccepted}
            storageMode={authStatus === 'signed-in' ? 'account' : 'device'}
            onNavigate={onNavigateLegal}
          />
          {recoveryError ? (
            <div className="create-recovery-error" role="alert">
              <strong>Cloud check required</strong>
              <p>{recoveryError}</p>
              <button
                type="button"
                disabled={running}
                onClick={() => {
                  setRecoveryError(null);
                  setRecoveryRetrySignal((current) => current + 1);
                }}
              >
                Retry Cloud Check
              </button>
            </div>
          ) : null}
          {error ? <p className="create-intro__error" role="alert">{error}</p> : null}
          <button
            className="home-menu__action is-primary"
            disabled={running || auraNeedsAccount || creditCheckPending || isPublicFigure === null || (insufficientCredits
              ? !onGetCredits
              : !file || !name.trim() || !turnstileReady || !legalAccepted || !recoveryReady)}
            onClick={async () => {
              if (insufficientCredits) {
                let draftPersisted = true;
                if (file) {
                  draftPersisted = await saveCreationDraft(authSessionKey, { file, fileName: file.name, name, catchphrase, tier, creationPackage, creationFlow, isPublicFigure, savedAt: Date.now() });
                }
                onGetCredits?.(tier, creationPackage, draftPersisted);
                return;
              }
              void start();
            }}
          >
            <span>{auraNeedsAccount ? 'Sign in to create' : insufficientCredits || creditCheckPending
              ? startLabel
              : recoveryError
                ? 'Cloud Check Required'
                : !recoveryReady
                  ? 'Checking Cloud...'
                  : running
                    ? 'Authorizing...'
                    : startLabel}</span>
            <small>
              {isPublicFigure === null
                ? 'Choose whether this is a famous person to continue'
                : insufficientCredits
                ? `${selectedTier?.label ?? 'This tier'} needs ${selectedQuote.creditCost} credits · you have ${billingProfile?.creditsBalance ?? 0}`
                : file
                ? file.name
                : 'Pick a photo to continue'}
            </small>
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="create-app">
      <header className="roster-hero">
        <div>
          <p className="gallery-eyebrow">{done ? 'Ready' : error ? 'Failed' : 'Forging'}</p>
          <h1>{(name.trim() || DEFAULT_NAME).toUpperCase()}</h1>
          <p className="roster-hero__copy">{stageText}</p>
          {serverProgress && !done && !error ? (
            <p className="roster-hero__leave-note">
              This takes about 10 minutes. You can close this page: we keep building in the cloud,
              and your character will be waiting in My characters.
            </p>
          ) : null}
        </div>
        <div className="roster-hero__actions">
          <div className="gallery-hero__status" role="status" aria-live="polite">
            {serverProgress ? serverProgress.total > 0 ? `${serverProgress.completed}/${serverProgress.total} stages saved` : 'Waiting for progress' : `${Math.round(percent * 100)}%`}
          </div>
          {done && meta ? (
            <Button variant="ghost" onClick={() => void saveAll()}>Save All</Button>
          ) : null}
          <Button
            variant={done ? 'primary' : 'secondary'}
            disabled={running && authStatus !== 'signed-in'}
            onClick={done && photoHash ? () => onComplete(photoHash) : onBack}
          >
            {done ? completionLabel : running && authStatus !== 'signed-in' ? 'Running...' : 'Back'}
          </Button>
        </div>
      </header>

      <PipelineProgress percent={serverProgress ? serverProgress.fraction : percent} label={stageText} />

      {videoReviewJob ? (
        <>
          {videoReviewActionNeedsConsent ? (
            <GenerationConsent
              checked={legalAccepted}
              disabled={running}
              onChange={setLegalAccepted}
              onNavigate={onNavigateLegal}
            />
          ) : null}
          <VideoGenerationReviewGate
            jobId={videoReviewJob.id}
            disabled={
              running ||
              cloudRecoveryRetryRequired ||
              !recoveryReady
            }
            generationConsentAccepted={legalAccepted}
            onGenerationConsentRequiredChange={setVideoReviewDecisionRequiresConsent}
            fullRunRestartRequired={videoReviewJob.fullRunRestartRequired}
            onContinue={() => continueApprovedVideoJob(videoReviewJob)}
            onFinalApproval={() => finishApprovedVideoFighter(videoReviewJob.fighterId)}
            onCreateNew={() => window.location.assign(`/fighters/new?${buildCreationSearch({
              tier: 'rookie', creationPackage,
              returnTo: creationPackage === 'aura' ? 'aura' : 'gallery',
            })}`)}
            onRejected={() => {
              setStageText('Video rejected. It was not shared and no additional provider call was made.');
            }}
          />
        </>
      ) : null}

      {error ? (
        <div className="create-error">
          <strong role="alert">{error}</strong>
          {requiresTurnstile ? (
            <TurnstileChallenge
              siteKey={turnstileSiteKey}
              resetSignal={turnstileResetSignal}
              onTokenChange={setTurnstileToken}
            />
          ) : null}
          {resumableJob ? (
            <GenerationConsent
              checked={legalAccepted}
              disabled={running}
              onChange={setLegalAccepted}
              onNavigate={onNavigateLegal}
            />
          ) : null}
          <div className="gallery-actions">
            {pendingFighterSync ? (
              <button onClick={retry} disabled={running}>
                {running ? 'Syncing Fighter...' : 'Retry Fighter Sync'}
              </button>
            ) : cloudRecoveryRetryRequired ? (
              <>
                <button onClick={retry} disabled={running || !recoveryReady}>
                  {running || !recoveryReady ? 'Checking Cloud...' : 'Retry Cloud Recovery'}
                </button>
                {requestedRecoveryJobId ? (
                  <button onClick={onBack} disabled={running}>Leave Recovery</button>
                ) : null}
              </>
            ) : file || resumableJob ? (
              <button
                onClick={retry}
                disabled={running || !turnstileReady || (Boolean(resumableJob) && !legalAccepted)}
              >
                {resumableJob
                  ? legalAccepted ? 'Resume Preserved Work' : 'Accept Terms To Resume'
                  : 'Retry Pipeline'}
              </button>
            ) : (
              <button onClick={choosePhotoAgain} disabled={running}>
                Choose Photo Again
              </button>
            )}
            {resumableJob && pausedGenerationStuck ? (
              <>
                <button onClick={choosePhotoAgain} disabled={running}>Try A Different Photo</button>
                <a className="create-error__support" href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Character stuck')}`}>Contact us</a>
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      <FighterPreviewColumn
        animationNames={activeRenderer !== 'legacy-v1' ? TEMPLATE_ATLAS_ANIMATION_NAMES : undefined}
        meta={meta}
        sprites={sprites}
        selection={selection}
        onSelectionChange={setSelection}
        generating={generating}
        loading={
          running &&
          (selection.kind === 'source'
            ? !previewSourceBlob
            : !previewSprite || generating.has(selection.animationName))
        }
        loadingLabel={
          selection.kind === 'animation'
            ? `Generating ${animLabel(selection.animationName)}`
            : 'Generating'
        }
        emptyLabel={selection.kind === 'source' ? 'Missing source' : 'Waiting for pipeline'}
        safeName={safeName}
        onSaveGif={() => void saveGif()}
      />
    </section>
  );
}
