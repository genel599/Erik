import * as CFG from './config.js';
import { shouldApplyGameRow, isCurrentGameRow } from './online-row-order.js';
import { createSingleFlightGate, shouldCancelLateChallenge } from './challenge-flow.js';
import { formatPositionEval } from './position-evaluation.js';
const { SUPABASE_URL, SUPABASE_ANON_KEY } = CFG;
const AUTH_EMAIL_DOMAIN = CFG.AUTH_EMAIL_DOMAIN || 'satranc.app';

// Service Worker en başta kaydedilir: kütüphane yüklenemese bile önbellek kurulumu başlasın (eskiden dosya sonundaydı ve import hatasında hiç çalışmıyordu).
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').then(reg => reg.update().catch(() => {})).catch(() => {});
  // V30: internet varken önbellekte eksik dosya (taş, Stockfish, kütüphane) kaldıysa Service Worker'a tamamlatır
  const ensureOffline = () => navigator.serviceWorker.ready.then(r => r.active && r.active.postMessage({type: 'ensure'})).catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.type === 'offline-status') { window.__offlineMissing = e.data.missing; if (e.data.missing.length) console.warn('Çevrimdışı için eksik:', e.data.missing); } });
  if (navigator.onLine) ensureOffline();
  addEventListener('online', ensureOffline);
}
// Önce yerel /vendor kopyası, yoksa CDN. İnternet yokken bot modu yerel dosyalarla açılır.
const imp = async (...urls) => { for (const u of urls) { try { return await import(u); } catch {} } return null; };
const CDN = 'https://cdn.jsdelivr.net/npm/';
const chessMod = await imp('./vendor/chess.js', CDN + 'chess.js@1.0.0/+esm');
if (!chessMod) { document.body.innerHTML = '<p style="padding:24px;min-height:100vh;background:#302e2b;font-family:sans-serif;color:#eee">Satranç kütüphanesi yüklenemedi. Bir kez internete bağlanıp sayfayı yenile (veya vendor-indir.sh çalıştır).</p>'; throw new Error('chess.js yok'); }
const {Chess} = chessMod;
const puzzleMod = await import('./puzzles.js');
const variantMod = await import('./variants.js');
const diceMod = await import('./zar-dice.js'); // V80: 3D zar animasyonu ve sesi
const onlineVar = await import('./variant-online.js'); // V79: arkadaş maçlarında çevrimiçi varyantlar
const rectorInsights = await import('./rektor-insights.js');
const lessonExtraMod = await import('./lessons-extra.js');
const narMod = await imp('./rektor-anlatim.js');
const narrator = narMod ? narMod.createNarrator(Chess) : null;   // V28: REKTÖR Türkçe anlatım katmanı (analiz motoru değil)
// Supabase yalnızca çevrimiçiyken CDN'den yüklenir. Çevrimdışıyken ağ isteğinin
// zaman aşımını bekleyip uygulamanın ilk açılışını geciktirmesini önler.
const SUPABASE_CONFIGURED = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
// Supabase yüklenmesi uygulamanın açılışını asla bekletmesin: internet yok / zayıf ("Wi-Fi var ama internet yok") ise kısa sürede vazgeçilir ve
// çevrimdışı modda açılır. Kütüphane sonradan gelirse ve ana ekrandaysan sayfa bir kez yenilenir.
const sbImport = SUPABASE_CONFIGURED ? imp(CDN + '@supabase/supabase-js@2.45.0/+esm') : Promise.resolve(null);
const sbMod = SUPABASE_CONFIGURED ? await Promise.race([sbImport, new Promise(r => setTimeout(() => r(null), navigator.onLine ? 4000 : 1200))]) : null;
if (SUPABASE_CONFIGURED && !sbMod) sbImport.then(m => {
  if (!m || sessionStorage.getItem('sb_late')) return;
  const t = setInterval(() => { if (typeof mode !== 'undefined' && !mode) { clearInterval(t); try { sessionStorage.setItem('sb_late', '1'); } catch {} location.reload(); } }, 1500);
});
const ONLINE_OK = Boolean(sbMod && SUPABASE_CONFIGURED);
const nope = () => { throw new Error('offline'); };
// Çevrimdışı oturum: Supabase'in localStorage'a yazdığı oturumdan kullanıcıyı oku (süresi dolmuş token olsa bile kimlik korunur).
const cachedAuthUser = () => { try { const ref = new URL(SUPABASE_URL).hostname.split('.')[0]; const raw = JSON.parse(localStorage.getItem('sb-' + ref + '-auth-token') || 'null'); return raw?.user || raw?.currentSession?.user || null; } catch { return null; } };
const sb = ONLINE_OK ? sbMod.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  : {auth: {getSession: async () => { const u = cachedAuthUser(); return {data: {session: u ? {user: u} : null}}; }, onAuthStateChange() {}, signOut: async () => {}, signUp: nope, signInWithPassword: nope}, from: nope, rpc: nope, channel: nope, removeChannel: async () => {}};
const $ = s => document.querySelector(s);
function applyTheme(mode = localStorage.getItem('echess_theme') || 'system') {
  if (!['light','dark','system'].includes(mode)) mode='system';
  document.body.dataset.theme=mode;
  document.body.classList.toggle('light-theme',mode==='light');
  localStorage.setItem('echess_theme',mode);
  const meta=document.querySelector('meta[name="theme-color"]'); if(meta) meta.content=mode==='light'?'#f4f4f5':'#0a0a0a';
}
const BOARDS = ['gri','kontrast','kahve','mavi','mor'];
function applyBoard(b = localStorage.getItem('echess_board') || 'gri') {
  if (!BOARDS.includes(b)) b = 'gri';
  document.body.dataset.board = b;
  localStorage.setItem('echess_board', b);
}
applyTheme();
applyBoard();
if (window.matchMedia) { const mq=window.matchMedia('(prefers-color-scheme: light)'); mq.addEventListener?.('change',()=>{if((localStorage.getItem('echess_theme')||'system')==='system') applyTheme('system');}); }
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const SAVE = 'echess_gid';
const PRACTICE_SAVE = 'echess_practice_active_v1';
const practiceKey = m => `echess_practice_${m}_v1`;
const readPractice = m => { try { return JSON.parse(localStorage.getItem(practiceKey(m)) || (JSON.parse(localStorage.getItem(PRACTICE_SAVE)||'null')?.mode===m ? localStorage.getItem(PRACTICE_SAVE) : 'null')); } catch { return null; } };
let restoringPractice = false;
let onlineResumeRow = null;
const SFS = ['./stockfish-19-lite-single.js'];
const PS_FLAT = {"bB":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHN0eWxlPSJjb2xvci1zY2hlbWU6bGlnaHQgb25seSIgd2lkdGg9IjQ1IiBoZWlnaHQ9IjQ1IiB2aWV3Qm94PSIwIDAgNDUgNDUiPgogIDxnIGZpbGw9Im5vbmUiIGZpbGwtcnVsZT0iZXZlbm9kZCIgc3Ryb2tlPSIjMDAwIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMS41Ij4KICAgIDxnIGZpbGw9IiMwMDAiIHN0cm9rZS1saW5lY2FwPSJidXR0Ij4KICAgICAgPHBhdGggZD0iTTkgMzZjMy40LTEgMTAuMS40IDEzLjUtMiAzLjQgMi40IDEwLjEgMSAxMy41IDIgMCAwIDEuNi41IDMgMi0uNyAxLTEuNiAxLTMgLjUtMy40LTEtMTAuMS41LTEzLjUtMS0zLjQgMS41LTEwLjEgMC0xMy41IDEtMS40LjUtMi4zLjUtMy0uNSAxLjQtMiAzLTIgMy0yeiIvPgogICAgICA8cGF0aCBkPSJNMTUgMzJjMi41IDIuNSAxMi41IDIuNSAxNSAwIC41LTEuNSAwLTIgMC0yIDAtMi41LTIuNS00LTIuNS00IDUuNS0xLjUgNi0xMS41LTUtMTUuNS0xMSA0LTEwLjUgMTQtNSAxNS41IDAgMC0yLjUgMS41LTIuNSA0IDAgMC0uNS41IDAgMnoiLz4KICAgICAgPHBhdGggZD0iTTI1IDhhMi41IDIuNSAwIDEgMS01IDAgMi41IDIuNSAwIDEgMSA1IDB6Ii8+CiAgICA8L2c+CiAgICA8IS0tIG9ubHkgY29sbGFyIGxpbmVzLCBubyBjcm9zcyAtLT4KICAgIDxwYXRoIHN0cm9rZT0iI2VjZWNlYyIgc3Ryb2tlLWxpbmVqb2luPSJtaXRlciIgZD0iTTE3LjUgMjZoMTBNMTUgMzBoMTUiLz4KICA8L2c+Cjwvc3ZnPgo=","bK":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHN0eWxlPSJjb2xvci1zY2hlbWU6bGlnaHQgb25seSIgdmlld0JveD0iMCAwIDQ1IDQ1Ij4KICA8ZyBmaWxsPSJub25lIiBmaWxsLXJ1bGU9ImV2ZW5vZGQiIHN0cm9rZT0iIzAwMCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIiBzdHJva2Utd2lkdGg9IjEuNSI+CiAgICA8cGF0aCBmaWxsPSIjMDAwIiBzdHJva2U9IiNmZmYiIHN0cm9rZS1saW5lY2FwPSJidXR0IiBzdHJva2UtbGluZWpvaW49Im1pdGVyIiBkPSJNMjIuNSAyNXM0LjUtNy41IDMtMTAuNWMwIDAtMS0yLjUtMy0yLjVzLTMgMi41LTMgMi41Yy0xLjUgMyAzIDEwLjUgMyAxMC41Ii8+CiAgICA8cGF0aCBmaWxsPSIjMDAwIiBzdHJva2U9IiNmZmYiIGQ9Ik0xMS41IDM3YzUuNSAzLjUgMTUuNSAzLjUgMjEgMHYtN3M5LTQuNSA2LTEwLjVjLTQtNi41LTEzLjUtMy41LTE2IDRWMjd2LTMuNWMtMy41LTcuNS0xMy0xMC41LTE2LTQtMyA2IDUgMTAgNSAxMHoiLz4KICAgIDxwYXRoIHN0cm9rZT0iI2ZmZiIgZD0iTTExLjUgMzBjNS41LTMgMTUuNS0zIDIxIDBtLTIxIDMuNWM1LjUtMyAxNS41LTMgMjEgMG0tMjEgMy41YzUuNS0zIDE1LjUtMyAyMSAwIi8+CiAgPC9nPgogIDwhLS0gY2VudGVyZWQgc21hbGwgYnJhaW4gLS0+CiAgPGcgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoOS43LDEuNikgc2NhbGUoMC4yNTUpIj4KICAgIDxwYXRoIGQ9Ik01MCA1IEM0NCAxIDM3IDUgMzcgMTEgQzI5IDExIDI2IDE4IDMwIDI0IEMyNiAzMSAzMiAzOCAzOSAzNyBDNDMgNDIgNDggNDAgNTAgMzcgQzUzIDQxIDU5IDQwIDYyIDM2IEM3MCAzNyA3NSAzMCA3MCAyNCBDNzQgMTcgNjggMTAgNjIgMTEgQzYwIDQgNTQgMiA1MCA1WiIgZmlsbD0iIzAwMCIgc3Ryb2tlPSIjZmZmIiBzdHJva2Utd2lkdGg9IjMuOCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPgogICAgPHBhdGggZD0iTTUwIDYgQzQ4IDEzIDUyIDE3IDUwIDIzIEM0OCAyOCA1MiAzMyA1MCAzOCBNMzggMTIgQzQzIDE1IDQyIDIwIDM4IDIzIE02MiAxMiBDNTcgMTUgNTggMjAgNjIgMjMgTTMxIDI0IEMzOCAyNSA0MCAyOSAzOSAzNiBNNjkgMjQgQzYyIDI1IDYwIDI5IDYxIDM1IiBmaWxsPSJub25lIiBzdHJva2U9IiNjY2MiIHN0cm9rZS13aWR0aD0iMi40IiBzdHJva2UtbGluZWNhcD0icm91bmQiLz4KICA8L2c+Cjwvc3ZnPgo=","bN":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHN0eWxlPSJjb2xvci1zY2hlbWU6bGlnaHQgb25seSIgd2lkdGg9IjQ1IiBoZWlnaHQ9IjQ1IiB2aWV3Qm94PSIwIDAgNDUgNDUiPjxnIGZpbGw9Im5vbmUiIGZpbGwtcnVsZT0iZXZlbm9kZCIgc3Ryb2tlPSIjMDAwIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMS41Ij48cGF0aCBmaWxsPSIjMDAwIiBkPSJNMjIgMTBjMTAuNSAxIDE2LjUgOCAxNiAyOUgxNWMwLTkgMTAtNi41IDgtMjEiLz48cGF0aCBmaWxsPSIjMDAwIiBkPSJNMjQgMThjLjM4IDIuOTEtNS41NSA3LjM3LTggOS0zIDItMi44MiA0LjM0LTUgNC0xLjA0LS45NCAxLjQxLTMuMDQgMC0zLTEgMCAuMTkgMS4yMy0xIDItMSAwLTQgMS00LTQgMC0yIDYtMTIgNi0xMnMxLjg5LTEuOSAyLTMuNWMtLjczLTEtLjUtMi0uNS0zIDEtMSAzIDIuNSAzIDIuNWgycy43OC0yIDIuNS0zYzEgMCAxIDMgMSAzIi8+PHBhdGggZmlsbD0iI2VjZWNlYyIgc3Ryb2tlPSIjZWNlY2VjIiBkPSJNOS41IDI1LjVhLjUuNSAwIDEgMS0xIDAgLjUuNSAwIDEgMSAxIDBtNS40My05Ljc1YS41IDEuNSAzMCAxIDEtLjg2LS41LjUgMS41IDMwIDEgMSAuODYuNSIvPjxwYXRoIGZpbGw9IiNlY2VjZWMiIHN0cm9rZT0ibm9uZSIgZD0ibTI0LjU1IDEwLjQtLjQ1IDEuNDUuNS4xNWMzLjE1IDEgNS42NSAyLjQ5IDcuOSA2Ljc1UzM1Ljc1IDI5LjA2IDM1LjI1IDM5bC0uMDUuNWgyLjI1bC4wNS0uNWMuNS0xMC4wNi0uODgtMTYuODUtMy4yNS0yMS4zNHMtNS43OS02LjY0LTkuMTktNy4xNnoiLz48L2c+PC9zdmc+","bP":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHN0eWxlPSJjb2xvci1zY2hlbWU6bGlnaHQgb25seSIgd2lkdGg9IjQ1IiBoZWlnaHQ9IjQ1IiB2aWV3Qm94PSIwIDAgNDUgNDUiPjxwYXRoIHN0cm9rZT0iIzAwMCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2Utd2lkdGg9IjEuNSIgZD0iTTIyLjUgOWE0IDQgMCAwIDAtMy4yMiA2LjM4IDYuNDggNi40OCAwIDAgMC0uODcgMTAuNjVjLTMgMS4wNi03LjQxIDUuNTUtNy40MSAxMy40N2gyM2MwLTcuOTItNC40MS0xMi40MS03LjQxLTEzLjQ3YTYuNDYgNi40NiAwIDAgMC0uODctMTAuNjVBNC4wMSA0LjAxIDAgMCAwIDIyLjUgOXoiLz48L3N2Zz4=","bQ":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHN0eWxlPSJjb2xvci1zY2hlbWU6bGlnaHQgb25seSIgd2lkdGg9IjQ1IiBoZWlnaHQ9IjQ1IiB2aWV3Qm94PSIwIDAgNDUgNDUiPjxnIGZpbGwtcnVsZT0iZXZlbm9kZCIgc3Ryb2tlPSIjMDAwIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMS41Ij48ZyBzdHJva2U9Im5vbmUiPjxjaXJjbGUgY3g9IjYiIGN5PSIxMiIgcj0iMi43NSIvPjxjaXJjbGUgY3g9IjE0IiBjeT0iOSIgcj0iMi43NSIvPjxjaXJjbGUgY3g9IjIyLjUiIGN5PSI4IiByPSIyLjc1Ii8+PGNpcmNsZSBjeD0iMzEiIGN5PSI5IiByPSIyLjc1Ii8+PGNpcmNsZSBjeD0iMzkiIGN5PSIxMiIgcj0iMi43NSIvPjwvZz48cGF0aCBzdHJva2UtbGluZWNhcD0iYnV0dCIgZD0iTTkgMjZjOC41LTEuNSAyMS0xLjUgMjcgMGwyLjUtMTIuNUwzMSAyNWwtLjMtMTQuMS01LjIgMTMuNi0zLTE0LjUtMyAxNC41LTUuMi0xMy42TDE0IDI1IDYuNSAxMy41eiIvPjxwYXRoIHN0cm9rZS1saW5lY2FwPSJidXR0IiBkPSJNOSAyNmMwIDIgMS41IDIgMi41IDQgMSAxLjUgMSAxIC41IDMuNS0xLjUgMS0xLjUgMi41LTEuNSAyLjUtMS41IDEuNS41IDIuNS41IDIuNSA2LjUgMSAxNi41IDEgMjMgMCAwIDAgMS41LTEgMC0yLjUgMCAwIC41LTEuNS0xLTIuNS0uNS0yLjUtLjUtMiAuNS0zLjUgMS0yIDIuNS0yIDIuNS00LTguNS0xLjUtMTguNS0xLjUtMjcgMHoiLz48cGF0aCBmaWxsPSJub25lIiBzdHJva2UtbGluZWNhcD0iYnV0dCIgZD0iTTExIDM4LjVhMzUgMzUgMSAwIDAgMjMgMCIvPjxwYXRoIGZpbGw9Im5vbmUiIHN0cm9rZT0iI2VjZWNlYyIgZD0iTTExIDI5YTM1IDM1IDEgMCAxIDIzIDBtLTIxLjUgMi41aDIwbS0yMSAzYTM1IDM1IDEgMCAwIDIyIDBtLTIzIDNhMzUgMzUgMSAwIDAgMjQgMCIvPjwvZz48L3N2Zz4=","bR":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHN0eWxlPSJjb2xvci1zY2hlbWU6bGlnaHQgb25seSIgd2lkdGg9IjQ1IiBoZWlnaHQ9IjQ1IiB2aWV3Qm94PSIwIDAgNDUgNDUiPjxnIGZpbGwtcnVsZT0iZXZlbm9kZCIgc3Ryb2tlPSIjMDAwIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMS41Ij48cGF0aCBzdHJva2UtbGluZWNhcD0iYnV0dCIgZD0iTTkgMzloMjd2LTNIOXptMy41LTcgMS41LTIuNWgxN2wxLjUgMi41em0tLjUgNHYtNGgyMXY0eiIvPjxwYXRoIHN0cm9rZS1saW5lY2FwPSJidXR0IiBzdHJva2UtbGluZWpvaW49Im1pdGVyIiBkPSJNMTQgMjkuNXYtMTNoMTd2MTN6Ii8+PHBhdGggc3Ryb2tlLWxpbmVjYXA9ImJ1dHQiIGQ9Ik0xNCAxNi41IDExIDE0aDIzbC0zIDIuNXpNMTEgMTRWOWg0djJoNVY5aDV2Mmg1VjloNHY1eiIvPjxwYXRoIGZpbGw9Im5vbmUiIHN0cm9rZT0iI2VjZWNlYyIgc3Ryb2tlLWxpbmVqb2luPSJtaXRlciIgc3Ryb2tlLXdpZHRoPSIxIiBkPSJNMTIgMzUuNWgyMW0tMjAtNGgxOW0tMTgtMmgxN20tMTctMTNoMTdNMTEgMTRoMjMiLz48L2c+PC9zdmc+","wB":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHN0eWxlPSJjb2xvci1zY2hlbWU6bGlnaHQgb25seSIgd2lkdGg9IjQ1IiBoZWlnaHQ9IjQ1IiB2aWV3Qm94PSIwIDAgNDUgNDUiPgogIDxnIGZpbGw9Im5vbmUiIGZpbGwtcnVsZT0iZXZlbm9kZCIgc3Ryb2tlPSIjMDAwIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMS41Ij4KICAgIDxnIGZpbGw9IiNmZmYiIHN0cm9rZS1saW5lY2FwPSJidXR0Ij4KICAgICAgPHBhdGggZD0iTTkgMzZjMy4zOS0uOTcgMTAuMTEuNDMgMTMuNS0yIDMuMzkgMi40MyAxMC4xMSAxLjAzIDEzLjUgMiAwIDAgMS42NS41NCAzIDItLjY4Ljk3LTEuNjUuOTktMyAuNS0zLjM5LS45Ny0xMC4xMS40Ni0xMy41LTEtMy4zOSAxLjQ2LTEwLjExLjAzLTEzLjUgMS0xLjM1LjQ5LTIuMzIuNDctMy0uNSAxLjM1LTEuOTQgMy0yIDMtMnoiLz4KICAgICAgPHBhdGggZD0iTTE1IDMyYzIuNSAyLjUgMTIuNSAyLjUgMTUgMCAuNS0xLjUgMC0yIDAtMiAwLTIuNS0yLjUtNC0yLjUtNCA1LjUtMS41IDYtMTEuNS01LTE1LjUtMTEgNC0xMC41IDE0LTUgMTUuNSAwIDAtMi41IDEuNS0yLjUgNCAwIDAtLjUuNSAwIDJ6Ii8+CiAgICAgIDxwYXRoIGQ9Ik0yNSA4YTIuNSAyLjUgMCAxIDEtNSAwIDIuNSAyLjUgMCAxIDEgNSAweiIvPgogICAgPC9nPgogICAgPCEtLSBvbmx5IHRoZSBob3Jpem9udGFsIGNvbGxhciBsaW5lcywgbm8gdmVydGljYWwvaG9yaXpvbnRhbCBjcm9zcyAtLT4KICAgIDxwYXRoIHN0cm9rZS1saW5lam9pbj0ibWl0ZXIiIGQ9Ik0xNy41IDI2aDEwTTE1IDMwaDE1Ii8+CiAgPC9nPgo8L3N2Zz4K","wK":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHN0eWxlPSJjb2xvci1zY2hlbWU6bGlnaHQgb25seSIgdmlld0JveD0iMCAwIDQ1IDQ1Ij4KICA8ZyBmaWxsPSJub25lIiBmaWxsLXJ1bGU9ImV2ZW5vZGQiIHN0cm9rZT0iIzAwMCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIiBzdHJva2Utd2lkdGg9IjEuNSI+CiAgICA8cGF0aCBmaWxsPSIjZmZmIiBzdHJva2UtbGluZWNhcD0iYnV0dCIgc3Ryb2tlLWxpbmVqb2luPSJtaXRlciIgZD0iTTIyLjUgMjVzNC41LTcuNSAzLTEwLjVjMCAwLTEtMi41LTMtMi41cy0zIDIuNS0zIDIuNWMtMS41IDMgMyAxMC41IDMgMTAuNSIvPgogICAgPHBhdGggZmlsbD0iI2ZmZiIgZD0iTTExLjUgMzdjNS41IDMuNSAxNS41IDMuNSAyMSAwdi03czktNC41IDYtMTAuNWMtNC02LjUtMTMuNS0zLjUtMTYgNFYyN3YtMy41Yy0zLjUtNy41LTEzLTEwLjUtMTYtNC0zIDYgNSAxMCA1IDEweiIvPgogICAgPHBhdGggZD0iTTExLjUgMzBjNS41LTMgMTUuNS0zIDIxIDBtLTIxIDMuNWM1LjUtMyAxNS41LTMgMjEgMG0tMjEgMy41YzUuNS0zIDE1LjUtMyAyMSAwIi8+CiAgPC9nPgogIDwhLS0gY2VudGVyZWQgc21hbGwgYnJhaW4gLS0+CiAgPGcgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoOS43LDEuNikgc2NhbGUoMC4yNTUpIj4KICAgIDxwYXRoIGQ9Ik01MCA1IEM0NCAxIDM3IDUgMzcgMTEgQzI5IDExIDI2IDE4IDMwIDI0IEMyNiAzMSAzMiAzOCAzOSAzNyBDNDMgNDIgNDggNDAgNTAgMzcgQzUzIDQxIDU5IDQwIDYyIDM2IEM3MCAzNyA3NSAzMCA3MCAyNCBDNzQgMTcgNjggMTAgNjIgMTEgQzYwIDQgNTQgMiA1MCA1WiIgZmlsbD0iI2ZmZiIgc3Ryb2tlPSIjMDAwIiBzdHJva2Utd2lkdGg9IjMuOCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPgogICAgPHBhdGggZD0iTTUwIDYgQzQ4IDEzIDUyIDE3IDUwIDIzIEM0OCAyOCA1MiAzMyA1MCAzOCBNMzggMTIgQzQzIDE1IDQyIDIwIDM4IDIzIE02MiAxMiBDNTcgMTUgNTggMjAgNjIgMjMgTTMxIDI0IEMzOCAyNSA0MCAyOSAzOSAzNiBNNjkgMjQgQzYyIDI1IDYwIDI5IDYxIDM1IiBmaWxsPSJub25lIiBzdHJva2U9IiM1NTUiIHN0cm9rZS13aWR0aD0iMi40IiBzdHJva2UtbGluZWNhcD0icm91bmQiLz4KICA8L2c+Cjwvc3ZnPgo=","wN":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHN0eWxlPSJjb2xvci1zY2hlbWU6bGlnaHQgb25seSIgd2lkdGg9IjQ1IiBoZWlnaHQ9IjQ1IiB2aWV3Qm94PSIwIDAgNDUgNDUiPjxnIGZpbGw9Im5vbmUiIGZpbGwtcnVsZT0iZXZlbm9kZCIgc3Ryb2tlPSIjMDAwIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMS41Ij48cGF0aCBmaWxsPSIjZmZmIiBkPSJNMjIgMTBjMTAuNSAxIDE2LjUgOCAxNiAyOUgxNWMwLTkgMTAtNi41IDgtMjEiLz48cGF0aCBmaWxsPSIjZmZmIiBkPSJNMjQgMThjLjM4IDIuOTEtNS41NSA3LjM3LTggOS0zIDItMi44MiA0LjM0LTUgNC0xLjA0Mi0uOTQgMS40MS0zLjA0IDAtMy0xIDAgLjE5IDEuMjMtMSAyLTEgMC00LjAwMyAxLTQtNCAwLTIgNi0xMiA2LTEyczEuODktMS45IDItMy41Yy0uNzMtLjk5NC0uNS0yLS41LTMgMS0xIDMgMi41IDMgMi41aDJzLjc4LTEuOTkyIDIuNS0zYzEgMCAxIDMgMSAzIi8+PHBhdGggZmlsbD0iIzAwMCIgZD0iTTkuNSAyNS41YS41LjUgMCAxIDEtMSAwIC41LjUgMCAxIDEgMSAwbTUuNDMzLTkuNzVhLjUgMS41IDMwIDEgMS0uODY2LS41LjUgMS41IDMwIDEgMSAuODY2LjUiLz48L2c+PC9zdmc+","wP":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHN0eWxlPSJjb2xvci1zY2hlbWU6bGlnaHQgb25seSIgd2lkdGg9IjQ1IiBoZWlnaHQ9IjQ1IiB2aWV3Qm94PSIwIDAgNDUgNDUiPjxwYXRoIGZpbGw9IiNmZmYiIHN0cm9rZT0iIzAwMCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2Utd2lkdGg9IjEuNSIgZD0iTTIyLjUgOWMtMi4yMSAwLTQgMS43OS00IDQgMCAuODkuMjkgMS43MS43OCAyLjM4QzE3LjMzIDE2LjUgMTYgMTguNTkgMTYgMjFjMCAyLjAzLjk0IDMuODQgMi40MSA1LjAzLTMgMS4wNi03LjQxIDUuNTUtNy40MSAxMy40N2gyM2MwLTcuOTItNC40MS0xMi40MS03LjQxLTEzLjQ3IDEuNDctMS4xOSAyLjQxLTMgMi40MS01LjAzIDAtMi40MS0xLjMzLTQuNS0zLjI4LTUuNjIuNDktLjY3Ljc4LTEuNDkuNzgtMi4zOCAwLTIuMjEtMS43OS00LTQtNHoiLz48L3N2Zz4=","wQ":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHN0eWxlPSJjb2xvci1zY2hlbWU6bGlnaHQgb25seSIgd2lkdGg9IjQ1IiBoZWlnaHQ9IjQ1IiB2aWV3Qm94PSIwIDAgNDUgNDUiPjxnIGZpbGw9IiNmZmYiIGZpbGwtcnVsZT0iZXZlbm9kZCIgc3Ryb2tlPSIjMDAwIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMS41Ij48cGF0aCBkPSJNOCAxMmEyIDIgMCAxIDEtNCAwIDIgMiAwIDEgMSA0IDBtMTYuNS00LjVhMiAyIDAgMSAxLTQgMCAyIDIgMCAxIDEgNCAwTTQxIDEyYTIgMiAwIDEgMS00IDAgMiAyIDAgMSAxIDQgME0xNiA4LjVhMiAyIDAgMSAxLTQgMCAyIDIgMCAxIDEgNCAwTTMzIDlhMiAyIDAgMSAxLTQgMCAyIDIgMCAxIDEgNCAwIi8+PHBhdGggc3Ryb2tlLWxpbmVjYXA9ImJ1dHQiIGQ9Ik05IDI2YzguNS0xLjUgMjEtMS41IDI3IDBsMi0xMi03IDExVjExbC01LjUgMTMuNS0zLTE1LTMgMTUtNS41LTE0VjI1TDcgMTR6Ii8+PHBhdGggc3Ryb2tlLWxpbmVjYXA9ImJ1dHQiIGQ9Ik05IDI2YzAgMiAxLjUgMiAyLjUgNCAxIDEuNSAxIDEgLjUgMy41LTEuNSAxLTEuNSAyLjUtMS41IDIuNS0xLjUgMS41LjUgMi41LjUgMi41IDYuNSAxIDE2LjUgMSAyMyAwIDAgMCAxLjUtMSAwLTIuNSAwIDAgLjUtMS41LTEtMi41LS41LTIuNS0uNS0yIC41LTMuNSAxLTIgMi41LTIgMi41LTQtOC41LTEuNS0xOC41LTEuNS0yNyAweiIvPjxwYXRoIGZpbGw9Im5vbmUiIGQ9Ik0xMS41IDMwYzMuNS0xIDE4LjUtMSAyMiAwTTEyIDMzLjVjNi0xIDE1LTEgMjEgMCIvPjwvZz48L3N2Zz4=","wR":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHN0eWxlPSJjb2xvci1zY2hlbWU6bGlnaHQgb25seSIgd2lkdGg9IjQ1IiBoZWlnaHQ9IjQ1IiB2aWV3Qm94PSIwIDAgNDUgNDUiPjxnIGZpbGw9IiNmZmYiIGZpbGwtcnVsZT0iZXZlbm9kZCIgc3Ryb2tlPSIjMDAwIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMS41Ij48cGF0aCBzdHJva2UtbGluZWNhcD0iYnV0dCIgZD0iTTkgMzloMjd2LTNIOXptMy0zdi00aDIxdjR6bS0xLTIyVjloNHYyaDVWOWg1djJoNVY5aDR2NSIvPjxwYXRoIGQ9Im0zNCAxNC0zIDNIMTRsLTMtMyIvPjxwYXRoIHN0cm9rZS1saW5lY2FwPSJidXR0IiBzdHJva2UtbGluZWpvaW49Im1pdGVyIiBkPSJNMzEgMTd2MTIuNUgxNFYxNyIvPjxwYXRoIGQ9Im0zMSAyOS41IDEuNSAyLjVoLTIwbDEuNS0yLjUiLz48cGF0aCBmaWxsPSJub25lIiBzdHJva2UtbGluZWpvaW49Im1pdGVyIiBkPSJNMTEgMTRoMjMiLz48L2c+PC9zdmc+"}; // taşlar koda gömülü: ağ/Service Worker/sunucuya bağlı değil
// V56: yalnızca klasik taş seti kullanılır; eski 3D tercihi otomatik temizlenir.
localStorage.setItem('echess_pieces', 'klasik');
const PIECE_DIR = () => './pieces/';
const PS = PS_FLAT;
const CATS = [['Başlangıç',[250,400,550,700]],['Orta',[850,1000,1100,1200]],['Gelişmiş',[1300,1400,1500,1600]],['İleri',[1700,1800,1900,2000]],['Uzman',[2100,2200,2300,2400]],['Usta',[2500,2600,2700,2800]],['Büyükusta',[2900,3000,3100,3200]]];

let user = null, prof = null, tc = 5;
let lview = 'w', view = 'home';
let soc = {fs: [], pr: {}, ch: []}, socSig = '', sch = null, chal = null, chalT = null, chalBusy = false;
const chalSendGate = createSingleFlightGate();
let presenceTimer=null, opponentOnline=null;
let vi = null, g, mode, my = 'w', sel = null, tg = [], last = null, over = false, msg = '', botR = 0, gid = null, ch = null, started = false, sf = null, wt = null;
let ms = {w: 0, b: 0}, recv = 0, ending = false, tick = null, row0 = null;
let hint = null, hintBusy = false, anTok = 0, drag = null, dragEnd = 0, drawOff = null, drawTok = 0, dlgDraw = false, drawBusy = false, offlineActionBusy = false, rmWait = false, rmBusy = false, rmFrom = null, joining = false, askCancel = () => {};
let pushing = 0, noEngine = false, pend = null, finTimer = null, ovDismissed = false, endRes = null, endWhy = '', eloBefore = null, eloNow = null, eloTc = 3, eloAsked = false;
let premove = null, practiceSaved = false, waitTimeout = null, matchWaitTicker = null;
let pendingKind = null;
let boardDrawMode = false, boardMarks = [], boardMarkFrom = null, pendingBotResolve = null, rectorMode = false, rectorSelecting = false, rectorBusy = false;
let evalEnabled = localStorage.getItem('echess_evalbar') !== '0', evalTimer = null, evalSeq = 0;
// V103: Motor değerlendirmesi çevrimiçi (puanlı) maçlarda gösterilmez; hile yardımı olmasın.
const evalAllowed = () => !!mode && mode !== 'online' && !over && vi == null;

// ===== Ses (dosyasız, WebAudio ile üretilir; internetsiz de çalışır) =====
let ac = null, capNow = false, muted = localStorage.getItem('echess_mute') === '1';
// V103: iOS Safari 'touchend/click' ile açar ve arama/kilit sonrası 'interrupted' durumuna girebilir; 'running' değilse her dokunuşta yeniden dene.
const unlock = () => { try { ac = ac || new (window.AudioContext || window.webkitAudioContext)(); if (ac.state !== 'running' && ac.state !== 'closed') { const p = ac.resume(); if (p && p.catch) p.catch(() => {}); } } catch {} };
// V80: FRY Zar animasyon sesi — uygulamadaki ses ayarına (muted) uyar; ses kapalıysa hiçbir şey çalmaz
diceMod.configureDice({getAudio: () => { if (muted) return null; unlock(); return ac && ac.state !== 'closed' ? ac : null; }});
for (const ev of ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown']) document.addEventListener(ev, unlock, {passive: true});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && ac && ac.state !== 'running' && ac.state !== 'closed') unlock(); });
function tone(f0, f1, dur, vol, type, at) {
  const t = ac.currentTime + (at || 0), o = ac.createOscillator(), gn = ac.createGain();
  o.type = type || 'sine'; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  gn.gain.setValueAtTime(vol, t); gn.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(gn).connect(ac.destination); o.start(t); o.stop(t + dur + 0.03);
}
function noise(dur, vol, freq, at, q) {
  const t = ac.currentTime + (at || 0), n = Math.max(1, Math.floor(ac.sampleRate * dur)), buf = ac.createBuffer(1, n, ac.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  const src = ac.createBufferSource(), f = ac.createBiquadFilter(), gn = ac.createGain();
  src.buffer = buf; f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q || 1; gn.gain.setValueAtTime(vol, t); gn.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f).connect(gn).connect(ac.destination); src.start(t);
}
// V99: kısa, tok ve ahşap hissi veren vuruşlar; bütün sesler Web Audio ile üretilir.
function woodKnock(vol = 0.35, at = 0, deep = false) {
  const base = deep ? 118 : 168;
  noise(0.032, 0.48 * vol, deep ? 620 : 920, at, 4.5);
  tone(base, deep ? 78 : 112, deep ? 0.19 : 0.105, 0.34 * vol, 'triangle', at);
  tone(base * 2.15, base * 1.72, 0.075, 0.075 * vol, 'sine', at + 0.006);
}
// V104: tıklama / taş seçme sesleri, şah ve mat efektleri (hepsi Web Audio + CSS; dosya yok, çevrimdışı çalışır)
const audioOn = () => !muted && ac && ac.state === 'running';
function uiTick(high = false) {
  if (!audioOn()) return;
  try { noise(0.012, 0.2, high ? 2600 : 1800, 0, 3); tone(high ? 900 : 640, high ? 700 : 480, 0.05, 0.07, 'sine', 0); } catch {}
}
function playSelect() { if (!audioOn()) return; try { uiTick(true); tone(1180, 1320, 0.06, 0.035, 'sine', 0.025); } catch {} }
function checkSting(at = 0.16) { tone(740, 1110, 0.14, 0.07, 'sine', at); tone(990, 1480, 0.2, 0.05, 'sine', at + 0.09); }
function explosion(at = 0.08) {
  noise(0.62, 0.5, 220, at, 0.8); noise(0.32, 0.34, 1500, at + 0.02, 1.2);
  tone(110, 28, 0.7, 0.28, 'sawtooth', at); tone(62, 24, 0.95, 0.4, 'sine', at + 0.02); tone(880, 200, 0.38, 0.05, 'triangle', at + 0.05);
}
const reducedMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
function fxTap(el) {
  if (!el || reducedMotion()) return;
  el.classList.remove('fx-tap'); void el.offsetWidth; el.classList.add('fx-tap');
  setTimeout(() => el.classList.remove('fx-tap'), 420);
}
function fxBoard() {
  const bw = document.querySelector('#game .bw'); if (!bw || !bw.offsetParent) return null;
  let layer = bw.querySelector('#fxlayer');
  if (!layer) { layer = document.createElement('div'); layer.id = 'fxlayer'; bw.appendChild(layer); }
  return {bw, layer};
}
function fxMove(chk, mate) {
  if (!chk || reducedMotion() || view !== 'game') return;
  if (mate) { const gm = document.getElementById('game'); if (gm) { gm.classList.add('mate-delay'); setTimeout(() => gm.classList.remove('mate-delay'), 3200); } } // sonuç penceresi patlamadan sonra açılsın
  requestAnimationFrame(() => {
    const b = fxBoard(), kingEl = document.querySelector('#bd .sq.k'); if (!b || !kingEl) return;
    const br = b.bw.getBoundingClientRect(), kr = kingEl.getBoundingClientRect();
    const x = kr.left + kr.width / 2 - br.left, y = kr.top + kr.height / 2 - br.top, size = kr.width;
    const add = (cls, css) => { const n = document.createElement('i'); n.className = cls; Object.entries(css).forEach(([k, v]) => n.style.setProperty(k, v)); b.layer.appendChild(n); setTimeout(() => n.remove(), 1500); return n; };
    const ring = (delay, extra = '') => add('fx-ring' + extra, {left: x + 'px', top: y + 'px', width: size + 'px', height: size + 'px', 'animation-delay': delay + 'ms'});
    b.bw.classList.remove('fx-shake', 'fx-shake-big'); void b.bw.offsetWidth; b.bw.classList.add(mate ? 'fx-shake-big' : 'fx-shake');
    setTimeout(() => b.bw.classList.remove('fx-shake', 'fx-shake-big'), 800);
    ring(0, mate ? ' mate' : '');
    if (!mate) return;
    ring(140, ' mate'); ring(300, ' mate');
    add('fx-flash', {'--fx': (x / br.width * 100) + '%', '--fy': (y / br.height * 100) + '%'});
    const cols = ['var(--g)', '#8a8a8a', 'var(--g)', '#5a5a5a', '#bdbdbd'];
    for (let i = 0; i < 34; i++) {
      const ang = Math.random() * Math.PI * 2, dist = br.width * (0.18 + Math.random() * 0.42), s = 6 + Math.random() * 9;
      add('fx-p', {left: x + 'px', top: y + 'px', '--dx': Math.cos(ang) * dist + 'px', '--dy': Math.sin(ang) * dist + 'px', '--r': (Math.random() * 720 - 360) + 'deg', '--s': s + 'px', '--c': cols[i % cols.length], '--t': (0.7 + Math.random() * 0.6) + 's'});
    }
  });
}
document.addEventListener('pointerdown', e => {
  const t = e.target && e.target.closest ? e.target.closest('button,[data-a],[data-nav]') : null;
  if (!t || t.disabled) return;
  fxTap(t); uiTick(false);
}, {passive: true});
function playMove(cap, chk, move = null, ended = false) {
  const mate = !!chk && (!!ended || !!(g && g.isCheckmate && g.isCheckmate()));
  fxMove(!!chk, mate); // görsel efekt ses kapalıyken de çalışır
  if (muted || prefValue('echess_sound_moves')==='0') return;
  if (!ac || ac.state !== 'running') { unlock(); return; } // askıdaki bağlamda sesleri kuyruğa alıp birikmiş vuruş çalma
  try {
    const flags = String(move?.flags || '');
    const castle = flags.includes('k') || flags.includes('q') || move?.san === 'O-O' || move?.san === 'O-O-O';
    if (castle) {
      woodKnock(0.72, 0, true);
      woodKnock(0.62, 0.105, true);
      tone(310, 245, 0.22, 0.075, 'sine', 0.13);
    } else if (chk) {
      woodKnock(0.62, 0, true);
      woodKnock(0.82, 0.085, true);
      tone(245, 175, 0.26, 0.10, 'triangle', 0.16);
      checkSting(0.2);
    } else if (cap) {
      woodKnock(0.62, 0, true);
      woodKnock(0.42, 0.065, false);
    } else woodKnock(0.42, 0, false);
    if (mate) explosion(0.12);
    if (ended) {
      woodKnock(0.78, 0.24, true);
      woodKnock(0.88, 0.43, true);
      tone(220, 110, 0.48, 0.12, 'sine', 0.48);
    }
  } catch {}
}

function show(id) {
  view = id;
  for (const x of ['home','auth','game','wait','lb','fr','lessons','lessondetail','pz','pw','history','player','settings','variants']) $('#' + x).classList.toggle('hide', x !== id);
  const nav = $('#appnav');
  const navVisible = ['home','fr','lb','lessons','history','player','settings'].includes(id);
  nav.classList.toggle('hide', !navVisible);
  const active = id === 'fr' ? 'fr' : id === 'lessons' ? 'lessons' : id === 'lb' ? 'lb' : ['history','settings','player'].includes(id) ? 'settings' : 'home';
  nav.querySelectorAll('[data-nav]').forEach(b => b.classList.toggle('active', b.dataset.nav === active));
  document.body.classList.toggle('has-bottom-nav', navVisible);
}

const VARIANT_LABEL = {standard: 'Standart Satranç', fryzar: 'FRY Zar', chess960: 'Satranç960', crazyhouse: 'Çılgın Satranç'};
const VARIANT_NOTE = {standard: 'Puanlı maç: Genel ELO değişir.', fryzar: 'Varyant puanlı: Genel ELO etkilenmez; FRY Zar ELO ve istatistiklerin güncellenir. Şah çekince zar at (1–2=1, 3–4=2, 5–6=3 ekstra hamle). Rakip şahtan kurtulduktan sonra önce normal hamleni, ardından ekstra hamlelerini oyna. Ekstra hamlelerde taş alma, terfi ve rok serbesttir. Şah yalnızca terfi eden yeni taşla çekilebilir (mat yasak); bu durumda ekstra turun biter. “Turu bitir” ile kalan hakları yakabilirsin. En fazla 9 hak birikir. Tek şahı kalan oyuncunun rakibi 25 hamlede (ekstra hamleler dahil) mat edemezse oyun berabere biter. Çevrimiçi oyunda süresi biten ya da bağlantısı kopan oyuncunun rakibinde yalnız şah varsa oyun yine berabere biter.', chess960: 'Varyant puanlı: Genel ELO etkilenmez; Satranç960 ELO ve istatistiklerin güncellenir. Taşlar rastgele dizilir, rok 960 kurallarıyla yapılır.', crazyhouse: 'Varyant puanlı: Genel ELO etkilenmez; Çılgın Satranç ELO ve istatistiklerin güncellenir. Aldığın taşları tahtaya bırakabilirsin.'};
let chvar = 'standard';
let qmMenuOpen = false; // Hızlı eşleşme varyant menüsü
const varSeg = cur => Object.keys(VARIANT_LABEL).map(k => `<button class="${k === cur ? 'on' : ''}" data-a="fvar:${k}">${VARIANT_LABEL[k]}</button>`).join('');
const frVarRender = () => { const e = $('#frvar'); if (e) e.innerHTML = varSeg(chvar); const n = $('#frvarnote'); if (n) n.textContent = VARIANT_NOTE[chvar]; };
const isVariantRow = r => !!r && !!r.variant && r.variant !== 'standard';
function openVariantOnline(row) {
  try { variantMod.stopVariant && variantMod.stopVariant(); } catch {}
  gid = null; started = false; // standart çevrimiçi altyapı devre dışı; varyant kendi kanalını yönetir
  onlineVar.startOnlineVariant({sb, user, prof, srvNow, ask, show, onExit: () => home()}, row);
}
const seg = (cur, id) => [3,5,10].map(n => `<button class="${n === cur ? 'on' : ''}" data-a="${id}:${n}">${n} dk</button>`).join('');

// ===== Fry Chess Akademisi =====
const FRY_LESSONS = [
  {id:'taslar',title:'Taşları tanıyalım',level:'Başlangıç',time:'5 dk',fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR_w_KQkq_-_0_1',body:`<p>Satrançta altı farklı taş türü vardır: şah, vezir, kale, fil, at ve piyon. Her taşın kendine özgü hareketi bulunur.</p><ul><li><b>Şah:</b> Her yöne bir kare gider.</li><li><b>Vezir:</b> Yatay, dikey ve çapraz istediği kadar ilerler.</li><li><b>Kale:</b> Yatay ve dikey ilerler.</li><li><b>Fil:</b> Çapraz ilerler.</li><li><b>At:</b> L şeklinde gider ve taşların üzerinden atlayabilir.</li><li><b>Piyon:</b> İleri gider, çapraz taş alır.</li></ul><p><b>Hatırla:</b> Şahını korumak oyunun en önemli kuralıdır.</p>`},
  {id:'hareket',title:'Taşların hareketleri',level:'Başlangıç',time:'7 dk',fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR_w_KQkq_-_0_1',body:`<p>Taşların hareketini tahtada deneyerek öğren. Bir taşın gidebileceği kareler, önündeki kendi taşlarına ve rakip taşlarına göre değişir.</p><ul><li>Kendi taşının bulunduğu kareye gidemezsin.</li><li>Rakip taşını alırken onun karesine yerleşirsin.</li><li>At dışındaki taşlar aradaki taşların üzerinden geçemez.</li><li>Piyon ilk hamlesinde isterse iki kare ilerleyebilir; sonrasında bir kare ilerler.</li></ul><p>Tahtada farklı taşları seçip olası hamleleri incele.</p>`},
  {id:'sah',title:'Şah, şah çekme ve mat',level:'Başlangıç',time:'6 dk',fen:'6k1/5ppp/8/8/8/8/5PPP/6K1_w_-_-_0_1',body:`<p>Şah, tehdit altındaysa <b>şah çekilmiş</b> olur. Oyuncu şahını tehditten çıkarmak zorundadır.</p><p>Şah çekildiğinde üç temel savunma yolu vardır:</p><ol><li>Şahı güvenli bir kareye taşımak.</li><li>Tehdit eden taşı almak.</li><li>Araya başka bir taş koyarak tehdidi engellemek (at saldırısında bu mümkün değildir).</li></ol><p>Şah hiçbir şekilde alınmaz. Kaçış veya savunma hamlesi kalmadığında oyun mat ile biter.</p>`},
  {id:'acilis',title:'Açılışta doğru plan',level:'Orta',time:'8 dk',fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR_w_KQkq_-_0_1',body:`<p>Açılışın amacı yalnızca taş çıkarmak değil, taşlarını oyuna katıp şahını güvene almaktır.</p><ul><li>Merkez kareleri kontrol etmeye çalış.</li><li>Önce at ve fillerini geliştir.</li><li>Şah güvenliği için uygun zamanda rok yap.</li><li>Aynı taşı gereksiz yere tekrar tekrar oynama.</li><li>Veziri çok erken oyuna çıkarıp tempo kaybetme.</li></ul><p>Her hamleden önce rakibinin tehdidini de kontrol et.</p>`},
  {id:'taktik',title:'Çatal, açmaz ve şiş',level:'Orta',time:'9 dk',fen:'r1bqk2r/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R_w_KQkq_-_4_4',body:`<p>Taktikler, kısa bir hamle dizisiyle maddi kazanç veya mat fırsatı oluşturur.</p><ul><li><b>Çatal:</b> Bir taşın aynı anda iki veya daha fazla hedefe saldırması.</li><li><b>Açmaz:</b> Bir taşın hareket etmesi hâlinde arkasındaki daha değerli taşın tehdit altında kalması.</li><li><b>Şiş:</b> Değerli taşın saldırıdan kaçınca arkasındaki taşın kazanılması.</li></ul><p>Hamle yapmadan önce şah çekişleri, alışları ve tehditleri sırayla kontrol et.</p>`},
  {id:'oyunsonu',title:'Oyun sonu: şahı aktifleştir',level:'Orta',time:'6 dk',fen:'8/8/8/3k4/8/4K3/4P3/8_w_-_-_0_1',body:`<p>Oyun sonunda taş sayısı azaldığında şahın pasif kalmamalıdır. Şahını merkeze yaklaştırarak piyonlarını destekle.</p><ul><li>Şahı güvenli biçimde merkeze yönlendir.</li><li>Geçer piyonunu ilerletirken rakip şahın uzaklığını hesapla.</li><li>Piyonunu yalnız bırakma; şahınla destekle.</li></ul>`},
  {id:'gecer-piyon',title:'Geçer piyon ve kare kuralı',level:'Orta',time:'5 dk',fen:'8/8/8/8/3k4/8/4P3/4K3_w_-_-_0_1',body:`<p>Geçer piyonun önünde veya yan sütunlarında onu durdurabilecek rakip piyon yoktur. Kare kuralı, rakip şahın piyonu yakalayıp yakalayamayacağını hızlıca anlamaya yardım eder.</p><p>Piyonun terfi karesine kadar olan yolunu ve rakip şahın ulaşabileceği kareleri tahtada incele.</p>`},
  {id:'tas-etkinligi',title:'Taş etkinliği ve açık hatlar',level:'Orta',time:'7 dk',fen:'r3k2r/ppp2ppp/2n5/3pp3/3PP3/2N2N2/PPP2PPP/R2QKB1R_w_KQkq_-_0_1',body:`<p>Bir taşın değeri yalnızca puanıyla ölçülmez; oyunda ne kadar etkili olduğu da önemlidir.</p><ul><li>Açık sütunlarda kalelerini etkinleştir.</li><li>Fillerini uzun çaprazlara yerleştir.</li><li>Atlarını güçlü merkez karelerine taşımaya çalış.</li><li>Rakibinin etkin taşlarını kısıtla.</li></ul>`}
];
FRY_LESSONS.push(...lessonExtraMod.FRY_EXTRA_LESSONS);
const lessonProgressKey = 'frychess_lessons_v1';
let currentLessonId=null, lessonGame=null, lessonSelected=null, lessonLastMove=null, lessonBoardMessage='', lessonQuizPassed=false, lessonHintOpen=false;
const LESSON_TEACHERS = {
  'Satranç kuralları': {
    goal:'Tahtayı ve taşların görevlerini doğru okumayı öğren.',
    task:'Tahtada bir taş seç. Vurgulanan kareleri incele; kendi taşlarının kapattığı yolları ve rakip taşların alınabileceği kareleri fark et.',
    focus:'Her hamleden önce kendi şahının tehdit altında kalıp kalmadığını kontrol et.',
    quiz:{q:'Şahın şah çekilmiş durumdaysa ne yapmalısın?',a:['Şahı tehditten çıkarmalı veya tehdidi engellemeliyim.','Başka bir taşla istediğim hamleyi yapabilirim.','Şahı rakip taşın üzerine taşımalıyım.'],correct:0,why:'Şah çekildiğinde sıradaki hamlen mutlaka şahı güvene almalıdır: şahı kaçırabilir, saldıran taşı alabilir veya mümkünse araya taş koyabilirsin.'}
  },
  'Özel hamleler': {
    goal:'Rok, geçerken alma ve terfi gibi özel kuralların ne zaman kullanılabildiğini kavra.',
    task:'Ders metnindeki özel hamlenin şartlarını tek tek oku. Tahtadaki konumda bu şartların hangilerinin sağlandığını kontrol et; şartlar yoksa hamlenin yapılamayacağını unutma.',
    focus:'Özel hamleler her pozisyonda serbest değildir; konum ve önceki hamleler önemlidir.',
    quiz:{q:'Rok yapabilmek için aşağıdakilerden hangisi gereklidir?',a:['Şah daha önce hareket etmiş olsa da yeterlidir.','Şah ile ilgili kale daha önce hareket etmemiş ve aradaki şartlar uygun olmalıdır.','Şah tehdit altındayken rok yapılabilir.'],correct:1,why:'Şah ve ilgili kale daha önce hareket etmemiş olmalı; aradaki kareler boş ve şahın geçtiği/varacağı kareler tehdit altında olmamalıdır.'}
  },
  'Açılış ilkeleri': {
    goal:'Açılışta merkez, taş gelişimi ve şah güvenliği arasında denge kur.',
    task:'Başlangıç konumunda merkez piyonlarından birini sürmeyi, ardından at ve fillerini geliştirmeyi dene. Her hamleden sonra rakibin merkezdeki etkisini kontrol et.',
    focus:'Açılışta amaç yalnızca piyon sürmek değil; taşları etkin karelere çıkarıp şahı güvene almaktır.',
    quiz:{q:'Sağlıklı bir açılış planının temel öncelikleri hangileridir?',a:['Veziri erkenden çıkarıp aynı taşı tekrar tekrar oynamak.','Merkezi kontrol etmek, hafif taşları geliştirmek ve şahı güvene almak.','Sadece kenar piyonlarını ilerletmek.'],correct:1,why:'Merkez kontrolü taşlara alan kazandırır; at ve filler geliştirilir, uygun zamanda rok ile şah güvenliği sağlanır.'}
  },
  'Taktik görme': {
    goal:'Zorlayıcı hamleleri ve taktik fırsatları sistemli biçimde aramayı öğren.',
    task:'Her hamleden önce şu sırayı uygula: şah çekiş var mı, taş alışı var mı, doğrudan tehdit var mı? Rakibin de aynı üç fırsatını kontrol et.',
    focus:'Bir taktiğin çalışması için rakibin en iyi savunmasını da hesaplamalısın.',
    quiz:{q:'Taktik ararken hangi hamle türlerini önce kontrol etmek iyi bir alışkanlıktır?',a:['Şah çekişler, taş alışları ve doğrudan tehditler.','Sadece piyon hamleleri.','Yalnızca rok hamlesi.'],correct:0,why:'Şah çekişler, alışlar ve tehditler rakibin seçeneklerini daraltan zorlayıcı aday hamlelerdir.'}
  },
  'Mat kalıpları': {
    goal:'Matı yalnızca şah çekmek olarak değil, kaçış karelerini ve savunmaları kapatmak olarak gör.',
    task:'Tahtada şahın çevresindeki kaçış karelerini incele. Hangi kareleri kendi taşların, hangi kareleri rakip taşlar kontrol ediyor? Şahın alabileceği taşları da kontrol et.',
    focus:'Mat için şah tehdit altında olmalı ve bu tehdidi ortadan kaldıran hiçbir yasal savunma kalmamalıdır.',
    quiz:{q:'Bir konumun mat olması için hangi koşul gerekir?',a:['Şah çekilmiş olmalı ve şahı kurtaran hiçbir yasal hamle bulunmamalı.','Şah çekilmiş olması tek başına yeterlidir.','Rakibin veziri tahtada bulunmalıdır.'],correct:0,why:'Şah çekiş tek başına mat değildir. Şah kaçamıyor, saldıran taş alınamıyor ve tehdit engellenemiyorsa mattır.'}
  },
  'Strateji ve plan': {
    goal:'Tek hamlelik tehditlerden öte, taşlarını ve piyon yapını uzun vadeli bir plana bağla.',
    task:'En az etkin taşını belirle. Onu daha iyi bir kareye taşımanın yolunu düşün; rakibin planını da hesaba kat.',
    focus:'İyi plan, mevcut konumun ihtiyaçlarına cevap verir; her pozisyonda aynı plan uygulanmaz.',
    quiz:{q:'Konumsal bir plan seçerken ilk olarak neyi değerlendirmelisin?',a:['Taşların etkinliğini, piyon yapısını ve rakibin planını.','Her zaman hemen saldırmayı.','Tahtadaki en uzak piyonu.'],correct:0,why:'Plan; taş etkinliği, zayıf kareler, piyon yapısı ve rakibin tehditleri birlikte değerlendirilerek seçilir.'}
  },
  'Piyon oyunu': {
    goal:'Piyonların birbirini nasıl desteklediğini, zayıflık ve geçer piyonların nasıl oluştuğunu anla.',
    task:'Piyon zincirinde hangi piyonun diğerini desteklediğini bul. Bir piyonu sürdüğünde geride hangi kareleri zayıf bırakacağını düşün.',
    focus:'Piyon hamleleri geri alınamaz; her sürüş hem alan kazandırır hem de bazı kareleri bırakabilir.',
    quiz:{q:'Geçer piyon nedir?',a:['Önünde ve yan sütunlarında onu durdurabilecek rakip piyonu bulunmayan piyon.','Hiç hareket etmemiş piyon.','Sadece başlangıç sırasındaki piyon.'],correct:0,why:'Geçer piyonun önünde veya komşu sütunlarında onu durdurabilecek rakip piyon yoktur; terfi tehdidi yaratır.'}
  },
  'Oyun sonu teknikleri': {
    goal:'Taş sayısı azaldığında şahı etkinleştir ve piyon yarışlarını doğru hesapla.',
    task:'Şahın merkezden ne kadar uzakta olduğunu incele. Şahı piyonlarına yaklaştırmanın ve rakip geçer piyonu durdurmanın yollarını düşün.',
    focus:'Oyun sonunda şah çoğu zaman güçlü bir savaş taşıdır; pasif bırakma.',
    quiz:{q:'Oyun sonunda şahın rolü nedir?',a:['Şahı oyundan uzak tutmak.','Merkeze yaklaşarak kendi piyonlarını desteklemek ve rakip piyonları durdurmak.','Sadece köşede beklemek.'],correct:1,why:'Taşlar azaldığında şah aktifleşir; piyonları destekler, geçer piyonları durdurur ve önemli kareleri kontrol eder.'}
  },
  'Hesaplama ve karar': {
    goal:'Hamle yapmadan önce aday hamleleri ve rakibin en güçlü cevabını hesapla.',
    task:'Bir hamle seçmeden önce en az iki aday belirle. Her aday için rakibin en güçlü cevabını ve oluşacak son konumu düşün.',
    focus:'Sadece kendi fikrini değil, rakibin cevabını da hesaba katmadan hamle yapma.',
    quiz:{q:'Bir varyantı hesaplarken hangi yaklaşım daha güvenilirdir?',a:['Sadece kendi hamlelerimi düşünmek.','Aday hamleleri karşılaştırıp rakibin en güçlü cevabını da hesaplamak.','İlk akla gelen hamleyi hemen oynamak.'],correct:1,why:'Sağlam hesaplama, kendi aday hamleni ve rakibin en dirençli cevabını birlikte inceler.'}
  },
  'Savunma ve güvenlik': {
    goal:'Rakibin tehditlerini önceden gör ve şah güvenliğini koru.',
    task:'Rakibin son hamlesinden sonra neyi tehdit ettiğini sor. Tehdit edilen taşları, şah çekişleri ve açık hatları kontrol et.',
    focus:'Savunma yalnızca saldırıya cevap vermek değildir; bazen tehdidi başlamadan önlemek en iyi çözümdür.',
    quiz:{q:'Rakibin hamlesinden sonra ilk kontrol etmen gerekenlerden biri nedir?',a:['Rakibin neyi tehdit ettiğini ve şahıma yönelik bir tehlike olup olmadığını.','Kendi vezirimi hemen saldırıya göndermeyi.','Tahtaya bakmadan otomatik hamle yapmayı.'],correct:0,why:'Her rakip hamlesinden sonra tehditleri, şah güvenliğini ve savunmasız taşları yeniden kontrol et.'}
  },
  'İleri seviye fikirler': {
    goal:'Konumsal değerlendirme, uzun vadeli hedef ve rakibin planını önleme becerini geliştir.',
    task:'Kendi planını kurmadan önce rakibin en iyi planını bul. Bu planı yavaşlatan, zayıf kareleri kontrol eden veya taşlarını iyileştiren aday hamleleri karşılaştır.',
    focus:'İleri seviye oyunda doğru hamle çoğu zaman rakibin fikrini önceden fark etmekle başlar.',
    quiz:{q:'Profilaktik düşüncenin temel amacı nedir?',a:['Rakibin planını gerçekleşmeden önce önlemek.','Her hamlede piyon sürmek.','Taşları mümkün olduğunca erken takas etmek.'],correct:0,why:'Profilaktik hamle, rakibin planını önceden görüp etkisini azaltmayı veya tamamen engellemeyi amaçlar.'}
  },
  'Temel eğitim': {
    goal:'Konunun temel fikrini öğren, örneği tahtada incele ve kendi cümlenle açıklayabilir hale gel.',
    task:'Ders metnindeki ana fikri tahtada gözlemle. Bir taş seçip yasal hedef karelerini incele; hamlenin konuma etkisini düşün.',
    focus:'Ezberlemek yerine hamlenin neden işe yaradığını açıklamaya çalış.',
    quiz:{q:'Bir satranç hamlesini değerlendirmek için en iyi alışkanlık hangisidir?',a:['Hamlenin amacını ve rakibin cevabını düşünmek.','Sadece hızlı oynamak.','Her zaman aynı taşı hareket ettirmek.'],correct:0,why:'Hamlenin amacı, rakibin cevabı ve ortaya çıkan konum birlikte değerlendirilmelidir.'}
  }
};
const LESSON_SPECIFIC = {
  taslar:{goal:'Altı taş türünü, görevlerini ve yaklaşık değerlerini tanı.',task:'Tahtadaki her taş türünü seç. Gidebildiği kareleri incele; atın diğer taşların üzerinden atlayabildiğini özellikle gözlemle.',focus:'Taşların hareketleri farklıdır: kale düz, fil çapraz, vezir ikisi, at L şeklinde gider; şah bir kare ilerler, piyon ileri gider ve çapraz alır.',quiz:{q:'Hangi taş başka taşların üzerinden atlayabilir?',a:['Kale','At','Fil'],correct:1,why:'At L şeklinde hareket eder ve yolunun üzerindeki taşların üzerinden atlayabilir.'}},
  hareket:{goal:'Her taşın hareket şeklini ve yolunu kapatan taşların etkisini öğren.',task:'Önce bir kale, sonra fil, at ve piyon seç. Hedef kareleri karşılaştır; kendi taşlarının yolu kapattığına dikkat et.',focus:'At dışındaki taşlar aradaki taşların üzerinden geçemez. Piyonun hareketi ve taş alışı farklıdır.',quiz:{q:'Atın hareketini diğer taşlardan ayıran özellik nedir?',a:['Sadece çapraz gitmesi','L şeklinde gidip taşların üzerinden atlayabilmesi','Yalnızca bir kare düz gitmesi'],correct:1,why:'At iki kare bir yönde ve bir kare yana giderek L şeklinde hareket eder; aradaki taşlar onu engellemez.'}},
  sah:{goal:'Şah çekişi tanı ve şahı kurtarmanın üç temel yolunu öğren.',task:'Şahın çevresindeki güvenli kareleri incele. Bir şah çekişte kaçış, saldıran taşı alma ve araya girme seçeneklerini ayrı ayrı düşün.',focus:'Şah çekişine cevap vermeden başka bir hamle yapamazsın. At saldırısı araya taş koyarak engellenemez.',quiz:{q:'Şah çekildiğinde aşağıdakilerden hangisi geçerli bir savunma yolu olabilir?',a:['Şahı güvenli kareye taşımak','Şahı görmezden gelmek','Rakip şahı almak'],correct:0,why:'Şahı kaçırabilir, saldıran taşı alabilir veya çizgisel saldırılarda araya taş koyabilirsin.'}},
  acilis:{goal:'Açılışta merkez kontrolü, taş gelişimi ve rok arasındaki ilişkiyi öğren.',task:'Başlangıç konumunda e-piyonunu veya d-piyonunu sürmeyi dene. Ardından at ve fillerini geliştirebileceğin kareleri bul.',focus:'Açılışta aynı taşı gereksiz yere tekrar oynama; merkez ve şah güvenliğini birlikte düşün.',quiz:{q:'Açılışta genellikle hangi plan daha sağlıklıdır?',a:['Merkezi kontrol edip at ve fillerini geliştirmek','Veziri hemen tek başına saldırıya göndermek','Sadece kenar piyonlarını sürmek'],correct:0,why:'Merkez alan kazandırır; hafif taşların gelişimi ve zamanında rok, taşların koordinasyonunu ve şah güvenliğini artırır.'}},
  taktik:{goal:'Çatal, açmaz ve şiş gibi taktik motifleri ayırt et.',task:'Ders metnindeki üç motifi yeniden oku. Tahtada taşların aynı anda birden fazla hedefe saldırıp saldıramadığını ve arka arkaya dizilmiş değerli taşları kontrol et.',focus:'Taktik kombinasyonunu hesaplarken rakibin en güçlü savunmasını da bul.',quiz:{q:'Bir taşın aynı anda iki veya daha fazla hedefe saldırmasına ne denir?',a:['Çatal','Rok','Pat'],correct:0,why:'Çatalda tek bir taş aynı anda birden fazla hedefe saldırır; rakip çoğu zaman hepsini birden koruyamaz.'}},
  oyunsonu:{goal:'Oyun sonunda şahını aktif bir taşa dönüştür ve piyonlarını destekle.',task:'Şahını merkeze yaklaştırmayı dene. Piyonunu ilerletirken şahının onu nasıl destekleyebileceğini incele.',focus:'Oyun sonunda şahın aktifliği çoğu zaman belirleyicidir; şahı kenarda pasif bırakma.',quiz:{q:'Oyun sonunda şahını genellikle nasıl kullanmalısın?',a:['Merkeze yaklaştırıp piyonları desteklemek için','Köşede saklamak için','Kendi piyonlarından uzak tutmak için'],correct:0,why:'Şah merkezileşerek kendi piyonlarını destekler ve rakibin geçer piyonlarını durdurmaya yardım eder.'}},
  'gecer-piyon':{goal:'Geçer piyonu tanı ve kare kuralıyla yakalanıp yakalanamayacağını değerlendir.',task:'Piyonun terfi karesine kaç hamlede ulaşacağını düşün. Rakip şahın aynı sürede piyonun önünü kesip kesemeyeceğini hesapla.',focus:'Geçer piyonun önünde veya komşu sütunlarında onu durdurabilecek rakip piyon bulunmaz.',quiz:{q:'Kare kuralı neyi anlamaya yardım eder?',a:['Rakip şahın geçer piyonu yakalayıp yakalayamayacağını','Hangi taşın en değerli olduğunu','Rok hakkının olup olmadığını'],correct:0,why:'Kare kuralı, rakip şahın piyon terfi etmeden önce ona yetişip yetişemeyeceğini hızlıca değerlendirmeyi sağlar.'}},
  'tas-etkinligi':{goal:'Taşlarının yalnızca değerini değil, konumdaki etkinliğini de değerlendir.',task:'Açık sütunları, uzun çaprazları ve güçlü merkez karelerini incele. Hangi taşının daha iyi bir kareye ihtiyaç duyduğunu belirle.',focus:'Etkin taş daha fazla kare kontrol eder, hedeflere baskı kurar ve takım arkadaşlarına yardım eder.',quiz:{q:'Bir taşın etkinliğini artırmak için ne yapabilirsin?',a:['Onu daha iyi bir kareye yerleştirip açık hatlardan yararlanmak','Onu kendi piyonlarının arkasında kapatmak','Her durumda kenara taşımak'],correct:0,why:'Taşlar açık hatlarda, güçlü merkez karelerinde ve aktif çaprazlarda daha etkili olabilir.'}}
};
function lessonTeacher(l){
  const exact=LESSON_SPECIFIC[l.id];
  if(exact)return exact;
  const base=LESSON_TEACHERS[l.category||'Temel eğitim']||LESSON_TEACHERS['Temel eğitim'];
  // Ek mikro derslerde ortak, konu dışı bir uygulama/test göstermek yerine
  // her dersin kendi açıklamasından kısa bir hedef ve kontrol sorusu üret.
  const plain=String(l.body||'').replace(/<[^>]*>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
  const first=(plain.split(/(?<=[.!?])\s+/)[0]||plain).slice(0,190);
  const title=String(l.title||'Bu konu');
  const key=title.toLocaleLowerCase('tr');
  const tasks=[
    [/koordinat|kare|dosya|yatay sıra/,'Tahtada önce a1, sonra h8 karelerini bul. Ardından dersin anlattığı kare adlandırma kuralını kullanarak üç farklı kareyi sesli adlandır.'],
    [/piyon|terfi|geçerken|geçer|zincir|izole|çiftlenmiş/,'Piyon yapını incele. Hangi piyonun desteklendiğini, hangi karenin geride zayıflayacağını ve ilerlemenin rakibe ne kazandıracağını belirle.'],
    [/rok|şah güven|şah çek|kaçış|pat|mat|savun/,'Şahın güvenliğini kontrol et. Rakibin şah çekişlerini, kaçış karelerini ve tehdidi durdurabilecek yasal savunmaları sırayla incele.'],
    [/at |atın|atla|çatal/,'Atın bulunduğu kareden gidebileceği hedefleri incele. Aynı anda iki hedefe saldırabileceği kareleri ve rakibin olası cevabını ara.'],
    [/fil|çapraz|renk kompleksi/,'Filin çaprazlarını takip et. Kendi piyonlarının yolunu kapatıp kapatmadığını ve hangi uzun çaprazın etkin olduğunu belirle.'],
    [/kale|açık hat|yedinci yatay/,'Kalelerin açık veya yarı açık sütunlara ulaşma yollarını incele. Rakip şahın bulunduğu yatayda baskı kurmanın mümkün olup olmadığını değerlendir.'],
    [/vezir|açılış|gelişim|merkez|tempo/,'Merkez karelerini, gelişmemiş taşlarını ve şah güvenliğini birlikte değerlendir. Bir aday hamle seçip rakibin en güçlü cevabını da hesapla.'],
    [/taktik|açmaz|şiş|fed|saldırı|tehdit|kombinasyon/,'Önce şah çekişleri, taş alışlarını ve doğrudan tehditleri tara. Bulduğun fikrin rakibin en güçlü savunmasına karşı çalışıp çalışmadığını kontrol et.'],
    [/oyun sonu|şahı aktifleştir|piyon yarışı|kale oyun/,'Şahın merkezden uzaklığını ve piyonların terfi karelerine mesafesini karşılaştır. Her iki tarafın hamle sayısını hesaplayarak planını seç.'],
    [/plan|strateji|zayıf kare|karakol|profilaksi|proflaksi|iki zayıflık|koordinasyon/,'En az etkin taşını ve rakibin ana planını belirle. Taşını iyileştiren ve rakibin fikrini yavaşlatan iki aday hamleyi karşılaştır.']
  ];
  const match=tasks.find(([rx])=>rx.test(key));
  const task=match?match[1]:`“${title}” fikrini kendi oyunlarından bir konumda ara. Önce mevcut tehdidi belirle, sonra iki aday hamle bul ve rakibin en güçlü cevabını değerlendir.`;
  const correct=first||`Bu dersin temel konusu ${title.toLocaleLowerCase('tr')} fikridir.`;
  return {
    goal:`${title}: ${correct}`,
    task,
    focus:correct,
    quiz:{q:`“${title}” dersinin ana fikrini en iyi hangisi açıklar?`,a:[correct,'Her konumda aynı hamleyi yapmak ve rakibin planını dikkate almamak.','Taşların etkinliğini ve şah güvenliğini değerlendirmeden oynamak.'],correct:0,why:`Dersin açıklaması: ${correct}`}
  };
}
const lessonQuizCache = new Map();
function lessonQuiz(l) {
  if (lessonQuizCache.has(l.id)) return lessonQuizCache.get(l.id);
  const q = lessonTeacher(l).quiz, items = q.a.map((text, i) => ({text, ok: i === q.correct}));
  let seed = 0; for (const ch of String(l.id)) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [items[i], items[j]] = [items[j], items[i]]; }
  const out = {...q, a: items.map(x => x.text), correct: items.findIndex(x => x.ok)};
  lessonQuizCache.set(l.id, out); return out;
}
function lessonProgress() { try { const v=JSON.parse(localStorage.getItem(lessonProgressKey)||'[]'); return Array.isArray(v)?v:[]; } catch { return []; } }
const dailyStudyKey = 'frychess_daily_study_v1';
function localDayKey(date=new Date()) { return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`; }
function dailyStudyDays() { try { const v=JSON.parse(localStorage.getItem(dailyStudyKey)||'[]'); return Array.isArray(v)?[...new Set(v.filter(x=>/^\d{4}-\d{2}-\d{2}$/.test(x)))].sort().slice(-365):[]; } catch { return []; } }
function recordDailyStudy() { const days=dailyStudyDays(); const today=localDayKey(); if(!days.includes(today)){days.push(today);try{localStorage.setItem(dailyStudyKey,JSON.stringify(days.slice(-365)));}catch{}} }
function dailyStudyStats() {
  const days=new Set(dailyStudyDays()), today=localDayKey();
  const todayDone=days.has(today);
  const d=new Date(); if(!todayDone)d.setDate(d.getDate()-1);
  let streak=0;
  while(days.has(localDayKey(d))&&streak<365){streak++;d.setDate(d.getDate()-1);}
  const week=new Date(); week.setDate(week.getDate()-6);
  let weekDays=0; for(let i=0;i<7;i++){const x=new Date(week);x.setDate(x.getDate()+i);if(days.has(localDayKey(x)))weekDays++;}
  return {todayDone,streak,weekDays};
}
const weeklyTaskKey = 'frychess_weekly_tasks_v1';
const weeklyTaskOwnerKey = 'frychess_weekly_tasks_owner_v1';
function weeklyTaskStorageKey() { return user?.id ? `${weeklyTaskKey}:${user.id}` : weeklyTaskKey; }
function weeklyPeriodKey(date=new Date()) {
  const d=new Date(date.getFullYear(),date.getMonth(),date.getDate());
  d.setDate(d.getDate()-((d.getDay()+6)%7));
  return localDayKey(d);
}
function weeklyTaskData() {
  try {
    const storageKey = weeklyTaskStorageKey();
    let raw = JSON.parse(localStorage.getItem(storageKey) || 'null');
    // V97'den gelen eski cihaz kaydını yalnızca ilk hesap sahiplenir; başka hesaba taşınmasını engelle.
    if (user?.id && raw && !localStorage.getItem(weeklyTaskOwnerKey)) localStorage.setItem(weeklyTaskOwnerKey, user.id);
    if (user?.id && !raw) {
      const owner = localStorage.getItem(weeklyTaskOwnerKey);
      if (!owner) {
        const legacy = JSON.parse(localStorage.getItem(weeklyTaskKey) || 'null');
        if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) { raw = legacy; localStorage.setItem(storageKey, JSON.stringify(raw)); localStorage.removeItem(weeklyTaskKey); }
        localStorage.setItem(weeklyTaskOwnerKey, user.id);
      }
    }
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}
function markDailyPuzzle(id) { try { if (id === puzzleMod.dailyPuzzle(localDayKey()).id) localStorage.setItem(dailyPuzzleKey, localDayKey()); } catch {} }
function recordWeeklyTask(type,id) {
  if (type === 'puzzles') markDailyPuzzle(id);
  if(!['games','puzzles','lessons'].includes(type))return;
  const all=weeklyTaskData(),week=weeklyPeriodKey(),entry=all[week]||{games:[],puzzles:[],lessons:[]};
  const key=String(id||`${type}-${Date.now()}`).slice(0,160);
  if(!Array.isArray(entry[type]))entry[type]=[];
  if(!entry[type].includes(key))entry[type].push(key);
  all[week]=entry;
  Object.keys(all).sort().slice(0, Math.max(0,Object.keys(all).length-16)).forEach(k=>delete all[k]);
  try{localStorage.setItem(weeklyTaskStorageKey(),JSON.stringify(all));}catch{}
  // Account sync is authoritative; local storage is only an offline cache.
  syncProgress();
}
function weeklyTaskStats() {
  const e=weeklyTaskData()[weeklyPeriodKey()]||{};
  return [
    {key:'games',label:'Tamamlanmış oyun',target:5,icon:'♟',count:Array.isArray(e.games)?e.games.length:0},
    {key:'puzzles',label:'Çözülmüş bulmaca',target:15,icon:'🧩',count:Array.isArray(e.puzzles)?e.puzzles.length:0},
    {key:'lessons',label:'Tamamlanmış ders',target:3,icon:'📚',count:Array.isArray(e.lessons)?e.lessons.length:0}
  ];
}
function weeklyTasksMarkup() {
  const tasks=weeklyTaskStats(),total=tasks.reduce((n,t)=>n+Math.min(t.count,t.target),0),goal=tasks.reduce((n,t)=>n+t.target,0);
  return `<section class="card" style="margin:0 0 12px;border:1px solid var(--g)"><div class="rw"><b>Haftalık görevler</b><b>${total}/${goal}</b></div><p class="mu" style="font-size:12px;margin:4px 0 10px">Pazartesi–pazar · Her hafta yenilenir</p>${tasks.map(t=>{const pct=Math.min(100,Math.round(t.count/t.target*100));return `<div style="margin:10px 0"><div class="rw"><span>${t.icon} ${t.label}</span><b>${Math.min(t.count,t.target)}/${t.target}</b></div><div role="progressbar" aria-label="${t.label}" aria-valuemin="0" aria-valuemax="${t.target}" aria-valuenow="${Math.min(t.count,t.target)}" style="height:8px;background:var(--line);border-radius:8px;overflow:hidden;margin-top:6px"><div style="height:100%;width:${pct}%;background:var(--g);border-radius:8px"></div></div><div class="mu" style="font-size:11px;margin-top:3px">${pct===100?'Görev tamamlandı!':`${t.target-Math.min(t.count,t.target)} kaldı`}</div></div>`;}).join('')}<p class="mu" style="font-size:11px;margin:8px 0 0">${user?'İlerleme FRY Chess hesabına kaydedilir ve diğer cihazlarında da görünür.':'Görev ilerlemesini hesabında saklamak için giriş yap.'} Tamamlanan oyunlar, doğru çözülen bulmacalar ve dersler sayılır.</p></section>`;
}
function lessonsShow() {
  const done=lessonProgress();
  const search=(document.querySelector('#lessonsearch')?.value||'').trim().toLocaleLowerCase('tr');
  const category=document.querySelector('#lessoncategory')?.value||'all';
  const visible=FRY_LESSONS.map((l,i)=>({...l,index:i})).filter(l=>(category==='all'||(l.category||'Temel eğitim')===category)&&(!search||`${l.title} ${l.level} ${l.category||'Temel eğitim'} ${l.body.replace(/<[^>]*>/g,' ')}`.toLocaleLowerCase('tr').includes(search)));
  const pct=Math.round(done.filter(id=>FRY_LESSONS.some(l=>l.id===id)).length/FRY_LESSONS.length*100);
  const cards=[];
  const validDone=done.filter(id=>FRY_LESSONS.some(l=>l.id===id)).length;
  const academyXP=validDone*100+dailyStudyStats().streak*10;
  const milestones=[{n:0,label:'Başlangıç'},{n:100,label:'İlk adım'},{n:400,label:'Düzenli öğrenci'},{n:800,label:'İleri öğrenci'},{n:FRY_LESSONS.length*100,label:'Akademi ustası'}];
  const xpLevel=milestones.slice().reverse().find(m=>academyXP>=m.n)||milestones[0],nextMilestone=milestones.find(m=>m.n>academyXP);
  const studyStreak=dailyStudyStats().streak, earnedBadges=[{n:1,label:'İlk ders',icon:'📘',ok:validDone>=1},{n:4,label:'Düzenli öğrenci',icon:'🥈',ok:validDone>=4},{n:8,label:'İleri öğrenci',icon:'🥇',ok:validDone>=8},{n:14,label:'İki haftalık seri',icon:'🔥',ok:studyStreak>=14},{n:30,label:'Bir aylık seri',icon:'🏅',ok:studyStreak>=30}];
  cards.push(`<div class="card" style="margin-bottom:12px"><div class="rw"><b>Akademi ilerlemen</b><b>${validDone}/${FRY_LESSONS.length}</b></div><div style="height:8px;background:var(--line);border-radius:8px;overflow:hidden;margin-top:9px"><div style="height:100%;width:${pct}%;background:var(--g);border-radius:8px"></div></div><p class="mu" style="font-size:12px;margin:7px 0 0">${pct}% tamamlandı · ${FRY_LESSONS.length} eğitim başlığı</p><div class="rw" style="margin-top:10px"><b>${xpLevel.label}</b><span>${academyXP} XP</span></div>${nextMilestone?`<p class="mu" style="font-size:12px;margin:5px 0 0">${nextMilestone.n-academyXP} XP sonraki seviyeye</p>`:'<p class="mu" style="font-size:12px;margin:5px 0 0">Bütün akademi seviyeleri tamamlandı.</p>'}<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px">${earnedBadges.map(b=>`<span style="padding:5px 8px;border-radius:8px;border:1px solid var(--line);opacity:${b.ok?1:.45}" title="${b.ok?'Kazanıldı':'Henüz kazanılmadı'}">${b.icon} ${b.label}</span>`).join('')}</div></div>`);
  const badge=validDone>=FRY_LESSONS.length?'🏆 Akademi ustası':validDone>=8?'🥇 İleri öğrenci':validDone>=4?'🥈 Düzenli öğrenci':validDone>=1?'🥉 İlk adım':'🌱 Başlangıç';cards.push(`<div class="card"><b>${badge}</b><p class="mu" style="margin:6px 0 0">${validDone} ders tamamlandı. ${validDone>=FRY_LESSONS.length?'Akademinin tamamını bitirdin!':`Bir sonraki aşamaya ilerlemek için derslerini sürdür.`}</p><p class="mu" style="font-size:12px;margin:6px 0 0">Her ders 100 XP, çalışma serisi her gün için 10 XP kazandırır.</p></div>`);
  if(!search&&category==='all'){
    const daily=dailyStudyStats(), next=FRY_LESSONS.find(l=>!done.includes(l.id));
    const dailyAction=next?`<button class="go" data-a="lesson:${esc(next.id)}" style="width:100%;margin-top:10px">${daily.todayDone?'Sıradaki derse devam et':'Bugünkü dersine başla'} · ${esc(next.title)}</button>`:`<button class="go" data-a="puzzles" style="width:100%;margin-top:10px">Taktik antrenmanına geç</button>`;
    cards.push(`<section class="card" style="margin:0 0 12px;border:1px solid var(--g)"><div class="rw"><b>Günlük antrenman</b><b>${daily.todayDone?'1 / 1 tamamlandı':'0 / 1 tamamlandı'}</b></div><div style="height:8px;background:var(--line);border-radius:8px;overflow:hidden;margin-top:9px"><div style="height:100%;width:${daily.todayDone?100:0}%;background:var(--g);border-radius:8px"></div></div><div class="rw" style="margin-top:10px"><span>🔥 ${daily.streak} günlük seri</span><span>Son 7 gün: ${daily.weekDays}/7</span></div><p class="mu" style="font-size:12px;margin:6px 0 0">${daily.todayDone?'Bugünkü hedef tamamlandı. Seriyi korumak için yarın tekrar çalış.':'Bugün bir dersi tamamla; günlük hedefin dolsun.'}</p>${dailyAction}<button data-a="puzzles" style="width:100%;margin-top:7px">220 bulmacayla taktik çalış</button></section>`);
  }
  if(!search&&category==='all')cards.push(`<button data-a="puzzles" style="display:block;width:100%;text-align:left;margin:0 0 12px;padding:14px;border:1px solid var(--g);background:var(--card)"><div class="rw"><b>Mat molası · Karışık antrenman</b><span class="mu" style="white-space:nowrap;margin:0">220 bulmaca</span></div><div class="mu" style="font-size:12px;margin-top:5px">85 mat ve 135 çevrimiçi taktik tek akışta karışır. İnternet bağlantısı gerekir.</div></button>`);
  let lastCategory='';
  visible.forEach(l=>{const cat=l.category||'Temel eğitim';if(cat!==lastCategory){cards.push(`<h3 style="margin:16px 0 8px">${esc(cat)}</h3>`);lastCategory=cat;}cards.push(`<button data-a="lesson:${esc(l.id)}" style="display:block;width:100%;text-align:left;margin:0 0 8px;padding:14px;border:1px solid var(--line);background:var(--card)"><div class="rw"><b>${l.index+1}. ${esc(l.title)}</b><span>${done.includes(l.id)?'Tamamlandı':''}</span></div><div class="mu" style="font-size:12px;margin-top:5px">${esc(l.level)} · ${esc(l.time)} · ${done.includes(l.id)?'Tamamlandı':'Başlanmadı'}</div></button>`);});
  if(!visible.length)cards.push('<p class="mu">Bu aramayla eşleşen ders bulunamadı.</p>');
  $('#lessonlist').innerHTML=cards.join('');show('lessons');
}
function lessonBoardDraw(){
  const root=$('#lessonboard');if(!root||!lessonGame)return;
  const board=lessonGame.board(),targets=new Set();
  if(lessonSelected){try{for(const m of lessonGame.moves({square:lessonSelected,verbose:true}))targets.add(m.to)}catch{}}
  root.innerHTML=board.map((rank,r)=>rank.map((p,c)=>{const sq='abcdefgh'[c]+(8-r),light=(r+c)%2===0,piece=p?`<img alt="" src="${PIECE_DIR()}${p.color}${p.type.toUpperCase()}.svg">`:'';return `<button type="button" class="lesson-square ${light?'light':'dark'} ${lessonSelected===sq?'selected':''} ${targets.has(sq)?'target':''}" data-lsq="${sq}" aria-label="${sq}">${piece}</button>`}).join('')).join('');
  const status=$('#lessonboardstatus');if(status)status.textContent=lessonBoardMessage||'Serbest çalışma tahtası: Bu derste özel hazırlanmış bir örnek konum yok. Taşları seçerek konuyu kendin dene.';
}
function lessonBoardTap(sq){
  if(!lessonGame)return;
  const piece=lessonGame.get(sq);
  if(lessonSelected){
    const moving=lessonGame.get(lessonSelected),promotes=moving?.type==='p'&&((moving.color==='w'&&sq[1]==='8')||(moving.color==='b'&&sq[1]==='1'));
    try{const played=lessonGame.move({from:lessonSelected,to:sq,...(promotes?{promotion:'q'}:{})});if(played){lessonSelected=null;lessonLastMove=played;lessonBoardMessage=`${played.color==='w'?'Beyaz':'Siyah'}: ${played.san}. Bu hamle yasal. Şimdi tahtadaki yeni tehditleri ve açık kareleri incele.`;lessonBoardDraw();return;}}catch{}
  }
  lessonSelected=piece&&piece.color===lessonGame.turn()?sq:null;
  lessonBoardMessage=lessonSelected?`${sq} karesindeki ${piece.type==='p'?'piyon':({k:'şah',q:'vezir',r:'kale',b:'fil',n:'at'}[piece.type])} seçildi. İşaretli kareler yasal hedefleridir.`:'Bu karede sıradaki oyuncuya ait taş yok veya seçimi kaldırdın.';
  lessonBoardDraw();
}
document.addEventListener('click',e=>{const s=e.target.closest('[data-lsq]');if(s)lessonBoardTap(s.dataset.lsq)});
document.addEventListener('input',e=>{if(e.target?.id==='lessonsearch')lessonsShow();});
document.addEventListener('change',e=>{if(e.target?.id==='lessoncategory')lessonsShow();});
function lessonRenderGuide(){
  const l=FRY_LESSONS.find(x=>x.id===currentLessonId);if(!l)return;
  const t=lessonTeacher(l),q=lessonQuiz(l);
  $('#lessonbody').innerHTML=`<div class="lesson-path"><div class="lesson-step active"><b>1 · Öğren</b><span>Öğretmen anlatımı</span></div><div class="lesson-step"><b>2 · İncele</b><span>Tahtada gözlem</span></div><div class="lesson-step"><b>3 · Uygula</b><span>Kendi denemen</span></div><div class="lesson-step"><b>4 · Kontrol</b><span>Kısa bilgi testi</span></div></div><section class="card lesson-teacher"><div class="lesson-kicker">FRY CHESS ÖĞRETMENİ · ${esc(l.category||'Temel eğitim')}</div><h2>Bugünkü hedefin</h2><p>${esc(t.goal)}</p><h2>Konuyu öğren</h2><div class="lesson-original">${l.body}</div><div class="lesson-focus"><b>Akılda tut</b><p>${esc(t.focus)}</p></div></section><section class="card"><h2>Tahtada görev</h2><p>${esc(t.task)}</p><p class="mu">Tahtadaki hamleler yasal hamle kontrolünden geçer. Bu bölüm serbest deneme alanıdır; doğru hamle ezberletmek yerine konumu incelemeni sağlar.</p></section><section class="card lesson-quiz"><div class="lesson-kicker">ÖĞRENDİKLERİNİ KONTROL ET</div><h2>${esc(q.q)}</h2><div id="lessonanswers">${q.a.map((a,i)=>`<button class="lesson-answer" data-a="lessonanswer:${i}">${String.fromCharCode(65+i)}. ${esc(a)}</button>`).join('')}</div><div id="lessonquizfeedback" aria-live="polite"></div></section>`;
  $('#lessonboardstatus').textContent='Bir taş seç. Gidebileceği kareler işaretlenir; hedef kareye dokunarak hamle yap.';
}
function lessonOpen(id){
  const l=FRY_LESSONS.find(x=>x.id===id);if(!l)return;
  currentLessonId=id;lessonSelected=null;lessonLastMove=null;lessonBoardMessage='Serbest çalışma tahtası: Bu derste özel hazırlanmış bir örnek konum yok. Taşları seçerek konuyu kendin dene.';lessonQuizPassed=false;lessonHintOpen=false;
  $('#lessoncount').textContent=`${FRY_LESSONS.findIndex(x=>x.id===id)+1} / ${FRY_LESSONS.length}`;$('#lessontitle').textContent=l.title;
  const lessonIndex=FRY_LESSONS.findIndex(x=>x.id===id),prev=$('#lessonprev'),next=$('#lessonnext');
  if(prev)prev.disabled=lessonIndex<=0;if(next)next.disabled=lessonIndex>=FRY_LESSONS.length-1;
  lessonGame=new Chess(l.fen.replaceAll('_',' '));show('lessondetail');lessonRenderGuide();lessonBoardDraw();
  const complete=$('#lessoncomplete');if(complete){complete.disabled=true;complete.textContent='Önce bilgi kontrolünü tamamla';}
}
function lessonAnswer(i){
  const l=FRY_LESSONS.find(x=>x.id===currentLessonId);if(!l)return;const q=lessonQuiz(l),box=$('#lessonquizfeedback');
  if(i===q.correct){lessonQuizPassed=true;box.innerHTML=`<div class="lesson-correct"><b>Doğru cevap!</b><p>${esc(q.why)}</p></div>`;const b=$('#lessoncomplete');if(b){b.disabled=false;b.textContent='Dersi tamamla ve ilerlemeyi kaydet';}}
  else{box.innerHTML=`<div class="lesson-tryagain"><b>Henüz değil. Bir daha düşün.</b><p>İpucu: ${esc(lessonTeacher(l).focus)}</p></div>`;}
}
function lessonNavigate(delta){const i=FRY_LESSONS.findIndex(x=>x.id===currentLessonId),target=FRY_LESSONS[i+delta];if(target)lessonOpen(target.id);}
function lessonComplete(){if(!currentLessonId||!lessonQuizPassed)return;const done=lessonProgress();if(!done.includes(currentLessonId)){done.push(currentLessonId);localStorage.setItem(lessonProgressKey,JSON.stringify(done));syncProgress();}recordWeeklyTask('lessons',currentLessonId);recordDailyStudy();lessonsShow();}
function lessonResetBoard(){const l=FRY_LESSONS.find(x=>x.id===currentLessonId);if(l){lessonGame=new Chess(l.fen.replaceAll('_',' '));lessonSelected=null;lessonLastMove=null;lessonBoardMessage='Konum başlangıç haline döndü. Görevi yeniden dene.';lessonBoardDraw();}}
function lessonUndoBoard(){if(lessonGame&&lessonGame.undo()){lessonSelected=null;lessonBoardMessage='Son hamle geri alındı. Yeniden deneyebilirsin.';lessonBoardDraw();}}

puzzleMod.initPuzzles({PC:{toString:()=>PIECE_DIR()},show,onSolved:id=>recordWeeklyTask('puzzles',id)});

// ===== Oturum =====
async function loadProf() {
  prof = null;
  if (user) {
    for (let i = 0; i < 4 && !prof; i++) {
      if (!navigator.onLine) break;
      try { const r = await Promise.race([sb.from('profiles').select('*').eq('id', user.id).maybeSingle(), new Promise(res => setTimeout(() => res(null), 6000))]); prof = r?.data || null; } catch {}
      if (!prof) await new Promise(r => setTimeout(r, 600));
    }
  }
  try {
    if (prof) localStorage.setItem('echess_prof', JSON.stringify(prof));
    else if (user) { const c = JSON.parse(localStorage.getItem('echess_prof') || 'null'); if (c && c.id === user.id) prof = c; }
  } catch {}
  if (user && prof) { socialSub(); socialRefresh(true); syncProgress(); } else if (!user) socialUnsub();
  if (mode || onlineVar.isOnlineVariantActive()) return; // oyun ekranındayken (token yenilenmesi vb.) menüye atma
  home();
  if (prof) resume();
  resumePractice();
}
async function resume() {
  const id = localStorage.getItem(SAVE);
  if (gid || !user) return;
  let data = null;
  if (id) {
    const res = await sb.from('chess_games').select('*').eq('id', id).maybeSingle();
    data = res.data || null;
  }
  // Local match ID may be missing after browser storage cleanup. Recover the newest
  // active game from the user's own participant rows (RLS remains authoritative).
  if (!data) {
    try {
      const res = await sb.from('chess_games').select('*').eq('status', 'playing')
        .or(`white_id.eq.${user.id},black_id.eq.${user.id}`).order('updated_at', {ascending:false}).limit(10);
      data = (res.data || []).find(r => r.status === 'playing' && [r.white_id, r.black_id].includes(user.id)) || null;
    } catch {}
  }
  if (!data || data.status !== 'playing' || ![data.white_id, data.black_id].includes(user.id)) {
    if (id) localStorage.removeItem(SAVE);
    onlineResumeRow = null; home(); return;
  }
  localStorage.setItem(SAVE, data.id);
  onlineResumeRow = data;
  home();
}


// Cihaz saati sapması: Supabase yanıtındaki Date başlığıyla sunucu saati farkı ölçülür (okunamazsa 0 kalır).
let clockSkew = 0, skewAt = 0, skewKnown = false;
async function measureSkew() {
  if (!ONLINE_OK || !navigator.onLine || Date.now() - skewAt < 120000) return;
  skewAt = Date.now();
  try {
    const t0 = Date.now(), r = await fetch(SUPABASE_URL + '/rest/v1/', {method: 'HEAD', headers: {apikey: SUPABASE_ANON_KEY}, cache: 'no-store'});
    const d = r.headers.get('date'); if (!d) return;
    const t1 = Date.now(), srv = Date.parse(d); if (!isFinite(srv)) return;
    const skew = (t0 + t1) / 2 - srv - 500;   // Date saniye hassasiyetinde (yuvarlanmış); ortalama yarım saniye düzeltmesi
    clockSkew = Math.abs(skew) > 3000 ? skew : 0; skewKnown = true; // 3 sn altı sapmayı yok say
  } catch {}
}
const srvNow = () => Date.now() - clockSkew;
// ===== İlerleme senkronu (ders + mat bulmacası): Supabase auth user_metadata içinde saklanır, ek tablo gerekmez =====
const PROGRESS_KEYS = {lessons: lessonProgressKey, mat: 'frychess_mat_puzzles_v1'};
const readSet = k => { try { const v = JSON.parse(localStorage.getItem(k) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
let progressSyncing = false, progressSyncAgain = false;
async function syncProgress() {
  if (!user || !ONLINE_OK || !navigator.onLine) return;
  if (progressSyncing) { progressSyncAgain = true; return; }
  progressSyncing = true;
  try {
    const {data, error} = await sb.auth.getUser();
    if (error || !data?.user || data.user.id !== user?.id) return;
    const meta = data.user.user_metadata || {}, remote = meta.progress || {}, merged = {};
    let changedRemote = false;
    for (const [name, key] of Object.entries(PROGRESS_KEYS)) {
      const local = readSet(key), rem = Array.isArray(remote[name]) ? remote[name] : [];
      const union = [...new Set([...rem, ...local])];
      merged[name] = union;
      if (union.length !== local.length) { try { localStorage.setItem(key, JSON.stringify(union)); } catch {} }
      if (union.length !== rem.length) changedRemote = true;
    }
    // Haftalık görevler Supabase Auth hesabının user_metadata.progress alanında tutulur.
    // Aynı hesapla başka cihazdan girişte yerel ve bulut kayıtları birleştirilir; hiçbir cihaz diğerini ezmez.
    const localWeekly = weeklyTaskData();
    const remoteWeekly = remote.weeklyTasks && typeof remote.weeklyTasks === 'object' && !Array.isArray(remote.weeklyTasks) ? remote.weeklyTasks : {};
    const weekKeys = [...new Set([...Object.keys(remoteWeekly), ...Object.keys(localWeekly)])].filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort().slice(-16);
    const weeklyMerged = {};
    for (const week of weekKeys) {
      const entry = {};
      for (const type of ['games','puzzles','lessons']) {
        const rem = Array.isArray(remoteWeekly[week]?.[type]) ? remoteWeekly[week][type].filter(x => typeof x === 'string').slice(0,500) : [];
        const loc = Array.isArray(localWeekly[week]?.[type]) ? localWeekly[week][type].filter(x => typeof x === 'string').slice(0,500) : [];
        entry[type] = [...new Set([...rem, ...loc])].slice(0,500);
        if (entry[type].length !== rem.length) changedRemote = true;
      }
      weeklyMerged[week] = entry;
    }
    merged.weeklyTasks = weeklyMerged;
    if (JSON.stringify(localWeekly) !== JSON.stringify(weeklyMerged)) {
      try { localStorage.setItem(weeklyTaskStorageKey(), JSON.stringify(weeklyMerged)); } catch {}
    }
    if (JSON.stringify(remoteWeekly) !== JSON.stringify(weeklyMerged)) changedRemote = true;
    if (changedRemote) await sb.auth.updateUser({data: {progress: merged}});
  } catch {} finally {
    progressSyncing = false;
    if (progressSyncAgain) { progressSyncAgain = false; queueMicrotask(() => syncProgress()); }
  }
}
addEventListener('online', () => { syncProgress(); measureSkew(); });
measureSkew();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') syncProgress(); });
// AÇILIŞ: oturum doğrulaması beklenmez. Süresi dolmuş token (örn. 2 saat çevrimdışı) ile Supabase yenilemeyi 30 sn'ye kadar denerken ekran boş kalıyordu.
// Önce yerel oturum + önbellekteki profille ekran hemen açılır, sunucu doğrulaması arkada yapılır.
setTimeout(() => {
  user = cachedAuthUser();
  try { const c = JSON.parse(localStorage.getItem('echess_prof') || 'null'); prof = (user && c && c.id === user.id) ? c : null; } catch { prof = null; }
  if (!mode) { home(); resumePractice(); }
  Promise.race([sb.auth.getSession(), new Promise(r => setTimeout(() => r(null), 10000))]).then(res => {
    if (!res) return;                                   // yanıt yok (internet yok / zayıf): yerel oturumla devam
    const u = res.data?.session?.user || null, err = res.error;
    if (!u && err && (err.name === 'AuthRetryableFetchError' || /fetch|network|timeout/i.test(err.message || ''))) return;
    if (u && user && u.id === user.id) { user = u; if (prof) { socialSub(); socialRefresh(true); syncProgress(); resume(); syncPracticeQueue(); } else loadProf(); }
    else if (u) { user = u; loadProf(); syncPracticeQueue(); }
    else if (user && navigator.onLine) { user = null; loadProf(); }   // sunucu oturumu gerçekten geçersiz saydı
  }).catch(() => {});
}, 0);
sb.auth.onAuthStateChange((_e, s) => { if (_e === 'INITIAL_SESSION') return; setTimeout(() => {
  // Token yenileme / metadata güncelleme (ilerleme senkronu) aynı kullanıcıda ekranı sıfırlamasın: ders veya bulmacadan ana menüye atma.
  if ((_e === 'TOKEN_REFRESHED' || _e === 'USER_UPDATED') && s?.user && user && s.user.id === user.id) { user = s.user; return; } user = s?.user || ((!navigator.onLine && _e !== 'SIGNED_OUT') ? (user || cachedAuthUser()) : null); loadProf(); syncPracticeQueue(); }, 0); });

const dailyPuzzleKey = 'frychess_daily_puzzle_done_v1';
function dailyPuzzleDone() { try { return localStorage.getItem(dailyPuzzleKey) === localDayKey(); } catch { return false; } }
function miniBoardHtml(fen) {
  const rows = String(fen).split(' ')[0].split('/'); let out = '';
  rows.forEach((row, r) => { let f = 0; for (const ch of row) { if (/\d/.test(ch)) { for (let i = 0; i < +ch; i++, f++) out += `<i class="${(r + f) % 2 ? 'd' : 'l'}"></i>`; } else { const col = ch === ch.toUpperCase() ? 'w' : 'b'; out += `<i class="${(r + f) % 2 ? 'd' : 'l'}"><img src="${PIECE_DIR()}${col}${ch.toUpperCase()}.svg" alt=""></i>`; f++; } } });
  return `<div class="qm-mini" aria-hidden="true">${out}</div>`;
}
function home() {
  rectorSelecting = false;
  const ICON = {
    bot:'<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01M9 16.5h6"/></svg>',
    users:'<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><circle cx="17" cy="9" r="2.5"/><path d="M17 14c2.5 0 4.5 1.7 4.5 5"/></svg>',
    book:'<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"/></svg>',
    cap:'<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11.4v4.6c0 1.6 2.7 3 6 3s6-1.4 6-3v-4.6"/><path d="M22 9v6"/></svg>',
    globe:'<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/></svg>'
  };
  const initial = esc((prof?.display_name || prof?.username || 'F').slice(0,1).toUpperCase());
  const chip = prof
    ? `<button class="chip" data-a="settings" aria-label="Profil ve ayarlar"><span class="avatar">${initial}</span><span class="chip-t">${esc(prof.display_name || prof.username)}<small>ELO ${prof.elo}</small></span></button>`
    : '<button class="chip chip-login" data-a="login">Giriş yap</button>';
  const botPractice = readPractice('bot');
  const localPractice = readPractice('local');
  const botResume = botPractice && !botPractice.rector && botPractice.moves?.length
    ? `<div class="card" style="margin-top:10px"><b>${botPractice.botR} seviyesinde yarım maç bulundu</b><button class="go" data-a="continuepractice:bot" style="width:100%;margin-top:8px">Bu maça devam et</button></div>` : '';
  const resumeInfo = onlineResumeRow
    ? {t: 'Çevrimiçi maç', d: `Rakip: ${esc(onlineResumeRow.white_id===user?.id?onlineResumeRow.black_name:onlineResumeRow.white_name)}`, a: 'continueonline'}
    : (botPractice?.rector && botPractice.moves?.length) ? {t: 'REKTÖR maçı', d: `${botPractice.moves.length} hamle oynandı`, a: 'continuepractice:bot'}
    : (botPractice && botPractice.moves?.length) ? {t: 'Bilgisayara karşı', d: `${esc(botPractice.botR)} seviyesi · ${botPractice.moves.length} hamle oynandı`, a: 'continuepractice:bot'}
    : (localPractice?.moves?.length) ? {t: 'İki kişilik maç', d: `${localPractice.moves.length} hamle oynandı`, a: 'continuepractice:local'} : null;
  let introPanel;
  if (resumeInfo) {
    introPanel = `<section class="v118-intro v118-intro-dyn"><div class="v118-intro-copy"><small>DEVAM ET</small><h1>${resumeInfo.t}</h1><p>${resumeInfo.d}</p><button class="go" data-a="${resumeInfo.a}">Maça devam et</button></div><div class="v118-ornament" aria-hidden="true">♜</div></section>`;
  } else {
    const dp = puzzleMod.dailyPuzzle(localDayKey()), solvedToday = dailyPuzzleDone();
    introPanel = `<section class="v118-intro v118-intro-dyn"><div class="v118-intro-copy"><small>GÜNÜN BULMACASI</small><h1>${dp.side === 'b' ? 'Siyah' : 'Beyaz'} oynar,<br>${dp.mateIn === 1 ? 'tek hamlede' : dp.mateIn + ' hamlede'} mat.</h1><p>${solvedToday ? 'Bugünkü bulmacayı çözdün ✓ Yarın yenisi gelir.' : 'Her gün yeni bir mat bulmacası.'}</p><button class="go" data-a="dailypuzzle">${solvedToday ? 'Tekrar çöz' : 'Çöz'}</button></div>${miniBoardHtml(dp.fen)}</section>`;
  }
  $('#home').innerHTML = `<div class="v118-shell">
    <header class="v118-header"><div class="v118-brand"><img src="./icon-192.png" alt=""><span>FRY<span>CHESS</span></span></div>${chip}</header>
    ${introPanel}
    <section class="v118-mainmodes"><button class="v118-primarymode" data-a="botselect"><span class="v118-modeglyph">♟</span><span><b>Bilgisayara karşı</b><small>Seviye ve varyant seç</small></span><i>↗</i></button>
    <div class="v118-duo"><button data-a="online"><span class="v118-modeglyph">⌁</span><b>Çevrimiçi</b><small>Rakip bul</small><i>↗</i></button><button data-a="newlocal"><span class="v118-modeglyph">♙</span><b>İki kişilik</b><small>Aynı cihazda</small><i>↗</i></button></div>
    <button class="v118-rector" data-a="rectorselect"><span>✦</span><div><b>REKTÖR</b><small>Öğretmenli oyun</small></div><i>↗</i></button></section>
    <div id="botdifficulty" class="card hide v118-botbox"><div class="rw"><b>Bot seviyesi</b><b id="botrating">1400</b></div><div id="botcat" class="mu" style="margin:4px 0 10px">Orta</div><input id="botrange" type="range" min="250" max="3200" step="50" value="1400"><div class="rw mu range-ends"><span>250</span><span>3200</span></div><label for="botpersonality" style="display:block;margin:12px 0 5px;font-weight:700">Bot karakteri</label><select id="botpersonality" class="field" style="width:100%;padding:10px;border-radius:10px;background:var(--card);color:var(--fg);border:1px solid var(--g)"><option value="balanced">Dengeli</option><option value="aggressive">Saldırgan</option><option value="defensive">Savunmacı</option><option value="tricky">Tuzakçı</option><option value="strategic">Stratejik</option></select><div id="botresume">${botResume}</div><button class="go" data-a="botstart" id="botstartbutton">Bu seviyede oyna</button></div>
    <section class="v118-match"><header><b>Hızlı eşleşme</b><button type="button" class="qm-variant" data-a="qmmenu" aria-haspopup="true" aria-expanded="${qmMenuOpen}">${esc(VARIANT_LABEL[chvar] || VARIANT_LABEL.standard)} <span aria-hidden="true">▾</span></button></header>${qmMenuOpen ? `<div class="qm-menu" role="menu">${Object.keys(VARIANT_LABEL).map(k => `<button type="button" role="menuitemradio" aria-checked="${k===chvar}" class="${k===chvar?'on':''}" data-a="qmvar:${k}">${esc(VARIANT_LABEL[k])}</button>`).join('')}</div>` : ''}<div class="card online-card"><div class="seg">${seg(tc, 'tc')}</div>${chvar === 'standard' ? '<button class="go" data-a="online">Rakip bul</button>' : `<button class="go" data-a="variantquick:${chvar}">Bu varyantı oyna</button><p class="qm-note">Çevrimiçi varyant maçları arkadaş daveti ile oynanır.</p>`}<button class="ghostbtn" data-a="friends">Arkadaş maçı kur</button></div></section>
    <p class="credits">Bot seviyeleri yaklaşık değerlerdir. Taş seti: Colin M. L. Burnett (CC BY-SA 3.0 / GPL), kral taşı değiştirilmiştir.</p>
  </div>`;
  show('home');
  const personality = $('#botpersonality');
  if (personality) personality.value = localStorage.getItem('fry_bot_personality') || 'balanced';
}
// V116: conventional defaults for general preferences (missing storage values use these).
const PREF_DEFAULTS = {
  echess_coordinates: '1', echess_highlight: '1', echess_board_focus: '0', echess_show_legal: '1', echess_hints: '1',
  echess_autoqueen: '0', echess_confirm_resign: '1', echess_confirm_draw: '1', echess_confirm_menu: '1', echess_quick_restart: '0',
  echess_compact: '0', echess_large_controls: '0', echess_tap_controls: '1', echess_click_move: '1', echess_show_captured: '1', echess_show_clock: '1', echess_auto_scroll: '0', echess_notation: '1',
  echess_animations: '1', echess_reduce_motion: '0', echess_sound_moves: '1'
};
function prefValue(key) { return localStorage.getItem(key) ?? PREF_DEFAULTS[key] ?? '1'; }
function prefIsOn(key) { return prefValue(key) !== '0'; }
function prefApplyEffects() {
  document.body.classList.toggle('reduce-motion-pref', prefValue('echess_reduce_motion')==='1' || prefValue('echess_animations')==='0');
  document.body.classList.toggle('large-controls-pref', prefValue('echess_large_controls')==='1');
  document.body.classList.toggle('compact-pref', prefValue('echess_compact')==='1');
  document.body.classList.toggle('no-coordinates-pref', prefValue('echess_coordinates')==='0');
  document.body.classList.toggle('no-highlight-pref', prefValue('echess_highlight')==='0');
  document.body.classList.toggle('no-legal-pref', prefValue('echess_show_legal')==='0' || prefValue('echess_hints')==='0');
  document.body.classList.toggle('no-captured-pref', prefValue('echess_show_captured')==='0');
  document.body.classList.toggle('no-clock-pref', prefValue('echess_show_clock')==='0');
  document.body.classList.toggle('no-notation-pref', prefValue('echess_notation')==='0');
  document.body.classList.toggle('no-animations-pref', prefValue('echess_animations')==='0' || prefValue('echess_reduce_motion')==='1');
  document.body.classList.toggle('board-focus-pref', prefValue('echess_board_focus')==='1');
  document.body.classList.toggle('no-tap-pref', prefValue('echess_tap_controls')==='0');
  document.body.classList.toggle('no-clickmove-pref', prefValue('echess_click_move')==='0');
}
async function settingsShow() {
  // V112: General gameplay preferences are available without an account. Account-only profile actions remain gated.
  show('settings');
  await syncProgress();
  $('#evalpanel').classList.toggle('on', evalEnabled);
  $('#evalgamepanel').classList.toggle('on', evalEnabled && evalAllowed());
  $('#evaltoggle').textContent = 'Pozisyon değerlendirmesi: ' + (evalEnabled ? 'Açık' : 'Kapalı');
  const gameEvalToggle = document.getElementById('evaltoggle-game');
  if (gameEvalToggle) { gameEvalToggle.textContent = 'Analiz: ' + (evalEnabled ? 'Açık' : 'Kapalı'); gameEvalToggle.setAttribute('aria-pressed', String(evalEnabled)); }
  { const mb = document.querySelector('#settings [data-a="mute"]'); if (mb) { mb.textContent = muted ? 'Ses kapalı' : 'Ses açık'; mb.setAttribute('aria-pressed', String(!muted)); } }
    $('#settingsprofile').innerHTML = (user && prof ? `${weeklyTasksMarkup()}<div class="card"><div class="profileline" style="margin-bottom:12px"><span class="avatar">${esc((prof.display_name||prof.username||'E').slice(0,1).toUpperCase())}</span><span><b>${esc(prof.display_name||prof.username)}</b><br><small style="color:var(--mut)">@${esc(prof.username)} · Oyuncu ID: <b>${esc(prof.public_id||'atanıyor')}</b></small></span></div><label>Görünen ad</label><input id="displayname" maxlength="40" value="${esc(prof.display_name||prof.username)}" placeholder="Görünen ad"><label>Hakkımda</label><textarea id="profilebio" maxlength="180" placeholder="Kendinden bahset" style="width:100%;min-height:82px;background:var(--bg);color:var(--fg);border:0;border-radius:10px;padding:12px">${esc(prof.bio||'')}</textarea><button class="go" data-a="profilesave">Profili kaydet</button><div class="mu">ELO ${prof.elo} · ${prof.games||0} maç · ${prof.wins||0} galibiyet</div></div>` : `<div class="card"><p>Oyun ayarlarını giriş yapmadan değiştirebilirsin. Profil ve hesap özellikleri için giriş yap.</p><button data-a="login">Giriş yap</button></div>`);
  const prefGroups = [
    ['Tahta', [['echess_coordinates','Tahta koordinatları','Karelerin kenarındaki harf ve sayıları göster'],['echess_highlight','Son hamleyi vurgula','Son hamlenin karelerini işaretle'],['echess_board_focus','Tahta odağı','Tahtayı oyun alanında öne çıkar'],['echess_show_legal','Yasal hamle vurgusu','Hamle hedeflerini göster'],['echess_hints','Hamle ipuçları','Oynanabilir hamleleri göster']]],
    ['Oyun', [['echess_autoqueen','Otomatik vezir','Piyon terfisinde doğrudan vezir seç'],['echess_confirm_resign','Çekilme onayı','Çekilmeden önce onay iste'],['echess_confirm_draw','Beraberlik onayı','Beraberlik teklifinde onay iste'],['echess_confirm_menu','Menüye dönüş onayı','Maçtan menüye çıkarken onay iste'],['echess_quick_restart','Tekrar başlat kısayolu','Tekrar başlatma seçeneğini kullan']]],
    ['Görünüm ve kontroller', [['echess_compact','Kompakt arayüz','Oyun alanındaki boşlukları azalt'],['echess_large_controls','Büyük kontrol düğmeleri','Düğmeleri daha kolay dokunulur yap'],['echess_tap_controls','Dokunmatik kontrol','Dokunma ile kontrol tercihlerini etkinleştir'],['echess_click_move','Tıklayarak hamle yap','Taş seçip hedef kareye tıklama'],['echess_show_captured','Alınan taşları göster','Alınan taşları oyun alanında göster'],['echess_show_clock','Saatleri göster','Oyun saatlerini göster'],['echess_auto_scroll','Hamle sonrası kaydır','Hamle sonrası ilgili alana kaydır'],['echess_notation','Hamle notasyonu','Hamle kayıtlarını göster']]],
    ['Ses ve hareket', [['echess_animations','Hamle animasyonları','Taş hareket animasyonlarını kullan'],['echess_reduce_motion','Hareketleri azalt','Animasyonları azalt'],['echess_sound_moves','Hamle sesleri','Hamlelerde ses kullan']]]
  ];
  const prefHTML = prefGroups.map(([heading,items])=>`<section class="pref-group"><h3>${heading}</h3>${items.map(([k,label,desc])=>{const on=prefIsOn(k);return `<button class="pref-row" data-a="pref" data-v="${k}" aria-checked="${on}" role="switch"><span class="pref-copy"><b>${label}</b><small>${desc}</small></span><span class="pref-switch ${on?'on':''}" aria-hidden="true"><i></i></span></button>`}).join('')}</section>`).join('');
  let prefContainer=document.getElementById('extraPrefs'); if(prefContainer) prefContainer.innerHTML=prefHTML; prefApplyEffects();
  $('#settingsmsg').textContent='';
  const theme=localStorage.getItem('echess_theme')||'system'; document.querySelectorAll('[data-a^="theme:"]').forEach(b=>b.classList.toggle('active',b.dataset.a.split(':')[1]===theme));
  const brd=localStorage.getItem('echess_board')||'gri'; document.querySelectorAll('[data-a^="board:"]').forEach(b=>b.classList.toggle('active',b.dataset.a.split(':')[1]===brd));
}

let leaderboardVariant = 'standard';
const LEADERBOARD_VARIANTS = {standard:'Genel Sıralama',chess960:'Satranç960',crazyhouse:'Çılgın Satranç',fryzar:'FRY Zar'};
async function lbShow(variant = leaderboardVariant) {
  leaderboardVariant = Object.hasOwn(LEADERBOARD_VARIANTS, variant) ? variant : 'standard';
  show('lb');
  const table = $('#lbt');
  const selector = $('#lbvariant');
  if (selector) selector.value = leaderboardVariant;
  if (leaderboardVariant === 'standard') {
    const {data, error} = await sb.from('profiles').select('public_id,username,display_name,elo').order('elo', {ascending: false}).limit(50);
    if (error) { table.innerHTML = '<tr><td>Sıralama yüklenemedi. Bağlantını kontrol et.</td></tr>'; return; }
    table.innerHTML = '<tr><th>#</th><th>Oyuncu</th><th>ELO</th></tr>' + (data || []).map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.display_name || p.username)}<br><small style="color:var(--mut)">${esc(p.public_id||'')}</small></td><td>${Number(p.elo)||1200}</td></tr>`).join('');
    return;
  }
  const {data, error} = await sb.from('variant_ratings').select('user_id,variant,elo,profiles:profiles!variant_ratings_user_id_fkey(public_id,username,display_name)').eq('variant', leaderboardVariant).order('elo', {ascending:false}).limit(50);
  if (error) {
    table.innerHTML = '<tr><td>Varyant sıralaması henüz etkinleştirilmedi. Supabase SQL kurulumu gerekli.</td></tr>';
    return;
  }
  table.innerHTML = '<tr><th>#</th><th>Oyuncu</th><th>ELO</th></tr>' + (data || []).map((r,i) => {
    const p = r.profiles || {};
    return `<tr><td>${i+1}</td><td>${esc(p.display_name || p.username || 'Oyuncu')}<br><small style="color:var(--mut)">${esc(p.public_id||'')}</small></td><td>${Number.isFinite(Number(r.elo)) ? Number(r.elo) : 800}</td></tr>`;
  }).join('');
  if (!data?.length) table.innerHTML += '<tr><td colspan="3" style="text-align:center;color:var(--mut)">Henüz oyuncu kaydı bulunamadı.</td></tr>';
}

// ===== YENİ EKLENDİ: Oyuncu arama, oyuncu profili/istatistik ve maç geçmişi =====
let previousPlayerView = 'fr';
function gameOpponent(row, uid) {
  const white = row.white_id === uid;
  return {name: white ? row.black_name : row.white_name, id: white ? row.black_id : row.white_id,
    date: row.updated_at || row.created_at};
}
function resultFor(row, uid) {
  const r = String(row.result ?? '').trim().toLowerCase();
  if (r === 'd' || r === 'draw') return 'Berabere';
  const W = r === 'w' || r === 'white', B = r === 'b' || r === 'black';
  if (!W && !B) return 'Sonuçsuz'; // V148: sonucu olmayan/bilinmeyen kayıt artık mağlubiyet sayılmaz
  const won = (W && row.white_id === uid) || (B && row.black_id === uid);
  return won ? 'Galibiyet' : 'Mağlubiyet';
}
// V148: Bilgisayar maçında kullanıcının rengi. Eskiden white_name === kullanıcı adı karşılaştırılıyordu;
// kayıtta görünen ad tutulduğu için galibiyetler mağlubiyet görünüyordu. Artık rakip adından türetilir.
const practiceWhite = row => row.mode === 'bot' ? !/^(REKTÖR · )?Bilgisayar\b/.test(String(row.white_name || '')) : true;
const practiceMine = row => row.mode === 'bot' ? (practiceWhite(row) ? 'w' : 'b') : '';
function gameCard(row, uid) {
  const op = gameOpponent(row, uid), date = op.date ? new Date(op.date).toLocaleString('tr-TR') : '';
  return `<div class="card"><div class="rw"><b>${esc(op.name || 'Bilinmeyen oyuncu')}</b><b>${esc(resultFor(row,uid))}</b></div><div class="mu">${date} · ${esc(row.tc || '?')} dk${isVariantRow(row) ? ' · ' + esc(VARIANT_LABEL[row.variant] || row.variant) + ' · varyant puanı hesaplanır' : ''}</div><div style="display:flex;justify-content:flex-end;margin-top:8px"><button data-a="${isVariantRow(row) ? 'reviewvariant' : 'reviewgame'}" data-id="${esc(row.id)}" style="background:var(--g);color:white;padding:8px 12px;font-weight:700">${isVariantRow(row) ? 'Maçı izle' : 'Maçı incele'}</button></div></div>`;
}
function practiceCard(row) {
  const date = row.created_at ? new Date(row.created_at).toLocaleString('tr-TR') : '';
  const result = row.result === 'd' ? 'Berabere' : row.mode === 'local' ? (row.result === 'w' ? 'Beyaz kazandı' : 'Siyah kazandı') : ((row.result === practiceMine(row)) ? 'Galibiyet' : 'Mağlubiyet');
  return `<div class="card"><div class="rw"><b>${esc(row.opponent_name || (row.mode === 'local' ? '2 kişilik maç' : 'Bilgisayar'))}</b><b>${esc(result)}</b></div><div class="mu">${date} · ${row.mode === 'local' ? 'Yerel maç' : 'Bilgisayar maçı'}</div><div style="display:flex;justify-content:flex-end;margin-top:8px"><button data-a="${row.localOnly ? 'reviewlocal' : 'reviewpractice'}" data-id="${esc(row.id)}" style="background:var(--g);color:white;padding:8px 12px;font-weight:700">Maçı incele</button></div></div>`;
}
async function playerShow(id, back='fr') {
  previousPlayerView=back; show('player');
  $('#playername').textContent='Oyuncu profili'; $('#playerstats').textContent='Yükleniyor…';
  const {data:p,error}=await sb.from('profiles').select('id,username,display_name,bio,elo,wins,losses,draws').eq('id',id).maybeSingle();
  if (error || !p) { $('#playerstats').textContent='Oyuncu bulunamadı veya profil görüntüleme izni yok.'; return; }
  $('#playername').textContent=p.display_name||'@'+p.username;
  const played=(+p.wins||0)+(+p.losses||0)+(+p.draws||0), rate=played ? Math.round((+p.wins||0)*100/played) : 0;
  const winRate=played?Math.round((+p.wins||0)*100/played):0,drawRate=played?Math.round((+p.draws||0)*100/played):0,lossRate=played?Math.round((+p.losses||0)*100/played):0;
  $('#playerstats').innerHTML=`<div class="card player-hero"><div class="profileline"><span class="avatar player-avatar">${esc((p.display_name||p.username||'E').slice(0,1).toUpperCase())}</span><span><b>${esc(p.display_name||p.username)}</b><br><small class="mu" style="margin:0">@${esc(p.username)}</small>${p.bio?`<p class="player-bio">${esc(p.bio)}</p>`:''}</span></div><div class="elo-hero"><span>ELO</span><b>${Number(p.elo)||0}</b></div></div><div class="stats-grid"><div class="card stat-tile"><small>Oynanan</small><b>${played}</b></div><div class="card stat-tile"><small>Galibiyet</small><b>${+p.wins||0}</b></div><div class="card stat-tile"><small>Mağlubiyet</small><b>${+p.losses||0}</b></div><div class="card stat-tile"><small>Beraberlik</small><b>${+p.draws||0}</b></div></div><div class="card"><div class="rw"><b>Sonuç dağılımı</b><b>%${rate} galibiyet</b></div><div class="result-meter"><i style="width:${winRate}%;background:#72b34b"></i><i style="width:${drawRate}%;background:#d2b65a"></i><i style="width:${lossRate}%;background:#d76a62"></i></div><div class="rw mu"><span>Galibiyet ${winRate}%</span><span>Beraberlik ${drawRate}%</span><span>Mağlubiyet ${lossRate}%</span></div></div>`;
  const {data:games}=await sb.from('chess_games').select('id,white_id,black_id,white_name,black_name,white_rating,black_rating,result,status,tc,created_at,updated_at').eq('status','finished').eq('variant','standard').or(`white_id.eq.${id},black_id.eq.${id}`).order('updated_at',{ascending:false}).limit(100);
  const {data:practice}=id===user?.id ? await sb.from('practice_games').select('*').eq('user_id',id).order('created_at',{ascending:false}).limit(100) : {data:[]};
  const results=(games||[]).map(r=>resultFor(r,id));
  let streak=0, bestStreak=0;
  for (const result of results) { if (result==='Galibiyet') { streak++; bestStreak=Math.max(bestStreak,streak); } else streak=0; }
  const badges=[];
  if ((+p.wins||0)>0) badges.push(['1','İlk zafer','İlk maç galibiyetini aldın']);
  if (bestStreak>=5) badges.push(['5','5 maç serisi','En az 5 maçlık galibiyet serisi']);
  if (played>=100) badges.push(['100','100 maç','100 tamamlanmış maça ulaştın']);
  const {data:eloHistory}=await sb.from('elo_history').select('elo,recorded_at').eq('user_id',id).order('recorded_at',{ascending:true}).limit(200);
  let eloVals=(eloHistory||[]).map(r=>Number(r.elo)).filter(Number.isFinite),eloLabel='Kaydedilmiş gerçek ELO değişimleri';
  if(!eloVals.length){const eloRows=(games||[]).filter(r=>(id===r.white_id?r.white_rating:r.black_rating)!=null&&Number.isFinite(Number(id===r.white_id?r.white_rating:r.black_rating))).slice().reverse();eloVals=eloRows.map(r=>Number(id===r.white_id?r.white_rating:r.black_rating));eloLabel='Geçmiş maçlardaki maç öncesi ELO değerleri';}
  if(eloVals.length>1){
    const min=Math.min(...eloVals),max=Math.max(...eloVals),span=Math.max(1,max-min),pts=eloVals.map((v,i)=>`${(i/(eloVals.length-1))*300},${90-((v-min)/span)*75}`).join(' ');
    $('#playerstats').innerHTML += `<div class="card"><b>ELO geçmişi</b><div class="mu" style="margin:4px 0 8px">${eloLabel}</div><svg viewBox="0 0 300 100" style="width:100%;height:110px;background:#141414;border-radius:8px" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="#ffffff" stroke-width="2.5" vector-effect="non-scaling-stroke"/>${eloVals.map((v,i)=>`<circle cx="${(i/(eloVals.length-1))*300}" cy="${90-((v-min)/span)*75}" r="2.5" fill="#ebecd0"/>`).join('')}</svg><div class="rw mu"><span>${min} ELO</span><span>${max} ELO</span></div></div>`;
  } else $('#playerstats').innerHTML += '<div class="card mu">ELO grafiği için yeterli geçmiş kaydı henüz yok.</div>';
  const buckets={};
  for(const r of (games||[])){
    const side=id===r.white_id?'Beyaz':'Siyah',key=side+' · '+(r.tc||'?')+' dk';
    const b=buckets[key]||(buckets[key]={g:0,m:0,d:0}); const result=resultFor(r,id); b.g+=result==='Galibiyet'?1:0; b.m+=result==='Mağlubiyet'?1:0; b.d+=result==='Berabere'?1:0;
  }
  const bucketRows=Object.entries(buckets).map(([k,v])=>`<div class="rw"><span>${esc(k)}</span><b>${v.g}G · ${v.m}M · ${v.d}B</b></div>`).join('');
  $('#playerstats').innerHTML += `<div class="card"><b>Renk ve süre istatistikleri</b>${bucketRows||'<p class="mu">Henüz veri yok.</p>'}</div>`;
  $('#playerstats').innerHTML += `<div class="card"><b>Başarı rozetleri</b><div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">${badges.length ? badges.map(([ico,name,desc])=>`<span title="${esc(desc)}" style="border:1px solid var(--line);border-radius:12px;padding:8px 10px">${ico} ${esc(name)}</span>`).join('') : '<span class="mu">Henüz rozet kazanılmadı. İlk galibiyetinle başla!</span>'}</div></div>`;
}
async function historyShow() {
  show('history'); $('#historylist').textContent='Yükleniyor…';
  if (!user) { let local=[];try{local=JSON.parse(localStorage.getItem('echess_local_games_v1')||'[]')}catch{} $('#historylist').innerHTML=local.length?local.map(practiceCard).join(''):'<p class="mu">Cihazda kayıtlı maç yok.</p>'; return; }
  const {data,error}=await sb.from('chess_games').select('id,white_id,black_id,white_name,black_name,result,status,tc,variant,created_at,updated_at').eq('status','finished').or(`white_id.eq.${user.id},black_id.eq.${user.id}`).order('updated_at',{ascending:false}).limit(100);
  if (error) {
    let local=[];try{local=JSON.parse(localStorage.getItem('echess_local_games_v1')||'[]').filter(x=>!x.user_id||x.user_id===user.id)}catch{}
    $('#historylist').innerHTML='<p class="mu">Çevrimiçi maç geçmişi şu an yüklenemedi (internet yok olabilir). Cihazdaki maçların aşağıda.</p>'+local.map(practiceCard).join('');
    return;
  }
  const {data:practice}=await sb.from('practice_games').select('*').eq('user_id',user.id).order('created_at',{ascending:false}).limit(100);
  let local=[];try{local=JSON.parse(localStorage.getItem('echess_local_games_v1')||'[]').filter(x=>!x.user_id||x.user_id===user.id)}catch{}
  const cloudIds=new Set((practice||[]).map(r=>r.id)); local=local.filter(x=>!cloudIds.has(x.id));
  const all=[...(data||[]).map(row=>({kind:'online',row})),...(practice||[]).map(row=>({kind:'practice',row})),...local.map(row=>({kind:'local',row}))].sort((a,b)=>new Date(b.row.updated_at||b.row.created_at)-new Date(a.row.updated_at||a.row.created_at));
  $('#historylist').innerHTML=all.length ? all.map(x=>x.kind==='online'?gameCard(x.row,user.id):practiceCard(x.row)).join('') : '<p class="mu">Henüz tamamlanmış maçın yok.</p>';
}

// ===== Uygunsuz isim filtresi (istemci tarafı) =====
// STEMS: harfler birleştirilince içinde geçmesi yasak. EXACT: yalnızca tek başına bir kelime olarak yasak
// (kayak, Amina, Nazım gibi masum adları yanlışlıkla engellememek için). Listeyi ihtiyaca göre genişlet.
const BAD_STEMS = ['orospu','orospi','siktir','sikik','sikis','sikim','yarrak','dalyarak','amcik','aminakoy','aminakod','gotveren','ibne','pezevenk','kahpe','fahise','kaltak','gavat','yavsak','fuck','shit','bitch','whore','slut','pussy','nigger','nigga','faggot','hitler','porn'];
const BAD_EXACT = ['cunt','cunts','sik','amk','aq','pic','pust','yarak','sex','dick','nazi'];
function badName(s) {
  const tr = {'ı':'i','ş':'s','ö':'o','ü':'u','ç':'c','ğ':'g','İ':'i'};
  const leet = {'0':'o','1':'i','3':'e','4':'a','5':'s','7':'t','8':'b','9':'g','@':'a','$':'s'};
  const t = String(s || '').replace(/[ıİşöüçğ]/g, c => tr[c]).toLowerCase().replace(/[01345789@$]/g, c => leet[c]);
  const squashed = t.replace(/[^a-z]/g, '');
  if (BAD_STEMS.some(w => squashed.includes(w))) return true;
  return t.split(/[^a-z]+/).filter(Boolean).some(w => BAD_EXACT.includes(w));
}

async function auth(up) {
  const raw = $('#u').value.trim(), u = raw.toLowerCase(), p = $('#p').value, e = $('#err');
  e.textContent = '';
  if (p.length < 6) return e.textContent = 'Şifre en az 6 karakter olmalı.';
  if (up) {
    if (!/^[a-z0-9_]{3,16}$/.test(u)) return e.textContent = 'Kayıt için 3–16 karakterlik kullanıcı adı kullan: a-z, 0-9, _';
    if (badName(u)) return e.textContent = 'Bu kullanıcı adı uygun değil. Başka bir ad dene.';
    // E-posta kullanıcı adından bağımsız ve benzersiz: aynı kullanıcı adıyla birden fazla oyuncu açılabilir (V20).
    const em = `${crypto.randomUUID()}@${AUTH_EMAIL_DOMAIN}`;
    let r;
    try { r = await sb.auth.signUp({email: em, password: p, options: {data: {username: u}}}); }
    catch { return e.textContent = 'İnternet yok. Kayıt için bağlantı gerekli.'; }
    if (r.error) return e.textContent = 'Kayıt olmadı. Kullanıcı adını ve bağlantını kontrol et.';
    if (!r.data.session) return e.textContent = 'Hesap oluşturuldu. Oturum açmak için e-posta doğrulaması gerekebilir.';
    $('#p').value = '';
    return;
  }
  try {
    if (/^ECH-\d{6,}$/i.test(raw)) {
      const {data, error} = await sb.functions.invoke('login-by-id', {body:{player_id:raw.toUpperCase(), password:p}});
      if (error || !data?.access_token || !data?.refresh_token) return e.textContent = 'Oyuncu ID veya şifre hatalı.';
      const session = await sb.auth.setSession({access_token:data.access_token, refresh_token:data.refresh_token});
      if (session.error) return e.textContent = 'Oturum açılamadı. Tekrar dene.';
    } else {
      if (!/^[a-z0-9_]{3,16}$/.test(u)) return e.textContent = 'Kullanıcı adını veya ECH-000125 biçimindeki Oyuncu ID’ni gir.';
      const {data, error} = await sb.functions.invoke('login-by-id', {body:{username:u, password:p}});
      if (error || !data?.access_token || !data?.refresh_token) {
        let amb = false;
        try { const j = await error?.context?.json?.(); amb = j?.error === 'ambiguous_username'; } catch {}
        return e.textContent = amb ? 'Bu kullanıcı adı ve şifreyle birden fazla hesap eşleşti. Oyuncu ID’n (ECH-000125) ile giriş yap.' : 'Kullanıcı adı veya şifre hatalı. Aynı adı kullanan başka oyuncu varsa Oyuncu ID’n (ECH-000125) ile giriş yapmayı dene.';
      }
      const session = await sb.auth.setSession({access_token:data.access_token, refresh_token:data.refresh_token});
      if (session.error) return e.textContent = 'Oturum açılamadı. Tekrar dene.';
    }
  } catch { return e.textContent = 'İnternet bağlantısı yok veya giriş servisine ulaşılamadı.'; }
  $('#p').value = '';
}

// ===== Arkadaşlar =====
const rpc = async (fn, args) => { try { const r = await sb.rpc(fn, args); return r.error ? {error: r.error} : {data: r.data}; } catch { return {error: {message: 'offline'}}; } };
const rerr = e => !e ? '' : e.message === 'offline' ? 'İnternet yok.' : e.code === 'PGRST202' ? 'Arkadaşlık sunucu fonksiyonu bulunamadı. Supabase API şemasını yenileyip tekrar dene.' : 'İşlem başarısız, tekrar dene.';
const fmsg = (t, ok) => { const e = $('#frm'); e.textContent = t || ''; e.style.color = ok ? 'var(--g)' : '#e5736f'; };
const fId = f => f.requester_id === user.id ? f.addressee_id : f.requester_id;
const fName = f => { const id = fId(f), p = soc.pr[id]; return p ? (p.display_name || p.username || (f.requester_id === user.id ? f.addressee_name : f.requester_name)) : (f.requester_id === user.id ? f.addressee_name : f.requester_name); };

function chHTML() {
  return soc.ch.filter(c => c.to_id === user.id).map(c => `<div class="card"><b>${esc(c.from_name)}</b> seni ${esc(c.tc)} dk'lık <b>${esc(VARIANT_LABEL[c.variant || 'standard'] || 'Standart Satranç')}</b> maçına davet ediyor${(c.variant || 'standard') !== 'standard' ? '<br><small style="color:var(--mut)">Genel ELO etkilenmez; bu varyantın puanı hesaplanır.</small>' : ''}<div class="row"><button class="go" data-a="chacc:${esc(c.id)}">Kabul</button><button class="go" style="background:#3d3a36" data-a="chdec:${esc(c.id)}">Reddet</button></div></div>`).join('');
}
function frRender() {
  if (!user || !prof) return;
  $('#frch').innerHTML = chHTML();
  const inc = soc.fs.filter(f => f.status === 'pending' && f.addressee_id === user.id);
  const out = soc.fs.filter(f => f.status === 'pending' && f.requester_id === user.id);
  const fl = soc.fs.filter(f => f.status === 'accepted').sort((a, b) => fName(a).localeCompare(fName(b)));
  let h = `<div class="card"><p style="color:var(--mut);font-size:13px;margin:0 2px 8px">Arkadaşların seni kullanıcı adı veya bağlantınla ekleyebilir.</p><b>${esc(prof.display_name||prof.username)}</b><div class="row" style="align-items:center;gap:8px;margin-top:8px"><code>${esc(prof.public_id||prof.username)}</code><button class="sm" data-a="shareprofile">Profil bağlantısını paylaş</button></div></div>`;
  if (inc.length) h += '<h2>Gelen istekler</h2>' + inc.map(f => `<div class="card rw"><b>${esc(f.requester_name)}</b><span class="fb"><button class="go sm" data-a="frok:${esc(f.id)}">Kabul</button><button class="sm" data-a="frno:${esc(f.id)}">Reddet</button></span></div>`).join('');
  h += '<h2>Arkadaşlarım</h2>' + (fl.length ? fl.map(f => { const p = soc.pr[fId(f)]; return `<div class="card rw"><span><b>${esc(fName(f))}</b>${p ? `<i class="mu">${esc(p.elo)}</i>` : ''}</span><span class="fb"><button class="sm" data-a="player:${esc(fId(f))}">Profil</button><button class="go sm" data-a="chs:${esc(fId(f))}">Meydan oku</button><button class="sm" data-a="frdel:${esc(f.id)}" aria-label="Çıkar">Çıkar</button></span></div>`; }).join('') : '<p style="color:var(--mut);margin:4px 2px">Henüz arkadaşın yok. Yukarıya bir kullanıcı adı yazıp ekle.</p>');
  if (out.length) h += '<h2>Gönderilen istekler</h2>' + out.map(f => `<div class="card rw"><span><b>${esc(f.addressee_name)}</b><i class="mu">yanıt bekleniyor</i></span><button class="sm" data-a="frdel:${esc(f.id)}">İptal</button></div>`).join('');
  $('#frl').innerHTML = h;
  frSearchRender();
}
async function frShow(note) {
  if (!user || !prof) { show('auth'); $('#err').textContent = 'Arkadaş eklemek ve meydan okumak için giriş yap.'; return; }
  show('fr');
  $('#frtc').innerHTML = seg(tc, 'ftc');
  frVarRender();
  $('#fu').value = '';
  const inviteId = new URLSearchParams(location.search).get('friend');
  if (inviteId && /^ECH-\d{6,}$/i.test(inviteId)) { $('#fu').value = inviteId.toUpperCase(); setTimeout(() => { if (view === 'fr' && $('#fu').value === inviteId.toUpperCase()) frSearch(); }, 250); }
  frRes = null;
  $('#frs').innerHTML = '';
  fmsg(note || '');
  await socialRefresh(true);
  frRender();
}


async function socialRefresh(force) {
  if (!user || !ONLINE_OK) return;
  try {
    const [f, c] = await Promise.all([
      sb.from('friendships').select('*'),
      sb.from('friend_challenges').select('*').eq('status', 'pending').gt('created_at', new Date(srvNow() - 125000).toISOString())
    ]);
    if (f.error || c.error) return;
    const fs = f.data || [], ids = fs.filter(x => x.status === 'accepted').map(fId), pr = {};
    if (ids.length) { const {data} = await sb.from('profiles').select('id,username,display_name,elo').in('id', ids); (data || []).forEach(p => pr[p.id] = p); }
    soc = {fs, pr, ch: c.data || []};
  } catch { return; }
  const sig = JSON.stringify(soc);
  if (sig === socSig && !force) return;
  socSig = sig;
  if (view === 'home') home(); else if (view === 'fr') frRender();
}
function socialSub() {
  if (sch || !ONLINE_OK || !user) return;
  try {
    sch = sb.channel('social-' + user.id)
      .on('postgres_changes', {event: '*', schema: 'public', table: 'friend_challenges'}, () => { socialRefresh(); chalCheck(); })
      .on('postgres_changes', {event: '*', schema: 'public', table: 'friendships'}, () => socialRefresh())
      .subscribe();
  } catch { sch = null; }
}
async function socialUnsub() {
  const c = sch; sch = null; soc = {fs: [], pr: {}, ch: []}; socSig = ''; frRes = null;
  if (c) { try { await sb.removeChannel(c); } catch {} }
}
let frRes = null, frSearchSeq = 0;
async function frSearch() {
  const seq = ++frSearchSeq;
  const raw = $('#fu').value.trim().replace(/^@/, ''), q = raw.toLowerCase();
  if (q.length < 2) { frRes = null; frSearchRender(); return fmsg('En az 2 karakter yaz.'); }
  fmsg('');
  // Oyuncu ID araması tam eşleşmedir; ID'yi username üzerinde bulanık arama yapma.
  const isPublicId = /^ECH-\d{6,}$/i.test(raw);
  const query = isPublicId
    ? sb.from('profiles').select('id,public_id,username,display_name,elo').eq('public_id', raw.toUpperCase()).neq('id', user?.id || '').limit(1)
    : sb.from('profiles').select('id,public_id,username,display_name,elo').ilike('username', `%${q}%`).neq('id', user?.id || '').order('elo', {ascending: false}).limit(30);
  try {
    const {data, error} = await query;
    // Kullanıcı daha yeni bir arama yaptıysa eski sorgu sonuçlarını ekrana yazma.
    if (seq !== frSearchSeq) return;
    if (error) { frRes = null; frSearchRender(); return fmsg(isPublicId ? 'Oyuncu ID aranamadı.' : 'Oyuncular yüklenemedi, tekrar dene.'); }
    frRes = data || [];
    if (!frRes.length) fmsg('Oyuncu bulunamadı.');
    frSearchRender();
  } catch {
    if (seq !== frSearchSeq) return;
    frRes = null; frSearchRender();
    fmsg('Arama bağlantısı kurulamadı, tekrar dene.');
  }
}

function frSearchRender() {
  const el = $('#frs'); if (!el) return;
  if (!frRes || !user) { el.innerHTML = ''; return; }
  el.innerHTML = frRes.map(p => {
    const f = soc.fs.find(x => fId(x) === p.id);
    const btn = !f ? `<button class="go sm" data-a="fadd:${esc(p.id)}">Arkadaş ekle</button>`
      : f.status === 'accepted' ? '<button class="sm" disabled>Arkadaşsınız</button>'
      : f.requester_id === user.id ? '<button class="sm" disabled>İstek gönderildi</button>'
      : `<button class="go sm" data-a="frok:${esc(f.id)}">Kabul et</button>`;
    return `<div class="card rw"><span style="min-width:0;overflow:hidden"><b>${esc(p.display_name||'@'+p.username)}</b><i class="mu">@${esc(p.username)} · ${esc(p.public_id||'')} · ${Number(p.elo)||0} ELO</i></span><span class="fb"><button class="sm" data-a="player:${esc(p.id)}">Profil</button>${btn}</span></div>`;
  }).join('');
}
function frAddId(id) {
  const p = (frRes || []).find(x => x.id === id);
  if (p) frAddName(p.public_id || p.username);
}
async function frAddName(u) {
  if (u === prof.username || u === prof.public_id) return fmsg('Kendini ekleyemezsin :)');
  const r = await rpc('send_friend_request', {p_target: u});
  if (r.error) return fmsg(rerr(r.error));
  const M = {sent: ['İstek gönderildi.', 1], accepted: ['Artık arkadaşsınız!', 1], already: ['Zaten arkadaşsınız.', 0], pending: ['İstek zaten gönderilmiş.', 0], not_found: ['Böyle bir kullanıcı yok.', 0], self: ['Kendini ekleyemezsin :)', 0], ambiguous: ['Bu kullanıcı adı birden fazla hesapla eşleşiyor. Oyuncu ID kullan.', 0]}[r.data] || ['İşlem başarısız.', 0];
  fmsg(M[0], M[1]);
  socialRefresh(true);
}
async function sendChal(fid) {
  if (!ONLINE_OK || !navigator.onLine) return ask('Arkadaşınla oynamak için internet gerekli.', 'Tamam', true);
  if (!chalSendGate.enter()) return;
  const f = soc.fs.find(x => x.status === 'accepted' && fId(x) === fid);
  const sentVariant = chvar, sentTc = tc;
  try {
    const r = await rpc('send_challenge', {p_friend: fid, p_tc: sentTc, p_variant: sentVariant});
    if (r.error || !r.data || r.data.error || !r.data.id) {
      fmsg(r.error ? rerr(r.error) : r.data && r.data.error === 'not_friends' ? 'Önce arkadaş olmalısınız.' : 'Davet gönderilemedi.');
      return;
    }
    const challengeId = r.data.id;
    // İstek sürerken kullanıcı arkadaş ekranından çıktıysa arkada bekleyen davet bırakma.
    if (shouldCancelLateChallenge(view, challengeId)) {
      const cancelled = await rpc('cancel_challenge', {p_cid: challengeId});
      // Arkadaş tam o anda kabul ettiyse maçı kaçırmamak için kabul edilmiş daveti normal akışa ver.
      if (cancelled.data === 'accepted') { chal = challengeId; chalBusy = false; await chalCheck(); }
      return;
    }
    chal = challengeId; chalBusy = false;
    show('wait'); $('#wh').textContent = 'Cevap bekleniyor…';
    $('#wtxt').textContent = `${f ? fName(f) : 'Arkadaşın'} · ${sentTc} dk · ${VARIANT_LABEL[sentVariant]} · davet gönderildi (2 dk geçerli)`;
    clearInterval(chalT); chalT = setInterval(chalCheck, 2000);
  } finally {
    chalSendGate.leave();
  }
}
async function cancelChal() {
  const id = chal; clearInterval(chalT); chal = null;
  if (!id) return null;
  const r = await rpc('cancel_challenge', {p_cid: id});
  return r.data || null;
}
async function chalCheck() {
  if (!chal || chalBusy) return;
  const id = chal; chalBusy = true;
  try {
    const {data: c} = await sb.from('friend_challenges').select('*').eq('id', id).maybeSingle();
    if (chal !== id || !c) return;
    if (c.status === 'accepted' && c.game_id) {
      const {data: gm} = await sb.from('chess_games').select('*').eq('id', c.game_id).maybeSingle();
      if (!gm || chal !== id) return;
      clearInterval(chalT); chal = null;
      if (isVariantRow(gm)) return openVariantOnline(gm);
      gid = gm.id; started = true; sub(gid); start('online', gm);
    } else if (c.status === 'declined' || c.status === 'cancelled' || (c.status === 'pending' && srvNow() - new Date(c.created_at).getTime() > 125000)) {
      const why = c.status === 'declined' ? c.to_name + ' daveti reddetti.' : c.to_name + ' cevap vermedi, davet sona erdi.';
      await cancelChal(); frShow(why);
    }
  } catch {} finally { chalBusy = false; }
}
async function acceptChal(id) {
  const r = await rpc('accept_challenge', {p_cid: id});
  if (r.error || !r.data) { await ask(r.error ? rerr(r.error) : 'Davet süresi dolmuş ya da iptal edilmiş.', 'Tamam', true); socialRefresh(true); return; }
  if (isVariantRow(r.data)) return openVariantOnline(r.data);
  gid = r.data.id; started = true; sub(gid); start('online', r.data);
}

setInterval(() => { if (user && document.visibilityState === 'visible' && (view === 'home' || view === 'fr')) socialRefresh(); }, 6000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && user) { socialRefresh(); chalCheck(); } });

// ===== Tıklamalar =====
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target?.id === 'fu') frSearch(); });

document.addEventListener('change', e => {
  if (e.target?.id === 'botpersonality') localStorage.setItem('fry_bot_personality', e.target.value);
  if (e.target?.id === 'lbvariant') lbShow(e.target.value);
});
document.addEventListener('input', e => {
  if (e.target?.id !== 'botrange') return;
  const r = +e.target.value;
  $('#botrating').textContent = r;
  $('#botcat').textContent = CATS.find(([n, arr]) => arr.includes(r))?.[0] || (r < 850 ? 'Başlangıç' : r < 1300 ? 'Orta' : r < 1700 ? 'Gelişmiş' : r < 2100 ? 'İleri' : r < 2500 ? 'Uzman' : r < 2900 ? 'Usta' : 'Büyükusta');
  const snap = readPractice('bot');
  const matches = snap && snap.rector === rectorSelecting && snap.botR === r && snap.moves?.length;
  $('#botresume').innerHTML = matches ? `<div class="card" style="margin-top:10px"><b>${r} seviyesinde yarım maç bulundu</b><button class="go" data-a="continuepractice:bot" style="width:100%;margin-top:8px">Bu maça devam et</button></div>` : '';
});
document.addEventListener('variant-exit', () => home());

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const [a, v0] = b.dataset.a.split(':'); const v = v0 !== undefined ? v0 : b.dataset.id; // V30-3: Maçı incele butonları kimliği data-id'de taşır
  if (a === 'tc') { tc = +v; home(); }
  else if (a === 'lb') lbShow();
  else if (a === 'lbvariant') lbShow(v);
  else if (a === 'lessons') lessonsShow();
  else if (a === 'puzzles') puzzleMod.openPuzzles();
  else if (a === 'lesson') lessonOpen(v);
  else if (a === 'lessonback') lessonsShow();
  else if (a === 'lessoncomplete') lessonComplete();
  else if (a === 'lessonanswer') lessonAnswer(+v);
  else if (a === 'lessonprev') lessonNavigate(-1);
  else if (a === 'lessonnext') lessonNavigate(1);
  else if (a === 'lessonreset') lessonResetBoard();
  else if (a === 'lessonundo') lessonUndoBoard();
  else if (a === 'player') playerShow(v, 'fr');
  else if (a === 'mystats') { if (!user) { show('auth'); $('#err').textContent='İstatistiklerini görmek için giriş yap.'; } else playerShow(user.id, 'home'); }
  else if (a === 'history') historyShow();
  else if (a === 'settings') settingsShow();
  else if (a === 'backplayer') { if (previousPlayerView === 'fr') frShow(); else historyShow(); }
  else if (a === 'again') { const m = mode, b = botR, wasRector = rectorMode; if (m === 'online') { await leave(); findOnline(); } else if (m) start(m, null, b, m === 'bot' ? (my === 'w' ? 'b' : 'w') : undefined, wasRector); }
  else if (a === 'ovx') { ovDismissed = true; ovUpdate(); draw(); }
  else if (a === 'evaltoggle') { evalPanelShow(!evalEnabled); }
  else if (a === 'mute') { muted = !muted; localStorage.setItem('echess_mute', muted ? '1' : '0'); if (!muted) unlock(); if(view==='settings') settingsShow(); else home(); }
  else if (a === 'login') { $('#err').textContent = ''; show('auth'); }
  else if (a === 'signin') auth(false);
  else if (a === 'signup') auth(true);
  else if (a === 'usernamechange') {
    if (!user || !prof) { await ask('Kullanıcı adını değiştirmek için giriş yapmalısın.', 'Tamam', true); return; }
    const entered = await inputAsk('Yeni kullanıcı adın', '3–16 karakter, a-z, 0–9 ve _ kullanabilirsin.', prof.username || '');
    if (entered === null) return;
    const next = entered.trim().toLowerCase();
    if (!/^[a-z0-9_]{3,16}$/.test(next)) { await ask('Kullanıcı adı 3–16 karakter olmalı; yalnızca küçük harf, rakam ve _ kullanılabilir.', 'Tamam', true); return; }
    if (next === prof.username) return;
    if (badName(next)) { await ask('Bu kullanıcı adı uygun değil. Başka bir ad dene.', 'Tamam', true); return; }
    const {data, error} = await sb.from('profiles').update({username: next}).eq('id', user.id).select('*').maybeSingle();
    if (error) { await ask(error.code === '23505' ? 'Bu kullanıcı adı zaten kullanılıyor.' : 'Kullanıcı adı güncellenemedi. İnternet bağlantını kontrol edip tekrar dene.', 'Tamam', true); return; }
    if (!data) { await ask('Kullanıcı adı güncellenemedi. Daha sonra tekrar dene.', 'Tamam', true); return; }
    prof = data; localStorage.setItem('echess_prof', JSON.stringify(prof)); home();
    await ask('Kullanıcı adın güncellendi.', 'Tamam', true);
  }
  else if (a === 'profilesave') {
    const display_name=$('#displayname').value.trim(), bio=$('#profilebio').value.trim();
    if (!display_name || display_name.length>40 || bio.length>180) { $('#settingsmsg').textContent='Görünen ad 1–40, biyografi en fazla 180 karakter olmalı.'; return; }
    if (badName(display_name)) { $('#settingsmsg').textContent='Bu görünen ad uygun değil.'; return; }
    if (bio && badName(bio.toLowerCase())) { $('#settingsmsg').textContent='Biyografi uygunsuz ifade içeriyor.'; return; }
    const {data,error}=await sb.from('profiles').update({display_name,bio}).eq('id',user.id).select('*').maybeSingle();
    if(error||!data){$('#settingsmsg').textContent='Profil kaydedilemedi.';return;} prof=data;localStorage.setItem('echess_prof',JSON.stringify(prof));settingsShow();$('#settingsmsg').textContent='Profil kaydedildi.';
  }
  else if (a === 'pref') { const key=b.dataset.v; if (!key) return; const next=prefIsOn(key)?'0':'1'; localStorage.setItem(key,next); prefApplyEffects(); settingsShow(); }
  else if (a === 'theme') { applyTheme(v || 'system'); settingsShow(); }
  else if (a === 'board') { applyBoard(v || 'gri'); settingsShow(); }
  else if (a === 'notifsettings') { if (!('Notification' in window)) { await ask('Bu tarayıcı bildirim iznini desteklemiyor.', 'Tamam', true); } else { const p=await Notification.requestPermission(); await ask(p==='granted'?'Bildirim izni verildi.':'Bildirim izni verilmedi.', 'Tamam', true); } }
  else if (a === 'privacy') { const val=localStorage.getItem('echess_show_presence')!=='0'; const yes=await ask(`Son görülme görünürlüğü şu anda ${val?'açık':'kapalı'}. ${val?'Kapatılsın mı?':'Açılsın mı?'}`,'Değiştir'); if(yes){localStorage.setItem('echess_show_presence',val?'0':'1');$('#settingsmsg').textContent='Tercih kaydedildi.';} }
  else if (a === 'deleteaccount') {
    if (!user) return;
    const ok=await ask('Hesabın kalıcı olarak silinecek. Profilin ve hesaba bağlı verilerin silinmesi geri alınamaz. Devam etmek istiyor musun?','Hesabı sil');
    if(!ok)return;
    const second=await ask('Son onay: Fry Chess hesabını tamamen silmek üzeresin.','Kalıcı olarak sil'); if(!second)return;
    $('#settingsmsg').textContent='Hesap siliniyor…';
    const {data,error}=await sb.functions.invoke('delete-account',{body:{}});
    if(error||!data?.success){$('#settingsmsg').textContent=data?.error||'Hesap silinemedi. Tekrar dene.';return;}
    localStorage.removeItem('echess_prof');localStorage.removeItem(SAVE);await sb.auth.signOut();await ask('Hesabın silindi.','Tamam',true);show('auth');
  }
  else if (a === 'logout') {
    localStorage.removeItem('echess_prof');
    try { await sb.auth.signOut(); } catch {}
    // Çevrimdışıyken sunucu çıkışı başarısız olabilir: yerel oturumu elle temizle.
    try { const ref = new URL(SUPABASE_URL).hostname.split('.')[0]; localStorage.removeItem('sb-' + ref + '-auth-token'); } catch {}
    if (user) { user = null; prof = null; socialUnsub(); loadProf(); }
  }
  else if (a === 'botselect' || a === 'rectorselect') {
    rectorSelecting = a === 'rectorselect';
    if (!rectorSelecting) { pendingKind = 'bot'; pendingBotResolve = null; $('#variantdlg').classList.remove('hide'); return; }
    $('#botdifficulty').classList.remove('hide');
    $('#botdifficulty').scrollIntoView({block:'center', behavior:'smooth'});
    const startButton = $('#botstartbutton');
    if (startButton) startButton.textContent = rectorSelecting ? 'REKTÖR ile oyna' : 'Bu seviyede oyna';
    const r = +$('#botrange').value, snap = readPractice('bot');
    const matches = snap && snap.rector === rectorSelecting && snap.botR === r && snap.moves?.length;
    $('#botresume').innerHTML = matches ? `<div class="card" style="margin-top:10px"><b>${r} seviyesinde yarım maç bulundu</b><button class="go" data-a="continuepractice:bot" style="width:100%;margin-top:8px">Bu maça devam et</button></div>` : '';
  }
  else if (a === 'botstart') {
    const rating = +$('#botrange').value, snap = readPractice('bot');
    if (snap && snap.rector === rectorSelecting && snap.botR === rating && snap.moves?.length) {
      const yes = await ask(`${rating} seviyesinde yarım ${rectorSelecting ? 'REKTÖR ' : ''}maç var. Ne yapmak istersin?`, 'Yarım maça devam', false, 'Yeni maç başlat');
      if (yes) { restorePractice('bot'); return; }
    }
    pendingBotResolve = {rating, rector:rectorSelecting, variant:window.frySelectedBotVariant||'standard'};
    window.frySelectedBotVariant=null; $('#colordlg').classList.remove('hide');
  }
  else if (a === 'pickvariant') {
    $('#variantdlg').classList.add('hide');
    const kind = pendingKind; pendingKind = null;
    if (v === 'cancel') { pendingBotResolve = null; return; }
    if (kind === 'local') { if (v === 'standard') start('local'); else { show('variants'); variantMod.startVariant(v); } }
    else if (kind === 'bot') { window.frySelectedBotVariant=v; pendingBotResolve = {rating:1400, rector:false, variant:v}; $('#botdifficulty').classList.remove('hide'); $('#botdifficulty').scrollIntoView({block:'center',behavior:'smooth'}); const startButton=$('#botstartbutton'); if(startButton) startButton.textContent='Bu seviyede oyna'; }
    else if (pendingBotResolve) { pendingBotResolve.variant = v; $('#colordlg').classList.remove('hide'); }
  }
  else if (a === 'bot') { pendingBotResolve={rating:+v, rector:false}; $('#colordlg').classList.remove('hide'); }
  else if (a === 'rector') { pendingBotResolve={rating:+v, rector:true}; $('#colordlg').classList.remove('hide'); }
  else if (a === 'botcolor') { $('#colordlg').classList.add('hide'); if(pendingBotResolve){const pending=pendingBotResolve;pendingBotResolve=null;if(v==='cancel')return;if(pending.variant&&pending.variant!=='standard'){const col=v==='random'?(Math.random()<.5?'w':'b'):v;show('variants');variantMod.startVariant(pending.variant,{bot:true,elo:pending.rating,color:col});}else start('bot',null,pending.rating,v==='random'?undefined:v,!!pending.rector);} }
  else if (a === 'dailypuzzle') { const d = puzzleMod.dailyPuzzle(localDayKey()); puzzleMod.openPuzzleAt(d.t, d.n); }
  else if (a === 'qmmenu') { qmMenuOpen = !qmMenuOpen; home(); }
  else if (a === 'qmvar') { if (VARIANT_LABEL[v]) { chvar = v; qmMenuOpen = false; home(); } }
  else if (a === 'online') findOnline();
  else if (a === 'variantquick') { const variant=v; if(['crazyhouse','chess960','fryzar'].includes(variant)){show('variants');variantMod.startVariant(variant);} }
  else if (a === 'local' || a === 'newlocal') { const snap=readPractice('local'); if(snap&&snap.moves?.length){const yes=await ask('Yarım kalan 2 kişilik maç var. Ne yapmak istersin?','Yarım maça devam',false,'Yeni maç başlat');if(yes){restorePractice('local');return;}} pendingKind='local'; $('#variantdlg').classList.remove('hide'); }
  else if (a === 'continuepractice') restorePractice(v || null);
  else if (a === 'continueonline') { if (onlineResumeRow) { const r=onlineResumeRow; onlineResumeRow=null; if (isVariantRow(r)) { openVariantOnline(r); return; } gid=r.id; started=true; sub(gid); start('online',r); last=r.last?r.last.split(','):null; draw(); } }
  else if (a === 'flip') { lview = lview === 'w' ? 'b' : 'w'; localNames(); draw(); }
  else if (a === 'markmode') { boardDrawMode=!boardDrawMode; boardMarkFrom=null; const mb=$('#markmode'); if(mb){mb.textContent=boardDrawMode?'Çizim açık':'Ok/ kare çiz';mb.classList.toggle('on',boardDrawMode);mb.setAttribute('aria-pressed',String(boardDrawMode));} $('#st').textContent=boardDrawMode?'Çizim: bir kareye dokun, sonra hedef kareye dokun. Aynı kareye tekrar dokunarak vurgula.':'Çizim kapalı'; }
  else if (a === 'clearmarks') { boardMarks=[]; boardMarkFrom=null; draw(); }
  else if (a === 'cancel') {
    if (chal) { const id = chal, st = await cancelChal(); if (st === 'accepted') { chal = id; await chalCheck(); return; } frShow(); return; }
    await leave(); home();
  }
  else if (a === 'friends') frShow();
  else if (a === 'shareprofile') { const link = `${location.origin}${location.pathname}?friend=${encodeURIComponent(prof?.public_id||prof?.username||'')}`; try { await navigator.clipboard.writeText(link); fmsg('Arkadaş ekleme bağlantısı kopyalandı.', true); } catch { await ask(link, 'Tamam', true); } }
  else if (a === 'frsearch') frSearch();
  else if (a === 'fadd') frAddId(v);
  else if (a === 'frok') { const r = await rpc('respond_friend_request', {p_fid:v, p_accept:true}); if (r.error || r.data !== true) fmsg(r.error ? rerr(r.error) : 'İstek kabul edilemedi.'); else fmsg('Arkadaşlık isteği kabul edildi.', true); await socialRefresh(true); }
  else if (a === 'frno') { const r = await rpc('respond_friend_request', {p_fid:v, p_accept:false}); if (r.error || r.data !== true) fmsg(r.error ? rerr(r.error) : 'İstek reddedilemedi.'); else fmsg('Arkadaşlık isteği reddedildi.', true); await socialRefresh(true); }
  else if (a === 'frdel') { const yes = await ask('Bu arkadaşlık veya bekleyen istek silinsin mi?', 'Sil'); if (!yes) return; const r = await rpc('remove_friend', {p_fid:v}); if (r.error || r.data !== true) fmsg(r.error ? rerr(r.error) : 'Kayıt silinemedi.'); else fmsg('Arkadaşlık kaydı silindi.', true); await socialRefresh(true); }
  else if (a === 'chs') sendChal(v);
  else if (a === 'chacc') acceptChal(v);
  else if (a === 'chdec') { const r = await rpc('decline_challenge', {p_cid:v}); if (r.error || r.data !== true) fmsg(r.error ? rerr(r.error) : 'Davet reddedilemedi.'); else fmsg('Maç daveti reddedildi.', true); await socialRefresh(true); }
  else if (a === 'ftc') { tc = +v; $('#frtc').innerHTML = seg(tc, 'ftc'); }
  else if (a === 'fvar') { if (VARIANT_LABEL[v]) { chvar = v; frVarRender(); } }
  else if (a === 'home') {
    if (mode === 'online' && started && !over && prefValue('echess_confirm_menu')!=='0') { if (!await ask('Oyun sürüyor. Menüye dönersen çekilmiş sayılırsın.', 'Menüye dön')) return; await resign(true); } else if (mode !== 'online' && started && !over && prefValue('echess_confirm_menu')!=='0') { if(!await ask('Devam eden maçtan menüye dönmek istiyor musun?','Menüye dön'))return; }
    await leave(); home();
  }
  else if (a === 'resign') {
    if (!over && g) {
      const label = mode === 'bot' ? 'Bot maçından çekilmek üzeresin. Bu işlem yenilgi sayılacak. Emin misin?' : mode === 'local' ? (g.turn() === 'w' ? 'Beyaz' : 'Siyah') + ' çekilsin mi?' : 'Çekilmek istediğine emin misin? Bu işlem yenilgi sayılacak.';
      b.disabled = true;
      try { if (localStorage.getItem('echess_confirm_resign')==='0' || await ask(label, 'Evet, çekil')) await resign(); }
      finally { b.disabled = false; }
    }
  }
  else if (a === 'abortmatch') {
    if (offlineActionBusy || mode !== 'online' || over || opponentOnline !== false || g?.history().length !== 1 || g.turn() === my || srvNow() - new Date(row0?.turn_ts || (recv-clockSkew)).getTime() < 60000) return;
    const requestGameId = gid; offlineActionBusy = true;
    try {
      const {data,error} = await sb.functions.invoke('online-game-action', {body:{action:'abort_unplayed_game', gid:requestGameId}});
      if (gid !== requestGameId || mode !== 'online') return;
      if (error || !data?.ok) { msg=data?.error||'İptal doğrulanamadı.'; draw(); }
      else { over=true; endRes='d'; endWhy='İlk hamlede iptal · ELO değişmedi'; msg=endWhy; clearInterval(tick); clearInterval(presenceTimer); localStorage.removeItem(SAVE); draw(); }
    } catch { if (gid === requestGameId) { msg='İptal isteği gönderilemedi.'; draw(); } }
    finally { offlineActionBusy = false; }
  }
  else if (a === 'claimwin') {
    if (offlineActionBusy || mode !== 'online' || over || opponentOnline !== false || g?.history().length < 2 || g.turn() === my || srvNow() - new Date(row0?.turn_ts || (recv-clockSkew)).getTime() < 90000) return;
    const requestGameId = gid; offlineActionBusy = true;
    try {
      const {data,error} = await sb.functions.invoke('online-game-action', {body:{action:'claim_offline_win', gid:requestGameId}});
      if (gid !== requestGameId || mode !== 'online') return;
      if (error || !data?.ok) { msg=data?.error||'Galibiyet talebi doğrulanamadı.'; draw(); }
      else { over=true; endRes=my; endWhy='Rakip bağlantısı kesildi · Galibiyet'; msg=endWhy; clearInterval(tick); clearInterval(presenceTimer); localStorage.removeItem(SAVE); draw(); }
    } catch { if (gid === requestGameId) { msg='Galibiyet talebi gönderilemedi.'; draw(); } }
    finally { offlineActionBusy = false; }
  }
  else if (a === 'reviewgame') {
    try {
      const {data,error}=await sb.from('chess_games').select('move_history,white_id').eq('id',v).maybeSingle();
      if(error || !data || !data.move_history) return ask('Bu maçın hamle kaydı bulunamadı; inceleme açılamadı.', 'Tamam', true);
      let moves=data.move_history;
      if(typeof moves==='string'){try{moves=JSON.parse(moves)}catch{}}
      if(!Array.isArray(moves)) return ask('Maçın hamle verisi okunamadı.', 'Tamam', true);
      const c=new Chess();
      for(const mv of moves){const ok=c.move(typeof mv==='string'?mv:(mv.san?mv.san:mv));if(!ok)throw new Error('invalid move')}
      if(!c.history().length) return ask('Bu maçta incelenecek hamle yok.', 'Tamam', true);
      location.href='./review.html?pgn='+encodeURIComponent(c.pgn())+'&mine='+(data.white_id===user?.id?'w':'b');
    } catch(e) { ask('Maç incelemeye hazırlanırken hata oluştu.', 'Tamam', true); }
  }
  else if (a === 'reviewvariant') {
    try {
      const {data,error}=await sb.from('chess_games').select('id,variant,white_id,black_id,white_name,black_name,result,fen,move_history,variant_state').eq('id',v).maybeSingle();
      if(error || !data) return ask('Bu maçın kaydı bulunamadı.', 'Tamam', true);
      let moves=data.move_history; if(typeof moves==='string'){try{moves=JSON.parse(moves)}catch{}}
      if(!Array.isArray(moves)||!moves.length) return ask('Bu maçta izlenecek hamle yok.', 'Tamam', true);
      const vs=(data.variant_state&&typeof data.variant_state==='object')?data.variant_state:{};
      const payload={id:data.id,variant:data.variant,moves,back:vs.back||null,dice:vs.zar&&Array.isArray(vs.zar.dice)?vs.zar.dice:[],finalFen:data.fen||null,white:data.white_name,black:data.black_name,result:data.result,mine:data.white_id===user?.id?'w':'b'};
      sessionStorage.setItem('echess_vreview',JSON.stringify(payload));
      location.href='./variant-review.html';
    } catch(e) { ask('Maç izlemeye hazırlanırken hata oluştu.', 'Tamam', true); }
  }
  else if (a === 'reviewlocal') { let arr=[];try{arr=JSON.parse(localStorage.getItem('echess_local_games_v1')||'[]')}catch{} const rec=arr.find(x=>x.id===v); if(!rec?.pgn)return ask('Cihazdaki maç kaydı bulunamadı.','Tamam',true); location.href='./review.html?pgn='+encodeURIComponent(rec.pgn)+(rec.mode==='bot'?'&mine='+practiceMine(rec):''); }
  else if (a === 'reviewpractice') {
    const {data,error}=await sb.from('practice_games').select('moves,pgn,white_name,mode').eq('id',v).eq('user_id',user?.id).maybeSingle();
    if(error || !data) return ask('Bu maçın kaydı bulunamadı.', 'Tamam', true);
    if(data.pgn) { location.href='./review.html?pgn='+encodeURIComponent(data.pgn)+(data.mode==='bot'?'&mine='+practiceMine(data):''); return; }
    try { const c=new Chess(); for(const san of (data.moves||[])) c.move(san); location.href='./review.html?pgn='+encodeURIComponent(c.pgn())+(data.mode==='bot'?'&mine='+practiceMine(data):''); } catch { ask('Maç kaydı okunamadı.', 'Tamam', true); }
  }
  else if (a === 'pgn') pgnExport();
  else if (a === 'analyze') analyze();
  else if (a === 'hint') hintGo();
  else if (a === 'draw') {
    if (mode !== 'online' || over || !started || drawOff === my || drawBusy) return;
    if (prefValue('echess_confirm_draw')!=='0' && !await ask('Rakibine beraberlik teklif etmek istiyor musun?','Teklif et')) return;
    const requestGameId = gid; drawBusy = true; drBtn();
    try {
      const {data, error} = await sb.rpc('offer_draw', {p_gid: requestGameId});
      if (gid !== requestGameId || mode !== 'online') return;
      if (error) throw error;
      if (data === true) { drawOff = my; draw(); }
      else ask('Şu an beraberlik teklif edemezsin. Rakip bu pozisyonda reddetmiş olabilir; bir hamle sonra tekrar dene.', 'Tamam', true);
    } catch { if (gid === requestGameId) ask('Bağlantı hatası.', 'Tamam', true); }
    finally { drawBusy = false; drBtn(); }
  }
  else if (a === 'rematch') {
    if (mode !== 'online' || !over || rmWait || rmBusy) return;
    const requestGameId = gid; rmBusy = true; ovUpdate();
    try {
      const {data, error} = await sb.rpc('request_rematch', {p_gid: requestGameId});
      if (error) throw error;
      if (gid !== requestGameId || mode !== 'online') { if (data?.waiting) await sb.rpc('cancel_rematch', {p_gid: requestGameId}); return; }
      if (data && data.game_id) await joinNext(data.game_id);
      else if (data && data.waiting) { rmWait = true; ovUpdate(); }
      else ask('Rövanş şu an başlatılamadı. Birkaç saniye sonra tekrar dene.', 'Tamam', true);
    } catch { if (gid === requestGameId) ask('Bağlantı hatası.', 'Tamam', true); }
    finally { rmBusy = false; ovUpdate(); }
  }
  else if (a === 'pwchange') { $('#np').value = ''; $('#np2').value = ''; $('#perr').textContent = ''; show('pw'); }
  else if (a === 'pwsave') {
    const p1 = $('#np').value, p2 = $('#np2').value, e = $('#perr'); e.style.color = '#e5736f';
    if (p1.length < 6) { e.textContent = 'Şifre en az 6 karakter olmalı.'; return; }
    if (p1 !== p2) { e.textContent = 'Şifreler aynı değil.'; return; }
    try {
      const r = await sb.auth.updateUser({password: p1});
      if (r.error) { e.textContent = 'Şifre değiştirilemedi. Çıkış yapıp tekrar giriş yaptıktan sonra dene.'; return; }
      e.style.color = 'var(--g)'; e.textContent = 'Şifren değiştirildi.'; $('#np').value = ''; $('#np2').value = '';
    } catch { e.textContent = 'İnternet yok. Şifre değiştirmek için bağlantı gerekli.'; }
  }
  else if (a === 'promo') { const m = pend; pend = null; $('#pr').classList.add('hide'); if (m) doMove({from: m.from, to: m.to, promotion: v}); }
  else if (a === 'prev' || a === 'next' || a === 'first' || a === 'live') {
    if (!g) return;
    const n = g.history().length, cur = vi == null ? n : vi;
    let t = a === 'prev' ? cur - 1 : a === 'next' ? cur + 1 : a === 'first' ? 0 : n;
    t = Math.max(0, Math.min(n, t)); vi = t >= n ? null : t; sel = null; tg = []; if (over && !ovDismissed) ovDismissed = true;   // maç bitmişse sonuç kartı tahtayı kapatmasın
    draw();
  }
  else if (a === 'undo' && mode === 'local') {
    if (g.history().length) { vi = null; g.undo(); practiceSaved = false; const h = g.history({verbose: true}), l = h[h.length - 1]; last = l ? [l.from, l.to] : null; over = false; msg = ''; endRes = null; endWhy = ''; ovDismissed = false; sel = null; tg = []; savePracticeSnapshot(); draw(); }
  }
  else if (a === 'undo') { if (mode === 'bot' && !over && g.turn() === my && g.history().length >= 2) { vi = null; g.undo(); g.undo(); last = null; sel = null; tg = []; savePracticeSnapshot(); draw(); } }
});
function premoveOptions(square) {
  try { const parts=g.fen().split(' '); parts[1]=my; const temp=new Chess(parts.join(' ')); return temp.moves({square,verbose:true}); } catch { return []; }
}
function queuePremove(from,to) {
  const legal=premoveOptions(from).find(x=>x.to===to); if(!legal) return false;
  premove={from,to,promotion:legal.promotion||null}; sel=null; tg=[]; draw(); return true;
}
$('#bd').onclick = e => {
  if (Date.now() - dragEnd < 150) return;
  if (e.detail!==0 && prefValue('echess_click_move')==='0') return;
  if (e.detail!==0 && e.pointerType!=='mouse' && prefValue('echess_tap_controls')==='0') return;
  if(boardDrawMode){const sq=e.target.closest('.sq');if(!sq)return;const target=sq.dataset.s;if(!boardMarkFrom){boardMarkFrom=target;boardMarks.push({from:target,to:target,color:'#e6c84f'});}else{const from=boardMarkFrom;boardMarks=boardMarks.filter(m=>!(m.from===from&&m.to===from));boardMarks.push({from,to:target,color:'#e6c84f'});boardMarkFrom=null;}draw();return;}   // sürüklemenin ardından gelen sahte tık
  const q = e.target.closest('.sq');
  if (pend) { pend = null; $('#pr').classList.add('hide'); }
  if (vi != null) { if (over) return; vi = null; sel = null; tg = []; draw(); return; }   // bitmiş maçta tahtaya dokunmak geçmiş gezintisini bozmaz
  if (!q || over || hintBusy || rectorBusy) return;
  const s = q.dataset.s;
  if (g.turn() !== mine()) {
    if (mode === 'local') return;
    if (sel && tg.some(x=>x.to===s)) return queuePremove(sel,s);
    const p=g.get(s); if(p && p.color===my) { sel=s; tg=premoveOptions(s); draw(); }
    else { sel=null; tg=[]; draw(); }
    return;
  }
  const ms2 = tg.filter(x => x.to === s), m = ms2[0];
  if (sel && m) {
    if (m.promotion && prefValue('echess_autoqueen')==='1') { doMove({...m,promotion:'q'}); return; } if (m.promotion) { pend = m; $('#pr').innerHTML = ['q','r','b','n'].map(x => `<button data-a="promo:${x}"><img src="${PS[`${mine()}${x.toUpperCase()}`]}" alt=""></button>`).join(''); $('#pr').classList.remove('hide'); return; }
    return doMove(m);
  }
  const p = g.get(s);
  if (p && p.color === mine()) { sel = s; tg = g.moves({square: s, verbose: true}); playSelect(); } else { sel = null; tg = []; }
  draw();
};

// ===== Kendi diyalog penceremiz (tarayıcının "site adresi mesajı" yerine "Fry Chess") =====
function inputAsk(title, help, initial='') {
  return new Promise(resolve => {
    const modal=$('#inputdlg'), input=$('#inputvalue');
    $('#inputtitle').textContent=title; $('#inputhelp').textContent=help; input.value=initial;
    modal.classList.remove('hide'); setTimeout(()=>input.focus(),80);
    const finish=value=>{modal.classList.add('hide');$('#inputok').onclick=null;$('#inputcancel').onclick=null;input.onkeydown=null;resolve(value);};
    $('#inputok').onclick=()=>finish(input.value); $('#inputcancel').onclick=()=>finish(null);
    input.onkeydown=e=>{if(e.key==='Enter')finish(input.value);if(e.key==='Escape')finish(null);};
  });
}

function ask(text, okLabel, alertOnly, noLabel) {
  return new Promise(res => {
    $('#dtxt').textContent = text; $('#dyes').classList.remove('hide'); $('#dyes').textContent = okLabel || 'Tamam'; $('#dno').textContent = noLabel || 'İptal'; $('#dno').classList.toggle('hide', !!alertOnly);
    $('#dlg').classList.remove('hide');
    const done = v => { askCancel = () => {}; $('#dlg').classList.add('hide'); res(v); };
    askCancel = () => done(false);
    $('#dyes').onclick = () => done(true); $('#dno').onclick = () => done(false);
  });
}

// ===== Oyun =====
const mine = () => mode === 'local' ? g.turn() : my;   // 2 kişilik modda sırası gelen taraf
function localNames() { $('#opp').textContent = lview === 'w' ? 'Siyah' : 'Beyaz'; $('#me').textContent = lview === 'w' ? 'Beyaz' : 'Siyah'; }
function start(m, r, bot, col, isRector = false) {
  rectorMode = m === 'bot' && !!isRector; rectorBusy = false; rectorComments.clear(); const rc=$('#rectorcoach'); if(rc) { rc.classList.toggle('hide', !rectorMode); $('#rectorcoachtext').textContent = rectorMode ? 'REKTÖR maç boyunca hamlelerini yorumlayacak.' : ''; }
  clearTimeout(waitTimeout); waitTimeout = null; premove = null; practiceSaved = false; boardMarks=[]; boardMarkFrom=null; boardDrawMode=false;
  vi = null; clearTimeout(evalTimer); evalSeq++; mode = m; over = false; msg = ''; const ab=$('#abortmatch');if(ab)ab.classList.add('hide');const cw=$('#claimwin');if(cw)cw.classList.add('hide'); sel = null; tg = []; last = null; ending = false; pend = null; ovDismissed = false; endRes = null; endWhy = ''; $('#ov').classList.add('hide'); noEngine = false; pushing = 0; clearTimeout(finTimer); $('#pr').classList.add('hide'); g = new Chess();
  $('#fl').classList.toggle('hide', m !== 'local'); $('#hi').classList.toggle('hide', m === 'online'); $('#dr').classList.toggle('hide', m !== 'online');
  hint = null; drawOff = null; drawBusy = false; offlineActionBusy = false; rmWait = false; rmBusy = false; rmFrom = null; anTok++; drawTok++; if (dlgDraw) askCancel();
  if (m === 'local') {
    my = 'w'; lview = 'w'; localNames();
    $('#ct').classList.add('hide'); $('#cb').classList.add('hide'); $('#un').classList.remove('hide');
  } else if (m === 'bot') {
    botR = bot; my = col || (Math.random() < .5 ? 'w' : 'b');
    $('#opp').innerHTML = `${rectorMode ? 'REKTÖR · ' : ''}Bilgisayar<i>${bot}</i>`; $('#me').textContent = prof ? (prof.display_name || prof.username) : 'Sen';
    $('#ct').classList.add('hide'); $('#cb').classList.add('hide'); $('#un').classList.remove('hide');
  } else {
    my = r.white_id === user.id ? 'w' : 'b'; row0 = r; lastTurnTs = null; recv = 0; sync(r); localStorage.setItem(SAVE, r.id);
    eloTc = r.tc; eloBefore = prof ? prof.elo : null; eloNow = null; eloAsked = false; presenceSync();
    // YENİ: güvenilir SAN geçmişini yükle; geçmişi olmayan eski aktif maçlar sadece FEN ile açılır.
    if (Array.isArray(r.move_history) && r.move_history.length) {
      try { for (const san of r.move_history) g.move(san); } catch { g = new Chess(r.fen); }
    } else if (r.fen && r.fen !== new Chess().fen()) g = new Chess(r.fen);
    const w = my === 'w';
    $('#opp').innerHTML = `${esc(w ? r.black_name : r.white_name)}<i>${esc(w ? r.black_rating : r.white_rating)}</i>`;
    $('#me').innerHTML = `${esc(prof.display_name || prof.username)}<i>${esc(prof.elo)}</i>`;
    $('#ct').classList.remove('hide'); $('#cb').classList.remove('hide'); $('#un').classList.add('hide');
    clearInterval(tick); tick = setInterval(clocks, 250);
  }
  resetEvalBar(); { const eb = document.getElementById('evaltoggle-game'); if (eb) eb.classList.toggle('hide', m === 'online'); }
  show('game'); draw(); evalPanelShow(evalEnabled); if (m === 'online') drawState(r);
  if (m !== 'online') savePracticeSnapshot();
  if (m === 'bot' && g.turn() !== my && !restoringPractice) botMove();
}
function sqEl(s) { return document.querySelector('#bd .sq[data-s="' + s + '"]'); }
function animateMove(from, to, cb) {
  const fromEl = sqEl(from), toEl = sqEl(to);
  if (!fromEl || !toEl) { cb && cb(); return; }
  const img = fromEl.querySelector('img.p');
  if (!img) { cb && cb(); return; }
  const fr = fromEl.getBoundingClientRect(), tr = toEl.getBoundingClientRect(), br = $('#bd').getBoundingClientRect();
  const clone = img.cloneNode(true);
  clone.className = 'p anim';
  clone.style.cssText = `position:absolute;left:${fr.left-br.left}px;top:${fr.top-br.top}px;width:${fr.width}px;height:${fr.height}px;z-index:20;pointer-events:none;transition:transform .38s cubic-bezier(.3,.7,.3,1);`;
  $('#bd').style.position = 'relative';
  $('#bd').appendChild(clone);
  img.style.opacity = '0';
  void clone.offsetWidth; // geçişin kesin başlaması için
  requestAnimationFrame(() => {
    clone.style.transform = `translate(${tr.left-fr.left}px,${tr.top-fr.top}px)`;
  });
  setTimeout(() => { clone.remove(); cb && cb(); }, 400);
}
// ===== Yenen taşlar + malzeme farkı =====
const PVAL = {p: 1, n: 3, b: 3, r: 5, q: 9}, PINIT = {p: 8, n: 2, b: 2, r: 2, q: 1};
function capInfo() {
  const cnt = {w: {p: 0, n: 0, b: 0, r: 0, q: 0}, b: {p: 0, n: 0, b: 0, r: 0, q: 0}};
  for (const rw of g.board()) for (const p of rw) if (p && p.type !== 'k') cnt[p.color][p.type]++;
  const lost = {}, mat = {};
  for (const c of ['w', 'b']) {
    let promo = 0; lost[c] = {}; mat[c] = 0;
    for (const t of 'nbrq') promo += Math.max(0, cnt[c][t] - PINIT[t]);
    for (const t of 'pnbrq') { lost[c][t] = Math.max(0, PINIT[t] - cnt[c][t]); mat[c] += cnt[c][t] * PVAL[t]; }
    lost[c].p = Math.max(0, lost[c].p - promo);
  }
  return {lost, mat};
}
function capHTML(by) { // 'by' rengi, karşı tarafın yediği taşlar
  const {lost, mat} = capInfo(), vic = by === 'w' ? 'b' : 'w', diff = mat[by] - mat[vic];
  let h = '';
  for (const t of 'qrbnp') if (lost[vic][t]) h += '<span class="g">' + `<img alt="" src="${PS[`${vic}${t.toUpperCase()}`]}">`.repeat(lost[vic][t]) + '</span>';
  return h + (diff > 0 ? `<b>+${diff}</b>` : '');
}
function capDraw() {
  const bot = mode === 'local' ? lview : my, top = bot === 'w' ? 'b' : 'w';
  $('#capo').innerHTML = prefValue('echess_show_captured')==='0' ? '' : capHTML(top); $('#capm').innerHTML = prefValue('echess_show_captured')==='0' ? '' : capHTML(bot);
}
function evalPanelUpdate(result, turn, seq) {
  if (seq !== evalSeq || !evalEnabled) return;
  const view = formatPositionEval(result?.cp, result?.mate, turn);
  { const el = document.getElementById('evalw'); if (el) el.textContent = view.advantage; }
  { const el = document.getElementById('evalb'); if (el) el.textContent = view.mate; }
  // Tahta üstü yatay çubuk: +0.33 / -1.50 ya da M3 / -M2 (beyaz bakış açısı); sayı avantajlı tarafın rengi içinde durur.
  const whiteMate = Number.isInteger(result?.mate) ? (turn === 'w' ? result.mate : -result.mate) : null;
  const gameText = whiteMate != null ? (whiteMate > 0 ? '' : '-') + 'M' + Math.abs(whiteMate) : (view.whiteCp > 0 ? '+' : view.whiteCp < 0 ? '-' : '') + (Math.abs(view.whiteCp) / 100).toFixed(2);
  const blackLeads = whiteMate != null ? whiteMate < 0 : view.whiteCp < 0;
  { const w = document.getElementById('evalgamew'), b = document.getElementById('evalgameb'); if (w) w.textContent = blackLeads ? '' : gameText; if (b) b.textContent = blackLeads ? gameText : ''; }
  // Avantaj çubuğu olasılık yüzdesi değildir; yalnızca değerlendirme skorunun
  // beyaz/siyah tarafına dağılımını görsel olarak gösterir.
  const whiteShare = Math.max(2, Math.min(98, Math.round(50 + view.whiteCp / 24)));
  for (const [id, value] of [['evalwhite', whiteShare], ['evalgamewhite', whiteShare]]) { const el = document.getElementById(id); if (el) el.style.width = value + '%'; }
  for (const [id, value] of [['evalblack', 100 - whiteShare], ['evalgameblack', 100 - whiteShare]]) { const el = document.getElementById(id); if (el) el.style.width = value + '%'; }
  const note = document.getElementById('evalnote');
  if (note) note.textContent = result?.mate != null ? 'Stockfish zorunlu mat buldu; hamle sayısı gösterilir.' : 'Piyon cinsinden motor değerlendirmesi. Yüzde veya kesin kazanma garantisi değildir.';
}

function resetEvalBar() {
  const set = (id, fn) => { const el = document.getElementById(id); if (el) fn(el); };
  set('evalgamew', el => { el.textContent = '0.00'; }); set('evalgameb', el => { el.textContent = ''; });
  for (const id of ['evalgamewhite', 'evalgameblack', 'evalwhite', 'evalblack']) set(id, el => { el.style.width = '50%'; });
  set('evalw', el => { el.textContent = 'Değerlendirme: 0.00'; }); set('evalb', el => { el.textContent = ''; });
}
function evalPanelShow(on) {
  evalEnabled = !!on; localStorage.setItem('echess_evalbar', evalEnabled ? '1' : '0');
  $('#evalpanel').classList.toggle('on', evalEnabled);
  $('#evalgamepanel').classList.toggle('on', evalEnabled && evalAllowed());
  const evalLabel = evalEnabled ? 'Açık' : 'Kapalı';
  const settingsToggle = document.getElementById('evaltoggle');
  const gameToggle = document.getElementById('evaltoggle-game');
  if (settingsToggle) settingsToggle.textContent = 'Pozisyon değerlendirmesi: ' + evalLabel;
  if (gameToggle) {
    gameToggle.textContent = 'Analiz: ' + evalLabel;
    gameToggle.setAttribute('aria-pressed', String(evalEnabled));
  }
  if (evalEnabled && g) scheduleEval(); else { clearTimeout(evalTimer); evalSeq++; }
}
function scheduleEval() {
  clearTimeout(evalTimer); const seq = ++evalSeq;
  if (!evalEnabled || !g || !evalAllowed()) return;
  const fen = g.fen(), turn = g.turn();
  evalTimer = setTimeout(async () => {
    // Bot hamlesi sırasında aynı Stockfish örneğini iki aramada kullanma.
    if (mode === 'bot' && turn !== my) return;
    if (!await engine() || seq !== evalSeq || !evalEnabled || g.fen() !== fen) return;
    try {
      const result = await sfEval(fen, 250);
      if (result.cp != null && seq === evalSeq && g.fen() === fen) evalPanelUpdate(result, turn, seq);
    } catch (e) { console.warn('Pozisyon değerlendirmesi yapılamadı', e); }
  }, 900);
}
function draw() {
  const evalGamePanel = document.getElementById('evalgamepanel');
  if (evalGamePanel) evalGamePanel.classList.toggle('on', evalEnabled && evalAllowed());
  let V = g, last2 = last;
  if (vi != null) {
    const H = g.history({verbose: true});
    if (vi >= H.length) vi = null;
    else { let f; try { f = g.header().FEN; } catch {} V = f ? new Chess(f) : new Chess(); for (let i = 0; i < vi; i++) V.move(H[i].san); last2 = vi > 0 ? [H[vi - 1].from, H[vi - 1].to] : null; }
  }
  const b = V.board(), flip = (mode === 'local' ? lview : my) === 'b', set = new Set(vi != null || prefValue('echess_hints')==='0' || prefValue('echess_show_legal')==='0' ? [] : tg.map(m => m.to));
  let ks = null;
  if (V.inCheck()) for (const rw of b) for (const p of rw) if (p && p.type === 'k' && p.color === V.turn()) ks = p.square;
  let h = '';
  for (let j = 0; j < 64; j++) {
    const r = flip ? 7 - (j >> 3) : j >> 3, c = flip ? 7 - (j & 7) : j & 7, s = 'abcdefgh'[c] + (8 - r), p = b[r][c];
    let cl = 'sq ' + ((r + c) % 2 ? 'd' : 'l');
    if (last2 && prefValue('echess_highlight')!=='0' && (last2[0] === s || last2[1] === s)) cl += ' h';
    if (s === sel && vi == null) cl += ' s'; if (s === ks) cl += ' k';
    if (premove && (s === premove.from || s === premove.to)) cl += ' hn';
    if (vi == null && hint && hint.fen === g.fen() && (hint.from === s || hint.to === s)) cl += ' hn';
    if (set.has(s)) cl += ' t' + (p ? ' c' : '');
    h += `<div class="${cl}" data-s="${s}">${(j & 7) === 0 && prefValue('echess_coordinates')!=='0' ? `<span class="co ra">${8 - r}</span>` : ''}${j >= 56 && prefValue('echess_coordinates')!=='0' ? `<span class="co fi">${'abcdefgh'[c]}</span>` : ''}${p ? `<img class="p" draggable="false" src="${PS[`${p.color}${p.type.toUpperCase()}`]}">` : ''}</div>`;
  }
  const xy=s=>{const c='abcdefgh'.indexOf(s[0]),r=8-Number(s[1]);return flip?[7-c+.5,7-r+.5]:[c+.5,r+.5]};
  // V30-4: ok başı çizginin yönüne göre döner; çizgi ok başının tabanında biter (eskiden sabit yöndeki üçgen yamuk duruyordu)
  const arrowSvg=(x1,y1,x2,y2,col,op)=>{const dx=x2-x1,dy=y2-y1,L=Math.hypot(dx,dy)||1,ux=dx/L,uy=dy/L,px=-uy,py=ux,tipX=x2-ux*.1,tipY=y2-uy*.1,hl=.4,hw=.26,bx=tipX-ux*hl,by=tipY-uy*hl;return `<g opacity='${op}'><line x1='${x1}' y1='${y1}' x2='${bx+ux*.04}' y2='${by+uy*.04}' stroke='${col}' stroke-width='.17' stroke-linecap='round'/><polygon points='${tipX},${tipY} ${bx+px*hw},${by+py*hw} ${bx-px*hw},${by-py*hw}' fill='${col}'/></g>`};
  let overlay=''; if(vi==null && hint && hint.fen===g.fen()){const [hx1,hy1]=xy(hint.from),[hx2,hy2]=xy(hint.to);overlay+=arrowSvg(hx1,hy1,hx2,hy2,'#36a3ff',.95);} for(const mk of boardMarks){const [x1,y1]=xy(mk.from),[x2,y2]=xy(mk.to);if(mk.from===mk.to)overlay+=`<rect x='${x1-.45}' y='${y1-.45}' width='.9' height='.9' rx='.08' fill='${mk.color}' opacity='.42'/>`;else overlay+=arrowSvg(x1,y1,x2,y2,mk.color,.8);}
  $('#bd').innerHTML = h + `<svg viewBox='0 0 8 8' style='position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:6'>${overlay}</svg>`; $('#st').textContent = (vi != null ? `Geçmiş: ${vi}/${g.history().length}. hamle · güncele dönmek için tahtaya dokun` : stat()) + (premove ? ' · ön hamle hazır' : '') + (mode === 'online' && !over && drawOff === my ? ' · beraberlik teklifin bekleniyor' : '') + (mode && over && ovDismissed ? ' · sonuç için dokun' : ''); if (rectorMode && vi != null) {
    const selectedComment = rectorComments.get(V.fen());
    $('#rectorcoachtitle').textContent = selectedComment ? selectedComment.title : 'Seçili hamle';
    $('#rectorcoachtext').textContent = selectedComment ? selectedComment.body : 'Bu konum için REKTÖR yorumu bulunmuyor.';
  } else if (rectorMode && vi == null && g) {
    const currentComment = rectorComments.get(g.fen());
    if (currentComment) { $('#rectorcoachtitle').textContent = currentComment.title; $('#rectorcoachtext').textContent = currentComment.body; }
  }
  capDraw(); clocks(); ovUpdate(); mlDraw(); drBtn();
  if (evalEnabled && evalAllowed()) scheduleEval();
}
// ===== Oyun sonu bilgilendirmesi =====
function resultInfo() {
  if (mode === 'local') {
    let win = null, why = '';
    if (g.isCheckmate()) { win = g.turn() === 'w' ? 'b' : 'w'; why = 'Şah mat'; }
    else if (g.isStalemate()) why = 'Pat: oynayacak yasal hamle kalmadı';
    else if (g.isInsufficientMaterial()) why = 'Yetersiz materyal';
    else if (g.isThreefoldRepetition()) why = 'Aynı pozisyon üç kez tekrarlandı';
    else if (g.isDraw()) why = '50 hamle kuralı';
    else { win = endRes; why = endWhy; }
    return {t: win === 'w' ? 'Beyaz kazandı' : win === 'b' ? 'Siyah kazandı' : 'Berabere', w: why};
  }
  let res, why;
  if (g.isCheckmate()) { res = g.turn() === my ? 'l' : 'w'; why = 'Şah mat'; }
  else if (g.isStalemate()) { res = 'd'; why = 'Pat: oynayacak yasal hamle kalmadı'; }
  else if (g.isInsufficientMaterial()) { res = 'd'; why = 'Yetersiz materyal'; }
  else if (g.isThreefoldRepetition()) { res = 'd'; why = 'Aynı pozisyon üç kez tekrarlandı'; }
  else if (g.isDraw()) { res = 'd'; why = '50 hamle kuralı'; }
  else {
    res = endRes === 'd' ? 'd' : endRes === my ? 'w' : 'l';
    why = endWhy || (res === 'w' ? 'Rakip çekildi ya da süresi bitti' : res === 'l' ? 'Çekildin ya da süren bitti' : 'Berabere');
  }
  return {t: res === 'w' ? 'Kazandın' : res === 'l' ? 'Kaybettin' : 'Berabere', w: why};
}
async function getElo(retry) {
  try {
    const {data} = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
    if (!data) { eloNow = false; }
    else {
      prof = data; eloNow = data.elo;
      // sunucu puanı henüz yazmadıysa bir kez daha dene
      if (retry && eloBefore != null && eloNow === eloBefore && endRes !== 'd') { setTimeout(() => getElo(false), 1500); }
    }
  } catch { eloNow = false; }
  if (mode === 'online') ovUpdate();
}
function ovUpdate() {
  const show = !!mode && over && !ovDismissed && !!g;
  $('#ov').classList.toggle('hide', !show);
  if (show) {
    const i = resultInfo(); $('#ovt').textContent = i.t; $('#ovr').textContent = i.w; const analysisBtn=$('#ov').querySelector('[data-a="analyze"]'); if(analysisBtn) analysisBtn.textContent=rectorMode?'REKTÖR raporu':'Analiz';
    $('#ova').textContent = mode === 'online' ? 'Yeni rakip bul' : mode === 'bot' ? 'Rövanş (renkler değişir)' : 'Tekrar oyna';
    $('#ova').style.background = mode === 'online' ? 'var(--bg)' : '';
    const rb = $('#ovrm'); rb.classList.toggle('hide', mode !== 'online'); rb.disabled = rmWait || rmBusy;
    rb.textContent = rmWait ? 'Rövanş bekleniyor…' : rmBusy ? 'Rövanş gönderiliyor…' : rmFrom ? 'Rakip rövanş istiyor: kabul et' : 'Rövanş';
    const e = $('#ove');
    if (mode === 'online' && eloNow !== false && eloBefore != null) {
      if (eloNow == null) { e.textContent = 'Elo güncelleniyor…'; e.style.color = 'var(--mut)'; }
      else { const d = eloNow - eloBefore; e.textContent = `Elo ${eloBefore} → ${eloNow} (${d >= 0 ? '+' : ''}${d})`; e.style.color = d > 0 ? 'var(--g)' : d < 0 ? '#e5534b' : 'var(--mut)'; }
    } else e.textContent = '';
  }
}
$('#st').onclick = () => { if (mode && over) { ovDismissed = false; ovUpdate(); } };
function stat() {
  if (msg) return msg;
  if (mode === 'local') {
    if (g.isCheckmate()) return 'Şah mat. ' + (g.turn() === 'w' ? 'Siyah' : 'Beyaz') + ' kazandı.';
    if (g.isDraw()) return 'Berabere.';
    return (g.inCheck() ? 'Şah! ' : '') + (g.turn() === 'w' ? 'Beyazın' : 'Siyahın') + ' sırası';
  }
  if (g.isCheckmate()) return g.turn() === my ? 'Şah mat. Kaybettin.' : 'Şah mat. Kazandın.';
  if (g.isDraw()) return 'Berabere.';
  return (g.inCheck() ? 'Şah! ' : '') + (g.turn() === my ? 'Sıra sende' : 'Rakip düşünüyor…') + (noEngine && mode === 'bot' ? ' · Stockfish açılamadı (' + (window.__sfErr || '?') + '), yedek motor oynuyor' : '');
}
function savePracticeSnapshot() {
  if (!g || !['bot','local'].includes(mode) || over || !g.history().length && !mode) return;
  try { const snap=JSON.stringify({mode, botR, my, rector:!!rectorMode, moves:g.history(), updated_at:Date.now()}); localStorage.setItem(practiceKey(mode),snap); localStorage.setItem(PRACTICE_SAVE,snap); } catch {}
}
function restorePractice(which) {
  let snap = which ? readPractice(which) : readPractice('bot') || readPractice('local');
  if (!snap || !['bot','local'].includes(snap.mode) || !Array.isArray(snap.moves) || snap.moves.length > 1000 || !Number.isFinite(Number(snap.updated_at))) { ask('Devam edilecek kayıt bulunamadı veya kayıt geçersiz.','Tamam',true); return; }
  restoringPractice=true;
  start(snap.mode,null,snap.botR,snap.my,!!snap.rector);
  try { for (const san of (snap.moves||[])) g.move(san); }
  catch { restoringPractice=false; localStorage.removeItem(practiceKey(snap.mode)); localStorage.removeItem(PRACTICE_SAVE); ask('Kayıt bozuk olduğu için devam edilemiyor.','Tamam',true); return; }
  restoringPractice=false; over=g.isGameOver(); savePracticeSnapshot(); last=null;
  const h=g.history({verbose:true}); if(h.length) last=[h[h.length-1].from,h[h.length-1].to];
  draw(); if(mode==='bot' && !over && g.turn()!==my) botMove();
}
function resumePractice() {
  if (mode || gid || view !== 'home') return;
  const snap = readPractice('bot') || readPractice('local');
  if (snap && Array.isArray(snap.moves)) home();
}

function doMove(m) {
  // Online mode: accept only the player's turn and only one pending server move.
  // This prevents rapid taps from producing overlapping chess-verify requests.
  if (mode === 'online' && (!started || over || ending || pushing > 0 || g?.turn() !== my)) return;
  vi = null;
  const beforeFen = g.fen();
  const from = m.from, to = m.to;
  const res = g.move({from, to, promotion: m.promotion});
  const afterFen = g.fen(), moverColor = res.color;
  last = [from, to]; sel = null; tg = [];
  if ((mode === 'bot' || mode === 'local') && g.isGameOver()) over = true;
  if (mode !== 'online' && !over) savePracticeSnapshot();
  if (over) { try { localStorage.removeItem(practiceKey(mode)); localStorage.removeItem(PRACTICE_SAVE); } catch {} }
  draw();                      // kendi hamlen anında görünür
  playMove(!!res.captured, g.inCheck(), res, over);
  if (mode === 'online') push();
  else if (over) {
    savePracticeGame();
    if (mode === 'bot' && rectorMode) coachMove(beforeFen, afterFen, res.san, moverColor);
  }
  else if (mode === 'bot') {
    const queued=premove;
    const continueBot = () => {
      if (over || mode !== 'bot') return;
      if (queued && g.turn() === my) { premove=null; const legal=g.moves({verbose:true}).find(x=>x.from===queued.from && x.to===queued.to); if (legal) doMove({...legal,promotion:queued.promotion||legal.promotion}); else draw(); }
      else botMove();
    };
    if (rectorMode) coachMove(beforeFen, afterFen, res.san, moverColor).then(continueBot);
    else continueBot();
  }
}

async function savePracticeGame() {
  if (practiceSaved || !g || !['bot','local'].includes(mode) || !g.history().length) return;
  practiceSaved = true; let result='d';
  if (g.isCheckmate()) result = g.turn()==='w'?'b':'w'; else if (endRes==='w' || endRes==='b') result=endRes;
  const whiteName=mode==='bot'?(my==='w'?(prof?.display_name||prof?.username||'Sen'):'Bilgisayar '+botR):'Beyaz';
  const blackName=mode==='bot'?(my==='b'?(prof?.display_name||prof?.username||'Sen'):'Bilgisayar '+botR):'Siyah';
  const newId=(crypto.randomUUID?crypto.randomUUID():'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.random()*16|0;return (c==='x'?r:(r&3|8)).toString(16)}));
  recordWeeklyTask('games',newId);
  const record={id:newId,localOnly:true,synced:false,user_id:user?.id||null,mode,rector:!!rectorMode,opponent_name:mode==='bot'?(rectorMode?'REKTÖR · Bilgisayar '+botR:'Bilgisayar '+botR):'2 kişilik maç',tc:0,white_name:whiteName,black_name:blackName,result,moves:g.history(),pgn:pgnText(),created_at:new Date().toISOString()};
  // V67: localStorage kotası dolarsa önce buluta gönderilmiş eski kayıtlar, sonra en eskiler atılarak yeniden denenir.
  try{
    let arr=[]; try{arr=JSON.parse(localStorage.getItem('echess_local_games_v1')||'[]')}catch{}
    arr.unshift(record);
    let saved=false;
    for(const keep of [300,150,60,20,5]){
      let cand=arr.slice(0,keep);
      if(keep<300) cand=[cand[0],...cand.slice(1).filter(x=>!x.synced)];
      try{localStorage.setItem('echess_local_games_v1',JSON.stringify(cand));saved=true;break;}catch{}
    }
    if(!saved) console.warn('Local match archive failed: depolama dolu');
  }catch(e){console.warn('Local match archive failed',e);}
  syncPracticeQueue();
}
// Çevrimdışı kaydedilen bot/2 kişilik maçları güvenle Supabase'e gönderir.
// Her maçın kendi uuid'si vardır: aynı maç tekrar gönderilse bile sunucu 23505 (zaten var) döner ve tekrar kaydedilmez.
let syncingPractice=false;
async function syncPracticeQueue(){
  if(syncingPractice||!user||!ONLINE_OK||!navigator.onLine) return;
  syncingPractice=true;
  try{
    let arr=[]; try{arr=JSON.parse(localStorage.getItem('echess_local_games_v1')||'[]')}catch{}
    const todo=arr.filter(x=>x&&x.localOnly&&!x.synced&&x.user_id===user.id&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x.id||'')&&Array.isArray(x.moves)&&x.moves.length&&x.pgn);
    for(const r of todo){
      let ok=false;
      try{
        const {error}=await sb.from('practice_games').insert({id:r.id,user_id:user.id,mode:r.mode,opponent_name:r.opponent_name,tc:0,white_name:r.white_name,black_name:r.black_name,result:r.result,moves:r.moves,pgn:r.pgn,created_at:r.created_at});
        ok=!error||error.code==='23505';
        if(error&&!ok) console.warn('Practice game cloud save failed',error);
      }catch(e){ console.warn('Practice game cloud save failed',e); }
      if(!ok) break; // ağ yok veya sunucu hatası: sonra tekrar denenecek, kayıt cihazda duruyor
      try{ // başka sekme araya girmiş olabilir: yeniden okuyup yalnızca bu kaydı işaretle
        const cur=JSON.parse(localStorage.getItem('echess_local_games_v1')||'[]'); const it=cur.find(x=>x.id===r.id); if(it){it.synced=true;} localStorage.setItem('echess_local_games_v1',JSON.stringify(cur));
      }catch{}
    }
  } finally { syncingPractice=false; }
}
async function resign(quiet) {
  if (over) return; over = true;
  if (mode === 'local') { try { localStorage.removeItem(practiceKey(mode)); localStorage.removeItem(PRACTICE_SAVE); } catch {} const sd = g.turn(); endRes = sd === 'w' ? 'b' : 'w'; endWhy = (sd === 'w' ? 'Beyaz' : 'Siyah') + ' çekildi'; msg = endWhy + '.'; playMove(false, false, null, true); savePracticeGame(); draw(); return; }
  if (mode === 'bot') { try { localStorage.removeItem(practiceKey(mode)); localStorage.removeItem(PRACTICE_SAVE); } catch {} }
  msg = 'Çekildin.'; endRes = my === 'w' ? 'b' : 'w'; endWhy = 'Çekildin';
  if (mode === 'online') await endGame(my === 'w' ? 'b' : 'w', 'resign'); else { playMove(false, false, null, true); await savePracticeGame(); }
  if (!quiet) draw();
}

// ===== Süre =====
const fmt = t => { t = Math.max(0, Math.ceil(t / 1000)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
function rem(c) { return ms[c] - (!over && g.turn() === c ? Date.now() - recv : 0); }
function tForClock(){return g ? g.turn() : 'w';}
function clocks() {
  if (mode !== 'online' || !g) return;
  const idleMs=srvNow()-new Date(row0?.turn_ts||(recv-clockSkew)).getTime();
  const abortReady=!over&&started&&opponentOnline===false&&g.history().length===1&&g.turn()!==my&&idleMs>=60000;
  const claimReady=!over&&started&&g.history().length>=2&&g.turn()!==my&&opponentOnline===false&&idleMs>=90000;
  const abortBtn=$('#abortmatch'); if(abortBtn)abortBtn.classList.toggle('hide',!abortReady);
  const claimBtn=$('#claimwin'); if(claimBtn)claimBtn.classList.toggle('hide',!claimReady);
  const o = my === 'w' ? 'b' : 'w';
  const rt=rem(tForClock()); $('#ct').textContent = prefValue('echess_show_clock')==='0' ? '' : fmt(rem(o)); $('#cb').textContent = prefValue('echess_show_clock')==='0' ? '' : fmt(rem(my));
  const low=Math.min(rem('w'),rem('b')); if(low<=30000 && low>0) $('#st').textContent='Az süre kaldı: '+fmt(low);
  if(!abortReady&&opponentOnline===false&&g.history().length===1&&g.turn()!==my&&!over){const wait=Math.max(0,60000-idleMs);$('#st').textContent='Rakip ilk hamlesini yapmadı · ELO etkilenmeden iptal '+fmt(wait)+' sonra açılır';}
  else if(!claimReady&&g.history().length>=2&&g.turn()!==my&&opponentOnline===false&&!over){const wait=Math.max(0,90000-idleMs);$('#st').textContent='Rakip çevrimdışı · galibiyet talebi '+fmt(wait)+' sonra açılır';}
  else if(claimReady) $('#st').textContent='Rakip çevrimdışı görünüyor. Galibiyet talep edebilirsin.';

  if (!over && !ending && started) {
    const t = g.turn();
    if (rem(t) <= 0 && Date.now() >= endRetryAt) { ending = true; endWhy = t === my ? 'Süren bitti' : 'Rakibin süresi bitti'; endGame(t === 'w' ? 'b' : 'w', 'timeout'); }
  }
}
let lastTurnTs = null;
function sync(r) {
  ms = {w: r.white_ms, b: r.black_ms};
  // Sunucu turn_ts'i yalnızca hamlede değişir; beraberlik/rövanş gibi güncellemeler saatin başlangıcını sıfırlamamalı.
  if (!recv || r.turn_ts !== lastTurnTs) {
    lastTurnTs = r.turn_ts;
    const t = Date.parse(r.turn_ts);
    recv = (skewKnown && isFinite(t)) ? Math.min(Date.now(), t + clockSkew) : Date.now();
  }
}
let endRetryAt = 0;
async function endGame(outcome, reason='terminal') {
  try {
    const {data,error}=await sb.functions.invoke('chess-verify',{body:{action:'finish',gid,outcome,reason}});
    if (error || !data?.ok) { ending=false; endRetryAt=Date.now()+4000; msg=data?.error || 'Maç sonucu sunucuda doğrulanamadı.'; draw(); }
  } catch(e) { ending=false; endRetryAt=Date.now()+4000; msg='Maç sonucu gönderilemedi.'; draw(); }
}

// ===== Bot =====
// Kalibrasyon noktaları [bot puanı, Skill Level, maks. derinlik, hamle süresi ms] (uluslararası satranç puan aralıklarına benzer, aralarda doğrusal geçiş)
const CAL = [[800, 0, 1, 50], [1100, 3, 1, 100], [1500, 6, 2, 150], [1800, 10, 4, 250], [2100, 14, 7, 400], [2400, 17, 11, 700], [2700, 19, 16, 1200], [3000, 20, 24, 2000], [3200, 20, 0, 3000]];
function cfg(r) {
  const c = cfg0(r); c.r = r;
  const personality = localStorage.getItem('fry_bot_personality') || 'balanced';
  c.personality = personality;
  // Karakter, çoklu Stockfish adayları arasındaki tercihi ve düşünme bütçesini etkiler.
  if (personality === 'aggressive') c.mt = Math.round(c.mt * 1.08);
  else if (personality === 'defensive') c.mt = Math.round(c.mt * 1.08);
  else if (personality === 'tricky') c.blunder = Math.min(.12, c.blunder + .015);
  else if (personality === 'strategic') { c.mt = Math.round(c.mt * 1.18); if (c.depth) c.depth = Math.min(32, c.depth + 1); }
  return c;
}
function cfg0(r) {
  if (r <= CAL[0][0]) return {skill: 0, depth: 1, mt: 50, blunder: .6 * (CAL[0][0] - r) / 550};
  for (let i = 1; i < CAL.length; i++) {
    if (r <= CAL[i][0]) {
      const a = CAL[i - 1], b = CAL[i], f = (r - a[0]) / (b[0] - a[0]), L = (x, y) => x + (y - x) * f;
      return {skill: Math.round(L(a[1], b[1])), depth: b[2] === 0 ? 0 : Math.max(1, Math.round(L(a[2], b[2]))), mt: Math.round(L(a[3], b[3])), blunder: 0};
    }
  }
  const z = CAL[CAL.length - 1]; return {skill: z[1], depth: 0, mt: z[3], blunder: 0};
}
let sfElo = false; // motor UCI_Elo destekliyorsa gerçek Elo sınırlaması kullanılır
async function engine() {
  if (sf !== null) { if (sf === false) noEngine = true; return sf; }
  try {
    // V57 düzeltmesi: Worker ve WASM adreslerini sayfanın gerçek kök yolundan
    // mutlak olarak çöz. WASM URL'sini worker hash'inde açıkça ver; böylece
    // Netlify alt yolları/PWA açılışlarında yanlış .wasm yolu türetilmez.
    const workerUrl = new URL(SFS[0], document.baseURI);
    const wasmUrl = new URL('./stockfish-19-lite-single.wasm', document.baseURI);
    workerUrl.hash = encodeURIComponent(wasmUrl.href);
    sf = new Worker(workerUrl.href, { type: 'classic', name: 'frychess-stockfish-19' });
    await new Promise((ok, fail) => {
      let settled = false;
      const finish = (err) => { if (settled) return; settled = true; clearTimeout(to); err ? fail(err) : ok(); };
      const to = setTimeout(() => finish(new Error('Stockfish 19 başlatma zaman aşımı')), 25000);
      const h = e => {
        const l = String(e.data);
        if (/option name UCI_Elo/.test(l)) sfElo = true;
        if (l.startsWith('uciok')) { sf.removeEventListener('message', h); finish(); }
      };
      sf.addEventListener('message', h);
      sf.onerror = e => finish(new Error('Stockfish 19 worker yüklenemedi' + (e && e.message ? ': ' + e.message : '')));
      sf.postMessage('uci');
    });
    sf.postMessage('isready');
    return sf;
  } catch (e) {
    try { sf?.terminate(); } catch {}
    sf = false; noEngine = true;
    window.__sfErr = String((e && e.message) || e).slice(0, 60);
    console.error('Stockfish 19 yüklenemedi:', e);
    if ((window.__sfFails = (window.__sfFails || 0) + 1) < 4) setTimeout(() => { if (sf === false) { sf = null; noEngine = false; } }, 3000); // yeniden dene
    return sf;
  }
}
// V67: Stockfish worker'ı tek seferde tek arama için kullanılır (bot ve değerlendirme aramaları karışmasın).
let sfChain = Promise.resolve();
const sfLock = fn => { const run = sfChain.then(fn, fn); sfChain = run.catch(() => {}); return run; };
function personalityMoveBonus(fen, uci, personality) {
  if (!personality || personality === 'balanced') return 0;
  try {
    const ch = new Chess(fen), legal = ch.moves({verbose:true});
    const m = legal.find(x => x.from + x.to + (x.promotion || '') === uci);
    if (!m) return 0;
    const moving = ch.get(m.from), file = m.to.charCodeAt(0) - 97, rank = Number(m.to[1]);
    ch.move({from:m.from,to:m.to,promotion:m.promotion});
    const check = ch.isCheck(), replies = ch.moves({verbose:true});
    const hanging = replies.some(x => x.to === m.to && x.captured);
    const center = 3.5 - Math.abs(file - 3.5);
    const advance = moving?.color === 'w' ? rank - 2 : 7 - rank;
    const capture = m.captured ? Math.min(35, (MV[m.captured] || 0) / 30) : 0;
    if (personality === 'aggressive') return (check ? 42 : 0) + capture + Math.max(0, advance) * 1.2 - (hanging ? 18 : 0);
    if (personality === 'defensive') return (hanging ? -55 : 18) + (check ? 4 : 0) - capture * .15;
    if (personality === 'tricky') return (check ? 34 : 0) + (capture ? capture * .45 : 0) + (replies.length < 8 ? 8 : 0) - (hanging ? 12 : 0);
    if (personality === 'strategic') return center * 7 + (moving && (moving.type === 'n' || moving.type === 'b') && advance > 0 ? 12 : 0) + (check ? 8 : 0) - (hanging ? 24 : 0);
  } catch {}
  return 0;
}
function sfBest(fen, c) { return sfLock(() => sfBestRaw(fen, c)); }
function sfBestRaw(fen, c) {
  return new Promise(resolve => {
    const worker = sf;
    if (!worker || worker === false) { resolve(null); return; }
    let settled = false;
    const multipv = new Map();
    const limit = Math.max(8000, Math.min(30000, Math.round((Number(c.mt) || 1000) + 7000)));
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      resolve(value);
    };
    const onMessage = e => {
      const line = String(e.data || '');
      if (line.startsWith('info ') && !/\b(?:lowerbound|upperbound)\b/.test(line)) {
        const pv = line.match(/\bpv\s+([a-h][1-8][a-h][1-8][qrbn]?)/i);
        const mp = line.match(/\bmultipv\s+(\d+)/);
        const depth = line.match(/\bdepth\s+(\d+)/);
        const score = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)/);
        if (pv && mp) {
          const raw = score ? Number(score[2]) : 0;
          const cp = score ? (score[1] === 'mate' ? (raw > 0 ? 30000 : -30000) : raw) : 0;
          multipv.set(Number(mp[1]), {move:pv[1].toLowerCase(), cp, depth:Number(depth?.[1] || 0)});
        }
      }
      if (line.startsWith('bestmove')) {
        const move = line.trim().split(/\s+/)[1];
        if (!move || move === '(none)') { finish(null); return; }
        const allCandidates = [...multipv.values()].filter(x => /^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(x.move));
        const maxDepth = Math.max(0, ...allCandidates.map(x => x.depth));
        const candidates = allCandidates.filter(x => x.depth === maxDepth);
        if (candidates.length > 1 && c.personality && c.personality !== 'balanced') {
          const bestCp = Math.max(...candidates.map(x => x.cp));
          const pool = candidates.filter(x => x.cp >= bestCp - 90);
          pool.sort((a,b) => (b.cp + personalityMoveBonus(fen,b.move,c.personality)) - (a.cp + personalityMoveBonus(fen,a.move,c.personality)));
          finish(pool[0]?.move || move);
        } else finish(move);
      }
    };
    const onError = () => {
      try { worker.terminate(); } catch {}
      if (sf === worker) { sf = null; noEngine = true; }
      finish(null);
    };
    const timer = setTimeout(() => {
      try { worker.postMessage('stop'); } catch {}
      try { worker.terminate(); } catch {}
      if (sf === worker) { sf = null; noEngine = true; }
      finish(null);
    }, limit);
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError, {once:true});
    try {
      if (sfElo && c.r >= 1320 && c.r < 3100) { worker.postMessage('setoption name UCI_LimitStrength value true'); worker.postMessage('setoption name UCI_Elo value ' + Math.min(3190, c.r)); }
      else { if (sfElo) worker.postMessage('setoption name UCI_LimitStrength value false'); worker.postMessage('setoption name Skill Level value ' + c.skill); }
      worker.postMessage('setoption name MultiPV value 3');
      worker.postMessage('position fen ' + fen);
      worker.postMessage('go ' + (c.depth ? 'depth ' + c.depth + ' ' : '') + 'movetime ' + Math.round(c.mt));
    } catch { finish(null); }
  });
}
// Yedek motor: Stockfish açılamazsa (eski telefon, yavaş bağlantı vb.) basit bir alfa-beta araması oynar. Rastgeleden çok güçlüdür ama Stockfish değildir.
const MV = {p: 100, n: 320, b: 330, r: 500, q: 900, k: 0};
function miniEval(ch) {
  let s = 0, r = 0;
  for (const row of ch.board()) {
    let c = 0;
    for (const p of row) {
      if (p) { let v = MV[p.type]; if (p.type === 'p' || p.type === 'n' || p.type === 'b') v += (3.5 - Math.abs(c - 3.5)) * 4 + (3.5 - Math.abs(r - 3.5)) * 4; s += p.color === 'w' ? v : -v; }
      c++;
    }
    r++;
  }
  return ch.turn() === 'w' ? s : -s;
}
function miniOrder(ms) { return ms.sort((x, y) => ((y.captured ? MV[y.captured] * 10 - MV[y.piece] : 0) + (y.promotion ? 800 : 0)) - ((x.captured ? MV[x.captured] * 10 - MV[x.piece] : 0) + (x.promotion ? 800 : 0))); }
function miniSearch(ch, d, al, be, ply, st) {
  if (st.stop || Date.now() > st.end) { st.stop = true; return 0; }
  const ms = ch.moves({verbose: true});
  if (!ms.length) return ch.inCheck() ? -100000 + ply : 0;
  if (d <= 0) return miniEval(ch);
  miniOrder(ms);
  let best = -1e9;
  for (const m of ms) {
    ch.move({from: m.from, to: m.to, promotion: m.promotion});
    const v = -miniSearch(ch, d - 1, -be, -al, ply + 1, st);
    ch.undo();
    if (st.stop) return 0;
    if (v > best) best = v; if (v > al) al = v; if (al >= be) break;
  }
  return best;
}
function miniBest(game, c, legal) {
  const ch = new Chess(game.fen()), maxD = c.r < 1000 ? 1 : c.r < 1700 ? 2 : 3, noise = Math.max(0, (1900 - c.r) / 5), st = {stop: false, end: Date.now() + 1500};
  let best = legal[0], bestV = -1e9;
  for (let d = 1; d <= maxD; d++) {
    const ms = miniOrder(ch.moves({verbose: true})); let dBest = null, dV = -1e9, al = -1e9;
    for (const m of ms) {
      ch.move({from: m.from, to: m.to, promotion: m.promotion});
      let v = -miniSearch(ch, d - 1, -1e9, -al, 1, st);
      ch.undo();
      if (st.stop) break;
      v += Math.random() * noise;
      if (v > dV) { dV = v; dBest = m; } if (v > al) al = v;
    }
    if (st.stop) break;
    if (dBest) { best = dBest; bestV = dV; }
    if (bestV > 90000) break;
  }
  return legal.find(m => m.from === best.from && m.to === best.to && (m.promotion || '') === (best.promotion || '')) || legal[0];
}
async function botMove() {
  if (!g || mode !== 'bot' || over || g.turn() === my) return;
  const c = cfg(botR), fen = g.fen(), t0 = Date.now(), legal = g.moves({verbose: true});
  if (!legal.length) { if (g.isGameOver()) { over = true; draw(); } return; }
  let mv = null;
  if (Math.random() >= c.blunder) {
    try {
      const worker = await engine();
      if (worker) {
        const u = await sfBest(fen, c);
        if (u) mv = legal.find(m => m.from + m.to + (m.promotion || '') === u);
      }
    } catch (e) { console.warn('Stockfish hamlesi alınamadı; yedek motor kullanılacak:', e); }
  }
  if (!mv) { try { mv = miniBest(g, c, legal); } catch (e) { console.error('yedek motor hatası', e); } }
  if (!mv) mv = legal[Math.floor(Math.random() * legal.length)];
  // Daha görünür düşünme süresi (zayıf botlarda da net görülsün)
  const think = 700 + Math.min(900, botR / 4);
  await new Promise(r => setTimeout(r, Math.max(0, think - (Date.now() - t0))));
  if (over || !mv || mode !== 'bot' || !g || g.fen() !== fen || g.turn() === my) return;
  const freshLegal = g.moves({verbose:true});
  if (!freshLegal.some(m => m.from === mv.from && m.to === mv.to && (m.promotion || '') === (mv.promotion || ''))) mv = freshLegal[0] || null;
  if (!mv) return;
  const beforeFen = g.fen(), moverColor = g.turn();
  const from = mv.from, to = mv.to;
  const res = g.move({from, to, promotion: mv.promotion}), chk = g.inCheck(), afterFen = g.fen();
  last = [from, to]; if (g.isGameOver()) over = true;
  if(!over) savePracticeSnapshot(); else { try{localStorage.removeItem(practiceKey(mode)); localStorage.removeItem(PRACTICE_SAVE)}catch{} savePracticeGame(); }
  await new Promise(resolve => animateMove(from, to, () => { draw(); playMove(!!res.captured, chk, res, over); if (evalEnabled && !over) scheduleEval(); resolve(); }));
  if (rectorMode) await coachMove(beforeFen, afterFen, res.san, moverColor);
}

// ===== Hamle listesi / PGN =====
function plyNums(v) {
  const nums = new Array(v.length); let nn = +g.fen().split(' ')[5], t = g.turn();
  for (let i = v.length - 1; i >= 0; i--) { if (t === 'w') nn--; t = t === 'w' ? 'b' : 'w'; nums[i] = nn; }
  return nums;
}
function mlDraw() {
  const e = $('#ml'); if (!e || !g) return;
  const v = g.history({verbose: true}), nums = plyNums(v);
  e.innerHTML = v.map((m, i) => {
    const n = m.color === 'w' ? nums[i] + '. ' : i === 0 ? nums[i] + '… ' : '';
    const t = (n ? `<span style="opacity:.6">${n}</span>` : '') + m.san;
    return i === v.length - 1 ? `<b style="color:var(--fg)">${t}</b>` : t;
  }).join(' ') || '&nbsp;';
  if (prefValue('echess_auto_scroll')==='1') e.scrollLeft = e.scrollWidth;
}
function pgnText() {
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '.');
  let wn = 'Beyaz', bn = 'Siyah';
  if (mode === 'online' && row0) { wn = row0.white_name || wn; bn = row0.black_name || bn; }
  else if (mode === 'bot') { const me = prof ? (prof.display_name || prof.username) : 'Sen', cpu = 'Bilgisayar ' + botR; wn = my === 'w' ? me : cpu; bn = my === 'w' ? cpu : me; }
  const r = g.isCheckmate() ? (g.turn() === 'w' ? '0-1' : '1-0') : g.isDraw() ? '1/2-1/2' : over ? (endRes === 'w' ? '1-0' : endRes === 'b' ? '0-1' : endRes === 'd' ? '1/2-1/2' : '*') : '*';
  g.header('Event', 'Fry Chess', 'Site', 'satranc.app', 'Date', today, 'White', wn, 'Black', bn, 'Result', r);
  return g.pgn();
}
async function pgnExport() {
  if (!g || !g.history().length) return ask('Henüz hamle yok.', 'Tamam', true);
  const t = pgnText();
  try { await navigator.clipboard.writeText(t); await ask('PGN panoya kopyalandı. Bir PGN görüntüleyicide açıp inceleyebilirsin.', 'Tamam', true); return; } catch {}
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([t], {type: 'text/plain'})); a.download = 'frychess.pgn';
  document.body.appendChild(a); a.click(); a.remove();
}

// ===== Sürükle-bırak =====
function markSel() {
  document.querySelectorAll('#bd .sq.s, #bd .sq.t').forEach(x => x.classList.remove('s', 't', 'c'));
  if (!sel) return;
  const o = sqEl(sel); if (o) o.classList.add('s');
  for (const m of tg) { const el = sqEl(m.to); if (el) { el.classList.add('t'); if (g.get(m.to)) el.classList.add('c'); } }
}
function promoAsk(m) {
  pend = m;
  $('#pr').innerHTML = ['q','r','b','n'].map(x => `<button data-a="promo:${x}"><img src="${PS[`${mine()}${x.toUpperCase()}`]}" alt=""></button>`).join('');
  $('#pr').classList.remove('hide');
}
$('#bd').addEventListener('pointerdown', e => {
  if (e.pointerType !== 'mouse' && prefValue('echess_tap_controls')==='0') return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const q = e.target.closest('.sq');
  if (!q || !g || !mode || over || hintBusy || pend || vi != null || g.turn() !== mine()) return;
  const p = g.get(q.dataset.s);
  if (!p || p.color !== mine()) return;
  drag = {s: q.dataset.s, x: e.clientX, y: e.clientY, id: e.pointerId, on: false, ghost: null, touch: e.pointerType !== 'mouse'};
  // Board captures pointer so dragging remains reliable even when the pointer leaves the originating square.
  try { $('#bd').setPointerCapture(e.pointerId); } catch {}
  if (e.pointerType === 'mouse') e.preventDefault();
});
window.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id) return;
  if (!drag.on) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8) return;
    drag.on = true; sel = drag.s; tg = g.moves({square: drag.s, verbose: true}); markSel();
    const el = sqEl(drag.s), img = el && el.querySelector('img.p');
    if (img) {
      const w = img.getBoundingClientRect().width * 1.25, gh = img.cloneNode();
      gh.className = 'ghost'; gh.style.width = gh.style.height = w + 'px'; drag.ghost = gh; document.body.appendChild(gh); img.style.opacity = '.3';
    }
  }
  if (drag.ghost) { drag.ghost.style.left = e.clientX + 'px'; drag.ghost.style.top = (e.clientY - (drag.touch ? 28 : 0)) + 'px'; }
});
function dragStop(e, cancel) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag; drag = null;
  if (!d.on) return;
  dragEnd = Date.now();
  if (d.ghost) d.ghost.remove();
  const src = sqEl(d.s); if (src) { const img = src.querySelector('img.p'); if (img) img.style.opacity = ''; }
  let m = null;
  if (!cancel) {
    const el = document.elementFromPoint(e.clientX, e.clientY), q = el && el.closest ? el.closest('#bd .sq') : null;
    if (q && q.dataset.s === d.s) { draw(); return; }   // aynı kareye bırakıldı: seçili kalsın
    if (q) m = tg.find(x => x.to === q.dataset.s) || null;
  }
  if (m && !over && !rectorBusy && g.turn() === mine()) { if (m.promotion) { draw(); promoAsk(m); } else doMove(m); return; }
  sel = null; tg = []; draw();
}
window.addEventListener('pointerup', e => dragStop(e, false));
window.addEventListener('pointercancel', e => dragStop(e, true));

// ===== İpucu ve analiz (Stockfish) =====
function sfEval(fen, mt, multi = false) { return sfLock(() => sfEvalRaw(fen, mt, multi)); }
function sfEvalRaw(fen, mt, multi = false) {
  return new Promise(res => {
    const worker = sf;
    const empty = {best: null, cp: null, secondCp: null, mate: null};
    if (!worker) { res(empty); return; }
    const scores = {};
    let mate = null;
    let done = false;
    const finish = v => { if (done) return; done = true; clearTimeout(timer); worker.removeEventListener('message', h); worker.removeEventListener('error', onErr); res(v); };
    const onErr = () => { try { worker.terminate(); } catch {} if (sf === worker) { sf = null; noEngine = true; } finish(empty); };
    const timer = setTimeout(() => {
      // Zaman aşımı: geç gelen bestmove sonraki aramaya karışmasın diye worker sonlandırılır.
      try { worker.terminate(); } catch {}
      if (sf === worker) { sf = null; noEngine = true; }
      finish(empty);
    }, Math.max(8000, (Number(mt) || 1000) + 7000));
    const h = e => {
      const l = String(e.data);
      if (l.startsWith('info') && !/lowerbound|upperbound/.test(l)) {
        const m = l.match(/score (cp|mate) (-?\d+)/);
        if (m) {
          const ix = +(l.match(/\bmultipv (\d+)/) || [0,1])[1];
          if (ix === 1) mate = m[1] === 'mate' ? +m[2] : null;
          scores[ix] = m[1] === 'cp' ? +m[2] : (+m[2] > 0 ? 100000 - +m[2] : -100000 - +m[2]);
        }
      } else if (l.startsWith('bestmove')) {
        const b = l.trim().split(/\s+/)[1];
        finish({best: b && b !== '(none)' ? b : null, cp: scores[1] ?? null, secondCp: scores[2] ?? null, mate});
      }
    };
    worker.addEventListener('message', h);
    worker.addEventListener('error', onErr, {once: true});
    try {
      if (sfElo) worker.postMessage('setoption name UCI_LimitStrength value false');
      worker.postMessage('setoption name Skill Level value 20');
      worker.postMessage('setoption name MultiPV value ' + (multi ? 2 : 1));
      worker.postMessage('position fen ' + fen); worker.postMessage('go movetime ' + mt);
    } catch { finish(empty); }
  });
}

function rectorWinPct(cp) {
  const x = Math.max(-3000, Math.min(3000, cp));
  return 100 / (1 + Math.exp(-0.00368208 * x));
}

// REKTÖR yorumlarını konum FEN'iyle eşleştir; geçmişte seçilen konum kendi yorumunu gösterir.
const rectorComments = new Map();
function setRectorComment(fen, titleText, bodyText) {
  rectorComments.set(fen, {title: titleText, body: bodyText});
  if (g && vi != null) {
    const selectedFen = (() => {
      const H = g.history({verbose:true});
      let base; try { base = g.header().FEN; } catch {}
      const c = base ? new Chess(base) : new Chess();
      for (let i=0; i<vi && i<H.length; i++) c.move(H[i].san);
      return c.fen();
    })();
    const selected = rectorComments.get(selectedFen);
    if (selected) { $('#rectorcoachtitle').textContent = selected.title; $('#rectorcoachtext').textContent = selected.body; }
  }
}
async function coachMove(beforeFen, afterFen, san, moverColor) {
  if (!rectorMode || mode !== 'bot') return;
  const box = $('#rectorcoach'), title = $('#rectorcoachtitle'), body = $('#rectorcoachtext');
  if (!box || !title || !body) return;
  rectorBusy = true;
  box.classList.remove('hide');
  body.style.whiteSpace = 'pre-line';
  const who = moverColor === my ? 2 : 3;               // 2: oyuncu (sen), 3: REKTÖR (o)
  const whoTitle = who === 2 ? 'Senin hamlen' : 'REKTÖR’ün hamlesi';
  // Hamle metni teknik kod (Nf3, e2e4) yerine Türkçe anlatımla gösterilir.
  const plain = (narrator && narrator.describeMove(beforeFen, san, who, 'p')) || (who === 2 ? 'Hamleni yaptın.' : 'REKTÖR hamlesini yaptı.');
  title.textContent = whoTitle;
  body.textContent = plain + '\nHamle değerlendiriliyor…';
  try {
    const terminal = new Chess(afterFen);
    if (terminal.isCheckmate()) {
      title.textContent = whoTitle + ' · Mat!';
      body.textContent = plain + '\n' + (who === 2 ? 'Şah mat! Maçı sen bitirdin.' : 'Şah mat! REKTÖR maçı bitirdi.');
      setRectorComment(afterFen, title.textContent, body.textContent);
      return;
    }
    if (terminal.isDraw()) {
      title.textContent = 'Maç sona erdi · Berabere';
      body.textContent = plain + '\nBu hamleyle konum berabere sonuçlandı.';
      setRectorComment(afterFen, title.textContent, body.textContent);
      return;
    }
    if (!await engine()) throw new Error('Stockfish açılamadı');
    const before = await sfEval(beforeFen, 700, true);
    if (!rectorMode || mode !== 'bot' || g.fen() !== afterFen) return;
    const after = await sfEval(afterFen, 650);
    if (!rectorMode || mode !== 'bot' || g.fen() !== afterFen) return;
    if (before.cp == null || after.cp == null) throw new Error('Pozisyon puanı alınamadı');

    const turnBefore = beforeFen.split(' ')[1];
    const turnAfter = afterFen.split(' ')[1];
    const whiteBefore = turnBefore === 'w' ? before.cp : -before.cp;
    const whiteAfter = turnAfter === 'w' ? after.cp : -after.cp;
    const moverBefore = moverColor === 'w' ? whiteBefore : -whiteBefore;
    const moverAfter = moverColor === 'w' ? whiteAfter : -whiteAfter;
    const loss = Math.max(0, rectorWinPct(moverBefore) - rectorWinPct(moverAfter));
    // Hamle kimliği mevcut PGN geçmişinin son hamlesinden bağımsız olarak SAN üzerinden doğrulanır.
    const bestUci = before.best || '';
    const currentUci = (() => {
      try {
        const c = new Chess(beforeFen), h = c.move(san);
        return h ? h.from + h.to + (h.promotion || '') : '';
      } catch { return ''; }
    })();
    const isBest = !!bestUci && currentUci === bestUci;
    const gap = before.secondCp == null ? 0 : Math.max(0, rectorWinPct(before.cp) - rectorWinPct(before.secondCp));
    const missedMate = moverBefore > 99000 && moverAfter < 99000 && !isBest;
    const label = rectorInsights.classifyMoveImpact({loss,isBest,gap,missedMate});
    // Sınıflandırma ve kısa öğretim ipucu mevcut motor sonuçlarından üretilir; ek analiz yapılmaz.
    const explanation = (narrator
      ? narrator.coachText({beforeFen, played: san, best: bestUci, label, loss, isBest, who})
      : plain + '\n' + label + '.') + '\n\n' + rectorInsights.learningCue(label);
    title.textContent = whoTitle + ' · ' + label;
    body.textContent = explanation;
    setRectorComment(afterFen, title.textContent, explanation);
    box.dataset.grade = label;

} catch (e) {
    if (rectorMode && mode === 'bot' && g.fen() === afterFen) {
      title.textContent = 'REKTÖR · Değerlendirme yapılamadı';
      body.textContent = plain + '\nBu hamle şu anda değerlendirilemedi. Maç devam ediyor.';
      setRectorComment(afterFen, title.textContent, body.textContent);

console.warn('REKTÖR hamle değerlendirmesi:', e);
    }
  } finally {
    rectorBusy = false;
  }
}

async function hintGo() {
  if (!g || !mode || mode === 'online' || over || hintBusy || g.turn() !== mine()) return;
  hintBusy = true; msg = 'İpucu hesaplanıyor…'; draw();
  const fen = g.fen(); let u = null, ok = false;
  if (await engine()) { ok = true; u = (await sfEval(fen, 700)).best; }
  hintBusy = false; msg = ok ? '' : 'Motor yüklenemedi, ipucu verilemiyor.';
  if (u && g.fen() === fen) hint = {fen, from: u.slice(0, 2), to: u.slice(2, 4)};
  draw();
}
async function analyze() {
  if (!g || !g.history().length) return ask('Analiz için önce hamle yapılmalı.', 'Tamam', true);
  // Ayrı inceleme ekranı sabit derinlikli Stockfish analizi, ilerleme/iptal,
  // hamle sınıflandırması, avantaj grafiği ve analiz önbelleğini yönetir.
  const reviewUrl = new URL('./review.html', document.baseURI);
  reviewUrl.searchParams.set('pgn', pgnText());
  if (rectorMode) { reviewUrl.searchParams.set('rector', '1'); if (mode === 'bot' && my) reviewUrl.searchParams.set('mine', my); }
  location.href = reviewUrl.href;
}

// ===== Online: beraberlik teklifi ve rövanş =====
function drBtn() { const b = $('#dr'); if (!b) return; b.disabled = !!over || drawBusy || drawOff === my; b.textContent = drawOff === my ? 'Teklif edildi' : drawBusy ? 'Gönderiliyor…' : 'Beraberlik'; }
async function drawAsk() {
  if (dlgDraw || drawBusy || !gid) return;
  const tok = ++drawTok, requestGameId = gid; dlgDraw = true;
  const ok = await ask('Rakip beraberlik teklif ediyor. Kabul ediyor musun?', 'Kabul et', false, 'Reddet');
  dlgDraw = false;
  if (tok !== drawTok || over || gid !== requestGameId || mode !== 'online') return;
  drawBusy = true;
  try {
    if (ok) {
      // Kabul, sunucu tarafında doğrulanıp puanlı maç ELO'su güvenli biçimde güncellenir.
      // Eski respond_draw(true) yolu end_game() üzerinden profil koruma tetikleyicisine takılabiliyordu.
      const {data, error} = await sb.functions.invoke('online-game-action', {body: {action: 'draw_accept', gid: requestGameId}});
      if (error || !data?.ok) { msg = data?.error || 'Beraberlik kabul edilemedi. Bağlantını kontrol edip tekrar dene.'; draw(); }
    } else {
      const {data, error} = await sb.rpc('respond_draw', {p_gid: requestGameId, p_accept: false});
      if (error || data !== true) { msg = 'Beraberlik teklifi reddedilemedi.'; draw(); }
    }
  } catch { if (gid === requestGameId) { msg = 'Beraberlik yanıtı gönderilemedi.'; draw(); } }
  finally { drawBusy = false; }
  if (gid === requestGameId) await refresh();
}
function drawState(r) {
  const prev = drawOff; drawOff = r.status === 'playing' ? (r.draw_offer || null) : null;
  if (dlgDraw && (!drawOff || drawOff === my)) { drawTok++; askCancel(); }
  if (drawOff && drawOff !== my && !dlgDraw && !over) drawAsk();
  if (prev === my && !drawOff && r.status === 'playing' && r.draw_declined_fen === r.fen) {
    msg = 'Rakip beraberliği reddetti.';
    setTimeout(() => { if (msg.startsWith('Rakip beraberliği')) { msg = ''; draw(); } }, 3000);
  }
  drBtn();
}
async function joinNext(id) {
  if (joining || !id) return; joining = true;
  const sourceGameId = gid;
  try {
    const {data} = await sb.from('chess_games').select('*').eq('id', id).maybeSingle();
    if (gid !== sourceGameId || mode !== 'online' || !data || data.status !== 'playing') return;
    if (ch) { await sb.removeChannel(ch); ch = null; }
    clearInterval(tick); clearTimeout(finTimer);
    gid = data.id; started = true; sub(gid); start('online', data);
  } finally { joining = false; }
}

// ===== Online =====
async function leave() {
  anTok++; if (mode === 'online' && rmWait && gid) sb.rpc('cancel_rematch', {p_gid: gid}).then(() => {}, () => {});
  clearInterval(wt); clearInterval(matchWaitTicker); matchWaitTicker=null; clearTimeout(waitTimeout); waitTimeout=null; clearInterval(tick); clearInterval(presenceTimer); presenceTimer=null; if (chal) cancelChal();
  if (ch) { await sb.removeChannel(ch); ch = null; }
  if (gid && !started && user) { try { await sb.rpc('cancel_waiting_game', {p_gid: gid}); } catch {} }
  clearTimeout(finTimer); localStorage.removeItem(SAVE); $('#ov').classList.add('hide');
  gid = null; started = false; mode = null; over = true; pushing = 0;
}
function presenceSync() {
  const el=$('#presence'); if(!el||mode!=='online'||!row0)return;
  const opponentId=my==='w'?row0.black_id:row0.white_id;
  const state=ch?.presenceState?.()||{};
  const online=Object.values(state).flat().some(meta=>meta&&meta.user_id===opponentId); opponentOnline=online;
  el.textContent=online?'● Rakip çevrimiçi':'○ Rakip çevrimdışı / bağlantı bekleniyor';
  el.style.color=online?'var(--g)':'var(--mut)';
}
async function heartbeatPresence(){if(mode!=='online'||!gid||!user||!started||over)return;try{await sb.from('game_presence').upsert({game_id:gid,user_id:user.id,seen_at:new Date(srvNow()).toISOString()},{onConflict:'game_id,user_id'});}catch{}}
function sub(id) {
  clearInterval(presenceTimer);
  const channel=sb.channel('g'+id,{config:{presence:{key:user?.id||'guest'}}})
    .on('postgres_changes', {event: 'UPDATE', schema: 'public', table: 'chess_games', filter: 'id=eq.' + id}, p => onRow(p.new))
    .on('presence',{event:'sync'},presenceSync)
    .on('presence',{event:'join'},presenceSync)
    .on('presence',{event:'leave'},presenceSync);
  ch=channel;
  channel.subscribe(async status=>{if(status==='SUBSCRIBED' && gid===id && mode==='online'){try{await channel.track({user_id:user.id,seen_at:new Date().toISOString()});}catch{}presenceSync();heartbeatPresence();refresh();clearInterval(presenceTimer);presenceTimer=setInterval(heartbeatPresence,15000);}});
}
async function findOnline() {
  if (!ONLINE_OK || !navigator.onLine) return ask('Gerçek rakiple oynamak için internet gerekli. Bilgisayara karşı oynayabilirsin.', 'Tamam', true);
  if (!user || !prof) { $('#err').textContent = 'Online oynamak için giriş yap.'; return show('auth'); }
  show('wait'); $('#wh').textContent = 'Rakip aranıyor…'; $('#wtxt').textContent = tc + ' dk · en yakın puanlı rakip aranıyor'; mode='online'; started = false; over=false;
  const mine = prof.elo, since = new Date(srvNow() - 90000).toISOString(), matchStartedAt=Date.now();
  const toleranceAt = elapsed => elapsed < 5000 ? 100 : elapsed < 10000 ? 150 : elapsed < 20000 ? 250 : 400;
  const tryJoin = async (excludeId = null) => {
    const {data, error: searchError} = await sb.from('chess_games').select('*').eq('status', 'waiting').eq('variant', 'standard').is('black_id', null).eq('tc', tc).neq('white_id', user.id).gt('updated_at', since).order('updated_at', {ascending:true}).limit(50);
    if (searchError) return {error: searchError};
    const tolerance=toleranceAt(Date.now()-matchStartedAt);
    for (const w of (data || []).filter(x=>x.id!==excludeId && Math.abs((Number(x.white_rating)||0)-mine)<=tolerance).sort((a, b) => Math.abs(a.white_rating - mine) - Math.abs(b.white_rating - mine))) {
      const {data: joined, error: joinError} = await sb.rpc('join_waiting_game', {p_gid: w.id});
      if (!joinError && joined && joined.id) return {joined};
    }
    return {};
  };
  const first = await tryJoin();
  if (first.error) { await leave(); await ask('Rakip araması başlatılamadı. Bağlantını kontrol edip yeniden deneyebilirsin.', 'Tamam', true); return; }
  if (first.joined) { gid = first.joined.id; started = true; clearInterval(matchWaitTicker); matchWaitTicker=null; sub(gid); return start('online', first.joined); }
  const {data: n, error} = await sb.rpc('create_waiting_game', {p_tc: tc});
  if (error || !n || !n.id) { await leave(); await ask('Bekleme kuyruğu oluşturulamadı. Bağlantını kontrol edip tekrar dene.', 'Tamam', true); return; }
  gid = n.id; sub(gid);
  clearInterval(wt); wt = null; clearInterval(matchWaitTicker);
  const waitingId=gid; let retryBusy=false;
  matchWaitTicker=setInterval(()=>{if(gid!==waitingId||started||mode!=='online'){clearInterval(matchWaitTicker);matchWaitTicker=null;return;}const elapsed=Math.floor((Date.now()-matchStartedAt)/1000),tolerance=toleranceAt(elapsed*1000);$('#wtxt').textContent=`${tc} dk · ${elapsed} sn · ±${tolerance} ELO aralığında aranıyor`;},1000);
  // V121: Kuyrukta beklerken aralıklı yeniden tarama; yeni oyunculara daha hızlı eşleşme.
  wt=setInterval(async()=>{
    if(retryBusy || gid!==waitingId || started || mode!=='online') return;
    retryBusy=true;
    try {
      const retry=await tryJoin(waitingId);
      if(retry.error){$('#wtxt').textContent='Eşleştirme bağlantısı geçici olarak kesildi; tekrar denenecek…';return;}
      if(retry.joined && gid===waitingId && !started){
        clearInterval(wt); wt=null; clearInterval(matchWaitTicker); matchWaitTicker=null; clearTimeout(waitTimeout);
        try { await sb.rpc('cancel_waiting_game',{p_gid:waitingId}); } catch {}
        if(ch){await sb.removeChannel(ch);ch=null;}
        gid=retry.joined.id; started=true; sub(gid); start('online',retry.joined);
      }
    } finally { retryBusy=false; }
  },5000);
  waitTimeout=setTimeout(async()=>{
    if(gid!==waitingId || started || mode!=='online') return;
    clearInterval(wt); wt=null; clearInterval(matchWaitTicker); matchWaitTicker=null;
    try { await sb.rpc('cancel_waiting_game', {p_gid: waitingId}); } catch {}
    gid=null; if(ch){await sb.removeChannel(ch);ch=null;}
    const playBot=await ask('30 saniye içinde rakip bulunamadı. Bilgisayara karşı oynamak ister misin?','Botla oyna');
    if(playBot){await leave(); start('bot',null,Math.max(800,Math.min(2400,prof?.elo||1200)));} else {await leave();home();}
  },30000);
}

function applyRemote(r) {
  capNow = false;
  if (r.fen === g.fen()) return;
  if (r.last) {
    const [from, to] = r.last.split(',');
    for (const p of [undefined, 'q', 'r', 'b', 'n']) {
      let res; try { res = g.move({from, to, promotion: p}); } catch { continue; }
      if (g.fen() === r.fen) { last = [from, to]; capNow = !!res.captured; return; }
      g.undo();
    }
  }
  if (Array.isArray(r.move_history)) {
    try { g = new Chess(); for (const san of r.move_history) g.move(san); }
    catch { g = new Chess(r.fen); }
  } else g = new Chess(r.fen);
  last = r.last ? r.last.split(',') : null; // sunucu doğrulamalı hamle geçmişi ayrıca saklanır
}
function onRow(r) {
  if (!isCurrentGameRow(gid, r) || !shouldApplyGameRow(row0, r)) return;
  if(row0)row0=r; presenceSync();
  if (!started) { if (r.status === 'playing') { started = true; clearInterval(wt); clearInterval(matchWaitTicker); matchWaitTicker=null; start('online', r); } return; }
  const newlyFinished = r.status === 'finished' && !over;
  sync(r);
  drawState(r);
  let moved = false;
  if (!pushing) { const before = g.fen(); applyRemote(r); moved = g.fen() !== before; if (moved) { sel = null; tg = []; } }
  if (r.status === 'finished') {
    recordWeeklyTask('games', gid || r.id);
    clearTimeout(finTimer);
    over = true; endRes = r.result; msg = r.result === 'd' ? 'Berabere.' : r.result === my ? 'Kazandın.' : 'Kaybettin.';
    if (r.result === 'd' && !g.isGameOver()) endWhy = 'Beraberlik anlaşması';
    rmWait = r.rematch_by === my; rmFrom = r.rematch_by && r.rematch_by !== my ? r.rematch_by : null; if (rmFrom) ovDismissed = false;
    if (r.next_game_id) joinNext(r.next_game_id);
    clearInterval(tick); clearInterval(presenceTimer); localStorage.removeItem(SAVE);
    if (newlyFinished && !muted) { unlock(); setTimeout(() => { if (!muted && ac && ac.state === 'running') { try { woodKnock(0.78, 0, true); woodKnock(0.88, 0.2, true); tone(220, 110, 0.42, 0.12, 'sine', 0.42); } catch {} } }, 0); }
    if (!eloAsked) { eloAsked = true; getElo(true); }
  } else if (g.isGameOver() && !pushing) {
    // Hamleyi yapan taraf sonucu bildirmezse (bağlantı koptuysa) 3 sn sonra biz bildirelim
    const id = gid; clearTimeout(finTimer);
    finTimer = setTimeout(() => { if (gid === id && mode === 'online' && !over) endGame(g.isCheckmate() ? (g.turn() === 'w' ? 'b' : 'w') : 'd', 'terminal'); }, 3000);
  }
  if (moved && last && last.length === 2) animateMove(last[0], last[1], () => { draw(); playMove(capNow, g.inCheck()); }); else draw();
  if (moved && premove && g.turn()===my && !over) { const q=premove; premove=null; const legal=g.moves({verbose:true}).find(x=>x.from===q.from&&x.to===q.to); if(legal) doMove({...legal,promotion:q.promotion||legal.promotion}); else draw(); }
}
async function refresh() {
  if (!gid || mode !== 'online') return;
  const {data} = await sb.from('chess_games').select('*').eq('id', gid).maybeSingle();
  if (data) onRow(data);
}
async function push() {
  // Defensive guard in addition to doMove's input gate.
  if (pushing > 0) return;
  pushing++;
  try {
    const moves = g.history();
    const {data,error} = await sb.functions.invoke('chess-verify', {body:{action:'move', gid, moves}});
    if (error || !data?.ok) {
      msg = data?.error || 'Sunucu hamleyi doğrulayamadı. Bağlantıyı kontrol et.';
      draw(); await refresh(); return;
    }
    sync(data.game);
    if (data.game) row0 = data.game; // yenileme/bağlantı kurtarma için en güncel sunucu satırı
    if (data.game && data.game.status === 'finished') onRow(data.game);   // sunucu mat/beraberliği hamlede kendisi bitirir
  } catch (e) {
    msg = 'Hamle sunucuya gönderilemedi.'; draw(); await refresh();
  } finally { pushing--; }
}
setInterval(() => { if (mode === 'online' && started && !over && !pushing && g && g.turn() !== my && document.visibilityState === 'visible' && navigator.onLine) refresh(); }, 7000);
window.addEventListener('pagehide', () => { if (mode === 'bot' || mode === 'local') savePracticeSnapshot(); });
window.addEventListener('beforeunload', () => { if (mode === 'bot' || mode === 'local') savePracticeSnapshot(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') { if (mode === 'bot' || mode === 'local') savePracticeSnapshot(); return; }
  if (mode === 'online' && started) refresh();
  else if (gid && !started) sb.from('chess_games').select('*').eq('id', gid).maybeSingle().then(({data}) => { if (data) onRow(data); });
});
window.addEventListener('online', () => { if (mode === 'online' && started) refresh(); syncPracticeQueue(); });
window.addEventListener('offline', () => { if (mode === 'bot' || mode === 'local') savePracticeSnapshot(); if (mode === 'online' && started) { msg = 'İnternet bağlantısı kesildi. Bağlantı gelince oyun otomatik eşitlenecek.'; draw(); } });
// (Service Worker kaydı dosyanın en başına taşındı)

// ← → tuşlarıyla hamleleri gez (maç bitse de çalışır)
document.addEventListener('keydown', e => {
  if (!g || !mode || /INPUT|TEXTAREA/.test((e.target.tagName || ''))) return;
  const a = e.key === 'ArrowLeft' ? 'prev' : e.key === 'ArrowRight' ? 'next' : e.key === 'Home' ? 'first' : e.key === 'End' ? 'live' : null;
  if (a) { e.preventDefault(); document.querySelector(`.nv [data-a="${a}"]`)?.click(); }
});
