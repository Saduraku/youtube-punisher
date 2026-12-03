
'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const listEl = document.getElementById('list');
  const countEl = document.getElementById('count');
  const incidentCountEl = document.getElementById('incidentCount');
  const incidentStatusEl = document.getElementById('incidentStatus');

  let currentHistory = [];

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function load() {
    chrome.storage.local.get(
      {
        ad_history: [],
        buffer_incident_count: 0,
        buffer_incident_active: false
      },
      (data) => {
        if (chrome.runtime.lastError) {
          console.error(
            '[YT-BufferReload] Storage error:',
            chrome.runtime.lastError
          );
          return;
        }

        const history = Array.isArray(data.ad_history)
          ? data.ad_history
          : [];

        currentHistory = history;

        renderStats(data, history);
        renderHistory(history);
      }
    );
  }

  function renderStats(data, history) {
    incidentCountEl.textContent =
      Number(data.buffer_incident_count) || 0;

    const active = data.buffer_incident_active === true;

    incidentStatusEl.textContent = active
      ? 'Active'
      : 'No active incident';

    incidentStatusEl.style.color = active
      ? '#ff7777'
      : '#9bea9b';

    countEl.textContent =
      history.length + (history.length === 1 ? ' event' : ' events');
  }

  function renderHistory(history) {
    if (history.length === 0) {
      listEl.innerHTML =
        '<div class="empty">No buffer reloads recorded yet.</div>';
      return;
    }

    listEl.innerHTML = history.map(event => {
      const date = new Date(event.ts || Date.now());
      const timeString = date.toLocaleString();

      const title = esc(event.videoTitle || 'Unknown video');
      const action = event.action || 'unknown';

      const badge = action === 'reloaded'
        ? '<span class="badge reload">Reloaded</span>'
        : action === 'stopped'
          ? '<span class="badge stopped">Stopped</span>'
          : '';

      const meta = [];

      if (event.videoTime !== null &&
          event.videoTime !== undefined) {
        meta.push(`Video position: ${esc(event.videoTime)}s`);
      }

      if (event.attempt !== undefined) {
        meta.push(`Attempt: ${esc(event.attempt)}`);
      }

      if (event.trigger) {
        meta.push(`Trigger: ${esc(event.trigger)}`);
      }

      if (event.reloadedAt) {
        meta.push(
          `Reloaded at: ${new Date(event.reloadedAt).toLocaleTimeString()}`
        );
      }

      const videoUrl = event.pageUrl
        ? `<a href="${esc(event.pageUrl)}" target="_blank"
             style="color:#aaa;text-decoration:none">Open video ↗</a>`
        : '';

      return `
        <div class="entry">
          <div class="row1">
            <span class="title">${title}${badge}</span>
            <span class="time">${esc(timeString)}</span>
          </div>

          <div class="video">
            ${videoUrl}
          </div>

          <div class="meta">
            ${meta.join(' · ')}
          </div>
        </div>
      `;
    }).join('');
  }

  // Export JSON
  document.getElementById('export').addEventListener('click', () => {
    const blob = new Blob(
      [JSON.stringify(currentHistory, null, 2)],
      { type: 'application/json' }
    );

    download(
      blob,
      'yt-buffer-history-' +
      new Date().toISOString().slice(0, 10) +
      '.json'
    );
  });

  // Export CSV
  document.getElementById('exportCsv').addEventListener('click', () => {
    const headers = [
      'ts',
      'videoTitle',
      'videoId',
      'videoTime',
      'action',
      'attempt',
      'trigger',
      'pageUrl',
      'reloadedAt'
    ];

    const rows = currentHistory.map(event =>
      headers.map(header => {
        const value = event[header] ?? '';
        return '"' + String(value).replace(/"/g, '""') + '"';
      }).join(',')
    );

    const csv =
      headers.join(',') + '\n' +
      rows.join('\n');

    const blob = new Blob(
      [csv],
      { type: 'text/csv;charset=utf-8;' }
    );

    download(
      blob,
      'yt-buffer-history-' +
      new Date().toISOString().slice(0, 10) +
      '.csv'
    );
  });

  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');

    a.href = url;
    a.download = filename;
    a.click();

    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Clear history only. Does not reset the incident counter.
  document.getElementById('clear').addEventListener('click', () => {
    if (!confirm('Clear all buffer reload history?')) return;

    chrome.storage.local.set({ ad_history: [] }, () => {
      if (chrome.runtime.lastError) {
        console.error(chrome.runtime.lastError);
        return;
      }

      currentHistory = [];
      load();
    });
  });

  // Live updates
  chrome.storage.onChanged.addListener((changes, area) => {
    if (
      area === 'local' &&
      (
        changes.ad_history ||
        changes.buffer_incident_count ||
        changes.buffer_incident_active
      )
    ) {
      load();
    }
  });

  load();
});
