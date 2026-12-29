import { search } from '../youtube.js';

export default async function lookup(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (req.headers.origin !== 'https://' + req.headers.host || req.headers['content-type'] !== 'application/json') {
    return res.status(403).json({ error: 'Use the search form on this site.' });
  }
  try {
    const result = await search(req.body, process.env.YOUTUBE_API_KEY);
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({
      error: error.status ? error.message : 'YouTube lookup failed. Please retry.'
    });
  }
}
