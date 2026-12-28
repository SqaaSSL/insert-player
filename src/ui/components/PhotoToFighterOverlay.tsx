/** The selfie behind one of the fighters on screen, so a stranger sees the
 * trick without the film: one photo in, a playable fighter out. "Casual" is a
 * fully synthetic example (nobody real, no licensing). */
export const CASUAL_SOURCE_PHOTO = '/assets/landing-panel-photo2-2de4f7af.webp';
export const CASUAL_FIGHTER_STILL = '/assets/landing-panel-fighter2-e9c8ad75.webp';

export function PhotoToFighterOverlay() {
  return (
    <figure className="fight-home__proof" aria-label="How it works: one selfie became the fighter in the hoodie">
      <img className="fight-home__proof-photo" src={CASUAL_SOURCE_PHOTO} alt="A selfie of a man in a grey hoodie" width={520} height={650} loading="eager" decoding="async" />
      <span className="fight-home__proof-arrow" aria-hidden="true">→</span>
      <img className="fight-home__proof-fighter" src={CASUAL_FIGHTER_STILL} alt="The same man as a playable fighter" width={520} height={608} loading="eager" decoding="async" />
      <figcaption>
        <strong>One selfie in.</strong> That’s him in the hoodie, with every move.
      </figcaption>
    </figure>
  );
}
