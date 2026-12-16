/* PC '내 근무기록': 이메일 인증번호로 로그인(휴가시스템과 같은 방식) → 휴대폰 앱과 같은 월 기록·정정 요청·이상 없음 확인.
 * 로그인 세션은 기본 이 창(탭)에서만, '30일 유지'를 고르면 이 PC에 저장 */
(function () {
  const { api, esc, toast, configBanner } = window.Poten;
  const $ = id => document.getElementById(id);
  const KEY = 'potenRecordSession.v1';
  let session = localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || '';
  let me = null;
  let retry = null; // 통신이 끊겨 로그인 확인을 못 했을 때 다시 할 일
  let email = '';
  function store(token, remember) {
    localStorage.removeItem(KEY); sessionStorage.removeItem(KEY);
    if (!token) month.forget(); // 로그아웃: 받아 둔 월 기록(저장소·화면)도 지움
    if (token) (remember ? localStorage : sessionStorage).setItem(KEY, token);
    session = token || '';
  }
  const month = window.MonthUI({
    auth: async () => ({ session: session }),
    store: { getItem: k => (localStorage.getItem(KEY) ? localStorage : sessionStorage).getItem(k), setItem: (k, v) => (localStorage.getItem(KEY) ? localStorage : sessionStorage).setItem(k, v), removeItem: k => { localStorage.removeItem(k); sessionStorage.removeItem(k); } },
    who: () => (me ? me.empId : ''),
    baseYm: () => (me && me.today ? me.today.slice(0, 7) : ''),
    ready: () => (session ? '' : '로그인해 주세요.'),
    onConfirmed: () => loadMe(true),
  });
  function showLogin(msg) {
    retry = null;
    $('v-main').hidden = true; $('v-login').hidden = false; $('whoami').textContent = '';
    $('lg-step1').hidden = false; $('lg-step2').hidden = true;
    if (msg) toast(msg); // 로그인 만료는 오류가 아니라 안내
    setTimeout(() => $('lg-email').focus(), 0);
  }
  function showRetry(msg, keepMonth) {
    if (me) return toast(msg, 'err'); // 이미 기록을 보고 있으면 화면은 그대로
    $('v-login').hidden = true; $('v-main').hidden = false; $('my-month').hidden = true;
    $('rc-top').innerHTML = '<div class="notice err">' + esc(msg) + '</div><button class="btn block" id="rc-retry">다시 시도</button>';
    retry = () => { retry = null; $('rc-retry').disabled = true; $('rc-retry').textContent = '연결하는 중…'; loadMe(keepMonth); };
    $('rc-retry').onclick = () => { if (retry) retry(); };
  }
  window.addEventListener('online', () => { if (retry) retry(); }); // 인터넷이 다시 연결되면 자동으로
  async function loadMe(keepMonth) {
    const asked = session;
    try {
      const r = await api('auth.me', { session: asked, withMonth: !keepMonth }); // 월 기록도 같이 받아 왕복 한 번 줄임
      if (asked !== session) return; // 받는 사이 로그아웃함
      me = r;
    } catch (e) {
      if (asked !== session) return;
      // 로그인이 끝났거나 재직 중이 아닐 때만 로그아웃. 통신이 잠깐 끊긴 것이면 로그인('30일 유지' 포함)은 그대로 두고 다시 시도
      if (/로그인|재직/.test(e.message)) { store(''); me = null; return showLogin(/로그인/.test(e.message) ? e.message : ''); }
      return showRetry(e.message, keepMonth);
    }
    retry = null;
    $('v-login').hidden = true; $('v-main').hidden = false; $('my-month').hidden = false;
    $('whoami').textContent = me.name + '님';
    // 현황판 링크(열람 키 포함 — 로그인한 직원에게만)
    if (me.boardKey) { $('rc-board').href = 'board.html#k=' + me.boardKey; $('rc-board').hidden = false; $('rc-board-sep').hidden = false; }
    const mc = me.monthCheck || {};
    let h = (mc.fixNotice || []).map(t => '<div class="notice ok">' + esc(t) + '</div>').join('');
    // 확인 안내는 월 기록 카드 위쪽에 이미 나옴(휴대폰과 같은 화면)
    $('rc-top').innerHTML = h;
    if (!keepMonth) month.load(mc.review ? mc.review.ym : me.today.slice(0, 7), true, me.month); // 확인 기간이면 지난달부터
  }
  /* 인증번호 보내기: 서버가 같은 이메일로는 60초 안에 다시 보내지 않음 → 번호 입력 화면의 [다시 받기]에 남은 초 표시 */
  let resendAt = 0, sentTo = '', sendTimer = 0;
  function showStep2() { $('lg-step1').hidden = true; $('lg-step2').hidden = false; $('lg-code').focus(); }
  function resendBtn() {
    const b = $('lg-resend'), left = Math.ceil((resendAt - Date.now()) / 1000);
    if (left <= 0) clearInterval(sendTimer); // 다 세면 멈춤
    b.disabled = left > 0;
    b.textContent = '인증번호 다시 받기' + (left > 0 ? ' (' + left + '초)' : '');
  }
  async function sendCode(b) {
    // 방금 같은 이메일로 보냈으면 다시 보내지 않고 번호 입력으로(받은 번호는 10분 동안 쓸 수 있음)
    if (email === sentTo && Date.now() < resendAt) return showStep2();
    const label = b.textContent;
    b.disabled = true; b.textContent = '보내는 중…';
    try {
      const r = await api('auth.code', { email: email });
      sentTo = email; resendAt = Date.now() + 60000;
      clearInterval(sendTimer); sendTimer = setInterval(resendBtn, 1000);
      $('lg-sent').textContent = r.to + '(으)로 인증번호를 보냈습니다. 메일함(스팸함 포함)을 확인해 주세요.';
      $('lg-code').value = ''; showStep2();
    } catch (e) { toast(e.message, 'err'); } finally { b.disabled = false; b.textContent = label; resendBtn(); }
  }
  $('lg-send').onclick = () => {
    email = $('lg-email').value.trim();
    if (!email) return toast('이메일을 입력해 주세요.', 'err');
    sendCode($('lg-send'));
  };
  $('lg-resend').onclick = () => sendCode($('lg-resend'));
  $('lg-email').addEventListener('keydown', e => { if (e.key === 'Enter') $('lg-send').click(); });
  $('lg-code').addEventListener('keydown', e => { if (e.key === 'Enter') $('lg-verify').click(); });
  $('lg-verify').onclick = async () => {
    const code = $('lg-code').value.trim();
    if (!/^\d{6}$/.test(code)) return toast('인증번호 6자리를 입력해 주세요.', 'err');
    const b = $('lg-verify'); b.disabled = true;
    try {
      const r = await api('auth.verify', { email: email, code: code, remember: $('lg-remember').checked });
      store(r.session, $('lg-remember').checked);
      loadMe();
    } catch (e) { toast(e.message, 'err'); } finally { b.disabled = false; }
  };
  $('lg-back').onclick = () => { $('lg-step1').hidden = false; $('lg-step2').hidden = true; };
  $('logout').onclick = async () => {
    try { await api('auth.logout', { session: session }); } catch (e) { /* 그래도 이 PC에서는 지움 */ }
    store(''); me = null; showLogin();
  };
  configBanner();
  if (session) loadMe(); else showLogin();
})();
