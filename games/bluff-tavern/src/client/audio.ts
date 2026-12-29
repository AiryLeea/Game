let sound = true,
  ctx: AudioContext | undefined;
export function tick(f = 440) {
  if (!sound) return;
  try {
    ctx ??= new AudioContext();
    ctx.resume();
    let o = ctx.createOscillator(),
      g = ctx.createGain();
    o.frequency.value = f;
    o.frequency.exponentialRampToValueAtTime(f * 0.5, ctx.currentTime + 0.1);
    g.gain.value = 0.09;
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.17);
  } catch {}
}
export function soundToggle() {
  sound = !sound;
  document.getElementById("audio")!.textContent =
    "音效 " + (sound ? "开" : "关");
  tick();
}
export function rustle(delay: number, duration = 0.12, hz = 2400) {
  if (!sound || !ctx) return;
  const t = ctx.currentTime + delay,
    b = ctx.createBuffer(
      1,
      Math.ceil(ctx.sampleRate * duration),
      ctx.sampleRate,
    ),
    samples = b.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  let src = ctx.createBufferSource(),
    filter = ctx.createBiquadFilter(),
    gain = ctx.createGain();
  src.buffer = b;
  filter.type = "bandpass";
  filter.frequency.value = hz;
  gain.gain.setValueAtTime(0.17, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
  src.connect(filter).connect(gain).connect(ctx.destination);
  src.start(t);
}
document.addEventListener(
  "pointerdown",
  () => {
    if (!ctx) tick(90);
  },
  { passive: true },
);
