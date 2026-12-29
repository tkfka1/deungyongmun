import { useEffect, useRef } from 'react';

// 공고별 표지는 외부 이미지 요청 없이 그린다. 같은 공고는 어느 줄에서나 같은 풍경을 사용한다.
function draw(canvas: HTMLCanvasElement, seed: number, wide: boolean, variant: number) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const style = getComputedStyle(canvas);
  const color = (key: string) => style.getPropertyValue(`--dym-scene-${key}`).trim();
  const [night, sky, horizon, mist, light] = ['night', 'sky', 'horizon', 'mist', 'light'].map(color);
  const city = variant === 0 || variant === 3 || variant === 5;
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const w = wide ? 1600 : 860;
  const h = 540;
  const scale = canvas.width / w;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const rect = (x: number, y: number, width: number, height: number, paint: string | CanvasGradient, opacity = 1) => {
    ctx.globalAlpha = opacity;
    ctx.fillStyle = paint;
    ctx.fillRect(x, y, width, height);
  };
  const sunX = w * ((wide ? 0.64 : 0.5) + random() * 0.19);
  const sunY = city ? 164 + random() * 75 : 144 + random() * 42;
  const radius = (variant === 3 ? 35 : wide ? 78 : 81) + random() * (city ? 15 : 48);
  const dusk = ctx.createLinearGradient(0, 0, 0, h);
  dusk.addColorStop(0, night);
  dusk.addColorStop(0.38, sky);
  dusk.addColorStop(0.66, horizon);
  dusk.addColorStop(1, night);
  rect(0, 0, w, h, dusk);
  const glow = ctx.createRadialGradient(sunX, sunY, 1, sunX, sunY, 470);
  glow.addColorStop(0, light);
  glow.addColorStop(0.32, horizon);
  glow.addColorStop(1, 'transparent');
  rect(0, 0, w, h, glow, 0.78);
  for (let i = 0; i < 520; i++) {
    const x = random() * w;
    const y = random() * 213;
    const size = 0.4 + random() * 1.55;
    rect(x, y, size, size, light, random() * (1 - y / 215));
  }
  ctx.globalAlpha = 0.95;
  ctx.fillStyle = light;
  ctx.beginPath();
  ctx.arc(sunX, sunY, radius, 0, Math.PI * 2);
  ctx.fill();

  if (variant === 2) {
    // 먼 행성을 지나는 고리
    for (const r of [1.4, 1.56, 1.6]) {
      ctx.strokeStyle = light;
      ctx.lineWidth = r === 1.4 ? 9 : 2;
      ctx.globalAlpha = 0.7;
      ctx.beginPath();
      ctx.ellipse(sunX, sunY, radius * r * 1.55, radius * 0.33, -0.35, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  for (let i = 0; i < 36; i++) {
    const x = random() * w;
    const y = random() * 220 + 40;
    for (let j = 0; j < 15; j++) {
      rect(x + random() * 120, y + random() * 8, random() * 180, random() * 2.8, j % 4 ? mist : light, random() * 0.12);
    }
  }

  // 산의 능선과 골짜기를 여러 겹 포갠 후, 먼 산일수록 노을색이 비치게 한다.
  for (let i = 0; i < 6; i++) {
    const phase = random() * 20;
    const level = (city ? 286 : 199) + i * (city ? 17 : 34);
    const amp = city ? 27 : 66;
    let noise = 0;
    ctx.beginPath();
    ctx.moveTo(0, 410);
    for (let x = 0; x < w + 3; x += 2) {
      noise = noise * 0.95 + (random() - 0.5) * 5;
      const y = level + noise + amp * (Math.sin(x / 102 + phase) + 0.52 * Math.cos(x / 47 + phase) + 0.16 * Math.cos(x / 13 + phase));
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, 480);
    ctx.lineTo(0, 480);
    ctx.closePath();
    ctx.fillStyle = night;
    ctx.globalAlpha = 0.22 + i * 0.11;
    ctx.fill();
  }

  if (variant === 1 || variant === 4) {
    // 호수 건너편 침엽수림
    for (let i = 0; i < 140; i++) {
      const x = random() * w;
      const height = (variant === 4 ? 170 : 108) * (0.12 + Math.abs(x / w - 0.55) * 2) * (0.2 + random());
      ctx.fillStyle = night;
      ctx.globalAlpha = 0.9;
      for (let tier = 0; tier < 4; tier++) {
        const y = 380 - height + tier * height * 0.18;
        const half = (0.065 + tier * 0.025) * height;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + half, y + height * 0.48);
        ctx.lineTo(x - half, y + height * 0.48);
        ctx.fill();
      }
    }
  }
  const bank = 381;
  if (city) {
    for (let band = 0; band < 3; band++) {
      for (let x = 0; x < w; ) {
        const width = 7 + random() * (9 + band * 17);
        const top = bank - 12 - random() ** 2 * (65 + band * 52);
        rect(x, top, width, bank - top, night, 0.65 + band * 0.17);
        rect(x, top, width * 0.17, bank - top, horizon, 0.12);
        if (random() > 0.5) rect(x + width * 0.18, top - 4, width * 0.5, 4, night, 0.8);
        for (let y = top + 4; y < bank; y += 5) {
          for (let k = x + 3; k < x + width - 2; k += 4) {
            if (random() < 0.23) rect(k, y, 2, 1.7, random() < 0.7 ? light : mist, random() * 0.92);
          }
        }
        x += width + random() * 8;
      }
    }
    if (variant !== 3) {
      // 전망대와 안테나
      const tower = w * (wide ? 0.84 : 0.82);
      const top = 84 + random() * 22;
      rect(tower - 5, top + 60, 10, bank - top - 60, night);
      rect(tower - 5, top + 60, 1.5, bank - top - 60, light, 0.7);
      rect(tower - 1, top - 35, 2, 104, night);
      rect(tower - 2, top - 35, 4, 4, light);
      for (const [y, width, height] of [
        [43, 19, 6],
        [50, 30, 7],
        [57, 39, 12],
        [69, 30, 5],
        [11, 6, 22],
      ]) {
        rect(tower - width / 2, top + y, width, height, night);
        rect(tower - width / 2, top + y + 1, width, 1.5, light, 0.9);
      }
    }
  }
  const water = ctx.createLinearGradient(0, bank, 0, h);
  water.addColorStop(0, sky);
  water.addColorStop(1, night);
  rect(0, bank, w, h - bank, water);
  for (let i = 0; i < 2400; i++) {
    const x = i % 3 ? random() * w : sunX + (random() - 0.5) * 135;
    const y = bank + random() ** 2 * (h - bank);
    const bright = Math.abs(sunX - x) < radius;
    rect(x, y, 2 + random() * 34, 0.5 + random() * 1.7, bright ? light : i % 4 ? night : mist, random() * (bright ? 0.4 : 0.55));
  }
  if (variant === 0) {
    const center = w * 0.69;
    for (let i = -5; i <= 3; i++) {
      const x = center + i * 347;
      rect(x - 5, 243, 10, 190, night);
      rect(x - 10, 407, 20, 27, night);
      rect(x - 4, 243, 2, 145, horizon, 0.65);
      rect(x - 3, 240, 6, 3, light);
      ctx.strokeStyle = night;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(x, 245);
      ctx.quadraticCurveTo(x + 173, 477, x + 347, 245);
      ctx.stroke();
      for (let p = 0; p < 1; p += 0.04) {
        const y = 245 + 464 * p * (1 - p);
        rect(x + 347 * p, y, 1, 390 - y, night);
        rect(x + 347 * p - 1, y, 3, 2, light, 0.8);
      }
    }
    rect(0, 384, w, 11, night);
    rect(0, 385, w, 1.8, light, 0.89);
    for (let i = 0; i < 110; i++) rect(random() * w, 381, random() * 14, 2, light, 0.78);
  }
}

export function JobLandscape({ identity, wide = false, variant = 0 }: { identity: string; wide?: boolean; variant?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  let seed = 7;
  for (const letter of identity) seed = (Math.imul(seed, 31) + letter.charCodeAt(0)) >>> 0;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (wide) {
      draw(el, seed, wide, variant);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          el.width = 602;
          el.height = 378;
          draw(el, seed, wide, variant);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [seed, wide, variant]);
  return <canvas ref={ref} className="dym-job-art" data-palette={variant} width={wide ? 2400 : 1} height={wide ? 810 : 1} />;
}
