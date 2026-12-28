(() => {
  "use strict";

  const canvas = document.getElementById("game-canvas");
  const ctx = canvas.getContext("2d");

  // UI refs
  const hud = document.getElementById("hud");
  const hudScore = document.getElementById("hud-score");
  const hudWave = document.getElementById("hud-wave");
  const hudQuota = document.getElementById("hud-quota");
  const hudArea = document.getElementById("hud-area");
  const hudCombo = document.getElementById("hud-combo");
  const hudHull = document.getElementById("hud-hull");
  const hudRopeBar = document.getElementById("hud-rope-bar");
  const muteBtn = document.getElementById("mute-btn");

  const startOverlay = document.getElementById("start-overlay");
  const gameoverOverlay = document.getElementById("gameover-overlay");
  const startBtn = document.getElementById("start-btn");
  const restartBtn = document.getElementById("restart-btn");

  const finalScoreEl = document.getElementById("final-score");
  const bestScoreEl = document.getElementById("best-score");
  const finalDepthEl = document.getElementById("final-depth");
  const finalMaxAreaEl = document.getElementById("final-max-area");

  const waveToast = document.getElementById("wave-toast");
  const waveToastTitle = document.getElementById("wave-toast-title");
  const waveToastSub = document.getElementById("wave-toast-sub");

  // Audio synthesizer (Web Audio API)
  let audioCtx = null;
  let muted = false;

  function ensureAudio() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
  }

  function playTone(freq, endFreq, duration, type = "sine", vol = 0.08) {
    if (muted || !audioCtx) return;
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);
    }
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function sfxPin() {
    playTone(520, 260, 0.09, "triangle", 0.09);
    playTone(980, 720, 0.05, "sine", 0.05);
  }

  function sfxClose(capturedCount) {
    const base = 320;
    const steps = Math.min(6, Math.max(2, capturedCount + 1));
    for (let i = 0; i < steps; i++) {
      setTimeout(() => {
        playTone(base * Math.pow(1.18, i), base * Math.pow(1.18, i) * 1.05, 0.14, "triangle", 0.07);
      }, i * 45);
    }
  }

  function sfxSnap() {
    playTone(220, 70, 0.22, "sawtooth", 0.09);
  }

  function sfxHit() {
    playTone(150, 45, 0.3, "sawtooth", 0.12);
    playTone(90, 40, 0.25, "square", 0.06);
  }

  function sfxWave() {
    playTone(440, 660, 0.16, "triangle", 0.08);
    setTimeout(() => playTone(660, 880, 0.22, "triangle", 0.08), 110);
  }

  // Sizing
  let width = 0;
  let height = 0;
  let dpr = 1;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener("resize", resize);
  resize();

  // Math helpers
  function dist(ax, ay, bx, by) {
    return Math.hypot(bx - ax, by - ay);
  }

  function polygonAreaPx(points) {
    if (points.length < 3) return 0;
    let sum = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      sum += a.x * b.y - b.x * a.y;
    }
    return Math.abs(sum) * 0.5;
  }

  function pxAreaToMeters(pxArea) {
    // 1000 px^2 == 1.0 m^2 for readable nautical units
    return pxArea / 1000;
  }

  function pointInPolygon(px, py, polygon) {
    if (polygon.length < 3) return false;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const xi = polygon[i].x, yi = polygon[i].y;
      const xj = polygon[j].x, yj = polygon[j].y;
      const intersect =
        yi > py !== yj > py &&
        px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function distToSegment(px, py, ax, ay, bx, by) {
    const abx = bx - ax;
    const aby = by - ay;
    const apx = px - ax;
    const apy = py - ay;
    const abLenSq = abx * abx + aby * aby;
    if (abLenSq === 0) return Math.hypot(px - ax, py - ay);
    const t = Math.max(0, Math.min(1, (apx * abx + apy * aby) / abLenSq));
    return Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
  }

  // Game constants
  const MAX_ROPE_LENGTH = 1150;
  const BEST_KEY = "harpoon_planimeter_best";
  const PLAY_TOP = 64;

  // State
  let mode = "menu"; // "menu" | "playing" | "gameover"
  let score = 0;
  let bestScore = parseInt(localStorage.getItem(BEST_KEY) || "0", 10) || 0;
  let wave = 1;
  let quota = 6;
  let capturedInWave = 0;
  let combo = 1;
  let comboTimer = 0;
  let maxAreaM2 = 0;
  let hull = 3;
  let invulnTimer = 0;
  let shakeTime = 0;
  let shakeMag = 0;
  let time = 0;
  let toastTimer = 0;

  const keys = new Set();
  const mouse = { x: width * 0.5, y: height * 0.5, inside: false };

  const player = {
    x: width * 0.5,
    y: height * 0.5,
    vx: 0,
    vy: 0,
    angle: -Math.PI / 2,
    radius: 16,
  };

  let pins = []; // [{x, y}]
  let entities = [];
  let particles = [];
  let floats = [];
  let captureWaves = []; // expanding completed polygons
  let ambientMotes = [];

  for (let i = 0; i < 48; i++) {
    ambientMotes.push({
      x: Math.random() * width,
      y: Math.random() * height,
      r: 1 + Math.random() * 2.2,
      vy: -8 - Math.random() * 14,
      vx: (Math.random() - 0.5) * 6,
      alpha: 0.12 + Math.random() * 0.25,
    });
  }

  function addShake(mag, duration = 0.22) {
    shakeMag = Math.max(shakeMag, mag);
    shakeTime = Math.max(shakeTime, duration);
  }

  function showToast(title, sub) {
    waveToastTitle.textContent = title;
    waveToastSub.textContent = sub;
    waveToast.classList.remove("hidden");
    toastTimer = 2.6;
  }

  function spawnParticles(x, y, color, count = 12, speed = 130) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = speed * (0.35 + Math.random() * 0.75);
      particles.push({
        x,
        y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        r: 2 + Math.random() * 3.5,
        life: 0.35 + Math.random() * 0.45,
        maxLife: 0.8,
        color,
      });
    }
  }

  function spawnFloat(x, y, text, color = "#4ef0e0", size = 16) {
    floats.push({ x, y, text, color, size, life: 1.1, maxLife: 1.1 });
  }

  function safeSpawnPoint(minPlayerDist = 110) {
    const pad = 64;
    for (let tries = 0; tries < 25; tries++) {
      const x = pad + Math.random() * Math.max(100, width - pad * 2);
      const y = PLAY_TOP + pad + Math.random() * Math.max(100, height - PLAY_TOP - pad * 2);
      if (dist(x, y, player.x, player.y) >= minPlayerDist) return { x, y };
    }
    return { x: width * 0.2, y: height * 0.3 };
  }

  function spawnEntity(kind) {
    const pos = safeSpawnPoint(kind === "mine" || kind === "razor" ? 170 : 90);
    if (kind === "pearl") {
      entities.push({
        kind,
        x: pos.x,
        y: pos.y,
        vx: (Math.random() - 0.5) * 18,
        vy: (Math.random() - 0.5) * 18,
        radius: 11,
        points: 120,
        phase: Math.random() * Math.PI * 2,
      });
    } else if (kind === "jelly") {
      const spd = 28 + Math.random() * 24 + wave * 3;
      const a = Math.random() * Math.PI * 2;
      entities.push({
        kind,
        x: pos.x,
        y: pos.y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        radius: 15,
        points: 80,
        phase: Math.random() * Math.PI * 2,
      });
    } else if (kind === "mine") {
      const spd = 34 + wave * 5 + Math.random() * 18;
      const a = Math.random() * Math.PI * 2;
      entities.push({
        kind,
        x: pos.x,
        y: pos.y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        radius: 16,
        points: 150,
        phase: Math.random() * Math.PI * 2,
      });
    } else if (kind === "razor") {
      const spd = 72 + wave * 8;
      const a = Math.random() * Math.PI * 2;
      entities.push({
        kind,
        x: pos.x,
        y: pos.y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        radius: 13,
        points: 220,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  function populateWave() {
    const specCount = entities.filter((e) => e.kind === "jelly" || e.kind === "pearl").length;
    const neededSpecs = Math.max(0, 7 + Math.min(5, wave) - specCount);
    for (let i = 0; i < neededSpecs; i++) {
      spawnEntity(Math.random() < 0.34 ? "pearl" : "jelly");
    }

    const mineCount = entities.filter((e) => e.kind === "mine").length;
    const targetMines = 2 + Math.min(5, wave);
    for (let i = mineCount; i < targetMines; i++) {
      spawnEntity("mine");
    }

    if (wave >= 2) {
      const razorCount = entities.filter((e) => e.kind === "razor").length;
      const targetRazors = Math.min(3, Math.floor(wave / 2));
      for (let i = razorCount; i < targetRazors; i++) {
        spawnEntity("razor");
      }
    }
  }

  function startGame() {
    ensureAudio();
    mode = "playing";
    score = 0;
    wave = 1;
    quota = 6;
    capturedInWave = 0;
    combo = 1;
    comboTimer = 0;
    maxAreaM2 = 0;
    hull = 3;
    invulnTimer = 0;
    pins = [];
    entities = [];
    particles = [];
    floats = [];
    captureWaves = [];

    player.x = width * 0.5;
    player.y = height * 0.56;
    player.vx = 0;
    player.vy = 0;
    player.angle = -Math.PI / 2;

    populateWave();
    updateHUD();
    startOverlay.classList.add("hidden");
    gameoverOverlay.classList.add("hidden");
    hud.classList.remove("hidden");
    showToast("DEPTH 100m", "SURVEY QUOTA: 6 SPECIMENS");
    sfxWave();
  }

  function endGame() {
    mode = "gameover";
    if (score > bestScore) {
      bestScore = score;
      localStorage.setItem(BEST_KEY, String(bestScore));
    }
    finalScoreEl.textContent = score.toLocaleString();
    bestScoreEl.textContent = bestScore.toLocaleString();
    finalDepthEl.textContent = `${wave * 100}m`;
    finalMaxAreaEl.textContent = `${maxAreaM2.toFixed(1)} m²`;
    gameoverOverlay.classList.remove("hidden");
    hud.classList.add("hidden");
  }

  function currentRopeLength() {
    if (pins.length === 0) return 0;
    let total = 0;
    for (let i = 0; i < pins.length - 1; i++) {
      total += dist(pins[i].x, pins[i].y, pins[i + 1].x, pins[i + 1].y);
    }
    total += dist(pins[pins.length - 1].x, pins[pins.length - 1].y, player.x, player.y);
    return total;
  }

  function dropPin() {
    if (mode !== "playing") return;
    ensureAudio();

    // If clicking/pressing near the first pin and we have >= 3 pins, close loop!
    if (pins.length >= 3 && dist(player.x, player.y, pins[0].x, pins[0].y) < 42) {
      closeLoop();
      return;
    }

    // Prevent dropping duplicate pin on top of previous pin
    if (pins.length > 0) {
      const last = pins[pins.length - 1];
      if (dist(player.x, player.y, last.x, last.y) < 22) return;
    }

    if (currentRopeLength() >= MAX_ROPE_LENGTH - 25) {
      if (pins.length >= 3) {
        closeLoop();
      } else {
        spawnFloat(player.x, player.y - 26, "MAX TETHER", "#ff9944", 13);
      }
      return;
    }

    pins.push({ x: player.x, y: player.y });
    spawnParticles(player.x, player.y, "#e8b959", 8, 80);
    sfxPin();
  }

  function cancelTether() {
    if (pins.length === 0) return;
    for (const p of pins) {
      spawnParticles(p.x, p.y, "#8ab4c4", 5, 65);
    }
    pins = [];
    spawnFloat(player.x, player.y - 24, "TETHER CUT", "#8ab4c4", 13);
    playTone(300, 180, 0.08, "sine", 0.06);
  }

  function closeLoop() {
    if (mode !== "playing" || pins.length < 3) return;
    const poly = pins.slice();
    const areaPx = polygonAreaPx(poly);
    const areaM2 = pxAreaToMeters(areaPx);

    if (areaM2 < 2.0) {
      spawnFloat(player.x, player.y - 24, "AREA TOO SMALL", "#ff9944", 13);
      pins = [];
      return;
    }

    if (areaM2 > maxAreaM2) maxAreaM2 = areaM2;

    // Centroid for floating readout
    let cx = 0, cy = 0;
    for (const p of poly) {
      cx += p.x;
      cy += p.y;
    }
    cx /= poly.length;
    cy /= poly.length;

    let capturedSpecs = 0;
    let clearedHazards = 0;
    let rawPoints = 0;
    const remaining = [];

    for (const e of entities) {
      if (pointInPolygon(e.x, e.y, poly)) {
        rawPoints += e.points;
        if (e.kind === "jelly" || e.kind === "pearl") {
          capturedSpecs++;
          spawnParticles(e.x, e.y, e.kind === "pearl" ? "#f3cd74" : "#4ef0e0", 14, 150);
        } else {
          clearedHazards++;
          spawnParticles(e.x, e.y, "#ff5b6e", 18, 170);
        }
      } else {
        remaining.push(e);
      }
    }
    entities = remaining;

    const totalCaptured = capturedSpecs + clearedHazards;
    const areaBonus = Math.round(areaM2 * 4);
    let earned = 0;

    if (totalCaptured > 0) {
      combo = Math.min(8, combo + (totalCaptured >= 2 ? 1 : 0));
      comboTimer = 6.0;
      const multiBonus = totalCaptured >= 2 ? 1 + (totalCaptured - 1) * 0.35 : 1;
      earned = Math.round((rawPoints + areaBonus) * multiBonus * combo);
      score += earned;
      capturedInWave += capturedSpecs;

      spawnFloat(cx, cy - 10, `+${earned.toLocaleString()}`, "#f3cd74", 22);
      spawnFloat(
        cx,
        cy + 14,
        `${areaM2.toFixed(1)} m² · ${totalCaptured} CAPTURED`,
        "#4ef0e0",
        13
      );
      addShake(Math.min(10, 3 + totalCaptured * 1.4), 0.22);
    } else {
      combo = 1;
      earned = Math.round(areaM2 * 1.2);
      score += earned;
      spawnFloat(cx, cy, `${areaM2.toFixed(1)} m² · EMPTY`, "#8ab4c4", 14);
    }

    captureWaves.push({
      poly,
      life: 0.65,
      maxLife: 0.65,
      hit: totalCaptured > 0,
    });

    pins = [];
    sfxClose(totalCaptured);

    // Check wave progression
    if (capturedInWave >= quota) {
      wave++;
      capturedInWave = 0;
      quota = 6 + Math.min(10, wave * 2);
      showToast(`DEPTH ${wave * 100}m`, `QUOTA: ${quota} SPECIMENS`);
      sfxWave();
    }

    populateWave();
    updateHUD();
  }

  function snapTether(hx, hy) {
    if (pins.length === 0) return;
    for (const p of pins) {
      spawnParticles(p.x, p.y, "#ff5b6e", 6, 90);
    }
    spawnParticles(hx, hy, "#ff9944", 16, 150);
    spawnFloat(hx, hy - 18, "TETHER SNAPPED!", "#ff5b6e", 16);
    pins = [];
    combo = 1;
    comboTimer = 0;
    addShake(7, 0.25);
    sfxSnap();
  }

  function damageHull(hx, hy) {
    if (invulnTimer > 0) return;
    hull--;
    invulnTimer = 1.6;
    combo = 1;
    comboTimer = 0;
    pins = [];
    spawnParticles(player.x, player.y, "#ff5b6e", 22, 190);
    spawnFloat(player.x, player.y - 28, "HULL HIT!", "#ff5b6e", 18);
    addShake(11, 0.35);
    sfxHit();
    updateHUD();
    if (hull <= 0) {
      endGame();
    }
  }

  function updateHUD() {
    hudScore.textContent = score.toLocaleString();
    hudWave.textContent = `${wave * 100}m`;
    hudQuota.textContent = `${capturedInWave} / ${quota}`;
    hudCombo.textContent = `x${combo}`;

    const livePoly = pins.length >= 2 ? [...pins, { x: player.x, y: player.y }] : [];
    const liveArea = livePoly.length >= 3 ? pxAreaToMeters(polygonAreaPx(livePoly)) : 0;
    hudArea.textContent = `${liveArea.toFixed(1)} m²`;

    const ropeLen = currentRopeLength();
    const pct = Math.max(0, Math.min(1, 1 - ropeLen / MAX_ROPE_LENGTH));
    hudRopeBar.style.width = `${Math.round(pct * 100)}%`;
    hudRopeBar.classList.toggle("low", pct < 0.25);

    const pips = hudHull.querySelectorAll(".pip");
    pips.forEach((pip, i) => {
      pip.classList.toggle("lost", i >= hull);
    });
  }

  // Input listeners
  window.addEventListener("keydown", (e) => {
    const code = e.code;
    if (
      code === "ArrowUp" ||
      code === "ArrowDown" ||
      code === "ArrowLeft" ||
      code === "ArrowRight" ||
      code === "Space"
    ) {
      e.preventDefault();
    }
    keys.add(code);

    if (code === "KeyM") {
      muted = !muted;
      muteBtn.textContent = muted ? "🔇" : "🔊";
    }
    if (mode !== "playing") return;

    if (code === "Space") dropPin();
    if (code === "KeyE" || code === "Enter") closeLoop();
    if (code === "KeyQ" || code === "KeyR") cancelTether();
  });

  window.addEventListener("keyup", (e) => {
    keys.delete(e.code);
  });

  canvas.addEventListener("mousemove", (e) => {
    mouse.x = e.clientX;
    mouse.y = e.clientY;
    mouse.inside = true;
  });

  canvas.addEventListener("mousedown", (e) => {
    if (mode !== "playing") return;
    if (e.button === 0) dropPin();
    if (e.button === 2) closeLoop();
  });

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  startBtn.addEventListener("click", startGame);
  restartBtn.addEventListener("click", startGame);
  muteBtn.addEventListener("click", () => {
    muted = !muted;
    muteBtn.textContent = muted ? "🔇" : "🔊";
  });

  // Update loop
  function update(dt) {
    time += dt;

    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0) waveToast.classList.add("hidden");
    }

    if (shakeTime > 0) {
      shakeTime = Math.max(0, shakeTime - dt);
      if (shakeTime === 0) shakeMag = 0;
    }

    // Ambient motes
    for (const m of ambientMotes) {
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      if (m.y < -10) {
        m.y = height + 10;
        m.x = Math.random() * width;
      }
      if (m.x < -10) m.x = width + 10;
      if (m.x > width + 10) m.x = -10;
    }

    // Particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.94;
      p.vy *= 0.94;
      if (p.life <= 0) particles.splice(i, 1);
    }

    // Floating texts
    for (let i = floats.length - 1; i >= 0; i--) {
      const f = floats[i];
      f.life -= dt;
      f.y -= 28 * dt;
      if (f.life <= 0) floats.splice(i, 1);
    }

    // Capture wave animations
    for (let i = captureWaves.length - 1; i >= 0; i--) {
      captureWaves[i].life -= dt;
      if (captureWaves[i].life <= 0) captureWaves.splice(i, 1);
    }

    if (mode !== "playing") return;

    if (invulnTimer > 0) invulnTimer = Math.max(0, invulnTimer - dt);
    if (comboTimer > 0) {
      comboTimer -= dt;
      if (comboTimer <= 0) combo = 1;
    }

    // Player movement
    let ax = 0;
    let ay = 0;
    if (keys.has("KeyW") || keys.has("ArrowUp")) ay -= 1;
    if (keys.has("KeyS") || keys.has("ArrowDown")) ay += 1;
    if (keys.has("KeyA") || keys.has("ArrowLeft")) ax -= 1;
    if (keys.has("KeyD") || keys.has("ArrowRight")) ax += 1;

    if (ax !== 0 || ay !== 0) {
      const len = Math.hypot(ax, ay);
      ax /= len;
      ay /= len;
      const accel = 980;
      player.vx += ax * accel * dt;
      player.vy += ay * accel * dt;
      player.angle = Math.atan2(player.vy, player.vx);
    }

    const damping = Math.pow(0.06, dt);
    player.vx *= damping;
    player.vy *= damping;

    const maxSpeed = 320;
    const speed = Math.hypot(player.vx, player.vy);
    if (speed > maxSpeed) {
      player.vx = (player.vx / speed) * maxSpeed;
      player.vy = (player.vy / speed) * maxSpeed;
    }

    player.x += player.vx * dt;
    player.y += player.vy * dt;

    // Soft screen bounds
    const pad = 26;
    if (player.x < pad) {
      player.x = pad;
      player.vx = Math.abs(player.vx) * 0.3;
    }
    if (player.x > width - pad) {
      player.x = width - pad;
      player.vx = -Math.abs(player.vx) * 0.3;
    }
    if (player.y < PLAY_TOP + pad) {
      player.y = PLAY_TOP + pad;
      player.vy = Math.abs(player.vy) * 0.3;
    }
    if (player.y > height - pad) {
      player.y = height - pad;
      player.vy = -Math.abs(player.vy) * 0.3;
    }

    // Clamp tether length gently
    if (pins.length > 0 && currentRopeLength() > MAX_ROPE_LENGTH) {
      const last = pins[pins.length - 1];
      const d = dist(last.x, last.y, player.x, player.y);
      if (d > 1) {
        const overflow = currentRopeLength() - MAX_ROPE_LENGTH;
        const nx = (player.x - last.x) / d;
        const ny = (player.y - last.y) / d;
        player.x -= nx * overflow;
        player.y -= ny * overflow;
        player.vx *= 0.85;
        player.vy *= 0.85;
      }
    }

    // Update entities & check collisions
    for (const e of entities) {
      e.phase += dt * 3;
      e.x += e.vx * dt;
      e.y += e.vy * dt;

      if (e.x < e.radius + 14) {
        e.x = e.radius + 14;
        e.vx = Math.abs(e.vx);
      } else if (e.x > width - e.radius - 14) {
        e.x = width - e.radius - 14;
        e.vx = -Math.abs(e.vx);
      }
      if (e.y < PLAY_TOP + e.radius + 14) {
        e.y = PLAY_TOP + e.radius + 14;
        e.vy = Math.abs(e.vy);
      } else if (e.y > height - e.radius - 14) {
        e.y = height - e.radius - 14;
        e.vy = -Math.abs(e.vy);
      }

      if (e.kind === "mine" || e.kind === "razor") {
        // Hit player hull?
        if (dist(e.x, e.y, player.x, player.y) < e.radius + player.radius - 2) {
          damageHull(e.x, e.y);
          break;
        }
        // Snap active tether segments?
        if (pins.length > 0) {
          let snapped = false;
          for (let i = 0; i < pins.length - 1; i++) {
            const d = distToSegment(e.x, e.y, pins[i].x, pins[i].y, pins[i + 1].x, pins[i + 1].y);
            if (d < e.radius - 1) {
              snapped = true;
              break;
            }
          }
          if (!snapped) {
            const last = pins[pins.length - 1];
            const dLive = distToSegment(e.x, e.y, last.x, last.y, player.x, player.y);
            if (dLive < e.radius - 2) snapped = true;
          }
          if (snapped) {
            snapTether(e.x, e.y);
          }
        }
      }
    }

    updateHUD();
  }

  // Render helpers
  function drawBackground() {
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, "#0a3347");
    grad.addColorStop(0.55, "#051b29");
    grad.addColorStop(1, "#020c14");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Subtle sunlit caustics shafts from surface
    ctx.save();
    for (let i = 0; i < 4; i++) {
      const bx = width * (0.15 + i * 0.24) + Math.sin(time * 0.3 + i * 2) * 35;
      const shaft = ctx.createLinearGradient(bx, 0, bx + 60, height * 0.78);
      shaft.addColorStop(0, "rgba(78, 240, 224, 0.08)");
      shaft.addColorStop(1, "rgba(78, 240, 224, 0)");
      ctx.fillStyle = shaft;
      ctx.beginPath();
      ctx.moveTo(bx - 55, 0);
      ctx.lineTo(bx + 75, 0);
      ctx.lineTo(bx + 210, height * 0.85);
      ctx.lineTo(bx - 20, height * 0.85);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Subtle nautical chart grid
    ctx.strokeStyle = "rgba(78, 240, 224, 0.045)";
    ctx.lineWidth = 1;
    const step = 64;
    ctx.beginPath();
    for (let x = 0; x < width; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = 0; y < height; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();

    // Ambient motes
    for (const m of ambientMotes) {
      ctx.fillStyle = `rgba(170, 245, 240, ${m.alpha})`;
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawCaptureWaves() {
    for (const cw of captureWaves) {
      const t = cw.life / cw.maxLife;
      ctx.save();
      ctx.beginPath();
      cw.poly.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.closePath();
      ctx.fillStyle = cw.hit
        ? `rgba(78, 240, 224, ${0.28 * t})`
        : `rgba(138, 180, 196, ${0.14 * t})`;
      ctx.fill();
      ctx.strokeStyle = cw.hit
        ? `rgba(243, 205, 116, ${0.95 * t})`
        : `rgba(138, 180, 196, ${0.5 * t})`;
      ctx.lineWidth = 3 * t + 1;
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawPlanimeterPolygon() {
    if (pins.length === 0) return;
    const previewPoly = [...pins, { x: player.x, y: player.y }];

    // Shaded preview interior when >= 3 vertices
    if (previewPoly.length >= 3) {
      ctx.save();
      ctx.beginPath();
      previewPoly.forEach((p, i) => {
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.closePath();
      ctx.fillStyle = "rgba(78, 240, 224, 0.11)";
      ctx.fill();

      // Dashed closing edge from player back to first pin
      ctx.setLineDash([7, 7]);
      ctx.strokeStyle = "rgba(78, 240, 224, 0.55)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(player.x, player.y);
      ctx.lineTo(pins[0].x, pins[0].y);
      ctx.stroke();
      ctx.restore();
    }

    // Active taut brass tether lines
    ctx.save();
    ctx.strokeStyle = "#e8b959";
    ctx.lineWidth = 2.6;
    ctx.shadowColor = "rgba(232, 185, 89, 0.55)";
    ctx.shadowBlur = 8;
    ctx.beginPath();
    pins.forEach((p, i) => {
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.lineTo(player.x, player.y);
    ctx.stroke();
    ctx.restore();

    // Anchor pins
    pins.forEach((p, i) => {
      const isStart = i === 0;
      const canClose = isStart && pins.length >= 3;
      const nearClose = canClose && dist(player.x, player.y, p.x, p.y) < 42;

      ctx.save();
      if (canClose) {
        ctx.strokeStyle = nearClose ? "#4ef0e0" : "rgba(78, 240, 224, 0.55)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 13 + Math.sin(time * 6) * 2.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = isStart ? "#4ef0e0" : "#e8b959";
      ctx.beginPath();
      ctx.arc(p.x, p.y, isStart ? 7 : 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#04131d";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    });
  }

  function drawEntities(previewPoly) {
    for (const e of entities) {
      const inside = previewPoly.length >= 3 && pointInPolygon(e.x, e.y, previewPoly);

      ctx.save();
      ctx.translate(e.x, e.y);

      if (inside) {
        ctx.strokeStyle = e.kind === "mine" || e.kind === "razor" ? "#ff5b6e" : "#4ef0e0";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, e.radius + 7 + Math.sin(time * 10) * 1.5, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (e.kind === "pearl") {
        const g = ctx.createRadialGradient(-3, -3, 2, 0, 0, e.radius);
        g.addColorStop(0, "#fff8d6");
        g.addColorStop(0.55, "#f3cd74");
        g.addColorStop(1, "#a67120");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, e.radius, 0, Math.PI * 2);
        ctx.fill();
      } else if (e.kind === "jelly") {
        const pulse = Math.sin(e.phase) * 2;
        ctx.fillStyle = "rgba(78, 240, 224, 0.85)";
        ctx.shadowColor = "rgba(78, 240, 224, 0.7)";
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.arc(0, -2, e.radius - 2 + pulse * 0.4, Math.PI, 0);
        ctx.lineTo(e.radius - 2, 4);
        ctx.lineTo(-(e.radius - 2), 4);
        ctx.closePath();
        ctx.fill();
        ctx.shadowBlur = 0;

        ctx.strokeStyle = "rgba(78, 240, 224, 0.65)";
        ctx.lineWidth = 1.6;
        for (let t = -8; t <= 8; t += 8) {
          ctx.beginPath();
          ctx.moveTo(t, 4);
          ctx.quadraticCurveTo(t + Math.sin(e.phase + t) * 4, 11, t, 17);
          ctx.stroke();
        }
      } else if (e.kind === "mine") {
        ctx.rotate(time * 0.7 + e.phase);
        ctx.fillStyle = "#2b161e";
        ctx.strokeStyle = "#ff5b6e";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, e.radius - 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        for (let i = 0; i < 8; i++) {
          const a = (i * Math.PI) / 4;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * (e.radius - 2), Math.sin(a) * (e.radius - 2));
          ctx.lineTo(Math.cos(a) * (e.radius + 5), Math.sin(a) * (e.radius + 5));
          ctx.stroke();
        }
        ctx.fillStyle = Math.sin(time * 8 + e.phase) > 0 ? "#ff5b6e" : "#80202e";
        ctx.beginPath();
        ctx.arc(0, 0, 4, 0, Math.PI * 2);
        ctx.fill();
      } else if (e.kind === "razor") {
        const ang = Math.atan2(e.vy, e.vx);
        ctx.rotate(ang);
        ctx.fillStyle = "#ff7847";
        ctx.strokeStyle = "#ffd166";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(e.radius + 6, 0);
        ctx.lineTo(-e.radius, -9);
        ctx.lineTo(-e.radius + 4, 0);
        ctx.lineTo(-e.radius, 9);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  function drawPlayer() {
    ctx.save();
    ctx.translate(player.x, player.y);
    ctx.rotate(player.angle);

    if (invulnTimer > 0 && Math.floor(invulnTimer * 12) % 2 === 0) {
      ctx.globalAlpha = 0.45;
    }

    // Headlamp cone
    const beam = ctx.createLinearGradient(0, 0, 110, 0);
    beam.addColorStop(0, "rgba(243, 205, 116, 0.25)");
    beam.addColorStop(1, "rgba(243, 205, 116, 0)");
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(8, 0);
    ctx.lineTo(110, -34);
    ctx.lineTo(110, 34);
    ctx.closePath();
    ctx.fill();

    // Vessel hull
    ctx.fillStyle = "#e8b959";
    ctx.strokeStyle = "#06212e";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(19, 0);
    ctx.lineTo(-10, -12);
    ctx.lineTo(-15, -5);
    ctx.lineTo(-15, 5);
    ctx.lineTo(-10, 12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Viewport dome
    ctx.fillStyle = "#4ef0e0";
    ctx.beginPath();
    ctx.arc(3, 0, 5.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawParticlesAndFloats() {
    for (const p of particles) {
      const a = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * a + 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const f of floats) {
      const a = Math.max(0, f.life / f.maxLife);
      ctx.globalAlpha = a;
      ctx.font = `700 ${f.size}px ui-monospace, Menlo, Consolas, monospace`;
      ctx.fillStyle = "#04131d";
      ctx.fillText(f.text, f.x + 1, f.y + 1);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y);
    }
    ctx.globalAlpha = 1;
  }

  function render() {
    ctx.save();
    if (shakeTime > 0) {
      const dx = (Math.random() - 0.5) * shakeMag * 2;
      const dy = (Math.random() - 0.5) * shakeMag * 2;
      ctx.translate(dx, dy);
    }

    drawBackground();
    drawCaptureWaves();

    const previewPoly = pins.length >= 2 ? [...pins, { x: player.x, y: player.y }] : [];
    drawPlanimeterPolygon();
    drawEntities(previewPoly);
    if (mode === "playing" || mode === "menu") {
      drawPlayer();
    }
    drawParticlesAndFloats();

    ctx.restore();
  }

  let lastTs = performance.now();
  function loop(ts) {
    const dt = Math.min(0.05, (ts - lastTs) / 1000);
    lastTs = ts;
    update(dt);
    render();
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
