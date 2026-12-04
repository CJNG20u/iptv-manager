export function buildDeploymentUrls(
  serverBaseUrl: string,
  slug: string,
  tokenEnabled: boolean,
  token: string,
  fallbackOrigin = typeof window === 'undefined' ? '' : window.location.origin,
) {
  let origin = fallbackOrigin;
  try {
    const configured = new URL(serverBaseUrl.trim());
    if (['http:', 'https:'].includes(configured.protocol) && !configured.username && !configured.password) {
      origin = configured.origin;
    }
  } catch {
    // Use the current server origin when no valid public origin is configured.
  }
  const base = `${origin}/playlists/${encodeURIComponent(slug)}`;
  const query = tokenEnabled && token ? `?token=${encodeURIComponent(token)}` : '';
  return {
    m3u: `${base}/playlist.m3u${query}`,
    xmltv: `${base}/guide.xml${query}`,
    xmltvGz: `${base}/guide.xml.gz${query}`,
    health: `${base}/health.json${query}`,
  };
}
