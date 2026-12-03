'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const incidentCountEl = document.getElementById('incidentCount');

  function loadCount() {
    chrome.storage.local.get(
      { buffer_incident_count: 0 },
      (data) => {
        if (chrome.runtime.lastError) {
          console.error(chrome.runtime.lastError);
          return;
        }

        incidentCountEl.textContent =
          Number(data.buffer_incident_count) || 0;
      }
    );
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.buffer_incident_count) {
      loadCount();
    }
  });

  loadCount();
});
