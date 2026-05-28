/* CryptOptions · fetchers.js
 * Public API adapters for Deribit (no key needed) and Delta Exchange India.
 * Browser-only fetches with CORS. Falls back gracefully on failure.
 */
(function(global) {
  "use strict";

  const Deribit = {
    base: "https://www.deribit.com/api/v2",

    async dvol() {
      const url = `${this.base}/public/get_volatility_index_data?currency=BTC&start_timestamp=${Date.now()-3600000}&end_timestamp=${Date.now()}&resolution=60`;
      const r = await fetch(url);
      if (!r.ok) throw new Error("Deribit DVOL fetch failed");
      const j = await r.json();
      const arr = j.result.data;
      if (!arr || !arr.length) return null;
      return arr[arr.length - 1][4]; // [timestamp, open, high, low, close]
    },

    async spot() {
      const url = `${this.base}/public/get_index_price?index_name=btc_usd`;
      const r = await fetch(url);
      if (!r.ok) throw new Error("Deribit spot fetch failed");
      const j = await r.json();
      return j.result.index_price;
    },

    async optionInstruments() {
      const url = `${this.base}/public/get_instruments?currency=BTC&kind=option&expired=false`;
      const r = await fetch(url);
      if (!r.ok) throw new Error("Deribit instruments fetch failed");
      const j = await r.json();
      return j.result;
    },

    async optionSummary() {
      const url = `${this.base}/public/get_book_summary_by_currency?currency=BTC&kind=option`;
      const r = await fetch(url);
      if (!r.ok) throw new Error("Deribit summary fetch failed");
      const j = await r.json();
      return j.result;
    },

    /**
     * Build IV term structure: ATM IV per expiry.
     * Returns { atmIV, expiry } sorted ascending by expiry.
     */
    async ivTermStructure(spot) {
      const summary = await this.optionSummary();
      // Group by expiry, find option closest to ATM with non-null mark IV
      const buckets = {};
      for (const o of summary) {
        if (!o.mark_iv) continue;
        const m = o.instrument_name.match(/BTC-(\d+[A-Z]+\d+)-(\d+)-([CP])/);
        if (!m) continue;
        const expStr = m[1], strike = +m[2];
        if (!buckets[expStr]) buckets[expStr] = [];
        buckets[expStr].push({ strike, iv: o.mark_iv, instr: o.instrument_name });
      }
      const out = [];
      for (const expStr in buckets) {
        const arr = buckets[expStr];
        arr.sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot));
        if (arr[0]) out.push({ expiry: expStr, atmIV: arr[0].iv, strike: arr[0].strike });
      }
      // Sort by expiry date — parse like "31MAY26"
      out.sort((a, b) => parseDeribitExpiry(a.expiry) - parseDeribitExpiry(b.expiry));
      return out;
    },

    /**
     * Risk reversal at 25Δ for nearest non-gamma-zone expiry: 25Δ call IV - 25Δ put IV.
     */
    async riskReversal25(spot) {
      const summary = await this.optionSummary();
      const byExp = {};
      for (const o of summary) {
        if (!o.mark_iv) continue;
        const m = o.instrument_name.match(/BTC-(\d+[A-Z]+\d+)-(\d+)-([CP])/);
        if (!m) continue;
        const exp = m[1], strike = +m[2], type = m[3];
        const t = (parseDeribitExpiry(exp) - Date.now()) / 86400000;
        if (t < 5) continue; // skip gamma zone — only build buckets for usable expiries
        if (!byExp[exp]) byExp[exp] = { calls: [], puts: [], t };
        const item = { strike, iv: o.mark_iv, t };
        if (type === "C") byExp[exp].calls.push(item);
        else byExp[exp].puts.push(item);
      }
      // Pick the nearest expiry that has BOTH calls and puts populated
      const exps = Object.keys(byExp)
        .filter(k => byExp[k].calls.length > 0 && byExp[k].puts.length > 0)
        .sort((a, b) => parseDeribitExpiry(a) - parseDeribitExpiry(b));
      if (!exps.length) return null;
      const exp = exps[0];
      const t = byExp[exp].t / 365;
      const callIv = pickByDelta(byExp[exp].calls, spot, t, 0.25, true);
      const putIv = pickByDelta(byExp[exp].puts, spot, t, -0.25, false);
      if (callIv == null || putIv == null) return null;
      return callIv - putIv;
    },

    /**
     * Funding rate (8h) on BTC-PERPETUAL. Returns percent, signed.
     * E.g. 0.0001 returned as 0.01.
     */
    async fundingRate() {
      const url = `${this.base}/public/ticker?instrument_name=BTC-PERPETUAL`;
      const r = await fetch(url);
      if (!r.ok) throw new Error("Deribit perpetual ticker fetch failed");
      const j = await r.json();
      const f8h = j.result.funding_8h;
      if (f8h == null) return null;
      return Math.round(f8h * 100 * 10000) / 10000; // percent with 4dp
    },

    /**
     * Aggregate open interest across all BTC options into USD notional.
     * Also returns max-pain strike for the nearest monthly expiry and a
     * heuristic dealer-gamma regime based on the two largest-OI strikes.
     *
     * Strategy:
     *  - Sum call_OI * spot for all live calls
     *  - Sum put_OI  * spot for all live puts
     *  - For nearest non-gamma-zone monthly expiry, compute max-pain by scanning all
     *    available strikes and finding the one that minimizes total buyer payoff.
     *  - Identify the two strikes with the largest combined call+put OI (call them
     *    the gamma walls). If spot is between them, regime ≈ POSITIVE (pinning).
     *    If spot is outside, regime ≈ NEGATIVE (air pocket / squeeze risk).
     */
    async positioning(spot) {
      const summary = await this.optionSummary();
      let callNotional = 0, putNotional = 0;

      // Group by expiry, by strike
      const byExp = {};       // expStr → { calls: { strike: oi }, puts: { strike: oi } }
      const totalByStrike = {}; // strike → total OI (sum across expiries) for gamma wall check

      for (const o of summary) {
        const m = o.instrument_name.match(/BTC-(\d+[A-Z]+\d+)-(\d+)-([CP])/);
        if (!m) continue;
        const exp = m[1], strike = +m[2], type = m[3];
        const oi = o.open_interest || 0;
        if (oi <= 0) continue;
        const notional = oi * spot;
        if (type === "C") callNotional += notional;
        else putNotional += notional;
        if (!byExp[exp]) byExp[exp] = { calls: {}, puts: {} };
        const bucket = type === "C" ? byExp[exp].calls : byExp[exp].puts;
        bucket[strike] = (bucket[strike] || 0) + oi;
        totalByStrike[strike] = (totalByStrike[strike] || 0) + oi;
      }

      // Max pain on nearest monthly (or whichever expiry has the most OI within 7-45 days)
      let mpExp = null, mpExpDte = null;
      const nowMs = Date.now();
      for (const exp of Object.keys(byExp)) {
        const dte = (parseDeribitExpiry(exp) - nowMs) / 86400000;
        if (dte < 7 || dte > 45) continue;
        const totalOi = Object.values(byExp[exp].calls).reduce((a, b) => a + b, 0) +
                        Object.values(byExp[exp].puts).reduce((a, b) => a + b, 0);
        if (!mpExp || totalOi > mpExp.totalOi) {
          mpExp = { exp, totalOi, calls: byExp[exp].calls, puts: byExp[exp].puts };
          mpExpDte = dte;
        }
      }

      let maxPain = null;
      if (mpExp) {
        const allStrikes = new Set([...Object.keys(mpExp.calls), ...Object.keys(mpExp.puts)].map(s => +s));
        let bestStrike = null, bestPayout = Infinity;
        for (const candidate of allStrikes) {
          let payout = 0;
          for (const k in mpExp.calls) {
            if (candidate > +k) payout += (candidate - +k) * mpExp.calls[k];
          }
          for (const k in mpExp.puts) {
            if (candidate < +k) payout += (+k - candidate) * mpExp.puts[k];
          }
          if (payout < bestPayout) { bestPayout = payout; bestStrike = candidate; }
        }
        maxPain = bestStrike;
      }

      // Gamma walls: top-2 strikes by total OI across all expiries
      const sortedStrikes = Object.entries(totalByStrike)
        .map(([k, v]) => ({ strike: +k, oi: v }))
        .sort((a, b) => b.oi - a.oi)
        .slice(0, 2)
        .sort((a, b) => a.strike - b.strike);

      let gex = null, gexNotes = null;
      if (sortedStrikes.length === 2) {
        const [low, high] = sortedStrikes;
        if (spot >= low.strike && spot <= high.strike) {
          gex = "positive";
          gexNotes = `spot $${Math.round(spot)} sits between gamma walls $${low.strike}–$${high.strike} → pinning regime`;
        } else {
          gex = "negative";
          const side = spot < low.strike ? "below" : "above";
          gexNotes = `spot $${Math.round(spot)} is ${side} the gamma wall band $${low.strike}–$${high.strike} → squeeze/air-pocket risk`;
        }
      }

      return {
        callOiUSD: callNotional,
        putOiUSD: putNotional,
        pcRatio: callNotional > 0 ? putNotional / callNotional : null,
        maxPain,
        maxPainExpiry: mpExp?.exp,
        maxPainDte: mpExpDte,
        gex,
        gexNotes,
        gammaWalls: sortedStrikes
      };
    }
  };

  function parseDeribitExpiry(s) {
    // "31MAY26" → Date
    const m = s.match(/(\d+)([A-Z]+)(\d+)/);
    if (!m) return 0;
    const day = +m[1];
    const months = { JAN:0,FEB:1,MAR:2,APR:3,MAY:4,JUN:5,JUL:6,AUG:7,SEP:8,OCT:9,NOV:10,DEC:11 };
    const month = months[m[2]];
    const year = 2000 + +m[3];
    return Date.UTC(year, month, day, 8, 0, 0);
  }

  function pickByDelta(arr, spot, T, targetDelta, isCall) {
    if (!arr.length) return null;
    let best = null, bestDiff = Infinity;
    for (const o of arr) {
      const sigma = o.iv / 100;
      if (sigma <= 0 || T <= 0) continue;
      const d1 = (Math.log(spot / o.strike) + 0.5 * sigma * sigma * T) / (sigma * Math.sqrt(T));
      const delta = isCall ? Engine.normCdf(d1) : Engine.normCdf(d1) - 1;
      const diff = Math.abs(delta - targetDelta);
      if (diff < bestDiff) { bestDiff = diff; best = o; }
    }
    return best ? best.iv : null;
  }

  /* ============ Realized vol via CoinGecko ============ */
  // CoinGecko market_chart endpoint is public, no key required, CORS-open.
  // We fetch up to 90 days of daily prices and compute annualized stdev of log returns.
  const RealizedVol = {
    cache: null,
    cacheAt: 0,

    async fetchPrices(days = 90) {
      // Cache 10 minutes to be polite
      if (this.cache && (Date.now() - this.cacheAt) < 10 * 60 * 1000) return this.cache;
      const url = `https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=${days}&interval=daily`;
      const r = await fetch(url);
      if (!r.ok) throw new Error("CoinGecko price fetch failed (" + r.status + ")");
      const j = await r.json();
      // j.prices = [[timestamp, price], ...] daily closes
      const prices = (j.prices || []).map(p => p[1]);
      this.cache = prices;
      this.cacheAt = Date.now();
      return prices;
    },

    /**
     * Annualized stdev of daily log returns, scaled by sqrt(365) (crypto convention, not 252).
     * Returns percent (e.g. 42.5 for 42.5%).
     */
    annualizedVol(prices) {
      if (!prices || prices.length < 3) return null;
      const rets = [];
      for (let i = 1; i < prices.length; i++) {
        const r = Math.log(prices[i] / prices[i - 1]);
        if (isFinite(r)) rets.push(r);
      }
      if (rets.length < 2) return null;
      const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
      let sumSq = 0;
      for (const r of rets) sumSq += (r - mean) * (r - mean);
      const stdev = Math.sqrt(sumSq / (rets.length - 1)); // sample stdev
      return stdev * Math.sqrt(365) * 100;
    },

    async compute() {
      const prices = await this.fetchPrices(90);
      // Use last N+1 prices to compute N daily returns
      const last7 = prices.slice(-8);
      const last30 = prices.slice(-31);
      const last90 = prices.slice(-91);
      const out = {
        rv7: this.annualizedVol(last7),
        rv30: this.annualizedVol(last30),
        rv90: this.annualizedVol(last90)
      };
      return out;
    }
  };

  const Delta = {
    base: "https://api.india.delta.exchange",

    async products() {
      const url = `${this.base}/v2/products?contract_types=options&states=live&underlying_asset_symbols=BTC`;
      const r = await fetch(url);
      if (!r.ok) throw new Error("Delta products fetch failed");
      const j = await r.json();
      return j.result || [];
    },

    async tickers() {
      const url = `${this.base}/v2/tickers`;
      const r = await fetch(url);
      if (!r.ok) throw new Error("Delta tickers fetch failed");
      const j = await r.json();
      return (j.result || []).filter(t => t.symbol && (t.symbol.startsWith("C-") || t.symbol.startsWith("P-")));
    },

    /**
     * Returns list of listed BTC option strike grid for a given expiry date (ISO yyyy-mm-dd).
     * Example product symbol on Delta: "C-BTC-50000-150126"
     */
    async strikesForExpiry(expiryISO) {
      const products = await this.products();
      // Symbol format: C-BTC-{strike}-{ddmmyy}
      const target = isoToDDMMYY(expiryISO);
      const strikes = new Set();
      for (const p of products) {
        const m = (p.symbol || "").match(/^[CP]-BTC-(\d+)-(\d+)$/);
        if (!m) continue;
        if (m[2] === target) strikes.add(+m[1]);
      }
      return Array.from(strikes).sort((a, b) => a - b);
    }
  };

  function isoToDDMMYY(iso) {
    const d = new Date(iso);
    const dd = String(d.getUTCDate()).padStart(2, "0");
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const yy = String(d.getUTCFullYear()).slice(2);
    return `${dd}${mm}${yy}`;
  }

  /* INR rate — user-fixed at 85 by default. We don't fetch live; Delta's internal book rate is fixed. */
  const FX = {
    inrPerUsd: 85,
    set(rate) { this.inrPerUsd = rate; },
    usd2inr(usd) { return usd * this.inrPerUsd; },
    inr2usd(inr) { return inr / this.inrPerUsd; }
  };

  /* Aggregate auto-fetch — graceful degradation */
  async function autoFetch(venue) {
    const out = {
      ok: [], err: [], data: {}
    };
    try {
      out.data.dvol = await Deribit.dvol();
      if (out.data.dvol) out.ok.push("DVOL");
    } catch (e) { out.err.push("DVOL: " + e.message); }

    try {
      out.data.spot = await Deribit.spot();
      if (out.data.spot) out.ok.push("BTC spot");
    } catch (e) { out.err.push("Spot: " + e.message); }

    try {
      const term = await Deribit.ivTermStructure(out.data.spot || 100000);
      if (term && term.length >= 2) {
        out.data.ivFront = term[0].atmIV;
        out.data.ivBack = term[Math.min(term.length - 1, 3)].atmIV;
        out.ok.push("IV term structure");
      }
    } catch (e) { out.err.push("IV TS: " + e.message); }

    try {
      const rr = await Deribit.riskReversal25(out.data.spot || 100000);
      if (rr != null) {
        out.data.rr = Math.round(rr * 10) / 10;
        out.ok.push("25Δ RR");
      }
    } catch (e) { out.err.push("RR: " + e.message); }

    try {
      const rv = await RealizedVol.compute();
      if (rv.rv7 != null) { out.data.rv7 = Math.round(rv.rv7 * 10) / 10; out.ok.push("7D RV"); }
      if (rv.rv30 != null) { out.data.rv30 = Math.round(rv.rv30 * 10) / 10; out.ok.push("30D RV"); }
      if (rv.rv90 != null) { out.data.rv90 = Math.round(rv.rv90 * 10) / 10; out.ok.push("90D RV"); }
    } catch (e) { out.err.push("RV: " + e.message); }

    try {
      const f = await Deribit.fundingRate();
      if (f != null) { out.data.funding = f; out.ok.push("Funding"); }
    } catch (e) { out.err.push("Funding: " + e.message); }

    try {
      const pos = await Deribit.positioning(out.data.spot || 100000);
      if (pos.callOiUSD) { out.data.callOiM = Math.round(pos.callOiUSD / 1e6); out.ok.push("Call OI"); }
      if (pos.putOiUSD) { out.data.putOiM = Math.round(pos.putOiUSD / 1e6); out.ok.push("Put OI"); }
      if (pos.maxPain) { out.data.mp = pos.maxPain; out.ok.push("Max Pain"); }
      if (pos.gex) { out.data.gex = pos.gex; out.data.gexNotes = pos.gexNotes; out.ok.push("Gamma regime"); }
    } catch (e) { out.err.push("Positioning: " + e.message); }

    return out;
  }

  global.Fetchers = { Deribit, Delta, FX, RealizedVol, autoFetch };
})(typeof window !== "undefined" ? window : globalThis);
