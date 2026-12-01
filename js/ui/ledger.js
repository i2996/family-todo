// 가계부 탭: 월별 수입·지출 + 달력(전체/수입/지출) + 분류별 합계 + 날짜별 내역.
// 구성원마다 PIN 을 만들고, 기기에서 한 번 열면 그 사람에게 보이는 내역이 계속 보인다 (서버가 걸러줌).
import { state, set } from '../state.js';
import { prefs } from '../prefs.js';
import * as A from '../actions.js';
import { openSheet, closeSheet, confirmDialog } from './sheet.js';
import { esc, toast, errMsg, memberById, deviceMemberId } from './components.js';
import { EXPENSE_CATS, INCOME_CATS, catIcon, won, compactWon, parseAmount, inMonth, summarize, balanceUntil, byCategory, byMode, dailyTotals, byDate, visibilityOf, repeatLabel, repeatOccurrences, horizonOf, SHIFT_LABEL, weekName, weekOfMonth, searchEntries, periodRange, inRange } from '../logic/ledger.js';
import { holidayName, holidaysOf, LUNAR_UNTIL } from '../logic/holidays.js';
import { repeatSection, repeatNotReady, syncRep, monthlyRule } from './repeat.js';
import { todayISO, parts, pad, labelDate, longDate, addDays, startOfWeekSun, eachDay, KO_DOW, dow, shortDate, daysInMonth } from '../logic/dates.js';

const view = { y: null, m: null, mode: 'all', selected: null, q: '', sp: 'month', from: '', to: '', cat: null }; // cat: 통계에서 누른 분류 { kind, category } // q: 검색어, sp: 검색 기간(기본 보고 있는 달)
const PERIODS = [
  { id: 'month', label: '이 달' },
  { id: 'year', label: '올해' },
  { id: 'all', label: '전체' },
  { id: 'custom', label: '기간 지정' },
]; // mode: 'all' | 'income' | 'expense', selected: 고른 날짜(없으면 달 전체)
const MODES = [
  { id: 'all', label: '전체' },
  { id: 'income', label: '수입' },
  { id: 'expense', label: '지출' },
];

const PIN_MSG = {
  wrong: 'PIN 이 틀렸어요',
  locked: '여러 번 틀려서 5분 동안 잠겼어요. 잠시 후 다시 해주세요',
  no_pin: '아직 PIN 이 없어요. 먼저 만들어주세요',
  bad_pin: 'PIN 은 숫자 4자리로 해주세요',
};

const dotName = (id) => {
  const m = memberById(id);
  return m ? `<i class="dot" style="--mc:${esc(m.color)}"></i>${esc(m.name)}` : '';
};

function visLabel(e) {
  const v = visibilityOf(e);
  if (v === 'public') return '🏠 온 가족';
  if (v === 'private') return '🔒 나만';
  const names = e.shared_with.map(memberById).filter(Boolean).map((m) => m.name);
  return `👥 ${esc(names.join(', ') || '공유')}`;
}

function entryRow(e, me) {
  const mine = !!me && e.created_by === me;
  const sign = e.kind === 'income' ? '+' : '-';
  const inner = `<span class="lg-ico">${catIcon(e.kind, e.category)}</span>
    <span class="lg-body">
      <b>${esc(e.memo || e.category)}${String(e.entry_date) > todayISO() ? '<em class="lg-plan">예정</em>' : ''}</b>
      <small>${e.repeat_id ? '🔁 ' : ''}${esc(e.category)}${e.created_by && !mine ? ` · ${dotName(e.created_by)}` : ''} · ${visLabel(e)}</small>
    </span>
    <span class="lg-amt ${e.kind}">${sign}${won(e.amount)}</span>`;
  return `<li class="lg-item">${
    mine ? `<button class="lg-main" data-act="ledger-edit" data-id="${e.id}">${inner}</button>` : `<div class="lg-main">${inner}</div>`
  }</li>`;
}

function lockBar(me) {
  if (me) {
    return `<div class="lg-lock on">
      <span>🔓 ${dotName(me)}(으)로 보는 중</span>
      <span class="lg-lock-acts"><button class="chip sm" data-act="ledger-pin-change">PIN 바꾸기</button><button class="chip sm" data-act="ledger-lock">잠그기</button></span>
    </div>`;
  }
  return `<div class="lg-lock">
    <span>🔒 내 가계부를 보려면 PIN 을 입력하세요</span>
    <button class="chip sm lg-open" data-act="ledger-unlock">열기</button>
  </div>`;
}

export function renderLedger() {
  if (!state.ledgerReady) {
    return `<section class="page-head"><h1>가계부</h1></section>
      <p class="empty big">가계부를 쓰려면 Supabase 에서<br><b>supabase/ledger.sql</b> 을 한 번 실행해주세요.<br><small>(SQL Editor 에 붙여넣고 Run)</small></p>`;
  }
  if (view.y == null) [view.y, view.m] = parts(todayISO());
  const me = A.ledgerMe();
  const ym = `${view.y}-${pad(view.m)}`;
  const month = inMonth(state.ledger, ym);
  const sum = summarize(month);
  const today0 = todayISO();
  const thisYm = today0.slice(0, 7);
  const signed = (n) => `${n < 0 ? '-' : ''}${won(Math.abs(n))}`;
  // 남은 돈은 지난달에서 이월된 돈까지 이어서 계산 (처음부터 그 날까지의 수입 − 지출)
  //  - 이번 달: 오늘까지 (+ 이번 달 남은 예정 내역까지 넣은 금액을 작게)
  //  - 지난 달: 그 달 말일까지, 다음 달 이후: 그 달 말일까지 예정 포함
  //  - 달력에서 날짜를 골랐으면: 그 날까지 (미래면 예정 내역 포함 예상)
  const monthStart = `${ym}-01`;
  const monthEnd = `${ym}-${pad(daysInMonth(view.y, view.m))}`;
  const carry = balanceUntil(state.ledger, addDays(monthStart, -1)); // 지난달까지 남은 돈
  const carrySub = carry ? [`이월 ${carry < 0 ? '-' : ''}${compactWon(carry)}`] : [];
  const selDay = view.selected && view.selected.slice(0, 7) === ym ? view.selected : null;
  const selBal = selDay ? balanceUntil(state.ledger, selDay) : null;
  const nowBal = balanceUntil(state.ledger, today0);
  const endBal = balanceUntil(state.ledger, monthEnd);
  const bal = selDay
    ? {
        label: selDay > today0 ? '남은 돈 예상' : '남은 돈',
        value: signed(selBal),
        subs: [`${Number(selDay.slice(5, 7))}/${Number(selDay.slice(8))}${selDay === today0 ? '(오늘)' : ''} 기준`, ...(selDay > today0 ? ['예정 내역 포함'] : [])],
      }
    : ym < thisYm
      ? { label: '남은 돈', value: signed(endBal), subs: [`${view.m}월 말 기준`, ...carrySub] }
      : ym > thisYm
        ? { label: '남은 돈 예상', value: signed(endBal), subs: [`${view.m}월 말 · 예정 포함`] }
        : {
            label: '남은 돈',
            value: signed(nowBal),
            subs: ['오늘 기준', ...carrySub, ...(endBal !== nowBal ? [`예정 포함 ${endBal < 0 ? '-' : ''}${compactWon(endBal)}`] : [])],
          };
  const balNeg = (selDay ? selBal : ym === thisYm ? nowBal : endBal) < 0;
  const catKind = view.mode === 'income' ? 'income' : 'expense';
  const cats = byCategory(month, catKind);
  const max = cats[0]?.amount || 1;
  const today = todayISO();

  // 통계에서 누른 분류 (지금 보기 방식과 수입/지출이 맞을 때만)
  const activeCat = view.cat && view.cat.kind === catKind ? view.cat.category : null;
  const catHtml = cats.length
    ? `<ul class="lg-cats">${cats
        .map(
          (c) => `<li><button class="lg-cat-btn${c.category === activeCat ? ' on' : ''}" data-act="ledger-cat" data-kind="${catKind}" data-cat="${esc(c.category)}" aria-pressed="${c.category === activeCat}">
          <span class="lg-cat-name">${catIcon(catKind, c.category)} ${esc(c.category)}</span>
          <span class="lg-bar"><i style="width:${Math.max(4, Math.round((c.amount / max) * 100))}%"></i></span>
          <span class="lg-cat-amt">${won(c.amount)}</span></button></li>`
        )
        .join('')}</ul>
      <p class="lg-cat-tip">분류를 누르면 아래에 그 분류 내역이 나와요</p>`
    : '';

  // 달력: 칸마다 그날 수입(+)/지출(-) 합계
  const gridStart = startOfWeekSun(`${ym}-01`);
  const totals = dailyTotals(inMonth(state.ledger, ym));
  const extra = A.ledgerHolidays();
  const cells = eachDay(gridStart, addDays(gridStart, 41))
    .map((d) => {
      const other = d.slice(0, 7) !== ym;
      const hol = holidayName(d, extra);
      const t = !other && totals.get(d);
      const inc = t && view.mode !== 'expense' && t.income ? `<span class="lg-c income">+${compactWon(t.income)}</span>` : '';
      const exp = t && view.mode !== 'income' && t.expense ? `<span class="lg-c expense">-${compactWon(t.expense)}</span>` : '';
      return `<button class="day${other ? ' other' : ''}${d === today ? ' today' : ''}${d === view.selected ? ' sel' : ''}${hol || dow(d) === 0 ? ' hol' : ''}${dow(d) === 6 ? ' sat' : ''}"
        data-act="ledger-pick" data-date="${d}" ${hol ? `title="${esc(hol)}"` : ''} aria-label="${longDate(d)}${hol ? ` ${esc(hol)}` : ''}${t ? ` 수입 ${won(t.income)} 지출 ${won(t.expense)}` : ''}">
        <span class="n">${Number(d.slice(8))}</span>${inc}${exp}
      </button>`;
    })
    .join('');

  // 목록: 검색 중이면 모든 달에서 찾은 것, 날짜를 골랐으면 그날만, 아니면 달 전체 (보기 방식으로 거름)
  const nameOf = (id) => memberById(id)?.name || '';
  // 검색: 검색어가 있거나 기간을 '이 달' 말고 다른 것으로 고르면 검색 결과를 보여줌
  const hasQ = !!view.q.trim();
  const searching = hasQ || view.sp !== 'month';
  const range = periodRange(view.sp, ym, view.from, view.to);
  const inPeriod = inRange(state.ledger, range.from, range.to);
  const byCat = !searching && activeCat; // 통계에서 분류를 눌렀으면 이 달의 그 분류 내역
  const shown = byCat
    ? month.filter((e) => (e.kind === 'income') === (catKind === 'income') && e.category === activeCat)
    : byMode(
        searching ? (hasQ ? searchEntries(inPeriod, view.q, nameOf) : inPeriod) : view.selected ? month.filter((e) => e.entry_date === view.selected) : month,
        view.mode
      );
  const found = searching ? summarize(shown) : null;
  const thisYear = today.slice(0, 4);
  const dayLabel = (d) => {
    const l = labelDate(d, today);
    if (!l.includes('월')) return `${l} · ${Number(d.slice(8))}일`;
    return d.slice(0, 4) === thisYear ? l : `${d.slice(0, 4)}년 ${l}`;
  };
  const modeName = view.mode === 'all' ? '' : ` ${MODES.find((x) => x.id === view.mode).label}`;
  const groups = byDate(shown)
    .map(
      (g) => `<div class="lg-day"><h3 class="lg-day-head"><span>${dayLabel(g.date)}</span></h3>
      <ul class="lg-list">${g.items.map((e) => entryRow(e, me)).join('')}</ul></div>`
    )
    .join('');

  return `
  <section class="page-head"><h1>가계부</h1></section>
  ${lockBar(me)}
  <div class="cal-head">
    <button class="icon-btn" data-act="ledger-prev" aria-label="이전 달">‹</button>
    <strong>${view.y}년 ${view.m}월</strong>
    <button class="icon-btn" data-act="ledger-next" aria-label="다음 달">›</button>
    <button class="chip sm" data-act="ledger-this">이번 달</button>
  </div>
  <div class="lg-sum">
    <div><small>수입</small><b class="income">${won(sum.income)}</b></div>
    <div><small>지출</small><b class="expense">${won(sum.expense)}</b></div>
    <div class="lg-bal${selDay ? ' picked' : ''}"><small>${bal.label}</small><b class="${balNeg ? 'expense' : ''}">${bal.value}</b>${bal.subs.map((s) => `<em>${esc(s)}</em>`).join('')}</div>
  </div>
  <div class="seg wide lg-mode" role="tablist">${MODES.map(
    (x) => `<button class="${view.mode === x.id ? 'on' : ''}" data-act="ledger-mode" data-v="${x.id}" role="tab" aria-selected="${view.mode === x.id}">${x.label}</button>`
  ).join('')}</div>
  <div class="cal-grid lg-cal">
    ${KO_DOW.map((d, i) => `<span class="dow${i === 0 ? ' sun' : ''}">${d}</span>`).join('')}${cells}
  </div>
  ${catHtml}
  <form data-form="ledger-search" class="lg-search" role="search" autocomplete="off">
    <input type="search" name="q" enterkeyhint="search" maxlength="40" placeholder="🔍 내역 검색 (내용·금액·이름)" value="${esc(view.q)}" aria-label="가계부 내역 검색">
    <button type="submit" class="chip sm">검색</button>
    ${searching ? '<button type="button" class="chip sm" data-act="ledger-search-clear">지우기</button>' : ''}
    <div class="chips lg-period" role="radiogroup" aria-label="검색 기간">${PERIODS.map(
      (p) => `<label class="chip pick sm"><input type="radio" name="sp" value="${p.id}" data-change="ledger-sp" ${view.sp === p.id ? 'checked' : ''}><span>${p.label}</span></label>`
    ).join('')}</div>
    ${
      view.sp === 'custom'
        ? `<div class="lg-range"><input type="date" name="from" value="${esc(view.from)}" data-change="ledger-sp" aria-label="시작 날짜"><span>~</span><input type="date" name="to" value="${esc(view.to)}" data-change="ledger-sp" aria-label="끝 날짜"></div>`
        : ''
    }
  </form>
  ${
    byCat
      ? `<div class="sec-head lg-list-head" style="margin-top:20px"><h2>${catIcon(catKind, activeCat)} ${esc(activeCat)} 내역</h2>
          <button class="chip sm" data-act="ledger-cat-clear">달 전체 보기</button></div>
        <p class="lg-found"><span class="muted">📅 ${view.y}년 ${view.m}월 · ${shown.length}개</span><span class="${catKind}">${catKind === 'income' ? '+' : '-'}${won(summarize(shown)[catKind])}</span></p>`
      : searching
      ? `<div class="sec-head lg-list-head" style="margin-top:14px"><h2>${hasQ ? `‘${esc(view.q.trim())}’${modeName} 검색 결과` : `기간${modeName} 내역`}</h2><span class="muted">${shown.length}개</span></div>
        <p class="lg-found"><span class="muted">📅 ${esc(range.label)}</span>${found.income ? `<span class="income">수입 +${won(found.income)}</span>` : ''}${found.expense ? `<span class="expense">지출 -${won(found.expense)}</span>` : ''}</p>`
      : `<div class="sec-head lg-list-head" style="margin-top:20px"><h2>${view.selected ? `${labelDate(view.selected, today)}${labelDate(view.selected, today).includes('월') ? '' : ` (${Number(view.selected.slice(5, 7))}/${Number(view.selected.slice(8))})`}` : '이 달'}${modeName} 내역</h2>
    ${view.selected ? '<button class="chip sm" data-act="ledger-pick-clear">달 전체 보기</button>' : `<span class="muted">${shown.length}개</span>`}</div>
  ${view.selected && holidayName(view.selected, extra) ? `<p class="lg-holname">🎌 ${esc(holidayName(view.selected, extra))}</p>` : ''}`
  }
  ${groups || `<p class="empty">${byCat ? '이 달에는 이 분류 내역이 없어요' : searching ? (hasQ ? '이 기간에는 찾는 내역이 없어요. 기간을 넓히거나 다른 낱말로 찾아보세요' : '이 기간에는 내역이 없어요') : !me && !state.ledger.length ? '보이는 내역이 없어요. PIN 으로 열면 내 가계부가 보여요' : view.selected ? `이 날은${modeName} 내역이 없어요` : `이 달에는${modeName} 내역이 없어요`}</p>`}
  <div class="lg-tools">
    ${me ? '<button class="chip sm" data-act="ledger-backup">💾 내 가계부 백업</button><button class="chip sm" data-act="ledger-restore">♻️ 내 가계부 복원</button>' : ''}
    <button class="chip sm" data-act="ledger-holidays">📅 공휴일 보기·추가</button>
    <input type="file" id="ledger-restore-input" accept=".json,application/json" hidden data-change="ledger-restore-file">
  </div>
  <p class="note lg-note">내 내역만 고칠 수 있어요. 보는 사람을 '나만'으로 한 내역은 다른 가족 휴대폰에는 보이지 않아요.</p>
  <button class="fab" data-act="ledger-add" aria-label="내역 추가">+</button>`;
}

/* ---------- PIN 열기 / 만들기 ---------- */
function openUnlock({ then = null } = {}) {
  if (!state.members.length) return toast('먼저 가족 구성원을 등록해주세요');
  const pre = deviceMemberId() || '';
  openSheet({
    title: '가계부 열기',
    body: `<form data-form="ledger-unlock" autocomplete="off" data-then="${then || ''}">
      <div class="field" style="margin-top:0"><span class="label">누구예요?</span>
        <div class="chips">${state.members
          .map(
            (m) => `<label class="chip pick" style="--mc:${esc(m.color)}"><input type="radio" name="who" value="${m.id}" data-change="ledger-who" ${pre === m.id ? 'checked' : ''} required><span><i class="dot"></i>${esc(m.name)}</span></label>`
          )
          .join('')}</div></div>
      <div class="field"><span class="label pin-label">PIN (숫자 4자리)</span>
        <input type="password" name="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required class="pin-input" autocomplete="off"></div>
      <div class="field pin-confirm" hidden><span class="label">PIN 한 번 더</span>
        <input type="password" name="pin2" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" class="pin-input" autocomplete="off"></div>
      <p class="note pin-hint">한 번 열면 이 휴대폰에서는 계속 열려 있어요. (잠그기를 누르기 전까지)</p>
      <div class="form-actions"><button type="submit" class="btn primary">열기</button></div>
    </form>`,
    onMount: (el) => {
      syncWho(el.querySelector('form'));
      setTimeout(() => el.querySelector(pre ? '[name=pin]' : '[name=who]')?.focus(), 60);
    },
  });
}

/** 고른 사람이 PIN 이 없으면 '만들기' 모드로 */
function syncWho(f) {
  const who = f.elements.who.value;
  const create = !!who && !A.hasPin(who);
  f.querySelector('.pin-confirm').hidden = !create;
  f.elements.pin2.required = create;
  f.querySelector('.pin-label').textContent = create ? '새 PIN 만들기 (숫자 4자리)' : 'PIN (숫자 4자리)';
  f.querySelector('.pin-hint').textContent = create
    ? '처음이에요! 다른 가족이 모르는 숫자 4자리로 만들어주세요. 한 번 열면 이 휴대폰에서는 계속 열려 있어요.'
    : '한 번 열면 이 휴대폰에서는 계속 열려 있어요. (잠그기를 누르기 전까지)';
  f.querySelector('[type=submit]').textContent = create ? 'PIN 만들고 열기' : '열기';
}

function openPinChange(me) {
  openSheet({
    title: 'PIN 바꾸기',
    body: `<form data-form="ledger-pin" autocomplete="off">
      <p class="note" style="margin-top:0">${dotName(me)}의 PIN 을 바꿔요. 바꾸면 다른 휴대폰에서 열려 있던 내 가계부는 잠겨요.</p>
      <div class="field"><span class="label">지금 PIN</span><input type="password" name="old" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required class="pin-input"></div>
      <div class="field"><span class="label">새 PIN</span><input type="password" name="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required class="pin-input"></div>
      <div class="field"><span class="label">새 PIN 한 번 더</span><input type="password" name="pin2" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required class="pin-input"></div>
      <div class="form-actions"><button type="submit" class="btn primary">바꾸기</button></div>
    </form>`,
    onMount: (el) => setTimeout(() => el.querySelector('[name=old]').focus(), 60),
  });
}

/* ---------- 내역 추가/수정 폼 (반복 설정 바꾸기도 같은 폼) ---------- */
function openEntryForm(entry = null, { rule = null } = {}) {
  const me = A.ledgerMe();
  if (!me) return openUnlock({ then: 'add' });
  const e = entry || rule;
  const isRule = !!rule;
  const myRule = entry?.repeat_id ? state.ledgerRepeats.find((r) => r.id === entry.repeat_id) : null;
  const dateVal = isRule ? rule.start_date : entry?.entry_date || view.selected || todayISO();
  const kind = e?.kind || 'expense';
  const others = state.members.filter((m) => m.id !== me);
  // 새 내역: 가계부 탭을 보는 가족(구성원 권한 '가계부 탭 보기'가 켜진 사람)을 미리 체크해 둔 '선택'이 기본
  // (그런 가족이 없으면 '나만'). '이 선택 기억하기'를 켜뒀으면 마지막으로 기억한 선택으로.
  const fam = familyShare(others);
  const memo = e ? null : prefs.getLedgerShare(me);
  const remembered = memo ? { vis: memo.vis, share: (memo.share || []).filter((id) => others.some((m) => m.id === id)) } : null;
  const shared = e ? e.shared_with || [] : remembered ? remembered.share : fam.share;
  const vis = e ? visibilityOf(e) : remembered ? (remembered.vis === 'some' && !remembered.share.length ? fam.vis : remembered.vis) : fam.vis;
  const catChips = (list, k) =>
    `<div class="chips cat-${k}" ${kind === k ? '' : 'hidden'}>${list
      .map(
        (c, i) => `<label class="chip pick"><input type="radio" name="cat_${k}" value="${c.id}" ${(e && e.kind === k ? e.category === c.id : i === 0) ? 'checked' : ''}><span>${c.icon} ${esc(c.id)}</span></label>`
      )
      .join('')}</div>`;
  openSheet({
    title: isRule ? '반복 설정 바꾸기' : e ? '내역 수정' : '내역 추가',
    body: `<form data-form="ledger" data-id="${entry ? entry.id : ''}" data-rule="${isRule ? rule.id : ''}" autocomplete="off">
      ${
        entry?.repeat_id
          ? `<div class="lg-rep-box"><b>🔁 ${myRule ? esc(repeatLabel(myRule)) : '반복 내역'}</b>
            <small>여기서 저장·삭제하면 이 날짜 내역만 바뀌어요.</small>
            ${myRule ? `<span class="lg-rep-acts"><button type="button" class="chip sm" data-act="ledger-rep-edit" data-id="${myRule.id}">반복 설정 바꾸기</button><button type="button" class="chip sm" data-act="ledger-rep-stop" data-id="${myRule.id}">반복 그만하기</button></span>` : ''}</div>`
          : ''
      }
      ${isRule ? '<p class="note" style="margin-top:0">바꾸면 오늘 이후 내역이 새 설정으로 다시 만들어져요. 지난 내역과 따로 고친 내역은 그대로예요.</p>' : ''}
      <div class="seg wide lg-kind">
        <label><input type="radio" name="kind" value="expense" data-change="ledger-kind" ${kind === 'expense' ? 'checked' : ''}><span>지출</span></label>
        <label><input type="radio" name="kind" value="income" data-change="ledger-kind" ${kind === 'income' ? 'checked' : ''}><span>수입</span></label>
      </div>
      <div class="lg-amt-field"><input class="big-input" name="amount" inputmode="numeric" required maxlength="16" placeholder="금액" value="${e ? Number(e.amount).toLocaleString('ko-KR') : ''}" data-change="ledger-amount"><span>원</span></div>
      <div class="field"><span class="label">분류</span>${catChips(EXPENSE_CATS, 'expense')}${catChips(INCOME_CATS, 'income')}</div>
      <div class="grid2">
        <div class="field"><span class="label">${isRule ? '시작 날짜' : '날짜'}</span><input type="date" name="entry_date" required value="${dateVal}" data-change="ledger-rep"></div>
        <div class="field"><span class="label">내용 (선택)</span><input name="memo" maxlength="200" placeholder="예: 마트 장보기" value="${esc(e?.memo)}"></div>
      </div>
      <div class="field"><span class="label">보는 사람</span>
        <div class="chips">
          ${others.length ? `<label class="chip pick"><input type="radio" name="vis" value="some" data-change="ledger-vis" ${vis === 'some' ? 'checked' : ''}><span>👥 선택</span></label>` : ''}
          <label class="chip pick"><input type="radio" name="vis" value="public" data-change="ledger-vis" ${vis === 'public' ? 'checked' : ''}><span>🏠 온 가족</span></label>
          <label class="chip pick"><input type="radio" name="vis" value="private" data-change="ledger-vis" ${vis === 'private' ? 'checked' : ''}><span>🔒 나만</span></label>
        </div>
        <div class="chips lg-share" ${vis === 'some' ? '' : 'hidden'} style="margin-top:8px">${others
          .map((m) => `<label class="chip pick" style="--mc:${esc(m.color)}"><input type="checkbox" name="share" value="${m.id}" ${shared.includes(m.id) ? 'checked' : ''}><span><i class="dot"></i>${esc(m.name)}</span></label>`)
          .join('')}</div>
        ${
          e
            ? ''
            : `<label class="lg-remember"><input type="checkbox" name="remember" data-change="ledger-remember" ${remembered ? 'checked' : ''}>
                <span>📌 이 선택 기억하기 <small>켜면 다음에도 이 보는 사람으로 시작해요. 끄면 가계부 쓰는 가족이 기본이에요.</small></span></label>`
        }
      </div>
      ${entry ? '' : state.repeatReady ? repeatSection(rule, dateVal) : repeatNotReady('supabase/ledger-repeat.sql')}
      <div class="form-actions">
        ${entry ? `<button type="button" class="btn danger" data-act="ledger-delete" data-id="${entry.id}">${entry.repeat_id ? '이 날만 삭제' : '삭제'}</button>` : ''}
        <button type="submit" class="btn primary">${e ? '저장' : '추가'}</button>
      </div></form>`,
    onMount: (el) => {
      syncRep(el.querySelector('form'));
      if (!e) setTimeout(() => el.querySelector('[name=amount]').focus(), 60);
    },
  });
}

/* ---------- 공휴일 보기·추가 ---------- */
function openHolidays() {
  const year = view.y || Number(todayISO().slice(0, 4));
  const extra = A.ledgerHolidays();
  const builtIn = [...holidaysOf(year)].map(([date, name]) => ({ date, name, own: false }));
  const mine = extra.filter((h) => h.date.startsWith(`${year}-`)).map((h) => ({ ...h, own: true }));
  const list = [...builtIn, ...mine].sort((a, b) => a.date.localeCompare(b.date));
  openSheet({
    title: `${year}년 공휴일`,
    body: `<div class="lg-hol">
      <p class="note" style="margin-top:0">반복 내역을 '앞/다음 영업일'로 옮길 때 이 날들과 토·일요일을 쉬는 날로 봐요.
        ${year > LUNAR_UNTIL ? `<br><b>${LUNAR_UNTIL + 1}년부터는 설날·추석·부처님오신날이 들어 있지 않아요.</b> 아래에서 직접 추가해주세요.` : ''}</p>
      <ul class="lg-hol-list">${list
        .map(
          (h) => `<li><span>${shortDate(h.date)} (${KO_DOW[dow(h.date)]})</span><b>${esc(h.name || '쉬는 날')}</b>${
            h.own ? `<button class="chip sm" data-act="ledger-hol-del" data-date="${h.date}">지우기</button>` : ''
          }</li>`
        )
        .join('')}</ul>
      ${
        state.settingsReady
          ? `<form data-form="ledger-hol" class="lg-hol-add" autocomplete="off">
              <span class="label">임시공휴일·선거일 등 직접 추가 (가족 모두에게 적용)</span>
              <div class="grid2"><input type="date" name="date" required><input name="name" maxlength="20" placeholder="이름 (예: 임시공휴일)"></div>
              <div class="form-actions"><button type="submit" class="btn primary">추가</button></div>
            </form>`
          : '<p class="note">쉬는 날을 직접 추가하려면 Supabase 에서 <b>supabase/space-settings.sql</b> 을 실행해주세요.</p>'
      }
    </div>`,
  });
}

/** 내 가계부를 파일로 내려받기 (파일 이름은 영문으로: 한글 이름은 일부 기기에서 'download' 로 바뀜. 누구 것인지는 파일 안에 들어 있음) */
function backupMine(prefix) {
  const data = A.exportMyLedger();
  A.downloadBackup(data, `${prefix}-${todayISO()}.json`);
  return data;
}

/** 보는 사람 기본값: 가계부 탭을 보는 가족을 체크한 '선택' (그런 가족이 없으면 '나만') */
function familyShare(others) {
  const share = others.filter((m) => m.can_ledger !== false).map((m) => m.id);
  return { vis: share.length ? 'some' : 'private', share };
}

/** 쓰기가 거절되면(다른 기기에서 PIN 을 바꿔 잠긴 경우 등) 다시 열도록 안내 */
async function writeError(err) {
  if (err && (err.code === '42501' || String(err.message).includes('row-level security'))) {
    await A.reloadLedger().catch(() => {});
    return toast('이 휴대폰의 가계부가 잠겼어요. PIN 으로 다시 열어주세요');
  }
  toast(errMsg(err));
}

const shiftMonth = (n) => {
  const d = new Date(view.y, view.m - 1 + n, 1);
  view.y = d.getFullYear();
  view.m = d.getMonth() + 1;
  view.selected = null;
  set();
};

export const actions = {
  'ledger-prev': () => shiftMonth(-1),
  'ledger-next': () => shiftMonth(1),
  'ledger-this': () => {
    [view.y, view.m] = parts(todayISO());
    view.selected = null;
    set();
  },
  'ledger-mode': (el) => {
    view.mode = el.dataset.v;
    set();
  },
  'ledger-cat': (el) => {
    const same = view.cat && view.cat.kind === el.dataset.kind && view.cat.category === el.dataset.cat;
    view.cat = same ? null : { kind: el.dataset.kind, category: el.dataset.cat }; // 같은 분류를 다시 누르면 해제
    view.selected = null;
    view.q = '';
    view.sp = 'month';
    set();
    if (view.cat) requestAnimationFrame(() => document.querySelector('.lg-list-head')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  },
  'ledger-cat-clear': () => {
    view.cat = null;
    set();
  },
  'ledger-pick': (el) => {
    view.cat = null;
    const d = el.dataset.date;
    if (view.selected === d) view.selected = null; // 같은 날을 다시 누르면 달 전체
    else {
      view.selected = d;
      const [y, m] = parts(d);
      view.y = y;
      view.m = m;
    }
    set();
  },
  'ledger-search-clear': () => {
    view.q = '';
    view.sp = 'month';
    set();
  },
  'ledger-pick-clear': () => {
    view.selected = null;
    set();
  },
  'ledger-unlock': () => openUnlock(),
  'ledger-add': () => openEntryForm(),
  'ledger-edit': (el) => {
    const e = state.ledger.find((x) => x.id === el.dataset.id);
    if (e) openEntryForm(e);
  },
  'ledger-pin-change': () => {
    const me = A.ledgerMe();
    if (me) openPinChange(me);
  },
  'ledger-lock': async () => {
    try {
      await A.lockLedger();
      toast('잠갔어요. 다시 보려면 PIN 을 입력하세요');
    } catch (err) {
      toast(errMsg(err));
    }
  },
  'ledger-holidays': () => openHolidays(),
  'ledger-backup': () => {
    try {
      backupMine('family-todo-ledger');
      toast('내 가계부 백업 파일을 내려받았어요');
    } catch (err) {
      toast(errMsg(err));
    }
  },
  'ledger-restore': () => document.getElementById('ledger-restore-input')?.click(),
  'ledger-hol-del': async (el) => {
    try {
      await A.saveLedgerHolidays(A.ledgerHolidays().filter((h) => h.date !== el.dataset.date));
      openHolidays();
      toast('지웠어요');
    } catch (err) {
      toast(errMsg(err));
    }
  },
  'ledger-rep-edit': (el) => {
    const rule = state.ledgerRepeats.find((r) => r.id === el.dataset.id);
    if (rule) openEntryForm(null, { rule });
  },
  'ledger-rep-stop': async (el) => {
    const ok = await confirmDialog({
      title: '반복을 그만할까요?',
      message: '지난 내역은 남고, 오늘 이후의 예정 내역은 지워져요.',
      choices: [{ label: '취소', value: false }, { label: '그만하기', value: true, kind: 'danger' }],
    });
    if (!ok) return;
    try {
      await A.stopLedgerRepeat(el.dataset.id);
      closeSheet();
      toast('반복을 그만했어요');
    } catch (err) {
      writeError(err);
    }
  },
  'ledger-delete': async (el) => {
    const ok = await confirmDialog({ title: '이 내역을 삭제할까요?', choices: [{ label: '취소', value: false }, { label: '삭제', value: true, kind: 'danger' }] });
    if (!ok) return;
    try {
      await A.removeLedger(el.dataset.id);
      closeSheet();
      toast('삭제했어요');
    } catch (err) {
      writeError(err);
    }
  },
};

export const changes = {
  'ledger-who': (el) => syncWho(el.closest('form')),
  'ledger-restore-file': async (el) => {
    const file = el.files[0];
    el.value = '';
    if (!file) return;
    let data;
    try {
      data = JSON.parse(await file.text());
      if (data.app !== 'family-todo-ledger') throw new Error();
    } catch {
      return toast('가계부 백업 파일이 아니에요. (💾 내 가계부 백업으로 만든 파일이어야 해요)');
    }
    const me = A.ledgerMe();
    if (!me) return toast('먼저 가계부를 열어주세요');
    const meName = memberById(me)?.name || '';
    const from = data.owner?.name || '';
    const missing = [...new Set((data.entries || []).concat(data.repeats || []).flatMap((e) => e.shared_with || []))]
      .map((id) => (data.members || []).find((m) => m.id === id)?.name)
      .filter((n) => n && n !== from && !state.members.some((m) => m.name === n));
    const ok = await confirmDialog({
      title: `${from && from !== meName ? `${from}의 가계부를 ${meName} 가계부로` : '이 백업으로 내 가계부를'} 복원할까요?`,
      message: `지금 ${meName}의 가계부 내역과 반복은 모두 지워지고 백업 내용(내역 ${data.entries.length}개, 반복 ${(data.repeats || []).length}개)으로 바뀌어요. 다른 가족 내역은 그대로예요. 복원 전에 지금 가계부를 자동으로 백업 파일로 내려받아요.${
        missing.length ? `\n\n이 가족 공간에 없는 사람(${missing.join(', ')})은 보는 사람에서 빠져요.` : ''
      }`,
      choices: [{ label: '취소', value: false }, { label: '복원하기', value: true, kind: 'danger' }],
    });
    if (!ok) return;
    try {
      backupMine('family-todo-ledger-before-restore');
      const r = await A.restoreMyLedger(data);
      toast(`복원했어요 (내역 ${r.entries}개, 반복 ${r.repeats}개)${r.skippedRepeats ? ` · 반복 ${r.skippedRepeats}개는 ledger-repeat.sql 을 실행해야 옮겨져요` : ''}`);
    } catch (err) {
      writeError(err);
    }
  },
  // 검색 기간 바꾸기: 입력 중인 검색어도 함께 적용
  'ledger-sp': (el) => {
    view.cat = null;
    const f = el.closest('form');
    view.q = String(f.elements.q.value || '').trim();
    view.sp = f.elements.sp.value || 'month';
    if (view.sp === 'custom') {
      const r = periodRange('month', `${view.y}-${pad(view.m)}`);
      view.from = f.elements.from?.value || view.from || r.from; // 처음엔 보고 있는 달로 채워둠
      view.to = f.elements.to?.value || view.to || r.to;
    }
    set();
  },
  'ledger-rep': (el) => syncRep(el.closest('form')),
  'ledger-kind': (el) => {
    const f = el.closest('form');
    const k = f.elements.kind.value;
    f.querySelector('.cat-expense').hidden = k !== 'expense';
    f.querySelector('.cat-income').hidden = k !== 'income';
  },
  // '이 선택 기억하기'를 끄면 보는 사람을 바로 가족 기본으로 되돌림
  'ledger-remember': (el) => {
    if (el.checked) return;
    const f = el.closest('form');
    const me = A.ledgerMe();
    const fam = familyShare(state.members.filter((m) => m.id !== me));
    const radio = f.querySelector(`input[name=vis][value=${fam.vis}]`) || f.querySelector('input[name=vis][value=private]');
    if (radio) radio.checked = true;
    f.querySelectorAll('input[name=share]').forEach((c) => (c.checked = fam.share.includes(c.value)));
    f.querySelector('.lg-share').hidden = f.elements.vis.value !== 'some';
  },
  'ledger-vis': (el) => {
    const f = el.closest('form');
    f.querySelector('.lg-share').hidden = f.elements.vis.value !== 'some';
  },
  'ledger-amount': (el) => {
    const n = parseAmount(el.value);
    if (!Number.isNaN(n)) el.value = n.toLocaleString('ko-KR');
  },
};

const pinOk = (s) => /^\d{4}$/.test(s || '');

export const forms = {
  'ledger-search': (f) => {
    view.cat = null;
    const fd = new FormData(f);
    view.q = String(fd.get('q') || '').trim();
    view.sp = fd.get('sp') || view.sp;
    if (view.sp === 'custom') {
      view.from = fd.get('from') || view.from;
      view.to = fd.get('to') || view.to;
    }
    set();
    if (view.q) document.querySelector('.lg-search')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  },
  'ledger-hol': async (f) => {
    const fd = new FormData(f);
    const date = fd.get('date');
    if (!date) return toast('날짜를 골라주세요');
    const name = (fd.get('name') || '').trim() || '쉬는 날';
    try {
      await A.saveLedgerHolidays([...A.ledgerHolidays().filter((h) => h.date !== date), { date, name }]);
      [view.y] = parts(date);
      openHolidays();
      toast('추가했어요. 반복 내역 날짜도 맞춰져요');
    } catch (err) {
      toast(errMsg(err));
    }
  },
  'ledger-unlock': async (f) => {
    const fd = new FormData(f);
    const who = fd.get('who');
    const pin = String(fd.get('pin') || '');
    if (!who) return toast('누구인지 골라주세요');
    if (!pinOk(pin)) return toast(PIN_MSG.bad_pin);
    const create = !A.hasPin(who);
    if (create && pin !== String(fd.get('pin2') || '')) return toast('두 PIN 이 서로 달라요');
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const r = create ? await A.setLedgerPin(who, pin) : await A.unlockLedger(who, pin);
      if (r !== 'ok') {
        btn.disabled = false;
        f.elements.pin.value = '';
        if (r === 'wrong' || r === 'locked') {
          // 다른 기기에서 먼저 PIN 을 만든 경우 등: 상태를 새로 받아서 화면을 맞춤
          await A.reloadLedger().catch(() => {});
          syncWho(f);
        }
        return toast(PIN_MSG[r] || errMsg(r));
      }
      const then = f.dataset.then;
      closeSheet();
      toast(create ? 'PIN 을 만들었어요. 이제 이 휴대폰에서 내 가계부가 보여요' : '열었어요');
      if (then === 'add') setTimeout(() => openEntryForm(), 250);
    } catch (err) {
      btn.disabled = false;
      toast(errMsg(err));
    }
  },
  'ledger-pin': async (f) => {
    const fd = new FormData(f);
    const [old, pin, pin2] = ['old', 'pin', 'pin2'].map((k) => String(fd.get(k) || ''));
    if (!pinOk(old) || !pinOk(pin)) return toast(PIN_MSG.bad_pin);
    if (pin !== pin2) return toast('새 PIN 두 개가 서로 달라요');
    const me = A.ledgerMe();
    if (!me) return toast('먼저 가계부를 열어주세요');
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const r = await A.setLedgerPin(me, pin, old);
      if (r !== 'ok') {
        btn.disabled = false;
        return toast(r === 'wrong' ? '지금 PIN 이 틀렸어요' : PIN_MSG[r] || errMsg(r));
      }
      closeSheet();
      toast('PIN 을 바꿨어요');
    } catch (err) {
      btn.disabled = false;
      toast(errMsg(err));
    }
  },
  ledger: async (f) => {
    const me = A.ledgerMe();
    if (!me) {
      closeSheet();
      return openUnlock({ then: 'add' });
    }
    const fd = new FormData(f);
    const kind = fd.get('kind') === 'income' ? 'income' : 'expense';
    const amount = parseAmount(fd.get('amount'));
    if (Number.isNaN(amount) || amount <= 0) return toast('금액을 숫자로 입력해주세요');
    const vis = fd.get('vis') || 'private';
    const share = vis === 'some' ? fd.getAll('share').filter(Boolean) : [];
    if (vis === 'some' && !share.length) return toast('함께 볼 사람을 골라주세요');
    // '이 선택 기억하기': 켜져 있으면 이번 선택을 이 기기에 기억, 꺼져 있으면 지움 (새 내역 화면에만 있음)
    if (f.elements.remember) prefs.setLedgerShare(me, f.elements.remember.checked ? { vis, share } : null);
    const p = {
      kind,
      amount,
      category: fd.get(`cat_${kind}`) || '기타',
      entry_date: fd.get('entry_date') || todayISO(),
      memo: (fd.get('memo') || '').trim() || null,
      is_public: vis === 'public',
      shared_with: share,
      created_by: me,
    };
    const freq = fd.get('freq') || 'none';
    let rule = null;
    if (!f.dataset.id && freq !== 'none') {
      const end = fd.get('rep_end') || null;
      if (end && end < p.entry_date) return toast('끝나는 날이 시작 날짜보다 빠를 수 없어요');
      const { entry_date, ...rest } = p;
      const { last_day, month_week } = monthlyRule(freq, fd.get('mday') || 'date', entry_date);
      rule = { ...rest, freq, start_date: entry_date, end_date: end, last_day, shift: fd.get('shift') || 'none' };
      // month_week 칸은 나중에 추가돼서, 쓸 때나 이미 있을 때만 보냄 (SQL 을 아직 안 돌린 곳에서도 다른 반복은 저장되게)
      if (month_week || state.ledgerRepeats.some((x) => 'month_week' in x)) rule.month_week = month_week;
    }
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      if (f.dataset.rule) await A.saveLedgerRepeat(f.dataset.rule, rule);
      else if (rule) await A.addLedgerRepeat(rule);
      else if (f.dataset.id) await A.saveLedger(f.dataset.id, p);
      else await A.addLedger(p);
      if (!f.dataset.rule) {
        [view.y, view.m] = parts(p.entry_date); // 방금 적은 달이 보이게
        if (view.selected && view.selected !== p.entry_date) view.selected = p.entry_date;
      } else view.selected = null; // 반복 설정을 바꾸면 날짜가 옮겨질 수 있어서 달 전체로
      closeSheet();
      set();
      toast(f.dataset.rule ? '반복 설정을 바꿨어요' : rule ? '반복을 만들었어요. 3개월 앞까지 미리 보여요' : f.dataset.id ? '저장했어요' : '추가했어요');
    } catch (err) {
      btn.disabled = false;
      if (String(err && err.message).includes('month_week')) return toast("'n번째 요일' 반복을 쓰려면 supabase/ledger-repeat.sql 을 다시 실행해주세요");
      writeError(err);
    }
  },
};
