/** A painted stand-in for the picture, so the text can be judged over something. Demo only. */
export type SceneName = 'night' | 'tunnel' | 'lamp';

export function paintScene(canvas: HTMLCanvasElement, name: SceneName): void {
  const w = (canvas.width = 1920);
  const h = (canvas.height = 1080);
  const g = canvas.getContext('2d')!;
  const glow = (x: number, y: number, r: number, rgb: string, a: number) => {
    const p = g.createRadialGradient(x, y, 0, x, y, r);
    p.addColorStop(0, `rgba(${rgb},${a})`);
    p.addColorStop(0.15, `rgba(${rgb},${a * 0.45})`);
    p.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = p;
    g.fillRect(0, 0, w, h);
  };
  g.fillStyle = name === 'lamp' ? '#1c150d' : '#050607';
  g.fillRect(0, 0, w, h);

  // Outside, softened: mist, road in the headlights, lamps.
  g.save();
  g.filter = 'blur(9px)';
  glow(960, 470, 900, '92,104,118', 0.34);
  g.beginPath();
  g.moveTo(860, 470);
  g.lineTo(1010, 470);
  g.lineTo(1700, 760);
  g.lineTo(240, 760);
  g.closePath();
  const road = g.createLinearGradient(0, 470, 0, 740);
  road.addColorStop(0, '#15181b');
  road.addColorStop(1, '#8e8c84');
  g.fillStyle = road;
  g.fill();
  if (name === 'night') {
    glow(1180, 330, 420, '255,176,86', 0.85);
    glow(860, 410, 160, '255,190,120', 0.7);
  }
  if (name === 'tunnel') {
    g.fillStyle = 'rgba(0,0,0,0.72)';
    g.fillRect(0, 0, w, h);
  }
  g.restore();

  // The cabin, a black cut-out.
  g.fillStyle = '#020202';
  g.beginPath();
  g.rect(0, 0, w, h);
  g.moveTo(330, 700);
  g.quadraticCurveTo(960, 655, 1840, 710);
  g.lineTo(1660, 170);
  g.quadraticCurveTo(1000, 110, 480, 160);
  g.closePath();
  g.fill('evenodd');
  g.beginPath();
  g.moveTo(0, 640);
  g.lineTo(230, 610);
  g.lineTo(395, 170);
  g.lineTo(0, 200);
  g.closePath();
  g.fillStyle = name === 'lamp' ? '#4b3618' : '#0b0d0f';
  g.fill();
  for (const x of [800, 985]) {
    g.strokeStyle = 'rgba(226,96,48,0.85)';
    g.lineWidth = 3;
    g.beginPath();
    g.arc(x, 830, 70, Math.PI * 0.75, Math.PI * 2.25);
    g.stroke();
    g.beginPath();
    g.moveTo(x, 830);
    g.lineTo(x - 28, 782);
    g.stroke();
  }
  if (name === 'lamp') {
    // The worst case: lamps burning straight through both corners the text uses.
    for (const y of [70, 1000]) {
      glow(330, y, 620, '255,186,96', 1);
      glow(330, y, 260, '255,244,220', 1);
    }
  }

  // Sensor noise.
  const image = g.getImageData(0, 0, w, h);
  let seed = 7;
  for (let i = 0; i < image.data.length; i += 4) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const n = ((seed >> 16) % 13) - 6;
    image.data[i]! += n;
    image.data[i + 1]! += n;
    image.data[i + 2]! += n;
  }
  g.putImageData(image, 0, 0);
}
