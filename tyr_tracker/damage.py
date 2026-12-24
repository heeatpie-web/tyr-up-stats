"""Who dealt each loss of health, worked out from the running totals the game sends.

The game never says who hit whom, but about once a second it sends every player's total
Damage and DamageTaken, and those totals add up to the scoreboard exactly. A jump in one
player's damage is the sum of the health their targets lost in the last second or so, so
the amounts work like fingerprints: 579 lost by Helio and +579 for Maul is the same hit.
That covers rams, fire, mines and missiles as well, which leave no traced shell behind.

`proof` on a hit says how its source is known:
  kill    the game names the killer of the killing blow
  total   one player's damage total rose by exactly this much (or by this and other losses)
  likely  several players' totals fit; the best fit by shell, distance and time was taken
  near    nothing fits (or an old replay without the log): the nearest enemy, a guess
"""
import itertools
import math

BEFORE, AFTER = 1.8, 0.3   # seconds a total can lag, or lead, the loss it counts
MOST = 4                   # losses one jump may bundle
POOL = 9                   # losses looked at per jump, so the subsets stay few
RAM_REACH = 2200           # cm between tank centres for a ram: two hulls end to end, and up to a second of old position
RAM_WINDOW = (-0.4, 4.0)   # seconds after the ability cue that a ram can land
MISSILE = 150                  # damage of one stuck missile going off (GameData, Fuse)
MISSILE_WINDOW = (-0.5, 0.9)   # seconds from a missile going off to the loss of health it caused
MISSILE_REACH = 2500           # cm between it and the tank's middle when it wasn't on that tank: an assumption


def log(stats):
    """{dealt, taken}: [[seconds, player, amount]], every rise of the two running totals."""
    from .spotting import _deltas
    return {name: [[round(t, 2), who, amount] for t, who, amount in _deltas(stats, column)]
            for name, column in (("dealt", "damage"), ("taken", "damage_taken"))}


def _shot_fits(shots, name, loss):
    return any(s.get("by") == name and s.get("end") is not None and abs(s["end"] - loss["t"]) <= 0.6
               and s.get("x1") is not None and loss["x"] is not None
               and math.hypot(s["x1"] - loss["x"], s["y1"] - loss["y"]) <= 1800 for s in shots)


def _rams(telemetry):
    """{player: [seconds]} the Ram ability started."""
    c, out = (telemetry or {}).get("cue_log") or {}, {}
    for t, who, tag in c.get("ev") or ():
        if c["tags"][tag] == "CommanderAbilities.Ram":
            out.setdefault(c["players"][who], []).append(t)
    return out


def _rammed(rams, tracks, who, h):
    if h["x"] is None or not any(RAM_WINDOW[0] <= h["t"] - t <= RAM_WINDOW[1] for t in rams.get(who, ())):
        return False
    there = tracks.at(who, h["t"])
    return bool(there) and math.hypot(there[0] - h["x"], there[1] - h["y"]) <= RAM_REACH


def attribute(hit_list, players, tracks, telemetry):
    """Name the source of every hit in place, and add the hits the health bars missed: when a
    tank was out of sight its health was not sent, but its damage-taken total still rose.
    Returns the damage no victim is known for: [{t, source, source_tank, amount}]."""
    found = (telemetry or {}).get("damage_log") or {}
    dealt = found.get("dealt") or []
    rams = _rams(telemetry)
    shots = [s for s in (telemetry or {}).get("shots") or () if s.get("by")]
    team = {p["name"]: p["team"] for p in players}
    tank = {p["name"]: p["tank"] for p in players}
    for h in hit_list:
        h["proof"] = "kill" if h.get("exact") else "near"
    if not dealt:
        return []

    def cost(who, losses):
        """Lower is a better story: a shell of theirs landed there, close by, soon before."""
        c = 0.0
        for h in losses:
            c += abs(h["t"] - when) * 0.2
            if _shot_fits(shots, who, h):
                c -= 2
            there = tracks.at(who, h["t"])
            c += 0.6 if there is None or h["x"] is None else min(1.5, math.hypot(there[0] - h["x"], there[1] - h["y"]) / 40_000)
        return c + 1.2 * (len(losses) - 1)

    options = []   # (cost, jump, losses)
    for j, (when, who, amount) in enumerate(dealt):
        if team.get(who) is None:
            continue
        pool = [(i, h) for i, h in enumerate(hit_list)
                if h["team"] is not None and h["team"] != team[who] and -AFTER <= when - h["t"] <= BEFORE and h["amount"] <= amount + 1
                and (not h.get("exact") or h["source"] == who)]
        pool = sorted(pool, key=lambda q: abs(when - q[1]["t"]))[:POOL]
        for size in range(1, min(MOST, len(pool)) + 1):
            for some in itertools.combinations(pool, size):
                if abs(sum(h["amount"] for _, h in some) - amount) <= size:
                    options.append((cost(who, [h for _, h in some]), j, tuple(i for i, _ in some)))
    options.sort()
    rivals = {}    # loss -> the players whose totals could explain it
    for _, j, some in options:
        for i in some:
            rivals.setdefault(i, set()).add(dealt[j][1])
    used, done = set(), set()

    def give(i, who, proof):
        h = hit_list[i]
        used.add(i)
        there = tracks.at(who, h["t"])
        h["source"], h["source_tank"] = who, tank.get(who)
        h["from"] = [round(there[0]), round(there[1])] if there else None
        h["range"] = round(math.hypot(there[0] - h["x"], there[1] - h["y"])) if there and h["x"] is not None else None
        if h["proof"] != "kill":
            h["proof"] = proof

    for _, j, some in options:
        if j in done or used.intersection(some):
            continue
        done.add(j)
        for i in some:
            give(i, dealt[j][1], "total" if len(rivals[i]) == 1 else "likely")

    # What is left of a jump may still cover losses it only partly explains: some of its
    # damage went to a tank the replay had lost sight of.
    unseen = []
    for j, (when, who, amount) in enumerate(dealt):
        if j in done or team.get(who) is None:
            continue
        left = amount
        for i, h in sorted(enumerate(hit_list), key=lambda q: -q[1]["amount"]):
            if i in used or h["team"] in (None, team[who]) or not -AFTER <= when - h["t"] <= BEFORE or h["amount"] > left + 1:
                continue
            if h.get("exact") and h["source"] == who or _shot_fits(shots, who, h) or _rammed(rams, tracks, who, h):
                give(i, who, "likely")
                left -= h["amount"]
        if left > 1:
            unseen.append({"t": when, "source": who, "source_tank": tank.get(who), "amount": left})
    # A damage-taken jump, less the losses already seen for that tank, is what its health bar missed.
    gaps = []
    for when, who, amount in found.get("taken") or ():
        seen = sum(h["amount"] for h in hit_list if h["victim"] == who and -AFTER <= when - h["t"] <= 1.1)
        if team.get(who) is not None and amount - seen > 1:
            gaps.append([when, who, amount - seen])
    rest = []
    for u in unseen:
        fits = [g for g in gaps if team[g[1]] != team[u["source"]] and abs(g[0] - u["t"]) <= 1.1 and abs(g[2] - u["amount"]) <= 2]
        if not fits:
            rest.append(u)
            continue
        g = min(fits, key=lambda g: abs(g[0] - u["t"]))
        gaps.remove(g)
        at, there = tracks.at(g[1], u["t"]), tracks.at(u["source"], u["t"])
        hit_list.append({"t": u["t"], "victim": g[1], "team": team[g[1]], "amount": u["amount"],
                         "x": at[0] if at else None, "y": at[1] if at else None,
                         "source": u["source"], "source_tank": u["source_tank"],
                         "range": round(math.hypot(at[0] - there[0], at[1] - there[1])) if at and there else None,
                         "from": [round(there[0]), round(there[1])] if there else None,
                         "proof": "total" if len(fits) == 1 else "likely", "unseen": True})
    hit_list.sort(key=lambda h: h["t"])
    return rest


def mark_rams(hit_list, tracks, telemetry):
    """Set how="ram" on damage a Maul dealt by ramming: its own Ram cue, bumper to bumper, no shell."""
    rams = _rams(telemetry)
    shots = [s for s in (telemetry or {}).get("shots") or () if s.get("by")]
    for h in hit_list:
        if h.get("proof") != "near" and h["source"] and _rammed(rams, tracks, h["source"], h) and not _shot_fits(shots, h["source"], h):
            h["how"] = "ram"


def mark_missiles(hit_list, players, tracks, telemetry):
    """Set how="missile" on damage that is only stuck missiles going off, and credit whoever fired them.
    A missile does nothing when it lands: it sticks, and hurts when it is set off, seconds or minutes later.
    A killing blow is left alone: what was left of the health says nothing about what took it."""
    gone = [g for g in (telemetry or {}).get("gloms") or () if g.get("popped") and g.get("end") is not None]
    tank = {p["name"]: p["tank"] for p in players}
    for h in hit_list:
        n = round(h["amount"] / MISSILE)
        if h.get("unseen") or h["proof"] == "kill" or n < 1 or abs(h["amount"] - n * MISSILE) > 2:
            continue
        near = [g for g in gone if MISSILE_WINDOW[0] <= h["t"] - g["end"] <= MISSILE_WINDOW[1]
                and (g.get("on") == h["victim"] or h["x"] is not None and math.hypot(g["x"] - h["x"], g["y"] - h["y"]) <= MISSILE_REACH)]
        if n > len(near):
            continue
        h["how"] = "missile"
        owners = {g.get("owner") for g in near}
        if h["proof"] in ("near", "likely") and len(owners) == 1 and None not in owners and h["source"] not in owners:
            who = owners.pop()
            there = tracks.at(who, h["t"])
            h.update(source=who, source_tank=tank.get(who), proof="likely",
                     range=round(math.hypot(there[0] - h["x"], there[1] - h["y"])) if there and h["x"] is not None else None)
            h["from"] = [round(there[0]), round(there[1])] if there else None
