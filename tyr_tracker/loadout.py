"""Your own build, read from the game effects your client was sent when you spawned.

The game never sends the recording player's talent tags the way it does everyone
else's. But when your loadout is applied, the client is told about each game effect
(GE_*) your talents and components apply, and Stoke Games' GameData says which part
owns each effect. Only effects first seen within SPAWN_WINDOW of your spawn count,
only talents in your own tank's tree, and only effects GameData says a part applies
"on loadout applied". Talent points can't be told from this, only which talents.
"""
from . import gamedata

SPAWN_WINDOW = 1.0  # seconds after your tank first appeared
PLAYER_STATE = "BP_TyrPlayerState_C"


def recorder(state):
    """The PlayerState actor of the player who recorded the replay: the one sent on a
    channel only its owner gets. None unless exactly one."""
    classes = {rec.get("actorGuid"): rec.get("class") for rec in state.player_identity.values()}
    own = {o["actorGuid"] for o in state.channel_opens if o.get("ch") in state.owner_only_channels
           and classes.get(o.get("actorGuid")) == PLAYER_STATE}
    return own.pop() if len(own) == 1 else None


def spawn_time(state, actor):
    return min((t for t, carrier, pawn in state.avatar_links if carrier == actor and pawn), default=None)


def first_seen(state):
    """[(seconds, package path)] for every object path the replay introduced."""
    paths = state.guid_paths
    return [(t, paths[guid]) for guid, t in getattr(paths, "first", {}).items()
            if guid in paths and paths[guid].startswith("/Game/")]


def from_effects(seen, tank, spawn, index=None):
    """What the effects say about your build.

    talents: sorted talent names in your tree ('Talent011'), keystones left out, or None
      when an effect could belong to more than one of them.
    components: components whose loadout effect was seen at spawn.
    event_components: components that may have been used later in the match. Other
      players' effects reach you too, so these count only if your build has them."""
    index = index or gamedata.effects()
    if not tank or spawn is None or not index["loadout"]:
        return None
    prefix = f"{tank}."
    at_spawn = {path for t, path in seen if t <= spawn + SPAWN_WINDOW}
    talents, components, unsure = set(), set(), []
    for path in at_spawn:
        owners = index["loadout"].get(path, set())
        mine = {k for k in owners if k.startswith(prefix)}
        parts = {k for k in owners if "." not in k}
        for group, found in ((mine, talents), (parts, components)):
            if len(group) == 1:
                found.update(group)
            elif group:
                unsure.append((group, found))
    # A shared effect is fine when a part it belongs to is already known. Otherwise a
    # shared talent effect leaves the talents unknown; a shared component one is dropped.
    clear = all(group & found or found is not talents for group, found in unsure)
    later = {k for _, path in seen for k in index["any"].get(path, ()) if "." not in k} - components
    names = sorted(k[len(prefix):] for k in talents - index["keystones"])
    return {"talents": names if clear else None, "components": sorted(components),
            "event_components": sorted(later)}


def collect(state, players):
    """The recording player's loadout, or None. `players` are build_match's players
    with their shells already added."""
    actor = recorder(state)
    if actor is None:
        return None
    name = next((rec.get("name") for rec in state.player_identity.values()
                 if rec.get("actorGuid") == actor and rec.get("class") == PLAYER_STATE), None)
    me = next((p for p in players if p["name"] == name), None)
    if not me:
        return None
    found = from_effects(first_seen(state), me["tank"], spawn_time(state, actor)) or {
        "talents": None, "components": [], "event_components": []}
    keystone = me.get("main_talent")
    return {"player": name, "tank": me["tank"], "keystone": keystone.rsplit(".", 1)[-1] if keystone else None,
            "shells": me.get("shells") or [], **found}
