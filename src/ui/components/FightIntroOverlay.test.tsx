import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FightIntroOverlay } from './FightIntroOverlay.tsx';

vi.mock('../shared/useFighterPortrait.ts', () => ({ useFighterPortrait: () => null }));

const base = {
  visible: true, p1Name: 'Paco', p2Name: 'Rosalía', p1Tag: 'CHALLENGER', p2Tag: 'SHOWBOAT · ROOKIE',
  p1PhotoHash: null, p2PhotoHash: null, stageLabel: 'TABLAO 3000', matchLabel: 'TABLAO 3000 · SIGNATURE', roundNumber: 1,
};

describe('fight intro overlay', () => {
  it('quotes each fighter’s own line under their tag, and nothing when there is none', () => {
    const html = renderToStaticMarkup(<FightIntroOverlay initialState={{ ...base, p1Line: '¡Vamos, Murcia!', p2Line: null }} />);
    expect(html).toContain('<q class="fight-intro__line">¡Vamos, Murcia!</q>');
    expect(html.match(/fight-intro__line/g)).toHaveLength(1);
    expect(html.indexOf('CHALLENGER')).toBeLessThan(html.indexOf('¡Vamos, Murcia!'));
    expect(renderToStaticMarkup(<FightIntroOverlay initialState={base} />)).not.toContain('fight-intro__line');
  });
});
