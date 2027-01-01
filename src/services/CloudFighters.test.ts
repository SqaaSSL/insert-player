import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./ApiClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ApiClient')>();
  return { ...actual, apiFetch: vi.fn() };
});

import { ApiRequestTimeoutError, apiFetch, captureApiRequestContext, configureApiAuth, type ApiRequestContext } from './ApiClient.ts';
import {
  CloudFighterRequestError,
  arcadeFighterPhotoHash,
  buildSpriteDownloadPlan,
  buildSpriteUploadPlan,
  cloneCommunityFighter,
  cloudPlayableSpriteRefs,
  cloudSpritesForImport,
  deleteCloudFighter,
  downloadArcadeFighterToLocal,
  downloadArcadeSpriteHighDensityToLocal,
  formatCloudRosterSyncStatus,
  getCloudFighter,
  isCompleteCloudFighterRoster,
  isCloudFighterReadyForMode,
  isSourceOnlyCloudFighter,
  listArcadeFighters,
  listCloudFighters,
  renameCloudFighter,
  reportCommunityFighter,
  selectPlayableCloudSprites,
  setCloudFighterPublic,
  shouldRefreshLocalFighter,
  syncFighterToCloud,
  type CloudFighter,
  type CloudSprite,
  type FingerprintedSprite,
} from './CloudFighters.ts';
import {
  closeSpriteCacheDatabase,
  configureSpriteCacheOwner,
  getAllSpritesForHash,
  getCachedMeta,
  hashPhoto,
  setCachedMeta,
  setCachedSprite,
  type CachedMeta,
  type CachedSprite,
} from './SpriteCache.ts';
import { AURA_ANIMATION_NAMES } from './FighterAssetPacks.ts';
import { PLAYABLE_ANIMATION_NAMES } from './PlayableFighterAssets.ts';

function candidate(
  versionId: string,
  createdAt: number,
  contentHash: string,
  qualityTier: CachedSprite['qualityTier'] = 'champion',
  animationFormat: CachedSprite['animationFormat'] = 'legacy',
): FingerprintedSprite {
  return {
    contentHash,
    rawContentHash: `${contentHash}-raw`,
    sprite: {
      ownerScope: 'user:test',
      versionId,
      photoHash: 'fighter-hash',
      animationName: 'walk',
      qualityTier,
      pngBlob: new Blob(['sprite']),
      rawPngBlob: new Blob(['raw']),
      frameWidth: 256,
      frameHeight: 256,
      frameCount: 8,
      animationFormat,
      processingVersion: 5,
      createdAt,
    },
  };
}

function cloudSprite(
  contentHash: string,
  qualityTier: CloudSprite['qualityTier'] = 'champion',
  animationFormat: CloudSprite['animationFormat'] = 'legacy',
): CloudSprite {
  return {
    animationName: 'walk',
    qualityTier,
    contentHash,
    rawContentHash: `${contentHash}-raw`,
    url: 'https://api.insertplayer.ai/assets/walk.png',
    rawUrl: 'https://api.insertplayer.ai/assets/walk-raw.png',
    frameWidth: 256,
    frameHeight: 256,
    frameCount: 8,
    animationFormat,
    processingVersion: 5,
  };
}

describe('buildSpriteUploadPlan', () => {
  it('promotes an archived current version without re-uploading its bytes', () => {
    const oldVersion = candidate('old', 1, 'old-hash');
    const current = candidate('current', 2, 'current-hash');

    const plan = buildSpriteUploadPlan(
      [current, oldVersion],
      [current],
      [cloudSprite('old-hash'), cloudSprite('current-hash')],
      [cloudSprite('old-hash')],
    );

    expect(plan).toEqual([{ kind: 'promote', candidate: current }]);
  });

  it('does no writes when cloud history and current pointers already match', () => {
    const current = candidate('current', 2, 'current-hash');
    expect(buildSpriteUploadPlan(
      [current],
      [current],
      [cloudSprite('current-hash')],
      [cloudSprite('current-hash')],
    )).toEqual([]);
  });

  it('uploads a missing historical version as archive and a missing current once', () => {
    const archived = candidate('archived', 1, 'archive-hash', 'contender');
    const current = candidate('current', 2, 'current-hash');

    expect(buildSpriteUploadPlan([archived, current], [current], [], [])).toEqual([
      { kind: 'upload', candidate: archived, setCurrent: false },
      { kind: 'upload', candidate: current, setCurrent: true },
    ]);
  });

  it('never promotes a newer higher-tier candidate outside the authoritative playable set', () => {
    const remoteCurrent = candidate('remote-current', 100, 'a'.repeat(64), 'contender');
    const pendingCandidate = candidate('pending-candidate', 200, 'b'.repeat(64), 'champion');

    expect(buildSpriteUploadPlan(
      [remoteCurrent, pendingCandidate],
      [remoteCurrent],
      [cloudSprite('a'.repeat(64), 'contender')],
      [cloudSprite('a'.repeat(64), 'contender')],
    )).toEqual([{ kind: 'upload', candidate: pendingCandidate, setCurrent: false }]);
  });

  it('uploads non-current history without moving a matching current pointer', () => {
    const archived = candidate('archived', 1, 'archive-hash');
    const current = candidate('current', 2, 'current-hash');

    expect(buildSpriteUploadPlan(
      [current, archived],
      [current],
      [cloudSprite('current-hash')],
      [cloudSprite('current-hash')],
    )).toEqual([{ kind: 'upload', candidate: archived, setCurrent: false }]);
  });

  it('treats an explicit dense playback contract as distinct from identical legacy bytes', () => {
    const dense = candidate('dense', 2, 'same-hash', 'champion', 'video-dense-v1');

    expect(buildSpriteUploadPlan(
      [dense],
      [dense],
      [cloudSprite('same-hash', 'champion', 'legacy')],
      [cloudSprite('same-hash', 'champion', 'legacy')],
    )).toEqual([{ kind: 'upload', candidate: dense, setCurrent: true }]);
  });

  it('treats corrected frame metadata as a distinct immutable interpretation', () => {
    const corrected = candidate('corrected', 2, 'same-hash');
    corrected.sprite.frameCount = 12;

    expect(buildSpriteUploadPlan(
      [corrected],
      [corrected],
      [cloudSprite('same-hash')],
      [cloudSprite('same-hash')],
    )).toEqual([{ kind: 'upload', candidate: corrected, setCurrent: true }]);
  });
});

describe('community clone responses', () => {
  beforeEach(() => {
    vi.mocked(apiFetch).mockReset();
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.insertplayer.test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('preserves cloned false when the fighter already exists in the roster', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({
      fighter: {
        id: 'existing-fighter',
        name: 'Existing Fighter',
        qualityTier: 'champion',
        public: false,
        sources: {},
        sprites: [],
      },
      cloned: false,
    }));

    await expect(cloneCommunityFighter('public/fighter', SYNC_CONTEXT)).resolves.toMatchObject({
      fighter: { id: 'existing-fighter' },
      cloned: false,
    });
    expect(vi.mocked(apiFetch)).toHaveBeenCalledWith(
      '/api/community/public%2Ffighter/clone',
      { method: 'POST' },
      SYNC_CONTEXT,
    );
  });
});

describe('buildSpriteDownloadPlan', () => {
  it('skips remote versions already present by content hash', () => {
    const local = candidate('local-version', 1, 'same-hash');
    expect(buildSpriteDownloadPlan(
      [cloudSprite('same-hash')],
      [local],
    )).toEqual([]);
  });

  it('downloads only a missing RAW blob for an imported version id', () => {
    const local = candidate('remote-version', 1, 'same-hash');
    local.sprite.rawPngBlob = undefined;
    const remote = { ...cloudSprite('same-hash'), id: 'remote-version' };
    expect(buildSpriteDownloadPlan([remote], [local])).toEqual([{
      remote,
      existing: local.sprite,
      downloadProcessed: false,
      downloadRaw: true,
    }]);
  });

  it('downloads both blobs for a genuinely missing remote version', () => {
    const remote = { ...cloudSprite('new-hash'), id: 'new-version' };
    expect(buildSpriteDownloadPlan([remote], [])).toEqual([{
      remote,
      existing: null,
      downloadProcessed: true,
      downloadRaw: true,
    }]);
  });

  it('defers raw-only work during the playable-first import', () => {
    const local = candidate('remote-version', 1, 'same-hash');
    local.sprite.rawPngBlob = undefined;
    const remote = { ...cloudSprite('same-hash'), id: 'remote-version' };

    expect(buildSpriteDownloadPlan([remote], [local], { includeRawAssets: false })).toEqual([]);
  });

  it('redownloads identical bytes when the remote playback contract changed', () => {
    const local = candidate('remote-version', 1, 'same-hash', 'champion', 'legacy');
    const remote = {
      ...cloudSprite('same-hash', 'champion', 'video-dense-v1'),
      id: 'remote-version',
    };

    expect(buildSpriteDownloadPlan([remote], [local])).toEqual([{
      remote,
      existing: null,
      downloadProcessed: true,
      downloadRaw: true,
    }]);
  });

  it('redownloads a public version with no content hash instead of trusting its stable id', () => {
    const local = candidate('remote-version', 1, 'old-hash');
    const remote = {
      ...cloudSprite('ignored-hash'),
      id: 'remote-version',
      contentHash: null,
      rawContentHash: null,
      rawUrl: null,
    };

    expect(buildSpriteDownloadPlan([remote], [local])).toEqual([{
      remote,
      existing: null,
      downloadProcessed: true,
      downloadRaw: false,
    }]);
  });
});

describe('official Arcade cache identity', () => {
  it('uses a deterministic account-scoped cache hash without exposing a private photo hash', () => {
    expect(arcadeFighterPhotoHash({
      id: 'fighter-official',
      name: 'Headline Fighter',
      qualityTier: 'champion',
      public: true,
      sources: {},
      sprites: [],
      arcade: {
        slug: 'headline-fighter',
        rank: 1,
        challengerLine: 'Fight the headline.',
        defaultPersonality: 'showboat',
        reference: {
          kind: 'licensed',
          sourceUrl: 'https://commons.wikimedia.org/wiki/File:Headline_Fighter.jpg',
          license: 'CC BY-SA 4.0',
          credit: 'Example Photographer (2026)',
        },
      },
    })).toBe('arcade:headline-fighter:fighter-official');
  });
});

describe('official Arcade template visibility', () => {
  beforeEach(() => {
    vi.mocked(apiFetch).mockReset();
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.insertplayer.test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('rejects Template Zero even if an API response accidentally marks it global', async () => {
    const fighter = (id: string, name: string, slug: string) => ({
      id,
      name,
      qualityTier: 'champion' as const,
      public: true,
      sources: {},
      sprites: [],
      arcade: {
        slug,
        rank: 1,
        challengerLine: 'Ready',
        defaultPersonality: 'balanced' as const,
        reference: {
          kind: 'generated' as const,
          sourceUrl: null,
          license: 'Internal',
          credit: 'Insert Player',
        },
      },
    });
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({
      fighters: [
        fighter('template-id', 'Template Zero', 'template-zero'),
        fighter('vanta-id', 'Vanta', 'vanta'),
      ],
    }));

    await expect(listArcadeFighters()).resolves.toMatchObject([{ id: 'vanta-id' }]);
  });
});

describe('official Arcade HQ sprite hydration', () => {
  beforeEach(async () => {
    await resetSyncCache();
    vi.mocked(apiFetch).mockReset();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await resetSyncCache();
  });

  it('adds the selected HQ gameplay sheet to the existing immutable cached version', async () => {
    const fighter = {
      id: 'fighter-official',
      name: 'Headline Fighter',
      qualityTier: 'champion' as const,
      public: true,
      sources: {},
      sprites: [] as CloudSprite[],
      arcade: {
        slug: 'headline-fighter',
        rank: 1,
        challengerLine: 'Fight the headline.',
        defaultPersonality: 'showboat' as const,
        reference: {
          kind: 'licensed' as const,
          sourceUrl: null,
          license: 'Licensed',
          credit: 'Studio',
        },
      },
    };
    const photoHash = arcadeFighterPhotoHash(fighter);
    await setCachedSprite({
      versionId: 'remote-idle-version',
      photoHash,
      animationName: 'idle',
      qualityTier: 'champion',
      pngBlob: new Blob(['runtime'], { type: 'image/png' }),
      frameWidth: 192,
      frameHeight: 256,
      frameCount: 8,
      animationFormat: 'video-dense-v1',
      processingVersion: 5,
      createdAt: 100,
    }, { preserveVersionId: true });
    const [cached] = await getAllSpritesForHash(photoHash);
    fighter.sprites = [{
      id: 'remote-idle-version',
      animationName: 'idle',
      qualityTier: 'champion',
      url: 'https://api.insertplayer.test/runtime.png',
      rawUrl: null,
      hqUrl: 'https://api.insertplayer.test/hq.png',
      frameWidth: 192,
      frameHeight: 256,
      frameCount: 8,
      hqFrameWidth: 768,
      hqFrameHeight: 1024,
      hqFrameCount: 8,
      animationFormat: 'video-dense-v1',
      processingVersion: 5,
      contentHash: cached.contentHash,
    }];
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response(
      new Blob(['hq-master'], { type: 'image/png' }),
      { status: 200 },
    ));

    await expect(downloadArcadeSpriteHighDensityToLocal(fighter, 'idle', SYNC_CONTEXT))
      .resolves.toBe(true);

    const [hydrated] = await getAllSpritesForHash(photoHash);
    expect(hydrated.versionId).toBe('remote-idle-version');
    expect(hydrated.rawFrameWidth).toBe(768);
    expect(hydrated.rawFrameHeight).toBe(1024);
    expect(hydrated.rawFrameCount).toBe(8);
    expect(await hydrated.rawPngBlob?.text()).toBe('hq-master');
    expect(vi.mocked(apiFetch)).toHaveBeenCalledTimes(1);
  });

  it('hydrates every HQ gameplay sheet for a capable fight without exposing raw URLs', async () => {
    const animationNames = [
      'idle', 'walk', 'high_punch', 'low_punch', 'high_kick', 'low_kick',
      'jump', 'crouch', 'hit', 'ko', 'victory',
    ];
    const runtimeBlob = new Blob(['runtime'], { type: 'image/png' });
    const contentHash = await hashPhoto(runtimeBlob);
    const fighter = {
      id: 'fighter-official-full',
      name: 'Headline Fighter',
      qualityTier: 'champion' as const,
      public: true,
      sources: {},
      sprites: animationNames.map((animationName, index): CloudSprite => ({
        id: `remote-${animationName}`,
        animationName,
        qualityTier: 'champion',
        url: `https://api.insertplayer.test/runtime/${animationName}.png`,
        rawUrl: null,
        hqUrl: `https://api.insertplayer.test/hq/${animationName}.png`,
        frameWidth: 192,
        frameHeight: 256,
        frameCount: 8,
        hqFrameWidth: 768,
        hqFrameHeight: 1024,
        hqFrameCount: 8,
        animationFormat: 'video-dense-v1',
        processingVersion: 5,
        contentHash,
        createdAt: new Date(100 + index).toISOString(),
      })),
      arcade: {
        slug: 'headline-fighter-full',
        rank: 1,
        challengerLine: 'Fight the headline.',
        defaultPersonality: 'showboat' as const,
        reference: {
          kind: 'licensed' as const,
          sourceUrl: null,
          license: 'Licensed',
          credit: 'Studio',
        },
      },
    };
    vi.mocked(apiFetch).mockImplementation(async (input) => new Response(
      String(input).includes('/hq/')
        ? new Blob(['hq-master'], { type: 'image/png' })
        : runtimeBlob,
      { status: 200 },
    ));

    await expect(downloadArcadeFighterToLocal(fighter, SYNC_CONTEXT, {
      includeHighResolutionAssets: true,
    })).resolves.toMatchObject({ spritesImported: 11, spritesSkipped: 0 });

    const cached = await getAllSpritesForHash(arcadeFighterPhotoHash(fighter));
    expect(cached).toHaveLength(11);
    expect(cached.every((sprite) => (
      sprite.rawPngBlob instanceof Blob &&
      sprite.rawFrameWidth === 768 &&
      sprite.rawFrameHeight === 1024 &&
      sprite.rawFrameCount === 8
    ))).toBe(true);
    const requestedUrls = vi.mocked(apiFetch).mock.calls.map(([input]) => String(input));
    expect(requestedUrls.filter((url) => url.includes('/hq/'))).toHaveLength(11);
    expect(fighter.sprites.every((sprite) => sprite.rawUrl === null)).toBe(true);
  });

  it('can hydrate only playable sheets for a latency-sensitive first match', async () => {
    const animationNames = [
      'idle', 'walk', 'high_punch', 'low_punch', 'high_kick', 'low_kick',
      'jump', 'crouch', 'hit', 'ko', 'victory',
    ];
    const runtimeBlob = new Blob(['runtime'], { type: 'image/png' });
    const contentHash = await hashPhoto(runtimeBlob);
    const fighter = {
      id: 'fighter-trial',
      name: 'Trial Fighter',
      qualityTier: 'champion' as const,
      public: true,
      sources: {
        side: 'https://api.insertplayer.test/sources/side.png',
        upright: 'https://api.insertplayer.test/sources/upright.png',
        crouch: 'https://api.insertplayer.test/sources/crouch.png',
      },
      sprites: animationNames.map((animationName, index): CloudSprite => ({
        id: `trial-${animationName}`,
        animationName,
        qualityTier: 'champion',
        url: `https://api.insertplayer.test/runtime/${animationName}.png`,
        rawUrl: null,
        hqUrl: `https://api.insertplayer.test/hq/${animationName}.png`,
        frameWidth: 192,
        frameHeight: 256,
        frameCount: 8,
        hqFrameWidth: 768,
        hqFrameHeight: 1024,
        hqFrameCount: 8,
        animationFormat: 'video-dense-v1',
        processingVersion: 5,
        contentHash,
        createdAt: new Date(100 + index).toISOString(),
      })),
      arcade: {
        slug: 'trial-fighter',
        rank: 1,
        challengerLine: 'First fight.',
        defaultPersonality: 'balanced' as const,
        reference: {
          kind: 'licensed' as const,
          sourceUrl: null,
          license: 'Licensed',
          credit: 'Studio',
        },
      },
    };
    vi.mocked(apiFetch).mockImplementation(async () => new Response(runtimeBlob, { status: 200 }));

    await expect(downloadArcadeFighterToLocal(fighter, SYNC_CONTEXT, {
      includeHighResolutionAssets: false,
      includeSourceAssets: false,
    })).resolves.toMatchObject({
      spritesImported: 11,
      optionalAssetsSkipped: 0,
      spritesSkipped: 0,
    });

    const requestedUrls = vi.mocked(apiFetch).mock.calls.map(([input]) => String(input));
    expect(requestedUrls).toHaveLength(11);
    expect(requestedUrls.every((url) => url.includes('/runtime/'))).toBe(true);
    expect(requestedUrls.some((url) => url.includes('/sources/'))).toBe(false);
    expect(requestedUrls.some((url) => url.includes('/hq/'))).toBe(false);
    const cached = await getAllSpritesForHash(arcadeFighterPhotoHash(fighter));
    expect(cached).toHaveLength(11);
    expect(cached.every((sprite) => !sprite.rawPngBlob)).toBe(true);
  });

  async function officialFighter(): Promise<CloudFighter> {
    const blob = new Blob(['runtime'], { type: 'image/png' });
    const contentHash = await hashPhoto(blob);
    return {
      id: 'official-trump', name: 'Donald Trump', qualityTier: 'champion', public: true,
      sources: { side: 'https://api.insertplayer.test/source.png' },
      sprites: PLAYABLE_ANIMATION_NAMES.map((animationName) => ({
        ...cloudSprite(contentHash), id: `official-${animationName}`, animationName,
        url: `https://api.insertplayer.test/runtime/${animationName}.png`,
        hqUrl: `https://api.insertplayer.test/hq/${animationName}.png`,
        hqFrameWidth: 768, hqFrameHeight: 1024, hqFrameCount: 8,
        rawUrl: 'https://api.insertplayer.test/private-raw.png', rawContentHash: null,
      })),
      arcade: {
        slug: 'donald-trump', rank: 1, challengerLine: 'Ready', defaultPersonality: 'balanced',
        reference: { kind: 'generated', sourceUrl: null, license: 'Internal', credit: 'Insert Player' },
      },
    };
  }

  it('fetches only the side view for the Fight portrait when source assets are otherwise skipped', async () => {
    const fighter = await officialFighter();
    vi.mocked(apiFetch).mockImplementation(async (input) => new Response(
      new Blob([String(input).includes('/source.png') ? 'side-view' : 'runtime'], { type: 'image/png' }),
      { status: 200 },
    ));

    await expect(downloadArcadeFighterToLocal(fighter, SYNC_CONTEXT, {
      gameMode: 'fight', includeSourceAssets: false, includePortraitSource: true, includeHighResolutionAssets: false,
    })).resolves.toMatchObject({ optionalAssetsSkipped: 0 });

    const requestedUrls = vi.mocked(apiFetch).mock.calls.map(([input]) => String(input));
    expect(requestedUrls.filter((url) => url.includes('/source.png'))).toHaveLength(1);
    expect(requestedUrls.some((url) => url.includes('/hq/'))).toBe(false);
    const meta = await getCachedMeta(arcadeFighterPhotoHash(fighter));
    expect(meta?.sideViewBlob).toBeTruthy();
    expect(meta?.originalPhotoBlob ?? null).toBeNull();
    expect(meta?.uprightViewBlob ?? null).toBeNull();
  });

  it('loads only Aura registration and finale moves for an official bundled performer, retaining HQ', async () => {
    const fighter = await officialFighter();
    const progress = vi.fn();
    vi.mocked(apiFetch).mockImplementation(async (input) => new Response(
      new Blob([String(input).includes('/hq/') ? 'hq-master' : 'runtime'], { type: 'image/png' }),
    ));
    await expect(downloadArcadeFighterToLocal(fighter, SYNC_CONTEXT, {
      gameMode: 'aura', includeSourceAssets: false, includeHighResolutionAssets: true, onProgress: progress,
    })).resolves.toMatchObject({ spritesImported: 3, spritesSkipped: 0 });

    const requests = vi.mocked(apiFetch).mock.calls.map(([input]) => String(input));
    expect(requests).toHaveLength(6);
    expect(requests.every((url) => /\/(idle|victory|ko)\.png$/.test(url))).toBe(true);
    const meta = await getCachedMeta(arcadeFighterPhotoHash(fighter));
    expect(meta).toMatchObject({ status: 'ready', cloudPublic: true, cloudFighterId: fighter.id });
    expect(meta?.animationsReady.sort()).toEqual(['idle', 'ko', 'victory']);
    expect(Object.keys(meta?.cloudPlayableSpriteRefs ?? {})).toHaveLength(PLAYABLE_ANIMATION_NAMES.length);
    expect(progress).toHaveBeenCalledWith({ phase: 'downloading', completed: 1, total: 3 });
    expect(progress).toHaveBeenLastCalledWith({ phase: 'ready', completed: 3, total: 3 });
    expect((await getAllSpritesForHash(arcadeFighterPhotoHash(fighter))).every((sprite) => sprite.rawPngBlob)).toBe(true);
  });

  it('preserves an already cached combat pack when preparing only Aura moves', async () => {
    const fighter = await officialFighter();
    vi.mocked(apiFetch).mockImplementation(async () => new Response(new Blob(['runtime'], { type: 'image/png' })));
    await downloadArcadeFighterToLocal(fighter, SYNC_CONTEXT, {
      gameMode: 'fight', includeSourceAssets: false, includeHighResolutionAssets: false,
    });
    vi.mocked(apiFetch).mockClear();
    await downloadArcadeFighterToLocal(fighter, SYNC_CONTEXT, {
      gameMode: 'aura', includeSourceAssets: false, includeHighResolutionAssets: false,
    });
    expect(apiFetch).not.toHaveBeenCalled();
    expect(await getAllSpritesForHash(arcadeFighterPhotoHash(fighter))).toHaveLength(PLAYABLE_ANIMATION_NAMES.length);
  });

  it('settles a cancelled body read without writing late assets or ready metadata', async () => {
    const fighter = await officialFighter();
    const controller = new AbortController();
    let releaseBody!: (blob: Blob) => void;
    let signal!: AbortSignal;
    let bodyStarted!: () => void;
    const started = new Promise<void>((resolve) => { bodyStarted = resolve; });
    vi.mocked(apiFetch).mockImplementation(async (_url, init) => {
      signal = init?.signal as AbortSignal;
      const response = new Response();
      vi.spyOn(response, 'blob').mockImplementation(() => {
        bodyStarted();
        return new Promise((resolve) => { releaseBody = resolve; });
      });
      return response;
    });
    const download = downloadArcadeFighterToLocal(fighter, SYNC_CONTEXT, {
      gameMode: 'aura', includeSourceAssets: false, includeHighResolutionAssets: false, signal: controller.signal,
    });
    const rejected = expect(download).rejects.toMatchObject({ name: 'AbortError' });
    await started;
    controller.abort();
    await rejected;
    expect(signal.aborted).toBe(true);
    releaseBody(new Blob(['runtime']));
    await Promise.resolve();
    expect(await getCachedMeta(arcadeFighterPhotoHash(fighter))).toBeNull();
    expect(await getAllSpritesForHash(arcadeFighterPhotoHash(fighter))).toEqual([]);
  });

  it('times out stalled sprite bodies instead of leaving preparation pending', async () => {
    const fighter = await officialFighter();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let bodyStarted!: () => void;
    const started = new Promise<void>((resolve) => { bodyStarted = resolve; });
    vi.mocked(apiFetch).mockImplementation(async () => {
      const response = new Response();
      vi.spyOn(response, 'blob').mockImplementation(() => {
        bodyStarted();
        return new Promise(() => {});
      });
      return response;
    });
    const download = downloadArcadeFighterToLocal(fighter, SYNC_CONTEXT, {
      gameMode: 'aura', includeSourceAssets: false, includeHighResolutionAssets: false, assetTimeoutMs: 100,
    });
    const rejected = expect(download).rejects.toBeInstanceOf(ApiRequestTimeoutError);
    await started;
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    expect(await getCachedMeta(arcadeFighterPhotoHash(fighter))).toBeNull();
  });

  it('rejects a response body after the auth session changes', async () => {
    const fighter = await officialFighter();
    const context = captureApiRequestContext();
    vi.mocked(apiFetch).mockImplementation(async () => {
      const response = new Response();
      vi.spyOn(response, 'blob').mockImplementation(async () => {
        configureApiAuth(async () => 'other-session');
        return new Blob(['runtime']);
      });
      return response;
    });
    try {
      await expect(downloadArcadeFighterToLocal(fighter, context, {
        gameMode: 'aura', includeSourceAssets: false, includeHighResolutionAssets: false,
      })).rejects.toMatchObject({ name: 'ApiSessionChangedError' });
      expect(await getCachedMeta(arcadeFighterPhotoHash(fighter))).toBeNull();
    } finally {
      configureApiAuth(null);
    }
  });
});

describe('selectPlayableCloudSprites', () => {
  it('selects one highest-tier current sprite per animation', () => {
    const sprites = [
      { ...cloudSprite('idle-rookie', 'rookie'), animationName: 'idle' },
      { ...cloudSprite('walk-contender', 'contender'), animationName: 'walk' },
      { ...cloudSprite('idle-champion', 'champion'), animationName: 'idle' },
      { ...cloudSprite('walk-rookie', 'rookie'), animationName: 'walk' },
    ];

    expect(selectPlayableCloudSprites(sprites).map((sprite) => [
      sprite.animationName,
      sprite.qualityTier,
    ])).toEqual([
      ['idle', 'champion'],
      ['walk', 'contender'],
    ]);
  });

  it('uses the newest current pointer when an animation has equal-tier entries', () => {
    const older = {
      ...cloudSprite('older', 'champion'),
      createdAt: '2026-08-18T10:00:00.000Z',
    };
    const newer = {
      ...cloudSprite('newer', 'champion'),
      createdAt: '2026-08-18T11:00:00.000Z',
    };

    expect(selectPlayableCloudSprites([older, newer])).toEqual([newer]);
  });
});

describe('cloud roster sync status', () => {
  const fighter = {
    id: 'fighter-cloud',
    name: 'Nova QA',
    photoHash: 'fighter-hash',
    qualityTier: 'champion' as const,
    public: false,
    sources: {},
    sprites: [],
  };

  it('recognizes a preserved source-only fighter as an unfinished draft', () => {
    expect(isSourceOnlyCloudFighter(fighter)).toBe(true);
    expect(isSourceOnlyCloudFighter({
      ...fighter,
      spriteVersions: [{ ...cloudSprite('archived'), animationName: 'idle' }],
    })).toBe(false);
  });

  it('requires six usable current Aura performances instead of a complete Fight roster', () => {
    const fightSprites = PLAYABLE_ANIMATION_NAMES.map((animationName) => ({ ...cloudSprite(animationName), animationName }));
    const auraSprites = AURA_ANIMATION_NAMES.map((animationName) => ({ ...cloudSprite(animationName), animationName }));
    expect(isCloudFighterReadyForMode({ ...fighter, sprites: fightSprites }, 'fight')).toBe(true);
    expect(isCloudFighterReadyForMode({ ...fighter, sprites: fightSprites }, 'aura')).toBe(false);
    expect(isCloudFighterReadyForMode({ ...fighter, sprites: auraSprites }, 'aura')).toBe(true);
    expect(isCloudFighterReadyForMode({ ...fighter, sprites: auraSprites.slice(1), spriteVersions: auraSprites }, 'aura')).toBe(false);
    expect(isCloudFighterReadyForMode({
      ...fighter, sprites: auraSprites.map((sprite, index) => index === 0 ? { ...sprite, url: null } : sprite),
    }, 'aura')).toBe(false);
  });

  it('includes the official reviewed Aura bundle but does not qualify a same-named private fighter', () => {
    const official = {
      ...fighter, id: 'official-trump', name: 'Donald Trump', public: true,
      arcade: { slug: 'donald-trump', rank: 1, challengerLine: '', defaultPersonality: 'balanced' as const,
        reference: { kind: 'licensed' as const, sourceUrl: null, license: '', credit: '' } },
    };
    expect(isCloudFighterReadyForMode(official, 'aura')).toBe(true);
    expect(isCloudFighterReadyForMode({ ...official, public: false }, 'aura')).toBe(false);
    expect(isCloudFighterReadyForMode({ ...official, arcade: undefined }, 'aura')).toBe(false);
  });

  it('accepts a complete current capability pack and never counts archived private versions', () => {
    const animationNames = [
      'idle', 'walk', 'high_punch', 'low_punch', 'high_kick', 'low_kick',
      'jump', 'crouch', 'hit', 'ko', 'victory',
    ];
    const completeSprites = animationNames.map((animationName) => ({
      ...cloudSprite(`current-${animationName}`),
      animationName,
    }));

    expect(isCompleteCloudFighterRoster({ ...fighter, sprites: completeSprites })).toBe(true);
    expect(isCompleteCloudFighterRoster({
      ...fighter,
      sprites: AURA_ANIMATION_NAMES.map((animationName) => ({
        ...cloudSprite(`aura-${animationName}`),
        animationName,
      })),
    })).toBe(true);
    expect(isCompleteCloudFighterRoster({
      ...fighter,
      sprites: completeSprites.map((sprite, index) => index === 0 ? { ...sprite, url: null } : sprite),
    })).toBe(false);
    expect(isCompleteCloudFighterRoster({
      ...fighter,
      sprites: completeSprites.slice(0, 1),
      spriteVersions: completeSprites,
    })).toBe(false);
    expect(cloudSpritesForImport({
      ...fighter,
      sprites: completeSprites.slice(0, 1),
      spriteVersions: completeSprites,
    }, {
      includeArchivedVersions: false,
    })).toHaveLength(1);
    expect(() => cloudSpritesForImport({
      ...fighter,
      sprites: completeSprites,
      spriteVersions: [
        ...completeSprites,
        { ...completeSprites[0], id: 'private-candidate', contentHash: 'private-candidate' },
      ],
    }, {
      includeArchivedVersions: true,
    })).toThrow(/cannot be imported into the playable cache/i);
  });

  it('reports unfinished fighters without presenting them as download failures', () => {
    expect(formatCloudRosterSyncStatus({
      imported: 0,
      updated: 0,
      drafts: 7,
      failed: 0,
    })).toBe('7 unfinished fighters are safely stored for regeneration');
  });

  it('keeps real download failures and successful imports higher priority', () => {
    expect(formatCloudRosterSyncStatus({
      imported: 0,
      updated: 0,
      drafts: 7,
      failed: 1,
    })).toBe('Cloud sync incomplete: 1 fighter could not be downloaded');
    expect(formatCloudRosterSyncStatus({
      imported: 2,
      updated: 1,
      drafts: 7,
      failed: 0,
    })).toBe('Cloud synced: 2 imported, 1 updated');
  });
});

describe('shouldRefreshLocalFighter', () => {
  it('refreshes a migrated cloud fighter that has no exact current bindings', () => {
    expect(shouldRefreshLocalFighter({
      id: 'fighter-cloud',
      name: 'Nova QA',
      photoHash: 'fighter-hash',
      qualityTier: 'champion',
      public: false,
      sources: {},
      sprites: [{ ...cloudSprite('a'.repeat(64)), animationName: 'idle' }],
      updatedAt: '2026-08-19T02:00:00.000Z',
    }, {
      photoHash: 'fighter-hash',
      version: 1,
      characterName: 'Nova QA',
      qualityTier: 'champion',
      cloudFighterId: 'fighter-cloud',
      cloudSpriteVersionCount: 1,
      status: 'ready',
      animationsReady: ['idle'],
      createdAt: Date.parse('2026-08-19T01:00:00.000Z'),
      updatedAt: Date.parse('2026-08-19T02:00:00.000Z'),
    } as CachedMeta)).toBe(true);
  });

  it('does not refresh the playable cache solely for a new archived private version', () => {
    const currentHash = 'a'.repeat(64);
    const fighter = {
      id: 'fighter-cloud',
      name: 'Nova QA',
      photoHash: 'fighter-hash',
      qualityTier: 'champion' as const,
      public: false,
      sources: {},
      sprites: [{ ...cloudSprite(currentHash), animationName: 'idle' }],
      spriteVersions: [
        { ...cloudSprite(currentHash), animationName: 'idle' },
        { ...cloudSprite('archived'), animationName: 'idle' },
      ],
      updatedAt: '2026-08-19T02:00:00.000Z',
    };
    const existing = {
      photoHash: 'fighter-hash',
      version: 1,
      characterName: 'Nova QA',
      qualityTier: 'champion' as const,
      cloudFighterId: 'fighter-cloud',
      cloudSpriteVersionCount: 1,
      cloudPlayableSpriteRefs: cloudPlayableSpriteRefs(fighter.sprites),
      status: 'ready' as const,
      animationsReady: ['idle'],
      createdAt: Date.parse('2026-08-19T01:00:00.000Z'),
      updatedAt: Date.parse('2026-08-19T02:00:00.000Z'),
    } as CachedMeta;

    expect(shouldRefreshLocalFighter(fighter, existing)).toBe(false);
  });

  it('uses timestamps and playback metadata when a lightweight list omits content hashes', () => {
    const detailed = {
      ...cloudSprite('a'.repeat(64)),
      id: 'current-idle',
      animationName: 'idle',
    };
    const summary = {
      ...detailed,
      contentHash: null,
      rawContentHash: null,
    };
    const existing = {
      photoHash: 'fighter-hash',
      version: 1,
      characterName: 'Nova QA',
      qualityTier: 'champion' as const,
      cloudFighterId: 'fighter-cloud',
      cloudSpriteVersionCount: 1,
      cloudPlayableSpriteRefs: cloudPlayableSpriteRefs([detailed]),
      status: 'ready' as const,
      animationsReady: ['idle'],
      createdAt: Date.parse('2026-08-19T01:00:00.000Z'),
      updatedAt: Date.parse('2026-08-19T02:00:00.000Z'),
    } as CachedMeta;

    expect(shouldRefreshLocalFighter({
      id: 'fighter-cloud',
      name: 'Nova QA',
      photoHash: 'fighter-hash',
      qualityTier: 'champion',
      public: false,
      sources: {},
      sprites: [summary],
      updatedAt: '2026-08-19T02:00:00.000Z',
    }, existing)).toBe(false);
  });

  it('does not confuse three tier pointers with missing animation names', () => {
    const names = ['idle', 'walk', 'high_punch'];
    const sprites = (['rookie', 'contender', 'champion'] as const).flatMap((tier) =>
      names.map((name) => ({ ...cloudSprite('a'.repeat(64), tier), animationName: name })),
    );
    expect(shouldRefreshLocalFighter({
      id: 'fighter-cloud',
      name: 'Nova QA',
      photoHash: 'fighter-hash',
      qualityTier: 'champion',
      public: false,
      sources: {},
      sprites,
      updatedAt: '2026-08-19T02:00:00.000Z',
    }, {
      photoHash: 'fighter-hash',
      version: 1,
      originalPhotoBlob: null,
      sideViewBlob: null,
      sideViewRawBlob: null,
      uprightViewBlob: null,
      uprightViewRawBlob: null,
      sideViewCleanBlob: null,
      crouchViewBlob: null,
      crouchViewRawBlob: null,
      crouchViewCleanBlob: null,
      noBgBlob: null,
      characterName: 'Nova QA',
      qualityTier: 'champion',
      cloudFighterId: 'fighter-cloud',
      cloudSpriteVersionCount: sprites.length,
      cloudPlayableSpriteRefs: cloudPlayableSpriteRefs(sprites),
      status: 'ready',
      animationsReady: names,
      createdAt: Date.parse('2026-08-19T01:00:00.000Z'),
      updatedAt: Date.parse('2026-08-19T02:00:00.000Z'),
    } as CachedMeta)).toBe(false);
  });
});

const SYNC_CACHE_DB_NAME = 'ai-street-fighter';
const SYNC_PHOTO_HASH = 'sync-original-photo';
const SYNC_CONTEXT: ApiRequestContext = {
  authRevision: -1,
  tokenGetter: null,
  providerSessionId: null,
  detached: true,
  apiBaseUrl: 'https://api.insertplayer.test',
};

function syncMeta(): CachedMeta {
  return {
    photoHash: SYNC_PHOTO_HASH,
    version: 1,
    originalPhotoBlob: null,
    sideViewBlob: null,
    sideViewRawBlob: null,
    uprightViewBlob: null,
    uprightViewRawBlob: null,
    sideViewCleanBlob: null,
    crouchViewBlob: null,
    crouchViewRawBlob: null,
    crouchViewCleanBlob: null,
    noBgBlob: null,
    characterName: 'Original Local Fighter',
    qualityTier: 'champion',
    status: 'ready',
    animationsReady: ['walk'],
    createdAt: 100,
    updatedAt: 100,
  };
}

function syncSprite(): CachedSprite {
  const pngBytes = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x61, 0x75, 0x74, 0x68,
  ]);
  return {
    versionId: 'local-current-walk',
    photoHash: SYNC_PHOTO_HASH,
    animationName: 'walk',
    qualityTier: 'champion',
    pngBlob: new Blob([pngBytes], { type: 'image/png' }),
    frameWidth: 256,
    frameHeight: 256,
    frameCount: 8,
    animationFormat: 'legacy',
    processingVersion: 5,
    createdAt: 100,
  };
}

function createdCloudFighter() {
  return {
    fighter: {
      id: 'cloud-fighter-created',
      name: 'Original Local Fighter',
      photoHash: SYNC_PHOTO_HASH,
      qualityTier: 'champion' as const,
      public: false,
      sources: {},
      sourceHashes: {},
      sprites: [],
      spriteVersions: [],
    },
  };
}

async function resetSyncCache(): Promise<void> {
  await closeSpriteCacheDatabase();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(SYNC_CACHE_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Sync cache test database deletion was blocked'));
  });
  configureSpriteCacheOwner(null);
}

describe('cloud authentication and temporary availability', () => {
  beforeEach(() => {
    vi.mocked(apiFetch).mockReset();
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.insertplayer.test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['list', () => listCloudFighters(SYNC_CONTEXT)],
    ['get', () => getCloudFighter('cloud-id', SYNC_CONTEXT)],
    ['share', () => setCloudFighterPublic('cloud-id', true, SYNC_CONTEXT)],
    ['rename', () => renameCloudFighter('cloud-id', 'Nova', SYNC_CONTEXT)],
    ['clone', () => cloneCommunityFighter('source-id', SYNC_CONTEXT)],
    ['report', () => reportCommunityFighter('source-id', 'spam', '', SYNC_CONTEXT)],
  ])('surfaces %s HTTP 503 as a retryable error', async (_operation, invoke) => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(
      { error: 'Temporary cloud outage' },
      { status: 503 },
    ));

    await expect(invoke()).rejects.toMatchObject({
      name: 'CloudFighterRequestError',
      status: 503,
      retryable: true,
      message: expect.stringContaining('Temporary cloud outage'),
    } satisfies Partial<CloudFighterRequestError>);
  });

  it('returns a retryable failed result for cloud delete HTTP 503', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(
      { error: 'Temporary cloud outage' },
      { status: 503 },
    ));

    await expect(deleteCloudFighter('cloud-id', SYNC_CONTEXT)).resolves.toEqual({
      status: 'failed',
      retryable: true,
      message: 'Temporary cloud outage',
    });
  });

  it('keeps HTTP 404 delete idempotent and confirmed', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({}, { status: 404 }));
    await expect(deleteCloudFighter('cloud-id', SYNC_CONTEXT)).resolves.toMatchObject({
      status: 'synced',
      fighterId: 'cloud-id',
    });
  });

  it('returns a retryable failed result when initial cloud sync receives HTTP 503', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(
      { error: 'Temporary cloud outage' },
      { status: 503 },
    ));

    await expect(syncFighterToCloud(syncMeta(), [syncSprite()], null, SYNC_CONTEXT))
      .resolves.toEqual({
        status: 'failed',
        retryable: true,
        message: 'Temporary cloud outage',
      });
  });

  it('still maps HTTP 401 to signed-out semantics', async () => {
    vi.mocked(apiFetch).mockResolvedValue(Response.json({}, { status: 401 }));

    await expect(listCloudFighters(SYNC_CONTEXT)).resolves.toEqual([]);
    await expect(getCloudFighter('cloud-id', SYNC_CONTEXT)).resolves.toBeNull();
    await expect(setCloudFighterPublic('cloud-id', true, SYNC_CONTEXT)).resolves.toBeNull();
    await expect(renameCloudFighter('cloud-id', 'Nova', SYNC_CONTEXT)).resolves.toBeNull();
    await expect(cloneCommunityFighter('source-id', SYNC_CONTEXT)).resolves.toBeNull();
    await expect(reportCommunityFighter('source-id', 'spam', '', SYNC_CONTEXT))
      .resolves.toEqual({ status: 'signed_out' });
    await expect(deleteCloudFighter('cloud-id', SYNC_CONTEXT)).resolves.toMatchObject({
      status: 'signed_out',
    });
    await expect(syncFighterToCloud(syncMeta(), [syncSprite()], null, SYNC_CONTEXT))
      .resolves.toMatchObject({ status: 'signed_out' });
  });
});

describe('first cloud association preserves the authoritative local playable set', () => {
  beforeEach(async () => {
    await resetSyncCache();
    vi.mocked(apiFetch).mockReset();
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.insertplayer.test');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await resetSyncCache();
  });

  it('keeps Original sprites playable when the first sprite upload fails after cloud creation', async () => {
    const meta = syncMeta();
    const sprite = syncSprite();
    await setCachedMeta(meta);
    await setCachedSprite(sprite, { preserveVersionId: true });
    const playableBeforeSync = await getAllSpritesForHash(SYNC_PHOTO_HASH);
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(Response.json(createdCloudFighter()))
      .mockRejectedValueOnce(new Error('sprite upload unavailable'));

    await expect(syncFighterToCloud(meta, playableBeforeSync, null, SYNC_CONTEXT))
      .rejects.toThrow('sprite upload unavailable');

    expect(vi.mocked(apiFetch)).toHaveBeenCalledTimes(2);
    expect((await getAllSpritesForHash(SYNC_PHOTO_HASH)).map((item) => item.versionId))
      .toEqual(['local-current-walk']);
    const persisted = await getCachedMeta(SYNC_PHOTO_HASH);
    expect(persisted?.cloudFighterId).toBe('cloud-fighter-created');
    expect(persisted?.cloudPlayableSpriteRefs?.walk.contentHash)
      .toBe(await hashPhoto(sprite.pngBlob));
  });

  it('keeps successful first sync pinned to the exact authoritative sprite hash', async () => {
    const meta = syncMeta();
    const sprite = syncSprite();
    await setCachedMeta(meta);
    await setCachedSprite(sprite, { preserveVersionId: true });
    const playableBeforeSync = await getAllSpritesForHash(SYNC_PHOTO_HASH);
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(Response.json(createdCloudFighter()))
      .mockResolvedValueOnce(Response.json({ ok: true }));

    await expect(syncFighterToCloud(meta, playableBeforeSync, null, SYNC_CONTEXT))
      .resolves.toMatchObject({ status: 'synced', fighterId: 'cloud-fighter-created' });

    expect((await getAllSpritesForHash(SYNC_PHOTO_HASH)).map((item) => item.versionId))
      .toEqual(['local-current-walk']);
    expect((await getCachedMeta(SYNC_PHOTO_HASH))?.cloudPlayableSpriteRefs?.walk.contentHash)
      .toBe(await hashPhoto(sprite.pngBlob));
  });
});
