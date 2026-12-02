(function() {
  const MIN_RECONNECT_MS = 500;
  const MAX_RECONNECT_MS = 30000;
  const TOMBSTONE_AFTER_MS = 15000; // show the "paused" overlay after this long disconnected

  // Pure: next backoff delay (doubles, capped). Exported for unit tests.
  function nextReconnectDelay(current, max) {
    return Math.min(current * 2, max);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { nextReconnectDelay, MIN_RECONNECT_MS, MAX_RECONNECT_MS, TOMBSTONE_AFTER_MS };
  }

  // Everything below is browser-only; bail out when loaded in Node (tests).
  if (typeof window === 'undefined') return;

  let ws = null;
  let eventQueue = [];
  let reconnectDelay = MIN_RECONNECT_MS;
  let reconnectTimer = null;
  let disconnectedSince = null;
  let everConnected = false;
  let tombstoneShown = false;

  function sessionKey() {
    try {
      return window.sessionStorage && window.sessionStorage.getItem('brainstorm-session-key');
    } catch (e) {}
    return null;
  }

  function websocketUrl() {
    const key = sessionKey();
    return 'ws://' + window.location.host + (key ? '/?key=' + encodeURIComponent(key) : '');
  }

  function reloadAfterRecovery() {
    const key = sessionKey();
    if (key) {
      window.location.replace('/?key=' + encodeURIComponent(key));
    } else {
      window.location.reload();
    }
  }

  // Reflect connection state in the frame's status pill (absent on full-doc screens).
  function setStatus(state) {
    const el = document.querySelector('.status');
    if (!el) return;
    const map = {
      connecting:   ['Connecting…',   'var(--text-tertiary)'],
      connected:    ['Connected',     'var(--success)'],
      reconnecting: ['Reconnecting…', 'var(--warning)'],
      disconnected: ['Disconnected',  'var(--error)']
    };
    const [text, color] = map[state] || map.disconnected;
    el.textContent = text;
    el.style.setProperty('--status-color', color);
  }

  // Self-styled so it works on framed and full-document screens alike.
  function showTombstone() {
    if (tombstoneShown) return;
    tombstoneShown = true;
    const el = document.createElement('div');
    el.id = 'bs-tombstone';
    el.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;' +
      'align-items:center;justify-content:center;padding:2rem;text-align:center;' +
      'background:rgba(20,20,22,0.92);color:#f5f5f7;font-family:system-ui,sans-serif';
    el.innerHTML = '<div style="max-width:480px">' +
      '<h2 style="margin:0 0 .5rem;font-weight:600">Companion paused</h2>' +
      '<p style="margin:0;opacity:.85">This brainstorm companion has stopped. ' +
      'Ask your coding agent to bring it back — this page reconnects automatically.</p></div>';
    if (document.body) document.body.appendChild(el);
  }

  function connect() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    setStatus(everConnected ? 'reconnecting' : 'connecting');
    ws = new WebSocket(websocketUrl());

    ws.onopen = () => {
      const recovered = tombstoneShown;
      everConnected = true;
      disconnectedSince = null;
      reconnectDelay = MIN_RECONNECT_MS;
      tombstoneShown = false;
      setStatus('connected');
      eventQueue.forEach(e => ws.send(JSON.stringify(e)));
      eventQueue = [];
      // Recovered from a tombstoned outage (e.g. the server restarted on the same
      // port) — reload through the keyed bootstrap when possible so the cookie is
      // refreshed before the visible URL returns to bare /.
      if (recovered) reloadAfterRecovery();
    };

    ws.onmessage = (msg) => {
      let data;
      try { data = JSON.parse(msg.data); } catch (e) { return; }
      if (data.type === 'reload') window.location.reload();
      if (data.type === 'submit-ack') setFooterState('sent');
    };

    ws.onclose = () => {
      ws = null;
      if (disconnectedSince === null) disconnectedSince = Date.now();
      if (Date.now() - disconnectedSince >= TOMBSTONE_AFTER_MS) {
        setStatus('disconnected');
        showTombstone();
      } else {
        setStatus('reconnecting');
      }
      reconnectTimer = setTimeout(connect, reconnectDelay);
      reconnectDelay = nextReconnectDelay(reconnectDelay, MAX_RECONNECT_MS);
    };

    // Let onclose own reconnection so we don't schedule it twice.
    ws.onerror = () => { try { ws.close(); } catch (e) {} };
  }

  function sendEvent(event) {
    event.timestamp = Date.now();
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(event));
    } else {
      eventQueue.push(event);
    }
  }

  // ===== Footer bar: picks, optional message, "Send to Claude" =====
  // Self-styled (like the tombstone) so it works on framed and full-document
  // screens. The agent waits on the server's state_dir/submitted file
  // (wait-for-submit.sh); pressing Send is what wakes it.

  let footer = null;

  function selectedChoices() {
    return Array.from(document.querySelectorAll('.selected[data-choice]'))
      .filter(el => !(footer && footer.contains(el)))
      .map(el => el.dataset.choice);
  }

  function footerStyles() {
    const style = document.createElement('style');
    style.id = 'bs-footer-style';
    style.textContent =
      '#bs-footer{position:fixed;left:0;right:0;bottom:0;z-index:9999;display:flex;align-items:flex-end;gap:.75rem;' +
      'padding:.6rem 1.5rem;font:14px/1.4 system-ui,-apple-system,sans-serif;' +
      'background:var(--bg-secondary,#fff);color:var(--text-primary,#1d1d1f);' +
      'border-top:1px solid var(--border,#d1d1d6);box-shadow:0 -2px 10px rgba(0,0,0,.08)}' +
      '#bs-footer-picks{flex-shrink:0;min-width:7rem;max-width:16rem;padding:.45rem 0;white-space:nowrap;overflow:hidden;' +
      'text-overflow:ellipsis;color:var(--text-secondary,#6e6e73)}' +
      '#bs-footer-picks b{color:var(--text-primary,#1d1d1f)}' +
      '#bs-footer-message{flex:1;min-width:0;resize:none;max-height:9rem;padding:.45rem .6rem;border-radius:8px;' +
      'font:inherit;color:inherit;background:var(--bg-primary,#f5f5f7);border:1px solid var(--border,#d1d1d6)}' +
      '#bs-footer-message:focus{outline:2px solid var(--accent,#0071e3);outline-offset:-1px}' +
      '#bs-footer-send{flex-shrink:0;padding:.5rem 1rem;border:0;border-radius:8px;font:inherit;font-weight:600;' +
      'cursor:pointer;color:#fff;background:var(--accent,#0071e3);white-space:nowrap}' +
      '#bs-footer-send:disabled{cursor:default;background:var(--success,#34c759)}' +
      '#bs-footer-send.bs-sending{background:var(--text-tertiary,#aeaeb2)}';
    return style;
  }

  function renderPicks() {
    if (!footer) return;
    const picks = selectedChoices();
    const el = footer.querySelector('#bs-footer-picks');
    el.textContent = 'Picked: ';
    const b = document.createElement('b');
    b.textContent = picks.length ? picks.join(', ').toUpperCase() : '–';
    el.appendChild(b);
    el.title = picks.join(', ');
  }

  // idle → sending → sent; any edit or new pick after a send re-arms the button.
  function setFooterState(state) {
    if (!footer) return;
    const btn = footer.querySelector('#bs-footer-send');
    if (state === 'sent') footer.dataset.sentOnce = '1';
    btn.classList.toggle('bs-sending', state === 'sending');
    btn.disabled = state !== 'idle';
    btn.textContent = state === 'sending' ? 'Sending…'
      : state === 'sent' ? '✓ Sent – Claude is working'
      : (footer.dataset.sentOnce ? 'Send again' : 'Send to Claude');
  }

  function growMessage(area) {
    area.style.height = 'auto';
    area.style.height = Math.min(area.scrollHeight + 2, 144) + 'px';
  }

  function submit() {
    const btn = footer.querySelector('#bs-footer-send');
    if (btn.disabled) return;
    const area = footer.querySelector('#bs-footer-message');
    sendEvent({ type: 'submit', choices: selectedChoices(), message: area.value.trim() });
    area.value = '';
    growMessage(area);
    setFooterState('sending');
  }

  function mountFooter() {
    if (!document.body || document.getElementById('bs-footer')) return;
    // A screen that takes no answers (the waiting screen) opts out.
    if (document.querySelector('[data-bs-footer="off"]')) return;
    document.head.appendChild(footerStyles());
    footer = document.createElement('div');
    footer.id = 'bs-footer';
    footer.innerHTML =
      '<div id="bs-footer-picks"></div>' +
      '<textarea id="bs-footer-message" rows="1" ' +
      'placeholder="Message to Claude (optional) · Ctrl+Enter sends"></textarea>' +
      '<button id="bs-footer-send" type="button">Send to Claude</button>';
    document.body.appendChild(footer);

    const area = footer.querySelector('#bs-footer-message');
    area.addEventListener('input', () => {
      growMessage(area);
      if (footer.dataset.sentOnce) setFooterState('idle');
    });
    area.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
    });
    footer.querySelector('#bs-footer-send').addEventListener('click', submit);

    // Keep the page's last line clear of the bar, whatever its height.
    const pad = () => { document.body.style.paddingBottom = footer.offsetHeight + 'px'; };
    if (window.ResizeObserver) new ResizeObserver(pad).observe(footer);
    pad();
    renderPicks();
  }

  // Capture clicks on choice elements
  document.addEventListener('click', (e) => {
    const target = e.target.closest('[data-choice]');
    if (!target) return;

    sendEvent({
      type: 'click',
      text: target.textContent.trim(),
      choice: target.dataset.choice,
      id: target.id || null
    });

    renderPicks();
    if (footer && footer.dataset.sentOnce) setFooterState('idle');
  });

  // Frame UI: selection tracking
  window.selectedChoice = null;

  window.toggleSelect = function(el) {
    const container = el.closest('.options') || el.closest('.cards');
    const multi = container && container.dataset.multiselect !== undefined;
    if (container && !multi) {
      container.querySelectorAll('.option, .card').forEach(o => o.classList.remove('selected'));
    }
    if (multi) {
      el.classList.toggle('selected');
    } else {
      el.classList.add('selected');
    }
    window.selectedChoice = el.dataset.choice;
  };

  // Expose API for explicit use
  window.brainstorm = {
    send: sendEvent,
    choice: (value, metadata = {}) => sendEvent({ type: 'choice', value, ...metadata })
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountFooter);
  } else {
    mountFooter();
  }
  connect();
})();
