import { keywordKey } from './query.js';
import { clean, fail, search } from './youtube.js';
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const host = '127.0.0.1';
const port = Number(process.env.PORT || 4317);
const address = host + ':' + port;
const columns = ['keyword', 'category', 'first_tracked_utc', 'last_searched_utc', 'last_page_videos', 'last_page_channels'];
const staticFiles = new Map([
  ['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
  ['/query.js', ['query.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']], ['/keyword.csv', ['keyword.csv', 'text/csv']]
]);

function getKey() {
  try {
    return process.env.YOUTUBE_API_KEY || parseEnv(readFileSync('.env', 'utf8')).YOUTUBE_API_KEY;
  } catch {
    return '';
  }
}

if (!existsSync('keyword.csv')) {
  writeFileSync('keyword.csv', stringify([columns]), { flag: 'wx' });
}

function readTaxonomy() {
  try {
    return parse(readFileSync('keyword.csv'), {
      bom: true, skip_empty_lines: true, relax_column_count_less: true,
      columns(header) {
        if (header.join(',') !== columns.join(',')) throw new Error();
        return columns;
      }
    }).filter(row => row.keyword?.trim());
  } catch {
    fail('Check keyword.csv for invalid CSV or a changed header. Your file was left intact.', 409);
  }
}

// Keep the read/merge/rename synchronous so parallel tabs cannot lose a keyword.
function track(body) {
  const rows = readTaxonomy();
  const keyword = clean(body.keyword);
  const category = clean(body.category, 80);
  const date = new Date(body.time);
  if (!keyword || !Number.isFinite(+date) || ![body.videos, body.channels].every(n => Number.isInteger(n) && n >= 0 && n <= 50)) {
    fail('Invalid keyword record.');
  }
  const time = date.toISOString();
  let row = rows.find(r => keywordKey(r.keyword) === keywordKey(keyword));
  if (!row) {
    row = { keyword };
    rows.push(row);
  }
  if (!row.first_tracked_utc || time < row.first_tracked_utc) row.first_tracked_utc = time;
  if (!row.last_searched_utc || time > row.last_searched_utc) {
    Object.assign(row, { category: category || row.category || 'General', last_searched_utc: time,
      last_page_videos: body.videos, last_page_channels: body.channels });
  }
  writeFileSync('keyword.csv.tmp', stringify(rows, { header: true, columns }));
  renameSync('keyword.csv.tmp', 'keyword.csv');
  return rows;
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https://*.ytimg.com https://*.ggpht.com https://*.googleusercontent.com data:; frame-src https://www.youtube-nocookie.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  try {
    if (req.headers.host !== address) fail('Use the local server URL.', 403);
    const path = req.url;
    if (req.method === 'GET' && staticFiles.has(path)) {
      const [name, type] = staticFiles.get(path);
      const content = readFileSync(name);
      res.setHeader('Content-Type', type + '; charset=utf-8');
      return res.end(content);
    }
    if (req.method === 'GET' && path === '/api/initial') {
      return res.end(existsSync('initial-results.json') ? readFileSync('initial-results.json') : 'null');
    }
    if (req.method === 'GET' && path === '/api/status') {
      return res.end(JSON.stringify({ configured: !!getKey(), diskCSV: true, taxonomy: readTaxonomy() }));
    }
    if (req.method !== 'POST' || !['/api/search', '/api/track'].includes(path)) fail('Unknown route.', 404);
    if (req.headers.origin !== 'http://' + address || req.headers['content-type'] !== 'application/json') fail('Invalid origin.', 403);
    let input = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      input += chunk;
      if (input.length > 8192) fail('Request too long.', 413);
    }
    const body = JSON.parse(input);
    const result = path === '/api/search' ? await search(body, getKey()) : track(body);
    res.end(JSON.stringify(result));
  } catch (error) {
    res.statusCode = error.status || 500;
    res.end(JSON.stringify({ error: error.status ? error.message : 'Request failed. Check the local server or network and try again.' }));
  }
});
server.listen(port, host, () => console.log('YouTube Topic Researcher running at http://' + address));
