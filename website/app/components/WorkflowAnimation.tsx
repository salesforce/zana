'use client';

import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import styles from './WorkflowAnimation.module.css';

// The website preview starts after the MP4's 3.5-second standalone Zana intro.
const MOTION_SRC = '/product-shots/atlas-weekends.mp4?v=midnight#t=3.5';

const SCENES = [
  {
    id: 'ask',
    start: 3.5,
    capture: {
      src: '/product-shots/workflow-atlas-ask.webp?v=midnight',
      alt: 'The full Zana New Chat composer with a request to build Atlas Weekends.'
    }
  },
  {
    id: 'try',
    start: 11.9,
    capture: {
      src: '/product-shots/workflow-atlas-try.webp?v=midnight',
      alt: 'The Atlas Weekends destination cards in Zana Preview, beside the conversation.'
    }
  },
  {
    id: 'refine',
    start: 19.5,
    capture: {
      src: '/product-shots/workflow-atlas-refine.webp?v=midnight',
      alt: 'The Lisbon trip in Zana Preview with the three-day itinerary added.'
    }
  }
] as const;

type Playback = 'playing' | 'paused' | 'ended' | 'unavailable';

export function WorkflowAnimation() {
  const container = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const needsRestart = useRef(true);
  const [step, setStep] = useState(0);
  const [playback, setPlayback] = useState<Playback>('playing');
  const [showVideo, setShowVideo] = useState(false);
  const [inView, setInView] = useState(false);
  const [reduceMotion, setReduceMotion] = useState<boolean | null>(null);
  const scene = SCENES[step]!;

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updatePreference = () => setReduceMotion(preference.matches);
    updatePreference();
    preference.addEventListener('change', updatePreference);
    return () => preference.removeEventListener('change', updatePreference);
  }, []);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setInView(Boolean(entry?.isIntersecting && entry.intersectionRatio >= 0.35)),
      { threshold: 0.35 }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const media = video.current;
    if (!media || !inView || playback !== 'playing' || reduceMotion !== false) return;

    if (needsRestart.current) {
      media.currentTime = SCENES[0].start;
      needsRestart.current = false;
    }

    let active = true;
    void media.play().catch(() => {
      if (active) setPlayback('paused');
    });
    return () => {
      active = false;
      media.pause();
    };
  }, [inView, playback, reduceMotion]);

  function updateStep(time: number) {
    if (needsRestart.current) return;
    setStep(time >= SCENES[2].start ? 2 : time >= SCENES[1].start ? 1 : 0);
  }

  function togglePlayback() {
    if (playback === 'ended') {
      needsRestart.current = true;
      setShowVideo(false);
      setStep(0);
    }
    setPlayback(playback === 'playing' ? 'paused' : 'playing');
  }

  return (
    <div ref={container} role="region" aria-label="Example project workflow">
      <div className={styles.stage}>
        <div className={styles.copy}>
          <p className="fairy-kicker">How Zana works</p>
          <h2 id="demo-heading">From your first task <span>to the finished work.</span></h2>
        </div>
        <div className={styles.visual}>
          <div className={styles.appWindow}>
            <div className={styles.screen}>
              <span className={styles.windowLights} aria-hidden="true"><i /><i /><i /></span>
              {SCENES.map((item) => (
                <Image
                  key={item.id}
                  {...item.capture}
                  width={1280}
                  height={800}
                  className={styles.capture}
                  aria-hidden={item.id !== scene.id}
                />
              ))}
              <video
                id="workflow-motion"
                ref={video}
                className={styles.motion}
                src={MOTION_SRC}
                muted
                playsInline
                preload="none"
                aria-hidden="true"
                data-visible={showVideo && !reduceMotion}
                onPlaying={() => setShowVideo(true)}
                onTimeUpdate={(event) => updateStep(event.currentTarget.currentTime)}
                onEnded={() => setPlayback('ended')}
                onError={() => {
                  setPlayback('unavailable');
                  setShowVideo(false);
                }}
              />
            </div>
          </div>
        </div>
        {playback !== 'unavailable' && (
          <button
            type="button"
            className={`${styles.playback} ${styles.motionPlayback}`}
            aria-controls="workflow-motion"
            onClick={togglePlayback}
          >
            {playback === 'ended' ? 'Replay' : playback === 'playing' ? 'Pause' : showVideo ? 'Resume' : 'Play'}
          </button>
        )}
      </div>
    </div>
  );
}
