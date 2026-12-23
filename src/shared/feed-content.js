// Remote markup is kept in inert documents. The live popup only renders text.
globalThis.WGFeed = (() => {
  function inertHtml(text) {
    if (typeof text !== 'string' || !text.trim()) throw new WGExternal.ServiceError('INVALID_RESPONSE');
    // Parse with a document that has no browsing context. Never adopt the returned nodes.
    const detached = document.implementation.createHTMLDocument();
    const range = detached.createRange();
    range.selectNodeContents(detached.body);
    return range.createContextualFragment(text);
  }

  function discover(text, pageUrl) {
    const links = inertHtml(text).querySelectorAll('link[type][href]');
    for (const link of links) {
      const type = link.getAttribute('type').trim().toLowerCase();
      if (!['application/rss+xml', 'application/atom+xml'].includes(type)) continue;
      const target = WGUrls.extracted(link.getAttribute('href').trim(), pageUrl);
      if (target && WGUrls.feed(target.href)) return target;
    }
    return null;
  }

  // Feed descriptions usually carry HTML. Show its text, or the image description when it has none.
  function plainText(markup) {
    if (!markup || !/[<&]/.test(markup)) return markup;
    const content = inertHtml(markup.slice(0, 64 * 1024));
    content.querySelectorAll('script, style').forEach(node => node.remove());
    content.querySelectorAll('p, br, div, li, tr, h1, h2, h3, h4, blockquote').forEach(node => node.after(' '));
    const image = content.querySelector('img');
    return (content.textContent.trim() || image?.title || image?.alt || '').replace(/\s+/g, ' ').trim();
  }

  // A non-feed is distinguishable from a valid feed containing zero items.
  function read(text, feedUrl) {
    if (typeof text !== 'string' || /<!DOCTYPE\s/i.test(text)) return null;
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    // Chromium can keep a partial RSS root and embed the parser error underneath.
    if (xml.querySelector('parsererror')) return null;
    const root = xml.documentElement;
    let entries;
    if (root?.localName === 'feed') {
      entries = root.children;
    } else if (root?.localName === 'rss') {
      const channel = Array.from(root.children).find(child => child.localName === 'channel');
      if (!channel) return null;
      entries = channel.children;
    } else if (root?.localName === 'RDF') {
      if (!Array.from(root.children).some(child => child.localName === 'channel')) return null;
      entries = root.children;
    } else {
      return null;
    }
    const items = [];
    for (const entry of entries) {
      if (!['item', 'entry'].includes(entry.localName)) continue;
      const children = Array.from(entry.children);
      const getText = (...names) => children.find(child => names.includes(child.localName))?.textContent.trim();
      const link = children.find(child => child.localName === 'link' &&
        [null, '', 'alternate'].includes(child.getAttribute('rel')));
      const raw = link?.getAttribute('href') || link?.textContent;
      const target = WGUrls.extracted(raw?.trim(), feedUrl);
      if (!target) continue;
      items.push({
        title: WGExternal.boundedText(getText('title'), 300) || 'Untitled',
        link: target.href,
        description: WGExternal.boundedText(plainText(getText('description', 'summary')), 2000),
        pubDate: WGExternal.boundedText(getText('pubDate', 'published', 'updated', 'date'), 120)
      });
      if (items.length === 20) break;
    }
    return items;
  }

  return Object.freeze({ inertHtml, discover, read });
})();
