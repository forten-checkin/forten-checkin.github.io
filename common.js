/* 공통 유틸: API 호출, 현황판 렌더링, 시간 보정 */
(function () {
  const CFG = window.APP_CONFIG || {};
  const configured = CFG.API_URL && CFG.API_URL.indexOf('여기에_배포_ID') < 0;

  async function api(action, data, timeoutMs) {
    if (!configured) throw new Error('config.js에 앱스스크립트 주소(API_URL)를 먼저 입력해 주세요.');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs || 20000);
    const sentAt = Date.now();
    try {
      const res = await fetch(CFG.API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ action: action }, data || {})),
        signal: ctrl.signal,
        redirect: 'follow',
      });
      let j;
      try { j = await res.json(); } catch (e) { const n = new Error('서버 응답을 읽지 못했습니다. 잠시 후 다시 시도해 주세요.'); n.network = true; throw n; }
      if (j.serverNow) Clock.sync(j.serverNow, sentAt);
      if (!j.ok) { const n = new Error(j.error || '요청을 처리하지 못했습니다.'); if (j.retry) n.retry = true; throw n; } // retry: 서버가 잠깐 바쁨 → 공기계는 저장해 두었다가 다시 보냄
      return j;
    } catch (e) {
      // network: 통신 문제(서버가 판정한 오류가 아님) → 공기계는 저장해 두었다가 다시 보냄
      const net = m => { const n = new Error(m); n.network = true; return n; };
      if (e.name === 'AbortError') throw net('서버 응답이 늦습니다. 잠시 후 다시 시도해 주세요.');
      if (e instanceof TypeError) throw net('서버에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요.');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 서명 요청: 기기 시계가 틀려 거부되면(오류 응답으로 시계를 맞춘 뒤) 새로 서명해 한 번 더. make는 서명을 넣은 요청 내용을 만드는 함수 */
  async function apiSigned(action, make, timeoutMs) {
    try { return await api(action, await make(), timeoutMs); }
    catch (e) { if (!/시각이 맞지 않습니다/.test(e.message)) throw e; return api(action, await make(), timeoutMs); }
  }

  /* 기기 키 보관함(휴대폰·공기계): 브라우저가 꺼내 주지 않는 키(CryptoKey, extractable:false)로 IndexedDB에.
   * 그 기기 안에서 서명에만 쓸 수 있고, 키 값을 읽어 다른 기기로 옮길 수 없음 */
  function keyStore(dbName) {
    const STORE = 'keys';
    const idb = (mode, fn) => new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('no indexedDB'));
      const o = indexedDB.open(dbName, 1);
      o.onupgradeneeded = () => o.result.createObjectStore(STORE);
      o.onerror = () => reject(o.error);
      o.onsuccess = () => {
        const db = o.result;
        let rq;
        try {
          const tx = db.transaction(STORE, mode);
          rq = fn(tx.objectStore(STORE));
          tx.oncomplete = () => { db.close(); resolve(rq && rq.result); };
          tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
        } catch (e) { db.close(); reject(e); }
      };
    });
    const hex = bytes => Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
    return {
      get: id => idb('readonly', st => st.get(id)),
      only: (id, k) => idb('readwrite', st => { st.clear(); return st.put(k, id); }), // 한 기기에 키 하나
      clear: () => idb('readwrite', st => st.clear()),
      importKey: secretHex => crypto.subtle.importKey('raw', new TextEncoder().encode(secretHex), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
      newSecret: () => hex(crypto.getRandomValues(new Uint8Array(32))),
      sign: async (k, msg) => hex(new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg)))),
    };
  }

  /* 서버 시각 기준으로 맞춘 시계 (휴대폰 시계가 조금 틀려도 QR이 맞게 생성되도록) */
  const Clock = {
    offset: Number(sessionStorage.getItem('clockOffset') || 0),
    // 응답이 오가는 시간만큼 오차가 있으므로, 기기 시계가 그 오차 범위 안이면 기기 시계를 그대로 씁니다.
    sync(serverNow, sentAt) {
      const lo = serverNow - Date.now(), hi = serverNow - sentAt;
      this.offset = lo <= 0 && hi >= 0 ? 0 : lo + Math.min(300, (hi - lo) / 2);
      this.synced = true;
      this.base = Date.now() - mono();
      try { sessionStorage.setItem('clockOffset', String(this.offset)); } catch (e) {}
    },
    now() { return Date.now() + this.offset; },
    synced: false, // 이 화면을 연 뒤 서버와 맞췄는지
    base: 0,       // 맞춘 순간의 (기기 시계 - 경과 시간). 기기 시계를 바꾸거나 기기가 잠들었다 깨면 달라짐
    /** 서버와 맞춘 뒤 기기 시계가 바뀌었는지(설정에서 시각 변경, 잠들었다 깸: 1.5초 넘게 어긋남). 아직 한 번도 맞추지 않았으면 true */
    jumped() { return !this.synced || Math.abs(Date.now() - mono() - this.base) > 1500; },
    seoulParts(ms) {
      const d = new Date((ms || this.now()) + 9 * 3600 * 1000);
      return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes(), ss: d.getUTCSeconds(), wd: d.getUTCDay() };
    },
    hm(ms) { const p = this.seoulParts(ms); return pad(p.hh) + ':' + pad(p.mm); },
    minutes(ms) { const p = this.seoulParts(ms); return p.hh * 60 + p.mm; },
  };

  /** 기기 시계와 관계없이 흐르는 경과 시간(ms). 기기 시계를 바꿔도 영향 없음 */
  function mono() { return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now(); }

  function pad(n) { return ('0' + n).slice(-2); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function toMin(hm) { const m = String(hm || '').match(/(\d{1,2}):(\d{2})/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; }

  function dateKo(date, weekday) {
    const p = String(date || '').split('-');
    if (p.length < 3) return date || '';
    return Number(p[1]) + '월 ' + Number(p[2]) + '일' + (weekday ? ' (' + weekday + ')' : '');
  }

  const STATUS = {
    done: { text: '출근', cls: 'done' },
    pending: { text: '대기', cls: 'pending' },
    missing: { text: '미체크', cls: 'missing' },
    leave: { text: '휴가', cls: 'leave' },
  };

  /** 현황판 HTML. opts.admin=true면 스캔 시각과 버튼 표시, opts.me=직원ID면 그 줄을 강조 */
  function boardHtml(day, opts) {
    opts = opts || {};
    if (!day) return '';
    let h = '<div class="board-head"><div class="board-date">' + esc(dateKo(day.date, day.weekday)) + '</div>';
    if (day.scanDay) {
      const sub = [esc(day.dayType || '')];
      if (day.morning !== false) sub.push((day.night ? '주간 ' : '') + '출근 ' + esc(day.scanStart) + '~' + esc(day.scanEnd) + (day.outEnd ? ' · 퇴근 ~' + esc(day.outEnd) : ''));
      if (day.night) sub.push('15시 근무 ' + esc(day.nightStart) + ' 출근 · 퇴근 ' + esc(day.nightEnd));
      h += '<div class="board-sub">' + sub.filter(Boolean).join(' · ') + '</div>';
    }
    h += '</div>';
    if (day.test) h += '<div class="notice warn">테스트 모드로 동작 중입니다 (출근설정의 TEST_DATE)</div>';
    if (!day.scanDay) return h + '<div class="empty">' + esc(day.reason || '오늘은 탄력근무 출근 체크가 없습니다.') + '</div>';

    const cnt = { done: 0, pending: 0, leave: 0 };
    day.people.forEach(p => { cnt[p.status] = (cnt[p.status] || 0) + 1; });
    // 미체크: 사람마다 자기 근무조의 출근 마감(주간 10:05, 15시 근무 15:00)이 지났는지(inState)
    const late = p => p.status === 'pending' && (p.inState || day.windowState) === 'after';
    const nLate = day.people.filter(late).length;
    h += '<div class="board-sum"><span class="c-done">출근 <b>' + cnt.done + '</b></span><span class="' + (nLate ? 'c-missing">' : 'c-pending">') + (nLate && nLate === cnt.pending ? '미체크' : '대기') + ' <b>' + cnt.pending + '</b></span><span class="c-leave">휴가 <b>' + cnt.leave + '</b></span></div>';
    // 관리자: 확인할 것이 있는 사람을 위로(그 안에서는 원래 순서). 확인해야 끝나는 사람은 버튼도 펼쳐 둠
    const todo = p => late(p) || (p.inAt && !p.slot) || p.inMissing || p.tripWait;
    const odd = p => todo(p) || p.lateMin > 0 || p.earlyMin > 0 || p.outMissing;
    const sorted = l => opts.admin ? l.filter(odd).concat(l.filter(p => !odd(p))) : l;
    const nOdd = opts.admin ? day.people.filter(odd).length : 0;
    if (nOdd) h += '<p class="board-odd">확인할 사람 <b>' + nOdd + '명</b>을 위에 모았습니다</p>';
    // 전체 근무일(주간·15시가 같이 있는 날)은 두 묶음으로
    const both = day.people.some(p => p.shift === 'night') && day.people.some(p => p.shift !== 'night');
    const groups = both ? [['주간', day.people.filter(p => p.shift !== 'night')], ['15시 근무', day.people.filter(p => p.shift === 'night')]] : [['', day.people]];
    groups.forEach(([title, list]) => {
    if (title) h += '<div class="board-group">' + title + ' <small>' + list.length + '명</small></div>';
    h += '<ul class="board-list' + (opts.admin ? ' adm' : '') + '">';
    sorted(list).forEach(p => {
      let st = p.status;
      if (late(p)) st = 'missing';
      const s = STATUS[st];
      const mine = opts.me && p.empId === opts.me;
      const acts = opts.admin && (!p.fullDay || p.recordId), open = acts && (opts.open ? opts.open(p) : todo(p)); // 휴대폰에서는 이름을 누르면 버튼이 펼쳐짐(PC는 늘 보임)
      h += '<li class="row ' + s.cls + (mine ? ' me' : '') + (acts ? ' can' : '') + (open ? ' open' : '') + '">';
      h += '<div class="who"><span class="name">' + esc(p.name) + '</span>' + (mine ? '<span class="tag me">나</span>' : '');
      if (p.leave) h += '<span class="note">' + esc(p.leave) + '</span>';
      if (p.leavePending) h += '<span class="note pend">' + esc(p.leavePending) + '</span>';
      // 교육·출장: 공개 화면에는 구분만, 관리자 화면에는 시각·현장출근·현장퇴근까지
      if (opts.admin ? p.tripText : p.trip) h += '<span class="note">' + esc(opts.admin ? p.tripText : p.trip) + '</span>';
      if (p.kind === '수동') h += '<span class="tag">수동</span>';
      // 관리자: 15시 근무가 있는 날·근무 예외는 근무조 표시(누르면 근무 바꾸기). 공개 화면: 근무 예외만 '근무 변경'
      if (opts.admin && (day.night || p.shiftFrom === '예외')) h += '<button type="button" class="tag shift' + (p.shiftFrom === '예외' ? ' changed' : '') + '" data-act="shift" data-emp="' + esc(p.empId) + '" data-name="' + esc(p.name) + '" data-shift="' + esc(p.shift || 'day') + '" data-ex="' + (p.shiftFrom === '예외' ? '1' : '') + '" title="근무 바꾸기' + (p.shiftNote ? ' · ' + esc(p.shiftNote) : '') + '">' + (p.shift === 'night' ? '15시' : '주간') + (p.shiftFrom === '예외' ? ' · 변경' : p.shiftFrom === '휴가 신청' ? ' · 신청' : '') + '</button>';
      else if (!opts.admin && p.shiftChanged) h += '<span class="tag">근무 변경</span>';
      if (p.out || p.outAt) h += '<span class="tag out">퇴근</span>';
      if (opts.admin) h += adminInOut(p);
      h += '</div>';
      // 출근 기록이 있거나, 휴가(앞 반차 등)로 제외된 사람은 휴가 신청 때 고른 출근 시각 기준 인정 시각 표시
      const fromLeave = p.slotFrom === 'leave';
      h += '<div class="times' + (fromLeave ? ' from-leave' : '') + '"' + (fromLeave ? ' title="휴가 신청 때 고른 출근 시각 기준"' : '') + '>' + (p.slot ? '<b>' + esc(p.slot) + '</b><span class="arrow">→</span><b>' + esc(p.off) + '</b>' : '') + '</div>';
      h += '<span class="badge ' + s.cls + '">' + s.text + '</span>';
      if (acts) {
        h += '<button type="button" class="row-more" data-more="' + esc(p.empId) + '" aria-expanded="' + !!open + '" aria-label="' + esc(p.name) + ' 고치기 버튼"></button>';
        h += '<div class="row-actions">';
        const who = ' data-emp="' + esc(p.empId) + '" data-name="' + esc(p.name) + '"';
        if (p.recordId && p.inAt) h += '<button class="btn sm" data-act="adjust" data-rec="' + esc(p.recordId) + '"' + who + ' data-slot="' + esc(p.slot) + '" data-off="' + esc(p.off) + '">시간 조정</button>';
        else if (!p.fullDay || p.recordId) h += '<button class="btn sm" data-act="manual"' + who + '>출근 입력</button>';
        if (!p.fullDay || p.recordId) h += '<button class="btn sm" data-act="out"' + who + ' data-out="' + esc(p.outAt || p.outPlan || '') + '"' + (p.tripWait ? ' data-memo="' + esc(p.tripText.slice(0, 2) + ' 확인') + '"' : '') + '>퇴근 입력</button>';
        if (p.recordId) h += '<button class="btn sm del" data-act="delete" data-rec="' + esc(p.recordId) + '" data-name="' + esc(p.name) + '">기록 삭제</button>';
        h += '</div>';
      }
      h += '</li>';
    });
    h += '</ul>';
    });
    return h;
  }

  /** 관리자 화면 한 줄: 실제 출근·퇴근 시각과 지각·조퇴·연장·미체크 표시 */
  function adminInOut(p) {
    const flags = [];
    if (p.lateMin > 0) flags.push('<span class="flag bad">지각 ' + p.lateMin + '분</span>');
    else if (p.inAt && !p.slot) flags.push('<span class="flag bad">지각 · 인정 시각 입력 필요</span>');
    if (p.inMissing) flags.push('<span class="flag bad">출근 미체크</span>');
    if (p.earlyMin > 0) flags.push('<span class="flag bad">조퇴 ' + p.earlyMin + '분</span>');
    if (p.overMin > 0) flags.push('<span class="flag">예정 이후 ' + p.overMin + '분</span>');
    if (p.outMissing) flags.push('<span class="flag bad">퇴근 미체크 → 자동 ' + esc(p.outPlan) + '</span>');
    if (p.tripWait) flags.push('<span class="flag bad">' + esc(p.tripWait) + ' · 확인 필요</span>');
    if (!p.inAt && !p.outAt && !flags.length) return p.memo ? '<span class="note">' + esc(p.memo) + '</span>' : '';
    const out = p.outAt ? esc(p.outAt) + (p.outKind === '수동' ? '(수동)' : '') : p.outAuto ? esc(p.outAuto) + (p.tripOut ? '(' + esc(p.trip) + ')' : ' 자동') : '-';
    return '<span class="note io"><span>출근 ' + esc(p.inAt || '-') + (p.tripIn ? '(' + esc(p.trip) + ')' : p.kind === '수동' ? '(수동)' : '') + '</span><i> · </i><span>퇴근 ' + out + '</span>' + (p.memo ? '<i> · </i><span class="memo">' + esc(p.memo) + '</span>' : '') + '</span>' + flags.join('');
  }

  function qrSvg(text, cell) {
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: cell || 8, margin: 2 * (cell || 8), scalable: true });
  }

  function toast(msg, type) {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; if (el.setAttribute) el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.className = 'toast show ' + (type || '');
    el.textContent = msg;
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.className = 'toast'; }, 3500);
  }

  /* ───── 입력 창(.modal) 공통 ─────
   * hidden을 켜고 끄는 것만 보고: 열리면 창으로 초점을 옮기고 닫히면 누르던 곳으로 돌려줌. Esc = 취소 버튼([data-close]), Tab은 창 안에서만 */
  function dialogs() {
    if (typeof MutationObserver === 'undefined' || !document.querySelectorAll) return;
    let last = null;
    const shown = () => [...document.querySelectorAll('.modal:not([hidden])')].pop();
    document.querySelectorAll('.modal').forEach(m => {
      const card = m.querySelector('.card'), title = m.querySelector('h2');
      card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.tabIndex = -1;
      if (title && title.id) card.setAttribute('aria-labelledby', title.id);
      let was = !m.hidden;
      new MutationObserver(() => {
        const on = !m.hidden;
        if (on === was) return;
        was = on;
        if (on) { last = document.activeElement; card.scrollTop = 0; if (!m.contains(document.activeElement)) card.focus({ preventScroll: true }); }
        else if (last && last.isConnected && !shown()) { last.focus({ preventScroll: true }); last = null; }
      }).observe(m, { attributes: true, attributeFilter: ['hidden'] });
    });
    document.addEventListener('keydown', e => {
      const m = shown();
      if (!m) return;
      if (e.key === 'Escape') { const c = m.querySelector('[data-close]'); if (c) { e.preventDefault(); c.click(); } return; }
      if (e.key !== 'Tab') return;
      const f = [...m.querySelectorAll('button, input, select, a[href]')].filter(x => !x.disabled && x.offsetParent);
      if (!f.length) return;
      const a = document.activeElement, first = f[0], end = f[f.length - 1];
      if (e.shiftKey && (a === first || !f.includes(a))) { e.preventDefault(); end.focus(); }
      else if (!e.shiftKey && (a === end || !m.contains(a))) { e.preventDefault(); first.focus(); }
    });
  }
  dialogs();
  /** 고르는 버튼 묶음: 고른 버튼에 색(on)과 화면 낭독기용 표시(aria-pressed)를 같이 */
  function pick(box, test) { box.querySelectorAll('button').forEach(b => { const on = !!test(b); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }); }

  function configBanner() {
    if (configured) return;
    const b = document.createElement('div');
    b.className = 'notice err';
    b.textContent = 'config.js에 앱스스크립트 주소(API_URL)가 아직 입력되지 않았습니다.';
    document.body.prepend(b);
  }

  // [자정 24:00] 버튼: data-mid="입력칸 id" → 00:00을 넣고, data-midnote 안내(→ 24:00으로 기록)를 보여 줌
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-mid]');
    if (!b) return;
    const i = document.getElementById(b.dataset.mid);
    if (i) { i.value = '00:00'; i.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  document.addEventListener('input', e => {
    const i = e.target;
    if (!i || !i.dataset || !i.dataset.midnote) return;
    const n = document.getElementById(i.dataset.midnote);
    if (n) n.hidden = i.value !== '00:00';
  });

  window.Poten = { api, apiSigned, keyStore, Clock, pad, esc, toMin, dateKo, boardHtml, qrSvg, toast, pick, configured, configBanner, CFG };
})();
