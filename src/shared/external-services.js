// Fetch options and limits are set by feature callers in extension pages only.
globalThis.WGExternal = (() => {
  const messages = Object.freeze({
    ACCESS_REQUIRED: 'Access is off or was denied. Try the action again or review Settings → Permissions.',
    INVALID_DESTINATION: 'Enter a supported URL.',
    INVALID_RESPONSE: 'The service returned an unsupported response.',
    RESPONSE_TOO_LARGE: 'The service response is too large.',
    HTTP_ERROR: 'The service could not complete the request.',
    RATE_LIMITED: 'The service is busy. Try again later.',
    TIMEOUT: 'The request timed out. Try again.',
    CANCELLED: 'The request was cancelled.',
    NETWORK_ERROR: 'Could not connect. Check your connection or use the final URL if the service redirects.',
    NO_RESULT: 'No song result found.'
  });

  class ServiceError extends Error {
    constructor(code) {
      super(messages[code]);
      this.code = code;
    }
  }

  function message(error) {
    const code = error?.code;
    return Object.hasOwn(messages, code) ? messages[code] : messages.NETWORK_ERROR;
  }

  async function readBytes(response, maxBytes) {
    const size = response.headers.get('content-length');
    if (/^\d+$/.test(size ?? '') && Number(size) > maxBytes) throw new ServiceError('RESPONSE_TOO_LARGE');
    if (!response.body) throw new ServiceError('INVALID_RESPONSE');

    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > maxBytes) throw new ServiceError('RESPONSE_TOO_LARGE');
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }

  async function request(value, policy, { maxBytes, timeout, format = 'text', headers, method = 'GET', body, signal, access }) {
    const url = policy(value);
    if (!url) throw new ServiceError('INVALID_DESTINATION');
    const controller = new AbortController();
    const abort = () => controller.abort();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort();
    }, timeout);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();

    const stopWatching = access ? WGAccess.onChange(async () => {
      if (!await WGAccess.contains(...access)) abort();
    }) : undefined;
    const legacyChanged = (changes, area) => {
      if (area === 'local' && changes[WGAccess.legacyPreference]?.newValue === false) abort();
    };
    if (access && WGAccess.firefox) WGAccess.api.storage.onChanged?.addListener(legacyChanged);

    try {
      if (access && !await WGAccess.contains(...access)) throw new ServiceError('ACCESS_REQUIRED');
      if (controller.signal.aborted) throw new ServiceError('CANCELLED');
      const response = await fetch(url.href, {
        method, body, headers, signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer',
        redirect: 'error', cache: 'no-store'
      });
      if (response.redirected || (response.url && policy(response.url)?.origin !== url.origin)) {
        throw new ServiceError('INVALID_DESTINATION');
      }
      if (response.status === 429) throw new ServiceError('RATE_LIMITED');
      if (!response.ok) throw new ServiceError('HTTP_ERROR');
      const contentType = response.headers.get('content-type') || '';
      if (format === 'image' && !/^image\/(?:png|jpeg|webp|gif|avif)(?:\s*;|$)/i.test(contentType)) {
        throw new ServiceError('INVALID_RESPONSE');
      }
      const bytes = await readBytes(response, maxBytes);
      if (controller.signal.aborted) throw new ServiceError('CANCELLED');
      if (format === 'image') return new Blob([bytes], { type: contentType.split(';', 1)[0] });
      try {
        const charset = format === 'json' ? 'utf-8' : contentType.match(/\bcharset\s*=\s*"?([\w-]+)/i)?.[1];
        const text = new TextDecoder(charset ?? 'utf-8', { fatal: true }).decode(bytes);
        return format === 'json' ? JSON.parse(text) : text;
      } catch {
        throw new ServiceError('INVALID_RESPONSE');
      }
    } catch (error) {
      if (timedOut) throw new ServiceError('TIMEOUT');
      if (controller.signal.aborted) throw new ServiceError('CANCELLED');
      if (error instanceof ServiceError) throw error;
      throw new ServiceError('NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
      stopWatching?.();
      if (access && WGAccess.firefox) WGAccess.api.storage.onChanged?.removeListener(legacyChanged);
      signal?.removeEventListener('abort', abort);
      abort();
    }
  }

  function requestSlot() {
    let active;
    function cancel() {
      active?.abort();
      active = undefined;
    }
    return {
      cancel,
      start() {
        cancel();
        const controller = new AbortController();
        active = controller;
        return controller.signal;
      }
    };
  }

  async function shorten(provider, source, signal, access) {
    const url = WGUrls.shortSource(source);
    if (!url || !Object.hasOwn(WGUrls.shortenerOrigins, provider)) throw new ServiceError('INVALID_DESTINATION');
    const origin = WGUrls.shortenerOrigins[provider];
    const isgd = provider === 'isgd';
    const target = new URL(isgd ? '/create.php' : '/api-create.php', origin);
    if (isgd) target.searchParams.set('format', 'json');
    target.searchParams.set('url', url.href);
    const response = await request(target.href, value => WGUrls.exact(value, origin, 8192), {
      signal, access, timeout: 8000, maxBytes: 8192, format: isgd ? 'json' : 'text'
    });
    const value = isgd ? response?.shorturl : response.trim();
    const result = WGUrls.shortened(value, provider);
    if (!result || result.pathname === '/') throw new ServiceError('INVALID_RESPONSE');
    return result.href;
  }

  // wg:only firefox
  async function media(config, videoId, signal, access) {
    const provider = WGUrls.rapidConfig(config);
    if (!provider || typeof videoId !== 'string' || !/^[a-z\d_-]{11}$/i.test(videoId)) {
      throw new ServiceError('INVALID_DESTINATION');
    }
    const target = new URL(provider.endpoint, provider.origin);
    const params = new URLSearchParams({ [provider.mp3 ? 'id' : 'videoId']: videoId });
    let body;
    const headers = { Accept: 'application/json', 'X-RapidAPI-Key': provider.apiKey, 'X-RapidAPI-Host': provider.apiHost };
    if (provider.method === 'GET') {
      target.search = params.toString();
    } else {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(Object.fromEntries(params));
    }
    const response = await request(target.href, value => WGUrls.exact(value, provider.origin, 2048), {
      signal, access, timeout: 20_000, maxBytes: 1024 * 1024, format: 'json', method: provider.method, headers, body
    });
    if (!response || typeof response !== 'object' || Array.isArray(response)) throw new ServiceError('INVALID_RESPONSE');
    const formats = list => Array.isArray(list) ? list.slice(0, 250).flatMap(entry => {
      const url = WGUrls.download(entry?.url);
      return url ? [{ url: url.href, mimeType: boundedText(entry.mimeType, 128),
        qualityLabel: boundedText(entry.qualityLabel, 80) }] : [];
    }) : [];
    const video = formats(response.formats).filter(format => format.mimeType.startsWith('video/mp4'));
    const audio = formats(provider.mp3 && response.status === 'ok' ? [{ url: response.link }] : response.audioFormats);
    if (!video.length && !audio.length) throw new ServiceError('INVALID_RESPONSE');
    return { title: boundedText(response.title, 240) || 'Untitled video',
      thumbnail: WGUrls.thumbnail(response.thumbnail)?.href, formats: video, audioFormats: audio };
  }
  // wg:end

  function boundedText(value, limit) {
    return typeof value === 'string' ? value.slice(0, limit) : '';
  }

  return Object.freeze({
    request, shorten, requestSlot, boundedText, message, ServiceError,
    // wg:only firefox
    media,
    // wg:end
  });
})();
