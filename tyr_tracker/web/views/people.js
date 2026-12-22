// Matchups: who you win with, and which enemy tanks give you trouble.
import { el, state, drill, honest, num, plural, rateText, tipOn } from '../core.js';
import { card, empty, note, segmented } from '../ui.js';
import { rangeRows, divergingBars, tableView, rangeDot } from '../charts.js';

export default function people() {
  const d = state.data, rows = d.teammates, again = rows.filter(r => r.games > 1), once = rows.filter(r => r.games === 1), base = honest(d.total)?.mid;
  const mate = r => ({ label: r.name, r, sub: [r.squad ? 'squad' : null, r.my_damage != null ? `you ${num(r.my_damage)} dmg` : null].filter(Boolean).join(' · ') || null, open: () => drill('teammate', r.name) });
  const foes = (d.opponents ?? []).filter(r => r.games > 1), foesOnce = (d.opponents ?? []).filter(r => r.games === 1);
  const hard = [...foes].sort((a, b) => a.score - b.score || b.games - a.games), mateOf = new Map(rows.map(r => [r.name, r]));
  const foe = r => { const m = mateOf.get(r.name); return { label: r.name, r, sub: `${m ? `with you ${rateText(m)} (${m.games}) · ` : ''}kills ${r.killed_you}–${r.you_killed}` }; };
  const killers = d.against.filter(r => r.killed_you || r.you_killed).sort((a, b) => (b.killed_you - b.you_killed) - (a.killed_you - a.you_killed));
  // Everyone met on both sides, their two records next to each other.
  let order = 'games';
  const both = d.both ?? [];
  const ORDER = { games: (a, b) => Math.min(b.with.games, b.against.games) - Math.min(a.with.games, a.against.games) || b.games - a.games, ally: (a, b) => b.gap - a.gap, enemy: (a, b) => a.against.score - b.against.score || b.against.games - a.against.games };
  const side = (r, cls) => { const h = honest(r); return el('span', { class: 'wa-side' }, el('b', {}, rateText(r)), el('small', {}, `n=${r.games}`), h?.low == null ? null : el('i', { class: 'wa-track', 'aria-hidden': 'true' }, el('i', { class: `f-${cls}`, style: `left:${h.low * 100}%;width:${Math.max(2, (h.high - h.low) * 100)}%` }))); };
  const bothBody = el('div', {}), bothActions = el('div', {});
  const paintBoth = () => {
    bothActions.replaceChildren(segmented('Sort by', [['games', 'Met most on both'], ['ally', 'Better with you'], ['enemy', 'Worst to face']], order, v => { order = v; paintBoth(); }, { small: true }));
    const line = r => el('div', { class: 'wa-row' + (r.with.games < 3 || r.against.games < 3 ? ' is-few' : ''), ...tipOn([r.name, `On your team: ${plural(r.with.games, 'game')}, ${r.with.wins} won, ${r.with.losses} lost${r.with.unknown ? `, ${r.with.unknown} unknown` : ''}`, `Against you: ${plural(r.against.games, 'game')}, you won ${r.against.wins}, lost ${r.against.losses}${r.against.unknown ? `, ${r.against.unknown} unknown` : ''}`, `They killed you in ${r.killed_you}, you killed them in ${r.you_killed}`, 'Click for your games together'], () => drill('teammate', r.name)), tabindex: 0, role: 'button' },
      el('span', { class: 'wa-name' }, r.name), side(r.with, 'ally'), side(r.against, 'enemy'), el('span', { class: 'num wa-kills' }, `${r.killed_you} · ${r.you_killed}`));
    const rows2 = [...both].sort(ORDER[order]);
    bothBody.replaceChildren(el('div', { class: 'wa-rows' }, el('div', { class: 'wa-row wa-head' }, el('span', {}, 'Player'), el('span', {}, 'You win with them'), el('span', {}, 'You win against them'), el('span', {}, 'Killed you · you them')), rows2.slice(0, 12).map(line)),
      rows2.length > 12 ? el('details', { class: 'table-view' }, el('summary', {}, `${rows2.length - 12} more`), el('div', { class: 'wa-rows' }, rows2.slice(12).map(line))) : null);
  };
  if (both.length) paintBoth();
  return [el('div', { class: 'grid' },
    both.length ? card({ eyebrow: 'Both sides', title: 'With you and against you', cls: 'span-2', actions: bothActions,
      summary: `${plural(both.length, 'player')} who ${both.length === 1 ? 'has' : 'have'} been your teammate and your enemy. Both columns are your win rate. Faded rows have under 3 games on one side.` }, bothBody) : null,
    card({ eyebrow: 'Teammates', title: 'Best and worst teammates',
      summary: 'Best first. Players with few games sit closer to the middle, because one win says little. Click a name for your games together.' },
    again.length > 14 ? [rangeRows(again.slice(0, 6).map(mate), { base }), el('div', { class: 'eyebrow sub' }, 'Worst'), rangeRows(again.slice(-6).map(mate), { base }), el('details', { class: 'table-view' }, el('summary', {}, `${again.length - 12} in between`), rangeRows(again.slice(6, -6).map(mate), { base }))] : again.length ? rangeRows(again.map(mate), { base }) : empty('You haven\'t had the same teammate twice yet.', 'Teammates appear from matches with a replay.'),
    once.length ? el('details', { class: 'table-view' }, el('summary', {}, `Played with once (${once.length})`), rangeRows(once.map(mate), { base })) : null),
    card({ eyebrow: 'Opponents', title: 'Worst enemies',
      summary: 'Your win rate when this player is on the other team, hardest first. Few games are pulled toward the middle, because one loss says little. "With you" is your win rate as teammates; kills are theirs on you, then yours on them.' },
    hard.length ? [rangeRows(hard.slice(0, 13).map(foe), { base }), hard.length > 13 ? el('details', { class: 'table-view' }, el('summary', {}, `${hard.length - 13} more`), rangeRows(hard.slice(13).map(foe), { base })) : null] : empty('You haven\'t faced the same player twice yet.', 'Opponents appear from matches with a replay.'),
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
