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

function Dino() {
  const grad = useToon();
  const r = {
    root: useRef(), hips: useRef(), torso: useRef(), head: useRef(), jaw: useRef(),
    armL: useRef(), armR: useRef(), foreL: useRef(), foreR: useRef(),
    legL: useRef(), legR: useRef(), tail: [useRef(), useRef(), useRef(), useRef()],
    lidL: useRef(), lidR: useRef(), glasses: useRef(), phoneRingL: useRef(), phoneRingR: useRef(),
    platterA: useRef(), platterB: useRef(), leds: useRef(), zzz: useRef(), faderKnob: useRef(),
    lightA: useRef(), lightB: useRef(), spot1: useRef(), spot2: useRef(), floorRing: useRef(), shirtLogo: useRef(),
  };
  const st = useRef({ w: { idle: 1, dance: 0, mix: 0, celebrate: 0, rest: 0, wait: 0 }, I: 0, blinkT: 2, blink: 0, lastBeat: 0, beatCount: 0 });
  const logoTex = useMemo(() => textTexture('LUcianito', { fg: C.neon, font: 'bold 50px sans-serif' }), []);
  const zTex = useMemo(() => textTexture('Z', { fg: '#c9b6ff', font: 'bold 110px sans-serif' }), []);
  const ledCount = 10;

  useFrame((state, dt) => {
    dt = Math.min(dt, 0.05);
    const v = engine.getVisual();
    const s = st.current;
    const t = state.clock.elapsedTime;
    // pesos de estado (transiciones suaves entre animaciones)
    for (const k of Object.keys(s.w)) s.w[k] = lerp(s.w[k], v.mode === k ? 1 : 0, Math.min(1, dt * 5));
    const W = s.w;
    s.I = lerp(s.I, v.intensity, Math.min(1, dt * 6));
    const I = s.I;
    const beat = v.beatPhase || 0;
    if (beat < s.lastBeat - 0.5) s.beatCount++;
    s.lastBeat = beat;
    const odd = s.beatCount % 2;
    const hit = Math.pow(1 - beat, 4); // golpe al inicio de cada beat
    const nodCurve = 0.5 - 0.5 * Math.cos(2 * Math.PI * beat);
    const active = W.dance + W.mix + W.celebrate;

    // cuerpo: rebote en cada beat, salto al celebrar, sentado al descansar
    const bounce = -active * (0.04 + 0.1 * I) * nodCurve;
    const jump = W.celebrate * Math.abs(Math.sin(t * 7)) * 0.28;
    const breathe = Math.sin(t * 1.6) * 0.015;
    r.root.current.position.y = bounce + jump + breathe - W.rest * 0.32;
    r.root.current.rotation.y = W.celebrate * Math.sin(t * 3) * 0.5 + W.idle * Math.sin(t * 0.4) * 0.15;
    const sway = Math.sin(2 * Math.PI * ((v.barPhase || 0) * 2)) * (0.06 + 0.12 * I);
    r.torso.current.rotation.z = (W.dance + W.mix * 0.4) * sway;
    r.torso.current.rotation.x = W.rest * 0.25 + W.mix * 0.18 + W.dance * 0.06 * hit;
    r.hips.current.rotation.z = -W.dance * sway * 0.5;

    // cabeza
    const nod = (W.dance + W.celebrate * 0.5) * (0.05 + 0.32 * I) * nodCurve + W.mix * (0.3 + 0.12 * nodCurve);
    r.head.current.rotation.x = nod + W.rest * 0.5 - W.celebrate * 0.25;
    r.head.current.rotation.y = W.idle * Math.sin(t * 0.7) * 0.45 + W.wait * Math.sin(t * 1.3) * 0.25;
    r.head.current.rotation.z = W.wait * 0.22 + W.dance * sway * 0.6;
    r.jaw.current.rotation.x = W.celebrate * (0.25 + 0.1 * Math.sin(t * 12)) + W.dance * I * 0.12 * hit;

    // brazos (cortitos, estilo dinosaurio)
    const pumpL = odd ? hit : 0, pumpR = odd ? 0 : hit;
    const upHigh = I > 0.7 && (v.barPhase || 0) < 0.25 ? 1 : 0;
    const danceArmL = -0.7 - (0.4 + 0.9 * I) * pumpL - upHigh * 1.4;
    const danceArmR = -0.7 - (0.4 + 0.9 * I) * pumpR - upHigh * 1.4;
    const mixL = -1.05 + Math.sin(t * 2) * 0.05; // en el fader
    const mixR = -1.1 + Math.sin(t * 9) * 0.12; // rascando el plato
    const celeb = -2.7 + Math.sin(t * 10) * 0.2;
    const restA = -0.15;
    const idleA = -0.45 + Math.sin(t * 1.6) * 0.05;
    const blendArm = (d, m, c, rs, id) => W.dance * d + W.mix * m + W.celebrate * c + W.rest * rs + (W.idle + W.wait) * id;
    r.armL.current.rotation.x = blendArm(danceArmL, mixL, celeb, restA, idleA);
    r.armR.current.rotation.x = blendArm(danceArmR, mixR, celeb, restA, idleA + W.wait * -0.6);
    r.armL.current.rotation.z = 0.25 + W.celebrate * 0.35 + W.mix * -0.25;
    r.armR.current.rotation.z = -0.25 - W.celebrate * 0.35 + W.mix * 0.3;
    r.foreL.current.rotation.x = -0.6 - W.dance * 0.5 * pumpL + W.mix * -0.2;
    r.foreR.current.rotation.x = -0.6 - W.dance * 0.5 * pumpR + W.mix * Math.sin(t * 9) * 0.25 + W.wait * -0.7;

    // piernas: pequeño paso al ritmo
    r.legL.current.rotation.x = W.dance * (odd ? 0.18 * hit * (0.5 + I) : 0) - W.rest * 0.9;
    r.legR.current.rotation.x = W.dance * (odd ? 0 : 0.18 * hit * (0.5 + I)) - W.rest * 0.9;

    // cola
    r.tail.forEach((ref, i) => {
      const ph = 2 * Math.PI * beat - i * 0.6;
      ref.current.rotation.y = active * Math.sin(ph) * (0.12 + 0.25 * I) + (W.idle + W.wait) * Math.sin(t * 1.5 - i * 0.5) * 0.15;
      ref.current.rotation.x = -0.08 + W.rest * 0.05;
    });

    // ojos: parpadeo, dormido al descansar
    s.blinkT -= dt;
    if (s.blinkT <= 0) { s.blink = 1; s.blinkT = 2.5 + Math.random() * 3; }
    s.blink = Math.max(0, s.blink - dt * 7);
    const lid = Math.max(W.rest * 1, Math.sin(s.blink * Math.PI), W.celebrate * 0.35);
    for (const l of [r.lidL, r.lidR]) {
      l.current.scale.y = 0.05 + 0.95 * lid;
      l.current.visible = lid > 0.08; // ojos abiertos: sin párpado visible
    }

    // anteojos (opcionales, se guardan en preferencias)
    r.glasses.current.visible = !!engine.prefs.sunglasses;

    // auriculares y luces laten con el bajo real
    const glow = 0.4 + (active ? 2.2 * hit * I + 1.5 * v.bass : 0);
    r.phoneRingL.current.material.emissiveIntensity = glow;
    r.phoneRingR.current.material.emissiveIntensity = glow;
    r.shirtLogo.current.material.opacity = 0.55 + 0.45 * (active ? hit * I : 0.3);

    // platos giran a la velocidad real de cada deck (33 rpm * playbackRate)
    r.platterA.current.rotation.y -= dt * v.rateA * 2 * Math.PI * 0.55;
    r.platterB.current.rotation.y -= dt * v.rateB * 2 * Math.PI * 0.55;
    // vúmetro del mezclador
    const lvl = Math.min(1, v.bass * 1.2 + I * 0.4);
    r.leds.current.children.forEach((m, i) => {
      const on = i / ledCount < lvl ? 1 : 0;
      m.material.emissiveIntensity = on ? 1.6 : 0.08;
    });
    r.faderKnob.current.position.x = v.mixing ? lerp(-0.18, 0.18, v.mixProgress) : r.faderKnob.current.position.x;

    // luces de escenario
    const party = active ? 1 : 0.15;
    r.lightA.current.intensity = 6 + party * (10 * v.bass + 14 * hit * I);
    r.lightB.current.intensity = 6 + party * (10 * v.bass + 14 * (odd ? hit : 0) * I);
    r.spot1.current.rotation.z = Math.sin(t * 0.7) * 0.5 * (0.3 + party);
    r.spot2.current.rotation.z = -Math.sin(t * 0.8 + 1) * 0.5 * (0.3 + party);
    r.spot1.current.children[0].material.opacity = 0.05 + 0.12 * party * (0.4 + hit * I);
    r.spot2.current.children[0].material.opacity = 0.05 + 0.12 * party * (0.4 + (odd ? hit : 0) * I);
    r.floorRing.current.material.emissiveIntensity = 0.3 + party * (1.5 * v.bass + hit * I);
    const sc = 1 + party * 0.05 * hit * I;
    r.floorRing.current.scale.set(sc, sc, 1);

    // Zzz al descansar
    r.zzz.current.visible = W.rest > 0.5;
    r.zzz.current.children.forEach((z, i) => {
      const p = (t * 0.35 + i / 3) % 1;
      z.position.set(0.55 + p * 0.5, 2.95 + p * 0.9, 0.2);
      z.material.opacity = Math.sin(p * Math.PI) * W.rest;
      z.scale.setScalar(0.18 + p * 0.22);
    });

    // datos para pruebas automáticas (intensidad del baile del avatar)
    if (typeof window !== 'undefined') {
      window.__djAvatar = { mode: v.mode, intensity: I, nod, bounce, beatPhase: beat, bass: v.bass, frames: (window.__djAvatar?.frames || 0) + 1 };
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
              <mesh position={[0, 0.012, 0]}><cylinderGeometry args={[0.1, 0.1, 0.01, 24]} /><meshStandardMaterial color={x < 0 ? C.pink : C.neon} emissive={x < 0 ? C.pink : C.neon} emissiveIntensity={0.6} /></mesh>
              <mesh position={[0.2, 0.014, 0]}><boxGeometry args={[0.08, 0.01, 0.02]} /><meshBasicMaterial color="#fff" /></mesh>
            </group>
          </group>
        ))}
        <group position={[0, 1.16, 0]}>
          <mesh><boxGeometry args={[0.6, 0.06, 0.6]} /><meshStandardMaterial color="#2c2c52" /></mesh>
          <group ref={r.leds} position={[-0.2, 0.04, -0.2]}>
            {Array.from({ length: ledCount }, (_, i) => (
              <mesh key={i} position={[i * 0.045, 0, 0]}>
                <boxGeometry args={[0.03, 0.02, 0.06]} />
                <meshStandardMaterial color={i > 7 ? '#ff3355' : i > 5 ? '#ffd23f' : '#3dff8a'} emissive={i > 7 ? '#ff3355' : i > 5 ? '#ffd23f' : '#3dff8a'} emissiveIntensity={0.1} />
              </mesh>
            ))}
          </group>
          <mesh position={[0, 0.035, 0.18]}><boxGeometry args={[0.42, 0.01, 0.03]} /><meshStandardMaterial color="#111" /></mesh>
          <mesh ref={r.faderKnob} position={[-0.18, 0.06, 0.18]}><boxGeometry args={[0.06, 0.04, 0.08]} /><meshStandardMaterial color="#eee" /></mesh>
          {[-0.15, 0, 0.15].map((x) => (
            <mesh key={x} position={[x, 0.05, 0]}><cylinderGeometry args={[0.035, 0.035, 0.04, 12]} /><meshStandardMaterial color="#ddd" /></mesh>
          ))}
        </group>
      </group>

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
