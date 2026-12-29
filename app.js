import { keywordKey } from './query.js';

const $ = id => document.getElementById(id);
const tabs = [...document.querySelectorAll('[data-tab]')];
const defaultDate = '2026-10-01';
const pageSize = 50;
const number = new Intl.NumberFormat('en-US');
const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const normalize = value => value.trim().toLowerCase();
const unique = values => [...new Set(values.filter(Boolean))];
const videoRanges = { views: 'Video views', length: 'Length (seconds)', likes: 'Likes', comments: 'Comments' };
const channelRanges = { subs: 'Subscribers', totalViews: 'Channel views', uploads: 'Public videos' };
const labels = {
  title: 'Video', channel: 'Channel', published: 'Published', joined: 'Joined', country: 'Country',
  ...videoRanges, ...channelRanges, length: 'Duration', owner: 'Channel ID', id: 'Video ID', updated: 'Last fetched',
  found: 'Saved videos', matches: 'Matching videos', category: 'Category', keyword: 'Keyword',
  searches: 'Searches', pages: 'Pages', creators: 'Channels', recent: 'Joined Oct 1+', last: 'Last searched',
  terms: 'Keywords', handle: 'Handle'
};
const columns = {
  videos: ['title','views','published','joined','length','likes','comments','subs','totalViews','uploads','channel','country','owner','id','terms','updated'],
  channels: ['channel','joined','subs','totalViews','uploads','country','matches','handle','owner','terms','updated'],
  keywords: ['keyword','category','found','creators','recent','searches','pages','last']
};
const defaults = { videos: 'views', channels: 'totalViews', keywords: 'last' };
const numeric = new Set([...Object.keys(videoRanges), ...Object.keys(channelRanges),'matches','found','creators','recent','pages','searches']);
const dates = new Set(['published','joined','updated','last']);
let diskCSV = true;
let db, taxonomy = [], videos = [], channels = [], runs = [], keywords = [], filtered = [];
let tab = 'videos', sortBy = defaults.videos, descending = true, page = 0;
let continuation, busy = false;
const refresh = new BroadcastChannel('topic-researcher');

function element(tag, text, className) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (className) e.className = className;
  return e;
}
function button(text, action, className) {
  const b = element('button', text, className);
  b.type = 'button';
  b.onclick = action;
  return b;
}
function message(text, error = false) {
  $('message').textContent = text;
  $('message').classList.toggle('error', error);
}
function report(error) {
  message(error.message || 'Could not save this page. Check browser storage.', true);
}
async function api(endpoint, body) {
  const response = await fetch('/api/' + endpoint, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  } : {});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function finished(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('Local save cancelled.'));
  });
}
async function openDatabase() {
  const open = indexedDB.open('omnibuz-youtube-research', 1);
  open.onupgradeneeded = () => {
    for (const name of ['videos', 'channels', 'runs']) {
      const store = open.result.createObjectStore(name, { keyPath: 'id' });
      if (name === 'videos') store.createIndex('channel', 'snippet.channelId');
      if (name === 'runs') store.createIndex('keyword', 'keyword');
    }
  };
  return request(open);
}
async function commit(result, run) {
  const tx = db.transaction(['videos','channels','runs'], 'readwrite');
  const done = finished(tx);
  for (const name of ['videos','channels']) {
    const store = tx.objectStore(name);
    for (const item of result[name]) {
      const lookup = store.get(item.id);
      lookup.onsuccess = () => {
        const old = lookup.result;
        if (!old || (old.updated <= run.time && (!item.partial || old.partial))) {
          store.put({ ...item, updated: run.time });
        }
      };
    }
  }
  tx.objectStore('runs').put(run);
  await done;
}
async function syncTaxonomy(run) {
  if (!diskCSV) return;
  taxonomy = await api('track', {
    keyword: run.keyword, category: run.category, time: run.time,
    videos: run.videoIds.length, channels: run.channelIds.length
  });
  const tx = db.transaction('runs','readwrite');
  tx.objectStore('runs').put({ ...run, synced: true });
  await finished(tx);
}
function duration(value) {
  const match = value?.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/);
  if (!match) return null;
  const [days, hours, minutes, seconds] = match.slice(1).map(x => Number(x || 0));
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}
function metric(value) {
  return value == null ? null : Number(value);
}
function format(key, value) {
  if (value == null || value === '') return '—';
  if (key === 'length') {
    const h = Math.floor(value / 3600);
    const m = String(Math.floor(value / 60) % 60);
    return (h ? h + ':' + m.padStart(2,'0') : m) + ':' + String(Math.floor(value % 60)).padStart(2,'0');
  }
  if (dates.has(key)) return dateFormat.format(new Date(value));
  return numeric.has(key) ? number.format(value) : value;
}
function options(id, values, placeholder) {
  const target = $(id);
  const previous = target.value;
  target.replaceChildren(new Option(placeholder, ''));
  for (const value of unique(values).sort(collator.compare)) target.add(new Option(value, value));
  if (values.includes(previous)) target.value = previous;
}
async function loadLibrary() {
  const tx = db.transaction(['videos','channels','runs']);
  const [clips, profiles, history] = await Promise.all(['videos','channels','runs'].map(n => request(tx.objectStore(n).getAll())));
  runs = history.sort((a,b) => a.time.localeCompare(b.time));
  const dictionary = new Map(taxonomy.map(row => [keywordKey(row.keyword), {
    keyword: row.keyword.trim(), category: row.category || 'General', last: row.last_searched_utc,
    searches: 0, pages: 0, videoIds: new Set(), channelIds: new Set()
  }]));
  const terms = new Map();
  for (const run of runs) {
    const key = keywordKey(run.keyword);
    if (!dictionary.has(key)) dictionary.set(key, {
      keyword: run.keyword, category: run.category || 'General', searches: 0, pages: 0, videoIds: new Set(), channelIds: new Set()
    });
    const info = dictionary.get(key);
    if (!info.first) info.first = run.time;
    if (!info.last || info.last < run.time) {
      info.last = run.time;
      info.lastVideos = run.videoIds.length;
      info.lastChannels = run.channelIds.length;
      if (!diskCSV) info.category = run.category || 'General';
    }
    info.pages++;
    if (!run.token) info.searches++;
    for (const id of run.videoIds) {
      info.videoIds.add(id);
      if (!terms.has(id)) terms.set(id, new Set());
      terms.get(id).add(info.keyword);
    }
    for (const id of run.channelIds) info.channelIds.add(id);
  }
  const byId = new Map(profiles.map(raw => {
    const { snippet: s, statistics: stats = {} } = raw;
    return [raw.id, {
      owner: raw.id, channel: s.title, handle: s.customUrl, joined: s.publishedAt,
      country: s.country, totalViews: metric(stats.viewCount), uploads: metric(stats.videoCount),
      subs: stats.hiddenSubscriberCount ? null : metric(stats.subscriberCount),
      profile: raw, updated: raw.updated
    }];
  }));
  channels = [...byId.values()];
  videos = clips.map(raw => {
    const { snippet: s, statistics: stats = {} } = raw;
    const names = [...(terms.get(raw.id) || [])];
    return {
      ...byId.get(s.channelId), owner: s.channelId, raw, id: raw.id, title: s.title, published: s.publishedAt,
      views: metric(stats.viewCount), likes: metric(stats.likeCount), comments: metric(stats.commentCount),
      length: duration(raw.contentDetails?.duration), updated: raw.updated, names, terms: names.join(', '),
      groups: names.map(n => dictionary.get(keywordKey(n)).category)
    };
  });
  keywords = [...dictionary.values()].map(k => ({ ...k, found: k.videoIds.size, creators: k.channelIds.size,
    recent: [...k.channelIds].filter(id => byId.get(id)?.joined?.slice(0,10) >= defaultDate).length }));
  options('keyword', keywords.map(k => k.keyword), 'All keywords');
  options('group', keywords.map(k => k.category), 'All categories');
  options('country', channels.map(c => c.country), 'All countries');
  for (const [id, field] of [['suggestions','keyword'],['categories','category']]) {
    $(id).replaceChildren(...unique(keywords.map(k => k[field])).map(v => new Option(v,v)));
  }
  for (const el of tabs) el.querySelector('span').textContent = number.format(({videos,channels,keywords})[el.dataset.tab].length);
}
function updateContinuation(run) {
  continuation = run;
  $('more').hidden = !run?.next;
  if (run?.next) $('more').querySelector('span').textContent = 'Next 50 · ' + run.keyword.slice(0,32);
}
async function discover(token = '') {
  if (busy) return;
  const keyword = $('query').value.trim();
  const date = $('since').value;
  const category = $('category').value.trim() || keywords.find(x => keywordKey(x.keyword) === keywordKey(keyword))?.category || 'General';
  if (!keyword || !date) return message('Enter a keyword and a start date.', true);
  busy = true;
  const action = token ? $('more') : $('go');
  action.setAttribute('aria-busy', 'true');
  for (const el of [...$('discover').elements, $('more')]) el.disabled = true;
  message('Looking up videos and channel profiles for “' + keyword + '”…');
  try {
    const result = await api('search', { keyword, date, token });
    const run = { keyword, category, date, token, id: crypto.randomUUID(), next: result.next, time: result.time,
      videoIds: result.videos.map(v => v.id), channelIds: result.channels.map(c => c.id) };
    await commit(result, run);
    let warning = '';
    try { await syncTaxonomy(run); } catch {
      warning = ' CSV sync failed. Reload to retry.';
    }
    await loadLibrary();
    resetFilters(false);
    $('keyword').value = keywords.find(k => keywordKey(k.keyword) === keywordKey(keyword)).keyword;
    $('joinedMin').value = defaultDate;
    $('publishedMin').value = date;
    $('category').value = category;
    switchTab('videos');
    updateContinuation(run);
    const recent = result.channels.filter(c => c.snippet.publishedAt?.slice(0,10) >= defaultDate).length;
    const checked = result.checked == null ? '' : 'Checked ' + result.checked + ' videos. ';
    const summary = run.videoIds.length ? 'Saved ' + run.videoIds.length + ' videos · ' + run.channelIds.length +
      ' channels · ' + recent + ' joined since Oct 1, 2026 on this page. Showing saved matches for “' + keyword + '”.' :
      'No matches on this page. ' + (run.next ? 'Try the next 50 or broaden your search.' : 'Try a broader search.');
    message(checked + summary + warning, !!warning);
    refresh.postMessage('updated');
  } catch (error) {
    report(error);
  } finally {
    busy = false;
    action.removeAttribute('aria-busy');
    for (const el of [...$('discover').elements, $('more')]) el.disabled = false;
  }
}
function buildRanges(target, fields) {
  for (const [field, title] of Object.entries(fields)) {
    const block = element('fieldset');
    const pair = element('div');
    for (const side of ['Min','Max']) {
      const input = element('input');
      input.type = 'number';
      input.min = '0';
      input.placeholder = side;
      input.id = field + side;
      input.setAttribute('aria-label', title + ' ' + side);
      pair.append(input);
    }
    block.append(element('legend',title), pair);
    $(target).append(block);
  }
}
function resetFilters(draw = true) {
  for (const control of document.querySelectorAll('aside input,aside select,#find')) control.value = '';
  if (draw) render();
}
function switchTab(name) {
  const previousTab = tab;
  tab = name;
  $('filters').hidden = tab === 'keywords';
  if (tab === 'keywords' || previousTab === 'keywords') $('find').value = '';
  $('find').placeholder = tab === 'keywords' ? 'Search keywords or categories' : 'Search saved titles, channels, descriptions or IDs';
  tabs.forEach(t => t.setAttribute('aria-current', String(t.dataset.tab === tab)));
  $('sort').replaceChildren(...columns[tab].map(k => new Option(labels[k],k)));
  setSort(defaults[tab], true);
}
function setSort(key, forceDesc = false) {
  descending = forceDesc || (key === sortBy ? !descending : numeric.has(key) || dates.has(key));
  sortBy = key;
  $('sort').value = key;
  $('direction').textContent = descending ? '↓' : '↑';
  $('direction').setAttribute('aria-label', descending ? 'Descending, switch to ascending' : 'Ascending, switch to descending');
  render();
}
function getRows() {
  const text = normalize($('find').value);
  if (tab === 'keywords') return keywords.filter(row => normalize(row.keyword + ' ' + row.category).includes(text));
  const keyword = $('keyword').value;
  const category = $('group').value;
  const country = $('country').value;
  const owner = $('owner').value.trim();
  const ranges = ['published','joined',...Object.keys(channelRanges),...Object.keys(videoRanges)].map(key => {
    const min = $(key + 'Min').value;
    const max = $(key + 'Max').value;
    return { key, min, max };
  }).filter(r => r.min || r.max);
  const rows = videos.filter(v => {
    if (keyword && !v.names.includes(keyword)) return false;
    if (category && !v.groups.includes(category)) return false;
    if (country && country !== v.country) return false;
    if (owner && !v.owner.includes(owner)) return false;
    for (const { key, min, max } of ranges) {
      const value = dates.has(key) ? v[key]?.slice(0,10) : v[key];
      if (value == null || (min && value < min) || (max && value > max)) return false;
    }
    if (!text) return true;
    return [v.title,v.id,v.owner,v.channel,v.handle,v.terms,v.country,v.raw.snippet.description,
      v.profile?.snippet.description,...(v.raw.snippet.tags || [])].some(x => x?.toLowerCase().includes(text));
  });
  if (tab === 'videos') return rows;
  const matches = new Map();
  for (const v of rows) {
    if (!matches.has(v.owner)) matches.set(v.owner, { count: 0, terms: new Set() });
    const entry = matches.get(v.owner);
    entry.count++;
    v.names.forEach(n => entry.terms.add(n));
  }
  return channels.filter(c => matches.has(c.owner)).map(c => ({
    ...c, matches: matches.get(c.owner).count, terms: [...matches.get(c.owner).terms].join(', ')
  }));
}
function compare(a,b) {
  const x = a[sortBy], y = b[sortBy];
  if (x == null || y == null) return Number(x == null) - Number(y == null);
  let difference;
  if (numeric.has(sortBy)) difference = x - y;
  else if (dates.has(sortBy)) difference = Date.parse(x) - Date.parse(y);
  else difference = collator.compare(x,y);
  return descending ? -difference : difference;
}
function picture(raw, large = false) {
  const images = raw?.snippet.thumbnails;
  const source = (large && images?.high) || images?.medium || images?.default;
  if (!source?.url?.startsWith('https://')) return;
  const img = element('img');
  img.loading = 'lazy';
  img.alt = '';
  img.src = source.url;
  img.onerror = () => img.remove();
  return img;
}
function firstCell(row) {
  const box = element('div', null, 'title flex');
  const img = picture(row.raw || row.profile);
  if (img) {
    if (!row.raw) img.className = 'avatar';
    box.append(img);
  }
  const copy = element('div');
  copy.append(element('b', row.title || row.channel || row.keyword));
  if (tab !== 'keywords') copy.append(element('small', row.title ? row.channel : row.handle || row.owner));
  box.append(copy);
  return box;
}
function render(index = 0) {
  page = index;
  filtered = getRows().sort(compare);
  const isKeyword = tab === 'keywords';
  const joined = $('joinedMin').value;
  $('scope').hidden = isKeyword || !joined;
  $('scope').textContent = joined ? 'Joined since ' + format('joined', joined) + ' ×' : '';
  $('reset').hidden = ![...document.querySelectorAll(isKeyword ? '#find' : 'aside input,aside select,#find')].some(e => e.value);
  $('count').textContent = number.format(filtered.length) + ' ' + (filtered.length === 1 ? tab.slice(0,-1) : tab);
  $('export').disabled = !isKeyword && !filtered.length;
  $('export').textContent = isKeyword ? '↓ keyword.csv' : '↓ Export CSV';
  const head = element('tr');
  for (const key of columns[tab]) {
    const th = element('th');
    const active = key === sortBy;
    const title = labels[key] + (active ? descending ? ' ↓' : ' ↑' : '');
    th.append(button(title, () => setSort(key), active ? 'active' : ''));
    if (active) th.setAttribute('aria-sort', descending ? 'descending' : 'ascending');
    head.append(th);
  }
  document.querySelector('thead').replaceChildren(head);
  const start = page * pageSize;
  const segment = filtered.slice(start, start + pageSize);
  const body = document.querySelector('tbody');
  body.replaceChildren();
  for (const row of segment) {
    const tr = element('tr');
    tr.tabIndex = 0;
    tr.onclick = () => showDetails(row);
    tr.onkeydown = e => { if (e.key === 'Enter') showDetails(row); };
    for (const [i,key] of columns[tab].entries()) {
      const td = element('td');
      if (i === 0) td.append(firstCell(row));
      else td.textContent = format(key, row[key]);
      tr.append(td);
    }
    body.append(tr);
  }
  document.querySelector('.scroll').scrollTop = 0;
  $('empty').hidden = !!filtered.length;
  $('pager').hidden = !filtered.length;
  $('previous').disabled = !page;
  $('next').disabled = start + pageSize >= filtered.length;
  $('range').textContent = (start+1) + '–' + (start+segment.length) + ' of ' + number.format(filtered.length);
  const saved = isKeyword ? keywords.length : videos.length;
  $('empty').querySelector('h2').textContent = saved || runs.length ? 'No matches in this view' : 'Start with a YouTube topic';
  $('empty').querySelector('p').textContent = saved ? 'Clear your filters to see all saved results, including older channels.' :
    runs.length ? 'Try fewer keywords or use OR to include more videos.' :
    'Enter a keyword above. Videos and channel profiles will be saved here for future searches.';
  $('emptyAction').textContent = saved ? 'Show all saved ' + tab : 'Enter a keyword';
  $('emptyAction').onclick = () => saved ? resetFilters() : $('query').focus();
  $('notes').textContent = isKeyword ? 'Counts use unique IDs saved in this browser. Select a keyword for search history and more pages.' :
    'Dates in UTC · Subscriber counts can be rounded · — means unavailable · Select a row for details.';
}
function link(text, href, className) {
  const a = element('a', text, className);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
function facts(container, row, fields) {
  const dl = element('dl');
  for (const key of fields) {
    dl.append(element('dt', labels[key]), element('dd', format(key, row[key])));
  }
  container.append(dl);
}
function description(container, text, title) {
  if (!text) return;
  const details = element('details');
  details.open = true;
  details.append(element('summary', title), element('p',text));
  for (const url of unique(text.match(/https?:\/\/[^\s<>"']+/gi) || [])) {
    try {
      const parsed = new URL(url);
      if (['https:','http:'].includes(parsed.protocol)) details.append(link(parsed.hostname + ' ↗', parsed.href), element('br'));
    } catch { /* Keep malformed text as plain description. */ }
  }
  container.append(details);
}
function selectKeyword(row, run) {
  if (busy) return;
  $('details').close();
  resetFilters(false);
  $('keyword').value = row.keyword;
  $('category').value = row.category;
  $('query').value = row.keyword;
  $('since').value = run?.date || defaultDate;
  updateContinuation(run);
  switchTab('videos');
  message('All saved matches for “' + row.keyword + '”. Search YouTube to refresh the first page.');
}
function videoPreview(info, row) {
  const player = element('iframe');
  player.title = 'Play ' + row.title;
  player.allow = 'encrypted-media; fullscreen; picture-in-picture';
  player.allowFullscreen = true;
  // YouTube requires the embedding origin to identify the player.
  player.referrerPolicy = 'strict-origin-when-cross-origin';
  player.src = 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(row.id) + '?playsinline=1&cc_load_policy=1';
  const attribution = element('div', null, 'flex attribution');
  attribution.append(element('strong', row.channel), link('Open on YouTube ↗', 'https://www.youtube.com/watch?v=' + row.id));
  info.append(element('h2', row.title), attribution, player);
  description(info, row.raw.snippet.description?.trim() || 'No description available.', 'Video description');
  facts(info, row, ['id','published','length','views','likes','comments','terms','updated']);
  if (row.raw.snippet.tags?.length) info.append(element('p', row.raw.snippet.tags.join(' · ')));
}

function showDetails(row) {
  const info = $('info');
  info.replaceChildren();
  if (tab === 'keywords') {
    const history = runs.filter(r => keywordKey(r.keyword) === keywordKey(row.keyword)).reverse();
    info.append(element('h2',row.keyword));
    facts(info,row,columns.keywords.slice(1));
    info.append(button('View saved videos', () => selectKeyword(row,history[0]),'primary'));
    for (const run of history) {
      const item = element('p',run.time.slice(0,16).replace('T',' ') + ' UTC · ' + run.videoIds.length +
        ' videos · ' + run.channelIds.length + ' channels · published since ' + run.date + ' ');
      item.append(button(run.next ? 'Select to continue' : 'Use search settings', () => selectKeyword(row,run), 'link'));
      info.append(item);
    }
  } else {
    if (row.raw) {
      videoPreview(info, row);
    } else {
      const img = picture(row.profile, true);
      if (img) info.append(img);
    }
    info.append(element('h2',row.channel));
    const actions = element('div',null,'flex');
    actions.append(link('Open channel ↗','https://www.youtube.com/channel/' + row.owner, 'action'),
      button('All saved videos', () => {
        $('details').close();
        resetFilters(false);
        $('owner').value = row.owner;
        switchTab('videos');
      }));
    info.append(actions);
    facts(info,row,['handle','owner','country','joined','subs','totalViews','uploads',...(row.raw ? [] : ['terms','updated'])]);
    description(info,row.profile?.snippet.description,'Channel description');
    const json = element('details');
    json.append(element('summary','Full API data'),element('p',JSON.stringify({video:row.raw,channel:row.profile},null,2)));
    info.append(json);
  }
  $('details').showModal();
  $('details').scrollTop = 0;
}
function exportCSV() {
  const anchor = document.createElement('a');
  if (tab === 'keywords' && diskCSV) {
    anchor.href = '/keyword.csv';
    anchor.download = 'keyword.csv';
    return anchor.click();
  }
  if (tab === 'keywords') {
    const header = ['keyword','category','first_tracked_utc','last_searched_utc','last_page_videos','last_page_channels'];
    const records = keywords.map(k => [k.keyword,k.category,k.first,k.last,k.lastVideos,k.lastChannels]);
    downloadCSV([header, ...records], 'keyword.csv');
    return;
  }
  const extra = tab === 'videos' ? ['video_url','video_description','handle'] : [];
  const fields = [...columns[tab],...extra,'channel_url','channel_description'];
  const rows = filtered.map(row => ({ ...row, video_url: 'https://www.youtube.com/watch?v=' + row.id,
    video_description: row.raw?.snippet.description, channel_url: 'https://www.youtube.com/channel/' + row.owner,
    channel_description: row.profile?.snippet.description }));
  const records = [fields.map(k => k === 'length' ? 'Duration (seconds)' : labels[k] || k),...rows.map(r => fields.map(k => r[k]))];
  downloadCSV(records, 'youtube-' + tab + '-' + new Date().toISOString().slice(0,10) + '.csv');
}

function downloadCSV(records, filename) {
  const anchor = document.createElement('a');
  const quote = value => {
    let text = String(value ?? '');
    if (/^\s*[=+@-]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"','""') + '"';
  };
  const content = records
    .map(values => values.map(quote).join(',')).join('\r\n');
  anchor.href = URL.createObjectURL(new Blob(['\ufeff',content], {type:'text/csv;charset=utf-8'}));
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 3000);
}

async function init() {
  $('details').addEventListener('close', () => {
    if (!$('details').open) $('info').replaceChildren();
  });
  if (document.fullscreenEnabled) {
    const toggle = $('fullscreen');
    toggle.hidden = false;
    toggle.onclick = async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch {
        message('Full screen is unavailable. Check your browser permissions.', true);
      }
    };
    document.addEventListener('fullscreenchange', () => {
      toggle.textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
    });
  }
  buildRanges('channelRanges', channelRanges);
  buildRanges('videoRanges', videoRanges);
  db = await openDatabase();
  try {
    const status = await api('status');
    diskCSV = status.diskCSV !== false;
    taxonomy = status.taxonomy;
    $('connection').textContent = status.configured ? 'API key configured' : 'API key missing';
    $('connection').classList.toggle('ready', status.configured);
    if (!status.configured) message('Configure YOUTUBE_API_KEY on the server and reload.',true);
    const history = db.transaction('runs').objectStore('runs');
    if (diskCSV && await request(history.count()) === 0) {
      const firstPage = await api('initial');
      if (firstPage) await commit(firstPage.result, firstPage.run);
    }
    if (diskCSV) {
      const pending = await request(db.transaction('runs').objectStore('runs').getAll());
      for (const run of pending.filter(r => !r.synced)) await syncTaxonomy(run);
    }
  } catch (error) {
    $('connection').textContent = 'Check server';
    report(error);
  }
  await loadLibrary();
  switchTab('videos');
  const latest = runs.at(-1);
  if (latest) {
    $('query').value = latest.keyword;
    $('category').value = latest.category;
    $('since').value = latest.date;
    updateContinuation(latest);
    if (!$('message').classList.contains('error')) message('Showing your saved library. Last search was “' + latest.keyword + '”.');
  }
  for (const button of document.querySelectorAll('[data-operator]')) {
    button.onclick = () => {
      const field = $('query');
      const left = field.value.slice(0, field.selectionStart).trimEnd();
      const right = field.value.slice(field.selectionEnd).trimStart();
      field.focus();
      if (!left) return message('Type a keyword first, then choose AND or OR.', true);
      const prefix = left + ' ' + button.dataset.operator + ' ';
      if (prefix.length + right.length > field.maxLength) return message('Use at most 200 characters.', true);
      field.value = prefix + right;
      field.setSelectionRange(prefix.length, prefix.length);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      message('Combined searches check up to 50 videos per page.');
    };
  }
  $('discover').onsubmit = e => { e.preventDefault(); discover(); };
  $('query').oninput = () => {
    $('category').value = keywords.find(k => keywordKey(k.keyword) === keywordKey($('query').value))?.category || '';
  };
  $('discover').oninput = () => updateContinuation(null);
  $('more').onclick = () => { if (continuation?.next) discover(continuation.next); };
  $('filterToggle').onclick = () => {
    const expanded = $('filters').classList.toggle('open');
    $('filterToggle').setAttribute('aria-expanded', String(expanded));
    if (expanded) $('filters').scrollIntoView({ block: 'start' });
  };
  $('sort').onchange = () => setSort($('sort').value);
  $('direction').onclick = () => setSort(sortBy);
  $('scope').onclick = () => { $('joinedMin').value = ''; render(); };
  $('reset').onclick = $('clear').onclick = () => resetFilters();
  $('find').oninput = $('filters').oninput = () => render();
  $('previous').onclick = () => render(page - 1);
  $('next').onclick = () => render(page + 1);
  $('export').onclick = exportCSV;
  for (const el of tabs) el.onclick = () => switchTab(el.dataset.tab);
  refresh.onmessage = async () => {
    try {
      if (diskCSV) taxonomy = (await api('status')).taxonomy;
      await loadLibrary();
      render();
    } catch (error) { report(error); }
  };
}
init().catch(report);
