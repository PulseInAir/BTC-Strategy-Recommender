/* CryptOptions · app.js
 * Wires inputs, state, theme, venue, currency, journal, chart, post-expiry.
 */
(function() {
  "use strict";

  const STATE_KEY = "cryptoptions.state.v1";

  const App = {
    venue: "delta",
    ccy: "USD",
    inputs: {},
    spot: null,
    lastResult: null,

    init() {
      this.bindTheme();
      this.bindVenue();
      this.bindCcy();
      this.bindAccordions();
      this.bindGenerate();
      this.bindAutoFetch();
      this.bindLoadYesterday();
      this.bindTooltips();
      this.bindChartControls();
      this.bindJournalEvents();
      this.populateDate();
      this.maybeShowPostExpiry();
      this.refreshJournal();
      this.restoreLast();
    },

    /* ---------- Theme ---------- */
    bindTheme() {
      const saved = localStorage.getItem("cryptoptions.theme") || "dark";
      document.documentElement.dataset.theme = saved;
      document.getElementById("themeToggle").addEventListener("click", () => {
        const cur = document.documentElement.dataset.theme;
        const next = cur === "dark" ? "light" : "dark";
        document.documentElement.dataset.theme = next;
        localStorage.setItem("cryptoptions.theme", next);
        if (this.lastResult) this.renderResult(this.lastResult);
      });
    },

    /* ---------- Venue toggle ---------- */
    bindVenue() {
      const saved = localStorage.getItem("cryptoptions.venue") || "delta";
      this.venue = saved;
      document.querySelectorAll("[data-venue]").forEach(b => {
        b.classList.toggle("active", b.dataset.venue === saved);
        b.addEventListener("click", () => {
          this.venue = b.dataset.venue;
          localStorage.setItem("cryptoptions.venue", this.venue);
          document.querySelectorAll("[data-venue]").forEach(x => x.classList.toggle("active", x === b));
          if (this.lastResult) this.regenerate();
        });
      });
    },

    /* ---------- Currency ---------- */
    bindCcy() {
      const saved = localStorage.getItem("cryptoptions.ccy") || "USD";
      this.ccy = saved;
      document.querySelectorAll("[data-ccy]").forEach(b => {
        b.classList.toggle("active", b.dataset.ccy === saved);
        b.addEventListener("click", () => {
          this.ccy = b.dataset.ccy;
          localStorage.setItem("cryptoptions.ccy", this.ccy);
          document.querySelectorAll("[data-ccy]").forEach(x => x.classList.toggle("active", x === b));
          if (this.lastResult) this.renderResult(this.lastResult);
        });
      });
    },

    /* ---------- Accordions auto-collapse ---------- */
    bindAccordions() {
      // No-op: native <details> handles it. We keep first open by HTML.
    },

    /* ---------- Date ---------- */
    populateDate() {
      const today = new Date();
      const yyyy = today.getUTCFullYear();
      const mm = String(today.getUTCMonth() + 1).padStart(2, "0");
      const dd = String(today.getUTCDate()).padStart(2, "0");
      document.getElementById("i_date").value = `${yyyy}-${mm}-${dd}`;
    },

    /* ---------- Read inputs ---------- */
    readInputs() {
      const num = id => {
        const v = document.getElementById(id).value.trim();
        return v === "" ? null : Number(v);
      };
      const txt = id => document.getElementById(id).value.trim() || null;
      const dateStr = document.getElementById("i_date").value;
      const inrRate = num("i_inr") || 85;
      Fetchers.FX.set(inrRate);
      return {
        now: dateStr ? new Date(dateStr + "T00:00:00Z") : new Date(),
        spot: num("i_spot"),
        dvol: num("i_dvol"),
        product: txt("i_product") || "linear",
        pv: num("i_pv"),
        inr: inrRate,
        rv7: num("i_rv7"), rv30: num("i_rv30"), rv90: num("i_rv90"),
        ivFront: num("i_ivf"), ivBack: num("i_ivb"),
        straddle: num("i_straddle"),
        rr: num("i_rr"),
        funding: num("i_funding"),
        callOi: num("i_calloi"), putOi: num("i_putoi"),
        mp: num("i_mp"),
        gex: txt("i_gex"),
        trend: txt("i_trend") || "sideways",
        events: num("i_events") ?? 0,
        supp: num("i_supp"), res: num("i_res")
      };
    },

    /* ---------- Validate ---------- */
    validate(s) {
      const required = [
        ["i_date", s.now],
        ["i_spot", s.spot],
        ["i_dvol", s.dvol],
        ["i_pv", s.pv]
      ];
      let firstInvalid = null;
      required.forEach(([id, val]) => {
        const f = document.getElementById(id).closest(".field");
        if (val == null || (typeof val === "number" && isNaN(val))) {
          f.classList.add("invalid");
          if (!firstInvalid) firstInvalid = id;
        } else f.classList.remove("invalid");
      });
      // Q22 enforcement: if recommended fields are blank and not auto-filled, require them
      const recRequired = ["i_rv7", "i_rv30", "i_rv90", "i_ivf", "i_ivb", "i_rr", "i_funding", "i_mp", "i_gex"];
      const missingRec = [];
      recRequired.forEach(id => {
        const el = document.getElementById(id);
        const f = el.closest(".field");
        if (!el.value.trim()) {
          missingRec.push(id);
          f.classList.add("invalid");
          if (!firstInvalid) firstInvalid = id;
        } else f.classList.remove("invalid");
      });
      const warn = document.getElementById("inputWarn");
      if (firstInvalid) {
        const fieldEl = document.getElementById(firstInvalid);
        const sectionEl = fieldEl.closest("details.acc");
        if (sectionEl && !sectionEl.open) sectionEl.open = true;
        fieldEl.scrollIntoView({ behavior: "smooth", block: "center" });
        warn.hidden = false;
        warn.classList.remove("ok"); warn.classList.add("danger");
        warn.textContent = "Fill all highlighted fields before generating. Tip: hit Auto-fetch to populate volatility data automatically.";
        return false;
      }
      warn.hidden = true;
      return true;
    },

    /* ---------- Generate ---------- */
    bindGenerate() {
      document.getElementById("btnGenerate").addEventListener("click", () => {
        const s = this.readInputs();
        if (!this.validate(s)) return;
        this.runAnalysis(s);
      });
    },

    runAnalysis(s) {
      this.inputs = s;
      this.spot = s.spot;
      window.AppState = { spot: s.spot };
      const result = Engine.analyze(s, this.venue);
      this.lastResult = result;
      this.selectedExpiryIdx = result.recs.indexOf(result.primary); // engine's pick
      this.renderResult(result);
      this.persistState(s);
      this.updateChecklist(s, result);
      // Auto-journal
      this.journalEntry(result);
    },

    regenerate() {
      const s = this.readInputs();
      this.runAnalysis(s);
    },

    /* ---------- Daily checklist auto-tick ---------- */
    updateChecklist(s, result) {
      const rules = {
        // 1. DVOL + spot present (with sane values)
        data: () => s.dvol != null && s.spot != null && s.dvol > 0 && s.spot > 0,
        // 2. RV pulled (at least 7D and 30D)
        rv: () => s.rv7 != null && s.rv30 != null,
        // 3. 25Δ RR populated
        skew: () => s.rr != null,
        // 4. Gamma regime selected
        gex: () => !!s.gex,
        // 5. Events count entered (0 is a valid answer; we just need a non-null number)
        events: () => s.events != null && !isNaN(s.events),
        // 6. Sizing computed = portfolio value AND finite max loss
        size: () => {
          if (!s.pv || s.pv <= 0) return false;
          const r = result?.primary;
          return !!r && r.maxLoss != null && isFinite(r.maxLoss);
        },
        // 7. Exits known = primary trade exists with breakeven
        exits: () => {
          const r = result?.primary;
          if (!r || !r.legs.length) return false;
          return r.beUp != null || r.beDn != null;
        }
      };

      let done = 0, total = 0;
      const items = document.querySelectorAll("#dailyChecklist li[data-check]");
      items.forEach(li => {
        const key = li.dataset.check;
        const cb = li.querySelector("input[type=checkbox]");
        if (!rules[key]) return;
        total++;
        const ok = !!rules[key]();
        cb.checked = ok;
        li.classList.toggle("checked", ok);
        if (ok) done++;
      });
      const prog = document.getElementById("checklistProgress");
      if (prog) {
        prog.textContent = `(${done}/${total})`;
        prog.style.color = done === total ? "var(--good)" : "var(--muted)";
      }
    },

    /* ---------- Auto-fetch ---------- */
    bindAutoFetch() {
      document.getElementById("btnAutoFetch").addEventListener("click", async () => {
        const status = document.getElementById("autoStatus");
        status.hidden = false;
        status.className = "autostatus info";
        status.textContent = "Fetching from Deribit public API…";
        try {
          const res = await Fetchers.autoFetch(this.venue);
          const fillIfBlank = (id, val) => {
            const el = document.getElementById(id);
            if (val != null && el.value.trim() === "") {
              el.value = (typeof val === "number") ? Math.round(val * 100) / 100 : val;
              el.closest(".field").classList.add("autofilled");
            }
          };
          fillIfBlank("i_spot", res.data.spot);
          fillIfBlank("i_dvol", res.data.dvol);
          fillIfBlank("i_ivf", res.data.ivFront);
          fillIfBlank("i_ivb", res.data.ivBack);
          fillIfBlank("i_rr", res.data.rr);
          fillIfBlank("i_rv7", res.data.rv7);
          fillIfBlank("i_rv30", res.data.rv30);
          fillIfBlank("i_rv90", res.data.rv90);
          fillIfBlank("i_funding", res.data.funding);
          fillIfBlank("i_calloi", res.data.callOiM);
          fillIfBlank("i_putoi", res.data.putOiM);
          fillIfBlank("i_mp", res.data.mp);
          // gamma regime: select element, fill only if blank
          const gexEl = document.getElementById("i_gex");
          if (res.data.gex && !gexEl.value) {
            gexEl.value = res.data.gex;
            gexEl.closest(".field").classList.add("autofilled");
            if (res.data.gexNotes) gexEl.closest(".field").querySelector(".hint, .gex-note")?.remove();
            const note = document.createElement("div");
            note.className = "hint gex-note";
            note.style.color = "var(--accent-2)";
            note.textContent = res.data.gexNotes;
            gexEl.closest(".field").appendChild(note);
          }
          this.updateDvolGauge();
          if (res.ok.length) {
            status.className = "autostatus ok";
            status.innerHTML = `Fetched: <b>${res.ok.join(", ")}</b>` + (res.err.length ? ` · errors: ${res.err.length}` : "");
          } else {
            status.className = "autostatus err";
            status.textContent = "Auto-fetch failed: " + res.err.join("; ");
          }
        } catch (e) {
          status.className = "autostatus err";
          status.textContent = "Auto-fetch failed: " + e.message + ". Fill manually using the source links beside each field.";
        }
      });

      // Also refresh DVOL gauge when user types DVOL
      document.getElementById("i_dvol").addEventListener("input", () => this.updateDvolGauge());

      // "auto-calc" RV links: fetch only realized vol from CoinGecko
      ["src_rv", "src_rv2", "src_rv3"].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener("click", async (e) => {
          e.preventDefault();
          const status = document.getElementById("autoStatus");
          status.hidden = false;
          status.className = "autostatus info";
          status.textContent = "Computing realized vol from CoinGecko…";
          try {
            const rv = await Fetchers.RealizedVol.compute();
            const set = (id, v) => {
              if (v == null) return;
              const inp = document.getElementById(id);
              inp.value = Math.round(v * 10) / 10;
              inp.closest(".field").classList.add("autofilled");
            };
            set("i_rv7", rv.rv7);
            set("i_rv30", rv.rv30);
            set("i_rv90", rv.rv90);
            status.className = "autostatus ok";
            status.textContent = `Computed RV: 7D=${rv.rv7?.toFixed(1)}%, 30D=${rv.rv30?.toFixed(1)}%, 90D=${rv.rv90?.toFixed(1)}%`;
          } catch (err) {
            status.className = "autostatus err";
            status.textContent = "RV calc failed: " + err.message;
          }
        });
      });
    },

    updateDvolGauge() {
      const el = document.getElementById("dvolGauge");
      const fill = document.getElementById("dgFill");
      const text = document.getElementById("dgText");
      const v = +document.getElementById("i_dvol").value;
      if (!v || isNaN(v)) { el.hidden = true; return; }
      el.hidden = false;
      const pct = Math.max(0, Math.min(100, ((v - 25) / (140 - 25)) * 100));
      fill.style.width = pct + "%";
      const reg = Engine.dvolRegime(v);
      const p = Engine.dvolPercentile(v);
      text.textContent = `${v} · ${p}th percentile · ${reg}`;
    },

    /* ---------- Load yesterday ---------- */
    bindLoadYesterday() {
      document.getElementById("btnLoadYesterday").addEventListener("click", () => this.restoreLast(true));
    },

    persistState(s) {
      const safe = Object.assign({}, s);
      safe.now = s.now.toISOString();
      localStorage.setItem(STATE_KEY, JSON.stringify({ saved: Date.now(), inputs: safe }));
    },

    restoreLast(force = false) {
      try {
        const j = JSON.parse(localStorage.getItem(STATE_KEY));
        if (!j) return;
        const s = j.inputs;
        const setIf = (id, val) => {
          const el = document.getElementById(id);
          if (force || el.value.trim() === "") el.value = val ?? "";
        };
        // Don't restore date — always today
        setIf("i_spot", s.spot); setIf("i_dvol", s.dvol);
        setIf("i_pv", s.pv); setIf("i_inr", s.inr);
        document.getElementById("i_product").value = s.product || "linear";
        setIf("i_rv7", s.rv7); setIf("i_rv30", s.rv30); setIf("i_rv90", s.rv90);
        setIf("i_ivf", s.ivFront); setIf("i_ivb", s.ivBack);
        setIf("i_straddle", s.straddle); setIf("i_rr", s.rr);
        setIf("i_funding", s.funding);
        setIf("i_calloi", s.callOi); setIf("i_putoi", s.putOi);
        setIf("i_mp", s.mp);
        document.getElementById("i_gex").value = s.gex || "";
        document.getElementById("i_trend").value = s.trend || "sideways";
        setIf("i_events", s.events);
        setIf("i_supp", s.supp); setIf("i_res", s.res);
        this.updateDvolGauge();
      } catch (e) { /* ignore */ }
    },

    /* ---------- Render result ---------- */
    renderResult(result) {
      document.getElementById("heroEmpty").hidden = true;

      // DTE picker
      this.renderDtePicker(result);

      // Active expiry (engine pick OR user override)
      const active = result.recs[this.selectedExpiryIdx] || result.primary;

      const hero = document.getElementById("heroResult");
      hero.hidden = false;
      hero.innerHTML = UI.renderHero(active, result.sig, this.inputs, { ccy: this.ccy });

      // Comparison
      const cmpW = document.getElementById("comparisonWrap");
      cmpW.hidden = false;
      document.getElementById("comparisonTable").innerHTML = UI.renderComparison(result.recs, active, this.ccy, this.inputs.inr || 85);

      // Steps
      document.getElementById("stepsWrap").hidden = false;
      document.getElementById("stepsBody").innerHTML = UI.renderSteps(active, result.sig, this.inputs);

      // Chart
      document.getElementById("chartWrap").hidden = false;
      if (!PnLChart.canvas) PnLChart.mount("pnlChart");
      PnLChart.setData(active, this.inputs.spot);
      PnLChart.draw();

      // Scroll into view on mobile
      if (window.innerWidth < 980) hero.scrollIntoView({ behavior: "smooth", block: "start" });
    },

    renderDtePicker(result) {
      const wrap = document.getElementById("dtePickerWrap");
      wrap.hidden = false;
      const recs = result.recs;
      const enginePickIdx = recs.indexOf(result.primary);
      const html = `
        <div class="dte-picker">
          <div class="dte-label">Choose expiry to view:</div>
          <div class="dte-pills">
            ${recs.map((r, i) => {
              const active = i === this.selectedExpiryIdx;
              const isEnginePick = i === enginePickIdx;
              return `
                <button class="dte-pill ${active ? 'active' : ''}" data-idx="${i}">
                  ${isEnginePick ? '<span class="star">★</span> ' : ''}
                  <span class="dte-name">${r.label}</span>
                  <span class="dte-meta">${Math.round(r.dte)}d · ${r.cat}</span>
                  <span class="dte-score">${r.score.toFixed(1)}/10</span>
                </button>
              `;
            }).join("")}
          </div>
          <div class="dte-hint">★ = engine's top pick. Switch to compare what each expiry would recommend.</div>
        </div>
      `;
      wrap.innerHTML = html;
      wrap.querySelectorAll(".dte-pill").forEach(btn => {
        btn.addEventListener("click", () => {
          this.selectedExpiryIdx = +btn.dataset.idx;
          this.renderResult(this.lastResult);
        });
      });
    },

    /* ---------- Chart controls ---------- */
    bindChartControls() {
      document.querySelectorAll("[data-mode]").forEach(b => {
        b.addEventListener("click", () => {
          document.querySelectorAll("[data-mode]").forEach(x => x.classList.toggle("active", x === b));
          PnLChart.setMode(b.dataset.mode);
          document.getElementById("mtmControls").hidden = b.dataset.mode !== "mtm";
        });
      });
      document.getElementById("mtmDays").addEventListener("input", (e) => {
        document.getElementById("mtmDaysVal").textContent = e.target.value;
        PnLChart.setMtm(+e.target.value, +document.getElementById("mtmIv").value);
      });
      document.getElementById("mtmIv").addEventListener("input", (e) => {
        document.getElementById("mtmIvVal").textContent = e.target.value;
        PnLChart.setMtm(+document.getElementById("mtmDays").value, +e.target.value);
      });
    },

    /* ---------- Tooltips ---------- */
    bindTooltips() {
      const tip = document.getElementById("tooltip");
      document.body.addEventListener("mouseover", (e) => {
        const t = e.target.closest("[data-tip]");
        if (!t) return;
        tip.textContent = t.dataset.tip;
        const r = t.getBoundingClientRect();
        tip.style.left = (r.left + r.width / 2 - 120) + "px";
        tip.style.top = (r.top - 8 - 40) + "px";
        tip.hidden = false;
      });
      document.body.addEventListener("mouseout", (e) => {
        if (e.target.closest("[data-tip]")) tip.hidden = true;
      });
    },

    /* ---------- Journal ---------- */
    journalEntry(result) {
      const id = "trade_" + Date.now();
      UI.Journal.add({
        id,
        savedAt: Date.now(),
        expiry: result.primary.expiry.toISOString(),
        expiryLabel: result.primary.label,
        dte: Math.round(result.primary.dte),
        strategy: result.primary.type,
        score: result.primary.score,
        netCredit: result.primary.netCredit,
        maxProfit: result.primary.maxProfit,
        maxLoss: result.primary.maxLoss,
        legs: result.primary.legs,
        verdict: result.sig.verdict,
        pnl: null,
        notes: ""
      });
      this.refreshJournal();
    },

    refreshJournal() {
      const body = document.getElementById("journalBody");
      body.innerHTML = UI.renderJournal(this.ccy, this.inputs.inr || 85);
      document.getElementById("journalCount").textContent = "(" + UI.Journal.load().length + ")";
    },

    bindJournalEvents() {
      document.getElementById("journalBody").addEventListener("change", (e) => {
        const row = e.target.closest(".journal-row");
        if (!row) return;
        const id = row.dataset.id;
        if (e.target.dataset.act === "setpnl") {
          const v = e.target.value === "" ? null : Number(e.target.value);
          UI.Journal.update(id, { pnl: v });
          this.refreshJournal();
        }
      });
      document.getElementById("journalBody").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-act='del']");
        if (!btn) return;
        const row = btn.closest(".journal-row");
        if (confirm("Delete this trade from the journal?")) {
          UI.Journal.remove(row.dataset.id);
          this.refreshJournal();
        }
      });
    },

    /* ---------- Post-expiry banner ---------- */
    maybeShowPostExpiry() {
      const list = UI.Journal.load();
      const today = new Date();
      const recents = list.filter(e => {
        if (!e.expiry) return false;
        const d = new Date(e.expiry);
        const days = (today - d) / 86400000;
        return days >= -1 && days <= 3 && e.pnl == null;
      });
      if (!recents.length) return;
      const banner = document.getElementById("postExpiryBanner");
      banner.hidden = false;
      banner.className = "post-expiry-banner";
      banner.innerHTML = `
        <div>
          <b>Post-expiry check:</b> ${recents.length} recent trade${recents.length > 1 ? 's' : ''} need P&amp;L logged.
          Scroll to the journal and add your actual results.
        </div>
        <button class="btn ghost sm" id="postExpiryDismiss">×</button>
      `;
      document.getElementById("postExpiryDismiss").addEventListener("click", () => banner.hidden = true);
    }
  };

  document.addEventListener("DOMContentLoaded", () => App.init());
})();
