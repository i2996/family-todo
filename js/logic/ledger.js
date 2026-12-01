// 가계부 계산 (DB/화면 모름)
import { addDays as _addDays, parts as _parts, pad as _pad, daysInMonth as _dim, dow as _dow, KO_DOW as _KO_DOW } from './dates.js';
import { shiftToBusinessDay } from './holidays.js';

export const EXPENSE_CATS = [
  { id: '식비', icon: '🍚' },
  { id: '생활용품', icon: '🧻' },
  { id: '교통', icon: '🚌' },
  { id: '교육', icon: '📚' },
  { id: '의료', icon: '💊' },
  { id: '문화·여가', icon: '🎡' },
  { id: '미용', icon: '💇' },
  { id: '경조사', icon: '🎁' },
  { id: '공과금', icon: '🧾' },
  { id: '통신', icon: '📱' },
  { id: '카드값', icon: '💳' },
  { id: '보험료', icon: '🛡️' },
  { id: '이자', icon: '🏦' },
  { id: '기타', icon: '💸' },
];
export const INCOME_CATS = [
  { id: '월급', icon: '💼' },
  { id: '용돈', icon: '🪙' },
  { id: '기타', icon: '💰' },
];

export const catsOf = (kind) => (kind === 'income' ? INCOME_CATS : EXPENSE_CATS);
export const catIcon = (kind, cat) => (catsOf(kind).find((c) => c.id === cat) || catsOf(kind).at(-1)).icon;

/** 12345 → '12,345원' */
export const won = (n) => `${Number(n || 0).toLocaleString('ko-KR')}원`;

/** '12,345' 같은 입력 → 12345 (숫자가 아니면 NaN) */
export const parseAmount = (s) => {
  const digits = String(s ?? '').replace(/[,\s원]/g, '');
  return /^\d{1,13}$/.test(digits) ? Number(digits) : NaN;
};

/** 해당 월('YYYY-MM') 내역 */
export const inMonth = (entries, ym) => entries.filter((e) => String(e.entry_date).slice(0, 7) === ym);

/** { income, expense, balance } */
export function summarize(entries) {
  let income = 0;
  let expense = 0;
  for (const e of entries) {
    if (e.kind === 'income') income += Number(e.amount) || 0;
    else expense += Number(e.amount) || 0;
  }
  return { income, expense, balance: income - expense };
}

/**
 * 남은 돈을 오늘 기준으로: 오늘까지 들어오고 나간 돈만 계산하고, 오늘 이후 내역은 '예정'으로 따로.
 * → { now: {income, expense, balance}, planned: {income, expense, balance}, total: {...}, hasPlanned }
 */
export function summarizeAsOf(entries, today) {
  const now = summarize(entries.filter((e) => String(e.entry_date).slice(0, 10) <= today));
  const planned = summarize(entries.filter((e) => String(e.entry_date).slice(0, 10) > today));
  return { now, planned, total: summarize(entries), hasPlanned: planned.income > 0 || planned.expense > 0 };
}

/** 분류별 합계 (큰 순서) [{ category, amount }]. kind: 'expense' | 'income' */
export function byCategory(entries, kind = 'expense') {
  const map = new Map();
  for (const e of entries) if ((e.kind === 'income') === (kind === 'income')) map.set(e.category, (map.get(e.category) || 0) + (Number(e.amount) || 0));
  return [...map].map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount);
}
export const expenseByCategory = (entries) => byCategory(entries, 'expense');

/** 보기 방식으로 거르기. mode: 'all' | 'income' | 'expense' */
export const byMode = (entries, mode) => (mode === 'all' ? entries : entries.filter((e) => (e.kind === 'income') === (mode === 'income')));

/** 날짜 → { income, expense } (달력 표시용) */
export function dailyTotals(entries) {
  const map = new Map();
  for (const e of entries) {
    const d = String(e.entry_date).slice(0, 10);
    const t = map.get(d) || { income: 0, expense: 0 };
    if (e.kind === 'income') t.income += Number(e.amount) || 0;
    else t.expense += Number(e.amount) || 0;
    map.set(d, t);
  }
  return map;
}

/** 달력 칸에 들어가게 짧게: 9,500 / 5.2만 / 350만 / 1.2억 */
export function compactWon(n) {
  n = Math.abs(Number(n) || 0);
  const trim = (x) => String(Math.round(x * 10) / 10).replace(/\.0$/, '');
  if (n >= 1e8) return `${trim(n / 1e8)}억`;
  if (n >= 1e6) return `${Math.round(n / 1e4).toLocaleString('ko-KR')}만`;
  if (n >= 1e4) return `${trim(n / 1e4)}만`;
  return n.toLocaleString('ko-KR');
}

/** 날짜별 묶음 (최근 날짜 먼저) [{ date, items }] */
export function byDate(entries) {
  const map = new Map();
  for (const e of [...entries].sort((a, b) => String(b.entry_date).localeCompare(String(a.entry_date)) || String(b.created_at).localeCompare(String(a.created_at)))) {
    if (!map.has(e.entry_date)) map.set(e.entry_date, []);
    map.get(e.entry_date).push(e);
  }
  return [...map].map(([date, items]) => ({ date, items }));
}

/** 보는 사람 종류: 'public' 온 가족 | 'private' 나만 | 'some' 선택 */
export const visibilityOf = (e) => (e?.is_public ? 'public' : (e?.shared_with || []).length ? 'some' : 'private');

/* ---------- 반복 ---------- */

export const SHIFT_LABEL = { none: '그대로', before: '앞 영업일', after: '다음 영업일' };

const WEEK_NAMES = ['첫째', '둘째', '셋째', '넷째', '다섯째'];
/** 1~5 → '첫째'~'다섯째', -1 → '마지막' */
export const weekName = (n) => (n === -1 ? '마지막' : WEEK_NAMES[n - 1] || `${n}번째`);

/** 날짜가 그 달의 몇 번째 요일인지 → { nth: 1~5, isLast: 마지막 그 요일인지 } */
export function weekOfMonth(iso) {
  const [y, m, d] = _parts(iso);
  return { nth: Math.ceil(d / 7), isLast: d + 7 > _dim(y, m) };
}

/** y년 m월의 n번째(-1=마지막) w요일 날짜. 없으면(다섯째가 없는 달) null */
export function nthWeekday(y, m, n, w) {
  const dim = _dim(y, m);
  if (n === -1) {
    const lastDow = _dow(`${y}-${_pad(m)}-${_pad(dim)}`);
    return `${y}-${_pad(m)}-${_pad(dim - ((lastDow - w + 7) % 7))}`;
  }
  const firstDow = _dow(`${y}-${_pad(m)}-01`);
  const day = 1 + ((w - firstDow + 7) % 7) + (n - 1) * 7;
  return day <= dim ? `${y}-${_pad(m)}-${_pad(day)}` : null;
}

/** 반복 설명: '매월 25일 · 쉬는 날이면 앞 영업일' */
export function repeatLabel(r) {
  const [, m, d] = _parts(r.start_date);
  const base =
    r.freq === 'weekly' ? `매주 ${_KO_DOW[_dow(r.start_date)]}요일`
    : r.freq === 'monthly'
      ? r.last_day ? '매월 말일'
        : r.month_week ? `매월 ${weekName(r.month_week)} ${_KO_DOW[_dow(r.start_date)]}요일`
        : `매월 ${d}일`
    : `매년 ${m}월 ${d}일`;
  return r.shift && r.shift !== 'none' ? `${base} · 쉬는 날이면 ${SHIFT_LABEL[r.shift]}` : base;
}

/** 오늘이 속한 달부터 months 달 뒤 말일 (반복 내역을 미리 만들어 두는 끝) */
export function horizonOf(today, months = 3) {
  const [y, m] = _parts(today);
  const t = new Date(y, m - 1 + months, 1);
  return `${t.getFullYear()}-${_pad(t.getMonth() + 1)}-${_pad(_dim(t.getFullYear(), t.getMonth() + 1))}`;
}

/**
 * 반복 규칙이 만드는 날짜들 (원래 날짜 기준으로 until 까지).
 * → [{ repeat_date: 원래 날짜, entry_date: 쉬는 날이면 옮긴 날짜 }]
 * extra: 가족이 직접 추가한 쉬는 날
 */
export function repeatOccurrences(r, until, extra = []) {
  const end = r.end_date && r.end_date < until ? r.end_date : until;
  const skip = new Set(r.skip_dates || []);
  const out = [];
  const push = (d) => {
    if (d >= r.start_date && d <= end && !skip.has(d)) out.push({ repeat_date: d, entry_date: shiftToBusinessDay(d, r.shift, extra) });
  };
  const [sy, sm, sd] = _parts(r.start_date);
  if (r.freq === 'weekly') {
    for (let d = r.start_date, i = 0; d <= end && i < 1000; d = _addDays(d, 7), i++) push(d);
  } else if (r.freq === 'monthly') {
    for (let i = 0; i < 600; i++) {
      const y = sy + Math.floor((sm - 1 + i) / 12);
      const m = ((sm - 1 + i) % 12) + 1;
      const first = `${y}-${_pad(m)}-01`;
      if (first > end) break;
      const dim = _dim(y, m);
      if (r.month_week) {
        const d = nthWeekday(y, m, r.month_week, _dow(r.start_date)); // 매월 n번째 ○요일
        if (d) push(d);
      } else push(`${y}-${_pad(m)}-${_pad(r.last_day ? dim : Math.min(sd, dim))}`);
    }
  } else if (r.freq === 'yearly') {
    for (let y = sy; y < sy + 100; y++) {
      if (`${y}-01-01` > end) break;
      push(`${y}-${_pad(sm)}-${_pad(Math.min(sd, _dim(y, sm)))}`);
    }
  }
  return out;
}

/* ---------- 검색 ---------- */
/**
 * 내용·분류·금액·작성자 이름으로 찾기. 띄어쓰기로 나눈 낱말이 모두 들어 있어야 함.
 * nameOf: 구성원 id → 이름
 */
export function searchEntries(entries, query, nameOf = () => '') {
  const words = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return entries.filter((e) => {
    const hay = [e.memo, e.category, e.kind === 'income' ? '수입' : '지출', String(e.amount), Number(e.amount).toLocaleString('ko-KR'), nameOf(e.created_by)]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return words.every((w) => hay.includes(w.replace(/원$/, '')));
  });
}

/**
 * 검색 기간. sp: 'month' 보고 있는 달(기본) | 'year' 그 해 | 'all' 전체 | 'custom' 직접 지정(from~to)
 * ym: 보고 있는 달 'YYYY-MM' → { from, to, label } (전체면 from/to 가 null)
 */
export function periodRange(sp, ym, from = '', to = '') {
  const [y, m] = ym.split('-').map(Number);
  if (sp === 'all') return { from: null, to: null, label: '전체 기간' };
  if (sp === 'year') return { from: `${y}-01-01`, to: `${y}-12-31`, label: `${y}년` };
  if (sp === 'custom' && from && to) {
    const [a, b] = from <= to ? [from, to] : [to, from];
    const dot = (d) => d.replaceAll('-', '.');
    return { from: a, to: b, label: `${dot(a)} ~ ${dot(b)}` };
  }
  return { from: `${ym}-01`, to: `${ym}-${_pad(_dim(y, m))}`, label: `${y}년 ${m}월` };
}

/** 기간 안의 내역 (from/to 가 없으면 끝없음) */
export const inRange = (entries, from, to) =>
  entries.filter((e) => (!from || String(e.entry_date) >= from) && (!to || String(e.entry_date) <= to));

/**
 * 그 날까지의 누적 남은 돈 (지난달에서 이월된 돈 포함): 처음부터 date 까지의 수입 − 지출.
 * date 를 포함함. 미래 날짜면 그때까지 예정된 내역도 들어감.
 */
export const balanceUntil = (entries, date) =>
  entries.reduce((s, e) => (String(e.entry_date).slice(0, 10) <= date ? s + (e.kind === 'income' ? 1 : -1) * (Number(e.amount) || 0) : s), 0);
