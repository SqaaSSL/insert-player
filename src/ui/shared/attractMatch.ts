import { arcadeFighterPhotoHash, type CloudFighter } from '../../services/CloudFighters.ts';
import type { MatchSceneData } from '../../game/match/MatchConfig.ts';
import { resolveRosterStageThemeId } from '../../game/match/StageConfig.ts';
import { selectTrialFighters, type TrialFighterPair } from './trialMatch.ts';

/** The demo's Player One: the one whose selfie the cabinet shows next to the fight. */
export const ATTRACT_PLAYER_SLUG = 'casual';
/** The demo's rival; the trial fallback (Trump) steps in when she is missing. */
export const ATTRACT_RIVAL_SLUG = 'rosalia-v2';

/** Public selfie and fighter still for the proof card, by Arcade slug. */
export const ATTRACT_PROOF: Record<string, { photo: string; still: string; alt: string; caption: string }> = {
  casual: {
    photo: '/assets/landing-panel-photo2-2de4f7af.webp',
    still: '/assets/landing-panel-fighter2-e9c8ad75.webp',
    alt: 'A selfie of a man in a grey hoodie',
    caption: 'That’s him in the hoodie, with every move.',
  },
  'player-one': {
    photo: '/assets/landing-panel-photo-a6cda804.webp',
    still: '/assets/landing-panel-fighter-c2d0a569.webp',
    alt: 'A selfie of a man in a black jacket',
    caption: 'That’s him in the jacket, with every move.',
  },
};

function bySlug(fighters: CloudFighter[], slug: string): CloudFighter | undefined {
  return fighters.find((fighter) => fighter.public && fighter.arcade?.slug === slug);
}

/**
 * The attract pairing: Antonio, slug casual (whose selfie the proof card shows) against
 * Rosalía. Anything missing falls back to the trial pairing so the demo
 * never waits on a specific fighter.
 */
export function selectAttractFighters(fighters: CloudFighter[]): TrialFighterPair {
  const fallback = selectTrialFighters(fighters);
  const player = bySlug(fighters, ATTRACT_PLAYER_SLUG) ?? fallback.player;
  const rival = bySlug(fighters, ATTRACT_RIVAL_SLUG);
  const opponent = rival && rival.id !== player?.id ? rival
    : fallback.opponent && fallback.opponent.id !== player?.id ? fallback.opponent
    : fallback.player && fallback.player.id !== player?.id ? fallback.player : null;
  return { player, opponent };
}

export type AttractMatchData = MatchSceneData & { experience: 'attract'; cpuVsCpu: true; roundsToWin: 1 };

/** CPU vs CPU, one round, both personalities with flair, on P1's signature stage. */
export function buildAttractMatchData({ player, opponent }: TrialFighterPair, seed: number): AttractMatchData {
  return {
    experience: 'attract',
    gameMode: 'fight',
    roundsToWin: 1,
    vsAI: true,
    cpuVsCpu: true,
    p1PhotoHash: player ? arcadeFighterPhotoHash(player) : undefined,
    p2PhotoHash: opponent ? arcadeFighterPhotoHash(opponent) : undefined,
    p1CloudFighterId: player?.id ?? null,
    p2CloudFighterId: opponent?.id ?? null,
    p1Name: player?.name ?? 'Player One',
    p2Name: opponent?.name ?? 'CPU Rival',
    p1Line: player?.catchphrase ?? player?.arcade?.challengerLine ?? null,
    p2Line: opponent?.catchphrase ?? opponent?.arcade?.challengerLine ?? null,
    p1PersonalityId: player?.arcade?.defaultPersonality ?? 'showboat',
    p2PersonalityId: opponent?.arcade?.defaultPersonality ?? 'brawler',
    stageId: resolveRosterStageThemeId({
      manualStageId: null,
      hasCustomPhotoStage: false,
      p1ArcadeSlug: player?.arcade?.slug,
      p2ArcadeSlug: opponent?.arcade?.slug,
    }) ?? 'insert-player-arena',
    seed,
  };
}

/** The proof card for whichever demo fighter has a public selfie, Player One first. */
export function attractProofFor(pair: TrialFighterPair): { fighter: CloudFighter; proof: typeof ATTRACT_PROOF[string] } | null {
  for (const fighter of [pair.player, pair.opponent]) {
    const slug = fighter?.arcade?.slug;
    if (fighter && slug && ATTRACT_PROOF[slug]) return { fighter, proof: ATTRACT_PROOF[slug] };
  }
  return null;
}
