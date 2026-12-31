/* 공기계(출퇴근 체크기): 근무일 07:30~21:00(OUT_END) 카메라로 개인 QR을 읽어 출근·퇴근을 기록.
 * 출근/퇴근은 서버가 그날 기록으로 정하고, 필요하면 공기계에서 [출근]/[퇴근] 선택·이른 퇴근 확인을 받음.
 * 대상자가 모두 퇴근을 찍었거나 남은 사람이 휴가 일정이면 21:00 전이라도 카메라·화면 켜 둠을 끔 */
(function () {
  const { api, apiSigned, keyStore, Clock, esc, boardHtml, toast, toMin, pad } = window.Poten;
  const LS = 'potenKiosk.v1';
  const $ = id => document.getElementById(id);

  let kiosk = load();
  let day = null;
  let active = false;
  let camRun = 0;
  let stream = null;
  let detector = null;
  let busy = false;
  let last = { text: '', at: 0 };
  let pend = null;          // 첫 번째로 읽은 QR(바뀐 QR을 하나 더 읽어야 전송)
  const cool = {};          // 방금 처리한 휴대폰은 잠시 무시
  let audioCtx = null;
  let wakeLock = null;
  let statusTimer = null;
  let lastLocalState = '';
  let lastError = '';
  const mono = () => performance.now(); // 기기 시계를 바꿔도 영향 없는 경과 시간(대기·쿨다운 판단). 읽은 시각(at)은 서버에 맞춘 Clock
  let lastActive = mono(); // 마지막으로 QR을 읽거나 화면을 누른 때
  const IDLE_MS = 3 * 60000;   // 이만큼 아무 일이 없으면 화면을 어둡게(잔상 방지). 카메라는 계속 QR을 찾음
  const NEAR_MS = 60000;       // 움직임만 보고 밝아졌으면(지나가던 사람일 수 있음) 이만큼 뒤 다시 어둡게. 휴대폰을 꺼내 앱을 여는 시간은 되어야 함
  const DIM_MSG = '가까이 오면 화면이 밝아집니다 · 안 되면 화면을 눌러 주세요';
  /* 하루 종일 켜져 있으므로 어두운 화면일 때는 기기 부담을 줄임: QR 찾기를 0.5초마다로, 가려진 영상은 그리지 않음(kiosk.html).
   * 카메라 속도(frameRate)는 건드리지 말 것. 공기계에서 측정(2026-12-17): 바꿀 때마다 카메라가 다시 시작돼 1~1.6초 멈춤,
   * 15를 요청하면 실제 7장(QR이 번질 수 있음), 20은 부담이 줄지 않음 */
  const LOOP_MS = 160, DIM_LOOP_MS = 300, DIM_QR_MS = 500;
  let lastDetect = 0;
  const dimmed = () => document.body.classList.contains('k-dim');
  let scene = null, sceneCv = null; // 어두운 화면일 때 카메라 앞 모습(움직임 판단)
  /* 통신 끊김 대비: 보내지 못한 스캔을 저장해 두었다가 10초마다 다시 보냄.
   * 서버는 QR을 읽은 시각으로 기록하고, 읽은 뒤 10분(QR_SEND_MS)까지 받아 줌 → 여유를 두고 9분 지나면 출퇴근으로는 못 보내고,
   * '보내지 못한 스캔'(missed)으로 옮겨 연결되면 누가 언제 찍었는지 관리자에게 알림(kiosk.missed) */
  const QK = 'potenKioskQueue.v1';
  const SCAN_KEEP_MS = 9 * 60000;
  const CONFIRM_KEEP_MS = 110000; // 출근/퇴근 선택 확인 토큰은 서버에서 120초
  const MK = 'potenKioskMissed.v1';
  let queue = loadList(QK), missed = loadList(MK);
  let flushing = false;

  function load() { try { return JSON.parse(localStorage.getItem(LS) || 'null'); } catch (e) { return null; } }
  /* ───── 공기계 키 ─────
   * 꺼낼 수 없는 키로 요청마다 서명(서버 verifyKiosk_). 키가 이 태블릿 밖으로 복사되지 않아 집에서 스캔을 보낼 수 없음.
   * 예전 방식(토큰을 글자 그대로 저장)으로 등록된 공기계는 화면을 열 때 한 번 새 키로 바꾸고(kiosk.rekey) 옛 토큰은 지움 */
  const keys = keyStore('potenKioskKeys');
  let kkey = null;
  let plain = false; // 이 브라우저에 키를 저장할 수 없거나 서버가 아직 예전 버전: 이번에는 토큰 그대로
  let keyLoading = null;
  function saveKiosk() { localStorage.setItem(LS, JSON.stringify(kiosk)); }
  function ensureKey() { return kkey || plain ? Promise.resolve() : keyLoading || (keyLoading = loadKey().finally(() => { keyLoading = null; })); }
  async function loadKey() {
    const id = kiosk.kioskId;
    if (!kiosk.kioskToken) {
      let k;
      try { k = await keys.get(id); } // 일시적인 저장소 오류는 통신 끊김처럼: 스캔을 버리지 않고 다시 시도
      catch (e) { const n = new Error('공기계 키를 읽지 못했습니다. 잠시 후 다시 시도합니다.'); n.network = true; throw n; }
      if (!k) throw new Error('등록되지 않은 공기계입니다. 저장된 키가 지워졌으니 관리자 키로 다시 등록해 주세요.');
      kkey = k;
      return;
    }
    const done = k => { kkey = k; delete kiosk.kioskToken; saveKiosk(); };
    let k, secret;
    try {
      // 지난번에 키를 바꾸다 응답을 못 받았으면 서버에는 이미 바뀌어 있을 수 있음 → 저장해 둔 키부터 확인
      const prev = await keys.get(id);
      if (prev) {
        try { await apiSigned('kiosk.status', () => signed('kiosk.status', {}, prev)); return done(prev); }
        catch (e) { if (!/등록되지 않은 공기계|공기계 인증/.test(e.message)) { e.network = true; throw e; } } // 아직 안 바뀜 → 아래에서 바꿈
      }
      secret = keys.newSecret();
      k = await keys.importKey(secret);
      await keys.only(id, k);
      if (!(await keys.get(id))) throw new Error('키 저장 확인 실패');
    } catch (e) {
      if (e.network) throw e;
      plain = true; return;
    }
    try { await api('kiosk.rekey', { kioskId: id, kioskToken: kiosk.kioskToken, secret: secret }, 30000); }
    catch (e) {
      if (e.network || /등록되지 않은 공기계/.test(e.message)) throw e;
      plain = true; return; // 서버가 바꾸지 않음 → 이번에는 토큰 그대로, 다음에 열 때 다시
    }
    done(k);
  }
  /** 서명에 넣는 요청 내용(서버 kioskSubject_와 같아야 함) */
  function subjectOf(action, d) {
    if (action === 'scan') return d.frames.map(f => f.text + '@' + f.at).join('|') + (d.unsynced ? '|u' : '');
    if (action === 'scan.confirm') return (d.token || '') + '.' + (d.choice || '');
    if (action === 'kiosk.missed') return d.items.map(x => x.dev + '@' + x.at).join('|');
    return '';
  }
  async function signed(action, data, k) {
    const ts = Clock.now();
    const sig = (await keys.sign(k, 'kiosk.' + action + '.' + kiosk.kioskId + '.' + subjectOf(action, data) + '.' + ts)).slice(0, 32);
    return Object.assign({}, data, { kioskId: kiosk.kioskId, kioskTs: ts, kioskSig: sig });
  }
  /** 공기계 요청(scan·scan.confirm·kiosk.*) */
  async function kapi(action, data, timeoutMs) {
    await ensureKey();
    if (!kkey) return api(action, Object.assign({}, data, { kioskId: kiosk.kioskId, kioskToken: kiosk.kioskToken }), timeoutMs);
    return apiSigned(action, () => signed(action, data || {}, kkey), timeoutMs);
  }
  function loadList(key) { try { const q = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(q) ? q : []; } catch (e) { return []; } }
  /** 저장하고 다시 읽어 확인. 저장 공간이 없거나 막혀 있으면 false(화면에 '저장했습니다'라고 하지 않게) */
  function store(key, list) {
    try { const s = JSON.stringify(list); localStorage.setItem(key, s); return localStorage.getItem(key) === s; } catch (e) { return false; }
  }
  function saveQueue() { const ok = store(QK, queue); showQueue(); return ok; }
  /** 화면 아래 안내: 보내기를 기다리는 건수와 가장 오래된 것이 몇 분 됐는지, 관리자에게 알릴 건수 */
  function showQueue() {
    const el = $('k-queue');
    if (!el) return;
    el.hidden = !queue.length && !missed.length;
    const old = queue.length ? Math.max(0, Math.floor((Clock.now() - Math.min.apply(null, queue.map(x => x.at))) / 60000)) : 0;
    el.textContent = [queue.length ? '전송 대기 ' + queue.length + '건' + (old >= 1 ? '(가장 오래된 것 ' + old + '분 전)' : '') + ' · 연결되면 자동으로 보냅니다' : '',
      missed.length ? '보내지 못한 기록 ' + missed.length + '건 · 연결되면 관리자에게 알립니다' : ''].filter(Boolean).join(' / ');
  }
  /** 보내기 목록에 넣음 → 태블릿에 저장됐으면 true. 저장하지 못해도 화면이 켜져 있는 동안은 계속 보냄 */
  function enqueue(item) { queue.push(item); const ok = saveQueue(); flushSoon(); return ok; }
  /** 끝내 출퇴근으로 기록하지 못한 스캔 → 관리자에게 알릴 목록으로(QR 유효시간은 늘리지 않음) */
  function addMissed(dev, at, why) {
    if (!dev || missed.some(x => x.dev === dev && x.at === at)) return;
    missed = missed.concat({ dev: dev, at: at, why: why }).slice(-30);
    store(MK, missed); showQueue(); flushSoon();
  }
  const devOf = it => it.dev || (it.frames ? it.frames[1].text.split('.')[1] : '');
  async function sendMissed() {
    if (!missed.length) return;
    const items = missed.slice();
    await kapi('kiosk.missed', { items: items }, 30000);
    missed = missed.filter(x => !items.some(y => y.dev === x.dev && y.at === x.at));
    store(MK, missed); showQueue();
  }
  /** 바로 기록하지 못했을 때 화면: 태블릿에 저장됨(주황, 전송 대기) / 저장도 못 함(빨강) */
  function showPending(saved, hm) {
    if (saved) {
      showResult('hold', '<div class="big">전송 대기 중</div>' + (hm ? '<div class="sub">' + esc(hm) + ' 스캔 저장</div>' : '') + '<div class="msg">지금 서버와 연결되지 않아 태블릿에 저장했습니다.<br>연결되면 찍은 시각으로 자동으로 보냅니다.<br>잠시 뒤 출근 앱에서 기록을 확인해 주세요.</div>', 5000);
      beep('hold');
    } else {
      showResult('err', '<div class="big">저장하지 못했습니다</div>' + (hm ? '<div class="sub">' + esc(hm) + '</div>' : '') + '<div class="msg">서버와 연결되지 않고 태블릿에도 저장되지 않았습니다.<br><b>지금 시각을 관리자에게 알려 주세요.</b></div>', 6000);
      beep(false);
    }
  }
  let flushTimer = null;
  function flushSoon() { clearTimeout(flushTimer); flushTimer = setTimeout(flushQueue, queue.length ? 10000 : 30000); }
  /** 저장해 둔 스캔·확인을 차례로 다시 보냄. 아직 통신이 안 되면 그대로 두고 10초 뒤 다시 */
  async function flushQueue() {
    clearTimeout(flushTimer);
    if (flushing || !kiosk) return;
    flushing = true;
    showQueue();
    try {
      while (queue.length) {
        const it = queue[0];
        const keep = it.type === 'confirm' ? CONFIRM_KEEP_MS : SCAN_KEEP_MS;
        if (Clock.now() - it.at > keep) {
          addMissed(devOf(it), it.scanAt || it.at, it.type === 'confirm' ? 'choice' : 'expired');
          queue.shift(); saveQueue();
          toast('통신이 오래 끊겨 기록 1건을 보내지 못했습니다. 연결되면 관리자에게 알립니다.', 'err');
          continue;
        }
        let r;
        try {
          r = it.type === 'confirm'
            ? await kapi('scan.confirm', { token: it.token, choice: it.choice }, 30000)
            : await kapi('scan', scanBody(it.frames, it.unsynced), 30000);
        } catch (e) {
          if (e.network || e.retry) break; // 아직 끊김·서버가 잠깐 바쁨 → 버리지 않고 나중에
          queue.shift(); saveQueue();
          // 앞서 보낸 요청이 실제로는 서버에 도착했던 경우: 이미 기록됨
          if (/이미 사용한 QR|이미 처리했습니다/.test(e.message)) continue;
          addMissed(devOf(it), it.scanAt || it.at, 'refused');
          toast('늦게 보낸 기록이 처리되지 않았습니다: ' + e.message, 'err');
          continue;
        }
        queue.shift(); saveQueue();
        delayedResult(r, it);
      }
      if (!queue.length) await sendMissed();
    } catch (e) { /* 아직 못 보냄: 10초 뒤 다시 */
    } finally {
      flushing = false;
      if (queue.length || missed.length) flushSoon();
    }
  }
  /** 늦게 보낸 결과: 본인은 이미 떠났을 수 있으므로 큰 화면 대신 알림으로 */
  function delayedResult(r, it) {
    const dev = devOf(it), at = it.scanAt || it.at;
    if (r.day) { day = r.day; renderBoard(); }
    if (r.action === 'choose') {
      // 고를 사람이 없으므로 서버 기본값(휴가 없는 날 17시 전 출근, 아니면 퇴근)으로
      enqueue({ type: 'confirm', token: r.token, choice: '', at: Clock.now(), dev: dev, scanAt: at });
      return;
    }
    if (r.action === 'ignoreIn' && r.inAt && toMin(r.inAt) > toMin(Clock.hm(at))) addMissed(dev, at, 'refused'); // 더 이른 출근이 늦게 도착: 관리자가 확인
    if (r.action === 'confirmEarly') { addMissed(dev, at, 'early'); toast(r.name + ' 님의 이른 퇴근(' + r.earlyMin + '분)은 확인을 받지 못해 기록하지 않았습니다.', 'err'); return; }
    const what = r.action === 'in' || r.action === 'late' ? '출근 ' + r.inAt + (r.action === 'late' || r.lateMin > 0 ? '(지각)' : '')
      : r.action === 'out' || r.action === 'outChange' ? '퇴근 ' + r.outAt
      : r.action === 'ignoreIn' ? '이미 출근(' + r.inAt + ')' : r.action === 'ignoreOut' ? '이미 퇴근(' + r.outAt + ')' : '처리됨';
    toast('늦게 보낸 기록: ' + r.name + ' ' + what);
    if (day && day.allDone && (r.action === 'in' || r.action === 'late')) kapi('kiosk.dispatch', {}, 60000).catch(() => {});
  }
  window.addEventListener('online', () => { if (queue.length || missed.length) flushQueue(); });

  /* ───── 기기 시계 확인 ─────
   * 서버와 시각을 맞춘 뒤 태블릿 시계가 바뀌면(설정에서 변경, 잠들었다 깸) 읽은 시각을 믿을 수 없음 → 서버와 다시 맞춘 뒤에 QR을 받음.
   * 다시 맞추지 못하면(통신 끊김) 받기는 하되 '시각 미확인'으로 보내 서버가 기록 메모·스캔로그에 남김 */
  let resyncing = null, unverified = false;
  function clockOk() {
    if (!Clock.jumped()) { unverified = false; return true; }
    if (unverified) return true;
    if (!resyncing) {
      resyncing = kapi('kiosk.status', {}, 15000)
        .then(r => { if (r.day) { day = r.day; renderBoard(); } })
        .catch(e => { if (e.network) unverified = true; })
        .finally(() => { resyncing = null; });
    }
    return false;
  }
  function scanBody(frames, unsynced) { return unsynced ? { frames: frames, unsynced: true } : { frames: frames }; }

  /* ───── 등록 ───── */
  $('s-btn').onclick = async () => {
    const key = $('s-key').value.trim();
    if (!key) return toast('관리자 키를 입력해 주세요.', 'err');
    const btn = $('s-btn');
    btn.disabled = true; btn.textContent = '등록 중…';
    try {
      const secret = keys.newSecret();
      const k = await keys.importKey(secret);
      try { await keys.only('pending', k); if (!(await keys.get('pending'))) throw new Error(); }
      catch (e) { throw new Error('이 브라우저는 공기계 키를 저장할 수 없습니다. 크롬에서 열어 주세요(비공개 모드 안 됨).'); }
      const r = await api('admin.registerKiosk', { adminKey: key, label: $('s-label').value.trim(), ua: navigator.userAgent, secret: secret });
      await keys.only(r.kioskId, k);
      kkey = k; plain = false;
      kiosk = { kioskId: r.kioskId, label: $('s-label').value.trim() || '출근 체크기' }; // 키 글자는 저장하지 않음
      saveKiosk();
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
      start();
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      btn.disabled = false; btn.textContent = '등록하기';
    }
  };

  /* ───── 운영 ───── */
  function start() {
    $('v-setup').hidden = true;
    $('v-run').hidden = false;
    $('k-title').textContent = kiosk.label || '출근 체크기';
    tick();
    loadStatus();
    setInterval(tick, 1000);
    showQueue();
    if (queue.length || missed.length) flushQueue();
  }

  async function loadStatus() {
    clearTimeout(statusTimer);
    try {
      const r = await kapi('kiosk.status', {});
      day = r.day;
      lastError = '';
    } catch (e) {
      if (/등록되지 않은 공기계/.test(e.message)) {
        forgetKiosk();
        alertReset(e.message);
        return;
      }
      lastError = e.message;
    }
    apply();
    // 체크 시간에는 1분, 그 밖에는 5분마다(체크 시작은 tick이 시계로 알아채 바로 불러옴)
    statusTimer = setTimeout(loadStatus, !day ? 15000 : localState() === 'open' ? 60000 : 300000);
  }

  /** 출퇴근 스캔 시간(07:30~OUT_END). 시험 모드(TEST_IGNORE_WINDOW)는 서버가 알려 준 값 */
  function localState() {
    if (!day || !day.scanDay) return 'none';
    if (day.test) return day.kioskOpen ? 'open' : day.windowState;
    const now = Clock.minutes();
    return now < toMin(day.kioskFrom || day.scanStart) ? 'before' : now > toMin(day.kioskTo || day.outEnd || '21:00') ? 'after' : 'open';
  }

  function apply() {
    const st = localState();
    lastLocalState = st;
    const on = !!day && st === 'open' && !day.outAllDone;
    setActive(on);
    renderBoard();
    if (!on) renderStandby(st);
  }

  function renderBoard() {
    const el = $('k-board');
    if (day && day.scanDay && localState() === 'open') { el.hidden = false; el.innerHTML = boardHtml(day); } // 체크 시간 밖에는 시계만(잔상 방지)
    else el.hidden = true;
  }

  function renderStandby(st) {
    let msg = '';
    if (lastError && !day) msg = '서버에 연결하지 못했습니다.<br>' + esc(lastError);
    else if (!day) msg = '불러오는 중…';
    else if (!day.scanDay) msg = esc(day.reason || '오늘은 탄력근무 출근 체크가 없습니다.') + '<br>체크일이 되면 자동으로 켜집니다.';
    else if (day.outAllDone) msg = '오늘 출퇴근 체크가 모두 끝났습니다.<br>수고하셨습니다.';
    else if (st === 'before') msg = (day.night && !day.morning ? '오늘은 15시 근무일입니다.<br>' : '') + esc(day.kioskFrom || day.scanStart) + '에 출퇴근 체크가 시작됩니다.';
    else if (st === 'after') msg = '오늘 출퇴근 체크 시간이 끝났습니다.<br>빠진 기록은 출근 앱에서 정정 요청해 주세요.';
    if (lastError && day) msg += '<br><small>' + esc(lastError) + '</small>';
    $('sb-msg').innerHTML = msg;
  }

  function tick() {
    const hm = Clock.hm();
    $('k-clock').textContent = hm;
    $('sb-clock').textContent = hm;
    if (day) clockOk(); // 시계가 바뀌었으면 사람이 찍기 전에 미리 서버와 다시 맞춤
    const p = Clock.seoulParts();
    if (p.ss === 0) { // 화면 잔상 방지: 대기 화면 시계를 조금씩 이동
      $('sb-clock').style.transform = 'translate(' + (Math.random() * 40 - 20) + 'px,' + (Math.random() * 30 - 15) + 'px)';
      $('k-dimmsg').style.transform = 'translate(' + (Math.random() * 200 - 100) + 'px,' + (Math.random() * 300 - 150) + 'px)';
    }
    if (!document.body.classList.contains('k-dim') && mono() - lastActive > IDLE_MS && $('k-result').hidden) {
      $('k-dimmsg').textContent = active ? DIM_MSG : '화면을 누르면 밝아집니다';
      document.body.classList.add('k-dim');
      scene = { from: mono() + 3000, at: 0, base: null, hits: 0 }; // 화면이 어두워지며 카메라 밝기가 바뀌므로 3초 뒤부터 살핌
    }
    // 날짜가 바뀌면 전날 현황을 지우고 다시 불러옴(시험 모드는 TEST_DATE라 오늘과 다른 게 정상)
    if (day && !day.test && day.date !== p.y + '-' + pad(p.m) + '-' + pad(p.d)) { day = null; apply(); loadStatus(); }
    if (day && !day.test && localState() !== lastLocalState) { lastLocalState = localState(); loadStatus(); }
    if (active && day) {
      const nowM = Clock.minutes(), inLeft = toMin(day.scanEnd) - nowM;
      const ppl = day.people || [], arrived = ppl.filter(x => x.arrived).length, out = ppl.filter(x => x.out).length;
      const nightNow = day.night && (!day.morning || nowM >= toMin(day.nightScanStart));
      const nLeft = nightNow ? toMin(day.nightStart) - nowM : -1;
      $('k-left').textContent = nightNow
        ? (nLeft >= 0 ? '15시 근무 출근 ' + day.nightStart + '까지' + (nLeft <= 30 ? ' (' + nLeft + '분 남음)' : '') + ' · 아직 ' + day.nightRemaining + '명'
          : day.morning ? '퇴근 ' + out + '명 · 주간은 퇴근 QR · 15시 근무는 24:00 자동 · ' + (day.kioskTo || '') + '까지'
          : '15시 근무 퇴근 24:00은 찍지 않아도 됩니다 · ' + (day.kioskTo || '') + '까지')
        : (inLeft >= 0 ? '출근 ' + day.scanEnd + '까지' + (inLeft <= 30 ? ' (' + inLeft + '분 남음)' : '') + ' · 아직 ' + day.remaining + '명'
          : '출근 ' + arrived + '명 · 퇴근 ' + out + '명 · ' + (day.kioskTo || day.outEnd || '21:00') + '까지');
    }
    // 화면 켜 둠은 실제 출퇴근 시간(07:30~OUT_END)에만, 모두 퇴근했으면 풀어 기기 설정(10분) 뒤 꺼지게.
    // 시험 모드(TEST_IGNORE_WINDOW=Y)여도 실제 시각으로 판단(퇴근 뒤 밤새 켜져 배터리가 방전된 적 있음 2026-12-07)
    const nowMin = Clock.minutes();
    const keepOn = !!(day && day.scanDay && !day.outAllDone && nowMin >= toMin(day.kioskFrom || day.scanStart) && nowMin <= toMin(day.kioskTo || day.outEnd || '21:00'));
    if (keepOn && !wakeLock && !document.hidden) requestWakeLock();
    else if (!keepOn && wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  }

  /* ───── 카메라 ───── */
  async function setActive(on) {
    $('k-active').hidden = !on;
    $('k-standby').hidden = on;
    // 어두운 화면 중에 카메라가 켜지거나 꺼지면(마감·전원 체크) 안내 문구도 맞게 바꿈
    $('k-dimmsg').textContent = on ? DIM_MSG : '화면을 누르면 밝아집니다';
    if (on && !active) await startCamera();
    else if (!on && active) stopCamera();
  }

  async function startCamera() {
    active = true;
    const run = ++camRun; // 준비하는 동안 꺼졌는지(또는 다시 켜졌는지) 구분
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      if (run !== camRun) { s.getTracks().forEach(t => t.stop()); return; }
      stream = s;
      const v = $('video');
      v.srcObject = stream;
      await v.play();
      if (!detector && 'BarcodeDetector' in window) {
        try {
          const f = await window.BarcodeDetector.getSupportedFormats();
          if (f.indexOf('qr_code') >= 0) detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        } catch (e) { detector = null; }
      }
      scanLoop(run);
    } catch (e) {
      if (run !== camRun) return;
      stopCamera();
      $('k-active').hidden = true;
      $('k-standby').hidden = false;
      $('sb-msg').innerHTML = '카메라를 켤 수 없습니다.<br>브라우저 카메라 권한을 허용해 주세요.<br><small>' + esc(e.message) + '</small>';
      setTimeout(loadStatus, 15000);
    }
  }

  function stopCamera() {
    active = false;
    camRun++;
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null;
    $('video').srcObject = null;
  }

  async function scanLoop(run) {
    if (run !== camRun) return;
    const v = $('video');
    if (!busy && v.readyState >= 2) {
      let text = null;
      const at = Clock.now(); // 이 화면을 읽은 시각
      try {
        const look = !dimmed() || mono() - lastDetect >= DIM_QR_MS; // 어두울 때는 QR을 덜 자주 찾음(움직임은 매번 살핌)
        if (look) lastDetect = mono();
        if (look && detector) {
          const codes = await detector.detect(v);
          const same = pend && codes.find(c => c.rawValue.indexOf('PT3.' + pend.dev + '.') === 0);
          if (codes.length) text = (same || codes[0]).rawValue;
        } else if (look && window.jsQR) {
          const c = $('canvas');
          const scale = Math.min(1, 640 / (v.videoWidth || 640));
          c.width = Math.round(v.videoWidth * scale);
          c.height = Math.round(v.videoHeight * scale);
          const ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(v, 0, 0, c.width, c.height);
          const img = ctx.getImageData(0, 0, c.width, c.height);
          const r = window.jsQR(img.data, c.width, c.height, { inversionAttempts: 'dontInvert' });
          if (r) text = r.data;
        }
      } catch (e) { /* 프레임 오류는 무시하고 다음 프레임 */ }
      if (text) await handle(text, at);
      else if (dimmed()) lookAround(v);
      else if (pend && mono() - pend.seen > 2500) hold(null);
    }
    setTimeout(scanLoop, dimmed() ? DIM_LOOP_MS : LOOP_MS, run);
  }

  /** 첫 QR을 읽으면 화면에 '그대로 들고 계세요' 표시 */
  function hold(p) {
    pend = p;
    $('k-active').classList.toggle('k-active-hold', !!p);
    // QR이 2초마다 바뀌어 서로 다른 QR 2개를 읽어야 함 → 첫 QR을 읽으면 ● ○ 로 진행 표시
    $('k-guide').innerHTML = p ? '<span class="k-dots" aria-hidden="true"><i class="on"></i><i></i></span>1/2 확인 · 1~2초만 그대로 들고 계세요' : '출근·퇴근 QR을 네모 칸에 비춰 주세요';
  }

  function wake() { lastActive = mono(); document.body.classList.remove('k-dim'); }

  /** 어두운 화면: 카메라 앞에 사람·휴대폰이 나타나면 QR을 읽기 전에 먼저 밝힘(어두우면 미리보기가 안 보여 QR을 맞춰 댈 수 없음).
   *  화면을 32×18칸 밝기로 줄여 평소 모습과 비교, 10% 넘는 칸이 두 번 이어서 달라지면 밝힘. 전체 밝기 변화(조명·자동 노출)는 뺌. 영상은 저장하거나 보내지 않음 */
  function lookAround(v) {
    const now = mono();
    if (!scene || now < scene.from || now - scene.at < 250) return;
    scene.at = now;
    let cells;
    try {
      const W = 160, H = 90, S = 5;
      if (!sceneCv) { sceneCv = document.createElement('canvas'); sceneCv.width = W; sceneCv.height = H; }
      const c = sceneCv.getContext('2d', { willReadFrequently: true });
      c.drawImage(v, 0, 0, W, H);
      const d = c.getImageData(0, 0, W, H).data;
      cells = new Array((W / S) * (H / S)).fill(0);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        cells[Math.floor(y / S) * (W / S) + Math.floor(x / S)] += (d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10 / (S * S);
      }
    } catch (e) { return; } // 프레임 오류는 다음에
    if (!scene.base) { scene.base = cells; return; }
    const diff = cells.map((x, i) => x - scene.base[i]);
    const mid = diff.slice().sort((a, b) => a - b)[Math.floor(diff.length / 2)];
    const changed = diff.filter(x => Math.abs(x - mid) > 22).length;
    scene.hits = changed > cells.length * 0.1 ? scene.hits + 1 : 0;
    if (scene.hits >= 2) { wake(); lastActive = now - IDLE_MS + NEAR_MS; return; }
    scene.base = scene.base.map((x, i) => x + (cells[i] - x) * 0.1); // 햇빛처럼 천천히 바뀌는 것은 따라감
  }

  async function handle(text, at) {
    wake();
    const now = mono();
    if (text.indexOf('PT3.') !== 0) {
      if (text === last.text && now - last.at < 6000) return;
      last = { text: text, at: now };
      hold(null);
      showResult('err', /^PT[12]\./.test(text)
        ? '<div class="big">앱을 새로 열어 주세요</div><div class="msg">휴대폰의 출근 앱이 예전 화면입니다.<br>완전히 닫았다가 다시 열어 주세요.</div>'
        : '<div class="big">출근 QR이 아닙니다</div><div class="msg">포텐 출근 앱의 QR을 비춰 주세요.</div>', 3000);
      beep(false);
      return;
    }
    // 태블릿 시계가 바뀐 직후: 서버와 다시 맞출 때까지 기다림(보통 2~3초, 들고 있으면 이어서 읽음)
    if (!clockOk()) {
      hold(null);
      if ($('k-result').hidden) showResult('wait', '<div class="big">잠시만요</div><div class="msg">체크기 시각을 확인하고 있습니다.<br>그대로 들고 계세요.</div>', 2500);
      return;
    }
    // 실시간 확인: 같은 휴대폰에서 서로 다른 QR 2개를 이어서 읽어야 함(캡처 화면은 바뀌지 않음)
    const dev = text.split('.')[1];
    if (cool[dev] > now) return;
    if (!pend || pend.dev !== dev || now - pend.seen > 2500) { hold({ dev: dev, text: text, at: at, first: now, seen: now }); return; }
    pend.seen = now;
    if (text === pend.text) {
      if (now - pend.first < 6000) return;
      hold(null);
      cool[dev] = now + 4000;
      showResult('err', '<div class="big">움직이지 않는 QR입니다</div><div class="msg">캡처 화면은 인정되지 않습니다.<br>본인 휴대폰에서 출근 앱을 열어 비춰 주세요.</div>', 4000);
      beep(false);
      return;
    }
    const frames = [{ text: pend.text, at: pend.at }, { text: text, at: at }];
    const unsynced = unverified && Clock.jumped();
    hold(null);
    busy = true;
    showResult('wait', '<div class="big">확인 중…</div>', 0);
    try {
      const r = await kapi('scan', scanBody(frames, unsynced), 30000);
      cool[dev] = mono() + 15000;
      handleScanResult(r, dev);
    } catch (e) {
      if (e.network || e.retry) {
        // 통신 끊김·서버가 잠깐 바쁨: 읽은 QR을 저장해 두었다가 자동으로 다시 보냄(서버는 읽은 시각으로 기록)
        cool[dev] = mono() + 15000;
        showPending(enqueue({ type: 'scan', frames: frames, at: at, unsynced: unsynced }), Clock.hm(at));
        return;
      }
      cool[dev] = mono() + 5000;
      showResult('err', '<div class="big">체크되지 않았습니다</div><div class="msg">' + esc(e.message) + '</div>', 4000);
      beep(false);
    }
  }

  /** 서버 판정(action)에 맞게 결과 화면. 출근 파랑, 퇴근 초록, 안내 회색, 선택·확인은 버튼 */
  function handleScanResult(r, dev) {
    if (r.day) { day = r.day; renderBoard(); }
    const times = (a, av, b, bv) => '<div class="state-times"><div><small>' + a + '</small><b>' + esc(av || '-') + '</b></div><div><small>' + b + '</small><b>' + esc(bv || '-') + '</b></div></div>';
    const nm = '<div class="big">' + esc(r.name) + '</div>';
    if (r.action === 'choose') return askChoice(r, dev);
    if (r.action === 'confirmEarly') return askEarly(r, dev);
    if (r.action === 'in' || r.action === 'late') {
      const late = r.action === 'late' || r.lateMin > 0;
      showResult('in', nm + '<div class="sub">출근 ' + esc(r.inAt) + (late ? ' · 지각' : '') + '</div>'
        + (r.slot ? times('인정 출근', r.slot, '퇴근 예정', r.off) : '<div class="msg">인정 출근 시각은 관리자가 정합니다.</div>'), 3500);
      beep(true);
      // 전원 출근 → 팀룸 발송은 결과를 보여 준 뒤 따로 요청(실패하면 서버가 5분 안에 처리)
      if (day && day.allDone) kapi('kiosk.dispatch', {}, 60000).catch(() => {});
    } else if (r.action === 'out' || r.action === 'outChange') {
      const msg = r.action === 'outChange' ? '퇴근 시각을 ' + esc(r.outAt) + '로 바꿨습니다'
        : r.inMissing ? '오늘 출근 기록이 없습니다.<br>출근 앱에서 정정 요청해 주세요.'
        : r.earlyMin > 0 ? '퇴근 예정 ' + esc(r.outPlan) + '보다 ' + r.earlyMin + '분 일찍 퇴근' : '수고하셨습니다';
      showResult('out', nm + '<div class="sub">퇴근 ' + esc(r.outAt) + '</div><div class="msg">' + msg + '</div>', 3500);
      beep(true);
    } else if (r.action === 'ignoreIn') {
      showResult('info', nm + '<div class="sub">이미 출근했습니다 (' + esc(r.inAt) + ')</div><div class="msg">퇴근할 때 다시 찍어 주세요.</div>', 3000);
      beep(true);
    } else if (r.action === 'ignoreOut') {
      showResult('info', nm + '<div class="sub">이미 퇴근했습니다 (' + esc(r.outAt) + ')</div>', 3000);
      beep(true);
    } else {
      showResult('ok', nm, 3000);
      beep(true);
    }
  }

  /** 출근 기록 없이 오후에 찍음 → [출근]/[퇴근] 선택. 10초 동안 안 고르면 서버 기본값(휴가 없는 날 17시 전 출근, 아니면 퇴근) */
  function askChoice(r, dev) {
    const def = r.defaultChoice === 'in' ? '출근' : '퇴근', askedAt = Clock.now();
    let left = 10, done = false;
    const send = async choice => {
      if (done) return;
      done = true; clearInterval(timer);
      showResult('wait', '<div class="big">기록 중…</div>', 0);
      try { handleScanResult(await kapi('scan.confirm', { token: r.token, choice: choice }, 30000), dev); }
      catch (e) {
        if (e.network || e.retry) {
          showPending(enqueue({ type: 'confirm', token: r.token, choice: choice, at: Clock.now(), dev: dev, scanAt: askedAt }), Clock.hm(askedAt));
          return;
        }
        showResult('err', '<div class="big">기록하지 못했습니다</div><div class="msg">' + esc(e.message) + '</div>', 4000); beep(false);
      }
    };
    showResult('ask', '<div class="big">' + esc(r.name) + '</div><div class="msg">오늘 출근 기록이 없습니다.<br>지금 출근인가요, 퇴근인가요?</div>'
      + '<div class="k-choices"><button class="c-in" data-ch="in">출근</button><button class="c-out" data-ch="out">퇴근</button></div>'
      + '<div class="k-count" id="k-count"></div>', 0);
    const count = () => { const el = $('k-count'); if (el) el.textContent = left + '초 뒤 자동으로 ' + def + '으로 기록'; };
    count();
    const timer = setInterval(() => { left--; count(); if (left <= 0) send(''); }, 1000);
    $('k-result').querySelectorAll('[data-ch]').forEach(b => { b.onclick = ev => { ev.stopPropagation(); send(b.dataset.ch); }; });
    beep(true);
  }

  /** 퇴근 예정보다 많이 이른 퇴근 → [퇴근 기록]을 눌러야 기록. 10초 동안 안 누르면 취소 */
  function askEarly(r, dev) {
    const askedAt = Clock.now();
    let left = 10, done = false;
    const finish = () => { done = true; clearInterval(timer); };
    showResult('ask', '<div class="big">' + esc(r.name) + '</div><div class="msg">퇴근 예정 ' + esc(r.outPlan) + '보다 ' + r.earlyMin + '분 이릅니다.<br>퇴근이 맞으면 [퇴근 기록]을 눌러 주세요.</div>'
      + '<div class="k-choices"><button class="c-out" data-ch="out">퇴근 기록</button><button class="c-cancel" data-ch="cancel">취소</button></div>'
      + '<div class="k-count" id="k-count"></div>', 0);
    const count = () => { const el = $('k-count'); if (el) el.textContent = left + '초 뒤 취소'; };
    count();
    const timer = setInterval(() => {
      left--; count();
      if (left <= 0 && !done) { finish(); showResult('info', '<div class="big">취소했습니다</div><div class="msg">퇴근으로 기록하지 않았습니다.</div>', 2500); }
    }, 1000);
    $('k-result').querySelectorAll('[data-ch]').forEach(b => {
      b.onclick = async ev => {
        ev.stopPropagation();
        if (done) return;
        finish();
        if (b.dataset.ch !== 'out') { showResult('info', '<div class="big">취소했습니다</div>', 2000); return; }
        showResult('wait', '<div class="big">기록 중…</div>', 0);
        try { handleScanResult(await kapi('scan.confirm', { token: r.token, choice: 'out' }, 30000), dev); }
        catch (e) {
          if (e.network || e.retry) {
            showPending(enqueue({ type: 'confirm', token: r.token, choice: 'out', at: Clock.now(), dev: dev, scanAt: askedAt }), Clock.hm(askedAt));
            return;
          }
          showResult('err', '<div class="big">기록하지 못했습니다</div><div class="msg">' + esc(e.message) + '</div>', 4000); beep(false);
        }
      };
    });
    beep(true);
  }

  let resultTimer = null;
  function showResult(type, html, ms) {
    wake();
    const el = $('k-result');
    clearTimeout(resultTimer);
    el.className = 'k-result ' + type;
    el.innerHTML = html;
    el.hidden = false;
    if (ms) resultTimer = setTimeout(() => { el.hidden = true; busy = false; apply(); }, ms);
  }

  /* ───── 소리·화면 유지·전체화면 ───── */
  function beep(ok) {
    try {
      if (!audioCtx) return;
      if (ok === 'hold') { // 전송 대기: 중간 음 두 번(성공·실패 소리와 구분)
        [0, 0.22].forEach(d => {
          const o2 = audioCtx.createOscillator(), g2 = audioCtx.createGain(), s = audioCtx.currentTime + d;
          o2.frequency.value = 523; o2.connect(g2); g2.connect(audioCtx.destination);
          g2.gain.setValueAtTime(0.25, s); g2.gain.exponentialRampToValueAtTime(0.001, s + 0.18);
          o2.start(s); o2.stop(s + 0.18);
        });
        if (navigator.vibrate) navigator.vibrate([80, 60, 80]);
        return;
      }
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = ok ? 880 : 220;
      o.connect(g); g.connect(audioCtx.destination);
      g.gain.setValueAtTime(0.25, audioCtx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + (ok ? 0.25 : 0.6));
      o.start(); o.stop(audioCtx.currentTime + (ok ? 0.25 : 0.6));
      if (navigator.vibrate) navigator.vibrate(ok ? 120 : [200, 80, 200]);
    } catch (e) {}
  }

  let wakeLockAsking = false;
  async function requestWakeLock() {
    if (wakeLockAsking || wakeLock || !('wakeLock' in navigator)) return;
    wakeLockAsking = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
      wakeLock = lock;
    } catch (e) { wakeLock = null; }
    wakeLockAsking = false;
  }

  document.addEventListener('visibilitychange', () => { if (!document.hidden && kiosk) loadStatus(); }); // 화면 켜 둠은 tick이 체크 시간에 맞춰 다시 요청

  // 설치한 앱(홈 화면 아이콘)에서는 누르지 않아도 소리가 켜짐 → 아침에 자동으로 다시 열려도 삑 소리가 남
  function prepareSound() {
    try { if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {}
    setTimeout(() => { if (audioCtx && audioCtx.state === 'running') $('k-hint').hidden = true; }, 500);
  }

  document.addEventListener('click', () => {
    wake();
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      else if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    } catch (e) {}
    try { if (!document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen(); } catch (e) {}
    $('k-hint').hidden = true;
  });

  // 제목을 빠르게 3번 누르면 등록 해제
  let taps = [];
  $('k-title').addEventListener('click', () => {
    const t = mono();
    taps = taps.filter(x => t - x < 1200).concat(t);
    if (taps.length >= 3 && window.confirm('이 기기의 출근 체크기 등록 정보를 지울까요?\n(다시 쓰려면 관리자 키로 재등록해야 합니다)')) {
      forgetKiosk().finally(() => location.reload());
    }
  });

  function forgetKiosk() { localStorage.removeItem(LS); kkey = null; plain = false; return keys.clear().catch(() => {}); }

  function alertReset(msg) {
    stopCamera();
    $('v-run').hidden = true;
    $('v-setup').hidden = false;
    toast(msg, 'err');
  }

  window.Poten.configBanner();
  if (kiosk) { start(); prepareSound(); } else { $('v-setup').hidden = false; $('k-hint').hidden = true; }
})();
