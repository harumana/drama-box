/* DRAMA BOX — 첫 페인트 전에 테마·앨범아트 설정을 적용해 깜빡임을 막는다.
   (인라인 스크립트 대신 파일로 두어 CSP script-src 에서 'unsafe-inline' 을 쓰지 않는다) */
try {
  var raw = localStorage.getItem('dramabox.v1');
  var st = raw ? (JSON.parse(raw).settings || {}) : {};
  var th = st.theme || 'system';
  document.documentElement.dataset.theme = th;
  var dark = th === 'dark' || (th === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  var m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', dark ? '#12141c' : '#f6f7fb');
  if (st.artHidden) document.documentElement.classList.add('no-art');
} catch (e) {}
