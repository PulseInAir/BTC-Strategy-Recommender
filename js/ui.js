/* CryptOptions · ui.js
 * Pure renderers for hero card, comparison table, calculation steps, journal.
 */
(function(global) {
  "use strict";

  const fmt = {
    $: v => (v == null || isNaN(v)) ? "—" : "$" + Math.round(v).toLocaleString(),
    $2: v => (v == null || isNaN(v)) ? "—" : "$" + (Math.round(v * 100) / 100).toLocaleString(undefined, { minimumFractionDigits: 2 }),
    pct: (v, d = 1) => (v == null || isNaN(v)) ? "—" : v.toFixed(d) + "%",
    n: (v, d = 2) => (v == null || isNaN(v)) ? "—" : v.toFixed(d),
    signed: (v, d = 1) => (v == null || isNaN(v)) ? "—" : (v >= 0 ? "+" : "") + v.toFixed(d),
    date: d => d instanceof Date ? d.toISOString().slice(0, 10) : (d || "—")
  };

  function ratingFromScore(s) {
    if (s >= 8.5) return { label: "EXCELLENT", cls: "score-excellent" };
    if (s >= 7) return { label: "GOOD", cls: "score-good" };
    if (s >= 5.5) return { label: "FAIR", cls: "score-fair" };
    if (s >= 4) return { label: "POOR", cls: "score-poor" };
    return { label: "SKIP", cls: "score-poor" };
  }

  function ccyConvert(usd, ccy, inrRate) {
    if (ccy === "USD") return fmt.$(usd);
    if (ccy === "INR") return "₹" + Math.round(usd * inrRate).toLocaleString();
    if (ccy === "BTC") return "₿" + (usd / (window.AppState?.spot || 100000)).toFixed(5);
    return fmt.$(usd);
  }

  /* ============ Hero trade card ============ */
  function renderHero(primary, sig, s, opts = {}) {
    const ccy = opts.ccy || "USD";
    const rating = ratingFromScore(primary.score);
    const verdictTag = sig.verdict.includes("SELL") ? "sell" : sig.verdict.includes("BUY") ? "buy" : "";
    const netLabel = primary.netCredit > 0 ? "CREDIT" : "DEBIT";
    const netVal = ccyConvert(Math.abs(primary.netCredit), ccy, s.inr || 85);
    const netClass = primary.netCredit > 0 ? "pos" : "neg";

    // Plain-English action line
    const actionLine = primary.legs.length === 0
      ? "No actionable trade for this expiry."
      : (primary.netCredit > 0
          ? `Sell premium for <b>${netVal}</b> credit. Profit if BTC stays ${primary.beDn != null && primary.beUp != null ? `between ${UI.fmt.$(primary.beDn)} and ${UI.fmt.$(primary.beUp)}` : primary.beUp != null ? `below ${UI.fmt.$(primary.beUp)}` : `above ${UI.fmt.$(primary.beDn)}`}.`
          : `Pay <b>${netVal}</b> debit. Profit if BTC moves ${primary.beUp != null ? `above ${UI.fmt.$(primary.beUp)}` : ''}${primary.beDn != null ? ` or below ${UI.fmt.$(primary.beDn)}` : ''}.`);

    let html = `
      <div class="trade-card">
        <div class="tag-row">
          <span class="tag gold">★ Recommended</span>
          <span class="tag">${primary.label} · ${fmt.date(primary.expiry)} · ${Math.round(primary.dte)}d</span>
          <span class="tag ${verdictTag}">${sig.verdict}</span>
          <span class="tag ${rating.cls}">${rating.label} ${primary.score.toFixed(1)}/10</span>
        </div>
        <h2>${primary.type}</h2>
        <p class="thesis-clean">${actionLine}</p>

        <div class="metric-grid">
          <div class="metric glow-metric">
            <div class="lbl">Net</div>
            <div class="val ${netClass}">${netLabel}</div>
            <div class="val ${netClass}" style="font-size:14px;margin-top:2px;">${netVal}</div>
          </div>
          <div class="metric">
            <div class="lbl">Max profit</div>
            <div class="val pos">${primary.maxProfit == null ? "uncapped" : ccyConvert(primary.maxProfit, ccy, s.inr || 85)}</div>
          </div>
          <div class="metric">
            <div class="lbl">Max loss</div>
            <div class="val neg">${primary.maxLoss == null ? "uncapped" : ccyConvert(primary.maxLoss, ccy, s.inr || 85)}</div>
          </div>
          <div class="metric">
            <div class="lbl">Win prob.</div>
            <div class="val">${primary.popAdj != null ? fmt.pct(primary.popAdj, 0) : "—"}</div>
          </div>
        </div>

        ${primary.legs.length ? `
        <details class="hero-acc">
          <summary>📋 Trade legs <span class="muted">(${primary.legs.length} contracts)</span></summary>
          <table class="legs-table">
            <thead><tr><th>#</th><th>Action</th><th>Strike</th><th>Type</th><th>Premium</th></tr></thead>
            <tbody>
              ${primary.legs.map((l, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td><span class="chip ${l.action === 'SELL' ? 'sell' : 'buy'}">${l.action}</span></td>
                  <td><b>${fmt.$(l.strike)}</b><span class="strike-snap"> · exact ${fmt.$(l.exactStrike)}</span></td>
                  <td>${l.type === "C" ? "Call" : "Put"}</td>
                  <td>${ccyConvert(l.premium, ccy, s.inr || 85)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </details>` : ""}

        <details class="hero-acc">
          <summary>💰 Sizing &amp; exits</summary>
          <div class="exit-grid">
            ${(() => {
              const sz = Engine.sizing(primary, s.pv);
              const tpDate = new Date(primary.expiry.getTime() - 21 * 86400000);
              return `
                <div class="exit-item"><div class="lbl">Risk budget (2% of PV)</div><div class="val">${ccyConvert(sz.maxRiskUSD, ccy, s.inr || 85)}</div></div>
                <div class="exit-item"><div class="lbl">Recommended size</div><div class="val">${sz.contracts == null ? "go small" : sz.contracts + " contracts"}</div></div>
                <div class="exit-item"><div class="lbl">Profit target</div><div class="val">Close at 50% of max ${primary.netCredit > 0 ? 'credit' : 'debit'}</div></div>
                <div class="exit-item"><div class="lbl">Time stop</div><div class="val">${fmt.date(tpDate)} (21 DTE)</div></div>
                <div class="exit-item"><div class="lbl">Hard stop</div><div class="val">${primary.netCredit > 0 ? 'Loss = 2× initial credit' : '−50% of debit paid'}</div></div>
                <div class="exit-item"><div class="lbl">Adjust if</div><div class="val">Short-leg delta breaches 0.30</div></div>
              `;
            })()}
          </div>
        </details>

        <details class="hero-acc">
          <summary>📊 Trade details</summary>
          <div class="kv-clean">
            <div><span class="muted">DTE</span><b>${Math.round(primary.dte)} days</b></div>
            <div><span class="muted">IV used</span><b>${fmt.pct(primary.iv, 1)}</b></div>
            <div><span class="muted">1σ to expiry</span><b>±${fmt.pct(primary.expMovePct, 1)}</b></div>
            <div><span class="muted">Net theta / day</span><b class="${primary.thetaPerDay >= 0 ? 'pos' : 'neg'}">${fmt.signed(primary.thetaPerDay, 2)}</b></div>
            ${primary.beUp != null ? `<div><span class="muted">Breakeven up</span><b>${fmt.$(primary.beUp)}</b></div>` : ''}
            ${primary.beDn != null ? `<div><span class="muted">Breakeven down</span><b>${fmt.$(primary.beDn)}</b></div>` : ''}
            <div><span class="muted">POP raw</span><b>${primary.pop != null ? fmt.pct(primary.pop, 0) : '—'}</b></div>
            <div><span class="muted">POP skew-adj.</span><b>${primary.popAdj != null ? fmt.pct(primary.popAdj, 0) : '—'}</b></div>
          </div>
        </details>

        <details class="hero-acc">
          <summary>🧠 Why this trade</summary>
          <p class="thesis-text">${primary.rationale.join(" ")}</p>
          <ul class="reasons-list">
            ${sig.reasons.map(r => `<li>${r}</li>`).join("")}
          </ul>
        </details>

        ${sig.warnings.length || primary.notes.length ? `
        <details class="hero-acc warn-acc" open>
          <summary>⚠ Heads up</summary>
          <ul class="warn-bullets">
            ${sig.warnings.map(w => `<li>${w}</li>`).join("")}
            ${primary.notes.map(n => `<li>${n}</li>`).join("")}
          </ul>
        </details>` : ""}

        <details class="hero-acc">
          <summary>✓ Self-check</summary>
          <ul class="checklist">
            ${Engine.selfChecks(primary, s).map(c =>
              `<li><input type="checkbox" ${c.ok ? "checked" : ""} disabled /> ${c.msg}</li>`
            ).join("")}
          </ul>
        </details>
      </div>
    `;
    return html;
  }

  /* ============ Comparison table ============ */
  function renderComparison(recs, primary, ccy, inrRate) {
    return `
      <table class="cmp-table">
        <thead>
          <tr><th>Expiry</th><th>Date</th><th>DTE</th><th>Cat</th><th>Strategy</th><th>Net</th><th>POP</th><th>Score</th></tr>
        </thead>
        <tbody>
          ${recs.map(r => {
            const isWin = r === primary;
            const netHtml = r.netCredit > 0
              ? `<span class="pos">+${ccyConvert(r.netCredit, ccy, inrRate)}</span>`
              : r.netCredit < 0
                ? `<span class="neg">${ccyConvert(r.netCredit, ccy, inrRate)}</span>`
                : "—";
            return `
              <tr class="${isWin ? 'is-winner' : ''}">
                <td>${isWin ? '★ ' : ''}<b>${r.label}</b></td>
                <td>${fmt.date(r.expiry)}</td>
                <td>${Math.round(r.dte)}</td>
                <td>${r.cat}</td>
                <td>${r.type}</td>
                <td>${netHtml}</td>
                <td>${r.popAdj != null ? fmt.pct(r.popAdj, 0) : "—"}</td>
                <td>${fmt.n(r.score, 1)}</td>
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    `;
  }

  function ccyConvertLocal(usd, ccy, inrRate) {
    return ccyConvert(usd, ccy, inrRate);
  }

  /* ============ Calculation steps ============ */
  function renderSteps(primary, sig, s) {
    const sigma = primary.iv / 100;
    const T = primary.dte / 365;
    const sqT = Math.sqrt(T).toFixed(4);
    let html = `
      <h4>1 · Inputs used</h4>
      <pre>spot       = $${s.spot}
DVOL        = ${s.dvol}
IV used     = ${primary.iv}% (${primary.label === 'Daily' || primary.label === 'Weekly' ? 'front IV' : primary.label === 'Quarterly' ? 'back IV' : 'DVOL'})
DTE         = ${primary.dte} days
T (years)   = ${T.toFixed(4)}
√T          = ${sqT}
30D RV      = ${s.rv30 ?? '—'}%
25Δ RR      = ${s.rr ?? '—'}
Gamma regime= ${s.gex || 'unknown'}</pre>

      <h4>2 · Expected move (1σ to expiry)</h4>
      <pre>EM% = IV × √T = ${primary.iv} × ${sqT} = ${primary.expMovePct.toFixed(2)}%
Upper 1σ    = spot × exp(IV × √T) = $${Math.round(primary.upper1)}
Lower 1σ    = spot × exp(-IV × √T) = $${Math.round(primary.lower1)}</pre>

      <h4>3 · DVOL signal</h4>
      <pre>DVOL = ${s.dvol} → percentile ${sig.dvolPct} → regime ${sig.dvolReg}
${sig.vrp != null ? `VRP = DVOL − 30D RV = ${s.dvol} − ${s.rv30} = ${sig.vrp.toFixed(1)} pts` : 'VRP not computed'}
${sig.termSlope != null ? `Term slope = ${sig.termSlope.toFixed(1)} pts (back − front)` : ''}
Score = ${sig.score} → verdict = ${sig.verdict}
Direction bias = ${sig.dirBias > 0 ? 'bullish' : sig.dirBias < 0 ? 'bearish' : 'neutral'}</pre>

      <h4>4 · Strike selection (inverse Black-Scholes delta)</h4>
      <pre>K = S × exp( -N⁻¹(Δ) × σ × √T  +  0.5 × σ² × T )
where σ = IV/100 = ${sigma.toFixed(4)}
${primary.legs.map(l => `${l.action} ${l.type === 'C' ? 'Call' : 'Put'} → exact $${Math.round(l.exactStrike)} → snapped $${l.strike}`).join("\n")}</pre>

      <h4>5 · Premium (Black-Scholes, r=q=0)</h4>
      <pre>${primary.legs.map(l =>
        `${l.action} ${l.type === 'C' ? 'C' : 'P'} ${l.strike} → premium ≈ $${l.premium.toFixed(2)} (model est. ±15%)`
      ).join("\n")}
Net ${primary.netCredit > 0 ? 'CREDIT' : 'DEBIT'} = $${Math.abs(primary.netCredit).toFixed(2)}</pre>

      <h4>6 · Probability of profit</h4>
      <pre>POP raw      = ${primary.pop != null ? primary.pop.toFixed(1) + '%' : '—'}
POP adjusted = ${primary.popAdj != null ? primary.popAdj.toFixed(1) + '%' : '—'}    (skew-adjusted if RR available)</pre>

      <h4>7 · Trade Quality Score breakdown (out of 10)</h4>
      <pre>${primary.score.toFixed(2)}/10 → ${ratingFromScore(primary.score).label}
weights: DVOL 20% · VRP 15% · POP 15% · R:R 10% · DTE 10% · Gamma 10% · Term 5% · Skew 5% · Events 5% · Liquidity 5%</pre>
    `;
    return html;
  }

  /* ============ Journal ============ */
  const Journal = {
    KEY: "cryptoptions.journal.v1",

    load() {
      try { return JSON.parse(localStorage.getItem(this.KEY)) || []; }
      catch { return []; }
    },
    save(list) { localStorage.setItem(this.KEY, JSON.stringify(list)); },
    add(entry) {
      const list = this.load();
      list.push(entry);
      this.save(list);
    },
    update(id, patch) {
      const list = this.load();
      const i = list.findIndex(x => x.id === id);
      if (i >= 0) {
        list[i] = Object.assign({}, list[i], patch);
        this.save(list);
      }
    },
    remove(id) {
      const list = this.load().filter(x => x.id !== id);
      this.save(list);
    },
    stats() {
      const list = this.load().filter(x => x.pnl != null);
      if (!list.length) return { count: 0 };
      const wins = list.filter(x => x.pnl > 0).length;
      const total = list.reduce((a, b) => a + b.pnl, 0);
      const winRate = (wins / list.length) * 100;
      const avgScore = list.reduce((a, b) => a + (b.score || 0), 0) / list.length;
      const avgPnl = total / list.length;
      // Score-vs-outcome calibration: do high-score trades actually win more?
      const high = list.filter(x => (x.score || 0) >= 7);
      const low = list.filter(x => (x.score || 0) < 7);
      const highWinRate = high.length ? (high.filter(x => x.pnl > 0).length / high.length) * 100 : null;
      const lowWinRate = low.length ? (low.filter(x => x.pnl > 0).length / low.length) * 100 : null;
      return { count: list.length, wins, winRate, total, avgScore, avgPnl, highWinRate, lowWinRate };
    }
  };

  function renderJournal(ccy, inrRate) {
    const list = Journal.load().slice().reverse();
    const stats = Journal.stats();

    let head = "";
    if (stats.count > 0) {
      head = `
        <div class="journal-stats">
          <div class="stat"><div class="lbl">Trades w/ P&amp;L</div><div class="val">${stats.count}</div></div>
          <div class="stat"><div class="lbl">Win rate</div><div class="val ${stats.winRate >= 50 ? 'pos' : 'neg'}">${stats.winRate.toFixed(0)}%</div></div>
          <div class="stat"><div class="lbl">Cumulative P&amp;L</div><div class="val ${stats.total >= 0 ? 'pos' : 'neg'}">${ccyConvert(stats.total, ccy, inrRate)}</div></div>
          <div class="stat"><div class="lbl">Avg score</div><div class="val">${stats.avgScore.toFixed(1)}</div></div>
          ${stats.highWinRate != null && stats.lowWinRate != null ? `
            <div class="stat"><div class="lbl">High-score wins</div><div class="val pos">${stats.highWinRate.toFixed(0)}%</div></div>
            <div class="stat"><div class="lbl">Low-score wins</div><div class="val">${stats.lowWinRate.toFixed(0)}%</div></div>
          ` : ""}
        </div>
      `;
    }

    if (!list.length) return head + `<p class="muted" style="padding:14px;">No saved trades yet. Generate a recommendation to start journaling.</p>`;

    const rows = list.map(e => {
      const cls = e.pnl == null ? "" : e.pnl > 0 ? "win" : "loss";
      return `
        <div class="journal-row ${cls}" data-id="${e.id}">
          <div class="date">${fmt.date(new Date(e.savedAt))}<br/><small class="muted">${e.expiryLabel || ''}</small></div>
          <div>
            <div class="strat">${e.strategy}</div>
            <small class="muted">DTE ${e.dte} · score ${e.score?.toFixed(1) || '—'} · ${e.netCredit > 0 ? 'CREDIT' : 'DEBIT'} ${ccyConvert(Math.abs(e.netCredit), ccy, inrRate)}</small>
          </div>
          <div class="pnl">
            <input type="number" placeholder="P&amp;L" value="${e.pnl ?? ''}" data-act="setpnl" />
            <button class="btn ghost sm" data-act="del">×</button>
          </div>
        </div>
      `;
    }).join("");

    return head + rows;
  }

  global.UI = { fmt, renderHero, renderComparison, renderSteps, renderJournal, Journal, ratingFromScore, ccyConvert };
})(typeof window !== "undefined" ? window : globalThis);
