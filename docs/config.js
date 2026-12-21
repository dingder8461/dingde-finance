/**
 * 捐款統計報表 — 前端設定檔
 *
 * 部署完 gas/ReportApi.gs 後，將網頁應用程式網址（.../exec）填入 GAS_API_URL。
 * 若尚未填入，系統會自動以內建範例資料啟動「預覽模式」，您也可以直接在畫面上點選「設定 API」測試。
 */
window.DONATION_CONFIG = {
  REPORT_TITLE: '捐款統計報表',
  REPORT_SUBTITLE: '表單回應 1 即時統計',
  GAS_API_URL: 'https://script.google.com/macros/s/AKfycbyPDGx0vbv1D_P54iYnauf2Uu8zgFYUEvnCj7IVqY5R7Jonpl8jGpqVEy5SZmF1KeQCdQ/exec',
  API_TOKEN: '',
  // 預設開啟「排除內轉（備註含『內』）」，避免 A 轉 B 內轉導致總額重複計算
  DEFAULT_EXCLUDE_INTERNAL: true
};
