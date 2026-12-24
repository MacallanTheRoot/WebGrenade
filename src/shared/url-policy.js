// Shared by the popup, background and isolated content scripts.
globalThis.WGUrls = (() => {
  const maxUrl = 8192;
  const badCharacters = /[\x00-\x1f\x7f\\]/;
  const badEscape = /%(?![a-f\d]{2})/i;
  const absolute = /^https?:\/\/([^/?#]+)/i;
  const geniusOrigin = 'https://genius.com';
  const shortenerOrigins = Object.freeze({ isgd: 'https://is.gd', tinyurl: 'https://tinyurl.com' });
  // wg:only firefox
  const mp3Host = 'youtube-mp36.p.rapidapi.com';
  // wg:end

  function web(value, limit = maxUrl) {
    if (typeof value !== 'string' || value.length > limit || value.trim() !== value ||
        badCharacters.test(value) || badEscape.test(value)) return null;
    const authority = value.match(absolute)?.[1];
    if (!authority || authority.endsWith(':') || /[@\s]/.test(authority)) return null;
    try {
      const url = new URL(value);
      return !url.username && !url.password && url.href.length <= limit ? url : null;
    } catch {
      return null;
    }
  }

  function exact(value, origin, limit = maxUrl) {
    const url = web(value, limit);
    return url?.origin === origin ? url : null;
  }

  // Relative references are resolved only against a validated web document.
  function extracted(value, base) {
    if (!base) return web(value);
    if (typeof value !== 'string' || !value || value.length > maxUrl ||
        value.trim() !== value || badCharacters.test(value) || badEscape.test(value)) return null;
    if (/^[a-z][a-z\d+.-]*:/i.test(value)) return web(value);
    const parent = web(base);
    if (!parent) return null;
    if (value.startsWith('//')) return web(parent.protocol + value);
    try {
      return web(new URL(value, parent.href).href);
    } catch {
      return null;
    }
  }

  // Parameters that only identify a click, a sender or a campaign.
  const tracking = /^(?:utm_\w+|(?:fb|g|d|ms|y|ys|tw|tt|irc)clid|rb_clickid|gclsrc|gbraid|wbraid|srsltid|igshid|igsh|mc_[ce]id|_hsenc|_hsmi|__hs(?:sc|tc|fp)|hsctatracking|mkt_tok|vero_(?:id|conv)|oly_(?:enc|anon)_id|_openstat|wickedid|ml_subscriber(?:_hash)?|_branch_match_id|guccounter|guce_referrer(?:_sig)?)$/i;
  const siteTracking = [
    [/(?:^|\.)(?:youtube\.com|youtu\.be)$/, /^(?:si|pp|feature)$/],
    [/(?:^|\.)spotify\.com$/, /^si$/],
    [/(?:^|\.)(?:x|twitter)\.com$/, /^(?:s|t|ref_src|ref_url)$/],
    [/(?:^|\.)tiktok\.com$/, /^(?:_r|_t|is_from_webapp|sender_device)$/]
  ];

  // Keeps the remaining query text as written, so signed and unusual links still work.
  function clean(value) {
    const url = web(value);
    if (!url) return null;
    const site = siteTracking.find(([host]) => host.test(url.hostname))?.[1];
    const parts = url.search.slice(1).split('&').filter(Boolean);
    const kept = parts.filter(part => {
      const name = part.split('=', 1)[0];
      return !tracking.test(name) && !site?.test(name);
    });
    if (kept.length === parts.length) return { href: url.href, removed: 0 };
    url.search = kept.join('&');
    return { href: url.href, removed: parts.length - kept.length };
  }

  function feed(value) {
    return web(value, 4096);
  }

  function sitePattern(value, includePort) {
    const url = feed(value);
    if (!url || url.hostname.includes('*')) return null;
    const port = includePort ? ':' + (url.port || (url.protocol === 'https:' ? '443' : '80')) : '';
    return `${url.protocol}//${url.hostname}${port}/*`;
  }

  function feedInput(value) {
    // Offer bare hosts (including explicit ports) as HTTPS. HTTP is opt-in.
    if (typeof value !== 'string') return null;
    const input = value.trim();
    if (/^https?:\/\//i.test(input)) return feed(input);
    if (!/^(?:\[[a-f\d:]+\]|[\p{L}\p{N}.-]+)(?::\d{1,5})?(?:[/?#]|$)/iu.test(input)) return null;
    return feed('https://' + input);
  }

  function shortSource(value) {
    return web(value, 2048);
  }

  function shortened(value, provider) {
    if (provider !== undefined) {
      return Object.hasOwn(shortenerOrigins, provider) ? exact(value, shortenerOrigins[provider], 2048) : null;
    }
    return Object.values(shortenerOrigins).map(origin => exact(value, origin, 2048)).find(Boolean) || null;
  }

  function genius(value) {
    return exact(value, geniusOrigin, 4096);
  }

  function download(value) {
    return web(value);
  }

  // wg:only firefox
  function thumbnail(value) {
    const url = web(value, 4096);
    return url?.protocol === 'https:' ? url : null;
  }

  function rapidConfig(config) {
    if (!config || typeof config !== 'object') return null;
    const { apiKey, apiHost, endpoint, method } = config;
    if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(apiKey) ||
        typeof apiHost !== 'string' || !/^[a-z\d.-]{1,253}(?::443)?$/i.test(apiHost)) return null;
    const origin = web('https://' + apiHost);
    if (!origin || !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+p\.rapidapi\.com$/.test(origin.hostname)) return null;
    const path = endpoint === undefined || endpoint === ''
      ? (origin.hostname === mp3Host ? '/dl' : '/v2/video/details') : endpoint;
    const verb = method === undefined || method === '' ? 'GET' : method;
    // Accept an origin-relative path only. Query parameters and fragments are built here.
    if (typeof path !== 'string' || path.length > 512 || !/^\/(?!\/)[^?#\s]*$/.test(path) ||
        !['GET', 'POST'].includes(verb)) return null;
    const target = exact(origin.origin + path, origin.origin, 1024);
    if (!target) return null;
    return { apiKey, apiHost: origin.hostname, endpoint: target.pathname, method: verb, origin: origin.origin,
      mp3: origin.hostname === mp3Host && target.pathname === '/dl' };
  }

  function youtubeVideo(value) {
    const url = web(value);
    if (!url || url.port) return null;
    const segments = url.pathname.split('/');
    let id;
    if (url.hostname === 'youtu.be') {
      id = segments[1];
    } else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(url.hostname)) {
      if (url.pathname === '/watch') id = url.searchParams.get('v');
      if (['shorts', 'embed', 'live'].includes(segments[1])) id = segments[2];
    }
    return /^[a-z\d_-]{11}$/i.test(id ?? '') ? id : null;
  }
  // wg:end

  return Object.freeze({ maxUrl, web, exact, extracted, feed, feedInput, shortSource, shortened, shortenerOrigins,
    genius, geniusOrigin, download, clean, sitePattern,
    // wg:only firefox
    thumbnail, rapidConfig, youtubeVideo,
    // wg:end
  });
})();
