/* 개인 휴대폰 화면: 등록 + 2초마다 바뀌는 실시간 출퇴근 QR (출근 전엔 출근용, 출근 뒤엔 퇴근용으로 같은 QR) */
(function () {
  const { api, apiSigned, keyStore, Clock, esc, boardHtml, qrSvg, toast, toMin, pad, dateKo } = window.Poten;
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

  /* ───── 기기 키 ─────
   * 브라우저가 꺼내 주지 않는 키(CryptoKey, extractable:false)로 IndexedDB에 보관.
   * 이 휴대폰 안에서 QR 서명에만 쓸 수 있고, 키 값을 읽어 다른 폰으로 옮길 수 없음(예전에는 localStorage에 글자 그대로 저장) */
  let hkey = null;   // 이 폰의 기기 키
  let keyErr = '';
  const keys = keyStore('potenCheckinKeys');
  const keyGet = keys.get, keyOnly = keys.only, keyClear = keys.clear, importKey = keys.importKey;
  const sign = msg => keys.sign(hkey, msg);
  /** 앱을 열 때 키 불러오기. 예전 방식(글자 그대로 저장)으로 등록된 폰은 꺼낼 수 없는 키로 옮기고 글자는 지움 */
  async function loadKey() {
    keyErr = '';
    if (cred.secret) {
      try {
        const k = await importKey(cred.secret);
        await keyOnly(cred.deviceId, k);
        if (await keyGet(cred.deviceId)) { delete cred.secret; save(cred); }
        hkey = k;
      } catch (e) {
        try { hkey = await importKey(cred.secret); } catch (e2) { keyErr = '출근 키를 불러오지 못했습니다.'; }
      }
      return;
    }
    try {
      hkey = (await keyGet(cred.deviceId)) || null;
      if (!hkey) forget('이 휴대폰에서 출근 키가 지워졌습니다(저장 공간 정리 등). 관리자에게 새 코드를 받아 다시 등록해 주세요.');
    } catch (e) {
      keyErr = '출근 키를 불러오지 못했습니다. 앱을 완전히 닫았다가 다시 열어 주세요.';
    }
  }
  let keyLoading = null;
  function ensureKey() { return keyLoading || (keyLoading = loadKey().finally(() => { keyLoading = null; })); }
  /** 등록 해제·키 분실: 이 폰의 등록 정보를 지우고 등록 화면으로 */
  function forget(msg) {
    localStorage.removeItem(LS);
    localStorage.removeItem(LAST);
    localStorage.removeItem('potenMonth.v1'); // 받아 둔 월 기록(month.js)
    keyClear().catch(() => {});
    cred = null; hkey = null; info = null;
    toast(msg, 'err');
    showRegister();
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
      const secret = keys.newSecret();
      // 키를 안전하게 저장할 수 있는 브라우저인지 먼저 확인(코드를 쓰기 전에)
      const k = await importKey(secret);
      try { await keyOnly('pending', k); if (!(await keyGet('pending'))) throw new Error(); }
      catch (e) { throw new Error('이 브라우저는 출근 키를 저장할 수 없습니다. 크롬(아이폰은 사파리)에서 열어 주세요. 비공개(시크릿) 모드도 안 됩니다.'); }
      const r = await api('register', { code: code, secret: secret, ua: navigator.userAgent });
      await keyOnly(r.deviceId, k);
      hkey = k;
      cred = { deviceId: r.deviceId, empId: r.empId, name: r.name, at: Date.now() }; // 키 글자는 저장하지 않음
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
    if (!hkey) ensureKey().then(() => { if (cred) { qrStep = -1; render(); } });
    refresh();
  }

  let fetching = false, lastTry = 0, prefetched = false;
  async function refresh() {
    clearTimeout(pollTimer);
    if (!cred) return;
    fetching = true; lastTry = Date.now();
    try {
      if (!hkey) await ensureKey();
      if (!cred) return;
      if (!hkey) throw new Error(keyErr || '출근 키를 불러오지 못했습니다.');
      const r = await apiSigned('me', () => signFor('me', 'today'));
      if (!cred) return;
      if (!r.registered) {
        forget('등록이 해제된 휴대폰입니다. 관리자에게 새 코드를 받아 다시 등록해 주세요.');
        return;
      }
      // '출근/퇴근이 기록되었습니다'는 이 화면을 보는 동안 바뀌었을 때만(앱을 막 열었거나 방금 등록한 경우는 제외)
      const b = info && info.me && 'inAt' in info.me ? info.me : null;
      info = r;
      const ding = msg => { try { navigator.vibrate && navigator.vibrate([120, 60, 120]); } catch (e) {} toast(msg, 'ok'); };
      if (b && r.me) {
        if (!b.inAt && r.me.inAt) ding('출근이 기록되었습니다.');
        else if (r.me.outAt && r.me.outAt !== b.outAt) { ding('퇴근이 기록되었습니다.'); showAgain = false; }
      }
      offlineMsg = '';
      try { localStorage.setItem(LAST, JSON.stringify({ deviceId: cred.deviceId, info: r })); } catch (e) { /* 저장 불가 */ }
      // 내 기록을 누르면 바로 보이게 이번 달(확인 기간이면 지난달도) 기록을 미리 받아 둠. 이 화면을 연 동안 한 번, 30분 안에 받은 것이 있으면 생략
      if (!prefetched && r.day && r.day.date) {
        prefetched = true;
        const rv = r.monthCheck && r.monthCheck.review;
        setTimeout(() => { month.prefetch(r.day.date.slice(0, 7), 30 * 60000).then(() => rv && rv.ym ? month.prefetch(rv.ym, 30 * 60000) : null); }, 800);
      }
    } catch (e) {
      offlineMsg = e.message;
    } finally {
      fetching = false;
    }
    if (!cred) return;
    render();
    // QR 화면에서는 출근 완료를 알아채려고 15초마다 확인(너무 잦으면 서버·휴가시스템 파일 호출이 늘어남)
    // 다른 앱을 보고 있으면(화면이 가려짐) 묻지 않고, 돌아오면 바로 새로 받음(아래 visibilitychange)
    pollTimer = setTimeout(() => { if (!document.hidden) refresh(); }, mode() === 'qr' ? 15000 : 60000);
  }

  /** 출퇴근 QR을 쓸 수 있는 시간: 주간 07:30~, 15시 근무 13:30~ (내 qrFrom) ~ 공기계 꺼지는 시각(kioskTo) */
  function windowState() {
    const day = info && info.day, me = info && info.me;
    const start = toMin(me && me.qrFrom ? me.qrFrom : day ? (day.kioskFrom || day.scanStart) : '07:30');
    const end = toMin(day ? (day.kioskTo || day.outEnd || day.scanEnd) : '21:00');
    if (day && day.test) return day.kioskOpen ? 'open' : day.windowState;
    const now = Clock.minutes();
    return now < start ? 'before' : now > end ? 'after' : 'open';
  }

  let showAgain = false; // 퇴근한 뒤 [QR 다시 보기](퇴근 시각을 고쳐 찍을 때)
  function mode() {
    if (!info) return windowState() === 'open' ? 'qr' : 'offline'; // 응답 전·연결 안 될 때도 체크 시간이면 QR
    const me = info.me;
    if (!me || me.fullDay) return 'none';
    if (me.outAt && !showAgain) return 'out';
    if (me.inAt && me.outAuto && !showAgain) return 'nightIn'; // 퇴근을 찍지 않아도 되는 날: 15시 근무(24:00), 현장퇴근으로 등록한 날
    return windowState() === 'open' ? 'qr' : windowState();
  }

  /** 그날 정정 요청 창을 여는 버튼 */
  const fixBtn = date => '<button type="button" class="btn sm fix-go" data-fix-date="' + esc(date) + '">정정 요청</button>';
  function render() {
    const m = mode();
    const day = info && info.day;
    const me = info && info.me;
    const st = $('state');
    let h = offlineMsg ? '<div class="notice err">' + esc(offlineMsg) + '</div>' : '';
    if (info && info.notice) h += '<div class="notice warn">' + esc(info.notice) + (info.noticeDate ? fixBtn(info.noticeDate) : '') + '</div>';
    const mc = info && info.monthCheck;
    if (mc && mc.fixNotice) h += mc.fixNotice.map(t => '<div class="notice ok">' + esc(t) + '</div>').join('');
    if (mc && mc.review && !mc.review.confirmedAt) {
      h += '<button class="review-banner" data-review="' + esc(mc.review.ym) + '"><span><b>' + Number(mc.review.ym.slice(5, 7)) + '월 근무기록을 확인해 주세요</b><small>'
        + esc(dateKoShort(mc.review.deadline)) + '까지 · 고칠 곳은 정정 요청, 이상 없으면 확인</small></span><em>확인하기 ›</em></button>';
    } else if (mc && mc.review && (mc.review.changed || []).length) {
      h += '<button class="review-banner" data-review="' + esc(mc.review.ym) + '"><span><b>확인한 뒤 바뀐 기록이 있습니다</b><small>' + mc.review.changed.map(d => esc(dateKoShort(d))).join(', ') + '</small></span><em>보기 ›</em></button>';
    }
    const big = (t, msg) => '<div class="state-big">' + t + '</div>' + (msg ? '<p class="state-msg">' + msg + '</p>' : '');
    const times = (a, av, b, bv) => '<div class="state-times"><div><small>' + a + '</small><b>' + esc(av || '-') + '</b></div><div><small>' + b + '</small><b>' + esc(bv || '-') + '</b></div></div>';
    if (m === 'qr') {
      const inDone = !!(me && me.inAt);
      let sub = '2~3초 그대로 들고 계세요';
      if (inDone) sub = me.outMissing ? '퇴근 예정이 지났습니다. 지금 찍으면 실제 퇴근 시각으로 기록됩니다' : '';
      else if (me && me.frontEnd && Clock.minutes() <= toMin(me.frontEnd) + 5) sub = '휴가 뒤 ' + esc(me.frontEnd) + '까지 출근 QR을 찍어 주세요';
      h += big(inDone ? '퇴근할 때 비춰 주세요' : '출근할 때 비춰 주세요', sub)
        + (inDone ? '<div class="state-times sm"><div><small>출근</small><b>' + esc(me.inAt) + '</b></div><div><small>퇴근 예정</small><b>' + esc(me.outPlan || '-') + '</b></div></div>' : '')
        + '<div class="qr-box" id="qr"></div><div class="live" id="live"></div>'
        + '<p class="state-msg">' + esc(day ? (day.kioskTo || day.outEnd || '21:00') : '21:00') + '까지 · 캡처 화면은 인정되지 않습니다</p>'
        + (inDone && me.outMissing ? '<p class="state-msg late-out">이미 퇴근했으면 실제 시각을 보내 주세요 ' + fixBtn(day.date) + '</p>' : '<p class="state-tip">잘 안 읽히면 휴대폰 화면 밝기를 올려 주세요</p>');
    } else if (m === 'out') {
      h += big('퇴근 완료', '수고하셨습니다') + times('출근', me.inAt, '퇴근', me.outAt)
        + (me.kind === '수동' ? '<p class="state-msg">출근은 관리자가 입력한 기록입니다</p>' : '')
        + (windowState() === 'open' ? '<p class="state-msg"><button class="btn sm ghost" id="again">QR 다시 보기 (퇴근 시각 고치기)</button></p>' : '');
    } else if (m === 'nightIn') {
      h += big('출근 완료', me.tripOut ? esc(me.trip) + ' 현장퇴근으로 등록한 날 · 퇴근은 찍지 않아도 예정 시각으로 기록됩니다' : '15시 근무 · 퇴근 24:00은 찍지 않아도 자동으로 기록됩니다') + times('출근', me.inAt, '퇴근', me.outAuto)
        + (me.lateMin > 0 ? '<p class="state-msg">지각 ' + me.lateMin + '분</p>' : '')
        + (windowState() === 'open' ? '<p class="state-msg"><button class="btn sm ghost" id="again">' + (me.tripOut ? '사무실에서 찍을 때 QR 보기' : '조퇴할 때 QR 보기') + '</button></p>' : '<p class="state-tip">' + (me.tripOut ? '퇴근 시각이 다르면 내 기록에서 정정 요청해 주세요' : '일찍 퇴근하면 관리자에게 알려 주세요') + '</p>');
    } else if (m === 'before') {
      h += me && me.shift === 'night' ? big('오늘은 15시 근무입니다', esc(me.qrFrom) + '부터 QR이 나옵니다 · 출근 ' + esc(day.nightStart || '15:00'))
        : big(esc((me && me.qrFrom) || day.scanStart) + '부터 찍을 수 있어요', '시간이 되면 QR이 자동으로 나옵니다');
    } else if (m === 'after') {
      h += (me && me.inAt ? big('체크 시간이 지났습니다', '출근 ' + esc(me.inAt) + ' · 퇴근 기록이 없습니다. 실제 퇴근 시각을 보내 주세요')
        : big('체크 시간이 지났습니다', '오늘 출근 기록이 없습니다. 실제 시각을 보내 주세요')) + '<p class="state-msg">' + fixBtn(day.date) + '</p>';
    } else if (m === 'none') {
      h += (day && !day.scanDay ? '<p class="state-date">' + esc(dateKo(day.date, day.weekday)) + '</p>' : '') + big('오늘은 체크하지 않아도 됩니다', esc(info.reason));
    } else {
      h += big('불러오는 중…');
    }
    st.className = 'hero ' + (m === 'nightIn' ? 'done' : m);
    if (h !== renderedHtml) { st.innerHTML = renderedHtml = h; qrStep = -1; } // 같은 내용이면 QR이 깜빡이지 않도록 그대로 둠
    renderedMode = m;
    const again = $('again');
    if (again) again.onclick = () => { showAgain = true; render(); setTimeout(() => { showAgain = false; render(); }, 3 * 60000); };
    if (m === 'qr') tickQR();
    $('board').hidden = !!(day && !day.scanDay && m === 'none'); // 체크 없는 날: 위 안내와 같은 말이라 날짜 카드는 숨김
    $('board').innerHTML = day ? boardHtml(day, { me: cred.empId || (info.me && info.me.empId) }) +'<div class="updated">' + Clock.hm() + ' 기준</div>' : '<div class="empty">' + (offlineMsg ? '현황을 불러오지 못했습니다.' : '불러오는 중…') + '</div>';
  }

  /** 서버가 오늘 알려 준 QR 난수(미리 만든 QR을 막는 값). 날짜가 다르면 없음 → 새로 받아 옴 */
  function todayNonce() {
    const q = info && info.qr, p = Clock.seoulParts();
    return q && q.date === p.y + '-' + pad(p.m) + '-' + pad(p.d) ? q.nonce : '';
  }

  async function drawQR() {
    const step = Math.floor(Clock.now() / STEP_MS);
    if (step === qrStep) return;
    const el = $('qr');
    const nonce = todayNonce();
    if (!hkey || !nonce) {
      const msg = keyErr || (hkey ? 'QR 준비 중… 인터넷 연결을 확인해 주세요' : 'QR 준비 중…');
      if (el && el.dataset.wait !== msg) { el.innerHTML = '<div class="qr-wait">' + esc(msg) + '</div>'; el.dataset.wait = msg; }
      if (hkey && !fetching && Date.now() - lastTry > 5000) refresh(); // 오늘 난수를 아직 못 받았으면 5초마다 다시
      return;
    }
    qrStep = step;
    const sig = (await sign(cred.deviceId + '.' + step + '.' + nonce)).slice(0, 20);
    if (el && cred) { delete el.dataset.wait; el.innerHTML = qrSvg('PT3.' + cred.deviceId + '.' + step + '.' + sig, 8); }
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

  /* ───── 내 출퇴근 기록(월별)·정정 요청 — 화면은 month.js(PC '내 근무기록'과 같이 씀) ─────
   * 기기ID는 QR에 보이므로, 이 폰의 꺼낼 수 없는 기기 키로 서명해서 요청(서버가 5분 안 서명만 받음) */
  function dateKoShort(d) { return window.MonthUI.dateKo(d); } // render()가 먼저 불릴 수 있어 함수 선언으로
  /** 개인 요청 서명: HMAC(기기 키, kind.기기ID.subject.ts) */
  async function signFor(kind, subject) {
    const ts = Clock.now();
    return { deviceId: cred.deviceId, ts: ts, sig: (await sign(kind + '.' + cred.deviceId + '.' + subject + '.' + ts)).slice(0, 32) };
  }
  const mmBaseYm = () => { const d = info && info.day && info.day.date; if (d) return d.slice(0, 7); const p = Clock.seoulParts(); return p.y + '-' + pad(p.m); };
  const month = window.MonthUI({ auth: signFor, baseYm: mmBaseYm, ready: () => (hkey ? '' : '출근 키를 불러오지 못했습니다. 앱을 다시 열어 주세요.'), onConfirmed: () => refresh(),
    store: localStorage, who: () => (cred ? cred.deviceId : '') });
  // 안내의 [정정 요청] → 그날 정정 요청 창
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-fix-date]');
    if (!b) return;
    b.disabled = true; b.textContent = '여는 중…';
    try { await month.openDate(b.dataset.fixDate); } finally { b.disabled = false; b.textContent = '정정 요청'; }
  });
  // 첫 화면 '근무기록을 확인해 주세요' → 지난달 기록 열기
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-review]');
    if (!b) return;
    month.load(b.dataset.review, true);
    $('my-month').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  setInterval(tick, 250);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && cred && !fetching) refresh(); });

  window.Poten.configBanner();
  if (cred) startMain(); else showRegister();
})();
