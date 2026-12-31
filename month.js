/* 내 출퇴근 기록(월별)·정정 요청·이상 없음 확인 — 휴대폰 앱(app.js)과 PC '내 근무기록'(record.js)이 함께 씀.
 * 화면에 mm-nav(‹ mm-prev · mm-ym · mm-next ›)·mm-body(·mm-open)와 정정 요청 창(m-fix, fx-*)이 있어야 함.
 * opt.auth(kind, subject) → 요청에 붙일 인증 값(휴대폰: 기기 키 서명 / PC: 이메일 로그인 세션)
 * opt.baseYm() → 이번 달, opt.ready() → 요청 못 하면 안내 문구, opt.onConfirmed() → 이상 없음 확인 뒤
 * opt.store(선택) → 받은 월 기록을 보관할 저장소(localStorage 등), opt.who() → 누구의 기록인지(다른 사람 것은 보여 주지 않음)
 *   보관해 둔 기록이 있으면 먼저 보여 주고 뒤에서 새로 받음(서버 왕복 2초를 기다리지 않게) */
(function () {
  const { apiSigned, esc, toast, pad, pick, toMin } = window.Poten;
  const $ = id => document.getElementById(id);
  function dateKo(d) { return d ? Number(d.slice(5, 7)) + '월 ' + Number(d.slice(8, 10)) + '일(' + '일월화수목금토'.charAt(new Date(d + 'T12:00:00+09:00').getUTCDay()) + ')' : ''; }

  function MonthUI(opt) {
    let mmYm = '', mmBase = '', mmData = null;
    const dateKoShort = dateKo;
    const ymShift = (ym, n) => { const y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)) - 1 + n; const d = new Date(Date.UTC(y, m, 1)); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1); };
    const auth = (kind, subject) => opt.auth(kind, subject);
    // 인증 값을 붙여 요청. 휴대폰 시계가 틀려 서명 시각으로 거부되면(서버 시각으로 맞춘 뒤) 새로 서명해 한 번 더 보냄(app.js의 me와 같이)
    const call = (action, data, kind, subject) => apiSigned(action, async () => Object.assign({}, data, await auth(kind, subject)));
    /* 받은 월 기록 보관: 이 화면 안(seen) + opt.store(다음에 열 때). 7일 넘은 것·다른 사람 것은 쓰지 않음, 최근 3달만 */
    const SKEY = 'potenMonth.v1', KEEP_MS = 7 * 86400000;
    const seen = {}; // '누구|달' → 공용 PC에서 로그아웃 뒤 다른 사람이 로그인해도 앞사람 기록이 나오지 않게
    const who = () => (opt.who ? String(opt.who() || '') : '');
    function readStore() { try { const o = opt.store && JSON.parse(opt.store.getItem(SKEY) || 'null'); return o && o.who === who() ? o : { who: who(), items: {} }; } catch (e) { return { who: who(), items: {} }; } }
    function remember(ym, r) {
      const x = seen[who() + '|' + ym] = { at: Date.now(), r: r };
      if (!opt.store || !who()) return;
      try { const o = readStore(); o.items[ym] = x; Object.keys(o.items).sort().slice(0, -3).forEach(k => { delete o.items[k]; }); opt.store.setItem(SKEY, JSON.stringify(o)); } catch (e) { /* 저장 불가 */ }
    }
    function recall(ym) {
      const x = seen[who() + '|' + ym] || (opt.store && who() ? readStore().items[ym] : null);
      return x && Date.now() - x.at < KEEP_MS ? x : null;
    }
    /** 화면에 그리지 않고 받아만 둠(휴대폰 앱이 첫 화면 뒤에). 지금 그 달을 보고 있으면 새 내용으로 다시 그림 */
    async function prefetch(ym, maxAgeMs) {
      const x = recall(ym);
      if (x && Date.now() - x.at < (maxAgeMs || 0)) return;
      if (opt.ready && opt.ready()) return;
      const owner = who();
      try { const r = await call('me.month', { ym: ym }, 'month', ym); if (who() !== owner) return; remember(ym, r); if (ym === mmYm) { mmData = r; $('mm-body').innerHTML = myMonthHtml(r); } } catch (e) { /* 열 때 다시 받음 */ }
    }
    async function loadMyMonth(ym, resetBase, pre) {
      const body = $('mm-body');
      const notReady = opt.ready ? opt.ready() : '';
      if (notReady) { body.innerHTML = '<div class="notice err">' + esc(notReady) + '</div>'; return; }
      if (resetBase) mmBase = '';
      mmYm = ym; mmBase = mmBase || opt.baseYm();
      $('mm-ym').textContent = ym.slice(0, 4) + '년 ' + Number(ym.slice(5, 7)) + '월';
      $('mm-nav').hidden = false;
      if ($('mm-fold')) $('mm-fold').hidden = false;
      $('mm-next').disabled = ym >= mmBase;
      if (pre && pre.ym === ym) { remember(ym, pre); mmData = pre; body.innerHTML = myMonthHtml(pre); return; } // 로그인 응답에 같이 온 기록(PC)
      const old = recall(ym), owner = who(); // 받는 사이 로그아웃했으면(다른 사람) 늦게 온 응답은 버림
      if (old) { mmData = old.r; body.innerHTML = myMonthHtml(old.r) + '<p class="mm-stale">최신 기록을 확인하는 중…</p>'; }
      else body.innerHTML = '<div class="empty">불러오는 중…</div>';
      try {
        const r = await call('me.month', { ym: ym }, 'month', ym);
        if (who() !== owner) return;
        remember(ym, r);
        if (ym !== mmYm) return;
        mmData = r;
        body.innerHTML = myMonthHtml(r);
      } catch (e) {
        if (ym !== mmYm || who() !== owner) return;
        if (old) { const s = body.querySelector('.mm-stale'); if (s) { s.textContent = '최신 기록을 불러오지 못해 ' + new Date(old.at + 9 * 3600000).toISOString().slice(5, 16).replace('-', '/').replace('T', ' ') + ' 기준으로 보여 줍니다: ' + e.message; s.classList.add('err'); } }
        else body.innerHTML = '<div class="notice err">' + esc(e.message) + '</div>';
      }
    }
    const FIX_TAG = { '대기': '<span class="flag wait">정정 요청 중</span>', '승인': '<span class="flag ok">정정 승인</span>', '반려': '<span class="flag bad">정정 반려</span>', '관리자 수정': '<span class="flag">관리자 수정</span>', '시간 조정': '<span class="flag">인정 시각 조정</span>' };
    /** 아직 고치지 않은 미체크 날: [{ date, what }]. 정정 요청을 보낸 날은 빼고, 오늘은 아직 근무 중일 수 있어 뺌 */
    function missDays(r) {
      const asked = {};
      ((r.review || {}).fixes || []).forEach(f => { if (f.state === '대기') asked[f.date] = true; });
      return (r.days || []).filter(x => !x.holiday && !x.fullDay && x.date < r.today && !asked[x.date]).map(x => ({ date: x.date,
        what: x.outMissing ? '퇴근' : x.inMissing ? '출근' : x.frontMiss || (!x.inAt && !x.outAt && x.status === 'pending') ? '출근·퇴근' : '' })).filter(x => x.what);
    }
    function myMonthHtml(r) {
      const days = r.days || [];
      const rv = r.review || {};
      const mon = Number(r.ym.slice(5, 7));
      let top = '';
      if (rv.locked) top = '<div class="mm-review done">' + mon + '월 기록은 확정되었습니다. 고칠 곳은 관리자에게 알려 주세요.</div>';
      else if (rv.canConfirm && rv.confirmedAt && (rv.changed || []).length) top = '<div class="mm-review"><div><b>확인한 뒤 바뀐 기록이 있습니다</b><small>' + rv.changed.map(d => esc(dateKoShort(d))).join(', ') + ' · 날짜를 누르면 지금 기록이 보입니다</small></div><button class="btn sm" id="mm-ok" data-again="1">바뀐 내용 확인</button></div>';
      else if (rv.canConfirm && rv.confirmedAt) top = '<div class="mm-review done">✓ ' + mon + '월 기록 이상 없음 확인 (' + esc(String(rv.confirmedAt).slice(5, 16)) + (rv.againAt ? ' · 바뀐 내용 확인 ' + esc(String(rv.againAt).slice(5, 16)) : '') + ')<small>고칠 곳이 생기면 날짜를 눌러 정정 요청할 수 있습니다.</small></div>';
      else if (rv.canConfirm) top = '<div class="mm-review"><div><b>' + mon + '월 근무기록을 확인해 주세요</b><small>' + esc(dateKoShort(rv.deadline)) + '까지 · 고칠 날짜를 누르면 정정 요청</small>'
        + (missDays(r).length ? '<em>미체크 ' + missDays(r).length + '일이 남아 있습니다</em>' : '') + '</div><button class="btn sm" id="mm-ok">이상 없음 확인</button></div>';
      else top = '<p class="muted mm-hint">기록이 다른 날은 날짜를 눌러 정정 요청을 보낼 수 있습니다.</p>';
      if (!days.length) return top + '<div class="empty">이 달 기록이 없습니다.</div>';
      const cnt = { work: 0, late: 0, early: 0, miss: 0, leave: 0 };
      const rows = days.map(x => {
        const tags = [];
        let times = '';
        if (x.holiday) { cnt.work++; tags.push('<span class="flag">휴일 근무</span>'); times = (x.inAt || '-') + ' → ' + (x.outAt || '-'); }
        else if (x.fullDay) { cnt.leave++; tags.push('<span class="flag leave">' + esc(x.leave || '휴가') + '</span>'); }
        else {
          if (x.inAt) cnt.work++;
          if (x.leave) { cnt.leave++; tags.push('<span class="flag leave">' + esc(x.leave) + '</span>'); }
          if (x.lateMin > 0 || (x.inAt && !x.slot)) { cnt.late++; tags.push('<span class="flag bad">지각' + (x.lateMin > 0 ? ' ' + x.lateMin + '분' : '') + '</span>'); }
          if (x.earlyMin > 0) { cnt.early++; tags.push('<span class="flag bad">조퇴 ' + x.earlyMin + '분</span>'); }
          if (x.outMissing) { cnt.miss++; tags.push('<span class="flag bad">퇴근 미체크 → ' + esc(x.outPlan) + ' 자동</span>'); }
          if (x.inMissing) { cnt.miss++; tags.push('<span class="flag bad">출근 미체크</span>'); }
          if (x.frontMiss) { cnt.miss++; tags.push('<span class="flag bad">휴가 뒤 미체크</span>'); }
          if (!x.inAt && !x.outAt && x.status === 'pending' && x.date < r.today) { cnt.miss++; tags.push('<span class="flag bad">미체크</span>'); }
          if (x.kind === '수동' || x.outKind === '수동') tags.push('<span class="flag">관리자 입력</span>');
          if (x.trip) tags.push('<span class="flag">' + esc(x.trip) + '</span>');
          if (x.tripWait) tags.push('<span class="flag">' + esc(x.tripWait) + ' · 관리자 확인</span>');
          if (x.shift === 'night') tags.push('<span class="flag">15시 근무</span>');
          if (x.inAt || x.outAt) times = (x.inAt || '-') + ' → ' + (x.outAt || (x.outMissing ? '(' + x.outPlan + ')' : x.outAuto || '-'));
        }
        const d = Number(x.date.slice(5, 7)) + '/' + Number(x.date.slice(8, 10)) + '(' + esc(x.weekday) + ')';
        const fx = (rv.fixes || []).filter(f => f.date === x.date).pop();
        if (fx && FIX_TAG[fx.state]) tags.push(FIX_TAG[fx.state]);
        const tap = !rv.locked && x.date <= r.today;
        const warn = tags.some(t => /flag (bad|wait)/.test(t)); // 지각·조퇴·미체크·정정 요청 중인 날은 왼쪽 선
        // 누를 수 있는 날은 진짜 버튼으로(키보드·화면 낭독기에서도 정정 요청을 열 수 있게)
        const inner = '<span class="mm-d">' + d + '</span><span class="mm-t">' + esc(times || '-') + (tap ? '<i aria-hidden="true">›</i>' : '') + '</span><span class="mm-f">' + tags.join('') + '</span>';
        return '<li' + (warn ? ' class="warn"' : '') + '>' + (tap ? '<button type="button" class="mm-row" data-date="' + x.date + '" title="정정 요청">' + inner + '</button>' : '<div class="mm-row">' + inner + '</div>') + '</li>';
      }).join('');
      return top + '<div class="mm-sum"><span>출근 <b>' + cnt.work + '</b>일</span><span>지각 <b>' + cnt.late + '</b></span><span>조퇴 <b>' + cnt.early + '</b></span><span>미체크 <b>' + cnt.miss + '</b></span><span>휴가 <b>' + cnt.leave + '</b></span></div>'
        + '<ul class="mm-list">' + rows + '</ul><p class="muted mm-note">실제 찍은 시각입니다. 기록이 다르면 날짜를 눌러 정정 요청해 주세요.</p>';
    }

    /* ───── 정정 요청·이상 없음 확인 ───── */
    const REASONS = ['출근 QR 깜빡함', '퇴근 QR 깜빡함', '휴대폰 문제', '현장·외근', '기타'];
    let fxDay = null, fxReason = '';
    $('fx-reasons').innerHTML = REASONS.map(t => '<button type="button" data-r="' + t + '">' + t + '</button>').join('');
    function setFxReason(t) {
      fxReason = t;
      pick($('fx-reasons'), b => b.dataset.r === t);
      $('fx-memo').hidden = t !== '기타';
      $('fx-memo').placeholder = t === '기타' ? '사유를 간단히 적어 주세요' : '';
      if (t === '기타') setTimeout(() => $('fx-memo').focus(), 0);
    }
    $('fx-reasons').addEventListener('click', e => { const b = e.target.closest('button[data-r]'); if (b) setFxReason(fxReason === b.dataset.r ? '' : b.dataset.r); });
    /** 다른 곳(안내의 [정정 요청] 버튼)에서 바로 열기: 그 달 기록을 받은 뒤 그날 정정 요청 창을 엶 */
    async function openDate(date) {
      const ym = date.slice(0, 7);
      if (ym !== mmYm || !mmData || mmData.ym !== ym) await loadMyMonth(ym);
      if (ym !== mmYm || !mmData || mmData.ym !== ym) return toast('기록을 불러오지 못했습니다. 잠시 뒤 다시 눌러 주세요.', 'err');
      if ((mmData.review || {}).locked) return toast('확정된 달이라 요청할 수 없습니다. 관리자에게 알려 주세요.', 'err');
      openFix(date);
    }
    function openFix(date) {
      const x = (mmData.days || []).find(d => d.date === date) || { date: date };
      fxDay = x;
      const fixes = ((mmData.review || {}).fixes || []).filter(f => f.date === date);
      const pend = fixes.find(f => f.state === '대기');
      const last = fixes.filter(f => f.state !== '대기').pop();
      $('fx-title').textContent = dateKoShort(date) + ' 정정 요청';
      const outNow = x.outAt || (x.outMissing ? x.outPlan + ' (자동)' : x.outAuto ? x.outAuto + (x.tripOut ? ' (' + x.trip + ')' : ' (15시 근무 자동)') : '');
      $('fx-now').innerHTML = '<span>지금 기록</span><b>출근 ' + esc(x.inAt || '없음') + '</b><b>퇴근 ' + esc(outNow || '없음') + '</b>';
      $('fx-in').value = pend && pend.toIn ? pend.toIn : (x.inAt || '');
      $('fx-out').value = toInput(pend && pend.toOut ? pend.toOut : (x.outAt || ''));
      $('fx-out').dispatchEvent(new Event('input', { bubbles: true }));
      setFxReason(''); $('fx-memo').value = '';
      let ph = '';
      if (pend) ph = '<div class="notice warn">처리 중인 요청이 있습니다(' + esc([pend.toIn && '출근 ' + pend.toIn, pend.toOut && '퇴근 ' + pend.toOut].filter(Boolean).join(' · ')) + ', ' + esc(pend.reason) + '). 다시 보내면 새 요청으로 바뀝니다. <button class="linkbtn" id="fx-withdraw" data-id="' + esc(pend.id) + '">요청 취소</button></div>';
      else if (last && last.state === '반려') ph = '<div class="notice err">지난 요청이 반려되었습니다' + (last.memo ? ': ' + esc(last.memo) : '') + '</div>';
      else if (last) ph = '<div class="notice ok">' + esc(last.state === '승인' ? '정정 요청이 승인되었습니다.' : last.state === '시간 조정' ? '관리자가 인정 시각을 조정한 기록입니다.' : '관리자가 고친 기록입니다.') + '</div>';
      $('fx-pending').innerHTML = ph;
      $('m-fix').hidden = false;
    }
    /** 시간 입력칸은 24:00을 못 담아 자정은 00:00으로 보여 줌(보낼 때 다시 24:00) */
    function toInput(v) { return v === '24:00' ? '00:00' : v; }
    $('fx-close').onclick = () => { $('m-fix').hidden = true; };
    $('fx-pending').addEventListener('click', async e => {
      const b = e.target.closest('#fx-withdraw');
      if (!b) return;
      try {
        await call('me.fixCancel', { id: b.dataset.id }, 'fixc', b.dataset.id);
        $('m-fix').hidden = true; toast('요청을 취소했습니다.', 'ok'); loadMyMonth(mmYm);
      } catch (err) { toast(err.message, 'err'); }
    });
    $('fx-send').onclick = async () => {
      const x = fxDay || {};
      const inV = $('fx-in').value, outV = $('fx-out').value;
      const outN = outV === '00:00' ? '24:00' : outV; // 자정 퇴근
      const inC = inV && inV !== (x.inAt || '') ? inV : '', outC = outN && outN !== (x.outAt || '') ? outN : '';
      if (!inC && !outC) return toast('고칠 출근 또는 퇴근 시각을 입력해 주세요.', 'err');
      if (!fxReason) return toast('사유를 골라 주세요.', 'err');
      const inF = inC || x.inAt, outF = outC || x.outAt; // 고치지 않은 쪽은 지금 기록과 견줌
      if (inF && outF && toMin(inF) >= toMin(outF)) return toast('출근(' + inF + ')이 퇴근(' + outF + ')보다 빨라야 합니다. 둘 다 확인해 주세요. 자정 퇴근은 00:00으로 넣으면 됩니다.', 'err');
      const memo = $('fx-memo').value.trim();
      if (fxReason === '기타' && !memo) { $('fx-memo').focus(); return toast('사유를 적어 주세요.', 'err'); }
      const btn = $('fx-send'); btn.disabled = true;
      try {
        await call('me.fix', { date: x.date, in: inC, out: outC, reason: fxReason === '기타' ? memo : fxReason }, 'fix', x.date);
        $('m-fix').hidden = true;
        toast('요청을 보냈습니다. 관리자가 확인하면 알려 드립니다.', 'ok');
        loadMyMonth(mmYm);
      } catch (err) { toast(err.message, 'err'); } finally { btn.disabled = false; }
    };
    $('mm-body').addEventListener('click', async e => {
      if (e.target.closest('#mm-open')) return loadMyMonth(opt.baseYm());
      const li = e.target.closest('.mm-row[data-date]');
      if (li && mmData) return openFix(li.dataset.date);
      if (e.target.closest('#mm-ok')) {
        const mon = Number(mmYm.slice(5, 7));
        const miss = mmData ? missDays(mmData) : [], again = !!e.target.closest('[data-again]');
        if (!again && !confirm(miss.length
          ? mon + '월에 미체크가 ' + miss.length + '일 있습니다.\n' + miss.slice(0, 6).map(x => '· ' + dateKoShort(x.date) + ' ' + x.what).join('\n') + (miss.length > 6 ? '\n· 외 ' + (miss.length - 6) + '일' : '')
            + '\n\n고칠 곳이 있으면 [취소]한 뒤 날짜를 눌러 정정 요청해 주세요.\n그대로 이상 없음으로 확인할까요?'
          : mon + '월 근무기록에 이상이 없음을 확인합니다.')) return;
        try {
          const r = await call('me.confirm', { ym: mmYm }, 'ok', mmYm);
          toast(mon + '월 기록 확인을 마쳤습니다.' + (r.pending ? ' (처리 중인 요청 ' + r.pending + '건은 관리자가 처리합니다)' : ''), 'ok');
          loadMyMonth(mmYm); if (opt.onConfirmed) opt.onConfirmed();
        } catch (err) { toast(err.message, 'err'); }
      }
    });
    // 휴대폰: 펼친 기록을 다시 접기(PC 내 근무기록에는 접기 버튼 없음)
    if ($('mm-fold')) $('mm-fold').onclick = () => {
      mmYm = ''; mmData = null;
      $('mm-body').innerHTML = '<button class="btn block ghost" id="mm-open">이번 달 기록 보기</button>';
      $('mm-nav').hidden = true; $('mm-fold').hidden = true;
    };
    $('mm-prev').onclick = () => loadMyMonth(ymShift(mmYm, -1));
    $('mm-next').onclick = () => loadMyMonth(ymShift(mmYm, 1));
    return { load: loadMyMonth, prefetch: prefetch, openDate: openDate, forget: () => { Object.keys(seen).forEach(k => { delete seen[k]; }); mmYm = ''; mmData = null; $('mm-body').innerHTML = ''; try { opt.store && opt.store.removeItem(SKEY); } catch (e) {} }, get ym() { return mmYm; } };
  }

  MonthUI.dateKo = dateKo;
  window.MonthUI = MonthUI;
})();
