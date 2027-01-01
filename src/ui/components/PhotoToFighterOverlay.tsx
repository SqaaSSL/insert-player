export const CASUAL_SOURCE_PHOTO = '/assets/landing-panel-photo2-2de4f7af.webp';
export const CASUAL_FIGHTER_STILL = '/assets/landing-panel-fighter2-e9c8ad75.webp';

export interface PhotoToFighterOverlayProps {
  photo?: string;
  still?: string;
  alt?: string;
  /** Who the selfie belongs to; read out as the caption's subject. */
  name?: string;
  caption?: string;
  className?: string;
}

/**
 * The trick, shown not told: the selfie behind one of the fighters on screen,
 * an arrow, and that fighter's still. Sits over the live cabinet.
 */
export function PhotoToFighterOverlay({
  photo = CASUAL_SOURCE_PHOTO,
  still = CASUAL_FIGHTER_STILL,
  alt = 'A selfie of a man in a grey hoodie',
  name = 'Antonio',
  caption = 'That’s him in the hoodie, with every move.',
  className = '',
}: PhotoToFighterOverlayProps) {
  return (
    <figure className={`fight-home__proof${className ? ` ${className}` : ''}`} aria-label={`How it works: one selfie became ${name}, the fighter on screen`}>
      <img className="fight-home__proof-photo" src={photo} alt={alt} width={520} height={650} loading="eager" decoding="async" />
      <span className="fight-home__proof-arrow" aria-hidden="true">→</span>
      <img className="fight-home__proof-fighter" src={still} alt={`${name} as a playable fighter`} width={520} height={608} loading="eager" decoding="async" />
      <figcaption><strong>One selfie in.</strong> {caption}</figcaption>
    </figure>
  );
}
