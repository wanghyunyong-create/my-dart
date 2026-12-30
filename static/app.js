/* ==========================================================================
   MY DART — Butler-Style Financial Workspace Application Controller
   Works seamlessly in both Local Python Server mode and GitHub Pages Static mode
   ========================================================================== */
(() => {
  const C = window.MyDartCharts;
  const $ = (id) => document.getElementById(id);

  const LS_KEYS = {
    SETTINGS: "mydart_settings_v2",
    RECENT: "mydart_recent_v2",
    TABS: "mydart_tabs_v2",
    MEMOS: "mydart_memos_v2",
    PORTFOLIO: "mydart_portfolio_v2",
    FEED_OPEN: "mydart_feed_open_v2",
  };

  const SUBTABS = {
    summary: [],
    financials: [
      { id: "is", label: "손익계산서" },
      { id: "bs", label: "재무상태표" },
      { id: "cf", label: "현금흐름표" },
      { id: "waterfall", label: "증감 요인 (폭포)" },
    ],
    fundamental: [
      { id: "profitability", label: "수익성 · 듀퐁ROE" },
      { id: "growth", label: "성장성" },
      { id: "stability", label: "안정성" },
    ],
    valuation: [
      { id: "bands", label: "PBR · PER · PSR 밴드" },
      { id: "pershare", label: "주당지표 · 멀티플" },
    ],
    stock: [
      { id: "price", label: "주가 · 이동평균 · 수익률" },
      { id: "dividend", label: "배당 · 자사주" },
    ],
    compare: [],
  };

  const COMPARE_METRICS = [
    { key: "revenue", label: "매출액", kind: "money" },
    { key: "operating_profit", label: "영업이익", kind: "money" },
    { key: "net_income", label: "순이익", kind: "money" },
    { key: "opm", label: "영업이익률", kind: "pct" },
    { key: "roe", label: "ROE", kind: "pct" },
    { key: "debt_ratio", label: "부채비율", kind: "pct" },
    { key: "fcf", label: "잉여현금흐름(FCF)", kind: "money" },
    { key: "pbr", label: "역사적 PBR", kind: "mult" },
    { key: "price_norm", label: "주가 수익률(지수=100)", kind: "pct" },
  ];

  const PALETTE = ["#5b42f3", "#e12d39", "#10b981", "#f59e0b", "#1d6ce0", "#ec4899", "#64748b"];

  // Application State
  let appData = null;
  let isStaticMode = false;
  let heartbeatStarted = false;

  let currentRoute = "company"; // company | watchlist | insight | portfolio | tools
  let selectedCode = "";
  let openTabs = loadJson(LS_KEYS.TABS, []);
  let recentCodes = loadJson(LS_KEYS.RECENT, []);
  let settings = loadJson(LS_KEYS.SETTINGS, { theme: "light", unit: "auto", chartSize: "md" });
  let memosByCode = loadJson(LS_KEYS.MEMOS, {});
  let portfolio = loadJson(LS_KEYS.PORTFOLIO, { cash: 0, holdings: {} });

  // Company Workspace Controls
  let feedVisible = loadJson(LS_KEYS.FEED_OPEN, true);
  let companyFeedFilter = "all";
  let activeTab = "summary";
  let activeSubTab = "";
  let aggMode = "ttm"; // ttm | q | y
  let horizonYears = 5; // 5 | 3
  let showStockOverlay = true;
  let exTreasury = false;
  let displayMode = "chart"; // chart | table
  let selectedTablePeriod = "";
  let stockRangeMonths = 36;
  let compareMetric = "operating_profit";
  let compareCodes = [];
  let lastWaterfallCalc = null;

  // Other Views State
  let watchBasis = "ttm";
  let watchSort = { key: "mcap", dir: "desc" };
  let globalInsightFilter = "all";
  let globalInsightCode = "ALL";
  let rightPanelTab = "stocks"; // stocks | holdings | indices
  let rightSortBy = "order";
  let toolsAgg = "ttm";
  let toolsMode = "multi_metric"; // multi_metric | multi_company
  let toolsCompany = "";
  let toolsSelectedMetrics = ["revenue", "operating_profit", "opm"];
  let toolsCompareMetric = "roe";
  let toolsCompareCodes = [];

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {
      // ignore storage quota errors
    }
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtM(v) {
    return C.fmtMoney(v, settings.unit);
  }

  function fmtTM(v) {
    return C.fmtTableMoney(v, settings.unit);
  }

  function fmtPctVal(v, digits = 1, signed = false) {
    if (v === null || v === undefined || Number.isNaN(v)) return "—";
    const prefix = signed && v > 0 ? "+" : "";
    return `${prefix}${Number(v).toFixed(digits)}%`;
  }

  function chgClass(v) {
    if (v === null || v === undefined || Number.isNaN(v) || Number(v) === 0) return "val-flat";
    return Number(v) > 0 ? "val-up" : "val-down";
  }

  function fmtChgBadge(pct) {
    if (pct === null || pct === undefined || Number.isNaN(pct)) return `<span class="val-flat">—</span>`;
    const n = Number(pct);
    const arrow = n > 0 ? "▲" : n < 0 ? "▼" : "";
    return `<span class="${chgClass(n)}">${arrow} ${Math.abs(n).toFixed(2)}%</span>`;
  }

  function applySettingsToDom() {
    document.documentElement.setAttribute("data-theme", settings.theme || "light");
    document.documentElement.setAttribute("data-chart-size", settings.chartSize || "md");
    $("themeIcon").textContent = settings.theme === "dark" ? "☀️" : "🌙";
    document.querySelectorAll("[data-stheme]").forEach((b) => {
      b.classList.toggle("active", b.dataset.stheme === settings.theme);
    });
    document.querySelectorAll("[data-sunit]").forEach((b) => {
      b.classList.toggle("active", b.dataset.sunit === settings.unit);
    });
    document.querySelectorAll("[data-scsize]").forEach((b) => {
      b.classList.toggle("active", b.dataset.scsize === settings.chartSize);
    });
  }

  function getOrderedCodes() {
    return (appData?.companies_order || []).filter((c) => appData?.companies?.[c]);
  }

  function getCompany(code = selectedCode) {
    return appData?.companies?.[code] || null;
  }

  function getLatestSnapshot(code) {
    const comp = getCompany(code);
    if (!comp) return null;
    const ttm = C.buildFinancialSeries(comp, "ttm", 5, exTreasury);
    const q = C.buildFinancialSeries(comp, "q", 5, exTreasury);
    return {
      comp,
      latestTtm: ttm.length ? ttm[ttm.length - 1] : null,
      latestQ: q.length ? q[q.length - 1] : null,
    };
  }

  /* ==========================================================================
     Navigation & Multi-Stock Tab Management
     ========================================================================== */
  function selectCompany(code, switchRoute = true) {
    if (!code || !appData?.companies?.[code]) return;
    selectedCode = code;
    selectedTablePeriod = "";
    $("feedInlineDetail").classList.add("hidden");

    if (!openTabs.includes(code)) {
      openTabs.push(code);
      if (openTabs.length > 8) openTabs.shift();
      saveJson(LS_KEYS.TABS, openTabs);
    }

    recentCodes = [code, ...recentCodes.filter((c) => c !== code)].slice(0, 10);
    saveJson(LS_KEYS.RECENT, recentCodes);

    if (history.replaceState) {
      history.replaceState(null, "", `#${code}`);
    }
    if (switchRoute) {
      currentRoute = "company";
    }
    renderAll();
  }

  function closeOpenTab(code, ev) {
    ev.stopPropagation();
    const valid = openTabs.filter((c) => c !== code && appData?.companies?.[c]);
    if (!valid.length) return; // 최소 1개 탭 유지
    openTabs = valid;
    saveJson(LS_KEYS.TABS, openTabs);
    if (selectedCode === code) {
      selectedCode = openTabs[openTabs.length - 1];
    }
    renderAll();
  }

  function switchRoute(route) {
    currentRoute = route;
    $("leftSidebar").classList.remove("mobile-open");
    renderAll();
  }

  /* ==========================================================================
     Header, Left Sidebar & Right Dock Rendering
     ========================================================================== */
  function renderShellChrome() {
    const codes = getOrderedCodes();
    $("navWatchCount").textContent = String(codes.length);

    // Primary Nav active state
    document.querySelectorAll("#primaryNav .nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.route === currentRoute);
    });

    // Route Views visibility
    const routeMap = {
      company: "viewCompany",
      watchlist: "viewWatchlist",
      insight: "viewInsight",
      portfolio: "viewPortfolio",
      tools: "viewTools",
    };
    Object.entries(routeMap).forEach(([rk, elId]) => {
      $(elId).classList.toggle("hidden", rk !== currentRoute);
    });

    // Open Stock Tabs in Top Bar
    openTabs = openTabs.filter((c) => appData?.companies?.[c]);
    if (!openTabs.length && selectedCode) openTabs = [selectedCode];
    const tabsBar = $("openTabsBar");
    tabsBar.innerHTML = openTabs
      .map((code) => {
        const comp = getCompany(code);
        const pct = comp?.market?.change_pct;
        const pctStr =
          pct !== null && pct !== undefined
            ? `${pct > 0 ? "+" : ""}${Number(pct).toFixed(1)}%`
            : "";
        return `
          <div class="stock-tab-pill ${currentRoute === "company" && code === selectedCode ? "active" : ""}" data-tabcode="${esc(code)}">
            <span>${esc(comp.company.name)}</span>
            ${pctStr ? `<span class="stock-tab-chg ${chgClass(pct)}">${pctStr}</span>` : ""}
            ${openTabs.length > 1 ? `<button type="button" class="stock-tab-close" data-closetab="${esc(code)}" title="탭 닫기">×</button>` : ""}
          </div>
        `;
      })
      .join("");

    tabsBar.querySelectorAll("[data-tabcode]").forEach((el) => {
      el.addEventListener("click", () => selectCompany(el.dataset.tabcode, true));
    });
    tabsBar.querySelectorAll("[data-closetab]").forEach((btn) => {
      btn.addEventListener("click", (e) => closeOpenTab(btn.dataset.closetab, e));
    });

    // Recent Stocks List in Left Sidebar
    const validRecent = recentCodes.filter((c) => appData?.companies?.[c]);
    const recList = $("recentStocksList");
    recList.innerHTML = validRecent
      .map((code) => {
        const comp = getCompany(code);
        const logo = comp?.market?.logo_url;
        const pct = comp?.market?.change_pct;
        return `
          <button type="button" class="recent-stock-btn ${code === selectedCode && currentRoute === "company" ? "active" : ""}" data-reccode="${esc(code)}">
            ${
              logo
                ? `<img src="${esc(logo)}" class="mini-avatar" alt="" onerror="this.style.display='none'" />`
                : `<span class="mini-avatar">${esc(comp.company.name.slice(0, 1))}</span>`
            }
            <span class="recent-stock-name">${esc(comp.company.name)}</span>
            <span class="${chgClass(pct)}" style="font-size:11px;font-weight:700;font-variant-numeric:tabular-nums;">
              ${pct !== null && pct !== undefined ? `${pct > 0 ? "+" : ""}${Number(pct).toFixed(1)}%` : ""}
            </span>
          </button>
        `;
      })
      .join("");
    recList.querySelectorAll("[data-reccode]").forEach((b) => {
      b.addEventListener("click", () => selectCompany(b.dataset.reccode, true));
    });

    // Sync status & static link
    $("updatedAt").textContent = appData?.updated_at
      ? appData.updated_at.replace("T", " ").slice(0, 16)
      : "";
    $("statusText").textContent = isStaticMode
      ? "웹 상시 모드 · 자동 갱신"
      : appData?.refresh_in_progress
        ? "데이터 동기화 중…"
        : "로컬 실시간 모드";

    const manageLink = $("staticManageLink");
    if (isStaticMode && appData?.config_edit_url) {
      manageLink.href = appData.config_edit_url;
      manageLink.classList.remove("hidden");
    } else {
      manageLink.classList.add("hidden");
    }

    const notice = $("noticeBanner");
    if (appData?.last_refresh_error) {
      notice.textContent = appData.last_refresh_error;
      notice.classList.remove("hidden");
    } else {
      notice.classList.add("hidden");
    }

    renderRightDock();
  }

  function renderRightDock() {
    document.querySelectorAll(".rail-tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.rpanel === rightPanelTab);
    });
    const sortSel = $("rightSortSelect");
    const body = $("rightDrawerBody");

    if (rightPanelTab === "indices") {
      $("rightDrawerTitle").textContent = "주요 지수";
      sortSel.classList.add("hidden");
      const indices = appData?.indices || [];
      if (!indices.length) {
        body.innerHTML = `<div class="empty-box">지수 데이터가 없습니다.</div>`;
        return;
      }
      body.innerHTML = indices
        .map(
          (ix) => `
          <div class="r-stock-row" style="cursor:default;">
            <div class="r-info">
              <div class="r-name">${esc(ix.name)}</div>
              <div class="r-sub">${esc(ix.code)}</div>
            </div>
            <div class="r-price-col">
              <div class="r-price">${esc(ix.value)}</div>
              <div class="r-chg ${chgClass(ix.change_pct)}">
                ${ix.change_pct > 0 ? "▲" : ix.change_pct < 0 ? "▼" : ""} ${Math.abs(ix.change_pct).toFixed(2)}%
              </div>
            </div>
          </div>
        `
        )
        .join("");
      return;
    }

    if (rightPanelTab === "holdings") {
      $("rightDrawerTitle").textContent = "보유 기업";
      sortSel.classList.add("hidden");
      const entries = Object.entries(portfolio.holdings || {}).filter(([, h]) => h.qty > 0);
      if (!entries.length) {
        body.innerHTML = `
          <div class="empty-box">
            아직 기록된 보유 종목이 없습니다.<br/>
            <button type="button" class="primary-sm-btn" style="margin-top:10px;" id="rightAddPfBtn">+ 보유 종목 기록</button>
          </div>
        `;
        $("rightAddPfBtn")?.addEventListener("click", () => openPortfolioModal(selectedCode));
        return;
      }
      body.innerHTML = entries
        .map(([code, h], idx) => {
          const comp = getCompany(code);
          const nm = comp?.company?.name || code;
          const curP = comp?.market?.close || h.avgPrice || 0;
          const evalAmt = curP * h.qty;
          const costAmt = (h.avgPrice || 0) * h.qty;
          const retPct = costAmt > 0 ? ((evalAmt - costAmt) / costAmt) * 100 : 0;
          return `
            <div class="r-stock-row ${code === selectedCode ? "active" : ""}" data-rstock="${esc(code)}">
              <span class="r-rank">${idx + 1}</span>
              <div class="r-info">
                <div class="r-name">${esc(nm)}</div>
                <div class="r-sub">${h.qty.toLocaleString("ko-KR")}주 · ${esc(h.account || "기본")}</div>
              </div>
              <div class="r-price-col">
                <div class="r-price">${fmtM(evalAmt)}</div>
                <div class="r-chg ${chgClass(retPct)}">${retPct > 0 ? "+" : ""}${retPct.toFixed(1)}%</div>
              </div>
            </div>
          `;
        })
        .join("");
      body.querySelectorAll("[data-rstock]").forEach((el) => {
        el.addEventListener("click", () => selectCompany(el.dataset.rstock, true));
      });
      return;
    }

    // Default: Watchlist Stocks
    $("rightDrawerTitle").textContent = "관심 기업";
    sortSel.classList.remove("hidden");
    const items = getOrderedCodes().map((code) => {
      const snap = getLatestSnapshot(code);
      const m = snap.comp.market || {};
      return {
        code,
        name: snap.comp.company.name,
        close: m.close,
        chgPct: m.change_pct,
        mcap: m.market_cap || 0,
        mcapStr: m.market_cap_str || "",
        roe: snap.latestTtm?.roe ?? -999,
      };
    });

    if (rightSortBy === "mcap") items.sort((a, b) => b.mcap - a.mcap);
    else if (rightSortBy === "chg") items.sort((a, b) => (b.chgPct ?? -999) - (a.chgPct ?? -999));
    else if (rightSortBy === "roe") items.sort((a, b) => b.roe - a.roe);

    body.innerHTML = items
      .map(
        (it, idx) => `
        <div class="r-stock-row ${it.code === selectedCode && currentRoute === "company" ? "active" : ""}" data-rstock="${esc(it.code)}">
          <span class="r-rank">${idx + 1}</span>
          <div class="r-info">
            <div class="r-name">${esc(it.name)}</div>
            <div class="r-sub">${esc(it.code)}${it.mcapStr ? ` · ${esc(it.mcapStr)}` : ""}</div>
          </div>
          <div class="r-price-col">
            <div class="r-price">${it.close ? `${it.close.toLocaleString("ko-KR")}원` : "—"}</div>
            <div class="r-chg ${chgClass(it.chgPct)}">
              ${it.chgPct !== null && it.chgPct !== undefined ? `${it.chgPct > 0 ? "▲" : it.chgPct < 0 ? "▼" : ""} ${Math.abs(it.chgPct).toFixed(2)}%` : "—"}
            </div>
          </div>
          ${!isStaticMode ? `<button type="button" class="r-del-btn" data-delcode="${esc(it.code)}" title="종목 삭제">×</button>` : ""}
        </div>
      `
      )
      .join("");

    body.querySelectorAll("[data-rstock]").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest("[data-delcode]")) return;
        selectCompany(el.dataset.rstock, true);
      });
    });
    body.querySelectorAll("[data-delcode]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const cd = btn.dataset.delcode;
        const nm = getCompany(cd)?.company?.name || cd;
        deleteCompanyOnServer(cd, nm);
      });
    });
  }

  /* ==========================================================================
     ROUTE 1: Company Detail Workspace (Header + Split Feed + 6 Analysis Tabs)
     ========================================================================== */
  function renderCompanyWorkspace() {
    const comp = getCompany();
    if (!comp) return;
    const m = comp.market || {};
    const prof = comp.profile || {};
    const sh = comp.shares || {};
    const ttm = C.buildFinancialSeries(comp, "ttm", 5, exTreasury);
    const latestTtm = ttm.length ? ttm[ttm.length - 1] : null;

    // Logo & Name & Price
    const logoEl = $("heroLogo");
    const avatarEl = $("heroAvatarFallback");
    avatarEl.textContent = comp.company.name.slice(0, 1);
    if (m.logo_url) {
      logoEl.src = m.logo_url;
      logoEl.classList.remove("hidden");
      avatarEl.classList.add("hidden");
      logoEl.onerror = () => {
        logoEl.classList.add("hidden");
        avatarEl.classList.remove("hidden");
      };
    } else {
      logoEl.classList.add("hidden");
      avatarEl.classList.remove("hidden");
    }

    $("heroName").textContent = comp.company.name;
    $("heroPrice").textContent = m.close ? `${m.close.toLocaleString("ko-KR")}원` : "—";
    if (m.change_pct !== null && m.change_pct !== undefined) {
      const arrow = m.change_pct > 0 ? "▲" : m.change_pct < 0 ? "▼" : "";
      const wonDiff = m.change ? `${Math.abs(m.change).toLocaleString("ko-KR")}원 ` : "";
      $("heroChange").textContent = `${arrow} ${wonDiff}(${m.change_pct > 0 ? "+" : ""}${m.change_pct.toFixed(2)}%)`;
      $("heroChange").className = `hero-change ${chgClass(m.change_pct)}`;
    } else {
      $("heroChange").textContent = "";
    }

    // Metadata & Valuation KPI Strip (Butler-exact dense row)
    const mktBadge = m.market_name || prof.market || "";
    const sector = comp.company.sector || prof.sector_name || "";
    const roeVal = latestTtm?.roe;
    const pbrVal = m.pbr ?? latestTtm?.pbr;
    const perVal = m.per ?? latestTtm?.per;
    const targetUpside =
      m.target_price && m.close ? ((m.target_price - m.close) / m.close) * 100 : null;

    const stripParts = [
      `<span class="kpi-strip-badge">${esc(comp.company.stock_code)}</span>`,
      mktBadge ? `<span class="kpi-strip-badge">${esc(mktBadge)}</span>` : "",
      sector ? `<span class="kpi-strip-badge">${esc(sector)}</span>` : "",
      m.market_cap_str
        ? `<span class="kpi-strip-item"><span class="kpi-strip-label">시가총액</span><span class="kpi-strip-val">${esc(m.market_cap_str)}</span></span>`
        : "",
      roeVal !== null && roeVal !== undefined
        ? `<span class="kpi-strip-item"><span class="kpi-strip-label">ROE</span><span class="kpi-strip-val ${chgClass(roeVal)}">${roeVal.toFixed(1)}%</span></span>`
        : "",
      pbrVal
        ? `<span class="kpi-strip-item"><span class="kpi-strip-label">PBR</span><span class="kpi-strip-val">${Number(pbrVal).toFixed(2)}</span></span>`
        : "",
      perVal
        ? `<span class="kpi-strip-item"><span class="kpi-strip-label">PER</span><span class="kpi-strip-val">${Number(perVal).toFixed(2)}</span></span>`
        : "",
      m.f_per
        ? `<span class="kpi-strip-item"><span class="kpi-strip-label">fPER</span><span class="kpi-strip-val">${Number(m.f_per).toFixed(2)}</span></span>`
        : "",
      m.div_yield
        ? `<span class="kpi-strip-item"><span class="kpi-strip-label">배당수익률</span><span class="kpi-strip-val">${Number(m.div_yield).toFixed(2)}%</span></span>`
        : "",
      sh.treasury_ratio !== undefined
        ? `<span class="kpi-strip-item"><span class="kpi-strip-label">자사주비율</span><span class="kpi-strip-val">${Number(sh.treasury_ratio).toFixed(2)}%</span></span>`
        : "",
      m.target_price
        ? `<span class="kpi-strip-item"><span class="kpi-strip-label">목표주가</span><span class="kpi-strip-val">${m.target_price.toLocaleString("ko-KR")}원</span>${
            targetUpside !== null
              ? `<span class="${chgClass(targetUpside)}" style="font-weight:700;">(${targetUpside > 0 ? "+" : ""}${targetUpside.toFixed(1)}%)</span>`
              : ""
          }</span>`
        : "",
    ].filter(Boolean);

    $("heroMetaStrip").innerHTML = stripParts.join("");

    // Feed Visibility Toggle
    $("toggleFeedCheckbox").checked = feedVisible;
    $("companyFeedPane").classList.toggle("hidden", !feedVisible);
    $("splitResizer").classList.toggle("hidden", !feedVisible);

    if (feedVisible) {
      renderCompanyFeed(comp);
    }

    renderCompanyAnalysisTabs(comp);
  }

  /* ==========================================================================
     Left Sub-Pane: Company Feed (Disclosures + Broker Reports + Earnings Briefings + Memos)
     ========================================================================== */
  function collectFeedItemsForCompany(comp) {
    const code = comp.company.stock_code;
    const name = comp.company.name;
    const items = [];

    // 1. DART Disclosures
    (comp.disclosures || []).forEach((d) => {
      items.push({
        type: "disclosure",
        badge: d.category || "공시",
        badgeCls: "cat-disclosure",
        date: d.date,
        code,
        companyName: name,
        title: d.title,
        desc: `제출인: ${d.flr_nm || name}${d.rm ? ` · 비고: ${d.rm}` : ""}`,
        source: "DART 전자공시",
        url: d.url,
      });
    });

    // 2. Naver Securities Research Reports
    (comp.researches || []).forEach((r) => {
      items.push({
        type: "report",
        badge: "기업리포트",
        badgeCls: "cat-report",
        date: r.date,
        code,
        companyName: name,
        title: r.title,
        desc: `작성: ${r.broker || "증권사 리서치"}${r.views ? ` · 조회 ${r.views.toLocaleString("ko-KR")}` : ""}`,
        source: r.broker || "증권사 리포트",
        url: r.url,
      });
    });

    // 3. Cached Earnings Briefings
    const bCache = appData?.briefings_cache || {};
    Object.entries(bCache).forEach(([k, b]) => {
      if (!k.startsWith(`${code}_`)) return;
      const dt = (b.generated_at || "").slice(0, 10) || `${b.period.slice(0, 4)}-01-01`;
      const reasonBullets = (b.reasons || []).map((r) => `• ${r.text} (${r.media})`).join("\n");
      items.push({
        type: "briefing",
        badge: `${b.period} 실적브리핑`,
        badgeCls: "cat-briefing",
        date: dt,
        code,
        companyName: name,
        title: b.summary || `${name} ${b.period} 실적 요약`,
        desc: b.qoq_line || "",
        detailBullets: b.reasons || [],
        nextWatch: b.next_watch || "",
        source: "DART 실적 · 뉴스 검증",
        url: (b.reasons && b.reasons[0]?.url) || "",
      });
    });

    // 4. User Local Memos
    (memosByCode[code] || []).forEach((m) => {
      items.push({
        type: "memo",
        badge: "내 메모",
        badgeCls: "cat-memo",
        date: m.date,
        code,
        companyName: name,
        memoId: m.id,
        title: m.text.split("\n")[0].slice(0, 52),
        desc: m.text,
        source: "로컬 투자노트",
        url: "",
      });
    });

    items.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    return items;
  }

  function renderCompanyFeed(comp) {
    document.querySelectorAll("#companyFeedTabs .feed-pill").forEach((b) => {
      b.classList.toggle("active", b.dataset.feed === companyFeedFilter);
    });

    $("memoComposer").classList.toggle(
      "hidden",
      !(companyFeedFilter === "memo" || companyFeedFilter === "all")
    );

    // Trigger background briefing fetch on local server if latest quarter isn't cached yet
    if (!isStaticMode && comp.quarters?.length) {
      const latestQ = comp.quarters[comp.quarters.length - 1];
      const ck = `${comp.company.stock_code}_${latestQ.period}`;
      if (!appData?.briefings_cache?.[ck]) {
        fetch(`/api/briefing?code=${encodeURIComponent(comp.company.stock_code)}&period=${encodeURIComponent(latestQ.period)}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((obj) => {
            if (obj && appData) {
              appData.briefings_cache = appData.briefings_cache || {};
              appData.briefings_cache[ck] = obj;
              if (selectedCode === comp.company.stock_code) renderCompanyFeed(comp);
            }
          })
          .catch(() => {});
      }
    }

    const allItems = collectFeedItemsForCompany(comp);
    const filtered =
      companyFeedFilter === "all"
        ? allItems
        : allItems.filter((it) => it.type === companyFeedFilter);

    const listEl = $("companyFeedList");
    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty-box">선택한 분류의 인사이트 항목이 없습니다.</div>`;
      return;
    }

    let lastDate = "";
    const htmlParts = [];
    filtered.forEach((it, idx) => {
      if (it.date && it.date !== lastDate) {
        lastDate = it.date;
        htmlParts.push(`<div class="feed-date-divider">${esc(it.date)}</div>`);
      }
      htmlParts.push(`
        <article class="feed-card" data-feedidx="${idx}">
          <div class="feed-card-top">
            <span class="feed-badge ${it.badgeCls}">${esc(it.badge)}</span>
            <span class="feed-time">${esc(it.date)}</span>
          </div>
          <div class="feed-title">${esc(it.title)}</div>
          ${it.desc && it.desc !== it.title ? `<div class="feed-desc">${esc(it.desc.slice(0, 120))}</div>` : ""}
          <div class="feed-meta-foot">
            <span>${esc(it.source)}</span>
            ${
              it.type === "memo"
                ? `<button type="button" class="r-del-btn" data-delmemo="${esc(it.memoId)}">삭제</button>`
                : `<span>자세히 ›</span>`
            }
          </div>
        </article>
      `);
    });

    listEl.innerHTML = htmlParts.join("");

    listEl.querySelectorAll("[data-delmemo]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const mid = btn.dataset.delmemo;
        const code = comp.company.stock_code;
        memosByCode[code] = (memosByCode[code] || []).filter((m) => String(m.id) !== String(mid));
        saveJson(LS_KEYS.MEMOS, memosByCode);
        renderCompanyFeed(comp);
      });
    });

    listEl.querySelectorAll("[data-feedidx]").forEach((card) => {
      card.addEventListener("click", () => {
        const it = filtered[Number(card.dataset.feedidx)];
        openInlineFeedDetail(it);
      });
    });
  }

  function openInlineFeedDetail(it) {
    const box = $("feedInlineDetail");
    if (!it) return;
    let extraHtml = "";
    if (it.detailBullets?.length) {
      extraHtml +=
        `<ul style="margin:8px 0 8px 16px;font-size:12px;line-height:1.55;">` +
        it.detailBullets
          .map(
            (r) =>
              `<li>${esc(r.text)} <a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-weight:600;">[${esc(r.media)}]</a></li>`
          )
          .join("") +
        `</ul>`;
    }
    if (it.nextWatch) {
      extraHtml += `<div style="font-size:11.5px;padding:7px 9px;background:var(--bg-surface);border-radius:6px;border:1px solid var(--border-soft);"><strong>체크포인트:</strong> ${esc(it.nextWatch)}</div>`;
    }

    box.innerHTML = `
      <div class="inline-detail-head">
        <span class="feed-badge ${it.badgeCls}">${esc(it.badge)} · ${esc(it.date)}</span>
        <button type="button" class="modal-close" id="closeInlineDetailBtn" style="width:24px;height:24px;font-size:14px;">×</button>
      </div>
      <div style="font-size:13.5px;font-weight:800;margin-bottom:6px;">${esc(it.title)}</div>
      <div style="font-size:12px;color:var(--text-sec);white-space:pre-wrap;line-height:1.55;">${esc(it.desc || "")}</div>
      ${extraHtml}
      ${
        it.url
          ? `<div style="margin-top:10px;"><a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" class="primary-sm-btn" style="text-decoration:none;">원문 보러가기 ↗</a></div>`
          : ""
      }
    `;
    box.classList.remove("hidden");
    $("closeInlineDetailBtn")?.addEventListener("click", () => box.classList.add("hidden"));
  }

  /* ==========================================================================
     Right Sub-Pane: Company Analysis 6 Primary Tabs
     ========================================================================== */
  function renderCompanyAnalysisTabs(comp) {
    // Primary Tabs
    document.querySelectorAll("#companyAnalysisTabs .a-tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === activeTab);
    });

    // Sub-tabs
    const subs = SUBTABS[activeTab] || [];
    if (subs.length && !subs.some((s) => s.id === activeSubTab)) {
      activeSubTab = subs[0].id;
    }
    const subBox = $("analysisSubTabs");
    subBox.innerHTML = subs
      .map(
        (s) =>
          `<button type="button" class="sub-pill ${s.id === activeSubTab ? "active" : ""}" data-subtab="${s.id}">${esc(s.label)}</button>`
      )
      .join("");
    subBox.querySelectorAll("[data-subtab]").forEach((b) => {
      b.addEventListener("click", () => {
        activeSubTab = b.dataset.subtab;
        renderCompanyAnalysisTabs(comp);
      });
    });

    // Toolbar controls states
    document.querySelectorAll("#aggModeGroup .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.agg === aggMode);
    });
    document.querySelectorAll("#horizonGroup .seg-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.years) === horizonYears);
    });
    document.querySelectorAll("#displayModeGroup .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.disp === displayMode);
    });
    $("stockOverlayToggle").checked = showStockOverlay;
    $("exTreasuryToggle").checked = exTreasury;

    // Context-sensitive toolbar toggles
    $("exTreasuryWrap").classList.toggle("hidden", activeTab !== "valuation");
    $("aggModeGroup").classList.toggle(
      "hidden",
      activeTab === "stock" && activeSubTab === "price"
    );

    const canvas = $("analysisCanvas");
    const series = C.buildFinancialSeries(comp, aggMode, horizonYears, exTreasury);

    if (displayMode === "table" && activeTab !== "compare") {
      renderFullMetricsTableMode(canvas, comp, series);
      return;
    }

    if (activeTab === "summary") renderSummaryTab(canvas, comp, series);
    else if (activeTab === "financials") renderFinancialsTab(canvas, comp, series);
    else if (activeTab === "fundamental") renderFundamentalTab(canvas, comp, series);
    else if (activeTab === "valuation") renderValuationTab(canvas, comp, series);
    else if (activeTab === "stock") renderStockTab(canvas, comp, series);
    else if (activeTab === "compare") renderCompareTab(canvas, comp);
  }

  function renderFullMetricsTableMode(canvas, comp, series) {
    if (!series.length) {
      canvas.innerHTML = `<div class="b-card"><div class="empty-box">표시할 재무 데이터가 없습니다.</div></div>`;
      return;
    }
    const cols = series.slice().reverse();
    const metrics = [
      { label: "매출액", key: "revenue", fmt: fmtTM },
      { label: "매출원가", key: "cogs", fmt: fmtTM },
      { label: "판관비", key: "sga", fmt: fmtTM },
      { label: "영업이익", key: "operating_profit", fmt: fmtTM },
      { label: "영업이익률", key: "opm", fmt: (v) => fmtPctVal(v, 1) },
      { label: "순이익", key: "net_income", fmt: fmtTM },
      { label: "지배주주순이익", key: "net_income_ctrl", fmt: fmtTM },
      { label: "자산총계", key: "assets", fmt: fmtTM },
      { label: "부채총계", key: "liabilities", fmt: fmtTM },
      { label: "자본총계", key: "equity", fmt: fmtTM },
      { label: "부채비율", key: "debt_ratio", fmt: (v) => fmtPctVal(v, 1) },
      { label: "ROE", key: "roe", fmt: (v) => fmtPctVal(v, 1) },
      { label: "영업활동현금흐름", key: "ocf", fmt: fmtTM },
      { label: "자본지출(CAPEX)", key: "capex", fmt: fmtTM },
      { label: "잉여현금흐름(FCF)", key: "fcf", fmt: fmtTM },
      { label: "EPS (원)", key: "eps", fmt: (v) => (v !== null && v !== undefined ? Math.round(v).toLocaleString("ko-KR") : "—") },
      { label: "BPS (원)", key: "bps", fmt: (v) => (v !== null && v !== undefined ? Math.round(v).toLocaleString("ko-KR") : "—") },
    ];

    canvas.innerHTML = `
      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">${esc(comp.company.name)} 통합 재무 데이터표 <span class="b-card-unit">(${aggMode === "ttm" ? "4분기누적" : aggMode === "q" ? "분기 단독" : "연간"})</span></div>
        </div>
        <div class="sheet-scroll">
          <table class="screener-table">
            <thead>
              <tr>
                <th class="col-left">계정 항목</th>
                ${cols.map((c) => `<th>${esc(c.label)}</th>`).join("")}
              </tr>
            </thead>
            <tbody>
              ${metrics
                .map(
                  (m) => `
                <tr>
                  <td class="col-left" style="font-weight:700;">${esc(m.label)}</td>
                  ${cols.map((c) => `<td>${m.fmt(c[m.key])}</td>`).join("")}
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  /* ---- TAB 1: 요약 (Butler Multi-Chart Overview Dashboard) ---- */
  function renderSummaryTab(canvas, comp, series) {
    const usesOpex = series.some((s) => s.uses_op_expenses || s.cogs === null);
    canvas.innerHTML = `
      <div class="section-heading-row">
        <span class="section-heading">재무 · 손익 요약</span>
      </div>
      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">실적 (매출 구성 & 주가) <span class="b-card-unit">좌: 금액 / 우: 주가(원)</span></div>
          <div class="chart-legend" id="legPerf"></div>
        </div>
        <div class="svg-chart-box tall" id="sumChartPerf"></div>
      </div>

      <div class="chart-grid-2">
        <div class="b-card">
          <div class="b-card-head">
            <div class="b-card-title">이익률 추이 <span class="b-card-unit">%</span></div>
          </div>
          <div class="svg-chart-box" id="sumChartMargin"></div>
        </div>

        <div class="b-card">
          <div class="b-card-head">
            <div class="b-card-title">ROE 듀퐁분석 <span class="b-card-unit">좌: ROE·순이익률(%) / 우: 회전율·레버리지(배)</span></div>
          </div>
          <div class="svg-chart-box" id="sumChartRoe"></div>
        </div>

        <div class="b-card">
          <div class="b-card-head">
            <div class="b-card-title">재무현황 (자본 · 부채 · 부채비율)</div>
          </div>
          <div class="svg-chart-box" id="sumChartBs"></div>
        </div>

        <div class="b-card">
          <div class="b-card-head">
            <div class="b-card-title">현금흐름 (영업CF · CAPEX · FCF)</div>
          </div>
          <div class="svg-chart-box" id="sumChartCf"></div>
        </div>
      </div>

      <div class="section-heading-row">
        <span class="section-heading">밸류에이션 밴드</span>
      </div>
      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">PBR 밴드 (순자산 대비 주가 위치) <span class="b-card-unit">주간 수정주가 · 원</span></div>
        </div>
        <div class="svg-chart-box tall" id="sumChartPbrBand"></div>
      </div>
    `;

    // 1. Butler Signature Stacked Performance Chart
    const stackDefs = usesOpex
      ? [
          { key: "op_expenses", label: "영업비용", color: "#6898f3" },
          { key: "operating_profit", label: "영업이익", color: "#95d44a" },
        ]
      : [
          { key: "cogs", label: "매출원가", color: "#f47a7a" },
          { key: "sga", label: "판관비", color: "#6898f3" },
          { key: "operating_profit", label: "영업이익", color: "#95d44a" },
        ];
    const perfLines = [{ key: "revenue", label: "매출액", color: "#7c5dfa", axis: "left", width: 2.2 }];
    if (showStockOverlay) {
      perfLines.push({ key: "closePrice", label: "주가(우)", color: "var(--chart-price)", axis: "right", width: 1.9 });
    }
    $("legPerf").innerHTML = [...stackDefs, ...perfLines]
      .map((s) => `<span class="legend-item"><span class="legend-dot" style="background:${s.color}"></span>${s.label}</span>`)
      .join("");

    C.renderComboChart($("sumChartPerf"), {
      data: series,
      stackedBars: stackDefs,
      lines: perfLines,
      leftKind: "money",
      rightKind: "won",
    });

    // 2. Margins Combo
    const marginLines = [];
    if (!usesOpex) marginLines.push({ key: "gpm", label: "매출총이익률", color: "#eab308", axis: "left", kind: "pct" });
    marginLines.push(
      { key: "opm", label: "영업이익률", color: "#e12d39", axis: "left", kind: "pct" },
      { key: "npm", label: "순이익률", color: "#10b981", axis: "left", kind: "pct" }
    );
    C.renderComboChart($("sumChartMargin"), {
      data: series,
      bars: [{ key: "revenue", label: "매출액(우)", color: "#93c5fd", axis: "right", kind: "money" }],
      lines: marginLines,
      leftKind: "pct",
      rightKind: "money",
    });

    // 3. ROE DuPont
    C.renderComboChart($("sumChartRoe"), {
      data: series,
      bars: [{ key: "roe", label: "ROE", color: "#7c9cf8", axis: "left", kind: "pct", colorBySign: true }],
      lines: [
        { key: "dupont_npm", label: "순이익률(%)", color: "#ec4899", axis: "left", kind: "pct" },
        { key: "dupont_ato", label: "총자산회전율(우)", color: "#eab308", axis: "right", kind: "mult" },
        { key: "dupont_lev", label: "레버리지(우)", color: "#84cc16", axis: "right", kind: "mult" },
      ],
      leftKind: "pct",
      rightKind: "mult",
    });

    // 4. Balance Sheet
    C.renderComboChart($("sumChartBs"), {
      data: series,
      stackedBars: [
        { key: "equity", label: "자본총계", color: "#6898f3" },
        { key: "liabilities", label: "부채총계", color: "#fbbf24" },
      ],
      lines: [{ key: "debt_ratio", label: "부채비율(%, 우)", color: "#e12d39", axis: "right", kind: "pct" }],
      leftKind: "money",
      rightKind: "pct",
    });

    // 5. Cash Flow
    C.renderComboChart($("sumChartCf"), {
      data: series,
      bars: [{ key: "fcf", label: "잉여현금흐름(FCF)", color: "#60a5fa", axis: "left", colorBySign: true }],
      lines: [
        { key: "ocf", label: "영업현금흐름", color: "#10b981", axis: "left" },
        { key: "capex", label: "CAPEX", color: "#f97316", axis: "left", dashed: true },
      ],
      leftKind: "money",
    });

    // 6. PBR Band
    C.renderValuationBandChart($("sumChartPbrBand"), comp, "pbr", horizonYears, exTreasury);
  }

  /* ---- TAB 2: 재무정보 (IS / BS / CF / YoY Waterfall) ---- */
  function renderPeriodSummaryTableHtml(recent5, activePeriod, rowsSpec) {
    return `
      <table class="period-summary-table">
        <thead>
          <tr>
            <th>항목</th>
            ${recent5
              .map(
                (p) =>
                  `<th class="${p.period === activePeriod ? "selected-col" : ""}" data-selperiod="${esc(p.period)}" title="클릭하여 기준 기간 선택">${esc(p.label)}</th>`
              )
              .join("")}
          </tr>
        </thead>
        <tbody>
          ${rowsSpec
            .map(
              (r) => `
            <tr>
              <td>${esc(r.label)}</td>
              ${recent5
                .map((p) => {
                  const val = p[r.key];
                  const yoy = r.showYoY && p.prev ? C.fmtYoY(val, p.prev[r.key]) : null;
                  return `
                    <td class="${p.period === activePeriod ? "selected-col" : ""}">
                      <strong>${r.fmt ? r.fmt(val) : fmtTM(val)}</strong>
                      ${yoy ? `<span class="cell-yoy ${yoy.cls}">${yoy.text}</span>` : ""}
                    </td>
                  `;
                })
                .join("")}
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    `;
  }

  function renderFinancialsTab(canvas, comp, series) {
    if (!series.length) {
      canvas.innerHTML = `<div class="b-card"><div class="empty-box">수집된 재무제표 데이터가 없습니다.</div></div>`;
      return;
    }

    const recent5 = series.slice(-5).reverse();
    if (!selectedTablePeriod || !series.some((s) => s.period === selectedTablePeriod)) {
      selectedTablePeriod = recent5[0].period;
    }
    const curPt = series.find((s) => s.period === selectedTablePeriod) || recent5[0];
    const prevPt = curPt.prev || null;

    if (activeSubTab === "waterfall") {
      canvas.innerHTML = `
        <div class="b-card">
          <div class="b-card-head">
            <div class="b-card-title">더 팔았나 비용을 아꼈나 — 영업이익 전년 대비 증감 요인 (${esc(curPt.fullLabel)})</div>
            <div style="display:flex;gap:6px;align-items:center;">
              <select id="wfPeriodSelect" class="mini-select">
                ${series
                  .slice()
                  .reverse()
                  .map((s) => `<option value="${esc(s.period)}" ${s.period === curPt.period ? "selected" : ""}>${esc(s.label)} (${esc(s.period)})</option>`)
                  .join("")}
              </select>
              <button type="button" class="ghost-btn" id="openWfCalcDrawerBtn">계산 과정 보기</button>
            </div>
          </div>
          <div class="svg-chart-box tall" id="wfMainBox"></div>
        </div>
      `;
      lastWaterfallCalc = C.renderYoYFactorWaterfall($("wfMainBox"), curPt, prevPt);
      $("wfPeriodSelect")?.addEventListener("change", (e) => {
        selectedTablePeriod = e.target.value;
        renderFinancialsTab(canvas, comp, series);
      });
      $("openWfCalcDrawerBtn")?.addEventListener("click", openWaterfallCalcDrawer);
      return;
    }

    if (activeSubTab === "bs") {
      const tableHtml = renderPeriodSummaryTableHtml(recent5, curPt.period, [
        { label: "자산총계", key: "assets", showYoY: true },
        { label: "부채총계", key: "liabilities", showYoY: true },
        { label: "자본총계", key: "equity", showYoY: true },
        { label: "지배주주자본", key: "equity_ctrl", showYoY: true },
        { label: "현금성자산", key: "cash", showYoY: true },
        { label: "부채비율", key: "debt_ratio", fmt: (v) => fmtPctVal(v, 1) },
      ]);
      canvas.innerHTML = `
        <div class="b-card">
          <div class="b-card-head">
            <div class="b-card-title">재무상태표 요약 <span class="b-card-unit">(기말 잔액 · 컬럼 클릭 시 기간 전환)</span></div>
          </div>
          <div class="sheet-scroll">${tableHtml}</div>
        </div>
        <div class="chart-grid-2">
          <div class="b-card">
            <div class="b-card-head"><div class="b-card-title">자산 · 자본 · 부채 추이</div></div>
            <div class="svg-chart-box" id="bsTrendChart"></div>
          </div>
          <div class="b-card">
            <div class="b-card-head"><div class="b-card-title">현금성자산 & 부채비율(%)</div></div>
            <div class="svg-chart-box" id="bsCashChart"></div>
          </div>
        </div>
      `;
      C.renderComboChart($("bsTrendChart"), {
        data: series,
        stackedBars: [
          { key: "equity", label: "자본총계", color: "#6898f3" },
          { key: "liabilities", label: "부채총계", color: "#fbbf24" },
        ],
        lines: [{ key: "assets", label: "자산총계", color: "#5b42f3", axis: "left" }],
      });
      C.renderComboChart($("bsCashChart"), {
        data: series,
        bars: [{ key: "cash", label: "현금성자산", color: "#34d399", axis: "left" }],
        lines: [{ key: "debt_ratio", label: "부채비율(우)", color: "#e12d39", axis: "right", kind: "pct" }],
        leftKind: "money",
        rightKind: "pct",
      });
    } else if (activeSubTab === "cf") {
      const tableHtml = renderPeriodSummaryTableHtml(recent5, curPt.period, [
        { label: "영업활동현금흐름", key: "ocf", showYoY: true },
        { label: "자본지출 (CAPEX)", key: "capex", showYoY: true },
        { label: "잉여현금흐름 (FCF)", key: "fcf", showYoY: true },
        { label: "투자활동현금흐름", key: "icf" },
        { label: "재무활동현금흐름", key: "fcf_fin" },
      ]);
      canvas.innerHTML = `
        <div class="b-card">
          <div class="b-card-head"><div class="b-card-title">현금흐름표 요약</div></div>
          <div class="sheet-scroll">${tableHtml}</div>
        </div>
        <div class="chart-grid-2">
          <div class="b-card">
            <div class="b-card-head"><div class="b-card-title">영업현금흐름 & 잉여현금흐름(FCF)</div></div>
            <div class="svg-chart-box" id="cfMainChart"></div>
          </div>
          <div class="b-card">
            <div class="b-card-head"><div class="b-card-title">영업 · 투자 · 재무 현금흐름</div></div>
            <div class="svg-chart-box" id="cfThreeChart"></div>
          </div>
        </div>
      `;
      C.renderComboChart($("cfMainChart"), {
        data: series,
        bars: [{ key: "fcf", label: "FCF", color: "#60a5fa", axis: "left", colorBySign: true }],
        lines: [
          { key: "ocf", label: "영업현금흐름", color: "#10b981", axis: "left" },
          { key: "capex", label: "CAPEX", color: "#f97316", axis: "left", dashed: true },
        ],
      });
      C.renderComboChart($("cfThreeChart"), {
        data: series,
        lines: [
          { key: "ocf", label: "영업CF", color: "#10b981", axis: "left" },
          { key: "icf", label: "투자CF", color: "#f43f5e", axis: "left" },
          { key: "fcf_fin", label: "재무CF", color: "#6366f1", axis: "left" },
        ],
      });
    } else {
      // Default Sub-tab: 손익계산서 (Butler Top Table + Right Mini Structure Waterfall + Bottom Charts)
      const tableHtml = renderPeriodSummaryTableHtml(recent5, curPt.period, [
        { label: "매출액", key: "revenue", showYoY: true },
        { label: "영업이익", key: "operating_profit", showYoY: true },
        { label: "순이익", key: "net_income", showYoY: true },
      ]);
      canvas.innerHTML = `
        <div class="fin-top-split">
          <div class="b-card">
            <div class="b-card-head">
              <div class="b-card-title">손익 요약 <span class="b-card-unit">(컬럼을 클릭하면 우측 구조 차트가 바뀝니다)</span></div>
            </div>
            <div class="sheet-scroll">${tableHtml}</div>
          </div>
          <div class="b-card">
            <div class="b-card-head">
              <div class="b-card-title">${esc(curPt.label)} 손익 구조 분해</div>
            </div>
            <div id="isMiniWfBox" style="height:180px;"></div>
          </div>
        </div>

        <div class="chart-grid-2">
          <div class="b-card">
            <div class="b-card-head"><div class="b-card-title">매출액 & 영업이익 추이</div></div>
            <div class="svg-chart-box" id="isRevOpChart"></div>
          </div>
          <div class="b-card">
            <div class="b-card-head">
              <div class="b-card-title">전년 대비 영업이익 증감 요인 (${esc(curPt.label)})</div>
              <button type="button" class="ghost-btn" id="openIsCalcBtn" style="height:24px;font-size:11px;">계산 과정</button>
            </div>
            <div class="svg-chart-box" id="isYoYWfChart"></div>
          </div>
        </div>
      `;
      C.renderIncomeStructureMiniWaterfall($("isMiniWfBox"), curPt);
      C.renderComboChart($("isRevOpChart"), {
        data: series,
        bars: [
          { key: "revenue", label: "매출액", color: "#93c5fd", axis: "left" },
          { key: "operating_profit", label: "영업이익", color: "#5b42f3", axis: "left", colorBySign: true },
        ],
        lines: showStockOverlay
          ? [{ key: "closePrice", label: "주가(우)", color: "var(--chart-price)", axis: "right" }]
          : [],
        leftKind: "money",
        rightKind: "won",
      });
      lastWaterfallCalc = C.renderYoYFactorWaterfall($("isYoYWfChart"), curPt, prevPt);
      $("openIsCalcBtn")?.addEventListener("click", openWaterfallCalcDrawer);
    }

    canvas.querySelectorAll("[data-selperiod]").forEach((th) => {
      th.addEventListener("click", () => {
        selectedTablePeriod = th.dataset.selperiod;
        renderFinancialsTab(canvas, comp, series);
      });
    });
  }

  /* ---- TAB 3: 펀더멘탈 (Profitability & DuPont ROE / Growth / Stability) ---- */
  function renderFundamentalTab(canvas, comp, series) {
    if (!series.length) {
      canvas.innerHTML = `<div class="b-card"><div class="empty-box">데이터가 없습니다.</div></div>`;
      return;
    }
    const recent5 = series.slice(-5).reverse();

    if (activeSubTab === "growth") {
      const tableHtml = renderPeriodSummaryTableHtml(recent5, recent5[0].period, [
        { label: "매출 성장률 (YoY)", key: "rev_yoy", fmt: (v) => fmtPctVal(v, 1, true) },
        { label: "영업이익 성장률 (YoY)", key: "op_yoy", fmt: (v) => fmtPctVal(v, 1, true) },
        { label: "순이익 성장률 (YoY)", key: "ni_yoy", fmt: (v) => fmtPctVal(v, 1, true) },
      ]);
      canvas.innerHTML = `
        <div class="b-card"><div class="b-card-head"><div class="b-card-title">성장성 지표 요약 (전년 동기 대비)</div></div><div class="sheet-scroll">${tableHtml}</div></div>
        <div class="b-card"><div class="b-card-head"><div class="b-card-title">매출 · 영업이익 성장률 추이 (%)</div></div><div class="svg-chart-box tall" id="fundGrowthChart"></div></div>
      `;
      C.renderComboChart($("fundGrowthChart"), {
        data: series,
        bars: [{ key: "rev_yoy", label: "매출 성장률(%)", color: "#6898f3", axis: "left", kind: "pct", colorBySign: true }],
        lines: [{ key: "op_yoy", label: "영업이익 성장률(%)", color: "#e12d39", axis: "left", kind: "pct" }],
        leftKind: "pct",
      });
      return;
    }

    if (activeSubTab === "stability") {
      const tableHtml = renderPeriodSummaryTableHtml(recent5, recent5[0].period, [
        { label: "부채비율", key: "debt_ratio", fmt: (v) => fmtPctVal(v, 1) },
        { label: "유동비율", key: "current_ratio", fmt: (v) => fmtPctVal(v, 1) },
        { label: "현금성자산", key: "cash", fmt: fmtTM },
      ]);
      canvas.innerHTML = `
        <div class="b-card"><div class="b-card-head"><div class="b-card-title">재무 안정성 요약</div></div><div class="sheet-scroll">${tableHtml}</div></div>
        <div class="b-card"><div class="b-card-head"><div class="b-card-title">부채비율 & 유동비율 추이 (%)</div></div><div class="svg-chart-box tall" id="fundStabChart"></div></div>
      `;
      C.renderComboChart($("fundStabChart"), {
        data: series,
        bars: [{ key: "debt_ratio", label: "부채비율(%)", color: "#fbbf24", axis: "left", kind: "pct" }],
        lines: [{ key: "current_ratio", label: "유동비율(%)", color: "#10b981", axis: "left", kind: "pct" }],
        leftKind: "pct",
      });
      return;
    }

    // Default: Profitability & ROE DuPont
    const tableHtml = renderPeriodSummaryTableHtml(recent5, recent5[0].period, [
      { label: "ROE", key: "roe", fmt: (v) => fmtPctVal(v, 1) },
      { label: "영업이익률", key: "opm", fmt: (v) => fmtPctVal(v, 1) },
      { label: "순이익률", key: "npm", fmt: (v) => fmtPctVal(v, 1) },
      { label: "총자산회전율(배)", key: "dupont_ato", fmt: (v) => (v ? `${v.toFixed(2)}배` : "—") },
      { label: "재무레버리지(배)", key: "dupont_lev", fmt: (v) => (v ? `${v.toFixed(2)}배` : "—") },
    ]);
    canvas.innerHTML = `
      <div class="b-card">
        <div class="b-card-head"><div class="b-card-title">수익성 및 듀퐁 분해 요약</div></div>
        <div class="sheet-scroll">${tableHtml}</div>
      </div>
      <div class="b-card">
        <div class="b-card-head"><div class="b-card-title">ROE 듀퐁분석 (ROE = 순이익률 × 총자산회전율 × 재무레버리지)</div></div>
        <div class="svg-chart-box tall" id="fundDupontChart"></div>
      </div>
      <div class="b-card">
        <div class="b-card-head"><div class="b-card-title">이익률 추이 (매출총이익률 · 영업이익률 · 순이익률)</div></div>
        <div class="svg-chart-box" id="fundMarginChart"></div>
      </div>
    `;
    C.renderComboChart($("fundDupontChart"), {
      data: series,
      bars: [{ key: "roe", label: "ROE(%)", color: "#7c9cf8", axis: "left", kind: "pct", colorBySign: true }],
      lines: [
        { key: "dupont_npm", label: "순이익률(%)", color: "#ec4899", axis: "left", kind: "pct" },
        { key: "dupont_ato", label: "총자산회전율(배, 우)", color: "#eab308", axis: "right", kind: "mult" },
        { key: "dupont_lev", label: "재무레버리지(배, 우)", color: "#84cc16", axis: "right", kind: "mult" },
      ],
      leftKind: "pct",
      rightKind: "mult",
    });
    C.renderComboChart($("fundMarginChart"), {
      data: series,
      lines: [
        { key: "gpm", label: "매출총이익률", color: "#eab308", axis: "left", kind: "pct" },
        { key: "opm", label: "영업이익률", color: "#e12d39", axis: "left", kind: "pct" },
        { key: "npm", label: "순이익률", color: "#10b981", axis: "left", kind: "pct" },
      ],
      leftKind: "pct",
    });
  }

  /* ---- TAB 4: 밸류에이션 (PBR / PER / PSR Bands & Per-Share EPS/BPS) ---- */
  function renderValuationTab(canvas, comp, series) {
    if (activeSubTab === "pershare") {
      canvas.innerHTML = `
        <div class="chart-grid-2">
          <div class="b-card">
            <div class="b-card-head"><div class="b-card-title">주당순이익 (EPS) & 주가</div></div>
            <div class="svg-chart-box" id="valEpsChart"></div>
          </div>
          <div class="b-card">
            <div class="b-card-head"><div class="b-card-title">주당순자산 (BPS) & 주가</div></div>
            <div class="svg-chart-box" id="valBpsChart"></div>
          </div>
        </div>
        <div class="b-card">
          <div class="b-card-head"><div class="b-card-title">역사적 PBR · PSR 멀티플 추이 (배)</div></div>
          <div class="svg-chart-box" id="valMultChart"></div>
        </div>
      `;
      C.renderComboChart($("valEpsChart"), {
        data: series,
        bars: [{ key: "eps", label: "EPS(원)", color: "#fbbf24", axis: "left", kind: "won", colorBySign: true }],
        lines: [{ key: "closePrice", label: "주가(우)", color: "var(--chart-price)", axis: "right", kind: "won" }],
        leftKind: "won",
        rightKind: "won",
      });
      C.renderComboChart($("valBpsChart"), {
        data: series,
        bars: [{ key: "bps", label: "BPS(원)", color: "#60a5fa", axis: "left", kind: "won" }],
        lines: [{ key: "closePrice", label: "주가(우)", color: "var(--chart-price)", axis: "right", kind: "won" }],
        leftKind: "won",
        rightKind: "won",
      });
      C.renderComboChart($("valMultChart"), {
        data: series,
        lines: [
          { key: "pbr", label: "PBR(배)", color: "#5b42f3", axis: "left", kind: "mult" },
          { key: "psr", label: "PSR(배)", color: "#10b981", axis: "left", kind: "mult" },
        ],
        leftKind: "mult",
      });
      return;
    }

    canvas.innerHTML = `
      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">PBR 밴드 (순자산 대비) ${exTreasury ? '<span class="feed-badge cat-report">자사주 제외 유통주식 기준</span>' : ""}</div>
        </div>
        <div class="svg-chart-box tall" id="bandPbrBox"></div>
      </div>
      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">PER 밴드 (4분기누적 순이익 대비)</div>
        </div>
        <div class="svg-chart-box tall" id="bandPerBox"></div>
      </div>
      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">PSR 밴드 (4분기누적 매출액 대비)</div>
        </div>
        <div class="svg-chart-box tall" id="bandPsrBox"></div>
      </div>
    `;
    C.renderValuationBandChart($("bandPbrBox"), comp, "pbr", horizonYears, exTreasury);
    C.renderValuationBandChart($("bandPerBox"), comp, "per", horizonYears, exTreasury);
    C.renderValuationBandChart($("bandPsrBox"), comp, "psr", horizonYears, exTreasury);
  }

  /* ---- TAB 5: 주주환원 · 주가 (Technical MA + Period Returns + Dividends/Treasury) ---- */
  function renderStockTab(canvas, comp, series) {
    const m = comp.market || {};
    const sh = comp.shares || {};
    const prices = comp.prices || [];

    if (activeSubTab === "dividend") {
      const annualSeries = C.buildFinancialSeries(comp, "y", 5, false);
      canvas.innerHTML = `
        <div class="pf-kpi-row">
          <div class="pf-kpi-card">
            <div class="pf-kpi-label">최근 주당배당금 (DPS)</div>
            <div class="pf-kpi-val">${m.dps ? `${m.dps.toLocaleString("ko-KR")}원` : "—"}</div>
            <div class="pf-kpi-sub">시가 배당수익률 ${m.div_yield ? `${m.div_yield}%` : "—"}</div>
          </div>
          <div class="pf-kpi-card">
            <div class="pf-kpi-label">발행주식 총수 (보통주)</div>
            <div class="pf-kpi-val">${sh.issued_shares ? `${sh.issued_shares.toLocaleString("ko-KR")}주` : "—"}</div>
            <div class="pf-kpi-sub">기준 ${esc(sh.period || "최근 보고서")}</div>
          </div>
          <div class="pf-kpi-card">
            <div class="pf-kpi-label">자기주식수 (자사주)</div>
            <div class="pf-kpi-val">${sh.treasury_shares !== undefined ? `${sh.treasury_shares.toLocaleString("ko-KR")}주` : "—"}</div>
            <div class="pf-kpi-sub">자사주 비율 ${sh.treasury_ratio !== undefined ? `${sh.treasury_ratio}%` : "—"}</div>
          </div>
          <div class="pf-kpi-card">
            <div class="pf-kpi-label">유통주식수 / 외인소진율</div>
            <div class="pf-kpi-val">${sh.floating_shares ? `${sh.floating_shares.toLocaleString("ko-KR")}주` : "—"}</div>
            <div class="pf-kpi-sub">외국인 지분율 ${m.foreign_rate !== null && m.foreign_rate !== undefined ? `${m.foreign_rate}%` : "—"}</div>
          </div>
        </div>
        <div class="b-card">
          <div class="b-card-head"><div class="b-card-title">현금배당 지급 총액 추이 (연간 현금흐름표 기준)</div></div>
          <div class="svg-chart-box" id="divPaidChart"></div>
        </div>
      `;
      C.renderComboChart($("divPaidChart"), {
        data: annualSeries,
        bars: [{ key: "dividends_paid", label: "현금배당금 지급액", color: "#5b42f3", axis: "left" }],
        lines: [{ key: "fcf", label: "잉여현금흐름(FCF)", color: "#10b981", axis: "left" }],
      });
      return;
    }

    // Period Return calculations
    const calcReturnWeeks = (weeks) => {
      if (prices.length <= weeks) return null;
      const cur = prices[prices.length - 1].close;
      const past = prices[prices.length - 1 - weeks].close;
      return past > 0 ? ((cur - past) / past) * 100 : null;
    };
    const retPeriods = [
      { label: "1개월 (4주)", val: calcReturnWeeks(4) },
      { label: "3개월 (13주)", val: calcReturnWeeks(13) },
      { label: "6개월 (26주)", val: calcReturnWeeks(26) },
      { label: "1년 (52주)", val: calcReturnWeeks(52) },
      { label: "3년 (156주)", val: calcReturnWeeks(156) },
      { label: "5년 (250주)", val: calcReturnWeeks(Math.min(prices.length - 1, 250)) },
    ];

    canvas.innerHTML = `
      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">주간 수정주가 · 이동평균선 & 거래량</div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <div class="chart-legend">
              <span class="legend-item"><span class="legend-line" style="background:#8b5cf6"></span>MA5</span>
              <span class="legend-item"><span class="legend-line" style="background:#f59e0b"></span>MA20</span>
              <span class="legend-item"><span class="legend-line" style="background:#10b981"></span>MA60</span>
            </div>
            <div class="seg-group" id="stockRangeBtns">
              ${[
                [6, "6개월"],
                [12, "1년"],
                [36, "3년"],
                [60, "5년"],
              ]
                .map(
                  ([mo, lb]) =>
                    `<button type="button" class="seg-btn ${stockRangeMonths === mo ? "active" : ""}" data-smo="${mo}">${lb}</button>`
                )
                .join("")}
            </div>
          </div>
        </div>
        <div class="svg-chart-box tall" id="techPriceBox"></div>
      </div>

      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">기간별 주가 수익률 및 52주 범위</div>
          <span class="b-card-unit">52주 최저 ${m.low_52w ? m.low_52w.toLocaleString("ko-KR") : "—"}원 ~ 최고 ${m.high_52w ? m.high_52w.toLocaleString("ko-KR") : "—"}원</span>
        </div>
        <div class="sheet-scroll">
          <table class="period-summary-table">
            <thead>
              <tr>
                <th>구분</th>
                ${retPeriods.map((r) => `<th>${r.label}</th>`).join("")}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>기간 수익률</td>
                ${retPeriods
                  .map(
                    (r) =>
                      `<td class="${chgClass(r.val)}" style="font-weight:800;">${r.val !== null ? `${r.val > 0 ? "+" : ""}${r.val.toFixed(1)}%` : "—"}</td>`
                  )
                  .join("")}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;

    C.renderStockTechnicalChart($("techPriceBox"), prices, stockRangeMonths);
    canvas.querySelectorAll("[data-smo]").forEach((b) => {
      b.addEventListener("click", () => {
        stockRangeMonths = Number(b.dataset.smo);
        renderStockTab(canvas, comp, series);
      });
    });
  }

  /* ---- TAB 6: VS 기업비교 (Multi-Company Overlay inside Company View) ---- */
  function buildMultiCompanyDataset(codes, metricKey, mode, years) {
    const allLabelsMap = new Map();
    const perCompany = {};

    codes.forEach((code) => {
      const comp = getCompany(code);
      if (!comp) return;
      const ser = C.buildFinancialSeries(comp, mode, years, false);
      const basePrice = ser.find((s) => s.closePrice)?.closePrice || 1;
      perCompany[code] = {};
      ser.forEach((pt) => {
        allLabelsMap.set(pt.period, { period: pt.period, label: pt.label, sortKey: pt.year * 10 + pt.quarter });
        perCompany[code][pt.period] =
          metricKey === "price_norm"
            ? pt.closePrice
              ? (pt.closePrice / basePrice) * 100
              : null
            : pt[metricKey];
      });
    });

    const timeline = Array.from(allLabelsMap.values()).sort((a, b) => a.sortKey - b.sortKey);
    return timeline.map((t) => {
      const row = { period: t.period, label: t.label, fullLabel: `${t.period} 비교` };
      codes.forEach((code) => {
        row[`c_${code}`] = perCompany[code]?.[t.period] ?? null;
      });
      return row;
    });
  }

  function renderCompareTab(canvas, comp) {
    const allCodes = getOrderedCodes();
    if (!compareCodes.length) {
      compareCodes = [comp.company.stock_code, ...allCodes.filter((c) => c !== comp.company.stock_code).slice(0, 2)];
    }
    if (!compareCodes.includes(comp.company.stock_code)) {
      compareCodes = [comp.company.stock_code, ...compareCodes.slice(0, 4)];
    }
    const meta = COMPARE_METRICS.find((m) => m.key === compareMetric) || COMPARE_METRICS[0];

    canvas.innerHTML = `
      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">비교 지표 선택</div>
        </div>
        <div class="chip-check-list" id="cmpMetricPills">
          ${COMPARE_METRICS.map(
            (m) =>
              `<button type="button" class="pill-toggle ${m.key === compareMetric ? "active" : ""}" data-cmpmetric="${m.key}">${esc(m.label)}</button>`
          ).join("")}
        </div>
        <div style="margin-top:10px;" class="chip-check-list" id="cmpStockPills">
          ${allCodes
            .map((code) => {
              const nm = getCompany(code).company.name;
              const on = compareCodes.includes(code);
              return `<button type="button" class="pill-toggle ${on ? "active" : ""}" data-cmpcode="${esc(code)}">${on ? "✓ " : "+ "}${esc(nm)}</button>`;
            })
            .join("")}
        </div>
      </div>

      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">기업 간 ${esc(meta.label)} 비교</div>
          <div class="chart-legend" id="cmpLegend"></div>
        </div>
        <div class="svg-chart-box tall" id="cmpChartBox"></div>
      </div>
    `;

    const dataset = buildMultiCompanyDataset(compareCodes, compareMetric, aggMode, horizonYears);
    const lineDefs = compareCodes.map((code, i) => ({
      key: `c_${code}`,
      label: getCompany(code)?.company?.name || code,
      color: PALETTE[i % PALETTE.length],
      axis: "left",
      kind: meta.kind,
      width: code === comp.company.stock_code ? 2.6 : 1.8,
    }));

    $("cmpLegend").innerHTML = lineDefs
      .map((l) => `<span class="legend-item"><span class="legend-line" style="background:${l.color}"></span>${esc(l.label)}</span>`)
      .join("");

    C.renderComboChart($("cmpChartBox"), {
      data: dataset,
      lines: lineDefs,
      leftKind: meta.kind,
    });

    canvas.querySelectorAll("[data-cmpmetric]").forEach((b) => {
      b.addEventListener("click", () => {
        compareMetric = b.dataset.cmpmetric;
        renderCompareTab(canvas, comp);
      });
    });
    canvas.querySelectorAll("[data-cmpcode]").forEach((b) => {
      b.addEventListener("click", () => {
        const cd = b.dataset.cmpcode;
        if (compareCodes.includes(cd)) {
          if (compareCodes.length > 1) compareCodes = compareCodes.filter((x) => x !== cd);
        } else {
          compareCodes.push(cd);
        }
        renderCompareTab(canvas, comp);
      });
    });
  }

  /* ==========================================================================
     ROUTE 2: Watchlist Screener Spreadsheet View
     ========================================================================== */
  function buildScreenerRows() {
    return getOrderedCodes().map((code) => {
      const comp = getCompany(code);
      const m = comp.market || {};
      const ser = C.buildFinancialSeries(comp, watchBasis === "ttm" ? "ttm" : "q", 3, false);
      const cur = ser.length ? ser[ser.length - 1] : null;
      return {
        code,
        name: comp.company.name,
        logo: m.logo_url || "",
        period: cur?.label || "—",
        close: m.close ?? null,
        chgPct: m.change_pct ?? null,
        mcap: m.market_cap ?? 0,
        mcapStr: m.market_cap_str || "—",
        roe: cur?.roe ?? null,
        opm: cur?.opm ?? null,
        npm: cur?.npm ?? null,
        revYoY: cur?.rev_yoy ?? null,
        opYoY: cur?.op_yoy ?? null,
        niYoY: cur?.ni_yoy ?? null,
        debtRatio: cur?.debt_ratio ?? null,
        per: m.per ?? cur?.per ?? null,
        fPer: m.f_per ?? null,
        pbr: m.pbr ?? cur?.pbr ?? null,
        divYield: m.div_yield ?? null,
        memoCount: (memosByCode[code] || []).length,
      };
    });
  }

  function renderWatchlistView() {
    document.querySelectorAll("#watchBasisGroup .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.wbasis === watchBasis);
    });

    const cols = [
      { key: "rank", label: "#", left: true, nosort: true },
      { key: "name", label: "기업명", left: true },
      { key: "close", label: "현재가" },
      { key: "chgPct", label: "등락률" },
      { key: "mcap", label: "시가총액" },
      { key: "roe", label: "ROE" },
      { key: "opm", label: "영업이익률" },
      { key: "npm", label: "순이익률" },
      { key: "revYoY", label: "매출 성장률" },
      { key: "opYoY", label: "영업이익 성장률" },
      { key: "per", label: "PER" },
      { key: "fPer", label: "fPER" },
      { key: "pbr", label: "PBR" },
      { key: "debtRatio", label: "부채비율" },
      { key: "divYield", label: "배당수익률" },
    ];

    const rows = buildScreenerRows();
    const sk = watchSort.key;
    const dir = watchSort.dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      if (sk === "name") return a.name.localeCompare(b.name, "ko") * dir;
      const va = a[sk] ?? -Infinity;
      const vb = b[sk] ?? -Infinity;
      return (va - vb) * dir;
    });

    $("watchlistThead").innerHTML = `
      <tr>
        ${cols
          .map((c) => {
            const arrow = c.key === sk ? (watchSort.dir === "asc" ? " ↑" : " ↓") : "";
            return `<th class="${c.left ? "col-left" : ""}" ${c.nosort ? "" : `data-wsort="${c.key}"`}>${c.label}${arrow}</th>`;
          })
          .join("")}
      </tr>
    `;

    $("watchlistTbody").innerHTML = rows
      .map(
        (r, i) => `
        <tr data-wrow="${esc(r.code)}">
          <td class="col-left" style="color:var(--text-muted);">${i + 1}</td>
          <td class="col-left">
            <div style="display:inline-flex;align-items:center;gap:7px;font-weight:700;">
              <span>${esc(r.name)}</span>
              <span style="font-size:11px;color:var(--text-muted);font-weight:500;">${esc(r.code)}</span>
              ${r.memoCount ? `<span class="feed-badge cat-memo">📝 ${r.memoCount}</span>` : ""}
            </div>
          </td>
          <td style="font-weight:700;">${r.close ? `${r.close.toLocaleString("ko-KR")}원` : "—"}</td>
          <td>${fmtChgBadge(r.chgPct)}</td>
          <td style="font-weight:600;">${esc(r.mcapStr)}</td>
          <td class="${chgClass(r.roe)}" style="font-weight:700;">${fmtPctVal(r.roe, 1)}</td>
          <td>${fmtPctVal(r.opm, 1)}</td>
          <td>${fmtPctVal(r.npm, 1)}</td>
          <td class="${chgClass(r.revYoY)}">${fmtPctVal(r.revYoY, 1, true)}</td>
          <td class="${chgClass(r.opYoY)}">${fmtPctVal(r.opYoY, 1, true)}</td>
          <td>${r.per ? Number(r.per).toFixed(1) : "—"}</td>
          <td>${r.fPer ? Number(r.fPer).toFixed(1) : "—"}</td>
          <td>${r.pbr ? Number(r.pbr).toFixed(2) : "—"}</td>
          <td>${fmtPctVal(r.debtRatio, 1)}</td>
          <td>${r.divYield ? `${Number(r.divYield).toFixed(2)}%` : "—"}</td>
        </tr>
      `
      )
      .join("");

    $("watchlistThead").querySelectorAll("[data-wsort]").forEach((th) => {
      th.addEventListener("click", () => {
        const k = th.dataset.wsort;
        if (watchSort.key === k) watchSort.dir = watchSort.dir === "desc" ? "asc" : "desc";
        else {
          watchSort.key = k;
          watchSort.dir = "desc";
        }
        renderWatchlistView();
      });
    });

    $("watchlistTbody").querySelectorAll("[data-wrow]").forEach((tr) => {
      tr.addEventListener("click", () => selectCompany(tr.dataset.wrow, true));
    });
  }

  /* ==========================================================================
     ROUTE 3: Integrated Global Insights Stream
     ========================================================================== */
  function renderGlobalInsightView() {
    const sel = $("insightCompanyFilter");
    const codes = getOrderedCodes();
    sel.innerHTML =
      `<option value="ALL">전체 관심기업 (${codes.length})</option>` +
      codes
        .map(
          (c) =>
            `<option value="${esc(c)}" ${c === globalInsightCode ? "selected" : ""}>${esc(getCompany(c).company.name)}</option>`
        )
        .join("");

    document.querySelectorAll("#globalInsightTabs .feed-pill").forEach((b) => {
      b.classList.toggle("active", b.dataset.gfeed === globalInsightFilter);
    });

    let all = [];
    codes.forEach((c) => {
      if (globalInsightCode !== "ALL" && c !== globalInsightCode) return;
      all = all.concat(collectFeedItemsForCompany(getCompany(c)));
    });
    if (globalInsightFilter !== "all") {
      all = all.filter((it) => it.type === globalInsightFilter);
    }
    all.sort((a, b) => (b.date || "").localeCompare(a.date || ""));

    const grid = $("globalInsightList");
    if (!all.length) {
      grid.innerHTML = `<div class="empty-box">조건에 맞는 인사이트 피드가 없습니다.</div>`;
      return;
    }

    grid.innerHTML = all
      .slice(0, 90)
      .map((it) => {
        const pct = getCompany(it.code)?.market?.change_pct;
        return `
          <article class="feed-card" data-ginscode="${esc(it.code)}" data-ginsurl="${esc(it.url || "")}">
            <div class="feed-card-top">
              <div style="display:flex;align-items:center;gap:6px;">
                <span class="feed-badge ${it.badgeCls}">${esc(it.badge)}</span>
                <strong style="font-size:12.5px;">${esc(it.companyName)}</strong>
                ${pct !== null && pct !== undefined ? fmtChgBadge(pct) : ""}
              </div>
              <span class="feed-time">${esc(it.date)}</span>
            </div>
            <div class="feed-title">${esc(it.title)}</div>
            ${it.desc && it.desc !== it.title ? `<div class="feed-desc">${esc(it.desc.slice(0, 150))}</div>` : ""}
            <div class="feed-meta-foot">
              <span>${esc(it.source)}</span>
              <span style="color:var(--accent);font-weight:600;">${it.url ? "원문 열기 ↗" : "기업 이동 →"}</span>
            </div>
          </article>
        `;
      })
      .join("");

    grid.querySelectorAll("[data-ginscode]").forEach((card) => {
      card.addEventListener("click", () => {
        const url = card.dataset.ginsurl;
        if (url) window.open(url, "_blank", "noopener");
        else selectCompany(card.dataset.ginscode, true);
      });
    });
  }

  /* ==========================================================================
     ROUTE 4: Local-Storage Portfolio Dashboard
     ========================================================================== */
  function renderPortfolioView() {
    const box = $("portfolioContent");
    const entries = Object.entries(portfolio.holdings || {}).filter(([, h]) => Number(h.qty) > 0);
    const cash = Number(portfolio.cash) || 0;

    if (!entries.length && cash <= 0) {
      box.innerHTML = `
        <div class="b-card" style="text-align:center;padding:42px 20px;">
          <h3 style="font-size:16px;font-weight:800;">나만의 포트폴리오를 구성해 보세요</h3>
          <p style="color:var(--text-muted);margin-top:6px;">보유 주식 수량과 매수 평단가를 기록하면 실시간 시세 기준 자산 현황, 수익률, 예상 배당금을 시각화합니다.<br/>입력한 정보는 외부 서버로 전송되지 않고 현재 브라우저에만 저장됩니다.</p>
          <button type="button" class="primary-sm-btn" style="margin-top:14px;" id="emptyAddPfBtn">+ 첫 보유 종목 추가하기</button>
        </div>
      `;
      $("emptyAddPfBtn")?.addEventListener("click", () => openPortfolioModal(selectedCode));
      return;
    }

    let stockEvalTotal = 0;
    let stockCostTotal = 0;
    let dailyGainTotal = 0;
    let estDivTotal = 0;

    const rows = entries.map(([code, h]) => {
      const comp = getCompany(code);
      const m = comp?.market || {};
      const nm = comp?.company?.name || code;
      const qty = Number(h.qty) || 0;
      const avg = Number(h.avgPrice) || 0;
      const cur = m.close || avg;
      const chgWon = m.change || 0;
      const dps = m.dps || 0;

      const evalAmt = cur * qty;
      const costAmt = avg * qty;
      const pnl = evalAmt - costAmt;
      const pnlPct = costAmt > 0 ? (pnl / costAmt) * 100 : 0;
      const dayPnl = chgWon * qty;
      const divAmt = dps * qty;

      stockEvalTotal += evalAmt;
      stockCostTotal += costAmt;
      dailyGainTotal += dayPnl;
      estDivTotal += divAmt;

      return { code, nm, account: h.account || "기본계좌", qty, avg, cur, evalAmt, costAmt, pnl, pnlPct, dayPnl, divAmt };
    });

    rows.sort((a, b) => b.evalAmt - a.evalAmt);
    const totalAssets = stockEvalTotal + cash;
    const totalPnl = stockEvalTotal - stockCostTotal;
    const totalPnlPct = stockCostTotal > 0 ? (totalPnl / stockCostTotal) * 100 : 0;

    box.innerHTML = `
      <div class="pf-kpi-row">
        <div class="pf-kpi-card">
          <div class="pf-kpi-label">총 자산 (주식 + 예수금)</div>
          <div class="pf-kpi-val">${fmtM(totalAssets)}</div>
          <div class="pf-kpi-sub">주식 ${fmtM(stockEvalTotal)} · 예수금 ${fmtM(cash)}</div>
        </div>
        <div class="pf-kpi-card">
          <div class="pf-kpi-label">총 평가손익</div>
          <div class="pf-kpi-val ${chgClass(totalPnl)}">${C.fmtSignedMoney(totalPnl)}</div>
          <div class="pf-kpi-sub ${chgClass(totalPnlPct)}">${totalPnlPct > 0 ? "+" : ""}${totalPnlPct.toFixed(2)}%</div>
        </div>
        <div class="pf-kpi-card">
          <div class="pf-kpi-label">오늘 일일손익</div>
          <div class="pf-kpi-val ${chgClass(dailyGainTotal)}">${C.fmtSignedMoney(dailyGainTotal)}</div>
          <div class="pf-kpi-sub">전일 종가 대비</div>
        </div>
        <div class="pf-kpi-card">
          <div class="pf-kpi-label">연간 예상 배당금</div>
          <div class="pf-kpi-val">${fmtM(estDivTotal)}</div>
          <div class="pf-kpi-sub">배당수익률(원금 대비) ${stockCostTotal > 0 ? ((estDivTotal / stockCostTotal) * 100).toFixed(2) : "0.00"}%</div>
        </div>
      </div>

      <div class="chart-grid-2">
        <div class="b-card">
          <div class="b-card-head"><div class="b-card-title">종목별 평가금액 vs 매수금액</div></div>
          <div class="svg-chart-box" id="pfBarBox"></div>
        </div>
        <div class="b-card">
          <div class="b-card-head"><div class="b-card-title">자산 배분 비중</div></div>
          <div id="pfDonutBox" style="min-height:195px;display:flex;align-items:center;"></div>
        </div>
      </div>

      <div class="b-card">
        <div class="b-card-head"><div class="b-card-title">보유 종목 상세 (클릭하여 수정)</div></div>
        <div class="sheet-scroll">
          <table class="screener-table">
            <thead>
              <tr>
                <th class="col-left">기업명</th>
                <th class="col-left">계좌</th>
                <th>보유수량</th>
                <th>매수단가</th>
                <th>현재가</th>
                <th>평가금액</th>
                <th>비중</th>
                <th>평가손익</th>
                <th>수익률</th>
                <th>예상배당</th>
              </tr>
            </thead>
            <tbody id="pfTableBody">
              ${rows
                .map(
                  (r) => `
                <tr data-editpf="${esc(r.code)}">
                  <td class="col-left" style="font-weight:700;">${esc(r.nm)}</td>
                  <td class="col-left">${esc(r.account)}</td>
                  <td>${r.qty.toLocaleString("ko-KR")}주</td>
                  <td>${r.avg.toLocaleString("ko-KR")}원</td>
                  <td>${r.cur.toLocaleString("ko-KR")}원</td>
                  <td style="font-weight:700;">${fmtM(r.evalAmt)}</td>
                  <td>${totalAssets > 0 ? ((r.evalAmt / totalAssets) * 100).toFixed(1) : "0.0"}%</td>
                  <td class="${chgClass(r.pnl)}" style="font-weight:700;">${C.fmtSignedMoney(r.pnl)}</td>
                  <td class="${chgClass(r.pnlPct)}" style="font-weight:700;">${r.pnlPct > 0 ? "+" : ""}${r.pnlPct.toFixed(2)}%</td>
                  <td>${fmtM(r.divAmt)}</td>
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;

    C.renderComboChart($("pfBarBox"), {
      data: rows.map((r) => ({ label: r.nm, fullLabel: r.nm, evalAmt: r.evalAmt, costAmt: r.costAmt })),
      bars: [
        { key: "evalAmt", label: "평가금액", color: "#5b42f3", axis: "left" },
        { key: "costAmt", label: "매수원금", color: "#cbd5e1", axis: "left" },
      ],
      leftKind: "money",
    });

    const slices = rows.map((r) => ({ label: r.nm, value: r.evalAmt }));
    if (cash > 0) slices.push({ label: "예수금(현금)", value: cash });
    C.renderDonutChart($("pfDonutBox"), slices);

    $("pfTableBody")?.querySelectorAll("[data-editpf]").forEach((tr) => {
      tr.addEventListener("click", () => openPortfolioModal(tr.dataset.editpf));
    });
  }

  /* ==========================================================================
     ROUTE 5: Custom Multi-Metric / Multi-Company Chart Builder Workbench
     ========================================================================== */
  function renderToolsView() {
    document.querySelectorAll("#toolsAggGroup .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tagg === toolsAgg);
    });
    const allCodes = getOrderedCodes();
    if (!toolsCompany || !appData?.companies?.[toolsCompany]) toolsCompany = selectedCode || allCodes[0];
    if (!toolsCompareCodes.length) toolsCompareCodes = allCodes.slice(0, 3);

    const metricPool = [
      { key: "revenue", label: "매출액", axis: "left", kind: "money", type: "bar", color: "#93c5fd" },
      { key: "operating_profit", label: "영업이익", axis: "left", kind: "money", type: "bar", color: "#5b42f3" },
      { key: "net_income", label: "순이익", axis: "left", kind: "money", type: "bar", color: "#34d399" },
      { key: "fcf", label: "잉여현금흐름(FCF)", axis: "left", kind: "money", type: "bar", color: "#60a5fa" },
      { key: "equity", label: "자본총계", axis: "left", kind: "money", type: "line", color: "#2563eb" },
      { key: "opm", label: "영업이익률(%)", axis: "right", kind: "pct", type: "line", color: "#e12d39" },
      { key: "roe", label: "ROE(%)", axis: "right", kind: "pct", type: "line", color: "#ec4899" },
      { key: "debt_ratio", label: "부채비율(%)", axis: "right", kind: "pct", type: "line", color: "#f59e0b" },
      { key: "closePrice", label: "주가(원)", axis: "right", kind: "won", type: "line", color: "var(--chart-price)" },
    ];

    const wb = $("toolsWorkbench");
    wb.innerHTML = `
      <div class="b-card" style="display:flex;flex-direction:column;">
        <div class="b-card-head">
          <div class="seg-group">
            <button type="button" class="seg-btn ${toolsMode === "multi_metric" ? "active" : ""}" data-tmode="multi_metric">단일 기업 · 다중 지표</button>
            <button type="button" class="seg-btn ${toolsMode === "multi_company" ? "active" : ""}" data-tmode="multi_company">다중 기업 · 지표 비교</button>
          </div>
          <div class="chart-legend" id="toolsLegend"></div>
        </div>
        <div class="svg-chart-box tall" id="toolsCanvasBox" style="flex:1;min-height:340px;"></div>
      </div>

      <div class="b-card">
        ${
          toolsMode === "multi_metric"
            ? `
            <div class="b-card-title" style="margin-bottom:8px;">대상 기업</div>
            <select id="toolsCompSelect" class="modal-input" style="margin-bottom:14px;">
              ${allCodes.map((c) => `<option value="${esc(c)}" ${c === toolsCompany ? "selected" : ""}>${esc(getCompany(c).company.name)} (${esc(c)})</option>`).join("")}
            </select>
            <div class="b-card-title" style="margin-bottom:8px;">표시 지표 선택 (최대 5개)</div>
            <div class="chip-check-list">
              ${metricPool
                .map((m) => {
                  const on = toolsSelectedMetrics.includes(m.key);
                  return `<button type="button" class="pill-toggle ${on ? "active" : ""}" data-tmetric="${m.key}">${on ? "✓ " : "+ "}${esc(m.label)}</button>`;
                })
                .join("")}
            </div>
          `
            : `
            <div class="b-card-title" style="margin-bottom:8px;">비교할 지표</div>
            <div class="chip-check-list" style="margin-bottom:14px;">
              ${COMPARE_METRICS.map(
                (m) => `<button type="button" class="pill-toggle ${m.key === toolsCompareMetric ? "active" : ""}" data-tcmetric="${m.key}">${esc(m.label)}</button>`
              ).join("")}
            </div>
            <div class="b-card-title" style="margin-bottom:8px;">비교 기업 선택</div>
            <div class="chip-check-list">
              ${allCodes
                .map((c) => {
                  const on = toolsCompareCodes.includes(c);
                  return `<button type="button" class="pill-toggle ${on ? "active" : ""}" data-tccode="${esc(c)}">${on ? "✓ " : "+ "}${esc(getCompany(c).company.name)}</button>`;
                })
                .join("")}
            </div>
          `
        }
      </div>
    `;

    if (toolsMode === "multi_metric") {
      const comp = getCompany(toolsCompany);
      const ser = C.buildFinancialSeries(comp, toolsAgg, 5, false);
      const chosen = metricPool.filter((m) => toolsSelectedMetrics.includes(m.key));
      const bars = chosen.filter((m) => m.type === "bar");
      const lines = chosen.filter((m) => m.type === "line");
      const rightKind = lines.find((l) => l.axis === "right")?.kind || "pct";

      $("toolsLegend").innerHTML = chosen
        .map((m) => `<span class="legend-item"><span class="legend-dot" style="background:${m.color}"></span>${esc(m.label)}</span>`)
        .join("");

      C.renderComboChart($("toolsCanvasBox"), {
        data: ser,
        bars,
        lines,
        leftKind: "money",
        rightKind,
      });
    } else {
      const meta = COMPARE_METRICS.find((m) => m.key === toolsCompareMetric) || COMPARE_METRICS[0];
      const ds = buildMultiCompanyDataset(toolsCompareCodes, toolsCompareMetric, toolsAgg, 5);
      const lines = toolsCompareCodes.map((c, i) => ({
        key: `c_${c}`,
        label: getCompany(c)?.company?.name || c,
        color: PALETTE[i % PALETTE.length],
        axis: "left",
        kind: meta.kind,
        width: 2.2,
      }));
      $("toolsLegend").innerHTML = lines
        .map((l) => `<span class="legend-item"><span class="legend-line" style="background:${l.color}"></span>${esc(l.label)}</span>`)
        .join("");
      C.renderComboChart($("toolsCanvasBox"), {
        data: ds,
        lines,
        leftKind: meta.kind,
      });
    }

    wb.querySelectorAll("[data-tmode]").forEach((b) => {
      b.addEventListener("click", () => {
        toolsMode = b.dataset.tmode;
        renderToolsView();
      });
    });
    $("toolsCompSelect")?.addEventListener("change", (e) => {
      toolsCompany = e.target.value;
      renderToolsView();
    });
    wb.querySelectorAll("[data-tmetric]").forEach((b) => {
      b.addEventListener("click", () => {
        const k = b.dataset.tmetric;
        if (toolsSelectedMetrics.includes(k)) {
          if (toolsSelectedMetrics.length > 1) toolsSelectedMetrics = toolsSelectedMetrics.filter((x) => x !== k);
        } else if (toolsSelectedMetrics.length < 5) {
          toolsSelectedMetrics.push(k);
        }
        renderToolsView();
      });
    });
    wb.querySelectorAll("[data-tcmetric]").forEach((b) => {
      b.addEventListener("click", () => {
        toolsCompareMetric = b.dataset.tcmetric;
        renderToolsView();
      });
    });
    wb.querySelectorAll("[data-tccode]").forEach((b) => {
      b.addEventListener("click", () => {
        const cd = b.dataset.tccode;
        if (toolsCompareCodes.includes(cd)) {
          if (toolsCompareCodes.length > 1) toolsCompareCodes = toolsCompareCodes.filter((x) => x !== cd);
        } else {
          toolsCompareCodes.push(cd);
        }
        renderToolsView();
      });
    });
  }

  /* ==========================================================================
     Modals, Drawers & Server API Actions
     ========================================================================== */
  function closeAllModals() {
    $("modalBackdrop").classList.add("hidden");
    ["searchModal", "profileModal", "portfolioModal", "settingsModal", "calcDrawer"].forEach((id) => {
      $(id)?.classList.add("hidden");
    });
  }

  function openModal(id) {
    closeAllModals();
    $("modalBackdrop").classList.remove("hidden");
    $(id).classList.remove("hidden");
  }

  function openSearchModal() {
    openModal("searchModal");
    const inp = $("globalSearchInput");
    inp.value = "";
    $("globalSearchMsg").classList.add("hidden");
    renderSearchModalList("");
    setTimeout(() => inp.focus(), 30);
  }

  async function renderSearchModalList(query) {
    const box = $("globalSearchResults");
    const ql = query.trim().toLowerCase();
    const localMatches = getOrderedCodes()
      .map((c) => getCompany(c))
      .filter((comp) => !ql || comp.company.name.toLowerCase().includes(ql) || comp.company.stock_code.includes(ql));

    let html = localMatches
      .map(
        (comp) => `
        <button type="button" class="search-row-btn" data-jumpcode="${esc(comp.company.stock_code)}">
          <div>
            <strong>${esc(comp.company.name)}</strong>
            <span style="font-size:11.5px;color:var(--text-muted);margin-left:6px;">${esc(comp.company.stock_code)}</span>
          </div>
          <span class="feed-badge cat-report">내 관심기업 →</span>
        </button>
      `
      )
      .join("");

    if (!isStaticMode && ql.length >= 1) {
      try {
        const resp = await fetch(`/api/search?q=${encodeURIComponent(query.trim())}`);
        if (resp.ok) {
          const data = await resp.json();
          const existingSet = new Set(getOrderedCodes());
          const extra = (data.items || []).filter((it) => !existingSet.has(it.stock_code));
          html += extra
            .map(
              (it) => `
              <button type="button" class="search-row-btn" data-addcode="${esc(it.stock_code)}" data-addname="${esc(it.name)}">
                <div>
                  <strong>${esc(it.name)}</strong>
                  <span style="font-size:11.5px;color:var(--text-muted);margin-left:6px;">${esc(it.stock_code)}</span>
                </div>
                <span class="feed-badge cat-memo">+ 관심기업 추가</span>
              </button>
            `
            )
            .join("");
        }
      } catch {
        // ignore search network errors
      }
    } else if (isStaticMode && ql && !localMatches.length) {
      html = `
        <div class="empty-box">
          현재 등록된 관심기업에 '${esc(query)}'이(가) 없습니다.<br/>
          ${appData?.config_edit_url ? `<a href="${esc(appData.config_edit_url)}" target="_blank" rel="noopener noreferrer" class="primary-sm-btn" style="margin-top:10px;text-decoration:none;">GitHub config.json에 종목 추가하기 ↗</a>` : ""}
        </div>
      `;
    }

    box.innerHTML = html || `<div class="empty-box">일치하는 기업이 없습니다.</div>`;
    box.querySelectorAll("[data-jumpcode]").forEach((b) => {
      b.addEventListener("click", () => {
        closeAllModals();
        selectCompany(b.dataset.jumpcode, true);
      });
    });
    box.querySelectorAll("[data-addcode]").forEach((b) => {
      b.addEventListener("click", () => addCompanyOnServer(b.dataset.addname, b.dataset.addcode));
    });
  }

  async function addCompanyOnServer(name, stock_code) {
    const msg = $("globalSearchMsg");
    msg.textContent = `${name || stock_code}의 5개년 재무·공시·시세를 수집 중입니다… (약 5~10초)`;
    msg.classList.remove("hidden");
    try {
      const resp = await fetch("/api/companies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, stock_code }),
      });
      const json = await resp.json();
      if (!resp.ok) {
        msg.textContent = json.error || "추가하지 못했습니다.";
        return;
      }
      appData = json.data;
      closeAllModals();
      selectCompany(json.stock_code, true);
    } catch {
      msg.textContent = "로컬 서버와 통신할 수 없습니다.";
    }
  }

  async function deleteCompanyOnServer(code, name) {
    if (!confirm(`${name} (${code})을(를) 관심기업에서 삭제할까요?`)) return;
    try {
      const resp = await fetch("/api/companies/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stock_code: code }),
      });
      const json = await resp.json();
      if (!resp.ok) return;
      appData = json.data;
      openTabs = openTabs.filter((c) => c !== code);
      saveJson(LS_KEYS.TABS, openTabs);
      if (selectedCode === code) {
        selectedCode = getOrderedCodes()[0] || "";
      }
      renderAll();
    } catch {
      // ignore
    }
  }

  function openProfileModal() {
    const comp = getCompany();
    if (!comp) return;
    const p = comp.profile || {};
    const m = comp.market || {};
    $("profileModalTitle").textContent = `${comp.company.name} 기업개요`;
    const fields = [
      ["정식 회사명", p.corp_name || comp.company.name],
      ["영문 회사명", p.corp_name_eng || "—"],
      ["대표자명", p.ceo_nm || "—"],
      ["시장 / 종목코드", `${m.market_name || p.market || "—"} · ${comp.company.stock_code}`],
      ["업종", `${comp.company.sector || p.sector_name || "—"}${p.induty_code ? ` (코드 ${p.induty_code})` : ""}`],
      ["설립일 / 결산월", `${p.est_dt || "—"} / ${p.acc_mt || "—"}`],
      ["법인등록번호", p.jurir_no || "—"],
      ["사업자등록번호", p.bizr_no || "—"],
      ["주소", p.adres || "—"],
      ["전화 / 팩스", `${p.phn_no || "—"} / ${p.fax_no || "—"}`],
      [
        "홈페이지",
        p.hm_url ? `<a href="${esc(p.hm_url)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);">${esc(p.hm_url)}</a>` : "—",
        true,
      ],
      [
        "IR 페이지",
        p.ir_url ? `<a href="${esc(p.ir_url)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);">${esc(p.ir_url)}</a>` : "—",
        true,
      ],
    ];

    $("profileModalBody").innerHTML = `
      <table class="profile-grid-table">
        <tbody>
          ${fields
            .map(
              ([k, v, rawHtml]) => `
            <tr>
              <th>${esc(k)}</th>
              <td>${rawHtml ? v : esc(v)}</td>
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    `;
    openModal("profileModal");
  }

  function openPortfolioModal(defaultCode) {
    const codes = getOrderedCodes();
    const sel = $("pfStockSelect");
    const target = defaultCode && appData?.companies?.[defaultCode] ? defaultCode : codes[0];
    sel.innerHTML = codes
      .map((c) => `<option value="${esc(c)}" ${c === target ? "selected" : ""}>${esc(getCompany(c).company.name)} (${esc(c)})</option>`)
      .join("");

    const syncForm = (cd) => {
      const h = portfolio.holdings?.[cd] || {};
      const curClose = getCompany(cd)?.market?.close || "";
      $("pfAccountInput").value = h.account || "기본계좌";
      $("pfQtyInput").value = h.qty || "";
      $("pfAvgInput").value = h.avgPrice || curClose;
      $("pfCashInput").value = portfolio.cash || "";
    };
    syncForm(target);
    sel.onchange = () => syncForm(sel.value);
    openModal("portfolioModal");
  }

  function openWaterfallCalcDrawer() {
    const body = $("drawerContent");
    if (!lastWaterfallCalc) {
      body.innerHTML = `<div class="empty-box">계산 가능한 전기·당기 비교 데이터가 없습니다.</div>`;
    } else {
      body.innerHTML =
        `<div class="calc-block">
          <div style="font-weight:800;">실제 영업이익 변동 (${esc(lastWaterfallCalc.prevPeriod)} → ${esc(lastWaterfallCalc.curPeriod)})</div>
          <div style="margin-top:4px;">${fmtM(lastWaterfallCalc.prevOp)} → ${fmtM(lastWaterfallCalc.curOp)}</div>
          <div class="${chgClass(lastWaterfallCalc.diffOp)}" style="font-size:16px;font-weight:800;margin-top:4px;">${C.fmtSignedMoney(lastWaterfallCalc.diffOp)}</div>
        </div>` +
        lastWaterfallCalc.calcDetails
          .map(
            (d) => `
          <div class="calc-block">
            <div style="font-weight:800;">${esc(d.title)}</div>
            <div style="font-size:11.5px;color:var(--text-muted);margin:3px 0;">${esc(d.formula)}</div>
            <div style="font-size:12px;">${esc(d.nums)}</div>
            <div class="${chgClass(d.result)}" style="font-size:15px;font-weight:800;margin-top:4px;">${C.fmtSignedMoney(d.result)}</div>
          </div>
        `
          )
          .join("");
    }
    $("modalBackdrop").classList.remove("hidden");
    $("calcDrawer").classList.remove("hidden");
  }

  /* ==========================================================================
     Master Render & Event Wiring
     ========================================================================== */
  function renderAll() {
    if (!appData) return;
    renderShellChrome();
    if (currentRoute === "company") renderCompanyWorkspace();
    else if (currentRoute === "watchlist") renderWatchlistView();
    else if (currentRoute === "insight") renderGlobalInsightView();
    else if (currentRoute === "portfolio") renderPortfolioView();
    else if (currentRoute === "tools") renderToolsView();
  }

  function initEvents() {
    // Brand & Left Sidebar Navigation
    $("brandHomeBtn").addEventListener("click", () => switchRoute("company"));
    $("mobileMenuBtn").addEventListener("click", () => {
      $("leftSidebar").classList.toggle("mobile-open");
    });
    $("collapseLeftBtn").addEventListener("click", () => {
      $("leftSidebar").classList.toggle("collapsed");
    });
    document.querySelectorAll("#primaryNav .nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchRoute(btn.dataset.route));
    });

    // Global Search (/ shortcut & header buttons)
    $("openSearchBtn").addEventListener("click", openSearchModal);
    $("headerAddBtn").addEventListener("click", openSearchModal);
    document.addEventListener("keydown", (e) => {
      const tag = (e.target?.tagName || "").toLowerCase();
      if (e.key === "/" && tag !== "input" && tag !== "textarea" && tag !== "select") {
        e.preventDefault();
        openSearchModal();
      } else if (e.key === "Escape") {
        closeAllModals();
      }
    });
    $("globalSearchInput").addEventListener("input", (e) => {
      renderSearchModalList(e.target.value);
    });
    $("globalSearchInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const first = $("globalSearchResults").querySelector("button");
        first?.click();
      }
    });

    // Theme & Settings
    $("themeToggleBtn").addEventListener("click", () => {
      settings.theme = settings.theme === "dark" ? "light" : "dark";
      saveJson(LS_KEYS.SETTINGS, settings);
      applySettingsToDom();
      renderAll();
    });
    $("openSettingsBtn").addEventListener("click", () => openModal("settingsModal"));
    $("sidebarSettingsBtn").addEventListener("click", () => openModal("settingsModal"));

    document.querySelectorAll("[data-stheme]").forEach((b) => {
      b.addEventListener("click", () => {
        settings.theme = b.dataset.stheme;
        saveJson(LS_KEYS.SETTINGS, settings);
        applySettingsToDom();
        renderAll();
      });
    });
    document.querySelectorAll("[data-sunit]").forEach((b) => {
      b.addEventListener("click", () => {
        settings.unit = b.dataset.sunit;
        saveJson(LS_KEYS.SETTINGS, settings);
        applySettingsToDom();
        renderAll();
      });
    });
    document.querySelectorAll("[data-scsize]").forEach((b) => {
      b.addEventListener("click", () => {
        settings.chartSize = b.dataset.scsize;
        saveJson(LS_KEYS.SETTINGS, settings);
        applySettingsToDom();
        renderAll();
      });
    });

    // Modal close buttons
    $("modalBackdrop").addEventListener("click", closeAllModals);
    $("closeCalcBtn").addEventListener("click", closeAllModals);
    document.querySelectorAll("[data-close-modal]").forEach((b) => {
      b.addEventListener("click", closeAllModals);
    });

    // Company Header Quick Actions
    $("openProfileModalBtn").addEventListener("click", openProfileModal);
    $("openPortfolioEditBtn").addEventListener("click", () => openPortfolioModal(selectedCode));
    $("shareCompanyBtn").addEventListener("click", async () => {
      const url = `${location.origin}${location.pathname}#${selectedCode}`;
      try {
        await navigator.clipboard.writeText(url);
        $("shareCompanyBtn").textContent = "✓ 복사됨";
        setTimeout(() => ($("shareCompanyBtn").textContent = "🔗 공유"), 1800);
      } catch {
        prompt("종목 링크를 복사하세요:", url);
      }
    });

    // Company Split Resizer & Feed Controls
    $("toggleFeedCheckbox").addEventListener("change", (e) => {
      feedVisible = e.target.checked;
      saveJson(LS_KEYS.FEED_OPEN, feedVisible);
      renderCompanyWorkspace();
    });

    const resizer = $("splitResizer");
    let isDraggingSplit = false;
    resizer.addEventListener("mousedown", () => {
      isDraggingSplit = true;
      resizer.classList.add("dragging");
      document.body.style.userSelect = "none";
    });
    document.addEventListener("mousemove", (e) => {
      if (!isDraggingSplit) return;
      const pane = $("companyFeedPane");
      const rect = $("companySplitWrap").getBoundingClientRect();
      const newW = Math.max(250, Math.min(540, e.clientX - rect.left));
      pane.style.width = `${newW}px`;
    });
    document.addEventListener("mouseup", () => {
      if (isDraggingSplit) {
        isDraggingSplit = false;
        resizer.classList.remove("dragging");
        document.body.style.userSelect = "";
      }
    });

    document.querySelectorAll("#companyFeedTabs .feed-pill").forEach((b) => {
      b.addEventListener("click", () => {
        companyFeedFilter = b.dataset.feed;
        const comp = getCompany();
        if (comp) renderCompanyFeed(comp);
      });
    });

    $("saveMemoBtn").addEventListener("click", () => {
      const txt = $("memoInput").value.trim();
      if (!txt || !selectedCode) return;
      memosByCode[selectedCode] = memosByCode[selectedCode] || [];
      memosByCode[selectedCode].unshift({
        id: Date.now(),
        text: txt,
        date: new Date().toISOString().slice(0, 10),
      });
      saveJson(LS_KEYS.MEMOS, memosByCode);
      $("memoInput").value = "";
      renderCompanyFeed(getCompany());
    });

    // Company Analysis Primary Tabs & Toolbar
    document.querySelectorAll("#companyAnalysisTabs .a-tab").forEach((b) => {
      b.addEventListener("click", () => {
        activeTab = b.dataset.tab;
        activeSubTab = "";
        renderCompanyAnalysisTabs(getCompany());
      });
    });
    document.querySelectorAll("#aggModeGroup .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        aggMode = b.dataset.agg;
        renderCompanyAnalysisTabs(getCompany());
      });
    });
    document.querySelectorAll("#horizonGroup .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        horizonYears = Number(b.dataset.years);
        renderCompanyAnalysisTabs(getCompany());
      });
    });
    document.querySelectorAll("#displayModeGroup .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        displayMode = b.dataset.disp;
        renderCompanyAnalysisTabs(getCompany());
      });
    });
    $("stockOverlayToggle").addEventListener("change", (e) => {
      showStockOverlay = e.target.checked;
      renderCompanyAnalysisTabs(getCompany());
    });
    $("exTreasuryToggle").addEventListener("change", (e) => {
      exTreasury = e.target.checked;
      renderCompanyAnalysisTabs(getCompany());
    });

    // Watchlist Screener Controls
    document.querySelectorAll("#watchBasisGroup .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        watchBasis = b.dataset.wbasis;
        renderWatchlistView();
      });
    });
    $("goCompareFromWatchBtn").addEventListener("click", () => {
      toolsMode = "multi_company";
      switchRoute("tools");
    });
    $("copyWatchTableBtn").addEventListener("click", async () => {
      const trs = Array.from($("watchlistTable").querySelectorAll("tr"));
      const tsv = trs
        .map((tr) => Array.from(tr.querySelectorAll("th,td")).map((c) => c.innerText.replace(/\s+/g, " ").trim()).join("\t"))
        .join("\n");
      try {
        await navigator.clipboard.writeText(tsv);
        $("copyWatchTableBtn").textContent = "✓ 클립보드 복사됨";
        setTimeout(() => ($("copyWatchTableBtn").textContent = "📋 표 복사하기"), 1800);
      } catch {
        // ignore
      }
    });

    // Global Insights Controls
    $("insightCompanyFilter").addEventListener("change", (e) => {
      globalInsightCode = e.target.value;
      renderGlobalInsightView();
    });
    document.querySelectorAll("#globalInsightTabs .feed-pill").forEach((b) => {
      b.addEventListener("click", () => {
        globalInsightFilter = b.dataset.gfeed;
        renderGlobalInsightView();
      });
    });

    // Portfolio Controls
    $("addPortfolioItemBtn").addEventListener("click", () => openPortfolioModal(selectedCode));
    $("savePfBtn").addEventListener("click", () => {
      const cd = $("pfStockSelect").value;
      const qty = Math.max(0, Number($("pfQtyInput").value) || 0);
      const avgPrice = Math.max(0, Number($("pfAvgInput").value) || 0);
      const account = $("pfAccountInput").value.trim() || "기본계좌";
      portfolio.cash = Math.max(0, Number($("pfCashInput").value) || 0);
      portfolio.holdings = portfolio.holdings || {};
      if (qty > 0) {
        portfolio.holdings[cd] = { qty, avgPrice, account };
      } else {
        delete portfolio.holdings[cd];
      }
      saveJson(LS_KEYS.PORTFOLIO, portfolio);
      closeAllModals();
      renderAll();
    });
    $("deletePfBtn").addEventListener("click", () => {
      const cd = $("pfStockSelect").value;
      if (portfolio.holdings?.[cd]) {
        delete portfolio.holdings[cd];
        saveJson(LS_KEYS.PORTFOLIO, portfolio);
      }
      closeAllModals();
      renderAll();
    });

    // Tools Controls
    document.querySelectorAll("#toolsAggGroup .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        toolsAgg = b.dataset.tagg;
        renderToolsView();
      });
    });

    // Right Dock Controls
    $("toggleRightDrawerBtn").addEventListener("click", () => {
      const dr = $("rightDrawer");
      if (window.innerWidth <= 1180) {
        dr.classList.toggle("force-open");
      } else {
        dr.classList.toggle("collapsed");
      }
      $("toggleRightDrawerBtn").textContent = dr.classList.contains("collapsed") ? "«" : "»";
    });
    document.querySelectorAll(".rail-tab").forEach((b) => {
      b.addEventListener("click", () => {
        const dr = $("rightDrawer");
        if (rightPanelTab === b.dataset.rpanel) {
          if (window.innerWidth <= 1180) dr.classList.toggle("force-open");
          else dr.classList.toggle("collapsed");
        } else {
          rightPanelTab = b.dataset.rpanel;
          dr.classList.remove("collapsed");
          if (window.innerWidth <= 1180) dr.classList.add("force-open");
        }
        renderRightDock();
      });
    });
    $("rightSortSelect").addEventListener("change", (e) => {
      rightSortBy = e.target.value;
      renderRightDock();
    });

    // Local Server Refresh
    $("refreshBtn").addEventListener("click", async () => {
      if (isStaticMode) return;
      $("statusText").textContent = "데이터 동기화 중…";
      await fetch("/api/refresh", { method: "POST" });
      pollRefreshStatus();
    });
  }

  /* ==========================================================================
     Data Loading & Local/Static Dual-Mode Detection
     ========================================================================== */
  async function fetchDashboardPayload() {
    const isLocalHost =
      location.hostname === "127.0.0.1" || location.hostname === "localhost";
    if (isLocalHost) {
      try {
        const resp = await fetch("/api/data");
        if (resp.ok) {
          isStaticMode = false;
          document.body.classList.remove("static-mode");
          return await resp.json();
        }
      } catch {
        // fallback to static bundle
      }
    }
    const resp = await fetch(`./data/dashboard_bundle.json?t=${Date.now()}`);
    if (!resp.ok) throw new Error("대시보드 데이터를 불러올 수 없습니다.");
    isStaticMode = true;
    document.body.classList.add("static-mode");
    return await resp.json();
  }

  function pollRefreshStatus() {
    const timer = setInterval(async () => {
      try {
        const resp = await fetch("/api/status");
        const st = await resp.json();
        if (!st.refresh_in_progress) {
          clearInterval(timer);
          await boot(true);
        }
      } catch {
        clearInterval(timer);
      }
    }, 2500);
  }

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

  async function boot(preserveSelection = false) {
    appData = await fetchDashboardPayload();
    const codes = getOrderedCodes();
    const hashCode = (location.hash || "").replace("#", "").trim();

    if (!preserveSelection || !selectedCode || !appData.companies?.[selectedCode]) {
      selectedCode = hashCode && appData.companies?.[hashCode] ? hashCode : codes[0] || "";
    }
    if (selectedCode && !openTabs.includes(selectedCode)) {
      openTabs.push(selectedCode);
      saveJson(LS_KEYS.TABS, openTabs);
    }
    if (selectedCode && !recentCodes.includes(selectedCode)) {
      recentCodes.unshift(selectedCode);
      saveJson(LS_KEYS.RECENT, recentCodes);
    }

    renderAll();

    if (!isStaticMode) {
      startHeartbeat();
      if (appData.refresh_in_progress) pollRefreshStatus();
    }
  }

  applySettingsToDom();
  initEvents();
  boot(false);
})();
