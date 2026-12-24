/**
 * WebGrenade — Content Script
 * Runs on selected sites at document_start or on request in permitted frames.
 * Handles: Dark Mode, Volume Booster (+ Firefox AudioContext fix), Popup Blocker
 *          (CSP-safe via inject.js), User-Agent Override, Video Sniffer,
 *          Genius Lyrics metadata detection, EyeDropper polyfill (Firefox).
 * STRICT: No innerHTML anywhere. All DOM via createElement/textContent.
 */

(function () {
    'use strict';
    if (globalThis.wgContentReady) return;
    globalThis.wgContentReady = true;

    // globals
    let popupBlockerActive = false;
    let customUAGetter;
    let mutationObserver = null;
    let volumeBoosterEnabled = false;
    let targetGainValue = 1.0;
    let boostedAudio = null;
    const capturedMedia = new WeakSet();
    let volumeBridgeInjected = false;
    let mediaSpeed = null;
    let spedMedia = new WeakMap();
    const inputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    const textareaValueSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
    const selectValueSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
    const inputCheckedSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'checked')?.set;

    // eyedropper state
    let stopPicker = null;
    let popupToastPending = false;
    let nextBlockedCountAt = 0;

    // A media element can be captured once and never released, so its graph stays for the life of the page.
    function ensureBoostedAudio() {
        if (boostedAudio) return boostedAudio;
        const context = new AudioContext();
        const gain = context.createGain();
        gain.gain.value = targetGainValue;
        gain.connect(context.destination);
        context.addEventListener('statechange', captureAllMedia);
        return boostedAudio = { context, gain };
    }

    // Browsers replace captured sound from another origin with silence. Leave that media alone.
    function hasReadableSound(el) {
        if (el.srcObject) return true;
        if (!el.currentSrc) return false;
        const url = new URL(el.currentSrc, window.location.href);
        if (!['http:', 'https:'].includes(url.protocol) || el.crossOrigin !== null) return true;
        // Only the final address after a redirect tells whether the browser allows reading.
        const entries = performance.getEntriesByName(url.href);
        return url.origin === window.location.origin && (!entries.length || entries.some(entry => entry.responseStart > 0));
    }

    function captureMedia(el) {
        if (capturedMedia.has(el)) return true;
        if (!volumeBoosterEnabled || targetGainValue === 1 || !hasReadableSound(el)) return false;
        const { context, gain } = ensureBoostedAudio();
        // A context that may not play yet would silence the page.
        if (context.state !== 'running') return false;
        try {
            context.createMediaElementSource(el).connect(gain);
            capturedMedia.add(el);
            return true;
        } catch {
            return false; // The page already routes this element through its own audio graph.
        }
    }

    function captureAllMedia() {
        return [...document.querySelectorAll('video, audio')].map(captureMedia).filter(Boolean).length;
    }

    async function resumeBoostedAudio() {
        if (!volumeBoosterEnabled || targetGainValue === 1) return;
        const { context } = ensureBoostedAudio();
        if (context.state === 'running') return;
        // Without a click on the page, resume() can stay pending.
        await Promise.race([context.resume().catch(() => {}), new Promise(done => setTimeout(done, 300))]);
    }

    function handleMediaPlay(event) {
        if (!(event.target instanceof HTMLMediaElement)) return;
        resumeBoostedAudio();
        captureMedia(event.target);
    }

    async function setVolume(level) {
        targetGainValue = level / 100;
        if (!volumeBoosterEnabled) {
            volumeBoosterEnabled = true;
            document.addEventListener('playing', handleMediaPlay, true);
            for (const type of ['pointerup', 'keydown']) document.addEventListener(type, resumeBoostedAudio, true);
        }
        injectVolumeBridgeScript();
        dispatchMasterGain(targetGainValue);
        applyGain();
        await resumeBoostedAudio();
        const count = captureAllMedia();
        const blocked = [...document.querySelectorAll('video, audio')]
            .filter(el => !el.paused && !hasReadableSound(el)).length;
        const waiting = targetGainValue !== 1 && boostedAudio?.context.state !== 'running' &&
            document.querySelector('video, audio') !== null;
        return { success: true, count, blocked, waiting };
    }

    function applyGain() {
        if (!boostedAudio) return;
        const { context, gain } = boostedAudio;
        gain.gain.setTargetAtTime(targetGainValue, context.currentTime, .015);
    }

    function resetVolume() {
        volumeBoosterEnabled = false;
        targetGainValue = 1.0;
        document.removeEventListener('playing', handleMediaPlay, true);
        for (const type of ['pointerup', 'keydown']) document.removeEventListener(type, resumeBoostedAudio, true);
        dispatchMasterGain(1.0);
        applyGain();
        return { success: true };
    }

    // Each source gets the speed once, so the player's own speed menu keeps working afterwards.
    function applySpeed(event) {
        const el = event.target;
        if (!(el instanceof HTMLMediaElement) || spedMedia.get(el) === el.currentSrc) return;
        // Players can set their own speed after the metadata loads.
        if (event.type === 'playing') spedMedia.set(el, el.currentSrc);
        el.playbackRate = mediaSpeed;
    }

    function setSpeed(rate) {
        if (mediaSpeed === null) {
            for (const type of ['loadedmetadata', 'playing']) document.addEventListener(type, applySpeed, true);
        }
        mediaSpeed = rate;
        spedMedia = new WeakMap();
        const media = [...document.querySelectorAll('video, audio')];
        for (const el of media) {
            el.playbackRate = rate;
            if (!el.paused) spedMedia.set(el, el.currentSrc);
        }
        return { success: true, count: media.length };
    }

    function resetSpeed() {
        if (mediaSpeed !== null) {
            for (const el of document.querySelectorAll('video, audio')) el.playbackRate = 1;
        }
        mediaSpeed = null;
        for (const type of ['loadedmetadata', 'playing']) document.removeEventListener(type, applySpeed, true);
        return { success: true };
    }

    function setControlValueCompat(el, val) {
        if (el instanceof HTMLInputElement && inputValueSetter) {
            inputValueSetter.call(el, val);
        } else if (el instanceof HTMLTextAreaElement && textareaValueSetter) {
            textareaValueSetter.call(el, val);
        } else if (el instanceof HTMLSelectElement && selectValueSetter) {
            selectValueSetter.call(el, val);
        } else {
            el.value = val;
        }

        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function setCheckedCompat(el, checked) {
        if (inputCheckedSetter) {
            inputCheckedSetter.call(el, checked);
        } else {
            el.checked = checked;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function getDarkModeCssText() {
        return [
            '@media (prefers-color-scheme: light) {',
            '  html { filter: invert(1) hue-rotate(180deg) !important; }',
            '  img, video, picture, canvas, svg, iframe { filter: invert(1) hue-rotate(180deg) !important; }',
            '}'
        ].join('\n');
    }

    function injectVolumeBridgeScript() {
        if (volumeBridgeInjected) return;

        function doInject() {
            if (!document.documentElement || document.documentElement.dataset.wgVolumeBridgeInjected === '1') return;
            document.documentElement.dataset.wgVolumeBridgeInjected = '1';

            const s = document.createElement('script');
            s.src = chrome.runtime.getURL('volume-inject.js');
            s.onload = () => {
                volumeBridgeInjected = true;
                s.remove();
                if (volumeBoosterEnabled) dispatchMasterGain(targetGainValue);
            };
            s.onerror = () => {
                delete document.documentElement.dataset.wgVolumeBridgeInjected;
                s.remove();
            };
            document.documentElement.prepend(s);
        }

        if (document.documentElement) {
            doInject();
            return;
        }

        const obs = new MutationObserver(() => {
            if (document.documentElement) {
                obs.disconnect();
                doInject();
            }
        });
        obs.observe(document, { childList: true });
    }

    function dispatchMasterGain(level) {
        window.dispatchEvent(new CustomEvent('__wgSetMasterVolume', {
            detail: level
        }));
    }

    // popup blocker injection logic

    // injects main-world script via src to bypass csp
// guards with data attribute to prevent double init
    function injectViaScriptSrc() {
        // Guard: mark documentElement so we don't inject twice
        if (document.documentElement && document.documentElement.dataset.wgInjected === '1') return;

        function _doInject() {
            if (document.documentElement.dataset.wgInjected === '1') return;
            document.documentElement.dataset.wgInjected = '1';

            const s = document.createElement('script');
            s.src = chrome.runtime.getURL('inject.js');
            s.onload = () => {
                s.remove();
                applyStoredPopupAllowances();
            };
            s.onerror = () => {
                // src-load failed (should never happen for a web_accessible_resource)
                // Reset the guard so a retry is possible
                delete document.documentElement.dataset.wgInjected;
                s.remove();
            };
            // prepend() ensures execution BEFORE existing child scripts
            document.documentElement.prepend(s);
        }

        if (document.documentElement) {
            _doInject();
        } else {
            // document_start edge case: documentElement not yet created
            const obs = new MutationObserver(() => {
                if (document.documentElement) {
                    obs.disconnect();
                    _doInject();
                }
            });
            obs.observe(document, { childList: true });
        }
    }

    /**
     * Signal inject.js to restore window.open and remove all its event listeners.
     */
    function disableViaEvent() {
        window.dispatchEvent(new Event('__wgDisablePopupBlocker'));
        // Also clear the injection guard so re-enable works on the same page load
        if (document.documentElement) {
            delete document.documentElement.dataset.wgInjected;
        }
    }

    function isPopupOverlay(node, overlayKeywords, safeRoles, safeTags) {
        if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
        if (safeTags.has(node.tagName)) return false;
        if (node.closest && node.closest('header, nav, aside')) return false;

        const role = (node.getAttribute('role') || '').toLowerCase();
        if (safeRoles.has(role)) return false;

        const cs = window.getComputedStyle(node);
        const zIndex = parseInt(cs.zIndex, 10);
        if (cs.position !== 'fixed' || !(zIndex > 999)) return false;
        if (cs.pointerEvents === 'none') return false;

        const text = (node.textContent || '').slice(0, 1000);
        return overlayKeywords.test(text);
    }

    // naive modal hider based on z-index and keywords
    function startOverlayObserver() {
        if (mutationObserver) return;

        const overlayKeywords = /subscribe|newsletter|sign.?up|notification|cookie.?consent|gdpr|accept.?all|manage.?preferences/i;
        const safeRoles = new Set(['navigation', 'banner', 'contentinfo', 'menubar', 'menu', 'toolbar']);
        const safeTags = new Set(['NAV', 'HEADER', 'FOOTER', 'ASIDE']);

        mutationObserver = new MutationObserver((mutations) => {
            mutations.forEach(mutation => {
                mutation.addedNodes.forEach(node => {
                    try {
                        if (!isPopupOverlay(node, overlayKeywords, safeRoles, safeTags)) return;

                        node.style.setProperty('display', 'none', 'important');
                    } catch (_) { }
                });
            });
        });

        const target = document.body || document.documentElement;
        if (target) mutationObserver.observe(target, { childList: true, subtree: true });
    }

    // Firefox doesn\'t support EyeDropper API yet, so we have to draw a screenshot onto a canvas and pick the pixel.

    function startEyedropperPolyfill(dataUrl) {
        stopPicker?.();
        return new Promise(resolve => {
            const img = new Image();
            const host = document.createElement('div');
            const root = host.attachShadow({ mode: 'closed' });
            let timer;

            function finish(result) {
                clearTimeout(timer);
                img.onload = img.onerror = null;
                document.removeEventListener('keydown', onKey, true);
                host.remove();
                stopPicker = null;
                resolve(result);
            }
            function onKey(event) {
                if (event.isTrusted && event.key === 'Escape') stopPicker?.();
            }
            stopPicker = () => finish({ success: true, color: null });
            timer = setTimeout(stopPicker, WGMessages.pickerMs);
            document.addEventListener('keydown', onKey, true);

            img.onerror = () => finish(WGMessages.failure('OPERATION_FAILED'));
            img.onload = () => {
                const canvas = document.createElement('canvas');
                canvas.width = window.innerWidth;
                canvas.height = window.innerHeight;
                canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;cursor:crosshair;';
                host.style.cssText = 'position:fixed;inset:0;z-index:2147483646;';
                const context = canvas.getContext('2d');
                if (!context || !canvas.width || !canvas.height) {
                    finish(WGMessages.failure('OPERATION_FAILED'));
                    return;
                }
                context.drawImage(img, 0, 0, canvas.width, canvas.height);

                const tooltip = document.createElement('div');
                tooltip.style.cssText = 'position:fixed;background:#0a0a0a;border:1px solid #ff6b00;' +
                    'border-radius:6px;padding:4px 10px;color:white;pointer-events:none;display:none;';
                function pixel(event) {
                    const x = Math.max(0, Math.min(canvas.width - 1, event.clientX));
                    const y = Math.max(0, Math.min(canvas.height - 1, event.clientY));
                    const rgba = context.getImageData(x, y, 1, 1).data;
                    return '#' + [...rgba.slice(0, 3)].map(value => value.toString(16).padStart(2, '0')).join('');
                }
                canvas.addEventListener('mousemove', event => {
                    if (!event.isTrusted) return;
                    tooltip.textContent = pixel(event);
                    tooltip.style.display = 'block';
                    tooltip.style.left = (event.clientX + 16) + 'px';
                    tooltip.style.top = (event.clientY + 16) + 'px';
                });
                canvas.addEventListener('click', event => {
                    if (event.isTrusted) finish({ success: true, color: pixel(event) });
                });
                root.append(canvas, tooltip);
                host.id = 'wg-eyedropper';
                document.documentElement.appendChild(host);
            };
            img.src = dataUrl;
        });
    }

    WGMessages.api.runtime.onMessage.addListener((request, sender, respond) => {
        const result = WGMessages.validate(WGMessages.toContent, request, sender);
        if (result.error) {
            respond(result.error);
            return false;
        }
        if (request.action === 'setVolume') {
            setVolume(request.level).then(respond, () => respond(WGMessages.failure('OPERATION_FAILED')));
            return true;
        }
        if (request.action === 'startEyedropperPolyfill') {
            if (window !== window.top) {
                respond(WGMessages.failure('UNAUTHORIZED_SENDER'));
                return false;
            }
            startEyedropperPolyfill(request.dataUrl).then(respond, () => respond(WGMessages.failure('OPERATION_FAILED')));
            return true;
        }
        let response;
        try {
            response = handleTabMessage(request);
        } catch {
            response = WGMessages.failure('OPERATION_FAILED');
        }
        respond(response);
        return false;
    });

    function setContentUA(ua) {
        if (ua === 'default') {
            if (customUAGetter && Object.getOwnPropertyDescriptor(navigator, 'userAgent')?.get === customUAGetter) {
                delete navigator.userAgent;
            }
            customUAGetter = undefined;
            return;
        }
        const getter = () => ua;
        Object.defineProperty(navigator, 'userAgent', { get: getter, configurable: true });
        customUAGetter = getter;
    }

    function handleTabMessage(request) {
        switch (request.action) {

            
            case 'enableDarkMode': {
                let el = document.getElementById('wg-dark-mode');
                if (!el) {
                    el = document.createElement('style');
                    el.id = 'wg-dark-mode';
                    el.textContent = getDarkModeCssText();
                    (document.head || document.documentElement).appendChild(el);
                }
                return { success: true };
            }

            case 'disableDarkMode': {
                const el = document.getElementById('wg-dark-mode');
                if (el) el.remove();
                return { success: true };
            }

            
            case 'resetVolume':
                return resetVolume();

            case 'setSpeed':
                return setSpeed(request.rate);

            case 'resetSpeed':
                return resetSpeed();

            case 'enablePopupBlocker': {
                if (popupBlockerActive) return { success: true };
                popupBlockerActive = true;
                injectViaScriptSrc();   // loads inject.js into main world (CSP-safe)
                startOverlayObserver(); // runs in isolated world (CSS visibility)
                return { success: true };
            }

            case 'disablePopupBlocker': {
                popupBlockerActive = false;
                disableViaEvent(); // signal inject.js to cleanup
                if (mutationObserver) {
                    mutationObserver.disconnect();
                    mutationObserver = null;
                }
                return { success: true };
            }

            // video element sniffer
            case 'sniffVideos': {
                const videoEls = Array.from(document.querySelectorAll('video'));
                const results = [];

                videoEls.forEach((el, idx) => {
                    const candidates = new Set();
                    if (el.src) candidates.add(el.src);
                    if (el.currentSrc) candidates.add(el.currentSrc);
                    el.querySelectorAll('source[src]').forEach(s => { if (s.src) candidates.add(s.src); });

                    const mediaUrls = Array.from(candidates, value => WGUrls.extracted(value)?.href)
                        .filter(url => url && url !== window.location.href);

                    if (mediaUrls.length === 0) return;

                    const ariaLabel = el.getAttribute('aria-label') || el.getAttribute('title') || '';
                    const nearTitle = el.closest('[data-title]')?.dataset.title ||
                        el.closest('article,section,figure')?.querySelector('h1,h2,h3,h4,figcaption')?.textContent ||
                        '';
                    const label = (ariaLabel || nearTitle || ('Video ' + (idx + 1))).trim().slice(0, 80);
                    results.push({ label, urls: mediaUrls });
                });

                return { videos: results };
            }

            // naive client UA spoof
            case 'setUA': {
                setContentUA(request.ua);
                return { success: true };
            }

            // scrapes song info from the current page
            case 'getMediaMeta': {
                let artist = '';
                let title = '';

                // 1. Media Session API — the most reliable source (music sites set this)
                try {
                    // While YouTube plays an advert, the session describes the advert.
                    const meta = !document.querySelector('.html5-video-player.ad-showing') && navigator.mediaSession?.metadata;
                    if (meta) {
                        artist = meta.artist || '';
                        title = meta.title || '';
                    }
                } catch (_) { }

                // 2. YouTube-specific DOM (watch page)
                if (!title) {
                    const ytEl = document.querySelector(
                        'h1.ytd-watch-metadata yt-formatted-string,' +
                        'ytd-watch-flexy h1 .ytd-watch-metadata'
                    );
                    if (ytEl) {
                        title = ytEl.textContent.trim();
                        artist = document.querySelector('ytd-watch-metadata ytd-channel-name a')?.textContent.trim() || artist;
                    }
                }

                // 3. OpenGraph / Twitter card meta tags
                if (!title) {
                    const ogEl = document.querySelector(
                        'meta[property="og:title"], meta[name="twitter:title"]'
                    );
                    if (ogEl) title = (ogEl.getAttribute('content') || '').trim();
                }

                // 4. Page <title> — strip " — SiteName" suffix patterns
                if (!title) {
                    title = document.title.replace(/\s[—\-|·•]\s.+$/, '').trim();
                }

                // 5. Artist fallback: og:site_name
                if (!artist) {
                    const siteEl = document.querySelector('meta[property="og:site_name"]');
                    if (siteEl) artist = (siteEl.getAttribute('content') || '').trim();
                }

                return { artist: artist.slice(0, 200), title: title.slice(0, 200) };
            }

            
            case 'stopEyedropperPolyfill': {
                stopPicker?.();
                return { success: true };
            }

            
            case 'fillFakeData': {
                let filledCount = 0;
                try {
                    const rStr = () => Math.random().toString(36).substring(2, 8);
                    const rNum = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
                    const rItem = (arr) => arr[Math.floor(Math.random() * arr.length)];
                    
                    const f_firsts = ["John", "Emma", "Michael", "Sophia", "David", "Olivia", "James", "Isabella", "William", "Lucas", "Mia", "Amelia"];
                    const f_lasts  = ["Smith", "Johnson", "Williams", "Brown", "Jones", "Garcia", "Miller", "Davis", "Rodriguez", "Martinez", "Hernandez", "Lopez"];
                    
                    const isVisible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
                    
                    const textInputs = document.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"]):not([type="file"]):not([type="radio"]):not([type="checkbox"])');
                    
                    textInputs.forEach(el => {
                        if (!isVisible(el) || el.readOnly || el.disabled) return;
                        let val = "";
                        const t = el.type.toLowerCase();
                        const n = (el.name || el.id || '').toLowerCase();
                        
                        if (t === 'email' || n.includes('email')) {
                            val = `test.${rStr()}@example.com`;
                        } else if (t === 'password' || n.includes('pass')) {
                            val = `Str0ngP@ss${rNum(100,999)}!`;
                        } else if (t === 'tel' || n.includes('phone') || n.includes('tel') || n.includes('mobile')) {
                            val = `555${rNum(1000000, 9999999)}`;
                        } else if (t === 'number' || n.includes('age') || n.includes('amount') || n.includes('price')) {
                            let min = parseFloat(el.getAttribute('min'));
                            let max = parseFloat(el.getAttribute('max'));
                            if (isNaN(min)) min = 0;
                            if (isNaN(max)) max = 1000;
                            if (max < min) max = min + 100;
                            val = String(rNum(Math.max(min,0), max));
                        } else if (t === 'url' || n.includes('website') || n.includes('url') || n.includes('link')) {
                            val = `https://www.${rStr()}.com`;
                        } else if (n.includes('first') && n.includes('name')) {
                            val = rItem(f_firsts);
                        } else if (n.includes('last') && n.includes('name')) {
                            val = rItem(f_lasts);
                        } else if (n.includes('name') || n.includes('user')) {
                            val = `${rItem(f_firsts)} ${rItem(f_lasts)}`;
                        } else if (t === 'date') {
                            val = `20${rNum(10,25)}-${String(rNum(1,12)).padStart(2,'0')}-${String(rNum(1,28)).padStart(2,'0')}`;
                        } else if (t === 'color') {
                            val = '#' + Math.floor(Math.random()*16777215).toString(16).padStart(6, '0');
                        } else {
                            val = `SampleData_${rStr()}`;
                        }
                        setControlValueCompat(el, val);
                        filledCount++;
                    });
                    
                    document.querySelectorAll('textarea').forEach(el => {
                        if (!isVisible(el) || el.readOnly || el.disabled) return;
                        setControlValueCompat(el, `Auto-generated test comment.\nRandom ID: ${rStr()}-${rNum(1000,9999)}`);
                        filledCount++;
                    });
                    
                    document.querySelectorAll('select').forEach(el => {
                        if (!isVisible(el) || el.disabled) return;
                        const options = Array.from(el.options).filter(o => !o.disabled && o.value);
                        if (options.length > 0) {
                            const selected = options[rNum(0, options.length - 1)];
                            setControlValueCompat(el, selected.value);
                            filledCount++;
                        }
                    });
                    
                    document.querySelectorAll('input[type="checkbox"], input[type="radio"]').forEach(el => {
                        if (!isVisible(el) || el.disabled) return;
                        if (el.type === 'checkbox') {
                            setCheckedCompat(el, Math.random() > 0.5);
                            filledCount++;
                        } else if (el.type === 'radio') {
                            if (Math.random() > 0.5) {
                                setCheckedCompat(el, true);
                                filledCount++;
                            }
                        }
                    });
                    
                    return { success: true, count: filledCount };
                } catch {
                    return WGMessages.failure('OPERATION_FAILED');
                }
            }

        }
    }

    function allowPopupLocally(url, ttlMs) {
        window.dispatchEvent(new CustomEvent('__wgTempAllowPopup', {
            detail: JSON.stringify({ url, ttlMs })
        }));
    }

    async function applyStoredPopupAllowances() {
        try {
            const { popupTempWhitelist } = await WGMessages.api.storage.local.get('popupTempWhitelist');
            if (!Array.isArray(popupTempWhitelist) || !popupBlockerActive) return;
            const now = Date.now();
            for (const entry of popupTempWhitelist.slice(-200)) {
                const url = WGMessages.webUrl(entry?.url);
                const ttl = entry?.expiresAt - now;
                if (url && url.hostname === window.location.hostname &&
                    Number.isFinite(ttl) && ttl > 0 && ttl <= WGMessages.temporaryPopupMs) {
                    allowPopupLocally(url.href, Math.max(1000, ttl));
                }
            }
        } catch {
            // The document or extension may have closed.
        }
    }

    // The popup reads this in the same isolated world to show what runs on the page.
    globalThis.wgPageState = () => ({
        darkMode: Boolean(document.getElementById('wg-dark-mode')),
        popupBlocker: Boolean(popupBlockerActive),
        volume: volumeBoosterEnabled ? Math.round(targetGainValue * 100) : null,
        speed: mediaSpeed
    });

    const page = WGUrls.feed(window.location.href);
    const chromium = chrome.runtime.getURL('').startsWith('chrome-extension:');
    const originPattern = WGUrls.sitePattern(window.location.href, chromium);
    const hostPattern = WGUrls.sitePattern(window.location.href, false);
    const automaticKey = 'wgGrantedPageSites';
    let automatic = false;
    let stateVersion = 0;

    // Embedded players use the level saved for the site in the address bar.
    function topSite() {
        try {
            return window.top.location.hostname;
        } catch {
            const origins = window.location.ancestorOrigins;
            return origins?.length ? new URL(origins[origins.length - 1]).hostname : '';
        }
    }

    function syncAutomatic(settings) {
        const access = settings[automaticKey];
        const allowed = Boolean(page && (access?.pages?.includes(originPattern) || access?.pages?.includes(hostPattern) ||
            access?.pages?.includes(`${page.protocol}//*/*`)));
        const trusted = Array.isArray(settings.popupWhitelist) &&
            settings.popupWhitelist.some(entry => entry?.domain === window.location.hostname);
        if (allowed && !automatic) {
            if (settings.darkModeEnabled) handleTabMessage({ action: 'enableDarkMode' });
            if (settings.popupBlockerEnabled && !trusted) handleTabMessage({ action: 'enablePopupBlocker' });
            const level = settings.volumeSites?.[topSite()];
            if (Number.isFinite(level) && level >= 0 && level <= 300 && !volumeBoosterEnabled) setVolume(level).catch(() => {});
            const speed = settings.speedSites?.[topSite()];
            if (Number.isFinite(speed) && speed >= .25 && speed <= 4 && mediaSpeed === null) setSpeed(speed);
        } else if (!allowed && automatic) {
            handleTabMessage({ action: 'disableDarkMode' });
            handleTabMessage({ action: 'disablePopupBlocker' });
            if (volumeBoosterEnabled) handleTabMessage({ action: 'resetVolume' });
            handleTabMessage({ action: 'resetSpeed' });
            stopPicker?.();
        }
        automatic = allowed;
        if (access?.ua || customUAGetter) setContentUA(access?.ua || 'default');
    }

    async function readAutomatic() {
        const version = ++stateVersion;
        try {
            const snapshot = await WGMessages.api.storage.local.get([
                automaticKey, 'darkModeEnabled', 'popupBlockerEnabled', 'popupWhitelist', 'volumeSites', 'speedSites']);
            if (version === stateVersion) syncAutomatic(snapshot);
        } catch {
            // The document or extension may have closed.
        }
    }

    WGMessages.api.storage.onChanged?.addListener((changes, area) => {
        if (area === 'local' && Object.hasOwn(changes, automaticKey)) readAutomatic();
    });
    readAutomatic();

    // interactive toast for blocked popups

    function showPopupBlockedToast(url) {
        if (popupToastPending) return;
        popupToastPending = true;
        const toast = document.createElement('div');
        toast.id = 'wg-popup-toast-' + Date.now();
        toast.style.cssText = [
            'position:fixed', 'bottom:20px', 'right:20px',
            'z-index:2147483647', 'background:#0a0a0a',
            'border:1px solid #ff6b00', 'border-radius:8px',
            'padding:16px', 'box-shadow:0 4px 12px rgba(0,0,0,0.5)',
            'font-family:sans-serif', 'display:flex', 'flex-direction:column',
            'gap:10px', 'width:300px', 'box-sizing:border-box',
        ].join(';');

        const heading = document.createElement('div');
        heading.textContent = 'WebGrenade blocked a popup.';
        heading.style.cssText = 'color:#ffffff;font-size:14px;font-weight:600;line-height:1.4;';
        toast.appendChild(heading);

        const urlEl = document.createElement('div');
        urlEl.textContent = url || '(no URL)';
        urlEl.style.cssText = 'color:#888;font-size:12px;word-break:break-all;line-height:1.4;max-height:48px;overflow:hidden;';
        toast.appendChild(urlEl);

        const btnRow = document.createElement('div');
        btnRow.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;';

        let dismissed = false;
        function dismiss() {
            if (dismissed) return;
            dismissed = true;
            popupToastPending = false;
            clearTimeout(autoTimer);
            toast.remove();
        }

        const ignoreBtn = document.createElement('button');
        ignoreBtn.textContent = 'Ignore';
        ignoreBtn.style.cssText = 'background:transparent;color:#aaa;border:none;cursor:pointer;font-size:13px;padding:6px 4px;';
        ignoreBtn.addEventListener('click', dismiss);

        const allowBtn = document.createElement('button');
        allowBtn.textContent = 'Allow & Open';
        allowBtn.style.cssText = [
            'background:#ff6b00', 'color:#000', 'border:none',
            'border-radius:4px', 'padding:6px 12px',
            'cursor:pointer', 'font-size:13px', 'font-weight:bold',
        ].join(';');
        allowBtn.disabled = !url;
        allowBtn.addEventListener('click', async event => {
            if (dismissed || !event.isTrusted || !url) return;
            // Use the closed-over destination in a browser dialog. Page DOM
            // changes cannot change what the user is asked to approve.
            if (!window.confirm('Allow WebGrenade to open this address?\n' + url)) return;
            dismiss();
            try {
                const result = await WGMessages.api.runtime.sendMessage({ action: 'open_allowed_popup', url });
                if (result?.success) allowPopupLocally(url, WGMessages.temporaryPopupMs);
            } catch {
                // The document or extension may have closed.
            }
        });

        btnRow.appendChild(ignoreBtn);
        btnRow.appendChild(allowBtn);
        toast.appendChild(btnRow);

        const autoTimer = setTimeout(dismiss, 10000);
        (document.body || document.documentElement).appendChild(toast);
    }

    // A same-origin page can emit this advisory event. It cannot approve a tab.
    window.addEventListener('__wgPopupBlocked', event => {
        if (!popupBlockerActive) return;
        const notice = WGMessages.pagePopupNotice(event, window);
        if (!notice) return;
        showPopupBlockedToast(notice.url);

        const now = Date.now();
        if (now < nextBlockedCountAt || !window.location.hostname) return;
        nextBlockedCountAt = now + 1000;
        WGMessages.api.runtime.sendMessage({ action: 'incrementBlockedCount' }).catch(() => {});
    });
})();
