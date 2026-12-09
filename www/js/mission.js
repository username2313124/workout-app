// 주간 미션: AI가 이번 주 목표를 추천 → 수락/거절 → 기록으로 자동 판정
// 성공한 주에는 노란 별, 한 달에 성공한 주 수로 뱃지 (1주 동, 2주 은, 3주 이상 금)
// 미션 상태는 이 기기의 settings('missions')에 저장 (서버 동기화 대상 아님)
import { db } from './db.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ymd = d => d.toLocaleDateString('sv-SE');
const parse = s => new Date(s + 'T00:00:00');
export const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
export const mondayOf = s => { const d = parse(s); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return ymd(d); };
// 주가 어느 달에 속하는지는 그 주 목요일 기준 (달이 걸친 주를 한 달에만 넣기)
const monthOf = mon => addDays(mon, 3).slice(0, 7);
const weekNo = mon => Math.ceil(Number(addDays(mon, 3).slice(8, 10)) / 7);
const weekLabel = mon => `${Number(addDays(mon, 3).slice(5, 7))}월 ${weekNo(mon)}주`;

export const METRICS = {
  days: { unit: '일', name: '운동한 날' },
  minutes: { unit: '분', name: '운동 시간' },
  distance_km: { unit: 'km', name: '거리' },
};
const LEVELS = ['추천', '가볍게', '도전'];
const BADGE = [null, { name: '동', color: '#c27a3a' }, { name: '은', color: '#9aa4b2' }, { name: '금', color: '#f2b705' }];
const badgeOf = n => BADGE[Math.min(n, 3)];
let inflight = null; // 탭을 오가도 추천 요청은 한 번만
let hidden = false;   // 길을 누르면 위 미션 카드를 숨기고, 다시 누르면 보이기

/* ---------- 저장 ---------- */
export async function loadMissions() {
  try { const m = JSON.parse((await db.getSetting('missions')) || 'null'); if (m && m.weeks) return m; } catch {}
  return { v: 1, weeks: {} };
}
async function saveMissions(m) { await db.setSetting('missions', JSON.stringify(m)); }

/* ---------- 판정 ---------- */
function weekRecs(all, mon, type) {
  const end = addDays(mon, 6);
  return all.filter(r => r.date >= mon && r.date <= end && (!type || r.exercise_type === type));
}
// 운동일지처럼 같은 날·같은 종목에 같은 시간이 여러 번 적힌 건 한 번만 센다
function sumMinutes(recs) {
  const seen = new Set(); let t = 0;
  for (const r of recs) {
    const v = Number(r.duration_min) || 0; if (!v) continue;
    const k = `${r.date}|${r.exercise_type}|${v}`; if (seen.has(k)) continue;
    seen.add(k); t += v;
  }
  return t;
}
function sumDistance(recs) { return recs.reduce((a, r) => a + (Number(r.detail?.distance_km) || 0), 0); }
export function progressOf(m, all, mon) {
  const rs = weekRecs(all, mon, m.exercise_type);
  if (m.metric === 'days') return new Set(rs.map(r => r.date)).size;
  if (m.metric === 'minutes') return Math.round(sumMinutes(rs));
  if (m.metric === 'distance_km') return Math.round(sumDistance(rs) * 10) / 10;
  return 0;
}
const isDone = (w, all, mon) => w?.status === 'accepted' && w.mission && progressOf(w.mission, all, mon) >= w.mission.target;
const fmt = (v, metric) => `${v}${METRICS[metric]?.unit || ''}`;

/* ---------- AI에게 줄 재료 ---------- */
export function missionStats(all, weeks, today) {
  const cur = mondayOf(today);
  const lines = [];
  for (let i = 0; i <= 8; i++) {
    const mon = addDays(cur, -7 * i), rs = weekRecs(all, mon);
    const byType = {};
    for (const r of rs) (byType[r.exercise_type] ||= []).push(r);
    const parts = Object.entries(byType).map(([t, x]) => {
      const km = sumDistance(x);
      return `${t} ${new Set(x.map(r => r.date)).size}일 ${Math.round(sumMinutes(x))}분${km ? ' ' + Math.round(km * 10) / 10 + 'km' : ''}`;
    });
    lines.push(`- ${i === 0 ? '이번 주(진행 중)' : i + '주 전'} ${mon}: 전체 ${new Set(rs.map(r => r.date)).size}일 ${Math.round(sumMinutes(rs))}분${parts.length ? ' / ' + parts.join(', ') : ''}`);
  }
  const past = Object.keys(weeks).filter(k => k < cur && weeks[k].status === 'accepted' && weeks[k].mission).sort().reverse().slice(0, 6)
    .map(k => { const m = weeks[k].mission; return `- ${k} "${m.title}" 목표 ${fmt(m.target, m.metric)}, 결과 ${fmt(progressOf(m, all, k), m.metric)} → ${isDone(weeks[k], all, k) ? '성공' : '실패'}`; });
  return { week_start: cur, stats: lines.join('\n'), past: past.join('\n') };
}

// AI 답 검사: 판정 가능한 후보만 남긴다
export function cleanMissions(list, types) {
  return (Array.isArray(list) ? list : []).map((x, i) => ({
    level: LEVELS.includes(x?.level) ? x.level : LEVELS[i] || '추천',
    title: String(x?.title || '').slice(0, 40),
    reason: String(x?.reason || '').slice(0, 200),
    metric: x?.metric,
    target: Math.round(Number(x?.target) * 10) / 10,
    exercise_type: x?.exercise_type && types.includes(x.exercise_type) ? x.exercise_type : null,
  })).filter(x => x.title && METRICS[x.metric] && x.target > 0).slice(0, 3);
}

/* ---------- 화면 ---------- */
const STAR = '<svg viewBox="0 0 24 24" class="star" aria-hidden="true"><path d="M12 2.8l2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3L2.9 9.5l6.3-.9z"/></svg>';
const LOCK = '<svg viewBox="0 0 24 24" class="lock" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const medal = (b, size = 28) => b ? `<svg viewBox="0 0 32 32" width="${size}" height="${size}" class="medal" aria-label="${b.name}색 뱃지"><path d="M10 2h4l3 8h-4zM22 2h-4l-3 8h4z" fill="#0f766e" opacity=".75"/><circle cx="16" cy="20" r="10" fill="${b.color}"/><circle cx="16" cy="20" r="7" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="1.5"/><path d="M16 15.5l1.4 2.9 3.1.4-2.3 2.2.6 3.1-2.8-1.5-2.8 1.5.6-3.1-2.3-2.2 3.1-.4z" fill="#fff" fill-opacity=".9"/></svg>` : '';

export async function renderMissions(el, { all, today, recommend, openModal, closeModal }) {
  const data = await loadMissions();
  const cur = mondayOf(today);
  let w = data.weeks[cur];

  const draw = () => {
    w = data.weeks[cur];
    el.innerHTML = `<div class="ms-top ${hidden ? 'off' : ''}">${topCard()}${shelf()}</div>${path()}
      <button class="ms-fab ${hidden ? 'off' : ''}" id="ms-badges" aria-label="내 뱃지 보기">${medal(BADGE[3], 34)}</button>`;
    bind();
  };

  // 이번 주 카드
  function topCard() {
    const head = `<div class="card-h"><h3>이번 주 미션</h3><span class="muted">${weekLabel(cur)} · ${cur.slice(5).replace('-', '/')}~${addDays(cur, 6).slice(5).replace('-', '/')}</span></div>`;
    if (!w || w.status === 'loading' || (w.status === 'choosing' && !w.cands?.length)) {
      const loading = w?.status === 'loading';
      return `<section class="card mission-card">${head}
        <p class="muted">${loading ? 'AI가 최근 기록을 보고 이번 주 목표를 고르는 중이에요…' : '최근 기록을 보고 이번 주에 해 볼 만한 목표를 추천해 드려요.'}</p>
        ${w?.error ? `<p class="err">${esc(w.error)}</p>` : ''}
        <button class="btn primary block" id="ms-ask" ${loading ? 'disabled' : ''}>${loading ? '<span class="typing"><i></i><i></i><i></i></span>' : '이번 주 목표 추천받기'}</button></section>`;
    }
    if (w.status === 'choosing') {
      const c = w.cands[w.idx];
      return `<section class="card mission-card">${head}
        <div class="ms-cand">
          <span class="ms-level lv-${LEVELS.indexOf(c.level)}">${esc(c.level)}</span>
          <h4>${esc(c.title)}</h4>
          <p class="muted small">${esc(c.reason)}</p>
          <p class="ms-goal">목표 <b>${fmt(c.target, c.metric)}</b> <span class="muted small">${c.exercise_type ? esc(c.exercise_type) + ' ' : ''}${METRICS[c.metric].name} · 지금 ${fmt(progressOf(c, all, cur), c.metric)}</span></p>
        </div>
        <div class="actions"><button class="btn" id="ms-no">거절</button><button class="btn primary" id="ms-yes">수락</button></div>
        <p class="muted small ms-left">${w.idx + 1} / ${w.cands.length}번째 추천${w.idx < w.cands.length - 1 ? ' · 거절하면 다른 목표를 보여 드려요' : ''}</p></section>`;
    }
    if (w.status === 'rest') {
      return `<section class="card mission-card">${head}
        <p>이번 주는 미션 없이 쉬어가요.</p>
        <button class="btn block" id="ms-ask">다시 추천받기</button></section>`;
    }
    const m = w.mission, p = progressOf(m, all, cur), done = p >= m.target;
    const pct = Math.min(100, Math.round(p / m.target * 100));
    return `<section class="card mission-card ${done ? 'done' : ''}">${head}
      <h4 class="ms-title">${done ? STAR : ''}${esc(m.title)}</h4>
      <div class="ms-bar"><span style="width:${pct}%"></span></div>
      <p class="ms-goal"><b>${fmt(p, m.metric)}</b> / ${fmt(m.target, m.metric)} <span class="muted small">${m.exercise_type ? esc(m.exercise_type) + ' ' : ''}${METRICS[m.metric].name}</span></p>
      <p class="small ${done ? '' : 'muted'}">${done ? '이번 주 미션 성공! 별을 받았어요.' : `${fmt(Math.round((m.target - p) * 10) / 10, m.metric)} 남았어요. 기록은 채팅에서 하면 자동으로 반영돼요.`}</p></section>`;
  }

  // 이번 달 뱃지
  // 내 뱃지: 미션을 시작한 달부터 이번 달까지 달마다 받은 뱃지
  function showBadges() {
    const keys = Object.keys(data.weeks).filter(k => data.weeks[k].status === 'accepted');
    const months = [];
    const first = [...keys.map(monthOf), monthOf(cur)].sort()[0];
    for (let m = monthOf(cur); m >= first; ) {
      months.push(m);
      const [y, mo] = m.split('-').map(Number);
      m = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
    }
    const cnt = m => keys.filter(k => monthOf(k) === m && isDone(data.weeks[k], all, k)).length;
    const tally = [0, 0, 0, 0];
    months.forEach(m => tally[Math.min(cnt(m), 3)]++);
    const rows = months.map(m => {
      const n = cnt(m), b = badgeOf(n), now = m === monthOf(cur);
      return `<div class="bd-row">${b ? medal(b, 36) : '<span class="medal-empty sm"></span>'}
        <div><b>${m.slice(0, 4)}년 ${Number(m.slice(5))}월${now ? ' <span class="bd-now">진행 중</span>' : ''}</b>
        <span class="muted small">미션 성공 ${n}번 · ${b ? b.name + '색 뱃지' : '뱃지 없음'}</span></div></div>`;
    }).join('');
    const s = openModal(`<h2>내 뱃지</h2>
      <div class="bd-sum">${[3, 2, 1].map(i => `<div>${medal(BADGE[i], 30)}<b>${tally[i]}</b><span class="muted small">${BADGE[i].name}</span></div>`).join('')}</div>
      <div class="bd-list">${rows}</div>
      <p class="muted small">한 달에 미션을 1번 성공하면 동, 2번 은, 3번 이상 금색 뱃지예요.</p>
      <div class="actions"><button class="btn" id="bd-close">닫기</button></div>`);
    s.querySelector('#bd-close').addEventListener('click', closeModal);
  }

  function shelf() {
    const month = monthOf(cur);
    const n = Object.keys(data.weeks).filter(k => monthOf(k) === month && isDone(data.weeks[k], all, k)).length;
    const b = badgeOf(n), next = n < 3 ? BADGE[n + 1] : null;
    return `<section class="card ms-shelf">${b ? medal(b, 40) : '<span class="medal-empty"></span>'}
      <div><b>${Number(month.slice(5))}월 미션 성공 ${n}번</b><span class="muted small">${b ? `${b.name}색 뱃지를 받았어요. ` : ''}${next ? `한 주 더 성공하면 ${next.name}색 뱃지` : '이번 달 최고 뱃지예요'}</span></div></section>`;
  }

  // 주차별 길
  function path() {
    const marked = Object.keys(data.weeks).filter(k => data.weeks[k].status === 'accepted').sort();
    const firstMonth = [marked[0] ? monthOf(marked[0]) : monthOf(cur), monthOf(cur)].sort()[0];
    let mon = mondayOf(firstMonth + '-01');
    while (monthOf(mon) < firstMonth) mon = addDays(mon, 7);
    const weeks = [];
    for (; mon <= addDays(cur, 14) && weeks.length < 80; mon = addDays(mon, 7)) weeks.push(mon);

    const W = 300, X = [150, 220, 150, 80], ROW = 104, HEAD = 56;
    let y = 8, i = 0, lastMonth = '';
    const items = [], pts = [];
    for (const k of weeks) {
      const mk = monthOf(k);
      if (mk !== lastMonth) {
        const n = weeks.filter(x => monthOf(x) === mk && isDone(data.weeks[x], all, x)).length;
        items.push(`<div class="ms-month" style="top:${y}px"><span>${mk.slice(0, 4)}년 ${Number(mk.slice(5))}월</span>${medal(badgeOf(n), 26)}</div>`);
        y += HEAD; lastMonth = mk;
      }
      const cx = X[i % 4], cy = y + 36; i++;
      pts.push([cx, cy]);
      const wk = data.weeks[k], future = k > cur, now = k === cur;
      let cls = 'none', inner = `<b>${weekNo(k)}</b>`, ring = '';
      if (future) { cls = 'future'; inner = LOCK; }
      else if (isDone(wk, all, k)) { cls = 'star'; inner = STAR; }
      else if (wk?.status === 'accepted') {
        const pct = Math.min(100, Math.round(progressOf(wk.mission, all, k) / wk.mission.target * 100));
        cls = now ? 'doing' : 'fail';
        if (now) ring = ` style="--p:${pct}"`;
      } else if (wk?.status === 'rest') cls = 'rest';
      if (now) cls += ' now';
      items.push(`<button class="ms-node ${cls}" data-week="${k}" style="left:${cx - 32}px;top:${cy - 32}px"${ring} ${future ? 'disabled' : ''} aria-label="${weekLabel(k)}">${inner}</button>
        <span class="ms-cap ${now ? 'now' : ''}" style="left:${cx - 50}px;top:${cy + 36}px">${now ? '이번 주' : weekLabel(k)}</span>`);
      y += ROW;
    }
    let d = '';
    pts.forEach(([x, yy], j) => {
      if (!j) { d = `M${x},${yy}`; return; }
      const [px, py] = pts[j - 1], my = (py + yy) / 2;
      d += ` C${px},${my} ${x},${my} ${x},${yy}`;
    });
    const nowIdx = weeks.indexOf(cur);
    const doneD = pts.slice(0, nowIdx + 1).reduce((s, [x, yy], j) => {
      if (!j) return `M${x},${yy}`;
      const [px, py] = pts[j - 1], my = (py + yy) / 2;
      return s + ` C${px},${my} ${x},${my} ${x},${yy}`;
    }, '');
    return `<section class="ms-path" style="height:${y + 10}px;width:${W}px">
      <svg width="${W}" height="${y + 10}" class="ms-road" aria-hidden="true">
        <path d="${d}" class="road-edge"/><path d="${d}" class="road"/><path d="${doneD}" class="road-done-edge"/><path d="${doneD}" class="road-done"/><path d="${d}" class="road-line"/></svg>
      ${items.join('')}</section>`;
  }

  async function ask() {
    data.weeks[cur] = { status: 'loading' }; draw();
    try {
      inflight ||= recommend(missionStats(all, data.weeks, today)).finally(() => { inflight = null; });
      const cands = await inflight;
      if (!cands.length) throw new Error('추천을 만들지 못했어요. 다시 눌러 주세요.');
      data.weeks[cur] = { status: 'choosing', cands, idx: 0, at: new Date().toISOString() };
      await saveMissions(data);
    } catch (e) {
      data.weeks[cur] = { status: 'choosing', cands: [], error: e.message || String(e) };
    }
    draw();
  }

  function toggle(v = !hidden) {
    hidden = v;
    el.querySelector('.ms-top')?.classList.toggle('off', hidden);
    el.querySelector('.ms-fab')?.classList.toggle('off', hidden);
  }

  function bind() {
    // (카드·버튼·주차 원이 아닌 빈 곳을 누르면 미션 카드 숨기기/보이기)
    el.querySelector('#ms-badges')?.addEventListener('click', showBadges);
    el.onclick = e => { if (!e.target.closest('.ms-top, .ms-node, button, .sheet')) toggle(); };
    el.querySelector('#ms-ask')?.addEventListener('click', ask);
    el.querySelector('#ms-yes')?.addEventListener('click', async () => {
      data.weeks[cur] = { ...w, status: 'accepted', mission: w.cands[w.idx], accepted_at: new Date().toISOString() };
      await saveMissions(data); draw();
    });
    el.querySelector('#ms-no')?.addEventListener('click', async () => {
      if (w.idx < w.cands.length - 1) data.weeks[cur] = { ...w, idx: w.idx + 1 };
      else data.weeks[cur] = { ...w, status: 'rest' };
      await saveMissions(data); draw();
    });
    el.querySelectorAll('.ms-node').forEach(b => b.addEventListener('click', () => {
      const k = b.dataset.week, wk = data.weeks[k];
      if (k === cur) { toggle(false); return; }
      let body = '<p class="muted">이 주에는 미션이 없었어요.</p>';
      if (wk?.status === 'accepted' && wk.mission) {
        const m = wk.mission, p = progressOf(m, all, k), ok = p >= m.target;
        body = `<p class="ms-title">${ok ? STAR : ''}<b>${esc(m.title)}</b></p>
          <p>${fmt(p, m.metric)} / ${fmt(m.target, m.metric)} <span class="muted small">${m.exercise_type ? esc(m.exercise_type) + ' ' : ''}${METRICS[m.metric].name}</span></p>
          <p class="${ok ? '' : 'muted'}">${ok ? '성공한 주예요.' : '아쉽게 목표에 못 미쳤어요.'}</p>`;
      } else if (wk?.status === 'rest') body = '<p class="muted">쉬어간 주예요.</p>';
      const s = openModal(`<h2>${weekLabel(k)} <span class="muted small">${k.slice(5).replace('-', '/')}~${addDays(k, 6).slice(5).replace('-', '/')}</span></h2>${body}
        <div class="actions"><button class="btn" id="ms-close">닫기</button></div>`);
      s.querySelector('#ms-close').addEventListener('click', closeModal);
    }));
  }

  draw();
  if (!w) ask(); // 이번 주 처음 열면 바로 추천
}
