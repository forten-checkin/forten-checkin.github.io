/* 관리자 화면: 일별 현황·수동 입력, 휴대폰 등록/해제, 월별 기록 */
(function () {
  const { api, Clock, esc, boardHtml, qrSvg, toast, toMin, pad, pick } = window.Poten;
  const LS = 'potenAdminKey.v1';
  const $ = id => document.getElementById(id);

  // 기본은 창(탭)을 닫으면 지워지는 sessionStorage. '로그인 유지'를 고른 관리자 키만 localStorage에 남김(대리 입력 키는 항상 세션만)
  const store = {
    get: () => { try { return localStorage.getItem(LS) || sessionStorage.getItem(LS) || ''; } catch (e) { return ''; } },
    save: (k, remember) => { try { sessionStorage.setItem(LS, k); if (remember) localStorage.setItem(LS, k); else localStorage.removeItem(LS); } catch (e) { /* 저장 불가 브라우저 */ } },
    clear: () => { try { localStorage.removeItem(LS); sessionStorage.removeItem(LS); } catch (e) { /* 무시 */ } },
    remembered: () => { try { return !!localStorage.getItem(LS); } catch (e) { return false; } },
  };
  let key = store.get();
  let remember = store.remembered();
  let overview = null;
  let dayEmployees = [];
  let monthRows = [], monthIssues = [];
  let report = null; // 월 근무기록보고서(보기 '보고서')
  let regTimer = null;
  let curSend = null;     // 일별 현황의 팀룸 발송 상태
  let editing = null;     // 시간 조정 중인 기록
  let role = 'admin';     // admin | deputy(대리 입력 키: 일별 현황·수동 입력·시간 조정만)

  const call = (action, data) => api(action, Object.assign({ adminKey: key }, data || {}));
  const todayStr = () => { const p = Clock.seoulParts(); return p.y + '-' + pad(p.m) + '-' + pad(p.d); };

  /* ───── 로그인 ───── */
  async function login(k) {
    key = k;
    try {
      overview = await call('admin.overview', { withDay: true }); // 오늘 일별 현황도 같이 받아 왕복 한 번 줄임
      role = overview.role || 'admin';
      applyRole();
      store.save(key, remember && role === 'admin');
      $('v-login').hidden = true;
      $('v-admin').hidden = false;
      $('logout').hidden = false;
      $('d-date').value = overview.today;
      $('m-ym').value = overview.today.slice(0, 7);
      if (overview.dayData) renderDay(overview.dayData); else loadDay();
      if (role === 'admin') { renderDevices(); renderAway(overview.away); renderWebhook(overview); setFixBadge(0); prefetchMonth(overview.today.slice(0, 7)); loadTodo(); }
      else if (overview.deputyName) $('role-tag').textContent = '대리 입력 · ' + overview.deputyName;
    } catch (e) {
      store.clear();
      $('v-login').hidden = false;
      $('v-admin').hidden = true;
      if (k) toast(e.message, 'err');
    }
  }
  const submitLogin = () => { remember = $('l-remember').checked; login($('l-key').value.trim()); };
  $('l-btn').onclick = submitLogin;
  $('l-key').addEventListener('keydown', e => { if (e.key === 'Enter') submitLogin(); });
  $('logout').onclick = () => { store.clear(); location.reload(); };

  /** 대리 입력 키: 일별 현황 탭만, 확정·발송·삭제 버튼 없음(서버도 거부) */
  function applyRole() {
    const deputy = role === 'deputy';
    $('role-tag').hidden = !deputy;
    document.querySelectorAll('.tabs button').forEach(b => { b.hidden = deputy && b.dataset.tab !== 'day'; });
    document.body.classList.toggle('deputy', deputy);
  }

  /* ───── 탭 ───── */
  document.querySelectorAll('.tabs button').forEach(b => {
    b.onclick = () => {
      document.querySelectorAll('.tabs button').forEach(x => { x.classList.toggle('on', x === b); if (x === b) x.setAttribute('aria-current', 'page'); else x.removeAttribute('aria-current'); });
      wideReport();
      document.querySelectorAll('[data-pane]').forEach(p => { p.hidden = p.dataset.pane !== b.dataset.tab; });
      if (b.dataset.tab === 'month') loadMonth();
      if (b.dataset.tab === 'dev') refreshDevices();
      if (b.dataset.tab === 'send') refreshDevices();
    };
  });

  /* ───── 오늘 할 일: 관리자가 처리해야 끝나는 것만 모음(서버 adminTodo_). 고친 뒤에는 새로 받음 ───── */
  let todoSeq = 0, todoData = null;
  async function loadTodo() {
    if (role !== 'admin') return;
    const seq = ++todoSeq, el = $('todo');
    el.hidden = false;
    if (!todoData) el.innerHTML = '<div class="todo-head"><h2>오늘 할 일</h2><span>확인하는 중…</span></div>';
    try { const r = await call('admin.todo'); if (seq !== todoSeq) return; todoData = r; renderTodo(); }
    catch (e) { if (seq === todoSeq) el.innerHTML = '<div class="todo-head"><h2>오늘 할 일</h2><span>불러오지 못했습니다</span><button class="linkbtn" id="todo-again">다시 시도</button></div>'; }
  }
  function renderTodo() {
    const list = todoData.items, sum = list.reduce((a, x) => a + (x.n || 1), 0);
    $('todo').innerHTML = '<div class="todo-head"><h2>오늘 할 일</h2>' + (sum ? '<b>' + sum + '건</b>' : '<span class="ok">처리할 것이 없습니다</span>') + '</div>'
      + (list.length ? '<ul class="todo-list">' + list.map((x, i) => {
        const more = x.list && x.n > x.list.length ? '<button type="button" data-todo="' + i + '">외 ' + (x.n - x.list.length) + '건</button>' : '';
        const head = '<span class="t"><b' + (x.bad ? ' class="bad"' : '') + '>' + esc(x.title) + (x.n ? ' ' + x.n + '건' : '') + '</b><small>' + esc(x.text) + '</small></span>';
        // 날짜·사람이 있는 항목은 하나씩 누르고, 나머지는 줄 전체가 버튼
        return '<li>' + (x.list ? '<div class="todo-row">' + head + '</div><div class="todo-who">' + x.list.map(p => '<button type="button" data-todo-date="' + esc(p.date) + '" data-todo-emp="' + esc(p.empId || '') + '">' + esc(dayLabel(p.date).replace(' ', '')) + ' ' + esc(p.name) + (p.time ? ' ' + esc(p.time) : '') + '</button>').join('') + more + '</div>'
          : x.go ? '<button type="button" class="todo-row" data-todo="' + i + '">' + head + '<i aria-hidden="true">›</i></button>' : '<div class="todo-row">' + head + '</div>') + '</li>';
      }).join('') + '</ul>' : '') + statusLine(todoData.status);
  }
  /** 할 일 아래 작은 글씨: 공기계 마지막 연결·마지막 백업 */
  function statusLine(s) {
    if (!s) return '';
    const md = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)), k = s.kiosk;
    return '<p class="todo-status"><span>공기계 연결 ' + (k ? (k.slice(0, 10) === todayStr() ? '' : md(k) + ' ') + k.slice(11, 16) : '기록 없음') + '</span><span' + (s.backupBad ? ' class="bad"' : '') + '>마지막 백업 ' + (s.backup ? md(s.backup) : '아직 없음') + '</span></p>';
  }
  function goDay(date) { $('d-date').value = date; document.querySelector('.tabs button[data-tab="day"]').click(); return loadDay(); }
  $('todo').addEventListener('click', async e => {
    if (e.target.closest('#todo-again')) return loadTodo();
    const d = e.target.closest('[data-todo-date]'), t = e.target.closest('[data-todo]');
    if (d) { todoFlow = true; return goPerson(d.dataset.todoDate, d.dataset.todoEmp); }
    if (!t) return;
    const go = todoData.items[Number(t.dataset.todo)].go;
    if (go.tab === 'day') { await goDay(go.date); $('send-panel').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    $('m-ym').value = go.ym; $('m-emp').value = ''; $('m-view').value = go.tab;
    document.querySelector('.tabs button[data-tab="month"]').click();
  });
  /** 기록을 고친 뒤: 그날 현황과 할 일을 같이 새로 */
  function changed() {
    monthPre = null; // 로그인 때 미리 받아 둔 월별 기록은 고치기 전 것이라 버림
    loadDay(); loadTodo().then(showNext);
  }

  /* ───── 할 일에서 바로 그 사람으로 → 고치면 다음 사람 안내 ───── */
  let todoFlow = false;
  async function goPerson(date, empId) {
    if (empId) rowOpen[date + '|' + empId] = true;
    $('todo-next').hidden = true;
    await goDay(date);
    const m = empId && $('d-board').querySelector('.row-more[data-more="' + empId + '"]'), li = m && m.closest('.row');
    if (!li) { $('d-board').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    li.classList.add('hit');
    li.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const b = li.querySelector('.row-actions button');
    if (b) b.focus({ preventScroll: true });
  }
  const todoPeople = () => (todoData ? todoData.items : []).reduce((a, x) => a.concat(x.list || []), []);
  function showNext() {
    if (!todoFlow) return;
    const el = $('todo-next'), l = todoPeople(), n = (todoData ? todoData.items : []).reduce((a, x) => a + (x.list ? x.n : 0), 0);
    if (!l.length) todoFlow = false;
    el.innerHTML = l.length ? '<span>남은 확인 <b>' + n + '건</b></span><button type="button" class="btn sm" data-todo-date="' + esc(l[0].date) + '" data-todo-emp="' + esc(l[0].empId || '') + '">다음: ' + esc(dayLabel(l[0].date).replace(' ', '')) + ' ' + esc(l[0].name) + '</button>'
      : '<span class="ok">✓ 확인할 사람을 모두 처리했습니다</span>';
    el.innerHTML += '<button type="button" class="linkbtn" id="todo-next-x" aria-label="다음 안내 닫기">닫기</button>';
    el.hidden = false;
  }
  $('todo-next').addEventListener('click', e => {
    if (e.target.closest('#todo-next-x')) { todoFlow = false; $('todo-next').hidden = true; return; }
    const b = e.target.closest('[data-todo-date]');
    if (b) goPerson(b.dataset.todoDate, b.dataset.todoEmp);
  });

  /* ───── 일별 현황 ───── */
  let daySeq = 0; // ‹ ›를 빠르게 누르면 앞 날짜 응답이 늦게 올 수 있음 → 마지막 요청만 그림(날짜칸과 명단이 어긋나 다른 날에 입력되지 않게)
  async function loadDay() {
    const el = $('d-board'), seq = ++daySeq;
    el.innerHTML = '<div class="empty">불러오는 중…</div>';
    try {
      const r = await call('admin.day', { date: $('d-date').value });
      if (seq === daySeq) renderDay(r);
    } catch (e) {
      if (seq !== daySeq) return;
      el.innerHTML = '<div class="notice err">' + esc(e.message) + '</div>';
    }
  }
  /* 휴대폰: 이름 줄을 누르면 그 사람 버튼이 펼쳐짐. 누른 상태는 같은 날을 새로 받아도 유지(서버가 정한 기본값: 확인할 사람은 펼침) */
  const rowOpen = {};
  $('d-board').addEventListener('click', e => {
    const li = e.target.closest('.row.can');
    if (!li || e.target.closest('.row-actions, .tag.shift') || !window.matchMedia('(max-width: 719px)').matches) return;
    const m = li.querySelector('.row-more'), on = li.classList.toggle('open');
    m.setAttribute('aria-expanded', on);
    rowOpen[curDay.date + '|' + m.dataset.more] = on;
  });
  let curDay = null; // 일별 현황에 보고 있는 날(근무조 등)
  const needsHand = (day, p) => (p.status === 'pending' && (p.inState || day.windowState) === 'after') || (p.inAt && !p.slot) || p.inMissing || !!p.tripWait;
  function renderDay(r) {
    curDay = r.day;
    dayEmployees = r.employees;
    curSend = r.send;
    renderSend(r.send);
    const issues = (r.issues || []).length
      ? '<div class="notice warn">휴가시스템 시트 확인 필요 — 휴가 판정이 틀릴 수 있습니다: ' + r.issues.map(esc).join(', ') + '</div>' : '';
    document.body.classList.toggle('day-locked', !!r.locked);
    const lockNote = r.locked ? '<div class="notice warn">' + esc(r.day.date.slice(0, 4) + '년 ' + Number(r.day.date.slice(5, 7)) + '월') + ' 근무기록보고서가 확정된 달이라 고칠 수 없습니다. 고치려면 월별 기록 → 보고서에서 확정을 해제해 주세요.</div>' : '';
    $('d-board').innerHTML = lockNote + issues + boardHtml(r.day, { admin: true, open: p => { const k = r.day.date + '|' + p.empId; return k in rowOpen ? rowOpen[k] : needsHand(r.day, p); } }) + '<div class="updated">' + Clock.hm() + ' 기준</div>';
  }

  /* ───── 팀룸 발송 패널 ───── */
  function renderSend(s) {
    const el = $('send-panel');
    if (!s) { el.hidden = true; return; }
    el.hidden = false;
    let state, cls;
    if (s.sent) { state = '발송 완료 ' + esc(String(s.sent.at).slice(11, 16)); cls = 'sent'; }
    else if (s.ready && s.presence.present) { state = '관리자 확인 대기'; cls = 'wait'; }
    else if (s.ready) { state = '자동 발송 대상'; cls = 'ready'; }
    else if (!s.presence.present) { state = '자동 발송되는 날'; cls = 'ready'; }
    else { state = '집계 중'; cls = 'idle'; }
    let h = '<div class="send-head"><h2>네이트온 팀룸 발송</h2><span class="send-state ' + cls + '">' + state + '</span></div>';
    if (!s.webhookSet) h += '<div class="notice warn">팀룸 웹훅 주소가 아직 없습니다. 발송 설정 탭에서 저장해 주세요.</div>';
    if (s.lastError && !s.sent) h += '<div class="notice err">최근 발송 실패: ' + esc(s.lastError) + '</div>';
    const who = s.presence.adminName ? '확인 관리자 ' + esc(s.presence.adminName) + ' · ' : '';
    if (s.sent) {
      h += '<p class="muted">' + esc(s.sent.mode) + (s.corrections ? ' · 정정 ' + s.corrections + '건 발송' : '') + '<br>이후 시간 조정·수동 입력·삭제는 정정 메시지로 팀룸에 나갑니다.</p>';
    } else if (s.presence.present) {
      h += '<p class="muted">' + who + '출근함 → 내용을 확인하고 필요하면 아래 명단에서 [시간 조정] 후 [확정·발송]을 눌러주세요.'
        + (s.deadline ? ' <b>' + esc(s.deadline) + '</b>까지 확정하지 않으면 자동 발송됩니다.' : '') + '</p>';
      if (!s.ready) h += '<p class="muted">대상자 전원이 체크하거나 체크 마감 이후에 확정할 수 있습니다.</p>';
    } else {
      h += '<div class="notice ok">이 날은 관리자 확인 없이 자동 발송되는 날입니다 · ' + esc(s.presence.reason) + '</div>'
        + '<p class="muted">' + who + '전원 체크 순간 또는 체크 마감 후 5분 이내에 팀룸으로 발송되며, 텔레그램 확인 요청은 보내지 않습니다.</p>';
    }
    h += '<pre class="send-preview">' + esc(s.sent ? s.sent.text : s.preview) + '</pre>';
    h += '<div class="send-actions">';
    if (!s.sent && role === 'admin') h += '<button class="btn" id="send-go"' + (s.ready && s.webhookSet ? '' : ' disabled') + '>확정·발송</button>';
    if (!s.sent && role !== 'admin') h += '<p class="muted">확정·발송은 관리자 키로만 할 수 있습니다. 관리자 부재 시에는 자동 발송됩니다.</p>';
    h += '<button class="btn ghost" id="send-reload">새로고침</button></div>';
    el.innerHTML = h;
    const go = $('send-go');
    if (go) go.onclick = confirmSend;
    $('send-reload').onclick = loadDay;
  }

  async function confirmSend() {
    if (!confirm('이 내용으로 네이트온 팀룸에 발송할까요?')) return;
    const btn = $('send-go');
    btn.disabled = true; btn.textContent = '발송 중…';
    try {
      await call('admin.confirmSend', { date: $('d-date').value });
      toast('팀룸으로 발송했습니다.', 'ok');
    } catch (e) { toast(e.message, 'err'); }
    changed();
  }
  $('d-date').onchange = loadDay;
  /** 일별 현황 날짜 이동: ‹ 전날 · › 다음 날 · 오늘(이미 오늘이면 새로 불러옴) */
  function shiftDay(n) {
    const v = $('d-date').value || (overview && overview.today) || todayStr();
    const d = new Date(v + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
    $('d-date').value = d.toISOString().slice(0, 10);
    loadDay();
  }
  $('d-prev').onclick = () => shiftDay(-1);
  $('d-next').onclick = () => shiftDay(1);
  $('d-today').onclick = () => { $('d-date').value = (overview && overview.today) || todayStr(); loadDay(); };
  $('d-add').onclick = () => openManual('');
  $('d-add-out').onclick = () => openOut('', '', '');
  $('d-shift').onclick = () => openShift('', '');

  $('d-board').addEventListener('click', async e => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    if (b.dataset.act === 'manual') openManual(b.dataset.emp);
    if (b.dataset.act === 'out') openOut(b.dataset.emp, b.dataset.name, b.dataset.out, b.dataset.memo);
    if (b.dataset.act === 'shift') openShift(b.dataset.emp, b.dataset.name);
    if (b.dataset.act === 'adjust') openManual(b.dataset.emp, { recordId: b.dataset.rec, slot: b.dataset.slot, off: b.dataset.off, name: b.dataset.name });
    if (b.dataset.act === 'delete') {
      const sent = curSend && curSend.sent;
      if (!confirm(b.dataset.name + '님의 이 날 출근 기록을 삭제할까요?' + (sent ? '\n팀룸에 정정 메시지가 발송됩니다.' : ''))) return;
      try { const r = await call('admin.deleteRecord', { recordId: b.dataset.rec, notify: true }); toast(r.corrected ? '삭제하고 정정 메시지를 보냈습니다.' : '삭제했습니다.', 'ok'); changed(); }
      catch (err) { toast(err.message, 'err'); loadDay(); }
    }
  });

  /* ───── 근무 바꾸기(개인 근무 예외, 3단계) ───── */
  let shiftPick = '', startPick = '', shSeq = 0;
  const pickOn = (id, key, v) => pick($(id), b => b.dataset[key] === v);
  function setShift(v) { shiftPick = v; pickOn('sh-picks', 's', v); shiftFields(); }
  function setStart(v) { startPick = v; pickOn('sh-starts', 't', v); }
  function shiftFields() {
    const lv = $('sh-leave').value;
    $('sh-start-wrap').hidden = shiftPick !== 'day';
    $('sh-range').hidden = lv !== 'part';
    $('sh-rest-wrap').hidden = lv !== 'front' && lv !== 'back';
  }
  /** 이미 바꿔 둔 근무(shiftSet: 출근 시각·휴가 포함)를 칸에 채움 → 그대로 저장해도 지워지지 않음 */
  function fillShift(x, flip) {
    const s = x && x.shiftSet;
    setStart(s ? s.start : '');
    $('sh-leave').value = s ? s.leave : ''; $('sh-from').value = s ? s.from : ''; $('sh-to').value = s ? s.to : ''; $('sh-rest').checked = !!(s && s.rest);
    $('sh-memo').value = s && x.shiftNote ? x.shiftNote : '';
    $('sh-remove').hidden = !s;
    // 새로 바꾸려고 연 것이면 지금 근무의 반대를, 휴가 줄이면 지금 근무를 골라 둠
    setShift(s ? x.shift : x && flip ? (x.shift === 'night' ? 'day' : 'night') : '');
  }
  /** 고른 날짜·직원의 지금 근무를 찾아 칸을 채움. 보고 있는 날이 아니면 서버에서 받음 */
  async function loadShift(flip) {
    const date = $('sh-date').value, emp = $('sh-emp').value, seq = ++shSeq;
    const find = d => (d.people || []).find(p => p.empId === emp);
    if (curDay && curDay.date === date) return fillShift(find(curDay), flip);
    $('sh-save').disabled = true;
    try { const r = await call('admin.day', { date: date }); if (seq === shSeq) fillShift(find(r.day), false); }
    catch (e) { if (seq === shSeq) { fillShift(null); toast(e.message, 'err'); } }
    finally { if (seq === shSeq) $('sh-save').disabled = false; }
  }
  function openShift(empId, name) {
    const emps = dayEmployees.length ? dayEmployees : (overview ? overview.employees : []);
    $('sh-emp').innerHTML = emps.map(e => '<option value="' + esc(e.empId) + '">' + esc(e.name) + '</option>').join('');
    if (empId) $('sh-emp').value = empId;
    $('sh-date').value = $('d-date').value || todayStr();
    $('sh-title').textContent = (name ? name + '님 ' : '') + '근무 바꾸기';
    $('m-shift').hidden = false;
    loadShift(!!empId);
  }
  $('sh-date').onchange = () => { $('sh-title').textContent = '근무 바꾸기'; loadShift(false); };
  $('sh-emp').onchange = () => { $('sh-title').textContent = '근무 바꾸기'; loadShift(false); };
  $('sh-leave').onchange = shiftFields;
  $('sh-picks').addEventListener('click', e => { const b = e.target.closest('button[data-s]'); if (b) setShift(b.dataset.s); });
  $('sh-starts').addEventListener('click', e => { const b = e.target.closest('button[data-t]'); if (b) setStart(b.dataset.t); });
  $('sh-cancel').onclick = () => { shSeq++; $('sh-save').disabled = false; $('m-shift').hidden = true; };
  async function saveShift(op) {
    const lv = $('sh-leave').value, half = lv === 'front' || lv === 'back';
    if (op !== 'remove') {
      if (!shiftPick) return toast('근무를 골라 주세요.', 'err');
      if (half && shiftPick === 'day' && !startPick) return toast('반차는 출근 시각을 골라야 합니다.', 'err');
      if (lv === 'part' && !($('sh-from').value && $('sh-to').value)) return toast('휴가 시작과 종료 시각을 넣어 주세요.', 'err');
    }
    const btn = $('sh-save'); btn.disabled = true;
    try {
      await call('admin.shift', { date: $('sh-date').value, empId: $('sh-emp').value, shift: shiftPick, start: shiftPick === 'day' ? startPick : '', leave: lv,
        from: lv === 'part' ? $('sh-from').value : '', to: lv === 'part' ? $('sh-to').value : '', rest: half && $('sh-rest').checked, memo: $('sh-memo').value.trim(), op: op || 'set' });
      $('m-shift').hidden = true;
      toast(op === 'remove' ? '원래 근무로 되돌렸습니다.' : '근무를 바꿨습니다.', 'ok');
      $('d-date').value = $('sh-date').value;
      changed();
    } catch (e) { toast(e.message, 'err'); } finally { btn.disabled = false; }
  }
  $('sh-save').onclick = () => saveShift('set');
  $('sh-remove').onclick = () => { if (confirm('바꾼 근무(출근 시각·휴가 포함)를 지우고 근무일정대로 되돌릴까요?')) saveShift('remove'); };

  /* ───── 수동 입력 ───── */
  const PICKS = ['08:00', '08:30', '09:00', '09:30', '10:00']; // 그 밖의 시각은 인정 출근 칸에서 직접 선택
  let reason = ''; // 수동입력 사유: 지각 | 현장출근 | 기타(직접 입력)

  function openManual(empId, rec) {
    editing = rec || null;
    const emps = dayEmployees.length ? dayEmployees : (overview ? overview.employees : []);
    $('mn-emp').innerHTML = emps.map(e => '<option value="' + esc(e.empId) + '">' + esc(e.name) + '</option>').join('');
    if (empId) $('mn-emp').value = empId;
    $('mn-date').value = $('d-date').value || todayStr();
    $('mn-date').disabled = !!editing;
    $('mn-emp').disabled = !!editing;
    $('mn-title').textContent = editing ? editing.name + ' 인정시간 조정' : '출근 수동 입력';
    $('mn-help').textContent = editing ? '스캔 기록은 그대로 두고 인정 출근·퇴근 예정만 바꿉니다. 변경 내역은 메모에 남습니다.' : '같은 날 기존 기록이 있으면 이 입력으로 대체됩니다.';
    $('mn-slot').value = editing ? editing.slot : ''; // 새 입력은 아무 시각도 골라 두지 않음(15시 근무자는 15:00)
    nightPrefill();
    setOff(editing ? editing.off : ''); // 출근 시각을 바꾸면 비워져 +9시간으로 다시 계산
    $('mn-reason-label').textContent = editing ? '조정 사유 (선택)' : '수동입력 사유';
    setReason('');
    $('mn-notify-wrap').hidden = !(curSend && curSend.sent);
    $('mn-notify').checked = true;
    renderPicks();
    $('m-manual').hidden = false;
  }

  /** 퇴근 예정 칸: 시간 입력칸은 24:00을 못 담아 00:00으로 보여 주고 '자정 24:00' 안내를 켬(서버가 24:00으로 기록) */
  function setOff(v) {
    $('mn-off').value = v === '24:00' ? '00:00' : (v || '');
    $('mn-off').dispatchEvent(new Event('input', { bubbles: true }));
  }
  /** 그날 15시 근무자면 시각 버튼을 15:00으로. 새 입력이면 인정 출근 15:00도 넣어 둠(퇴근 예정은 비워 두면 24:00) */
  function nightPrefill() {
    const p = curDay && curDay.date === $('mn-date').value ? curDay.people.find(x => x.empId === $('mn-emp').value) : null;
    const night = !!(p && p.shift === 'night');
    $('mn-picks').dataset.night = night ? '1' : '';
    if (editing) return; // 조정은 기록된 시각을 그대로 보여 줌
    if (night) { $('mn-slot').value = curDay.nightStart || '15:00'; setOff(''); }
    else if (PICKS.indexOf($('mn-slot').value) < 0 && $('mn-slot').value === (curDay && curDay.nightStart)) $('mn-slot').value = '';
  }
  function renderPicks() {
    const list = $('mn-picks').dataset.night ? [(curDay && curDay.nightStart) || '15:00'] : PICKS;
    $('mn-picks').innerHTML = list.map(t => '<button type="button" data-t="' + t + '" class="' + ($('mn-slot').value === t ? 'on' : '') + '" aria-pressed="' + ($('mn-slot').value === t) + '">' + t + '</button>').join('');
  }
  $('mn-picks').addEventListener('click', e => {
    const b = e.target.closest('button[data-t]');
    if (!b) return;
    $('mn-slot').value = b.dataset.t;
    setOff('');
    renderPicks();
  });
  $('mn-slot').addEventListener('input', () => { setOff(''); renderPicks(); });
  $('mn-emp').addEventListener('change', () => { if (!editing) { nightPrefill(); renderPicks(); } });
  function setReason(r) {
    reason = r;
    pick($('mn-reasons'), b => b.dataset.r === r);
    $('mn-memo').hidden = r !== '기타';
    if (r !== '기타') $('mn-memo').value = '';
    else setTimeout(() => $('mn-memo').focus(), 0);
  }
  $('mn-reasons').addEventListener('click', e => {
    const b = e.target.closest('button[data-r]');
    if (b) setReason(reason === b.dataset.r ? '' : b.dataset.r);
  });
  /** 지금 보고 있는 날 그 사람의 기록(출퇴근 순서를 입력 화면에서 먼저 확인) */
  const recOn = (date, empId) => { const p = curDay && curDay.date === date ? curDay.people.find(x => x.empId === empId) : null; return p && p.recordId ? p : null; };
  /** 저장할 메모: 지각·현장출근은 그대로, 기타는 적은 사유 */
  const reasonMemo = () => reason === '기타' ? $('mn-memo').value.trim() : reason;
  $('mn-cancel').onclick = () => { $('m-manual').hidden = true; };
  $('mn-save').onclick = async () => {
    const btn = $('mn-save');
    if (!$('mn-slot').value) return toast('인정 출근 시각을 골라 주세요.', 'err');
    if (!editing && !reason) return toast('수동입력 사유를 골라 주세요.', 'err');
    if (reason === '기타' && !$('mn-memo').value.trim()) { $('mn-memo').focus(); return toast('기타 사유를 적어 주세요.', 'err'); }
    const rec = recOn($('mn-date').value, $('mn-emp').value);
    if (rec && rec.outAt && toMin($('mn-slot').value) >= toMin(rec.outAt)) return toast('인정 출근(' + $('mn-slot').value + ')이 이미 기록된 퇴근(' + rec.outAt + ')보다 빨라야 합니다. 출근 시각을 확인하거나 퇴근 시각을 먼저 고쳐 주세요.', 'err');
    btn.disabled = true;
    try {
      const notify = !$('mn-notify-wrap').hidden && $('mn-notify').checked;
      const r = editing
        ? await call('admin.adjust', { recordId: editing.recordId, slot: $('mn-slot').value, off: $('mn-off').value, memo: reasonMemo(), notify: notify })
        : await call('admin.manual', { date: $('mn-date').value, empId: $('mn-emp').value, slot: $('mn-slot').value, off: $('mn-off').value, memo: reasonMemo(), notify: notify });
      $('m-manual').hidden = true;
      toast(r.corrected ? '저장하고 팀룸에 정정 메시지를 보냈습니다.' : '저장했습니다.', 'ok');
      $('d-date').value = $('mn-date').value;
      changed();
    } catch (e) { toast(e.message, 'err'); }
    finally { btn.disabled = false; }
  };

  /* ───── 퇴근 수동 입력 (퇴근 미체크·잘못 찍은 퇴근 고치기). 그날 기록이 없으면 퇴근만 있는 기록(출근 미체크) ───── */
  function openOut(empId, name, out, memo) {
    const emps = dayEmployees.length ? dayEmployees : (overview ? overview.employees : []);
    $('mo-emp').innerHTML = emps.map(e => '<option value="' + esc(e.empId) + '">' + esc(e.name) + '</option>').join('');
    if (empId) $('mo-emp').value = empId;
    $('mo-date').value = $('d-date').value || todayStr();
    $('mo-title').textContent = (name ? name + '님 ' : '') + '퇴근 입력';
    $('mo-time').value = out === '24:00' ? '00:00' : (out || ''); // 시간 입력칸은 24:00이 없어 00:00(자정)으로
    $('mo-time').dispatchEvent(new Event('input', { bubbles: true }));
    $('mo-memo').value = memo || '';
    $('m-out').hidden = false;
  }
  $('mo-cancel').onclick = () => { $('m-out').hidden = true; };
  $('mo-save').onclick = async () => {
    const btn = $('mo-save');
    if (!$('mo-time').value) return toast('퇴근 시각을 입력해 주세요.', 'err');
    const rec = recOn($('mo-date').value, $('mo-emp').value), out = toMin($('mo-time').value) || 1440; // 00:00 = 자정 24:00
    if (rec && rec.inAt && out <= toMin(rec.inAt)) return toast('퇴근 시각이 출근(' + rec.inAt + ')보다 늦어야 합니다. 자정 퇴근은 00:00으로 넣어 주세요.', 'err');
    btn.disabled = true;
    try {
      await call('admin.manual', { kind: 'out', date: $('mo-date').value, empId: $('mo-emp').value, out: $('mo-time').value, memo: $('mo-memo').value });
      $('m-out').hidden = true;
      toast('퇴근 시각을 저장했습니다.', 'ok');
      $('d-date').value = $('mo-date').value;
      changed();
    } catch (e) { toast(e.message, 'err'); }
    finally { btn.disabled = false; }
  };

  /* ───── 휴대폰·공기계 ───── */
  async function refreshDevices() {
    if (role !== 'admin') return;
    try { overview = await call('admin.overview'); renderDevices(); renderAway(overview.away); renderWebhook(overview); setFixBadge(0); } catch (e) { toast(e.message, 'err'); }
  }

  function renderWebhook(ov) {
    $('wh-now').innerHTML = ov.webhookSet ? '현재 연결<code title="' + esc(ov.webhookMasked || '') + '">' + esc(ov.webhookMasked || '저장됨') + '</code>' : '<span class="off">아직 연결되지 않았습니다.</span>';
    if (ov.telegram) renderTelegram(ov.telegram);
  }

  function renderTelegram(t) {
    $('tg-now').innerHTML = t.linked ? '현재 연결<code>@' + esc(t.bot) + '</code>'
      : t.link ? '마지막 단계입니다. 관리자 본인의 텔레그램에서 <a href="' + esc(t.link) + '" target="_blank" rel="noopener"><b>이 링크</b></a>를 열고 [시작]을 눌러 주세요. 연결되면 텔레그램으로 알려 드립니다.'
      : '<span style="color:var(--missing)">아직 연결되지 않았습니다.</span>';
  }
  $('tg-save').onclick = async () => {
    const token = $('tg-token').value.trim();
    if (!token && !confirm('텔레그램 연결을 해제할까요?')) return;
    try { const r = await call('admin.setTelegram', { token: token, apiUrl: window.Poten.CFG.API_URL }); $('tg-token').value = ''; renderTelegram(r.telegram); toast(token ? '봇을 확인했습니다. 링크를 열어 연결을 마쳐 주세요.' : '연결을 해제했습니다.', 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  };
  $('wh-save').onclick = async () => {
    const url = $('wh-url').value.trim();
    if (!url && !confirm('웹훅 주소를 지울까요? 팀룸 발송이 멈춥니다.')) return;
    try { const r = await call('admin.setWebhook', { url: url }); $('wh-url').value = ''; renderWebhook(r); toast(url ? '저장했습니다. [테스트 메시지]로 확인해 보세요.' : '웹훅 주소를 지웠습니다.', 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  };

  function renderDevices() {
    if (!overview) return;
    $('dev-list').innerHTML = overview.employees.map(e => {
      const d = e.device;
      return '<div class="dev-row"><div><b>' + esc(e.name) + '</b> <span class="meta">' + esc(e.empId) + '</span><div class="meta line">'
        + (d ? ['등록됨', shortAt(d.registeredAt), shortUa(d.info)].filter(Boolean).map(esc).join(' · ') : '<span style="color:var(--missing)">미등록</span>') + '</div></div>'
        + '<div class="acts"><button class="btn sm' + (d ? ' ghost' : '') + '" data-reg="' + esc(e.empId) + '" data-name="' + esc(e.name) + '">' + (d ? '재등록 QR' : '등록 QR') + '</button>'
        + (d ? '<button class="btn sm danger" data-revoke="' + esc(d.deviceId) + '" data-name="' + esc(e.name) + '">해제</button>' : '') + '</div></div>';
    }).join('');
    $('kiosk-list').innerHTML = overview.kiosks.length ? overview.kiosks.map(k =>
      '<div class="dev-row"><div><b>' + esc(k.label) + '</b><div class="meta line">' + esc(k.deviceId) + ' · ' + esc(shortAt(k.registeredAt)) + '</div></div>'
      + '<div class="acts"><button class="btn sm danger" data-revoke="' + esc(k.deviceId) + '" data-name="' + esc(k.label) + '">해제</button></div></div>'
    ).join('') : '<div class="empty">등록된 공기계가 없습니다.</div>';
    renderDeputy(overview.deputy);
  }

  /** [월별 기록] 탭 배지: 처리 안 한 정정 요청 수(n=0이면 개요 값 그대로, -1이면 하나 처리) */
  function setFixBadge(n) {
    if (!overview) return;
    overview.pendingFixes = Math.max(0, (overview.pendingFixes || 0) + n);
    const b = $('fix-badge');
    b.hidden = !overview.pendingFixes;
    b.textContent = overview.pendingFixes ? '정정 ' + overview.pendingFixes : '';
  }

  /* ───── 대리 입력 키: 누구에게 줄지 고르고 발급(키는 이때만 보임)·회수 ───── */
  function renderDeputy(d) {
    const sel = $('dp-emp'), cur = sel.value;
    sel.innerHTML = '<option value="">받을 직원 선택</option>' + overview.employees.map(e => '<option value="' + esc(e.empId) + '">' + esc(e.name) + '</option>').join('');
    sel.value = cur && overview.employees.some(e => e.empId === cur) ? cur : '';
    $('dp-now').innerHTML = d
      ? '<span class="badge done">발급됨</span> <b>' + esc(d.name) + '</b>' + (d.issuedAt ? ' · ' + esc(shortAt(d.issuedAt)) : '') + (d.memo ? ' · ' + esc(d.memo) : '')
      : '<span class="badge pending">없음</span> 대리 입력 키가 발급되지 않았습니다';
    $('dp-issue').textContent = d ? '다른 사람에게 새로 발급' : '발급';
    $('dp-revoke').hidden = !d;
  }
  $('dp-issue').onclick = async () => {
    const empId = $('dp-emp').value;
    if (!empId) return toast('대리 입력 키를 받을 직원을 골라 주세요.', 'err');
    const name = $('dp-emp').selectedOptions[0].textContent;
    if (overview.deputy && !confirm(overview.deputy.name + '님의 대리 입력 키는 바로 쓸 수 없게 됩니다. ' + name + '님에게 새로 발급할까요?')) return;
    const btn = $('dp-issue'); btn.disabled = true;
    try {
      const r = await call('admin.deputy', { op: 'issue', empId: empId, memo: $('dp-memo').value.trim() });
      overview.deputy = r.deputy; $('dp-memo').value = ''; $('dp-emp').value = ''; renderDeputy(r.deputy);
      $('dp-key').hidden = false;
      $('dp-key').innerHTML = '<div class="bigcode" style="font-size:22px">' + esc(r.key) + '</div><p class="muted">' + esc(name) + '님에게 전달하세요. 관리자 화면(admin.html)에서 이 키로 로그인합니다. 이 화면을 벗어나면 다시 볼 수 없습니다.</p>'
        + '<button class="btn sm ghost" id="dp-copy">키 복사</button>';
      $('dp-copy').onclick = async () => { try { await navigator.clipboard.writeText(r.key); toast('복사했습니다.', 'ok'); } catch (e) { prompt('아래 키를 복사해 주세요.', r.key); } };
      toast(name + '님에게 대리 입력 키를 발급했습니다.', 'ok');
    } catch (e) { toast(e.message, 'err'); } finally { btn.disabled = false; }
  };
  $('dp-revoke').onclick = async () => {
    if (!overview.deputy || !confirm(overview.deputy.name + '님의 대리 입력 키를 회수할까요? 바로 쓸 수 없게 됩니다.')) return;
    try { const r = await call('admin.deputy', { op: 'revoke' }); overview.deputy = r.deputy; $('dp-key').hidden = true; $('dp-key').innerHTML = ''; renderDeputy(null); toast('회수했습니다.', 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  };

  /** 2026-12-08 10:05:23 → 26.12.08 10:05 */
  function shortAt(t) { const m = String(t || '').match(/^\d\d(\d\d)-(\d\d)-(\d\d)[ T](\d\d:\d\d)/); return m ? m[1] + '.' + m[2] + '.' + m[3] + ' ' + m[4] : String(t || ''); }
  function shortUa(ua) {
    ua = String(ua || '');
    if (/iPhone/.test(ua)) return '아이폰';
    if (/Android/.test(ua)) { const m = ua.match(/;\s*([^;)]+)\s+Build/); return '안드로이드' + (m ? ' ' + m[1] : ''); }
    return ua.slice(0, 30);
  }

  document.querySelector('[data-pane="dev"]').addEventListener('click', async e => {
    const reg = e.target.closest('button[data-reg]');
    const rev = e.target.closest('button[data-revoke]');
    if (reg) openReg(reg.dataset.reg, reg.dataset.name);
    if (rev) {
      if (!confirm(rev.dataset.name + ' 기기 등록을 해제할까요?\n해제된 기기는 더 이상 출근 체크를 할 수 없습니다.')) return;
      try { await call('admin.revoke', { deviceId: rev.dataset.revoke }); toast('해제했습니다.', 'ok'); refreshDevices(); }
      catch (err) { toast(err.message, 'err'); }
    }
  });

  async function openReg(empId, name) {
    try {
      const r = await call('admin.regCode', { empId: empId });
      const url = new URL('app.html', location.href).href + '#reg=' + r.code;
      $('reg-title').textContent = r.name + '님 휴대폰 등록';
      $('reg-qr').innerHTML = qrSvg(url, 6);
      $('reg-code').textContent = r.code;
      $('m-reg').hidden = false;
      const until = Date.now() + r.expiresInSec * 1000;
      clearInterval(regTimer);
      const upd = () => {
        const s = Math.max(0, Math.round((until - Date.now()) / 1000));
        $('reg-left').textContent = s ? '코드 유효시간 ' + Math.floor(s / 60) + '분 ' + pad(s % 60) + '초 · 한 번만 사용 가능' : '코드가 만료되었습니다. 닫고 다시 발급하세요.';
      };
      upd();
      regTimer = setInterval(upd, 1000);
    } catch (e) { toast(e.message, 'err'); }
  }
  $('reg-close').onclick = () => { $('m-reg').hidden = true; clearInterval(regTimer); refreshDevices(); };

  /* ───── 관리자 부재·팀룸 연결 ───── */
  function renderAway(list) {
    list = list || [];
    $('aw-list').innerHTML = list.length ? list.map(x => '<div class="away-row"><span>' + esc(x.replace('~', ' ~ ')) + '</span><button class="btn sm danger" data-away="' + esc(x) + '">삭제</button></div>').join('')
      : '<div class="empty">등록된 부재 일정이 없습니다.</div>';
  }
  $('aw-add').onclick = async () => {
    const from = $('aw-from').value, to = $('aw-to').value || from;
    if (!from) return toast('부재 시작 날짜를 선택해 주세요.', 'err');
    try { const r = await call('admin.away', { op: 'add', from: from, to: to }); renderAway(r.away); $('aw-from').value = ''; $('aw-to').value = ''; toast('부재 일정을 등록했습니다.', 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  };
  $('aw-list').addEventListener('click', async e => {
    const b = e.target.closest('button[data-away]');
    if (!b) return;
    try { const r = await call('admin.away', { op: 'remove', value: b.dataset.away }); renderAway(r.away); toast('삭제했습니다.', 'ok'); }
    catch (err) { toast(err.message, 'err'); }
  });
  $('bd-copy').onclick = async () => {
    if (!overview || !overview.boardKey) return toast('setup을 한 번 실행하면 링크가 만들어집니다.', 'err');
    const url = new URL('board.html', location.href.split('#')[0]).href + '#k=' + overview.boardKey;
    try { await navigator.clipboard.writeText(url); toast('현황판 링크를 복사했습니다.', 'ok'); }
    catch (e) { prompt('아래 링크를 복사해 주세요.', url); }
  };
  $('wh-test').onclick = async () => {
    try { await call('admin.testWebhook'); toast('팀룸에 테스트 메시지를 보냈습니다.', 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  };

  /* ───── 월별 기록 ───── */
  /* 로그인 뒤 이번 달 월별 기록을 미리 받아 둠(서버 왕복 2초): 3분 안에 월별 탭을 열면 그대로 씀. 한 번 쓰면 버림(다음부터는 새로) */
  let monthPre = null, openYm = '';
  /* 달·보기를 빠르게 바꾸면 앞 요청의 응답이 늦게 올 수 있음 → 마지막 요청만 그림. monthFor: 지금 monthRows가 어느 달 것인지(비어 있으면 아직 없음) */
  let monthSeq = 0, monthFor = '', monthLoading = '';
  /** CSV 버튼: 표로 내려받을 수 있는 보기에서만, 받은 달과 고른 달이 같을 때만 누를 수 있음 */
  function csvButton() {
    const v = $('m-view').value, b = $('m-csv');
    b.hidden = v === 'report' || v === 'fixes';
    b.textContent = v === 'issues' ? '이상 목록(CSV) 내려받기' : '엑셀(CSV) 내려받기';
    b.disabled = !monthFor || monthFor !== $('m-ym').value;
  }
  function prefetchMonth(ym) {
    setTimeout(() => { monthPre = { ym: ym, at: Date.now(), p: call('admin.month', { ym: ym }) }; monthPre.p.catch(() => {}); }, 1000);
  }
  async function loadMonth() {
    const el = $('m-table'), ym = $('m-ym').value, seq = ++monthSeq;
    const pre = monthPre && monthPre.ym === ym && Date.now() - monthPre.at < 180000 ? monthPre.p : null;
    monthPre = null; monthStale = false;
    monthRows = []; monthIssues = []; monthFor = ''; monthLoading = ym; report = null; fixesData = null; // 앞 달 내용이 남아 새 달 이름으로 내려받거나 확정되지 않게
    $('m-sum').hidden = true; csvButton(); wideReport();
    el.innerHTML = '<div class="empty">불러오는 중…</div>';
    try {
      const r = await (pre ? pre.catch(() => call('admin.month', { ym: ym })) : call('admin.month', { ym: ym }));
      if (seq !== monthSeq) return;
      monthLoading = ''; monthFor = ym;
      // 출근 기록 + 기록이 없는 휴가자·미체크자를 날짜 → 직원정보 '번호' 순으로
      const idx = {}; (r.order || []).forEach((id, i) => { idx[id] = i; });
      const rank = id => (id in idx ? idx[id] : 999);
      const byDateEmp = (a, b) => a.date.localeCompare(b.date) || rank(a.empId) - rank(b.empId) || a.empId.localeCompare(b.empId);
      monthRows = r.records.concat(r.absences).sort(byDateEmp);
      monthIssues = (r.issues || []).slice().sort(byDateEmp);
      // 직원 선택: 이번 달 기록에 나온 사람(번호 순)
      const sel = $('m-emp'), keep = sel.value, seen = {};
      const people = monthRows.slice().sort((a, b) => rank(a.empId) - rank(b.empId)).filter(x => !seen[x.empId] && (seen[x.empId] = true));
      sel.innerHTML = '<option value="">전체 직원</option>' + people.map(x => '<option value="' + esc(x.empId) + '">' + esc(x.name) + '</option>').join('');
      sel.value = people.some(x => x.empId === keep) ? keep : '';
      if (ym !== openYm) { openDays.clear(); openYm = ym; }
      renderMonth();
    } catch (e) {
      if (seq !== monthSeq) return;
      monthLoading = '';
      $('m-sum').hidden = true;
      el.innerHTML = '<div class="notice err">' + esc(e.message) + '</div>';
    }
  }

  // 구분별 색: QR(시험 포함) 초록, 수동 파랑, 휴가 주황, 미체크·출근 미체크 빨강
  const KIND_CLS = { QR: 'done', '테스트': 'done', '수동': 'manual', '출장': 'trip', '교육': 'trip', '휴가': 'leave', '미체크': 'missing', '출근 미체크': 'missing' };
  const kindOf = x => x.kind || (x.outAt ? '출근 미체크' : '');
  /** 퇴근 칸: 실제 퇴근, 현장퇴근·15시 근무 자동 퇴근, 없으면 지난 날은 '미체크 → 자동(퇴근 예정)' */
  const outOf = x => x.outAt ? x.outAt + (x.outKind === '수동' ? '(수동)' : '') : x.outAuto ? x.outAuto + (x.tripOut ? '(' + x.trip + ')' : '(자동)') : (x.inAt && x.date < todayStr() ? '미체크 → ' + (x.off || '?') : '');
  function shownMonthRows() { const emp = $('m-emp').value; return emp ? monthRows.filter(x => x.empId === emp) : monthRows; }
  function shownIssues() { const emp = $('m-emp').value; return emp ? monthIssues.filter(x => x.empId === emp) : monthIssues; }
  /* 이상 목록: 미체크·지각·조퇴·출근/퇴근 미체크(빨강), 연장·휴일 근무(기록용) */
  const ISSUE_KINDS = ['미체크', '지각', '조퇴', '출근 미체크', '퇴근 미체크', '연장', '휴일 근무'];
  const ISSUE_BAD = { '미체크': 1, '지각': 1, '조퇴': 1, '출근 미체크': 1, '퇴근 미체크': 1 };
  const dayShort = d => '<td title="' + esc(d) + '" class="nowrap">' + Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)) + ' (' + '일월화수목금토'.charAt(new Date(d + 'T12:00:00Z').getUTCDay()) + ')</td>';
  function renderIssues() {
    const el = $('m-table'), rows = shownIssues();
    $('m-sum').hidden = true;
    const cnt = k => rows.filter(x => x.kind === k).length;
    const sum = '<div class="issue-sum">' + ISSUE_KINDS.map(k => '<span class="' + (ISSUE_BAD[k] ? 'bad' : '') + '">' + esc(k) + ' <b>' + cnt(k) + '</b></span>').join('') + '</div>';
    if (!rows.length) { el.innerHTML = sum + '<div class="empty">이상 항목이 없습니다.</div>'; return; }
    el.innerHTML = sum + '<table class="grid"><thead><tr><th>날짜</th><th>이름</th><th>구분</th><th>내용</th></tr></thead><tbody>'
      + rows.map(x => '<tr>' + dayShort(x.date) + '<td class="nowrap">' + esc(x.name) + '</td><td><span class="badge ' + (ISSUE_BAD[x.kind] ? 'missing' : 'manual') + '">' + esc(x.kind) + '</span></td><td>' + esc(x.text) + '</td></tr>').join('')
      + '</tbody></table><p class="muted" style="margin:8px 4px 0;font-size:13px">고칠 기록은 일별 현황에서 그 날짜를 골라 수정합니다. 연장·휴일 근무는 기록용입니다.</p>';
  }
  /** 보고서는 PC에서 31일이 한눈에 들어오게 표 칸만 넓힘 */
  function wideReport() { document.body.classList.toggle('rep-wide', !document.querySelector('[data-pane="month"]').hidden && $('m-view').value === 'report'); }
  let monthStale = false; // 정정 요청을 처리해 기록이 바뀜 → 전체 기록·이상 목록을 다시 받음
  function renderMonth() {
    wideReport(); csvButton();
    if (['all', 'issues'].indexOf($('m-view').value) >= 0) {
      if (monthLoading === $('m-ym').value) return; // 받는 중: 오면 그림
      if (monthStale || monthFor !== $('m-ym').value) return loadMonth();
      monthSeq++; // 보고서·정정 요청을 받던 중이면 그 응답은 버림
    }
    if ($('m-view').value === 'issues') return renderIssues();
    if ($('m-view').value === 'report') return report && report.ym === $('m-ym').value ? renderReport() : loadReport();
    if ($('m-view').value === 'fixes') return loadFixes();
    const el = $('m-table'), rows = shownMonthRows();
    // 미체크는 이상 목록과 같은 기준(앞 휴가 뒤에 출근하지 않은 날 포함). 퇴근만 찍은 날은 '출근 미체크'로 따로
    const issues = shownIssues(), cntI = k => issues.filter(x => x.kind === k).length;
    const n = k => k === 'missing' ? cntI('미체크') : k === 'noin' ? cntI('출근 미체크') : rows.filter(x => KIND_CLS[kindOf(x)] === k).length;
    $('m-sum').hidden = !monthRows.length;
    $('m-sum').innerHTML = [['done', '출근(QR)'], ['manual', '수동']].concat(n('trip') ? [['trip', '출장·교육']] : [], [['leave', '휴가'], ['missing', '미체크']], n('noin') ? [['noin', '출근 미체크']] : []).map(([k, t]) => '<span class="' + (n(k) ? 'c-' + (k === 'noin' ? 'missing' : k) : 'c-zero') + '">' + t + ' <b>' + n(k) + '</b></span>').join('');
    if (!rows.length) { el.innerHTML = '<div class="empty">기록이 없습니다.</div>'; return; }
    // 한 사람을 골랐으면 그 사람의 날짜 목록(약 20줄), 전체 직원이면 날짜별로 접어 둠(누르면 그날 명단)
    if ($('m-emp').value) { el.innerHTML = '<ul class="m-rows">' + rows.map(x => monthRow(x, dayLabel(x.date))).join('') + '</ul>'; return; }
    const byDate = {};
    rows.forEach(x => { (byDate[x.date] || (byDate[x.date] = [])).push(x); });
    const bad = {};
    monthIssues.filter(x => ISSUE_BAD[x.kind]).forEach(x => { const b = bad[x.date] || (bad[x.date] = {}); b[x.kind] = (b[x.kind] || 0) + 1; });
    const today = (overview && overview.today) || todayStr();
    el.innerHTML = '<div class="m-days-head"><span>날짜를 누르면 그날 기록이 펼쳐집니다</span><button class="linkbtn" id="m-openall">' + (Object.keys(byDate).every(d => openDays.has(d)) ? '모두 접기' : '모두 펼치기') + '</button></div>'
      + Object.keys(byDate).sort().map(d => {
        const list = byDate[d], c = k => list.filter(x => KIND_CLS[kindOf(x)] === k).length;
        const inN = c('done') + c('manual') + c('trip'), b = bad[d] || {};
        const flags = ISSUE_KINDS.filter(k => b[k]).map(k => '<span class="flag bad">' + esc(k) + ' ' + b[k] + '</span>').join('');
        return '<details class="m-day' + (flags ? ' has-bad' : '') + '" data-date="' + esc(d) + '"' + (openDays.has(d) ? ' open' : '') + '><summary>'
          + '<span class="m-date">' + esc(dayLabel(d)) + (d === today ? ' <i>오늘</i>' : '') + '</span>'
          + '<span class="m-cnt">출근 <b>' + inN + '</b>' + (c('leave') ? ' · 휴가 <b>' + c('leave') + '</b>' : '') + '</span>'
          + '<span class="m-flags">' + (flags || '<span class="m-ok">이상 없음</span>') + '</span></summary>'
          + '<ul class="m-rows">' + list.map(x => monthRow(x, x.name)).join('') + '</ul>'
          + '<button class="btn sm ghost" data-edit-day="' + esc(d) + '">이 날 일별 현황에서 고치기</button></details>';
      }).join('');
  }
  /** 날짜별·사람별 한 줄: 이름(또는 날짜) · 출근 → 퇴근 · 구분, 아래 줄에 인정 시각·메모 */
  const openDays = new Set();
  const dayLabel = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)) + ' (' + '일월화수목금토'.charAt(new Date(d + 'T12:00:00Z').getUTCDay()) + ')';
  function monthRow(x, head) {
    const k = kindOf(x), noShow = k === '휴가' && monthIssues.some(i => i.kind === '미체크' && i.date === x.date && i.empId === x.empId), miss = !x.outAt && !x.outAuto && x.inAt && x.date < todayStr();
    // 퇴근: 찍은 시각, 현장퇴근·15시 근무 자동, 안 찍은 지난 날은 퇴근 예정(아래 줄에 '퇴근 미체크')
    const out = x.outAt ? x.outAt + (x.outKind === '수동' ? '(수동)' : '') : x.outAuto ? x.outAuto + (x.tripOut ? '(' + x.trip + ')' : '(자동)') : miss ? (x.off || '?') + '(자동)' : '';
    const io = x.inAt || x.outAt || x.outAuto ? (x.inAt || '-') + ' → ' + (out || '-') : '';
    const sub = [x.slot ? '인정 ' + x.slot + ' → ' + (x.off || '-') : '', x.memo].filter(Boolean).map(esc).join(' · ');
    return '<li><span class="m-who">' + esc(head) + '</span><span class="m-io">' + esc(io) + '</span><span class="badge ' + (KIND_CLS[k] || 'pending') + '">' + esc(k) + '</span>'
      + (sub || miss || noShow ? '<span class="m-sub">' + (miss || noShow ? '<em>' + (miss ? '퇴근 미체크' : '휴가 뒤 미체크') + '</em>' + (sub ? ' · ' : '') : '') + sub + '</span>' : '') + '</li>';
  }
  $('m-table').addEventListener('toggle', e => {
    const d = e.target.closest && e.target.closest('details.m-day');
    if (!d) return;
    if (d.open) openDays.add(d.dataset.date); else openDays.delete(d.dataset.date);
    const all = $('m-table').querySelectorAll('details.m-day'), b = $('m-openall');
    if (b) b.textContent = [...all].every(x => x.open) ? '모두 접기' : '모두 펼치기';
  }, true);
  $('m-table').addEventListener('click', e => {
    if (e.target.id === 'm-openall') {
      const all = [...$('m-table').querySelectorAll('details.m-day')], open = !all.every(x => x.open);
      all.forEach(x => { x.open = open; });
      return;
    }
    const b = e.target.closest('[data-edit-day]');
    if (!b) return;
    $('d-date').value = b.dataset.editDay;
    document.querySelector('.tabs button[data-tab="day"]').click();
    loadDay();
  });
  $('m-load').onclick = loadMonth;
  $('m-ym').onchange = loadMonth;
  $('m-emp').onchange = renderMonth;
  $('m-view').onchange = renderMonth;

  /* ───── 월 근무기록보고서: 미리보기·확정·해제 (docs/2단계-설계.md) ───── */
  async function loadReport() {
    const el = $('m-table'), seq = ++monthSeq;
    monthLoading = ''; report = null;
    $('m-sum').hidden = true;
    el.innerHTML = '<div class="empty">보고서 만드는 중…</div>';
    try {
      const r = await call('admin.report', { ym: $('m-ym').value });
      if (seq !== monthSeq) return;
      report = r; renderReport();
    } catch (e) { if (seq === monthSeq) el.innerHTML = '<div class="notice err">' + esc(e.message) + '</div>'; }
  }
  /** 확정 전에 볼 것이 남은 가짓수(퇴근 미체크는 자동으로 채워지므로 세지 않음). 남아 있어도 확정은 할 수 있음 */
  function closeLeft(r) {
    const c = r.check || {}, rv = r.review || {};
    return ['miss', 'slot', 'trip'].filter(k => (c[k] || []).length).length + (rv.pending ? 1 : 0) + (r.canConfirm && (rv.unconfirmed || []).length ? 1 : 0) + ((rv.changed || []).length ? 1 : 0);
  }
  /** 월 마감 확인 목록: 날짜·이름을 누르면 그날 그 사람으로 이동 */
  function closeList(r) {
    const c = r.check, rv = r.review || {}, left = closeLeft(r);
    const chips = l => '<div class="todo-who">' + l.map(x => '<button type="button" data-go-date="' + esc(x.date) + '" data-go-emp="' + esc(x.empId) + '">' + esc(dayLabel(x.date).replace(' ', '')) + ' ' + esc(x.name) + '</button>').join('') + '</div>';
    const row = (n, title, unit, body, note) => { // note: 처리하지 않아도 되는 참고 항목
      const head = '<i class="ck ' + (n ? note ? 'info' : 'wait' : 'ok') + '" aria-hidden="true">' + (n ? note ? 'i' : '!' : '✓') + '</i><span class="t">' + title + '</span><b>' + (n ? n + unit : '없음') + '</b>';
      return n && body ? '<li><details><summary>' + head + '</summary><div class="ck-body">' + (note ? '<p>' + note + '</p>' : '') + body + '</div></details></li>' : '<li><div class="ck-row">' + head + '</div></li>';
    };
    const go = t => '<button type="button" class="btn sm ghost" data-go-fixes>' + t + '</button>';
    return '<section class="close-list"><h3>월 마감 확인 ' + (left ? '<span class="wait">남은 항목 ' + left + '가지</span>' : r.canConfirm ? '<span class="ok">모두 확인했습니다. 확정할 수 있습니다</span>' : '<span class="ok">지금까지 남은 것이 없습니다</span>') + '</h3><ul>'
      + row(c.miss.length, '출근 기록 없음', '건', chips(c.miss))
      + row(c.slot.length, '지각 인정 시각 미입력', '건', chips(c.slot))
      + row(c.trip.length, '교육·출장 확인', '건', chips(c.trip))
      + row(rv.pending || 0, '처리 안 한 정정 요청', '건', go('정정 요청 보기'))
      + (r.canConfirm ? row((rv.unconfirmed || []).length, '이상 없음 확인 안 한 직원', '명', '<p>' + (rv.unconfirmed || []).map(esc).join(', ') + (rv.deadline ? ' · 확인 마감 ' + esc(rv.deadline.slice(5).replace('-', '/')) : '') + '</p>') : '')
      + row((rv.changed || []).length, '확인한 뒤 기록이 바뀐 직원', '명', chips((rv.changed || []).reduce((a, x) => a.concat(x.dates.map(d => ({ date: d, empId: x.empId, name: x.name }))), [])))
      + row(c.out.length, '퇴근 미체크', '건', chips(c.out), '퇴근 예정 시각으로 자동 기록됩니다. 실제 시각을 아는 날만 고치면 됩니다.')
      + '</ul></section>';
  }
  function renderReport() {
    const r = report, st = r.state || {}, el = $('m-table');
    $('m-sum').hidden = true;
    let head = '<div class="rep-status' + (st.locked ? ' locked' : '') + '">';
    if (st.locked) {
      head += '<span><b>확정됨</b> ' + esc(st.at) + '</span><a class="btn sm" href="' + esc(st.url) + '" target="_blank" rel="noopener">' + esc(st.fileName) + ' 열기</a>'
        + (st.pdf ? '<a class="btn sm ghost" href="' + esc(st.pdf) + '" target="_blank" rel="noopener" title="A4 세로·한 쪽에 맞춘 제출용 PDF">PDF 내려받기</a>' : '')
        + '<button class="btn sm ghost" id="rep-unlock">확정 해제</button>';
    } else {
      head += '<span><b>확정 전</b> · 빈칸(고칠 것) <b class="' + (r.needFix ? 'bad' : '') + '">' + r.needFix + '</b>건 · 자동 기록(' + esc(r.mark) + ') ' + r.auto + '건</span>'
        + (r.canConfirm ? '<button class="btn sm' + (closeLeft(r) ? ' ghost' : '') + '" id="rep-confirm">확정하고 보고서 파일 만들기</button>' : '<span class="muted">달이 끝난 뒤 확정할 수 있습니다</span>')
        + '<span id="rep-preview-wrap"><button class="btn sm ghost" id="rep-preview" title="확정하지 않고 지금 기록으로 같은 양식의 구글 시트 파일을 만듭니다">미리보기 파일 만들기</button></span>';
    }
    head += '</div>';
    const rv = r.review || {};
    if (!st.locked && r.check) head += closeList(r); else head += '<div class="rep-review">직원 확인 <b>' + (rv.confirmed || 0) + '/' + r.people.length + '</b>명' + ((rv.unconfirmed || []).length ? ' · 미확인: ' + rv.unconfirmed.map(esc).join(', ') : '')
      + ' · 처리 안 한 정정 요청 <b class="' + (rv.pending ? 'bad' : '') + '">' + (rv.pending || 0) + '</b>건' + (rv.pending ? ' <button class="linkbtn" id="rep-go-fixes">정정 요청 보기</button>' : '')
      + (rv.deadline ? ' · 확인 마감 ' + esc(rv.deadline.slice(5).replace('-', '/')) : '')
      + (st.original ? ' · <a href="' + esc(st.original.url) + '" target="_blank" rel="noopener">원본 파일</a>' + (st.original.pdf ? ' (<a href="' + esc(st.original.pdf) + '" target="_blank" rel="noopener">PDF</a>)' : '') : '') + '</div>';
    if (r.changed) head += '<div class="notice warn">확정한 뒤 기록이나 휴가가 바뀌어 확정본과 지금 미리보기가 다릅니다. 고쳐야 하면 확정 해제 후 다시 확정해 주세요.</div>';
    if ((st.history || []).length) {
      head += '<details class="rep-history"><summary>확정 이력 ' + st.history.length + '건</summary><ul>' + st.history.map(h => '<li>' + esc(h.at) + ' ' + esc(h.state)
        + (h.url ? ' · <a href="' + esc(h.url) + '" target="_blank" rel="noopener">' + esc(h.name) + '</a>' : '') + (h.reason ? ' · 사유: ' + esc(h.reason) : '') + '</li>').join('') + '</ul></details>';
    }
    const emp = $('m-emp').value;
    const people = emp ? r.people.filter(p => p.empId === emp) : r.people;
    const off = d => d.holiday || d.weekday === '토' || d.weekday === '일';
    const wk = (d, i) => i > 0 && d.weekday === '월'; // 주가 바뀌는 칸(월요일) 왼쪽에 굵은 선
    const dayHead = r.days.map((d, i) => '<th class="' + [off(d) ? 'off' : '', wk(d, i) ? 'wk' : ''].filter(Boolean).join(' ') + '">' + (i + 1) + '<small>' + esc(d.weekday) + '</small></th>').join('');
    const cellHtml = (c, i) => {
      const d = r.days[i];
      const cls = [off(d) ? 'off' : '', wk(d, i) ? 'wk' : '', c.auto ? 'auto' : '', c.miss ? 'miss' : '', c.leave ? 'leave' : '', d.future ? 'future' : ''].filter(Boolean).join(' ');
      const tip = c.miss ? '기록 없음 — 눌러서 그날 일별 현황에서 입력' : c.auto ? '체크하지 않아 예정 시각으로 자동 기록' : '';
      return '<td class="' + cls + '" data-date="' + d.date + '"' + (c.miss ? ' tabindex="0" role="button" aria-label="' + esc(dayLabel(d.date)) + ' 기록 없음, 일별 현황에서 입력"' : '') + (tip ? ' title="' + tip + '"' : '') + '>' + c.lines.map((t, j) => j === 2 ? '<small>' + esc(t).replace(/~/g, '~<wbr>') + '</small>' : esc(t)).join('<br>') + '</td>'; // 셋째 줄(반차·시차·출장)은 칸 폭에 맞게 작게
    };
    // 휴대폰: 31칸 표 대신 사람마다 요약(빈칸 날짜를 누르면 그날로). 표는 [전체 표 보기]로
    const mini = p => {
      const at = f => p.cells.map((c, i) => (f(c) ? r.days[i].date : '')).filter(Boolean), miss = at(c => c.miss), auto = at(c => c.auto), lv = at(c => c.leave);
      return '<div class="rep-mini"><span class="' + (miss.length ? 'bad' : '') + '">빈칸 <b>' + miss.length + '</b></span><span>자동 기록 <b>' + auto.length + '</b></span><span>종일 휴가 <b>' + lv.length + '</b></span>'
        + (miss.length ? '<div class="todo-who">' + miss.map(d => '<button type="button" data-go-date="' + d + '" data-go-emp="' + esc(p.empId) + '">' + esc(dayLabel(d).replace(' ', '')) + '</button>').join('') + '</div>' : '') + '</div>';
    };
    const blocks = people.map(p => '<div class="rep-person"><div class="rep-who">사용자번호 ' + (p.no === 999 ? '-' : p.no) + ' · <b>' + esc(p.name) + '</b> · ' + esc(r.dept) + '</div>' + mini(p)
      + '<div class="table-scroll"><table class="rep-grid"><thead><tr>' + dayHead + '</tr></thead><tbody><tr>' + p.cells.map(cellHtml).join('') + '</tr></tbody></table></div></div>').join('');
    el.innerHTML = '<div class="rep-title">' + esc(r.title) + '<small>근무기간 ' + esc(r.period) + '</small></div>' + head + '<button type="button" class="btn sm ghost rep-toggle" id="rep-toggle" aria-pressed="false">전체 표 보기</button>' + (blocks || '<div class="empty">재직자가 없습니다.</div>')
      + '<p class="muted rep-note">' + esc(r.mark) + ' 체크하지 않아 인정 출근·퇴근 예정 시각으로 자동 기록 · <span class="rep-key miss"></span> 기록 없음(누르면 그날 일별 현황) · 확정하면 같은 양식의 구글 시트 파일을 만들어 드라이브 "포텐 출근체크 보고서" 폴더에 둡니다. 파일에서 [파일 → 다운로드]로 엑셀·PDF를 받아 제출하세요.</p>';
    el.classList.remove('rep-full');
    $('rep-toggle').onclick = e => { const on = el.classList.toggle('rep-full'); e.target.textContent = on ? '요약으로 보기' : '전체 표 보기'; e.target.setAttribute('aria-pressed', on); };
    const cf = $('rep-confirm'); if (cf) cf.onclick = () => confirmReport(false);
    const gf = $('rep-go-fixes'); if (gf) gf.onclick = () => { $('m-view').value = 'fixes'; renderMonth(); };
    const ul = $('rep-unlock'); if (ul) ul.onclick = unlockReport;
    const pv = $('rep-preview');
    if (pv) pv.onclick = async () => {
      pv.disabled = true; pv.textContent = '만드는 중…';
      try {
        const res = await call('admin.reportPreview', { ym: r.ym });
        $('rep-preview-wrap').innerHTML = '<a class="btn sm ghost" href="' + esc(res.url) + '" target="_blank" rel="noopener">미리보기 파일 열기 ↗</a>'
          + (res.pdf ? ' <a class="btn sm ghost" href="' + esc(res.pdf) + '" target="_blank" rel="noopener">PDF로 보기</a>' : '');
        toast('미리보기 파일을 만들었습니다. 확정본이 아니며 잠기지 않습니다.', 'ok');
      } catch (e) { toast(e.message, 'err'); pv.disabled = false; pv.textContent = '미리보기 파일 만들기'; }
    };
  }
  /* ───── 정정 요청(직원 요청 승인·반려, 관리자 수정 기록)·직원 확인 현황 ───── */
  let fixesData = null;
  async function loadFixes() {
    const el = $('m-table'), seq = ++monthSeq;
    monthLoading = '';
    $('m-sum').hidden = true;
    el.innerHTML = '<div class="empty">불러오는 중…</div>';
    try { const r = await call('admin.fixes', { ym: $('m-ym').value }); if (seq !== monthSeq) return; fixesData = r; renderFixes(); }
    catch (e) { if (seq === monthSeq) el.innerHTML = '<div class="notice err">' + esc(e.message) + '</div>'; }
  }
  const FIX_CLS = { '대기': 'pending', '승인': 'done', '반려': 'missing', '관리자 수정': 'manual', '시간 조정': 'manual' };
  function renderFixes() {
    const r = fixesData, el = $('m-table');
    const emp = $('m-emp').value;
    const list = r.fixes.filter(x => !emp || x.empId === emp).sort((a, b) => (a.state === '대기' ? 0 : 1) - (b.state === '대기' ? 0 : 1) || a.date.localeCompare(b.date));
    const ok = r.people.filter(p => p.confirmedAt);
    let h = '<div class="rep-status"><span>직원 확인 <b>' + ok.length + '/' + r.people.length + '</b>명 · 처리할 요청 <b class="' + (r.pending ? 'bad' : '') + '">' + r.pending + '</b>건 · 확인 마감 ' + esc(r.deadline) + (r.locked ? ' · <b>확정된 달</b>(처리하려면 보고서에서 확정 해제)' : '') + '</span></div>'
      + '<div class="fix-people">' + r.people.map(p => { const ch = (p.changed || []).length;
        return '<span class="' + (ch ? 'chg' : p.confirmedAt ? 'ok' : '') + '" title="' + esc(p.confirmedAt ? '처음 확인 ' + p.confirmedAt + (p.againAt ? ' · 다시 확인 ' + p.againAt : '') + (ch ? ' · 그 뒤 바뀐 날 ' + p.changed.map(d => dayLabel(d)).join(', ') : '') : '아직 확인 안 함') + '">' + (p.confirmedAt ? '✓ ' : '') + esc(p.name) + (ch ? ' · 확인 후 변경 ' + ch + '일' : p.againAt ? ' · 재확인' : '') + '</span>'; }).join('') + '</div>';
    if (!list.length) { el.innerHTML = h + '<div class="empty">정정 요청이 없습니다.</div>'; return; }
    h += '<div class="fix-list">' + list.map(x => {
      const d = x.date.slice(5).replace('-', '/');
      const pair = (a, b) => (a ? '<span class="from">' + esc(a) + '</span>' : '<span class="none">없음</span>') + ' → <b>' + esc(b) + '</b>';
      const adj = x.state === '시간 조정', what = !x.toIn && !x.toOut ? '기록 삭제 (출근 ' + esc(x.fromIn || '없음') + ' · 퇴근 ' + esc(x.fromOut || '없음') + ')' : [x.toIn ? (adj ? '인정 출근 ' : '출근 ') + pair(x.fromIn, x.toIn) : '', x.toOut ? (adj ? '퇴근 예정 ' : '퇴근 ') + pair(x.fromOut, x.toOut) : ''].filter(Boolean).join('<br>');
      const act = x.state === '대기' && !r.locked
        ? '<div class="fix-act"><input type="time" data-in="' + esc(x.id) + '" value="' + esc(x.toIn) + '"' + (x.toIn ? '' : ' disabled title="출근은 요청하지 않음"') + '>'
          + '<input type="time" data-out="' + esc(x.id) + '" value="' + esc(x.toOut === '24:00' ? '00:00' : x.toOut) + '"' + (x.toOut ? ' title="자정 퇴근은 00:00(24:00으로 반영)"' : ' disabled title="퇴근은 요청하지 않음"') + '>'
          + '<button class="btn sm" data-approve="' + esc(x.id) + '">승인</button><button class="btn sm ghost" data-reject="' + esc(x.id) + '">반려</button></div>'
        : '<div class="fix-done">' + esc(x.doneAt ? x.doneAt.slice(5, 16) : '') + (x.memo ? ' · ' + esc(x.memo) : '') + (x.state === '승인' && (x.finalIn !== x.toIn || x.finalOut !== x.toOut) ? ' · 반영 ' + esc([x.finalIn, x.finalOut].filter(Boolean).join('/')) : '') + '</div>';
      return '<div class="fix-item"><div class="fix-head"><b>' + esc(x.name) + '</b> ' + d + ' <span class="badge ' + (FIX_CLS[x.state] || '') + '">' + esc(x.state) + '</span></div>'
        + '<div class="fix-what">' + what + '</div><div class="fix-reason">' + esc(x.reason || '') + '</div>' + act + '</div>';
    }).join('') + '</div><p class="muted rep-note">시각을 고친 뒤 [승인]하면 고친 시각으로 반영됩니다. 승인·관리자 수정은 최종본의 \'정정 내역\' 시트에 남습니다.</p>';
    el.innerHTML = h;
  }
  $('m-table').addEventListener('click', async e => {
    const ap = e.target.closest('[data-approve]'), rj = e.target.closest('[data-reject]');
    if (!ap && !rj) return;
    const id = (ap || rj).dataset.approve || (ap || rj).dataset.reject;
    try {
      if (ap) {
        const iv = document.querySelector('[data-in="' + id + '"]'), ov = document.querySelector('[data-out="' + id + '"]');
        const p = { id: id, decision: 'approve' };
        if (iv && !iv.disabled) p.in = iv.value;
        if (ov && !ov.disabled) p.out = ov.value;
        const r = await call('admin.fixDecide', p);
        setFixBadge(-1);
        toast(r.kept ? '승인했습니다. 인정 시각은 전에 조정한 값(' + r.kept + ')을 그대로 두었습니다. 다르면 일별 현황에서 [시간 조정]해 주세요.' : '승인하고 기록에 반영했습니다.', 'ok');
      } else {
        const memo = prompt('반려 사유를 적어 주세요. (직원 앱에 보입니다)');
        if (memo === null) return;
        if (!memo.trim()) return toast('반려 사유를 적어야 합니다.', 'err');
        await call('admin.fixDecide', { id: id, decision: 'reject', memo: memo.trim() });
        setFixBadge(-1);
        toast('반려했습니다.', 'ok');
      }
      report = null; monthStale = true;
      loadFixes(); loadTodo();
    } catch (err) { toast(err.message, 'err'); }
  });

  // 칸을 누르면 그날 일별 현황으로
  $('m-table').addEventListener('click', e => {
    const g = e.target.closest('[data-go-date]');
    if (g) { goPerson(g.dataset.goDate, g.dataset.goEmp); return; }
    if (e.target.closest('[data-go-fixes]')) { $('m-view').value = 'fixes'; renderMonth(); return; }
    const td = e.target.closest('.rep-grid td[data-date]');
    if (!td || td.classList.contains('future')) return;
    $('d-date').value = td.dataset.date;
    document.querySelector('.tabs button[data-tab="day"]').click();
    loadDay();
  });
  $('m-table').addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.rep-grid td[tabindex]')) { e.preventDefault(); e.target.click(); } });
  async function confirmReport(force) {
    if (!report) return;
    const ym = report.ym;
    if (!force && !confirm(ym + ' 근무기록보고서를 확정할까요?\n확정하면 그달 기록은 확정을 해제하기 전까지 고칠 수 없습니다.')) return;
    const btn = $('rep-confirm');
    if (btn) { btn.disabled = true; btn.textContent = '보고서 파일 만드는 중…'; }
    try {
      const r = await call('admin.reportConfirm', { ym: ym, force: !!force });
      if (r.needForce) {
        if (btn) { btn.disabled = false; btn.textContent = '확정하고 보고서 파일 만들기'; }
        const why = [r.needFix ? '빈칸(기록 없음) ' + r.needFix + '건' : '', r.pending ? '처리 안 한 정정 요청 ' + r.pending + '건' : '',
          (r.unconfirmed || []).length ? '이상 없음 확인 안 한 직원 ' + r.unconfirmed.length + '명(' + r.unconfirmed.join(', ') + ')' : ''].filter(Boolean);
        if (confirm('아직 남은 것이 있습니다.\n- ' + why.join('\n- ') + '\n\n그대로 확정할까요? (취소하면 먼저 정리할 수 있습니다)')) return confirmReport(true);
        return;
      }
      toast('확정했습니다: ' + r.name + (r.inFolder ? '' : ' (드라이브 권한 승인 전이라 내 드라이브 맨 위에 만들었습니다)'), 'ok');
      loadReport();
    } catch (e) { toast(e.message, 'err'); loadReport(); }
  }
  async function unlockReport() {
    const reason = prompt('확정 해제 사유를 적어 주세요. (예: 1/5 퇴근 시각 정정)');
    if (reason === null) return;
    if (!reason.trim()) return toast('사유를 적어야 해제할 수 있습니다.', 'err');
    try {
      await call('admin.reportUnlock', { ym: report.ym, reason: reason.trim() });
      toast('확정을 해제했습니다. 고친 뒤 다시 확정해 주세요.', 'ok');
      loadReport();
    } catch (e) { toast(e.message, 'err'); }
  }

  $('m-csv').onclick = () => {
    const ym = monthFor; // 파일 이름도 고른 달이 아니라 받은 기록의 달로
    if (!ym || ym !== $('m-ym').value) return toast('기록을 불러오는 중입니다. 잠시 뒤 다시 눌러 주세요.', 'err');
    if (!monthRows.length && !monthIssues.length) return toast('내려받을 기록이 없습니다.', 'err');
    // 엑셀에서 =,+,-,@ 로 시작하는 값이 수식으로 실행되지 않도록 앞에 ' 를 붙임
    const q = v => { let t = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };
    const empName = () => { const o = $('m-emp').selectedOptions[0]; return $('m-emp').value && o ? '_' + o.textContent : ''; };
    if ($('m-view').value === 'issues') {
      const rows = shownIssues();
      if (!rows.length) return toast('이상 항목이 없습니다.', 'err');
      const lines = [['날짜', '이름', '직원ID', '구분', '내용'].map(q).join(',')].concat(rows.map(x => [x.date, x.name, x.empId, x.kind, x.text].map(q).join(',')));
      return downloadCsv(lines, '출퇴근이상_' + ym + empName() + '.csv');
    }
    const rows = shownMonthRows(), who = empName();
    const lines = [['날짜', '이름', '직원ID', '출근', '퇴근', '퇴근구분', '인정출근', '퇴근예정', '스캔시각', '구분', '메모'].map(q).join(',')]
      .concat(rows.map(x => [x.date, x.name, x.empId, x.inAt || '', outOf(x), x.outKind || '', x.slot, x.off, x.scanAt, kindOf(x), x.memo].map(q).join(',')));
    downloadCsv(lines, '출퇴근기록_' + ym + who + '.csv');
  };
  function downloadCsv(lines, name) {
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  window.Poten.configBanner();
  if (key) login(key); else $('v-login').hidden = false;
})();
