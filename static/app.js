(() => {
  const METRICS = [
    { key: "revenue", label: "매출" },
    { key: "cogs", label: "매출원가" },
    { key: "sga", label: "판관비" },
    { key: "operating_profit", label: "영업이익" },
    { key: "ebt", label: "세전이익" },
    { key: "net_income", label: "순이익" },
  ];
  const LINE_COLORS = ["#0a0a0a", "#1f5fbf", "#2a7d5f"];
  const STOCK_COLOR = "#a8651a";
  const UP_COLOR = "#d63a26";
  const DOWN_COLOR = "#1f5fbf";

  let appData = null;
  let isStaticMode = false;
  let selectedCode = "";
  let selectedYear = null;
  let selectedQuarter = null;
  let selectedMetrics = ["operating_profit"];
  let showStock = true;
  let lastWaterfall = null;
  let briefingAbortKey = "";

  const $ = (id) => document.getElementById(id);

  function fmtShort(val) {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    const sign = val < 0 ? "-" : "";
    const abs = Math.abs(val);
    if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(1)}조`;
    if (abs >= 1e8) return `${sign}${Math.round(abs / 1e8).toLocaleString("ko-KR")}억`;
    if (abs >= 1e4) return `${sign}${Math.round(abs / 1e4).toLocaleString("ko-KR")}만`;
    return `${sign}${Math.round(abs).toLocaleString("ko-KR")}`;
  }

  function fmtSignedShort(val) {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    const prefix = val > 0 ? "+" : "";
    return `${prefix}${fmtShort(val)}`;
  }

  function fmtPct(val) {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    return `${(val * 100).toFixed(1)}%`;
  }

  function fmtDelta(cur, prev) {
    if (cur === null || cur === undefined || prev === null || prev === undefined) {
      return { text: "—", cls: "val-flat" };
    }
    if (prev <= 0 && cur > 0) return { text: "흑자 전환", cls: "val-up" };
    if (prev > 0 && cur < 0) return { text: "적자 전환", cls: "val-down" };
    if (prev < 0 && cur < 0) {
      return cur > prev
        ? { text: "적자 축소", cls: "val-up" }
        : { text: "적자 확대", cls: "val-down" };
    }
    if (prev === 0) return { text: "—", cls: "val-flat" };
    if (cur / prev >= 3.0) {
      return { text: `${(cur / prev).toFixed(1)}배`, cls: "val-up" };
    }
    const pct = ((cur - prev) / Math.abs(prev)) * 100;
    const sign = pct > 0 ? "+" : "";
    return {
      text: `${sign}${pct.toFixed(1)}%`,
      cls: pct > 0 ? "val-up" : pct < 0 ? "val-down" : "val-flat",
    };
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getCurrentCompany() {
    if (!appData || !selectedCode) return null;
    return appData.companies?.[selectedCode] || null;
  }

  function getSelectableQuarters(comp) {
    const q12 = comp?.quarters_12 || [];
    // 최근 8개 분기까지 선택 가능
    return q12.slice(-8);
  }

  function findRow(comp, period) {
    const all = comp?.quarters || [];
    return all.find((r) => r.period === period) || null;
  }

  function getPrevYearRow(comp, row) {
    if (!row) return null;
    return findRow(comp, `${Number(row.year) - 1}Q${row.quarter}`);
  }

  function getPrevQuarterRow(comp, row) {
    if (!row) return null;
    const y = Number(row.year);
    const q = Number(row.quarter);
    return findRow(comp, q === 1 ? `${y - 1}Q4` : `${y}Q${q - 1}`);
  }

  function renderSidebar() {
    const list = $("companyList");
    list.innerHTML = "";
    const order = appData?.companies_order || [];
    if (order.length === 0) {
      list.innerHTML = `<div class="empty-state" style="padding:14px 16px;color:#8f8f8a;">위 입력칸에서 기업을 추가해 주세요.</div>`;
      return;
    }
    order.forEach((code) => {
      const comp = appData.companies?.[code];
      if (!comp) return;
      const btn = document.createElement("div");
      btn.setAttribute("role", "button");
      btn.setAttribute("tabindex", "0");
      btn.className = `company-item${code === selectedCode ? " active" : ""}`;
      btn.innerHTML = `
        <div class="company-item-info">
          <span class="company-item-name">${escapeHtml(comp.company.name)}</span>
          <span class="company-item-code">${escapeHtml(code)}</span>
        </div>
        <button type="button" class="company-delete-btn" title="${escapeHtml(comp.company.name)} 삭제" aria-label="${escapeHtml(comp.company.name)} 삭제">×</button>
      `;
      btn.addEventListener("click", (e) => {
        if (e.target.closest(".company-delete-btn")) return;
        selectedCode = code;
        syncDefaultPeriodForCompany();
        renderAll();
      });
      btn.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          selectedCode = code;
          syncDefaultPeriodForCompany();
          renderAll();
        }
      });
      btn.querySelector(".company-delete-btn").addEventListener("click", (e) => {
        e.stopPropagation();
        deleteCompany(code, comp.company.name);
      });
      list.appendChild(btn);
    });
  }

  function showAddMsg(text, isOk = false) {
    const el = $("addCompanyMsg");
    if (!text) {
      el.classList.add("hidden");
      el.textContent = "";
      return;
    }
    el.textContent = text;
    el.classList.toggle("ok", isOk);
    el.classList.remove("hidden");
  }

  async function addCompany({ name = "", stock_code = "" }) {
    const btn = $("addCompanyBtn");
    const input = $("addCompanyInput");
    const results = $("searchResults");
    if (!name && !stock_code) return;
    btn.disabled = true;
    btn.textContent = "추가중";
    results.classList.add("hidden");
    showAddMsg("실적을 받아오는 중입니다…", true);
    try {
      const resp = await fetch("/api/companies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, stock_code }),
      });
      const json = await resp.json();
      if (!resp.ok) {
        showAddMsg(json.error || "기업을 추가하지 못했습니다.", false);
        return;
      }
      appData = json.data;
      selectedCode = json.stock_code;
      syncDefaultPeriodForCompany();
      renderAll();
      input.value = "";
      showAddMsg(`${json.name} 추가 완료`, true);
      setTimeout(() => showAddMsg(""), 2500);
    } catch {
      showAddMsg("서버와 연결하지 못했습니다.", false);
    } finally {
      btn.disabled = false;
      btn.textContent = "추가";
    }
  }

  async function deleteCompany(code, name) {
    if (!confirm(`${name} (${code})를 목록에서 삭제할까요?`)) return;
    try {
      const resp = await fetch("/api/companies/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stock_code: code }),
      });
      const json = await resp.json();
      if (!resp.ok) {
        showAddMsg(json.error || "삭제하지 못했습니다.", false);
        return;
      }
      appData = json.data;
      if (selectedCode === code) {
        selectedCode = appData.companies_order?.[0] || "";
        syncDefaultPeriodForCompany();
      }
      renderAll();
      showAddMsg(`${name} 삭제됨`, true);
      setTimeout(() => showAddMsg(""), 2000);
    } catch {
      showAddMsg("서버와 연결하지 못했습니다.", false);
    }
  }

  function syncDefaultPeriodForCompany() {
    const comp = getCurrentCompany();
    const sel = getSelectableQuarters(comp);
    if (sel.length === 0) {
      selectedYear = new Date().getFullYear();
      selectedQuarter = 3;
      return;
    }
    const latest = sel[sel.length - 1];
    selectedYear = Number(latest.year);
    selectedQuarter = Number(latest.quarter);
  }

  function renderPeriodControls() {
    const comp = getCurrentCompany();
    const sel = getSelectableQuarters(comp);
    const yearsSet = new Set(sel.map((r) => Number(r.year)));
    if (yearsSet.size === 0) yearsSet.add(new Date().getFullYear());
    const years = Array.from(yearsSet).sort((a, b) => b - a);

    const yearSelect = $("yearSelect");
    yearSelect.innerHTML = "";
    years.forEach((y) => {
      const opt = document.createElement("option");
      opt.value = String(y);
      opt.textContent = `${y}년`;
      if (y === selectedYear) opt.selected = true;
      yearSelect.appendChild(opt);
    });
    if (!years.includes(selectedYear)) selectedYear = years[0];

    const availPeriods = new Set(sel.map((r) => r.period));
    document.querySelectorAll(".q-btn").forEach((btn) => {
      const q = Number(btn.dataset.q);
      const p = `${selectedYear}Q${q}`;
      const ok = availPeriods.has(p);
      btn.disabled = !ok;
      btn.classList.toggle("active", ok && q === selectedQuarter);
    });

    if (sel.length > 0 && !availPeriods.has(`${selectedYear}Q${selectedQuarter}`)) {
      const inYear = sel.filter((r) => Number(r.year) === selectedYear);
      const fallback = inYear.length ? inYear[inYear.length - 1] : sel[sel.length - 1];
      selectedYear = Number(fallback.year);
      selectedQuarter = Number(fallback.quarter);
      renderPeriodControls();
    }
  }

  function renderKpis(comp, cur, prev) {
    $("heroCode").textContent = comp?.company?.stock_code || "—";
    $("heroSector").textContent = comp?.company?.sector || "";
    $("heroName").textContent = comp?.company?.name || "—";
    const fsLabel = cur?.fs_div === "OFS" ? "별도" : "연결";
    $("heroPeriod").textContent = cur
      ? `${cur.year}년 ${cur.quarter}분기 · ${fsLabel} 3개월${cur.is_derived_q4 ? " (연간-9월)" : ""}`
      : "DART 실적 수집 대기 중";

    // Revenue
    $("revVal").textContent = cur ? fmtShort(cur.revenue) : "—";
    $("revPrev").textContent = prev ? `전년 ${fmtShort(prev.revenue)}` : "전년 —";
    const rD = cur && prev ? fmtDelta(cur.revenue, prev.revenue) : { text: "—", cls: "val-flat" };
    $("revDelta").textContent = rD.text;
    $("revDelta").className = `kpi-delta ${rD.cls}`;

    // Operating Profit
    $("opVal").textContent = cur ? fmtShort(cur.operating_profit) : "—";
    const opm = cur && cur.revenue ? cur.operating_profit / cur.revenue : null;
    $("opMargin").textContent = opm !== null ? `이익률 ${(opm * 100).toFixed(1)}%` : "이익률 —";
    const oD = cur && prev ? fmtDelta(cur.operating_profit, prev.operating_profit) : { text: "—", cls: "val-flat" };
    $("opDelta").textContent = oD.text;
    $("opDelta").className = `kpi-delta ${oD.cls}`;

    // Net Income
    $("netVal").textContent = cur ? fmtShort(cur.net_income) : "—";
    const nim = cur && cur.revenue ? cur.net_income / cur.revenue : null;
    $("netMargin").textContent = nim !== null ? `순이익률 ${(nim * 100).toFixed(1)}%` : "순이익률 —";
    const nD = cur && prev ? fmtDelta(cur.net_income, prev.net_income) : { text: "—", cls: "val-flat" };
    $("netDelta").textContent = nD.text;
    $("netDelta").className = `kpi-delta ${nD.cls}`;
  }

  function renderMetricChecklist() {
    const box = $("metricCheckList");
    box.innerHTML = "";
    METRICS.forEach((m) => {
      const idx = selectedMetrics.indexOf(m.key);
      const checked = idx !== -1;
      const color = checked ? LINE_COLORS[idx] : "#cccccc";
      const label = document.createElement("label");
      label.className = "metric-check";
      label.innerHTML = `
        <input type="checkbox" ${checked ? "checked" : ""} />
        <span class="swatch" style="background:${color}"></span>
        <span>${m.label}</span>
      `;
      label.querySelector("input").addEventListener("change", (e) => {
        if (e.target.checked) {
          if (selectedMetrics.length >= 3) {
            e.target.checked = false;
            return;
          }
          selectedMetrics.push(m.key);
        } else {
          if (selectedMetrics.length <= 1) {
            e.target.checked = true;
            return;
          }
          selectedMetrics = selectedMetrics.filter((k) => k !== m.key);
        }
        renderMetricChecklist();
        const comp = getCurrentCompany();
        const cur = findRow(comp, `${selectedYear}Q${selectedQuarter}`);
        const prev = getPrevYearRow(comp, cur);
        renderTrendChart(comp, cur, prev);
      });
      box.appendChild(label);
    });
  }

  function periodToDate(period) {
    const y = Number(period.slice(0, 4));
    const q = Number(period.slice(5));
    const m = q * 3;
    return new Date(y, m - 1, 28).getTime();
  }

  function renderTrendChart(comp, cur, prev) {
    const svg = $("trendChart");
    const summaryEl = $("trendSummary");
    const q12 = comp?.quarters_12 || [];
    const prices = comp?.prices || [];
    const W = 680, H = 270;
    const padL = 56, padR = showStock ? 60 : 20, padT = 22, padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    // 상단 오른쪽: 고른 지표 이름 + 이번 분기 숫자
    const chips = [];
    selectedMetrics.forEach((mk, i) => {
      const meta = METRICS.find((x) => x.key === mk);
      const val = cur ? fmtShort(cur[mk]) : "—";
      chips.push(
        `<span class="trend-chip"><span class="swatch" style="background:${LINE_COLORS[i]}"></span>${meta.label} <strong>${val}</strong></span>`
      );
    });
    if (showStock && prices.length) {
      const lastP = prices[prices.length - 1].close;
      chips.push(
        `<span class="trend-chip"><span class="swatch" style="background:${STOCK_COLOR}"></span>주가 <strong>${lastP.toLocaleString("ko-KR")}원</strong></span>`
      );
    }
    summaryEl.innerHTML = chips.join("");

    let html = "";
    // 실적 데이터가 없는 경우 주가만 먼저 그려줌
    if (q12.length === 0) {
      if (prices.length > 0 && showStock) {
        const vals = prices.map((p) => p.close);
        const minP = Math.min(...vals) * 0.92;
        const maxP = Math.max(...vals) * 1.06;
        const sx = (i) => padL + (i / Math.max(1, prices.length - 1)) * plotW;
        const sy = (v) => padT + plotH - ((v - minP) / Math.max(1, maxP - minP)) * plotH;

        for (let g = 0; g <= 4; g++) {
          const gy = padT + (g / 4) * plotH;
          const gv = maxP - (g / 4) * (maxP - minP);
          html += `<line x1="${padL}" y1="${gy}" x2="${W - padR}" y2="${gy}" stroke="#ebebea" stroke-width="1"/>`;
          html += `<text x="${W - padR + 6}" y="${gy + 4}" font-size="10" fill="${STOCK_COLOR}">${Math.round(gv).toLocaleString("ko-KR")}</text>`;
        }
        const dPath = prices.map((p, i) => `${i === 0 ? "M" : "L"}${sx(i).toFixed(1)},${sy(p.close).toFixed(1)}`).join(" ");
        html += `<path d="${dPath}" fill="none" stroke="${STOCK_COLOR}" stroke-width="1.8"/>`;
        html += `<text x="${padL + plotW / 2}" y="${padT + 14}" text-anchor="middle" font-size="11" fill="#666662">최근 3년 주간 주가 (DART 실적은 API 키 연결 후 표시됩니다)</text>`;
        // x축 날짜 레이블
        [0, Math.floor(prices.length / 2), prices.length - 1].forEach((idx) => {
          const p = prices[idx];
          if (!p) return;
          html += `<text x="${sx(idx)}" y="${H - 12}" text-anchor="middle" font-size="10" fill="#8a8a84">${p.date.slice(0, 7)}</text>`;
        });
      } else {
        html += `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" font-size="12" fill="#94948f">표시할 데이터가 없습니다.</text>`;
      }
      svg.innerHTML = html;
      return;
    }

    // 왼쪽 축 (재무 지표) 스케일
    const finVals = [];
    q12.forEach((row) => {
      selectedMetrics.forEach((mk) => {
        if (row[mk] !== null && row[mk] !== undefined) finVals.push(Number(row[mk]));
      });
    });
    let fMin = finVals.length ? Math.min(...finVals) : 0;
    let fMax = finVals.length ? Math.max(...finVals) : 1;
    if (fMin > 0) fMin = Math.max(0, fMin - (fMax - fMin) * 0.15);
    const fSpan = Math.max(1, fMax - fMin);
    fMin -= fSpan * 0.08;
    fMax += fSpan * 0.14;

    const xOfIdx = (i) => padL + (q12.length === 1 ? plotW / 2 : (i / (q12.length - 1)) * plotW);
    const yFin = (v) => padT + plotH - ((v - fMin) / Math.max(1, fMax - fMin)) * plotH;

    // 가로 눈금선
    for (let g = 0; g <= 4; g++) {
      const gy = padT + (g / 4) * plotH;
      const gv = fMax - (g / 4) * (fMax - fMin);
      html += `<line x1="${padL}" y1="${gy}" x2="${W - padR}" y2="${gy}" stroke="#ecece9" stroke-width="1"/>`;
      html += `<text x="${padL - 6}" y="${gy + 4}" text-anchor="end" font-size="10" fill="#666662">${fmtShort(gv)}</text>`;
    }

    // 0 기준선 강조
    if (fMin < 0 && fMax > 0) {
      const y0 = yFin(0);
      html += `<line x1="${padL}" y1="${y0}" x2="${W - padR}" y2="${y0}" stroke="#9a9a94" stroke-width="1"/>`;
    }

    // 시간 범위 (잠정실적 공시일 점선 + 주가 오버레이)
    const tStart = periodToDate(q12[0].period) - 45 * 86400e3;
    const tEnd = periodToDate(q12[q12.length - 1].period) + 60 * 86400e3;
    const xOfTime = (ts) => padL + ((ts - tStart) / Math.max(1, tEnd - tStart)) * plotW;

    // 잠정실적 공시일 세로 점선
    const earningsDates = comp?.earnings_dates || {};
    q12.forEach((row) => {
      const ed = row.announcement_date || earningsDates[row.period];
      if (!ed) return;
      const ts = new Date(ed).getTime();
      if (ts < tStart || ts > tEnd) return;
      const x = xOfTime(ts);
      html += `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" stroke="#b6b6b0" stroke-width="1" stroke-dasharray="3,3"/>`;
    });

    // 주가 선 (오른쪽 눈금)
    if (showStock && prices.length > 1) {
      const visPrices = prices.filter((p) => {
        const ts = new Date(p.date).getTime();
        return ts >= tStart && ts <= tEnd;
      });
      if (visPrices.length > 1) {
        const pVals = visPrices.map((p) => p.close);
        const pMin = Math.min(...pVals) * 0.92;
        const pMax = Math.max(...pVals) * 1.06;
        const yStock = (v) => padT + plotH - ((v - pMin) / Math.max(1, pMax - pMin)) * plotH;
        const pPath = visPrices
          .map((p, i) => `${i === 0 ? "M" : "L"}${xOfTime(new Date(p.date).getTime()).toFixed(1)},${yStock(p.close).toFixed(1)}`)
          .join(" ");
        html += `<path d="${pPath}" fill="none" stroke="${STOCK_COLOR}" stroke-width="1.4" opacity="0.9"/>`;
        for (let g = 0; g <= 4; g += 2) {
          const gy = padT + (g / 4) * plotH;
          const gv = pMax - (g / 4) * (pMax - pMin);
          html += `<text x="${W - padR + 6}" y="${gy + 4}" font-size="10" fill="${STOCK_COLOR}">${Math.round(gv / 1000)}천</text>`;
        }
      }
    }

    // 선택된 재무 지표 선 + 점 (이번 분기와 전년 같은 분기에만 숫자 라벨!)
    selectedMetrics.forEach((mk, mi) => {
      const color = LINE_COLORS[mi];
      const pts = [];
      q12.forEach((row, idx) => {
        if (row[mk] === null || row[mk] === undefined) return;
        pts.push({ idx, row, x: xOfIdx(idx), y: yFin(Number(row[mk])), val: Number(row[mk]) });
      });
      if (pts.length) {
        const path = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
        html += `<path d="${path}" fill="none" stroke="${color}" stroke-width="${mi === 0 ? 2.2 : 1.7}"/>`;
        pts.forEach((p) => {
          const isCur = cur && p.row.period === cur.period;
          const isPrev = prev && p.row.period === prev.period;
          const r = isCur || isPrev ? 4 : 2.3;
          html += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r}" fill="${isCur ? UP_COLOR : color}"/>`;
          if (isCur || isPrev) {
            const labelY = p.y < padT + 18 ? p.y + 15 : p.y - 8;
            html += `<text x="${p.x.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="700" fill="${isCur ? UP_COLOR : color}">${fmtShort(p.val)}</text>`;
          }
        });
      }
    });

    // x축 분기 라벨
    q12.forEach((row, idx) => {
      const x = xOfIdx(idx);
      const isCur = cur && row.period === cur.period;
      html += `<text x="${x.toFixed(1)}" y="${H - 12}" text-anchor="middle" font-size="10" font-weight="${isCur ? 700 : 500}" fill="${isCur ? "#111" : "#777"}">${row.period.slice(2)}</text>`;
    });

    svg.innerHTML = html;

    // 툴팁 인터랙션
    const tooltip = $("trendTooltip");
    svg.onmousemove = (e) => {
      const rect = svg.getBoundingClientRect();
      const mx = ((e.clientX - rect.left) / rect.width) * W;
      let nearestIdx = 0;
      let best = Infinity;
      q12.forEach((_, idx) => {
        const d = Math.abs(xOfIdx(idx) - mx);
        if (d < best) {
          best = d;
          nearestIdx = idx;
        }
      });
      const r = q12[nearestIdx];
      if (!r) return;
      const lines = [`<strong>${r.period}</strong>${r.announcement_date ? ` (잠정 ${r.announcement_date})` : ""}`];
      selectedMetrics.forEach((mk, mi) => {
        const m = METRICS.find((x) => x.key === mk);
        lines.push(`<span style="color:${LINE_COLORS[mi]}">●</span> ${m.label}: ${fmtShort(r[mk])}`);
      });
      tooltip.innerHTML = lines.join("<br>");
      tooltip.classList.remove("hidden");
      const tx = Math.min(rect.width - 170, Math.max(8, e.clientX - rect.left + 12));
      tooltip.style.left = `${tx}px`;
      tooltip.style.top = `10px`;
    };
    svg.onmouseleave = () => tooltip.classList.add("hidden");
  }

  function buildLocalNumericSummary(cur, prev) {
    if (!cur) return "DART API 키가 연결되면 최근 12개 분기 실적을 자동으로 불러와 요약해 드려요.";
    if (!prev) return "전년 같은 분기 비교 데이터가 아직 없어 요약 문장을 만들지 않았어요.";
    const rD = fmtDelta(cur.revenue, prev.revenue);
    const oD = fmtDelta(cur.operating_profit, prev.operating_profit);
    const nD = fmtDelta(cur.net_income, prev.net_income);
    return `매출은 ${rD.text}, 영업이익은 ${oD.text} 변동했어요. 순이익은 ${nD.text} 기록했어요.`;
  }

  function renderBriefing(comp, cur, prev, qoq) {
    const btn = $("fetchBriefingBtn");
    const summaryEl = $("briefingSummary");
    const reasonsEl = $("briefingReasons");
    const qoqEl = $("briefingQoq");
    const nextEl = $("briefingNext");

    if (!cur) {
      summaryEl.textContent = buildLocalNumericSummary(null, null);
      reasonsEl.innerHTML = `<li class="empty-state">이 폴더의 .env 파일에 DART_API_KEY를 넣거나 Mac에서 '나만의 DART.app'을 실행하면 ~/.zshrc의 키로 자동 수집합니다.</li>`;
      qoqEl.textContent = "—";
      nextEl.textContent = "—";
      btn.disabled = true;
      return;
    }

    btn.disabled = false;
    const cacheKey = `${comp.company.stock_code}_${cur.period}`;
    const cached = (appData.briefings_cache || {})[cacheKey];
    const sel = getSelectableQuarters(comp);
    const isLatest = sel.length && sel[sel.length - 1].period === cur.period;

    if (cached && cached.rcept_no === (cur.rcept_no || "")) {
      applyBriefingObj(cached);
      btn.textContent = "다시 찾기";
    } else if (isStaticMode) {
      summaryEl.textContent = buildLocalNumericSummary(cur, prev);
      reasonsEl.innerHTML = `<li class="empty-state">웹 정적 모드에서는 최근 분기 브리핑을 자동 갱신 시 사전 수집해 표시해요.</li>`;
      qoqEl.textContent = qoq ? `${qoq.period} 대비 영업이익 ${fmtShort(qoq.operating_profit)} → ${fmtShort(cur.operating_profit)}` : "—";
      nextEl.textContent = "다음 분기 매출 성장세와 영업이익률 추이를 확인하세요.";
    } else {
      summaryEl.textContent = buildLocalNumericSummary(cur, prev);
      reasonsEl.innerHTML = `<li class="empty-state">${isLatest ? "최근 분기 근거 기사를 확인하고 있어요..." : "지난 분기 브리핑은 '브리핑 찾기' 단추를 누르면 조회해요."}</li>`;
      qoqEl.textContent = qoq ? `${qoq.period} 대비 영업이익 ${fmtShort(qoq.operating_profit)} → ${fmtShort(cur.operating_profit)}` : "—";
      nextEl.textContent = "다음 분기 매출 성장세와 영업이익률 추이를 확인하세요.";
      btn.textContent = "브리핑 찾기";
      if (isLatest) {
        fetchBriefingFromServer(comp.company.stock_code, cur.period, false);
      }
    }
  }

  function applyBriefingObj(obj) {
    $("briefingSummary").textContent = obj.summary || "—";
    const ul = $("briefingReasons");
    const reasons = obj.reasons || [];
    if (!reasons.length) {
      ul.innerHTML = `<li class="empty-state">${escapeHtml(obj.no_verified_news_msg || "검증된 실적 발표 이후 기사를 찾지 못했어요.")}</li>`;
    } else {
      ul.innerHTML = reasons
        .map((r) => {
          const isUp = r.direction === "up";
          return `
            <li class="reason-item">
              <span class="reason-arrow ${isUp ? "up" : "down"}">${isUp ? "▲" : "▼"}</span>
              <div class="reason-content">
                <div>${escapeHtml(r.text)}</div>
                <div class="reason-source">
                  <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.media)} · ${escapeHtml(r.date)}</a>
                </div>
              </div>
            </li>
          `;
        })
        .join("");
    }
    $("briefingQoq").textContent = obj.qoq_line || "—";
    $("briefingNext").textContent = obj.next_watch || "—";
  }

  async function fetchBriefingFromServer(code, period, force) {
    const reqKey = `${code}_${period}_${force ? "f" : "c"}`;
    briefingAbortKey = reqKey;
    const btn = $("fetchBriefingBtn");
    btn.disabled = true;
    btn.textContent = "찾는 중…";
    try {
      const resp = await fetch(`/api/briefing?code=${encodeURIComponent(code)}&period=${encodeURIComponent(period)}&force=${force ? "1" : "0"}`);
      if (!resp.ok) throw new Error("브리핑 조회 실패");
      const obj = await resp.json();
      if (appData) {
        appData.briefings_cache = appData.briefings_cache || {};
        appData.briefings_cache[`${code}_${period}`] = obj;
      }
      if (briefingAbortKey === reqKey) {
        applyBriefingObj(obj);
      }
    } catch (e) {
      $("briefingReasons").innerHTML = `<li class="empty-state">기사를 가져오지 못했어요. 잠시 후 다시 시도해 주세요.</li>`;
    } finally {
      btn.disabled = false;
      btn.textContent = "다시 찾기";
    }
  }

  function renderIncomeStatement(cur, prev) {
    const tbody = $("isTableBody");
    const noteEl = $("reconcileNote");
    if (!cur) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-state" style="text-align:center;">DART 실적 데이터가 아직 없습니다.</td></tr>`;
      noteEl.textContent = "";
      return;
    }
    noteEl.textContent = cur.reconcile_note || "";

    const useOpex = cur.uses_op_expenses || (cur.cogs === null && cur.sga === null && cur.op_expenses !== null);
    const grossC = cur.revenue !== null && cur.cogs !== null ? cur.revenue - cur.cogs : null;
    const grossP = prev && prev.revenue !== null && prev.cogs !== null ? prev.revenue - prev.cogs : null;

    const rows = useOpex
      ? [
          { label: "매출액", c: cur.revenue, p: prev?.revenue, cls: "row-total" },
          { label: "영업비용", c: cur.op_expenses, p: prev?.op_expenses, invert: true },
          { label: "영업이익", c: cur.operating_profit, p: prev?.operating_profit, cls: "row-total" },
          { label: "세전이익", c: cur.ebt, p: prev?.ebt },
          { label: "순이익", c: cur.net_income, p: prev?.net_income, cls: "row-final" },
        ]
      : [
          { label: "매출액", c: cur.revenue, p: prev?.revenue, cls: "row-total" },
          { label: "매출원가", c: cur.cogs, p: prev?.cogs, invert: true },
          { label: "매출총이익", c: grossC, p: grossP },
          { label: "판매비와관리비", c: cur.sga, p: prev?.sga, invert: true },
          { label: "영업이익", c: cur.operating_profit, p: prev?.operating_profit, cls: "row-total" },
          { label: "세전이익", c: cur.ebt, p: prev?.ebt },
          { label: "순이익", c: cur.net_income, p: prev?.net_income, cls: "row-final" },
        ];

    tbody.innerHTML = rows
      .map((r) => {
        const cShare = cur.revenue && r.c !== null && r.c !== undefined ? r.c / cur.revenue : null;
        const pShare = prev?.revenue && r.p !== null && r.p !== undefined ? r.p / prev.revenue : null;
        const diff = r.c !== null && r.c !== undefined && r.p !== null && r.p !== undefined ? r.c - r.p : null;
        const dInfo = fmtDelta(r.c, r.p);
        const diffCls = diff === null ? "val-flat" : diff > 0 ? (r.invert ? "val-down" : "val-up") : diff < 0 ? (r.invert ? "val-up" : "val-down") : "val-flat";
        const pctCls = r.invert ? (dInfo.cls === "val-up" ? "val-down" : dInfo.cls === "val-down" ? "val-up" : "val-flat") : dInfo.cls;
        return `
          <tr class="${r.cls || ""}">
            <td class="col-item">${r.label}</td>
            <td>${fmtShort(r.c)}</td>
            <td>${fmtPct(cShare)}</td>
            <td>${fmtShort(r.p)}</td>
            <td>${fmtPct(pShare)}</td>
            <td class="${diffCls}">${fmtSignedShort(diff)}</td>
            <td class="${pctCls}">${dInfo.text}</td>
          </tr>
        `;
      })
      .join("");
  }

  function renderWaterfall(cur, prev) {
    const svg = $("wfChart");
    const cap = $("wfCaption");
    const W = 640, H = 245;
    const padL = 56, padR = 20, padT = 26, padB = 40;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    if (!cur || !prev || !cur.revenue || !prev.revenue || cur.operating_profit === null || prev.operating_profit === null) {
      svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" font-size="12" fill="#94948f">전년 같은 분기와 당기 영업이익 데이터가 모두 필요합니다.</text>`;
      cap.textContent = "";
      lastWaterfall = null;
      return;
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
      const prevCost = prevRev - prevOp;
      const curCost = curRev - curOp;
      const prevRate = prevCost / prevRev;
      const curRate = curCost / curRev;
      const opexEffect = -(curRate - prevRate) * curRev;
      bars = [
        { label: `전년\n(${prev.period})`, start: 0, end: prevOp, type: "base" },
        { label: "판매 규모", start: prevOp, end: prevOp + volEffect, type: volEffect >= 0 ? "up" : "down", delta: volEffect },
        { label: "영업비용률", start: prevOp + volEffect, end: prevOp + volEffect + opexEffect, type: opexEffect >= 0 ? "up" : "down", delta: opexEffect },
        { label: `당기\n(${cur.period})`, start: 0, end: curOp, type: "base" },
      ];
      calcDetails = [
        {
          title: "1. 판매 규모 효과",
          formula: "(당기 매출 - 전기 매출) × 전기 영업이익률",
          nums: `(${fmtShort(curRev)} - ${fmtShort(prevRev)}) × ${(prevOpm * 100).toFixed(2)}%`,
          result: volEffect,
        },
        {
          title: "2. 영업비용률 효과",
          formula: "-(당기 영업비용률 - 전기 영업비용률) × 당기 매출",
          nums: `-(${(curRate * 100).toFixed(2)}% - ${(prevRate * 100).toFixed(2)}%) × ${fmtShort(curRev)}`,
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
      const residual = curOp - (prevOp + volEffect + cogsEffect + sgaEffect);
      bars = [
        { label: `전년\n(${prev.period})`, start: 0, end: prevOp, type: "base" },
        { label: "판매 규모", start: prevOp, end: prevOp + volEffect, type: volEffect >= 0 ? "up" : "down", delta: volEffect },
        { label: "원가율", start: prevOp + volEffect, end: prevOp + volEffect + cogsEffect, type: cogsEffect >= 0 ? "up" : "down", delta: cogsEffect },
        { label: "판관비율", start: prevOp + volEffect + cogsEffect, end: prevOp + volEffect + cogsEffect + sgaEffect, type: sgaEffect >= 0 ? "up" : "down", delta: sgaEffect },
        { label: `당기\n(${cur.period})`, start: 0, end: curOp, type: "base" },
      ];
      calcDetails = [
        {
          title: "1. 판매 규모 효과",
          formula: "(당기 매출 - 전기 매출) × 전기 영업이익률",
          nums: `(${fmtShort(curRev)} - ${fmtShort(prevRev)}) × ${(prevOpm * 100).toFixed(2)}%`,
          result: volEffect,
        },
        {
          title: "2. 원가율 효과 (내려가면 이익 증가)",
          formula: "-(당기 원가율 - 전기 원가율) × 당기 매출",
          nums: `-(${(curCogsR * 100).toFixed(2)}% - ${(prevCogsR * 100).toFixed(2)}%) × ${fmtShort(curRev)}`,
          result: cogsEffect,
        },
        {
          title: "3. 판관비율 효과 (내려가면 이익 증가)",
          formula: "-(당기 판관비율 - 전기 판관비율) × 당기 매출",
          nums: `-(${(curSgaR * 100).toFixed(2)}% - ${(prevSgaR * 100).toFixed(2)}%) × ${fmtShort(curRev)}`,
          result: sgaEffect,
        },
      ];
      if (Math.abs(residual) > 1e8) {
        calcDetails.push({
          title: "기타 영업손익/반올림 차이",
          formula: "실제 영업이익 - (전년 + 판매 규모 + 원가율 + 판관비율)",
          nums: `재무제표 기타영업손익 포함 차이`,
          result: residual,
        });
      }
    }

    lastWaterfall = { prevOp, curOp, diffOp: curOp - prevOp, prevPeriod: prev.period, curPeriod: cur.period, calcDetails };

    const allY = [0];
    bars.forEach((b) => allY.push(b.start, b.end));
    let yMin = Math.min(...allY);
    let yMax = Math.max(...allY);
    const span = Math.max(1, yMax - yMin);
    yMin = yMin < 0 ? yMin - span * 0.14 : 0;
    yMax += span * 0.16;

    const yPx = (v) => padT + plotH - ((v - yMin) / Math.max(1, yMax - yMin)) * plotH;
    const step = plotW / bars.length;
    const bw = Math.min(72, step * 0.56);

    let html = "";
    for (let g = 0; g <= 4; g++) {
      const gy = padT + (g / 4) * plotH;
      const gv = yMax - (g / 4) * (yMax - yMin);
      html += `<line x1="${padL}" y1="${gy}" x2="${W - padR}" y2="${gy}" stroke="#ecece9" stroke-width="1"/>`;
      html += `<text x="${padL - 6}" y="${gy + 4}" text-anchor="end" font-size="10" fill="#666662">${fmtShort(gv)}</text>`;
    }
    const y0 = yPx(0);
    html += `<line x1="${padL}" y1="${y0}" x2="${W - padR}" y2="${y0}" stroke="#333333" stroke-width="1"/>`;

    bars.forEach((b, i) => {
      const cx = padL + step * i + step / 2;
      const x = cx - bw / 2;
      const top = Math.min(yPx(b.start), yPx(b.end));
      const h = Math.max(2, Math.abs(yPx(b.end) - yPx(b.start)));
      const fill = b.type === "base" ? "#1f1f1d" : b.type === "up" ? UP_COLOR : DOWN_COLOR;

      // 이전 막대 연결 점선
      if (i > 0 && i < bars.length - 1) {
        const prevCx = padL + step * (i - 1) + step / 2;
        const connY = yPx(b.start);
        html += `<line x1="${prevCx + bw / 2}" y1="${connY}" x2="${x}" y2="${connY}" stroke="#9a9a94" stroke-dasharray="2,2" stroke-width="1"/>`;
      } else if (i === bars.length - 1) {
        const prevCx = padL + step * (i - 1) + step / 2;
        const connY = yPx(bars[i - 1].end);
        html += `<line x1="${prevCx + bw / 2}" y1="${connY}" x2="${x}" y2="${connY}" stroke="#9a9a94" stroke-dasharray="2,2" stroke-width="1"/>`;
      }

      html += `<rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${fill}"/>`;

      const lblVal = b.type === "base" ? fmtShort(b.end) : fmtSignedShort(b.delta);
      const valY = top - 6;
      html += `<text x="${cx.toFixed(1)}" y="${Math.max(12, valY).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="700" fill="${b.type === "base" ? "#111" : fill}">${lblVal}</text>`;

      const parts = b.label.split("\n");
      parts.forEach((line, li) => {
        html += `<text x="${cx.toFixed(1)}" y="${H - 22 + li * 13}" text-anchor="middle" font-size="10.5" font-weight="${b.type === "base" ? 700 : 500}" fill="#444">${line}</text>`;
      });
    });

    svg.innerHTML = html;
    cap.innerHTML = `전년 대비 영업이익 <strong>${fmtSignedShort(curOp - prevOp)}</strong> (${fmtShort(prevOp)} → ${fmtShort(curOp)})`;
  }

  function openCalcDrawer() {
    const body = $("drawerContent");
    if (!lastWaterfall) {
      body.innerHTML = `<p class="empty-state">계산할 전년 대비 영업이익 데이터가 없습니다.</p>`;
    } else {
      const blocks = lastWaterfall.calcDetails
        .map(
          (d) => `
          <div class="calc-block">
            <h3>${escapeHtml(d.title)}</h3>
            <div class="calc-formula">${escapeHtml(d.formula)}</div>
            <div>${escapeHtml(d.nums)}</div>
            <div class="calc-result ${d.result >= 0 ? "val-up" : "val-down"}">${fmtSignedShort(d.result)}</div>
          </div>
        `
        )
        .join("");
      body.innerHTML = `
        <div class="calc-block">
          <h3>영업이익 실제 변동 (${lastWaterfall.prevPeriod} → ${lastWaterfall.curPeriod})</h3>
          <div>${fmtShort(lastWaterfall.prevOp)} → ${fmtShort(lastWaterfall.curOp)}</div>
          <div class="calc-result ${lastWaterfall.diffOp >= 0 ? "val-up" : "val-down"}">${fmtSignedShort(lastWaterfall.diffOp)}</div>
        </div>
        ${blocks}
      `;
    }
    $("drawerBackdrop").classList.remove("hidden");
    $("calcDrawer").classList.remove("hidden");
  }

  function closeCalcDrawer() {
    $("drawerBackdrop").classList.add("hidden");
    $("calcDrawer").classList.add("hidden");
  }

  function renderAll() {
    const comp = getCurrentCompany();
    renderSidebar();
    renderPeriodControls();
    const cur = findRow(comp, `${selectedYear}Q${selectedQuarter}`);
    const prev = getPrevYearRow(comp, cur);
    const qoq = getPrevQuarterRow(comp, cur);

    renderKpis(comp, cur, prev);
    renderMetricChecklist();
    renderTrendChart(comp, cur, prev);
    renderBriefing(comp, cur, prev, qoq);
    renderIncomeStatement(cur, prev);
    renderWaterfall(cur, prev);

    const notice = $("noticeBanner");
    if (!appData?.has_api_key && !appData?.has_dart_data) {
      notice.textContent = "DART_API_KEY 미연결 — 주가만 표시 중 (.env 설정 필요)";
      notice.classList.remove("hidden");
    } else if (appData?.last_refresh_error) {
      notice.textContent = appData.last_refresh_error;
      notice.classList.remove("hidden");
    } else {
      notice.classList.add("hidden");
    }

    $("updatedAt").textContent = appData?.updated_at
      ? `업데이트 ${appData.updated_at.replace("T", " ").slice(0, 16)}`
      : "";
    $("statusText").textContent = isStaticMode
      ? "매일 자동 갱신 · 웹 상시 모드"
      : appData?.refresh_in_progress
        ? "새 보고서 확인 중…"
        : appData?.has_dart_data
          ? "최신 연결 실적 표시 중"
          : "주가 데이터 표시 중";

    const manageLink = $("staticManageLink");
    if (manageLink) {
      if (isStaticMode && appData?.config_edit_url) {
        manageLink.href = appData.config_edit_url;
        manageLink.classList.remove("hidden");
      } else {
        manageLink.classList.add("hidden");
      }
    }
  }

  function applyModeUI() {
    document.body.classList.toggle("static-mode", isStaticMode);
  }

  async function fetchDashboardPayload() {
    const isLocalHost =
      location.hostname === "127.0.0.1" || location.hostname === "localhost";
    if (isLocalHost) {
      try {
        const resp = await fetch("/api/data");
        if (resp.ok) {
          isStaticMode = false;
          applyModeUI();
          return await resp.json();
        }
      } catch {
        // 정적 프리뷰 서버 등에서는 번들로 폴백
      }
    }
    const resp = await fetch(`./data/dashboard_bundle.json?t=${Date.now()}`);
    if (!resp.ok) throw new Error("대시보드 데이터를 불러오지 못했습니다.");
    isStaticMode = true;
    applyModeUI();
    return await resp.json();
  }

  async function loadData(preserveSelection = false) {
    appData = await fetchDashboardPayload();
    if (!preserveSelection || !selectedCode) {
      selectedCode = appData.companies_order?.[0] || "";
      syncDefaultPeriodForCompany();
    }
    renderAll();
    if (!isStaticMode && appData.refresh_in_progress) {
      pollRefreshStatus();
    }
    if (!isStaticMode) {
      startHeartbeat();
    }
  }

  function pollRefreshStatus() {
    const timer = setInterval(async () => {
      try {
        const resp = await fetch("/api/status");
        const st = await resp.json();
        if (!st.refresh_in_progress) {
          clearInterval(timer);
          await loadData(true);
        } else {
          $("statusText").textContent = "새 보고서 확인 중…";
        }
      } catch {
        clearInterval(timer);
      }
    }, 2500);
  }

  function initEvents() {
    $("yearSelect").addEventListener("change", (e) => {
      selectedYear = Number(e.target.value);
      renderAll();
    });
    document.querySelectorAll(".q-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        selectedQuarter = Number(btn.dataset.q);
        renderAll();
      });
    });
    $("stockToggle").addEventListener("change", (e) => {
      showStock = e.target.checked;
      const comp = getCurrentCompany();
      const cur = findRow(comp, `${selectedYear}Q${selectedQuarter}`);
      const prev = getPrevYearRow(comp, cur);
      renderTrendChart(comp, cur, prev);
    });
    $("fetchBriefingBtn").addEventListener("click", () => {
      const comp = getCurrentCompany();
      const cur = findRow(comp, `${selectedYear}Q${selectedQuarter}`);
      if (!comp || !cur) return;
      fetchBriefingFromServer(comp.company.stock_code, cur.period, true);
    });
    $("openCalcBtn").addEventListener("click", openCalcDrawer);
    $("closeCalcBtn").addEventListener("click", closeCalcDrawer);
    $("drawerBackdrop").addEventListener("click", closeCalcDrawer);
    $("refreshBtn").addEventListener("click", async () => {
      $("statusText").textContent = "새 보고서 확인 중…";
      await fetch("/api/refresh", { method: "POST" });
      pollRefreshStatus();
    });

    // 기업 추가 입력칸 및 자동완성 검색
    const addInput = $("addCompanyInput");
    const addBtn = $("addCompanyBtn");
    const searchBox = $("searchResults");
    let searchTimer = null;

    const submitAdd = () => {
      const raw = addInput.value.trim();
      if (!raw) return;
      if (/^\d{6}$/.test(raw)) {
        addCompany({ stock_code: raw });
      } else {
        addCompany({ name: raw });
      }
    };

    addBtn.addEventListener("click", submitAdd);
    addInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitAdd();
      } else if (e.key === "Escape") {
        searchBox.classList.add("hidden");
      }
    });

    addInput.addEventListener("input", () => {
      const q = addInput.value.trim();
      showAddMsg("");
      clearTimeout(searchTimer);
      if (!q) {
        searchBox.classList.add("hidden");
        searchBox.innerHTML = "";
        return;
      }
      searchTimer = setTimeout(async () => {
        try {
          const resp = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
          if (!resp.ok) return;
          const data = await resp.json();
          const items = data.items || [];
          if (!items.length) {
            searchBox.classList.add("hidden");
            searchBox.innerHTML = "";
            return;
          }
          searchBox.innerHTML = items
            .map(
              (it) => `
              <button type="button" class="search-result-item" data-code="${escapeHtml(it.stock_code)}" data-name="${escapeHtml(it.name)}">
                <span>${escapeHtml(it.name)}</span>
                <span class="search-result-code">${escapeHtml(it.stock_code)}</span>
              </button>
            `
            )
            .join("");
          searchBox.classList.remove("hidden");
          searchBox.querySelectorAll(".search-result-item").forEach((b) => {
            b.addEventListener("click", () => {
              addCompany({ name: b.dataset.name, stock_code: b.dataset.code });
            });
          });
        } catch {
          searchBox.classList.add("hidden");
        }
      }, 180);
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".add-company-box")) {
        searchBox.classList.add("hidden");
      }
    });
  }

  let heartbeatStarted = false;
  function startHeartbeat() {
    if (heartbeatStarted || isStaticMode) return;
    heartbeatStarted = true;
    const ping = () => fetch("/api/heartbeat", { method: "POST" }).catch(() => {});
    ping();
    setInterval(ping, 3000);
    window.addEventListener("pagehide", () => {
      if (navigator.sendBeacon) navigator.sendBeacon("/api/bye", "");
    });
  }

  initEvents();
  loadData(false);
})();
