/* ==========================================================================
   MY DART — Financial Aggregation (TTM / Quarterly / Annual) & SVG Chart Suite
   ========================================================================== */
(() => {
  const FLOW_KEYS = [
    "revenue",
    "cogs",
    "sga",
    "op_expenses",
    "operating_profit",
    "ebt",
    "net_income",
    "net_income_ctrl",
    "ocf",
    "icf",
    "fcf_fin",
    "capex",
    "fcf",
    "dividends_paid",
  ];

  const STOCK_KEYS = [
    "assets",
    "current_assets",
    "cash",
    "liabilities",
    "current_liabilities",
    "equity",
    "equity_ctrl",
    "retained_earnings",
  ];

  function fmtMoney(val, unitMode = "auto") {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    const sign = val < 0 ? "-" : "";
    const abs = Math.abs(val);
    if (unitMode === "eok") {
      return `${sign}${Math.round(abs / 1e8).toLocaleString("ko-KR")}억`;
    }
    if (abs >= 1e12) {
      const jo = Math.floor(abs / 1e12);
      const remEok = Math.round((abs - jo * 1e12) / 1e8);
      if (jo >= 100 || remEok === 0) return `${sign}${jo.toLocaleString("ko-KR")}조`;
      return `${sign}${(abs / 1e12).toFixed(1)}조`;
    }
    if (abs >= 1e8) return `${sign}${Math.round(abs / 1e8).toLocaleString("ko-KR")}억`;
    if (abs >= 1e4) return `${sign}${Math.round(abs / 1e4).toLocaleString("ko-KR")}만`;
    return `${sign}${Math.round(abs).toLocaleString("ko-KR")}`;
  }

  function fmtTableMoney(val, unitMode = "auto") {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    const sign = val < 0 ? "-" : "";
    const abs = Math.abs(val);
    if (unitMode === "eok") {
      return `${sign}${Math.round(abs / 1e8).toLocaleString("ko-KR")}억`;
    }
    if (abs >= 1e12) {
      const jo = Math.floor(abs / 1e12);
      const eok = Math.round((abs % 1e12) / 1e8);
      return eok > 0
        ? `${sign}${jo.toLocaleString("ko-KR")}조 ${eok.toLocaleString("ko-KR")}억`
        : `${sign}${jo.toLocaleString("ko-KR")}조`;
    }
    return fmtMoney(val, "auto");
  }

  function fmtSignedMoney(val, unitMode = "auto") {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    return `${val > 0 ? "+" : ""}${fmtMoney(val, unitMode)}`;
  }

  function fmtYoY(cur, prev) {
    if (cur === null || cur === undefined || prev === null || prev === undefined) {
      return { text: "—", pct: null, cls: "val-flat", arrow: "" };
    }
    if (prev <= 0 && cur > 0) return { text: "흑자전환", pct: null, cls: "val-up", arrow: "▲" };
    if (prev > 0 && cur < 0) return { text: "적자전환", pct: null, cls: "val-down", arrow: "▼" };
    if (prev < 0 && cur < 0) {
      return cur > prev
        ? { text: "적자축소", pct: null, cls: "val-up", arrow: "▲" }
        : { text: "적자확대", pct: null, cls: "val-down", arrow: "▼" };
    }
    if (prev === 0) return { text: "—", pct: null, cls: "val-flat", arrow: "" };
    const pct = ((cur - prev) / Math.abs(prev)) * 100;
    const arrow = pct > 0 ? "▲" : pct < 0 ? "▼" : "";
    const cls = pct > 0 ? "val-up" : pct < 0 ? "val-down" : "val-flat";
    return {
      text: `${arrow} ${Math.abs(pct).toFixed(1)}%`,
      pct,
      cls,
      arrow,
    };
  }

  function periodToShortLabel(year, quarter) {
    const yy = String(year).slice(2);
    const mm = String(quarter * 3).padStart(2, "0");
    return `${yy}.${mm}`;
  }

  function periodEndTimestamp(year, quarter) {
    const month = quarter * 3;
    const lastDay = new Date(year, month, 0).getDate();
    return new Date(year, month - 1, lastDay).getTime();
  }

  function findClosestPrice(prices, ts) {
    if (!prices || !prices.length) return null;
    let best = null;
    let bestDiff = Infinity;
    for (let i = 0; i < prices.length; i++) {
      const pts = new Date(prices[i].date).getTime();
      const d = Math.abs(pts - ts);
      if (d < bestDiff) {
        bestDiff = d;
        best = prices[i].close;
      }
    }
    return bestDiff <= 45 * 86400e3 ? best : null;
  }

  function getActiveShareCount(comp, exTreasury = false) {
    const sh = comp?.shares || {};
    if (exTreasury && sh.floating_shares > 0) return sh.floating_shares;
    if (sh.issued_shares > 0) return sh.issued_shares;
    const m = comp?.market || {};
    if (m.market_cap && m.close) return Math.round(m.market_cap / m.close);
    return null;
  }

  function isConsecutiveQuarter(r1, r2) {
    const idx1 = Number(r1.year) * 4 + Number(r1.quarter);
    const idx2 = Number(r2.year) * 4 + Number(r2.quarter);
    return idx2 - idx1 === 1;
  }

  /**
   * Builds normalized period series for 'ttm' | 'q' | 'y'
   */
  function buildFinancialSeries(comp, aggMode = "ttm", horizonYears = 5, exTreasury = false) {
    const raw = (comp?.quarters || []).slice().sort((a, b) => {
      return Number(a.year) * 10 + Number(a.quarter) - (Number(b.year) * 10 + Number(b.quarter));
    });
    if (!raw.length && !(Array.isArray(comp?.annual) && comp.annual.length)) return [];

    const shares = getActiveShareCount(comp, exTreasury);
    const prices = comp?.prices || [];
    const byPeriod = {};
    raw.forEach((r) => {
      byPeriod[r.period] = r;
    });

    // Helper: compute TTM sum ending at index idx if 4 consecutive quarters exist
    const ttmAt = (idx) => {
      if (idx < 3) return null;
      for (let k = idx - 3; k < idx; k++) {
        if (!isConsecutiveQuarter(raw[k], raw[k + 1])) return null;
      }
      const win = raw.slice(idx - 3, idx + 1);
      const endRow = raw[idx];
      const startRow = raw[idx - 3];
      const out = {
        period: endRow.period,
        label: periodToShortLabel(endRow.year, endRow.quarter),
        fullLabel: `${endRow.year}년 ${endRow.quarter}분기 (4분기누적)`,
        year: Number(endRow.year),
        quarter: Number(endRow.quarter),
        endTs: periodEndTimestamp(Number(endRow.year), Number(endRow.quarter)),
        uses_op_expenses: win.some((x) => x.uses_op_expenses),
        rcept_no: endRow.rcept_no,
        fs_div: endRow.fs_div,
        annualFactor: 1,
      };
      FLOW_KEYS.forEach((fk) => {
        const vals = win.map((x) => x[fk]);
        if (vals.every((v) => v === null || v === undefined)) {
          out[fk] = null;
        } else if (
          (fk === "revenue" || fk === "operating_profit" || fk === "net_income") &&
          vals.some((v) => v === null || v === undefined)
        ) {
          out[fk] = null;
        } else {
          out[fk] = vals.reduce((acc, v) => acc + (Number(v) || 0), 0);
        }
      });
      STOCK_KEYS.forEach((sk) => {
        out[sk] = endRow[sk] ?? null;
      });
      out._avg_equity =
        endRow.equity_ctrl && startRow.equity_ctrl
          ? (endRow.equity_ctrl + startRow.equity_ctrl) / 2
          : endRow.equity_ctrl || endRow.equity || null;
      out._avg_assets =
        endRow.assets && startRow.assets ? (endRow.assets + startRow.assets) / 2 : endRow.assets || null;
      return out;
    };

    let points = [];

    if (aggMode === "ttm") {
      const ttmMap = {};
      raw.forEach((_, idx) => {
        const pt = ttmAt(idx);
        if (pt) {
          points.push(pt);
          ttmMap[pt.period] = pt;
        }
      });
      // For KRX all-stock companies (< 12 quarters) that include 3-year OpenDART annuals,
      // prepend prior annual full-year baselines so TTM charts show multi-year trends and Q4 YoY works.
      if (Array.isArray(comp?.annual) && comp.annual.length && raw.length < 12) {
        const annSorted = comp.annual.slice().sort((a, b) => Number(a.year) - Number(b.year));
        const firstTtmSort = points.length ? points[0].year * 10 + points[0].quarter : Infinity;
        const prepended = [];
        annSorted.forEach((a) => {
          const yr = Number(a.year);
          const q4Key = `${yr}Q4`;
          if (ttmMap[q4Key] || yr * 10 + 4 >= firstTtmSort) return;
          const pt = {
            ...a,
            period: q4Key,
            label: `${yr}`,
            fullLabel: `${yr}년 연간 (OpenDART)`,
            year: yr,
            quarter: 4,
            endTs: periodEndTimestamp(yr, 4),
            uses_op_expenses: true,
            annualFactor: 1,
            _isFullYear: true,
            _avg_equity: a.equity_ctrl || a.equity || null,
            _avg_assets: a.assets || null,
          };
          prepended.push(pt);
          ttmMap[q4Key] = pt;
        });
        if (prepended.length) {
          points = [...prepended, ...points];
        }
      }
      points.forEach((pt) => {
        pt.prev = ttmMap[`${pt.year - 1}Q${pt.quarter}`] || null;
      });
      // Fallback if company has fewer than 4 consecutive quarters and no annuals
      if (!points.length) {
        if (raw.length) return buildFinancialSeries(comp, "q", horizonYears, exTreasury);
        if (Array.isArray(comp?.annual) && comp.annual.length) {
          return buildFinancialSeries(comp, "y", horizonYears, exTreasury);
        }
      }
    } else if (aggMode === "q") {
      raw.forEach((r, idx) => {
        const ttmRef = ttmAt(idx);
        const pt = {
          ...r,
          label: periodToShortLabel(r.year, r.quarter),
          fullLabel: `${r.year}년 ${r.quarter}분기 (3개월 단독)`,
          year: Number(r.year),
          quarter: Number(r.quarter),
          endTs: periodEndTimestamp(Number(r.year), Number(r.quarter)),
          annualFactor: 4,
          _ttmRef: ttmRef,
          _avg_equity: r.equity_ctrl || r.equity || null,
          _avg_assets: r.assets || null,
          prev: byPeriod[`${Number(r.year) - 1}Q${r.quarter}`] || null,
        };
        points.push(pt);
      });
      if (!points.length && Array.isArray(comp?.annual) && comp.annual.length) {
        return buildFinancialSeries(comp, "y", horizonYears, exTreasury);
      }
    } else if (aggMode === "y") {
      // If company has explicit OpenDART multi-year annual array (e.g., KRX all-stock directory)
      if (Array.isArray(comp?.annual) && comp.annual.length && raw.length < 12) {
        const annSorted = comp.annual.slice().sort((a, b) => Number(a.year) - Number(b.year));
        const yearMap = {};
        annSorted.forEach((a) => {
          const yr = Number(a.year);
          const pt = {
            ...a,
            period: `${yr}`,
            label: `${yr}`,
            fullLabel: `${yr}년 연간 (OpenDART)`,
            year: yr,
            quarter: 4,
            endTs: periodEndTimestamp(yr, 4),
            uses_op_expenses: true,
            annualFactor: 1,
            _isFullYear: true,
            _avg_equity: a.equity || null,
            _avg_assets: a.assets || null,
          };
          points.push(pt);
          yearMap[yr] = pt;
        });
        points.forEach((pt) => {
          pt.prev = yearMap[pt.year - 1] || null;
        });
      } else {
        const byYear = {};
        raw.forEach((r) => {
          byYear[r.year] = byYear[r.year] || [];
          byYear[r.year].push(r);
        });
        const years = Object.keys(byYear)
          .map(Number)
          .sort((a, b) => a - b);
        const yearMap = {};
        years.forEach((yr) => {
          const qs = byYear[yr].sort((a, b) => a.quarter - b.quarter);
          if (qs.length < 3) return;
          const isFull = qs.length === 4;
          const lastQ = qs[qs.length - 1];
          const pt = {
            period: isFull ? `${yr}` : `${yr}(${qs.length}Q)`,
            label: isFull ? `${yr}` : `${String(yr).slice(2)}.${String(lastQ.quarter * 3).padStart(2, "0")}누적`,
            fullLabel: isFull ? `${yr}년 연간` : `${yr}년 ${qs.length}개 분기 누적`,
            year: yr,
            quarter: Number(lastQ.quarter),
            endTs: periodEndTimestamp(yr, Number(lastQ.quarter)),
            uses_op_expenses: qs.some((x) => x.uses_op_expenses),
            annualFactor: 4 / qs.length,
            _isFullYear: isFull,
          };
          FLOW_KEYS.forEach((fk) => {
            const vals = qs.map((x) => x[fk]);
            pt[fk] = vals.every((v) => v === null || v === undefined)
              ? null
              : vals.reduce((a, v) => a + (Number(v) || 0), 0);
          });
          STOCK_KEYS.forEach((sk) => {
            pt[sk] = lastQ[sk] ?? null;
          });
          pt._avg_equity = lastQ.equity_ctrl || lastQ.equity || null;
          pt._avg_assets = lastQ.assets || null;
          points.push(pt);
          if (isFull) yearMap[yr] = pt;
        });
        points.forEach((pt) => {
          pt.prev = pt._isFullYear ? yearMap[pt.year - 1] || null : null;
        });
      }
    }

    // Derived ratios & per-share metrics
    points.forEach((pt) => {
      const rev = pt.revenue;
      const op = pt.operating_profit;
      const ni = pt.net_income;
      const niCtrl = pt.net_income_ctrl ?? ni;
      const gross = rev !== null && pt.cogs !== null ? rev - pt.cogs : null;

      pt.gross_profit = gross;
      pt.gpm = rev && gross !== null ? (gross / rev) * 100 : null;
      pt.opm = rev && op !== null ? (op / rev) * 100 : null;
      pt.npm = rev && ni !== null ? (ni / rev) * 100 : null;

      // ROE & DuPont (prefer TTM reference when in quarterly view so ROE isn't noisy single-quarter * 4)
      const roeSource = pt._ttmRef || pt;
      const annNi =
        roeSource.net_income_ctrl !== null && roeSource.net_income_ctrl !== undefined
          ? roeSource.net_income_ctrl * (roeSource.annualFactor || 1)
          : null;
      const annRev =
        roeSource.revenue !== null && roeSource.revenue !== undefined
          ? roeSource.revenue * (roeSource.annualFactor || 1)
          : null;
      const avgEq = roeSource._avg_equity;
      const avgAs = roeSource._avg_assets;

      pt.roe = avgEq && avgEq > 0 && annNi !== null ? (annNi / avgEq) * 100 : null;
      pt.dupont_npm = annRev && annNi !== null ? (annNi / annRev) * 100 : null;
      pt.dupont_ato = avgAs && avgAs > 0 && annRev !== null ? annRev / avgAs : null;
      pt.dupont_lev = avgEq && avgEq > 0 && avgAs ? avgAs / avgEq : null;

      // Stability
      pt.debt_ratio = pt.equity && pt.equity > 0 && pt.liabilities !== null ? (pt.liabilities / pt.equity) * 100 : null;
      pt.current_ratio =
        pt.current_liabilities && pt.current_liabilities > 0 && pt.current_assets !== null
          ? (pt.current_assets / pt.current_liabilities) * 100
          : null;

      // YoY Growth rates
      const pr = pt.prev;
      pt.rev_yoy = pr && pr.revenue ? ((rev - pr.revenue) / Math.abs(pr.revenue)) * 100 : null;
      pt.op_yoy =
        pr && pr.operating_profit && pr.operating_profit > 0 && op !== null
          ? ((op - pr.operating_profit) / Math.abs(pr.operating_profit)) * 100
          : null;
      pt.ni_yoy =
        pr && pr.net_income && pr.net_income > 0 && ni !== null
          ? ((ni - pr.net_income) / Math.abs(pr.net_income)) * 100
          : null;

      // Per-share & historical multiples
      const eqCtrl = pt.equity_ctrl || pt.equity;
      pt.bps = shares && eqCtrl ? eqCtrl / shares : null;
      pt.eps = shares && annNi !== null ? annNi / shares : null;
      pt.sps = shares && annRev !== null ? annRev / shares : null;
      pt.closePrice = findClosestPrice(prices, pt.endTs);
      pt.pbr = pt.closePrice && pt.bps && pt.bps > 0 ? pt.closePrice / pt.bps : null;
      pt.per = pt.closePrice && pt.eps && pt.eps > 0 ? pt.closePrice / pt.eps : null;
      pt.psr = pt.closePrice && pt.sps && pt.sps > 0 ? pt.closePrice / pt.sps : null;
    });

    const maxCount = aggMode === "y" ? horizonYears + 1 : horizonYears * 4;
    return points.slice(-maxCount);
  }

  /* ==========================================================================
     Tooltip Helper
     ========================================================================== */
  function showTooltip(ev, html) {
    const tip = document.getElementById("globalChartTooltip");
    if (!tip) return;
    tip.innerHTML = html;
    tip.classList.remove("hidden");
    const pad = 14;
    const w = tip.offsetWidth || 180;
    const h = tip.offsetHeight || 90;
    let x = ev.clientX + pad;
    let y = ev.clientY + pad;
    if (x + w > window.innerWidth - 10) x = ev.clientX - w - pad;
    if (y + h > window.innerHeight - 10) y = ev.clientY - h - pad;
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }

  function hideTooltip() {
    const tip = document.getElementById("globalChartTooltip");
    if (tip) tip.classList.add("hidden");
  }

  function fmtUsd(val) {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    const sign = val < 0 ? "-" : "";
    const abs = Math.abs(val);
    if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
    if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
    return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
  }

  function niceAxisFmt(val, kind = "money") {
    if (val === null || val === undefined || Number.isNaN(val)) return "";
    if (kind === "pct") return `${val.toFixed(val % 1 === 0 ? 0 : 1)}%`;
    if (kind === "mult") return `${val.toFixed(2)}배`;
    if (kind === "won") return `${Math.round(val).toLocaleString("ko-KR")}`;
    if (kind === "usd") return fmtUsd(val);
    return fmtMoney(val, "auto");
  }

  /* ==========================================================================
     1. Universal Butler Multi-Series Combo SVG Chart (Stacked/Grouped Bars + Dual-Axis Lines)
     ========================================================================== */
  function renderComboChart(container, opts) {
    const {
      data = [],
      stackedBars = [], // [{ key, label, color }]
      bars = [], // [{ key, label, color, axis: 'left'|'right' }]
      lines = [], // [{ key, label, color, axis: 'left'|'right', dashed: false }]
      leftKind = "money",
      rightKind = "won",
      emptyMsg = "표시할 시계열 데이터가 없습니다.",
    } = opts;

    if (!container) return;
    if (!data.length) {
      container.innerHTML = `<div class="empty-box">${emptyMsg}</div>`;
      return;
    }

    const W = Math.max(300, Math.round(container.clientWidth || 680));
    const H = Math.max(190, Math.round(container.clientHeight || 250));
    const hasRight =
      lines.some((l) => l.axis === "right") || bars.some((b) => b.axis === "right");
    const padL = 56;
    const padR = hasRight ? 58 : 18;
    const padT = 18;
    const padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const leftVals = [];
    const rightVals = [];

    data.forEach((d) => {
      if (stackedBars.length) {
        let posSum = 0;
        let negSum = 0;
        stackedBars.forEach((sb) => {
          const v = d[sb.key];
          if (v !== null && v !== undefined && !Number.isNaN(v)) {
            if (v >= 0) posSum += v;
            else negSum += v;
          }
        });
        leftVals.push(posSum, negSum);
      }
      bars.forEach((b) => {
        const v = d[b.key];
        if (v !== null && v !== undefined && !Number.isNaN(v)) {
          (b.axis === "right" ? rightVals : leftVals).push(Number(v));
        }
      });
      lines.forEach((l) => {
        const v = d[l.key];
        if (v !== null && v !== undefined && !Number.isNaN(v)) {
          (l.axis === "right" ? rightVals : leftVals).push(Number(v));
        }
      });
    });

    if (!leftVals.length && !rightVals.length) {
      container.innerHTML = `<div class="empty-box">${emptyMsg}</div>`;
      return;
    }

    const calcScale = (vals, includeZero = false) => {
      if (!vals.length) return { min: 0, max: 1 };
      let mn = Math.min(...vals);
      let mx = Math.max(...vals);
      if (includeZero) {
        mn = Math.min(0, mn);
        mx = Math.max(0, mx);
      }
      if (mn === mx) {
        mn -= Math.abs(mn) * 0.2 || 1;
        mx += Math.abs(mx) * 0.2 || 1;
      } else {
        const sp = mx - mn;
        if (mn < 0) mn -= sp * 0.08;
        else if (!includeZero) mn -= sp * 0.1;
        mx += sp * 0.12;
      }
      return { min: mn, max: mx };
    };

    const hasBarLeft = stackedBars.length > 0 || bars.some((b) => b.axis !== "right");
    const lScale = calcScale(leftVals, hasBarLeft);
    const rScale = calcScale(rightVals, bars.some((b) => b.axis === "right"));

    const yL = (v) => padT + plotH - ((v - lScale.min) / Math.max(1e-9, lScale.max - lScale.min)) * plotH;
    const yR = (v) => padT + plotH - ((v - rScale.min) / Math.max(1e-9, rScale.max - rScale.min)) * plotH;
    const n = data.length;
    const step = plotW / n;
    const xCenter = (i) => padL + step * i + step / 2;

    let svg = `<svg viewBox="0 0 ${W} ${H}">`;

    // Gridlines & Y labels
    for (let g = 0; g <= 4; g++) {
      const gy = padT + (g / 4) * plotH;
      const lv = lScale.max - (g / 4) * (lScale.max - lScale.min);
      svg += `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${W - padR}" y2="${gy.toFixed(1)}" stroke="var(--chart-grid)" stroke-width="1"/>`;
      if (leftVals.length) {
        svg += `<text x="${padL - 6}" y="${(gy + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--text-muted)">${niceAxisFmt(lv, leftKind)}</text>`;
      }
      if (hasRight && rightVals.length) {
        const rv = rScale.max - (g / 4) * (rScale.max - rScale.min);
        svg += `<text x="${W - padR + 6}" y="${(gy + 3.5).toFixed(1)}" text-anchor="start" font-size="10" fill="var(--text-muted)">${niceAxisFmt(rv, rightKind)}</text>`;
      }
    }

    // Zero baseline if crossing 0
    if (lScale.min < 0 && lScale.max > 0) {
      const y0 = yL(0);
      svg += `<line x1="${padL}" y1="${y0.toFixed(1)}" x2="${W - padR}" y2="${y0.toFixed(1)}" stroke="var(--text-muted)" stroke-width="1" stroke-opacity="0.55"/>`;
    }

    // Hover highlight band
    svg += `<rect class="hover-band hidden" x="0" y="${padT}" width="${Math.max(12, step * 0.85).toFixed(1)}" height="${plotH}" fill="var(--accent-soft)" rx="3"/>`;

    // Stacked Bars
    if (stackedBars.length) {
      const bw = Math.min(30, step * 0.54);
      const yZero = yL(Math.max(lScale.min, Math.min(0, lScale.max)));
      data.forEach((d, i) => {
        const cx = xCenter(i);
        let posAcc = 0;
        let negAcc = 0;
        stackedBars.forEach((sb) => {
          const val = d[sb.key];
          if (val === null || val === undefined || Number.isNaN(val) || val === 0) return;
          let y1, y2;
          if (val >= 0) {
            y1 = yL(posAcc + val);
            y2 = yL(posAcc);
            posAcc += val;
          } else {
            y1 = yL(negAcc);
            y2 = yL(negAcc + val);
            negAcc += val;
          }
          const top = Math.min(y1, y2);
          const h = Math.max(1.5, Math.abs(y2 - y1));
          svg += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${sb.color}" opacity="0.88" rx="1.5"/>`;
        });
        void yZero;
      });
    }

    // Grouped / Single Bars
    if (bars.length) {
      const groupW = Math.min(38, step * 0.62);
      const singleW = groupW / bars.length;
      data.forEach((d, i) => {
        const startX = xCenter(i) - groupW / 2;
        bars.forEach((b, bi) => {
          const val = d[b.key];
          if (val === null || val === undefined || Number.isNaN(val)) return;
          const yFn = b.axis === "right" ? yR : yL;
          const sc = b.axis === "right" ? rScale : lScale;
          const baseVal = sc.min > 0 ? sc.min : sc.max < 0 ? sc.max : 0;
          const yVal = yFn(val);
          const yBase = yFn(baseVal);
          const top = Math.min(yVal, yBase);
          const h = Math.max(1.8, Math.abs(yBase - yVal));
          const fill = b.colorBySign ? (val >= 0 ? b.color : "var(--kr-down)") : b.color;
          svg += `<rect x="${(startX + bi * singleW + 0.5).toFixed(1)}" y="${top.toFixed(1)}" width="${Math.max(2, singleW - 1).toFixed(1)}" height="${h.toFixed(1)}" fill="${fill}" opacity="0.86" rx="2"/>`;
        });
      });
    }

    // Lines
    lines.forEach((l) => {
      const yFn = l.axis === "right" ? yR : yL;
      const pts = [];
      data.forEach((d, i) => {
        const v = d[l.key];
        if (v !== null && v !== undefined && !Number.isNaN(v)) {
          pts.push({ x: xCenter(i), y: yFn(Number(v)), val: Number(v) });
        }
      });
      if (pts.length > 1) {
        const dPath = pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
        svg += `<path d="${dPath}" fill="none" stroke="${l.color}" stroke-width="${l.width || 2}" ${l.dashed ? 'stroke-dasharray="4,3"' : ""}/>`;
      }
      pts.forEach((p) => {
        svg += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${n > 16 ? 2.4 : 3.1}" fill="${l.color}"/>`;
      });
    });

    // X-axis labels (thinning if crowded)
    const labelEvery = n > 16 ? 2 : 1;
    data.forEach((d, i) => {
      if (i % labelEvery !== 0 && i !== n - 1) return;
      svg += `<text x="${xCenter(i).toFixed(1)}" y="${H - 9}" text-anchor="middle" font-size="10" fill="var(--text-muted)">${d.label}</text>`;
    });

    svg += `</svg>`;
    container.innerHTML = svg;

    const svgEl = container.querySelector("svg");
    const bandEl = svgEl.querySelector(".hover-band");

    svgEl.addEventListener("mousemove", (ev) => {
      const rect = svgEl.getBoundingClientRect();
      const mx = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * W;
      let idx = Math.floor((mx - padL) / step);
      idx = Math.max(0, Math.min(n - 1, idx));
      const row = data[idx];
      if (!row) return;

      const bw = parseFloat(bandEl.getAttribute("width"));
      bandEl.setAttribute("x", (xCenter(idx) - bw / 2).toFixed(1));
      bandEl.classList.remove("hidden");

      const linesHtml = [`<div style="font-weight:800;margin-bottom:4px;">${row.fullLabel || row.label}</div>`];
      [...stackedBars, ...bars, ...lines].forEach((s) => {
        const v = row[s.key];
        if (v === null || v === undefined || Number.isNaN(v)) return;
        const kind = s.kind || (s.axis === "right" ? rightKind : leftKind);
        linesHtml.push(
          `<div style="display:flex;justify-content:space-between;gap:14px;">` +
            `<span><span style="color:${s.color}">●</span> ${s.label}</span>` +
            `<strong>${niceAxisFmt(Number(v), kind)}</strong>` +
            `</div>`
        );
      });
      showTooltip(ev, linesHtml.join(""));
    });

    svgEl.addEventListener("mouseleave", () => {
      bandEl.classList.add("hidden");
      hideTooltip();
    });
  }

  /* ==========================================================================
     2. Butler Rainbow Valuation Band Chart (PBR / PSR / PER Bands + Weekly Price)
     ========================================================================== */
  function renderValuationBandChart(container, comp, bandType = "pbr", horizonYears = 5, exTreasury = false) {
    if (!container) return;
    const ttmSeries = buildFinancialSeries(comp, "ttm", 6, exTreasury);
    const allPrices = comp?.prices || [];
    if (!ttmSeries.length || allPrices.length < 5) {
      container.innerHTML = `<div class="empty-box">밸류에이션 밴드를 계산할 분기 실적 또는 주가 데이터가 부족합니다.</div>`;
      return;
    }

    const baseKey = bandType === "pbr" ? "bps" : bandType === "psr" ? "sps" : "eps";
    const validPts = ttmSeries.filter((p) => p[baseKey] && p[baseKey] > 0);
    if (validPts.length < 2) {
      container.innerHTML = `<div class="empty-box">${bandType.toUpperCase()} 밴드: 양(+)의 ${baseKey.toUpperCase()} 구간이 부족합니다.</div>`;
      return;
    }

    const cutoffTs = Date.now() - horizonYears * 365.25 * 86400e3;
    const visPrices = allPrices.filter((p) => new Date(p.date).getTime() >= cutoffTs);
    if (visPrices.length < 4) {
      container.innerHTML = `<div class="empty-box">표시 기간 내 주가 데이터가 없습니다.</div>`;
      return;
    }

    // Match each weekly price with the latest known per-share fundamental at or before that week (or earliest available)
    const timeline = visPrices.map((pr) => {
      const ts = new Date(pr.date).getTime();
      let chosen = validPts[0];
      for (let i = 0; i < validPts.length; i++) {
        if (validPts[i].endTs <= ts + 15 * 86400e3) {
          chosen = validPts[i];
        }
      }
      const baseVal = chosen[baseKey];
      const mult = baseVal > 0 ? pr.close / baseVal : null;
      return {
        date: pr.date,
        close: pr.close,
        baseVal,
        mult,
        refPeriod: chosen.label,
      };
    });

    const mults = timeline.map((t) => t.mult).filter((m) => m && m > 0 && Number.isFinite(m));
    if (mults.length < 4) {
      container.innerHTML = `<div class="empty-box">유효 배수 구간이 부족합니다.</div>`;
      return;
    }
    mults.sort((a, b) => a - b);
    // Trim extreme 3% outliers so one spike doesn't crush the band fan
    const lo = mults[Math.floor(mults.length * 0.03)];
    const hi = mults[Math.min(mults.length - 1, Math.floor(mults.length * 0.97))];
    const span = Math.max(0.1, hi - lo);
    const levels = [0, 0.25, 0.5, 0.75, 1.0].map((r) => Number((lo + span * r).toFixed(2)));
    const bandColors = ["#2bb6a3", "#7bc950", "#eab308", "#f97316", "#ec4899"];

    const W = Math.max(320, Math.round(container.clientWidth || 720));
    const H = Math.max(210, Math.round((container.clientHeight || 280) - 26));
    const padL = 62;
    const padR = 20;
    const padT = 18;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    let yMax = 0;
    let yMin = Infinity;
    timeline.forEach((t) => {
      yMin = Math.min(yMin, t.close, t.baseVal * levels[0]);
      yMax = Math.max(yMax, t.close, t.baseVal * levels[levels.length - 1]);
    });
    const ySpan = Math.max(100, yMax - yMin);
    yMin = Math.max(0, yMin - ySpan * 0.08);
    yMax += ySpan * 0.1;

    const xOf = (i) => padL + (i / Math.max(1, timeline.length - 1)) * plotW;
    const yOf = (v) => padT + plotH - ((v - yMin) / Math.max(1, yMax - yMin)) * plotH;

    let svg = `<svg viewBox="0 0 ${W} ${H}">`;
    for (let g = 0; g <= 4; g++) {
      const gy = padT + (g / 4) * plotH;
      const gv = yMax - (g / 4) * (yMax - yMin);
      svg += `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${W - padR}" y2="${gy.toFixed(1)}" stroke="var(--chart-grid)" stroke-width="1"/>`;
      svg += `<text x="${padL - 7}" y="${(gy + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--text-muted)">${Math.round(gv).toLocaleString("ko-KR")}</text>`;
    }

    // 5 Rainbow Multiplier Band Lines
    levels.forEach((lv, li) => {
      const dPath = timeline
        .map((t, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(t.baseVal * lv).toFixed(1)}`)
        .join(" ");
      svg += `<path d="${dPath}" fill="none" stroke="${bandColors[li]}" stroke-width="1.5" opacity="0.9"/>`;
    });

    // Actual Modified Stock Price Line
    const pricePath = timeline
      .map((t, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(t.close).toFixed(1)}`)
      .join(" ");
    svg += `<path d="${pricePath}" fill="none" stroke="var(--chart-price)" stroke-width="2.1"/>`;

    // Hover cursor line
    svg += `<line class="band-cursor hidden" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="var(--accent)" stroke-width="1.2" stroke-dasharray="3,3"/>`;

    // X-axis year.month ticks
    const tickCount = 6;
    for (let k = 0; k < tickCount; k++) {
      const idx = Math.round((k / (tickCount - 1)) * (timeline.length - 1));
      const dtStr = timeline[idx].date.slice(2, 7).replace("-", ".");
      svg += `<text x="${xOf(idx).toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="10" fill="var(--text-muted)">${dtStr}</text>`;
    }
    svg += `</svg>`;

    const legendHtml =
      `<div class="chart-legend" style="margin-top:6px;justify-content:center;">` +
      levels
        .map(
          (lv, li) =>
            `<span class="legend-item"><span class="legend-line" style="background:${bandColors[li]}"></span>${lv.toFixed(2)}x</span>`
        )
        .join("") +
      `<span class="legend-item"><span class="legend-line" style="background:var(--chart-price)"></span>수정주가</span>` +
      `</div>`;

    container.innerHTML = svg + legendHtml;

    const svgEl = container.querySelector("svg");
    const curLine = svgEl.querySelector(".band-cursor");
    const baseLabel = bandType === "pbr" ? "BPS" : bandType === "psr" ? "SPS" : "EPS";

    svgEl.addEventListener("mousemove", (ev) => {
      const rect = svgEl.getBoundingClientRect();
      const mx = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * W;
      let idx = Math.round(((mx - padL) / plotW) * (timeline.length - 1));
      idx = Math.max(0, Math.min(timeline.length - 1, idx));
      const pt = timeline[idx];
      const cx = xOf(idx).toFixed(1);
      curLine.setAttribute("x1", cx);
      curLine.setAttribute("x2", cx);
      curLine.classList.remove("hidden");

      showTooltip(
        ev,
        `<div style="font-weight:800;margin-bottom:3px;">${pt.date} (기준 ${pt.refPeriod})</div>` +
          `<div>주가: <strong>${pt.close.toLocaleString("ko-KR")}원</strong></div>` +
          `<div>${baseLabel}: <strong>${Math.round(pt.baseVal).toLocaleString("ko-KR")}원</strong></div>` +
          `<div>당시 ${bandType.toUpperCase()}: <strong style="color:var(--accent)">${pt.mult.toFixed(2)}배</strong></div>`
      );
    });
    svgEl.addEventListener("mouseleave", () => {
      curLine.classList.add("hidden");
      hideTooltip();
    });
  }

  /* ==========================================================================
     3. Mini Income Structure Waterfall & YoY Operating Profit Factor Waterfall
     ========================================================================== */
  function renderIncomeStructureMiniWaterfall(container, row) {
    if (!container) return;
    if (!row || !row.revenue || row.operating_profit === null) {
      container.innerHTML = `<div class="empty-box">손익 구조 데이터가 없습니다.</div>`;
      return;
    }
    const rev = row.revenue;
    const op = row.operating_profit;
    const useOpex = row.uses_op_expenses || row.cogs === null || row.sga === null;
    const steps = useOpex
      ? [
          { label: "매출액", start: 0, end: rev, color: "#6898f3", base: true },
          { label: "영업비용", start: rev, end: op, color: "#f47a7a" },
          { label: "영업이익", start: 0, end: op, color: "#8bc34a", base: true },
        ]
      : [
          { label: "매출액", start: 0, end: rev, color: "#6898f3", base: true },
          { label: "매출원가", start: rev, end: rev - row.cogs, color: "#f47a7a" },
          { label: "매출총이익", start: 0, end: rev - row.cogs, color: "#a78bfa", base: true },
          { label: "판관비", start: rev - row.cogs, end: op, color: "#fbbf24" },
          { label: "영업이익", start: 0, end: op, color: "#34d399", base: true },
        ];

    const W = Math.max(240, Math.round(container.clientWidth || 320));
    const H = Math.max(155, Math.round(container.clientHeight || 175));
    const padL = 46;
    const padR = 10;
    const padT = 18;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const vals = [0];
    steps.forEach((s) => vals.push(s.start, s.end));
    let mn = Math.min(...vals);
    let mx = Math.max(...vals);
    const sp = Math.max(1, mx - mn);
    if (mn < 0) mn -= sp * 0.1;
    mx += sp * 0.14;
    const yPx = (v) => padT + plotH - ((v - mn) / (mx - mn)) * plotH;
    const st = plotW / steps.length;
    const bw = Math.min(34, st * 0.58);

    let svg = `<svg viewBox="0 0 ${W} ${H}">`;
    for (let g = 0; g <= 3; g++) {
      const gy = padT + (g / 3) * plotH;
      const gv = mx - (g / 3) * (mx - mn);
      svg += `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${W - padR}" y2="${gy.toFixed(1)}" stroke="var(--chart-grid)" stroke-width="1"/>`;
      svg += `<text x="${padL - 5}" y="${(gy + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="var(--text-muted)">${fmtMoney(gv)}</text>`;
    }
    steps.forEach((s, i) => {
      const cx = padL + st * i + st / 2;
      const top = Math.min(yPx(s.start), yPx(s.end));
      const h = Math.max(2, Math.abs(yPx(s.end) - yPx(s.start)));
      svg += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${s.color}" rx="2"/>`;
      const disp = s.base ? fmtMoney(s.end) : fmtMoney(s.end - s.start);
      svg += `<text x="${cx.toFixed(1)}" y="${Math.max(11, top - 4).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--text-sec)">${disp}</text>`;
      svg += `<text x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="9.5" fill="var(--text-muted)">${s.label}</text>`;
    });
    svg += `</svg>`;
    container.innerHTML = svg;
  }

  function renderYoYFactorWaterfall(container, cur, prev) {
    if (!container) return null;
    if (!cur || !prev || !cur.revenue || !prev.revenue || cur.operating_profit === null || prev.operating_profit === null) {
      container.innerHTML = `<div class="empty-box">전년 동기 및 당기 영업이익 데이터가 모두 필요합니다.</div>`;
      return null;
    }

    const prevOp = prev.operating_profit;
    const curOp = cur.operating_profit;
    const prevRev = prev.revenue;
    const curRev = cur.revenue;
    const prevOpm = prevOp / prevRev;
    const volEffect = (curRev - prevRev) * prevOpm;
    const useOpex =
      cur.uses_op_expenses ||
      prev.uses_op_expenses ||
      cur.cogs === null ||
      prev.cogs === null ||
      cur.sga === null ||
      prev.sga === null;

    let bars = [];
    let calcDetails = [];

    if (useOpex) {
      const prevRate = (prevRev - prevOp) / prevRev;
      const curRate = (curRev - curOp) / curRev;
      const opexEffect = -(curRate - prevRate) * curRev;
      bars = [
        { label: `전기(${prev.label || prev.period})`, start: 0, end: prevOp, type: "base" },
        { label: "매출규모 효과", start: prevOp, end: prevOp + volEffect, delta: volEffect },
        { label: "영업비용률 효과", start: prevOp + volEffect, end: curOp, delta: opexEffect },
        { label: `당기(${cur.label || cur.period})`, start: 0, end: curOp, type: "base" },
      ];
      calcDetails = [
        {
          title: "1. 매출 규모 효과",
          formula: "(당기 매출 - 전기 매출) × 전기 영업이익률",
          nums: `(${fmtMoney(curRev)} - ${fmtMoney(prevRev)}) × ${(prevOpm * 100).toFixed(2)}%`,
          result: volEffect,
        },
        {
          title: "2. 영업비용률 변화 효과",
          formula: "-(당기 영업비용률 - 전기 영업비용률) × 당기 매출",
          nums: `-(${(curRate * 100).toFixed(2)}% - ${(prevRate * 100).toFixed(2)}%) × ${fmtMoney(curRev)}`,
          result: opexEffect,
        },
      ];
    } else {
      const prevCogsR = prev.cogs / prevRev;
      const curCogsR = cur.cogs / curRev;
      const prevSgaR = prev.sga / prevRev;
      const curSgaR = cur.sga / curRev;
      const cogsEffect = -(curCogsR - prevCogsR) * curRev;
      const sgaEffect = -(curSgaR - prevSgaR) * curRev;
      bars = [
        { label: `전기(${prev.label || prev.period})`, start: 0, end: prevOp, type: "base" },
        { label: "매출규모 효과", start: prevOp, end: prevOp + volEffect, delta: volEffect },
        { label: "원가율 효과", start: prevOp + volEffect, end: prevOp + volEffect + cogsEffect, delta: cogsEffect },
        {
          label: "판관비율 효과",
          start: prevOp + volEffect + cogsEffect,
          end: prevOp + volEffect + cogsEffect + sgaEffect,
          delta: sgaEffect,
        },
        { label: `당기(${cur.label || cur.period})`, start: 0, end: curOp, type: "base" },
      ];
      calcDetails = [
        {
          title: "1. 매출 규모 효과",
          formula: "(당기 매출 - 전기 매출) × 전기 영업이익률",
          nums: `(${fmtMoney(curRev)} - ${fmtMoney(prevRev)}) × ${(prevOpm * 100).toFixed(2)}%`,
          result: volEffect,
        },
        {
          title: "2. 매출원가율 효과 (원가율 하락 시 이익 +)",
          formula: "-(당기 원가율 - 전기 원가율) × 당기 매출",
          nums: `-(${(curCogsR * 100).toFixed(2)}% - ${(prevCogsR * 100).toFixed(2)}%) × ${fmtMoney(curRev)}`,
          result: cogsEffect,
        },
        {
          title: "3. 판관비율 효과 (판관비율 하락 시 이익 +)",
          formula: "-(당기 판관비율 - 전기 판관비율) × 당기 매출",
          nums: `-(${(curSgaR * 100).toFixed(2)}% - ${(prevSgaR * 100).toFixed(2)}%) × ${fmtMoney(curRev)}`,
          result: sgaEffect,
        },
      ];
    }

    const W = Math.max(300, Math.round(container.clientWidth || 620));
    const H = Math.max(195, Math.round(container.clientHeight || 235));
    const padL = 58;
    const padR = 18;
    const padT = 22;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const allY = [0];
    bars.forEach((b) => allY.push(b.start, b.end));
    let mn = Math.min(...allY);
    let mx = Math.max(...allY);
    const sp = Math.max(1, mx - mn);
    mn = mn < 0 ? mn - sp * 0.14 : 0;
    mx += sp * 0.16;
    const yPx = (v) => padT + plotH - ((v - mn) / (mx - mn)) * plotH;
    const st = plotW / bars.length;
    const bw = Math.min(64, st * 0.52);

    let svg = `<svg viewBox="0 0 ${W} ${H}">`;
    for (let g = 0; g <= 4; g++) {
      const gy = padT + (g / 4) * plotH;
      const gv = mx - (g / 4) * (mx - mn);
      svg += `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${W - padR}" y2="${gy.toFixed(1)}" stroke="var(--chart-grid)" stroke-width="1"/>`;
      svg += `<text x="${padL - 6}" y="${(gy + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--text-muted)">${fmtMoney(gv)}</text>`;
    }
    const y0 = yPx(0);
    svg += `<line x1="${padL}" y1="${y0.toFixed(1)}" x2="${W - padR}" y2="${y0.toFixed(1)}" stroke="var(--text-muted)" stroke-width="1"/>`;

    bars.forEach((b, i) => {
      const cx = padL + st * i + st / 2;
      const top = Math.min(yPx(b.start), yPx(b.end));
      const h = Math.max(2.5, Math.abs(yPx(b.end) - yPx(b.start)));
      const fill =
        b.type === "base" ? "var(--accent)" : b.delta >= 0 ? "var(--kr-up)" : "var(--kr-down)";
      if (i > 0) {
        const prevCx = padL + st * (i - 1) + st / 2;
        const connY = yPx(i === bars.length - 1 ? bars[i - 1].end : b.start);
        svg += `<line x1="${(prevCx + bw / 2).toFixed(1)}" y1="${connY.toFixed(1)}" x2="${(cx - bw / 2).toFixed(1)}" y2="${connY.toFixed(1)}" stroke="var(--text-muted)" stroke-dasharray="3,3" stroke-width="1"/>`;
      }
      svg += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${fill}" opacity="0.88" rx="3"/>`;
      const txt = b.type === "base" ? fmtMoney(b.end) : fmtSignedMoney(b.delta);
      svg += `<text x="${cx.toFixed(1)}" y="${Math.max(12, top - 6).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="700" fill="${fill}">${txt}</text>`;
      svg += `<text x="${cx.toFixed(1)}" y="${H - 11}" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--text-sec)">${b.label}</text>`;
    });
    svg += `</svg>`;
    container.innerHTML = svg;

    return {
      prevOp,
      curOp,
      diffOp: curOp - prevOp,
      prevPeriod: prev.label || prev.period,
      curPeriod: cur.label || cur.period,
      calcDetails,
    };
  }

  /* ==========================================================================
     4. Weekly Stock Price + Moving Averages (MA5, MA20, MA60) + Volume Histogram
     ========================================================================== */
  function renderStockTechnicalChart(container, prices, months = 36) {
    if (!container) return;
    if (!prices || prices.length < 3) {
      container.innerHTML = `<div class="empty-box">주간 주가 데이터가 없습니다.</div>`;
      return;
    }

    // Compute moving averages across full history first
    const enriched = prices.map((p, idx) => {
      const ma = (win) => {
        if (idx + 1 < win) return null;
        let s = 0;
        for (let k = idx - win + 1; k <= idx; k++) s += prices[k].close;
        return s / win;
      };
      return { ...p, ma5: ma(5), ma20: ma(20), ma60: ma(60) };
    });

    const cutoff = Date.now() - months * 30.5 * 86400e3;
    const vis = enriched.filter((p) => new Date(p.date).getTime() >= cutoff);
    const data = vis.length >= 4 ? vis : enriched.slice(-52);

    const W = Math.max(320, Math.round(container.clientWidth || 720));
    const H = Math.max(230, Math.round(container.clientHeight || 285));
    const padL = 60;
    const padR = 18;
    const padT = 18;
    const priceH = 180;
    const volTop = padT + priceH + 14;
    const volH = 44;
    const plotW = W - padL - padR;

    let minP = Infinity;
    let maxP = 0;
    let maxV = 1;
    let peakIdx = 0;
    let troughIdx = 0;

    data.forEach((d, i) => {
      if (d.close > maxP) {
        maxP = d.close;
        peakIdx = i;
      }
      if (d.close < minP) {
        minP = d.close;
        troughIdx = i;
      }
      [d.ma5, d.ma20, d.ma60].forEach((m) => {
        if (m) {
          minP = Math.min(minP, m);
          maxP = Math.max(maxP, m);
        }
      });
      maxV = Math.max(maxV, d.volume || 0);
    });
    const sp = Math.max(10, maxP - minP);
    minP = Math.max(0, minP - sp * 0.08);
    maxP += sp * 0.12;

    const xOf = (i) => padL + (i / Math.max(1, data.length - 1)) * plotW;
    const yOf = (v) => padT + priceH - ((v - minP) / (maxP - minP)) * priceH;

    let svg = `<svg viewBox="0 0 ${W} ${H}">`;
    for (let g = 0; g <= 4; g++) {
      const gy = padT + (g / 4) * priceH;
      const gv = maxP - (g / 4) * (maxP - minP);
      svg += `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${W - padR}" y2="${gy.toFixed(1)}" stroke="var(--chart-grid)" stroke-width="1"/>`;
      svg += `<text x="${padL - 6}" y="${(gy + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--text-muted)">${Math.round(gv).toLocaleString("ko-KR")}</text>`;
    }

    const drawMa = (key, color, width = 1.3) => {
      const pts = [];
      data.forEach((d, i) => {
        if (d[key]) pts.push(`${pts.length === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(d[key]).toFixed(1)}`);
      });
      if (pts.length > 1) {
        svg += `<path d="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="${width}" opacity="0.88"/>`;
      }
    };

    drawMa("ma60", "#10b981", 1.3);
    drawMa("ma20", "#f59e0b", 1.4);
    drawMa("ma5", "#8b5cf6", 1.4);

    // Main Close Area & Line
    const closeLine = data.map((d, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(d.close).toFixed(1)}`).join(" ");
    svg += `<path d="${closeLine}" fill="none" stroke="var(--chart-price)" stroke-width="2"/>`;

    // Peak & Trough labels
    const pk = data[peakIdx];
    const tr = data[troughIdx];
    if (pk) {
      svg += `<circle cx="${xOf(peakIdx).toFixed(1)}" cy="${yOf(pk.close).toFixed(1)}" r="3.2" fill="var(--kr-up)"/>`;
      svg += `<text x="${xOf(peakIdx).toFixed(1)}" y="${Math.max(11, yOf(pk.close) - 6).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--kr-up)">최고 ${pk.close.toLocaleString("ko-KR")}</text>`;
    }
    if (tr && troughIdx !== peakIdx) {
      svg += `<circle cx="${xOf(troughIdx).toFixed(1)}" cy="${yOf(tr.close).toFixed(1)}" r="3.2" fill="var(--kr-down)"/>`;
      svg += `<text x="${xOf(troughIdx).toFixed(1)}" y="${Math.min(padT + priceH - 2, yOf(tr.close) + 12).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--kr-down)">최저 ${tr.close.toLocaleString("ko-KR")}</text>`;
    }

    // Volume histogram
    const vw = Math.max(1.5, (plotW / data.length) * 0.65);
    data.forEach((d, i) => {
      const vh = ((d.volume || 0) / maxV) * volH;
      const prevC = i > 0 ? data[i - 1].close : d.open || d.close;
      const col = d.close >= prevC ? "var(--kr-up)" : "var(--kr-down)";
      svg += `<rect x="${(xOf(i) - vw / 2).toFixed(1)}" y="${(volTop + volH - vh).toFixed(1)}" width="${vw.toFixed(1)}" height="${Math.max(1, vh).toFixed(1)}" fill="${col}" opacity="0.48"/>`;
    });

    svg += `<line class="tech-cursor hidden" x1="0" y1="${padT}" x2="0" y2="${volTop + volH}" stroke="var(--accent)" stroke-dasharray="3,3" stroke-width="1.1"/>`;

    for (let k = 0; k < 6; k++) {
      const idx = Math.round((k / 5) * (data.length - 1));
      svg += `<text x="${xOf(idx).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--text-muted)">${data[idx].date.slice(2, 7).replace("-", ".")}</text>`;
    }
    svg += `</svg>`;
    container.innerHTML = svg;

    const svgEl = container.querySelector("svg");
    const cur = svgEl.querySelector(".tech-cursor");
    svgEl.addEventListener("mousemove", (ev) => {
      const rect = svgEl.getBoundingClientRect();
      const mx = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * W;
      let idx = Math.round(((mx - padL) / plotW) * (data.length - 1));
      idx = Math.max(0, Math.min(data.length - 1, idx));
      const d = data[idx];
      const cx = xOf(idx).toFixed(1);
      cur.setAttribute("x1", cx);
      cur.setAttribute("x2", cx);
      cur.classList.remove("hidden");
      showTooltip(
        ev,
        `<div style="font-weight:800;margin-bottom:3px;">${d.date} (주봉)</div>` +
          `<div>종가: <strong>${d.close.toLocaleString("ko-KR")}원</strong></div>` +
          (d.ma5 ? `<div>MA5(주): ${Math.round(d.ma5).toLocaleString("ko-KR")}원</div>` : "") +
          (d.ma20 ? `<div>MA20(주): ${Math.round(d.ma20).toLocaleString("ko-KR")}원</div>` : "") +
          `<div>거래량: ${(d.volume || 0).toLocaleString("ko-KR")}</div>`
      );
    });
    svgEl.addEventListener("mouseleave", () => {
      cur.classList.add("hidden");
      hideTooltip();
    });
  }

  /* ==========================================================================
     5. Portfolio Donut Allocation Chart
     ========================================================================== */
  function renderDonutChart(container, slices) {
    if (!container) return;
    const total = slices.reduce((a, s) => a + s.value, 0);
    if (!slices.length || total <= 0) {
      container.innerHTML = `<div class="empty-box">표시할 자산 비중이 없습니다.</div>`;
      return;
    }
    const palette = ["#5b42f3", "#2bb6a3", "#f59e0b", "#ec4899", "#3b82f6", "#84cc16", "#f97316", "#64748b"];
    const R = 70;
    const rIn = 44;
    const cx = 100;
    const cy = 95;
    let angle = -Math.PI / 2;
    let paths = "";

    slices.forEach((s, i) => {
      const frac = s.value / total;
      const sweep = Math.min(Math.PI * 1.9999, frac * Math.PI * 2);
      const a2 = angle + sweep;
      const large = sweep > Math.PI ? 1 : 0;
      const x1 = cx + R * Math.cos(angle);
      const y1 = cy + R * Math.sin(angle);
      const x2 = cx + R * Math.cos(a2);
      const y2 = cy + R * Math.sin(a2);
      const xi1 = cx + rIn * Math.cos(a2);
      const yi1 = cy + rIn * Math.sin(a2);
      const xi2 = cx + rIn * Math.cos(angle);
      const yi2 = cy + rIn * Math.sin(angle);
      const col = palette[i % palette.length];
      s._color = col;
      s._pct = frac * 100;
      paths += `<path d="M${x1.toFixed(2)},${y1.toFixed(2)} A${R},${R} 0 ${large} 1 ${x2.toFixed(2)},${y2.toFixed(2)} L${xi1.toFixed(2)},${yi1.toFixed(2)} A${rIn},${rIn} 0 ${large} 0 ${xi2.toFixed(2)},${yi2.toFixed(2)} Z" fill="${col}"/>`;
      angle = a2;
    });

    const legend = slices
      .map(
        (s) =>
          `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;padding:3px 0;">` +
          `<span style="display:inline-flex;align-items:center;gap:6px;"><span class="legend-dot" style="background:${s._color}"></span>${s.label}</span>` +
          `<strong>${s._pct.toFixed(1)}%</strong>` +
          `</div>`
      )
      .join("");

    container.innerHTML =
      `<div style="display:grid;grid-template-columns:195px 1fr;align-items:center;gap:10px;">` +
      `<svg viewBox="0 0 200 190" style="width:190px;height:180px;">${paths}` +
      `<text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="10.5" fill="var(--text-muted)">총 평가자산</text>` +
      `<text x="${cx}" y="${cy + 13}" text-anchor="middle" font-size="12.5" font-weight="800" fill="var(--text-main)">${fmtMoney(total)}</text>` +
      `</svg>` +
      `<div>${legend}</div>` +
      `</div>`;
  }

  window.MyDartCharts = {
    fmtMoney,
    fmtTableMoney,
    fmtSignedMoney,
    fmtUsd,
    fmtYoY,
    getActiveShareCount,
    buildFinancialSeries,
    renderComboChart,
    renderValuationBandChart,
    renderIncomeStructureMiniWaterfall,
    renderYoYFactorWaterfall,
    renderStockTechnicalChart,
    renderDonutChart,
  };
})();
