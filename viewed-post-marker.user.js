// ==UserScript==
// @name         [Instagram] Viewed Post Marker
// @namespace    https://github.com/myouisaur/Instagram
// @icon         https://www.instagram.com/favicon.ico
// @version      11.0
// @description  Mark Instagram posts as viewed with silent cross-device sync, and hide viewed posts or Reels from profile grids with a tap.
// @author       Xiv
// @match        *://*.instagram.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_registerMenuCommand
// @connect      ig-viewed-post-marker.myouisaur.workers.dev
// @connect      api.github.com
// @connect      raw.githubusercontent.com
// @connect      *
// @run-at       document-end
// @noframes
// @updateURL    https://myouisaur.github.io/Instagram/viewed-post-marker.user.js
// @downloadURL  https://myouisaur.github.io/Instagram/viewed-post-marker.user.js
// ==/UserScript==

(function () {
    'use strict';

    // Guard against duplicate initialization in SPA environments.
    if (window.xivIgSeenPostMarkerInitialized) return;
    window.xivIgSeenPostMarkerInitialized = true;

    // =========================================================
    // CONFIGURATION
    // =========================================================
    const CLOUD_CONFIG = {
        WORKER_URL: 'https://ig-viewed-post-marker.myouisaur.workers.dev/',
        OWNER: 'myouisaur',
        REPO: 'Instagram',
        BRANCH: 'main',
        PATH: 'viewed-post-marker-db.json'
    };

    const CONFIG = {
        // --- Identifiers & Namespaces ---
        UI_PREFIX: 'xiv-ig-seen',
        STORAGE_KEY: 'xiv_ig_seen_data_v3',
        BASE_KEY: 'xiv_ig_seen_base_v1',
        TOKEN_KEY: 'xiv_ig_github_token',
        DIRTY_KEY: 'xiv_ig_sync_dirty',
        LAST_FETCH_KEY: 'xiv_ig_last_fetch',
        TICKET_KEY: 'xiv_ig_seen_tickets',

        // --- Legacy Migration Keys ---
        LEGACY_TM_STORAGE_KEY: 'tm_ig_seen_data_v3',
        LEGACY_TM_TOKEN_KEY: 'tm_ig_github_token',
        LEGACY_V2_STORAGE_KEY: 'tm_ig_seen_data_v2',

        // --- Cross-Tab Ticket Lock (Bakery Algorithm, ported from Xiv Media Downloader) ---
        TICKET_STALE_MS: 4000,
        TICKET_HEARTBEAT_MS: 1500,
        TICKET_FALLBACK_POLL_MS: 250,
        TICKET_ACQUIRE_TIMEOUT_MS: 20000,

        // --- Sync Timing & Reliability ---
        OBSERVER_DEBOUNCE_MS: 150,
        ROUTER_SETTLE_DELAY_MS: 250,
        LOCAL_PUSH_DEBOUNCE_MS: 300,          // Coalesces rapid clicks while pushing sub-second
        CLOUD_POLL_INTERVAL_MS: 10000,        // Background pull cadence while tab is visible
        CLOUD_FOCUS_THROTTLE_MS: 1500,        // Pull immediately when switching back to Instagram
        CLOUD_REQUEST_TIMEOUT_MS: 30000,
        CLOUD_WRITE_MIN_GAP_MS: 500,
        CLOUD_RATE_LIMIT_BACKOFF_MS: 60 * 60 * 1000,
        SYNC_MAX_CONFLICT_RETRIES: 4,
        SYNC_MAX_PASSES: 5,
        SYNC_CONFLICT_RETRY_MS: 250,
        SYNC_TRANSIENT_RETRY_BASE_MS: 1000,
        SYNC_RETRY_LATER_MS: 15000,
        SYNC_RETRY_LATER_MAX: 5,

        // --- Visual Settings ---
        CHECKMARK_SIZE: '7.5rem',
        CHECKMARK_COLOR: '#4ade80',
        OVERLAY_DIM_OPACITY: 0.50,
        GEOMETRY_TOLERANCE_PX: 3,

        // --- Post Expansion (Single-Post Permalink Pages Only) ---
        POST_EXPAND_MIN_HEIGHT: '600px',
        POST_EXPAND_PREFERRED_HEIGHT: '88vh',
        POST_EXPAND_MAX_HEIGHT: '1300px',
        POST_EXPAND_MIN_OVERFLOW_PX: 20
    };

    const ICONS = {
        eye: "M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z",
        check: "M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"
    };

    // =========================================================
    // HIDER CONFIGURATION (profile-grid toggles for Reels and viewed posts)
    // =========================================================
    const HIDER = {
        DEBUG: false,
        LOG_PREFIX: 'IG Tracker',

        STORAGE_KEY: 'xiv_revealed_reels_session',

        FEATURES: {
            AUTO_LOAD: true,
            KEEP_GRID_UNDER_POST_MODAL: true,
            AUTO_LOAD_IN_BACKGROUND: true
        },

        ROUTES: {
            POST_PATH: /^\/(?:(?:[^/]+\/)?(?:p|reel|reels)\/[^/]+|[^/]+\/(?:followers|following)(?:\/|$))/
        },

        TIMING: {
            ROUTE_RESCAN_MS: [150, 400, 800],
            AUTOLOAD_DELAY_MS: 500,
            AUTOLOAD_HOP_RESTORE_MS: 180,
            RESIZE_DEBOUNCE_MS: 200,
            BADGE_POP_MS: 360,
            REFLOW_MS: 800
        },

        MOTION: {
            EASE: 'cubic-bezier(0.4, 0, 0.2, 1)',
            EASE_SPRING: 'cubic-bezier(0.34, 1.25, 0.64, 1)',
            SHORT: '0.5s',
            MEDIUM: '0.75s',
            LONG: '0.95s'
        },

        LIMITS: {
            AUTOLOAD_VIEWPORT_FACTOR: 1.5,
            AUTOLOAD_HOP_AFTER_STALLS: 2,
            AUTOLOAD_MAX_STALLS: 4,
            AUTOLOAD_MAX_HIDDEN_ONLY_BATCHES: 30,
            RUNWAY_VH: 250,
            REFLOW_MAX_CELLS: 300,
            CAPTION_RESERVE_CHARS: 10,
            AUTOLOAD_MAX_BACKGROUND_NUDGES: 60,
            TOP_BAR_MAX_HEIGHT_RATIO: 0.16
        },

        LAYOUT: {
            GRID_COLUMNS: 3,
            GRID_GAP: 'clamp(0.0625rem, 0.3vw, 0.25rem)',
            PILL_LANE_HEIGHT_REM: 3.75,
            PILL_LANE_OFFSET_REM: 0.5625,
            PILL_ROW_GAP: '0.5rem',
            STICKY_TOP_MIN_REM: 0.875,
            VIEWPORT_EDGE_PAD_REM: 0.75,
            ROOT_FALLBACK_FONT_PX: 16
        },

        SELECTORS: {
            MAIN_CONTAINER: 'main, div[role="main"]',
            TABLIST: '[role="tablist"]',
            TOP_HEADERS: 'header, nav, div[role="banner"], div[role="navigation"]',
            NEW_REELS: ':is(main, div[role="main"]) a:is([href*="/reel/"], [href*="/reels/"]):has(img, video):not([data-xiv-overlay-injected])',
            ALL_INJECTED_REELS: 'a[data-xiv-overlay-injected="true"]',
            POST_LINKS: ':is(main, div[role="main"]) a:is([href*="/p/"], [href*="/reel/"], [href*="/reels/"]):has(img, video)',
            OPEN_DIALOG: '[role="dialog"][aria-modal="true"]',
            POST_ANCHOR: 'a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]',
            GRID_ROW: 'div._ac7v',
            GRID_CONTAINER: '[data-xiv-grid-container="true"]',
            GRID_CELLS: '[data-xiv-grid-row="true"] > *'
        },

        IDS: {
            DIALOG_OPEN_ATTR: 'xivDialogOpen',
            PILL_ANCHOR: 'xiv-pill-anchor',
            PILL_ROW: 'xiv-pill-row',
            PILL_LANE: 'xiv-pill-lane'
        },

        PILL_GLASS_LAYERS: ['lens', 'scatter', 'chroma', 'rim'],

        GLYPHS: {
            REELS: {
                FRAME: 'M8 3h8a5 5 0 0 1 5 5v8a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5V8a5 5 0 0 1 5-5z',
                SHOWN: 'M10 8.75v6.5L15.25 12z',
                HIDDEN: 'M9.25 9.25l5.5 5.5M14.75 9.25l-5.5 5.5'
            },
            VIEWED: {
                FRAME: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z',
                SHOWN: 'M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
                HIDDEN: 'M4.5 19.5L19.5 4.5'
            }
        },

        FILTERS: {
            reels: {
                ROOT_ATTR: 'xivRemoveReels',
                CELL_ATTR: 'xivReelCell',
                CELL_SELECTOR: '[data-xiv-reel-cell="true"]',
                SHORTCUT_CODE: 'KeyH',
                GLYPHS: 'REELS',
                LABEL: 'Reels',
                ARIA: 'Show Reels',
                TITLE: 'Show or hide Reels in the grid (Alt + Shift + H)',
                GROUP: 'Reels visibility',
                count: (n) => (n === 1 ? '1 Reel hidden' : `${n} Reels hidden`)
            },
            viewed: {
                ROOT_ATTR: 'xivHideViewed',
                CELL_ATTR: 'xivViewedCell',
                CELL_SELECTOR: '[data-xiv-viewed-cell="true"]',
                SHORTCUT_CODE: 'KeyV',
                GLYPHS: 'VIEWED',
                LABEL: 'Viewed',
                ARIA: 'Show viewed posts',
                TITLE: 'Show or hide viewed posts in the grid (Alt + Shift + V)',
                GROUP: 'Viewed posts visibility',
                count: (n) => (n === 1 ? '1 viewed post hidden' : `${n} viewed posts hidden`)
            }
        },

        TEXT: {
            PILL_ON: 'On',
            PILL_OFF: 'Off',
            RESUME: 'Resume',
            CAPTION_SHOWN: 'All shown',
            CAPTION_NONE: 'None hidden',
            hidden: (n) => `${n.toLocaleString()} hidden`
        },

        THEME: {
            DARK: {
                COVER_BG: '#0c1014',
                BTN_BG: 'rgba(30, 30, 30, 0.85)',
                BTN_TEXT: '#ffffff',
                BTN_BORDER: 'rgba(255, 255, 255, 0.15)',
                PILL_BG: 'rgba(255, 255, 255, 0.14)',
                PILL_TEXT: 'rgba(255, 255, 255, 0.96)',
                TRACK_BG: 'rgba(0, 0, 0, 0.34)',
                TRACK_ON_BG: 'rgba(255, 255, 255, 0.34)',
            },
            LIGHT: {
                COVER_BG: '#FFFFFF',
                BTN_BG: 'rgba(255, 255, 255, 0.95)',
                BTN_TEXT: '#000000',
                BTN_BORDER: 'rgba(0, 0, 0, 0.1)',
                PILL_BG: 'rgba(0, 0, 0, 0.10)',
                PILL_TEXT: '#000000',
                TRACK_BG: 'rgba(0, 0, 0, 0.14)',
                TRACK_ON_BG: 'rgba(0, 0, 0, 0.30)',
            }
        }
    };

    // =========================================================
    // UTILITIES
    // =========================================================
    const Utils = {
        debounce(fn, delay) {
            let timeoutId;
            return function (...args) {
                clearTimeout(timeoutId);
                timeoutId = setTimeout(() => fn.apply(this, args), delay);
            };
        },

        createSVG(pathD, viewBox = '0 0 24 24', customClass = '') {
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('viewBox', viewBox);
            svg.setAttribute('height', '24');
            svg.setAttribute('width', '24');
            if (customClass) svg.setAttribute('class', customClass);

            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', pathD);
            svg.appendChild(path);
            return svg;
        },

        extractShortcode(url) {
            if (!url) return null;
            const match = url.match(/\/(?:p|reel)\/([a-zA-Z0-9_-]+)\/?(?:[\?#].*)?$/);
            return match ? match[1] : null;
        }
    };

    // =========================================================
    // CROSS-TAB TICKET LOCK (Bakery Algorithm — Xiv Media Downloader)
    // =========================================================
    function createTicketLock(storageKey, label) {
        const tabId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
        let heartbeatTimer = null;

        function readTickets() {
            try {
                const parsed = JSON.parse(GM_getValue(storageKey, '{}'));
                return (parsed && typeof parsed === 'object') ? parsed : {};
            } catch (e) {
                return {};
            }
        }

        function writeTickets(tickets) {
            try {
                GM_setValue(storageKey, JSON.stringify(tickets));
            } catch (e) {
                console.error(`[IG Tracker][${label}] Failed to write ticket table`, e);
            }
        }

        function pruneStale(tickets) {
            const now = Date.now();
            let changed = false;
            Object.keys(tickets).forEach(id => {
                if (now - tickets[id].time > CONFIG.TICKET_STALE_MS) {
                    delete tickets[id];
                    changed = true;
                }
            });
            return changed;
        }

        function hasLowestTicket(tickets) {
            const mine = tickets[tabId];
            if (!mine) return false;
            return Object.keys(tickets).every(id => {
                if (id === tabId) return true;
                const other = tickets[id];
                if (other.num !== mine.num) return other.num > mine.num;
                return id > tabId;
            });
        }

        function waitForChange(timeoutMs) {
            return new Promise(resolve => {
                let settled = false;
                let listenerHandle = null;
                let fallbackTimer = null;

                const done = () => {
                    if (settled) return;
                    settled = true;
                    if (listenerHandle !== null && typeof GM_removeValueChangeListener === 'function') {
                        try { GM_removeValueChangeListener(listenerHandle); } catch (e) {}
                    }
                    if (fallbackTimer) clearTimeout(fallbackTimer);
                    resolve();
                };

                if (typeof GM_addValueChangeListener === 'function') {
                    try {
                        listenerHandle = GM_addValueChangeListener(storageKey, done);
                    } catch (e) {
                        listenerHandle = null;
                    }
                }
                fallbackTimer = setTimeout(done, timeoutMs);
            });
        }

        async function acquire() {
            const startedAt = Date.now();
            let tickets = readTickets();
            pruneStale(tickets);
            const myNum = 1 + Object.values(tickets).reduce((max, t) => Math.max(max, t.num), 0);
            tickets[tabId] = { num: myNum, time: Date.now() };
            writeTickets(tickets);

            while (true) {
                tickets = readTickets();
                let changed = pruneStale(tickets);
                if (!tickets[tabId]) {
                    tickets[tabId] = { num: myNum, time: Date.now() };
                    changed = true;
                }
                if (changed) writeTickets(tickets);

                if (hasLowestTicket(tickets)) return;

                if (Date.now() - startedAt > CONFIG.TICKET_ACQUIRE_TIMEOUT_MS) {
                    console.warn(`[IG Tracker][${label}] Fair-turn timeout — forcing execution.`);
                    return;
                }

                await waitForChange(CONFIG.TICKET_FALLBACK_POLL_MS * 4);
            }
        }

        function release() {
            if (heartbeatTimer) {
                clearInterval(heartbeatTimer);
                heartbeatTimer = null;
            }
            const tickets = readTickets();
            if (tickets[tabId]) {
                delete tickets[tabId];
                writeTickets(tickets);
            }
        }

        function startHeartbeat() {
            heartbeatTimer = setInterval(() => {
                const tickets = readTickets();
                if (tickets[tabId]) {
                    tickets[tabId].time = Date.now();
                    writeTickets(tickets);
                }
            }, CONFIG.TICKET_HEARTBEAT_MS);
        }

        async function withLock(callback) {
            await acquire();
            startHeartbeat();
            try {
                return await callback();
            } finally {
                release();
            }
        }

        return { withLock };
    }

    const SeenLock = createTicketLock(CONFIG.TICKET_KEY, 'SeenLock');

    // =========================================================
    // THREE-WAY SEEN MERGE ENGINE (Pure Logic)
    // =========================================================
    // Viewed post   -> present in Map (shortcode -> timestamp) -> saved in JSON
    // Unviewed post -> absent from Map                         -> removed from JSON
    //
    // Three-way merge rules against last synced snapshot (`baseKeys`):
    //   - In base, still in BOTH local & cloud -> keep (still viewed)
    //   - In base, missing from EITHER side    -> unviewed there, remove everywhere
    //   - Not in base, present on EITHER side  -> newly viewed, keep everywhere
    const SeenMerge = {
        // Normalizes current { shortcode: timestamp }, array [shortcode],
        // and legacy { shortcode: { s: true/false, t: timestamp } } payloads.
        // Legacy { s: false } entries are cleanly discarded!
        toMap(raw) {
            const map = new Map();
            if (!raw) return map;

            if (Array.isArray(raw)) {
                const now = Date.now();
                for (const code of raw) {
                    if (typeof code === 'string' && code) map.set(code, now);
                }
                return map;
            }

            if (typeof raw === 'object') {
                for (const [code, val] of Object.entries(raw)) {
                    if (!code || code === '__proto__') continue;
                    if (typeof val === 'number' && Number.isFinite(val)) {
                        map.set(code, val);
                    } else if (val === true) {
                        map.set(code, Date.now());
                    } else if (val && typeof val === 'object') {
                        if (val.s === true) {
                            map.set(code, Number.isFinite(val.t) ? val.t : Date.now());
                        }
                    }
                }
            }
            return map;
        },

        // Detects if a raw payload still contains legacy `{ s: ... }` objects
        // so the first sync knows to rewrite the cloud file into the clean format.
        hasLegacyEntries(raw) {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
            return Object.values(raw).some(v => v && typeof v === 'object' && 's' in v);
        },

        toPayload(map) {
            const entries = Array.from(map.entries()).sort((a, b) => (a[1] - b[1]) || a[0].localeCompare(b[0]));
            const obj = {};
            for (const [code, ts] of entries) {
                obj[code] = ts;
            }
            return obj;
        },

        sameKeys(mapA, mapB) {
            if (mapA.size !== mapB.size) return false;
            for (const key of mapA.keys()) {
                if (!mapB.has(key)) return false;
            }
            return true;
        },

        sameKeysAsSet(keySet, map) {
            if (!keySet || keySet.size !== map.size) return false;
            for (const key of map.keys()) {
                if (!keySet.has(key)) return false;
            }
            return true;
        },

        merge(localMap, cloudMap, baseKeys) {
            const result = new Map();
            const allKeys = new Set([...cloudMap.keys(), ...localMap.keys()]);

            allKeys.forEach(code => {
                const inLocal = localMap.has(code);
                const inCloud = cloudMap.has(code);
                const wasSynced = !!baseKeys && baseKeys.has(code);

                const keep = wasSynced ? (inLocal && inCloud) : (inLocal || inCloud);
                if (!keep) return;

                const localTs = localMap.get(code) || 0;
                const cloudTs = cloudMap.get(code) || 0;
                result.set(code, Math.max(localTs, cloudTs) || Date.now());
            });

            return result;
        }
    };

    // =========================================================
    // CLOUD API ENGINE (Versioned Compare-and-Swap)
    // =========================================================
    const CloudAPI = {
        rateLimitResetTime: 0,
        _putChain: Promise.resolve(),

        isRateLimited() {
            return Date.now() < this.rateLimitResetTime;
        },

        buildError(message, { isTransient = false, isConflict = false } = {}) {
            return Object.assign(new Error(message), { isTransient, isConflict });
        },

        // Distinguishes genuine GitHub rate limits from bad/expired tokens
        handleRateLimit(res) {
            if (res.status !== 403 && res.status !== 429) return false;
            if (res.status === 403 && !JSON.stringify(res.response || '').toLowerCase().includes('rate limit')) {
                return false;
            }
            this.rateLimitResetTime = Date.now() + CONFIG.CLOUD_RATE_LIMIT_BACKOFF_MS;
            console.warn('[IG Tracker] GitHub API rate limit hit. Pausing cloud sync for 1 hour.');
            UI.showAuthToast('GitHub Sync: Rate limit reached. Pausing sync for 1 hour.', 'warning');
            return true;
        },

        parseVersionHeader(headersText) {
            const match = /^x-cloud-version:\s*(\S+)/im.exec(headersText || '');
            return match ? match[1] : null;
        },

        getToken() {
            return (GM_getValue(CONFIG.TOKEN_KEY, '') || '').trim();
        },

        isValid() {
            return Boolean(this.getToken());
        },

        async promptForToken() {
            const currentToken = this.getToken();
            const newToken = window.prompt(
                '[Instagram Viewed Post Marker]\n\nEnter your GitHub Personal Access Token to enable cloud sync:\n\n(Leave blank to remove your token)',
                currentToken
            );
            if (newToken !== null) {
                const trimmedToken = newToken.trim();
                if (trimmedToken === '') {
                    GM_setValue(CONFIG.TOKEN_KEY, '');
                    UI.showAuthToast('GitHub Token removed. Sync disabled.', 'error');
                    return false;
                }

                GM_setValue(CONFIG.TOKEN_KEY, trimmedToken);
                this.rateLimitResetTime = 0;
                try {
                    await Storage.fetchCloudBackground(true);
                    UI.showAuthToast('GitHub Token authenticated and synced successfully!', 'success');
                } catch (e) {
                    console.warn('[IG Tracker] Initial sync failed with new token:', e);
                }
                return true;
            }
            return false;
        },

        getHeaders(targetPath = CLOUD_CONFIG.PATH) {
            return {
                'X-GitHub-Token': this.getToken(),
                'X-GitHub-Owner': CLOUD_CONFIG.OWNER,
                'X-GitHub-Repo': CLOUD_CONFIG.REPO,
                'X-GitHub-Path': targetPath,
                'X-GitHub-Branch': CLOUD_CONFIG.BRANCH
            };
        },

        fetchVersioned(targetPath = CLOUD_CONFIG.PATH) {
            return new Promise((resolve, reject) => {
                if (!this.getToken()) return resolve({ data: null, version: null });
                if (this.isRateLimited()) return reject(new Error('GitHub API is currently rate limited.'));

                GM_xmlhttpRequest({
                    method: 'GET',
                    url: CLOUD_CONFIG.WORKER_URL,
                    headers: this.getHeaders(targetPath),
                    responseType: 'json',
                    timeout: CONFIG.CLOUD_REQUEST_TIMEOUT_MS,
                    onload: (res) => {
                        if (this.handleRateLimit(res)) return reject(new Error('Rate limit hit.'));

                        if (res.status === 401 || res.status === 403) {
                            UI.showAuthToast('GitHub Sync: Invalid or unauthorized token. Click to update.', 'error');
                            return reject(new Error('Invalid or unauthorized GitHub token.'));
                        }

                        if (res.status === 200) {
                            let data = res.response;
                            if (typeof data === 'string') {
                                try { data = JSON.parse(data); }
                                catch (e) { return reject(new Error('Invalid JSON from cloud worker.')); }
                            }
                            resolve({
                                data: data ?? {},
                                version: this.parseVersionHeader(res.responseHeaders)
                            });
                        } else if (res.status === 404) {
                            resolve({ data: null, version: null });
                        } else {
                            reject(this.buildError(`Fetch failed with status ${res.status}`, {
                                isTransient: res.status >= 500
                            }));
                        }
                    },
                    onerror: () => reject(this.buildError('Network error while contacting cloud worker.', { isTransient: true })),
                    ontimeout: () => reject(this.buildError('Cloud fetch timed out.', { isTransient: true }))
                });
            });
        },

        put(targetPath, payloadData, expectedVersion = null) {
            const result = this._putChain.then(() => this._putNow(targetPath, payloadData, expectedVersion));
            this._putChain = result
                .catch(() => {})
                .then(() => new Promise(resolve => setTimeout(resolve, CONFIG.CLOUD_WRITE_MIN_GAP_MS)));
            return result;
        },

        _putNow(targetPath, payloadData, expectedVersion) {
            return new Promise((resolve, reject) => {
                if (!this.getToken()) return reject(new Error('No GitHub token configured.'));
                if (this.isRateLimited()) return reject(new Error('GitHub API is currently rate limited.'));

                const headers = {
                    ...this.getHeaders(targetPath),
                    'Content-Type': 'application/json'
                };
                if (expectedVersion) headers['X-Expected-Version'] = expectedVersion;

                GM_xmlhttpRequest({
                    method: 'PUT',
                    url: CLOUD_CONFIG.WORKER_URL,
                    headers,
                    data: JSON.stringify(payloadData),
                    responseType: 'json',
                    timeout: CONFIG.CLOUD_REQUEST_TIMEOUT_MS,
                    onload: (res) => {
                        if (this.handleRateLimit(res)) return reject(new Error('Rate limit hit.'));

                        if (res.status === 401 || res.status === 403) {
                            UI.showAuthToast('GitHub Sync: Invalid or unauthorized token. Click to update.', 'error');
                            return reject(new Error('Token rejected by server.'));
                        }

                        if (res.status >= 200 && res.status < 300) {
                            resolve({ version: this.parseVersionHeader(res.responseHeaders) });
                        } else {
                            let msg = `HTTP ${res.status}`;
                            if (res.response && res.response.error) msg += `: ${res.response.error}`;
                            reject(this.buildError(msg, {
                                isConflict: res.status === 409 || res.status === 422,
                                isTransient: res.status >= 500
                            }));
                        }
                    },
                    onerror: () => reject(this.buildError('Network error while uploading to cloud worker.', { isTransient: true })),
                    ontimeout: () => reject(this.buildError('Cloud upload timed out.', { isTransient: true }))
                });
            });
        }
    };

    // =========================================================
    // STORAGE & SYNC MODULE (Xiv Media Downloader Architecture)
    // =========================================================
    const Storage = {
        _map: new Map(), // shortcode -> timestamp (ONLY viewed posts exist in this map)
        _taskQueue: Promise.resolve(),
        _syncInFlight: null,
        _syncRerunRequested: false,
        _pushDebounceTimer: null,
        _retryLaterTimer: null,
        _retryLaterCount: 0,
        _lastSyncError: '',

        async init() {
            this.migrateLegacyNamespaces();
            this._map = this._readFreshLocalMap();
            this._cleanupLegacyLocalFormat();
            this.setupCrossTabSync();
            this.setupDirtyListener();

            if (!CloudAPI.getToken()) {
                UI.showAuthToast('GitHub Sync: Token missing. Click to add.', 'error');
            } else {
                this.fetchCloudBackground(true).catch(() => {});
            }
        },

        migrateLegacyNamespaces() {
            const oldToken = GM_getValue(CONFIG.LEGACY_TM_TOKEN_KEY, null);
            if (oldToken && !GM_getValue(CONFIG.TOKEN_KEY, null)) {
                GM_setValue(CONFIG.TOKEN_KEY, oldToken);
                this.cleanupLegacyKey(CONFIG.LEGACY_TM_TOKEN_KEY);
            }

            const oldData = GM_getValue(CONFIG.LEGACY_TM_STORAGE_KEY, null);
            if (oldData && !GM_getValue(CONFIG.STORAGE_KEY, null)) {
                GM_setValue(CONFIG.STORAGE_KEY, oldData);
                this.cleanupLegacyKey(CONFIG.LEGACY_TM_STORAGE_KEY);
            }

            const rawV2 = GM_getValue(CONFIG.LEGACY_V2_STORAGE_KEY, null);
            if (rawV2 && !GM_getValue(CONFIG.STORAGE_KEY, null)) {
                try {
                    const dataV2 = JSON.parse(rawV2);
                    const migrated = SeenMerge.toMap(dataV2);
                    GM_setValue(CONFIG.STORAGE_KEY, JSON.stringify(SeenMerge.toPayload(migrated)));
                    this.cleanupLegacyKey(CONFIG.LEGACY_V2_STORAGE_KEY);
                } catch (e) {
                    console.warn('[IG Tracker] V2 legacy migration failed:', e);
                }
            }
        },

        cleanupLegacyKey(key) {
            try {
                if (typeof GM_deleteValue === 'function' && GM_getValue(key, undefined) !== undefined) {
                    GM_deleteValue(key);
                }
            } catch (e) {}
        },

        _queueTask(taskFn) {
            this._taskQueue = this._taskQueue.then(taskFn).catch(e => {
                console.error('[IG Tracker] Storage task queue exception', e);
            });
            return this._taskQueue;
        },

        _readFreshLocalMap() {
            try {
                const rawStr = GM_getValue(CONFIG.STORAGE_KEY, null);
                if (!rawStr) return new Map();
                return SeenMerge.toMap(JSON.parse(rawStr));
            } catch (e) {
                console.warn('[IG Tracker] Local storage unreadable; preserving in-memory state.');
                return new Map(this._map);
            }
        },

        // Rewrites local storage once if it still had legacy `{ s: false }` tombstones
        _cleanupLegacyLocalFormat() {
            try {
                const rawStr = GM_getValue(CONFIG.STORAGE_KEY, null);
                if (!rawStr) return;
                const parsed = JSON.parse(rawStr);
                if (SeenMerge.hasLegacyEntries(parsed)) {
                    GM_setValue(CONFIG.STORAGE_KEY, JSON.stringify(SeenMerge.toPayload(this._map)));
                }
            } catch (e) {}
        },

        _readBase() {
            try {
                const raw = GM_getValue(CONFIG.BASE_KEY, null);
                if (!raw) return null;
                const parsed = JSON.parse(raw);
                return Array.isArray(parsed) ? new Set(parsed.filter(k => typeof k === 'string')) : null;
            } catch (e) {
                return null;
            }
        },

        _writeBase(mergedMap) {
            GM_setValue(CONFIG.BASE_KEY, JSON.stringify(Array.from(mergedMap.keys())));
        },

        _setDirty(isDirty) {
            if (GM_getValue(CONFIG.DIRTY_KEY, false) !== isDirty) {
                GM_setValue(CONFIG.DIRTY_KEY, isDirty);
            }
        },

        // Diffs old in-memory map vs new map and dispatches UI updates for every added/removed post
        _applyMapAndNotifyUI(nextMap) {
            const changedCodes = [];

            for (const code of nextMap.keys()) {
                if (!this._map.has(code)) changedCodes.push([code, true]);
            }
            for (const code of this._map.keys()) {
                if (!nextMap.has(code)) changedCodes.push([code, false]);
            }

            this._map = new Map(nextMap);

            for (const [shortcode, isSeen] of changedCodes) {
                document.dispatchEvent(new CustomEvent(`${CONFIG.UI_PREFIX}-sync`, {
                    detail: { shortcode, isSeen }
                }));
            }
        },

        // Instant zero-polling sync across all open Instagram tabs on the same browser
        setupCrossTabSync() {
            if (typeof GM_addValueChangeListener !== 'function') return;
            GM_addValueChangeListener(CONFIG.STORAGE_KEY, (key, oldValue, newValue, remote) => {
                if (!remote) return;
                try {
                    const remoteLocalMap = SeenMerge.toMap(JSON.parse(newValue || '{}'));
                    this._applyMapAndNotifyUI(remoteLocalMap);
                } catch (e) {
                    console.warn('[IG Tracker] Failed reading cross-tab storage update:', e);
                }
            });
        },

        // Cross-tab dirty hand-off: if a background/closing tab marks dirty, a visible tab finishes the push
        setupDirtyListener() {
            if (typeof GM_addValueChangeListener === 'function') {
                GM_addValueChangeListener(CONFIG.DIRTY_KEY, (key, oldValue, newValue, remote) => {
                    if (remote && newValue === true && document.visibilityState === 'visible') {
                        this._scheduleImmediatePush();
                    }
                });
            }

            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState !== 'visible') return;
                if (GM_getValue(CONFIG.DIRTY_KEY, false)) {
                    this._scheduleImmediatePush();
                } else {
                    this.fetchCloudBackground(false, true).catch(() => {});
                }
            });
        },

        // Coalesces rapid clicks within 300ms into a single fast cloud transaction
        _scheduleImmediatePush() {
            if (this._pushDebounceTimer) clearTimeout(this._pushDebounceTimer);
            this._pushDebounceTimer = setTimeout(() => {
                this._pushDebounceTimer = null;
                this.saveCloud().catch(() => {});
            }, CONFIG.LOCAL_PUSH_DEBOUNCE_MS);
        },

        _scheduleRetryLater() {
            if (this._retryLaterTimer || this._retryLaterCount >= CONFIG.SYNC_RETRY_LATER_MAX) return;
            this._retryLaterCount++;
            this._retryLaterTimer = setTimeout(() => {
                this._retryLaterTimer = null;
                this._sync().catch(() => {});
            }, CONFIG.SYNC_RETRY_LATER_MS);
        },

        async fetchCloudBackground(force = false, isFocusEvent = false) {
            if (!CloudAPI.isValid() || CloudAPI.isRateLimited()) return;
            const now = Date.now();
            const lastFetch = GM_getValue(CONFIG.LAST_FETCH_KEY, 0);
            const isDirty = GM_getValue(CONFIG.DIRTY_KEY, false);

            if (!force && !isDirty) {
                const throttle = isFocusEvent ? CONFIG.CLOUD_FOCUS_THROTTLE_MS : CONFIG.CLOUD_POLL_INTERVAL_MS;
                if (now - lastFetch < throttle) return;
            }

            GM_setValue(CONFIG.LAST_FETCH_KEY, now);
            try {
                await this._sync();
            } catch (e) {
                if (force) throw e;
            }
        },

        async saveCloud() {
            if (!CloudAPI.isValid() || CloudAPI.isRateLimited()) return 'skipped';
            await this._sync();
            return 'synced';
        },

        // Overlapping sync triggers share one in-flight run; edits during flight request an automatic pass
        _sync() {
            if (this._syncInFlight) {
                this._syncRerunRequested = true;
                return this._syncInFlight;
            }
            this._syncInFlight = this._runSyncPasses().finally(() => {
                this._syncInFlight = null;
            });
            return this._syncInFlight;
        },

        async _runSyncPasses() {
            let passes = 0;
            try {
                do {
                    this._syncRerunRequested = false;
                    passes++;
                    await this._syncOnce();
                } while (this._syncRerunRequested && passes < CONFIG.SYNC_MAX_PASSES);
                this._lastSyncError = '';
                this._retryLaterCount = 0;
            } catch (e) {
                if (e.message !== this._lastSyncError) {
                    console.warn(`[IG Tracker] Cloud sync did not finish: ${e.message}`);
                }
                this._lastSyncError = e.message;
                this._scheduleRetryLater();
                throw e;
            }
        },

        async _syncOnce() {
            let lastTransientError = null;

            for (let attempt = 1; attempt <= CONFIG.SYNC_MAX_CONFLICT_RETRIES; attempt++) {
                let delayMs = CONFIG.SYNC_CONFLICT_RETRY_MS;
                try {
                    const finished = await this._attemptSync();
                    if (finished) {
                        GM_setValue(CONFIG.LAST_FETCH_KEY, Date.now());
                        return;
                    }
                } catch (e) {
                    if (!e.isTransient) {
                        this._setDirty(true);
                        throw e;
                    }
                    lastTransientError = e;
                    delayMs = CONFIG.SYNC_TRANSIENT_RETRY_BASE_MS * (2 ** (attempt - 1));
                }

                if (attempt < CONFIG.SYNC_MAX_CONFLICT_RETRIES) {
                    await new Promise(resolve => setTimeout(resolve, delayMs));
                }
            }

            this._setDirty(true);
            if (lastTransientError) {
                throw new Error(`Could not reach cloud (${lastTransientError.message}). Saved locally; will retry.`);
            }
            throw new Error('Cloud file kept changing while syncing; will retry automatically.');
        },

        // Single pull -> three-way merge -> conditional versioned push -> atomic commit
        async _attemptSync() {
            const cloud = await CloudAPI.fetchVersioned(CLOUD_CONFIG.PATH);
            const cloudFileMissing = cloud.data === null;

            if (!cloudFileMissing && typeof cloud.data !== 'object') {
                throw new Error('Cloud JSON format is invalid; sync paused to protect data.');
            }

            const cloudMap = SeenMerge.toMap(cloud.data);
            const cloudHadLegacy = SeenMerge.hasLegacyEntries(cloud.data);

            const plan = await this._planMerge(cloudMap, cloudFileMissing, cloudHadLegacy);

            if (plan.needsPush) {
                try {
                    await CloudAPI.put(CLOUD_CONFIG.PATH, SeenMerge.toPayload(plan.merged), cloud.version);
                } catch (e) {
                    if (e && e.isConflict) return false; // Another device wrote first — loop and re-merge!
                    throw e;
                }
            }

            await this._commitMerge(plan);
            return true;
        },

        async _planMerge(cloudMap, cloudFileMissing, cloudHadLegacy) {
            let plan = null;
            await this._queueTask(() => SeenLock.withLock(async () => {
                const localMap = this._readFreshLocalMap();
                const baseKeys = cloudFileMissing ? null : this._readBase();
                const merged = SeenMerge.merge(localMap, cloudMap, baseKeys);

                const needsPush = cloudFileMissing
                    ? merged.size > 0
                    : (cloudHadLegacy || !SeenMerge.sameKeys(merged, cloudMap));

                plan = { localMap, baseKeys, merged, needsPush };
            }));
            return plan;
        },

        // Layers any clicks made *while* the HTTP request was in flight right back on top
        async _commitMerge(plan) {
            let hasPendingLocalChanges = false;

            await this._queueTask(() => SeenLock.withLock(async () => {
                const currentMap = this._readFreshLocalMap();
                const finalMap = SeenMerge.merge(currentMap, plan.merged, plan.localMap);

                const storageChanged = !SeenMerge.sameKeys(finalMap, currentMap);
                if (storageChanged) {
                    GM_setValue(CONFIG.STORAGE_KEY, JSON.stringify(SeenMerge.toPayload(finalMap)));
                }
                this._applyMapAndNotifyUI(finalMap);

                if (!SeenMerge.sameKeysAsSet(plan.baseKeys, plan.merged)) {
                    this._writeBase(plan.merged);
                }

                hasPendingLocalChanges = !SeenMerge.sameKeys(finalMap, plan.merged);
                this._setDirty(hasPendingLocalChanges);
            }));

            if (hasPendingLocalChanges) {
                this._syncRerunRequested = true;
            }
        },

        // Viewed -> add shortcode to JSON. Unviewed -> delete shortcode from JSON.
        toggle(shortcode) {
            const willBeSeen = !this._map.has(shortcode);
            const now = Date.now();

            // 1. Optimistic immediate in-memory + DOM update (0ms UI latency)
            if (willBeSeen) {
                this._map.set(shortcode, now);
            } else {
                this._map.delete(shortcode);
            }

            document.dispatchEvent(new CustomEvent(`${CONFIG.UI_PREFIX}-sync`, {
                detail: { shortcode, isSeen: willBeSeen }
            }));

            // 2. Atomic cross-tab locked persistence + immediate coalesced cloud sync
            this._queueTask(() => SeenLock.withLock(async () => {
                const freshMap = this._readFreshLocalMap();
                if (willBeSeen) {
                    freshMap.set(shortcode, now);
                } else {
                    freshMap.delete(shortcode);
                }
                this._map = freshMap;
                GM_setValue(CONFIG.STORAGE_KEY, JSON.stringify(SeenMerge.toPayload(freshMap)));
                this._setDirty(true);
            })).then(() => {
                this._scheduleImmediatePush();
            });

            return willBeSeen;
        },

        has(shortcode) {
            return this._map.has(shortcode);
        }
    };

    // =========================================================
    // PAGE CONTEXT MODULE
    // =========================================================
    const PageContext = {
        shouldScanGrid() {
            const path = window.location.pathname;
            const excluded = ['/', '/explore', '/reels', '/direct', '/stories', '/accounts'];
            if (excluded.some(p => path === p || path.startsWith(p + '/'))) return false;
            return true;
        },

        isSinglePostPermalink() {
            return /^\/(?:[^/]+\/)?p\/[a-zA-Z0-9_-]+\/?$/.test(window.location.pathname)
                || /^\/[^/]+\/reel\/[a-zA-Z0-9_-]+\/?$/.test(window.location.pathname);
        },

        isProfileReelsTab() {
            return /^\/[^/]+\/reels\/?$/.test(window.location.pathname);
        }
    };

    // =========================================================
    // POST EXPANDER MODULE (Single-Post Permalink Pages Only)
    // =========================================================
    const PostExpander = {
        _resizeHandler: null,
        _spacerWarned: false,

        apply(rightPanel) {
            try {
                if (!PageContext.isSinglePostPermalink()) return;
                if (rightPanel.closest('[role="dialog"]')) return;
                if (rightPanel.dataset.xivExpanded === 'true') return;

                const row = rightPanel.parentElement;
                const wrapper = row ? row.parentElement : null;
                if (!row || !wrapper) {
                    console.warn('[IG Tracker][PostExpander] Could not locate post row/wrapper. Skipping expansion.');
                    return;
                }

                const leftPanel = Array.from(row.children).find(child => child !== rightPanel);

                this.captureAspectRatio(leftPanel);

                wrapper.classList.add(`${CONFIG.UI_PREFIX}-post-wrapper`);
                row.classList.add(`${CONFIG.UI_PREFIX}-post-row`);

                rightPanel.dataset.xivExpanded = 'true';

                requestAnimationFrame(() => {
                    this.expandCommentScrollArea(rightPanel);
                    this.applyMediaSize(leftPanel, row, rightPanel);
                });

                if (!this._resizeHandler) {
                    this._resizeHandler = Utils.debounce(() => {
                        document.querySelectorAll(`.${CONFIG.UI_PREFIX}-media-sized`).forEach(panel => {
                            const panelRow = panel.parentElement;
                            const panelRightPanel = panelRow && Array.from(panelRow.children).find(c => c !== panel);
                            if (panelRow && panelRightPanel) this.applyMediaSize(panel, panelRow, panelRightPanel);
                        });
                    }, 150);
                    window.addEventListener('resize', this._resizeHandler);
                }
            } catch (e) {
                console.warn('[IG Tracker][PostExpander] Failed to expand post height/width:', e);
            }
        },

        captureAspectRatio(leftPanel) {
            if (!leftPanel) return;
            try {
                const rect = leftPanel.getBoundingClientRect();
                if (!rect.width || !rect.height) {
                    console.warn('[IG Tracker][PostExpander] Could not measure native media size. Leaving media panel unchanged.');
                    return;
                }

                leftPanel.classList.add(`${CONFIG.UI_PREFIX}-media-sized`);
                leftPanel.dataset.xivAspectRatio = String(rect.width / rect.height);
                leftPanel.style.setProperty('flex', '0 0 auto', 'important');
                leftPanel.style.setProperty('align-self', 'center', 'important');
            } catch (e) {
                console.warn('[IG Tracker][PostExpander] Failed to capture media aspect ratio:', e);
            }
        },

        applyMediaSize(leftPanel, row, rightPanel) {
            if (!leftPanel || !row || !rightPanel) return;
            try {
                const aspectRatio = parseFloat(leftPanel.dataset.xivAspectRatio);
                if (!aspectRatio) return;

                const availableHeight = row.clientHeight;
                const availableWidth = row.clientWidth - rightPanel.getBoundingClientRect().width;
                if (!availableHeight || !availableWidth) return;

                const targetHeight = availableHeight;
                const targetWidth = Math.min(availableWidth, targetHeight * aspectRatio);

                leftPanel.style.setProperty('width', `${targetWidth}px`, 'important');
                leftPanel.style.setProperty('height', `${targetHeight}px`, 'important');
                leftPanel.style.setProperty('max-width', `${targetWidth}px`, 'important');
                leftPanel.style.setProperty('max-height', `${targetHeight}px`, 'important');

                this.syncCarouselSpacer(leftPanel, targetWidth, targetHeight);
            } catch (e) {
                console.warn('[IG Tracker][PostExpander] Failed to size media panel:', e);
            }
        },

        syncCarouselSpacer(leftPanel, width, height) {
            const spacer = leftPanel.querySelector('[style*="aspect-ratio"]');
            if (!spacer) {
                if (!this._spacerWarned) {
                    this._spacerWarned = true;
                    console.warn('[IG Tracker][PostExpander] Could not find the carousel spacer. The media may not fill the full post height.');
                }
                return;
            }

            if (!('xivOrigAspect' in spacer.dataset)) {
                spacer.dataset.xivOrigAspect = spacer.style.getPropertyValue('aspect-ratio');
            }
            spacer.style.setProperty('aspect-ratio', `${width} / ${height}`);
        },

        expandCommentScrollArea(rightPanel) {
            try {
                let target = null;
                let maxOverflow = CONFIG.POST_EXPAND_MIN_OVERFLOW_PX;

                Array.from(rightPanel.children).forEach(child => {
                    const overflow = child.scrollHeight - child.clientHeight;
                    if (overflow > maxOverflow) {
                        maxOverflow = overflow;
                        target = child;
                    }
                });

                if (target) {
                    target.classList.add(`${CONFIG.UI_PREFIX}-comment-scroll`);
                }
            } catch (e) {
                console.warn('[IG Tracker][PostExpander] Failed to enhance comment scroll area:', e);
            }
        },

        teardown() {
            try {
                document.querySelectorAll(`.${CONFIG.UI_PREFIX}-post-wrapper`).forEach(el => {
                    el.classList.remove(`${CONFIG.UI_PREFIX}-post-wrapper`);
                });
                document.querySelectorAll(`.${CONFIG.UI_PREFIX}-post-row`).forEach(el => {
                    el.classList.remove(`${CONFIG.UI_PREFIX}-post-row`);
                });
                document.querySelectorAll(`.${CONFIG.UI_PREFIX}-comment-scroll`).forEach(el => {
                    el.classList.remove(`${CONFIG.UI_PREFIX}-comment-scroll`);
                });
                document.querySelectorAll(`.${CONFIG.UI_PREFIX}-right-panel`).forEach(el => {
                    delete el.dataset.xivExpanded;
                });
                document.querySelectorAll(`.${CONFIG.UI_PREFIX}-media-sized`).forEach(el => {
                    el.classList.remove(`${CONFIG.UI_PREFIX}-media-sized`);
                    el.style.removeProperty('flex');
                    el.style.removeProperty('align-self');
                    el.style.removeProperty('width');
                    el.style.removeProperty('height');
                    el.style.removeProperty('max-width');
                    el.style.removeProperty('max-height');
                    delete el.dataset.xivAspectRatio;
                });

                document.querySelectorAll('[data-xiv-orig-aspect]').forEach(el => {
                    const original = el.dataset.xivOrigAspect;
                    if (original) el.style.setProperty('aspect-ratio', original);
                    else el.style.removeProperty('aspect-ratio');
                    delete el.dataset.xivOrigAspect;
                });

                if (this._resizeHandler) {
                    window.removeEventListener('resize', this._resizeHandler);
                    this._resizeHandler = null;
                }
            } catch (e) {
                console.warn('[IG Tracker][PostExpander] Teardown failed:', e);
            }
        }
    };

    // =========================================================
    // ROUTER MODULE (SPA Navigation Detection)
    // =========================================================
    const Router = {
        currentPath: window.location.pathname,
        settleTimer: null,

        init() {
            try {
                this.patchHistoryMethod('pushState');
                this.patchHistoryMethod('replaceState');
                window.addEventListener('popstate', () => this.handleChange());
            } catch (e) {
                console.warn('[IG Tracker][Router] Failed to initialize navigation detection:', e);
            }
        },

        patchHistoryMethod(methodName) {
            const original = history[methodName];
            if (typeof original !== 'function') return;

            history[methodName] = function (...args) {
                const result = original.apply(this, args);
                Router.handleChange();
                return result;
            };
        },

        handleChange() {
            const newPath = window.location.pathname;
            if (newPath === this.currentPath) return;
            this.currentPath = newPath;

            clearTimeout(this.settleTimer);
            this.settleTimer = setTimeout(() => this.onNavigate(), CONFIG.ROUTER_SETTLE_DELAY_MS);
        },

        onNavigate() {
            try {
                PostExpander.teardown();
                App.resetActionBarMarkers();
                requestAnimationFrame(() => App.scanAll());
            } catch (e) {
                console.warn('[IG Tracker][Router] Navigation handling failed:', e);
            }
        }
    };

    // =========================================================
    // UI MODULE
    // =========================================================
    const UI = {
        injectStyles() {
            const style = document.createElement('style');
            style.textContent = `
                /* ----------------- GRID STYLES ----------------- */
                .${CONFIG.UI_PREFIX}-grid-wrapper {
                    position: absolute;
                    inset: 0;
                    z-index: 10;
                    pointer-events: none;
                    border-radius: inherit;
                    overflow: hidden;
                }

                [role="dialog"] .${CONFIG.UI_PREFIX}-grid-wrapper {
                    display: none !important;
                }

                .${CONFIG.UI_PREFIX}-overlay {
                    position: absolute;
                    inset: 0;
                    background: rgba(0, 0, 0, ${CONFIG.OVERLAY_DIM_OPACITY});
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    opacity: 0;
                    transition: opacity 0.2s ease;
                }
                .${CONFIG.UI_PREFIX}-overlay.active { opacity: 1; }

                .${CONFIG.UI_PREFIX}-overlay svg {
                    width: ${CONFIG.CHECKMARK_SIZE};
                    height: ${CONFIG.CHECKMARK_SIZE};
                    fill: ${CONFIG.CHECKMARK_COLOR};
                }

                .${CONFIG.UI_PREFIX}-grid-btn {
                    position: absolute;
                    bottom: 0.5rem; right: 0.5rem;
                    width: 2.2rem; height: 2.2rem;
                    background: rgba(0, 0, 0, 0.6);
                    border: 1px solid rgba(255,255,255,0.2);
                    border-radius: 50%;
                    display: flex; align-items: center; justify-content: center;
                    cursor: pointer; pointer-events: auto;
                    transition: all 0.2s cubic-bezier(0.25, 0.8, 0.25, 1);
                    backdrop-filter: blur(4px);
                    outline: none;
                    -webkit-tap-highlight-color: transparent;
                }
                .${CONFIG.UI_PREFIX}-grid-btn:hover {
                    background: rgba(0, 0, 0, 0.85);
                    transform: scale(1.1);
                }
                .${CONFIG.UI_PREFIX}-grid-btn.active {
                    background: rgba(74, 222, 128, 0.9);
                    border-color: rgba(74, 222, 128, 1);
                }
                .${CONFIG.UI_PREFIX}-grid-btn svg {
                    width: 1.2rem;
                    height: 1.2rem; fill: #fff;
                }

                /* ----------------- ACTION BAR STYLES ----------------- */
                .${CONFIG.UI_PREFIX}-action-btn {
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    background: transparent;
                    border: none;
                    padding: 8px;
                    margin: 0;
                    cursor: pointer;
                    color: inherit;
                    height: 40px;
                    width: 40px;
                    flex-shrink: 0;
                    box-sizing: border-box;
                    align-self: center;
                    transition: transform 0.15s ease;
                    outline: none;
                    -webkit-tap-highlight-color: transparent;
                }
                .${CONFIG.UI_PREFIX}-action-btn:active {
                    transform: scale(0.9);
                }

                /* ----------------- RESPONSIVE LAYOUT FIXES ----------------- */
                .${CONFIG.UI_PREFIX}-action-section {
                    column-gap: 4px !important;
                }

                /* ----------------- POST EXPANSION (single-post permalink pages only) ----------------- */
                .${CONFIG.UI_PREFIX}-post-wrapper {
                    height: clamp(${CONFIG.POST_EXPAND_MIN_HEIGHT}, ${CONFIG.POST_EXPAND_PREFERRED_HEIGHT}, ${CONFIG.POST_EXPAND_MAX_HEIGHT}) !important;
                    max-height: none !important;
                    max-width: 100% !important;
                    width: 100% !important;
                }

                .${CONFIG.UI_PREFIX}-post-row {
                    height: 100% !important;
                    width: 100% !important;
                    max-width: 100% !important;
                    align-items: stretch !important;
                    justify-content: center !important;
                }

                @media (min-width: 768px) {
                    .${CONFIG.UI_PREFIX}-right-panel {
                        width: fit-content !important;
                        min-width: 335px !important;
                        max-width: 385px !important;
                        flex: 0 0 auto !important;
                        height: 100% !important;
                        display: flex !important;
                        flex-direction: column !important;
                        overflow: hidden !important;
                        transition: width 0.2s ease, max-width 0.2s ease;
                    }
                }

                .${CONFIG.UI_PREFIX}-comment-scroll {
                    flex: 1 1 auto !important;
                    min-height: 0 !important;
                    overflow-y: auto !important;
                }

                /* ----------------- TOAST STYLES ----------------- */
                .${CONFIG.UI_PREFIX}-toast {
                    position: fixed;
                    bottom: 2rem;
                    right: 2rem;
                    background: rgba(20, 20, 20, 0.95);
                    backdrop-filter: blur(10px);
                    border: 1px solid transparent;
                    border-left: 4px solid transparent;
                    color: #fff;
                    padding: 1rem 1.2rem;
                    border-radius: 0.6rem;
                    font-size: 0.9rem;
                    font-weight: 500;
                    box-shadow: 0 8px 16px rgba(0,0,0,0.5);
                    display: flex;
                    align-items: center;
                    gap: 1.5rem;
                    z-index: 999999;
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
                    animation: xivToastFadeIn 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards;
                    transition: background 0.2s;
                }
                .${CONFIG.UI_PREFIX}-toast.error {
                    border-color: #e57373;
                    border-left-color: #e57373;
                    cursor: pointer;
                }
                .${CONFIG.UI_PREFIX}-toast.success {
                    border-color: #4ade80;
                    border-left-color: #4ade80;
                    cursor: default;
                }
                .${CONFIG.UI_PREFIX}-toast.warning {
                    border-color: #facc15;
                    border-left-color: #facc15;
                    cursor: default;
                }
                .${CONFIG.UI_PREFIX}-toast.error:hover {
                    background: rgba(40, 40, 40, 0.95);
                }
                .${CONFIG.UI_PREFIX}-toast button {
                    background: transparent;
                    border: none;
                    color: #aaa;
                    font-size: 1.2rem;
                    cursor: pointer;
                    padding: 0;
                    line-height: 1;
                    transition: color 0.2s;
                    outline: none;
                }
                .${CONFIG.UI_PREFIX}-toast button:hover {
                    color: #fff;
                }
                @keyframes xivToastFadeIn {
                    from { opacity: 0; transform: translateX(20px) scale(0.95); }
                    to { opacity: 1; transform: translateX(0) scale(1); }
                }
                @keyframes xivToastFadeOut {
                    from { opacity: 1; transform: translateX(0) scale(1); }
                    to { opacity: 0; transform: translateX(20px) scale(0.95); }
                }
            ` + Hider.buildCss();
            document.head.appendChild(style);

            document.addEventListener(`${CONFIG.UI_PREFIX}-sync`, (e) => {
                const { shortcode, isSeen } = e.detail;

                const gridWrappers = document.querySelectorAll(`.${CONFIG.UI_PREFIX}-grid-wrapper[data-shortcode="${shortcode}"]`);
                gridWrappers.forEach(wrapper => {
                    const overlay = wrapper.querySelector(`.${CONFIG.UI_PREFIX}-overlay`);
                    const btn = wrapper.querySelector(`.${CONFIG.UI_PREFIX}-grid-btn`);
                    Hider.onViewedChange(wrapper.parentElement, isSeen);
                    if (isSeen) {
                        overlay.classList.add('active');
                        btn.classList.add('active');
                    } else {
                        overlay.classList.remove('active');
                        btn.classList.remove('active');
                    }
                });

                const actionBtns = document.querySelectorAll(`.${CONFIG.UI_PREFIX}-action-btn[data-shortcode="${shortcode}"]`);
                actionBtns.forEach(btn => {
                    this.renderActionIcon(btn, isSeen, btn.dataset.svgClass);
                });
            });
        },

        showAuthToast(message, type = 'error') {
            this.removeAuthToast(null, true);

            const toast = document.createElement('div');
            toast.id = `${CONFIG.UI_PREFIX}-auth-toast`;
            toast.className = `${CONFIG.UI_PREFIX}-toast ${type}`;

            const text = document.createElement('span');
            text.textContent = message;
            toast.appendChild(text);

            if (type === 'error' || type === 'warning') {
                const closeBtn = document.createElement('button');
                closeBtn.innerHTML = '✕';
                closeBtn.title = "Dismiss";
                closeBtn.onclick = (e) => {
                    e.stopPropagation();
                    this.removeAuthToast(toast);
                };
                toast.appendChild(closeBtn);
            }

            if (type === 'error') {
                toast.onclick = () => {
                    CloudAPI.promptForToken();
                };
            } else if (type === 'success') {
                setTimeout(() => {
                    this.removeAuthToast(toast);
                }, 3000);
            } else if (type === 'warning') {
                setTimeout(() => {
                    this.removeAuthToast(toast);
                }, 6000);
            }

            document.body.appendChild(toast);
        },

        removeAuthToast(specificToast = null, immediate = false) {
            const toast = specificToast || document.getElementById(`${CONFIG.UI_PREFIX}-auth-toast`);
            if (toast) {
                if (immediate) {
                    toast.remove();
                    return;
                }
                toast.style.animation = 'xivToastFadeOut 0.3s forwards';
                setTimeout(() => {
                    if (toast.parentNode) toast.remove();
                }, 300);
            }
        },

        injectGridUI(linkEl, shortcode) {
            const isSeen = Storage.has(shortcode);

            const wrapper = document.createElement('div');
            wrapper.className = `${CONFIG.UI_PREFIX}-grid-wrapper`;
            wrapper.dataset.shortcode = shortcode;

            const overlay = document.createElement('div');
            overlay.className = `${CONFIG.UI_PREFIX}-overlay ${isSeen ? 'active' : ''}`;
            overlay.appendChild(Utils.createSVG(ICONS.check));

            const btn = document.createElement('button');
            btn.className = `${CONFIG.UI_PREFIX}-grid-btn ${isSeen ? 'active' : ''}`;
            btn.title = "Toggle Seen Status";
            btn.appendChild(Utils.createSVG(ICONS.eye));

            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                Storage.toggle(shortcode);
            });

            wrapper.appendChild(overlay);
            wrapper.appendChild(btn);
            linkEl.appendChild(wrapper);
            Hider.markViewedNow(linkEl, isSeen);
        },

        verifyGridGeometry(links) {
            try {
                if (this._geometryWarned) return;
                const tolerance = CONFIG.GEOMETRY_TOLERANCE_PX;

                const drifted = links.some(link => {
                    const wrapper = link.querySelector(`.${CONFIG.UI_PREFIX}-grid-wrapper`);
                    const media = link.querySelector('img, video') || link;
                    if (!wrapper || !media.isConnected) return false;

                    const w = wrapper.getBoundingClientRect();
                    const m = media.getBoundingClientRect();
                    if (!m.width || !m.height) return false;

                    return Math.abs(w.width - m.width) > tolerance
                        || Math.abs(w.height - m.height) > tolerance
                        || Math.abs(w.left - m.left) > tolerance
                        || Math.abs(w.top - m.top) > tolerance;
                });

                if (drifted) {
                    this._geometryWarned = true;
                    console.warn('[IG Tracker][UI] Seen-overlay does not match the post thumbnail size. Instagram may have changed its grid layout — checkmarks may look misplaced.');
                }
            } catch (e) {
                console.warn('[IG Tracker][UI] Geometry check failed:', e);
            }
        },

        injectActionBarUI(anchorElement, originalSvg, shortcode) {
            const parentContainer = anchorElement.parentNode;
            if (parentContainer) {
                parentContainer.style.display = 'flex';
                parentContainer.style.alignItems = 'center';
            }

            const btn = document.createElement('button');
            btn.className = `${CONFIG.UI_PREFIX}-action-btn`;
            btn.dataset.shortcode = shortcode;
            btn.title = "Toggle Seen Status";

            let nativeClass = originalSvg.getAttribute('class') || '';
            nativeClass = nativeClass.replace(`${CONFIG.UI_PREFIX}-processed`, '').trim();
            btn.dataset.svgClass = nativeClass;

            const isSeen = Storage.has(shortcode);
            this.renderActionIcon(btn, isSeen, nativeClass);

            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                Storage.toggle(shortcode);
            });

            anchorElement.parentNode.insertBefore(btn, anchorElement);
        },

        renderActionIcon(btnContainer, isSeen, nativeClass) {
            btnContainer.innerHTML = '';
            const svg = Utils.createSVG(ICONS.eye, '0 0 24 24', nativeClass);

            if (isSeen) {
                svg.style.color = '#4ade80';
                svg.style.fill = '#4ade80';
            } else {
                svg.style.color = 'currentColor';
                svg.style.fill = 'currentColor';
            }

            btnContainer.appendChild(svg);
        }
    };

    // =========================================================
    // PROFILE GRID HIDER MODULE
    // =========================================================
    const Hider = (() => {
        const FILTER_NAMES = Object.keys(HIDER.FILTERS);
        const SVG_NS = 'http://www.w3.org/2000/svg';

        const log = (module, ...args) => {
            if (HIDER.DEBUG) console.log(`[${HIDER.LOG_PREFIX}][${module}]`, ...args);
        };

        const warn = (module, message, ...args) => {
            console.warn(`[${HIDER.LOG_PREFIX}][${module}] ${message}`, ...args);
        };

        const haltEvent = (e) => {
            e.preventDefault();
            e.stopPropagation();
        };

        const isTypingTarget = (target) => (
            target instanceof HTMLElement &&
            (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
        );

        const prefersReducedMotion = () => (
            Boolean(window.matchMedia) && window.matchMedia('(prefers-reduced-motion: reduce)').matches
        );

        const filters = Object.fromEntries(FILTER_NAMES.map(name => [name, false]));
        let pillBar = null;
        let gridObserver = null;
        let lastUrl = '';
        let profilePath = '';
        let postOverlayOpen = false;
        let scanQueued = false;
        let warnedRowFallback = false;
        let resizeTimer = null;
        let dockRafId = 0;

        const autoLoad = {
            timer: null,
            lastTotal: 0,
            lastVisible: 0,
            stalls: 0,
            hiddenOnlyBatches: 0,
            nudged: false,
            paused: false,
            runway: false,
            backgroundNudges: 0
        };

        const anyFilterActive = () => FILTER_NAMES.some(name => filters[name]);

        const setRootFlag = (attr, enabled) => {
            const root = document.documentElement;
            if (enabled) root.dataset[attr] = 'true';
            else delete root.dataset[attr];
        };

        const getReelID = (href) => {
            const match = href.match(/\/reels?\/([^\/?#]+)/);
            return match ? match[1] : null;
        };

        const getSessionRevealedSet = () => {
            try {
                return new Set(JSON.parse(sessionStorage.getItem(HIDER.STORAGE_KEY) || '[]'));
            } catch {
                return new Set();
            }
        };

        const saveSessionRevealedSet = (revealedSet) => {
            try {
                sessionStorage.setItem(HIDER.STORAGE_KEY, JSON.stringify([...revealedSet]));
            } catch (err) {
                log('Session', 'Could not save revealed Reels (storage unavailable).', err);
            }
        };

        const updateSessionState = (reelID, isRevealed) => {
            if (!reelID) return;
            const state = getSessionRevealedSet();
            isRevealed ? state.add(reelID) : state.delete(reelID);
            saveSessionRevealedSet(state);
        };

        const syncThemeState = () => {
            const html = document.documentElement;
            let theme = null;

            if (html.classList.contains('dark') || html.classList.contains('__fb-dark-mode') || html.getAttribute('data-theme') === 'dark') {
                theme = 'dark';
            } else if (html.classList.contains('light') || html.classList.contains('__fb-light-mode') || html.getAttribute('data-theme') === 'light') {
                theme = 'light';
            } else if (document.body) {
                const bodyBg = window.getComputedStyle(document.body).backgroundColor;
                const rgb = bodyBg.match(/\d+/g);
                if (rgb && rgb.length >= 3 && rgb[3] !== '0') {
                    const brightness = (parseInt(rgb[0]) * 299 + parseInt(rgb[1]) * 587 + parseInt(rgb[2]) * 114) / 1000;
                    theme = brightness < 128 ? 'dark' : 'light';
                }
            }

            if (theme !== html.dataset.xivTheme) {
                if (theme) html.dataset.xivTheme = theme;
                else delete html.dataset.xivTheme;
                log('Theme', `Synchronized to: ${theme || 'OS Default'}`);
            }
        };

        const initThemeObserver = () => {
            syncThemeState();

            const observer = new MutationObserver((mutations) => {
                const shouldUpdate = mutations.some(mut => (
                    mut.type === 'attributes' && ['class', 'data-theme', 'style'].includes(mut.attributeName)
                ));
                if (shouldUpdate) requestAnimationFrame(syncThemeState);
            });

            observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });

            const observeBody = () => {
                if (!document.body) {
                    requestAnimationFrame(observeBody);
                    return;
                }
                observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
                syncThemeState();
            };
            observeBody();
        };

        const findGridCell = (link) => {
            const row = link.closest(HIDER.SELECTORS.GRID_ROW);
            if (row) {
                let node = link;
                while (node.parentElement && node.parentElement !== row) node = node.parentElement;
                if (node.parentElement === row) return node;
            }

            if (!warnedRowFallback) {
                warnedRowFallback = true;
                warn('Grid', 'Expected Instagram grid row not found. The site layout may have changed; using a fallback.');
            }
            return link.parentElement;
        };

        const setRootVar = (name, value) => {
            const root = document.documentElement;
            if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
        };

        const measureGridColumns = (container) => {
            const rows = Array.from(container.children).filter(row => row.dataset.xivGridRow === 'true');
            if (rows.length === 0) return 0;

            const fullRows = rows.length > 1 ? rows.slice(0, -1) : rows;
            return Math.max(...fullRows.map(row => row.children.length));
        };

        const captureGridGaps = () => {
            try {
                const link = document.querySelector(HIDER.SELECTORS.POST_LINKS);
                const cell = link && findGridCell(link);
                const row = cell && cell.parentElement;
                const container = row && row.parentElement;
                if (!container) return;

                const px = (value) => {
                    const parsed = parseFloat(value);
                    return Number.isFinite(parsed) ? parsed : 0;
                };
                const cellStyle = getComputedStyle(cell);
                const rowStyle = getComputedStyle(row);
                const containerStyle = getComputedStyle(container);

                const columnGap = px(rowStyle.columnGap) + px(cellStyle.marginLeft) + px(cellStyle.marginRight);
                const rowGap = px(containerStyle.rowGap) + px(rowStyle.marginTop) + px(rowStyle.marginBottom)
                    + px(cellStyle.marginTop) + px(cellStyle.marginBottom);

                setRootVar('--xiv-grid-col-gap', `${columnGap}px`);
                setRootVar('--xiv-grid-row-gap', `${rowGap}px`);
                log('Grid', `Measured gaps: column ${columnGap}px, row ${rowGap}px.`);
            } catch (err) {
                warn('Grid', 'Could not measure Instagram\'s grid spacing; using defaults.', err);
            }
        };

        const syncGridStructure = () => {
            const containers = new Set();

            document.querySelectorAll(HIDER.SELECTORS.POST_LINKS).forEach(link => {
                const cell = findGridCell(link);
                const container = cell && cell.parentElement && cell.parentElement.parentElement;
                if (container) containers.add(container);
            });

            containers.forEach(container => {
                container.dataset.xivGridContainer = 'true';
                for (const row of container.children) {
                    if (row.dataset.xivGridRow) continue;
                    if (row.querySelector(HIDER.SELECTORS.POST_ANCHOR)) row.dataset.xivGridRow = 'true';
                }

                const columns = measureGridColumns(container);
                if (columns > 0) setRootVar('--xiv-grid-columns', String(columns));
            });
        };

        const trySyncGridStructure = () => {
            try {
                syncGridStructure();
            } catch (err) {
                warn('Grid', 'Could not rearrange the grid. The site layout may have changed.', err);
            }
        };

        const isLinkHidden = (link) => {
            const cell = findGridCell(link);
            if (!cell) return false;
            return FILTER_NAMES.some(name => filters[name] && cell.dataset[HIDER.FILTERS[name].CELL_ATTR] === 'true');
        };

        const keepScrollAnchored = (before) => {
            for (const [cell, oldRect] of before) {
                if (oldRect.bottom <= 0) continue;
                const newRect = cell.getBoundingClientRect();
                if (newRect.width === 0) continue;

                const shift = newRect.top - oldRect.top;
                if (Math.abs(shift) >= 1) window.scrollBy({ top: shift, behavior: 'instant' });
                return;
            }
        };

        const reflowGridSmoothly = (applyChange) => {
            if (prefersReducedMotion() || typeof Element.prototype.animate !== 'function') {
                applyChange();
                return;
            }

            const viewH = window.innerHeight;
            const before = new Map();

            for (const cell of document.querySelectorAll(HIDER.SELECTORS.GRID_CELLS)) {
                if (before.size >= HIDER.LIMITS.REFLOW_MAX_CELLS) break;
                const rect = cell.getBoundingClientRect();
                if (rect.width > 0 && rect.bottom > -viewH && rect.top < viewH * 2) before.set(cell, rect);
            }

            applyChange();
            keepScrollAnchored(before);

            before.forEach((oldRect, cell) => {
                const newRect = cell.getBoundingClientRect();
                if (newRect.width === 0) return;
                const dx = oldRect.left - newRect.left;
                const dy = oldRect.top - newRect.top;
                if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;

                cell.animate(
                    [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
                    { duration: HIDER.TIMING.REFLOW_MS, easing: HIDER.MOTION.EASE }
                );
            });
        };

        const cancelAutoLoad = () => {
            clearTimeout(autoLoad.timer);
            autoLoad.timer = null;
        };

        const setRunway = (enabled) => {
            if (autoLoad.runway === enabled) return;
            autoLoad.runway = enabled;
            setRootFlag('xivRunway', enabled);
        };

        const resetAutoLoad = () => {
            cancelAutoLoad();
            setRunway(false);
            autoLoad.lastTotal = 0;
            autoLoad.lastVisible = 0;
            autoLoad.stalls = 0;
            autoLoad.hiddenOnlyBatches = 0;
            autoLoad.nudged = false;
            autoLoad.paused = false;
            autoLoad.backgroundNudges = 0;
        };

        const nudgeScroll = (stallLevel) => {
            const startY = window.scrollY;
            const startX = window.scrollX;

            if (stallLevel < HIDER.LIMITS.AUTOLOAD_HOP_AFTER_STALLS && !autoLoad.runway) {
                window.scrollBy({ top: 1, behavior: 'instant' });
                const afterFrame = document.hidden ? (fn) => setTimeout(fn, 0) : requestAnimationFrame;
                afterFrame(() => window.scrollTo({ left: startX, top: startY, behavior: 'instant' }));
                return;
            }

            const maxY = document.documentElement.scrollHeight - window.innerHeight;
            window.scrollTo({ left: startX, top: maxY, behavior: 'instant' });
            setTimeout(() => {
                if (Math.abs(window.scrollY - maxY) < 2) {
                    window.scrollTo({ left: startX, top: startY, behavior: 'instant' });
                }
            }, HIDER.TIMING.AUTOLOAD_HOP_RESTORE_MS);
        };

        const runAutoLoad = () => {
            if (!anyFilterActive() || autoLoad.paused || !isProfileGridRoute()) return;
            if (document.hidden && !HIDER.FEATURES.AUTO_LOAD_IN_BACKGROUND) return;

            const links = Array.from(document.querySelectorAll(HIDER.SELECTORS.POST_LINKS));
            const visibleLinks = links.filter(link => !isLinkHidden(link));
            const lastVisible = visibleLinks[visibleLinks.length - 1];
            const container = document.querySelector(HIDER.SELECTORS.GRID_CONTAINER);

            const anchor = lastVisible || container;
            if (!anchor) return;
            const anchorRect = anchor.getBoundingClientRect();
            const anchorBottom = lastVisible ? anchorRect.bottom : anchorRect.top;

            const grew = links.length > autoLoad.lastTotal;
            const visibleGrew = visibleLinks.length > autoLoad.lastVisible;

            if (autoLoad.nudged) {
                if (grew) {
                    autoLoad.stalls = 0;
                    autoLoad.hiddenOnlyBatches = visibleGrew ? 0 : autoLoad.hiddenOnlyBatches + 1;
                } else if (!document.hidden) {
                    autoLoad.stalls++;
                }
            }
            autoLoad.lastTotal = links.length;
            autoLoad.lastVisible = visibleLinks.length;

            if (anchorBottom > window.innerHeight * HIDER.LIMITS.AUTOLOAD_VIEWPORT_FACTOR) {
                autoLoad.nudged = false;
                autoLoad.stalls = 0;
                autoLoad.hiddenOnlyBatches = 0;
                setRunway(false);
                return;
            }

            if (autoLoad.hiddenOnlyBatches >= HIDER.LIMITS.AUTOLOAD_MAX_HIDDEN_ONLY_BATCHES) {
                autoLoad.paused = true;
                setRunway(false);
                warn('AutoLoad', 'Paused after many batches with nothing visible in a row. Press Resume to continue.');
                updatePills();
                return;
            }

            if (autoLoad.stalls >= HIDER.LIMITS.AUTOLOAD_MAX_STALLS) {
                setRunway(false);
                log('AutoLoad', 'No new posts loading; going idle until the page changes.');
                return;
            }

            if (!autoLoad.runway) {
                setRunway(true);
                scheduleAutoLoad();
                return;
            }

            if (document.hidden && ++autoLoad.backgroundNudges > HIDER.LIMITS.AUTOLOAD_MAX_BACKGROUND_NUDGES) {
                warn('AutoLoad', 'The tab stayed hidden and nothing new loaded; waiting for you to come back to this tab.');
                return;
            }

            nudgeScroll(autoLoad.stalls);
            autoLoad.nudged = true;
            scheduleAutoLoad();
        };

        const scheduleAutoLoad = () => {
            if (!HIDER.FEATURES.AUTO_LOAD || !anyFilterActive() || autoLoad.paused || autoLoad.timer) return;
            autoLoad.timer = setTimeout(() => {
                autoLoad.timer = null;
                try {
                    runAutoLoad();
                } catch (err) {
                    warn('AutoLoad', 'Auto-loading stopped because of an unexpected error.', err);
                }
            }, HIDER.TIMING.AUTOLOAD_DELAY_MS);
        };

        const resumeAutoLoad = () => {
            resetAutoLoad();
            updatePills();
            scheduleAutoLoad();
        };

        const setFilter = (name, enabled) => {
            if (!(name in filters) || filters[name] === enabled) return;

            const wasFlattened = anyFilterActive();
            filters[name] = enabled;

            if (enabled && !wasFlattened) {
                captureGridGaps();
                trySyncGridStructure();
            }

            reflowGridSmoothly(() => {
                setRootFlag(HIDER.FILTERS[name].ROOT_ATTR, enabled);
                setRootFlag('xivFlatten', anyFilterActive());
            });

            resetAutoLoad();
            if (anyFilterActive()) scheduleScan();
            updatePills();
            schedulePillPosition();
            log('Filter', `${name} toggle ${enabled ? 'hiding' : 'showing'} posts.`);
        };

        const toggleFilter = (name) => setFilter(name, !filters[name]);

        const markViewedCell = (link, isSeen) => {
            const cell = findGridCell(link);
            if (!cell) return;
            if (isSeen) cell.dataset.xivViewedCell = 'true';
            else delete cell.dataset.xivViewedCell;
        };

        const markViewedNow = (link, isSeen) => {
            try {
                if (!isGridActive()) return;
                markViewedCell(link, isSeen);
                if (isSeen) scheduleScan();
            } catch (err) {
                warn('Viewed', 'Could not mark a post as viewed in the grid.', err);
            }
        };

        const pendingViewedMarks = new Map();
        let viewedFlushQueued = false;

        const flushViewedMarks = () => {
            viewedFlushQueued = false;
            const apply = () => pendingViewedMarks.forEach((isSeen, link) => {
                if (link.isConnected) markViewedCell(link, isSeen);
            });

            try {
                if (filters.viewed) reflowGridSmoothly(apply);
                else apply();
            } catch (err) {
                warn('Viewed', 'Could not update viewed posts in the grid.', err);
            } finally {
                pendingViewedMarks.clear();
            }

            updatePills();
            if (filters.viewed) scheduleAutoLoad();
        };

        const onViewedChange = (link, isSeen) => {
            if (!link || !isGridActive()) return;
            pendingViewedMarks.set(link, isSeen);
            if (viewedFlushQueued) return;
            viewedFlushQueued = true;
            requestAnimationFrame(flushViewedMarks);
        };

        const isGridActive = () => postOverlayOpen || isProfileGridRoute();

        const isGridMounted = () => {
            const container = document.querySelector(HIDER.SELECTORS.GRID_CONTAINER);
            return Boolean(container && container.isConnected && container.querySelector(HIDER.SELECTORS.POST_ANCHOR));
        };

        const isProfileGridRoute = () => {
            const parts = window.location.pathname.split('/').filter(Boolean);
            if (parts.length !== 1) return false;
            const reservedRoots = ['explore', 'direct', 'stories', 'reels', 'about', 'developer', 'language'];
            return !reservedRoots.includes(parts[0]);
        };

        const isOwnMutation = (mutation) => {
            if (!pillBar) return false;
            const { anchor, lane } = pillBar;
            if (anchor.contains(mutation.target)) return true;
            const changed = [...mutation.addedNodes, ...mutation.removedNodes];
            return changed.every(node => node === anchor || node === lane);
        };

        let dialogSyncQueued = false;

        const syncDialogState = () => {
            dialogSyncQueued = false;
            const isOpen = Boolean(document.querySelector(HIDER.SELECTORS.OPEN_DIALOG));
            setRootFlag(HIDER.IDS.DIALOG_OPEN_ATTR, isOpen);
        };

        const scheduleDialogSync = () => {
            if (dialogSyncQueued) return;
            dialogSyncQueued = true;
            requestAnimationFrame(syncDialogState);
        };

        const connectGridObserver = () => {
            if (gridObserver) return;

            gridObserver = new MutationObserver((mutations) => {
                if (mutations.some(m => (m.addedNodes.length > 0 || m.removedNodes.length > 0) && !isOwnMutation(m))) scheduleDialogSync();
                if (mutations.some(m => m.addedNodes.length > 0 && !isOwnMutation(m))) scheduleScan();
            });

            gridObserver.observe(document.body, { childList: true, subtree: true });
            log('Observer', 'Grid observer connected.');
        };

        const disconnectGridObserver = () => {
            if (!gridObserver) return;
            gridObserver.disconnect();
            gridObserver = null;
            log('Observer', 'Grid observer disconnected.');
        };

        const restoreRevealedReels = () => {
            const sessionState = getSessionRevealedSet();
            document.querySelectorAll(HIDER.SELECTORS.ALL_INJECTED_REELS).forEach(reel => {
                const id = getReelID(reel.href);
                const shouldBeRevealed = id && sessionState.has(id);
                toggleReelState(reel, !shouldBeRevealed, true);
            });
        };

        const handlePostOverlayRoute = () => {
            if (!HIDER.FEATURES.KEEP_GRID_UNDER_POST_MODAL || !profilePath) return false;

            const opening = HIDER.ROUTES.POST_PATH.test(window.location.pathname) && isGridMounted();
            if (opening) {
                postOverlayOpen = true;
                cancelAutoLoad();
                return true;
            }

            const closing = postOverlayOpen && window.location.pathname === profilePath && isGridMounted();
            postOverlayOpen = false;
            if (!closing) return false;

            scheduleAutoLoad();
            return true;
        };

        const updateRouteState = () => {
            const currentUrl = window.location.href;
            if (currentUrl === lastUrl) return;
            lastUrl = currentUrl;

            if (handlePostOverlayRoute()) return;

            disconnectGridObserver();
            resetAutoLoad();

            if (isProfileGridRoute()) {
                profilePath = window.location.pathname;
                setRootFlag('xivProfileGrid', true);
                ensurePillBar();
                connectGridObserver();
                scheduleDialogSync();

                scheduleScan();
                HIDER.TIMING.ROUTE_RESCAN_MS.forEach(ms => setTimeout(scheduleScan, ms));
                restoreRevealedReels();
            } else {
                profilePath = '';
                setRootFlag('xivProfileGrid', false);
            }

            updatePills();
        };

        const initRouteObserver = () => {
            updateRouteState();

            const originalPush = history.pushState;
            history.pushState = function (...args) {
                const result = originalPush.apply(this, args);
                requestAnimationFrame(updateRouteState);
                return result;
            };

            const originalReplace = history.replaceState;
            history.replaceState = function (...args) {
                const result = originalReplace.apply(this, args);
                requestAnimationFrame(updateRouteState);
                return result;
            };

            window.addEventListener('popstate', () => requestAnimationFrame(updateRouteState));

            const observeHead = () => {
                const head = document.querySelector('head');
                if (!head) {
                    requestAnimationFrame(observeHead);
                    return;
                }
                let rafId;
                new MutationObserver(() => {
                    cancelAnimationFrame(rafId);
                    rafId = requestAnimationFrame(updateRouteState);
                }).observe(head, { childList: true, subtree: true, characterData: true });
            };
            observeHead();

            document.addEventListener('visibilitychange', () => {
                if (document.hidden) return;
                autoLoad.stalls = 0;
                autoLoad.backgroundNudges = 0;
                scheduleAutoLoad();
            });

            window.addEventListener('resize', () => {
                schedulePillPosition();
                if (!anyFilterActive()) return;
                clearTimeout(resizeTimer);
                resizeTimer = setTimeout(scheduleScan, HIDER.TIMING.RESIZE_DEBOUNCE_MS);
            }, { passive: true });

            window.addEventListener('scroll', schedulePillPosition, { passive: true });
        };

        const createSVGPath = (className, pathData) => {
            const path = document.createElementNS(SVG_NS, 'path');
            path.setAttribute('class', className);
            path.setAttribute('d', pathData);
            return path;
        };

        const createStateIcon = (glyphSetName) => {
            const glyphs = HIDER.GLYPHS[glyphSetName];
            const svg = document.createElementNS(SVG_NS, 'svg');
            svg.setAttribute('class', 'xiv-reel-icon');
            svg.setAttribute('viewBox', '0 0 24 24');
            svg.setAttribute('width', '18');
            svg.setAttribute('height', '18');
            svg.setAttribute('fill', 'none');
            svg.setAttribute('stroke', 'currentColor');
            svg.setAttribute('stroke-width', '2');
            svg.setAttribute('stroke-linecap', 'round');
            svg.setAttribute('stroke-linejoin', 'round');
            svg.setAttribute('aria-hidden', 'true');

            svg.append(
                createSVGPath('xiv-reel-frame', glyphs.FRAME),
                createSVGPath('xiv-reel-glyph xiv-reel-glyph-shown', glyphs.SHOWN),
                createSVGPath('xiv-reel-glyph xiv-reel-glyph-hidden', glyphs.HIDDEN)
            );
            return svg;
        };

        const toggleReelState = (reelLink, forceHidden = false, skipSessionUpdate = false) => {
            const isCurrentlyHidden = reelLink.dataset.xivReelState === 'hidden';
            const willBeHidden = forceHidden !== null ? forceHidden : !isCurrentlyHidden;

            reelLink.dataset.xivReelState = willBeHidden ? 'hidden' : 'revealed';

            if (!skipSessionUpdate) {
                updateSessionState(getReelID(reelLink.href), !willBeHidden);
            }
        };

        const createOverlay = (reelLink) => {
            reelLink.dataset.xivOverlayInjected = 'true';

            const cell = findGridCell(reelLink);
            if (cell) cell.dataset.xivReelCell = 'true';

            const reelID = getReelID(reelLink.href);
            const sessionState = getSessionRevealedSet();
            const startRevealed = reelID && sessionState.has(reelID);
            reelLink.dataset.xivReelState = startRevealed ? 'revealed' : 'hidden';

            const coverLayer = document.createElement('div');
            coverLayer.className = 'xiv-reel-cover-layer';
            coverLayer.addEventListener('click', haltEvent);

            const toggleBtn = document.createElement('button');
            toggleBtn.className = 'xiv-reel-toggle-btn';
            toggleBtn.type = 'button';
            toggleBtn.appendChild(createStateIcon('REELS'));

            toggleBtn.addEventListener('click', (e) => {
                haltEvent(e);
                toggleReelState(reelLink, null);
            });

            reelLink.appendChild(coverLayer);
            reelLink.appendChild(toggleBtn);
        };

        const scanForReels = () => {
            if (document.documentElement.dataset.xivProfileGrid !== 'true') return;

            document.querySelectorAll(HIDER.SELECTORS.NEW_REELS).forEach(reel => {
                try {
                    createOverlay(reel);
                } catch (err) {
                    log('Scan', 'Failed to inject overlay for reel node:', reel, err);
                }
            });

            if (anyFilterActive() || !document.querySelector(HIDER.SELECTORS.GRID_CONTAINER)) trySyncGridStructure();
            if (anyFilterActive()) scheduleAutoLoad();

            attachPillLane();
            updatePills();
            schedulePillPosition();
        };

        const scheduleScan = () => {
            if (scanQueued) return;
            scanQueued = true;
            requestAnimationFrame(() => {
                scanQueued = false;
                scanForReels();
            });
        };

        const getRootFontPx = () => {
            const computed = parseFloat(getComputedStyle(document.documentElement).fontSize);
            return Number.isFinite(computed) && computed > 0 ? computed : HIDER.LAYOUT.ROOT_FALLBACK_FONT_PX;
        };

        const findTopHeaderBottomPx = () => {
            const maxHeaderHeight = window.innerHeight * HIDER.LIMITS.TOP_BAR_MAX_HEIGHT_RATIO;
            let lowestBottom = 0;

            for (const el of document.querySelectorAll(HIDER.SELECTORS.TOP_HEADERS)) {
                if (pillBar && pillBar.anchor.contains(el)) continue;

                const style = getComputedStyle(el);
                const isPinned = style.position === 'fixed' || style.position === 'sticky';
                const isShown = style.display !== 'none' && style.visibility !== 'hidden' && parseFloat(style.opacity) !== 0;
                if (!isPinned || !isShown) continue;

                const rect = el.getBoundingClientRect();
                const touchesTop = Math.abs(rect.top) <= 4;
                const spansTop = rect.width >= window.innerWidth * 0.55 && rect.height > 0 && rect.height <= maxHeaderHeight;
                if (touchesTop && spansTop && rect.bottom > lowestBottom) lowestBottom = rect.bottom;
            }
            return lowestBottom;
        };

        const resolvePostsAnchorBox = () => {
            const candidates = [
                [pillBar.lane.isConnected ? pillBar.lane : null, 'top'],
                [document.querySelector(HIDER.SELECTORS.TABLIST), 'bottom'],
                [document.querySelector(HIDER.SELECTORS.MAIN_CONTAINER), 'top']
            ];

            for (const [el, edge] of candidates) {
                if (!el) continue;
                const rect = el.getBoundingClientRect();
                if (rect.width > 0) return { left: rect.left, width: rect.width, startY: Math.max(0, rect[edge]) };
            }
            return null;
        };

        const getCenteredLaneOffsetPx = (rootFont) => {
            const laneHeight = pillBar.lane.offsetHeight;
            const pillHeight = pillBar.row.offsetHeight;
            if (laneHeight > 0 && pillHeight > 0 && pillHeight < laneHeight) return (laneHeight - pillHeight) / 2;
            return HIDER.LAYOUT.PILL_LANE_OFFSET_REM * rootFont;
        };

        const applyPillPositionNow = () => {
            dockRafId = 0;
            if (!pillBar || document.documentElement.dataset.xivProfileGrid !== 'true') return;

            const box = resolvePostsAnchorBox();
            if (!box) return;

            const rootFont = getRootFontPx();
            const naturalTop = box.startY + getCenteredLaneOffsetPx(rootFont);
            const stickyTop = findTopHeaderBottomPx() + (HIDER.LAYOUT.STICKY_TOP_MIN_REM * rootFont);

            const isDocked = naturalTop <= stickyTop + 1;
            const top = Math.max(stickyTop, naturalTop);

            const edgePad = HIDER.LAYOUT.VIEWPORT_EDGE_PAD_REM * rootFont;
            const halfWidth = (pillBar.row.offsetWidth || 0) / 2;
            const minCenter = halfWidth + edgePad;
            const maxCenter = Math.max(minCenter, window.innerWidth - halfWidth - edgePad);
            const center = Math.min(maxCenter, Math.max(minCenter, box.left + (box.width / 2)));

            pillBar.anchor.style.transform = `translate3d(${center.toFixed(2)}px, ${top.toFixed(2)}px, 0)`;

            const dockedValue = String(isDocked);
            FILTER_NAMES.forEach(name => {
                const { pill } = pillBar.refs[name];
                if (pill.dataset.xivDocked !== dockedValue) pill.dataset.xivDocked = dockedValue;
            });
        };

        const schedulePillPosition = () => {
            if (dockRafId) return;
            dockRafId = requestAnimationFrame(applyPillPositionNow);
        };

        const swapCaption = (el, text) => {
            if (el.textContent === text) return;
            el.textContent = text;
            if (prefersReducedMotion() || typeof el.animate !== 'function') return;
            el.animate(
                [{ opacity: 0, transform: 'translateY(0.2rem)' }, { opacity: 1, transform: 'translateY(0)' }],
                { duration: HIDER.TIMING.BADGE_POP_MS, easing: HIDER.MOTION.EASE }
            );
        };

        const setSlotOpen = (slot, open) => {
            const value = String(open);
            if (slot.dataset.xivOpen !== value) slot.dataset.xivOpen = value;
        };

        const updateCaption = (name) => {
            const refs = pillBar.refs[name];
            const spec = HIDER.FILTERS[name];
            const isHiding = filters[name];
            const hiddenCount = isHiding ? document.querySelectorAll(spec.CELL_SELECTOR).length : 0;

            let text = HIDER.TEXT.CAPTION_SHOWN;
            if (isHiding) text = hiddenCount > 0 ? HIDER.TEXT.hidden(hiddenCount) : HIDER.TEXT.CAPTION_NONE;

            refs.maxChars = Math.max(refs.maxChars, text.length);
            refs.caption.style.minWidth = `${refs.maxChars}ch`;
            swapCaption(refs.caption, text);

            refs.toggle.setAttribute('aria-label', hiddenCount > 0 ? `${spec.ARIA}, ${spec.count(hiddenCount)}` : spec.ARIA);
        };

        const getResumeOwner = () => FILTER_NAMES.find(name => filters[name]) || null;

        const syncPostPresence = () => {
            const hasPosts = Boolean(document.querySelector(HIDER.SELECTORS.POST_LINKS));
            setRootFlag('xivHasPosts', hasPosts);
        };

        const updatePills = () => {
            if (!pillBar) return;
            syncPostPresence();
            const resumeOwner = getResumeOwner();

            FILTER_NAMES.forEach(name => {
                const { pill, toggle, resumeSlot } = pillBar.refs[name];
                const isHiding = filters[name];

                pill.dataset.xivOn = String(!isHiding);
                pill.dataset.xivHiding = String(isHiding);
                toggle.setAttribute('aria-checked', String(!isHiding));

                updateCaption(name);
                setSlotOpen(resumeSlot, autoLoad.paused && name === resumeOwner);
            });
        };

        const createSlot = (...children) => {
            const slot = document.createElement('div');
            slot.className = 'xiv-pill-slot';
            slot.dataset.xivOpen = 'false';

            const clip = document.createElement('div');
            clip.className = 'xiv-pill-slot-clip';

            const body = document.createElement('div');
            body.className = 'xiv-pill-slot-body';
            body.append(...children);

            clip.appendChild(body);
            slot.appendChild(clip);
            return slot;
        };

        const createGlassLayers = () => {
            const glass = document.createElement('div');
            glass.className = 'xiv-pill-glass';
            glass.setAttribute('aria-hidden', 'true');
            HIDER.PILL_GLASS_LAYERS.forEach(layerName => {
                const layer = document.createElement('div');
                layer.className = `xiv-pill-glass-${layerName}`;
                glass.appendChild(layer);
            });
            return glass;
        };

        const createSwitchTrack = () => {
            const track = document.createElement('span');
            track.className = 'xiv-pill-track';
            track.setAttribute('aria-hidden', 'true');

            const stateOn = document.createElement('span');
            stateOn.className = 'xiv-pill-state xiv-pill-state-on';
            stateOn.textContent = HIDER.TEXT.PILL_ON;

            const stateOff = document.createElement('span');
            stateOff.className = 'xiv-pill-state xiv-pill-state-off';
            stateOff.textContent = HIDER.TEXT.PILL_OFF;

            const knob = document.createElement('span');
            knob.className = 'xiv-pill-knob';

            track.append(stateOn, stateOff, knob);
            return track;
        };

        const createPill = (name) => {
            const spec = HIDER.FILTERS[name];

            const pill = document.createElement('div');
            pill.className = 'xiv-pill';
            pill.dataset.xivFilter = name;
            pill.setAttribute('role', 'group');
            pill.setAttribute('aria-label', spec.GROUP);

            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'xiv-pill-switch';
            toggle.setAttribute('role', 'switch');
            toggle.setAttribute('aria-label', spec.ARIA);
            toggle.title = spec.TITLE;

            const icon = document.createElement('span');
            icon.className = 'xiv-pill-icon';
            icon.appendChild(createStateIcon(spec.GLYPHS));

            const label = document.createElement('span');
            label.className = 'xiv-pill-label';
            label.textContent = spec.LABEL;

            const caption = document.createElement('span');
            caption.className = 'xiv-pill-caption';
            caption.textContent = HIDER.TEXT.CAPTION_SHOWN;
            caption.style.minWidth = `${HIDER.LIMITS.CAPTION_RESERVE_CHARS}ch`;

            const textColumn = document.createElement('span');
            textColumn.className = 'xiv-pill-text';
            textColumn.append(label, caption);

            toggle.append(icon, textColumn);

            const resume = document.createElement('button');
            resume.type = 'button';
            resume.className = 'xiv-pill-resume';
            resume.textContent = HIDER.TEXT.RESUME;
            resume.addEventListener('click', resumeAutoLoad);

            const resumeSlot = createSlot(resume);
            const track = createSwitchTrack();

            pill.append(createGlassLayers(), toggle, resumeSlot, track);

            pill.addEventListener('click', (e) => {
                if (e.target instanceof Element && e.target.closest('.xiv-pill-resume')) return;
                toggleFilter(name);
            });

            return { pill, toggle, caption, resumeSlot, resume, maxChars: HIDER.LIMITS.CAPTION_RESERVE_CHARS };
        };

        const createPillBar = () => {
            const anchor = document.createElement('div');
            anchor.id = HIDER.IDS.PILL_ANCHOR;
            anchor.className = HIDER.IDS.PILL_ANCHOR;

            const row = document.createElement('div');
            row.id = HIDER.IDS.PILL_ROW;
            row.className = HIDER.IDS.PILL_ROW;

            const refs = {};
            FILTER_NAMES.forEach(name => {
                refs[name] = createPill(name);
                row.appendChild(refs[name].pill);
            });
            anchor.appendChild(row);

            const lane = document.createElement('div');
            lane.className = HIDER.IDS.PILL_LANE;
            lane.setAttribute('aria-hidden', 'true');

            pillBar = { anchor, row, lane, refs };
            document.body.appendChild(anchor);
            updatePills();
        };

        const attachPillLane = () => {
            if (!pillBar) return;

            const { lane } = pillBar;
            const container = document.querySelector(HIDER.SELECTORS.GRID_CONTAINER);
            if (!container || !container.parentElement) return;
            if (lane.nextElementSibling === container) return;

            container.parentElement.insertBefore(lane, container);
        };

        const ensurePillBar = () => {
            if (!pillBar) createPillBar();
            if (pillBar && !pillBar.anchor.isConnected && document.body) document.body.appendChild(pillBar.anchor);
            attachPillLane();
            schedulePillPosition();
        };

        const bulkToggleReels = () => {
            const allReels = document.querySelectorAll(HIDER.SELECTORS.ALL_INJECTED_REELS);
            if (allReels.length === 0) return;

            let hiddenCount = 0;
            allReels.forEach(r => { if (r.dataset.xivReelState === 'hidden') hiddenCount++; });
            const hideAll = hiddenCount < (allReels.length / 2);

            const sessionState = getSessionRevealedSet();
            allReels.forEach(reel => {
                toggleReelState(reel, hideAll, true);
                const id = getReelID(reel.href);
                if (id) hideAll ? sessionState.delete(id) : sessionState.add(id);
            });
            saveSessionRevealedSet(sessionState);

            log('Shortcut', `Bulk toggled ${allReels.length} reels to ${hideAll ? 'hidden' : 'revealed'}.`);
        };

        const initKeyboardShortcuts = () => {
            document.addEventListener('keydown', (e) => {
                if (!e.altKey || e.ctrlKey || e.metaKey) return;
                if (isTypingTarget(e.target)) return;
                if (document.documentElement.dataset.xivProfileGrid !== 'true') return;

                const shortcutName = FILTER_NAMES.find(name => HIDER.FILTERS[name].SHORTCUT_CODE === e.code);
                if (!shortcutName) return;
                if (document.documentElement.dataset.xivHasPosts !== 'true') return;

                if (e.shiftKey) {
                    e.preventDefault();
                    toggleFilter(shortcutName);
                } else if (shortcutName === 'reels') {
                    e.preventDefault();
                    bulkToggleReels();
                }
            });
        };

        const buildCss = () => {
            const flattenScope = 'html[data-xiv-profile-grid="true"][data-xiv-flatten="true"]';
            const reelScope = 'html[data-xiv-profile-grid="true"][data-xiv-remove-reels="true"]';
            const viewedScope = 'html[data-xiv-profile-grid="true"][data-xiv-hide-viewed="true"]';

            return `
            :root {
                --xiv-reel-cover-bg: ${HIDER.THEME.LIGHT.COVER_BG};
                --xiv-reel-btn-bg: ${HIDER.THEME.LIGHT.BTN_BG};
                --xiv-reel-btn-text: ${HIDER.THEME.LIGHT.BTN_TEXT};
                --xiv-reel-btn-border: ${HIDER.THEME.LIGHT.BTN_BORDER};
                --xiv-pill-bg: ${HIDER.THEME.LIGHT.PILL_BG};
                --xiv-pill-text: ${HIDER.THEME.LIGHT.PILL_TEXT};
                --xiv-pill-track-bg: ${HIDER.THEME.LIGHT.TRACK_BG};
                --xiv-pill-track-on-bg: ${HIDER.THEME.LIGHT.TRACK_ON_BG};
                --xiv-ease: ${HIDER.MOTION.EASE};
                --xiv-ease-spring: ${HIDER.MOTION.EASE_SPRING};
                --xiv-dur-s: ${HIDER.MOTION.SHORT};
                --xiv-dur-m: ${HIDER.MOTION.MEDIUM};
                --xiv-dur-l: ${HIDER.MOTION.LONG};
            }

            @media (prefers-color-scheme: dark) {
                html:not([data-xiv-theme="light"]) {
                    --xiv-reel-cover-bg: ${HIDER.THEME.DARK.COVER_BG};
                    --xiv-reel-btn-bg: ${HIDER.THEME.DARK.BTN_BG};
                    --xiv-reel-btn-text: ${HIDER.THEME.DARK.BTN_TEXT};
                    --xiv-reel-btn-border: ${HIDER.THEME.DARK.BTN_BORDER};
                    --xiv-pill-bg: ${HIDER.THEME.DARK.PILL_BG};
                    --xiv-pill-text: ${HIDER.THEME.DARK.PILL_TEXT};
                    --xiv-pill-track-bg: ${HIDER.THEME.DARK.TRACK_BG};
                    --xiv-pill-track-on-bg: ${HIDER.THEME.DARK.TRACK_ON_BG};
                }
            }

            html[data-xiv-theme="dark"] {
                --xiv-reel-cover-bg: ${HIDER.THEME.DARK.COVER_BG} !important;
                --xiv-reel-btn-bg: ${HIDER.THEME.DARK.BTN_BG} !important;
                --xiv-reel-btn-text: ${HIDER.THEME.DARK.BTN_TEXT} !important;
                --xiv-reel-btn-border: ${HIDER.THEME.DARK.BTN_BORDER} !important;
                --xiv-pill-bg: ${HIDER.THEME.DARK.PILL_BG} !important;
                --xiv-pill-text: ${HIDER.THEME.DARK.PILL_TEXT} !important;
                --xiv-pill-track-bg: ${HIDER.THEME.DARK.TRACK_BG} !important;
                --xiv-pill-track-on-bg: ${HIDER.THEME.DARK.TRACK_ON_BG} !important;
            }

            html[data-xiv-profile-grid="true"] :is(${HIDER.SELECTORS.MAIN_CONTAINER}) a:is([href*="/reel/"], [href*="/reels/"]):has(img, video) {
                position: relative !important;
                display: block;
            }

            .xiv-reel-cover-layer {
                position: absolute;
                inset: 0;
                background-color: var(--xiv-reel-cover-bg);
                z-index: 10;
                transition: opacity var(--xiv-dur-m) var(--xiv-ease);
                border-radius: inherit;
                cursor: default !important;
            }

            .xiv-reel-toggle-btn {
                position: absolute;
                bottom: 0.5rem;
                left: 0.5rem;
                z-index: 11;
                display: flex;
                align-items: center;
                justify-content: center;
                width: 2.25rem;
                height: 2.25rem;
                background: var(--xiv-reel-btn-bg);
                color: var(--xiv-reel-btn-text);
                border: 1px solid var(--xiv-reel-btn-border);
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
                border-radius: 50%;
                cursor: pointer;
                transition: all var(--xiv-dur-s) var(--xiv-ease);
                box-shadow: 0 4px 12px rgba(0,0,0,0.25);
            }

            .xiv-reel-toggle-btn:hover {
                transform: scale(1.1);
                filter: brightness(1.2);
            }

            html[data-xiv-profile-grid="true"] a[data-xiv-reel-state="hidden"] .xiv-reel-cover-layer {
                opacity: 1;
                pointer-events: auto;
            }

            html[data-xiv-profile-grid="true"] a[data-xiv-reel-state="hidden"] .xiv-reel-toggle-btn {
                opacity: 1;
            }

            html[data-xiv-profile-grid="true"] a[data-xiv-reel-state="revealed"] .xiv-reel-cover-layer {
                opacity: 0;
                pointer-events: none;
            }

            html[data-xiv-profile-grid="true"] a[data-xiv-reel-state="revealed"] .xiv-reel-toggle-btn {
                opacity: 0.4;
            }

            html[data-xiv-profile-grid="true"] a[data-xiv-reel-state="revealed"] .xiv-reel-toggle-btn:hover {
                opacity: 1;
            }

            html:not([data-xiv-profile-grid="true"]) .xiv-reel-cover-layer,
            html:not([data-xiv-profile-grid="true"]) .xiv-reel-toggle-btn {
                display: none !important;
            }

            ${flattenScope} [data-xiv-grid-container="true"] {
                overflow-anchor: none;
                display: grid !important;
                grid-template-columns: repeat(var(--xiv-grid-columns, ${HIDER.LAYOUT.GRID_COLUMNS}), minmax(0, 1fr));
                gap: var(--xiv-grid-row-gap, ${HIDER.LAYOUT.GRID_GAP}) var(--xiv-grid-col-gap, ${HIDER.LAYOUT.GRID_GAP});
                align-content: start;
            }

            ${flattenScope} [data-xiv-grid-container="true"] > [data-xiv-grid-row="true"] {
                display: contents !important;
            }

            ${flattenScope} [data-xiv-grid-row="true"] > * {
                margin: 0 !important;
                width: auto !important;
                max-width: none !important;
                min-width: 0;
            }

            ${reelScope} [data-xiv-reel-cell="true"],
            ${viewedScope} [data-xiv-viewed-cell="true"] {
                display: none !important;
            }

            .xiv-reel-icon {
                display: block;
                flex: none;
                width: 1.125rem;
                height: 1.125rem;
                overflow: visible;
            }

            .xiv-reel-glyph {
                transform-box: fill-box;
                transform-origin: center;
                transition: opacity var(--xiv-dur-s) var(--xiv-ease), transform var(--xiv-dur-m) var(--xiv-ease-spring);
            }

            .xiv-reel-glyph-hidden {
                transform: rotate(-90deg) scale(0.5);
                opacity: 0;
            }

            .xiv-pill[data-xiv-hiding="true"] .xiv-reel-glyph-shown,
            html[data-xiv-profile-grid="true"] a[data-xiv-reel-state="revealed"] .xiv-reel-glyph-shown {
                transform: rotate(90deg) scale(0.5);
                opacity: 0;
            }

            .xiv-pill[data-xiv-hiding="true"] .xiv-reel-glyph-hidden,
            html[data-xiv-profile-grid="true"] a[data-xiv-reel-state="revealed"] .xiv-reel-glyph-hidden {
                transform: none;
                opacity: 1;
            }

            ${flattenScope}[data-xiv-runway="true"] [data-xiv-grid-container="true"] {
                min-height: ${HIDER.LIMITS.RUNWAY_VH}vh;
            }

            .xiv-pill-lane {
                height: ${HIDER.LAYOUT.PILL_LANE_HEIGHT_REM}rem;
                pointer-events: none;
            }

            html:not([data-xiv-profile-grid="true"]) .xiv-pill-lane,
            html:not([data-xiv-has-posts="true"]) .xiv-pill-lane {
                display: none;
            }

            html[data-xiv-dialog-open="true"] .xiv-pill-anchor {
                opacity: 0;
                visibility: hidden;
            }

            .xiv-pill-anchor {
                position: fixed;
                top: 0;
                left: 0;
                z-index: 999;
                pointer-events: none;
                will-change: transform;
                transition: opacity 0.2s ease, visibility 0.2s;
            }

            .xiv-pill {
                position: relative;
                pointer-events: auto;
                cursor: pointer;
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: space-between;
                gap: 0.25rem 0;
                max-width: calc(100vw - 1.5rem);
                padding: 0.25rem 0.5rem;
                border: 0.0625rem solid transparent;
                border-radius: 62rem;
                color: var(--xiv-pill-text);
                background-color: transparent;
                backdrop-filter: blur(0rem) saturate(100%) brightness(1);
                -webkit-backdrop-filter: blur(0rem) saturate(100%) brightness(1);
                box-shadow:
                    inset 0      0.09rem 0 rgba(255, 255, 255, 0),
                    inset 0     -0.09rem 0 rgba(255, 255, 255, 0),
                    inset  0.06rem 0     0 rgba(255, 255, 255, 0),
                    inset -0.06rem 0     0 rgba(255, 255, 255, 0),
                    0 0 0 0.03rem           rgba(255, 255, 255, 0),
                    0 0.4rem  1.25rem       rgba(0, 0, 0, 0),
                    0 0.15rem 0.4rem        rgba(0, 0, 0, 0);
                user-select: none;
                -webkit-user-select: none;
                font: 600 clamp(0.75rem, 1.3vw, 0.875rem)/1.2 system-ui, -apple-system, 'Segoe UI', sans-serif;
                transition:
                    background-color var(--xiv-dur-m) var(--xiv-ease),
                    backdrop-filter var(--xiv-dur-m) var(--xiv-ease),
                    -webkit-backdrop-filter var(--xiv-dur-m) var(--xiv-ease),
                    box-shadow var(--xiv-dur-m) var(--xiv-ease),
                    color var(--xiv-dur-s) var(--xiv-ease);
            }

            .xiv-pill[data-xiv-docked="true"] {
                background-color: var(--xiv-pill-bg);
                backdrop-filter: blur(0.5rem) saturate(180%) brightness(1.1);
                -webkit-backdrop-filter: blur(0.5rem) saturate(180%) brightness(1.1);
                box-shadow:
                    inset 0      0.09rem 0 rgba(255, 255, 255, 0.75),
                    inset 0     -0.09rem 0 rgba(255, 255, 255, 0.06),
                    inset  0.06rem 0     0 rgba(255, 255, 255, 0.30),
                    inset -0.06rem 0     0 rgba(255, 255, 255, 0.10),
                    0 0 0 0.03rem           rgba(255, 255, 255, 0.20),
                    0 0.4rem  1.25rem       rgba(0, 0, 0, 0.32),
                    0 0.15rem 0.4rem        rgba(0, 0, 0, 0.20);
            }

            .xiv-pill-row {
                display: grid;
                grid-auto-flow: column;
                grid-auto-columns: 1fr;
                align-items: center;
                gap: ${HIDER.LAYOUT.PILL_ROW_GAP};
                width: max-content;
                max-width: calc(100vw - 1.5rem);
                pointer-events: none;
                transform: translate3d(-50%, 0, 0);
                opacity: 1;
                visibility: visible;
                transition:
                    transform var(--xiv-dur-m) var(--xiv-ease),
                    opacity var(--xiv-dur-m) var(--xiv-ease),
                    visibility 0s linear 0s;
            }

            @media (max-width: 30rem) {
                .xiv-pill-row {
                    grid-auto-flow: row;
                }
            }

            html:not([data-xiv-profile-grid="true"]) .xiv-pill-row,
            html:not([data-xiv-has-posts="true"]) .xiv-pill-row {
                opacity: 0;
                visibility: hidden;
                transform: translate3d(-50%, -0.65rem, 0);
                transition:
                    transform var(--xiv-dur-m) var(--xiv-ease),
                    opacity var(--xiv-dur-m) var(--xiv-ease),
                    visibility 0s linear var(--xiv-dur-m);
            }

            .xiv-pill-glass {
                position: absolute;
                inset: 0;
                z-index: 0;
                overflow: hidden;
                border-radius: inherit;
                pointer-events: none;
            }

            .xiv-pill-glass::before {
                content: '';
                position: absolute;
                inset: 0;
                border-radius: inherit;
                padding: 0.06rem;
                background: linear-gradient(155deg,
                    rgba(255, 255, 255, 0.72) 0%,
                    rgba(255, 255, 255, 0.35) 25%,
                    rgba(255, 255, 255, 0.08) 55%,
                    rgba(255, 255, 255, 0.22) 100%);
                -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
                mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
                -webkit-mask-composite: xor;
                mask-composite: exclude;
                pointer-events: none;
                z-index: 5;
            }

            .xiv-pill-glass::after {
                content: '';
                position: absolute;
                top: 0;
                left: 0;
                right: 0;
                height: 58%;
                background: radial-gradient(ellipse 75% 70% at 50% -8%,
                    rgba(255, 255, 255, 0.58) 0%,
                    rgba(255, 255, 255, 0.20) 40%,
                    rgba(255, 255, 255, 0.05) 70%,
                    transparent 90%);
                border-radius: inherit;
                pointer-events: none;
                z-index: 5;
            }

            .xiv-pill-glass-lens {
                position: absolute;
                inset: 0;
                border-radius: inherit;
                background: radial-gradient(ellipse at 72% 56%,
                    rgba(255, 255, 255, 0.22) 0%,
                    rgba(255, 255, 255, 0.06) 45%,
                    rgba(180, 200, 255, 0.04) 80%,
                    rgba(0, 0, 0, 0) 100%);
                pointer-events: none;
                z-index: 1;
            }

            .xiv-pill-glass-scatter {
                position: absolute;
                inset: 0.12rem;
                border-radius: inherit;
                background: radial-gradient(ellipse 60% 50% at 38% 40%,
                    rgba(255, 255, 255, 0.09) 0%, transparent 65%);
                pointer-events: none;
                z-index: 2;
            }

            .xiv-pill-glass-chroma {
                position: absolute;
                inset: 0;
                border-radius: inherit;
                background: radial-gradient(ellipse 100% 100% at 50% 50%,
                    transparent 62%,
                    rgba(80, 200, 255, 0.09) 74%,
                    rgba(255, 80, 100, 0.07) 84%,
                    transparent 92%);
                pointer-events: none;
                z-index: 3;
            }

            .xiv-pill-glass-rim {
                position: absolute;
                bottom: 0;
                left: 10%;
                right: 10%;
                height: 40%;
                background: radial-gradient(ellipse 80% 100% at 50% 115%,
                    rgba(255, 255, 255, 0.26) 0%,
                    rgba(255, 255, 255, 0.08) 45%,
                    transparent 70%);
                pointer-events: none;
                z-index: 4;
            }

            .xiv-pill-glass::before,
            .xiv-pill-glass::after,
            .xiv-pill-glass-lens,
            .xiv-pill-glass-scatter,
            .xiv-pill-glass-chroma,
            .xiv-pill-glass-rim {
                opacity: 0;
                transition: opacity var(--xiv-dur-m) var(--xiv-ease);
            }

            .xiv-pill[data-xiv-docked="true"] .xiv-pill-glass::before,
            .xiv-pill[data-xiv-docked="true"] .xiv-pill-glass::after,
            .xiv-pill[data-xiv-docked="true"] .xiv-pill-glass-lens,
            .xiv-pill[data-xiv-docked="true"] .xiv-pill-glass-scatter,
            .xiv-pill[data-xiv-docked="true"] .xiv-pill-glass-chroma,
            .xiv-pill[data-xiv-docked="true"] .xiv-pill-glass-rim {
                opacity: 1;
            }

            .xiv-pill > :is(button, span, div:not(.xiv-pill-glass)) {
                position: relative;
                z-index: 6;
            }

            .xiv-pill-switch,
            .xiv-pill-resume {
                display: inline-flex;
                align-items: center;
                gap: 0.5rem;
                min-height: 2.5rem;
                padding: 0 0.5rem 0 0.75rem;
                background: transparent;
                color: inherit;
                font: inherit;
                border: 0;
                border-radius: 62rem;
                cursor: pointer;
            }

            .xiv-pill-resume {
                min-height: 1.75rem;
                border: 0.0625rem solid currentColor;
                white-space: nowrap;
            }

            .xiv-pill-switch:focus-visible,
            .xiv-pill-resume:focus-visible {
                outline: 0.125rem solid currentColor;
                outline-offset: 0.125rem;
            }

            .xiv-pill-icon {
                display: inline-flex;
                filter: drop-shadow(0 0 0.25rem rgba(0, 0, 0, 0.45));
            }

            .xiv-pill-text {
                display: flex;
                flex-direction: column;
                align-items: flex-start;
                gap: 0.0625rem;
                line-height: 1.15;
                text-align: left;
            }

            .xiv-pill-label {
                text-shadow: 0 0 0.25rem rgba(0, 0, 0, 0.45);
            }

            .xiv-pill-caption {
                font-size: 0.6875rem;
                font-weight: 500;
                white-space: nowrap;
                font-variant-numeric: tabular-nums;
                opacity: 0.74;
                text-shadow: 0 0 0.25rem rgba(0, 0, 0, 0.45);
            }

            .xiv-pill-track {
                position: relative;
                display: inline-block;
                flex: none;
                width: 3.5rem;
                height: 1.625rem;
                margin: 0 0.5rem 0 0.75rem;
                border-radius: 62rem;
                background-color: var(--xiv-pill-track-bg);
                box-shadow:
                    inset 0 0.1rem 0.25rem rgba(0, 0, 0, 0.35),
                    inset 0 -0.06rem 0 rgba(255, 255, 255, 0.28),
                    0 0 0 0.03rem rgba(255, 255, 255, 0.14);
                transition: background-color var(--xiv-dur-m) var(--xiv-ease);
            }

            .xiv-pill[data-xiv-on="true"] .xiv-pill-track {
                background-color: var(--xiv-pill-track-on-bg);
            }

            .xiv-pill-state {
                position: absolute;
                top: 50%;
                font-size: 0.625rem;
                font-weight: 700;
                letter-spacing: 0.06em;
                text-transform: uppercase;
                text-shadow: 0 0 0.25rem rgba(0, 0, 0, 0.5);
                pointer-events: none;
                transition: opacity var(--xiv-dur-s) var(--xiv-ease), transform var(--xiv-dur-m) var(--xiv-ease);
            }

            .xiv-pill-state-on {
                left: 0.5rem;
                opacity: 0;
                transform: translate(-0.4rem, -50%);
            }

            .xiv-pill-state-off {
                right: 0.5rem;
                opacity: 1;
                transform: translate(0, -50%);
            }

            .xiv-pill[data-xiv-on="true"] .xiv-pill-state-on {
                opacity: 1;
                transform: translate(0, -50%);
            }

            .xiv-pill[data-xiv-on="true"] .xiv-pill-state-off {
                opacity: 0;
                transform: translate(0.4rem, -50%);
            }

            .xiv-pill-knob {
                position: absolute;
                top: 0.1875rem;
                left: 0.1875rem;
                width: 1.25rem;
                height: 1.25rem;
                border-radius: 50%;
                background: radial-gradient(circle at 35% 25%,
                    rgba(255, 255, 255, 1) 0%,
                    rgba(255, 255, 255, 0.82) 55%,
                    rgba(214, 226, 255, 0.72) 100%);
                box-shadow:
                    inset 0 0.06rem 0 rgba(255, 255, 255, 0.95),
                    inset 0 -0.1rem 0.15rem rgba(120, 140, 190, 0.35),
                    0 0.15rem 0.35rem rgba(0, 0, 0, 0.35),
                    0 0 0 0.03rem rgba(255, 255, 255, 0.5);
                transition: transform var(--xiv-dur-m) var(--xiv-ease-spring), filter 0.2s ease;
            }

            .xiv-pill[data-xiv-on="true"] .xiv-pill-knob {
                transform: translateX(1.875rem);
            }

            .xiv-pill-switch:active .xiv-pill-knob {
                filter: brightness(0.94);
            }

            .xiv-pill-slot {
                display: grid;
                grid-template-columns: 0fr;
                align-items: center;
                transition: grid-template-columns var(--xiv-dur-l) var(--xiv-ease);
            }

            .xiv-pill-slot[data-xiv-open="true"] {
                grid-template-columns: 1fr;
            }

            .xiv-pill-slot-clip {
                min-width: 0;
                overflow: hidden;
            }

            .xiv-pill-slot-body {
                display: flex;
                align-items: center;
                gap: 0.5rem;
                padding-left: 0.25rem;
                white-space: nowrap;
                opacity: 0;
                transform: translateX(0.5rem);
                visibility: hidden;
                transition: opacity var(--xiv-dur-s) var(--xiv-ease), transform var(--xiv-dur-l) var(--xiv-ease), visibility 0s linear var(--xiv-dur-l);
            }

            .xiv-pill-slot[data-xiv-open="true"] .xiv-pill-slot-body {
                opacity: 1;
                transform: none;
                visibility: visible;
                transition: opacity var(--xiv-dur-m) var(--xiv-ease) 0.2s, transform var(--xiv-dur-l) var(--xiv-ease), visibility 0s linear 0s;
            }

            .xiv-pill-resume[hidden] {
                display: none;
            }

            @media (prefers-reduced-motion: reduce) {
                .xiv-pill-anchor,
                .xiv-pill,
                .xiv-pill-row,
                .xiv-pill-glass::before,
                .xiv-pill-glass::after,
                .xiv-pill-glass-lens,
                .xiv-pill-glass-scatter,
                .xiv-pill-glass-chroma,
                .xiv-pill-glass-rim,
                .xiv-pill-track,
                .xiv-pill-knob,
                .xiv-pill-state,
                .xiv-pill-slot,
                .xiv-pill-slot-body,
                .xiv-reel-glyph,
                .xiv-reel-cover-layer {
                    transition: none !important;
                }
            }
            `;
        };

        const safeInit = (name, fn) => {
            try {
                fn();
            } catch (err) {
                console.error(`[${HIDER.LOG_PREFIX}][${name}] Could not start. The site layout may have changed.`, err);
            }
        };

        const init = () => {
            safeInit('Theme', initThemeObserver);
            safeInit('Pills', createPillBar);
            safeInit('Routing', initRouteObserver);
            safeInit('Shortcuts', initKeyboardShortcuts);
        };

        return { init, buildCss, markViewedNow, onViewedChange };
    })();

    // =========================================================
    // DOM OBSERVER & APP LIFECYCLE
    // =========================================================
    const App = {
        observer: null,

        start() {
            Router.init();
            this.bindEvents();
            this.startScanner();
        },

        bindEvents() {
            // Pulls fresh remote state immediately on window focus as well as tab visibility
            window.addEventListener('focus', () => {
                Storage.fetchCloudBackground(false, true).catch(() => {});
            });

            setInterval(() => {
                if (document.visibilityState === 'visible') {
                    Storage.fetchCloudBackground(false, false).catch(() => {});
                }
            }, CONFIG.CLOUD_POLL_INTERVAL_MS);
        },

        startScanner() {
            this.scanAll();

            if (this.observer) this.observer.disconnect();

            this.observer = new MutationObserver(Utils.debounce(() => {
                requestAnimationFrame(() => this.scanAll());
            }, CONFIG.OBSERVER_DEBOUNCE_MS));

            this.observer.observe(document.body, { childList: true, subtree: true });
        },

        scanAll() {
            this.scanGrid();
            this.scanActionBar();
        },

        resetActionBarMarkers() {
            try {
                document.querySelectorAll(`svg[aria-label="Save"].${CONFIG.UI_PREFIX}-processed, svg[aria-label="Remove"].${CONFIG.UI_PREFIX}-processed`)
                    .forEach(svg => svg.classList.remove(`${CONFIG.UI_PREFIX}-processed`));
            } catch (e) {
                console.warn('[IG Tracker][App] Failed to reset action bar markers:', e);
            }
        },

        scanGrid() {
            if (!PageContext.shouldScanGrid()) return;

            const links = document.querySelectorAll(`a[href*="/p/"]:not(.${CONFIG.UI_PREFIX}-processed), a[href*="/reel/"]:not(.${CONFIG.UI_PREFIX}-processed)`);
            const isProfileReelsTab = PageContext.isProfileReelsTab();
            const injectedLinks = [];

            links.forEach(link => {
                if (!isProfileReelsTab && !link.querySelector('img, video')) {
                    link.classList.add(`${CONFIG.UI_PREFIX}-processed`);
                    return;
                }

                const shortcode = Utils.extractShortcode(link.getAttribute('href'));
                if (shortcode) {
                    link.classList.add(`${CONFIG.UI_PREFIX}-processed`);
                    UI.injectGridUI(link, shortcode);
                    injectedLinks.push(link);
                } else {
                    link.classList.add(`${CONFIG.UI_PREFIX}-processed`);
                }
            });

            if (injectedLinks.length) {
                requestAnimationFrame(() => UI.verifyGridGeometry(injectedLinks));
            }
        },

        scanActionBar() {
            const saveIcons = document.querySelectorAll(`svg[aria-label="Save"]:not(.${CONFIG.UI_PREFIX}-processed), svg[aria-label="Remove"]:not(.${CONFIG.UI_PREFIX}-processed)`);

            saveIcons.forEach(svg => {
                const container = svg.closest('article')
                    || svg.closest('[role="dialog"]')
                    || svg.closest('main')
                    || svg.closest('section');

                let shortcode = null;

                if (container) {
                    const timeLink = container.querySelector('a[href*="/p/"], a[href*="/reel/"]');
                    if (timeLink) {
                        shortcode = Utils.extractShortcode(timeLink.getAttribute('href'));
                    }
                }

                if (!shortcode) {
                    shortcode = Utils.extractShortcode(window.location.pathname);
                }

                if (!shortcode) return;

                let anchor = svg.closest('[aria-disabled="false"]');
                if (!anchor) {
                    anchor = svg.closest('.x1i10hfl');
                    if (anchor && anchor.parentElement && (anchor.parentElement.style.cursor === 'pointer' || anchor.parentElement.getAttribute('role') === 'button')) {
                        anchor = anchor.parentElement;
                    }
                }

                if (!anchor) return;

                const existingBtn = anchor.parentNode && anchor.parentNode.querySelector(`.${CONFIG.UI_PREFIX}-action-btn`);
                if (existingBtn) {
                    svg.classList.add(`${CONFIG.UI_PREFIX}-processed`);
                    if (existingBtn.dataset.shortcode !== shortcode) {
                        existingBtn.dataset.shortcode = shortcode;
                        UI.renderActionIcon(existingBtn, Storage.has(shortcode), existingBtn.dataset.svgClass || '');
                    }
                    this.applyPostLayout(svg);
                    return;
                }

                svg.classList.add(`${CONFIG.UI_PREFIX}-processed`);
                UI.injectActionBarUI(anchor, svg, shortcode);
                this.applyPostLayout(svg);
            });
        },

        applyPostLayout(svg) {
            const section = svg.closest('section');
            if (!section) return;

            section.classList.add(`${CONFIG.UI_PREFIX}-action-section`);

            let rightPanel = section.closest('.x4h1yfo');
            if (!rightPanel) {
                const article = section.closest('article');
                if (article && article.children.length >= 2) {
                    rightPanel = article.lastElementChild;
                }
            }
            if (!rightPanel) return;

            rightPanel.classList.add(`${CONFIG.UI_PREFIX}-right-panel`);
            PostExpander.apply(rightPanel);
        }
    };

    // =========================================================
    // BOOTSTRAP
    // =========================================================
    if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('Update GitHub Token', () => {
            CloudAPI.promptForToken();
        });
    }

    Storage.init().then(() => {
        UI.injectStyles();
        App.start();
        Hider.init();
    });

})();
