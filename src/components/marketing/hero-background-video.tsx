"use client";

import { useEffect, useState } from "react";
import styles from "./public-site.module.css";

type NetworkInformation = {
  saveData?: boolean;
};

export function HeroBackgroundVideo() {
  const [playVideo, setPlayVideo] = useState(false);

  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const network = (navigator as Navigator & { connection?: NetworkInformation }).connection;
    const syncPlayback = () => setPlayVideo(!reducedMotion.matches && !network?.saveData);

    syncPlayback();
    reducedMotion.addEventListener("change", syncPlayback);
    return () => reducedMotion.removeEventListener("change", syncPlayback);
  }, []);

  return (
    <div className={styles.heroBackdrop} aria-hidden="true">
      {playVideo && (
        <video
          className={styles.heroVideo}
          autoPlay
          muted
          loop
          playsInline
          preload="none"
          poster="/media/qorvyna-hero-poster.jpg"
          tabIndex={-1}
        >
          <source src="/media/qorvyna-hero-loop.mp4" type="video/mp4" />
        </video>
      )}
    </div>
  );
}
