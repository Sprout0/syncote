import type { NotebookMeta, TrackerElement } from '../types/schema.ts';
import {
  MOOD_EMOJI,
  MOOD_LEVELS,
  TRACKER_WEEKDAYS,
  TRACKER_WEEKDAYS_MON_FIRST,
  activeHabits,
  daysOfMonth,
  formatTrackerDate,
  formatTrackerMonth,
  formatTrackerWeek,
  todayBlockFontSize,
  weekBlockFontSize,
  getMood,
  getTracker,
  habitStreak,
  isHabitDone,
  monthCompletion,
  moodColor,
  resolveTrackerDate,
  resolveTrackerMonth,
  resolveTrackerWeek,
} from './tracker.ts';

/**
 * Draws a tracker block into a canvas box (0,0)–(bw,bh) the way the editor shows it, for
 * page previews and PDF export. Everything scales with the box width.
 */

export type TrackerNotebook = Pick<NotebookMeta, 'tracker' | 'dateMap'>;

const INK = '#1e293b';
const MUTED = '#64748b';
const LINE = 'rgba(30, 41, 59, 0.18)';
const SANS = 'system-ui, -apple-system, "Segoe UI", "Noto Sans KR", sans-serif';

function rrect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function font(ctx: CanvasRenderingContext2D, px: number, weight = 500): void {
  ctx.font = `${weight} ${Math.max(1, px)}px ${SANS}`;
}

function check(ctx: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = Math.max(1, s * 0.16);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x + s * 0.22, y + s * 0.52);
  ctx.lineTo(x + s * 0.42, y + s * 0.72);
  ctx.lineTo(x + s * 0.78, y + s * 0.3);
  ctx.stroke();
}

export function drawTrackerBlock(
  ctx: CanvasRenderingContext2D,
  el: TrackerElement,
  nb: TrackerNotebook,
  pageId: string,
  bw: number,
  bh: number,
): void {
  if (bw < 2 || bh < 2) return;
  const tracker = getTracker(nb);
  const habits = activeHabits(tracker);
  ctx.save();
  rrect(ctx, 0, 0, bw, bh, bw * 0.015);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.fill();
  ctx.strokeStyle = LINE;
  ctx.lineWidth = Math.max(0.5, bw * 0.0025);
  ctx.stroke();
  ctx.clip();
  ctx.textBaseline = 'middle';

  if (el.trackerType === 'habit-week') {
    const days = resolveTrackerWeek(el, nb, pageId);
    const fs = weekBlockFontSize(bw, bh, habits.length);
    const pad = fs * 0.7;
    ctx.fillStyle = INK;
    font(ctx, fs * 1.05, 700);
    ctx.fillText(formatTrackerWeek(days), pad, pad + fs * 0.6, bw - pad * 2);
    const nameW = Math.min(fs * 5, Math.max(fs * 2.5, bw * 0.22));
    const colW = (bw - pad * 2 - nameW) / 7;
    const rowH = fs * 1.85;
    const cellH = fs * 1.55;
    let y = pad + fs * 2.1;
    font(ctx, fs * 0.75, 500);
    ctx.textAlign = 'center';
    TRACKER_WEEKDAYS_MON_FIRST.forEach((w, i) => {
      ctx.fillStyle = i === 6 ? '#dc2626' : i === 5 ? '#2563eb' : MUTED;
      ctx.fillText(w, pad + nameW + (i + 0.5) * colW, y);
    });
    y += fs * 1.4;
    const row = (label: string, color: string, cell: (d: string, x: number, top: number, w: number) => void) => {
      if (y > bh) return;
      ctx.textAlign = 'left';
      ctx.fillStyle = color;
      font(ctx, fs * 0.9, 650);
      ctx.fillText(label, pad, y, nameW - fs * 0.3);
      days.forEach((d, i) => cell(d, pad + nameW + i * colW + colW * 0.08, y - cellH / 2, colW * 0.84));
      y += rowH;
    };
    row('기분', INK, (d, x, top, w) => {
      const mood = getMood(tracker, d);
      rrect(ctx, x, top, w, cellH, cellH * 0.28);
      if (mood) {
        ctx.fillStyle = moodColor(tracker, mood);
        ctx.fill();
        ctx.fillStyle = INK;
        ctx.textAlign = 'center';
        font(ctx, Math.min(fs, cellH * 0.75), 400);
        ctx.fillText(MOOD_EMOJI[mood], x + w / 2, top + cellH / 2 + fs * 0.05);
      } else {
        ctx.setLineDash([fs * 0.2, fs * 0.2]);
        ctx.strokeStyle = LINE;
        ctx.lineWidth = Math.max(0.5, fs * 0.06);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    });
    for (const h of habits) {
      row(h.name, h.color, (d, x, top, w) => {
        rrect(ctx, x, top, w, cellH, cellH * 0.2);
        if (isHabitDone(tracker, d, h.id)) {
          ctx.fillStyle = h.color;
          ctx.fill();
        } else {
          ctx.strokeStyle = LINE;
          ctx.lineWidth = Math.max(0.5, fs * 0.06);
          ctx.stroke();
        }
      });
    }
    ctx.restore();
    return;
  }

  if (el.trackerType === 'today') {
    const fs = todayBlockFontSize(bw, bh, habits.length);
    const pad = fs * 0.7;
    const dateKey = resolveTrackerDate(el, nb, pageId);
    let y = pad + fs * 0.6;
    ctx.fillStyle = INK;
    font(ctx, fs * 1.05, 700);
    ctx.fillText(dateKey ? formatTrackerDate(dateKey) : '날짜 없음', pad, y, bw - pad * 2);
    if (!dateKey) {
      ctx.restore();
      return;
    }
    y += fs * 1.6;
    const mood = getMood(tracker, dateKey);
    const d = fs * 2;
    font(ctx, fs, 400);
    [...MOOD_LEVELS].reverse().forEach((lv, i) => {
      const cx = pad + d / 2 + i * (d + fs * 0.3);
      ctx.beginPath();
      ctx.arc(cx, y, d / 2, 0, Math.PI * 2);
      ctx.fillStyle = mood === lv ? moodColor(tracker, lv) : 'rgba(30, 41, 59, 0.05)';
      ctx.fill();
      // Canvas applies the fill colour's alpha to colour emoji too
      ctx.fillStyle = INK;
      ctx.globalAlpha = mood === lv ? 1 : 0.4;
      ctx.textAlign = 'center';
      ctx.fillText(MOOD_EMOJI[lv], cx, y + fs * 0.05);
      ctx.globalAlpha = 1;
      ctx.textAlign = 'left';
    });
    y += d / 2 + fs * 0.9;
    const box = fs * 1.15;
    for (const h of habits) {
      if (y > bh) break;
      const done = isHabitDone(tracker, dateKey, h.id);
      rrect(ctx, pad, y - box / 2, box, box, box * 0.22);
      ctx.lineWidth = box * 0.12;
      ctx.strokeStyle = h.color;
      if (done) {
        ctx.fillStyle = h.color;
        ctx.fill();
        check(ctx, pad, y - box / 2, box);
      } else {
        ctx.stroke();
      }
      ctx.fillStyle = done ? MUTED : INK;
      font(ctx, fs, 500);
      const streak = habitStreak(tracker, h.id, dateKey);
      const nameX = pad + box + fs * 0.45;
      const streakW = streak >= 2 ? fs * 2.6 : 0;
      ctx.fillText(h.name, nameX, y, Math.max(1, bw - nameX - pad - streakW));
      if (streak >= 2) {
        ctx.fillStyle = '#ea580c';
        font(ctx, fs * 0.82, 700);
        ctx.textAlign = 'right';
        ctx.fillText(`🔥${streak}`, bw - pad, y);
        ctx.textAlign = 'left';
      }
      y += fs * 1.55;
    }
    ctx.restore();
    return;
  }

  const month = resolveTrackerMonth(el, nb, pageId);
  const days = daysOfMonth(month);

  if (el.trackerType === 'habit-month') {
    const fs = bw / (days.length + 9);
    const pad = fs * 0.7;
    ctx.fillStyle = INK;
    font(ctx, fs * 1.05, 700);
    ctx.fillText(`${formatTrackerMonth(month)} 습관`, pad, pad + fs * 0.6, bw - pad * 2);
    const nameW = Math.min(fs * 5.5, Math.max(fs * 2.5, bw * 0.16));
    const countW = fs * 2.8;
    const cellW = (bw - pad * 2 - nameW - countW) / days.length;
    const cell = Math.min(cellW * 0.86, fs * 1.4);
    let y = pad + fs * 1.9;
    font(ctx, fs * 0.72, 500);
    ctx.textAlign = 'center';
    days.forEach((d, i) => {
      const dow = new Date(`${d}T12:00:00`).getDay();
      ctx.fillStyle = dow === 0 ? '#dc2626' : dow === 6 ? '#2563eb' : MUTED;
      ctx.fillText(String(Number(d.slice(8))), pad + nameW + (i + 0.5) * cellW, y, cellW);
    });
    ctx.textAlign = 'left';
    y += fs * 1.3;
    for (const h of habits) {
      if (y > bh) break;
      ctx.fillStyle = h.color;
      font(ctx, fs, 650);
      ctx.fillText(h.name, pad, y, nameW - fs * 0.3);
      days.forEach((d, i) => {
        const x = pad + nameW + (i + 0.5) * cellW - cell / 2;
        rrect(ctx, x, y - cell / 2, cell, cell, cell * 0.2);
        if (isHabitDone(tracker, d, h.id)) {
          ctx.fillStyle = h.color;
          ctx.fill();
        } else {
          ctx.strokeStyle = LINE;
          ctx.lineWidth = Math.max(0.5, cell * 0.08);
          ctx.stroke();
        }
      });
      const stat = monthCompletion(tracker, h.id, month);
      ctx.fillStyle = '#475569';
      font(ctx, fs * 0.8, 650);
      ctx.fillText(`${stat.done}/${stat.days}`, bw - pad - countW + fs * 0.3, y, countW - fs * 0.3);
      y += Math.max(cell, fs) * 1.25;
    }
    ctx.restore();
    return;
  }

  // mood-month
  const fs = bw / 18;
  const pad = fs * 0.7;
  ctx.fillStyle = INK;
  font(ctx, fs * 1.05, 700);
  ctx.fillText(`${formatTrackerMonth(month)} 기분`, pad, pad + fs * 0.6, bw - pad * 2);
  const top = pad + fs * 1.6;
  const firstDow = new Date(`${days[0]}T12:00:00`).getDay();
  const rows = Math.ceil((firstDow + days.length) / 7);
  const gap = fs * 0.22;
  const colW = (bw - pad * 2) / 7;
  const headH = fs * 1.2;
  const rowH = Math.max(fs, (bh - top - pad - headH) / rows);
  font(ctx, fs * 0.78, 500);
  ctx.textAlign = 'center';
  TRACKER_WEEKDAYS.forEach((w, i) => {
    ctx.fillStyle = i === 0 ? '#dc2626' : i === 6 ? '#2563eb' : MUTED;
    ctx.fillText(w, pad + (i + 0.5) * colW, top + headH / 2);
  });
  days.forEach((d, i) => {
    const slot = firstDow + i;
    const x = pad + (slot % 7) * colW + gap / 2;
    const y = top + headH + Math.floor(slot / 7) * rowH + gap / 2;
    const cw = colW - gap;
    const ch = rowH - gap;
    const mood = getMood(tracker, d);
    rrect(ctx, x, y, cw, ch, fs * 0.3);
    if (mood) {
      ctx.fillStyle = moodColor(tracker, mood);
      ctx.fill();
    } else {
      ctx.strokeStyle = LINE;
      ctx.lineWidth = Math.max(0.5, fs * 0.06);
      ctx.stroke();
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = mood ? 'rgba(15, 23, 42, 0.75)' : MUTED;
    font(ctx, fs * 0.7, 500);
    ctx.fillText(String(Number(d.slice(8))), x + fs * 0.25, y + fs * 0.5);
    if (mood) {
      ctx.textAlign = 'center';
      ctx.fillStyle = INK;
      const ep = Math.min(fs * 1.05, ch * 0.5);
      font(ctx, ep, 400);
      ctx.fillText(MOOD_EMOJI[mood], x + cw / 2, Math.min(y + ch - ep * 0.6, y + ch / 2 + fs * 0.35));
    }
  });
  ctx.restore();
}
