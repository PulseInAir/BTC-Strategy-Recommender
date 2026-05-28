/* CryptOptions · chart.js
 * Lightweight canvas P&L chart. No external library.
 * Two modes: at-expiry payoff and mark-to-market with sliders for time and IV.
 */
(function(global) {
  "use strict";

  const Chart = {
    canvas: null, ctx: null,
    rec: null, spot: null,
    mode: "expiry",
    mtmDays: 0, mtmIvShift: 0,
    hover: null,

    mount(canvasId) {
      this.canvas = document.getElementById(canvasId);
      if (!this.canvas) return;
      this.ctx = this.canvas.getContext("2d");
      // High-DPI handling
      const dpr = window.devicePixelRatio || 1;
      const rect = this.canvas.getBoundingClientRect();
      this.canvas.width = rect.width * dpr;
      this.canvas.height = 320 * dpr;
      this.canvas.style.height = "320px";
      this.ctx.scale(dpr, dpr);

      this.canvas.addEventListener("mousemove", (e) => {
        const r = this.canvas.getBoundingClientRect();
        this.hover = { x: e.clientX - r.left, y: e.clientY - r.top };
        this.draw();
      });
      this.canvas.addEventListener("mouseleave", () => {
        this.hover = null;
        this.draw();
      });
    },

    setData(rec, spot) {
      this.rec = rec; this.spot = spot;
      this.draw();
    },

    setMode(mode) { this.mode = mode; this.draw(); }
    ,
    setMtm(days, ivShift) {
      this.mtmDays = +days || 0;
      this.mtmIvShift = +ivShift || 0;
      this.draw();
    },

    draw() {
      const ctx = this.ctx, c = this.canvas;
      if (!ctx || !this.rec || !this.spot) return;
      const W = c.clientWidth, H = 320;
      ctx.clearRect(0, 0, W, H);

      // Determine x range: ±2σ from spot
      const sigma = this.rec.iv / 100;
      const T = this.rec.dte / 365;
      const move = sigma * Math.sqrt(T) * this.spot;
      const xMin = this.spot - 2.5 * move;
      const xMax = this.spot + 2.5 * move;
      const N = 120;
      const xs = [], ys = [];
      let yMin = Infinity, yMax = -Infinity;
      for (let i = 0; i <= N; i++) {
        const x = xMin + (xMax - xMin) * i / N;
        const y = (this.mode === "mtm")
          ? Engine.payoffMtM(this.rec, x, this.mtmDays, this.mtmIvShift, this.spot)
          : Engine.payoffAtExpiry(this.rec, x);
        xs.push(x); ys.push(y);
        if (y < yMin) yMin = y;
        if (y > yMax) yMax = y;
      }
      // Pad y range
      const yPad = (yMax - yMin) * 0.15 || 1;
      yMin -= yPad; yMax += yPad;

      // Helpers
      const pad = { l: 50, r: 16, t: 14, b: 28 };
      const px = (v) => pad.l + (W - pad.l - pad.r) * (v - xMin) / (xMax - xMin);
      const py = (v) => pad.t + (H - pad.t - pad.b) * (1 - (v - yMin) / (yMax - yMin));

      const css = (k) => getComputedStyle(document.documentElement).getPropertyValue(k).trim();
      const colorText = css("--text");
      const colorMuted = css("--muted");
      const colorLine = css("--line");
      const colorAccent = css("--accent");
      const colorGood = css("--good");
      const colorBad = css("--bad");

      // Zero line
      ctx.strokeStyle = colorLine;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.l, py(0)); ctx.lineTo(W - pad.r, py(0));
      ctx.stroke();
      ctx.setLineDash([]);

      // Spot line
      ctx.strokeStyle = colorAccent;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(px(this.spot), pad.t);
      ctx.lineTo(px(this.spot), H - pad.b);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = colorAccent;
      ctx.font = "10px system-ui";
      ctx.fillText("spot " + Math.round(this.spot), px(this.spot) + 4, pad.t + 10);

      // Breakeven lines (only at expiry)
      if (this.mode === "expiry") {
        if (this.rec.beUp != null) drawBE.call(this, this.rec.beUp, "BE");
        if (this.rec.beDn != null) drawBE.call(this, this.rec.beDn, "BE");
      }
      function drawBE(val, label) {
        ctx.strokeStyle = colorMuted; ctx.lineWidth = 1; ctx.setLineDash([2, 3]);
        ctx.beginPath(); ctx.moveTo(px(val), pad.t); ctx.lineTo(px(val), H - pad.b); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = colorMuted;
        ctx.fillText(label + " " + Math.round(val), px(val) + 4, H - pad.b - 4);
      }

      // Filled area: green above zero, red below
      ctx.beginPath();
      for (let i = 0; i <= N; i++) {
        const x = px(xs[i]), y = py(ys[i]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      // close down to zero line
      ctx.lineTo(px(xs[N]), py(0));
      ctx.lineTo(px(xs[0]), py(0));
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, py(yMax), 0, py(yMin));
      grad.addColorStop(0, hexA(colorGood, .25));
      grad.addColorStop((py(0) - py(yMax)) / (py(yMin) - py(yMax)), hexA(colorGood, .04));
      grad.addColorStop((py(0) - py(yMax)) / (py(yMin) - py(yMax)), hexA(colorBad, .04));
      grad.addColorStop(1, hexA(colorBad, .25));
      ctx.fillStyle = grad;
      ctx.fill();

      // Line
      ctx.beginPath();
      for (let i = 0; i <= N; i++) {
        const x = px(xs[i]), y = py(ys[i]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = colorAccent; ctx.lineWidth = 2;
      ctx.stroke();

      // Y-axis labels
      ctx.fillStyle = colorMuted; ctx.font = "10px system-ui";
      const yTicks = 5;
      for (let i = 0; i <= yTicks; i++) {
        const v = yMin + (yMax - yMin) * i / yTicks;
        const y = py(v);
        ctx.fillText("$" + Math.round(v).toLocaleString(), 4, y + 3);
      }
      // X-axis labels
      const xTicks = 5;
      for (let i = 0; i <= xTicks; i++) {
        const v = xMin + (xMax - xMin) * i / xTicks;
        const x = px(v);
        ctx.fillText("$" + Math.round(v).toLocaleString(), x - 18, H - 8);
      }

      // Hover crosshair + readout
      if (this.hover && this.hover.x > pad.l && this.hover.x < W - pad.r) {
        const fx = xMin + (xMax - xMin) * (this.hover.x - pad.l) / (W - pad.l - pad.r);
        const fy = (this.mode === "mtm")
          ? Engine.payoffMtM(this.rec, fx, this.mtmDays, this.mtmIvShift, this.spot)
          : Engine.payoffAtExpiry(this.rec, fx);
        ctx.strokeStyle = colorMuted; ctx.lineWidth = 1; ctx.setLineDash([2, 2]);
        ctx.beginPath(); ctx.moveTo(this.hover.x, pad.t); ctx.lineTo(this.hover.x, H - pad.b); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = fy >= 0 ? colorGood : colorBad;
        ctx.beginPath(); ctx.arc(this.hover.x, py(fy), 4, 0, Math.PI * 2); ctx.fill();

        // Readout div
        const ro = document.getElementById("chartReadout");
        if (ro) {
          ro.innerHTML =
            `BTC = $${Math.round(fx).toLocaleString()} → ` +
            `<span class="${fy >= 0 ? 'pos' : 'neg'}">P&amp;L ${fy >= 0 ? '+' : ''}$${Math.round(fy).toLocaleString()}</span>` +
            (this.mode === "mtm" ? ` · t-now+${this.mtmDays}d, IV${this.mtmIvShift >= 0 ? '+' : ''}${this.mtmIvShift}` : ` · at expiry`);
        }
      } else {
        const ro = document.getElementById("chartReadout");
        if (ro) ro.innerHTML = `Hover the curve to read P&amp;L at any BTC price.`;
      }
    }
  };

  function hexA(hex, a) {
    // Accept #rrggbb or named — fallback to grey
    if (!hex || !hex.startsWith("#")) return `rgba(150,150,150,${a})`;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${a})`;
  }

  global.PnLChart = Chart;
})(typeof window !== "undefined" ? window : globalThis);
