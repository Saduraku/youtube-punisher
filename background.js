
'use strict';

chrome.runtime.onInstalled.addListener(() => {
  console.log('[YT-BufferReload] Installed');
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    message.action !== 'BUFFER_INCIDENT_STARTED' &&
    message.action !== 'BUFFER_INCIDENT_RESOLVED'
  ) {
    return;
  }

  if (message.action === 'BUFFER_INCIDENT_STARTED') {
    chrome.storage.local.get(
      {
        buffer_incident_count: 0,
        buffer_incident_active: false
      },
      (data) => {
        if (chrome.runtime.lastError) {
          sendResponse({ success: false });
          return;
        }

        // Only count a new incident if one isn't already active.
        if (data.buffer_incident_active) {
          sendResponse({
            success: true,
            count: Number(data.buffer_incident_count) || 0,
            active: true
          });
          return;
        }

        const count =
          (Number(data.buffer_incident_count) || 0) + 1;

        chrome.storage.local.set({
          buffer_incident_count: count,
          buffer_incident_active: true
        }, () => {
          if (chrome.runtime.lastError) {
            sendResponse({ success: false });
            return;
          }

          console.log('[YT-BufferReload] Incident started:', count);

          sendResponse({
            success: true,
            count,
            active: true
          });
        });
      }
    );

    return true;
  }

  if (message.action === 'BUFFER_INCIDENT_RESOLVED') {
    chrome.storage.local.set({
      buffer_incident_active: false
    }, () => {
      if (chrome.runtime.lastError) {
        sendResponse({ success: false });
        return;
      }

      console.log('[YT-BufferReload] Incident resolved');

      sendResponse({
        success: true,
        active: false
      });
    });

    return true;
  }
});
