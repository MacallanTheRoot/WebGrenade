
importScripts('url-policy.js', 'permissions.js', 'page-access.js', 'messaging.js', 'focus-background.js', 'external-services.js');

// This build has no media provider. Remove the key and history that earlier versions saved for it.
chrome.storage.local.remove(['apiKey', 'apiHost', 'endpoint', 'method', 'downloadHistory']).catch(() => {});
