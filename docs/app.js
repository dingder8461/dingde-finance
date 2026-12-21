(function () {
  'use strict';

  const DEFAULT_CFG = window.DONATION_CONFIG || {};
  const LS_API_URL = 'donation_report_gas_api_url';
  const LS_API_TOKEN = 'donation_report_gas_api_token';
  const LS_EXCLUDE_INTERNAL = 'donation_report_exclude_internal';

  const state = {
    apiUrl: (localStorage.getItem(LS_API_URL) || DEFAULT_CFG.GAS_API_URL || '').trim(),
    apiToken: (localStorage.getItem(LS_API_TOKEN) || DEFAULT_CFG.API_TOKEN || '').trim(),
    isDemo: false,
    loading: false,
    updatedAt: '',
    sheetName: '表單回應 1',
    rawRows: [],
    rows: [],

    // 全域控制
    activeTab: 'overview', // 'overview' | 'monthly' | 'list'
    excludeInternal: readSavedBool(LS_EXCLUDE_INTERNAL, DEFAULT_CFG.DEFAULT_EXCLUDE_INTERNAL !== false),
    datePreset: 'all', // 'all' | '30d' | '3m' | '1y' | 'ytd' | 'manual' | 'lastn'
    startDate: '',
    endDate: '',
    nValue: 1,
    periodUnit: 'year', // 'day' | 'week' | 'calendar_week' | 'month' | 'year'

    // 分頁 1：支出細項
    expenseView: 'table', // 'table' | 'pivot'
    expenseSearch: '',
    expenseTag: 'ALL',

    // 分頁 2：月報表
    monthlyRespectDate: false,

    // 分頁 3：完整明細
    listSearch: '',
    listType: 'all', // 'all' | 'income' | 'expense' | 'loan' | 'internal'
    listStatus: 'all', // 'all' | 'confirmed' | 'unconfirmed' | 'has_receipt' | 'has_cert'
    listSort: 'date_desc',
    listPageSize: 50,
    listPage: 1,
    listMonthDrill: '' // 'YYYY-MM' from clicking a row in Monthly tab
  };

  const charts = {
    overviewTrend: null,
    expenseByName: null,
    monthlySummary: null,
    monthlyFlow: null
  };

  let toastTimer = null;

  /* =========================================================
   * 工具函式
   * ========================================================= */
  function readSavedBool(key, fallback) {
    const val = localStorage.getItem(key);
    if (val === null) return fallback;
    return val === 'true';
  }

  function esc(str) {
    return String(str === undefined || str === null ? '' : str).replace(/[&<>"']/g, (m) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[m]));
  }

  function fmtNum(n) {
    const v = Number(n) || 0;
    return Math.round(v).toLocaleString('zh-TW');
  }

  function fmtMoney(n) {
    const v = Math.round(Number(n) || 0);
    return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('zh-TW');
  }

  function fmtDateISO(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function parseNumber(val) {
    if (typeof val === 'number' && !isNaN(val)) return val;
    const s = String(val || '').replace(/NT\$|\$|,|，|\s|元/gi, '').trim();
    if (!s) return 0;
    const n = Number(s);
    return isNaN(n) ? 0 : n;
  }

  function showToast(msg, ms) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), ms || 2600);
  }

  /* =========================================================
   * 資料正規化與分類邏輯
   * ========================================================= */
  function detectInternalTransfer(note, type) {
    const n = String(note || '').trim();
    const t = String(type || '').trim();
    // 符合：備註以「內」開頭（如 內、內:xxx、內：xxx、內轉xxx、內 xxx）或包含「內轉」
    return /^內(?:[:：\s轉\-—(（]|$)/.test(n) || n.includes('內轉') || t.includes('內轉');
  }

  function detectExpenseTag(note, isInternal) {
    if (isInternal) return '內轉';
    const n = String(note || '').trim();
    if (/^息(?:[:：\s]|$)/.test(n) || n.includes('利息')) return '利息';
    if (/^區(?:[:：\s]|$)/.test(n)) return '區務/工程';
    return '一般支出';
  }

  function isAnonymousName(name) {
    const s = String(name || '').trim();
    if (!s) return false;
    return s === '匿名' || /[-－—–]\s*[暱匿]/.test(s);
  }

  function maskAnonymousName(name) {
    const s = String(name || '').trim();
    if (!s) return '';
    return isAnonymousName(s) ? '匿名' : s;
  }

  function isTruthyConfirmed(val) {
    const s = String(val || '').trim().toLowerCase();
    if (!s) return false;
    return !['否', '未確認', '未收', '無', 'false', '0', 'no', 'n', '-'].includes(s);
  }

  function normalizeRow(raw, idx) {
    const timestamp = String(raw.timestamp || '').trim();
    let date = String(raw.date || '').trim();
    let month = String(raw.month || '').trim();

    if (!date && timestamp) {
      const m = timestamp.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
      if (m) {
        date = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
      }
    }
    if (!month && date) {
      month = date.slice(0, 7);
    }

    const isAnonymous = isAnonymousName(raw.name);
    const name = isAnonymous ? '匿名' : String(raw.name || '').trim();
    const filler = String(raw.filler || '').trim();
    const note = isAnonymous ? '' : String(raw.note || '').trim();
    const confirmed = String(raw.confirmed || '').trim();
    const loanFlag = String(raw.loanFlag || '').trim();
    const type = String(raw.type || '').trim();
    const receipt = String(raw.receipt || '').trim();
    const receiptUrl = String(raw.receiptUrl || '').trim();
    const certificate = String(raw.certificate || '').trim();
    const certificateUrl = String(raw.certificateUrl || '').trim();

    const rawAmount = parseNumber(raw.amount);
    let loan = parseNumber(raw.loan);
    const loanFlagNorm = loanFlag.toLowerCase();
    const isLoanFlagTrue =
      loanFlag === '是' ||
      loanFlag.includes('借款') ||
      ['true', 'yes', 'y', 'v', '✓', '✔', '☑'].includes(loanFlagNorm);

    let income = 0;
    let expense = 0;

    if (isLoanFlagTrue || type.includes('借款')) {
      // 「借款金」欄為「是」（或收支為借款）：將該筆金額歸入借款總額，不計入一般捐款收入
      if (loan === 0) {
        loan = type.includes('支出') || type.includes('還款') ? -Math.abs(rawAmount) : Math.abs(rawAmount);
      }
    } else if (type.includes('支出') || type === '出' || type.includes('付')) {
      expense = Math.abs(rawAmount);
    } else if (type.includes('收入') || type.includes('捐') || type === '入') {
      income = Math.abs(rawAmount);
    } else if (type.includes('還款')) {
      expense = Math.abs(rawAmount);
    } else {
      // 若「收入/支出」留空：正數預設視為收入、負數視為支出
      if (rawAmount > 0) income = rawAmount;
      else if (rawAmount < 0) expense = Math.abs(rawAmount);
    }

    const isInternal = detectInternalTransfer(note, type);
    const expenseTag = expense > 0 ? detectExpenseTag(note, isInternal) : '';

    return {
      rowNumber: raw.rowNumber || idx + 2,
      timestamp,
      date,
      month,
      sortKey: timestamp || date || '',
      name,
      amount: rawAmount,
      income,
      expense,
      loan,
      loanFlag,
      filler,
      note,
      confirmed,
      isConfirmed: isTruthyConfirmed(confirmed),
      type,
      receipt,
      receiptUrl,
      certificate,
      certificateUrl,
      isInternal,
      expenseTag
    };
  }

  /* =========================================================
   * 日期範圍計算
   * ========================================================= */
  function getActiveDateBounds() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const endToday = fmtDateISO(today);

    if (state.datePreset === 'all') {
      return { start: '', end: '', label: '全部期間' };
    }

    if (state.datePreset === '30d') {
      const s = new Date(today);
      s.setDate(s.getDate() - 29);
      const start = fmtDateISO(s);
      return { start, end: endToday, label: `近 30 天（${start} ~ ${endToday}）` };
    }

    if (state.datePreset === '3m') {
      const s = new Date(today);
      s.setMonth(s.getMonth() - 3);
      const start = fmtDateISO(s);
      return { start, end: endToday, label: `近 3 個月（${start} ~ ${endToday}）` };
    }

    if (state.datePreset === '1y') {
      const s = new Date(today);
      s.setFullYear(s.getFullYear() - 1);
      const start = fmtDateISO(s);
      return { start, end: endToday, label: `近 1 年（${start} ~ ${endToday}）` };
    }

    if (state.datePreset === 'ytd') {
      const start = `${today.getFullYear()}-01-01`;
      return { start, end: endToday, label: `今年（${start} ~ ${endToday}）` };
    }

    if (state.datePreset === 'manual') {
      const start = state.startDate || '';
      const end = state.endDate || '';
      if (!start && !end) return { start: '', end: '', label: '自訂日期（未限定）' };
      return {
        start,
        end,
        label: `自訂：${start || '最早'} ~ ${end || '最新'}`
      };
    }

    // lastn（相容 Looker Studio Mode=LastN, NValue, PeriodUnit）
    const n = Math.max(1, parseInt(state.nValue, 10) || 1);
    const s = new Date(today);
    const unitLabels = { day: '天', week: '周', calendar_week: '日曆周', month: '月', year: '年' };

    if (state.periodUnit === 'day') {
      s.setDate(s.getDate() - (n - 1));
    } else if (state.periodUnit === 'week') {
      s.setDate(s.getDate() - (n * 7 - 1));
    } else if (state.periodUnit === 'calendar_week') {
      const dow = (today.getDay() + 6) % 7; // Monday = 0
      s.setDate(today.getDate() - dow - (n - 1) * 7);
    } else if (state.periodUnit === 'month') {
      s.setMonth(s.getMonth() - n);
    } else {
      s.setFullYear(s.getFullYear() - n);
    }

    const start = fmtDateISO(s);
    return {
      start,
      end: endToday,
      label: `最近 ${n} ${unitLabels[state.periodUnit] || '年'}（${start} ~ ${endToday}）`
    };
  }

  function filterByDate(rows, bounds) {
    if (!bounds.start && !bounds.end) return rows;
    return rows.filter((r) => {
      if (!r.date) return false;
      if (bounds.start && r.date < bounds.start) return false;
      if (bounds.end && r.date > bounds.end) return false;
      return true;
    });
  }

  function applyInternalFilter(rows) {
    if (!state.excludeInternal) return rows;
    return rows.filter((r) => !r.isInternal);
  }

  function summarizeRows(rows) {
    let loan = 0;
    let income = 0;
    let expense = 0;
    let loanCount = 0;
    let incomeCount = 0;
    let expenseCount = 0;

    for (const r of rows) {
      if (r.loan !== 0) {
        loan += r.loan;
        loanCount++;
      }
      if (r.income !== 0) {
        income += r.income;
        incomeCount++;
      }
      if (r.expense !== 0) {
        expense += r.expense;
        expenseCount++;
      }
    }

    const balance = income - expense;
    const balanceWithLoan = balance + loan;
    return {
      count: rows.length,
      loan,
      income,
      expense,
      balance,
      balanceWithLoan,
      loanCount,
      incomeCount,
      expenseCount
    };
  }

  /* =========================================================
   * 資料載入（GAS API + 預覽範例模式）
   * ========================================================= */
  async function loadData(forceRefresh) {
    const $badge = document.getElementById('source-badge');
    const $updated = document.getElementById('updated-at');
    const $demoBanner = document.getElementById('demo-banner');
    const $errorBanner = document.getElementById('error-banner');
    $errorBanner.classList.add('hidden');

    if (!state.apiUrl) {
      state.isDemo = true;
      state.rawRows = getDemoRows();
      state.rows = state.rawRows.map(normalizeRow);
      state.sheetName = '表單回應 1（範例）';
      state.updatedAt = new Date().toLocaleString('zh-TW', { hour12: false });

      $badge.textContent = '預覽範例模式';
      $badge.className = 'status-pill status-demo';
      $updated.textContent = `載入時間：${state.updatedAt}`;
      $demoBanner.classList.remove('hidden');
      renderAll();
      return;
    }

    state.isDemo = false;
    state.loading = true;
    $demoBanner.classList.add('hidden');
    $badge.textContent = '同步中...';
    $badge.className = 'status-pill status-demo';

    try {
      const qs = new URLSearchParams();
      qs.set('action', 'donation_report');
      if (forceRefresh) qs.set('refresh', '1');
      if (state.apiToken) qs.set('token', state.apiToken);
      qs.set('_t', String(Date.now()));

      const url = state.apiUrl + (state.apiUrl.includes('?') ? '&' : '?') + qs.toString();
      const res = await fetch(url, { method: 'GET', redirect: 'follow' });
      if (!res.ok) throw new Error(`伺服器回應錯誤（HTTP ${res.status}）`);

      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch (_) {
        throw new Error('回傳內容不是 JSON，請確認 GAS 部署權限設為「所有人」且網址為 /exec。');
      }

      if (!json.ok) {
        throw new Error(json.error || '讀取試算表失敗');
      }

      state.rawRows = Array.isArray(json.rows) ? json.rows : [];
      state.rows = state.rawRows.map(normalizeRow);
      state.sheetName = json.sheetName || '表單回應 1';
      state.updatedAt = json.updatedAt || new Date().toLocaleString('zh-TW', { hour12: false });

      $badge.textContent = `已連線：${state.sheetName}`;
      $badge.className = 'status-pill status-live';
      $updated.textContent = `最後更新：${state.updatedAt}${json.fromCache ? '（快取）' : ''}`;

      renderAll();
      if (forceRefresh) showToast(`已同步最新資料（共 ${state.rows.length} 筆）`);
    } catch (err) {
      $badge.textContent = '連線失敗';
      $badge.className = 'status-pill status-error';
      document.getElementById('error-text').textContent = `無法載入資料：${err.message || err}`;
      $errorBanner.classList.remove('hidden');
      if (state.rows.length === 0) {
        renderAll();
      }
    } finally {
      state.loading = false;
    }
  }

  /* =========================================================
   * 總渲染入口
   * ========================================================= */
  function renderAll() {
    const bounds = getActiveDateBounds();
    document.getElementById('active-range-label').textContent = bounds.label;

    const dateScopedAll = filterByDate(state.rows, bounds);
    const activeRows = applyInternalFilter(dateScopedAll);
    const internalRowsInScope = dateScopedAll.filter((r) => r.isInternal);

    renderInternalSummary(internalRowsInScope);
    document.getElementById('tab-list-count').textContent = String(activeRows.length);

    renderOverview(activeRows);
    renderMonthly();
    renderList(dateScopedAll, activeRows);
  }

  function renderInternalSummary(internalRows) {
    const $el = document.getElementById('internal-summary');
    if (internalRows.length === 0) {
      $el.innerHTML = `<span class="internal-pill none">此期間無內轉紀錄</span>`;
      return;
    }

    const s = summarizeRows(internalRows);
    const parts = [];
    if (s.income > 0) parts.push(`收入 ${fmtMoney(s.income)}`);
    if (s.expense > 0) parts.push(`支出 ${fmtMoney(s.expense)}`);
    if (s.loan > 0) parts.push(`借款 ${fmtMoney(s.loan)}`);
    const detail = parts.length ? `（${parts.join('、')}）` : '';

    if (state.excludeInternal) {
      $el.innerHTML = `
        <span class="internal-pill excluded">已排除 ${internalRows.length} 筆內轉${esc(detail)}</span>
        <button type="button" class="link-btn" id="btn-inspect-internal">檢視內轉明細</button>
      `;
    } else {
      $el.innerHTML = `
        <span class="internal-pill included">⚠ 目前計入 ${internalRows.length} 筆內轉${esc(detail)}，總額可能偏高</span>
        <button type="button" class="link-btn" id="btn-inspect-internal">檢視內轉明細</button>
      `;
    }

    const btn = document.getElementById('btn-inspect-internal');
    if (btn) {
      btn.onclick = () => {
        state.listType = 'internal';
        state.listMonthDrill = '';
        state.listPage = 1;
        document.getElementById('list-type-filter').value = 'internal';
        switchTab('list');
      };
    }
  }

  /* =========================================================
   * 分頁 1：總表和支出細項
   * ========================================================= */
  function renderOverview(activeRows) {
    const sum = summarizeRows(activeRows);

    setKpi('kpi-loan', sum.loan, `${sum.loanCount} 筆借款`);
    setKpi('kpi-income', sum.income, `${sum.incomeCount} 筆收入`);
    setKpi('kpi-expense', sum.expense, `${sum.expenseCount} 筆支出`);
    setKpi('kpi-balance', sum.balance, '收入 − 支出', true);
    setKpi('kpi-balance-loan', sum.balanceWithLoan, '餘額 ＋ 借款總額', true);

    const expenses = activeRows
      .filter((r) => r.expense > 0)
      .sort((a, b) => b.sortKey.localeCompare(a.sortKey));

    renderExpenseTags(expenses);
    const filteredExpenses = filterExpenses(expenses);
    renderExpenseTable(filteredExpenses);
    renderExpensePivot(filteredExpenses);
    renderOverviewCharts(activeRows, filteredExpenses);
  }

  function setKpi(id, val, sub, markNegative) {
    const el = document.getElementById(id);
    el.textContent = fmtNum(val);
    el.classList.toggle('negative', Boolean(markNegative && val < 0));
    const subEl = document.getElementById(id + '-sub');
    if (subEl) subEl.textContent = sub;
  }

  function renderExpenseTags(expenses) {
    const $bar = document.getElementById('expense-tag-bar');
    const tagMap = new Map();
    let totalAll = 0;

    for (const r of expenses) {
      totalAll += r.expense;
      const cur = tagMap.get(r.expenseTag) || { count: 0, sum: 0 };
      cur.count++;
      cur.sum += r.expense;
      tagMap.set(r.expenseTag, cur);
    }

    const tags = ['ALL', ...Array.from(tagMap.keys())];
    if (state.expenseTag !== 'ALL' && !tagMap.has(state.expenseTag)) {
      state.expenseTag = 'ALL';
    }

    $bar.innerHTML = tags
      .map((tag) => {
        const active = state.expenseTag === tag ? 'active' : '';
        if (tag === 'ALL') {
          return `<button type="button" class="tag-chip ${active}" data-exp-tag="ALL">
            <span>全部支出 (${expenses.length})</span>
            <span class="tag-amt">${fmtMoney(totalAll)}</span>
          </button>`;
        }
        const info = tagMap.get(tag);
        return `<button type="button" class="tag-chip ${active}" data-exp-tag="${esc(tag)}">
          <span>${esc(tag)} (${info.count})</span>
          <span class="tag-amt">${fmtMoney(info.sum)}</span>
        </button>`;
      })
      .join('');

    $bar.querySelectorAll('[data-exp-tag]').forEach((btn) => {
      btn.onclick = () => {
        state.expenseTag = btn.dataset.expTag;
        renderAll();
      };
    });
  }

  function filterExpenses(expenses) {
    const q = state.expenseSearch.trim().toLowerCase();
    return expenses.filter((r) => {
      if (state.expenseTag !== 'ALL' && r.expenseTag !== state.expenseTag) return false;
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.note.toLowerCase().includes(q) ||
        r.filler.toLowerCase().includes(q) ||
        r.timestamp.toLowerCase().includes(q)
      );
    });
  }

  function tagBadgeHtml(tag) {
    if (tag === '內轉') return `<span class="badge badge-internal">內轉</span>`;
    if (tag === '利息') return `<span class="badge badge-tag-interest">利息</span>`;
    if (tag === '區務/工程') return `<span class="badge badge-tag-district">區務/工程</span>`;
    return `<span class="badge badge-tag-other">${esc(tag || '一般支出')}</span>`;
  }

  function renderDocCell(text, url, fallbackLabel) {
    const cleanUrl = String(url || '').trim();
    const cleanText = String(text || '').trim();
    if (cleanUrl && /^https?:\/\//i.test(cleanUrl)) {
      const label = cleanText && !/^https?:\/\//i.test(cleanText) ? cleanText : fallbackLabel;
      return `<a href="${esc(cleanUrl)}" target="_blank" rel="noopener noreferrer" class="link-btn">${esc(label)}</a>`;
    }
    return cleanText ? esc(cleanText) : '<span style="color:#CBD5E1">-</span>';
  }

  function renderExpenseTable(expenses) {
    const $tbody = document.getElementById('expense-tbody');
    const $tfoot = document.getElementById('expense-tfoot');

    if (expenses.length === 0) {
      $tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">目前篩選條件下無支出資料</td></tr>`;
      $tfoot.innerHTML = '';
      return;
    }

    let total = 0;
    $tbody.innerHTML = expenses
      .map((r) => {
        total += r.expense;
        const rowCls = r.isInternal ? 'row-internal' : '';
        return `<tr class="${rowCls}">
          <td class="col-date">${esc(r.timestamp || r.date || '-')}</td>
          <td><strong>${esc(r.name || '（未填姓名）')}</strong></td>
          <td>${tagBadgeHtml(r.expenseTag)}</td>
          <td class="col-num num-expense">${fmtNum(r.expense)}</td>
          <td class="col-note">${esc(r.note || '-')}</td>
          <td>${esc(r.filler || '-')}</td>
        </tr>`;
      })
      .join('');

    $tfoot.innerHTML = `<tr>
      <td colspan="3">支出合計（共 ${expenses.length} 筆）</td>
      <td class="col-num num-expense">${fmtNum(total)}</td>
      <td colspan="2"></td>
    </tr>`;
  }

  function renderExpensePivot(expenses) {
    const $table = document.getElementById('expense-pivot-table');
    if (expenses.length === 0) {
      $table.innerHTML = `<tbody><tr><td class="empty-cell">目前篩選條件下無支出資料</td></tr></tbody>`;
      return;
    }

    // 依支出總額排序姓名欄位
    const nameTotals = new Map();
    for (const r of expenses) {
      const k = r.name || '（未填）';
      nameTotals.set(k, (nameTotals.get(k) || 0) + r.expense);
    }
    const names = Array.from(nameTotals.entries())
      .sort((a, b) => b[1] - a[1])
      .map((e) => e[0]);

    let totalExp = 0;
    const thead = `<thead><tr>
      <th class="col-date">時間戳記</th>
      <th class="col-num">支出明細</th>
      <th class="col-note">備註</th>
      ${names.map((n) => `<th class="pivot-col">${esc(n)}</th>`).join('')}
    </tr></thead>`;

    const tbody = `<tbody>${expenses
      .map((r) => {
        totalExp += r.expense;
        const rowName = r.name || '（未填）';
        return `<tr class="${r.isInternal ? 'row-internal' : ''}">
          <td class="col-date">${esc(r.timestamp || r.date || '-')}</td>
          <td class="col-num num-expense">${fmtNum(r.expense)}</td>
          <td class="col-note">${esc(r.note || '-')}</td>
          ${names
            .map((n) =>
              n === rowName
                ? `<td class="pivot-cell"><span class="pivot-hit">1</span></td>`
                : `<td class="pivot-cell" style="color:#CBD5E1">-</td>`
            )
            .join('')}
        </tr>`;
      })
      .join('')}</tbody>`;

    const tfoot = `<tfoot><tr>
      <td>合計（${expenses.length} 筆）</td>
      <td class="col-num num-expense">${fmtNum(totalExp)}</td>
      <td>各姓名小計</td>
      ${names.map((n) => `<td class="pivot-cell col-num">${fmtNum(nameTotals.get(n))}</td>`).join('')}
    </tr></tfoot>`;

    $table.innerHTML = thead + tbody + tfoot;
  }

  function renderOverviewCharts(activeRows, filteredExpenses) {
    if (typeof window.Chart === 'undefined') return;

    // 圖 1：依月份收支趨勢
    const monthMap = buildMonthlyAgg(activeRows);
    const months = Array.from(monthMap.keys()).sort();
    const incomeSeries = months.map((m) => monthMap.get(m).income);
    const expenseSeries = months.map((m) => monthMap.get(m).expense);

    destroyChart('overviewTrend');
    const ctx1 = document.getElementById('chart-overview-trend');
    charts.overviewTrend = new Chart(ctx1, {
      type: 'bar',
      data: {
        labels: months.length ? months : ['無資料'],
        datasets: [
          {
            label: '金額收入',
            data: months.length ? incomeSeries : [0],
            backgroundColor: 'rgba(230, 168, 23, 0.82)',
            borderRadius: 5
          },
          {
            label: '金額支出',
            data: months.length ? expenseSeries : [0],
            backgroundColor: 'rgba(229, 89, 52, 0.82)',
            borderRadius: 5
          }
        ]
      },
      options: baseBarOptions()
    });

    // 圖 2：支出對象前 10 名
    const payeeMap = new Map();
    for (const r of filteredExpenses) {
      const k = r.name || '（未填姓名）';
      payeeMap.set(k, (payeeMap.get(k) || 0) + r.expense);
    }
    const topPayees = Array.from(payeeMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);

    destroyChart('expenseByName');
    const ctx2 = document.getElementById('chart-expense-by-name');
    charts.expenseByName = new Chart(ctx2, {
      type: 'bar',
      data: {
        labels: topPayees.length ? topPayees.map((e) => e[0]) : ['無支出資料'],
        datasets: [
          {
            label: '支出金額',
            data: topPayees.length ? topPayees.map((e) => e[1]) : [0],
            backgroundColor: 'rgba(184, 93, 25, 0.8)',
            borderRadius: 5
          }
        ]
      },
      options: {
        ...baseBarOptions(),
        indexAxis: 'y',
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => ` ${fmtMoney(ctx.parsed.x)}`
            }
          }
        },
        scales: {
          x: {
            ticks: { callback: (v) => fmtCompactAxis(v) },
            grid: { color: '#F0E6D8' }
          },
          y: { grid: { display: false } }
        }
      }
    });
  }

  /* =========================================================
   * 分頁 2：月報表和總表圖示
   * ========================================================= */
  function buildMonthlyAgg(rows) {
    const map = new Map();
    for (const r of rows) {
      const key = r.month || '未註明月份';
      const cur = map.get(key) || { count: 0, income: 0, expense: 0, loan: 0 };
      cur.count++;
      cur.income += r.income;
      cur.expense += r.expense;
      cur.loan += r.loan;
      map.set(key, cur);
    }
    return map;
  }

  function renderMonthly() {
    const bounds = getActiveDateBounds();
    const base = state.monthlyRespectDate ? filterByDate(state.rows, bounds) : state.rows;
    const active = applyInternalFilter(base);
    const map = buildMonthlyAgg(active);
    const months = Array.from(map.keys()).sort();

    const $tbody = document.getElementById('monthly-tbody');
    const $tfoot = document.getElementById('monthly-tfoot');

    if (months.length === 0) {
      $tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">目前無資料</td></tr>`;
      $tfoot.innerHTML = '';
      renderMonthlyCharts([], [], [], [], summarizeRows([]));
      return;
    }

    let totalCount = 0;
    let totalIncome = 0;
    let totalExpense = 0;
    let totalLoan = 0;
    let runningBalance = 0;

    const incArr = [];
    const expArr = [];
    const runArr = [];

    $tbody.innerHTML = months
      .map((m) => {
        const d = map.get(m);
        const netWithLoan = d.income - d.expense + d.loan;
        runningBalance += netWithLoan;

        totalCount += d.count;
        totalIncome += d.income;
        totalExpense += d.expense;
        totalLoan += d.loan;

        incArr.push(d.income);
        expArr.push(d.expense);
        runArr.push(runningBalance);

        return `<tr class="clickable-row" data-drill-month="${esc(m)}" title="點擊檢視 ${esc(m)} 的所有明細">
          <td><strong>${esc(m)}</strong></td>
          <td class="col-num">${fmtNum(d.count)}</td>
          <td class="col-num">${fmtNum(d.income)}</td>
          <td class="col-num ${d.expense > 0 ? 'num-expense' : ''}">${fmtNum(d.expense)}</td>
          <td class="col-num ${d.loan > 0 ? 'num-loan' : ''}">${fmtNum(d.loan)}</td>
          <td class="col-num ${netWithLoan < 0 ? 'num-neg' : 'num-pos'}">${fmtNum(netWithLoan)}</td>
          <td class="col-num ${runningBalance < 0 ? 'num-neg' : ''}">${fmtNum(runningBalance)}</td>
        </tr>`;
      })
      .join('');

    const grandNetWithLoan = totalIncome - totalExpense + totalLoan;
    $tfoot.innerHTML = `<tr>
      <td>總計（${months.length} 個月）</td>
      <td class="col-num">${fmtNum(totalCount)}</td>
      <td class="col-num">${fmtNum(totalIncome)}</td>
      <td class="col-num num-expense">${fmtNum(totalExpense)}</td>
      <td class="col-num num-loan">${fmtNum(totalLoan)}</td>
      <td class="col-num ${grandNetWithLoan < 0 ? 'num-neg' : 'num-pos'}">${fmtNum(grandNetWithLoan)}</td>
      <td class="col-num ${runningBalance < 0 ? 'num-neg' : ''}">${fmtNum(runningBalance)}</td>
    </tr>`;

    $tbody.querySelectorAll('[data-drill-month]').forEach((tr) => {
      tr.onclick = () => {
        const m = tr.dataset.drillMonth;
        if (!m || m === '未註明月份') return;
        state.listMonthDrill = m;
        state.listType = 'all';
        state.listPage = 1;
        document.getElementById('list-type-filter').value = 'all';
        switchTab('list');
      };
    });

    renderMonthlyCharts(months, incArr, expArr, runArr, {
      income: totalIncome,
      expense: totalExpense,
      loan: totalLoan,
      balanceWithLoan: grandNetWithLoan
    });
  }

  function renderMonthlyCharts(months, incArr, expArr, runArr, totals) {
    if (typeof window.Chart === 'undefined') return;

    destroyChart('monthlySummary');
    const ctxSum = document.getElementById('chart-monthly-summary');
    charts.monthlySummary = new Chart(ctxSum, {
      type: 'bar',
      data: {
        labels: ['金額收入', '金額支出', '借款總額', '含借款餘額'],
        datasets: [
          {
            label: '總計金額 (NT$)',
            data: [totals.income, totals.expense, totals.loan, totals.balanceWithLoan],
            backgroundColor: [
              'rgba(230, 168, 23, 0.85)',
              'rgba(229, 89, 52, 0.85)',
              'rgba(214, 104, 122, 0.85)',
              totals.balanceWithLoan >= 0 ? 'rgba(21, 128, 138, 0.85)' : 'rgba(198, 40, 40, 0.85)'
            ],
            borderRadius: 8
          }
        ]
      },
      options: {
        ...baseBarOptions(),
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => ` ${fmtMoney(ctx.parsed.y)}`
            }
          }
        }
      }
    });

    destroyChart('monthlyFlow');
    const ctxFlow = document.getElementById('chart-monthly-flow');
    charts.monthlyFlow = new Chart(ctxFlow, {
      type: 'bar',
      data: {
        labels: months.length ? months : ['無資料'],
        datasets: [
          {
            type: 'bar',
            label: '當月收入',
            data: months.length ? incArr : [0],
            backgroundColor: 'rgba(230, 168, 23, 0.78)',
            borderRadius: 4,
            order: 2
          },
          {
            type: 'bar',
            label: '當月支出',
            data: months.length ? expArr : [0],
            backgroundColor: 'rgba(229, 89, 52, 0.78)',
            borderRadius: 4,
            order: 2
          },
          {
            type: 'line',
            label: '累計含借款餘額',
            data: months.length ? runArr : [0],
            borderColor: '#155A9C',
            backgroundColor: 'rgba(21, 90, 156, 0.12)',
            borderWidth: 2.5,
            pointRadius: 3,
            tension: 0.2,
            order: 1
          }
        ]
      },
      options: baseBarOptions()
    });
  }

  /* =========================================================
   * 分頁 3：資料筆數與每筆完整明細
   * ========================================================= */
  function renderList(dateScopedAll, activeRows) {
    // 筆數摘要卡（點一下可快速篩選）
    const totalCount = activeRows.length;
    const incomeCount = activeRows.filter((r) => r.income > 0).length;
    const expenseCount = activeRows.filter((r) => r.expense > 0).length;
    const loanCount = activeRows.filter((r) => r.loan !== 0).length;
    const internalCount = dateScopedAll.filter((r) => r.isInternal).length;
    const unconfirmedCount = activeRows.filter((r) => r.income > 0 && !r.isConfirmed).length;

    const $strip = document.getElementById('count-strip');
    $strip.innerHTML = `
      <div class="count-card" data-quick-type="all">
        <div class="count-card-label">有效總筆數</div>
        <div class="count-card-num">${fmtNum(totalCount)}</div>
        <div class="count-card-sub">${state.excludeInternal ? '已排除內轉' : '含內轉紀錄'}</div>
      </div>
      <div class="count-card" data-quick-type="income">
        <div class="count-card-label">收入筆數</div>
        <div class="count-card-num" style="color:var(--green)">${fmtNum(incomeCount)}</div>
        <div class="count-card-sub">點擊僅看收入</div>
      </div>
      <div class="count-card" data-quick-type="expense">
        <div class="count-card-label">支出筆數</div>
        <div class="count-card-num" style="color:var(--expense-text)">${fmtNum(expenseCount)}</div>
        <div class="count-card-sub">點擊僅看支出</div>
      </div>
      <div class="count-card" data-quick-type="loan">
        <div class="count-card-label">借款筆數</div>
        <div class="count-card-num" style="color:var(--loan-text)">${fmtNum(loanCount)}</div>
        <div class="count-card-sub">點擊僅看借款</div>
      </div>
      <div class="count-card" data-quick-type="internal">
        <div class="count-card-label">內轉筆數</div>
        <div class="count-card-num" style="color:var(--amber-text)">${fmtNum(internalCount)}</div>
        <div class="count-card-sub">備註含「內」</div>
      </div>
      <div class="count-card" data-quick-status="unconfirmed">
        <div class="count-card-label">未確認收款</div>
        <div class="count-card-num" style="color:var(--primary)">${fmtNum(unconfirmedCount)}</div>
        <div class="count-card-sub">收入尚未勾選確認</div>
      </div>
    `;

    $strip.querySelectorAll('[data-quick-type]').forEach((el) => {
      el.onclick = () => {
        state.listType = el.dataset.quickType;
        state.listStatus = 'all';
        state.listPage = 1;
        document.getElementById('list-type-filter').value = state.listType;
        document.getElementById('list-status-filter').value = 'all';
        renderAll();
      };
    });

    $strip.querySelectorAll('[data-quick-status]').forEach((el) => {
      el.onclick = () => {
        state.listType = 'income';
        state.listStatus = el.dataset.quickStatus;
        state.listPage = 1;
        document.getElementById('list-type-filter').value = 'income';
        document.getElementById('list-status-filter').value = state.listStatus;
        renderAll();
      };
    });

    // 若從月報表點擊某月份下鑽，顯示提示列
    const $monthBar = document.getElementById('list-month-chip-wrap');
    if (state.listMonthDrill) {
      $monthBar.classList.remove('hidden');
      $monthBar.innerHTML = `
        <span>目前限定檢視月份：<strong>${esc(state.listMonthDrill)}</strong></span>
        <button type="button" class="btn btn-sm btn-ghost" id="btn-clear-month-drill">清除月份限定</button>
      `;
      document.getElementById('btn-clear-month-drill').onclick = () => {
        state.listMonthDrill = '';
        state.listPage = 1;
        renderAll();
      };
    } else {
      $monthBar.classList.add('hidden');
      $monthBar.innerHTML = '';
    }

    const filtered = getFilteredListRows(dateScopedAll, activeRows);

    const $subtitle = document.getElementById('list-subtitle');
    $subtitle.textContent = `符合條件共 ${filtered.length} 筆（原始試算表總計 ${state.rows.length} 筆）`;

    // 分頁
    const pageSize = state.listPageSize > 0 ? state.listPageSize : Math.max(1, filtered.length);
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    if (state.listPage > totalPages) state.listPage = totalPages;
    const startIdx = (state.listPage - 1) * pageSize;
    const pageRows = filtered.slice(startIdx, startIdx + pageSize);

    const $tbody = document.getElementById('list-tbody');
    const $tfoot = document.getElementById('list-tfoot');

    if (pageRows.length === 0) {
      $tbody.innerHTML = `<tr><td colspan="11" class="empty-cell">找不到符合條件的資料</td></tr>`;
      $tfoot.innerHTML = '';
    } else {
      $tbody.innerHTML = pageRows
        .map((r, i) => {
          const typeBadges = [];
          if (r.isInternal) {
            typeBadges.push(`<span class="badge badge-internal">內轉</span>`);
          }
          if (r.income > 0) {
            typeBadges.push(`<span class="badge badge-income">${esc(r.type || '收入')}</span>`);
          } else if (r.expense > 0) {
            typeBadges.push(`<span class="badge badge-expense">${esc(r.type || '支出')}</span>`);
          } else if (r.loan !== 0) {
            typeBadges.push(`<span class="badge badge-loan">${esc(r.type || '借款')}</span>`);
          } else if (r.type) {
            typeBadges.push(`<span class="badge badge-muted">${esc(r.type)}</span>`);
          }

          const amtClass = r.loan !== 0 ? 'num-loan' : r.expense > 0 ? 'num-expense' : r.income > 0 ? 'num-pos' : '';
          const amtDisplay = r.amount !== 0 ? fmtNum(r.amount) : '-';
          const loanDisplay = r.loan !== 0
            ? (r.loanFlag && isNaN(Number(r.loanFlag.replace(/,/g, '')))
              ? `<span class="badge badge-loan">${esc(r.loanFlag)}</span>`
              : fmtNum(r.loan))
            : (r.loanFlag ? `<span style="color:#94A3B8">${esc(r.loanFlag)}</span>` : '-');

          return `<tr class="${r.isInternal ? 'row-internal' : ''}">
            <td class="col-idx">${startIdx + i + 1}</td>
            <td class="col-date">${esc(r.timestamp || r.date || '-')}</td>
            <td>${typeBadges.join(' ')}</td>
            <td><strong>${esc(r.name || '-')}</strong></td>
            <td class="col-num ${amtClass}">${amtDisplay}</td>
            <td class="col-num ${r.loan !== 0 ? 'num-loan' : ''}">${loanDisplay}</td>
            <td>${esc(r.filler || '-')}</td>
            <td class="col-note">${esc(r.note || '-')}</td>
            <td>${r.confirmed ? `<span class="badge ${r.isConfirmed ? 'badge-ok' : 'badge-muted'}">${esc(r.confirmed)}</span>` : '<span style="color:#CBD5E1">-</span>'}</td>
            <td>${renderDocCell(r.receipt, r.receiptUrl, '開啟收據')}</td>
            <td>${renderDocCell(r.certificate, r.certificateUrl, '開啟感謝狀')}</td>
          </tr>`;
        })
        .join('');

      const sumAll = summarizeRows(filtered);
      $tfoot.innerHTML = `<tr>
        <td colspan="4">篩選結果合計（共 ${filtered.length} 筆）</td>
        <td class="col-num">收 ${fmtNum(sumAll.income)} / 支 ${fmtNum(sumAll.expense)}</td>
        <td class="col-num num-loan">${fmtNum(sumAll.loan)}</td>
        <td colspan="5">含借款餘額：${fmtMoney(sumAll.balanceWithLoan)}</td>
      </tr>`;
    }

    renderPagination(filtered.length, startIdx, pageRows.length, totalPages);
  }

  function getFilteredListRows(dateScopedAll, activeRows) {
    // 若使用者明確選「僅內轉」，就算全域排除內轉開啟，也要能看見所有內轉明細以便稽核
    let source = state.listType === 'internal'
      ? dateScopedAll.filter((r) => r.isInternal)
      : activeRows;

    if (state.listMonthDrill) {
      // 從月報表點進來時，若上方日期區間沒涵蓋該月，就改從全部資料抓該月（仍尊重內轉開關）
      const monthBase = state.listType === 'internal'
        ? state.rows.filter((r) => r.isInternal)
        : applyInternalFilter(state.rows);
      source = monthBase.filter((r) => r.month === state.listMonthDrill);
    }

    const q = state.listSearch.trim().toLowerCase();

    const filtered = source.filter((r) => {
      if (state.listType === 'income' && !(r.income > 0)) return false;
      if (state.listType === 'expense' && !(r.expense > 0)) return false;
      if (state.listType === 'loan' && !(r.loan !== 0)) return false;

      if (state.listStatus === 'confirmed' && !r.isConfirmed) return false;
      if (state.listStatus === 'unconfirmed' && r.isConfirmed) return false;
      if (state.listStatus === 'has_receipt' && !r.receipt) return false;
      if (state.listStatus === 'has_cert' && !r.certificate) return false;

      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.note.toLowerCase().includes(q) ||
        r.filler.toLowerCase().includes(q) ||
        r.receipt.toLowerCase().includes(q) ||
        r.certificate.toLowerCase().includes(q) ||
        r.confirmed.toLowerCase().includes(q) ||
        r.type.toLowerCase().includes(q) ||
        r.timestamp.toLowerCase().includes(q)
      );
    });

    const sorted = filtered.slice();
    sorted.sort((a, b) => {
      if (state.listSort === 'date_asc') return a.sortKey.localeCompare(b.sortKey);
      if (state.listSort === 'amount_desc') return (Math.abs(b.amount) + Math.abs(b.loan)) - (Math.abs(a.amount) + Math.abs(a.loan));
      if (state.listSort === 'amount_asc') return (Math.abs(a.amount) + Math.abs(a.loan)) - (Math.abs(b.amount) + Math.abs(b.loan));
      return b.sortKey.localeCompare(a.sortKey);
    });

    return sorted;
  }

  function renderPagination(total, startIdx, shownCount, totalPages) {
    const $bar = document.getElementById('list-pagination');
    if (total === 0) {
      $bar.innerHTML = '';
      return;
    }

    const from = startIdx + 1;
    const to = startIdx + shownCount;
    $bar.innerHTML = `
      <span>顯示第 ${from} – ${to} 筆，共 ${total} 筆</span>
      <div class="pagination-btns">
        <button type="button" class="btn btn-sm btn-ghost" id="btn-prev-page" ${state.listPage <= 1 ? 'disabled' : ''}>上一頁</button>
        <span>第 ${state.listPage} / ${totalPages} 頁</span>
        <button type="button" class="btn btn-sm btn-ghost" id="btn-next-page" ${state.listPage >= totalPages ? 'disabled' : ''}>下一頁</button>
      </div>
    `;

    const prev = document.getElementById('btn-prev-page');
    const next = document.getElementById('btn-next-page');
    if (prev) prev.onclick = () => { if (state.listPage > 1) { state.listPage--; renderAll(); } };
    if (next) next.onclick = () => { if (state.listPage < totalPages) { state.listPage++; renderAll(); } };
  }

  /* =========================================================
   * Chart.js 共用設定
   * ========================================================= */
  function destroyChart(key) {
    if (charts[key]) {
      charts[key].destroy();
      charts[key] = null;
    }
  }

  function fmtCompactAxis(v) {
    const n = Number(v) || 0;
    if (Math.abs(n) >= 10000) return `${(n / 10000).toFixed(n % 10000 === 0 ? 0 : 1)}萬`;
    return n.toLocaleString('zh-TW');
  }

  function baseBarOptions() {
    return {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', labels: { boxWidth: 12, font: { size: 12 } } },
        tooltip: {
          callbacks: {
            label: (ctx) => ` ${ctx.dataset.label}：${fmtMoney(ctx.parsed.y)}`
          }
        }
      },
      scales: {
        x: { grid: { display: false } },
        y: {
          ticks: { callback: (v) => fmtCompactAxis(v) },
          grid: { color: '#F0E6D8' }
        }
      }
    };
  }

  /* =========================================================
   * CSV 匯出（含 UTF-8 BOM 避免 Excel 亂碼）
   * ========================================================= */
  function exportCurrentCsv() {
    const bounds = getActiveDateBounds();
    const dateScopedAll = filterByDate(state.rows, bounds);
    const activeRows = applyInternalFilter(dateScopedAll);
    const rows = state.activeTab === 'list' ? getFilteredListRows(dateScopedAll, activeRows) : activeRows;

    if (!rows.length) {
      showToast('目前沒有可匯出的資料');
      return;
    }

    const headers = ['時間戳記', '姓名', '金額', '填表人', '備註', '確認收款', '借款金', '收入/支出', '收據', '感謝狀', '內轉標記'];
    const lines = [headers.join(',')];
    for (const r of rows) {
      const vals = [
        r.timestamp || r.date,
        r.name,
        r.amount,
        r.filler,
        r.note,
        r.confirmed,
        r.loan,
        r.type,
        r.receipt,
        r.certificate,
        r.isInternal ? '內轉' : ''
      ].map((v) => `"${String(v === undefined || v === null ? '' : v).replace(/"/g, '""')}"`);
      lines.push(vals.join(','));
    }

    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `捐款統計_${fmtDateISO(new Date())}${state.excludeInternal ? '_不含內轉' : '_含內轉'}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`已匯出 ${rows.length} 筆資料至 CSV`);
  }

  /* =========================================================
   * 事件綁定與介面互動
   * ========================================================= */
  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === 'panel-' + tab);
    });
    renderAll();
  }

  function updateDateControlsVisibility() {
    document.querySelectorAll('.chip[data-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === state.datePreset);
    });
    document.getElementById('manual-controls').classList.toggle('hidden', state.datePreset !== 'manual');
    document.getElementById('lastn-controls').classList.toggle('hidden', state.datePreset !== 'lastn');
  }

  function openConfigModal() {
    document.getElementById('input-api-url').value = state.apiUrl;
    document.getElementById('input-api-token').value = state.apiToken;
    document.getElementById('config-modal').classList.remove('hidden');
  }

  function closeConfigModal() {
    document.getElementById('config-modal').classList.add('hidden');
  }

  function bindEvents() {
    if (DEFAULT_CFG.REPORT_TITLE) {
      document.getElementById('report-title').textContent = DEFAULT_CFG.REPORT_TITLE;
      document.title = DEFAULT_CFG.REPORT_TITLE;
    }

    // 分頁切換
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.onclick = () => switchTab(btn.dataset.tab);
    });

    // 內轉排除開關
    const $toggleInternal = document.getElementById('toggle-exclude-internal');
    $toggleInternal.checked = state.excludeInternal;
    $toggleInternal.onchange = () => {
      state.excludeInternal = $toggleInternal.checked;
      localStorage.setItem(LS_EXCLUDE_INTERNAL, String(state.excludeInternal));
      state.listPage = 1;
      renderAll();
      showToast(state.excludeInternal ? '已開啟：排除內轉帳目' : '已關閉：總額包含內轉帳目');
    };

    // 日期預設按鈕
    document.querySelectorAll('.chip[data-preset]').forEach((btn) => {
      btn.onclick = () => {
        state.datePreset = btn.dataset.preset;
        state.listMonthDrill = '';
        state.listPage = 1;
        updateDateControlsVisibility();
        renderAll();
      };
    });

    // 自訂日期
    document.getElementById('input-start-date').onchange = (e) => {
      state.startDate = e.target.value;
      state.listPage = 1;
      renderAll();
    };
    document.getElementById('input-end-date').onchange = (e) => {
      state.endDate = e.target.value;
      state.listPage = 1;
      renderAll();
    };

    // LastN 控制
    document.getElementById('input-n-value').oninput = (e) => {
      state.nValue = Math.max(1, parseInt(e.target.value, 10) || 1);
      state.listPage = 1;
      renderAll();
    };
    document.getElementById('select-period-unit').onchange = (e) => {
      state.periodUnit = e.target.value;
      state.listPage = 1;
      renderAll();
    };

    // 重設篩選
    document.getElementById('btn-reset-filters').onclick = () => {
      state.datePreset = 'all';
      state.startDate = '';
      state.endDate = '';
      state.nValue = 1;
      state.periodUnit = 'year';
      state.expenseSearch = '';
      state.expenseTag = 'ALL';
      state.listSearch = '';
      state.listType = 'all';
      state.listStatus = 'all';
      state.listMonthDrill = '';
      state.listPage = 1;

      document.getElementById('input-start-date').value = '';
      document.getElementById('input-end-date').value = '';
      document.getElementById('input-n-value').value = '1';
      document.getElementById('select-period-unit').value = 'year';
      document.getElementById('expense-search').value = '';
      document.getElementById('list-search').value = '';
      document.getElementById('list-type-filter').value = 'all';
      document.getElementById('list-status-filter').value = 'all';

      updateDateControlsVisibility();
      renderAll();
      showToast('已重設所有篩選條件');
    };

    // 分頁 1：支出搜尋與檢視切換
    document.getElementById('expense-search').oninput = (e) => {
      state.expenseSearch = e.target.value;
      renderAll();
    };
    document.querySelectorAll('[data-exp-view]').forEach((btn) => {
      btn.onclick = () => {
        state.expenseView = btn.dataset.expView;
        document.querySelectorAll('[data-exp-view]').forEach((b) => b.classList.toggle('active', b === btn));
        document.getElementById('expense-table-wrap').classList.toggle('hidden', state.expenseView !== 'table');
        document.getElementById('expense-pivot-wrap').classList.toggle('hidden', state.expenseView !== 'pivot');
      };
    });

    // 分頁 2：是否套用日期篩選
    document.getElementById('toggle-monthly-respect-date').onchange = (e) => {
      state.monthlyRespectDate = e.target.checked;
      renderMonthly();
    };

    // 分頁 3：明細篩選
    document.getElementById('list-search').oninput = (e) => {
      state.listSearch = e.target.value;
      state.listPage = 1;
      renderAll();
    };
    document.getElementById('list-type-filter').onchange = (e) => {
      state.listType = e.target.value;
      state.listPage = 1;
      renderAll();
    };
    document.getElementById('list-status-filter').onchange = (e) => {
      state.listStatus = e.target.value;
      state.listPage = 1;
      renderAll();
    };
    document.getElementById('list-sort').onchange = (e) => {
      state.listSort = e.target.value;
      state.listPage = 1;
      renderAll();
    };
    document.getElementById('list-page-size').onchange = (e) => {
      state.listPageSize = parseInt(e.target.value, 10) || 0;
      state.listPage = 1;
      renderAll();
    };

    // 頂部功能鍵
    document.getElementById('btn-refresh').onclick = () => loadData(true);
    document.getElementById('btn-retry').onclick = () => loadData(true);
    document.getElementById('btn-export-csv').onclick = exportCurrentCsv;
    document.getElementById('btn-config').onclick = openConfigModal;
    document.getElementById('btn-demo-config').onclick = openConfigModal;

    // API 設定彈窗
    document.getElementById('btn-close-modal').onclick = closeConfigModal;
    document.getElementById('btn-cancel-modal').onclick = closeConfigModal;
    document.getElementById('config-modal').onclick = (e) => {
      if (e.target.id === 'config-modal') closeConfigModal();
    };
    document.getElementById('btn-use-demo').onclick = () => {
      state.apiUrl = '';
      state.apiToken = '';
      localStorage.removeItem(LS_API_URL);
      localStorage.removeItem(LS_API_TOKEN);
      closeConfigModal();
      loadData(false);
      showToast('已切換為預覽範例資料');
    };
    document.getElementById('btn-save-api').onclick = () => {
      const url = document.getElementById('input-api-url').value.trim();
      const token = document.getElementById('input-api-token').value.trim();
      if (url && !/^https?:\/\//i.test(url)) {
        showToast('請輸入正確的 https:// 開頭網址');
        return;
      }
      state.apiUrl = url;
      state.apiToken = token;
      if (url) localStorage.setItem(LS_API_URL, url);
      else localStorage.removeItem(LS_API_URL);
      if (token) localStorage.setItem(LS_API_TOKEN, token);
      else localStorage.removeItem(LS_API_TOKEN);
      closeConfigModal();
      loadData(true);
    };
  }

  /* =========================================================
   * 內建預覽範例資料（未填 GAS_API_URL 時展示用）
   * ========================================================= */
  function getDemoRows() {
    return [
      { rowNumber: 2, timestamp: '2025-06-10 10:20:00', date: '2025-06-10', month: '2025-06', name: '範例捐款人 A', amount: 1200000, filler: '會計', note: '一次繳清', confirmed: '已確認', loan: 0, type: '收入', receipt: 'R-001', certificate: '已開立' },
      { rowNumber: 3, timestamp: '2025-06-18 14:05:00', date: '2025-06-18', month: '2025-06', name: '借款人甲', amount: 0, filler: '會計', note: '專案借款', confirmed: '已確認', loan: 1100000, type: '借款', receipt: '', certificate: '' },
      { rowNumber: 4, timestamp: '2025-07-12 09:30:00', date: '2025-07-12', month: '2025-07', name: '範例捐款人 B', amount: 664249, filler: '會計', note: '匯款', confirmed: '已確認', loan: 0, type: '收入', receipt: 'R-002', certificate: '已開立' },
      { rowNumber: 5, timestamp: '2025-07-20 16:00:00', date: '2025-07-20', month: '2025-07', name: '借款人乙', amount: 0, filler: '會計', note: '專案借款', confirmed: '已確認', loan: 1000000, type: '借款', receipt: '', certificate: '' },
      { rowNumber: 6, timestamp: '2025-07-25 11:10:00', date: '2025-07-25', month: '2025-07', name: '工程廠商', amount: 1335900, filler: '會計', note: '區:初期工程款', confirmed: '已確認', loan: 0, type: '支出', receipt: '已收據', certificate: '' },
      { rowNumber: 7, timestamp: '2025-12-30 01:43:18', date: '2025-12-30', month: '2025-12', name: '利息支出', amount: 11250, filler: '會計', note: '息:10到12月250萬元1.8%借款利息', confirmed: '已確認', loan: 0, type: '支出', receipt: '', certificate: '' },
      { rowNumber: 8, timestamp: '2026-03-31 22:44:05', date: '2026-03-31', month: '2026-03', name: '黃佳清', amount: 9000, filler: '會計', note: '息:200萬4-6月利息', confirmed: '已確認', loan: 0, type: '支出', receipt: '', certificate: '' },
      { rowNumber: 9, timestamp: '2026-03-31 22:45:10', date: '2026-03-31', month: '2026-03', name: '游俊輝', amount: 2250, filler: '會計', note: '息:50萬4-6月利息', confirmed: '已確認', loan: 0, type: '支出', receipt: '', certificate: '' },
      { rowNumber: 10, timestamp: '2026-04-06 18:10:00', date: '2026-04-06', month: '2026-04', name: '莊經理', amount: 60522, filler: '會計', note: '息:區利息莊經理4-6', confirmed: '已確認', loan: 0, type: '支出', receipt: '', certificate: '' },
      { rowNumber: 11, timestamp: '2026-05-12 20:15:00', date: '2026-05-12', month: '2026-05', name: '黃佳清', amount: 44100, filler: '會計', note: '內:轉帳給佳清', confirmed: '已確認', loan: 0, type: '支出', receipt: '', certificate: '' },
      { rowNumber: 12, timestamp: '2026-05-12 20:16:00', date: '2026-05-12', month: '2026-05', name: '黃佳清', amount: 44100, filler: '會計', note: '內:帳戶入帳（A轉B）', confirmed: '已確認', loan: 0, type: '收入', receipt: '', certificate: '' },
      { rowNumber: 13, timestamp: '2026-06-01 20:00:00', date: '2026-06-01', month: '2026-06', name: '林麗娟', amount: 100000, filler: '會計', note: '區:現金交林麗娟忠義字班會議時', confirmed: '已確認', loan: 0, type: '支出', receipt: '', certificate: '' },
      { rowNumber: 14, timestamp: '2026-06-01 20:30:00', date: '2026-06-01', month: '2026-06', name: '金泰吉工業', amount: 113030, filler: '會計', note: '區:林麗娟要求轉廠商加匯費30元', confirmed: '已確認', loan: 0, type: '支出', receipt: '', certificate: '' },
      { rowNumber: 15, timestamp: '2026-07-06 15:00:00', date: '2026-07-06', month: '2026-07', name: '林麗娟', amount: 1000000, filler: '會計', note: '區:泥作和磁磚工程款', confirmed: '已確認', loan: 0, type: '支出', receipt: '', certificate: '' },
      { rowNumber: 16, timestamp: '2026-08-13 21:00:00', date: '2026-08-13', month: '2026-08', name: '黃佳清', amount: 35000, filler: '會計', note: '內:7月31匯佳清永豐', confirmed: '已確認', loan: 0, type: '支出', receipt: '', certificate: '' },
      { rowNumber: 17, timestamp: '2026-09-08 12:00:00', date: '2026-09-08', month: '2026-09', name: '範例捐款人 C', amount: 85000, filler: '志工', note: '現場現金捐款', confirmed: '', loan: 0, type: '收入', receipt: '', certificate: '' }
    ];
  }

  /* =========================================================
   * 啟動
   * ========================================================= */
  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    updateDateControlsVisibility();
    loadData(false);
  });
})();
