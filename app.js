/* 개인 휴대폰 화면: 등록 + 2초마다 바뀌는 실시간 출근 QR */
(function () {
  const { api, Clock, esc, boardHtml, qrSvg, toast, toMin, pad } = window.Poten;
  const LS = 'potenCheckinDevice.v1';
  const LAST = 'potenCheckinLast.v1'; // 마지막 서버 응답(앱을 열자마자 보여 주려고)
  const STEP_MS = 2000; // 서버 Code.gs의 QR_STEP_MS와 같아야 함
  const $ = id => document.getElementById(id);

  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;

  let cred = load();
  let info = null;          // 마지막 서버 응답
  let offlineMsg = '';
  let renderedMode = '';
  let renderedHtml = '';
  let qrStep = -1;
  let pollTimer = null;

  function load() { try { return JSON.parse(localStorage.getItem(LS) || 'null'); } catch (e) { return null; } }
  function save(c) { localStorage.setItem(LS, JSON.stringify(c)); }

  async function hmacHex(keyStr, msg) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(keyStr), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(msg));
    return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  /* ───── 등록 ───── */
  function hashCode() { const m = location.hash.match(/reg=([A-Za-z0-9]{4,8})/); return m ? m[1].toUpperCase() : ''; }

  function showRegister() {
    $('v-register').hidden = false;
    $('v-main').hidden = true;
    $('whoami').textContent = '';
    const code = hashCode() || sessionStorage.getItem('regCode') || '';
    if (code) { sessionStorage.setItem('regCode', code); $('reg-code').value = code; }
    if (isIOS && !standalone) {
      $('ios-guide').hidden = false;
      $('reg-form').hidden = true;
      $('ios-code').textContent = code || '관리자에게 받은 6자리 코드';
      $('ios-code').classList.toggle('text', !code);
    }
  }

  $('ios-skip').onclick = () => { $('reg-form').hidden = false; $('ios-guide').hidden = true; };

  /* ───── 안드로이드: 홈 화면 아이콘 만들기 안내 ─────
   * 등록한 그 브라우저에서 아이콘을 만들어야 등록 정보가 이어짐(크롬·삼성 인터넷은 저장 공간이 따로)
   * 크롬은 '설치' 창을 바로 띄울 수 있으면 버튼으로, 아니면 메뉴 순서 안내 */
  const isAndroid = /Android/i.test(navigator.userAgent);
  const isSamsung = /SamsungBrowser/i.test(navigator.userAgent);
  const INSTALL_HIDE = 'potenInstallHide.v1';
  let installEvt = null;
  function showInstall() {
    const el = $('install-guide');
    let hide = false;
    try { hide = !!localStorage.getItem(INSTALL_HIDE); } catch (e) { /* 무시 */ }
    if (!cred || !isAndroid || standalone || hide) { el.hidden = true; return; }
    $('install-steps').innerHTML = isSamsung
      ? '<li>화면 아래 <b>≡</b>(줄 3개)를 누릅니다</li><li><b>현재 페이지 추가</b> → <b>홈 화면</b>을 누릅니다</li><li><b>추가</b>를 누르면 홈 화면에 <b>포텐 출근</b> 아이콘이 생깁니다</li>'
      : '<li>크롬 오른쪽 위 <b>⋮</b>(점 3개)를 누릅니다</li><li><b>홈 화면에 추가</b>(또는 <b>앱 설치</b>)를 누릅니다</li><li><b>설치</b> 또는 <b>추가</b>를 누르면 홈 화면에 <b>포텐 출근</b> 아이콘이 생깁니다</li>';
    $('install-btn').hidden = $('install-or').hidden = !installEvt;
    el.hidden = false;
  }
  function closeInstall() {
    try { localStorage.setItem(INSTALL_HIDE, '1'); } catch (e) { /* 무시 */ }
    $('install-guide').hidden = true;
  }
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (cred) showInstall(); });
  window.addEventListener('appinstalled', () => { closeInstall(); toast('홈 화면에 추가했습니다. 다음부터 포텐 출근 아이콘으로 여세요.', 'ok'); });
  $('install-btn').onclick = async () => {
    if (!installEvt) return;
    installEvt.prompt();
    try { const c = await installEvt.userChoice; if (c && c.outcome === 'accepted') closeInstall(); } catch (e) { /* 무시 */ }
    installEvt = null;
    if (!$('install-guide').hidden) showInstall();
  };
  $('install-done').onclick = closeInstall;

  $('reg-btn').onclick = async () => {
    const code = $('reg-code').value.trim().toUpperCase();
    if (code.length !== 6) return toast('6자리 등록 코드를 입력해 주세요.', 'err');
    const btn = $('reg-btn');
    btn.disabled = true; btn.textContent = '등록 중…';
    try {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const secret = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
      const r = await api('register', { code: code, secret: secret, ua: navigator.userAgent });
      cred = { deviceId: r.deviceId, secret: secret, empId: r.empId, name: r.name, at: Date.now() };
      save(cred);
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
      sessionStorage.removeItem('regCode');
      history.replaceState(null, '', location.pathname);
      toast(r.name + '님 휴대폰이 등록되었습니다.', 'ok');
      startMain();
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      btn.disabled = false; btn.textContent = '등록하기';
    }
  };

  /* ───── 메인 ───── */
  function startMain() {
    $('v-register').hidden = true;
    $('v-main').hidden = false;
    $('whoami').textContent = cred.name + '님';
    $('devinfo').textContent = '등록 기기 ' + cred.deviceId;
    showInstall();
    // 서버 응답(2~5초)을 기다리지 않고 바로 그림: 오늘 받은 응답이 있으면 그것으로, 없으면 체크 시간 안에는 QR부터
    // (QR은 휴대폰에 저장된 키로 만들고, 출근 여부는 공기계가 서버에서 확인)
    try {
      const c = JSON.parse(localStorage.getItem(LAST) || 'null'), p = Clock.seoulParts();
      if (c && c.deviceId === cred.deviceId && c.info && c.info.day && (c.info.day.test || c.info.day.date === p.y + '-' + pad(p.m) + '-' + pad(p.d))) info = c.info;
    } catch (e) { /* 무시 */ }
    render();
    refresh();
  }

  async function refresh() {
    clearTimeout(pollTimer);
    try {
      const r = await api('me', { deviceId: cred.deviceId });
      if (!r.registered) {
        localStorage.removeItem(LS);
        localStorage.removeItem(LAST);
        cred = null;
        toast('등록이 해제된 휴대폰입니다. 관리자에게 새 코드를 받아 다시 등록해 주세요.', 'err');
        showRegister();
        return;
      }
      // '출근이 기록되었습니다'는 서버가 '대기'라고 했던 사람이 '출근'으로 바뀔 때만(앱을 막 열었거나 방금 등록한 경우는 제외)
      const before = info && info.me ? info.me.status : '';
      info = r;
      if (before === 'pending' && r.me && r.me.status === 'done') {
        try { navigator.vibrate && navigator.vibrate([120, 60, 120]); } catch (e) {}
        toast('출근이 기록되었습니다.', 'ok');
      }
      offlineMsg = '';
      try { localStorage.setItem(LAST, JSON.stringify({ deviceId: cred.deviceId, info: r })); } catch (e) { /* 저장 불가 */ }
    } catch (e) {
      offlineMsg = e.message;
    }
    render();
    // QR 화면에서는 출근 완료를 알아채려고 15초마다 확인(너무 잦으면 서버·휴가시스템 파일 호출이 늘어남)
    pollTimer = setTimeout(refresh, mode() === 'qr' ? 15000 : 60000);
  }

  function windowState() {
    const day = info && info.day;
    const start = toMin(day ? day.scanStart : '07:30');
    const end = toMin(day ? day.scanEnd : '10:05');
    if (day && day.test) return day.windowState;
    const now = Clock.minutes();
    return now < start ? 'before' : now > end ? 'after' : 'open';
  }

  function mode() {
    if (!info) return windowState() === 'open' ? 'qr' : 'offline'; // 응답 전·연결 안 될 때도 체크 시간이면 QR
    const me = info.me;
    if (!me || me.status === 'leave') return 'none';
    if (me.status === 'done') return 'done';
    return windowState() === 'open' ? 'qr' : windowState();
  }

  function render() {
    const m = mode();
    const day = info && info.day;
    const st = $('state');
    let h = offlineMsg ? '<div class="notice err">' + esc(offlineMsg) + '</div>' : '';
    const big = (t, msg) => '<div class="state-big">' + t + '</div>' + (msg ? '<p class="state-msg">' + msg + '</p>' : '');
    if (m === 'qr') {
      h += big('체크기에 비춰 주세요', '지문을 찍은 뒤, 2~3초 그대로 들고 계세요')
        + '<div class="qr-box" id="qr"></div><div class="live" id="live"></div>'
        + '<p class="state-msg">' + esc(day ? day.scanEnd : '10:05') + '까지 · 캡처 화면은 인정되지 않습니다</p>'
        + '<p class="state-tip">잘 안 읽히면 휴대폰 화면 밝기를 올려 주세요</p>';
    } else if (m === 'done') {
      const me = info.me;
      h += big('출근 완료')
        + '<div class="state-times"><div><small>인정 출근</small><b>' + esc(me.slot) + '</b></div><div><small>퇴근 예정</small><b>' + esc(me.off) + '</b></div></div>'
        + (me.kind === '수동' ? '<p class="state-msg">관리자가 입력한 기록입니다</p>' : '');
    } else if (m === 'before') {
      h += big(esc(day.scanStart) + '부터 찍을 수 있어요', '시간이 되면 QR이 자동으로 나옵니다');
    } else if (m === 'after') {
      h += big('체크 시간이 지났습니다', '관리자에게 수동 입력을 요청해 주세요');
    } else if (m === 'none') {
      h += big('오늘은 체크하지 않아도 됩니다', esc(info.reason));
    } else {
      h += big('불러오는 중…');
    }
    st.className = 'hero ' + m;
    if (h !== renderedHtml) { st.innerHTML = renderedHtml = h; qrStep = -1; } // 같은 내용이면 QR이 깜빡이지 않도록 그대로 둠
    renderedMode = m;
    if (m === 'qr') tickQR();
    $('board').innerHTML = day ? boardHtml(day, { me: cred.empId || (info.me && info.me.empId) }) +'<div class="updated">' + Clock.hm() + ' 기준</div>' : '<div class="empty">' + (offlineMsg ? '현황을 불러오지 못했습니다.' : '불러오는 중…') + '</div>';
  }

  async function drawQR() {
    const step = Math.floor(Clock.now() / STEP_MS);
    if (step === qrStep) return;
    qrStep = step;
    const sig = (await hmacHex(cred.secret, cred.deviceId + '.' + step)).slice(0, 20);
    const el = $('qr');
    if (el) el.innerHTML = qrSvg('PT2.' + cred.deviceId + '.' + step + '.' + sig, 8);
  }

  function tickQR() {
    drawQR();
    const p = Clock.seoulParts(), el = $('live');
    if (el) el.textContent = pad(p.hh) + ':' + pad(p.mm) + ':' + pad(p.ss);
  }

  function tick() {
    if (!cred) return;
    // 앱을 켜 둔 채 날이 바뀌면 전날 응답을 버리고 바로 오늘 화면으로(시험 모드는 TEST_DATE라 오늘과 다른 게 정상)
    const p = Clock.seoulParts();
    if (info && info.day && !info.day.test && info.day.date !== p.y + '-' + pad(p.m) + '-' + pad(p.d)) { info = null; render(); refresh(); return; }
    const m = mode();
    if (m !== renderedMode) { render(); if (m === 'qr') refresh(); return; }
    if (m === 'qr') {
      tickQR();
    }
  }

  setInterval(tick, 250);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && cred) refresh(); });

  window.Poten.configBanner();
  if (cred) startMain(); else showRegister();
})();
