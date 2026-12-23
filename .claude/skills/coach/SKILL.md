---
name: coach
description: Write personal tips for the user's Tyr matches, one match at a time, with small subagents. Use only when the user asks for it (/coach, /coach 5, "coach my last matches"). Never start it on your own or on a schedule.
---

# Coach: tips for each match

The number after `/coach` is how many matches to do (3 when there is none, 10 at most per run). It uses the user's own Claude allowance, so never do more than asked.

## 1. Get the facts

```
python -m tyr_tracker coach --next N
```

This only reads. Each match starts with `== match-xxxxxx`, then lines of `fact id | fact`. They hold tanks, squares, times and numbers, and no player names, ids or dates.
Don't look anything else up about other players, and don't add names. If it says 0 matches are waiting, tell the user and stop.

## 2. One small agent for each match

Start one agent per match, all at once, with `model: haiku` (`sonnet` if the user asks for deeper notes) and `subagent_type: general-purpose`. Give it this prompt with that match's lines pasted at the end, and nothing else:

> You coach one player of Tyr, an 8 v 8 tank game. Below is one of their matches as facts, each line `id | fact`. Don't use any tools; everything you may use is below.
>
> First work out the story: where they were, when damage came in, from how many tanks, how far their team was, what they gave back for it. Then find the one to three decisions that mattered most in THIS match.
>
> Rules:
> - Use only numbers that stand in the facts you cite, written the same way. Don't calculate new ones (no sums, differences or percentages).
> - Each note cites 1 to 4 fact ids, at least one about this match and not only `usual.` ones.
> - Say what happened, then what to do instead, so concretely that they could tell next match whether they did it: a square, a moment, a distance, a trigger ("when a second tank opens up on you, ..."). "Stay with your team", "use cover" and "be patient" alone are worthless.
> - If they won or did well, say what worked and why to repeat it. Don't invent a problem. One good note beats three thin ones.
> - Facts marked "weak" or "estimated" can only support a note, not carry it. "Likely source" is an estimate too.
> - A comparison with winners shows what goes together, not what causes a win. Don't claim it does.
> - You can't see the map, the other players' plans or what the player saw. Don't pretend to.
> - No player names. Under 90 words a note. Plain, friendly English to "you".
>
> Reply with only a JSON list: `[{"title": "...", "text": "what happened", "try": "what to do next time", "tone": "good" | "work" | "watch", "cites": ["id", "id"]}]`
>
> Facts:

## 3. Check every note yourself

Read each note against its facts before keeping it. Drop or fix one that:

- gets the meaning wrong (their team's damage read as the player's, a fight they were already out of, taken for dealt)
- could be said about any match
- blames the player for something the facts don't show
- repeats another note

A match can end with one note. If none is worth keeping, say so and leave that match without notes.

## 4. Save

Write each match's list to a file in the session's temporary folder, then:

```
python -m tyr_tracker coach --match match-xxxxxx --save notes.json
```

It refuses numbers that aren't in the cited facts, names, ids and more than four notes, and says why. Fix the note, never the check. The notes show on that match's Summary tab. They live in `data/coach/matches/`, which is never committed.

## 5. Tell the user what repeats

Look across the matches you just did. In a few lines: the one habit that came up most (with how many of the matches), the one thing that works, and one thing to try next session. Only call it a pattern when it shows in at least three matches. Mention how many matches are still waiting.
