/**
 * 捐款統計報表 — 獨立新增用 Apps Script 模組（ReportApi.gs）
 *
 * 【安全整合方式：不覆蓋原本的「程式碼.gs」】
 * 1. 在您原本的 Apps Script（「財務對帳單」）左側「檔案」旁點選「+」→「指令碼」
 * 2. 命名為 ReportApi（產生 ReportApi.gs），貼上本檔案全部內容並儲存
 * 3. 先在原本的「程式碼.gs」按 Ctrl+F 搜尋 "function doGet"：
 *    - 若「沒有」doGet：直接點右上角「部署」→「新增部署作業」→「網頁應用程式」
 *      （執行身分：我、誰可以存取：所有人），複製 /exec 網址填入前端即可。
 *    - 若「已經有」doGet：請刪除本檔最下方的 function doGet(e)，並在原本 doGet(e) 最前面加上：
 *        if (e && e.parameter && e.parameter.action === 'donation_report') {
 *          return dr_handleDonationReportGet_(e);
 *        }
 *
 * 本檔所有常數與函式皆加上 DONATION_REPORT_ / dr_ 前綴，不會與原本程式碼衝突。
 */

const DONATION_REPORT_CFG = {
  DEFAULT_SHEET_NAME: '表單回應 1',
  TZ: 'Asia/Taipei',
  CACHE_TTL_SECONDS: 60,
  CACHE_KEY: 'dr_donation_report_v5',
  HEADER_MAP: {
    timestamp: ['時間戳記', '日期', '時間', 'Timestamp'],
    name: ['姓名', '捐款人', '對象', '名稱'],
    amount: ['金額', '一次繳清 (元整)', '一次繳清(元整)', '捐款金額'],
    filler: ['填表人', '經手人', '登錄人'],
    note: ['備註', '說明', '摘要'],
    confirmed: ['確認收款', '已確認', '收款確認'],
    loan: ['借款金', '借款', '借款金額', '借款總額'],
    type: ['收入/支出', '收支', '類別', '類型'],
    receipt: ['收據', '收據狀態', '收據編號'],
    certificate: ['感謝狀', '感謝狀狀態']
  }
};

/**
 * 若您原本的「程式碼.gs」已經有 function doGet(e)，
 * 請刪除此段 doGet，並在原本的 doGet(e) 裡呼叫 dr_handleDonationReportGet_(e)。
 */
function doGet(e) {
  return dr_handleDonationReportGet_(e);
}

function dr_handleDonationReportGet_(e) {
  const params = (e && e.parameter) || {};
  const action = String(params.action || 'donation_report').trim().toLowerCase();

  try {
    const requiredToken = PropertiesService.getScriptProperties().getProperty('DONATION_API_TOKEN') ||
      PropertiesService.getScriptProperties().getProperty('API_TOKEN');
    if (requiredToken && String(params.token || '').trim() !== requiredToken) {
      return dr_jsonOut_({ ok: false, error: '未授權的存取（token 錯誤）' });
    }

    if (action === 'ping') {
      return dr_jsonOut_({
        ok: true,
        service: 'donation-report-api',
        version: '1.1.0',
        serverTime: Utilities.formatDate(new Date(), DONATION_REPORT_CFG.TZ, 'yyyy-MM-dd HH:mm:ss')
      });
    }

    const forceRefresh = params.refresh === '1' || params.refresh === 'true';
    const payload = dr_getDonationData_(forceRefresh);
    return dr_jsonOut_(payload);
  } catch (err) {
    return dr_jsonOut_({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}

function dr_jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function dr_getSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  const id = String(
    props.getProperty('DONATION_SPREADSHEET_ID') ||
    props.getProperty('SPREADSHEET_ID') ||
    ''
  ).trim();
  if (id) {
    return SpreadsheetApp.openById(id);
  }
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw new Error('找不到試算表：請確認此指令碼綁定於試算表，或在「指令碼屬性」設定 DONATION_SPREADSHEET_ID。');
  }
  return active;
}

function dr_getSheet_(ss) {
  const props = PropertiesService.getScriptProperties();
  const targetName = String(
    props.getProperty('DONATION_SHEET_NAME') ||
    DONATION_REPORT_CFG.DEFAULT_SHEET_NAME
  ).trim();

  let sh = ss.getSheetByName(targetName);
  if (sh) return sh;

  const sheets = ss.getSheets();
  const normTarget = targetName.replace(/\s+/g, '');
  for (let i = 0; i < sheets.length; i++) {
    if (sheets[i].getName().replace(/\s+/g, '') === normTarget) {
      return sheets[i];
    }
  }
  throw new Error(
    '找不到工作表「' + targetName + '」，目前試算表內的工作表有：' +
    sheets.map(function (s) { return s.getName(); }).join('、')
  );
}

function dr_getDonationData_(forceRefresh) {
  const cache = CacheService.getScriptCache();

  if (!forceRefresh) {
    const cached = cache.get(DONATION_REPORT_CFG.CACHE_KEY);
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        parsed.fromCache = true;
        return parsed;
      } catch (_) {}
    }
  }

  const ss = dr_getSpreadsheet_();
  const sh = dr_getSheet_(ss);
  const lastRow = sh.getLastRow();
  const lastCol = sh.getLastColumn();
  const updatedAt = Utilities.formatDate(new Date(), DONATION_REPORT_CFG.TZ, 'yyyy-MM-dd HH:mm:ss');

  if (lastRow < 2 || lastCol < 1) {
    return {
      ok: true,
      spreadsheetName: ss.getName(),
      sheetName: sh.getName(),
      updatedAt: updatedAt,
      fromCache: false,
      totalRawRows: 0,
      headers: [],
      rows: []
    };
  }

  const range = sh.getRange(1, 1, lastRow, lastCol);
  const values = range.getValues();
  const displayValues = range.getDisplayValues();
  const rawHeaders = values[0].map(function (h) { return String(h || '').trim(); });
  const colIdx = dr_resolveColumns_(rawHeaders);

  // 讀取「收據」與「感謝狀」欄位的超連結（支援 Drive 網址或 RichText 超連結）
  const receiptRich = colIdx.receipt >= 0
    ? sh.getRange(2, colIdx.receipt + 1, lastRow - 1, 1).getRichTextValues()
    : null;
  const certRich = colIdx.certificate >= 0
    ? sh.getRange(2, colIdx.certificate + 1, lastRow - 1, 1).getRichTextValues()
    : null;

  const rows = [];
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    const disp = displayValues[r];

    const hasAny = disp.some(function (cell) { return String(cell || '').trim() !== ''; });
    if (!hasAny) continue;

    const rawTs = colIdx.timestamp >= 0 ? row[colIdx.timestamp] : '';
    const dispTs = colIdx.timestamp >= 0 ? disp[colIdx.timestamp] : '';
    const parsedTime = dr_parseTimestamp_(rawTs, dispTs);

    const rawName = dr_getCellText_(disp, colIdx.name);
    const isAnonymous = dr_isAnonymousName_(rawName);
    const name = isAnonymous ? '匿名' : rawName;
    const amount = dr_parseAmount_(
      colIdx.amount >= 0 ? row[colIdx.amount] : '',
      colIdx.amount >= 0 ? disp[colIdx.amount] : ''
    );
    const filler = dr_getCellText_(disp, colIdx.filler);
    const note = isAnonymous ? '' : dr_getCellText_(disp, colIdx.note);
    const confirmed = dr_getCellText_(disp, colIdx.confirmed);
    const loanFlag = dr_getCellText_(disp, colIdx.loan);
    const loan = dr_parseAmount_(
      colIdx.loan >= 0 ? row[colIdx.loan] : '',
      colIdx.loan >= 0 ? disp[colIdx.loan] : ''
    );
    const type = dr_getCellText_(disp, colIdx.type);
    const receipt = dr_getCellText_(disp, colIdx.receipt);
    const certificate = dr_getCellText_(disp, colIdx.certificate);

    const receiptUrl = dr_extractLinkUrl_(receipt, receiptRich ? receiptRich[r - 1][0] : null);
    const certificateUrl = dr_extractLinkUrl_(certificate, certRich ? certRich[r - 1][0] : null);

    if (!parsedTime.timestamp && !name && amount === 0 && loan === 0 && !note) {
      continue;
    }

    rows.push({
      rowNumber: r + 1,
      timestamp: parsedTime.timestamp,
      date: parsedTime.date,
      month: parsedTime.month,
      name: name,
      amount: amount,
      filler: filler,
      note: note,
      confirmed: confirmed,
      loan: loan,
      loanFlag: loanFlag,
      type: type,
      receipt: receipt,
      receiptUrl: receiptUrl,
      certificate: certificate,
      certificateUrl: certificateUrl
    });
  }

  const result = {
    ok: true,
    spreadsheetName: ss.getName(),
    sheetName: sh.getName(),
    updatedAt: updatedAt,
    fromCache: false,
    totalRawRows: rows.length,
    headers: rawHeaders,
    rows: rows
  };

  try {
    const serialized = JSON.stringify(result);
    if (serialized.length < 95000) {
      cache.put(DONATION_REPORT_CFG.CACHE_KEY, serialized, DONATION_REPORT_CFG.CACHE_TTL_SECONDS);
    }
  } catch (_) {}

  return result;
}

function dr_extractLinkUrl_(text, richVal) {
  if (richVal && typeof richVal.getLinkUrl === 'function') {
    const direct = richVal.getLinkUrl();
    if (direct) return direct;
    if (typeof richVal.getRuns === 'function') {
      const runs = richVal.getRuns();
      for (let i = 0; i < runs.length; i++) {
        const u = runs[i].getLinkUrl();
        if (u) return u;
      }
    }
  }
  const m = String(text || '').match(/https?:\/\/[^\s]+/i);
  return m ? m[0] : '';
}

function dr_resolveColumns_(headers) {
  const normalized = headers.map(function (h) {
    return String(h || '').trim().replace(/\s+/g, '');
  });

  const idx = {};
  Object.keys(DONATION_REPORT_CFG.HEADER_MAP).forEach(function (key) {
    idx[key] = -1;
    const aliases = DONATION_REPORT_CFG.HEADER_MAP[key];
    for (let a = 0; a < aliases.length; a++) {
      const target = aliases[a].replace(/\s+/g, '');
      const found = normalized.indexOf(target);
      if (found >= 0) {
        idx[key] = found;
        return;
      }
    }
    for (let a = 0; a < aliases.length; a++) {
      const target = aliases[a].replace(/\s+/g, '');
      for (let i = 0; i < normalized.length; i++) {
        if (normalized[i] && normalized[i].indexOf(target) >= 0) {
          idx[key] = i;
          return;
        }
      }
    }
  });
  return idx;
}

function dr_getCellText_(dispRow, index) {
  if (index < 0 || index >= dispRow.length) return '';
  return String(dispRow[index] || '').trim();
}

function dr_isAnonymousName_(name) {
  const s = String(name || '').trim();
  if (!s) return false;
  // 姓名加上 -暱（相容全形 －暱、-匿、-匿名、前後空白）或本身為「匿名」
  return s === '匿名' || /[-－—–]\s*[暱匿]/.test(s);
}

function dr_maskAnonymousName_(name) {
  const s = String(name || '').trim();
  if (!s) return '';
  return dr_isAnonymousName_(s) ? '匿名' : s;
}

function dr_parseAmount_(rawVal, dispVal) {
  if (typeof rawVal === 'number' && !isNaN(rawVal)) {
    return Math.round(rawVal * 100) / 100;
  }
  const s = String(dispVal || rawVal || '')
    .replace(/NT\$|\$|,|，|\s|元/gi, '')
    .trim();
  if (!s) return 0;
  const n = Number(s);
  return isNaN(n) ? 0 : Math.round(n * 100) / 100;
}

function dr_parseTimestamp_(rawVal, dispVal) {
  let d = null;
  if (rawVal instanceof Date && !isNaN(rawVal.getTime())) {
    d = rawVal;
  } else {
    const text = String(dispVal || rawVal || '').trim();
    if (text) {
      d = dr_parseTaiwanDateString_(text);
    }
  }

  if (!d || isNaN(d.getTime())) {
    return { timestamp: String(dispVal || '').trim(), date: '', month: '' };
  }

  return {
    timestamp: Utilities.formatDate(d, DONATION_REPORT_CFG.TZ, 'yyyy-MM-dd HH:mm:ss'),
    date: Utilities.formatDate(d, DONATION_REPORT_CFG.TZ, 'yyyy-MM-dd'),
    month: Utilities.formatDate(d, DONATION_REPORT_CFG.TZ, 'yyyy-MM')
  };
}

function dr_parseTaiwanDateString_(str) {
  const s = str.trim();
  const isPM = /(下午|晚上|PM)/i.test(s);
  const isAM = /(上午|凌晨|午夜|AM)/i.test(s);
  const isMidnight = /午夜/.test(s);

  const m = s.match(/(\d{4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})日?(?:[^\d]*(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (m) {
    const year = parseInt(m[1], 10);
    const month = parseInt(m[2], 10) - 1;
    const day = parseInt(m[3], 10);
    let hour = m[4] !== undefined ? parseInt(m[4], 10) : 0;
    const min = m[5] !== undefined ? parseInt(m[5], 10) : 0;
    const sec = m[6] !== undefined ? parseInt(m[6], 10) : 0;

    if (isPM && hour < 12) hour += 12;
    if ((isAM || isMidnight) && hour === 12) hour = 0;

    return new Date(year, month, day, hour, min, sec);
  }

  const fallback = new Date(s);
  return isNaN(fallback.getTime()) ? null : fallback;
}
