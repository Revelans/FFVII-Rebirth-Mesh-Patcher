// Each row names the body clip, its loop and an optional still frame.
// Victory ends in a different stance, so it is available only as a pose.
const catalog = {
  Everyday: [
    ['idle', 'Idle', 'Standing', 0],
    ['shop', 'At the shop', 'Browsing', 0.25],
    ['cliff', 'At the edge', 'On the brink', 0.5],
    ['flourish', 'Flourish', 'Signature', 0.35],
    ['idle2', 'Idle 2'],
    ['idle3', 'Idle 3'],
    ['idle4', 'Idle 4'],
    ['idle5', 'Idle 5'],
    ['idle6', 'Idle 6'],
  ],
  Gestures: [
    ['talk', 'Conversation', 'Talking', 0.5],
    ['listen', 'Listen', 'Attentive', 0.42],
    ['look', 'Look around', 'Curious', 0.5],
    ['gesture', 'Explain', 'Making a point', 0.38],
    ['nod', 'Nod'],
    ['no', 'Shake head'],
    ['shock', 'React', 'Startled', 0.18],
    ['cover', 'Shield face', 'Shielding eyes', 0.5],
    ['potion', 'Use potion', 'Potion break', 0.4],
    ['treasure', 'Open chest', 'Treasure hunt', 0.34],
    ['heal', 'Self-heal', 'Recovering', 0.4],
  ],
  Travel: [
    ['walk', 'Walk', 'Mid-stride', 0.12],
    ['stroll', 'Brisk walk'],
    ['back', 'Walk back'],
    ['jog', 'Jog'],
    ['run', 'Run', 'Sprint', 0.25],
    ['dash', 'Dash', 'Full tilt', 0.08],
  ],
  Battle: [
    ['battle', 'Battle stance', 'In battle', 0.25],
    ['guard', 'Guard', 'On guard', 0.5],
    ['victory', null, 'Victory', 0.72],
    ['advance', 'Advance', 'Moving in', 0.22],
    ['strafe', 'Sidestep', 'Side step', 0.32],
    ['sprint', 'Charge', 'Charging', 0.15],
    ['team', 'Team stance', 'Ready to assist', 0.5],
    ['protect', 'Team guard', 'Defending', 0.35],
  ],
  Magic: [
    ['cast', 'Cast spell', 'Spellcasting', 0.4],
    ['cure', 'Cure', 'Healing', 0.5],
    ['summon', 'Summon', 'Summoning', 0.5],
  ],
};

export const movements = [
  { name: 'Relaxed', group: 'Everyday' },
  { name: 'Fitting pose', group: 'Everyday', width: 0.86, bipedOnly: true },
];
for (const [group, entries] of Object.entries(catalog)) {
  const combat = group === 'Battle' || group === 'Magic';
  for (const [key, loop, pose, at] of entries) {
    if (pose) movements.push({ group, key, combat, name: pose, at });
    if (loop) movements.push({ group, key, combat, name: loop, loop: true });
  }
}
