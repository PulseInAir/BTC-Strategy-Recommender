/* Vercel serverless proxy for Deribit public endpoints.
 * Used only if browser CORS is ever blocked. Not strictly required today.
 * Usage: GET /api/deribit?path=/public/get_index_price&index_name=btc_usd
 */
export default async function handler(req, res) {
  const { path, ...rest } = req.query;
  if (!path || typeof path !== "string" || !path.startsWith("/public/")) {
    return res.status(400).json({ error: "Only public Deribit endpoints allowed" });
  }
  const qs = new URLSearchParams(rest).toString();
  const url = `https://www.deribit.com/api/v2${path}${qs ? "?" + qs : ""}`;
  try {
    const r = await fetch(url);
    const j = await r.json();
    res.setHeader("Cache-Control", "public, max-age=30");
    res.setHeader("Access-Control-Allow-Origin", "*");
    return res.status(r.status).json(j);
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}
