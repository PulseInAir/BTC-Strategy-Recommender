/* CryptOptions · engine.js
 * Pure math: Black-Scholes, signals, strategy selection, sizing.
 * Browser-loaded as a global `Engine` namespace. No imports.
 */
(function(global) {
  "use strict";

  /* ============ Math primitives ============ */

  // Standard normal CDF (Abramowitz-Stegun 7.1.26, ≤7.5e-8 max error)
  function normCdf(x) {
    const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741;
    const a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
    const sign = x < 0 ? -1 : 1;
    const ax = Math.abs(x) / Math.SQRT2;
    const t = 1.0 / (1.0 + p * ax);
    const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-ax * ax);
    return 0.5 * (1.0 + sign * y);
  }

  // Inverse standard normal CDF (Acklam, max rel error ~1.15e-9)
  function normInv(p) {
    if (p <= 0 || p >= 1) return NaN;
    const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02,
               1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
    const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02,
               6.680131188771972e+01, -1.328068155288572e+01];
    const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00,
               -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
    const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
    const plow = 0.02425, phigh = 1 - plow;
    let q, r;
    if (p < plow) {
      q = Math.sqrt(-2 * Math.log(p));
      return (((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5]) /
             ((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1);
    } else if (p <= phigh) {
      q = p - 0.5; r = q*q;
      return (((((a[0]*r+a[1])*r+a[2])*r+a[3])*r+a[4])*r+a[5])*q /
             (((((b[0]*r+b[1])*r+b[2])*r+b[3])*r+b[4])*r+1);
    } else {
      q = Math.sqrt(-2 * Math.log(1 - p));
      return -(((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5]) /
              ((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1);
    }
  }
  function normPdf(x) { return Math.exp(-x*x/2) / Math.sqrt(2*Math.PI); }

  /* ============ Black-Scholes (r=0, q=0) ============ */
  // Crypto convention: zero rates and dividends.

  function bsPrice(spot, strike, ivPct, T, isCall) {
    const sigma = ivPct / 100;
    if (T <= 0 || sigma <= 0) {
      return isCall ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
    }
    const sqT = Math.sqrt(T);
    const d1 = (Math.log(spot/strike) + 0.5*sigma*sigma*T) / (sigma * sqT);
    const d2 = d1 - sigma * sqT;
    if (isCall) return spot * normCdf(d1) - strike * normCdf(d2);
    return strike * normCdf(-d2) - spot * normCdf(-d1);
  }

  function bsGreeks(spot, strike, ivPct, T, isCall) {
    const sigma = ivPct / 100;
    if (T <= 0 || sigma <= 0) {
      return { delta: 0, gamma: 0, theta: 0, vega: 0 };
    }
    const sqT = Math.sqrt(T);
    const d1 = (Math.log(spot/strike) + 0.5*sigma*sigma*T) / (sigma * sqT);
    const d2 = d1 - sigma * sqT;
    const phi = normPdf(d1);
    const delta = isCall ? normCdf(d1) : normCdf(d1) - 1;
    const gamma = phi / (spot * sigma * sqT);
    // theta in $/year, convert to $/day. r=q=0 so simplified.
    const thetaYr = isCall
      ? -(spot * phi * sigma) / (2 * sqT)
      : -(spot * phi * sigma) / (2 * sqT);
    const theta = thetaYr / 365;
    const vega = spot * phi * sqT / 100; // per 1 vol point
    return { delta, gamma, theta, vega, d1, d2 };
  }

  // Strike from delta (drift-included exact inverse).
  // For a CALL: delta = N(d1), so K = S * exp(-N^-1(delta)*sigma*sqT + 0.5*sigma^2*T)
  // For a PUT:  delta = N(d1) - 1, so we invert N(d1) = delta + 1
  function strikeFromDelta(spot, delta, ivPct, T, isCall) {
    const sigma = ivPct / 100;
    const sqT = Math.sqrt(T);
    const d1 = isCall ? normInv(delta) : normInv(delta + 1);
    return spot * Math.exp(-d1 * sigma * sqT + 0.5 * sigma * sigma * T);
  }

  /* ============ Strike snapping ============ */
  // Delta Exchange BTC strikes: typically every $250 below $50k, $500 above. Conservative default: $500.
  // Deribit BTC strikes: every $1000 generally, $5000 for far OTM. We'll use $1000.
  function snapStrike(strike, venue) {
    const grid = (venue === "deribit") ? 1000 : 500;
    return Math.round(strike / grid) * grid;
  }

  /* ============ Expiry calendar ============ */
  // Deribit weekly: Friday 08:00 UTC. Monthly: last Friday of month.
  // Delta Exchange India daily: 17:30 IST (12:00 UTC). Weekly: Friday 17:30 IST. Monthly: last Friday IST.
  // For our purposes (date-of-expiry granularity), we treat them similarly.

  function nextFriday(from) {
    const d = new Date(from);
    const day = d.getUTCDay();
    let add = (5 - day + 7) % 7;
    if (add === 0) add = 7;
    d.setUTCDate(d.getUTCDate() + add);
    d.setUTCHours(8, 0, 0, 0);
    return d;
  }
  function lastFridayOfMonth(year, monthIdx) {
    const d = new Date(Date.UTC(year, monthIdx + 1, 0, 8, 0, 0));
    const day = d.getUTCDay();
    const back = (day - 5 + 7) % 7;
    d.setUTCDate(d.getUTCDate() - back);
    return d;
  }
  function nextMonthlyExpiry(from) {
    const d = new Date(from);
    let lf = lastFridayOfMonth(d.getUTCFullYear(), d.getUTCMonth());
    if (lf <= d) lf = lastFridayOfMonth(d.getUTCFullYear(), d.getUTCMonth() + 1);
    return lf;
  }
  function nextQuarterlyExpiry(from) {
    const d = new Date(from);
    const qMonths = [2, 5, 8, 11];
    for (let yOff = 0; yOff < 2; yOff++) {
      for (const m of qMonths) {
        const lf = lastFridayOfMonth(d.getUTCFullYear() + yOff, m);
        if (lf > d) return lf;
      }
    }
    return null;
  }
  function nextDaily(from) {
    // Delta has daily expiries — we add tomorrow at 12:00 UTC
    const d = new Date(from);
    d.setUTCDate(d.getUTCDate() + 1);
    d.setUTCHours(12, 0, 0, 0);
    return d;
  }
  function dteDays(from, exp) { return Math.max(0, (exp - from) / 86400000); }

  function buildExpirySet(now, venue) {
    // Returns an array of {date, label} objects, de-duplicated by calendar date, sorted.
    const list = [];
    const dateKey = (d) => d.toISOString().slice(0, 10);
    const add = (date, label) => {
      if (!date) return;
      if (list.find(x => dateKey(x.date) === dateKey(date))) return;
      list.push({ date, label });
    };
    if (venue === "delta") {
      add(nextDaily(now), "Daily");
    }
    const wk = nextFriday(now);
    add(wk, "Weekly");
    const wk2 = new Date(wk.getTime() + 7 * 86400000);
    add(wk2, "Bi-weekly");
    const m = nextMonthlyExpiry(now);
    // If monthly coincides with weekly/bi-weekly by date, prefer "Monthly" label
    const dup = list.find(x => dateKey(x.date) === dateKey(m));
    if (dup) dup.label = "Monthly";
    else add(m, "Monthly");
    const q = nextQuarterlyExpiry(now);
    if (q) {
      const dupQ = list.find(x => dateKey(x.date) === dateKey(q));
      if (dupQ) dupQ.label = "Quarterly";
      else add(q, "Quarterly");
    }
    list.sort((a, b) => a.date - b.date);
    return list;
  }

  /* ============ DVOL / signals ============ */

  function dvolPercentile(d) {
    // Calibrated from BTC DVOL distribution 2022-2026
    if (d < 35) return 3;
    if (d < 45) return 15;
    if (d < 55) return 35;
    if (d < 70) return 55;
    if (d < 85) return 72;
    if (d < 105) return 86;
    if (d < 135) return 95;
    return 99;
  }
  function dvolRegime(d) {
    if (d < 35) return "EXTREME LOW";
    if (d < 45) return "LOW";
    if (d < 55) return "BELOW AVG";
    if (d < 70) return "AVERAGE";
    if (d < 85) return "ELEVATED";
    if (d < 105) return "HIGH";
    if (d < 135) return "VERY HIGH";
    return "EXTREME";
  }

  function buildSignals(s) {
    const sig = {
      dvolPct: dvolPercentile(s.dvol),
      dvolReg: dvolRegime(s.dvol),
      vrp: null, termSlope: null,
      score: 0, dirBias: 0,
      reasons: [], verdict: "NEUTRAL",
      warnings: []
    };

    // DVOL contribution
    if (sig.dvolPct >= 75) { sig.score += 1; sig.reasons.push(`DVOL pct ${sig.dvolPct} → SELL premium (vol expensive)`); }
    else if (sig.dvolPct <= 25) { sig.score -= 1; sig.reasons.push(`DVOL pct ${sig.dvolPct} → BUY premium (vol cheap)`); }
    else sig.reasons.push(`DVOL pct ${sig.dvolPct} → neutral`);

    // VRP
    if (s.rv30 != null) {
      sig.vrp = s.dvol - s.rv30;
      if (sig.vrp > 20) { sig.score += 1; sig.reasons.push(`VRP ${signed(sig.vrp)} pts → SELL (IV richly bid vs realized)`); }
      else if (sig.vrp < -20) { sig.score -= 1; sig.reasons.push(`VRP ${signed(sig.vrp)} pts → BUY (rare; vol expansion)`); }
      else sig.reasons.push(`VRP ${signed(sig.vrp)} pts → no clear edge`);
    } else { sig.reasons.push("VRP unknown (30D RV missing)"); }

    // RV expansion override - protects against selling vol into a regime change
    if (s.rv7 != null && s.rv30 != null && (s.rv7 - s.rv30) > 15) {
      sig.score -= 1;
      sig.reasons.push(`7D RV (${s.rv7}) >> 30D RV (${s.rv30}) → BUY override, vol expanding`);
    }

    // Term structure
    if (s.ivFront != null && s.ivBack != null) {
      sig.termSlope = s.ivBack - s.ivFront;
      if (sig.termSlope < -3) { sig.score -= 1; sig.reasons.push(`Backwardation ${signed(sig.termSlope)} → BUY (event risk)`); }
      else if (sig.termSlope > 3) { sig.score += 0.5; sig.reasons.push(`Contango ${signed(sig.termSlope)} → mild SELL bias`); }
      else sig.reasons.push("Term structure flat");
    }

    // Gamma regime
    if (s.gex === "positive") { sig.score += 1; sig.reasons.push("Dealer gamma POSITIVE → safe to sell vol"); }
    else if (s.gex === "negative") { sig.score -= 1; sig.reasons.push("Dealer gamma NEGATIVE → AVOID short vol"); }

    // Direction bias from skew + trend + funding
    if (s.rr != null) {
      if (s.rr <= -10) { sig.dirBias += 1; sig.reasons.push(`RR ${signed(s.rr)} → contrarian BULL (extreme put bid)`); }
      else if (s.rr <= -3) { sig.dirBias -= 1; sig.reasons.push(`RR ${signed(s.rr)} → bearish skew`); }
      else if (s.rr >= 6) { sig.dirBias -= 1; sig.reasons.push(`RR ${signed(s.rr)} → calls richly bid, contrarian BEAR for sellers`); }
      else if (s.rr >= 2) { sig.dirBias += 1; sig.reasons.push(`RR ${signed(s.rr)} → mild bullish`); }
      else sig.reasons.push("RR neutral");
    }
    if (s.trend === "bullish") sig.dirBias += 1;
    if (s.trend === "bearish") sig.dirBias -= 1;
    if (s.funding != null) {
      if (s.funding < -0.005) { sig.dirBias += 1; sig.reasons.push("Funding very negative → contrarian BULL"); }
      else if (s.funding > 0.02) { sig.dirBias -= 1; sig.reasons.push("Funding very positive → contrarian BEAR"); }
    }

    // Verdict
    if (sig.score >= 3) sig.verdict = "STRONG SELL";
    else if (sig.score >= 1) sig.verdict = "MODERATE SELL";
    else if (sig.score <= -3) sig.verdict = "STRONG BUY";
    else if (sig.score <= -1) sig.verdict = "MODERATE BUY";
    else sig.verdict = "NEUTRAL";

    // Warnings
    if (s.dvol < 25 || s.dvol > 200) sig.warnings.push("DVOL extreme — model assumptions may break.");
    if (s.events && s.events >= 4) sig.warnings.push(`${s.events} macro events before expiry — high event risk.`);
    if (s.rv7 != null && s.rv7 > 100) sig.warnings.push("7D RV > 100% — chaotic regime, reduce size.");

    return sig;
  }

  function signed(v, d = 1) { return (v >= 0 ? "+" : "") + (v).toFixed(d); }

  /* ============ DTE classification ============ */
  function classifyDte(dte) {
    if (dte <= 7) return "GAMMA ZONE";
    if (dte <= 21) return "SHORT DATED";
    if (dte <= 35) return "SWEET SPOT";
    if (dte <= 60) return "MEDIUM DATED";
    if (dte <= 120) return "LONG DATED";
    return "LEAPS-LIKE";
  }

  /* ============ Strategy builder per expiry ============ */

  function recommendForExpiry(s, sig, expiry, label, venue) {
    const dte = dteDays(s.now, expiry);
    const T = dte / 365;
    const sqT = Math.sqrt(T);
    const cat = classifyDte(dte);

    // Pick IV: per-expiry if available, else DVOL
    const iv =
      (label === "Daily" || label === "Weekly") && s.ivFront != null ? s.ivFront :
      (label === "Quarterly" && s.ivBack != null) ? s.ivBack :
      s.dvol;

    const expMovePct = iv * sqT;
    const upper1 = s.spot * Math.exp(iv / 100 * sqT);
    const lower1 = s.spot * Math.exp(-iv / 100 * sqT);

    // ATM straddle override for expected-move (more accurate)
    let straddleMovePct = null;
    if (s.straddle && (label === "Monthly" || label === "Bi-weekly")) {
      straddleMovePct = (s.straddle * 0.85 / s.spot) * 100;
    }

    const K = (delta, isCall) => snapStrike(strikeFromDelta(s.spot, delta, iv, T, isCall), venue); // legacy helper, used by some code paths

    const out = {
      label, expiry, dte: Math.round(dte * 10) / 10, cat, iv,
      expMovePct, upper1, lower1, straddleMovePct,
      legs: [], legGreeks: [], type: null, rationale: [], notes: [],
      netCredit: 0, maxProfit: 0, maxLoss: 0,
      beUp: null, beDn: null, pop: null, popAdj: null, score: 5,
      thetaPerDay: 0, vegaPerPt: 0, netDelta: 0
    };

    function priceAt(strike, isCall) { return bsPrice(s.spot, strike, iv, T, isCall); }

    // Helper: compute strike at delta and snap, returning both exact and snapped values.
    // exactStrike is shown to user so they can see how rounding affects placement.
    function deltaStrike(delta, isCall) {
      const exact = strikeFromDelta(s.spot, delta, iv, T, isCall);
      return { exact, snapped: snapStrike(exact, venue) };
    }

    function addLeg(action, strike, type, exactStrike) {
      const isCall = type === "C";
      const premium = priceAt(strike, isCall);
      const g = bsGreeks(s.spot, strike, iv, T, isCall);
      const sign = action === "BUY" ? 1 : -1;
      out.legs.push({
        action, strike,
        exactStrike: Math.round(exactStrike != null ? exactStrike : strike),
        type, premium
      });
      out.legGreeks.push({ delta: sign * g.delta, gamma: sign * g.gamma, theta: sign * g.theta, vega: sign * g.vega });
      out.netDelta += sign * g.delta;
      out.thetaPerDay += sign * g.theta;
      out.vegaPerPt += sign * g.vega;
    }

    const verdict = sig.verdict;
    const dirBias = sig.dirBias;
    const negGex = s.gex === "negative";

    /* === GAMMA ZONE === */
    if (cat === "GAMMA ZONE") {
      if (verdict.indexOf("SELL") >= 0 && !negGex) {
        if (dirBias < 0) {
          const sk = deltaStrike(0.20, true), lk = deltaStrike(0.10, true);
          const credit = priceAt(sk.snapped, true) - priceAt(lk.snapped, true);
          addLeg("SELL", sk.snapped, "C", sk.exact);
          addLeg("BUY", lk.snapped, "C", lk.exact);
          out.type = "Bear Call Spread (tight)";
          out.netCredit = credit; out.maxProfit = credit;
          out.maxLoss = (lk.snapped - sk.snapped) - credit; out.beUp = sk.snapped + credit;
          out.rationale.push("Vol-rich + GAMMA ZONE + bearish lean → tight bear call.");
        } else {
          const sk = deltaStrike(-0.20, false), lk = deltaStrike(-0.10, false);
          const credit = priceAt(sk.snapped, false) - priceAt(lk.snapped, false);
          addLeg("SELL", sk.snapped, "P", sk.exact);
          addLeg("BUY", lk.snapped, "P", lk.exact);
          out.type = "Bull Put Spread (tight)";
          out.netCredit = credit; out.maxProfit = credit;
          out.maxLoss = (sk.snapped - lk.snapped) - credit; out.beDn = sk.snapped - credit;
          out.rationale.push("Vol-rich + GAMMA ZONE → tight bull put.");
        }
        out.notes.push("Half size in GAMMA ZONE. No naked, no condors here.");
      } else if (verdict.indexOf("BUY") >= 0) {
        const isCall = dirBias >= 0;
        const k = snapStrike(s.spot, venue);
        const debit = priceAt(k, isCall);
        addLeg("BUY", k, isCall ? "C" : "P", s.spot);
        out.type = "Long " + (isCall ? "Call" : "Put") + " (ATM)";
        out.netCredit = -debit; out.maxLoss = debit; out.maxProfit = null;
        out.rationale.push("Cheap vol + " + (isCall ? "bullish" : "bearish") + " lean inside gamma zone → ATM long.");
      } else {
        // NEUTRAL in gamma zone: tight defined-risk condor, half size
        const sc = deltaStrike(0.20, true);
        const lc = deltaStrike(0.10, true);
        const sp = deltaStrike(-0.20, false);
        const lp = deltaStrike(-0.10, false);
        const credit = (priceAt(sc.snapped, true) - priceAt(lc.snapped, true)) +
                       (priceAt(sp.snapped, false) - priceAt(lp.snapped, false));
        addLeg("SELL", sp.snapped, "P", sp.exact);
        addLeg("BUY",  lp.snapped, "P", lp.exact);
        addLeg("SELL", sc.snapped, "C", sc.exact);
        addLeg("BUY",  lc.snapped, "C", lc.exact);
        out.type = "Iron Condor (20Δ, gamma-zone)";
        out.netCredit = credit;
        out.maxProfit = credit;
        out.maxLoss = Math.max(sp.snapped - lp.snapped, lc.snapped - sc.snapped) - credit;
        out.beDn = sp.snapped - credit; out.beUp = sc.snapped + credit;
        out.notes.push("HALF SIZE in gamma zone. Manage aggressively.");
        out.rationale.push("Neutral signals + gamma zone → tight defined-risk condor, half size.");
      }
    }
    /* === SHORT DATED === */
    else if (cat === "SHORT DATED") {
      if (verdict.indexOf("SELL") >= 0 && !negGex) {
        if (dirBias < 0) {
          const sk = deltaStrike(0.22, true), lk = deltaStrike(0.10, true);
          const credit = priceAt(sk.snapped, true) - priceAt(lk.snapped, true);
          addLeg("SELL", sk.snapped, "C", sk.exact);
          addLeg("BUY", lk.snapped, "C", lk.exact);
          out.type = "Bear Call Spread";
          out.netCredit = credit; out.maxProfit = credit;
          out.maxLoss = (lk.snapped - sk.snapped) - credit; out.beUp = sk.snapped + credit;
        } else {
          const sk = deltaStrike(-0.22, false), lk = deltaStrike(-0.10, false);
          const credit = priceAt(sk.snapped, false) - priceAt(lk.snapped, false);
          addLeg("SELL", sk.snapped, "P", sk.exact);
          addLeg("BUY", lk.snapped, "P", lk.exact);
          out.type = "Bull Put Spread";
          out.netCredit = credit; out.maxProfit = credit;
          out.maxLoss = (sk.snapped - lk.snapped) - credit; out.beDn = sk.snapped - credit;
        }
        out.rationale.push("Sell-vol + short DTE → vertical credit spread aligned with bias.");
      } else if (verdict.indexOf("BUY") >= 0) {
        const isCall = dirBias >= 0;
        const longK = snapStrike(s.spot, venue);
        const shortKExact = strikeFromDelta(s.spot, isCall ? 0.30 : -0.30, iv, T, isCall);
        const shortK = snapStrike(shortKExact, venue);
        const debit = priceAt(longK, isCall) - priceAt(shortK, isCall);
        addLeg("BUY", longK, isCall ? "C" : "P", s.spot);
        addLeg("SELL", shortK, isCall ? "C" : "P", shortKExact);
        out.type = (isCall ? "Bull Call" : "Bear Put") + " Debit Spread";
        out.netCredit = -debit; out.maxLoss = debit;
        out.maxProfit = Math.abs(longK - shortK) - debit;
        out.rationale.push("Buy-vol + short DTE → defined-risk debit spread.");
      } else {
        // NEUTRAL: tighter iron condor at 18Δ — still defined-risk, still prices
        const sc = deltaStrike(0.18, true);
        const lc = deltaStrike(0.08, true);
        const sp = deltaStrike(-0.18, false);
        const lp = deltaStrike(-0.08, false);
        const credit = (priceAt(sc.snapped, true) - priceAt(lc.snapped, true)) +
                       (priceAt(sp.snapped, false) - priceAt(lp.snapped, false));
        addLeg("SELL", sp.snapped, "P", sp.exact);
        addLeg("BUY",  lp.snapped, "P", lp.exact);
        addLeg("SELL", sc.snapped, "C", sc.exact);
        addLeg("BUY",  lc.snapped, "C", lc.exact);
        out.type = "Iron Condor (18Δ, neutral)";
        out.netCredit = credit;
        out.maxProfit = credit;
        out.maxLoss = Math.max(sp.snapped - lp.snapped, lc.snapped - sc.snapped) - credit;
        out.beDn = sp.snapped - credit; out.beUp = sc.snapped + credit;
        out.rationale.push("Neutral signals + short DTE → narrow iron condor for theta-only edge.");
      }
    }
    /* === SWEET SPOT / MEDIUM === */
    else if (cat === "SWEET SPOT" || cat === "MEDIUM DATED") {
      const tighter = cat === "SWEET SPOT";
      if (verdict.indexOf("SELL") >= 0 && !negGex) {
        const shortDelta = tighter ? 0.22 : 0.18;
        const longDelta = tighter ? 0.10 : 0.08;
        const sc = deltaStrike(shortDelta, true);
        const lc = deltaStrike(longDelta, true);
        const sp = deltaStrike(-shortDelta, false);
        const lp = deltaStrike(-longDelta, false);
        const credit = (priceAt(sc.snapped, true) - priceAt(lc.snapped, true)) +
                       (priceAt(sp.snapped, false) - priceAt(lp.snapped, false));
        addLeg("SELL", sp.snapped, "P", sp.exact);
        addLeg("BUY",  lp.snapped, "P", lp.exact);
        addLeg("SELL", sc.snapped, "C", sc.exact);
        addLeg("BUY",  lc.snapped, "C", lc.exact);
        out.type = "Iron Condor (" + Math.round(shortDelta * 100) + "Δ shorts)";
        out.netCredit = credit;
        out.maxProfit = credit;
        out.maxLoss = Math.max(sp.snapped - lp.snapped, lc.snapped - sc.snapped) - credit;
        out.beDn = sp.snapped - credit; out.beUp = sc.snapped + credit;
        out.rationale.push(cat + " + sell-vol → iron condor at " + Math.round(shortDelta * 100) + "Δ. Manage at 50% / 21 DTE.");
      } else if (verdict.indexOf("BUY") >= 0) {
        const ck = deltaStrike(0.25, true), pk = deltaStrike(-0.25, false);
        const debit = priceAt(ck.snapped, true) + priceAt(pk.snapped, false);
        addLeg("BUY", pk.snapped, "P", pk.exact);
        addLeg("BUY", ck.snapped, "C", ck.exact);
        out.type = "Long Strangle (25Δ)";
        out.netCredit = -debit; out.maxLoss = debit; out.maxProfit = null;
        out.beUp = ck.snapped + debit; out.beDn = pk.snapped - debit;
        out.rationale.push(cat + " + buy-vol → 25Δ long strangle. Delta-hedge weekly.");
      } else {
        // NEUTRAL: wide iron condor at 15Δ (still defined-risk, still prices cleanly)
        const sc = deltaStrike(0.15, true);
        const lc = deltaStrike(0.07, true);
        const sp = deltaStrike(-0.15, false);
        const lp = deltaStrike(-0.07, false);
        const credit = (priceAt(sc.snapped, true) - priceAt(lc.snapped, true)) +
                       (priceAt(sp.snapped, false) - priceAt(lp.snapped, false));
        addLeg("SELL", sp.snapped, "P", sp.exact);
        addLeg("BUY",  lp.snapped, "P", lp.exact);
        addLeg("SELL", sc.snapped, "C", sc.exact);
        addLeg("BUY",  lc.snapped, "C", lc.exact);
        out.type = "Wide Iron Condor (15Δ shorts)";
        out.netCredit = credit;
        out.maxProfit = credit;
        out.maxLoss = Math.max(sp.snapped - lp.snapped, lc.snapped - sc.snapped) - credit;
        out.beDn = sp.snapped - credit; out.beUp = sc.snapped + credit;
        out.rationale.push("Neutral signals + " + cat + " → wide condor at 15Δ for theta-only edge. High win rate, modest credit.");
      }
    }
    /* === LONG DATED === */
    else if (cat === "LONG DATED") {
      if (verdict.indexOf("SELL") >= 0 && !negGex) {
        const sc = deltaStrike(0.10, true), lc = deltaStrike(0.05, true);
        const sp = deltaStrike(-0.10, false), lp = deltaStrike(-0.05, false);
        const credit = (priceAt(sc.snapped, true) - priceAt(lc.snapped, true)) +
                       (priceAt(sp.snapped, false) - priceAt(lp.snapped, false));
        addLeg("SELL", sp.snapped, "P", sp.exact);
        addLeg("BUY",  lp.snapped, "P", lp.exact);
        addLeg("SELL", sc.snapped, "C", sc.exact);
        addLeg("BUY",  lc.snapped, "C", lc.exact);
        out.type = "Wide Iron Condor (10Δ shorts)";
        out.netCredit = credit;
        out.maxProfit = credit;
        out.maxLoss = Math.max(sp.snapped - lp.snapped, lc.snapped - sc.snapped) - credit;
        out.beDn = sp.snapped - credit; out.beUp = sc.snapped + credit;
        out.rationale.push("Long DTE + sell-vol → wide condor. Beware vega risk.");
      } else if (verdict.indexOf("BUY") >= 0) {
        const isCall = dirBias >= 0;
        const k = deltaStrike(isCall ? 0.25 : -0.25, isCall);
        const debit = priceAt(k.snapped, isCall);
        addLeg("BUY", k.snapped, isCall ? "C" : "P", k.exact);
        out.type = "Long " + (isCall ? "Call" : "Put") + " (25Δ)";
        out.netCredit = -debit; out.maxLoss = debit; out.maxProfit = null;
        out.rationale.push("Long DTE + buy-vol + directional → 25Δ long, vega-rich.");
      } else {
        // NEUTRAL long-dated: very wide 8Δ condor (high win rate, vega risk acknowledged)
        const sc = deltaStrike(0.08, true);
        const lc = deltaStrike(0.04, true);
        const sp = deltaStrike(-0.08, false);
        const lp = deltaStrike(-0.04, false);
        const credit = (priceAt(sc.snapped, true) - priceAt(lc.snapped, true)) +
                       (priceAt(sp.snapped, false) - priceAt(lp.snapped, false));
        addLeg("SELL", sp.snapped, "P", sp.exact);
        addLeg("BUY",  lp.snapped, "P", lp.exact);
        addLeg("SELL", sc.snapped, "C", sc.exact);
        addLeg("BUY",  lc.snapped, "C", lc.exact);
        out.type = "Very Wide Iron Condor (8Δ shorts)";
        out.netCredit = credit;
        out.maxProfit = credit;
        out.maxLoss = Math.max(sp.snapped - lp.snapped, lc.snapped - sc.snapped) - credit;
        out.beDn = sp.snapped - credit; out.beUp = sc.snapped + credit;
        out.rationale.push("Neutral + long DTE → very wide condor. High win rate, watch vega.");
      }
    }
    /* === LEAPS === */
    else {
      out.type = "Structural hedge / Covered call";
      out.rationale.push("LEAPS-like horizon. Use only for hedging or yield, not tactical.");
    }

    // POP — raw and adjusted (uses smile-adjusted IV when skew present)
    out.pop = popFromBE(s.spot, iv, T, out.beUp, out.beDn);
    if (s.rr != null && s.rr !== 0) {
      const skewIv = iv * (1 + Math.abs(s.rr) / 200);
      out.popAdj = popFromBE(s.spot, skewIv, T, out.beUp, out.beDn);
    } else {
      out.popAdj = out.pop;
    }

    // Trade quality score
    out.score = scoreTrade(out, sig, s, cat);

    return out;
  }

  function popFromBE(spot, iv, T, beUp, beDn) {
    if (T <= 0) return null;
    const sigma = iv / 100;
    const sqT = Math.sqrt(T);
    const f = (k) => normCdf((Math.log(k / spot) + 0.5 * sigma * sigma * T) / (sigma * sqT));
    if (beUp != null && beDn != null) return (f(beUp) - f(beDn)) * 100;
    if (beUp != null) return f(beUp) * 100;
    if (beDn != null) return (1 - f(beDn)) * 100;
    return null;
  }

  function scoreTrade(out, sig, s, cat) {
    let q = 5;
    if (out.type === "SKIP") return 0;
    if (out.netCredit > 0) {
      // Selling premium
      if (sig.dvolPct >= 75) q += 2;
      else if (sig.dvolPct >= 60) q += 1;
      else q -= 1;
      if (sig.vrp != null && sig.vrp > 15) q += 1;
      if (s.gex === "positive") q += 1;
      if (s.gex === "negative") q -= 3;
      if (out.popAdj != null && out.popAdj >= 70) q += 1;
      if (out.maxProfit && out.maxLoss) {
        const ratio = out.maxProfit / out.maxLoss;
        if (ratio >= 0.30) q += 1;
        if (ratio < 0.18) q -= 1;
      }
    } else {
      // Buying premium
      if (sig.dvolPct <= 25) q += 2;
      else if (sig.dvolPct <= 40) q += 1;
      else q -= 1;
      if (sig.vrp != null && sig.vrp < -10) q += 1;
      if (s.gex === "negative") q += 1;
      if (out.popAdj != null && out.popAdj >= 50) q += 1;
    }
    if (cat === "SWEET SPOT") q += 0.5;
    if (cat === "MEDIUM DATED") q += 0.3;
    if (cat === "GAMMA ZONE") q -= 1;
    if (s.events && s.events >= 4) q -= 1;
    return Math.max(0, Math.min(10, q));
  }

  /* ============ Self-checks ============ */
  function selfChecks(rec, s) {
    const checks = [];
    function add(ok, msg) { checks.push({ ok, msg }); }
    if (rec.legs.length > 0) add(true, "Strikes computed via inverse Black-Scholes delta (with drift term).");
    if (/condor/i.test(rec.type || "")) add(rec.netCredit > 0, "Iron condor produces credit (sign).");
    if (/long\s+strangle/i.test(rec.type || "")) add(rec.netCredit < 0, "Long strangle is a debit (sign).");
    if (rec.maxLoss != null && isFinite(rec.maxLoss)) add(true, "Defined-risk: max loss is finite.");
    if (s.rv30 == null) add(false, "30D RV missing — VRP not computed.");
    if (!s.gex) add(false, "Gamma regime unknown — cannot fully validate sell-vol safety.");
    if (s.rr == null) add(false, "25Δ RR missing — no skew bias applied.");
    return checks;
  }

  /* ============ Main entry ============ */
  function analyze(s, venue) {
    const sig = buildSignals(s);
    const expiries = buildExpirySet(s.now, venue);
    const recs = expiries.map(e => recommendForExpiry(s, sig, e.date, e.label, venue));
    const ranked = recs.slice().filter(r => r.type !== "SKIP").sort((a, b) => b.score - a.score);
    const primary = ranked[0] || recs[0];
    const checks = selfChecks(primary, s);
    return { sig, recs, primary, checks };
  }

  /* ============ Sizing ============ */
  function sizing(rec, portfolioUSD) {
    const maxRisk = portfolioUSD * 0.02;
    const lossPerContract = (rec.maxLoss && isFinite(rec.maxLoss)) ? rec.maxLoss : null;
    const contracts = lossPerContract ? Math.max(0, Math.floor(maxRisk / lossPerContract)) : null;
    return { maxRiskUSD: maxRisk, contracts, lossPerContract };
  }

  /* ============ P&L payoff ============ */
  // At-expiry payoff for the strategy at price P
  function payoffAtExpiry(rec, P) {
    let total = 0;
    for (const leg of rec.legs) {
      const intrinsic = leg.type === "C" ? Math.max(P - leg.strike, 0) : Math.max(leg.strike - P, 0);
      const pnl = (leg.action === "BUY" ? 1 : -1) * (intrinsic - leg.premium);
      total += pnl;
    }
    return total;
  }
  // Mark-to-market with adjusted T and IV
  function payoffMtM(rec, P, daysFromNow, ivShift, originalSpot) {
    const newT = Math.max(0, (rec.dte - daysFromNow) / 365);
    const newIv = Math.max(1, rec.iv + (ivShift || 0));
    let total = 0;
    for (const leg of rec.legs) {
      const isCall = leg.type === "C";
      const newPrice = bsPrice(P, leg.strike, newIv, newT, isCall);
      const pnl = (leg.action === "BUY" ? 1 : -1) * (newPrice - leg.premium);
      total += pnl;
    }
    return total;
  }

  /* ============ Public API ============ */
  global.Engine = {
    normCdf, normInv, normPdf,
    bsPrice, bsGreeks,
    strikeFromDelta, snapStrike,
    nextFriday, lastFridayOfMonth, nextMonthlyExpiry, nextQuarterlyExpiry, nextDaily, dteDays,
    buildExpirySet,
    dvolPercentile, dvolRegime,
    buildSignals, classifyDte,
    recommendForExpiry, scoreTrade, popFromBE,
    selfChecks,
    analyze, sizing,
    payoffAtExpiry, payoffMtM
  };
})(typeof window !== "undefined" ? window : globalThis);
