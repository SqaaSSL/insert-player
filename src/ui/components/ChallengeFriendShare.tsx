import { useState } from 'react';
import { copyToClipboard } from '../shared/communityShare.ts';
import { PUBLIC_APP_NAME } from '../publicBrand.ts';

interface ChallengeFriendShareProps {
  /** The fighter the player just used. */
  fighterName: string;
  won: boolean;
  className?: string;
}

export function challengeFriendCopy(fighterName: string, won: boolean): string {
  return won
    ? `I just won a round as ${fighterName} in ${PUBLIC_APP_NAME}. Put your photo in and fight me.`
    : `I just fought as ${fighterName} in ${PUBLIC_APP_NAME}. Think you can beat the CPU? Put your photo in.`;
}

/** Invites a friend to the home page. Native share where it exists, clipboard elsewhere. */
export function ChallengeFriendShare({ fighterName, won, className = 'match-actions__button' }: ChallengeFriendShareProps) {
  const [state, setState] = useState<'idle' | 'sharing' | 'shared' | 'error'>('idle');

  const share = async () => {
    if (state === 'sharing') return;
    setState('sharing');
    const text = challengeFriendCopy(fighterName, won);
    const url = typeof window === 'undefined' ? '/' : `${window.location.origin}/`;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: PUBLIC_APP_NAME, text, url });
        setState('shared');
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          setState('idle');
          return;
        }
      }
    }
    const copied = await copyToClipboard(`${text} ${url}`);
    setState(copied ? 'shared' : 'error');
  };

  return (
    <button type="button" className={className} disabled={state === 'sharing'} onClick={() => void share()}>
      {state === 'sharing' ? 'Sharing…' : state === 'shared' ? 'Link Copied' : state === 'error' ? 'Copy Failed' : 'Challenge A Friend'}
    </button>
  );
}
