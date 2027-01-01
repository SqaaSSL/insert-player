import { describe, expect, it } from 'vitest';
import type { CloudFighter } from '../../services/CloudFighters.ts';
import { ATTRACT_PROOF, attractProofFor, buildAttractMatchData, selectAttractFighters } from './attractMatch.ts';

function fighter(id: string, slug: string, name: string, catchphrase: string | null = null): CloudFighter {
  return {
    id, name, public: true, qualityTier: 'champion', sources: {}, sprites: [], catchphrase,
    arcade: { slug, rank: 1, challengerLine: `${name} line.`, defaultPersonality: 'balanced',
      reference: { kind: 'generated', sourceUrl: null, license: 'Test', credit: 'Test' } },
  };
}

const ROSTER = [
  fighter('t', 'donald-trump', 'Donald Trump'),
  fighter('p', 'player-one', 'Player One'),
  fighter('c', 'casual', 'Antonio', 'One familiar face. Every game.'),
  fighter('r', 'rosalia-v2', 'Rosalía'),
];

describe('attract demo pairing', () => {
  it('puts Antonio, whose selfie the cabinet shows, against Rosalía', () => {
    const pair = selectAttractFighters(ROSTER);
    expect(pair.player?.arcade?.slug).toBe('casual');
    expect(pair.opponent?.arcade?.slug).toBe('rosalia-v2');
  });

  it('falls back to the trial pairing when the demo fighters are missing', () => {
    const pair = selectAttractFighters(ROSTER.filter((f) => f.arcade?.slug !== 'casual' && f.arcade?.slug !== 'rosalia-v2'));
    expect(pair.player?.arcade?.slug).toBe('player-one');
    expect(pair.opponent?.arcade?.slug).toBe('donald-trump');
  });

  it('never pairs a fighter with itself', () => {
    const pair = selectAttractFighters([ROSTER[2]]);
    expect(pair.player?.id).toBe('c');
    expect(pair.opponent).toBeNull();
  });

  it('builds a silent, self-restarting CPU demo with each fighter\'s own line', () => {
    const data = buildAttractMatchData(selectAttractFighters(ROSTER), 7);
    expect(data).toMatchObject({ experience: 'attract', cpuVsCpu: true, vsAI: true, roundsToWin: 1, gameMode: 'fight', seed: 7 });
    expect(data.p1Name).toBe('Antonio');
    expect(data.p1Line).toBe('One familiar face. Every game.');
    expect(data.p2Line).toBe('Rosalía line.');
    expect(data.stageId).toBeTruthy();
  });

  it('shows the proof card for the fighter whose selfie is public, Player One first', () => {
    expect(attractProofFor(selectAttractFighters(ROSTER))?.proof).toBe(ATTRACT_PROOF.casual);
    expect(attractProofFor({ player: ROSTER[0], opponent: ROSTER[1] })?.proof).toBe(ATTRACT_PROOF['player-one']);
    expect(attractProofFor({ player: ROSTER[0], opponent: ROSTER[3] })).toBeNull();
    expect(attractProofFor({ player: null, opponent: null })).toBeNull();
  });
});
