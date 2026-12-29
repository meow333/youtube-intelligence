export default function status(req, res) {
  if (req.method !== 'GET') return res.status(405).end();
  res.json({ configured: !!process.env.YOUTUBE_API_KEY, diskCSV: false, taxonomy: [] });
}
