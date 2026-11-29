'use client';

import { useEffect, useRef, useState } from 'react';
import styles from './media-press.module.css';

const decks = {
  dark: '/media/presentations/zana.html',
  light: '/media/presentations/zana-light.html'
};

function themedDeck() {
  return document.documentElement.dataset.theme === 'light' ? decks.light : decks.dark;
}

export function PresentationPlayer() {
  const frame = useRef<HTMLIFrameElement>(null);
  const focusAfterPlay = useRef(false);
  const [src, setSrc] = useState<string | null>(null);
  const playing = src !== null;

  useEffect(() => {
    if (!playing) return;
    function syncTheme() {
      const deck = themedDeck();
      const slide = frame.current?.contentWindow?.location.hash;
      setSrc(current => {
        if (!current || current.split('#')[0] === deck) return current;
        return deck + (slide || new URL(current, location.href).hash);
      });
    }
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    syncTheme();
    return () => observer.disconnect();
  }, [playing]);

  function play() {
    focusAfterPlay.current = true;
    setSrc(themedDeck() + '#1');
  }

  return (
    <>
      <div className={styles.player}>
        {src ? (
          <iframe
            ref={frame}
            src={src}
            title="Zana — One workspace for every AI agent — presentation"
            allowFullScreen
            onLoad={({ currentTarget }) => {
              if (focusAfterPlay.current) {
                currentTarget.focus();
                focusAfterPlay.current = false;
              }
            }}
          />
        ) : (
          <button className={styles.play} onClick={play} aria-label="Play the Zana presentation">
            <span className={styles.playLabel}><span className={styles.playIcon} aria-hidden="true">▷</span> Explore the presentation</span>
          </button>
        )}
      </div>
      <div className={styles.caption}>
        <div>
          <p className={styles.eyebrow}>Featured presentation · 17 slides</p>
          <h2 id="presentation-heading">One workspace for every AI agent.</h2>
          <p>Use the arrow keys to explore the presentation.</p>
        </div>
        {Object.entries(decks).map(([edition, url]) => (
          <a
            key={edition}
            className={`zcc-btn zcc-btn-primary ${edition === 'light' ? styles.lightLink : styles.darkLink}`}
            href={url + '#1'}
            target="_blank"
            rel="noopener noreferrer"
            onClick={event => {
              event.currentTarget.hash = frame.current?.contentWindow?.location.hash || '#1';
            }}
          >
            Open presentation <span aria-hidden="true">↗</span>
          </a>
        ))}
      </div>
    </>
  );
}
