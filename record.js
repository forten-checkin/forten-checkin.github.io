/* PC '내 근무기록': 이메일 인증번호로 로그인(휴가시스템과 같은 방식) → 휴대폰 앱과 같은 월 기록·정정 요청·이상 없음 확인.
 * 로그인 세션은 기본 이 창(탭)에서만, '30일 유지'를 고르면 이 PC에 저장 */
(function () {
  const { api, esc, toast, configBanner } = window.Poten;
  const $ = id => document.getElementById(id);
  const KEY = 'potenRecordSession.v1';
  let session = localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || '';
  let me = null;
  let email = '';
  function store(token, remember) {
    localStorage.removeItem(KEY); sessionStorage.removeItem(KEY);
    if (token) (remember ? localStorage : sessionStorage).setItem(KEY, token);
    session = token || '';
  }
  const month = window.MonthUI({
    auth: async () => ({ session: session }),
    baseYm: () => (me && me.today ? me.today.slice(0, 7) : ''),
    ready: () => (session ? '' : '로그인해 주세요.'),
    onConfirmed: () => loadMe(true),
  });
  function showLogin(msg) {
    $('v-main').hidden = true; $('v-login').hidden = false; $('whoami').textContent = '';
    $('lg-step1').hidden = false; $('lg-step2').hidden = true;
    if (msg) toast(msg); // 로그인 만료는 오류가 아니라 안내
    setTimeout(() => $('lg-email').focus(), 0);
  }
  async function loadMe(keepMonth) {
    try {
      me = await api('auth.me', { session: session });
    } catch (e) { store(''); return showLogin(/로그인/.test(e.message) ? e.message : ''); }
    $('v-login').hidden = true; $('v-main').hidden = false;
    $('whoami').textContent = me.name + '님';
    const mc = me.monthCheck || {};
    let h = (mc.fixNotice || []).map(t => '<div class="notice ok">' + esc(t) + '</div>').join('');
    // 확인 안내는 월 기록 카드 위쪽에 이미 나옴(휴대폰과 같은 화면)
    $('rc-top').innerHTML = h;
    if (!keepMonth) month.load(mc.review ? mc.review.ym : me.today.slice(0, 7), true); // 확인 기간이면 지난달부터
  }
  $('lg-send').onclick = async () => {
    email = $('lg-email').value.trim();
    if (!email) return toast('이메일을 입력해 주세요.', 'err');
    const b = $('lg-send'); b.disabled = true; b.textContent = '보내는 중…';
    try {
      const r = await api('auth.code', { email: email });
      $('lg-sent').textContent = r.to + '(으)로 인증번호를 보냈습니다. 메일함(스팸함 포함)을 확인해 주세요.';
      $('lg-step1').hidden = true; $('lg-step2').hidden = false; $('lg-code').value = ''; $('lg-code').focus();
    } catch (e) { toast(e.message, 'err'); } finally { b.disabled = false; b.textContent = '인증번호 받기'; }
  };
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
