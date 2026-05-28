/* Vercel serverless proxy for Delta Exchange India.
 * Public endpoints don't need keys. Auth endpoints (positions, orders) require HMAC SHA-256.
 * To use auth: set env vars DELTA_API_KEY, DELTA_API_SECRET in Vercel project settings.
 *
 * Usage:
 *   GET  /api/delta?path=/v2/products
 *   POST /api/delta  with { path, method, body, auth }
 */
import crypto from "crypto";

const BASE = "https://api.india.delta.exchange";

function signHeaders(method, path, body, ts) {
  const apiKey = process.env.DELTA_API_KEY;
  const apiSecret = process.env.DELTA_API_SECRET;
  if (!apiKey || !apiSecret) return null;
  const payload = method + ts + path + (body ? JSON.stringify(body) : "");
  const sig = crypto.createHmac("sha256", apiSecret).update(payload).digest("hex");
  return {
    "api-key": apiKey,
    "timestamp": ts,
    "signature": sig,
    "Content-Type": "application/json"
  };
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let path, method = "GET", body = null, auth = false;

  if (req.method === "GET") {
    ({ path } = req.query);
  } else {
    ({ path, method = "POST", body, auth = false } = req.body || {});
  }
  if (!path || !path.startsWith("/v2/")) {
    return res.status(400).json({ error: "Invalid path" });
  }

  const ts = Math.floor(Date.now() / 1000).toString();
  const headers = auth ? signHeaders(method, path, body, ts) : { "Content-Type": "application/json" };
  if (auth && !headers) {
    return res.status(401).json({ error: "Auth requested but DELTA_API_KEY/DELTA_API_SECRET not set in environment" });
  }

  try {
    const r = await fetch(BASE + path, {
      method,
      headers,
      body: body && method !== "GET" ? JSON.stringify(body) : undefined
    });
    const text = await r.text();
    res.status(r.status);
    res.setHeader("Content-Type", "application/json");
    return res.send(text);
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}
