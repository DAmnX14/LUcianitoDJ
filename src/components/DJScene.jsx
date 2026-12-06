// Escena 3D: DJ dinosaurio verde con auriculares, anteojos y consola.
// Las animaciones se mezclan entre estados (esperando, bailando, mezclando, celebrando, descansando)
// y se sincronizan con la fase de beat del deck activo y los niveles REALES medidos en la salida de audio.
import { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { engine } from '../engine.js';

const C = {
  skin: '#56c94a',
  skinDark: '#3a9e37',
  belly: '#cdf27e',
  spike: '#2f8a3b',
  shirt: '#1e1a40',
  neon: '#00e5ff',
  pink: '#ff3ea5',
  phones: '#1b1b22',
  white: '#ffffff',
  black: '#111111',
};

function useToon() {
  return useMemo(() => {
    const g = new Uint8Array([90, 160, 255]);
    const tex = new THREE.DataTexture(g, 3, 1, THREE.RedFormat);
    tex.minFilter = tex.magFilter = THREE.NearestFilter;
    tex.needsUpdate = true;
    return tex;
  }, []);
}

function Toon({ color, emissive, emissiveIntensity = 0, grad, ...rest }) {
  return <meshToonMaterial color={color} gradientMap={grad} emissive={emissive || '#000'} emissiveIntensity={emissiveIntensity} {...rest} />;
}

function textTexture(text, { fg = '#00e5ff', bg = 'rgba(0,0,0,0)', size = 128, font = 'bold 90px sans-serif' } = {}) {
  const c = document.createElement('canvas');
  c.width = size * 2;
  c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = bg;
  g.fillRect(0, 0, c.width, c.height);
  g.font = font;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = fg;
  g.shadowColor = fg;
  g.shadowBlur = 16;
  g.fillText(text, c.width / 2, c.height / 2 + 4);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const lerp = (a, b, k) => a + (b - a) * k;
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const smooth = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };
// Curva de golpe: vale 1 justo en el beat, cae rápido y vuelve a subir en el último tramo.
// Es continua, así el movimiento no salta y el punto más bajo coincide con el bombo.
const pulse = (b, attack = 0.14) => {
  b = ((b % 1) + 1) % 1;
  if (b < 1 - attack) { const x = 1 - b / (1 - attack); return x * x; }
  return smooth((b - (1 - attack)) / attack);
};
const hash = (str) => { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const LED_COUNT = 10;
const POSE_KEYS = ['rootY', 'rootX', 'rootRotY', 'torsoZ', 'torsoX', 'hipsZ', 'headX', 'headY', 'headZ', 'jaw', 'armLX', 'armRX', 'armLZ', 'armRZ', 'foreL', 'foreR', 'legL', 'legR', 'tail'];
const zeroPose = () => Object.fromEntries(POSE_KEYS.map((k) => [k, 0]));
const pose = (p) => ({ ...zeroPose(), armLX: -0.6, armRX: -0.6, armLZ: 0.25, armRZ: -0.25, foreL: -0.6, foreR: -0.6, tail: 1, ...p });
const addPose = (acc, p, w) => { if (w > 0) for (const k of POSE_KEYS) acc[k] += p[k] * w; return acc; };

// ---------------------------------------------------------------- pasos de baile
// Todos usan la fase de beat real de la canción: el cuerpo baja en cada golpe de bombo,
// los pasos laterales caen en los beats y el cambio de paso ocurre al empezar una frase.
const MOVES = ['bounce', 'pump', 'sway', 'dembow', 'handsup', 'build'];
const MOVE_FN = {
  // rebote clásico: cabeceo y rodillas en cada beat
  bounce: (c) => {
    const sw = Math.sin(2 * Math.PI * c.barPhase * 2) * (0.05 + 0.08 * c.I);
    return pose({
      rootY: -(0.04 + 0.1 * c.I) * c.hit, headX: (0.06 + 0.3 * c.I) * c.nodP, torsoZ: sw, hipsZ: -sw * 0.5, headZ: sw * 0.6, torsoX: 0.06 * c.hit,
      armLX: -0.75 - 0.3 * c.hit, armRX: -0.75 - 0.3 * c.hit, armLZ: 0.3, armRZ: -0.3, foreL: -0.9 - 0.3 * c.hit, foreR: -0.9 - 0.3 * c.hit,
      legL: c.odd ? 0.15 * c.hit : 0, legR: c.odd ? 0 : 0.15 * c.hit, jaw: 0.08 * c.I * c.hit,
    });
  },
  // puño arriba en cada beat alternando brazos (energía alta)
  pump: (c) => {
    const upL = c.odd ? 0 : c.P, upR = c.odd ? c.P : 0;
    return pose({
      rootY: -(0.06 + 0.08 * c.I) * c.hit, headX: (0.1 + 0.35 * c.I) * c.nodP, torsoX: 0.12 * c.hit,
      rootRotY: Math.sin(Math.PI * ((c.beatAbs % 2) + c.b)) * 0.12,
      armLX: -1.2 - (0.8 + 0.6 * c.I) * upL, armRX: -1.2 - (0.8 + 0.6 * c.I) * upR, armLZ: 0.2 - 0.75 * upL, armRZ: -0.2 + 0.75 * upR,
      foreL: -1.2 + 0.9 * upL, foreR: -1.2 + 0.9 * upR, legL: 0.2 * upL, legR: 0.2 * upR, jaw: 0.12 * c.I * c.P, tail: 1.3,
    });
  },
  // paso lateral cada 2 beats (temas tranquilos o sin bombo)
  sway: (c) => {
    const side = Math.cos(Math.PI * ((c.beatAbs % 2) + c.b));
    return pose({
      rootX: side * 0.1, rootY: -0.04 * c.hit, torsoZ: -side * 0.08, headZ: side * 0.14, hipsZ: side * 0.12, headX: 0.04 + 0.15 * c.I * c.nodP,
      armLX: -0.55 + side * 0.35, armRX: -0.55 - side * 0.35, armLZ: 0.35, armRZ: -0.35, foreL: -0.8, foreR: -0.8,
      legL: Math.max(0, -side) * 0.22, legR: Math.max(0, side) * 0.22, tail: 0.8,
    });
  },
  // movimiento de cadera con el patrón 3-3-2 del dembow (reggaetón, cumbia y temas lentos)
  dembow: (c) => {
    const cell = (c.beatAbs % 2) + c.b;
    const acc = [0, 0.75, 1.5, 2];
    let k = 0;
    while (cell >= acc[k + 1]) k++;
    const d = (cell - acc[k]) / (acc[k + 1] - acc[k]);
    const val = (1 - d) * (1 - d);
    const sideSign = (((c.beatAbs >> 1) * 3 + k) % 2) ? 1 : -1;
    const hip = sideSign * (0.1 + 0.1 * val);
    return pose({
      hipsZ: hip, torsoZ: -hip * 0.6, rootY: -0.05 * val, headX: 0.05 + 0.2 * c.I * c.nodP, rootRotY: sideSign * 0.08, headZ: -hip * 0.4,
      armLX: -1.0 - 0.2 * val, armRX: -1.0 - 0.2 * val, armLZ: 0.55, armRZ: -0.55, foreL: -1.5, foreR: -1.5,
      legL: sideSign > 0 ? 0.12 * val : 0, legR: sideSign < 0 ? 0.12 * val : 0, tail: 1.2,
    });
  },
  // manos arriba moviéndose de lado a lado (breaks)
  handsup: (c) => {
    const wv = Math.sin(2 * Math.PI * c.barPhase);
    return pose({
      armLX: -2.6, armRX: -2.6, armLZ: -0.6 + 0.3 * wv, armRZ: 0.6 + 0.3 * wv, foreL: -0.3, foreR: -0.3,
      torsoZ: 0.1 * wv, headZ: 0.1 * wv, headX: -0.1 + 0.12 * c.nodP, rootY: -0.03 * c.hit, tail: 0.7,
    });
  },
  // subida antes del drop: brazos que suben y sacudidas cada vez más rápidas
  build: (c) => {
    const acc = clamp01(c.build);
    const rate = acc < 0.4 ? 1 : acc < 0.75 ? 2 : 4;
    const sp = pulse(c.b * rate);
    return pose({
      armLX: lerp(-0.8, -2.6, acc) - 0.15 * sp, armRX: lerp(-0.8, -2.6, acc) - 0.15 * sp, armLZ: 0.3 - 0.9 * acc, armRZ: -0.3 + 0.9 * acc,
      foreL: lerp(-0.9, -0.3, acc), foreR: lerp(-0.9, -0.3, acc), rootY: -(0.03 + 0.05 * acc) * sp, headX: 0.25 * sp * (0.5 + 0.5 * acc),
      torsoX: 0.05 * sp, torsoZ: 0.03 * Math.sin(2 * Math.PI * c.b * rate), jaw: 0.12 * acc, tail: 1 + acc,
    });
  },
};
function pickMove(v, h, hasBass, high) {
  if (v.section === 'build') return 'build';
  if (v.section === 'break') return h % 2 ? 'handsup' : 'sway';
  if (!hasBass) return 'sway';
  const bpm = v.bpm || 120;
  if (bpm <= 106) return (high ? ['dembow', 'dembow', 'pump', 'dembow'] : ['dembow', 'dembow', 'sway', 'bounce'])[h % 4];
  if (bpm <= 128) return (high ? ['pump', 'bounce', 'pump', 'bounce'] : ['bounce', 'pump', 'sway', 'bounce'])[h % 4];
  return (high ? ['pump', 'pump', 'bounce', 'pump'] : ['pump', 'bounce', 'pump', 'sway'])[h % 4];
}

const idlePose = (t) => pose({ rootRotY: Math.sin(t * 0.4) * 0.15, headY: Math.sin(t * 0.7) * 0.45, armLX: -0.45 + Math.sin(t * 1.6) * 0.05, armRX: -0.45 + Math.sin(t * 1.6) * 0.05, tail: 0 });
const waitPose = (t) => pose({ headZ: 0.22, headY: Math.sin(t * 1.3) * 0.25, armLX: -0.45, armRX: -1.05, foreR: -1.3, tail: 0 });
const restPose = () => pose({ rootY: -0.32, torsoX: 0.25, headX: 0.5, armLX: -0.15, armRX: -0.15, legL: -0.9, legR: -0.9, tail: 0 });

// Mezclando: una mano mueve el crossfader hacia el plato que entra, la otra trabaja el plato/EQ.
// Con la técnica de eco levanta el brazo durante el eco y lo baja de golpe cuando entra la nueva.
function mixPose(v, c) {
  const F = v.fromSide === 0 ? 'L' : 'R';
  const T = F === 'L' ? 'R' : 'L';
  const sgF = F === 'L' ? 1 : -1;
  const k = smooth(v.mixProgress || 0);
  const since = v.sinceSwap ?? 99;
  const p = pose({
    torsoX: 0.22, rootRotY: (v.toSide === 1 ? 1 : -1) * 0.12, headX: 0.32 + 0.14 * c.nodP + 0.2 * (v.swap || 0), headZ: (v.toSide === 1 ? 1 : -1) * 0.08,
    rootY: -0.04 * c.hit + (since >= 0 && since < 0.4 ? 0.14 * Math.sin(Math.PI * since / 0.4) : 0),
    legL: c.odd ? 0.1 * c.P : 0, legR: c.odd ? 0 : 0.1 * c.P, tail: 0.6, jaw: 0.1 * (v.swap || 0),
  });
  p[`arm${F}X`] = -1.1;
  p[`arm${F}Z`] = sgF * (0.3 + 0.4 * k);
  p[`fore${F}`] = -0.35;
  let up = 0;
  if (v.technique === 'echo') up = since < 0 ? clamp01(1 + since / 4) : Math.pow(v.swap || 0, 4);
  // en mezclas largas, un compás de cada cuatro la mano libre arenga al público al ritmo
  const hype = v.technique === 'blend' && Math.abs(since) > 1 && c.barIndex % 4 === 3 ? 1 : 0;
  p[`arm${T}X`] = hype ? -1.3 - 1.2 * c.P : -1.0 - 0.12 * c.P - 1.8 * up;
  p[`arm${T}Z`] = sgF * (0.1 + 0.5 * Math.max(up, hype * c.P));
  if (hype) p.headX = 0.1 + 0.3 * c.nodP;
  p[`fore${T}`] = -0.5 + 0.6 * (v.swap || 0) + 0.3 * up + Math.sin(c.t * 9) * 0.15 * (1 - up);
  return p;
}

// Festejo después de cada mezcla: saltos en cada beat, brazos arriba y un giro completo.
function celebratePose(v, c) {
  const jump = Math.sin(Math.PI * c.b);
  return pose({
    rootY: 0.2 * jump, armLX: -2.5 - 0.3 * c.P, armRX: -2.5 - 0.3 * c.P, armLZ: -0.85 + 0.2 * c.P, armRZ: 0.85 - 0.2 * c.P, foreL: -0.2, foreR: -0.2,
    headX: -0.25 + 0.15 * c.P, jaw: 0.3, torsoX: -0.05, legL: c.odd ? 0.3 * jump : 0, legR: c.odd ? 0 : 0.3 * jump, tail: 1.6,
  });
}

// ---------------------------------------------------------------- confeti
const CONF_N = 220;
const CONF_COLORS = ['#ff3ea5', '#00e5ff', '#ffd23f', '#3dff8a', '#b388ff'];
function makeConfetti() {
  return { p: new Float32Array(CONF_N * 3), v: new Float32Array(CONF_N * 3), r: new Float32Array(CONF_N * 3), life: new Float32Array(CONF_N), alive: 0, next: 0 };
}
function burst(cf, n) {
  for (let j = 0; j < n; j++) {
    const i = cf.next; cf.next = (cf.next + 1) % CONF_N;
    const a = Math.random() * Math.PI * 2, sp = 1.5 + Math.random() * 2.5;
    cf.p.set([(Math.random() - 0.5) * 1.2, 2.6 + Math.random() * 0.6, 0.6 + (Math.random() - 0.5) * 0.6], i * 3);
    cf.v.set([Math.cos(a) * sp * 0.8, 3 + Math.random() * 3, Math.sin(a) * sp * 0.5 + 0.8], i * 3);
    cf.r.set([Math.random() * 6, Math.random() * 6, Math.random() * 6], i * 3);
    cf.life[i] = 2.5 + Math.random() * 1.5;
  }
}
function stepConfetti(cf, mesh, dt, o) {
  if (!mesh) return;
  let alive = 0;
  for (let i = 0; i < CONF_N; i++) {
    if (cf.life[i] > 0) {
      cf.life[i] -= dt;
      const k = i * 3;
      cf.v[k + 1] -= 6 * dt;
      cf.v[k] *= 1 - 1.2 * dt; cf.v[k + 2] *= 1 - 1.2 * dt;
      if (cf.v[k + 1] < -1.2) cf.v[k + 1] = -1.2 + Math.sin(cf.r[k] * 3) * 0.2; // caída lenta como papel
      cf.p[k] += cf.v[k] * dt; cf.p[k + 1] += cf.v[k + 1] * dt; cf.p[k + 2] += cf.v[k + 2] * dt;
      cf.r[k] += dt * 5; cf.r[k + 1] += dt * 7;
      if (cf.p[k + 1] < 0.02) cf.life[i] = 0;
    }
    const on = cf.life[i] > 0;
    if (on) alive++;
    o.position.set(cf.p[i * 3], cf.p[i * 3 + 1], cf.p[i * 3 + 2]);
    o.rotation.set(cf.r[i * 3], cf.r[i * 3 + 1], cf.r[i * 3 + 2]);
    o.scale.setScalar(on ? Math.min(1, cf.life[i] * 2) : 0);
    o.updateMatrix();
    mesh.setMatrixAt(i, o.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  cf.alive = alive;
}
const tmpObj = new THREE.Object3D();

function Dino() {
  const grad = useToon();
  const r = {
    root: useRef(), hips: useRef(), torso: useRef(), head: useRef(), jaw: useRef(),
    armL: useRef(), armR: useRef(), foreL: useRef(), foreR: useRef(),
    legL: useRef(), legR: useRef(), tail: [useRef(), useRef(), useRef(), useRef()],
    lidL: useRef(), lidR: useRef(), glasses: useRef(), phoneRingL: useRef(), phoneRingR: useRef(),
    platterA: useRef(), platterB: useRef(), leds: useRef(), zzz: useRef(), faderKnob: useRef(),
    lightA: useRef(), lightB: useRef(), spot1: useRef(), spot2: useRef(), floorRing: useRef(), shirtLogo: useRef(),
    knobs: useRef(), labelA: useRef(), labelB: useRef(), confetti: useRef(),
  };
  const st = useRef({
    w: { idle: 1, dance: 0, mix: 0, celebrate: 0, rest: 0, wait: 0 }, mw: Object.fromEntries(MOVES.map((m) => [m, m === 'bounce' ? 1 : 0])),
    move: 'bounce', moveKey: '', I: 0, cue: 0, groove: 0, blinkT: 2, blink: 0, spotT: 0, conf: makeConfetti(), wasCelebrating: false, impactFired: false,
  });
  const logoTex = useMemo(() => textTexture('LUcianito', { fg: C.neon, font: 'bold 50px sans-serif' }), []);
  const zTex = useMemo(() => textTexture('Z', { fg: '#c9b6ff', font: 'bold 110px sans-serif' }), []);

  useFrame((state, dt) => {
    dt = Math.min(dt, 0.05);
    const v = engine.getVisual();
    const s = st.current;
    const t = state.clock.elapsedTime;
    const ks = Math.min(1, dt * 6);

    // ---------- estado principal (mezcla suave entre animaciones)
    for (const k of Object.keys(s.w)) s.w[k] = lerp(s.w[k], v.mode === k ? 1 : 0, Math.min(1, dt * 7));
    const W = s.w;
    s.I = lerp(s.I, v.intensity, ks);
    const I = s.I;
    s.cue = lerp(s.cue, v.cue, Math.min(1, dt * 5));
    s.groove = lerp(s.groove, v.groove, Math.min(1, dt * 2));
    const b = v.beatPhase || 0;
    const beatAbs = (v.barIndex || 0) * 4 + (v.beatInBar || 0);
    const odd = beatAbs % 2;
    const bpm = v.bpm || 120;
    // golpe: baja rápido hasta el beat y sube despacio (el punto más bajo coincide con el bombo)
    const P = pulse(b);
    const kickAmt = 0.45 + 0.55 * s.groove;
    const hit = P * kickAmt + Math.min(0.3, v.kick * 0.35);
    // por encima de 140 BPM el cabeceo va a medio tiempo (como haría una persona)
    const nodP = bpm > 140 ? pulse(((beatAbs % 2) + b) / 2) : P;

    // ---------- paso de baile: cambia en cada frase de 8 compases según tempo, energía y sección
    // niveles con histéresis: si entra/sale el bajo o la energía cambia mucho, el paso se adapta en el acto
    s.gB = s.gB ? s.groove > 0.12 : s.groove > 0.2;
    s.eB = s.eB ? I > 0.6 : I > 0.72;
    const moveKey = `${v.trackKey}|${v.phrase}|${v.section}|${s.gB ? 1 : 0}${s.eB ? 1 : 0}`;
    if (moveKey !== s.moveKey) {
      s.moveKey = moveKey;
      s.move = pickMove(v, hash(moveKey), s.gB, s.eB);
    }
    for (const m of MOVES) s.mw[m] = lerp(s.mw[m], s.move === m ? 1 : 0, Math.min(1, dt * 3));
    const ctxB = { b, P, hit, nodP, I, odd, beatAbs, barPhase: v.barPhase || 0, barIndex: v.barIndex || 0, build: v.build, t, beatInBar: v.beatInBar || 0 };
    const pose = zeroPose();
    let mwSum = 0;
    for (const m of MOVES) mwSum += s.mw[m];
    for (const m of MOVES) if (s.mw[m] > 0.001) addPose(pose, MOVE_FN[m](ctxB), s.mw[m] / Math.max(1e-3, mwSum));

    // ---------- poses por estado
    const final = zeroPose();
    addPose(final, pose, W.dance);
    addPose(final, idlePose(t), W.idle);
    addPose(final, waitPose(t), W.wait);
    addPose(final, restPose(t), W.rest);
    addPose(final, mixPose(v, ctxB, s), W.mix);
    addPose(final, celebratePose(v, ctxB), W.celebrate);

    // anticipación: auricular a la oreja del lado del plato que entra y mirada a la consola
    const cue = s.cue * (W.dance + W.mix * 0.3);
    if (cue > 0.001) {
      const side = v.toSide === 0 ? 'L' : 'R';
      const sg = side === 'L' ? -1 : 1;
      final[`arm${side}X`] = lerp(final[`arm${side}X`], -2.75, cue);
      final[`arm${side}Z`] = lerp(final[`arm${side}Z`], sg * 0.12, cue);
      final[`fore${side}`] = lerp(final[`fore${side}`], -1.25, cue);
      final.headZ = lerp(final.headZ, sg * 0.28, cue);
      final.headY = lerp(final.headY, sg * 0.25, cue);
      final.rootRotY = lerp(final.rootRotY, sg * 0.12, cue);
    }
    // impacto del "drop": salto grande con brazos abiertos
    const imp = (v.impact || 0) * (W.dance + W.celebrate);
    if (imp > 0.001) {
      final.rootY += 0.32 * Math.sin(Math.PI * Math.min(1, imp)) * imp;
      final.armLX = lerp(final.armLX, -2.4, imp); final.armRX = lerp(final.armRX, -2.4, imp);
      final.armLZ = lerp(final.armLZ, -0.9, imp); final.armRZ = lerp(final.armRZ, 0.9, imp);
      final.jaw = Math.max(final.jaw, 0.3 * imp);
    }

    // ---------- aplicar al esqueleto (con suavizado leve para que no tiemble)
    const sm = Math.min(1, dt * 22);
    const R = r;
    R.root.current.position.y = lerp(R.root.current.position.y, final.rootY + Math.sin(t * 1.6) * 0.012, sm);
    R.root.current.position.x = lerp(R.root.current.position.x, final.rootX, sm);
    s.rotBase = lerp(s.rotBase || 0, final.rootRotY, sm);
    // giro completo durante el primer compás del festejo (2π ≡ 0, así que al terminar no hay salto)
    const cb = v.mode === 'celebrate' ? v.celebrateBeat || 0 : 0;
    const spinA = cb > 0 && cb < 4 ? 2 * Math.PI * smooth(cb / 4) : 0;
    R.root.current.rotation.y = s.rotBase + spinA;
    R.torso.current.rotation.z = lerp(R.torso.current.rotation.z, final.torsoZ, sm);
    R.torso.current.rotation.x = lerp(R.torso.current.rotation.x, final.torsoX, sm);
    R.hips.current.rotation.z = lerp(R.hips.current.rotation.z, final.hipsZ, sm);
    R.head.current.rotation.x = lerp(R.head.current.rotation.x, final.headX, sm);
    R.head.current.rotation.y = lerp(R.head.current.rotation.y, final.headY, sm);
    R.head.current.rotation.z = lerp(R.head.current.rotation.z, final.headZ, sm);
    R.jaw.current.rotation.x = lerp(R.jaw.current.rotation.x, final.jaw, sm);
    R.armL.current.rotation.x = lerp(R.armL.current.rotation.x, final.armLX, sm);
    R.armR.current.rotation.x = lerp(R.armR.current.rotation.x, final.armRX, sm);
    R.armL.current.rotation.z = lerp(R.armL.current.rotation.z, final.armLZ, sm);
    R.armR.current.rotation.z = lerp(R.armR.current.rotation.z, final.armRZ, sm);
    R.foreL.current.rotation.x = lerp(R.foreL.current.rotation.x, final.foreL, sm);
    R.foreR.current.rotation.x = lerp(R.foreR.current.rotation.x, final.foreR, sm);
    R.legL.current.rotation.x = lerp(R.legL.current.rotation.x, final.legL, sm);
    R.legR.current.rotation.x = lerp(R.legR.current.rotation.x, final.legR, sm);
    const active = W.dance + W.mix + W.celebrate;
    R.tail.forEach((ref, i) => {
      const ph = 2 * Math.PI * (bpm > 140 ? ((beatAbs % 2) + b) / 2 : b) - i * 0.6;
      ref.current.rotation.y = active * Math.sin(ph) * (0.1 + 0.25 * I) * final.tail + (W.idle + W.wait) * Math.sin(t * 1.5 - i * 0.5) * 0.15;
      ref.current.rotation.x = -0.08 + W.rest * 0.05;
    });

    // ojos: parpadeo, dormido al descansar, entrecerrados de gusto al festejar
    s.blinkT -= dt;
    if (s.blinkT <= 0) { s.blink = 1; s.blinkT = 2.5 + Math.random() * 3; }
    s.blink = Math.max(0, s.blink - dt * 7);
    const lid = Math.max(W.rest, Math.sin(s.blink * Math.PI), W.celebrate * 0.35);
    for (const l of [R.lidL, R.lidR]) {
      l.current.scale.y = 0.05 + 0.95 * lid;
      l.current.visible = lid > 0.08;
    }
    R.glasses.current.visible = !!engine.prefs.sunglasses;

    // ---------- consola: crossfader, perillas de EQ y platos
    const sideX = (side) => (side === 0 ? -0.18 : 0.18);
    const knobTarget = v.mixing ? lerp(sideX(v.fromSide), sideX(v.toSide), smooth(v.mixProgress)) : sideX(v.fromSide);
    R.faderKnob.current.position.x = lerp(R.faderKnob.current.position.x, knobTarget, Math.min(1, dt * 12));
    // perilla de graves del plato entrante: gira en el intercambio de graves
    const swapK = v.sinceSwap >= 0 ? Math.min(1, v.sinceSwap * 4) : 0;
    R.knobs.current.children.forEach((k, i) => {
      const target = i === 0 ? (v.mixing || v.swap > 0.01 ? -2.2 + 2.2 * swapK : 0) : i === 2 ? (v.mixing ? Math.sin(t * 3) * 0.6 * (1 - swapK) : 0) : 0;
      k.rotation.y = lerp(k.rotation.y, target, Math.min(1, dt * 10));
    });
    R.platterA.current.rotation.y -= dt * v.rateA * 2 * Math.PI * 0.55;
    R.platterB.current.rotation.y -= dt * v.rateB * 2 * Math.PI * 0.55;
    // el plato que va a entrar late con el beat mientras el DJ lo pre-escucha
    [R.labelA, R.labelB].forEach((ref, i) => {
      const incoming = i === v.toSide && (s.cue > 0.02 || v.mixing);
      ref.current.material.emissiveIntensity = 0.5 + (incoming ? 1.8 * P + 0.6 : 0) + (i === v.fromSide && active > 0.5 ? 0.6 * hit * I : 0);
    });
    const lvl = Math.min(1, v.bass * 1.2 + I * 0.4);
    R.leds.current.children.forEach((m, i) => {
      m.material.emissiveIntensity = i / LED_COUNT < lvl ? 1.6 : 0.08;
    });

    // ---------- luces: laten con el bombo, destellan en el cambio de canción y en los drops
    const party = active > 0.3 ? 1 : 0.15;
    const flash = Math.max(v.swap || 0, v.impact || 0, W.celebrate * P * 0.8);
    const glow = 0.4 + (active > 0.3 ? 2.2 * hit * I + 1.5 * v.bass : 0) + 3 * flash;
    R.phoneRingL.current.material.emissiveIntensity = glow + (v.toSide === 0 ? 2 * s.cue * P : 0);
    R.phoneRingR.current.material.emissiveIntensity = glow + (v.toSide === 1 ? 2 * s.cue * P : 0);
    R.shirtLogo.current.material.opacity = 0.55 + 0.45 * (active > 0.3 ? Math.min(1, hit * I + flash) : 0.3);
    R.lightA.current.intensity = 6 + party * (10 * v.bass + 14 * hit * I) + 30 * flash;
    R.lightB.current.intensity = 6 + party * (10 * v.bass + 14 * (odd ? hit : 0) * I) + 30 * flash;
    const spin = W.celebrate * 2.5 + W.mix * 0.8;
    s.spotT += dt * (1 + spin);
    R.spot1.current.rotation.z = Math.sin(s.spotT * 0.7) * 0.5 * (0.3 + party);
    R.spot2.current.rotation.z = -Math.sin(s.spotT * 0.8 + 1) * 0.5 * (0.3 + party);
    R.spot1.current.children[0].material.opacity = 0.05 + 0.12 * party * (0.4 + hit * I) + 0.2 * flash;
    R.spot2.current.children[0].material.opacity = 0.05 + 0.12 * party * (0.4 + (odd ? hit : 0) * I) + 0.2 * flash;
    R.floorRing.current.material.emissiveIntensity = 0.3 + party * (1.5 * v.bass + hit * I) + 2.5 * flash;
    const sc = 1 + party * 0.05 * hit * I + 0.25 * (v.swap || 0) * (1 - (v.swap || 0)) * 4;
    R.floorRing.current.scale.set(sc, sc, 1);

    // ---------- confeti al terminar cada mezcla (y en los drops grandes)
    const celebrating = v.mode === 'celebrate';
    if (celebrating && !s.wasCelebrating) burst(s.conf, 140);
    if ((v.impact || 0) > 0.9 && !s.impactFired) { burst(s.conf, 60); s.impactFired = true; }
    if ((v.impact || 0) < 0.5) s.impactFired = false;
    s.wasCelebrating = celebrating;
    stepConfetti(s.conf, R.confetti.current, dt, tmpObj);

    // Zzz al descansar
    R.zzz.current.visible = W.rest > 0.5;
    R.zzz.current.children.forEach((z, i) => {
      const p = (t * 0.35 + i / 3) % 1;
      z.position.set(0.55 + p * 0.5, 2.95 + p * 0.9, 0.2);
      z.material.opacity = Math.sin(p * Math.PI) * W.rest;
      z.scale.setScalar(0.18 + p * 0.22);
    });

    // datos para pruebas automáticas
    if (typeof window !== 'undefined') {
      const prev = window.__djAvatar;
      window.__djAvatar = {
        mode: v.mode, move: s.move, intensity: I, nod: R.head.current.rotation.x, nodTarget: final.headX, bounce: final.rootY, beatPhase: b, bass: v.bass,
        cue: s.cue, fader: R.faderKnob.current.position.x, mixProgress: v.mixProgress, technique: v.technique, section: v.section,
        confetti: s.conf.alive, bursts: (prev?.bursts || 0) + (celebrating && !prev?.celebrating ? 1 : 0), celebrating,
        cues: (prev?.cues || 0) + (s.cue > 0.5 && !(prev?.cue > 0.5) ? 1 : 0),
        moves: prev?.moves?.includes(s.move) ? prev.moves : [...(prev?.moves || []), s.move],
        frames: (prev?.frames || 0) + 1,
      };
    }
  });

  const spikes = [];
  for (let i = 0; i < 5; i++) spikes.push([0, 0.95 - i * 0.22, -0.48 - Math.sin((i / 4) * Math.PI) * 0.05, 0.11 - i * 0.008]);

  return (
    <group>
      <group ref={r.root}>
        <group ref={r.hips} position={[0, 0.85, 0]}>
          {/* piernas */}
          {[[-0.28, r.legL], [0.28, r.legR]].map(([x, ref]) => (
            <group key={x} ref={ref} position={[x, 0, 0]}>
              <mesh position={[0, -0.38, 0]} castShadow>
                <capsuleGeometry args={[0.2, 0.42, 6, 12]} />
                <Toon color={C.skin} grad={grad} />
              </mesh>
              <mesh position={[0, -0.78, 0.1]} scale={[1, 0.55, 1.4]} castShadow>
                <sphereGeometry args={[0.2, 16, 12]} />
                <Toon color={C.skinDark} grad={grad} />
              </mesh>
            </group>
          ))}
          {/* cola */}
          <group ref={r.tail[0]} position={[0, 0.05, -0.45]}>
            <mesh rotation={[-1.3, 0, 0]} position={[0, -0.02, -0.18]}><coneGeometry args={[0.3, 0.55, 16]} /><Toon color={C.skin} grad={grad} /></mesh>
            <group ref={r.tail[1]} position={[0, -0.06, -0.4]}>
              <mesh rotation={[-1.4, 0, 0]} position={[0, 0, -0.16]}><coneGeometry args={[0.2, 0.45, 14]} /><Toon color={C.skin} grad={grad} /></mesh>
              <group ref={r.tail[2]} position={[0, -0.02, -0.35]}>
                <mesh rotation={[-1.45, 0, 0]} position={[0, 0, -0.12]}><coneGeometry args={[0.12, 0.35, 12]} /><Toon color={C.skin} grad={grad} /></mesh>
                <group ref={r.tail[3]} position={[0, 0, -0.26]}>
                  <mesh rotation={[-1.5, 0, 0]} position={[0, 0.06, -0.02]}><coneGeometry args={[0.05, 0.14, 8]} /><Toon color={C.spike} grad={grad} /></mesh>
                </group>
              </group>
            </group>
          </group>
          {/* torso */}
          <group ref={r.torso} position={[0, 0.2, 0]}>
            <mesh position={[0, 0.45, 0]} castShadow>
              <capsuleGeometry args={[0.55, 0.55, 8, 20]} />
              <Toon color={C.skin} grad={grad} />
            </mesh>
            {/* camiseta de DJ */}
            <mesh position={[0, 0.32, 0]}>
              <cylinderGeometry args={[0.575, 0.6, 0.62, 28, 1, true]} />
              <Toon color={C.shirt} grad={grad} side={THREE.DoubleSide} />
            </mesh>
            <mesh position={[0, 0.64, 0]} rotation={[Math.PI / 2, 0, 0]}>
              <torusGeometry args={[0.565, 0.03, 8, 32]} />
              <Toon color={C.neon} emissive={C.neon} emissiveIntensity={0.7} grad={grad} />
            </mesh>
            <mesh ref={r.shirtLogo} position={[0, 0.34, 0.6]}>
              <planeGeometry args={[0.62, 0.31]} />
              <meshBasicMaterial map={logoTex} transparent toneMapped={false} />
            </mesh>
            {/* barriga */}
            <mesh position={[0, 0.82, 0.38]} scale={[0.38, 0.3, 0.18]}>
              <sphereGeometry args={[1, 18, 14]} />
              <Toon color={C.belly} grad={grad} />
            </mesh>
            {/* púas */}
            {spikes.map(([x, y, z, s], i) => (
              <mesh key={i} position={[x, y, z]} rotation={[-0.5, 0, 0]} scale={[1, 1, 0.6]}>
                <coneGeometry args={[s, s * 2.2, 8]} />
                <Toon color={C.spike} grad={grad} />
              </mesh>
            ))}
            {/* brazos */}
            {[[-0.52, r.armL, r.foreL], [0.52, r.armR, r.foreR]].map(([x, ref, fref]) => (
              <group key={x} ref={ref} position={[x, 0.75, 0.15]}>
                <mesh position={[0, -0.16, 0]}>
                  <capsuleGeometry args={[0.09, 0.2, 4, 10]} />
                  <Toon color={C.skin} grad={grad} />
                </mesh>
                <group ref={fref} position={[0, -0.32, 0]}>
                  <mesh position={[0, -0.12, 0]}>
                    <capsuleGeometry args={[0.08, 0.16, 4, 10]} />
                    <Toon color={C.skin} grad={grad} />
                  </mesh>
                  <mesh position={[0, -0.27, 0]}>
                    <sphereGeometry args={[0.1, 12, 10]} />
                    <Toon color={C.skinDark} grad={grad} />
                  </mesh>
                  {[-0.05, 0, 0.05].map((fx) => (
                    <mesh key={fx} position={[fx, -0.35, 0.03]}>
                      <sphereGeometry args={[0.035, 8, 6]} />
                      <Toon color={C.white} grad={grad} />
                    </mesh>
                  ))}
                </group>
              </group>
            ))}
            {/* cabeza */}
            <group ref={r.head} position={[0, 1.15, 0.05]}>
              <mesh position={[0, 0.3, 0]} scale={[1, 0.92, 0.95]} castShadow>
                <sphereGeometry args={[0.58, 28, 22]} />
                <Toon color={C.skin} grad={grad} />
              </mesh>
              {/* hocico */}
              <mesh position={[0, 0.16, 0.45]} scale={[0.48, 0.3, 0.42]}>
                <sphereGeometry args={[1, 24, 16]} />
                <Toon color={C.skin} grad={grad} />
              </mesh>
              {[-0.1, 0.1].map((x) => (
                <mesh key={x} position={[x, 0.25, 0.84]}>
                  <sphereGeometry args={[0.03, 8, 6]} />
                  <meshBasicMaterial color={C.black} />
                </mesh>
              ))}
              {/* mandíbula / sonrisa */}
              <group ref={r.jaw} position={[0, 0.06, 0.35]}>
                <mesh position={[0, -0.02, 0.18]} scale={[0.4, 0.14, 0.3]}>
                  <sphereGeometry args={[1, 18, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2]} />
                  <Toon color={C.belly} grad={grad} />
                </mesh>
              </group>
              <mesh position={[0, 0.07, 0.7]} rotation={[0.35, 0, Math.PI]}>
                <torusGeometry args={[0.2, 0.025, 8, 20, Math.PI]} />
                <meshBasicMaterial color="#1a3d12" />
              </mesh>
              {[-0.1, 0.1].map((x) => (
                <mesh key={x} position={[x, 0.02, 0.74]} rotation={[Math.PI, 0, 0]}>
                  <coneGeometry args={[0.03, 0.07, 6]} />
                  <Toon color={C.white} grad={grad} />
                </mesh>
              ))}
              {/* mejillas */}
              {[-0.38, 0.38].map((x) => (
                <mesh key={x} position={[x, 0.12, 0.42]} scale={[1, 0.6, 0.3]}>
                  <sphereGeometry args={[0.08, 10, 8]} />
                  <meshBasicMaterial color="#ff8fb8" transparent opacity={0.7} />
                </mesh>
              ))}
              {/* ojos */}
              {[[-0.21, r.lidL], [0.21, r.lidR]].map(([x, lid]) => (
                <group key={x} position={[x, 0.42, 0.42]}>
                  <mesh><sphereGeometry args={[0.135, 18, 14]} /><meshBasicMaterial color={C.white} /></mesh>
                  <mesh position={[0, -0.01, 0.1]}><sphereGeometry args={[0.07, 14, 10]} /><meshBasicMaterial color={C.black} /></mesh>
                  <mesh position={[0.025, 0.025, 0.16]}><sphereGeometry args={[0.022, 8, 6]} /><meshBasicMaterial color={C.white} /></mesh>
                  <group ref={lid} position={[0, 0.14, 0]}>
                    <mesh position={[0, -0.14, 0]} scale={[1.08, 1.08, 1.08]}>
                      <sphereGeometry args={[0.135, 18, 14]} />
                      <Toon color={C.skinDark} grad={grad} />
                    </mesh>
                  </group>
                </group>
              ))}
              {/* púas de la cabeza */}
              {[[0.85, -0.05, 0.11], [0.78, -0.3, 0.1], [0.6, -0.5, 0.09]].map(([y, z, s], i) => (
                <mesh key={i} position={[0, y, z]} rotation={[-0.6 - i * 0.3, 0, 0]}>
                  <coneGeometry args={[s, s * 2, 8]} />
                  <Toon color={C.spike} grad={grad} />
                </mesh>
              ))}
              {/* auriculares profesionales */}
              <mesh position={[0, 0.35, -0.02]} rotation={[0, 0, 0]}>
                <torusGeometry args={[0.62, 0.05, 10, 32, Math.PI]} />
                <Toon color={C.phones} grad={grad} />
              </mesh>
              {[-1, 1].map((sx) => (
                <group key={sx} position={[sx * 0.6, 0.3, -0.02]} rotation={[0, 0, (sx * Math.PI) / 2]}>
                  <mesh><cylinderGeometry args={[0.19, 0.19, 0.14, 24]} /><Toon color={C.phones} grad={grad} /></mesh>
                  <mesh ref={sx < 0 ? r.phoneRingL : r.phoneRingR} position={[0, sx * -0.075, 0]} rotation={[Math.PI / 2, 0, 0]}>
                    <torusGeometry args={[0.13, 0.025, 8, 24]} />
                    <meshStandardMaterial color={C.pink} emissive={C.pink} emissiveIntensity={0.5} />
                  </mesh>
                </group>
              ))}
              {/* anteojos */}
              <group ref={r.glasses} position={[0, 0.39, 0.58]} rotation={[0.12, 0, 0]}>
                {[-0.21, 0.21].map((x) => (
                  <group key={x} position={[x, 0, 0]}>
                    <mesh>
                      <boxGeometry args={[0.29, 0.15, 0.03]} />
                      <meshStandardMaterial color="#1a0d3d" metalness={0.5} roughness={0.15} emissive="#6a3df0" emissiveIntensity={0.3} transparent opacity={0.55} />
                    </mesh>
                    <mesh position={[0, 0.085, 0]}><boxGeometry args={[0.31, 0.03, 0.035]} /><meshStandardMaterial color="#ff3ea5" emissive="#ff3ea5" emissiveIntensity={0.4} /></mesh>
                  </group>
                ))}
                <mesh><boxGeometry args={[0.14, 0.03, 0.03]} /><meshStandardMaterial color="#222" /></mesh>
              </group>
            </group>
          </group>
        </group>
      </group>

      {/* consola de DJ */}
      <group position={[0, 0, 0.95]}>
        <mesh position={[0, 0.55, 0]} castShadow receiveShadow>
          <boxGeometry args={[2.6, 1.1, 0.8]} />
          <meshStandardMaterial color="#15152a" roughness={0.6} />
        </mesh>
        <mesh position={[0, 0.55, 0.405]}>
          <planeGeometry args={[2.5, 0.9]} />
          <meshStandardMaterial color="#0c0c1c" emissive="#6c2bd9" emissiveIntensity={0.25} />
        </mesh>
        <mesh position={[0, 0.85, 0.41]}>
          <planeGeometry args={[2.3, 0.05]} />
          <meshBasicMaterial color={C.neon} />
        </mesh>
        <mesh position={[0, 1.12, 0]}>
          <boxGeometry args={[2.7, 0.05, 0.85]} />
          <meshStandardMaterial color="#26264a" />
        </mesh>
        {[[-0.85, r.platterA], [0.85, r.platterB]].map(([x, ref]) => (
          <group key={x} position={[x, 1.16, 0]}>
            <mesh><cylinderGeometry args={[0.34, 0.34, 0.04, 32]} /><meshStandardMaterial color="#0a0a0a" /></mesh>
            <group ref={ref} position={[0, 0.03, 0]}>
              <mesh><cylinderGeometry args={[0.3, 0.3, 0.02, 32]} /><meshStandardMaterial color="#1c1c1c" roughness={0.3} /></mesh>
              <mesh ref={x < 0 ? r.labelA : r.labelB} position={[0, 0.012, 0]}><cylinderGeometry args={[0.1, 0.1, 0.01, 24]} /><meshStandardMaterial color={x < 0 ? C.pink : C.neon} emissive={x < 0 ? C.pink : C.neon} emissiveIntensity={0.6} /></mesh>
              <mesh position={[0.2, 0.014, 0]}><boxGeometry args={[0.08, 0.01, 0.02]} /><meshBasicMaterial color="#fff" /></mesh>
            </group>
          </group>
        ))}
        <group position={[0, 1.16, 0]}>
          <mesh><boxGeometry args={[0.6, 0.06, 0.6]} /><meshStandardMaterial color="#2c2c52" /></mesh>
          <group ref={r.leds} position={[-0.2, 0.04, -0.2]}>
            {Array.from({ length: LED_COUNT }, (_, i) => (
              <mesh key={i} position={[i * 0.045, 0, 0]}>
                <boxGeometry args={[0.03, 0.02, 0.06]} />
                <meshStandardMaterial color={i > 7 ? '#ff3355' : i > 5 ? '#ffd23f' : '#3dff8a'} emissive={i > 7 ? '#ff3355' : i > 5 ? '#ffd23f' : '#3dff8a'} emissiveIntensity={0.1} />
              </mesh>
            ))}
          </group>
          <mesh position={[0, 0.035, 0.18]}><boxGeometry args={[0.42, 0.01, 0.03]} /><meshStandardMaterial color="#111" /></mesh>
          <mesh ref={r.faderKnob} position={[-0.18, 0.06, 0.18]}><boxGeometry args={[0.06, 0.04, 0.08]} /><meshStandardMaterial color="#eee" /></mesh>
          <group ref={r.knobs}>
            {[-0.15, 0, 0.15].map((x) => (
              <group key={x} position={[x, 0.05, 0]}>
                <mesh><cylinderGeometry args={[0.035, 0.035, 0.04, 12]} /><meshStandardMaterial color="#ddd" /></mesh>
                <mesh position={[0, 0.022, 0.022]}><boxGeometry args={[0.008, 0.006, 0.03]} /><meshBasicMaterial color="#ff3ea5" /></mesh>
              </group>
            ))}
          </group>
        </group>
      </group>

      {/* confeti */}
      <instancedMesh ref={r.confetti} args={[undefined, undefined, CONF_N]} frustumCulled={false} onUpdate={(m) => {
        if (m.userData.colored) return;
        const col = new THREE.Color();
        for (let i = 0; i < CONF_N; i++) m.setColorAt(i, col.set(CONF_COLORS[i % CONF_COLORS.length]));
        m.instanceColor.needsUpdate = true;
        m.userData.colored = true;
      }}>
        <planeGeometry args={[0.07, 0.045]} />
        <meshBasicMaterial side={THREE.DoubleSide} toneMapped={false} />
      </instancedMesh>

      {/* Zzz */}
      <group ref={r.zzz}>
        {[0, 1, 2].map((i) => (
          <sprite key={i}>
            <spriteMaterial map={zTex} transparent depthWrite={false} />
          </sprite>
        ))}
      </group>

      {/* suelo y luces */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.0, 0]} receiveShadow>
        <circleGeometry args={[4, 48]} />
        <meshStandardMaterial color="#0e0d22" roughness={0.9} />
      </mesh>
      <mesh ref={r.floorRing} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.005, 0.2]}>
        <ringGeometry args={[2.2, 2.32, 64]} />
        <meshStandardMaterial color={C.pink} emissive={C.pink} emissiveIntensity={0.4} transparent opacity={0.8} />
      </mesh>
      <pointLight ref={r.lightA} position={[-2.5, 3, 2]} color={C.pink} intensity={6} distance={12} />
      <pointLight ref={r.lightB} position={[2.5, 3, 2]} color={C.neon} intensity={6} distance={12} />
      {[[r.spot1, -1.8, C.pink], [r.spot2, 1.8, C.neon]].map(([ref, x, col]) => (
        <group key={x} ref={ref} position={[x, 4.2, -1]}>
          <mesh position={[0, -2, 0]}>
            <coneGeometry args={[0.9, 4, 24, 1, true]} />
            <meshBasicMaterial color={col} transparent opacity={0.08} side={THREE.DoubleSide} depthWrite={false} blending={THREE.AdditiveBlending} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

export default function DJScene() {
  return (
    <Canvas
      className="dj-canvas"
      camera={{ position: [0, 2.0, 6.0], fov: 38 }}
      dpr={[1, 2]}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      onCreated={({ camera }) => camera.lookAt(0, 1.45, 0)}
    >
      <ambientLight intensity={0.9} />
      <directionalLight position={[2, 5, 4]} intensity={1.6} />
      <hemisphereLight args={['#9fd7ff', '#2a0d3a', 0.6]} />
      <Dino />
    </Canvas>
  );
}
