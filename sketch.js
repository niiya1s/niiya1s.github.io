import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRButton } from 'three/examples/jsm/webxr/VRButton.js';

const MODEL_URL = encodeURI('./111207005 2 space.vr.glb');
const BGM_URL = encodeURI('./bgm.mp3');

// 若自動抓中心／行星不準，看 Console 的 [GLB Nodes] 後填在這裡
const MANUAL_NAMES = {
  centerPlanet: '',      // 中間那顆星球（有太空人的那顆，完全不動、不轉）
  orbitPlanets: [],      // 要圍著它公轉的其他行星名稱，例如 ['Mars', 'Saturn']
};

const ORBIT_SPEED = 0.24;        // 其他行星繞著中間星球公轉的速度（弧度/秒）
const SELF_SPIN_SPEED = 0.32;    // 其他行星各自自轉的速度（不想自轉就改 0）

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x050814);
scene.fog = new THREE.FogExp2(0x050814, 0.016);

const camera = new THREE.PerspectiveCamera(68, innerWidth / innerHeight, 0.04, 240);
camera.position.set(0, 1.65, 5.5);
camera.rotation.order = 'YXZ';

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setSize(innerWidth, innerHeight);
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.outputEncoding = THREE.sRGBEncoding;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);
document.body.appendChild(VRButton.createButton(renderer));

// 固定燈光
scene.add(new THREE.HemisphereLight(0xdbeeff, 0x26324d, 0.95));
const sun = new THREE.DirectionalLight(0xffffff, 1.85);
sun.position.set(6, 11, 8);
sun.castShadow = true;
scene.add(sun);

// 固定背景星塵（不轉）
const starCount = 1500;
const starPositions = new Float32Array(starCount * 3);
for (let i = 0; i < starCount; i++) {
  const r = 24 + Math.random() * 75;
  const theta = Math.random() * Math.PI * 2;
  const phi = Math.acos(2 * Math.random() - 1);
  starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
  starPositions[i * 3 + 1] = r * Math.cos(phi);
  starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
}
const starGeo = new THREE.BufferGeometry();
starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
scene.add(
  new THREE.Points(
    starGeo,
    new THREE.PointsMaterial({ color: 0xdbeeff, size: 0.22, transparent: true, opacity: 0.85 })
  )
);

const overlay = document.querySelector('#overlay');
const progressText = document.querySelector('#progress-text');
const barEl = document.querySelector('#bar');
const enterBtn = document.querySelector('#enter-btn');
const statusEl = document.querySelector('#err');

let entered = false;
let mixer = null;
let actions = [];
let animIndex = 0;

// 以「中間那顆星球」為圓心的公轉群組
const orbitPivot = new THREE.Group();
scene.add(orbitPivot);
const orbitingPlanets = [];

function setProgress(pct, label) {
  const safePct = Math.max(0, Math.min(100, pct));
  if (barEl) barEl.style.width = `${safePct}%`;
  if (label && progressText) progressText.textContent = label;
}

function enterScene() {
  if (entered || enterBtn.disabled) return;
  entered = true;
  overlay.classList.add('hidden');
  if (actions.length > 0) actions[0].reset().play();
  playBgm();
}
enterBtn.addEventListener('click', enterScene);

function collectProtectedIds(root, centerObj) {
  const protectedIds = new Set();
  if (!centerObj) return protectedIds;

  let cur = centerObj;
  while (cur && cur !== root) {
    protectedIds.add(cur.id);
    cur = cur.parent;
  }
  centerObj.traverse((o) => protectedIds.add(o.id));
  return protectedIds;
}

function setupOrbitsAroundCenterPlanet(root) {
  root.updateMatrixWorld(true);

  const allNodes = [];
  root.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
    if (o.name) allNodes.push(o);
  });

  console.log('[GLB Nodes]', allNodes.map((n) => n.name));

  // 1. 找中間那顆星球（有太空人的那顆）
  let centerObj = null;
  if (MANUAL_NAMES.centerPlanet) {
    centerObj = root.getObjectByName(MANUAL_NAMES.centerPlanet);
  }
  if (!centerObj) {
    const astro = allNodes.find((n) =>
      /astro|spaceman|human|char|person|player|hero/i.test(n.name)
    );
    if (astro) {
      centerObj = astro.parent && astro.parent !== root ? astro.parent : astro;
    }
  }

  const protectedIds = collectProtectedIds(root, centerObj);

  // 圓心設在中間星球中心（抓不到就用原點 0,0,0）
  const centerPos = new THREE.Vector3();
  if (centerObj) {
    new THREE.Box3().setFromObject(centerObj).getCenter(centerPos);
  }
  orbitPivot.position.copy(centerPos);

  // 2. 挑出其他顆行星掛到 orbitPivot 上公轉
  let targets = [];
  if (MANUAL_NAMES.orbitPlanets.length > 0) {
    targets = MANUAL_NAMES.orbitPlanets
      .map((name) => root.getObjectByName(name))
      .filter((obj) => obj && !protectedIds.has(obj.id));
  } else {
    targets = root.children.filter((child) => {
      if (protectedIds.has(child.id)) return false;
      if (child.isLight || child.isCamera) return false;
      if (/sky|space|star|bg|backdrop|env|dome|floor|ground|grid/i.test(child.name)) {
        return false;
      }
      return true;
    });
  }

  // 避免父子重複掛載
  targets = targets.filter(
    (obj) => !targets.some((other) => other !== obj && other.getObjectById(obj.id))
  );

  targets.forEach((planet, idx) => {
    orbitPivot.attach(planet);
    orbitingPlanets.push({
      obj: planet,
      spin: SELF_SPIN_SPEED * (0.75 + (idx % 3) * 0.25),
    });
  });

  const centerLabel = centerObj?.name || '原點(0,0,0)';
  statusEl.textContent = `中心：${centerLabel}（固定不動）｜公轉行星：${orbitingPlanets.length} 顆`;
}

// 載入超時提示（避免網路卡住時完全沒反應）
const loadTimeout = setTimeout(() => {
  if (!window.ready) {
    statusEl.textContent = '載入時間較久，請確認模型檔與網路連線';
  }
}, 12000);

const loader = new GLTFLoader();
loader.load(
  MODEL_URL,
  (gltf) => {
    clearTimeout(loadTimeout);
    const root = gltf.scene;
    scene.add(root);
    setupOrbitsAroundCenterPlanet(root);

    if (gltf.animations && gltf.animations.length > 0) {
      mixer = new THREE.AnimationMixer(root);
      actions = gltf.animations.map((clip) => mixer.clipAction(clip));
    }

    setProgress(100, '載入完成');
    enterBtn.disabled = false;
    enterBtn.textContent = '按 Enter 或點擊進入';
    window.ready = true;
  },
  (xhr) => {
    if (xhr.total > 0) {
      const pct = Math.round((xhr.loaded / xhr.total) * 100);
      setProgress(pct, `載入中 ${pct}%`);
      statusEl.textContent = `素材載入 ${pct}%`;
    } else {
      const mb = (xhr.loaded / (1024 * 1024)).toFixed(1);
      setProgress(55, `載入中（已下載 ${mb} MB）`);
      statusEl.textContent = `已下載 ${mb} MB`;
    }
  },
  (err) => {
    clearTimeout(loadTimeout);
    console.error('[GLB Load Error]', err);
    setProgress(100, '模型載入失敗，請檢查檔案名稱與部署路徑');
    statusEl.textContent = '載入失敗：111207005 2 space.vr.glb';
  }
);

// 滑鼠拖曳與鍵盤控制
let drag = false;
renderer.domElement.addEventListener('pointerdown', (e) => {
  drag = true;
  renderer.domElement.setPointerCapture(e.pointerId);
});
renderer.domElement.addEventListener('pointerup', () => (drag = false));
renderer.domElement.addEventListener('pointermove', (e) => {
  if (drag && !renderer.xr.isPresenting) {
    camera.rotation.y -= e.movementX * 0.0038;
    camera.rotation.x = THREE.MathUtils.clamp(camera.rotation.x - e.movementY * 0.0038, -1.4, 1.4);
  }
});

const keys = {};
addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  keys[k] = true;

  if (e.key === 'Enter') {
    if (!entered) {
      enterScene();
    } else if (actions.length > 1) {
      actions.forEach((a) => a.stop());
      animIndex = (animIndex + 1) % actions.length;
      actions[animIndex].reset().play();
      statusEl.textContent = `播放動畫：${gltfNameSafe(animIndex)}`;
    }
  }
});
addEventListener('keyup', (e) => (keys[e.key.toLowerCase()] = false));
addEventListener('blur', () => Object.keys(keys).forEach((k) => (keys[k] = false)));

function gltfNameSafe(i) {
  return actions[i]?.getClip()?.name || `動畫 #${i + 1}`;
}

// WebXR 瞬移
let baseRef;
renderer.xr.addEventListener('sessionstart', () => (baseRef = renderer.xr.getReferenceSpace()));
const ray = new THREE.Raycaster();
const rotMat = new THREE.Matrix4();
const teleportPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(24, 24),
  new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide })
);
teleportPlane.rotation.x = -Math.PI / 2;
scene.add(teleportPlane);

const marker = new THREE.Mesh(
  new THREE.RingGeometry(0.15, 0.22, 32),
  new THREE.MeshBasicMaterial({ color: 0x7ce8ff, side: THREE.DoubleSide })
);
marker.rotation.x = -Math.PI / 2;
marker.visible = false;
scene.add(marker);

const controllers = [];
for (let i = 0; i < 2; i++) {
  const c = renderer.xr.getController(i);
  scene.add(c);
  c.add(
    new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -4)]),
      new THREE.LineBasicMaterial({ color: 0x7ce8ff })
    )
  );
  c.addEventListener('selectstart', () => (c.userData.sel = true));
  c.addEventListener('selectend', () => {
    c.userData.sel = false;
    const p = c.userData.hit;
    if (p && baseRef) {
      renderer.xr.setReferenceSpace(
        baseRef.getOffsetReferenceSpace(new XRRigidTransform({ x: -p.x, y: 0, z: -p.z }))
      );
    }
    c.userData.hit = null;
  });
  controllers.push(c);
}

// 背景音樂（bgm.mp3）開關
const bgm = new Audio(BGM_URL);
bgm.loop = true;
bgm.volume = 0.35;
const audioBtn = document.querySelector('#audio');

async function playBgm() {
  try {
    await bgm.play();
    audioBtn.textContent = '關閉環境音';
  } catch (err) {
    console.warn('BGM play failed:', err);
    audioBtn.textContent = '開啟環境音';
  }
}

async function toggleAudio() {
  if (!bgm.paused) {
    bgm.pause();
    audioBtn.textContent = '開啟環境音';
  } else {
    await playBgm();
  }
}
audioBtn.onclick = toggleAudio;

// 主迴圈
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  if (mixer) mixer.update(dt);

  // 只有 orbitPivot 帶動其他行星繞著中間星球公轉；中間星球與太空背景完全不動
  if (entered && orbitingPlanets.length > 0) {
    orbitPivot.rotation.y += dt * ORBIT_SPEED;
    for (const item of orbitingPlanets) {
      item.obj.rotation.y += dt * item.spin;
    }
  }

  if (!renderer.xr.isPresenting && entered) {
    const move = new THREE.Vector3(
      (keys.d ? 1 : 0) - (keys.a ? 1 : 0),
      0,
      (keys.s ? 1 : 0) - (keys.w ? 1 : 0)
    );
    if (move.lengthSq()) {
      camera.position.addScaledVector(
        move.normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), camera.rotation.y),
        dt * 2.2
      );
    }
  }

  marker.visible = false;
  for (const c of controllers) {
    if (c.userData.sel) {
      rotMat.identity().extractRotation(c.matrixWorld);
      ray.ray.origin.setFromMatrixPosition(c.matrixWorld);
      ray.ray.direction.set(0, 0, -1).applyMatrix4(rotMat);
      const hit = ray.intersectObject(teleportPlane)[0];
      c.userData.hit = hit?.point;
      if (hit) {
        marker.position.copy(hit.point);
        marker.position.y = 0.04;
        marker.visible = true;
      }
    }
  }

  renderer.render(scene, camera);
});

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});