
// Fake-buffer reload — content script
(function () {
  'use strict';

  const LOG = (...a) => console.log('[YT-BufferReload]', ...a);

  const MAX_HISTORY = 1000;
  const CHECK_INTERVAL = 150;
  const RELOAD_COOLDOWN = 1200;
  const MAX_RELOADS = 5;
  const POST_RELOAD_GRACE = 2500;
  const CACHED_PLAY_GRACE = 500;
  const CACHED_PLAY_GRACE_RESUMED = 4000;
  const TAB_WAKE_GRACE = 4000;
  // Persistent buffer incident state.
  let bufferIncidentActive = false;
  let storageReady = false;

  // Load persistent incident state.
  chrome.storage.local.get(
    { buffer_incident_active: false },
    (data) => {
      if (chrome.runtime.lastError) {
        LOG('Failed to load incident state:', chrome.runtime.lastError);
        storageReady = true;
        return;
      }

      bufferIncidentActive = data.buffer_incident_active === true;
      storageReady = true;

      LOG('Incident active:', bufferIncidentActive);
    }
  );

  // Used to avoid recording ad-video time as content time.
  function isAdPlaying() {
    const player = document.querySelector('.html5-video-player');

    if (!player) return false;
    if (player.classList.contains('ad-showing')) return true;

    const skipBtn = document.querySelector(
      '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern'
    );

    return !!(skipBtn && skipBtn.offsetParent !== null);
  }

  let lastKnownTime = 0;
  let lastKnownVid = null;

  setInterval(() => {
    if (isAdPlaying()) return;

    const v = document.querySelector('video');

    if (v && v.currentTime > 0 && isFinite(v.currentTime)) {
      lastKnownTime = Math.floor(v.currentTime);
    }

    const vid = new URLSearchParams(location.search).get('v');

    if (vid && vid !== lastKnownVid) {
      const switchedVideo = lastKnownVid !== null;

      lastKnownVid = vid;
      lastKnownTime = 0;

      if (switchedVideo) {
        startBufferWatch('new video');
      }
    }
  }, 500);

  new MutationObserver(() => {
    if (isAdPlaying()) return;

    const v = document.querySelector('video');

    if (v && v.currentTime > 0 && isFinite(v.currentTime)) {
      lastKnownTime = Math.floor(v.currentTime);
    }
  }).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true
  });

  function capturePosition() {
    let contentTime = lastKnownTime > 0 ? lastKnownTime : null;

    try {
      const player = document.querySelector('#movie_player');

      if (player && typeof player.getCurrentTime === 'function') {
        const t = player.getCurrentTime();

        if (t > 0 && isFinite(t)) {
          contentTime = Math.floor(t);
        }
      }
    } catch (e) {}

    const v0 = document.querySelector('video');

    if (contentTime === null && v0 && v0.currentTime > 0) {
      contentTime = Math.floor(v0.currentTime);
    }

    if (
      contentTime !== null &&
      v0 &&
      v0.duration &&
      isFinite(v0.duration) &&
      contentTime > v0.duration - 10
    ) {
      contentTime = 0;
    }

    return {
      ts: Date.now(),
      pageUrl: location.href,
      videoId: new URLSearchParams(location.search).get('v') || null,
      videoTitle: document.title.replace(' - YouTube', '').trim(),
      videoTime: contentTime,
      trigger: 'cached_not_playing'
    };
  }

  function saveEvent(event) {
    try {
      chrome.storage.local.get(
        { ad_history: [] },
        (data) => {
          if (chrome.runtime.lastError) {
            LOG('History read error:', chrome.runtime.lastError);
            return;
          }

          const history = Array.isArray(data.ad_history)
            ? data.ad_history
            : [];

          history.unshift(event);

          if (history.length > MAX_HISTORY) {
            history.length = MAX_HISTORY;
          }

          chrome.storage.local.set({
            ad_history: history
          });
        }
      );
    } catch (e) {
      LOG('Storage error:', e);
    }
  }

  let reloadPending = false;
  let lastReloadCheck = 0;
  let reloadCount = 0;

  function recentlyReloaded() {
    try {
      const ts = sessionStorage.getItem('yt-ad-reloader-reloadts');

      if (ts && Date.now() - parseInt(ts, 10) < POST_RELOAD_GRACE) {
        return true;
      }
    } catch (e) {}

    return false;
  }

  function getMainVideo() {
    return document.querySelector('#movie_player video.html5-main-video')
      || document.querySelector('#movie_player video')
      || document.querySelector('video.html5-main-video');
  }

  function bufferedAhead(v) {
    const t = v.currentTime || 0;

    try {
      for (let i = 0; i < v.buffered.length; i++) {
        if (
          v.buffered.start(i) <= t + 0.25 &&
          v.buffered.end(i) > t
        ) {
          return v.buffered.end(i) - t;
        }
      }
    } catch (e) {}

    return 0;
  }

  function hasEnoughToPlay(v) {
    if (!v) return false;
    if (v.readyState >= 3) return true;

    return bufferedAhead(v) >= 1;
  }

  function isUserPaused() {
    const p = document.querySelector('.html5-video-player');

    return !!(p && p.classList.contains('paused-mode'));
  }

  function isTryingToPlay() {
    const p = document.querySelector('.html5-video-player');

    if (!p) return false;

    if (
      p.classList.contains('ended-mode') ||
      p.classList.contains('unstarted-mode')
    ) {
      return false;
    }

    return (
      p.classList.contains('playing-mode') ||
      p.classList.contains('buffering-mode')
    );
  }

  let bufferWatchActive = false;
  let cacheStallArmed = false;
  let cacheStallSince = 0;
  let cacheStallTime = 0;
  let cacheStallGrace = CACHED_PLAY_GRACE;
  let tabWakeUntil = 0;

  function resetCacheStall() {
    cacheStallArmed = false;
    cacheStallSince = 0;
  }

  // Record exactly one incident until playback resumes.
  function recordBufferIncident() {
    if (bufferIncidentActive) return;

    bufferIncidentActive = true;

    chrome.runtime.sendMessage({
      action: 'BUFFER_INCIDENT_STARTED'
    }, (response) => {
      if (chrome.runtime.lastError) {
        LOG('Failed to record incident:', chrome.runtime.lastError);
        return;
      }

      LOG('Buffer incident started:', response);
    });
  }


  // Mark the incident resolved when playback resumes.

  function resolveBufferIncident() {
    if (!bufferIncidentActive) return;

    bufferIncidentActive = false;
    reloadCount = 0;

    chrome.runtime.sendMessage({
      action: 'BUFFER_INCIDENT_RESOLVED'
    }, (response) => {
      if (chrome.runtime.lastError) {
        LOG('Failed to resolve incident:', chrome.runtime.lastError);
        return;
      }

      LOG('Buffer incident resolved:', response);
    });
  }


  function startBufferWatch(why) {
    bufferWatchActive = true;

    if (!bufferIncidentActive) {
      reloadCount = 0;
    }

    resetCacheStall();

    LOG('Buffer watch on —', why);
  }

  function stopBufferWatch(why) {
    if (!bufferWatchActive && !cacheStallArmed) return;

    bufferWatchActive = false;
    resetCacheStall();

    LOG('Buffer watch off —', why);
  }

  function markTabWake(why) {
    tabWakeUntil = Date.now() + TAB_WAKE_GRACE;

    resetCacheStall();

    LOG('Wake grace', TAB_WAKE_GRACE, 'ms —', why);
  }

  function recentlyWoke() {
    return Date.now() < tabWakeUntil;
  }

  function isResumedPlayback(v) {
    if (lastKnownTime > 1) return true;
    if (v && v.currentTime > 1) return true;

    try {
      const tParam = new URLSearchParams(location.search).get('t');

      if (tParam && parseInt(tParam, 10) > 1) return true;
    } catch (e) {}

    return false;
  }

  function checkCachedButNotPlaying() {
    if (!storageReady) return;
    if (!bufferWatchActive) return;

    if (reloadPending || recentlyReloaded() || recentlyWoke()) {
      resetCacheStall();
      return;
    }

    if (document.visibilityState !== 'visible') {
      resetCacheStall();
      return;
    }

    if (isAdPlaying()) {
      resetCacheStall();
      return;
    }

    if (isUserPaused() || !isTryingToPlay()) {
      resetCacheStall();
      return;
    }

    const v = getMainVideo();

    if (!v || !hasEnoughToPlay(v)) {
      resetCacheStall();
      return;
    }

    if (!cacheStallArmed) {
      cacheStallArmed = true;
      cacheStallSince = Date.now();
      cacheStallTime = v.currentTime;

      cacheStallGrace = isResumedPlayback(v)
        ? CACHED_PLAY_GRACE_RESUMED
        : CACHED_PLAY_GRACE;

      return;
    }

    // Playback successfully resumed.
    if (v.currentTime > cacheStallTime + 0.05) {
      if (bufferIncidentActive) {
        resolveBufferIncident();
      }

      stopBufferWatch('playback confirmed');
      return;
    }

    if (Date.now() - cacheStallSince >= cacheStallGrace) {
      LOG(
        'Video cached but not playing after',
        cacheStallGrace,
        'ms — forcing reload'
      );

      recordBufferIncident();

      stopBufferWatch('reload');
      reloadForBuffer();
    }
  }

  function reloadForBuffer() {
    if (reloadPending) return;
    if (recentlyReloaded()) return;

    const now = Date.now();

    if (now - lastReloadCheck < RELOAD_COOLDOWN) return;

    lastReloadCheck = now;

    const info = capturePosition();

    LOG('Cached but not playing', 'videoTime:', info.videoTime);

    let t = info.videoTime;
    const vid = info.videoId;

    if (t !== null && t > 0) {
      const v0 = document.querySelector('video');

      if (
        v0 &&
        v0.duration &&
        isFinite(v0.duration) &&
        t > v0.duration - 10
      ) {
        t = 0;
      }
    }

    if (reloadCount >= MAX_RELOADS) {
      LOG('Max reloads reached — not redirecting, stopping');

      saveEvent({
        ...info,
        action: 'stopped',
        reloadedAt: Date.now(),
        attempt: reloadCount
      });

      reloadPending = false;
      return;
    }

    reloadCount++;

    saveEvent({
      ...info,
      action: 'reloaded',
      reloadedAt: Date.now(),
      attempt: reloadCount
    });

    try {
      sessionStorage.setItem(
        'yt-ad-reloader-reloadts',
        String(Date.now())
      );
    } catch (e) {}

    reloadPending = true;

    if (t !== null && t > 0 && vid) {
      try {
        sessionStorage.setItem('yt-ad-reloader-time', String(t));
        sessionStorage.setItem('yt-ad-reloader-vid', vid);
      } catch (e) {}

      const url = new URL(location.href);

      url.searchParams.set('t', t + 's');

      LOG('Reloading to', url.toString(), '(attempt', reloadCount, ')');

      location.replace(url.toString());
    } else {
      LOG('No timestamp, plain reload (attempt', reloadCount, ')');

      location.reload();
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      markTabWake('tab visible');
      startBufferWatch('page visit');
    }
  });

  window.addEventListener('pageshow', (e) => {
    if (e.persisted || document.wasDiscarded) {
      markTabWake('bfcache/discard restore');
      startBufferWatch('pageshow restore');
    }
  });

  document.addEventListener('yt-navigate-finish', () => {
    startBufferWatch('yt-navigate-finish');
  });

  window.addEventListener('popstate', () => {
    startBufferWatch('popstate');
  });

  function restoreAfterReload() {
    try {
      const savedTime = sessionStorage.getItem('yt-ad-reloader-time');
      const savedVid = sessionStorage.getItem('yt-ad-reloader-vid');
      const currentVid = new URLSearchParams(location.search).get('v');

      if (savedTime && savedVid && savedVid === currentVid) {
        const v = document.querySelector('video');

        let t = parseInt(savedTime, 10);

        if (!isFinite(t) || t < 0) t = 0;

        if (
          v &&
          v.duration &&
          isFinite(v.duration) &&
          t > v.duration - 10
        ) {
          LOG('Saved time', t, 'is at the end — starting from 0 instead');
          t = 0;
        }

        LOG('Restoring playback to', t, 's');

        if (!v) return;

        let attempts = 0;

        const seek = () => {
          attempts++;

          try {
            const player = document.querySelector('#movie_player');

            if (player && typeof player.seekTo === 'function') {
              player.seekTo(t, true);
              LOG('Seeked via player API to', t);
            }
          } catch (e) {}

          try {
            v.currentTime = t;
          } catch (e) {}

          v.play().catch(() => {});

          setTimeout(() => {
            if (Math.abs(v.currentTime - t) > 3 && attempts < 5) {
              LOG('Seek drift, retrying... (attempt', attempts, ')');
              seek();
            } else {
              LOG('Restored to', Math.floor(v.currentTime), 's');

              sessionStorage.removeItem('yt-ad-reloader-time');
              sessionStorage.removeItem('yt-ad-reloader-vid');

              try {
                const clean = new URL(location.href);

                if (clean.searchParams.has('t')) {
                  clean.searchParams.delete('t');

                  history.replaceState(null, '', clean.toString());

                  LOG('Cleaned t= from URL');
                }
              } catch (e) {}
            }
          }, 1500);
        };

        if (v.readyState >= 2) {
          seek();
        } else {
          v.addEventListener('loadedmetadata', seek, { once: true });

          setTimeout(() => {
            if (v.readyState < 2) seek();
          }, 3000);
        }
      }
    } catch (e) {
      LOG('restore error', e);
    }
  }

  // Remove YouTube's "Experiencing interruptions?" snackbar.
  (function () {
    const SNACKBAR_SELECTOR = 'snackbar-container';

    function removeInterruptionSnackbar() {
      const snackbars = document.querySelectorAll(SNACKBAR_SELECTOR);

      snackbars.forEach((snackbar) => {
        const text = snackbar.textContent || '';

        if (text.includes('Experiencing interruptions?')) {
          LOG('Removing interruption snackbar');
          snackbar.remove();
        }
      });
    }

    const observer = new MutationObserver(() => {
      removeInterruptionSnackbar();
    });

    function initSnackbarRemoval() {
      removeInterruptionSnackbar();

      observer.observe(document.documentElement, {
        childList: true,
        subtree: true
      });
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initSnackbarRemoval);
    } else {
      initSnackbarRemoval();
    }
  })();

  function init() {
    if (document.wasDiscarded) {
      markTabWake('discarded-tab restore');
    }
    function waitForVideo() {
      const video = getMainVideo();

      if (video) {
        LOG('Video detected — starting buffer watch');

        startBufferWatch('video ready');
        restoreAfterReload();
        return;
      }

      setTimeout(waitForVideo, 500);
    }

    waitForVideo();

    const observer = new MutationObserver(() => {
      checkCachedButNotPlaying();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class']
    });

    setInterval(() => {
      checkCachedButNotPlaying();
    }, CHECK_INTERVAL);

    LOG('Initialized. Watching for cached-but-not-playing stalls...');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
