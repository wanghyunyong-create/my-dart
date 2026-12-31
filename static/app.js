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
    trade: [],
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

  // All-KRX OpenDART Directory State (KOSPI + KOSDAQ ~2,580 companies)
  let krxIndexMeta = null;
  let krxIndexList = [];
  let krxIndexMap = {};
  let krxIndexLoaded = false;
  let krxDetailCache = {}; // { stock_code: adaptedCompanyObj or on-demand full OpenDART obj }
  let krxShardCache = {}; // { "00": rawShardMap }
  let krxLoadingCode = "";
  let onDemandLoadingCode = "";
  let onDemandErrorMsg = "";

  // Chosung search helper
  const CHOSUNG = ["ㄱ","ㄲ","ㄴ","ㄷ","ㄸ","ㄹ","ㅁ","ㅂ","ㅃ","ㅅ","ㅆ","ㅇ","ㅈ","ㅉ","ㅊ","ㅋ","ㅌ","ㅍ","ㅎ"];
  function toChosung(str) {
    let out = "";
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i) - 0xac00;
      if (code >= 0 && code <= 11171) out += CHOSUNG[Math.floor(code / 588)];
      else out += str[i];
    }
    return out.toLowerCase();
  }
  function isChosungOnly(str) {
    return /^[ㄱ-ㅎ\s]+$/.test(str);
  }
  function matchesQuery(name, code, chosung, rawQuery) {
    const q = rawQuery.trim().toLowerCase();
    if (!q) return true;
    if (code.includes(q)) return true;
    if (name.toLowerCase().includes(q)) return true;
    if (isChosungOnly(q) && chosung.includes(q.replace(/\s+/g, ""))) return true;
    return false;
  }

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
  let reportSubFilter = "all"; // all | company | industry
  let selectedHsCode = "";
  let tradeScope = "model"; // model | regional | national
  let selectedRegionLabel = "";
  let selectedModelChannelId = "";
  let tradeRangeMonths = 24; // 12 | 24
  let tradeAlignChartMode = "qoq"; // qoq | amount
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
  let watchScope = "watch"; // watch | all
  let watchMarket = "ALL";
  let watchSearchQuery = "";
  let watchPage = 1;
  let watchBasis = "ttm";
  let watchSort = { key: "mcap", dir: "desc" };
  let watchAllSort = { key: "mc", dir: "desc" };
  let globalInsightFilter = "all";
  let globalInsightCode = "ALL";
  let rightPanelTab = "stocks"; // stocks | all | holdings | indices
  let rightSortBy = "order";
  let rightAllMarket = "ALL";
  let rightAllSort = "mc";
  let rightAllFilter = "";
  let rightAllLimit = 80;
  const krxLivePriceFetched = new Set();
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
    if (appData?.companies?.[code]) return appData.companies[code];
    if (krxDetailCache[code]) return krxDetailCache[code];
    const row = krxIndexMap[code];
    if (row) return buildKrxPlaceholderCompany(row);
    return null;
  }

  function hasAnyCompany(code) {
    return Boolean(appData?.companies?.[code] || krxDetailCache[code] || krxIndexMap[code]);
  }

  function buildKrxMarketObj(idx, marketName = "") {
    const row = idx || {};
    const close = row.pr !== null && row.pr !== undefined ? Number(row.pr) : null;
    const change = row.cg !== null && row.cg !== undefined ? Number(row.cg) : null;
    const changePct = row.cp !== null && row.cp !== undefined ? Number(row.cp) : null;
    const mcap = row.mc !== null && row.mc !== undefined ? Number(row.mc) : null;
    const per = mcap && row.ni && row.ni > 0 ? Number((mcap / row.ni).toFixed(2)) : null;
    const pbr = mcap && row.eq && row.eq > 0 ? Number((mcap / row.eq).toFixed(2)) : null;
    return {
      market_name: marketName || row.mk || "",
      close,
      change,
      change_pct: changePct,
      market_cap: mcap,
      market_cap_str: mcap ? fmtM(mcap) : "",
      per,
      pbr,
    };
  }

  function buildKrxPlaceholderCompany(idx) {
    return {
      _isKrxLite: true,
      _loadingDetail: true,
      company: {
        name: idx.nm,
        stock_code: idx.sc,
        corp_code: idx.cc,
        sector: `${idx.mk} · OpenDART 공식`,
      },
      profile: {
        corp_name: idx.nm,
        market: idx.mk,
      },
      market: buildKrxMarketObj(idx, idx.mk),
      shares: {},
      disclosures: idx.rn
        ? [
            {
              title: `최근 정기보고서 (${idx.lp || idx.rd})`,
              date: idx.rd || "",
              flr_nm: idx.nm,
              rcept_no: idx.rn,
              category: "실적·정기",
              url: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${idx.rn}`,
            },
          ]
        : [],
      researches: [],
      quarters: [],
      annual: [],
      prices: [],
      krxSummary: idx,
    };
  }

  function buildKrxCompanyAdapter(detail, idx) {
    const qRows = (detail.quarters || []).map((q) => ({
      ...q,
      company: detail.name,
      stock_code: detail.stock_code,
      corp_code: detail.corp_code,
      cogs: null,
      sga: null,
      op_expenses:
        q.revenue !== null && q.operating_profit !== null ? q.revenue - q.operating_profit : null,
      uses_op_expenses: true,
      net_income_ctrl: q.net_income,
      equity_ctrl: q.equity,
      ocf: null,
      capex: null,
      fcf: null,
    }));
    const annRows = (detail.annual || []).map((a) => ({
      ...a,
      cogs: null,
      sga: null,
      op_expenses:
        a.revenue !== null && a.operating_profit !== null ? a.revenue - a.operating_profit : null,
      uses_op_expenses: true,
      net_income_ctrl: a.net_income,
      equity_ctrl: a.equity,
    }));
    const sumRow = idx || krxIndexMap[detail.stock_code] || null;
    return {
      _isKrxLite: true,
      _loadingDetail: false,
      company: {
        name: detail.name,
        stock_code: detail.stock_code,
        corp_code: detail.corp_code,
        sector: `${detail.market} · OpenDART 공식`,
      },
      profile: {
        corp_name: detail.name,
        market: detail.market,
        latest_report: detail.latest_report || "",
        rcept_dt: detail.rcept_dt || "",
        rcept_no: detail.rcept_no || "",
      },
      market: buildKrxMarketObj(sumRow, detail.market),
      shares: {},
      disclosures: detail.rcept_no
        ? [
            {
              title: detail.latest_report || `최근 정기보고서 (${detail.rcept_dt})`,
              date: detail.rcept_dt || "",
              flr_nm: detail.name,
              rcept_no: detail.rcept_no,
              category: "실적·정기",
              url: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${detail.rcept_no}`,
            },
          ]
        : [],
      researches: [],
      quarters: qRows,
      annual: annRows,
      prices: [],
      krxSummary: sumRow,
    };
  }

  async function loadKrxIndex() {
    try {
      const url = isStaticMode ? `./data/krx_index.json?t=${Date.now()}` : "/api/krx/index";
      const resp = await fetch(url);
      if (!resp.ok) {
        krxIndexLoaded = true;
        return;
      }
      const raw = await resp.json();
      krxIndexMeta = raw;
      const rows = raw.rows || [];
      krxIndexList = rows.map((r) => ({
        sc: r[0],
        cc: r[1],
        nm: r[2],
        mk: r[3],
        rev: r[4],
        op: r[5],
        ni: r[6],
        eq: r[7],
        as: r[8],
        li: r[9],
        opm: r[10],
        roe: r[11],
        dr: r[12],
        ry: r[13],
        oy: r[14],
        lp: r[15],
        rn: r[16],
        rd: r[17],
        fs: r[18],
        pr: r[19] ?? null,
        cg: r[20] ?? null,
        cp: r[21] ?? null,
        mc: r[22] ?? null,
        ch: toChosung(r[2] || ""),
      }));
      krxIndexMap = {};
      krxIndexList.forEach((it) => {
        krxIndexMap[it.sc] = it;
      });
      krxIndexLoaded = true;
      if ($("watchAllCount")) {
        $("watchAllCount").textContent = krxIndexList.length.toLocaleString("ko-KR");
      }
      if ($("navAllDartCount")) {
        $("navAllDartCount").textContent = krxIndexList.length.toLocaleString("ko-KR");
      }
      if ($("searchTotalBadge")) {
        $("searchTotalBadge").textContent = `(코스피 ${raw.kospi_count || 0} · 코스닥 ${raw.kosdaq_count || 0} · 총 ${krxIndexList.length.toLocaleString("ko-KR")}개)`;
      }
      // If URL hash points to a KRX stock outside watchlist, open it now
      const hashCode = (location.hash || "").replace("#", "").trim();
      if (hashCode && !appData?.companies?.[hashCode] && krxIndexMap[hashCode]) {
        selectCompany(hashCode, true);
      } else {
        renderShellChrome();
        if (currentRoute === "watchlist" && watchScope === "all") renderWatchlistView();
        else if (currentRoute === "company" && activeTab === "compare") renderCompanyAnalysisTabs(getCompany());
      }
    } catch {
      krxIndexLoaded = true;
    }
  }

  async function ensureKrxLivePrice(code) {
    if (isStaticMode || !code || appData?.companies?.[code] || krxLivePriceFetched.has(code)) return;
    krxLivePriceFetched.add(code);
    try {
      const resp = await fetch(`/api/price?code=${encodeURIComponent(code)}`);
      if (!resp.ok) return;
      const mkt = await resp.json();
      if (!mkt || !mkt.close) return;
      if (krxIndexMap[code]) {
        krxIndexMap[code].pr = mkt.close;
        krxIndexMap[code].cg = mkt.change ?? krxIndexMap[code].cg;
        krxIndexMap[code].cp = mkt.change_pct ?? krxIndexMap[code].cp;
        if (mkt.market_cap) krxIndexMap[code].mc = mkt.market_cap;
      }
      if (krxDetailCache[code]) {
        krxDetailCache[code].market = { ...(krxDetailCache[code].market || {}), ...mkt };
      }
      renderShellChrome();
      if (selectedCode === code && currentRoute === "company") {
        renderCompanyWorkspace();
      }
    } catch {
      // ignore live price fallback errors
    }
  }

  async function ensureKrxDetailLoaded(code, reRenderAfter = true) {
    if (appData?.companies?.[code]) return;
    if (krxDetailCache[code]) {
      ensureKrxLivePrice(code);
      return;
    }
    if (!krxIndexMap[code]) return;
    krxLoadingCode = code;
    try {
      let detail = null;
      if (!isStaticMode) {
        const resp = await fetch(`/api/krx/detail?code=${encodeURIComponent(code)}`);
        if (resp.ok) detail = await resp.json();
      } else {
        const shardKey = code.length >= 3 ? code.slice(-3, -1) : "00";
        if (!krxShardCache[shardKey]) {
          const resp = await fetch(`./data/krx_details/${shardKey}.json`);
          if (resp.ok) krxShardCache[shardKey] = await resp.json();
        }
        detail = krxShardCache[shardKey]?.[code] || null;
      }
      if (detail) {
        krxDetailCache[code] = buildKrxCompanyAdapter(detail, krxIndexMap[code]);
      }
    } catch {
      // keep placeholder
    } finally {
      if (krxLoadingCode === code) krxLoadingCode = "";
      if (reRenderAfter) {
        if (selectedCode === code && currentRoute === "company") {
          renderCompanyWorkspace();
        } else if (currentRoute === "company" && activeTab === "compare") {
          renderCompanyAnalysisTabs(getCompany());
        } else if (currentRoute === "tools") {
          renderToolsView();
        }
      }
      ensureKrxLivePrice(code);
    }
  }

  async function loadOnDemandFullOpenDart(code, corpCode = "", name = "") {
    if (isStaticMode || !code) return;
    onDemandLoadingCode = code;
    onDemandErrorMsg = "";
    if (selectedCode === code && currentRoute === "company") {
      renderCompanyWorkspace();
    }
    try {
      const qs = new URLSearchParams({ code });
      if (corpCode) qs.set("corp_code", corpCode);
      if (name) qs.set("name", name);
      const resp = await fetch(`/api/opendart/company?${qs.toString()}`);
      const json = await resp.json();
      if (!resp.ok) {
        onDemandErrorMsg = json.error || "OpenDART 실시간 정밀조회에 실패했습니다.";
        return;
      }
      json._isOnDemandFull = true;
      json._isKrxLite = false;
      krxDetailCache[code] = json;
      onDemandErrorMsg = "";
    } catch {
      onDemandErrorMsg = "로컬 서버와 통신할 수 없습니다.";
    } finally {
      if (onDemandLoadingCode === code) onDemandLoadingCode = "";
      renderAll();
    }
  }

  function openNonWatchlistOnDemand(code, corpCode = "", name = "") {
    if (!code) return;
    if (!krxIndexMap[code] && !krxDetailCache[code] && !appData?.companies?.[code]) {
      krxDetailCache[code] = {
        _isKrxLite: true,
        _loadingDetail: true,
        company: { name: name || code, stock_code: code, corp_code: corpCode || "", sector: "OpenDART 실시간" },
        profile: { corp_name: name || code },
        market: {},
        shares: {},
        disclosures: [],
        researches: [],
        quarters: [],
        annual: [],
        prices: [],
        krxSummary: { sc: code, cc: corpCode || "", nm: name || code, mk: "DART" },
      };
    }
    selectCompany(code, true);
    if (!isStaticMode && !appData?.companies?.[code]) {
      loadOnDemandFullOpenDart(code, corpCode, name);
    }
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
    if (!code || !hasAnyCompany(code)) return;
    selectedCode = code;
    selectedTablePeriod = "";
    onDemandErrorMsg = "";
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
    if (!appData?.companies?.[code] && !krxDetailCache[code]) {
      ensureKrxDetailLoaded(code);
    }
  }

  function closeOpenTab(code, ev) {
    ev.stopPropagation();
    const valid = openTabs.filter((c) => c !== code && hasAnyCompany(c));
    if (!valid.length) return; // 최소 1개 탭 유지
    openTabs = valid;
    saveJson(LS_KEYS.TABS, openTabs);
    if (selectedCode === code) {
      selectedCode = openTabs[openTabs.length - 1];
    }
    renderAll();
  }

  function switchRoute(route) {
    if (route === "all_dart") {
      watchScope = "all";
      watchPage = 1;
      currentRoute = "watchlist";
    } else if (route === "watchlist") {
      watchScope = "watch";
      currentRoute = "watchlist";
    } else {
      currentRoute = route;
    }
    $("leftSidebar").classList.remove("mobile-open");
    renderAll();
  }

  /* ==========================================================================
     Header, Left Sidebar & Right Dock Rendering
     ========================================================================== */
  function renderShellChrome() {
    const codes = getOrderedCodes();
    $("navWatchCount").textContent = String(codes.length);
    if ($("navAllDartCount") && krxIndexList.length) {
      $("navAllDartCount").textContent = krxIndexList.length.toLocaleString("ko-KR");
    }

    // Primary Nav active state (sync 'watchlist' vs 'all_dart' with watchScope)
    const activeNavKey =
      currentRoute === "watchlist" ? (watchScope === "all" ? "all_dart" : "watchlist") : currentRoute;
    document.querySelectorAll("#primaryNav .nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.route === activeNavKey);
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

    // Open Stock Tabs in Top Bar (preserve non-watchlist tabs until krxIndexLoaded finishes)
    if (krxIndexLoaded) {
      openTabs = openTabs.filter((c) => hasAnyCompany(c));
    }
    const visibleTabs = openTabs.filter((c) => hasAnyCompany(c));
    if (!visibleTabs.length && selectedCode && hasAnyCompany(selectedCode)) {
      visibleTabs.push(selectedCode);
      if (!openTabs.includes(selectedCode)) openTabs.push(selectedCode);
    }
    const tabsBar = $("openTabsBar");
    tabsBar.innerHTML = visibleTabs
      .map((code) => {
        const comp = getCompany(code);
        const pct = comp?.market?.change_pct;
        const pctStr =
          pct !== null && pct !== undefined
            ? `${pct > 0 ? "+" : ""}${Number(pct).toFixed(1)}%`
            : comp?._isKrxLite
              ? comp.market?.market_name || "DART"
              : "";
        const chgCls = pct !== null && pct !== undefined ? chgClass(pct) : "val-flat";
        return `
          <div class="stock-tab-pill ${currentRoute === "company" && code === selectedCode ? "active" : ""}" data-tabcode="${esc(code)}">
            <span>${esc(comp.company.name)}</span>
            ${pctStr ? `<span class="stock-tab-chg ${chgCls}">${pctStr}</span>` : ""}
            ${visibleTabs.length > 1 ? `<button type="button" class="stock-tab-close" data-closetab="${esc(code)}" title="탭 닫기">×</button>` : ""}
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
    const validRecent = recentCodes.filter((c) => hasAnyCompany(c));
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
    const allCtrl = $("rightAllControls");
    const body = $("rightDrawerBody");
    allCtrl.classList.toggle("hidden", rightPanelTab !== "all");

    if (rightPanelTab === "all") {
      $("rightDrawerTitle").textContent = `국내 전체기업 (${krxIndexList.length.toLocaleString("ko-KR")})`;
      sortSel.classList.add("hidden");
      if (!krxIndexList.length) {
        body.innerHTML = `<div class="empty-box">OpenDART 전 종목 인덱스를 불러오는 중입니다…</div>`;
        return;
      }
      let list = krxIndexList.filter((it) => {
        if (rightAllMarket !== "ALL" && it.mk !== rightAllMarket) return false;
        return matchesQuery(it.nm, it.sc, it.ch, rightAllFilter);
      });
      list.sort((a, b) => (b[rightAllSort] ?? -Infinity) - (a[rightAllSort] ?? -Infinity));
      const slice = list.slice(0, rightAllLimit);
      body.innerHTML =
        slice
          .map((it, idx) => {
            const hasPr = it.pr !== null && it.pr !== undefined;
            const hasCp = it.cp !== null && it.cp !== undefined;
            const arrow = hasCp ? (it.cp > 0 ? "▲" : it.cp < 0 ? "▼" : "") : "";
            const subMetric =
              rightAllSort === "roe"
                ? `ROE ${fmtPctVal(it.roe, 1)}`
                : rightAllSort === "op"
                  ? `영익 ${fmtM(it.op)}`
                  : rightAllSort === "rev"
                    ? `매출 ${fmtM(it.rev)}`
                    : it.mc
                      ? fmtM(it.mc)
                      : it.lp || "";
            return `
          <div class="r-stock-row ${it.sc === selectedCode && currentRoute === "company" ? "active" : ""}" data-krxpick="${esc(it.sc)}">
            <span class="r-rank">${idx + 1}</span>
            <div class="r-info">
              <div class="r-name">${esc(it.nm)}</div>
              <div class="r-sub">${esc(it.sc)} · ${esc(it.mk)}${subMetric ? ` · ${subMetric}` : ""}</div>
            </div>
            <div class="r-price-col">
              <div class="r-price">${hasPr ? `${Number(it.pr).toLocaleString("ko-KR")}원` : fmtM(it.rev)}</div>
              <div class="r-chg ${hasCp ? chgClass(it.cp) : "val-flat"}">${
                hasCp
                  ? `${arrow} ${Math.abs(Number(it.cp)).toFixed(2)}%`
                  : it.op !== null && it.op !== undefined
                    ? `영익 ${fmtM(it.op)}`
                    : ""
              }</div>
            </div>
          </div>
        `;
          })
          .join("") +
        (list.length > rightAllLimit
          ? `<button type="button" class="ghost-btn" id="rightLoadMoreBtn" style="width:100%;justify-content:center;margin-top:6px;">더 보기 (${slice.length} / ${list.length.toLocaleString("ko-KR")})</button>`
          : "");

      body.querySelectorAll("[data-krxpick]").forEach((el) => {
        el.addEventListener("click", () => selectCompany(el.dataset.krxpick, true));
      });
      $("rightLoadMoreBtn")?.addEventListener("click", () => {
        rightAllLimit += 80;
        renderRightDock();
      });
      return;
    }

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
    if (comp._isKrxLite) {
      const idx = comp.krxSummary || {};
      const closeVal = m.close ?? idx.pr;
      const chgPct = m.change_pct ?? idx.cp;
      const chgWon = m.change ?? idx.cg;
      const mcapVal = m.market_cap ?? idx.mc;
      const perVal = m.per ?? (mcapVal && idx.ni && idx.ni > 0 ? mcapVal / idx.ni : null);
      const pbrVal = m.pbr ?? (mcapVal && idx.eq && idx.eq > 0 ? mcapVal / idx.eq : null);

      if (closeVal !== null && closeVal !== undefined) {
        $("heroPrice").textContent = `${Number(closeVal).toLocaleString("ko-KR")}원`;
        if (chgPct !== null && chgPct !== undefined) {
          const arrow = chgPct > 0 ? "▲" : chgPct < 0 ? "▼" : "";
          const wonDiff = chgWon ? `${Math.abs(Number(chgWon)).toLocaleString("ko-KR")}원 ` : "";
          $("heroChange").textContent = `${arrow} ${wonDiff}(${chgPct > 0 ? "+" : ""}${Number(chgPct).toFixed(2)}%)`;
          $("heroChange").className = `hero-change ${chgClass(chgPct)}`;
        } else {
          $("heroChange").textContent = "";
          $("heroChange").className = "hero-change val-flat";
        }
      } else {
        $("heroPrice").textContent = idx.lp ? `${idx.lp} 결산` : "OpenDART 공식";
        $("heroChange").textContent = `${idx.fs === "CFS" ? "연결" : "별도"} 재무현황`;
        $("heroChange").className = "hero-change val-flat";
      }

      const liteStrip = [
        `<span class="kpi-strip-badge">${esc(comp.company.stock_code)}</span>`,
        idx.mk ? `<span class="kpi-strip-badge">${esc(idx.mk)}</span>` : "",
        `<span class="kpi-strip-badge" style="color:var(--accent);border-color:var(--accent);">OpenDART ${idx.lp ? `${esc(idx.lp)} ${idx.fs === "CFS" ? "연결" : "별도"}` : "공식"}</span>`,
        mcapVal
          ? `<span class="kpi-strip-item"><span class="kpi-strip-label">시가총액</span><span class="kpi-strip-val">${fmtM(mcapVal)}</span></span>`
          : "",
        perVal
          ? `<span class="kpi-strip-item"><span class="kpi-strip-label">PER</span><span class="kpi-strip-val">${Number(perVal).toFixed(2)}</span></span>`
          : "",
        pbrVal
          ? `<span class="kpi-strip-item"><span class="kpi-strip-label">PBR</span><span class="kpi-strip-val">${Number(pbrVal).toFixed(2)}</span></span>`
          : "",
        idx.rev !== null && idx.rev !== undefined
          ? `<span class="kpi-strip-item"><span class="kpi-strip-label">매출(TTM)</span><span class="kpi-strip-val">${fmtM(idx.rev)}</span></span>`
          : "",
        idx.op !== null && idx.op !== undefined
          ? `<span class="kpi-strip-item"><span class="kpi-strip-label">영업이익</span><span class="kpi-strip-val ${chgClass(idx.op)}">${fmtM(idx.op)}</span></span>`
          : "",
        idx.opm !== null && idx.opm !== undefined
          ? `<span class="kpi-strip-item"><span class="kpi-strip-label">영업이익률</span><span class="kpi-strip-val">${Number(idx.opm).toFixed(1)}%</span></span>`
          : "",
        idx.ni !== null && idx.ni !== undefined
          ? `<span class="kpi-strip-item"><span class="kpi-strip-label">순이익</span><span class="kpi-strip-val ${chgClass(idx.ni)}">${fmtM(idx.ni)}</span></span>`
          : "",
        idx.roe !== null && idx.roe !== undefined
          ? `<span class="kpi-strip-item"><span class="kpi-strip-label">ROE</span><span class="kpi-strip-val ${chgClass(idx.roe)}">${Number(idx.roe).toFixed(1)}%</span></span>`
          : "",
        idx.eq !== null && idx.eq !== undefined
          ? `<span class="kpi-strip-item"><span class="kpi-strip-label">자본총계</span><span class="kpi-strip-val">${fmtM(idx.eq)}</span></span>`
          : "",
        idx.dr !== null && idx.dr !== undefined
          ? `<span class="kpi-strip-item"><span class="kpi-strip-label">부채비율</span><span class="kpi-strip-val">${Number(idx.dr).toFixed(1)}%</span></span>`
          : "",
      ].filter(Boolean);
      $("heroMetaStrip").innerHTML = liteStrip.join("");
    } else {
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
    }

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
  function getIndustryReportsForCompany(comp) {
    if (Array.isArray(comp.industry_reports) && comp.industry_reports.length) {
      return comp.industry_reports;
    }
    const pool = appData?.industry_reports_pool || [];
    if (!pool.length) return [];
    const nm = (comp.company?.name || "").toLowerCase();
    const sectorTxt = `${comp.company?.sector || ""} ${comp.sector_profile?.industry_label || ""}`.toLowerCase();
    const kwHints = [
      { match: /반도체|웨이퍼|소부장|메모리|장비/, cats: ["반도체"], kws: ["반도체", "hbm", "메모리"] },
      { match: /자동차|차량|전장|모빌리티|타이어/, cats: ["자동차"], kws: ["자동차", "전기차", "부품"] },
      { match: /식품|음식|제과|라면|음료|주류/, cats: ["음식료"], kws: ["음식료", "식품", "라면", "k-푸드"] },
      { match: /화장품|뷰티|화학|소재/, cats: ["화장품", "석유화학"], kws: ["화장품", "뷰티", "화학"] },
      { match: /제약|바이오|의약|헬스/, cats: ["제약", "바이오"], kws: ["제약", "바이오", "신약"] },
      { match: /증권|투자/, cats: ["증권", "금융"], kws: ["증권", "브로커리지"] },
      { match: /보험|화재|생명/, cats: ["보험", "금융"], kws: ["보험", "손해보험"] },
      { match: /금융|은행|지주/, cats: ["금융", "은행", "지주회사"], kws: ["금융", "밸류업", "은행"] },
      { match: /엔터|미디어|콘텐츠|방송|음반/, cats: ["미디어"], kws: ["엔터", "콘서트", "미디어", "k-pop"] },
      { match: /게임|소프트웨어/, cats: ["게임", "IT"], kws: ["게임", "ai", "소프트웨어"] },
      { match: /조선|해운/, cats: ["조선", "해운"], kws: ["조선", "해운"] },
      { match: /건설|건축|인프라/, cats: ["건설"], kws: ["건설", "인프라"] },
      { match: /철강|금속|비철/, cats: ["철강금속"], kws: ["철강", "금속"] },
      { match: /에너지|전력|가스|유틸리티|배터리|전기장비/, cats: ["에너지", "유틸리티", "전기전자"], kws: ["전력", "에너지", "배터리"] },
    ];
    const matchedCats = new Set();
    const matchedKws = new Set();
    if (nm.length >= 2) matchedKws.add(nm);
    kwHints.forEach((h) => {
      if (h.match.test(sectorTxt) || h.match.test(nm)) {
        h.cats.forEach((c) => matchedCats.add(c));
        h.kws.forEach((k) => matchedKws.add(k));
      }
    });
    if (!matchedCats.size) return [];
    const scored = [];
    pool.forEach((r) => {
      let sc = 0;
      if (matchedCats.has(r.category)) sc += 2;
      const tl = (r.title || "").toLowerCase();
      for (const kw of matchedKws) {
        if (tl.includes(kw)) {
          sc += 1;
          break;
        }
      }
      if (sc > 0) scored.push({ sc, r });
    });
    scored.sort((a, b) => b.sc - a.sc || (b.r.date || "").localeCompare(a.r.date || ""));
    return scored.slice(0, 12).map((x) => x.r);
  }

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

    // 2A. Company Research Reports
    (comp.researches || []).forEach((r) => {
      items.push({
        type: "report",
        subType: "company",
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

    // 2B. Industry Research Reports (Naver sector-matched)
    getIndustryReportsForCompany(comp).forEach((r) => {
      items.push({
        type: "report",
        subType: "industry",
        badge: `산업리포트 · ${r.category || "업종"}`,
        badgeCls: "cat-industry",
        date: r.date,
        code,
        companyName: name,
        title: r.title,
        desc: `산업분석 · ${r.broker || "증권사 리서치"}${r.views ? ` · 조회 ${r.views.toLocaleString("ko-KR")}` : ""}`,
        source: `${r.broker || "증권사"} · ${r.category || "산업"}`,
        url: r.url,
      });
    });

    // 2C. Korea Customs Service Export/Import Trend Cards (factory region prioritized)
    (comp.trade_data || []).forEach((td) => {
      const regList = td.regional || [];
      const reg0 = regList[0] || null;
      const mList = reg0 ? (reg0.monthly || []) : (td.monthly || []);
      if (!mList.length) return;
      const lat = mList[mList.length - 1];
      const latDate = `${lat.ym.slice(0, 4)}-${lat.ym.slice(4, 6)}-28`;
      const yoyTxt =
        lat.exp_yoy !== null && lat.exp_yoy !== undefined
          ? ` (YoY ${lat.exp_yoy > 0 ? "+" : ""}${lat.exp_yoy}%)`
          : "";
      const scopeTag = reg0 ? reg0.label : "전국";
      const descLine = reg0
        ? `수입 ${C.fmtUsd(lat.imp_dlr)} · 수출 ${lat.exp_cnt || 0}건 · 전국 대비 ${lat.share_kr_pct ?? 0}%`
        : `수입 ${C.fmtUsd(lat.imp_dlr)} · 무역수지 ${C.fmtUsd(lat.bal_dlr)}`;
      const top3 = !reg0
        ? (td.top_countries || []).slice(0, 3).map((c) => `${c.name} ${c.share_pct}%`).join(" · ")
        : "";
      items.push({
        type: "trade",
        badge: reg0 ? `공장 수출입 · ${scopeTag}` : `수출입 · HS ${td.hs_code}`,
        badgeCls: "cat-trade",
        date: latDate,
        code,
        companyName: name,
        hsCode: td.hs_code,
        title: `[HS ${td.hs_code}] ${td.label} ${lat.label} 수출 ${C.fmtUsd(lat.exp_dlr)}${yoyTxt}`,
        desc: `${descLine}${top3 ? `\n상위 수출국: ${top3}` : ""}`,
        source: reg0 ? "관세청 시군구 공식 (제조장소 기준)" : "관세청 전국 공식 (nitemtrade)",
        jumpTab: "trade",
        url: "",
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
    const rSubBar = $("feedReportSubFilter");
    if (rSubBar) {
      rSubBar.classList.toggle("hidden", companyFeedFilter !== "report");
      rSubBar.querySelectorAll(".sub-chip").forEach((b) => {
        b.classList.toggle("active", b.dataset.rsub === reportSubFilter);
      });
    }

    $("memoComposer").classList.toggle(
      "hidden",
      !(companyFeedFilter === "memo" || companyFeedFilter === "all")
    );

    // Trigger background briefing fetch on local server if latest quarter isn't cached yet
    if (!isStaticMode && !comp._isKrxLite && comp.quarters?.length) {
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
        : companyFeedFilter === "report"
          ? allItems.filter(
              (it) =>
                it.type === "report" &&
                (reportSubFilter === "all" || it.subType === reportSubFilter)
            )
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
        if (it?.jumpTab === "trade") {
          activeTab = "trade";
          selectedHsCode = it.hsCode || "";
          renderCompanyAnalysisTabs(comp);
          return;
        }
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
      activeTab === "trade" || (activeTab === "stock" && activeSubTab === "price")
    );
    $("horizonGroup").classList.toggle("hidden", activeTab === "trade");
    $("stockOverlayWrap").classList.toggle("hidden", activeTab === "trade" || Boolean(comp._isKrxLite));
    $("displayModeGroup").classList.toggle("hidden", activeTab === "trade");

    const canvas = $("analysisCanvas");
    if (comp._loadingDetail || onDemandLoadingCode === comp.company.stock_code) {
      const msg =
        onDemandLoadingCode === comp.company.stock_code
          ? `${esc(comp.company.name)}의 OpenDART 5개년 공식 재무제표(손익·재무상태·현금흐름)·공시를 실시간 조회 중입니다… (관심기업 미등록, 약 5~10초)`
          : `${esc(comp.company.name)}의 OpenDART 공식 재무 데이터를 불러오는 중입니다…`;
      canvas.innerHTML = `<div class="b-card"><div class="empty-box">${msg}</div></div>`;
      return;
    }

    const series = C.buildFinancialSeries(comp, aggMode, horizonYears, exTreasury);

    if (displayMode === "table" && activeTab !== "compare" && activeTab !== "trade") {
      renderFullMetricsTableMode(canvas, comp, series);
      return;
    }

    if (activeTab === "summary") renderSummaryTab(canvas, comp, series);
    else if (activeTab === "financials") renderFinancialsTab(canvas, comp, series);
    else if (activeTab === "fundamental") renderFundamentalTab(canvas, comp, series);
    else if (activeTab === "valuation") renderValuationTab(canvas, comp, series);
    else if (activeTab === "trade") renderTradeTab(canvas, comp);
    else if (activeTab === "stock") renderStockTab(canvas, comp, series);
    else if (activeTab === "compare") renderCompareTab(canvas, comp);
  }

  function renderFullMetricsTableMode(canvas, comp, series) {
    if (!series.length) {
      canvas.innerHTML = `
        ${comp._isKrxLite || comp._isOnDemandFull ? renderKrxLiteBannerHtml(comp) : ""}
        <div class="b-card"><div class="empty-box">표시할 재무 데이터가 없습니다.</div></div>
      `;
      bindKrxBannerActions(comp);
      return;
    }
    const cols = series.slice().reverse();
    const hasCogsOrSga = cols.some((c) => c.cogs !== null && c.cogs !== undefined);
    const allMetrics = [
      { label: "매출액", key: "revenue", fmt: fmtTM },
      ...(hasCogsOrSga
        ? [
            { label: "매출원가", key: "cogs", fmt: fmtTM },
            { label: "판관비", key: "sga", fmt: fmtTM },
          ]
        : [{ label: "영업비용", key: "op_expenses", fmt: fmtTM }]),
      { label: "영업이익", key: "operating_profit", fmt: fmtTM },
      { label: "영업이익률", key: "opm", fmt: (v) => fmtPctVal(v, 1) },
      { label: "법인세차감전이익", key: "ebt", fmt: fmtTM },
      { label: "순이익", key: "net_income", fmt: fmtTM },
      ...(comp._isKrxLite ? [] : [{ label: "지배주주순이익", key: "net_income_ctrl", fmt: fmtTM }]),
      { label: "순이익률", key: "npm", fmt: (v) => fmtPctVal(v, 1) },
      { label: "자산총계", key: "assets", fmt: fmtTM },
      { label: "유동자산", key: "current_assets", fmt: fmtTM },
      { label: "현금성자산", key: "cash", fmt: fmtTM },
      { label: "부채총계", key: "liabilities", fmt: fmtTM },
      { label: "유동부채", key: "current_liabilities", fmt: fmtTM },
      { label: "자본총계", key: "equity", fmt: fmtTM },
      { label: "이익잉여금", key: "retained_earnings", fmt: fmtTM },
      { label: "부채비율", key: "debt_ratio", fmt: (v) => fmtPctVal(v, 1) },
      { label: "유동비율", key: "current_ratio", fmt: (v) => fmtPctVal(v, 1) },
      { label: "ROE", key: "roe", fmt: (v) => fmtPctVal(v, 1) },
      { label: "영업활동현금흐름", key: "ocf", fmt: fmtTM },
      { label: "자본지출(CAPEX)", key: "capex", fmt: fmtTM },
      { label: "잉여현금흐름(FCF)", key: "fcf", fmt: fmtTM },
      { label: "현금배당 지급액", key: "dividends_paid", fmt: fmtTM },
      { label: "EPS (원)", key: "eps", fmt: (v) => (v !== null && v !== undefined ? Math.round(v).toLocaleString("ko-KR") : "—") },
      { label: "BPS (원)", key: "bps", fmt: (v) => (v !== null && v !== undefined ? Math.round(v).toLocaleString("ko-KR") : "—") },
    ];
    const metrics = allMetrics.filter((m) =>
      cols.some((c) => c[m.key] !== null && c[m.key] !== undefined && !Number.isNaN(c[m.key]))
    );

    canvas.innerHTML = `
      ${comp._isKrxLite || comp._isOnDemandFull ? renderKrxLiteBannerHtml(comp) : ""}
      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">${esc(comp.company.name)} 통합 재무 데이터표 <span class="b-card-unit">(${aggMode === "ttm" ? "4분기누적" : aggMode === "q" ? "분기 단독" : "연간"} · OpenDART 공식)</span></div>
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
    bindKrxBannerActions(comp);
  }

  /* ---- TAB 1: 요약 (Butler Multi-Chart Overview Dashboard) ---- */
  function renderKrxLiteBannerHtml(comp) {
    const discUrl =
      comp.disclosures?.[0]?.url ||
      `https://dart.fss.or.kr/dsab007/main.do`;
    const prof = comp.profile || {};
    const idx = comp.krxSummary || {};
    const fsLabel = (idx.fs || comp.quarters?.[comp.quarters.length - 1]?.fs_div) === "CFS" ? "연결" : "별도";
    const repInfo = prof.latest_report
      ? `${esc(prof.latest_report)}${prof.rcept_dt ? ` · 제출일 ${esc(prof.rcept_dt)}` : ""}`
      : idx.lp
        ? `${esc(idx.lp)} 결산 기준`
        : "최근 공시 기준";

    const liveFetchBtn =
      !isStaticMode && comp._isKrxLite
        ? `<button type="button" class="primary-sm-btn" id="fetchFullOpenDartBtn" title="관심기업에 등록하지 않고 OpenDART 5개년 손익·재무상태·현금흐름·공시를 실시간 조회합니다">⚡ OpenDART 실시간 정밀조회 (미등록)</button>`
        : "";
    const addAction = !isStaticMode
      ? `<button type="button" class="ghost-btn" id="promoteToWatchBtn">+ 관심기업 등록</button>`
      : appData?.config_edit_url
        ? `<a href="${esc(appData.config_edit_url)}" target="_blank" rel="noopener noreferrer" class="ghost-btn" style="text-decoration:none;">⭐ 관심기업 등록 (GitHub)</a>`
        : "";

    const subtitle = comp._isOnDemandFull
      ? `<strong>OpenDART 실시간 정밀조회 (관심기업 미등록)</strong> · 최근 5개년 공식 손익·재무상태·현금흐름표와 공시·시세를 즉시 조회했습니다.`
      : `<strong>OpenDART 공식 재무 현황 (관심기업 미등록 조회)</strong> · ${repInfo} (${fsLabel} · 최근 3개년 연간 및 최대 7개 분기)`;

    return `
      <div class="dart-lite-banner">
        <div>
          ${subtitle}
          ${onDemandErrorMsg ? `<div style="color:var(--kr-down);margin-top:4px;font-weight:600;">${esc(onDemandErrorMsg)}</div>` : ""}
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <a href="${esc(discUrl)}" target="_blank" rel="noopener noreferrer" class="ghost-btn">📄 DART 공시 원문 ↗</a>
          ${liveFetchBtn}
          ${addAction}
        </div>
      </div>
    `;
  }

  function bindKrxBannerActions(comp) {
    $("fetchFullOpenDartBtn")?.addEventListener("click", () => {
      loadOnDemandFullOpenDart(comp.company.stock_code, comp.company.corp_code, comp.company.name);
    });
    $("promoteToWatchBtn")?.addEventListener("click", () => {
      addCompanyOnServer(comp.company.name, comp.company.stock_code);
    });
  }

  function renderSummaryTab(canvas, comp, series) {
    if (comp._isKrxLite) {
      const annSeries = C.buildFinancialSeries(comp, "y", 5, false);
      const qSeries = C.buildFinancialSeries(comp, "q", 5, false);
      const displaySer = series.length ? series : annSeries;

      canvas.innerHTML = `
        ${renderKrxLiteBannerHtml(comp)}
        <div class="chart-grid-2">
          <div class="b-card">
            <div class="b-card-head">
              <div class="b-card-title">매출 · 영업이익 · 순이익 추이 <span class="b-card-unit">(${aggMode === "ttm" ? "연간·4분기누적" : aggMode === "q" ? "분기" : "연간"})</span></div>
            </div>
            <div class="svg-chart-box" id="liteChartPerf"></div>
          </div>
          <div class="b-card">
            <div class="b-card-head">
              <div class="b-card-title">최근 3개년 연간 실적 (OpenDART 사업보고서)</div>
            </div>
            <div class="svg-chart-box" id="liteChartAnnual"></div>
          </div>
          <div class="b-card">
            <div class="b-card-head">
              <div class="b-card-title">수익성 추이 (영업이익률 · 순이익률 · ROE)</div>
            </div>
            <div class="svg-chart-box" id="liteChartMargin"></div>
          </div>
          <div class="b-card">
            <div class="b-card-head">
              <div class="b-card-title">재무현황 (자본총계 · 부채총계 · 부채비율)</div>
            </div>
            <div class="svg-chart-box" id="liteChartBs"></div>
          </div>
        </div>
        ${
          qSeries.length
            ? `<div class="b-card">
                <div class="b-card-head"><div class="b-card-title">최근 분기 실적 요약 (OpenDART 분기·반기·사업보고서)</div></div>
                <div class="sheet-scroll">
                  ${renderPeriodSummaryTableHtml(qSeries.slice(-5).reverse(), qSeries[qSeries.length - 1].period, [
                    { label: "매출액", key: "revenue", showYoY: true },
                    { label: "영업이익", key: "operating_profit", showYoY: true },
                    { label: "법인세차감전이익", key: "ebt", showYoY: true },
                    { label: "순이익", key: "net_income", showYoY: true },
                    { label: "자본총계", key: "equity" },
                    { label: "부채비율", key: "debt_ratio", fmt: (v) => fmtPctVal(v, 1) },
                    { label: "유동비율", key: "current_ratio", fmt: (v) => fmtPctVal(v, 1) },
                  ])}
                </div>
              </div>`
            : ""
        }
        ${
          annSeries.length
            ? `<div class="b-card">
                <div class="b-card-head"><div class="b-card-title">연간 재무상태표 · 손익 요약 (OpenDART 사업보고서)</div></div>
                <div class="sheet-scroll">
                  ${renderPeriodSummaryTableHtml(annSeries.slice().reverse(), annSeries[annSeries.length - 1].period, [
                    { label: "매출액", key: "revenue", showYoY: true },
                    { label: "영업이익", key: "operating_profit", showYoY: true },
                    { label: "순이익", key: "net_income", showYoY: true },
                    { label: "자산총계", key: "assets", showYoY: true },
                    { label: "유동자산", key: "current_assets", showYoY: true },
                    { label: "부채총계", key: "liabilities", showYoY: true },
                    { label: "유동부채", key: "current_liabilities", showYoY: true },
                    { label: "자본총계", key: "equity", showYoY: true },
                    { label: "이익잉여금", key: "retained_earnings", showYoY: true },
                    { label: "부채비율", key: "debt_ratio", fmt: (v) => fmtPctVal(v, 1) },
                    { label: "유동비율", key: "current_ratio", fmt: (v) => fmtPctVal(v, 1) },
                  ])}
                </div>
              </div>`
            : ""
        }
      `;

      bindKrxBannerActions(comp);

      C.renderComboChart($("liteChartPerf"), {
        data: displaySer,
        bars: [
          { key: "revenue", label: "매출액", color: "#93c5fd", axis: "left" },
          { key: "operating_profit", label: "영업이익", color: "#5b42f3", axis: "left", colorBySign: true },
        ],
        lines: [{ key: "net_income", label: "순이익", color: "#10b981", axis: "left" }],
        leftKind: "money",
      });
      C.renderComboChart($("liteChartAnnual"), {
        data: annSeries,
        bars: [
          { key: "revenue", label: "연간 매출", color: "#93c5fd", axis: "left" },
          { key: "operating_profit", label: "연간 영업이익", color: "#95d44a", axis: "left", colorBySign: true },
          { key: "net_income", label: "연간 순이익", color: "#f47a7a", axis: "left", colorBySign: true },
        ],
        leftKind: "money",
      });
      C.renderComboChart($("liteChartMargin"), {
        data: displaySer,
        bars: [{ key: "roe", label: "ROE(%)", color: "#7c9cf8", axis: "left", kind: "pct", colorBySign: true }],
        lines: [
          { key: "opm", label: "영업이익률(%)", color: "#e12d39", axis: "left", kind: "pct" },
          { key: "npm", label: "순이익률(%)", color: "#10b981", axis: "left", kind: "pct" },
        ],
        leftKind: "pct",
      });
      C.renderComboChart($("liteChartBs"), {
        data: annSeries.length >= displaySer.length ? annSeries : displaySer,
        stackedBars: [
          { key: "equity", label: "자본총계", color: "#6898f3" },
          { key: "liabilities", label: "부채총계", color: "#fbbf24" },
        ],
        lines: [{ key: "debt_ratio", label: "부채비율(우)", color: "#e12d39", axis: "right", kind: "pct" }],
        leftKind: "money",
        rightKind: "pct",
      });
      return;
    }

    const usesOpex = series.some((s) => s.uses_op_expenses || s.cogs === null);
    canvas.innerHTML = `
      ${comp._isOnDemandFull ? renderKrxLiteBannerHtml(comp) : ""}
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

      ${
        (comp.trade_data || []).length
          ? `<div class="section-heading-row">
              <span class="section-heading">연관 품목 수출입동향 (관세청 공식)</span>
              <button type="button" class="ghost-btn" id="jumpTradeTabBtn" style="height:25px;font-size:11.5px;">상세 수출입·국가별 비중 보기 →</button>
            </div>
            <div class="b-card">
              <div class="b-card-head">
                <div class="b-card-title">HS ${esc(comp.trade_data[0].hs_code)} · ${esc(comp.trade_data[0].label)} <span class="b-card-unit">월간 USD · 수출 YoY(%)</span></div>
              </div>
              <div class="svg-chart-box" id="sumChartTrade"></div>
            </div>`
          : ""
      }
    `;
    bindKrxBannerActions(comp);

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

    // 7. Compact Trade Summary Card (uses granular trade_model when available, else best-aligned scope)
    if ((comp.trade_data || []).length && $("sumChartTrade")) {
      const ta = comp.trade_audit || {};
      const sp = comp.sector_profile || {};
      const tm = comp.trade_model || null;
      let modelCh0 = null;
      if (tm) {
        const allM = [
          ...(tm.composite ? [tm.composite] : []),
          ...(tm.subtotals || []),
          ...(tm.channels || []),
        ];
        modelCh0 = allM.find((x) => x.id === (tm.default_channel_id || ta.best_channel_id)) || allM[0] || null;
      }
      const td0 =
        (ta.best_hs_code && comp.trade_data.find((t) => t.hs_code === ta.best_hs_code)) ||
        comp.trade_data[0];
      const preferNat = sp.default_scope === "national" || ta.best_scope === "national";
      const reg0 =
        modelCh0 || preferNat
          ? null
          : (ta.best_region_label && (td0.regional || []).find((r) => r.label === ta.best_region_label)) ||
            (td0.regional || [])[0] ||
            null;
      const cardData = modelCh0
        ? (modelCh0.monthly || []).slice(-12)
        : reg0
          ? (reg0.monthly || []).slice(-12)
          : (td0.monthly || []).slice(-12);
      const cardAlign = (modelCh0 ? modelCh0.alignment : reg0 ? reg0.alignment : td0.alignment) || {};
      const alignTag =
        cardAlign.qoq_corr_r !== null && cardAlign.qoq_corr_r !== undefined
          ? ` · QoQ 상관 r=${Number(cardAlign.qoq_corr_r).toFixed(2)}${cardAlign.qoq_total ? ` (QoQ ${cardAlign.qoq_match_count}/${cardAlign.qoq_total})` : ""}`
          : "";
      const cardHeadTitle = $("sumChartTrade").closest(".b-card")?.querySelector(".b-card-title");
      if (cardHeadTitle) {
        cardHeadTitle.innerHTML = modelCh0
          ? `🔬 ${esc(modelCh0.label)} <span class="b-card-unit">(HS ${esc(modelCh0.hs_code || "")}${alignTag})</span>`
          : reg0
            ? `🏭 ${esc(reg0.label)} · HS ${esc(td0.hs_code)} ${esc(td0.label)} <span class="b-card-unit">(전국 비중 ${reg0.share_kr_12m_pct ?? "—"}%${alignTag})</span>`
            : `🇰🇷 전국 · HS ${esc(td0.hs_code)} ${esc(td0.label)} <span class="b-card-unit">(월간 USD${alignTag})</span>`;
      }
      C.renderComboChart($("sumChartTrade"), {
        data: cardData,
        bars: [
          { key: "exp_dlr", label: "수출액", color: "#5b42f3", axis: "left", kind: "usd" },
          ...(modelCh0 && modelCh0.source === "country"
            ? []
            : [{ key: "imp_dlr", label: "수입액", color: "#cbd5e1", axis: "left", kind: "usd" }]),
        ],
        lines: [{ key: "exp_yoy", label: "수출 YoY(%, 우)", color: "#e12d39", axis: "right", kind: "pct" }],
        leftKind: "usd",
        rightKind: "pct",
      });
      $("jumpTradeTabBtn")?.addEventListener("click", () => {
        activeTab = "trade";
        if (modelCh0) {
          tradeScope = "model";
          selectedModelChannelId = modelCh0.id;
        } else {
          selectedHsCode = td0.hs_code;
          tradeScope = reg0 ? "regional" : "national";
          selectedRegionLabel = reg0 ? reg0.label : "";
        }
        renderCompanyAnalysisTabs(comp);
      });
    }
  }

  function fmtExportShareText(ep) {
    if (!ep || !ep.export_type) return "—";
    if (ep.export_type === "non_trade") return "비대상";
    if (ep.export_type === "indirect_high") return "간접수출 고비중 (직접 0%)";
    if (ep.export_type === "overseas_mix") {
      return `해외 ~${ep.export_share_pct}% (직수출 ${ep.direct_export_share_pct ?? "—"}%)`;
    }
    if (ep.export_share_pct !== null && ep.export_share_pct !== undefined) {
      return `${Number(ep.export_share_pct).toFixed(1)}%${ep.prev_export_share_pct ? ` (전년 ${Number(ep.prev_export_share_pct).toFixed(1)}%)` : ""}`;
    }
    return "—";
  }

  function renderAlignGradeBadge(grade, rVal, rPrefix = "QoQ r") {
    if (!grade) return `<span class="align-badge align-badge-ref">—</span>`;
    const cls =
      grade === "높음"
        ? "align-badge-high"
        : grade === "보통"
          ? "align-badge-mid"
          : "align-badge-ref";
    const rTxt = rVal !== null && rVal !== undefined ? ` · ${rPrefix}=${Number(rVal).toFixed(2)}` : "";
    return `<span class="align-badge ${cls}">QoQ 정합성 ${esc(grade)}${rTxt}</span>`;
  }

  /* ---- TAB 4.5: 수출입동향 (Granular Supply-Chain Model + Factory-Region Sigungu + National + QoQ Revenue Alignment) ---- */
  function renderTradeTab(canvas, comp) {
    const tradeList = comp.trade_data || [];
    const tm = comp.trade_model || null;
    const sp = comp.sector_profile || {};
    const ep = sp.export_profile || {};
    const ta = comp.trade_audit || {};
    const note = sp.trade_note || "";
    const factoryNote = sp.factory_note || "";

    if (!tradeList.length && !tm) {
      canvas.innerHTML = `
        <div class="b-card" style="text-align:center;padding:42px 20px;">
          <h3 style="font-size:15px;font-weight:800;">연관 품목 수출입동향 (HS 무역통계)</h3>
          <p style="color:var(--text-muted);margin-top:8px;max-width:520px;margin-left:auto;margin-right:auto;line-height:1.6;">
            ${esc(note || "이 종목에 매핑된 관세청 HS 코드 수출입 데이터가 없습니다. config.json에 hs_codes·factories를 지정하면 자동으로 수집합니다.")}
          </p>
          <button type="button" class="primary-sm-btn" id="jumpIndustryFeedBtn" style="margin-top:14px;">좌측 산업리포트 보기 →</button>
        </div>
      `;
      $("jumpIndustryFeedBtn")?.addEventListener("click", () => {
        feedVisible = true;
        companyFeedFilter = "report";
        reportSubFilter = "industry";
        renderCompanyWorkspace();
      });
      return;
    }

    const modelRows = tm
      ? [
          ...(tm.composite ? [tm.composite] : []),
          ...(tm.subtotals || []),
          ...(tm.channels || []),
        ]
      : [];
    const hasModel = modelRows.length > 0;

    // Resolve default HS code & scope cleanly on first open or company switch
    if (!selectedHsCode || !tradeList.some((t) => t.hs_code === selectedHsCode)) {
      selectedHsCode =
        (ta.best_hs_code && tradeList.some((t) => t.hs_code === ta.best_hs_code) && ta.best_hs_code) ||
        (tradeList[0] ? tradeList[0].hs_code : "");
      if (hasModel) {
        tradeScope = "model";
      } else {
        const initTd = tradeList.find((t) => t.hs_code === selectedHsCode) || tradeList[0];
        if (!initTd || sp.default_scope === "national" || !(initTd.regional || []).length) {
          tradeScope = "national";
        } else if (ta.best_hs_code === selectedHsCode && ta.best_scope) {
          tradeScope = ta.best_scope;
        } else {
          tradeScope = "regional";
        }
      }
      selectedRegionLabel = ta.best_hs_code === selectedHsCode && ta.best_scope === "regional" ? ta.best_region_label || "" : "";
    }

    if (tradeScope === "model" && !hasModel) {
      tradeScope = "regional";
    }

    const td = tradeList.find((t) => t.hs_code === selectedHsCode) || tradeList[0] || {};
    const regList = td.regional || [];
    const hasRegional = regList.length > 0;
    if (!hasRegional && tradeScope === "regional") {
      tradeScope = hasModel ? "model" : "national";
    }

    const isModelMode = hasModel && tradeScope === "model";
    const isRegMode = !isModelMode && hasRegional && tradeScope === "regional";

    if (isModelMode && (!selectedModelChannelId || !modelRows.some((r) => r.id === selectedModelChannelId))) {
      selectedModelChannelId =
        (tm.default_channel_id && modelRows.some((r) => r.id === tm.default_channel_id) && tm.default_channel_id) ||
        (tm.composite && tm.composite.id) ||
        modelRows[0].id;
    }
    const activeCh = isModelMode
      ? modelRows.find((r) => r.id === selectedModelChannelId) || modelRows[0]
      : null;

    if (isRegMode && (!selectedRegionLabel || !regList.some((r) => r.label === selectedRegionLabel))) {
      selectedRegionLabel = regList[0].label;
    }
    const activeReg = isRegMode
      ? regList.find((r) => r.label === selectedRegionLabel) || regList[0]
      : null;

    const mAll = isModelMode
      ? activeCh.monthly || []
      : isRegMode
        ? activeReg.monthly || []
        : td.monthly || [];
    const mVis = tradeRangeMonths === 12 ? mAll.slice(-12) : mAll.slice(-24);
    const latest = mAll[mAll.length - 1] || {};
    const countries = !isModelMode && !isRegMode ? td.top_countries || [] : [];
    const rec12Exp = isModelMode ? activeCh.rec12_exp : isRegMode ? activeReg.rec12_exp : td.rec12_exp;
    const rec12ExpYoY = isModelMode ? activeCh.rec12_exp_yoy : isRegMode ? activeReg.rec12_exp_yoy : td.rec12_exp_yoy;
    const align = (isModelMode ? activeCh.alignment : isRegMode ? activeReg.alignment : td.alignment) || {};
    const alignRows = align.quarterly_rows || [];
    const leadSig = align.leading_signal || null;
    const regFit = align.regression || null;
    const isExportOnlyCh = isModelMode && activeCh.source === "country";
    const hasExpCnt = mVis.some((m) => m.exp_cnt !== null && m.exp_cnt !== undefined);

    const isViewingBest = isModelMode
      ? Boolean(ta.best_channel_id && activeCh && activeCh.id === ta.best_channel_id)
      : ta.best_hs_code === td.hs_code &&
        ta.best_scope === (isRegMode ? "regional" : "national") &&
        (!isRegMode || !ta.best_region_label || ta.best_region_label === activeReg?.label);
    const canJumpBest =
      Boolean(ta.best_channel_id || ta.best_hs_code) &&
      !isViewingBest &&
      ((ta.qoq_corr_r !== null &&
        ta.qoq_corr_r !== undefined &&
        (align.qoq_corr_r === null || align.qoq_corr_r === undefined || ta.qoq_corr_r > align.qoq_corr_r + 0.05)) ||
        (ta.qoq_match_pct !== null &&
          ta.qoq_match_pct !== undefined &&
          (align.qoq_match_pct === null || ta.qoq_match_pct > align.qoq_match_pct + 5)));

    const fmtYoySpan = (v) => {
      if (v === null || v === undefined || Number.isNaN(v)) return `<span class="val-flat">—</span>`;
      const arrow = v > 0 ? "▲" : v < 0 ? "▼" : "";
      return `<span class="${chgClass(v)}">${arrow} ${Math.abs(v).toFixed(1)}%</span>`;
    };

    const fmtMatchBadge = (ok) => {
      if (ok === true) return `<span class="align-badge align-badge-high">✓ 일치</span>`;
      if (ok === false) return `<span class="align-badge align-badge-ref">✗ 불일치</span>`;
      return `<span class="val-flat">—</span>`;
    };

    const activeLabel = isModelMode ? activeCh.label : isRegMode ? activeReg.label : "전국";
    const scopeSubtitle = isModelMode
      ? `🔬 ${esc(activeCh.label)} — ${esc(activeCh.detail || activeCh.formula_note || "")} (HS ${esc(activeCh.hs_code || "")})`
      : isRegMode
        ? `🏭 ${esc(activeReg.sgg_nm)} (${esc(activeReg.role || "공장 소재지")}) · 수출 집계: 제조장소 우편번호 기준`
        : `🇰🇷 전국 전체 · 공식 nitemtrade API 기준`;

    const indivFactories = regList.filter((r) => !r.is_combined);

    canvas.innerHTML = `
      <div class="b-card">
        <div class="b-card-head" style="margin-bottom:8px;">
          <div>
            <div class="b-card-title">관세청 품목별 수출입동향 <span class="b-card-unit">(${isModelMode ? "세부 공급망 분해 모델" : isRegMode ? "공장 지역 시군구" : "전국 전체"})</span></div>
            <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">${isModelMode ? scopeSubtitle : `HS ${esc(td.hs_code)} · ${esc(td.label)} — ${scopeSubtitle}`}</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <div class="seg-group" id="tradeScopeBtns">
              ${hasModel ? `<button type="button" class="seg-btn ${isModelMode ? "active" : ""}" data-tscope="model">🔬 세부 분해</button>` : ""}
              ${hasRegional ? `<button type="button" class="seg-btn ${isRegMode ? "active" : ""}" data-tscope="regional">🏭 공장 지역</button>` : ""}
              <button type="button" class="seg-btn ${!isModelMode && !isRegMode ? "active" : ""}" data-tscope="national">🇰🇷 전국</button>
            </div>
            <div class="seg-group" id="tradeRangeBtns">
              <button type="button" class="seg-btn ${tradeRangeMonths === 12 ? "active" : ""}" data-trm="12">12개월</button>
              <button type="button" class="seg-btn ${tradeRangeMonths === 24 ? "active" : ""}" data-trm="24">24개월</button>
            </div>
          </div>
        </div>
        ${
          !isModelMode && tradeList.length > 1
            ? `<div class="chip-check-list" id="tradeHsPills" style="margin-bottom:${isRegMode && regList.length > 1 ? "6px" : "0"};">
                ${tradeList
                  .map(
                    (t) =>
                      `<button type="button" class="pill-toggle ${t.hs_code === td.hs_code ? "active" : ""}" data-hscode="${esc(t.hs_code)}">HS ${esc(t.hs_code)} · ${esc(t.label)}</button>`
                  )
                  .join("")}
              </div>`
            : ""
        }
        ${
          isRegMode && regList.length > 1
            ? `<div class="chip-check-list" id="tradeRegionPills">
                ${regList
                  .map(
                    (r) =>
                      `<button type="button" class="pill-toggle ${r.label === activeReg.label ? "active" : ""}" data-reglabel="${esc(r.label)}">
                        ${r.is_combined ? "∑ " : "📍 "}${esc(r.label)}${!r.is_combined && r.role ? ` (${esc(r.role)})` : ""}
                      </button>`
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>

      ${
        isModelMode
          ? `<div class="b-card" id="tradeModelCard">
              <div class="b-card-head" style="margin-bottom:8px;">
                <div>
                  <div class="b-card-title">🔬 ${esc(tm.title)} <span class="b-card-unit">(행 클릭 시 하단 QoQ 차트·표 즉시 전환)</span></div>
                  <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;line-height:1.5;">${esc(tm.subtitle || "")}</div>
                </div>
              </div>
              <div class="sheet-scroll">
                <table class="screener-table">
                  <thead>
                    <tr>
                      <th class="col-left">구분 · 세부 채널 (공장/고객/국가)</th>
                      <th>12M 누적 수출</th>
                      <th>12M YoY</th>
                      <th>최신월(${esc(latest.label || "")})</th>
                      <th>QoQ 상관(r)</th>
                      <th>QoQ 일치</th>
                      <th>레벨 r</th>
                      <th>미공시 선행(QoQ)</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${modelRows
                      .map((r) => {
                        const ra = r.alignment || {};
                        const rls = ra.leading_signal || null;
                        const rReg = ra.regression || null;
                        const isAct = activeCh && r.id === activeCh.id;
                        const rowCls = [
                          r.kind === "composite" ? "model-row-composite" : r.kind === "subtotal" ? "model-row-subtotal" : "",
                          isAct ? "model-row-active" : "",
                        ]
                          .filter(Boolean)
                          .join(" ");
                        const pillCls =
                          r.kind === "composite" ? "is-composite" : r.kind === "subtotal" ? "is-subtotal" : "";
                        return `
                        <tr class="${rowCls}" data-mchid="${esc(r.id)}" style="cursor:pointer;">
                          <td class="col-left">
                            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                              <span class="model-group-pill ${pillCls}">${esc(r.group || r.role_badge || "채널")}</span>
                              <strong style="font-size:12.5px;">${esc(r.label)}</strong>
                              <span style="font-size:10.5px;color:var(--text-muted);">HS ${esc(r.hs_code || "")}</span>
                            </div>
                            <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">${esc(r.detail || "")}</div>
                          </td>
                          <td style="font-weight:700;">
                            <div>${C.fmtUsd(r.rec12_exp)}</div>
                            ${
                              r.share_of_model_pct !== null && r.share_of_model_pct !== undefined
                                ? `<div style="font-size:10.5px;color:var(--text-muted);font-weight:500;">모델 비중 ${r.share_of_model_pct.toFixed(1)}%</div>`
                                : ""
                            }
                          </td>
                          <td>${fmtYoySpan(r.rec12_exp_yoy)}</td>
                          <td>
                            <div style="font-weight:700;">${C.fmtUsd(r.latest_exp)}</div>
                            <div style="font-size:10.5px;color:var(--text-muted);">
                              ${fmtYoySpan(r.latest_yoy)}${r.latest_cnt !== null && r.latest_cnt !== undefined ? ` · ${r.latest_cnt}건` : ""}
                            </div>
                          </td>
                          <td>
                            <div style="font-weight:700;" class="${ra.qoq_corr_r !== null && ra.qoq_corr_r >= 0.45 ? "val-up" : ""}">
                              ${ra.qoq_corr_r !== null && ra.qoq_corr_r !== undefined ? Number(ra.qoq_corr_r).toFixed(3) : "—"}
                            </div>
                            ${
                              ra.qoq_r2 !== null && ra.qoq_r2 !== undefined
                                ? `<div style="font-size:10px;color:${ra.qoq_corr_r > 0 && ra.qoq_r2 >= 0.2 ? "var(--accent)" : "var(--text-muted)"};font-weight:700;">R² ${Number(ra.qoq_r2).toFixed(2)}</div>`
                                : ""
                            }
                          </td>
                          <td>${ra.qoq_total ? `<strong>${ra.qoq_match_count}/${ra.qoq_total}</strong> (${Number(ra.qoq_match_pct).toFixed(0)}%)` : "—"}</td>
                          <td>
                            <div style="font-weight:700;" class="${ra.pearson_r !== null && ra.pearson_r >= 0.7 ? "val-up" : ""}">
                              ${ra.pearson_r !== null && ra.pearson_r !== undefined ? Number(ra.pearson_r).toFixed(2) : "—"}
                            </div>
                            ${
                              ra.r2 !== null && ra.r2 !== undefined
                                ? `<div style="font-size:10px;color:${ra.pearson_r > 0 && ra.r2 >= 0.2 ? "var(--accent)" : "var(--text-muted)"};font-weight:700;">R² ${Number(ra.r2).toFixed(2)}</div>`
                                : rReg
                                  ? `<div style="font-size:10px;color:var(--accent);font-weight:700;">R² ${Number(rReg.r2).toFixed(2)}</div>`
                                  : ""
                            }
                          </td>
                          <td>
                            ${
                              rls && rls.exp_qoq !== null && rls.exp_qoq !== undefined
                                ? `<div>${fmtYoySpan(rls.exp_qoq)}</div><div style="font-size:10px;color:var(--text-muted);">${esc(rls.months_label || "")}</div>`
                                : "—"
                            }
                          </td>
                        </tr>`;
                      })
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>`
          : ""
      }

      ${
        ep.export_type
          ? `<div class="export-profile-banner">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <strong>📦 DART 공식 수출 구조:</strong>
                  <span class="kpi-strip-badge" style="color:var(--accent);border-color:var(--accent);">${esc(ep.export_type_label || "")}</span>
                  <span>수출 비중 <strong>${esc(fmtExportShareText(ep))}</strong></span>
                </div>
                ${renderAlignGradeBadge(align.grade, align.qoq_corr_r, "QoQ r")}
              </div>
              <div style="font-size:11.5px;color:var(--text-sec);">${esc(ep.basis || "")}${ep.note ? ` — ${esc(ep.note)}` : ""}</div>
            </div>`
          : ""
      }

      <div class="pf-kpi-row">
        <div class="pf-kpi-card">
          <div class="pf-kpi-label">${esc(latest.label || "")} ${esc(activeLabel)} 수출액</div>
          <div class="pf-kpi-val">${C.fmtUsd(latest.exp_dlr)}</div>
          <div class="pf-kpi-sub">전년 동월 대비 ${fmtYoySpan(latest.exp_yoy)}${latest.exp_cnt !== null && latest.exp_cnt !== undefined ? ` · ${latest.exp_cnt}건` : ""}</div>
        </div>
        ${
          isExportOnlyCh
            ? `<div class="pf-kpi-card">
                <div class="pf-kpi-label">채널 구분 · HS 코드</div>
                <div class="pf-kpi-val" style="font-size:15px;">HS ${esc(activeCh.hs_code || "")}</div>
                <div class="pf-kpi-sub">${esc(activeCh.group || "")} (${esc((activeCh.countries || []).join(", "))})</div>
              </div>
              <div class="pf-kpi-card">
                <div class="pf-kpi-label">복합 모델 내 비중</div>
                <div class="pf-kpi-val">${activeCh.share_of_model_pct !== null && activeCh.share_of_model_pct !== undefined ? `${activeCh.share_of_model_pct.toFixed(1)}%` : "단독 채널"}</div>
                <div class="pf-kpi-sub">${esc(activeCh.role_badge || "국가별 분해")}</div>
              </div>`
            : `<div class="pf-kpi-card">
                <div class="pf-kpi-label">${esc(latest.label || "")} ${esc(activeLabel)} 수입액</div>
                <div class="pf-kpi-val">${C.fmtUsd(latest.imp_dlr)}</div>
                <div class="pf-kpi-sub">전년 동월 대비 ${fmtYoySpan(latest.imp_yoy)}${latest.imp_cnt !== null && latest.imp_cnt !== undefined ? ` · ${latest.imp_cnt}건` : ""}</div>
              </div>
              <div class="pf-kpi-card">
                <div class="pf-kpi-label">${esc(latest.label || "")} 무역수지</div>
                <div class="pf-kpi-val ${chgClass(latest.bal_dlr)}">${C.fmtUsd(latest.bal_dlr)}</div>
                <div class="pf-kpi-sub">${latest.bal_dlr >= 0 ? "흑자" : "적자"}</div>
              </div>`
        }
        <div class="pf-kpi-card">
          <div class="pf-kpi-label">최근 12개월 누적 수출</div>
          <div class="pf-kpi-val">${C.fmtUsd(rec12Exp)}</div>
          <div class="pf-kpi-sub">
            직전 12M 대비 ${fmtYoySpan(rec12ExpYoY)}
            ${isRegMode && activeReg.share_kr_12m_pct !== null && activeReg.share_kr_12m_pct !== undefined ? ` · <strong>전국 ${activeReg.share_kr_12m_pct}%</strong>` : ""}
            ${isModelMode && activeCh.share_of_model_pct !== null && activeCh.share_of_model_pct !== undefined ? ` · <strong>모델 ${activeCh.share_of_model_pct.toFixed(1)}%</strong>` : ""}
          </div>
        </div>
      </div>

      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">${isModelMode ? `🔬 ${esc(activeCh.label)} ` : isRegMode ? `🏭 ${esc(activeReg.label)} ` : "🇰🇷 전국 "}월간 수출 추이 & YoY(%)</div>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-dot" style="background:#5b42f3"></span>수출액</span>
            ${isExportOnlyCh ? "" : `<span class="legend-item"><span class="legend-dot" style="background:#cbd5e1"></span>수입액</span>`}
            <span class="legend-item"><span class="legend-line" style="background:#e12d39"></span>수출 YoY(%, 우)</span>
          </div>
        </div>
        <div class="svg-chart-box tall" id="tradeMainChart"></div>
      </div>

      ${
        alignRows.length
          ? `<div class="b-card">
              <div class="b-card-head">
                <div>
                  <div class="b-card-title">📊 ${esc(activeLabel)} ↔ 분기 매출 QoQ 정합성 점검 <span class="b-card-unit">(직전분기 대비 QoQ 기준 · 최근 ${align.qoq_total || 0}개 분기 전환)</span></div>
                  <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">
                    관세청 분기 수출 증감률(QoQ)과 OpenDART 실제 분기 매출 증감률(QoQ)의 동행성·방향 일치율
                  </div>
                </div>
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                  <div class="seg-group" id="tradeAlignModeBtns">
                    <button type="button" class="seg-btn ${tradeAlignChartMode === "qoq" ? "active" : ""}" data-tamode="qoq">QoQ 증감률(%)</button>
                    <button type="button" class="seg-btn ${tradeAlignChartMode === "amount" ? "active" : ""}" data-tamode="amount">분기 금액</button>
                  </div>
                  ${renderAlignGradeBadge(align.grade, align.qoq_corr_r, "QoQ r")}
                  ${
                    canJumpBest
                      ? `<button type="button" class="primary-sm-btn" id="jumpBestAlignBtn" style="height:26px;font-size:11.5px;">🎯 최적 기준 (${esc(ta.best_region_label)} · r=${ta.qoq_corr_r !== null && ta.qoq_corr_r !== undefined ? Number(ta.qoq_corr_r).toFixed(2) : "—"})</button>`
                      : ""
                  }
                </div>
              </div>

              ${
                regFit
                  ? `<div class="regression-callout">
                      <div>
                        <strong>📐 선형 회귀 선행 추정 모델:</strong>
                        <span style="font-family:var(--font-mono);font-size:11.5px;margin-left:4px;">매출(억) = ${Number(regFit.slope).toFixed(3)} × 수출($M) ${regFit.intercept >= 0 ? "+" : ""} ${Number(regFit.intercept).toFixed(1)}</span>
                        <span style="color:var(--text-muted);margin-left:6px;">(R² = <strong>${Number(regFit.r2).toFixed(3)}</strong> · 평균오차 MAPE <strong>${regFit.mape_pct}%</strong>)</span>
                      </div>
                      ${
                        regFit.est_rev_eok !== null && regFit.est_rev_eok !== undefined
                          ? `<div>
                              <span style="color:var(--text-sec);font-size:11.5px;">${esc(leadSig?.period || "")} 월평균 환산($${regFit.est_q_exp_musd}M) 추정 매출:</span>
                              <strong style="font-size:13.5px;color:var(--accent);margin-left:4px;">${Number(regFit.est_rev_eok).toLocaleString("ko-KR")}억</strong>
                              ${regFit.est_rev_qoq !== null && regFit.est_rev_qoq !== undefined ? ` <span style="font-size:11.5px;">(QoQ ${fmtYoySpan(regFit.est_rev_qoq)})</span>` : ""}
                            </div>`
                          : ""
                      }
                    </div>`
                  : ""
              }

              <div class="pf-kpi-row" style="margin-bottom:12px;">
                <div class="pf-kpi-card">
                  <div class="pf-kpi-label">QoQ 증감률 상관계수 (r)</div>
                  <div class="pf-kpi-val ${align.qoq_corr_r !== null && align.qoq_corr_r >= 0.45 ? "val-up" : ""}">
                    ${align.qoq_corr_r !== null && align.qoq_corr_r !== undefined ? Number(align.qoq_corr_r).toFixed(3) : "—"}
                  </div>
                  <div class="pf-kpi-sub">
                    레벨 r = <strong>${align.pearson_r !== null && align.pearson_r !== undefined ? Number(align.pearson_r).toFixed(2) : "—"}</strong> · 1M선행 r = <strong>${align.pearson_r_lead1 !== null && align.pearson_r_lead1 !== undefined ? Number(align.pearson_r_lead1).toFixed(2) : "—"}</strong>
                  </div>
                </div>
                <div class="pf-kpi-card">
                  <div class="pf-kpi-label">직전분기(QoQ) 방향 일치율</div>
                  <div class="pf-kpi-val ${align.qoq_match_pct >= 66 ? "val-up" : ""}">
                    ${align.qoq_total ? `${align.qoq_match_count}/${align.qoq_total} (${Number(align.qoq_match_pct).toFixed(0)}%)` : "—"}
                  </div>
                  <div class="pf-kpi-sub">
                    최근 ${align.quarters_count || 0}개 완결 분기 (${align.qoq_total || 0}회 전환)
                  </div>
                </div>
                <div class="pf-kpi-card">
                  <div class="pf-kpi-label">DART 공식 수출 비중</div>
                  <div class="pf-kpi-val" style="font-size:15px;">${esc(fmtExportShareText(ep))}</div>
                  <div class="pf-kpi-sub">${esc(ep.export_type_label || "일반 제조")}</div>
                </div>
                <div class="pf-kpi-card">
                  <div class="pf-kpi-label">미공시 분기 선행 (QoQ)</div>
                  <div class="pf-kpi-val">
                    ${leadSig ? fmtYoySpan(leadSig.exp_qoq) : "—"}
                  </div>
                  <div class="pf-kpi-sub">
                    ${leadSig ? `${esc(leadSig.period)} ${esc(leadSig.months_label)} 월평균 vs ${esc(leadSig.prev_q_period || "직전분기")}` : "최신 분기 공시 완료"}
                  </div>
                </div>
              </div>

              <div class="svg-chart-box" id="tradeAlignChart" style="margin-bottom:12px;"></div>

              <div class="sheet-scroll">
                <table class="screener-table">
                  <thead>
                    <tr>
                      <th class="col-left">분기</th>
                      <th>관세청 분기 수출(USD)</th>
                      <th>수출 QoQ</th>
                      <th>실제 분기 매출(DART)</th>
                      <th>매출 QoQ</th>
                      <th>QoQ 방향 일치</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${alignRows
                      .slice()
                      .reverse()
                      .map(
                        (r) => `
                      <tr ${r.is_partial ? `style="background:var(--bg-active-pill);"` : ""}>
                        <td class="col-left" style="font-weight:700;">
                          ${esc(r.period)}${r.is_partial ? ` <span class="feed-badge cat-trade">${esc(r.months_label || "잠정")} · 월평균</span>` : ""}
                        </td>
                        <td style="font-weight:700;">${C.fmtUsd(r.exp_dlr)}</td>
                        <td>${fmtYoySpan(r.exp_qoq)}</td>
                        <td style="font-weight:700;">${
                          r.is_partial
                            ? regFit && regFit.est_rev_eok
                              ? `<span style="color:var(--accent);font-size:11.5px;">추정 ${Number(regFit.est_rev_eok).toLocaleString("ko-KR")}억 (회귀)</span>`
                              : `<span style="color:var(--accent);font-size:11.5px;">실적 미공시 (선행)</span>`
                            : fmtTM(r.revenue)
                        }</td>
                        <td>${r.is_partial ? (regFit && regFit.est_rev_qoq !== null ? fmtYoySpan(regFit.est_rev_qoq) : "—") : fmtYoySpan(r.rev_qoq)}</td>
                        <td>${r.is_partial ? `<span class="align-badge align-badge-mid">선행 QoQ</span>` : fmtMatchBadge(r.qoq_match)}</td>
                      </tr>
                    `
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>`
          : ""
      }

      ${
        isRegMode && indivFactories.length >= 2
          ? `<div class="b-card">
              <div class="b-card-head">
                <div class="b-card-title">국내 공장 소재지별 수출 비교 <span class="b-card-unit">(클릭 시 해당 지역 차트 전환)</span></div>
              </div>
              <div class="sheet-scroll">
                <table class="screener-table">
                  <thead>
                    <tr>
                      <th class="col-left">공장 지역</th>
                      <th class="col-left">구분(DART)</th>
                      <th>12개월 누적 수출</th>
                      <th class="col-left">전국 비중</th>
                      <th>QoQ 상관(r)</th>
                      <th>QoQ 일치</th>
                      <th>최근월(${esc(latest.label || "")}) 수출</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${indivFactories
                      .map((r) => {
                        const rLat = (r.monthly || [])[r.monthly.length - 1] || {};
                        const ra = r.alignment || {};
                        return `
                        <tr data-reglabel="${esc(r.label)}" style="cursor:pointer;">
                          <td class="col-left" style="font-weight:700;">📍 ${esc(r.label)}</td>
                          <td class="col-left">${esc(r.role || "공장")}</td>
                          <td style="font-weight:700;">${C.fmtUsd(r.rec12_exp)}</td>
                          <td class="col-left">
                            <span class="share-bar-track"><span class="share-bar-fill" style="width:${Math.min(100, (r.share_kr_12m_pct || 0) * 5)}%;"></span></span>
                            <strong>${r.share_kr_12m_pct ?? 0}%</strong>
                          </td>
                          <td>${ra.qoq_corr_r !== null && ra.qoq_corr_r !== undefined ? Number(ra.qoq_corr_r).toFixed(2) : "—"}</td>
                          <td>${ra.qoq_total ? `${ra.qoq_match_count}/${ra.qoq_total}` : "—"}</td>
                          <td>${C.fmtUsd(rLat.exp_dlr)}</td>
                        </tr>`;
                      })
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>`
          : ""
      }

      ${
        !isModelMode && !isRegMode && countries.length
          ? `<div class="b-card">
              <div class="b-card-head">
                <div class="b-card-title">주요 수출국 비중 & 증감률 <span class="b-card-unit">(전국 최근 12개월 누적 기준)</span></div>
              </div>
              <div class="sheet-scroll">
                <table class="screener-table">
                  <thead>
                    <tr>
                      <th class="col-left">국가</th>
                      <th>12개월 누적 수출</th>
                      <th class="col-left">비중</th>
                      <th>12M YoY</th>
                      <th>최근월(${esc(latest.label || "")}) 수출</th>
                      <th>최근월 YoY</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${countries
                      .map(
                        (c) => `
                      <tr>
                        <td class="col-left" style="font-weight:700;">${esc(c.name)} <span style="font-size:11px;color:var(--text-muted);font-weight:500;">${esc(c.code)}</span></td>
                        <td style="font-weight:700;">${C.fmtUsd(c.exp_12m)}</td>
                        <td class="col-left">
                          <span class="share-bar-track"><span class="share-bar-fill" style="width:${Math.min(100, c.share_pct)}%;"></span></span>
                          <strong>${c.share_pct.toFixed(1)}%</strong>
                        </td>
                        <td>${fmtYoySpan(c.exp_12m_yoy)}</td>
                        <td>${C.fmtUsd(c.latest_exp)}</td>
                        <td>${fmtYoySpan(c.latest_yoy)}</td>
                      </tr>
                    `
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>`
          : ""
      }

      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">월별 상세 수출입 표 <span class="b-card-unit">(${esc(activeLabel)} · ${hasExpCnt ? "USD · 수출 건수" : isRegMode ? "USD · 수출 건수 · 전국 비중" : isExportOnlyCh ? "국가별 수출 USD" : "USD · 단가 $/kg"})</span></div>
        </div>
        <div class="sheet-scroll">
          <table class="screener-table">
            <thead>
              <tr>
                <th class="col-left">연월</th>
                <th>수출액</th>
                <th>수출 YoY</th>
                ${isExportOnlyCh ? "" : `<th>수입액</th><th>무역수지</th>`}
                ${hasExpCnt ? `<th>수출 건수</th>` : ""}
                ${isRegMode ? `<th>전국 비중</th>` : !isModelMode ? `<th>수출단가($/kg)</th>` : ""}
              </tr>
            </thead>
            <tbody>
              ${mVis
                .slice()
                .reverse()
                .map(
                  (m) => `
                <tr>
                  <td class="col-left" style="font-weight:700;">${esc(m.label)}</td>
                  <td style="font-weight:700;">${C.fmtUsd(m.exp_dlr)}</td>
                  <td>${fmtYoySpan(m.exp_yoy)}</td>
                  ${isExportOnlyCh ? "" : `<td>${C.fmtUsd(m.imp_dlr)}</td><td class="${chgClass(m.bal_dlr)}">${C.fmtUsd(m.bal_dlr)}</td>`}
                  ${hasExpCnt ? `<td>${(m.exp_cnt ?? 0).toLocaleString("ko-KR")}건</td>` : ""}
                  ${
                    isRegMode
                      ? `<td>${m.share_kr_pct !== null && m.share_kr_pct !== undefined ? `${m.share_kr_pct.toFixed(2)}%` : "—"}</td>`
                      : !isModelMode
                        ? `<td>${m.unit_price !== null && m.unit_price !== undefined ? `$${m.unit_price.toFixed(1)}` : "—"}</td>`
                        : ""
                  }
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>

      ${factoryNote ? `<div class="trade-note-box">🏭 <strong>공장·거점 분류 근거:</strong> ${esc(factoryNote)}</div>` : ""}
      ${note ? `<div class="trade-note-box">ℹ️ ${esc(note)}</div>` : ""}
    `;

    C.renderComboChart($("tradeMainChart"), {
      data: mVis,
      bars: [
        { key: "exp_dlr", label: "수출액", color: "#5b42f3", axis: "left", kind: "usd" },
        ...(isExportOnlyCh ? [] : [{ key: "imp_dlr", label: "수입액", color: "#cbd5e1", axis: "left", kind: "usd" }]),
      ],
      lines: [{ key: "exp_yoy", label: "수출 YoY(%, 우)", color: "#e12d39", axis: "right", kind: "pct" }],
      leftKind: "usd",
      rightKind: "pct",
    });

    if (alignRows.length && $("tradeAlignChart")) {
      if (tradeAlignChartMode === "qoq") {
        const qoqSeries = alignRows.filter((r) => r.exp_qoq !== null && r.exp_qoq !== undefined);
        C.renderComboChart($("tradeAlignChart"), {
          data: qoqSeries,
          bars: [{ key: "exp_qoq", label: "관세청 수출 QoQ(%)", color: "#6898f3", axis: "left", kind: "pct", colorBySign: true }],
          lines: [{ key: "rev_qoq", label: "실제 매출 QoQ(%)", color: "#e12d39", axis: "left", kind: "pct", width: 2.4 }],
          leftKind: "pct",
        });
      } else {
        C.renderComboChart($("tradeAlignChart"), {
          data: alignRows,
          bars: [{ key: "exp_dlr", label: "관세청 분기 수출(USD, 좌)", color: "#93c5fd", axis: "left", kind: "usd" }],
          lines: [{ key: "revenue", label: "실제 분기 매출(원, 우)", color: "#e12d39", axis: "right", kind: "money", width: 2.4 }],
          leftKind: "usd",
          rightKind: "money",
        });
      }
    }

    canvas.querySelectorAll("[data-mchid]").forEach((tr) => {
      tr.addEventListener("click", () => {
        selectedModelChannelId = tr.dataset.mchid;
        renderTradeTab(canvas, comp);
      });
    });

    canvas.querySelectorAll("[data-tamode]").forEach((b) => {
      b.addEventListener("click", () => {
        tradeAlignChartMode = b.dataset.tamode;
        renderTradeTab(canvas, comp);
      });
    });

    $("jumpBestAlignBtn")?.addEventListener("click", () => {
      if (ta.best_scope === "model" && ta.best_channel_id) {
        tradeScope = "model";
        selectedModelChannelId = ta.best_channel_id;
      } else {
        selectedHsCode = ta.best_hs_code;
        tradeScope = ta.best_scope || "national";
        selectedRegionLabel = ta.best_scope === "regional" ? ta.best_region_label || "" : "";
      }
      renderTradeTab(canvas, comp);
    });

    canvas.querySelectorAll("[data-tscope]").forEach((b) => {
      b.addEventListener("click", () => {
        tradeScope = b.dataset.tscope;
        renderTradeTab(canvas, comp);
      });
    });
    canvas.querySelectorAll("[data-hscode]").forEach((b) => {
      b.addEventListener("click", () => {
        selectedHsCode = b.dataset.hscode;
        selectedRegionLabel = "";
        renderTradeTab(canvas, comp);
      });
    });
    canvas.querySelectorAll("[data-reglabel]").forEach((el) => {
      el.addEventListener("click", () => {
        selectedRegionLabel = el.dataset.reglabel;
        renderTradeTab(canvas, comp);
      });
    });
    canvas.querySelectorAll("[data-trm]").forEach((b) => {
      b.addEventListener("click", () => {
        tradeRangeMonths = Number(b.dataset.trm);
        renderTradeTab(canvas, comp);
      });
    });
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
    const showBanner = Boolean(comp._isKrxLite || comp._isOnDemandFull);
    if (!series.length) {
      canvas.innerHTML = `
        ${showBanner ? renderKrxLiteBannerHtml(comp) : ""}
        <div class="b-card"><div class="empty-box">수집된 재무제표 데이터가 없습니다.</div></div>
      `;
      bindKrxBannerActions(comp);
      return;
    }

    const recent5 = series.slice(-5).reverse();
    if (!selectedTablePeriod || !series.some((s) => s.period === selectedTablePeriod)) {
      selectedTablePeriod = recent5[0].period;
    }
    const curPt = series.find((s) => s.period === selectedTablePeriod) || recent5[0];
    const prevPt = curPt.prev || null;
    const latestWithPrev = series.slice().reverse().find((s) => s.prev) || null;

    if (activeSubTab === "waterfall") {
      const wfPt = prevPt ? curPt : latestWithPrev || curPt;
      const wfPrev = wfPt.prev || null;
      canvas.innerHTML = `
        ${showBanner ? renderKrxLiteBannerHtml(comp) : ""}
        <div class="b-card">
          <div class="b-card-head">
            <div class="b-card-title">더 팔았나 비용을 아꼈나 — 영업이익 전년 대비 증감 요인 (${esc(wfPt.fullLabel)})</div>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
              <select id="wfPeriodSelect" class="mini-select">
                ${series
                  .slice()
                  .reverse()
                  .map((s) => `<option value="${esc(s.period)}" ${s.period === wfPt.period ? "selected" : ""}>${esc(s.label)} (${esc(s.period)})${s.prev ? "" : " · 전년없음"}</option>`)
                  .join("")}
              </select>
              ${
                !wfPrev && comp._isKrxLite && aggMode === "ttm"
                  ? `<button type="button" class="primary-sm-btn" id="switchToQForWfBtn">분기 YoY로 보기</button>`
                  : ""
              }
              <button type="button" class="ghost-btn" id="openWfCalcDrawerBtn">계산 과정 보기</button>
            </div>
          </div>
          <div class="svg-chart-box tall" id="wfMainBox"></div>
        </div>
      `;
      bindKrxBannerActions(comp);
      lastWaterfallCalc = C.renderYoYFactorWaterfall($("wfMainBox"), wfPt, wfPrev);
      $("wfPeriodSelect")?.addEventListener("change", (e) => {
        selectedTablePeriod = e.target.value;
        renderFinancialsTab(canvas, comp, series);
      });
      $("switchToQForWfBtn")?.addEventListener("click", () => {
        aggMode = "q";
        selectedTablePeriod = "";
        renderCompanyAnalysisTabs(comp);
      });
      $("openWfCalcDrawerBtn")?.addEventListener("click", openWaterfallCalcDrawer);
      return;
    }

    if (activeSubTab === "bs") {
      const hasCash = series.some((s) => s.cash !== null && s.cash !== undefined);
      const bsRows = hasCash
        ? [
            { label: "자산총계", key: "assets", showYoY: true },
            { label: "부채총계", key: "liabilities", showYoY: true },
            { label: "자본총계", key: "equity", showYoY: true },
            { label: "지배주주자본", key: "equity_ctrl", showYoY: true },
            { label: "현금성자산", key: "cash", showYoY: true },
            { label: "부채비율", key: "debt_ratio", fmt: (v) => fmtPctVal(v, 1) },
            { label: "유동비율", key: "current_ratio", fmt: (v) => fmtPctVal(v, 1) },
          ]
        : [
            { label: "자산총계", key: "assets", showYoY: true },
            { label: "유동자산", key: "current_assets", showYoY: true },
            { label: "부채총계", key: "liabilities", showYoY: true },
            { label: "유동부채", key: "current_liabilities", showYoY: true },
            { label: "자본총계", key: "equity", showYoY: true },
            { label: "이익잉여금", key: "retained_earnings", showYoY: true },
            { label: "부채비율", key: "debt_ratio", fmt: (v) => fmtPctVal(v, 1) },
            { label: "유동비율", key: "current_ratio", fmt: (v) => fmtPctVal(v, 1) },
          ];
      const tableHtml = renderPeriodSummaryTableHtml(recent5, curPt.period, bsRows);
      canvas.innerHTML = `
        ${showBanner ? renderKrxLiteBannerHtml(comp) : ""}
        <div class="b-card">
          <div class="b-card-head">
            <div class="b-card-title">재무상태표 요약 <span class="b-card-unit">(기말 잔액 · OpenDART 공식 · 컬럼 클릭 시 기간 전환)</span></div>
          </div>
          <div class="sheet-scroll">${tableHtml}</div>
        </div>
        <div class="chart-grid-2">
          <div class="b-card">
            <div class="b-card-head"><div class="b-card-title">자산 · 자본 · 부채 추이</div></div>
            <div class="svg-chart-box" id="bsTrendChart"></div>
          </div>
          <div class="b-card">
            <div class="b-card-head"><div class="b-card-title">${hasCash ? "현금성자산 & 부채비율(%)" : "유동자산 · 유동부채 & 유동비율(%)"}</div></div>
            <div class="svg-chart-box" id="bsCashChart"></div>
          </div>
        </div>
      `;
      bindKrxBannerActions(comp);
      C.renderComboChart($("bsTrendChart"), {
        data: series,
        stackedBars: [
          { key: "equity", label: "자본총계", color: "#6898f3" },
          { key: "liabilities", label: "부채총계", color: "#fbbf24" },
        ],
        lines: [{ key: "assets", label: "자산총계", color: "#5b42f3", axis: "left" }],
      });
      if (hasCash) {
        C.renderComboChart($("bsCashChart"), {
          data: series,
          bars: [{ key: "cash", label: "현금성자산", color: "#34d399", axis: "left" }],
          lines: [{ key: "debt_ratio", label: "부채비율(우)", color: "#e12d39", axis: "right", kind: "pct" }],
          leftKind: "money",
          rightKind: "pct",
        });
      } else {
        C.renderComboChart($("bsCashChart"), {
          data: series,
          bars: [
            { key: "current_assets", label: "유동자산", color: "#34d399", axis: "left" },
            { key: "current_liabilities", label: "유동부채", color: "#fbbf24", axis: "left" },
          ],
          lines: [{ key: "current_ratio", label: "유동비율(우)", color: "#5b42f3", axis: "right", kind: "pct" }],
          leftKind: "money",
          rightKind: "pct",
        });
      }
    } else if (activeSubTab === "cf") {
      const hasCf = series.some((s) => s.ocf !== null && s.ocf !== undefined);
      if (!hasCf && comp._isKrxLite) {
        const discUrl = comp.disclosures?.[0]?.url || `https://dart.fss.or.kr/dsab007/main.do`;
        canvas.innerHTML = `
          ${renderKrxLiteBannerHtml(comp)}
          <div class="b-card" style="text-align:center;padding:36px 20px;">
            <h3 style="font-size:15px;font-weight:800;">전 종목 초고속 스냅샷은 손익계산서·재무상태표(OpenDART 다중회사 주요계정) 기준입니다</h3>
            <p style="color:var(--text-muted);margin-top:8px;max-width:560px;margin-left:auto;margin-right:auto;line-height:1.6;">
              현금흐름표(영업CF · CAPEX · FCF)는 OpenDART 공시 원문에서 바로 확인하거나,${!isStaticMode ? " 상단의 <strong>⚡ OpenDART 실시간 정밀조회 (미등록)</strong> 버튼으로 관심기업 등록 없이 즉시 불러올 수 있습니다." : " 관심기업 등록 시 5개년 전체 현금흐름표가 자동 수집됩니다."}
            </p>
            <div style="margin-top:14px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
              <a href="${esc(discUrl)}" target="_blank" rel="noopener noreferrer" class="ghost-btn" style="text-decoration:none;">📄 DART 공시 원문에서 현금흐름표 보기 ↗</a>
              ${!isStaticMode ? `<button type="button" class="primary-sm-btn" id="cfLiveFetchBtn">⚡ 현금흐름표 포함 실시간 조회 (미등록)</button>` : ""}
            </div>
          </div>
        `;
        bindKrxBannerActions(comp);
        $("cfLiveFetchBtn")?.addEventListener("click", () => {
          loadOnDemandFullOpenDart(comp.company.stock_code, comp.company.corp_code, comp.company.name);
        });
        return;
      }

      const tableHtml = renderPeriodSummaryTableHtml(recent5, curPt.period, [
        { label: "영업활동현금흐름", key: "ocf", showYoY: true },
        { label: "자본지출 (CAPEX)", key: "capex", showYoY: true },
        { label: "잉여현금흐름 (FCF)", key: "fcf", showYoY: true },
        { label: "투자활동현금흐름", key: "icf" },
        { label: "재무활동현금흐름", key: "fcf_fin" },
      ]);
      canvas.innerHTML = `
        ${showBanner ? renderKrxLiteBannerHtml(comp) : ""}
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
      bindKrxBannerActions(comp);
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
      const hasEbt = recent5.some((p) => p.ebt !== null && p.ebt !== undefined);
      const isRows = [
        { label: "매출액", key: "revenue", showYoY: true },
        { label: "영업이익", key: "operating_profit", showYoY: true },
        ...(hasEbt ? [{ label: "법인세차감전이익", key: "ebt", showYoY: true }] : []),
        { label: "순이익", key: "net_income", showYoY: true },
      ];
      const tableHtml = renderPeriodSummaryTableHtml(recent5, curPt.period, isRows);
      const wfTargetPt = prevPt ? curPt : latestWithPrev || curPt;
      const wfTargetPrev = wfTargetPt.prev || null;
      canvas.innerHTML = `
        ${showBanner ? renderKrxLiteBannerHtml(comp) : ""}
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
              <div class="b-card-title">전년 대비 영업이익 증감 요인 (${esc(wfTargetPt.label)})</div>
              <button type="button" class="ghost-btn" id="openIsCalcBtn" style="height:24px;font-size:11px;">계산 과정</button>
            </div>
            <div class="svg-chart-box" id="isYoYWfChart"></div>
          </div>
        </div>
      `;
      bindKrxBannerActions(comp);
      C.renderIncomeStructureMiniWaterfall($("isMiniWfBox"), curPt);
      C.renderComboChart($("isRevOpChart"), {
        data: series,
        bars: [
          { key: "revenue", label: "매출액", color: "#93c5fd", axis: "left" },
          { key: "operating_profit", label: "영업이익", color: "#5b42f3", axis: "left", colorBySign: true },
        ],
        lines:
          showStockOverlay && !comp._isKrxLite
            ? [{ key: "closePrice", label: "주가(우)", color: "var(--chart-price)", axis: "right" }]
            : [],
        leftKind: "money",
        rightKind: "won",
      });
      lastWaterfallCalc = C.renderYoYFactorWaterfall($("isYoYWfChart"), wfTargetPt, wfTargetPrev);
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
    const showBanner = Boolean(comp._isKrxLite || comp._isOnDemandFull);
    if (!series.length) {
      canvas.innerHTML = `
        ${showBanner ? renderKrxLiteBannerHtml(comp) : ""}
        <div class="b-card"><div class="empty-box">데이터가 없습니다.</div></div>
      `;
      bindKrxBannerActions(comp);
      return;
    }
    const recent5 = series.slice(-5).reverse();

    if (activeSubTab === "growth") {
      // If TTM has almost no YoY points (e.g. KRX 7-quarter snapshot), fall back or show quarterly YoY seamlessly
      let growthSeries = series;
      let growthNote = "";
      const yoyCount = series.filter((s) => s.rev_yoy !== null && s.rev_yoy !== undefined).length;
      if (aggMode === "ttm" && comp._isKrxLite) {
        const qSer = C.buildFinancialSeries(comp, "q", 5, false);
        const qYoyCount = qSer.filter((s) => s.rev_yoy !== null && s.rev_yoy !== undefined).length;
        if (qYoyCount > yoyCount) {
          growthSeries = qSer.filter((s) => s.prev);
          growthNote = "최근 분기 전년동기대비(YoY) 자동 표시";
        }
      }
      const gRecent5 = growthSeries.slice(-5).reverse();
      const tableHtml = renderPeriodSummaryTableHtml(gRecent5, gRecent5[0]?.period || "", [
        { label: "매출 성장률 (YoY)", key: "rev_yoy", fmt: (v) => fmtPctVal(v, 1, true) },
        { label: "영업이익 성장률 (YoY)", key: "op_yoy", fmt: (v) => fmtPctVal(v, 1, true) },
        { label: "순이익 성장률 (YoY)", key: "ni_yoy", fmt: (v) => fmtPctVal(v, 1, true) },
      ]);
      canvas.innerHTML = `
        ${showBanner ? renderKrxLiteBannerHtml(comp) : ""}
        <div class="b-card">
          <div class="b-card-head">
            <div class="b-card-title">성장성 지표 요약 (전년 동기 대비)${growthNote ? ` <span class="b-card-unit">(${esc(growthNote)})</span>` : ""}</div>
          </div>
          <div class="sheet-scroll">${tableHtml}</div>
        </div>
        <div class="b-card"><div class="b-card-head"><div class="b-card-title">매출 · 영업이익 성장률 추이 (%)</div></div><div class="svg-chart-box tall" id="fundGrowthChart"></div></div>
      `;
      bindKrxBannerActions(comp);
      C.renderComboChart($("fundGrowthChart"), {
        data: growthSeries,
        bars: [{ key: "rev_yoy", label: "매출 성장률(%)", color: "#6898f3", axis: "left", kind: "pct", colorBySign: true }],
        lines: [{ key: "op_yoy", label: "영업이익 성장률(%)", color: "#e12d39", axis: "left", kind: "pct" }],
        leftKind: "pct",
      });
      return;
    }

    if (activeSubTab === "stability") {
      const hasCash = series.some((s) => s.cash !== null && s.cash !== undefined);
      const stabRows = hasCash
        ? [
            { label: "부채비율", key: "debt_ratio", fmt: (v) => fmtPctVal(v, 1) },
            { label: "유동비율", key: "current_ratio", fmt: (v) => fmtPctVal(v, 1) },
            { label: "현금성자산", key: "cash", fmt: fmtTM },
          ]
        : [
            { label: "부채비율", key: "debt_ratio", fmt: (v) => fmtPctVal(v, 1) },
            { label: "유동비율", key: "current_ratio", fmt: (v) => fmtPctVal(v, 1) },
            { label: "유동자산", key: "current_assets", fmt: fmtTM },
            { label: "유동부채", key: "current_liabilities", fmt: fmtTM },
            { label: "이익잉여금", key: "retained_earnings", fmt: fmtTM },
          ];
      const tableHtml = renderPeriodSummaryTableHtml(recent5, recent5[0].period, stabRows);
      canvas.innerHTML = `
        ${showBanner ? renderKrxLiteBannerHtml(comp) : ""}
        <div class="b-card"><div class="b-card-head"><div class="b-card-title">재무 안정성 요약</div></div><div class="sheet-scroll">${tableHtml}</div></div>
        <div class="b-card"><div class="b-card-head"><div class="b-card-title">부채비율 & 유동비율 추이 (%)</div></div><div class="svg-chart-box tall" id="fundStabChart"></div></div>
      `;
      bindKrxBannerActions(comp);
      C.renderComboChart($("fundStabChart"), {
        data: series,
        bars: [{ key: "debt_ratio", label: "부채비율(%)", color: "#fbbf24", axis: "left", kind: "pct" }],
        lines: [{ key: "current_ratio", label: "유동비율(%)", color: "#10b981", axis: "left", kind: "pct" }],
        leftKind: "pct",
      });
      return;
    }

    // Default: Profitability & ROE DuPont
    const hasGpm = series.some((s) => s.gpm !== null && s.gpm !== undefined);
    const tableHtml = renderPeriodSummaryTableHtml(recent5, recent5[0].period, [
      { label: "ROE", key: "roe", fmt: (v) => fmtPctVal(v, 1) },
      { label: "영업이익률", key: "opm", fmt: (v) => fmtPctVal(v, 1) },
      { label: "순이익률", key: "npm", fmt: (v) => fmtPctVal(v, 1) },
      { label: "총자산회전율(배)", key: "dupont_ato", fmt: (v) => (v ? `${v.toFixed(2)}배` : "—") },
      { label: "재무레버리지(배)", key: "dupont_lev", fmt: (v) => (v ? `${v.toFixed(2)}배` : "—") },
    ]);
    canvas.innerHTML = `
      ${showBanner ? renderKrxLiteBannerHtml(comp) : ""}
      <div class="b-card">
        <div class="b-card-head"><div class="b-card-title">수익성 및 듀퐁 분해 요약</div></div>
        <div class="sheet-scroll">${tableHtml}</div>
      </div>
      <div class="b-card">
        <div class="b-card-head"><div class="b-card-title">ROE 듀퐁분석 (ROE = 순이익률 × 총자산회전율 × 재무레버리지)</div></div>
        <div class="svg-chart-box tall" id="fundDupontChart"></div>
      </div>
      <div class="b-card">
        <div class="b-card-head"><div class="b-card-title">이익률 추이 (${hasGpm ? "매출총이익률 · " : ""}영업이익률 · 순이익률)</div></div>
        <div class="svg-chart-box" id="fundMarginChart"></div>
      </div>
    `;
    bindKrxBannerActions(comp);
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
    const marginLines = [
      ...(hasGpm ? [{ key: "gpm", label: "매출총이익률", color: "#eab308", axis: "left", kind: "pct" }] : []),
      { key: "opm", label: "영업이익률", color: "#e12d39", axis: "left", kind: "pct" },
      { key: "npm", label: "순이익률", color: "#10b981", axis: "left", kind: "pct" },
    ];
    C.renderComboChart($("fundMarginChart"), {
      data: series,
      lines: marginLines,
      leftKind: "pct",
    });
  }

  /* ---- TAB 4: 밸류에이션 (PBR / PER / PSR Bands & Per-Share EPS/BPS) ---- */
  function renderValuationTab(canvas, comp, series) {
    if (comp._isKrxLite) {
      canvas.innerHTML = `
        ${renderKrxLiteBannerHtml(comp)}
        <div class="b-card" style="text-align:center;padding:36px 20px;">
          <h3 style="font-size:15px;font-weight:800;">5개년 주가 · PBR / PER / PSR 밴드 분석</h3>
          <p style="color:var(--text-muted);margin-top:6px;line-height:1.6;">
            현재는 OpenDART 공식 재무제표 현황 모드(손익·재무상태·수익성·성장성·안정성)입니다.<br/>
            ${
              !isStaticMode
                ? "관심기업에 등록하지 않아도 상단의 <strong>⚡ OpenDART 실시간 정밀조회 (미등록)</strong>를 누르면 5개년 주봉·발행주식·자사주 기반 밸류에이션 밴드와 현금흐름·공시 30건을 바로 확인할 수 있습니다."
                : "이 기업을 관심기업 목록에 등록하면 5개년 주봉·발행주식·자사주 기반 밸류에이션 밴드와 현금흐름·공시 30건이 자동으로 생성됩니다."
            }
          </p>
        </div>
      `;
      bindKrxBannerActions(comp);
      return;
    }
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
    if (comp._isKrxLite) {
      canvas.innerHTML = `
        ${renderKrxLiteBannerHtml(comp)}
        <div class="b-card" style="text-align:center;padding:36px 20px;">
          <h3 style="font-size:15px;font-weight:800;">주간 주가 · 이동평균 및 배당 · 자사주 상세</h3>
          <p style="color:var(--text-muted);margin-top:6px;line-height:1.6;">
            전 종목 OpenDART 공식 모드에서는 손익계산서·재무상태표·수익성·성장성·안정성 분석을 초고속으로 제공합니다.<br/>
            ${
              !isStaticMode
                ? "관심기업 등록 없이 상단의 <strong>⚡ OpenDART 실시간 정밀조회 (미등록)</strong>를 누르면 주간 주가·배당·자사주 정보까지 즉시 불러옵니다."
                : "관심기업 등록 시 5개년 주간 주가·이동평균·배당·자사주 상세 분석이 함께 제공됩니다."
            }
          </p>
        </div>
      `;
      bindKrxBannerActions(comp);
      return;
    }
    const m = comp.market || {};
    const sh = comp.shares || {};
    const prices = comp.prices || [];

    if (activeSubTab === "dividend") {
      const annualSeries = C.buildFinancialSeries(comp, "y", 6, false);
      const cfDivByYear = {};
      annualSeries.forEach((pt) => {
        if (pt._isFullYear || pt.quarter >= 3) {
          cfDivByYear[pt.year] = pt.dividends_paid;
        }
      });
      const divHist = (comp.dividends || [])
        .slice()
        .sort((a, b) => Number(a.year) - Number(b.year))
        .map((d) => ({
          ...d,
          label: `${d.year}`,
          fullLabel: `${d.year}년 사업연도 (OpenDART 배당에 관한 사항)`,
          cf_paid: cfDivByYear[d.year] ?? null,
        }));
      const latestDiv = divHist.length ? divHist[divHist.length - 1] : null;
      const latestAnnCf = annualSeries.length ? annualSeries[annualSeries.length - 1] : null;
      const kpiDps = m.dps ?? latestDiv?.dps ?? null;
      const kpiYield = m.div_yield ?? latestDiv?.div_yield ?? null;
      const kpiTotalDiv = latestDiv?.cash_dividend_total ?? latestAnnCf?.dividends_paid ?? null;
      const kpiPayout = latestDiv?.payout_ratio ?? null;

      canvas.innerHTML = `
        ${comp._isOnDemandFull ? renderKrxLiteBannerHtml(comp) : ""}
        <div class="pf-kpi-row">
          <div class="pf-kpi-card">
            <div class="pf-kpi-label">최근 주당배당금 (DPS)</div>
            <div class="pf-kpi-val">${kpiDps ? `${Number(kpiDps).toLocaleString("ko-KR")}원` : "—"}</div>
            <div class="pf-kpi-sub">배당수익률 ${kpiYield !== null && kpiYield !== undefined ? `${Number(kpiYield).toFixed(2)}%` : "—"}</div>
          </div>
          <div class="pf-kpi-card">
            <div class="pf-kpi-label">연간 현금배당 총액${latestDiv ? ` (${latestDiv.year})` : ""}</div>
            <div class="pf-kpi-val">${kpiTotalDiv !== null && kpiTotalDiv !== undefined ? fmtM(kpiTotalDiv) : "—"}</div>
            <div class="pf-kpi-sub">현금배당성향 ${kpiPayout !== null && kpiPayout !== undefined ? `${Number(kpiPayout).toFixed(1)}%` : "—"}</div>
          </div>
          <div class="pf-kpi-card">
            <div class="pf-kpi-label">발행주식 총수 (보통주)</div>
            <div class="pf-kpi-val">${sh.issued_shares ? `${sh.issued_shares.toLocaleString("ko-KR")}주` : "—"}</div>
            <div class="pf-kpi-sub">유통주식 ${sh.floating_shares ? `${sh.floating_shares.toLocaleString("ko-KR")}주` : "—"}</div>
          </div>
          <div class="pf-kpi-card">
            <div class="pf-kpi-label">자기주식수 (자사주)</div>
            <div class="pf-kpi-val">${sh.treasury_shares !== undefined ? `${sh.treasury_shares.toLocaleString("ko-KR")}주` : "—"}</div>
            <div class="pf-kpi-sub">자사주 ${sh.treasury_ratio !== undefined ? `${sh.treasury_ratio}%` : "—"}${m.foreign_rate !== null && m.foreign_rate !== undefined ? ` · 외인 ${m.foreign_rate}%` : ""}</div>
          </div>
        </div>
        ${
          divHist.length
            ? `<div class="chart-grid-2">
                <div class="b-card">
                  <div class="b-card-head"><div class="b-card-title">연간 주당배당금 (DPS) & 배당수익률(%) <span class="b-card-unit">OpenDART 공식</span></div></div>
                  <div class="svg-chart-box" id="divDpsChart"></div>
                </div>
                <div class="b-card">
                  <div class="b-card-head"><div class="b-card-title">연간 현금배당 총액 & 배당성향(%) <span class="b-card-unit">사업연도 결산 기준</span></div></div>
                  <div class="svg-chart-box" id="divTotalChart"></div>
                </div>
              </div>
              <div class="b-card">
                <div class="b-card-head"><div class="b-card-title">연간 배당 이력 상세 <span class="b-card-unit">(OpenDART 사업보고서 「배당에 관한 사항」 공식)</span></div></div>
                <div class="sheet-scroll">
                  <table class="period-summary-table">
                    <thead>
                      <tr>
                        <th>구분</th>
                        ${divHist
                          .slice()
                          .reverse()
                          .map((d, i) => `<th class="${i === 0 ? "selected-col" : ""}">${esc(d.year)}년</th>`)
                          .join("")}
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>주당 현금배당금 (보통주)</td>
                        ${divHist
                          .slice()
                          .reverse()
                          .map((d, i) => `<td class="${i === 0 ? "selected-col" : ""}"><strong>${d.dps !== null && d.dps !== undefined ? `${Number(d.dps).toLocaleString("ko-KR")}원` : "—"}</strong></td>`)
                          .join("")}
                      </tr>
                      <tr>
                        <td>연간 현금배당 총액</td>
                        ${divHist
                          .slice()
                          .reverse()
                          .map((d, i) => `<td class="${i === 0 ? "selected-col" : ""}"><strong>${fmtTM(d.cash_dividend_total)}</strong></td>`)
                          .join("")}
                      </tr>
                      <tr>
                        <td>현금배당성향 (%)</td>
                        ${divHist
                          .slice()
                          .reverse()
                          .map((d, i) => `<td class="${i === 0 ? "selected-col" : ""}"><strong>${fmtPctVal(d.payout_ratio, 1)}</strong></td>`)
                          .join("")}
                      </tr>
                      <tr>
                        <td>현금배당수익률 (%)</td>
                        ${divHist
                          .slice()
                          .reverse()
                          .map((d, i) => `<td class="${i === 0 ? "selected-col" : ""}"><strong>${fmtPctVal(d.div_yield, 2)}</strong></td>`)
                          .join("")}
                      </tr>
                      <tr>
                        <td>현금흐름표 실제 배당지급액</td>
                        ${divHist
                          .slice()
                          .reverse()
                          .map((d, i) => `<td class="${i === 0 ? "selected-col" : ""}"><strong>${fmtTM(d.cf_paid)}</strong></td>`)
                          .join("")}
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>`
            : ""
        }
        <div class="b-card">
          <div class="b-card-head"><div class="b-card-title">현금흐름표 현금배당 지급액 vs 잉여현금흐름(FCF) <span class="b-card-unit">(연간 실제 현금유출 기준)</span></div></div>
          <div class="svg-chart-box" id="divPaidChart"></div>
        </div>
      `;
      bindKrxBannerActions(comp);

      if (divHist.length) {
        C.renderComboChart($("divDpsChart"), {
          data: divHist,
          bars: [{ key: "dps", label: "주당배당금(원)", color: "#5b42f3", axis: "left", kind: "won" }],
          lines: [{ key: "div_yield", label: "배당수익률(%, 우)", color: "#e12d39", axis: "right", kind: "pct" }],
          leftKind: "won",
          rightKind: "pct",
        });
        C.renderComboChart($("divTotalChart"), {
          data: divHist,
          bars: [{ key: "cash_dividend_total", label: "연간 현금배당 총액", color: "#6898f3", axis: "left" }],
          lines: [{ key: "payout_ratio", label: "현금배당성향(%, 우)", color: "#10b981", axis: "right", kind: "pct" }],
          leftKind: "money",
          rightKind: "pct",
        });
      }
      C.renderComboChart($("divPaidChart"), {
        data: annualSeries,
        bars: [{ key: "dividends_paid", label: "현금배당금 지급액(CF)", color: "#5b42f3", axis: "left" }],
        lines: [{ key: "fcf", label: "잉여현금흐름(FCF)", color: "#10b981", axis: "left" }],
        leftKind: "money",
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

  function wireInlineKrxPicker(inputEl, dropEl, excludeCodes, onPick) {
    if (!inputEl || !dropEl) return;
    const renderDrop = (rawQ) => {
      const q = rawQ.trim().toLowerCase();
      if (!q) {
        dropEl.classList.add("hidden");
        dropEl.innerHTML = "";
        return;
      }
      const exSet = new Set(excludeCodes || []);
      const hits = krxIndexList
        .filter((it) => !exSet.has(it.sc) && matchesQuery(it.nm, it.sc, it.ch, q))
        .sort((a, b) => (b.rev || 0) - (a.rev || 0))
        .slice(0, 12);
      if (!hits.length) {
        dropEl.innerHTML = `<div style="padding:8px;font-size:11.5px;color:var(--text-muted);">일치하는 상장기업이 없습니다.</div>`;
        dropEl.classList.remove("hidden");
        return;
      }
      dropEl.innerHTML = hits
        .map(
          (it) => `
          <button type="button" class="inline-krx-item" data-pickkrx="${esc(it.sc)}">
            <span><strong>${esc(it.nm)}</strong> <span style="color:var(--text-muted);font-size:11px;">${esc(it.sc)} · ${esc(it.mk)}</span></span>
            <span style="font-size:11px;color:var(--accent);font-weight:700;">+ 추가</span>
          </button>
        `
        )
        .join("");
      dropEl.classList.remove("hidden");
      dropEl.querySelectorAll("[data-pickkrx]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const picked = btn.dataset.pickkrx;
          inputEl.value = "";
          dropEl.classList.add("hidden");
          onPick(picked);
        });
      });
    };
    inputEl.addEventListener("input", (e) => renderDrop(e.target.value));
    inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        dropEl.querySelector("[data-pickkrx]")?.click();
      } else if (e.key === "Escape") {
        dropEl.classList.add("hidden");
      }
    });
    inputEl.addEventListener("blur", () => {
      setTimeout(() => dropEl.classList.add("hidden"), 180);
    });
  }

  function renderCompareTab(canvas, comp) {
    const watchCodes = getOrderedCodes();
    if (!compareCodes.length) {
      compareCodes = [comp.company.stock_code, ...watchCodes.filter((c) => c !== comp.company.stock_code).slice(0, 2)];
    }
    if (!compareCodes.includes(comp.company.stock_code)) {
      compareCodes = [comp.company.stock_code, ...compareCodes.slice(0, 4)];
    }
    // Ensure any non-watchlist companies in compareCodes have their KRX detail shard loaded
    compareCodes.forEach((cd) => {
      if (!appData?.companies?.[cd] && !krxDetailCache[cd] && krxIndexMap[cd]) {
        ensureKrxDetailLoaded(cd, true);
      }
    });
    const pillCodes = Array.from(new Set([...compareCodes, ...watchCodes])).filter((c) => hasAnyCompany(c));
    const meta = COMPARE_METRICS.find((m) => m.key === compareMetric) || COMPARE_METRICS[0];

    canvas.innerHTML = `
      ${comp._isKrxLite || comp._isOnDemandFull ? renderKrxLiteBannerHtml(comp) : ""}
      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">비교 지표 및 기업 선택 <span class="b-card-unit">(관심기업 외 전 종목 검색 추가 가능)</span></div>
        </div>
        <div class="chip-check-list" id="cmpMetricPills">
          ${COMPARE_METRICS.map(
            (m) =>
              `<button type="button" class="pill-toggle ${m.key === compareMetric ? "active" : ""}" data-cmpmetric="${m.key}">${esc(m.label)}</button>`
          ).join("")}
        </div>
        <div style="margin-top:10px;" class="chip-check-list" id="cmpStockPills">
          ${pillCodes
            .map((code) => {
              const nm = getCompany(code)?.company?.name || code;
              const on = compareCodes.includes(code);
              return `<button type="button" class="pill-toggle ${on ? "active" : ""}" data-cmpcode="${esc(code)}">${on ? "✓ " : "+ "}${esc(nm)}</button>`;
            })
            .join("")}
        </div>
        ${
          krxIndexList.length
            ? `<div class="inline-krx-picker">
                <input type="text" id="cmpAddKrxInput" class="mini-search-input" style="width:100%;" placeholder="+ 코스피·코스닥 전 종목 비교 추가 (예: 삼성전자, SK하이닉스)" autocomplete="off" />
                <div id="cmpAddKrxDrop" class="inline-krx-dropdown hidden"></div>
              </div>`
            : ""
        }
      </div>

      <div class="b-card">
        <div class="b-card-head">
          <div class="b-card-title">기업 간 ${esc(meta.label)} 비교</div>
          <div class="chart-legend" id="cmpLegend"></div>
        </div>
        <div class="svg-chart-box tall" id="cmpChartBox"></div>
      </div>
    `;
    bindKrxBannerActions(comp);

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
          if (!appData?.companies?.[cd] && !krxDetailCache[cd]) ensureKrxDetailLoaded(cd, true);
        }
        renderCompareTab(canvas, comp);
      });
    });
    wireInlineKrxPicker($("cmpAddKrxInput"), $("cmpAddKrxDrop"), compareCodes, (picked) => {
      if (!compareCodes.includes(picked)) compareCodes.push(picked);
      if (!appData?.companies?.[picked] && !krxDetailCache[picked]) {
        ensureKrxDetailLoaded(picked, true);
      }
      renderCompareTab(canvas, comp);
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
    document.querySelectorAll("#watchScopeGroup .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.wscope === watchScope);
    });
    document.querySelectorAll("#watchBasisGroup .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.wbasis === watchBasis);
    });

    const isAllScope = watchScope === "all";
    $("watchBasisGroup").classList.toggle("hidden", isAllScope);
    $("watchMarketFilter").classList.toggle("hidden", !isAllScope);
    $("watchSearchInput").classList.toggle("hidden", !isAllScope);
    $("watchPaginationBar").classList.toggle("hidden", !isAllScope);
    $("watchTradeAuditSection")?.classList.toggle("hidden", isAllScope);

    if (isAllScope) {
      renderAllKrxScreener();
      return;
    }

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

    renderWatchTradeAuditSheet();
  }

  function renderWatchTradeAuditSheet() {
    const box = $("watchTradeAuditSection");
    if (!box) return;
    const codes = getOrderedCodes();
    const fmtPctCell = (v) => {
      if (v === null || v === undefined || Number.isNaN(v)) return `<span class="val-flat">—</span>`;
      const arrow = v > 0 ? "▲" : v < 0 ? "▼" : "";
      return `<span class="${chgClass(v)}" style="font-weight:700;">${arrow} ${Math.abs(v).toFixed(1)}%</span>`;
    };

    const auditRows = codes.map((code) => {
      const comp = getCompany(code);
      const sp = comp?.sector_profile || {};
      const ta = comp?.trade_audit || {};
      const ep = ta.export_profile || sp.export_profile || {};
      const ls = ta.leading_signal || null;
      const reg = ta.regression || null;
      const isOk = ta.status === "ok";
      const statusBadge =
        ta.status === "ok"
          ? `<span class="align-badge align-badge-high">✓ ${ta.channel_count ? `${ta.channel_count}채널` : "정상"} (${ta.months_count || 24}M)</span>`
          : ta.status === "non_trade"
            ? `<span class="align-badge align-badge-ref">비대상</span>`
            : `<span class="align-badge align-badge-ref">점검필요</span>`;

      return `
        <tr data-auditcode="${esc(code)}" data-audiths="${esc(ta.best_hs_code || "")}" data-auditscope="${esc(ta.best_scope || "national")}" data-auditreg="${esc(ta.best_region_label || "")}" data-auditch="${esc(ta.best_channel_id || "")}" style="cursor:pointer;">
          <td class="col-left" style="font-weight:700;">
            ${esc(comp.company.name)} <span style="font-size:11px;color:var(--text-muted);font-weight:500;">${esc(code)}</span>
          </td>
          <td class="col-left">${esc(sp.industry_label || comp.company.sector || "—")}</td>
          <td class="col-left">
            <span style="font-weight:700;">${esc(fmtExportShareText(ep))}</span>
            ${ep.is_high_export ? ` <span class="feed-badge cat-trade">고수출</span>` : ""}
          </td>
          <td>${statusBadge}</td>
          <td class="col-left">
            ${
              isOk
                ? `<div><strong>${esc(ta.best_region_label || "전국")}</strong></div>
                   <div style="font-size:10.5px;color:var(--text-muted);">HS ${esc(ta.best_hs_code)}${ta.channel_count ? ` · 총 ${ta.channel_count}개 세부 채널 분해` : ""}</div>`
                : `<span style="font-size:11.5px;color:var(--text-muted);">${esc(ep.export_type_label || "—")}</span>`
            }
          </td>
          <td>
            <div style="font-weight:700;" class="${ta.qoq_corr_r >= 0.45 ? "val-up" : ""}">
              ${ta.qoq_corr_r !== null && ta.qoq_corr_r !== undefined ? Number(ta.qoq_corr_r).toFixed(3) : "—"}
            </div>
            ${
              ta.qoq_r2 !== null && ta.qoq_r2 !== undefined
                ? `<div style="font-size:10px;color:${ta.qoq_corr_r > 0 && ta.qoq_r2 >= 0.2 ? "var(--accent)" : "var(--text-muted)"};font-weight:700;">R² ${Number(ta.qoq_r2).toFixed(2)}</div>`
                : ""
            }
          </td>
          <td>
            <div style="font-weight:700;" class="${ta.pearson_r >= 0.5 ? "val-up" : ""}">
              ${ta.pearson_r !== null && ta.pearson_r !== undefined ? Number(ta.pearson_r).toFixed(3) : "—"}
            </div>
            ${
              ta.r2 !== null && ta.r2 !== undefined
                ? `<div style="font-size:10px;color:${ta.pearson_r > 0 && ta.r2 >= 0.2 ? "var(--accent)" : "var(--text-muted)"};font-weight:700;">R² ${Number(ta.r2).toFixed(2)}</div>`
                : reg
                  ? `<div style="font-size:10px;color:var(--accent);font-weight:700;">R² ${Number(reg.r2).toFixed(2)}</div>`
                  : ""
            }
          </td>
          <td>${ta.qoq_total ? `<strong>${ta.qoq_match_count}/${ta.qoq_total}</strong> (${Number(ta.qoq_match_pct).toFixed(0)}%)` : "—"}</td>
          <td>${isOk ? renderAlignGradeBadge(ta.grade, null) : "—"}</td>
          <td>${fmtPctCell(ta.rec12_exp_yoy)}</td>
          <td>
            ${
              ls && ls.exp_qoq !== null && ls.exp_qoq !== undefined
                ? `<div>${fmtPctCell(ls.exp_qoq)} <span style="font-size:10.5px;color:var(--text-muted);">(${esc(ls.months_label)})</span></div>
                   ${reg && reg.est_rev_eok ? `<div style="font-size:10.5px;color:var(--accent);font-weight:700;">회귀 추정 ${Number(reg.est_rev_eok).toLocaleString("ko-KR")}억</div>` : ""}`
                : "—"
            }
          </td>
        </tr>
      `;
    });

    box.innerHTML = `
      <div class="b-card-head" style="padding:12px 14px;border-bottom:1px solid var(--border-soft);margin-bottom:0;">
        <div>
          <div class="b-card-title">🌐 관심기업 수출입동향 세부 분해 점검 & 분기 매출 QoQ 정합성 시트</div>
          <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">
            기업별 공장·고객사·수출국 단위로 쪼갠 세부 채널 분해 상태, 직전분기 대비(QoQ) 상관계수·방향 일치율 및 미공시 분기 선행 시그널을 점검합니다. (행 클릭 시 세부 분해 탭 이동)
          </div>
        </div>
      </div>
      <div class="sheet-scroll">
        <table class="screener-table">
          <thead>
            <tr>
              <th class="col-left">기업명</th>
              <th class="col-left">업종</th>
              <th class="col-left">DART 수출 비중</th>
              <th>분해 · 수집</th>
              <th class="col-left">최적 분해 모델 · 기준</th>
              <th>QoQ 상관(r)</th>
              <th>레벨 상관(r)</th>
              <th>QoQ 방향 일치</th>
              <th>QoQ 정합성</th>
              <th>12M 수출 YoY</th>
              <th>미공시 분기 선행 (QoQ)</th>
            </tr>
          </thead>
          <tbody>
            ${auditRows.join("")}
          </tbody>
        </table>
      </div>
    `;

    box.querySelectorAll("[data-auditcode]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const cd = tr.dataset.auditcode;
        activeTab = "trade";
        selectedHsCode = tr.dataset.audiths || "";
        tradeScope = tr.dataset.auditscope || "model";
        selectedModelChannelId = tr.dataset.auditch || "";
        selectedRegionLabel = tr.dataset.auditscope === "regional" ? tr.dataset.auditreg || "" : "";
        selectCompany(cd, true);
      });
    });
  }

  function renderAllKrxScreener() {
    if (!krxIndexList.length) {
      $("watchlistThead").innerHTML = "";
      $("watchlistTbody").innerHTML = `<tr><td colspan="12" class="empty-box">OpenDART 전 종목 인덱스를 불러오는 중입니다…</td></tr>`;
      return;
    }

    const cols = [
      { key: "rank", label: "#", left: true, nosort: true },
      { key: "nm", label: "기업명", left: true },
      { key: "mk", label: "시장", left: true },
      { key: "pr", label: "현재가" },
      { key: "cp", label: "등락률" },
      { key: "mc", label: "시가총액" },
      { key: "rev", label: "매출액(TTM)" },
      { key: "op", label: "영업이익" },
      { key: "ni", label: "순이익" },
      { key: "opm", label: "영업이익률" },
      { key: "roe", label: "ROE" },
      { key: "eq", label: "자본총계" },
      { key: "dr", label: "부채비율" },
      { key: "ry", label: "매출 성장률" },
      { key: "oy", label: "영익 성장률" },
      { key: "lp", label: "최근결산" },
    ];

    let filtered = krxIndexList.filter((it) => {
      if (watchMarket !== "ALL" && it.mk !== watchMarket) return false;
      return matchesQuery(it.nm, it.sc, it.ch, watchSearchQuery);
    });

    const sk = watchAllSort.key;
    const dir = watchAllSort.dir === "asc" ? 1 : -1;
    filtered.sort((a, b) => {
      if (sk === "nm" || sk === "mk" || sk === "lp") {
        return String(a[sk] || "").localeCompare(String(b[sk] || ""), "ko") * dir;
      }
      const va = a[sk] ?? -Infinity;
      const vb = b[sk] ?? -Infinity;
      return (va - vb) * dir;
    });

    const pageSize = 100;
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    if (watchPage > totalPages) watchPage = totalPages;
    const startIdx = (watchPage - 1) * pageSize;
    const pageRows = filtered.slice(startIdx, startIdx + pageSize);

    $("watchlistThead").innerHTML = `
      <tr>
        ${cols
          .map((c) => {
            const arrow = c.key === sk ? (watchAllSort.dir === "asc" ? " ↑" : " ↓") : "";
            return `<th class="${c.left ? "col-left" : ""}" ${c.nosort ? "" : `data-wasort="${c.key}"`}>${c.label}${arrow}</th>`;
          })
          .join("")}
      </tr>
    `;

    $("watchlistTbody").innerHTML = pageRows
      .map(
        (r, i) => `
        <tr data-warow="${esc(r.sc)}">
          <td class="col-left" style="color:var(--text-muted);">${startIdx + i + 1}</td>
          <td class="col-left">
            <div style="display:inline-flex;align-items:center;gap:6px;font-weight:700;">
              <span>${esc(r.nm)}</span>
              <span style="font-size:11px;color:var(--text-muted);font-weight:500;">${esc(r.sc)}</span>
              ${appData?.companies?.[r.sc] ? `<span class="feed-badge cat-report">⭐ 관심</span>` : ""}
            </div>
          </td>
          <td class="col-left"><span class="kpi-strip-badge">${esc(r.mk)}</span></td>
          <td style="font-weight:700;">${r.pr !== null && r.pr !== undefined ? `${Number(r.pr).toLocaleString("ko-KR")}원` : "—"}</td>
          <td>${fmtChgBadge(r.cp)}</td>
          <td style="font-weight:600;">${fmtTM(r.mc)}</td>
          <td style="font-weight:700;">${fmtTM(r.rev)}</td>
          <td class="${chgClass(r.op)}" style="font-weight:700;">${fmtTM(r.op)}</td>
          <td class="${chgClass(r.ni)}">${fmtTM(r.ni)}</td>
          <td>${fmtPctVal(r.opm, 1)}</td>
          <td class="${chgClass(r.roe)}" style="font-weight:700;">${fmtPctVal(r.roe, 1)}</td>
          <td>${fmtTM(r.eq)}</td>
          <td>${fmtPctVal(r.dr, 1)}</td>
          <td class="${chgClass(r.ry)}">${fmtPctVal(r.ry, 1, true)}</td>
          <td class="${chgClass(r.oy)}">${fmtPctVal(r.oy, 1, true)}</td>
          <td style="color:var(--text-muted);">${esc(r.lp || "—")}</td>
        </tr>
      `
      )
      .join("");

    $("watchPaginationBar").innerHTML = `
      <span>OpenDART 공식 재무제표 기준 · 검색 결과 <strong>${filtered.length.toLocaleString("ko-KR")}</strong>개 (${startIdx + 1}~${Math.min(startIdx + pageSize, filtered.length)})</span>
      <div style="display:flex;gap:6px;align-items:center;">
        <button type="button" class="ghost-btn" id="watchPrevPage" ${watchPage <= 1 ? "disabled" : ""}>◀ 이전</button>
        <span style="font-weight:700;">${watchPage} / ${totalPages}</span>
        <button type="button" class="ghost-btn" id="watchNextPage" ${watchPage >= totalPages ? "disabled" : ""}>다음 ▶</button>
      </div>
    `;

    $("watchlistThead").querySelectorAll("[data-wasort]").forEach((th) => {
      th.addEventListener("click", () => {
        const k = th.dataset.wasort;
        if (watchAllSort.key === k) watchAllSort.dir = watchAllSort.dir === "desc" ? "asc" : "desc";
        else {
          watchAllSort.key = k;
          watchAllSort.dir = "desc";
        }
        watchPage = 1;
        renderAllKrxScreener();
      });
    });

    $("watchlistTbody").querySelectorAll("[data-warow]").forEach((tr) => {
      tr.addEventListener("click", () => selectCompany(tr.dataset.warow, true));
    });
    $("watchPrevPage")?.addEventListener("click", () => {
      if (watchPage > 1) {
        watchPage -= 1;
        renderAllKrxScreener();
      }
    });
    $("watchNextPage")?.addEventListener("click", () => {
      if (watchPage < totalPages) {
        watchPage += 1;
        renderAllKrxScreener();
      }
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
      if (globalInsightFilter === "report_company") {
        all = all.filter((it) => it.type === "report" && it.subType === "company");
      } else if (globalInsightFilter === "report_industry") {
        all = all.filter((it) => it.type === "report" && it.subType === "industry");
      } else {
        all = all.filter((it) => it.type === globalInsightFilter);
      }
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
    const watchCodes = getOrderedCodes();
    if (!toolsCompany || !hasAnyCompany(toolsCompany)) {
      toolsCompany = (selectedCode && hasAnyCompany(selectedCode) ? selectedCode : watchCodes[0]) || "";
    }
    if (!toolsCompareCodes.length) toolsCompareCodes = watchCodes.slice(0, 3);
    if (toolsCompany && !appData?.companies?.[toolsCompany] && !krxDetailCache[toolsCompany] && krxIndexMap[toolsCompany]) {
      ensureKrxDetailLoaded(toolsCompany, true);
    }
    toolsCompareCodes.forEach((cd) => {
      if (!appData?.companies?.[cd] && !krxDetailCache[cd] && krxIndexMap[cd]) {
        ensureKrxDetailLoaded(cd, true);
      }
    });

    const singlePool = Array.from(new Set([toolsCompany, ...openTabs, ...watchCodes])).filter((c) => hasAnyCompany(c));
    const comparePool = Array.from(new Set([...toolsCompareCodes, ...openTabs, ...watchCodes])).filter((c) => hasAnyCompany(c));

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
            <select id="toolsCompSelect" class="modal-input" style="margin-bottom:8px;">
              ${singlePool.map((c) => `<option value="${esc(c)}" ${c === toolsCompany ? "selected" : ""}>${esc(getCompany(c)?.company?.name || c)} (${esc(c)})</option>`).join("")}
            </select>
            ${
              krxIndexList.length
                ? `<div class="inline-krx-picker" style="margin-top:0;margin-bottom:14px;max-width:none;">
                    <input type="text" id="toolsSingleKrxInput" class="mini-search-input" style="width:100%;" placeholder="전 종목 검색하여 차트 열기 (예: 삼성전자, 005930)" autocomplete="off" />
                    <div id="toolsSingleKrxDrop" class="inline-krx-dropdown hidden"></div>
                  </div>`
                : ""
            }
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
              ${comparePool
                .map((c) => {
                  const on = toolsCompareCodes.includes(c);
                  return `<button type="button" class="pill-toggle ${on ? "active" : ""}" data-tccode="${esc(c)}">${on ? "✓ " : "+ "}${esc(getCompany(c)?.company?.name || c)}</button>`;
                })
                .join("")}
            </div>
            ${
              krxIndexList.length
                ? `<div class="inline-krx-picker" style="max-width:none;">
                    <input type="text" id="toolsMultiKrxInput" class="mini-search-input" style="width:100%;" placeholder="+ 전 종목 비교 추가 (예: 삼성전자, SK하이닉스)" autocomplete="off" />
                    <div id="toolsMultiKrxDrop" class="inline-krx-dropdown hidden"></div>
                  </div>`
                : ""
            }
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
    wireInlineKrxPicker($("toolsSingleKrxInput"), $("toolsSingleKrxDrop"), [], (picked) => {
      toolsCompany = picked;
      if (!appData?.companies?.[picked] && !krxDetailCache[picked]) ensureKrxDetailLoaded(picked, true);
      renderToolsView();
    });
    wireInlineKrxPicker($("toolsMultiKrxInput"), $("toolsMultiKrxDrop"), toolsCompareCodes, (picked) => {
      if (!toolsCompareCodes.includes(picked)) toolsCompareCodes.push(picked);
      if (!appData?.companies?.[picked] && !krxDetailCache[picked]) ensureKrxDetailLoaded(picked, true);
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
          if (!appData?.companies?.[cd] && !krxDetailCache[cd]) ensureKrxDetailLoaded(cd, true);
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
    const watchSet = new Set(getOrderedCodes());

    // 1. Watchlist matches first
    const watchMatches = getOrderedCodes()
      .map((c) => getCompany(c))
      .filter((comp) => matchesQuery(comp.company.name, comp.company.stock_code, toChosung(comp.company.name), ql));

    // 2. All-KRX OpenDART 2,580+ matches (name, 6-digit code, or Korean chosung)
    let krxMatches = [];
    if (krxIndexList.length) {
      krxMatches = krxIndexList
        .filter((it) => !watchSet.has(it.sc) && matchesQuery(it.nm, it.sc, it.ch, ql))
        .map((it) => {
          const nml = it.nm.toLowerCase();
          const rank =
            !ql
              ? 1
              : nml === ql || it.sc === ql
                ? 0
                : nml.startsWith(ql) || it.sc.startsWith(ql) || (isChosungOnly(ql) && it.ch.startsWith(ql))
                  ? 1
                  : 2;
          return { rank, it };
        })
        .sort((a, b) => a.rank - b.rank || (b.it.mc || b.it.rev || 0) - (a.it.mc || a.it.rev || 0))
        .slice(0, 35)
        .map((x) => x.it);
    }

    const fmtSearchPrice = (pr, cp) => {
      if (pr === null || pr === undefined) return "";
      const arrow = cp !== null && cp !== undefined ? (cp > 0 ? "▲" : cp < 0 ? "▼" : "") : "";
      const cpHtml =
        cp !== null && cp !== undefined
          ? `<span class="${chgClass(cp)}" style="font-size:11px;font-weight:700;margin-left:5px;">${arrow}${Math.abs(Number(cp)).toFixed(2)}%</span>`
          : "";
      return `<span style="font-variant-numeric:tabular-nums;white-space:nowrap;"><strong>${Number(pr).toLocaleString("ko-KR")}원</strong>${cpHtml}</span>`;
    };

    let html = watchMatches
      .map((comp) => {
        const prHtml = fmtSearchPrice(comp.market?.close, comp.market?.change_pct);
        return `
        <button type="button" class="search-row-btn" data-jumpcode="${esc(comp.company.stock_code)}">
          <div>
            <strong>${esc(comp.company.name)}</strong>
            <span style="font-size:11.5px;color:var(--text-muted);margin-left:6px;">${esc(comp.company.stock_code)}</span>
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            ${prHtml}
            <span class="feed-badge cat-report">⭐ 관심기업</span>
          </div>
        </button>
      `;
      })
      .join("");

    html += krxMatches
      .map((it) => {
        const prHtml = fmtSearchPrice(it.pr, it.cp);
        return `
        <button type="button" class="search-row-btn" data-jumpcode="${esc(it.sc)}">
          <div>
            <strong>${esc(it.nm)}</strong>
            <span style="font-size:11.5px;color:var(--text-muted);margin-left:6px;">${esc(it.sc)} · ${esc(it.mk)}</span>
            <span style="font-size:11px;color:var(--text-sec);margin-left:8px;">
              ${it.mc ? `시총 ${fmtM(it.mc)} · ` : ""}매출 ${fmtM(it.rev)} · 영익 ${fmtM(it.op)}${it.roe !== null && it.roe !== undefined ? ` · ROE ${it.roe}%` : ""}
            </span>
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            ${prHtml}
            <span class="feed-badge cat-disclosure">DART 현황 →</span>
          </div>
        </button>
      `;
      })
      .join("");

    box.innerHTML = html || `<div class="empty-box">일치하는 코스피·코스닥 상장기업이 없습니다.</div>`;
    box.querySelectorAll("[data-jumpcode]").forEach((b) => {
      b.addEventListener("click", () => {
        closeAllModals();
        selectCompany(b.dataset.jumpcode, true);
      });
    });

    // In local server mode, also query OpenDART CORPCODE.xml for companies not yet in the KRX snapshot
    if (!isStaticMode && ql.length >= 2 && watchMatches.length + krxMatches.length < 5) {
      const seen = new Set([...watchMatches.map((c) => c.company.stock_code), ...krxMatches.map((it) => it.sc)]);
      try {
        const resp = await fetch(`/api/search?q=${encodeURIComponent(query.trim())}`);
        if (!resp.ok || $("globalSearchInput")?.value.trim().toLowerCase() !== ql) return;
        const json = await resp.json();
        const extras = (json.items || []).filter((it) => it.stock_code && !seen.has(it.stock_code));
        if (!extras.length) return;
        const extraHtml = extras
          .map(
            (it) => `
            <button type="button" class="search-row-btn" data-ondemand-code="${esc(it.stock_code)}" data-ondemand-cc="${esc(it.corp_code || "")}" data-ondemand-nm="${esc(it.name || "")}">
              <div>
                <strong>${esc(it.name)}</strong>
                <span style="font-size:11.5px;color:var(--text-muted);margin-left:6px;">${esc(it.stock_code)} · OpenDART 실시간</span>
              </div>
              <span class="feed-badge cat-disclosure">⚡ 실시간 DART 조회 →</span>
            </button>
          `
          )
          .join("");
        if (!html) box.innerHTML = extraHtml;
        else box.insertAdjacentHTML("beforeend", extraHtml);
        box.querySelectorAll("[data-ondemand-code]").forEach((b) => {
          b.addEventListener("click", () => {
            closeAllModals();
            openNonWatchlistOnDemand(b.dataset.ondemandCode, b.dataset.ondemandCc, b.dataset.ondemandNm);
          });
        });
      } catch {
        // ignore fallback search errors
      }
    }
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
    const fields = comp._isKrxLite
      ? [
          ["회사명", comp.company.name],
          ["종목코드 / 시장", `${comp.company.stock_code} · ${m.market_name || p.market || "—"}`],
          ["DART 고유번호", comp.company.corp_code || "—"],
          ["최근 정기보고서", p.latest_report || comp.disclosures?.[0]?.title || "—"],
          ["보고서 제출일", p.rcept_dt || comp.disclosures?.[0]?.date || "—"],
          [
            "DART 전자공시",
            comp.disclosures?.[0]?.url
              ? `<a href="${esc(comp.disclosures[0].url)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);">최근 공시 원문 열기 ↗</a>`
              : "—",
            true,
          ],
        ]
      : [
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
    document.querySelectorAll("#feedReportSubFilter .sub-chip").forEach((b) => {
      b.addEventListener("click", () => {
        reportSubFilter = b.dataset.rsub;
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
    document.querySelectorAll("#watchScopeGroup .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        watchScope = b.dataset.wscope;
        watchPage = 1;
        renderShellChrome();
        renderWatchlistView();
      });
    });
    $("watchMarketFilter").addEventListener("change", (e) => {
      watchMarket = e.target.value;
      watchPage = 1;
      renderWatchlistView();
    });
    $("watchSearchInput").addEventListener("input", (e) => {
      watchSearchQuery = e.target.value;
      watchPage = 1;
      renderWatchlistView();
    });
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
    $("rightMarketSelect").addEventListener("change", (e) => {
      rightAllMarket = e.target.value;
      rightAllLimit = 80;
      renderRightDock();
    });
    $("rightAllSortSelect").addEventListener("change", (e) => {
      rightAllSort = e.target.value;
      rightAllLimit = 80;
      renderRightDock();
    });
    $("rightAllFilterInput").addEventListener("input", (e) => {
      rightAllFilter = e.target.value;
      rightAllLimit = 80;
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
    loadKrxIndex();

    if (!isStaticMode) {
      startHeartbeat();
      if (appData.refresh_in_progress) pollRefreshStatus();
    }
  }

  applySettingsToDom();
  initEvents();
  boot(false);
})();
