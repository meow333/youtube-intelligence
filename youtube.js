import { compileQuery } from './query.js';

export function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

export function clean(value, length = 200) {
  if (typeof value !== 'string' || value.length > length || /[\x00-\x1f]/.test(value)) fail('Check the keyword and category length.');
  return value.trim();
}

async function youtube(key, resource, params) {
  if (!key) fail('Configure YOUTUBE_API_KEY on the server and try again.', 503);
  const url = new URL('https://www.googleapis.com/youtube/v3/' + resource);
  url.search = new URLSearchParams(params);
  const response = await fetch(url, {
    headers: { 'X-Goog-Api-Key': key }, signal: AbortSignal.timeout(25000)
  });
  const data = await response.json();
  if (!response.ok) {
    const reason = data.error?.errors?.[0]?.reason || '';
    if (/quota|rateLimit|dailyLimit/i.test(reason) || response.status === 429) {
      fail('YouTube quota or request limit reached. Try later or check your project quota.', 429);
    }
    if (/pageToken/i.test(reason)) fail('That page expired. Run the search again.');
    if (response.status === 403 || /keyInvalid/i.test(reason)) fail('Check the API key, its restrictions and YouTube API access.', 403);
    fail('YouTube could not complete the ' + resource + ' request (HTTP ' + response.status + ').', 502);
  }
  return data;
}

export async function search(body, key) {
  const { q, matches } = compileQuery(clean(body.keyword));
  const date = clean(body.date, 10);
  const pageToken = clean(body.token || '', 2048);
  const publishedAfter = date + 'T00:00:00Z';
  if (!q || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(publishedAfter)) ||
      new Date(publishedAfter).toISOString().slice(0,10) !== date) fail('Enter a keyword and a valid UTC date.');
  const page = await youtube(key, 'search', { part: 'snippet', type: 'video', q, publishedAfter,
    order: 'viewCount', maxResults: '50', ...(pageToken && { pageToken }) });
  const hits = (page.items || []).filter(item => item.id?.videoId && item.snippet?.channelId);
  const ids = [...new Set(hits.map(item => item.id.videoId))];
  const owners = [...new Set(hits.map(item => item.snippet.channelId))];
  // Each search page contains at most 50 items, so each lookup fits one batch.
  const [videos, channels] = ids.length ? await Promise.all([
    youtube(key, 'videos', { part: 'snippet,contentDetails,statistics', id: ids.join(',') }),
    youtube(key, 'channels', { part: 'snippet,statistics', id: owners.join(','), maxResults: '50' })
  ]) : [{}, {}];
  const details = new Map(videos.items?.map(v => [v.id, v]));
  const profiles = new Map(channels.items?.map(c => [c.id, c]));
  // Retain search hits even if an item became unavailable between requests.
  const candidates = hits.map(({ id, snippet }) => details.get(id.videoId) || { id: id.videoId, snippet, partial: true });
  const selected = matches ? candidates.filter(matches) : candidates;
  const selectedOwners = [...new Set(selected.map(video => video.snippet.channelId))];
  return {
    time: new Date().toISOString(), next: page.nextPageToken || '',
    ...(matches && { checked: candidates.length }),
    videos: selected,
    channels: selectedOwners.map(id => profiles.get(id) || {
      id, snippet: { title: hits.find(item => item.snippet.channelId === id).snippet.channelTitle }, partial: true
    })
  };
}
