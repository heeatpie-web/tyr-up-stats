// Matchups: who you win with, and which enemy tanks give you trouble.
import { el, state, drill, honest, num, plural, rateText } from '../core.js';
import { card, empty, note } from '../ui.js';
import { rangeRows, divergingBars, tableView, rangeDot } from '../charts.js';

export default function people() {
  const d = state.data, rows = d.teammates, again = rows.filter(r => r.games > 1), once = rows.filter(r => r.games === 1), base = honest(d.total)?.mid;
  const mate = r => ({ label: r.name, r, sub: [r.squad ? 'squad' : null, r.my_damage != null ? `you ${num(r.my_damage)} dmg` : null].filter(Boolean).join(' · ') || null, open: () => drill('teammate', r.name) });
  const foes = (d.opponents ?? []).filter(r => r.games > 1), foesOnce = (d.opponents ?? []).filter(r => r.games === 1);
  const foe = r => ({ label: r.name, r, sub: `${r.tanks.join(', ')} · killed you ${r.killed_you} · you killed ${r.you_killed}` });
  const killers = d.against.filter(r => r.killed_you || r.you_killed).sort((a, b) => (b.killed_you - b.you_killed) - (a.killed_you - a.you_killed));
  return [el('div', { class: 'grid' },
    card({ eyebrow: 'Teammates', title: 'Best and worst teammates',
      summary: 'Best first. Players with few games sit closer to the middle, because one win says little. Click a name for your games together.' },
    again.length ? rangeRows(again.map(mate), { base }) : empty('You haven\'t had the same teammate twice yet.', 'Teammates appear from matches with a replay.'),
    once.length ? el('details', { class: 'table-view' }, el('summary', {}, `Played with once (${once.length})`), rangeRows(once.map(mate), { base })) : null),
    card({ eyebrow: 'Opponents', title: 'Enemy players',
      summary: 'Your record when this player is on the other team, kept apart from the teammates list (the same person can be in both). Hardest opponents first.' },
    foes.length ? rangeRows([...foes].sort((a, b) => (honest(a).mid ?? 0) - (honest(b).mid ?? 0) || b.games - a.games).slice(0, 40).map(foe), { base }) : empty('You haven\'t faced the same player twice yet.', 'Opponents appear from matches with a replay.'),
    foesOnce.length ? el('details', { class: 'table-view' }, el('summary', {}, `Faced once (${foesOnce.length})`), rangeRows(foesOnce.slice(0, 40).map(foe), { base })) : null),
    card({ eyebrow: 'Enemies', title: 'Enemy tanks', summary: 'Your record when each tank is on the other team, the ones you\'ve met most first. Click a tank for those games.' },
      d.against.length ? rangeRows([...d.against].sort((a, b) => b.games - a.games || (honest(a).mid ?? 0) - (honest(b).mid ?? 0)).map(r => ({ label: r.name, r, sub: `killed you ${r.killed_you} · you killed ${r.you_killed}`, open: () => drill('enemy', r.key) })), { base })
        : empty('This needs matches with a replay.')),
    killers.length ? card({ eyebrow: 'Kills', title: 'Trades with each tank', cls: 'span-2', summary: 'Left: times that tank killed you. Right: times you killed it. Tanks you lose trades to come first.' },
      divergingBars(killers.map(r => ({ label: r.name, left: r.killed_you, right: r.you_killed, open: () => drill('enemy', r.key),
        tip: [r.name, `Killed you ${plural(r.killed_you, 'time')}`, `You killed it ${plural(r.you_killed, 'time')}`, `Your win rate against it: ${rateText(r)} (n=${r.games})`, 'Click for those games'] })), { left: 'Killed you', right: 'You killed' }),
      tableView([{ head: 'Tank', cell: r => r.name }, { head: 'Games', num: true, cell: r => r.games }, { head: 'Win rate', num: true, cell: r => rateText(r) }, { head: 'Range', cell: rangeDot },
        { head: 'Killed you', num: true, cell: r => r.killed_you }, { head: 'You killed', num: true, cell: r => r.you_killed }], d.against, 'All enemy tanks as a table')) : null),
  note('Teammates and enemy tanks are known only from matches with a replay.')];
}
