"""How to play each tank, reworded from public build posts in the Tyr Discord's
share-your-build forum (read December 2026). Ideas only: no names, no quotes.
Keys are the game's codenames, as in tanks.py."""

SOURCE = "Reworded from build posts in the Tyr Discord, December 2026. Community advice, not checked against your matches."

TIPS = {
    "Slow": [  # Helio
        "Helio is at its best brawling: keep the front plate angled and wiggle so shells bounce, then fire back fast.",
        "Bubble size and duration trade off: a short, large bubble is a push tool, a long one holds an area.",
        "On energy builds, raise the bubble when you're about to gain energy from it (taking or bouncing shots, hitting enemies), and avoid using it under about 50 energy unless you need the cover right now.",
        "Bubbles stall flanks and pushes, so drop them where the enemy wants to drive. They do not heal you over time.",
        "Gun depression is poor. Pure damage builds suit flat maps such as Core and Wind Valley; on hilly maps fight from level ground.",
        "Safe components are Duplicator, Calibration Agitator and Adaptive Hardening. Quick Slot and Hot Chamber hit harder but punish missed shots.",
        "Players agree Helio depends on the map more than any other heavy: tight walls and corridors (Core) suit it, while wide-open ground like Divide leaves it outranged, especially against artillery.",
        "Helio cannot afford to be flanked. Stay with your team and keep enclosed ground at your back, because the bubble does little in the open.",
    ],
    "Blink": [  # Alecto
        "Blink is the tank: use it to reposition and dodge, and chain it with drifting for speed.",
        "Ability builds keep energy flowing by landing module hits; Shell Charger or Momentum Imparter with HE gives burst.",
        "Energy-scaling builds want you to stay above half energy.",
    ],
    "Vtol": [  # Ikarus
        "Hit and run: burst, break line of sight, and let your quick unspotting do the rest.",
        "Flight attacks get better as the match thins out. Kestrels are easy prey, and HE plus a ram finishes tanks on about 800 health.",
        "F turns jet into glide and F again ends the glide. Pull up with S before you hit the ground; missing a shot beats tracking yourself.",
        "Stall in the air above an enemy when it's safe for extra volleys.",
        "Alecto, Tempest and Ranger are the main threats. Stealth versions are weaker on Core and Scorch.",
        "Aim for modules: tracked enemies give your team easy damage and you easy assists.",
    ],
    "Drone": [  # Kestrel
        "Hunt isolated, slower tanks: go in, get out, and don't go too deep.",
        "Build speed before you peek and use several pieces of cover for short, fast exposures.",
        "Don't be afraid to cross the map to clean up a lone enemy on the other side.",
        "Scout builds keep drones up, stay unseen and let the heavy hitters deal damage, but still dive weakened enemies.",
        "Take the energy and ammo pickups early so the enemy doesn't get them, and keep snipers marked for your team.",
    ],
    "Stealth": [  # Phantom
        "Spot early and take potshots at tracks and modules, keeping the enemy lit for your team.",
        "Cloak to get into position and again to get out; energy builds can start with two charges.",
        "Play forward bushes early, poke, and leave as soon as someone closes in. Players over-chase Phantoms, so lead them into your team.",
        "Sitting at long range is weaker since the camouflage changes; move between angles instead.",
    ],
    "Vanguard": [  # Fuse
        "Use speed and stealth to take the best sightlines before anyone else: the hill on Ravine, the cliff bushes on Divide, the centre bush by the ship lake on Fields, the centre tree on Wind Valley.",
        "Gloms trap heal nodes or your own position, slow chasers so you can escape, and stack damage on heavies.",
        "An energy shell through a glom can pay back more energy than it costs.",
        "Your gun and stealth are still the main tools; fast reloads make peek-a-boo work.",
    ],
    "Seeker": [
        "Early on take a forward bush, peek and reverse into cover. Use slopes, since reverse speed is poor, and save health for later.",
        "Mid game, flank to sides and rear, pick off stragglers and tanks retreating on low health.",
        "Late game, keep moving so the enemy can't track you, and use the ping for information. Seeker is strong in a last 1v1.",
    ],
    "CanOpener": [  # Arbalest
        "A glass cannon: huge damage from range that even heavies respect, but slow, with a long reload, so it can't trade for long.",
        "Fire, then move. Light shells help against moving targets and to finish low-health tanks.",
        "Keep the siege shot to cripple something you need to escape from or get past.",
    ],
    "Bush": [  # Ark
        "Usually played from the back line or a quiet flank.",
        "Use the high-damage rounds while standing still and accuracy rounds while moving.",
        "Speed builds build up first, then pop up in unexpected places for a few shots and leave.",
    ],
    "Ranger": [
        "An aggressive skirmisher that can take a beating; win the light-tank fights for map control.",
        "Cheap-ability builds can build a ramp out of spawn to launch slow teammates such as Atlas and Terrapin forward.",
        "Track-repair healing builds reward you for getting tracked, so you can push harder.",
    ],
    "Wall": [  # Rook
        "Rook draws attention: take good positions, move when needed, and keep shooting.",
        "Walls lock down a position quickly; drop them mid-fight, and use high ground to spot enemy snipers.",
        "Energy builds can raise several walls in a row.",
    ],
    "Recall": [  # Tempest
        "Tempest dies fast once spotted, so play flanks and opportunistic angles.",
        "Pop out at short to medium range, start Recall, and empty the five-shot clip before it pulls you back.",
        "Aim for tracks from the flank, or one track hit and lower plates from the front.",
        "Accuracy is poor: accuracy shells or components help, and module damage bonuses stack well across the clip.",
    ],
    "Healer": [  # Valor
        "Track the target with an accurate shell, then follow up with HE; the damage you deal fills energy for heals.",
        "Valor's armour is forgiving: angle it and favour hull rotation.",
        "The heal cooldown, not energy, is usually the limit, so time heals for after the threat is dealt with.",
    ],
    "Deadeye": [  # Parallax
        "A clean-up tank for the middle and end of the match: hit distracted, isolated or reloading enemies, then rotate before you're in danger.",
        "Don't trade health early and don't be the first thing the enemy sees.",
        "Firing before reaching full height lets you shoot and drop back before return fire.",
        "Quick forward, slow in reverse: plan your exit before you commit.",
    ],
    "Sonar": [  # Atlas
        "Scan constantly and make sure your team can act on what you see.",
        "Agility, module repair speed and extra shells pay off more than energy income for most builds.",
        "Damage builds trade health for damage and roll over soft targets.",
    ],
    "Sentinel": [  # Tricera
        "Not a frontline brawler: play hull-down or at mid range, guard flanks and stop pushes.",
        "Don't aim far downwards for long; it exposes the weak top of the turret.",
        "Make each shot count on modules while taking space slowly.",
    ],
    "Terrapin": [
        "Slow, so speed builds help you actually join fights.",
        "Drifting helps you bounce shots and turn quickly to peek.",
        "Energy builds are close to unkillable in tight spaces. Without a shell source, ask a teammate to grab ammo.",
    ],
    "Ram": [  # Maul
        "Ram the corners of enemy tanks, not head on, so you keep your speed.",
        "Flank by driving past, swap to big shells, shoot, swap back and keep moving.",
        "On Scorch the ram keystones can be a trap: shoot more and don't overextend.",
    ],
    "Brawler": [  # Fortis
        "A strong sidescraper: show the side armour at an angle and make enemies waste shots.",
        "Mines are best laid at or near full energy; percentage damage components work well.",
        "Momentum shells suit long corridors such as those on Wind Valley and Core.",
    ],
    "Burn": [  # Pyre
        "Energy-focused builds can play from range with utility nodes. Pyre is new, so there's little shared advice yet.",
    ],
}

GENERAL = [
    "Track the enemy before the big hit: a tracked tank can't dodge the follow-up.",
    "Energy and ammo pickups matter early; taking them also denies them.",
]


def for_tank(codename):
    return TIPS.get(codename, [])
