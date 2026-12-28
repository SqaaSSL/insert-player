import type { ReactNode } from 'react';
import { Button } from './Button.tsx';

export const LAUNCH_FILM = '/assets/insert-player-launch-aura-v25.mp4';
/** The social (OG) card doubles as the film's thumbnail until it moves to YouTube. */
export const LAUNCH_FILM_POSTER = '/assets/social-card-v12.webp';

/** Opt-in playback keeps the three-game film off the landing's initial download. */
export function LaunchFilm() {
  return (
    <section className="product-entry__film" aria-labelledby="launch-film-title">
      <header className="product-entry__film-heading">
        <h2 id="launch-film-title">See how it works.</h2>
        <p>The Insert Player film · one photo in, a fighter out</p>
      </header>
      <video
        className="product-entry__film-video"
        aria-label="Insert Player: how one photo becomes a playable fighter"
        controls
        playsInline
        preload="none"
        width="1920"
        height="1080"
        poster={LAUNCH_FILM_POSTER}
      >
        <source src={LAUNCH_FILM} type="video/mp4" />
        <track kind="captions" src="/assets/insert-player-launch-aura-v25-en.vtt" srcLang="en" label="English" />
        <a href={LAUNCH_FILM}>Watch the Insert Player film</a>
      </video>
    </section>
  );
}

export const HOME_HEADLINE = 'Put your friends in a fighting game.';
export const HOME_CLAIM = 'Send one photo each. It becomes a fighter with every move. Play a round first.';

/** The first thing on the home page: what Insert Player is and one way in. */
export function HomeHero({ ctaLabel, onCta, children }: { ctaLabel?: string; onCta?: () => void; children?: ReactNode }) {
  return (
    <section className="home-hero" aria-labelledby="home-hero-title">
      <p className="product-entry__genre">Insert Player</p>
      <h1 id="home-hero-title">{HOME_HEADLINE}</h1>
      <p className="home-hero__claim">{HOME_CLAIM}</p>
      {onCta && ctaLabel ? (
        <div className="home-hero__actions">
          <Button variant="primary" size="lg" onClick={onCta}>{ctaLabel}</Button>
        </div>
      ) : null}
      {children}
    </section>
  );
}
