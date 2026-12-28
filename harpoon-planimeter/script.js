(() => {
  const canvas = document.getElementById("game-canvas");
  const ctx = canvas.getContext("2d");

  const W = canvas.width;
  const H = canvas.height;

  // UI refs
  const scoreEl = document.getElementById("score-val");
  const bestEl = document.getElementById("best-val");
  const waveEl = document.getElementById("wave-val");
  const areaEl = document.getElementById("area-val");
  const timeEl = document.getElementById("time-val");
  const hullEl = document.getElementById("hull-val");
  const hintEl = document.getElementById("hint-text");
  const muteBtn = document.getElementById("mute-btn");

  const startOverlay = document.getElementById("start-overlay");
  const gameoverOverlay = document.getElementById("gameover-overlay");
  const startBtn = document.getElementById("start-btn");
  const restartBtn = document.getElementById("restart-btn");

  const finalScoreEl = document.getElementById("final-score");
  const finalAreaEl = document.getElementById("final-area");
  const finalLoopsEl = document.getElementById("final-loops");
  const finalBestEl = document.getElementById("final-best");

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

  function playTone(freq, duration, type = "sine", vol = 0.08, slide = 0) {
    if (muted || !audioCtx) return;
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), now + duration);
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }

  function sfxHarpoon() {
    playTone(190, 0.14, "triangle", 0.14, -95);
    playTone(540, 0.08, "square", 0.04, 120);
  }

  function sfxCapture(count) {
    const base = 360 + Math.min(count, 6) * 45;
    playTone(base, 0.18, "triangle", 0.1, 140);
    setTimeout(() => playTone(base * 1.25, 0.22, "sine", 0.09, 80), 60);
    if (count >= 2) {
      setTimeout(() => playTone(base * 1.5, 0.28, "triangle", 0.08, 40), 120);
    }
  }

  function sfxDamage() {
    playTone(140, 0.28, "sawtooth", 0.12, -90);
  }

  function sfxSnap() {
    playTone(280, 0.1, "sine", 0.05, -140);
  }

  muteBtn.addEventListener("click", () => {
    muted = !muted;
    muteBtn.classList.toggle("muted", muted);
    muteBtn.textContent = muted ? "✕" : "♪";
  });

  // Game state
  const BEST_KEY = "harpoon_planimeter_best_v1";
  let bestScore = Number(localStorage.getItem(BEST_KEY) || 0);
  bestEl.textContent = bestScore.toLocaleString();

  let state = "start"; // start | playing | gameover
  let score = 0;
  let totalArea = 0;
  let loopsClosed = 0;
  let wave = 1;
  let timeLeft = 60;
  let hull = 3;
  let invuln = 0;
  let shake = 0;
  let clock = 0;

  const keys = new Set();

  const ship = {
    x: W / 2,
    y: H / 2,
    vx: 0,
    vy: 0,
    angle: -Math.PI / 2,
    radius: 13,
  };

  // Planimeter tether state
  let anchored = false;
  let anchor = null; // { x, y }
  let trail = []; // [{ x, y }, ...]

  // Entities
  let items = []; // pearl | relic | buoy | mine
  let patrols = []; // razor fins that snap your line
  let particles = [];
  let popups = [];
  let capturedPolys = []; // flash animations

  // Geometry helpers
  function shoelaceArea(pts) {
    if (pts.length < 3) return 0;
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      sum += a.x * b.y - b.x * a.y;
    }
    return Math.abs(sum) * 0.5;
  }

  function pointInPolygon(px, py, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x, yi = pts[i].y;
      const xj = pts[j].x, yj = pts[j].y;
      const intersect = ((yi > py) !== (yj > py)) &&
        (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function segIntersect(a, b, c, d) {
    const ccw = (p1, p2, p3) =>
      (p3.y - p1.y) * (p2.x - p1.x) > (p2.y - p1.y) * (p3.x - p1.x);
    return ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
  }

  function distToSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function centroid(pts) {
    let sx = 0, sy = 0;
    for (const p of pts) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / pts.length, y: sy / pts.length };
  }

  // Spawning
  function randPos(margin = 65) {
    return {
      x: margin + Math.random() * (W - margin * 2),
      y: margin + Math.random() * (H - margin * 2),
    };
  }

  function spawnItem(type) {
    let pos = randPos(60);
    for (let tries = 0; tries < 15; tries++) {
      if (Math.hypot(pos.x - ship.x, pos.y - ship.y) > 90) break;
      pos = randPos(60);
    }
    const radius = type === "relic" ? 13 : type === "mine" ? 14 : type === "buoy" ? 12 : 9;
    items.push({
      type,
      x: pos.x,
      y: pos.y,
      radius,
      phase: Math.random() * Math.PI * 2,
      vx: (Math.random() - 0.5) * (type === "mine" ? 22 : 12),
      vy: (Math.random() - 0.5) * (type === "mine" ? 22 : 12),
    });
  }

  function spawnPatrol() {
    const pos = randPos(80);
    const angle = Math.random() * Math.PI * 2;
    const speed = 78 + wave * 12;
    patrols.push({
      x: pos.x,
      y: pos.y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      radius: 12,
    });
  }

  function populateWave() {
    const pearls = Math.max(0, 7 - items.filter(i => i.type === "pearl").length);
    const relics = Math.max(0, 3 - items.filter(i => i.type === "relic").length);
    const buoys = Math.max(0, 1 - items.filter(i => i.type === "buoy").length);
    const minesTarget = Math.min(8, 2 + wave);
    const mines = Math.max(0, minesTarget - items.filter(i => i.type === "mine").length);

    for (let i = 0; i < pearls; i++) spawnItem("pearl");
    for (let i = 0; i < relics; i++) spawnItem("relic");
    for (let i = 0; i < buoys; i++) spawnItem("buoy");
    for (let i = 0; i < mines; i++) spawnItem("mine");

    const patrolsTarget = Math.min(4, Math.floor((wave + 1) / 2));
    while (patrols.length < patrolsTarget) spawnPatrol();
  }

  function addParticles(x, y, color, count = 12, speed = 130) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 25 + Math.random() * speed;
      particles.push({
        x, y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        life: 0.4 + Math.random() * 0.45,
        maxLife: 0.85,
        size: 2 + Math.random() * 3.5,
        color,
      });
    }
  }

  function addPopup(x, y, text, color = "#f2c96b", size = 18) {
    popups.push({ x, y, text, color, size, life: 1.15, maxLife: 1.15 });
  }

  function updateHUD() {
    scoreEl.textContent = score.toLocaleString();
    bestEl.textContent = bestScore.toLocaleString();
    waveEl.textContent = String(wave);
    areaEl.textContent = Math.round(totalArea).toLocaleString();
    timeEl.textContent = String(Math.max(0, Math.ceil(timeLeft)));
    hullEl.textContent = "♥".repeat(Math.max(0, hull)) + "♡".repeat(Math.max(0, 3 - hull));
  }

  function startGame() {
    ensureAudio();
    state = "playing";
    score = 0;
    totalArea = 0;
    loopsClosed = 0;
    wave = 1;
    timeLeft = 60;
    hull = 3;
    invuln = 0;
    shake = 0;
    ship.x = W / 2;
    ship.y = H / 2;
    ship.vx = 0;
    ship.vy = 0;
    ship.angle = -Math.PI / 2;
    anchored = false;
    anchor = null;
    trail = [];
    items = [];
    patrols = [];
    particles = [];
    popups = [];
    capturedPolys = [];
    populateWave();
    updateHUD();
    startOverlay.classList.remove("visible");
    gameoverOverlay.classList.remove("visible");
    hintEl.textContent = "Press SPACE or click to plant your harpoon anchor.";
    sfxHarpoon();
  }

  function endGame() {
    state = "gameover";
    if (score > bestScore) {
      bestScore = score;
      localStorage.setItem(BEST_KEY, String(bestScore));
    }
    updateHUD();
    finalScoreEl.textContent = score.toLocaleString();
    finalAreaEl.textContent = `${Math.round(totalArea).toLocaleString()} u²`;
    finalLoopsEl.textContent = String(loopsClosed);
    finalBestEl.textContent = bestScore.toLocaleString();
    gameoverOverlay.classList.add("visible");
  }

  function toggleHarpoon() {
    if (state !== "playing") return;
    ensureAudio();
    if (!anchored) {
      anchored = true;
      anchor = { x: ship.x, y: ship.y };
      trail = [{ x: ship.x, y: ship.y }];
      addParticles(ship.x, ship.y, "#f2c96b", 10, 90);
      sfxHarpoon();
      hintEl.textContent = "Steer a loop around treasures, then press SPACE or cross your line to measure & capture!";
    } else {
      closeLoop(trail.slice());
    }
  }

  function cancelLine() {
    if (!anchored) return;
    anchored = false;
    anchor = null;
    trail = [];
    sfxSnap();
    hintEl.textContent = "Line released. Press SPACE or click to plant a new harpoon anchor.";
  }

  function closeLoop(poly) {
    anchored = false;
    anchor = null;
    trail = [];

    if (poly.length < 3) {
      sfxSnap();
      return;
    }

    const rawArea = shoelaceArea(poly);
    if (rawArea < 650) {
      addPopup(ship.x, ship.y - 18, "Too small!", "#cbb88f", 14);
      sfxSnap();
      return;
    }

    const areaUnits = Math.round(rawArea / 100);
    const center = centroid(poly);
    let capturedCount = 0;
    let loopScore = Math.round(areaUnits * 1.6);
    let hitMine = false;
    const remaining = [];

    for (const item of items) {
      if (pointInPolygon(item.x, item.y, poly)) {
        if (item.type === "pearl") {
          capturedCount++;
          loopScore += 150;
          addParticles(item.x, item.y, "#7ef2e2", 14, 150);
        } else if (item.type === "relic") {
          capturedCount++;
          loopScore += 350;
          addParticles(item.x, item.y, "#f2c96b", 18, 170);
        } else if (item.type === "buoy") {
          capturedCount++;
          timeLeft = Math.min(99, timeLeft + 8);
          addPopup(item.x, item.y - 10, "+8s", "#7dff9b", 18);
          addParticles(item.x, item.y, "#7dff9b", 16, 140);
        } else if (item.type === "mine") {
          hitMine = true;
          addParticles(item.x, item.y, "#ff6b57", 24, 210);
          damageHull("Mine enclosed!");
        }
      } else {
        remaining.push(item);
      }
    }

    items = remaining;

    if (capturedCount >= 2) {
      const mult = 1 + (capturedCount - 1) * 0.45;
      loopScore = Math.round(loopScore * mult);
    }

    score += loopScore;
    totalArea += areaUnits;
    loopsClosed++;

    const newWave = 1 + Math.floor(score / 2200);
    if (newWave > wave) {
      wave = newWave;
      timeLeft = Math.min(99, timeLeft + 6);
      addPopup(W / 2, H / 2 - 40, `WAVE ${wave}! +6s`, "#7ef2e2", 28);
    }

    capturedPolys.push({
      pts: poly,
      life: 0.75,
      maxLife: 0.75,
      hitMine,
    });

    const bonusTag = capturedCount >= 2 ? ` ×${capturedCount}` : "";
    addPopup(center.x, center.y, `A=${areaUnits} u²  +${loopScore}${bonusTag}`, hitMine ? "#ff8c7a" : "#f2c96b", 20);

    shake = Math.min(12, 3 + capturedCount * 2.2);
    sfxCapture(capturedCount);
    populateWave();
    updateHUD();
    hintEl.textContent = "Nice survey! Plant another harpoon to keep charting.";
  }

  function damageHull(reason) {
    if (invuln > 0) return;
    hull--;
    invuln = 1.3;
    shake = 10;
    sfxDamage();
    addPopup(ship.x, ship.y - 24, reason, "#ff7b6b", 16);
    updateHUD();
    if (hull <= 0) {
      endGame();
    }
  }

  // Input listeners
  window.addEventListener("keydown", (e) => {
    const code = e.code;
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(code)) {
      e.preventDefault();
    }
    keys.add(code);
    if (code === "Space" && !e.repeat) {
      if (state === "start" || state === "gameover") {
        startGame();
      } else {
        toggleHarpoon();
      }
    } else if (code === "KeyR" && state === "playing") {
      cancelLine();
    }
  });

  window.addEventListener("keyup", (e) => {
    keys.delete(e.code);
  });

  canvas.addEventListener("mousedown", () => {
    if (state === "playing") {
      toggleHarpoon();
    }
  });

  startBtn.addEventListener("click", startGame);
  restartBtn.addEventListener("click", startGame);

  // Update loop
  function update(dt) {
    clock += dt;

    if (state !== "playing") return;

    timeLeft -= dt;
    if (timeLeft <= 0) {
      timeLeft = 0;
      endGame();
      return;
    }

    if (invuln > 0) invuln = Math.max(0, invuln - dt);
    if (shake > 0) shake = Math.max(0, shake - dt * 28);

    // Steering
    let ix = 0, iy = 0;
    if (keys.has("KeyW") || keys.has("ArrowUp")) iy -= 1;
    if (keys.has("KeyS") || keys.has("ArrowDown")) iy += 1;
    if (keys.has("KeyA") || keys.has("ArrowLeft")) ix -= 1;
    if (keys.has("KeyD") || keys.has("ArrowRight")) ix += 1;

    if (ix !== 0 || iy !== 0) {
      const len = Math.hypot(ix, iy);
      ix /= len;
      iy /= len;
      const accel = 980;
      ship.vx += ix * accel * dt;
      ship.vy += iy * accel * dt;
      ship.angle = Math.atan2(ship.vy, ship.vx);
    }

    const drag = Math.pow(0.06, dt);
    ship.vx *= drag;
    ship.vy *= drag;

    const maxSpeed = 300;
    const spd = Math.hypot(ship.vx, ship.vy);
    if (spd > maxSpeed) {
      ship.vx = (ship.vx / spd) * maxSpeed;
      ship.vy = (ship.vy / spd) * maxSpeed;
    }

    ship.x += ship.vx * dt;
    ship.y += ship.vy * dt;

    // Keep inside bounds
    const pad = 22;
    if (ship.x < pad) { ship.x = pad; ship.vx *= -0.3; }
    if (ship.x > W - pad) { ship.x = W - pad; ship.vx *= -0.3; }
    if (ship.y < pad) { ship.y = pad; ship.vy *= -0.3; }
    if (ship.y > H - pad) { ship.y = H - pad; ship.vy *= -0.3; }

    // Record planimeter tether trail
    if (anchored) {
      const last = trail[trail.length - 1];
      if (!last || Math.hypot(ship.x - last.x, ship.y - last.y) >= 14) {
        const nextPt = { x: ship.x, y: ship.y };

        // Check self-intersection to auto-close loop
        let autoClosed = false;
        if (trail.length >= 6) {
          const segStart = trail[trail.length - 1];
          for (let i = 0; i < trail.length - 3; i++) {
            if (segIntersect(segStart, nextPt, trail[i], trail[i + 1])) {
              const loopPoly = trail.slice(i);
              closeLoop(loopPoly);
              autoClosed = true;
              break;
            }
          }
        }

        if (!autoClosed) {
          trail.push(nextPt);
          // Limit max trail length
          if (trail.length > 220) {
            trail.shift();
          }
        }
      }
    }

    // Update drifting items
    for (const item of items) {
      item.phase += dt * 2.4;
      item.x += item.vx * dt;
      item.y += item.vy * dt;
      if (item.x < 35 || item.x > W - 35) item.vx *= -1;
      if (item.y < 35 || item.y > H - 35) item.vy *= -1;

      // Direct collision with mine
      if (item.type === "mine" && Math.hypot(item.x - ship.x, item.y - ship.y) < item.radius + ship.radius) {
        addParticles(item.x, item.y, "#ff6b57", 20, 180);
        item.x = -999; // remove
        damageHull("Struck a mine!");
      }
    }
    items = items.filter(i => i.x > -100);

    // Update razor patrols (snap your tether if they cross it)
    for (const p of patrols) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.x < 28 || p.x > W - 28) p.vx *= -1;
      if (p.y < 28 || p.y > H - 28) p.vy *= -1;

      if (anchored && trail.length >= 2) {
        for (let i = 0; i < trail.length - 1; i++) {
          if (distToSeg(p.x, p.y, trail[i].x, trail[i].y, trail[i + 1].x, trail[i + 1].y) < p.radius + 3) {
            addParticles(p.x, p.y, "#e05a47", 14, 130);
            addPopup(p.x, p.y - 14, "LINE CUT!", "#ff8c7a", 15);
            cancelLine();
            break;
          }
        }
      }
    }

    // Particles & popups
    for (const pt of particles) {
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.vx *= Math.pow(0.18, dt);
      pt.vy *= Math.pow(0.18, dt);
      pt.life -= dt;
    }
    particles = particles.filter(p => p.life > 0);

    for (const pop of popups) {
      pop.y -= 34 * dt;
      pop.life -= dt;
    }
    popups = popups.filter(p => p.life > 0);

    for (const cp of capturedPolys) {
      cp.life -= dt;
    }
    capturedPolys = capturedPolys.filter(cp => cp.life > 0);

    updateHUD();
  }

  // Rendering
  function drawBackground() {
    const grad = ctx.createRadialGradient(W * 0.5, H * 0.42, 60, W * 0.5, H * 0.5, W * 0.72);
    grad.addColorStop(0, "#175263");
    grad.addColorStop(0.65, "#0d3542");
    grad.addColorStop(1, "#07212b");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Subtle cartography grid
    ctx.strokeStyle = "rgba(243, 230, 200, 0.065)";
    ctx.lineWidth = 1;
    const step = 64;
    for (let x = step; x < W; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }
    for (let y = step; y < H; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }

    // Center compass rose watermark
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.strokeStyle = "rgba(212, 164, 74, 0.12)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, 120, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 86, 0, Math.PI * 2);
    ctx.stroke();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const len = i % 2 === 0 ? 132 : 95;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len);
      ctx.stroke();
    }
    ctx.restore();

    // Gentle wave crests
    ctx.strokeStyle = "rgba(126, 242, 226, 0.06)";
    ctx.lineWidth = 1.5;
    for (let row = 0; row < 6; row++) {
      const yBase = 80 + row * 105;
      ctx.beginPath();
      for (let x = 0; x <= W; x += 28) {
        const y = yBase + Math.sin(x * 0.015 + clock * 1.1 + row) * 6;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }

  function drawCapturedPolys() {
    for (const cp of capturedPolys) {
      const alpha = cp.life / cp.maxLife;
      ctx.save();
      ctx.beginPath();
      cp.pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      ctx.fillStyle = cp.hitMine
        ? `rgba(224, 90, 71, ${0.28 * alpha})`
        : `rgba(242, 201, 107, ${0.28 * alpha})`;
      ctx.fill();
      ctx.strokeStyle = cp.hitMine
        ? `rgba(255, 130, 110, ${0.9 * alpha})`
        : `rgba(242, 201, 107, ${0.95 * alpha})`;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawPlanimeterLine() {
    if (!anchored || trail.length === 0) return;

    const previewPts = [...trail, { x: ship.x, y: ship.y }];
    if (previewPts.length >= 3) {
      ctx.save();
      ctx.beginPath();
      previewPts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      ctx.fillStyle = "rgba(76, 212, 192, 0.14)";
      ctx.fill();

      // Closing chord dashed line
      ctx.setLineDash([7, 6]);
      ctx.strokeStyle = "rgba(242, 201, 107, 0.55)";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(ship.x, ship.y);
      ctx.lineTo(anchor.x, anchor.y);
      ctx.stroke();
      ctx.restore();
    }

    // Active tether wire
    ctx.save();
    ctx.strokeStyle = "#f2c96b";
    ctx.lineWidth = 2.6;
    ctx.shadowColor = "rgba(242, 201, 107, 0.55)";
    ctx.shadowBlur = 8;
    ctx.beginPath();
    trail.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.lineTo(ship.x, ship.y);
    ctx.stroke();
    ctx.restore();

    // Brass harpoon anchor pin
    ctx.save();
    ctx.translate(anchor.x, anchor.y);
    const pulse = 1 + Math.sin(clock * 6) * 0.12;
    ctx.scale(pulse, pulse);
    ctx.fillStyle = "#f2c96b";
    ctx.strokeStyle = "#472f0a";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Live area readout near ship
    const liveArea = Math.round(shoelaceArea(previewPts) / 100);
    if (liveArea > 5) {
      ctx.save();
      ctx.font = "bold 12px 'Trebuchet MS', sans-serif";
      ctx.fillStyle = "#7ef2e2";
      ctx.fillText(`A: ${liveArea} u²`, ship.x + 18, ship.y - 16);
      ctx.restore();
    }
  }

  function drawItems() {
    for (const item of items) {
      const bob = Math.sin(item.phase) * 2.5;
      ctx.save();
      ctx.translate(item.x, item.y + bob);

      if (item.type === "pearl") {
        ctx.fillStyle = "#7ef2e2";
        ctx.shadowColor = "#4cd4c0";
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.arc(0, 0, item.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#e8fffc";
        ctx.beginPath();
        ctx.arc(-3, -3, 3, 0, Math.PI * 2);
        ctx.fill();
      } else if (item.type === "relic") {
        ctx.rotate(clock * 0.8 + item.phase);
        ctx.fillStyle = "#f2c96b";
        ctx.strokeStyle = "#6e4b12";
        ctx.lineWidth = 2;
        ctx.shadowColor = "rgba(242, 201, 107, 0.7)";
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.moveTo(0, -13);
        ctx.lineTo(11, 0);
        ctx.lineTo(0, 13);
        ctx.lineTo(-11, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (item.type === "buoy") {
        ctx.fillStyle = "#3dd67a";
        ctx.strokeStyle = "#0e3b22";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(-2.5, -6, 5, 12);
        ctx.fillRect(-6, -2.5, 12, 5);
      } else if (item.type === "mine") {
        ctx.rotate(-clock * 0.4 + item.phase);
        ctx.fillStyle = "#2b3033";
        ctx.strokeStyle = "#e05a47";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        for (let i = 0; i < 6; i++) {
          const a = (i * Math.PI) / 3;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * 10, Math.sin(a) * 10);
          ctx.lineTo(Math.cos(a) * 16, Math.sin(a) * 16);
          ctx.stroke();
        }
        ctx.fillStyle = "#ff6b57";
        ctx.beginPath();
        ctx.arc(0, 0, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }
  }

  function drawPatrols() {
    for (const p of patrols) {
      const a = Math.atan2(p.vy, p.vx);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(a);
      ctx.fillStyle = "#e05a47";
      ctx.strokeStyle = "#f3e6c8";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(15, 0);
      ctx.lineTo(-10, -8);
      ctx.lineTo(-6, 0);
      ctx.lineTo(-10, 8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawShip() {
    ctx.save();
    ctx.translate(ship.x, ship.y);
    ctx.rotate(ship.angle);
    if (invuln > 0 && Math.floor(clock * 14) % 2 === 0) {
      ctx.globalAlpha = 0.45;
    }

    // Wake glow
    ctx.fillStyle = "rgba(126, 242, 226, 0.2)";
    ctx.beginPath();
    ctx.arc(-8, 0, 12, 0, Math.PI * 2);
    ctx.fill();

    // Skiff hull
    ctx.fillStyle = "#f3e6c8";
    ctx.strokeStyle = "#d4a44a";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(18, 0);
    ctx.lineTo(-11, -11);
    ctx.lineTo(-7, 0);
    ctx.lineTo(-11, 11);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Brass harpoon bow tip
    ctx.fillStyle = "#e05a47";
    ctx.beginPath();
    ctx.arc(10, 0, 3.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawParticlesAndPopups() {
    for (const pt of particles) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    for (const pop of popups) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, pop.life / pop.maxLife);
      ctx.font = `bold ${pop.size}px 'Trebuchet MS', sans-serif`;
      ctx.textAlign = "center";
      ctx.fillStyle = "#041218";
      ctx.fillText(pop.text, pop.x + 1.5, pop.y + 1.5);
      ctx.fillStyle = pop.color;
      ctx.fillText(pop.text, pop.x, pop.y);
      ctx.restore();
    }
  }

  function render() {
    ctx.save();
    if (shake > 0.2) {
      ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    }
    drawBackground();
    drawCapturedPolys();
    drawPlanimeterLine();
    drawItems();
    drawPatrols();
    drawShip();
    drawParticlesAndPopups();
    ctx.restore();
  }

  let lastTime = performance.now();
  function loop(now) {
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    update(dt);
    render();
    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
})();
