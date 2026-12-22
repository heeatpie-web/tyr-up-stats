"""Where your team stood in your other games on a map, won and lost, next to one match.

Only games on the same map, from the same side, in the same mode and with a known result count, and the
match itself never does. This says what was different, not what caused it: tested on 107 past games, where a
team stood predicted the result no better than a coin flip (AUC 0.48 to 0.52).
"""

LEAST = 3  # wins, and losses, before there is anything to compare


def _clock(db, match_id):
    row = db.execute("SELECT json_extract(data, '$.telemetry.clock.t0') FROM match_extra WHERE match_id = ?", (match_id,)).fetchone()
    return row[0] if row else None


def _tracks(db, match_id, team, shift=0.0):
    """[[t, x, y, t, x, y, ...], ...]: whole metres (samples are stored in tenths), every 2 s, one list per tank of that team while it lives."""
    out = {}
    for name, t, x, y in db.execute(
            "SELECT k.name, s.t, s.x, s.y FROM sample_keys k JOIN match_samples s ON s.key = k.id"
            " JOIN match_players p ON p.match_id = k.match_id AND p.name = k.name"
            " WHERE k.match_id = ? AND p.team = ? AND s.x IS NOT NULL AND (s.hp IS NULL OR s.hp > 0) ORDER BY k.id, s.t", (match_id, team)):
        out.setdefault(name, []).extend((round(t + shift, 1), round(x / 10), round(y / 10)))
    return list(out.values())


def positions(db, me, match_id):
    """{wins, losses, least, own, games: [{won, tracks}]} or None when you didn't play the match."""
    row = db.execute("SELECT m.map, m.mode, p.team FROM matches m JOIN match_players p USING (match_id)"
                     " WHERE m.match_id = ? AND p.steam_id = ?", (match_id, me)).fetchone()
    if not row or row["map"] is None or row["team"] is None:
        return None
    others = db.execute("SELECT m.match_id, w.winner = p.team AS won FROM matches m JOIN match_winner w USING (match_id)"
                        " JOIN match_players p USING (match_id) WHERE p.steam_id = ? AND m.map = ? AND m.mode IS ? AND p.team = ?"
                        " AND m.match_id <> ? AND w.winner IS NOT NULL", (me, row["map"], row["mode"], row["team"], match_id)).fetchall()
    here, games = _clock(db, match_id), []
    for other in others:
        there = _clock(db, other["match_id"])   # the match clock starts a little earlier or later in every replay
        tracks = _tracks(db, other["match_id"], row["team"], here - there if here is not None and there is not None else 0.0)
        if tracks:
            games.append({"won": bool(other["won"]), "tracks": tracks})
    wins = sum(g["won"] for g in games)
    enough = min(wins, len(games) - wins) >= LEAST
    return {"map": row["map"], "wins": wins, "losses": len(games) - wins, "least": LEAST, "enough": enough,
            "own": _tracks(db, match_id, row["team"]), "games": games if enough else []}
