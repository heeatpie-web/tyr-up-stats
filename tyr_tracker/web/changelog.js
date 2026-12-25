// What each version brought, newest first, in words a player would use. The first entry must be the version in package.json
// (tests/changelog.test.cjs checks). It is shown once after an update and from Settings > About.
export const CHANGELOG = [
  { version: '0.7.5', title: 'Sharp clips, and MP4', groups: [
    ['Fixed', [
      'Exported videos no longer turn blurry for a moment every two seconds. It happened when a clip had to fit under a largest file size, even at 1080p and best quality.',
      'Clips that follow a tank up close on the flat map no longer have a pale cross over them. It was two lines of the map\'s squares, blown up.',
    ]],
    ['New', [
      'Clips and highlight reels are saved as MP4, which plays on phones and in most apps. The files are about half the size of the WebM ones for the same picture. It needs a graphics card that can make them; without one you get a WebM as before.',
    ]],
    ['Better', [
      'The export panel tries out short pieces of your clip to tell how large the file will be. Before, it could be off by half.',
      'The circles around tanks using an ability only show when names are off. With names on, the ability is already written beside the tank.',
    ]],
  ] },
  { version: '0.7.4', title: 'Insights opens much sooner', groups: [['Better', [
    'Insights shows its first cards within seconds and fills in the others as they are ready. With hundreds of matches the page could stay empty for close to a minute after starting the app.',
    'The app remembers what it worked out, so after a restart the slow pages are there at once if nothing is new. The first start of each day, of a new version or after new matches still works them out again.',
  ]]] },
  { version: '0.7.3', title: 'Ability counts put right', groups: [
    ['Fixed', [
      'Ability uses were counted wrong: Atlas, Fortis, Alecto, Parallax, Ranger, Tempest, Seeker, Terrapin and Rook showed far too few or none. Every use is now counted from the energy it costs, for all 20 tanks and both teams, in matches you already have too.',
      'Precision aiming is no longer counted as an ability.',
      'Ikarus and Kestrel no longer get one extra ability use at the start of a match.',
    ]],
    ['New', [
      'The Briefing shows how often each tank\'s ability gets used in a match: the average, the high end (the top 10% of games), the most in one match, and you.',
    ]],
    ['Better', [
      'Pages wait less for work in the background while the app reads a lot of new replays.',
    ]],
  ] },
  { version: '0.7.2', title: 'Less memory', groups: [['Better', [
    'The app uses much less memory while it is open. With about 200 matches, the part that works out your stats went from 560 MB to 230 MB, and it no longer grows by 2 MB with every match.',
  ]]] },
  { version: '0.7.1', title: 'Clean terrain lines, and energy on the map', groups: [['Better', [
    'The terrain lines on Divide, Expanse, Fields, Ravine and Scorch are drawn again as smooth, unbroken lines. They were blurry and full of gaps.',
    'Health bars on the map are bigger, with an energy bar under them like in the list beside the map: one piece per cast, and the casts a tank can pay for light up.',
    'In 3D, a tank\'s bars move aside together with its name, so tanks close together no longer cover each other\'s.',
    'Watching several matches in 3D one after another uses less graphics memory.',
    'Correction to the notes of 0.7.0: the app does not read your old replays again by itself. Matches you already had keep their result.',
  ]]] },
  { version: '0.7.0', title: 'Sharper maps, easier replays and smaller clips', groups: [
    ['Replays', [
      'Matches is now called Replays, and every match with a replay has a Watch button. New here? The first page shows how to start.',
      'All seven maps are sharper, with detailed bushes and without the grid lines.',
      'Your tank has a white outline and the others a dark one. An eye beside a tank means the other team can see it.',
      'Base captures show both teams\' percentage. In new matches a base at 100% now decides who won.',
      'Missiles do their damage when they go off, not when they stick.',
      'The game\'s loading-screen art is behind the heading of a match and the Briefing.',
    ]],
    ['Clips', [
      'The export panel sits beside the map, so it no longer covers the timeline. Less-used settings are under "More options".',
      'Pick the largest file you want, such as 20 MB for free Discord or 100 MB for a boosted server, and the clip is made to fit.',
      'The Action cam only shows hits on tanks that are in the picture.',
      'Clips set to "Tank names" or "No names" no longer show a player\'s name in the Action cam, on bubbles or on spotter lines.',
      'New sounds, also for missiles, rams, mines and abilities. Shots and hits that were silent have one now.',
    ]],
    ['Good to know', [
      'Matches read before this update keep the result they had. New ones use the new reading of base captures.',
      'TyrStats is asked for new numbers less often.',
      'Fixed: Insights didn\'t open before your first match, and a warning about a missing replay could show by mistake.',
    ]],
  ] },
  { version: '0.6.3', title: 'Bubbles measured in the game itself', groups: [['Better', [
    'Helio\'s bubbles are drawn at the size they have in the game: a quick pop at the start, then up to 13.3 m after 15 seconds, or 18 m with Repulsor Magnification. 0.6.2 drew them about 2 m too big.',
    'Bubbles on the map pulse once a second, like the real ones.',
  ]]] },
  { version: '0.6.2', title: 'Bubbles at their real size, and talents that were missing', groups: [['Better', [
    'Helio\'s bubbles grow on the map at the pace they were measured at in replays, and the count of bubbles with an enemy in their way uses the same size.',
    'Arbalest: each siege shot shows its bonus, which grows with every hit if you have Siege Amplification.',
    'Kestrel\'s drone shows as active while it scans, Parallax\'s raised turret is followed for as long as it is up, and Maul\'s longer ram counts.',
    'Loadouts show the points spent on Max Energy, and on how long a Helio\'s bubble lasts.',
  ]]] },
  { version: '0.6.1', title: 'How you use your ability, and what to fix next', groups: [['New', [
    'Right after a match is read, one line says what to do differently in the next one, and takes you to the moment. With the window closed it comes with the match notice.',
    'Energy bars are cut into one piece per cast, like in the game, and the casts you can pay for light up.',
    'Helio: how many bubbles had an enemy in or beside them, and enemies who sat still and hurt your team while a bubble was ready.',
    'A match\'s Summary shows when your ability was ready, when you cast it, and the fights it sat out. Click one to watch it.',
    'The session summary adds up your casts against what your energy and cooldown allowed.',
    'Insights compares you with others driving the same tank.',
    'Not available for Phantom, Kestrel, Ikarus, Terrapin, Fuse and Deadeye, or Atlas with Second Sense: replays don\'t say clearly when their cooldown starts.',
  ]]] },
  { version: '0.6.0', title: 'A new 3D map, and armor that follows the game\'s rule', groups: [
    ['3D replay', [
      'All seven maps have real-looking buildings, rocks, bushes and shadows. How tall they are is still a guess.',
      'Fields has its raised spine with both tunnels, and Expanse its bridge. Tanks drive over and under them.',
      'Energy, health and ammo pads show how far a capture is.',
      'Tanks cast shadows and show faintly when they are behind a building.',
      'Tanks have their gun barrels, Arbalest unfolds into siege mode, Ikarus folds into its plane, and Helio\'s turret turns in place.',
      'Ikarus flies at its recorded height, without hopping up and down.',
      'Ramps and Rook\'s walls stay until they are destroyed. Pyre\'s fire burns the ground and the bushes on it. Tanks explode when they die and leave track marks.',
    ]],
    ['After you play', [
      'A one-page summary is offered when a session ends: your record, damage against your usual, best match and what to work on.',
      'Your best moments of a session, and one button that turns them into a highlight reel.',
      'Meta shows everyone\'s stats first, and can compare yours with them. Deaths on the heatmap are smaller and clearer.',
    ]],
    ['Watching a match', [
      'Fights are marked above the timeline with when they happened and how long they lasted. Click one to go there.',
      '"Skip opening" jumps to just before the first shot. Turn on "Skip the opening" under Layers to always do it.',
      'When several shells land on one tank, the Action cam numbers them and says who fired each.',
      'The replay remembers your settings after you close the app.',
    ]],
    ['Armor', [
      'Colors now match the game: green goes through, yellow is 50-50, red bounces.',
      'Shells that stop beside a tank count as misses. About a quarter of the "bounces" shown before were really misses.',
      'The Armor page shows each tank\'s crit spots and how often every part gets knocked out.',
    ]],
    ['Clips', [
      'Film look: building shadows, a soft glow and richer color.',
      'Sound for shots, hits, bounces and explosions. The app makes these; they aren\'t the game\'s own.',
      'Shells from tanks outside the picture are left out.',
    ]],
    ['Good to know', [
      'Matches and the 3D view open faster.',
      'Pad captures, burned ground, burned bushes, stuck missiles, Terrapin\'s blocks and whole Ikarus flights show in matches read from now on. Older matches keep what was read before.',
    ]],
  ] },
  { version: '0.5.9', title: 'Better clips and following a tank', groups: [['New', [
    'Export video at up to 4K and 60 frames a second, with a camera that follows a tank or its whole fight.',
    'Double-click a tank in the replay to follow it.',
    'Wins vs losses: where your team stood in past games on the same map.',
    'Open somebody else\'s replay. It stays apart from your own stats.',
  ]]] },
  { version: '0.5.8', title: 'Fixes', groups: [['Fixed', ['The app no longer reads every old replay again when it starts.', 'Builds you export from Tyr are picked up again.']]] },
  { version: '0.5.7', title: 'Who hit whom', groups: [['New', [
    'The replay names who dealt each hit, rams included.',
    'A Damage page behind the damage tile on the overview.',
    'Armor stats by period, match, map and result.',
    'Your record with and against the same player.',
  ]]] },
];
const parts = v => String(v).split('.').map(Number), newer = (a, b) => { const x = parts(a), y = parts(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
// The entries to show somebody who last saw `seen`: everything since, or all of it when that isn't known (0.5.7 to 0.5.9 were never released).
export const newsSince = (seen, list = CHANGELOG) => list.filter(e => !seen || newer(e.version, seen));
